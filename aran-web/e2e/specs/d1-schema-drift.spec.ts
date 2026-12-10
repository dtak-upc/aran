import { test, expect, specUser } from '../fixtures';
import { EXPECTED } from '../data';

test.use(specUser('d1'));

// Every test builds on the state the one before it left: test 1 integrates and
// promotes, test 2 drifts the source, test 3 repairs it. `fullyParallel: true`
// would scatter them across workers and each would find a tenant that had never
// been set up.
test.describe.configure({ mode: 'serial' });

/**
 * D1 — schema drift.
 *
 * The defect this guards: re-bootstrapping a dataset used to clear its named
 * graph and write the new one unconditionally (`clearGraph` then `addTriples`,
 * no question asked), so a source whose columns moved orphaned every
 * `ModelMapping` that referenced the old IRIs, with no warning. The break
 * surfaced much later, as a compile-time "not an rdf:Property" or a DuckDB
 * binder error at query time.
 *
 * Until UI Tier C3 the drift trigger here was a dataset RENAME: the name seeded
 * every IRI, so renaming re-minted the whole source graph. Since C3 (UI-OD8) the
 * name is an immutable identifier and people rename the display label, which
 * re-mints nothing — test 2 now asserts exactly that. The drift a user reaches
 * through the UI is the real-world one instead (J2-F23): a new version of the
 * file in which a mapped column was renamed. The new version is checked BEFORE
 * it is attached and held for review, so the published schema keeps answering
 * while a person decides.
 *
 * Tests 2 and 3 were rewritten in UI Tier C3 without a live stack (the new-version flow and the
 * label): their first `make e2e` run is their first observation, so treat a failure there as
 * "the test is probably wrong" until proven otherwise, and check the notes on each step first.
 */

/** `EXPECTED.acmTitles` is a readonly tuple under `as const`; copy to use `includes`. */
const ACM_TITLES: string[] = [...EXPECTED.acmTitles];

/**
 * The join's answer, derived from the corpus rather than pasted — same basis as
 * B1: every ACM row's `author_ref` is a key `researchers.csv` defines, so the
 * join drops nothing and fans nothing out.
 */
const acmPairs = EXPECTED.authorPairs.filter(([title]) => ACM_TITLES.includes(title));

test('an unchanged source re-bootstraps without interrupting anyone', async ({
  journey, alignments, workbench, datasets, drift,
}) => {
  await test.step('Load two sources: papers and researchers', async () => {
    await journey.bootstrapSources({
      project: 'd1-proj',
      repo: 'd1-files',
      sources: [
        { name: 'acm', file: 'acm_papers.csv' },
        { name: 'researchers', file: 'researchers.csv' },
      ],
    });
  });

  await test.step('Link each paper to its author', async () => {
    // A join gives us ACCEPTED mappings that point INTO acm's source graph. Without
    // them the later drift would be real but harmless, and the gate would correctly
    // decline to fire — so this is what makes tests 2 and 3 able to fail at all.
    await alignments.goto();
    await alignments.selectProject('d1-proj');
    await alignments.selectSources('acm', 'researchers');
    await alignments.addAlignment({
      leftProp: 'author_ref', rightProp: 'rid',
      label: 'authorKey', kind: 'join', relationship: 'hasAuthor',
    });
  });
  await test.step('Integrate the two sources into one schema', async () => {
    await alignments.integrate();
  });

  await test.step('Publish the integrated schema', async () => {
    await alignments.promote();
  });

  const { acmClass, researchersClass } = await test.step('Open the query workbench and find the integrated classes', async () => {
    // Baseline the query BEFORE any drift, so tests 2 and 3 have a known-good
    // answer to compare against rather than asserting a shape in isolation.
    await workbench.goto();
    const classNames = await workbench.waitForCatalogClasses();
    const acmClass = classNames.find((n) => /acm/i.test(n));
    const researchersClass = classNames.find((n) => /researcher/i.test(n));
    expect(acmClass, `no acm-ish class in catalog: ${classNames.join(', ')}`).toBe('Int_acm');
    expect(researchersClass, `no researchers-ish class: ${classNames.join(', ')}`).toBe('Int_researchers');
    return { acmClass, researchersClass };
  });

  await test.step('Run a query and note its answer as the baseline', async () => {
    await workbench.run(
      `SELECT ${acmClass}.title, ${researchersClass}.full_name ` +
      `FROM ${acmClass} -[hasAuthor]-> ${researchersClass}`,
    );
    expect(await workbench.rows()).toHaveLength(acmPairs.length);
  });

  await test.step('Re-read the schema of a source nobody has touched — nothing has drifted', async () => {
    // Now the actual claim: re-bootstrapping a source nobody has touched is a
    // no-op decision. The first bootstrap recorded a fingerprint; this one matches
    // it, so the gate never opens and the write proceeds.
    await datasets.goto();
    await drift.openLocalGraph('acm');
    await drift.reBootstrapExpectingApply();
    await drift.closeLocalGraph();

    await drift.waitForStatus('acm', 'Ready');
  });
});

test('a new label re-mints nothing; a new version that renames a mapped column is held for review', async ({
  datasets, drift, workbench,
}) => {
  await test.step('Give the dataset a display label', async () => {
    await datasets.goto();
    // UI-OD8: the label is what a person renames. The identifier — and every IRI minted from it
    // — stays, so a re-read of the untouched file must find nothing to report.
    await drift.relabel('acm', 'ACM papers (quarterly export)');
  });

  await test.step('Re-read the schema: a label changed no IRI, so nothing has drifted', async () => {
    await drift.openLocalGraph('acm');
    await drift.reBootstrapExpectingApply();
    await drift.closeLocalGraph();
    await drift.waitForStatus('acm', 'Ready');
  });

  await test.step('Upload a new version in which the mapped author_ref column is renamed', async () => {
    // acm_papers_v2.csv is acm_papers.csv with author_ref renamed to author_id, row for row: the
    // join to researchers uses author_ref, so applying this version would break it.
    await drift.uploadNewVersion('acm', 'acm_papers_v2.csv');
  });

  await test.step('See the new version held for review, not applied and not failed', async () => {
    // DRIFTED, not FAILED: nothing went wrong and there is nothing to retry — a decision waits.
    await drift.waitForStatus('acm', 'SCHEMA DRIFT');
  });

  await test.step('Review the held version from the row: the rename would break what depends on it', async () => {
    await drift.reviewChanges('acm');
    // The verdict has to name the severity, not merely report that something moved: the whole
    // point of the impact analysis is that a change nobody mapped is INFO and this one is not.
    expect(await drift.verdict()).toContain('BREAKING');
    expect(await drift.verdictReason()).toContain('break');

    // One column gone and one arrived is ONE finding — a proposed rename — not a removal plus an
    // addition. If COLUMN_RENAMED is missing and COLUMN_REMOVED appears, the 1:1 pairing (or the
    // iterator keying that matches the classes first) has regressed.
    const kinds = await drift.impactKinds();
    expect(kinds, `impact kinds were: ${kinds.join(', ')}`).toContain('COLUMN_RENAMED');
    expect(kinds).not.toContain('COLUMN_REMOVED');
  });

  await test.step('Decide later: the version stays held', async () => {
    // The regression guard for the original defect: nothing was written, and declining writes
    // nothing either.
    await drift.keepCurrentSchema();
    expect(await drift.statusBadge('acm')).toBe('SCHEMA DRIFT');
  });

  const { acmClass, researchersClass } = await test.step('Confirm the published schema is still intact', async () => {
    // And the part that actually mattered — the held version was never attached, so the query
    // that worked in test 1 still reads the old copy through the old graph. An assertion that
    // only checked the badge would pass even if the write had gone ahead.
    await workbench.goto();
    const classNames = await workbench.waitForCatalogClasses();
    const acmClass = classNames.find((n) => /acm/i.test(n));
    const researchersClass = classNames.find((n) => /researcher/i.test(n));
    expect(acmClass, `catalog lost its acm class: ${classNames.join(', ')}`).toBeDefined();
    return { acmClass, researchersClass };
  });

  await test.step('Run the same query again — it still answers', async () => {
    await workbench.run(
      `SELECT ${acmClass}.title, ${researchersClass}.full_name ` +
      `FROM ${acmClass} -[hasAuthor]-> ${researchersClass}`,
    );
    expect(await workbench.rows()).toHaveLength(acmPairs.length);
  });
});

test('repairing the rename repoints the mappings and applies the held version', async ({
  datasets, drift,
}) => {
  await test.step('Review the held version again', async () => {
    await datasets.goto();
    await drift.reviewChanges('acm');
  });

  await test.step('See that the panel offers to repoint what the rename broke', async () => {
    // A proposed column rename carries its replacement, so the panel must offer to repoint
    // rather than only reporting the damage. If this is false the repair path is unreachable and
    // the only remaining option is "apply anyway", which leaves the mappings dangling.
    expect(await drift.offersRepair()).toBe(true);
  });

  await test.step('Repair the mappings and apply the new version', async () => {
    await drift.repairAndApply();
  });

  await test.step('Wait for the source to come back to a ready graph', async () => {
    // The held version is now attached and bootstrapped; the row leaves DRIFTED once the apply
    // job lands, which is why this waits rather than reading the badge once.
    await drift.waitForStatus('acm', 'Ready');
  });

  await test.step('Re-read the schema once more: nothing is left to repair', async () => {
    // A second check now finds nothing: applying advanced the baseline to the shape that is
    // actually live. If the fingerprint had been recorded at check time rather than after
    // applying, this would report drift against a schema that was never installed.
    await drift.openLocalGraph('acm');
    await drift.reBootstrapExpectingApply();
    await drift.closeLocalGraph();
  });

  // NOTE, deliberately not asserted here: the OQL query from tests 1 and 2 does NOT work at this
  // point, and should not. Repair repoints the MAPPINGS, and flags the model `rebuildRequired`,
  // but the promoted integrated graph still holds material derived from the old column until it
  // is recompiled. Asserting the query works here would be asserting a bug. The
  // re-integrate/promote loop is B5's territory; what this test owns is that the repair happened.
});
