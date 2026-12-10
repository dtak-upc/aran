import React from 'react';
import { Chip, type ChipTone } from './ui/Chip';

type ChipType = 'object' | 'class' | 'datatype' | 'integrated';

interface OChipProps {
  label: string;
  type?: ChipType;
}

const TONES: Record<ChipType, ChipTone> = {
  object: 'info',
  class: 'primary',
  datatype: 'warning',
  integrated: 'success',
};

export const OChip: React.FC<OChipProps> = ({ label, type = 'object' }) => (
  <Chip tone={TONES[type]}>{label}</Chip>
);
