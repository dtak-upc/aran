import type { Dataset } from '@/services/types'

/** What a screen calls a dataset: its label when it has one, its identifier otherwise. */
export function datasetShownName(d: Pick<Dataset, 'name' | 'displayLabel'>): string {
  const label = d.displayLabel?.trim()
  return label ? label : d.name
}
