"""
The compose files and the realm file agree on what they share.

Each check here was a defect once: Keycloak kept its accounts inside its container, so a
recreated container lost every user; the realm held the admin client secret as a literal, so
overriding it in compose stopped the stack; the dev stack published every port on all
interfaces; the standalone ``.env.example`` must name every variable the compose file reads; and
a standalone service without a log cap can fill the host's disk when it restarts in a loop.
Read as text, so no Docker and no YAML library are needed.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEV = REPO / "docker-compose.yml"
STANDALONE = REPO / "compose.standalone.yml"
ENV_EXAMPLE = REPO / "deploy" / "standalone" / ".env.example"
INIT_DB = REPO / "deploy" / "standalone" / "init-db.sh"
REALM = REPO / "keycloak" / "import" / "aran-realm.json"
APP_YML = REPO / "aran-application" / "src" / "main" / "resources" / "application.yml"


def _port_entries(text: str) -> list[str]:
    entries: list[str] = []
    lines = text.splitlines()
    for i, line in enumerate(lines):
        m = re.match(r"^(\s*)ports:\s*$", line)
        if not m:
            continue
        indent = len(m.group(1))
        for item in lines[i + 1:]:
            if not item.strip() or item.lstrip().startswith("#"):
                continue
            if len(item) - len(item.lstrip()) <= indent:
                break
            entries.append(item.strip())
    return entries


def _service_block(text: str, name: str) -> str:
    m = re.search(rf"^  {re.escape(name)}:\n(.*?)(?=^  [a-z][\w-]*:\n|^\S)", text, re.M | re.S)
    assert m, f"service {name} not found"
    return m.group(1)


def test_dev_stack_publishes_every_port_on_the_dev_bind_address() -> None:
    entries = _port_entries(DEV.read_text())
    assert entries, "no ports found in docker-compose.yml"
    bare = [e for e in entries if not e.startswith('- "${ARAN_DEV_BIND:-127.0.0.1}:')]
    assert bare == [], f"published without the loopback default: {bare}"


def test_env_example_names_exactly_the_variables_the_standalone_file_reads() -> None:
    read = set(re.findall(r"\$\{([A-Z][A-Z0-9_]*)", STANDALONE.read_text()))
    listed = set(re.findall(r"^([A-Z][A-Z0-9_]*)=", ENV_EXAMPLE.read_text(), re.M))
    assert listed == read
    values = re.findall(r"^[A-Z][A-Z0-9_]*=(.+)$", ENV_EXAMPLE.read_text(), re.M)
    assert values == [], ".env.example carries values"


def test_keycloak_keeps_its_data_in_the_stacks_postgres() -> None:
    keycloak = _service_block(STANDALONE.read_text(), "keycloak")
    assert re.search(r"^\s+KC_DB: postgres$", keycloak, re.M)
    assert "KC_DB_URL: jdbc:postgresql://postgres:5432/keycloak" in keycloak
    assert "KC_DB_PASSWORD: ${POSTGRES_PASSWORD:-aran}" in keycloak
    assert "CREATE DATABASE keycloak" in INIT_DB.read_text()


def test_realm_reads_the_admin_client_secret_with_the_same_default_as_compose() -> None:
    realm = json.loads(REALM.read_text())
    backend = next(c for c in realm["clients"] if c["clientId"] == "aran-backend")
    m = re.fullmatch(r"\$\{ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET:(.+)\}", backend["secret"])
    assert m, f"the aran-backend secret is not read from the variable: {backend['secret']!r}"
    default = m.group(1)

    text = STANDALONE.read_text()
    forwarded = f"ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET: ${{ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET:-{default}}}"
    assert forwarded in _service_block(text, "keycloak")
    assert forwarded in _service_block(text, "aran-app")
    assert f"${{ARAN_KEYCLOAK_ADMIN_CLIENT_SECRET:{default}}}" in APP_YML.read_text()


def test_realm_builds_the_web_clients_redirect_from_the_public_url() -> None:
    realm = json.loads(REALM.read_text())
    web = next(c for c in realm["clients"] if c["clientId"] == "aran-web")
    public = "${ARAN_PUBLIC_URL:http://localhost:8080}"
    assert f"{public}/*" in web["redirectUris"]
    assert public in web["webOrigins"]
    # The dev stack's Vite origin stays.
    assert any(u.startswith("http://localhost:5173") for u in web["redirectUris"])
    assert "ARAN_PUBLIC_URL: ${ARAN_PUBLIC_URL:-http://localhost:${ARAN_HTTP_PORT:-8080}}" in (
        _service_block(STANDALONE.read_text(), "keycloak")
    )


def test_every_standalone_service_caps_its_log() -> None:
    # Without a cap Docker's default driver keeps a container's whole log, and a service that
    # restarts in a loop (seven of them restart unless stopped) fills the host's disk.
    text = STANDALONE.read_text()
    anchor = re.search(r"^x-logging: &(\S+)\n((?:  .*\n)+)", text, re.M)
    assert anchor, "no x-logging block at the top level"
    name, block = anchor.groups()
    assert re.search(r"^  driver: json-file$", block, re.M)
    assert re.search(r'^    max-size: "20m"$', block, re.M)
    assert re.search(r'^    max-file: "5"$', block, re.M)

    services = text[text.index("\nservices:\n"):text.index("\nvolumes:\n")]
    names = re.findall(r"^  ([a-z][\w-]*):\n", services, re.M)
    assert len(names) == 8, (
        f"found {names}: update this count when a service is added or removed; "
        "it guards the name pattern above against skipping a service")
    uncapped = [s for s in names
                if not re.search(rf"^    logging: \*{re.escape(name)}$", _service_block(text, s), re.M)]
    assert uncapped == [], f"services without the capped log: {uncapped}"


def test_standalone_forwards_every_setting_the_startup_guard_names() -> None:
    # The guard's warning tells the operator to set a variable. One the compose file does not
    # hand to aran-app cannot be set, so the warning could never be cleared.
    guard = (REPO / "aran-application/src/main/java/edu/upc/dtak/aran/app/config"
             / "InsecureDefaultsGuard.java").read_text()
    named = re.findall(r'new Guarded\(\s*"[^"]+",\s*"([A-Z_]+)"', guard)
    assert len(named) >= 8, f"could not read the guard's list: {named}"
    app = _service_block(STANDALONE.read_text(), "aran-app")
    missing = [v for v in named if not re.search(rf"^\s+{v}: ", app, re.M)]
    assert missing == [], f"the standalone file does not pass these to aran-app: {missing}"


def test_standalone_allows_only_the_public_url_as_a_browser_origin() -> None:
    app = _service_block(STANDALONE.read_text(), "aran-app")
    assert ("ARAN_ALLOWED_ORIGINS: ${ARAN_ALLOWED_ORIGINS:-"
            "${ARAN_PUBLIC_URL:-http://localhost:${ARAN_HTTP_PORT:-8080}}}") in app


def test_the_web_client_is_public_so_its_secret_has_a_placeholder_default() -> None:
    # A confidential client would make the placeholder a published credential: give the
    # variable a guarded default again and list it with the secrets to override.
    realm = json.loads(REALM.read_text())
    web = next(c for c in realm["clients"] if c["clientId"] == "aran-web")
    assert web["publicClient"] is True
    app = _service_block(STANDALONE.read_text(), "aran-app")
    assert "ARAN_OIDC_CLIENT_SECRET: ${ARAN_OIDC_CLIENT_SECRET:-not-used-by-a-public-client}" in app
