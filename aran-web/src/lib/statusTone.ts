import type { ChipTone } from '@/components/ui/chipTones'

/**
 * What colour a dataset's lifecycle state is (D2). The list's row badge and the dataset page's
 * header chip both read this, so they cannot disagree: ready is success, being read is info, a
 * drift needs a decision (warning), a failure is error.
 */
export const DATASET_STATUS_TONE: Record<string, ChipTone> = {
  READY: 'success',
  PENDING: 'info',
  DRIFTED: 'warning',
  FAILED: 'error',
}
