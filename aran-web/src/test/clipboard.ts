/**
 * `navigator.clipboard` as a test needs it: one that writes through `writeText`, or none at all.
 * "None" defines the property as `undefined` rather than deleting it — what a browser without the
 * Clipboard API (an insecure context) shows the page.
 */
export function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, 'clipboard', { value: writeText ? { writeText } : undefined, configurable: true })
}
