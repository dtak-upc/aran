#!/usr/bin/env python3
"""Build the seminar scenario of demo/seminar in a running development stack, for real.

Everything goes through Aran's REST API as a signed-in person, the way the web client does it:
a project, a file repository, the three uploads (bootstrapped and profiled by the server), their
enrolment, the walkthrough's alignments, a compile and its promote, the walkthrough's denial
constraints, and data products; then the demo Postgres of the compose file's `demo` profile, one
schema read live and joined into the model, one table copied. Nothing is written to a database or a lake directly, so what
this leaves is what a person who followed docs-site's walkthrough would have.

Each step looks for what it would create and skips it when it is there, so a second run adds
nothing and a run that stopped halfway continues.

Standard library only: scripts/startup.sh runs this with whatever python3 is on the PATH.

    python3 scripts/dev-sample-data.py            # as demo / demo against the dev ports
    python3 scripts/dev-sample-data.py --help
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

SEMINAR = Path(__file__).resolve().parent.parent / "demo" / "seminar"

PROJECT = ("Research publications",
           "Sample data: two paper sources and researcher profiles, integrated.")
REPOSITORY = ("Sample files", "The files of demo/seminar.")

# name, file, media type, description
DATASETS = [
    ("acm", "acm_papers.csv", "text/csv", "ACM Digital Library papers (CSV)."),
    ("semantic", "semantic_papers.json", "application/json", "Semantic Scholar papers (JSON)."),
    ("researchers", "researchers.json", "application/json", "Researcher profiles (JSON)."),
]

# The demo Postgres of docker-compose.yml's `demo` profile (demo/seminar/source-db): repository
# name, description, schema, read live or copied, and its tables with a description each. A live
# table is registered and read at query time; a copied one is imported into the lake.
RELATIONAL = [
    ("Funding agency (Postgres)", "The funding schema of the demo Postgres, read live.",
     "funding", True, [
         ("project_member", "Who works on which funded project (live Postgres table)."),
         ("project", "Funded projects with programme, years and budget (live Postgres table)."),
     ]),
    ("University registry (Postgres)", "The registry schema of the demo Postgres, copied into the lake.",
     "registry", False, [
         ("publication", "The university's publication registry (copied from Postgres)."),
     ]),
]
# The tables that join the integration model. The registry copy stays outside it on purpose: a
# registered dataset no schema reads yet is a state worth having on screen.
RELATIONAL_ENROLLED = ["project_member", "project"]
RELATIONAL_ALIGNMENTS = [
    ("project_member", "person_ref", "researchers", "researcher_id", "join", "authorId|isResearcher|forward"),
    ("project_member", "project_code", "project", "project_code", "join", "projectCode|ofProject|forward"),
]
RELATIONAL_PRODUCTS = [
    ("funded_researchers", "Who works on which funded project, across Postgres and files.", "VIRTUAL",
     "SELECT Int_project.project_title, Int_project.programme, Int_project_member.role, "
     "Int_researchers.full_name, Int_researchers.affiliation "
     # A join is followed from either side, so one path reaches all three classes.
     "FROM Int_project -[ofProject]-> Int_project_member -[isResearcher]-> Int_researchers"),
]

# The walkthrough's Step 5 tables: left dataset, left label, right dataset, right label, kind,
# integrated label. A join's label is packed `label|relationship|direction`, as the Align form
# posts it.
ALIGNMENTS = [
    ("acm", "acm", "semantic", "semantic", "class", "IPaper"),
    ("acm", "paper_id", "semantic", "doi", "datatype", "pid"),
    ("acm", "title", "semantic", "title", "datatype", "title"),
    ("acm", "year", "semantic", "year", "datatype", "year"),
    ("acm", "author_id", "semantic", "authors", "datatype", "authorId"),
    ("acm", "author_id", "researchers", "researcher_id", "join", "authorId|hasAuthor|forward"),
]

# The walkthrough's Step 8, by the integrated class's name.
CONSTRAINTS = {
    "IPaper": [
        "year >= 1990",
        "year <= 2030",
        "pid IS NOT NULL",
        "authorId IS NOT NULL",
        "citation_count IS NULL OR citation_count >= 0",
    ],
    "Int_researchers": [
        "h_index >= 0",
        "authorId IS NOT NULL",
        "full_name IS NOT NULL",
    ],
}

# name, description, access mode, OQL
PRODUCTS = [
    ("papers_with_authors", "Every paper with its authors and their affiliations.", "MATERIALIZED",
     "SELECT IPaper.title, IPaper.year, Int_researchers.full_name, Int_researchers.affiliation "
     "FROM IPaper -[hasAuthor]-> Int_researchers"),
    ("papers_per_affiliation", "Paper count per affiliation, computed at read time.", "VIRTUAL",
     "SELECT Int_researchers.affiliation, COUNT(*) AS paper_count "
     "FROM IPaper -[hasAuthor]-> Int_researchers GROUP BY Int_researchers.affiliation"),
]


class Refused(Exception):
    def __init__(self, status: int, body: str):
        super().__init__(f"HTTP {status}: {body[:600]}")
        self.status = status


class Aran:
    def __init__(self, api: str, auth: str, username: str, password: str):
        self.api = api.rstrip("/")
        form = urllib.parse.urlencode({
            # aran-cli: the realm's public client for scripted sign-ins. The web client's own
            # has direct grants off.
            "grant_type": "password", "client_id": "aran-cli",
            "username": username, "password": password,
        }).encode()
        try:
            with urllib.request.urlopen(f"{auth.rstrip('/')}/protocol/openid-connect/token", form) as r:
                self.token = json.load(r)["access_token"]
        except urllib.error.HTTPError as e:
            raise SystemExit(f"Could not sign in as {username}: HTTP {e.code} {e.read().decode()[:300]}")

    def _send(self, method: str, path: str, data: bytes | None, content_type: str | None) -> Any:
        headers = {"Authorization": f"Bearer {self.token}"}
        if content_type:
            headers["Content-Type"] = content_type
        request = urllib.request.Request(self.api + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=600) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            raise Refused(e.code, e.read().decode(errors="replace")) from None
        return json.loads(raw) if raw else None

    def get(self, path: str) -> Any:
        return self._send("GET", path, None, None)

    def post(self, path: str, body: Any = None) -> Any:
        return self._send("POST", path, None if body is None else json.dumps(body).encode(),
                          "application/json")

    def patch(self, path: str, body: Any) -> Any:
        return self._send("PATCH", path, json.dumps(body).encode(), "application/json")

    def upload(self, path: str, metadata: dict, file: Path, media_type: str) -> Any:
        boundary = uuid.uuid4().hex
        parts = [
            (f'--{boundary}\r\nContent-Disposition: form-data; name="dataset"\r\n'
             f"Content-Type: application/json\r\n\r\n{json.dumps(metadata)}\r\n").encode(),
            (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
             f'filename="{file.name}"\r\nContent-Type: {media_type}\r\n\r\n').encode(),
            file.read_bytes(),
            f"\r\n--{boundary}--\r\n".encode(),
        ]
        return self._send("POST", path, b"".join(parts), f"multipart/form-data; boundary={boundary}")

    def wait(self, job_id: str, what: str, timeout: float = 600.0) -> dict:
        deadline = time.monotonic() + timeout
        while True:
            job = self.get(f"/api/jobs/{job_id}")
            if job["status"] == "SUCCEEDED":
                return job
            if job["status"] in ("FAILED", "CANCELLED"):
                raise SystemExit(f"{what} {job['status']}: {job.get('errorCode')} {job.get('errorMessage')}")
            if time.monotonic() > deadline:
                raise SystemExit(f"{what} was still {job['status']} after {timeout:.0f}s")
            time.sleep(1)


def say(done: bool, text: str) -> None:
    print(("  + " if done else "  = ") + text, flush=True)


def main() -> None:
    args = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    args.add_argument("--api", default="http://localhost:8081", help="the backend (default: %(default)s)")
    args.add_argument("--auth", default="http://localhost:8080/realms/aran",
                      help="the Keycloak realm (default: %(default)s)")
    args.add_argument("--sources-host", default="localhost",
                      help="the demo Postgres as the backend reaches it (default: %(default)s)")
    args.add_argument("--sources-port", type=int, default=5434)
    args.add_argument("--username", default="demo")
    args.add_argument("--password", default="demo")
    opts = args.parse_args()
    aran = Aran(opts.api, opts.auth, opts.username, opts.password)

    # ── project and repository ──────────────────────────────────────────────
    project = next((p for p in aran.get("/api/projects")
                    if p["name"] == PROJECT[0] and p.get("myRole") in ("ADMIN", "EDITOR")), None)
    say(project is None, f"project '{PROJECT[0]}'")
    if project is None:
        project = aran.post("/api/projects", {"name": PROJECT[0], "description": PROJECT[1]})
    base = f"/api/projects/{project['id']}"

    repository = next((r for r in aran.get(f"{base}/repositories") if r["name"] == REPOSITORY[0]), None)
    say(repository is None, f"repository '{REPOSITORY[0]}'")
    if repository is None:
        repository = aran.post(f"{base}/repositories", {
            "type": "FILE_SYSTEM", "name": REPOSITORY[0], "description": REPOSITORY[1]})
    datasets_path = f"{base}/repositories/{repository['id']}/datasets"

    # ── uploads: the server bootstraps and profiles each as one job ───────────
    existing = {d["name"]: d for d in aran.get(datasets_path)}
    dataset_ids: dict[str, str] = {}
    for name, file, media_type, description in DATASETS:
        say(name not in existing, f"dataset '{name}' ({file})")
        if name in existing:
            dataset_ids[name] = existing[name]["id"]
            continue
        created = aran.upload(datasets_path, {"name": name, "description": description},
                              SEMINAR / file, media_type)
        dataset_ids[name] = created["id"]
        if created.get("bootstrapJobId"):
            aran.wait(created["bootstrapJobId"], f"bootstrap of '{name}'")

    # ── the demo Postgres: one schema read live, one table copied ────────────────
    alignments, products = list(ALIGNMENTS), list(PRODUCTS)
    repositories = {r["name"]: r for r in aran.get(f"{base}/repositories")}
    relational_ready = True
    for name, description, schema, federated, tables in RELATIONAL:
        repo = repositories.get(name)
        if repo is None:
            body = {"type": "RELATIONAL_DB", "name": name, "description": description,
                    "engine": "POSTGRESQL", "host": opts.sources_host, "port": opts.sources_port,
                    "database": "demo_sources", "username": "aran_reader",
                    "password": "aran_reader", "schema": schema, "federated": federated}
            probe = aran.post(f"{base}/repositories/test-connection", body)
            if not probe.get("success"):
                relational_ready = False
                print(f"  ! skipped '{name}': {probe.get('message')} Start it with "
                      "`docker compose --profile demo up -d demo-sources` and run this again.")
                continue
            repo = aran.post(f"{base}/repositories", body)
        say(name not in repositories, f"repository '{name}'")
        tables_path = f"{base}/repositories/{repo['id']}/datasets"
        present = {d["name"]: d for d in aran.get(tables_path)}
        for table, table_description in tables:
            say(table not in present, f"dataset '{table}' ({'read live' if federated else 'copied'})")
            if table in present:
                created = present[table]
            elif federated:
                created = aran.post(tables_path, {"name": table, "description": table_description})
            else:
                created = aran.post(f"{tables_path}/import", {"tableName": table})
            if created.get("bootstrapJobId") and table not in present:
                aran.wait(created["bootstrapJobId"], f"bootstrap of '{table}'")
            if table in RELATIONAL_ENROLLED:
                dataset_ids[table] = created["id"]
    if relational_ready:
        alignments += RELATIONAL_ALIGNMENTS
        products += RELATIONAL_PRODUCTS

    # ── enrolment and alignments ───────────────────────────────────────────
    model = aran.get(f"{base}/model")
    enrolled = {s["datasetId"] for s in model["sources"]}
    for name, dataset_id in dataset_ids.items():
        say(dataset_id not in enrolled, f"'{name}' enrolled in the model")
        if dataset_id not in enrolled:
            aran.post(f"{base}/model/sources", {"datasetId": dataset_id})

    nodes: dict[str, list[dict]] = {
        name: aran.get(f"/api/graph/source/{dataset_id}")["nodes"]
        for name, dataset_id in dataset_ids.items()}

    def node(dataset: str, label: str, kind: str) -> str:
        wanted = "class" if kind == "class" else "datatype"
        found = [n["iri"] for n in nodes[dataset] if n["label"] == label and n["type"] == wanted]
        if len(found) != 1:
            raise SystemExit(f"'{dataset}' has {len(found)} {wanted} nodes labelled '{label}'")
        return found[0]

    have = {(m["kind"].lower(), m["sourceIri"], m["targetIri"]) for m in model["mappings"]}
    changed_model = False
    for left, left_label, right, right_label, kind, label in alignments:
        source, target = node(left, left_label, kind), node(right, right_label, kind)
        missing = (kind, source, target) not in have
        say(missing, f"{kind} alignment {left}.{left_label} ↔ {right}.{right_label} as '{label.split('|')[0]}'")
        if missing:
            aran.post(f"{base}/model/mappings", {
                "kind": kind, "sourceIri": source, "targetIri": target, "label": label})
            changed_model = True

    # ── compile and promote ────────────────────────────────────────────────
    model = aran.get(f"{base}/model")
    live = model.get("activeVersion") is not None
    draft = model.get("latestDraftRun")
    if live and not changed_model and not model["model"].get("rebuildRequired"):
        say(False, "an active schema")
    else:
        # A draft a stopped run left behind is promoted as it is; anything else compiles first.
        run_id = draft.get("runId") if draft and not changed_model else None
        if run_id is None:
            say(True, "compile the integration model (this can take a minute)")
            job = aran.wait(aran.post(f"{base}/model/compile")["jobId"], "compile")
            run_id = (job.get("result") or {}).get("integrationRunId")
            if not run_id:
                raise SystemExit("the compile finished without naming its run; its result has "
                                 f"{sorted(job.get('result') or {})}")
        promoted = aran.post(f"{base}/model/runs/{run_id}/promote")
        say(True, f"promote schema version {promoted.get('versionNumber')}")

    # ── denial constraints, on the integrated classes the promote made live ────
    project_id = urllib.parse.quote(project["id"])
    catalog = aran.post("/api/operators/query-engine/invoke", {
        "operation": "catalog", "parameters": {"projectId": project["id"]}})
    classes = _class_iris(catalog)
    model = aran.get(f"{base}/model")
    stored = {(c["classIri"], c["expression"]): c for c in model["constraints"]}
    for class_name, expressions in CONSTRAINTS.items():
        class_iri = classes.get(class_name)
        if class_iri is None:
            raise SystemExit(f"the active schema has no class '{class_name}': it has {sorted(classes)}")
        for expression in expressions:
            row = stored.get((class_iri, expression))
            say(row is None or not row.get("enforced"), f"rule on {class_name}: {expression}")
            if row is None:
                row = aran.post(f"{base}/model/constraints", {"classIri": class_iri, "expression": expression})
            if not row.get("enforced"):
                aran.patch(f"{base}/model/constraints/{row['id']}", {"enforced": True})

    # ── data products ────────────────────────────────────────────────────
    stored_products = {p["name"] for p in aran.get(f"{base}/products")}
    for name, description, access_mode, oql in products:
        say(name not in stored_products, f"{access_mode.lower()} product '{name}'")
        if name in stored_products:
            continue
        product = aran.post(f"{base}/products", {
            "name": name, "description": description, "oql": oql, "accessMode": access_mode})
        if access_mode == "MATERIALIZED":
            started = aran.post(f"{base}/products/{product['id']}/materialize")
            aran.wait(started["jobId"], f"build of '{name}'")

    print(f"Sample data is ready in the project '{PROJECT[0]}' (handle {project.get('handle')}, id {project_id}).")


def _class_iris(catalog: Any) -> dict[str, str]:
    """Integrated class name to IRI, from the query engine's catalog payload."""
    data = catalog.get("data", catalog) if isinstance(catalog, dict) else {}
    payload = data.get("catalog", data)
    if isinstance(payload, str):
        payload = json.loads(payload)
    return {c["name"]: c["iri"] for c in payload.get("classes", [])}


if __name__ == "__main__":
    try:
        main()
    except Refused as refused:
        sys.exit(f"Aran refused a step: {refused}")
    except urllib.error.URLError as down:
        sys.exit(f"Could not reach the stack: {down.reason}")
