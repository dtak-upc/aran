"""
The standalone smoke reads the first-run password from aran-app's log.

It reads the banner AdminBootstrap prints, so the two must agree on the banner's text: the test
builds the banner from the Java source and runs the script's own parser over it.
"""
from __future__ import annotations

import re
import subprocess
import textwrap
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SMOKE = REPO / "scripts" / "standalone-smoke.sh"
BOOTSTRAP = (REPO / "aran-application/src/main/java/edu/upc/dtak/aran/app/config"
             / "AdminBootstrap.java")


def _parser() -> str:
    m = re.search(r"^password_from_log\(\) \{.*\}$", SMOKE.read_text(), re.M)
    assert m, "standalone-smoke.sh no longer defines password_from_log on one line"
    return m.group(0)


def _banner(username: str, password: str) -> str:
    m = re.search(r'log\.warn\("""\n(.*?)""", adminUsername, provisioned\.password\(\)\)',
                  BOOTSTRAP.read_text(), re.S)
    assert m, "AdminBootstrap no longer prints the banner this test knows"
    text = textwrap.dedent(m.group(1))
    return text.replace("{}", username, 1).replace("{}", password, 1)


def _read(log: str) -> str:
    done = subprocess.run(["bash", "-c", _parser() + "; password_from_log"], input=log,
                          capture_output=True, text=True, check=True)
    return done.stdout.strip("\n")


def test_the_smoke_finds_the_password_in_the_banner_as_compose_prints_it() -> None:
    password = "hT7kQ2mNx9RfWz4LpYc3"
    lines = _banner("alice", password).splitlines()
    log = "\n".join(f"aran-app-1  | {line}" for line in
                    ["2026-12-09T10:00:00.000Z  INFO 1 --- [main] e.u.d.a.AranApplication : Starting",
                     "2026-12-09T10:00:05.000Z  WARN 1 --- [main] e.u.d.a.a.c.AdminBootstrap : ",
                     *lines,
                     "2026-12-09T10:00:06.000Z  INFO 1 --- [main] e.u.d.a.AranApplication : Started"])
    assert _read(log + "\n") == password


def test_the_smoke_finds_nothing_in_a_log_without_the_banner() -> None:
    assert _read("aran-app-1  | Bootstrapped tenant 'default' with owner 'alice'.\n") == ""


def test_the_smoke_waits_for_the_banner_the_backend_prints_after_its_api_is_up(tmp_path: Path) -> None:
    """The API answers before the first start has created the owner and printed the banner.

    `docker` here prints a log with no banner on its first two calls and with the banner from the
    third, as a backend that is still creating its owner does. The script must reach its sign-in
    step. `curl` answers the policy read and nothing else, so the script then stops at sign-in.
    """
    password = "hT7kQ2mNx9RfWz4LpYc3"
    banner = "\n".join(f"aran-app-1  | {line}" for line in _banner("alice", password).splitlines())
    (tmp_path / "banner").write_text(banner + "\n")
    stubs = tmp_path / "bin"
    stubs.mkdir()
    (stubs / "docker").write_text(textwrap.dedent(f"""\
        #!/usr/bin/env bash
        n=$(cat "{tmp_path}/calls" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "{tmp_path}/calls"
        echo "aran-app-1  | Started AranApplication"
        if [ "$n" -ge 3 ]; then cat "{tmp_path}/banner"; fi
        """))
    (stubs / "curl").write_text(textwrap.dedent("""\
        #!/usr/bin/env bash
        case "$*" in
          *api/auth/policy*) echo '{"methods":["oidc","api-token-bearer"],"firstRunPending":true}' ;;
          *) echo '{"error":"stub"}' ;;
        esac
        """))
    (stubs / "sleep").write_text("#!/usr/bin/env bash\nexit 0\n")
    for stub in stubs.iterdir():
        stub.chmod(0o755)

    done = subprocess.run(["bash", str(SMOKE)], capture_output=True, text=True, cwd=REPO,
                          env={"PATH": f"{stubs}:/usr/bin:/bin", "HOME": str(tmp_path)})

    assert "Signing in as 'alice'" in done.stdout, done.stdout + done.stderr
    assert "does not hold the first-run password" not in done.stderr
    assert int((tmp_path / "calls").read_text()) == 3
