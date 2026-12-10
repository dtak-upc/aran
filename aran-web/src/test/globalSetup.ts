/**
 * Every test runs in UTC (D3): a time printed in "the reader's zone" (`formatDateTime`) must not
 * make a test pass on one machine and fail on another. Set before any worker starts, so each
 * inherits it; a test that needs another zone passes `timeZone` to the formatter instead.
 */
export default function setup(): void {
  process.env.TZ = 'UTC'
}
