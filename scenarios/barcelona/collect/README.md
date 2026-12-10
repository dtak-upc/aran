# Open-feed collector

A small, standard-library-only Python script that takes dated copies of the open transport
feeds used by the Barcelona scenario and keeps a copy only when its content changed.

## What it fetches

- **Renfe** (CKAN at `data.renfe.com`): the Cercanias GTFS feed, the station lists and the
  hourly passenger-volume dataset. Download URLs are resolved at run time through the CKAN
  `package_show` call, never written into the configuration. Licence CC BY 4.0, attribution
  "Origen de los datos: Renfe Operadora", terms at <https://data.renfe.com/legal>.
- **Open Data BCN** (package `transports`): its file downloads are refused, so each datastore
  table is read through `datastore_search`, paged until complete, and stored as one canonical
  JSON file (records sorted, keys sorted) so the hash moves only when the data do. Licence
  CC BY 4.0, attribution "Font: Open Data BCN, Ajuntament de Barcelona", terms at
  <https://opendata-ajuntament.barcelona.cat/ca/condicions-us>.

`sources.json` lists every source with its licence, attribution, terms link and the date the
terms were read.

## Sources that are not collected

TMB, FGC, Tram (TBX and TBS), ATM, Bicing and AMB are listed in the configuration and in every
manifest as skipped. Their terms forbid copying or redistribution, state no licence, or have not
been read, so they wait for the publisher's written authorisation.

## Running it locally

```bash
python3 scenarios/barcelona/collect/collect_feeds.py --out ./collected
python3 scenarios/barcelona/collect/collect_feeds.py --out ./collected2 \
    --previous ./collected/manifest.jsonl
```

`--out` receives `manifest.jsonl` (one row per fetched file, skipped source or failed fetch),
`changed.txt` (paths of the files that changed against `--previous`) and `files/`. Asset names
are `<source-id>__<resource-slug>__<UTC yyyymmddTHHMMSSZ>__<sha256 first 12>.<ext>`. The exit
status is 0 when at least one source was fetched and 1 when every collected source failed. A
refusal (HTTP 401 or 403) is recorded and not retried; a network error is retried once.
Downloaded bytes are stored, never executed or opened.

## Tests

```bash
python -m pytest scenarios/barcelona/collect/tests -q
```

The tests use local fixtures only and make no network calls.
