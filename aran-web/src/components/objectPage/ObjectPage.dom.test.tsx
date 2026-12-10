import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { ObjectPage, type ObjectTab } from './ObjectPage'
import { useObjectTab } from '@/hooks/useObjectTab'
import { followsAnatomy } from '@/lib/objectAnatomy'

/**
 * The object page's contract (UI Tier C1): a header that names the object and carries its actions,
 * a real tab strip (APG tabs: one Tab stop, arrows, Home/End, the panel labelled by its tab), and
 * the open tab in the address so a reload or a link opens it again.
 */

const TABS: ObjectTab[] = [
  { id: 'overview', label: 'Overview', render: () => <p>overview body</p> },
  { id: 'preview', label: 'Preview', testId: 'thing-tab-preview', render: () => <p>preview body</p> },
  { id: 'history', label: 'History', badge: '3', render: () => <p>history body</p> },
]

function Probe() {
  return <output data-testid="search">{useLocation().search}</output>
}
const lastSearch = () => screen.getByTestId('search').textContent

function Page({ onDelete = vi.fn() }: { onDelete?: () => void }) {
  const [tab, setTab] = useObjectTab(TABS.map((t) => t.id))
  return (
    <ObjectPage
      kind="Dataset"
      name="acm_papers.csv"
      nameTestId="thing-name"
      back={{ label: 'Datasets', to: '/datasets' }}
      status={<span>READY</span>}
      actions={<button type="button" onClick={onDelete}>Delete…</button>}
      tabs={TABS}
      activeTab={tab}
      onSelectTab={setTab}
      idPrefix="thing"
      testId="thing-page"
    />
  )
}

function mount(path = '/datasets/1', onDelete?: () => void) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/datasets/:id" element={<><Page onDelete={onDelete} /><Probe /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('ObjectPage', () => {
  it('names the object in a heading and the page by it, with a link back to its list', () => {
    mount()
    expect(screen.getByRole('heading', { name: /acm_papers\.csv/ })).toBeInTheDocument()
    expect(screen.getByRole('article', { name: /acm_papers\.csv/ })).toBe(screen.getByTestId('thing-page'))
    expect(screen.getByRole('link', { name: '← Datasets' })).toHaveAttribute('href', '/datasets')
    expect(screen.getByRole('button', { name: 'Delete…' })).toBeInTheDocument()
  })

  it('a tab\'s count is heard apart from its label: "History (3)", not "History3"', () => {
    mount()
    expect(screen.getByRole('tab', { name: /^History/ })).toHaveAccessibleName('History (3)')
  })

  it('is a tablist with one Tab stop; arrows move and select, wrapping; Home and End jump', async () => {
    const user = userEvent.setup()
    mount()
    const list = screen.getByRole('tablist', { name: 'Dataset sections' })
    const tabs = screen.getAllByRole('tab')
    expect(list).toContainElement(tabs[0])
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Overview')

    tabs[0].focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByTestId('thing-tab-preview')).toHaveFocus()
    expect(screen.getByTestId('thing-tab-preview')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('preview body')

    await user.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(screen.getByRole('tab', { name: /History/ })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('history body')
  })

  it('keeps the open tab in the address, and opens the tab a link names', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByTestId('thing-tab-preview'))
    expect(lastSearch()).toBe('?tab=preview')
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    // The default tab leaves the address clean.
    expect(lastSearch()).toBe('')
  })

  it('a link to a tab opens it; a stale tab name opens the first tab rather than nothing', () => {
    mount('/datasets/1?tab=history')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('history body')
  })

  it('a stale tab name opens the first tab', () => {
    mount('/datasets/1?tab=wrapper')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveTextContent('overview body')
  })

  it('Tab from the strip moves into the panel', async () => {
    const user = userEvent.setup()
    mount()
    screen.getByRole('tab', { name: 'Overview' }).focus()
    await user.tab()
    expect(screen.getByRole('tabpanel')).toHaveFocus()
  })

  it('the panel, a Tab stop, shows where focus is (WCAG 2.4.7, review of C1)', () => {
    mount()
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('tabindex', '0')
    expect(panel.className).toMatch(/\bfocus-visible:outline-primary\b/)
    expect(panel.className).not.toMatch(/\bfocus-visible:outline-none\b/)
  })
})

describe('followsAnatomy', () => {
  it('holds the standard sections to one order, ignoring an object’s own', () => {
    expect(followsAnatomy(['overview', 'schema', 'preview', 'profile', 'used-by', 'history'])).toBe(true)
    expect(followsAnatomy(['metadata', 'preview', 'wrapper', 'used-by'], { metadata: 'overview' })).toBe(true)
    expect(followsAnatomy(['overview', 'history', 'used-by'])).toBe(false)
    expect(followsAnatomy(['preview', 'overview'])).toBe(false)
  })
})
