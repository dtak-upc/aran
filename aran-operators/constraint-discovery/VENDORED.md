# Vendored research code

The packages `edu.upc.lima`, `edu.upc.lattice`, `edu.upc.data`, and `edu.upc.utils` in this
module are a vendored copy of the DTAK constraint-discovery research codebase (LIMA lattice
scheduler). They keep their own dataset/schema model (`CSVDataset`, `Schema`) rather than
Aran's domain types.

Rules of engagement:

- The only supported entry point is `edu.upc.dtak.aran.operators.constraintdiscovery.ConstraintDiscoveryOperator`,
  which adapts Aran datasets into `CSVDataset` and drives `edu.upc.lima.Scheduler`.
- Treat the vendored packages as read-only: upstream fixes should land in the research repo
  first and be re-vendored, so the copies don't fork.
- **The copies have nevertheless been edited locally, and pretending otherwise makes the next
  re-vendor harder, not easier.** 2026-08-27 (audit CONSTRAINT_DISCOVERY-8) removed code no
  caller reached: `Lattice.supersets`/`subsets`/`fetchSupersets`/`getFrom` (and `Node.getFrom`),
  `CSVDataset.get`, `PredSet.get`, and the whole `Scheduler.ar` mode — a `static boolean ar=false`
  nothing ever set, whose branches were dead by construction (including a ternary with identical
  arms) — plus the `System.gc()` inside the lattice search loop and the locals left unread by an
  abandoned `logProbDist` criterion. Nothing that runs changed: `edu.upc.lima.
  ConstraintDiscoveryTest` exercises the algorithm and is unmodified.
- **`CSVDataset` reads CSV with Apache commons-csv instead of javacsv** (2026-12). javacsv is
  LGPL and shipped in the product image for this one class with no notice; commons-csv is
  Apache-2.0. The format reproduces the javacsv defaults
  the class relied on: `"` as the text qualifier, doubled quotes as its escape, surrounding
  whitespace trimmed, empty lines skipped, the first record read as the header, and a quote left
  open at the end of the file read to the end. `edu.upc.data.dataset.CSVDatasetParsingTest`
  recorded the header names, the column types and every cell against javacsv before the swap and
  passes unchanged after it. Four differences remain. Text after a closing quote (`"a" b`) now
  fails the read, where javacsv dropped the text silently, so discovery reports
  `DISCOVERY_FAILED` for such a file. Every Unicode whitespace character at a cell's edges (a
  form feed, a vertical tab, U+001C to U+001F, U+2003, U+3000) is now trimmed, where javacsv
  trimmed only spaces and tabs; this reaches the wrapper-output path too, so string cells that
  differ only by such padding now compare equal. A tab ending a file with no final newline is
  now trimmed, where javacsv kept it. javacsv also refused a single cell over 100,000
  characters, and commons-csv reads it. The test pins the first three. A re-vendor must carry this change across.
- Long-term intent (from the 2026-07 health audit): repackage under
  `edu.upc.dtak.aran.operators.constraintdiscovery.vendored.*` so the module has a single
  package root. Deferred because it is a large mechanical rename touching the module's tests.
