import hashlib
import io
import json
import re
import types
import urllib.error
from datetime import UTC, datetime
from pathlib import Path

import collect_feeds as cf
import pytest

CONFIG = json.loads((Path(cf.__file__).parent / "sources.json").read_text())
NOW = datetime(2026, 11, 13, 4, 23, 5, tzinfo=UTC)


class Resp(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class Stub:
    """An opener answering from a dict url-prefix -> bytes | int (HTTP error) | Exception."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def __call__(self, req, timeout=None):
        assert timeout, "every request needs a timeout"
        url = req.full_url
        self.calls.append(url)
        assert "@" not in req.get_header("User-agent")
        for prefix, ans in self.routes.items():
            if url.startswith(prefix):
                if isinstance(ans, int):
                    raise urllib.error.HTTPError(url, ans, "x", {}, None)
                if isinstance(ans, Exception):
                    raise ans
                return Resp(ans)
        raise urllib.error.HTTPError(url, 404, "nf", {}, None)


def pkg(resources):
    return json.dumps({"success": True, "result": {"resources": resources}}).encode()


def one_source(**kw):
    src = {
        "id": "s1", "collect": True, "kind": "ckan-resource", "package": "p",
        "ckan_base": "https://ex.test/api/3/action/", "licence": "CC BY 4.0",
        "attribution": "A", "terms_url": "https://t", "terms_read": "2026-11-09",
    }  # fmt: skip
    src.update(kw)
    return {"skip_reason": "reason", "sources": [src]}


def run(config, routes, tmp_path, previous=None):
    stub = Stub(routes)
    rows, changed = cf.collect(config, tmp_path, previous or {}, stub, lambda: NOW)
    return rows, changed, stub


def test_resolves_url_through_package_show_and_filters_gtfs(tmp_path):
    res = [
        {"id": "r1", "name": "Cercanias GTFS", "url": "https://ex.test/f/a.zip", "format": "ZIP"},
        {"id": "r2", "name": "readme", "url": "https://ex.test/f/readme.pdf", "format": "PDF"},
    ]
    routes = {
        "https://ex.test/api/3/action/package_show": pkg(res),
        "https://ex.test/f/a.zip": b"PK\x03\x04",
    }
    rows, changed, stub = run(one_source(resource_filter="gtfs-zip"), routes, tmp_path)
    assert [r["row"] for r in rows] == ["fetched", "skipped"]
    assert rows[1]["resource_id"] == "r2"
    assert "GTFS" in rows[1]["reason"]
    assert rows[0]["sha256"] == hashlib.sha256(b"PK\x03\x04").hexdigest()
    assert rows[0]["size"] == 4
    assert rows[0]["changed"] is True
    assert len(changed) == 1
    assert changed[0].read_bytes() == b"PK\x03\x04"
    assert "https://ex.test/f/readme.pdf" not in stub.calls


def test_asset_name_format(tmp_path):
    res = [{"id": "r1", "name": "Estaciones", "url": "https://ex.test/e.csv"}]
    routes = {
        "https://ex.test/api/3/action/package_show": pkg(res),
        "https://ex.test/e.csv": b"a,b",
    }
    rows, changed, _ = run(one_source(resource_filter="all"), routes, tmp_path)
    name = rows[0]["asset_name"]
    assert re.fullmatch(r"s1__estaciones-r1__20261113T042305Z__[0-9a-f]{12}\.csv", name)
    assert name.split("__")[3].startswith(rows[0]["sha256"][:12])
    assert changed[0].name == name


def test_unchanged_unknown_and_new_resource(tmp_path):
    res = [
        {"id": "r1", "name": "one", "url": "https://ex.test/1.csv"},
        {"id": "r2", "name": "two", "url": "https://ex.test/2.csv"},
        {"id": "r3", "name": "three", "url": "https://ex.test/3.csv"},
    ]
    routes = {
        "https://ex.test/api/3/action/package_show": pkg(res),
        "https://ex.test/1.csv": b"same",
        "https://ex.test/2.csv": b"new content",
        "https://ex.test/3.csv": b"fresh",
    }
    previous = {
        ("s1", "r1"): {"sha256": hashlib.sha256(b"same").hexdigest(), "asset_name": "old.csv"},
        ("s1", "r2"): {"sha256": "0" * 64, "asset_name": "older.csv"},
    }
    rows, changed, _ = run(one_source(resource_filter="all"), routes, tmp_path, previous)
    by = {r["resource_id"]: r for r in rows}
    assert by["r1"]["changed"] is False
    assert by["r1"]["asset_name"] == "old.csv"
    assert by["r2"]["changed"] is True
    assert by["r3"]["changed"] is True
    assert len(changed) == 2


def test_load_previous_latest_row_wins(tmp_path):
    p = tmp_path / "m.jsonl"
    rows = [
        {"row": "fetched", "source_id": "s", "resource_id": "r", "sha256": "a"},
        {"row": "skipped", "source_id": "s", "resource_id": "r"},
        {"row": "fetched", "source_id": "s", "resource_id": "r", "sha256": "b"},
    ]
    p.write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    assert cf.load_previous(p)[("s", "r")]["sha256"] == "b"
    assert cf.load_previous(tmp_path / "absent.jsonl") == {}
    assert cf.load_previous(None) == {}


def ds_page(records, total, fields=None):
    return json.dumps(
        {"success": True, "result": {"records": records, "total": total, "fields": fields or []}}
    ).encode()


def test_datastore_paging_and_canonical_json(monkeypatch, tmp_path):
    monkeypatch.setattr(cf, "PAGE_SIZE", 2)
    res = [
        {"id": "d1", "name": "Bus", "url": "https://ex.test/d.csv", "datastore_active": True},
        {
            "id": "d2",
            "name": "File only",
            "url": "https://ex.test/x.csv",
            "datastore_active": False,
        },
    ]
    base = "https://ex.test/api/3/action/datastore_search?resource_id=d1"
    routes = {
        "https://ex.test/api/3/action/package_show": pkg(res),
        base + "&limit=2&offset=0": ds_page([{"_id": 3, "b": 1, "a": 2}, {"_id": 1, "a": 0}], 5),
        base + "&limit=2&offset=2": ds_page([{"_id": 5, "a": 9}, {"_id": 2, "a": 4}], 5),
        base + "&limit=2&offset=4": ds_page([{"_id": 4, "a": 7}], 5),
    }
    cfg = one_source(kind="ckan-datastore")
    rows, changed, _ = run(cfg, routes, tmp_path)
    assert [r["row"] for r in rows] == ["fetched", "skipped"]
    doc = json.loads(changed[0].read_text())
    assert [r["_id"] for r in doc["records"]] == [1, 2, 3, 4, 5]
    assert rows[0]["asset_name"].endswith(".json")
    # the same data in another page order hashes the same
    routes[base + "&limit=2&offset=0"] = ds_page(
        [{"_id": 1, "a": 0}, {"b": 1, "_id": 3, "a": 2}], 5
    )
    rows2, _, _ = run(cfg, routes, tmp_path / "again")
    assert rows2[0]["sha256"] == rows[0]["sha256"]


def test_refusal_is_recorded_without_retry_and_others_continue(tmp_path):
    cfg = one_source(resource_filter="all")
    cfg["sources"].append({**cfg["sources"][0], "id": "s2", "package": "q"})
    res = [{"id": "r1", "name": "n", "url": "https://dl.test/n.csv"}]
    routes = {
        "https://ex.test/api/3/action/package_show?id=p": pkg(res),
        "https://dl.test/n.csv": 403,
        "https://ex.test/api/3/action/package_show?id=q": pkg(
            [{"id": "q1", "name": "ok", "url": "https://ex.test/ok.csv"}]
        ),
        "https://ex.test/ok.csv": b"ok",
    }
    rows, _, stub = run(cfg, routes, tmp_path)
    failed = [r for r in rows if r["row"] == "failed"]
    assert len(failed) == 1
    assert failed[0]["http_status"] == 403
    assert stub.calls.count("https://dl.test/n.csv") == 1
    assert any(r["row"] == "fetched" and r["source_id"] == "s2" for r in rows)
    assert cf.exit_code(rows) == 0


def test_network_error_retried_once_only(tmp_path):
    err = urllib.error.URLError("down")
    routes = {"https://ex.test/api/3/action/package_show": err}
    rows, _, stub = run(one_source(), routes, tmp_path)
    assert rows[0]["row"] == "failed"
    assert "network error" in rows[0]["error"]
    assert len(stub.calls) == 2


def test_all_failed_exit_code_nonzero(tmp_path):
    out = tmp_path / "out"
    cfg = tmp_path / "c.json"
    cfg.write_text(json.dumps(one_source()))
    code = cf.main(["--config", str(cfg), "--out", str(out)], opener=Stub({}))
    assert code == 1
    assert json.loads((out / "manifest.jsonl").read_text().splitlines()[0])["row"] == "failed"
    assert (out / "changed.txt").read_text() == ""


def test_main_success_writes_manifest_and_changed_list(tmp_path):
    out = tmp_path / "out"
    cfg = tmp_path / "c.json"
    cfg.write_text(json.dumps(one_source(resource_filter="all")))
    routes = {
        "https://ex.test/api/3/action/package_show": pkg(
            [{"id": "r1", "name": "n", "url": "https://ex.test/n.csv"}]
        ),
        "https://ex.test/n.csv": b"x",
    }
    assert cf.main(["--config", str(cfg), "--out", str(out)], opener=Stub(routes)) == 0
    row = json.loads((out / "manifest.jsonl").read_text().splitlines()[0])
    for key in ("source_id", "resource_id", "url", "fetched_at", "http_status", "size", "sha256",
                "changed", "asset_name", "licence", "attribution", "terms_url", "terms_read"):  # fmt: skip
        assert key in row
    listed = (out / "changed.txt").read_text().split()
    assert listed == [str(out / "files" / row["asset_name"])]
    # a second run against the first manifest keeps nothing
    out2 = tmp_path / "out2"
    cf.main(["--config", str(cfg), "--out", str(out2), "--previous", str(out / "manifest.jsonl")],
            opener=Stub(routes))  # fmt: skip
    assert (out2 / "changed.txt").read_text() == ""


def test_skipped_sources_listed_with_reason(tmp_path):
    rows, _, stub = run(CONFIG | {"sources": [s for s in CONFIG["sources"] if not s["collect"]]},
                        {}, tmp_path)  # fmt: skip
    ids = {r["source_id"] for r in rows}
    assert ids == {"tmb-gtfs", "fgc-gtfs", "fgc-monthly-passengers", "tram-tbx-tbs", "atm-gtfs",
                   "bicing-gbfs", "amb"}  # fmt: skip
    assert all(
        r["row"] == "skipped" and "written authorisation" in r["reason"] and r["licence"] is None
        for r in rows
    )
    assert stub.calls == []


def test_config_collects_only_the_two_open_publishers():
    on = [s for s in CONFIG["sources"] if s["collect"]]
    assert len(on) == 5
    assert {s["licence"] for s in on} == {"CC BY 4.0"}
    assert all(s["terms_url"] and s["attribution"] and s["terms_read"] == "2026-11-09" for s in on)


def test_truncated_body_is_a_network_error_and_retried(tmp_path):
    class Short(Resp):
        headers = types.MappingProxyType({"Content-Length": "1000"})

    calls = []

    def opener(req, timeout=None):
        calls.append(req.full_url)
        return Short(b"x" * 500)

    with pytest.raises(cf.FetchError, match="declared"):
        cf.http_get("https://ex.test/a.zip", opener)
    assert len(calls) == 2


def test_incomplete_read_is_retried_once():
    import http.client

    stub = Stub({"https://ex.test/": http.client.IncompleteRead(b"x", 5)})
    with pytest.raises(cf.FetchError, match="network error"):
        cf.http_get("https://ex.test/a", stub)
    assert len(stub.calls) == 2


@pytest.mark.parametrize("url", ["https://ex.test/a b.csv", "https://ex.test/estaci\u00f3n.csv"])
def test_unusual_urls_are_encoded(url):
    stub = Stub({"https://ex.test/": b"ok"})
    assert cf.http_get(url, stub)[1] == b"ok"
    assert " " not in stub.calls[0]
    assert stub.calls[0].isascii()


def test_unexpected_error_becomes_a_failure_row_and_others_continue(tmp_path):
    res = [{"id": "r1", "name": "a", "url": "https://ex.test/a.csv"},
           {"id": "r2", "name": "b", "url": "https://ex.test/b.csv"}]  # fmt: skip
    routes = {"https://ex.test/api/3/action/package_show": pkg(res),
              "https://ex.test/a.csv": KeyError("boom"), "https://ex.test/b.csv": b"fine"}  # fmt: skip
    rows, _, _ = run(one_source(resource_filter="all"), routes, tmp_path)
    assert [r["row"] for r in rows] == ["failed", "fetched"]
    assert "KeyError" in rows[0]["error"]


def test_malformed_package_is_a_failure_row(tmp_path):
    routes = {"https://ex.test/api/3/action/package_show": pkg([None])}
    rows, _, _ = run(one_source(resource_filter="all"), routes, tmp_path)
    assert [r["row"] for r in rows] == ["failed"]


def test_same_named_resources_get_distinct_asset_names(tmp_path):
    res = [{"id": "aaaa1111", "name": "x", "url": "https://ex.test/1.csv"},
           {"id": "bbbb2222", "name": "x", "url": "https://ex.test/2.csv"}]  # fmt: skip
    routes = {"https://ex.test/api/3/action/package_show": pkg(res),
              "https://ex.test/1.csv": b"same", "https://ex.test/2.csv": b"same"}  # fmt: skip
    rows, changed, _ = run(one_source(resource_filter="all"), routes, tmp_path)
    assert len({r["asset_name"] for r in rows}) == 2
    assert len(changed) == 2


def test_release_tag_comes_from_the_run_clock(tmp_path):
    res = [{"id": "r1", "name": "a", "url": "https://ex.test/a.csv"}]
    routes = {"https://ex.test/api/3/action/package_show": pkg(res), "https://ex.test/a.csv": b"1"}
    rows, changed, _ = run(one_source(resource_filter="all"), routes, tmp_path)
    assert rows[0]["release"] == "feeds-2026-11"
    cf.write_outputs(tmp_path, rows, changed)
    assert (tmp_path / "release.txt").read_text() == "feeds-2026-11\n"


def test_licence_change_refuses_the_package(tmp_path):
    res = [{"id": "r1", "name": "a", "url": "https://ex.test/a.csv"}]
    body = json.dumps(
        {"success": True, "result": {"license_id": "other", "resources": res}}
    ).encode()
    routes = {"https://ex.test/api/3/action/package_show": body, "https://ex.test/a.csv": b"1"}
    rows, _, stub = run(one_source(resource_filter="all", expected_licence_id="CC-BY-4.0"),
                        routes, tmp_path)  # fmt: skip
    assert [r["row"] for r in rows] == ["failed"]
    assert "licence changed" in rows[0]["error"]
    assert "https://ex.test/a.csv" not in stub.calls


def test_datastore_paging_is_checked_and_sorted(tmp_path):
    def page(recs, total):
        return json.dumps(
            {
                "success": True,
                "result": {"fields": [{"id": "z"}, {"id": "a"}], "records": recs, "total": total},
            }
        ).encode()

    base = "https://ex.test/api/3/action/datastore_search"
    stub = Stub({base: page([{"_id": 1, "a": 1}, {"_id": 1, "a": 2}], 2)})
    with pytest.raises(cf.FetchError, match="distinct ids"):
        cf.fetch_datastore(stub, "https://ex.test/api/3/action/", "rid")
    assert "sort=_id" in stub.calls[0]
    stub = Stub({base: page([{"_id": 2, "a": 1}, {"_id": 1, "a": 2}], 2)})
    doc = json.loads(cf.fetch_datastore(stub, "https://ex.test/api/3/action/", "rid"))
    assert [f["id"] for f in doc["fields"]] == ["z", "a"]
    assert [r["_id"] for r in doc["records"]] == [1, 2]


def run_one(tmp_path, routes, resources, **kw):
    cfg = one_source(**kw)
    stub = Stub({"https://ex.test/api/3/action/package_show": pkg(resources), **routes})
    rows, _ = cf.collect(cfg, tmp_path, {}, stub, lambda: NOW)
    return rows, stub


def test_zip_that_is_html_is_a_failure_row(tmp_path):
    res = [{"id": "r1", "name": "g", "url": "https://dl.test/g.zip", "format": "ZIP"}]
    rows, _ = run_one(tmp_path, {"https://dl.test/": b"<!DOCTYPE html><p>maintenance"}, res)
    assert [r["row"] for r in rows] == ["failed"]
    assert "PK" in rows[0]["error"]


def test_csv_that_is_html_is_a_failure_row(tmp_path):
    res = [{"id": "r1", "name": "e", "url": "https://dl.test/e.csv", "format": "CSV"}]
    rows, _ = run_one(tmp_path, {"https://dl.test/": b"  <html><body>blocked"}, res)
    assert rows[0]["row"] == "failed"
    assert "HTML" in rows[0]["error"]


def test_real_zip_is_accepted(tmp_path):
    res = [{"id": "r1", "name": "g", "url": "https://dl.test/g.zip", "format": "ZIP"}]
    rows, _ = run_one(tmp_path, {"https://dl.test/": b"PK\x03\x04data"}, res)
    assert rows[0]["row"] == "fetched"


def test_datastore_row_records_the_search_endpoint_and_derivation(tmp_path):
    page = json.dumps(
        {"success": True, "result": {"records": [{"_id": 1}], "fields": [], "total": 1}}
    ).encode()
    res = [{"id": "d1", "name": "t", "url": "https://x.test/d1/download", "datastore_active": True}]
    rows, _ = run_one(tmp_path, {"https://ex.test/api/3/action/datastore_search": page}, res,
                      kind="ckan-datastore")  # fmt: skip
    assert rows[0]["url"].endswith("datastore_search?resource_id=d1")
    assert rows[0]["derived"] == "datastore_search, canonical JSON"


def test_host_that_refused_is_not_asked_again(tmp_path):
    res = [{"id": "r1", "name": "a", "url": "https://dl.test/a.csv", "format": "CSV"},
           {"id": "r2", "name": "b", "url": "https://dl.test/b.csv", "format": "CSV"}]  # fmt: skip
    rows, stub = run_one(tmp_path, {"https://dl.test/": 403}, res)
    assert [r["row"] for r in rows] == ["failed", "failed"]
    assert "earlier" in rows[1]["error"]
    assert sum(u.startswith("https://dl.test/") for u in stub.calls) == 1


def test_deadline_exceeded_is_a_failure(monkeypatch):
    monkeypatch.setattr(cf, "DEADLINE", -1)
    with pytest.raises(cf.FetchError, match="exceeded"):
        cf.read_body(Resp(b"abc"))


def test_skipped_rows_carry_a_timestamp(tmp_path):
    rows, _ = cf.collect({"skip_reason": "r", "sources": [{"id": "x", "collect": False}]},
                         tmp_path, {}, Stub({}), lambda: NOW)  # fmt: skip
    assert rows[0]["fetched_at"] == "2026-11-13T04:23:05Z"


def test_load_previous_ignores_the_index_init_row(tmp_path):
    """The index release starts with one init row, since an empty file cannot be uploaded."""
    manifest = tmp_path / "manifest.jsonl"
    manifest.write_text(
        '{"row":"init","created_at":"2026-11-12T04:23:00Z"}\n'
        '{"row":"fetched","source_id":"s","resource_id":"r","sha256":"abc"}\n',
        encoding="utf-8",
    )
    assert cf.load_previous(manifest) == {
        ("s", "r"): {"row": "fetched", "source_id": "s", "resource_id": "r", "sha256": "abc"}
    }
