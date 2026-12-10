import { WORKSPACE_NAV, type NavIconKey } from './navigation';

/**
 * The command palette's page destinations and their matching, out of the component so they are
 * asserted without a DOM (and the component file stays component-only). Objects — datasets,
 * classes, products — are `lib/paletteSearch.ts`'s (C4, UI audit J8-F17). `keywords` are the
 * words people type for a destination that are not its name (J7-F20: "users" and "tokens" found
 * nothing).
 */
export interface PaletteCommand {
  label: string;
  hint: string;
  to: string;
  keywords?: string;
  icon: NavIconKey;
}

export function paletteCommands(isOwner: boolean): PaletteCommand[] {
  const nav: PaletteCommand[] = WORKSPACE_NAV.map(({ label, hint, icon, to, keywords }) => ({ label, hint, icon, to, keywords }));
  if (isOwner) {
    nav.push({
      label: 'Administration',
      hint: 'owners only',
      icon: 'shield',
      to: '/admin',
      keywords: 'users people members invite licence license tokens credentials usage storage activity audit system',
    });
  }
  return nav;
}

export function matchCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  return commands.filter((c) =>
    [c.label, c.hint, c.keywords ?? ''].some((s) => s.toLowerCase().includes(q)),
  );
}

/** The palette shortcut as this machine spells it. `platform` is `navigator.platform`. */
export function shortcutLabel(platform: string | undefined): string {
  return platform && /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl+K';
}
