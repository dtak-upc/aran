import { describe, expect, it } from 'vitest';
import { rollbackConsequences } from './rollbackConsequences';

describe('rollbackConsequences (J4-F18, review UA5)', () => {
  it('says a rollback reaches this project only, and no longer speaks of a guard across projects', () => {
    const text = rollbackConsequences(1, 2).join(' ');
    expect(text).toContain('other projects are not affected');
    expect(text).not.toContain('another project');
    expect(text).not.toContain("Every project's queries");
  });

  it('names the version that becomes historical, and none when nothing is active', () => {
    expect(rollbackConsequences(1, 2)[0]).toContain('v2 becomes historical');
    expect(rollbackConsequences(1, null)[0]).not.toContain('historical');
  });

  it('keeps saying what it does not roll back', () => {
    expect(rollbackConsequences(1, 2).join(' ')).toContain('The integration model is not rolled back');
  });

  it('says that queries go back to the data copies the version recorded', () => {
    expect(rollbackConsequences(3, 5)).toContain(
      'Queries go back to the data copies v3 recorded. A dataset refreshed since then reads its older copy until the next rebuild and promote.',
    );
  });

  it('words a restore of a newer version as a restore, never as a rollback', () => {
    const text = rollbackConsequences(3, 2, true).join(' ');
    expect(text).not.toMatch(/roll(ed)? ?back/i);
    expect(text).toContain('The integration model is not changed');
    expect(text).toContain('Queries read the data copies v3 recorded.');
    expect(text).toContain("v3's schema becomes this project's new active version; v2 becomes historical.");
  });
});
