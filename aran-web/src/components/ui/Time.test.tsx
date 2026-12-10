import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Time } from './Time'

/**
 * An instant on screen (D3, J8-F19): its day and zone in the text, UTC on hover, and the ISO value
 * in a real `<time>` element for assistive technology and copy-paste. The run is pinned to UTC
 * (src/test/globalSetup.ts), so the reader's zone prints as "UTC".
 */
describe('Time', () => {
  it('says the day and the zone, and quotes UTC in full on hover', () => {
    const html = renderToStaticMarkup(<Time at="2026-09-30T14:02:11Z" />)
    expect(html).toContain('<time')
    expect(html).toContain('dateTime="2026-09-30T14:02:11Z"')
    expect(html).toContain('title="2026-09-30 14:02:11 UTC"')
    expect(html).toContain('>30 Sep 2026, 14:02 UTC</time>')
  })

  it('a column of days drops the time of day and keeps the exact instant on hover', () => {
    const html = renderToStaticMarkup(<Time at="2026-09-30T14:02:11Z" precision="date" />)
    expect(html).toContain('>30 Sep 2026</time>')
    expect(html).toContain('title="2026-09-30 14:02:11 UTC"')
  })

  it('takes epoch millis, and writes their ISO value', () => {
    const html = renderToStaticMarkup(<Time at={Date.parse('2026-09-30T14:02:11Z')} />)
    expect(html).toContain('dateTime="2026-09-30T14:02:11.000Z"')
  })

  it('shows what is not a date as it came, not "Invalid Date", and without a <time> that claims otherwise', () => {
    const html = renderToStaticMarkup(<Time at="soon" />)
    expect(html).not.toContain('<time')
    expect(html).toContain('soon')
  })
})
