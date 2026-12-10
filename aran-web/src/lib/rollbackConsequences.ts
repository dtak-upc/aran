/**
 * What the rollback confirmation says a rollback does — and what it does not undo (audit J4-F18).
 *
 * Each project has a schema of its own, so a rollback reaches the project whose version it is and
 * no other; the dialog says so, so the typed confirmation is given knowing its reach.
 */
export function rollbackConsequences(targetVersion: number, activeVersion: number | null, restore = false): string[] {
  const becomes = `v${targetVersion}'s schema becomes this project's new active version${activeVersion !== null ? `; v${activeVersion} becomes historical` : ''}. This project's queries read it at once; other projects are not affected.`;
  if (restore) {
    // A restore moves forward to a version a rollback left behind: "rolled back" words would
    // describe the opposite move. A restore of the model's last promote makes that promote the
    // baseline again, so the incremental add is refused only for an earlier one.
    return [
      becomes,
      `Queries read the data copies v${targetVersion} recorded. A dataset refreshed since then reads that copy, not its newest, until the next rebuild and promote.`,
      `The integration model is not changed: the next rebuild compiles its alignments as they are now, whatever v${targetVersion} holds.`,
      `Unless v${targetVersion} is this project's last promote, its "Add without re-reading the others" is refused until the project rebuilds and promotes.`,
      "This project's materialized products go stale.",
    ];
  }
  return [
    becomes,
    `Queries go back to the data copies v${targetVersion} recorded. A dataset refreshed since then reads its older copy until the next rebuild and promote.`,
    'The integration model is not rolled back: its alignments are unchanged, so the next rebuild brings back what the rollback removed.',
    'Until the project rebuilds and promotes, its "Add without re-reading the others" is refused — its baseline is no longer the active schema.',
    "This project's materialized products go stale.",
  ];
}
