import React from 'react';
import { ACCESS_MODE_COPY } from '@/lib/productAccessMode';
import { Chip, type ChipTone } from '@/components/ui/Chip';
import type { DataProductStatus, ProductAccessMode } from '@/services/types';

/**
 * A product's two chips — its lifecycle and how it is read — shared by the products list, the
 * product page and a cube's row (UI Tier C1), so the three cannot drift apart.
 */
// On the skin's tokens through the one Chip (review of C1, D2): the palette's -400 shades on a 15%
// tint read below WCAG AA on the light Field Notes skin, and since C1 this chip is on the dataset,
// class and repository pages too. Each token has a light and a dark value chosen for contrast
// (index.css), held by tokenContrast.test.ts.
const STATUS_TONES: Record<DataProductStatus, ChipTone> = {
  DRAFT: 'neutral',
  MATERIALIZING: 'primary',
  READY: 'success',
  STALE: 'warning',
  FAILED: 'error',
};

export const StatusBadge: React.FC<{ status: DataProductStatus; testId?: string; title?: string }> = ({ status, testId, title }) => (
  <Chip data-testid={testId} title={title} tone={STATUS_TONES[status]}>
    {status}
  </Chip>
);

const ACCESS_MODE_TONES: Record<ProductAccessMode, ChipTone> = {
  // Deliberately as understated as DRAFT's status style — MATERIALIZED is the unmarked,
  // default case; VIRTUAL is the one that needs to catch the eye.
  MATERIALIZED: 'neutral',
  VIRTUAL: 'primary',
};

/* What the chip SAYS: "Materialized", the word the create dialog uses, so the list does not
   name a second kind of product (it said "Snapshot" once). The words live in
   ACCESS_MODE_COPY so the dialog, the list and the detail cannot drift apart (J6-F2). */
export const AccessBadge: React.FC<{ mode: ProductAccessMode }> = ({ mode }) => (
  <Chip data-testid="product-access-badge" title={ACCESS_MODE_COPY[mode].title} tone={ACCESS_MODE_TONES[mode]} shape="pill" asWritten>
    {ACCESS_MODE_COPY[mode].label}
  </Chip>
);
