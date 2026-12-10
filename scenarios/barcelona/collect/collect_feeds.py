#!/usr/bin/env python3
"""Collect dated copies of open transport feeds, keeping a file only when its content changed.

Standard library only, so a scheduled job needs no install. Everything downloaded is handled as
bytes: it is hashed and stored, never executed, imported or unpacked.

    python collect_feeds.py --out DIR [--config sources.json] [--previous manifest.jsonl]

Writes into DIR: manifest.jsonl (this run's rows), release.txt (the release tag the
changed files belong to), changed.txt (the paths of the files to publish, one per line) and files/ (those files, named by asset name). Exit status is 0 when at
least one source was fetched, changed or not, and 1 when every collected source failed.
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

USER_AGENT = "open-data-collector/1.0 (generic research collector; daily; polite)"
TIMEOUT = 60
# Wall-clock budget per body: TIMEOUT only bounds one socket operation, so a host trickling
# bytes could otherwise hold the whole job past its limit and cost every source its day.
DEADLINE = 300
MAX_BYTES = 200 * 1024 * 1024
PAGE_SIZE = 5000
CHUNK = 1024 * 1024

Opener = Callable[..., object]

# Hosts that answered 401/403 during this run; cleared by collect() at its start.
REFUSING_HOSTS: dict[str, int] = {}


class FetchError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def quote_url(url: str) -> str:
    """Percent-encode what urlopen will not (spaces, accents) and leave existing escapes alone."""
    parts = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit(
        (
            parts.scheme,
            parts.netloc,
            urllib.parse.quote(parts.path, safe="/%:@!$&'()*+,;=~"),
            urllib.parse.quote(parts.query, safe="=&%:@!$'()*+,;/?~"),
            "",
        )
    )


def read_body(resp: object) -> bytes:
    """Read the whole body, bounded, and refuse one shorter than the host declared."""
    chunks: list[bytes] = []
    total = 0
    started = time.monotonic()
    while True:
        if time.monotonic() - started > DEADLINE:
            raise FetchError(f"download exceeded {DEADLINE} s")
        chunk = resp.read(CHUNK)  # type: ignore[attr-defined]
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_BYTES:
            raise FetchError(f"response larger than {MAX_BYTES} bytes")
        chunks.append(chunk)
    body = b"".join(chunks)
    headers = getattr(resp, "headers", None)
    declared = headers.get("Content-Length") if headers is not None else None
    if declared is not None and declared.isdigit() and int(declared) != len(body):
        raise NetworkFault(f"body of {len(body)} bytes, {declared} declared")
    return body


class NetworkFault(FetchError):
    """A fault of the connection rather than a decision of the host: worth one retry."""


def http_get(url: str, opener: Opener = urllib.request.urlopen) -> tuple[int, bytes]:
    """GET url; one retry on a network fault only. Raises FetchError otherwise."""
    if urllib.parse.urlparse(url).scheme not in ("http", "https"):
        raise FetchError(f"unsupported URL scheme: {url}")
    last: Exception | None = None
    host = urllib.parse.urlparse(url).netloc
    if host in REFUSING_HOSTS:
        raise FetchError("host refused earlier in this run (not asked again)", REFUSING_HOSTS[host])
    for _attempt in range(2):
        try:
            req = urllib.request.Request(quote_url(url), headers={"User-Agent": USER_AGENT})  # noqa: S310
            with opener(req, timeout=TIMEOUT) as resp:
                status = getattr(resp, "status", 200)
                if status != 200:
                    raise FetchError(f"HTTP {status}", status)
                body = read_body(resp)
            return status, body
        except urllib.error.HTTPError as exc:
            # An HTTP answer is a decision by the host, not a network fault: never retried,
            # a 401/403 least of all.
            if exc.code in (401, 403):
                REFUSING_HOSTS[host] = exc.code
            raise FetchError(f"HTTP {exc.code}", exc.code) from exc
        except NetworkFault as exc:
            last = exc
        except FetchError:
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError,
                http.client.IncompleteRead) as exc:  # fmt: skip
            last = exc
        except (http.client.HTTPException, ValueError) as exc:
            # Unparseable answer or an unusable URL: asking again cannot change it.
            raise FetchError(f"bad request or answer: {type(exc).__name__}: {exc}") from exc
    raise FetchError(f"network error: {last}")


def ckan_call(opener: Opener, base: str, action: str, params: dict) -> dict:
    url = urllib.parse.urljoin(base, action) + "?" + urllib.parse.urlencode(params)
    _, body = http_get(url, opener)
    try:
        doc = json.loads(body)
    except ValueError as exc:
        raise FetchError(f"{action}: answer is not JSON") from exc
    if not isinstance(doc, dict) or not doc.get("success"):
        raise FetchError(f"{action}: CKAN reported failure")
    result = doc.get("result")
    if not isinstance(result, dict):
        raise FetchError(f"{action}: no result object")
    return result


def package_show(opener: Opener, base: str, package: str) -> dict:
    return ckan_call(opener, base, "package_show", {"id": package})


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return slug[:48] or "resource"


def looks_like_gtfs_zip(res: dict) -> bool:
    fmt = (res.get("format") or "").lower()
    url = (res.get("url") or "").lower().split("?")[0]
    name = (res.get("name") or "").lower()
    return "gtfs" in fmt or "zip" in fmt or url.endswith(".zip") or "gtfs" in name or "gtfs" in url


def extension_for(res: dict) -> str:
    path = urllib.parse.urlparse(res.get("url") or "").path
    ext = path.rsplit(".", 1)[-1].lower() if "." in path.rsplit("/", 1)[-1] else ""
    if not ext:
        ext = (res.get("format") or "").lower()
    ext = re.sub(r"[^a-z0-9]", "", ext)[:5]
    return ext or "bin"


def asset_name(source_id: str, slug: str, when: datetime, sha256: str, ext: str) -> str:
    stamp = when.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
    return f"{source_id}__{slug}__{stamp}__{sha256[:12]}.{ext}"


def canonical_datastore(resource_id: str, fields: list, records: list) -> bytes:
    """One stable JSON document: the hash moves only when the data do."""
    clean = []
    for rec in records:
        rec = {k: v for k, v in rec.items() if k != "_full_text"}
        clean.append(rec)
    clean.sort(key=lambda r: (r.get("_id") is None, r.get("_id", 0)))
    # The API's column order is deterministic and is itself data: a reorder should show.
    fields = [f for f in fields if f.get("id") != "_full_text"]
    doc = {"resource_id": resource_id, "fields": fields, "records": clean}
    text = json.dumps(doc, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return (text + "\n").encode("utf-8")


def fetch_datastore(opener: Opener, base: str, resource_id: str) -> bytes:
    records: list = []
    fields: list = []
    offset = 0
    total = None
    while True:
        res = ckan_call(
            opener,
            base,
            "datastore_search",
            {"resource_id": resource_id, "limit": PAGE_SIZE, "offset": offset, "sort": "_id"},
        )
        page = res.get("records") or []
        fields = res.get("fields") or fields
        records.extend(page)
        offset += len(page)
        total = res.get("total", total)
        if not page or (len(page) < PAGE_SIZE and total is None):
            break
        if total is not None and offset >= total:
            break
    ids = {r.get("_id") for r in records}
    if None in ids or len(ids) != len(records) or (total is not None and len(ids) != total):
        raise FetchError(
            f"datastore paging returned {len(records)} records, {len(ids)} distinct ids, "
            f"{total} declared"
        )
    return canonical_datastore(resource_id, fields, records)


def check_content(ext: str, body: bytes) -> None:
    """Refuse an answer that is plainly not the kind of file it should be (a 200 error page)."""
    if ext in ("zip", "xlsx") and not body.startswith(b"PK\x03\x04"):
        raise FetchError(f"answer is not a {ext} file (no PK header)")
    if ext != "html" and body[:512].lstrip().lower().startswith((b"<!doctype html", b"<html")):
        raise FetchError("unexpected HTML answer")


def load_previous(path: Path | None) -> dict[tuple[str, str], dict]:
    """Latest fetched row per (source id, resource id); later lines win."""
    latest: dict[tuple[str, str], dict] = {}
    if path is None or not path.exists():
        return latest
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if row.get("row") == "fetched":
            latest[(row["source_id"], row["resource_id"])] = row
    return latest


def source_meta(src: dict) -> dict:
    return {
        "licence": src.get("licence"),
        "attribution": src.get("attribution"),
        "terms_url": src.get("terms_url"),
        "terms_read": src.get("terms_read"),
    }


def collect(
    config: dict,
    out: Path,
    previous: dict[tuple[str, str], dict],
    opener: Opener = urllib.request.urlopen,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> tuple[list[dict], list[Path]]:
    REFUSING_HOSTS.clear()
    files_dir = out / "files"
    files_dir.mkdir(parents=True, exist_ok=True)
    rows: list[dict] = []
    changed_paths: list[Path] = []
    # One release tag per run, from the run's own clock, so a run that straddles midnight on the
    # last day of a month still names one release for all its files.
    run_release = "feeds-" + now().astimezone(UTC).strftime("%Y-%m")

    def add_fetched(
        src: dict,
        res_id: str,
        slug: str,
        url: str,
        ext: str,
        body: bytes,
        derived: str | None = None,
    ):
        when = now()
        sha = hashlib.sha256(body).hexdigest()
        prev = previous.get((src["id"], res_id))
        changed = prev is None or prev.get("sha256") != sha
        if changed:
            name = asset_name(src["id"], slug, when, sha, ext)
            release = run_release
            (files_dir / name).write_bytes(body)
            if files_dir / name not in changed_paths:
                changed_paths.append(files_dir / name)
        else:
            name = prev.get("asset_name")
            release = prev.get("release")
        rows.append(
            {
                "row": "fetched",
                "source_id": src["id"],
                "resource_id": res_id,
                "resource_slug": slug,
                "url": url,
                "fetched_at": when.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "http_status": 200,
                "size": len(body),
                "sha256": sha,
                "changed": changed,
                "asset_name": name,
                "release": release,
                **({"derived": derived} if derived else {}),
                **source_meta(src),
            }
        )

    def add_failed(src: dict, res_id: str | None, url: str | None, exc: Exception):
        rows.append(
            {
                "row": "failed",
                "source_id": src["id"],
                "resource_id": res_id,
                "url": url,
                "fetched_at": now().astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "http_status": getattr(exc, "status", None),
                "error": str(exc)
                if isinstance(exc, FetchError)
                else f"{type(exc).__name__}: {exc}",
                **source_meta(src),
            }
        )

    def add_skipped(src: dict, res_id: str | None, reason: str):
        rows.append(
            {
                "row": "skipped",
                "source_id": src["id"],
                "resource_id": res_id,
                "reason": reason,
                "fetched_at": now().astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
                **source_meta(src),
            }
        )

    for src in config["sources"]:
        if not src.get("collect"):
            add_skipped(src, None, src.get("skip_reason") or config["skip_reason"])
            continue
        try:
            package = package_show(opener, src["ckan_base"], src["package"])
            resources = package.get("resources") or []
            expected = src.get("expected_licence_id")
            if expected and package.get("license_id") != expected:
                # A relicensed package is not covered by the terms read on the recorded date.
                raise FetchError(
                    f"licence changed: package declares {package.get('license_id')!r}, "
                    f"terms were read for {expected!r}"
                )
        except Exception as exc:  # one source's fault must not stop the others
            add_failed(src, None, None, exc)
            continue
        for res in resources:
            res_id = "?"
            url = None
            try:
                res_id = res.get("id") or slugify(res.get("name", ""))
                # The id fragment keeps two same-named resources from sharing an asset name.
                id_part = re.sub(r"[^a-z0-9]", "", str(res_id).lower())[:8]
                slug = (
                    f"{slugify(res.get('name') or res_id)}-{id_part}"
                    if id_part
                    else slugify(res.get("name"))
                )
                url = urllib.parse.urljoin(src["ckan_base"], res.get("url") or "")
                if src["kind"] == "ckan-datastore":
                    if not res.get("datastore_active"):
                        add_skipped(src, res_id, "resource has no datastore table")
                        continue
                    url = urllib.parse.urljoin(src["ckan_base"], "datastore_search") + (
                        "?" + urllib.parse.urlencode({"resource_id": res_id})
                    )
                    body = fetch_datastore(opener, src["ckan_base"], res_id)
                    add_fetched(
                        src,
                        res_id,
                        slug,
                        url,
                        "json",
                        body,
                        derived="datastore_search, canonical JSON",
                    )
                else:
                    if src.get("resource_filter") == "gtfs-zip" and not looks_like_gtfs_zip(res):
                        add_skipped(src, res_id, "not a GTFS or zip resource")
                        continue
                    if not res.get("url"):
                        add_skipped(src, res_id, "resource has no download URL")
                        continue
                    _, body = http_get(url, opener)
                    check_content(extension_for(res), body)
                    add_fetched(src, res_id, slug, url, extension_for(res), body)
            except Exception as exc:  # one resource's fault must not stop the others
                add_failed(src, res_id, url, exc)
    return rows, changed_paths


def write_outputs(out: Path, rows: list[dict], changed_paths: list[Path]) -> None:
    with (out / "manifest.jsonl").open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, sort_keys=True, ensure_ascii=False) + "\n")
    releases = sorted({r["release"] for r in rows if r["row"] == "fetched" and r["changed"]})
    (out / "release.txt").write_text("".join(f"{r}\n" for r in releases[:1]), encoding="utf-8")
    (out / "changed.txt").write_text("".join(f"{p}\n" for p in changed_paths), encoding="utf-8")


def exit_code(rows: list[dict]) -> int:
    return 0 if any(r["row"] == "fetched" for r in rows) else 1


def main(argv: list[str] | None = None, opener: Opener = urllib.request.urlopen) -> int:
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--config", type=Path, default=here / "sources.json")
    ap.add_argument("--out", type=Path, required=True, help="work directory (created)")
    ap.add_argument("--previous", type=Path, default=None, help="previous manifest.jsonl")
    args = ap.parse_args(argv)

    config = json.loads(args.config.read_text(encoding="utf-8"))
    args.out.mkdir(parents=True, exist_ok=True)
    rows, changed = collect(config, args.out, load_previous(args.previous), opener)
    write_outputs(args.out, rows, changed)
    counts = {k: sum(1 for r in rows if r["row"] == k) for k in ("fetched", "skipped", "failed")}
    print(
        f"fetched={counts['fetched']} changed={len(changed)} "
        f"skipped={counts['skipped']} failed={counts['failed']}"
    )
    for r in rows:
        if r["row"] == "failed":
            print(f"FAILED {r['source_id']} {r.get('resource_id')}: {r['error']}", file=sys.stderr)
    return exit_code(rows)


if __name__ == "__main__":
    sys.exit(main())
