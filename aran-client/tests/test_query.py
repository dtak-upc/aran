"""Track C gate: an OQL string in, a correctly shaped DataFrame out."""

from __future__ import annotations

import gc
import json
import tempfile
import time

import pyarrow as pa
import pytest

import aran_client as aran
from aran_client.errors import (
    AranAuthError,
    AranConfigurationError,
    AranError,
    AranInsecureTransportError,
    AranQueryError,
    AranServerError,
)

from .conftest import EXPORT_PATH, parquet_bytes, sample_table

TOKEN = "aran_pat_abcdef123456"
PROJECT = "6f1c2b3a-0000-4000-8000-000000000001"


def connect(server, **kwargs):
    kwargs.setdefault("project_id", PROJECT)
    return aran.Connection(server.base_url, TOKEN, **kwargs)


#: GET /api/projects as the server answers it (ProjectDtos.ProjectResponse), the fields used.
CLINIC = "6f1c2b3a-0000-4000-8000-000000000002"
PROJECTS = [
    {"id": PROJECT, "name": "Research", "handle": "research"},
    {"id": CLINIC, "name": "Clinic", "handle": "clinic"},
]


def projects_then_parquet(server):
    def responder(path, body):
        if path == "/api/projects":
            return {"status": 200, "payload": json.dumps(PROJECTS).encode(),
                    "headers": {"Content-Type": "application/json"}}
        table = sample_table()
        return {"status": 200, "payload": parquet_bytes(table),
                "headers": {"X-Aran-Row-Count": str(table.num_rows)}}
    server.reply_with(responder)


class TestProjectHandle:
    def test_a_handle_is_resolved_once_and_the_id_is_sent(self, server):
        projects_then_parquet(server)
        conn = connect(server, project_id="Clinic")

        conn.query("FIND Paper.title")
        conn.query("FIND Paper.title", project_id="research")

        paths = [r["path"] for r in server.requests]
        assert paths == ["/api/projects", EXPORT_PATH, EXPORT_PATH]
        assert [r["body"]["projectId"] for r in server.requests[1:]] == [CLINIC, PROJECT]

    def test_a_handle_of_32_hex_characters_is_a_handle_not_an_id(self, server):
        # uuid.UUID would also accept this undashed form; a handle can never hold "-".
        hashed = "deadbeef" * 4
        PROJECTS.append({"id": CLINIC, "name": hashed, "handle": hashed})
        try:
            projects_then_parquet(server)
            connect(server, project_id=hashed).query("FIND Paper.title")
        finally:
            PROJECTS.pop()

        assert [r["path"] for r in server.requests] == ["/api/projects", EXPORT_PATH]
        assert server.requests[-1]["body"]["projectId"] == CLINIC

    def test_an_unknown_handle_names_the_handles_the_token_can_read(self, server):
        projects_then_parquet(server)

        with pytest.raises(AranConfigurationError, match=r"'elsewhere'.*\(clinic, research\)"):
            connect(server, project_id="elsewhere").query("FIND Paper.title")

        assert [r["path"] for r in server.requests] == ["/api/projects"]

    def test_the_environment_may_name_the_project_by_handle(self, server, monkeypatch):
        projects_then_parquet(server)
        monkeypatch.setenv("ARAN_PROJECT", "clinic")

        aran.connect(server.base_url, TOKEN, set_default=False).query("FIND Paper.title")

        assert server.requests[-1]["body"]["projectId"] == CLINIC


class TestQuery:
    def test_returns_pandas_frame_with_server_shape(self, server):
        df = connect(server).query("FIND Paper.title, Paper.year")

        assert list(df.columns) == ["http://aran/Paper#title", "http://aran/Paper#year"]
        assert len(df) == 3
        assert df["http://aran/Paper#year"].tolist() == [1964, 1997, 2026]

    def test_returns_polars_frame_on_request(self, server):
        df = connect(server).query("FIND Paper.title", into="polars")

        assert df.shape == (3, 2)
        assert df["http://aran/Paper#title"].to_list() == ["Bell", "GAV", "Aran"]

    def test_returns_arrow_table_on_request(self, server):
        table = connect(server).query("FIND Paper.title", into="arrow")

        assert isinstance(table, pa.Table)
        assert table.num_rows == 3

    def test_sends_oql_and_parquet_format_to_the_export_endpoint(self, server):
        connect(server).query("FIND Paper.title")

        assert len(server.requests) == 1
        request = server.requests[0]
        assert request["path"] == EXPORT_PATH
        assert request["body"] == {"projectId": PROJECT, "oql": "FIND Paper.title", "format": "PARQUET"}

    def test_a_query_names_its_own_project_over_the_connections(self, server):
        connect(server).query("FIND Paper.title", project_id=CLINIC)

        assert server.requests[0]["body"]["projectId"] == CLINIC

    def test_a_query_without_a_project_is_refused_before_the_server_is_called(self, server):
        with pytest.raises(AranConfigurationError, match="project_id"):
            connect(server, project_id=None).query("FIND Paper.title")

        assert server.requests == []

    def test_an_id_is_sent_as_it_is_without_listing_the_projects(self, server):
        connect(server).query("FIND Paper.title")

        assert [r["path"] for r in server.requests] == [EXPORT_PATH]

    def test_presents_the_token_as_a_bearer_credential(self, server):
        connect(server).query("FIND Paper.title")

        assert server.requests[0]["authorization"] == f"Bearer {TOKEN}"

    def test_rejects_an_empty_query_without_calling_the_server(self, server):
        with pytest.raises(ValueError, match="empty"):
            connect(server).query("   ")

        assert server.requests == []

    def test_rejects_an_unknown_format(self, server):
        with pytest.raises(ValueError, match="parquet"):
            connect(server).query("FIND Paper.title", format="avro")

    def test_rejects_an_unknown_frame_library(self, server):
        with pytest.raises(ValueError, match="into must be"):
            connect(server).query("FIND Paper.title", into="spark")


class TestRowCount:
    def test_reports_the_servers_count_without_decoding(self, server):
        result = connect(server).execute("FIND Paper.title")

        assert result.row_count == 3
        assert result.format == "PARQUET"

    def test_a_truncated_body_is_an_error_rather_than_a_short_frame(self, server):
        """The count header is the only evidence a parquet body is incomplete."""
        table = sample_table()
        short = pa.table({name: table[name][:1] for name in table.column_names})
        server.reply_with(
            lambda path, body: {
                "status": 200,
                "payload": parquet_bytes(short),
                # The server claims 3; the body carries 1.
                "headers": {"X-Aran-Row-Count": "3"},
            }
        )

        with pytest.raises(AranError, match="incomplete result"):
            connect(server).query("FIND Paper.title")

    def test_a_missing_count_header_still_yields_a_frame(self, server):
        server.reply_with(
            lambda path, body: {"status": 200, "payload": parquet_bytes(sample_table())}
        )

        result = connect(server).execute("FIND Paper.title")

        assert result.row_count == 3


class TestTemporaryFile:
    """The export has no row cap, so its body is spooled to disk, never held in memory."""

    @pytest.fixture
    def spool(self, tmp_path, monkeypatch):
        monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
        return tmp_path

    def test_the_body_lands_in_a_file_the_result_owns(self, server, spool):
        result = connect(server).execute("FIND Paper.title")

        (spooled,) = list(spool.iterdir())
        assert spooled.read_bytes() == parquet_bytes(sample_table())
        assert result.raw == spooled.read_bytes()
        assert result.arrow().num_rows == 3

        del result
        gc.collect()
        assert list(spool.iterdir()) == []

    def test_a_csv_result_decodes_from_its_file(self, server, spool):
        server.reply_with(
            lambda path, body: {
                "status": 200,
                "payload": b"title,year\nBell,1964\nGAV,1997\n",
                "headers": {"X-Aran-Row-Count": "2"},
            }
        )

        table = connect(server).query("FIND Paper.title", format="csv", into="arrow")

        assert table.column("year").to_pylist() == [1964, 1997]
        assert list(spool.iterdir()) == []

    def test_query_leaves_no_file_behind(self, server, spool):
        assert connect(server).query("FIND Paper.title").shape == (3, 2)

        assert list(spool.iterdir()) == []

    def test_a_refused_query_leaves_no_file_behind(self, server, spool):
        server.problem(400, "Unknown property: Paper.titel")

        with pytest.raises(AranQueryError):
            connect(server).execute("FIND Paper.titel")

        assert list(spool.iterdir()) == []

    def test_a_query_slower_than_the_timeout_says_so_and_leaves_no_file(self, server, spool):
        def slow(path, body):
            time.sleep(1.5)
            return {"status": 200, "payload": parquet_bytes(sample_table())}

        server.reply_with(slow)

        with pytest.raises(AranError) as caught:
            connect(server, timeout=0.3).execute("FIND Paper.title")

        message = str(caught.value)
        assert "did not finish" in message
        assert "`timeout`" in message
        assert "could not reach" not in message
        assert list(spool.iterdir()) == []


class TestErrors:
    def test_a_rejected_query_carries_the_engines_own_message(self, server):
        server.problem(400, "Unknown property: Paper.titel")

        with pytest.raises(AranQueryError, match=r"Unknown property: Paper\.titel") as caught:
            connect(server).query("FIND Paper.titel")

        assert caught.value.status_code == 400

    @staticmethod
    def _coded(server, status, detail, code, data=None):
        problem = {"title": "Query failed", "status": status, "detail": detail, "errorCode": code}
        if data is not None:
            problem["data"] = data
        server.reply_with(lambda path, body: {
            "status": status,
            "payload": json.dumps(problem).encode(),
            "headers": {"Content-Type": "application/problem+json"},
        })

    def test_a_refused_query_carries_the_servers_code_and_detail(self, server):
        self._coded(server, 422, "Unknown class 'Paper'.", "INVALID_OQL",
                    {"stage": "plan", "token": "Paper", "alternatives": '["IPaper"]'})

        with pytest.raises(AranQueryError, match="Unknown class 'Paper'") as caught:
            connect(server).query("SELECT Paper.title FROM Paper")

        assert caught.value.status_code == 422
        assert caught.value.error_code == "INVALID_OQL"
        assert caught.value.error_data == {
            "stage": "plan", "token": "Paper", "alternatives": '["IPaper"]'}

    def test_a_server_failure_carries_its_code_and_is_not_blamed_on_the_query(self, server):
        sentence = ("The operation failed on the server. Trying again may work; if it keeps "
                    "failing, give your administrator this reference: corr-1.")
        self._coded(server, 500, sentence, "OPERATOR_EXECUTION_FAILURE")

        with pytest.raises(AranServerError, match="corr-1") as caught:
            connect(server).query("SELECT Paper.title FROM Paper")

        assert caught.value.error_code == "OPERATOR_EXECUTION_FAILURE"
        assert caught.value.error_data == {}

    def test_an_error_without_a_code_has_none(self, server):
        server.problem(400, "oql: must not be blank")

        with pytest.raises(AranQueryError) as caught:
            connect(server).query("FIND Paper.title")

        assert caught.value.error_code is None
        assert caught.value.error_data == {}

    def test_an_unknown_token_is_an_auth_error(self, server):
        server.problem(401, "Unauthorized")

        with pytest.raises(AranAuthError):
            connect(server).query("FIND Paper.title")

    def test_a_read_scoped_refusal_is_an_auth_error(self, server):
        server.problem(403, "This API token is read-only.")

        with pytest.raises(AranAuthError, match="read-only"):
            connect(server).query("FIND Paper.title")

    def test_a_server_fault_is_distinguishable_from_a_bad_query(self, server):
        server.problem(500, "materialize-oql returned no file path")

        with pytest.raises(AranServerError):
            connect(server).query("FIND Paper.title")

    @pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
    def test_a_redirect_on_a_query_is_an_error_not_a_result(self, server, status):
        server.reply_with(
            lambda path, body: {
                "status": status,
                "headers": {"Location": "/oauth2/authorization/keycloak"},
            }
        )

        with pytest.raises(AranServerError, match="redirect to /oauth2/authorization/keycloak"):
            connect(server).query("FIND Paper.title")

    @pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
    def test_a_redirect_on_a_write_is_an_error_not_none(self, server, status):
        server.reply_with(
            lambda path, body: {
                "status": status,
                "headers": {"Location": "/oauth2/authorization/keycloak"},
            }
        )

        with pytest.raises(AranServerError, match="redirect") as caught:
            connect(server).post_json("/api/projects", {"name": "never"})

        assert caught.value.status_code == status

    def test_a_422_outside_the_query_stays_a_server_error(self, server):
        # Only the export's 422 is a refused query; another route's 422 keeps the class a
        # script written against earlier releases catches.
        self._coded(server, 422, "The product's query no longer plans.", "QUERY_FAILED")

        with pytest.raises(AranServerError, match="no longer plans") as caught:
            connect(server).post_json("/api/projects/p/products/x/preview", {})

        assert caught.value.status_code == 422
        assert caught.value.error_code == "QUERY_FAILED"

    def test_a_non_json_error_body_still_produces_a_useful_message(self, server):
        server.reply_with(
            lambda path, body: {"status": 502, "payload": b"<html>gateway down</html>"}
        )

        with pytest.raises(AranServerError, match="gateway down"):
            connect(server).query("FIND Paper.title")

    def test_an_unreachable_server_names_the_url(self):
        connection = aran.Connection("http://127.0.0.1:9", TOKEN, timeout=1.0, project_id=PROJECT)

        with pytest.raises(AranError, match="could not reach Aran"):
            connection.query("FIND Paper.title")


class TestServerPolicy:
    """Auth policy is the server's to decide; the client's job is to report it clearly."""

    @staticmethod
    def _policy_server(server, methods, require_tls=False, query_status=401):
        def responder(path, body):
            if path == "/api/auth/policy":
                return {
                    "status": 200,
                    "payload": json.dumps(
                        {"methods": methods, "requireTls": require_tls}
                    ).encode(),
                    "headers": {"Content-Type": "application/json"},
                }
            return {
                "status": query_status,
                "payload": json.dumps(
                    {"title": "Unauthorized", "status": query_status, "detail": "Unauthorized"}
                ).encode(),
                "headers": {"Content-Type": "application/problem+json"},
            }

        server.reply_with(responder)

    def test_reads_the_servers_policy(self, server):
        self._policy_server(server, ["oidc", "api-token-bearer"], require_tls=True)

        policy = connect(server).auth_policy()

        assert policy == {"methods": ["oidc", "api-token-bearer"], "requireTls": True}

    def test_a_refusal_by_policy_says_so_rather_than_blaming_the_token(self, server):
        # "The administrator turned this off" and "your token is wrong" are the same 401.
        self._policy_server(server, ["oidc"])

        with pytest.raises(AranAuthError, match="server policy, not a bad token"):
            connect(server).query("FIND Paper.title")

    def test_a_refusal_when_the_method_is_accepted_is_left_alone(self, server):
        # The method is allowed, so the token really is the problem; inventing a policy
        # explanation here would send the user down the wrong path.
        self._policy_server(server, ["oidc", "api-token-bearer"])

        with pytest.raises(AranAuthError) as caught:
            connect(server).query("FIND Paper.title")

        assert "server policy" not in str(caught.value)

    def test_a_server_without_the_endpoint_is_not_second_guessed(self, server):
        server.problem(401, "Unauthorized")

        with pytest.raises(AranAuthError) as caught:
            connect(server).query("FIND Paper.title")

        assert "server policy" not in str(caught.value)
        assert connect(server).auth_policy() is None


class TestTransportSecurity:
    """The token is a months-long bearer credential; plain HTTP puts it on the wire in clear."""

    def test_refuses_plain_http_to_a_remote_host(self):
        with pytest.raises(AranInsecureTransportError, match="plain HTTP"):
            aran.Connection("http://aran.example.org:8080", TOKEN)

    def test_allows_plain_http_to_localhost(self, server):
        # Nothing can be listening in between, and this is the whole local-dev path.
        aran.Connection("http://127.0.0.1:8080", TOKEN).close()
        aran.Connection("http://localhost:8080", TOKEN).close()

    def test_allows_https_anywhere(self):
        aran.Connection("https://aran.example.org", TOKEN).close()

    def test_opting_in_is_explicit(self):
        aran.Connection("http://aran.example.org", TOKEN, allow_insecure=True).close()

    def test_connect_passes_the_opt_in_through(self, monkeypatch):
        monkeypatch.setenv("ARAN_URL", "http://aran.example.org")
        monkeypatch.setenv("ARAN_TOKEN", TOKEN)

        with pytest.raises(AranInsecureTransportError):
            aran.connect()

        aran.connect(allow_insecure=True).close()


class TestConnect:
    def test_requires_a_url_and_a_token(self, monkeypatch):
        monkeypatch.delenv("ARAN_URL", raising=False)
        monkeypatch.delenv("ARAN_TOKEN", raising=False)

        with pytest.raises(AranConfigurationError, match="base_url"):
            aran.connect()

        with pytest.raises(AranConfigurationError, match="token"):
            aran.connect("http://localhost:8080")

    def test_reads_credentials_from_the_environment(self, server, monkeypatch):
        monkeypatch.setenv("ARAN_URL", server.base_url)
        monkeypatch.setenv("ARAN_TOKEN", TOKEN)
        monkeypatch.setenv("ARAN_PROJECT", PROJECT)

        connection = aran.connect()

        assert connection.base_url == server.base_url
        assert connection.query("FIND Paper.title").shape == (3, 2)
        assert server.requests[0]["body"]["projectId"] == PROJECT

    def test_module_level_query_uses_the_last_connection(self, server, monkeypatch):
        monkeypatch.setenv("ARAN_URL", server.base_url)
        monkeypatch.setenv("ARAN_TOKEN", TOKEN)
        monkeypatch.delenv("ARAN_PROJECT", raising=False)
        aran.connect(project_id=PROJECT)

        df = aran.query("FIND Paper.title")

        assert len(df) == 3

    def test_module_level_query_without_a_connection_says_what_to_call(self, monkeypatch):
        monkeypatch.setattr(aran._connection, "_default", None)

        with pytest.raises(AranConfigurationError, match=r"aran\.connect"):
            aran.query("FIND Paper.title")

    def test_the_token_is_never_repr_d_in_full(self, server):
        text = repr(connect(server))

        assert TOKEN not in text
        assert "aran_pat_" in text

    def test_closing_is_idempotent_and_usable_as_a_context_manager(self, server):
        with connect(server) as connection:
            connection.query("FIND Paper.title")
        # A second close must not raise — notebooks re-run cells.
        connection.close()


class TestCsv:
    def test_csv_decodes_to_a_frame_too(self, server):
        payload = b"title,year\nBell,1964\nGAV,1997\n"
        server.reply_with(
            lambda path, body: {
                "status": 200,
                "payload": payload,
                "headers": {"X-Aran-Row-Count": "2"},
            }
        )

        df = connect(server).query("FIND Paper.title", format="csv")

        assert list(df.columns) == ["title", "year"]
        assert len(df) == 2
        assert json.loads(json.dumps(df["year"].tolist())) == [1964, 1997]
