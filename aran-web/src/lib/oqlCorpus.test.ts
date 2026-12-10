import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { generatedOqlCorpus } from './oqlCorpus';

/**
 * The checked-in corpus is exactly what the UI's writers produce today. The query engine's
 * `FrontendOqlCorpusTest` parses the file; this keeps the file honest. Regenerate with
 * `UPDATE_OQL_CORPUS=1 npx vitest run src/lib/oqlCorpus.test.ts`.
 */
const FILE = new URL('./oqlCorpus.generated.json', import.meta.url);

describe('the cross-language OQL corpus (audit §4.5)', () => {
  it('matches what the workbench writes — the file the Java parser test reads', () => {
    const generated = `${JSON.stringify(generatedOqlCorpus(), null, 2)}\n`;
    if (process.env.UPDATE_OQL_CORPUS === '1') writeFileSync(FILE, generated);
    expect(readFileSync(FILE, 'utf8')).toBe(generated);
  });

  it('covers every writer: start examples, completions, the path tool, the builder, and Format over each', () => {
    const sources = generatedOqlCorpus().map((e) => e.source);
    for (const prefix of ['start example', 'completion', 'path tool', 'builder', '→ Format']) {
      expect(sources.some((s) => s.includes(prefix)), prefix).toBe(true);
    }
  });
});
