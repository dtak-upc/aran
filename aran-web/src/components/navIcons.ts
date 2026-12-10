import {
  Boxes, Database, FileText, Folder, History, Home, Layers, Package, ScrollText, ShieldCheck, TerminalSquare,
  type LucideIcon,
} from 'lucide-react';
import type { NavIconKey } from '@/lib/navigation';

/** The drawn icon for each workspace page, shared by the rail and the command palette. */
export const NAV_ICONS: Record<NavIconKey, LucideIcon> = {
  home: Home, folder: Folder, database: Database, file: FileText, layers: Layers,
  history: History, boxes: Boxes, package: Package, terminal: TerminalSquare, shield: ShieldCheck, scroll: ScrollText,
};
