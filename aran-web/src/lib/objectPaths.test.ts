import { describe, expect, it } from 'vitest';
import { classPath, datasetPath, productPath, projectPath, repositoryPath, repositorySheetPath } from './objectPaths';

describe('objectPaths', () => {
  it('spells each object route the pages route on', () => {
    expect(classPath('Int_venue')).toBe('/classes/Int_venue');
    expect(datasetPath('ds-acm')).toBe('/datasets/ds-acm');
    expect(datasetPath('ds-acm', 'used-by')).toBe('/datasets/ds-acm?tab=used-by');
    expect(productPath('p1')).toBe('/products/p1');
    expect(repositoryPath('r1')).toBe('/repositories/r1');
    expect(repositorySheetPath('r1')).toBe('/repositories?repo=r1');
    expect(projectPath('p1')).toBe('/projects?project=p1');
  });

  it('encodes the id, so a stray character cannot change the route', () => {
    expect(datasetPath('a/b?c')).toBe('/datasets/a%2Fb%3Fc');
    expect(projectPath('a&b')).toBe('/projects?project=a%26b');
  });
});
