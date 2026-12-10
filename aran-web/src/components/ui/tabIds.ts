/**
 * The DOM ids `TabList` gives its tabs and its one panel (components/ui/Tabs), for a caller that
 * renders its own panel and labels it by the selected tab (the workbench's result pane and side
 * panel). Its own module so Tabs.tsx exports only components (react-refresh).
 */

/** A tab's DOM id — what a panel the caller renders itself is labelled by. */
export function tabDomId(idPrefix: string, id: string): string {
  return `${idPrefix}-tab-${id}`;
}

/** The one panel's DOM id, for a strip whose tabs share a panel. */
export function panelDomId(idPrefix: string): string {
  return `${idPrefix}-panel`;
}
