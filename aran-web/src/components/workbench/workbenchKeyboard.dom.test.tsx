import { describe, expect, it, vi } from 'vitest'
import { useReducer, useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WbMenu } from './WbMenu'
import { WbSplitter } from './WbSplitter'
import { WorksheetTabStrip } from './WorksheetTabStrip'
import { WorkbenchSidePanel, type SidePanelTab } from './WorkbenchSidePanel'
import { makeTab, worksheetReducer, type WorksheetTab } from '@/lib/worksheetTabs'
import { tabStops } from '../ui/focusTrap'

/**
 * The workbench's keyboard paths, each pinned where it lives (the standing rule: keyboard-first,
 * every action reachable, Escape closes, focus returns). A comment that says "Arrow keys move
 * between tabs" does not fail when they stop doing so; these do.
 */

describe('WbMenu — the APG menu button (Run ▾, ⋯)', () => {
  function menu(onSelect = vi.fn()) {
    render(
      <WbMenu ariaLabel="More ways to run" label="▾" triggerTestId="trigger" items={[
        { id: 'a', label: 'Run statement at cursor', onSelect, testId: 'item-a' },
        { id: 'b', label: 'Run selection', onSelect, testId: 'item-b', disabled: true, reason: 'Select some text first' },
        { id: 'c', label: 'Copy as Python', onSelect, testId: 'item-c' },
      ]} />,
    )
    return { trigger: screen.getByTestId('trigger'), onSelect }
  }

  it('ArrowDown on the trigger opens the menu on its first item; arrows, Home and End move and skip a disabled item', async () => {
    const user = userEvent.setup()
    const { trigger } = menu()
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('item-a')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('item-c')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('item-a')).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByTestId('item-c')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByTestId('item-a')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByTestId('item-c')).toHaveFocus()
    // A disabled item says why, in the item.
    expect(screen.getByTestId('item-b')).toHaveTextContent('Select some text first')
  })

  it('Escape closes the menu and puts focus back on the trigger', async () => {
    const user = userEvent.setup()
    const { trigger, onSelect } = menu()
    await user.click(trigger)
    expect(screen.getByRole('menu')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('Enter picks the focused item, closes the menu and returns focus to the trigger', async () => {
    const user = userEvent.setup()
    const { trigger, onSelect } = menu()
    trigger.focus()
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveFocus()
  })
})

describe('WbSplitter — the APG window splitter', () => {
  function Splitter(props: { orientation: 'vertical' | 'horizontal' }) {
    const [v, setV] = useState(200)
    return <WbSplitter orientation={props.orientation} label="Resize" className="s" value={v} min={100} max={400}
      onChange={(n) => setV(Math.max(100, Math.min(400, n)))} />
  }

  it('the arrows along its axis move it by 16 px (64 with Shift); Home and End go to the limits', async () => {
    const user = userEvent.setup()
    render(<Splitter orientation="horizontal" />)
    const sep = screen.getByRole('separator', { name: 'Resize' })
    sep.focus()
    await user.keyboard('{ArrowDown}')
    expect(sep).toHaveAttribute('aria-valuenow', '216')
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(sep).toHaveAttribute('aria-valuenow', '184')
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
    expect(sep).toHaveAttribute('aria-valuenow', '248')
    // The other axis's arrows are not this splitter's.
    await user.keyboard('{ArrowRight}')
    expect(sep).toHaveAttribute('aria-valuenow', '248')
    await user.keyboard('{Home}')
    expect(sep).toHaveAttribute('aria-valuenow', '100')
    await user.keyboard('{End}')
    expect(sep).toHaveAttribute('aria-valuenow', '400')
  })

  it('a vertical splitter moves with Left and Right', async () => {
    const user = userEvent.setup()
    render(<Splitter orientation="vertical" />)
    const sep = screen.getByRole('separator', { name: 'Resize' })
    expect(sep).toHaveAttribute('aria-orientation', 'vertical')
    sep.focus()
    await user.keyboard('{ArrowRight}')
    expect(sep).toHaveAttribute('aria-valuenow', '216')
    await user.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(sep).toHaveAttribute('aria-valuenow', '184')
  })
})

describe('WorksheetTabStrip — the APG tabs pattern', () => {
  function Strip(props: { tabs: WorksheetTab[]; onClose: (id: string) => void }) {
    const [active, setActive] = useState(props.tabs[0].id)
    return <WorksheetTabStrip tabs={props.tabs} activeId={active} running={new Set()} onSelect={setActive}
      onClose={props.onClose} onNew={() => {}} panelId="panel" />
  }

  it('one tab stop; Arrow keys select and focus the neighbour (wrapping), Home and End the ends', async () => {
    const user = userEvent.setup()
    const tabs = ['Query 1', 'Query 2', 'Query 3'].map((t) => makeTab(t))
    render(<Strip tabs={tabs} onClose={() => {}} />)
    const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(name) })
    expect(screen.getAllByRole('tab').filter((t) => t.tabIndex === 0)).toEqual([tab('Query 1')])
    tab('Query 1').focus()
    await user.keyboard('{ArrowRight}')
    expect(tab('Query 2')).toHaveFocus()
    expect(tab('Query 2')).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{End}')
    expect(tab('Query 3')).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(tab('Query 1')).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(tab('Query 3')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(tab('Query 1')).toHaveAttribute('aria-selected', 'true')
  })

  it('Delete closes the focused tab, and the tab says so; the × is not a Tab stop', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const tabs = ['Query 1', 'Query 2'].map((t) => makeTab(t))
    render(<Strip tabs={tabs} onClose={onClose} />)
    const second = screen.getByRole('tab', { name: /Query 2/ })
    expect(second).toHaveAttribute('aria-keyshortcuts', 'Delete')
    screen.getByRole('tab', { name: /Query 1/ }).focus()
    await user.keyboard('{ArrowRight}{Delete}')
    expect(onClose).toHaveBeenCalledWith(tabs[1].id)
    for (const close of screen.getAllByTestId('wb-tab-close')) expect(close.tabIndex).toBe(-1)
  })
})

describe('WorksheetTabStrip — Delete keeps the keyboard in the strip (APG tabs: focus returns)', () => {
  /** The strip over the real reducer, as the workbench wires it: a close replaces the tabs. */
  function Sheet(props: { titles: string[] }) {
    const [ws, dispatch] = useReducer(worksheetReducer, null, () => {
      const tabs = props.titles.map((t) => makeTab(t))
      return { tabs, activeId: tabs[0].id }
    })
    return <WorksheetTabStrip tabs={ws.tabs} activeId={ws.activeId} running={new Set()}
      onSelect={(id) => dispatch({ type: 'select', id })} onClose={(id) => dispatch({ type: 'close', id })}
      onNew={() => dispatch({ type: 'new' })} panelId="panel" />
  }
  const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(name) })

  it('to the next tab', async () => {
    const user = userEvent.setup()
    render(<Sheet titles={['Query 1', 'Query 2', 'Query 3']} />)
    tab('Query 1').focus()
    await user.keyboard('{ArrowRight}{Delete}')
    expect(screen.queryByRole('tab', { name: /Query 2/ })).toBeNull()
    expect(document.activeElement).toBe(tab('Query 3'))
    expect(tab('Query 3')).toHaveAttribute('aria-selected', 'true')
  })

  it('to the previous tab when the last one closes', async () => {
    const user = userEvent.setup()
    render(<Sheet titles={['Query 1', 'Query 2']} />)
    tab('Query 1').focus()
    await user.keyboard('{End}{Delete}')
    expect(document.activeElement).toBe(tab('Query 1'))
  })

  it('to the "new tab" button when the only tab closes', async () => {
    const user = userEvent.setup()
    render(<Sheet titles={['Query 1']} />)
    tab('Query 1').focus()
    await user.keyboard('{Delete}')
    expect(document.activeElement).toBe(screen.getByTestId('wb-tab-new'))
  })
})

describe('WorkbenchSidePanel — Schema | Worksheets | History', () => {
  it('Arrow keys move between the panel tabs and show that pane; every pane stays mounted', async () => {
    const user = userEvent.setup()
    function Panel() {
      const [tab, setTab] = useState<SidePanelTab>('schema')
      return <WorkbenchSidePanel tab={tab} onTab={setTab} collapsed={false} onCollapsedChange={() => {}}
        width={280} onWidthChange={() => {}} overlay={false} shortcutHint="Ctrl+B"
        panes={{ schema: <p>schema pane</p>, worksheets: <p>worksheets pane</p>, history: <p>history pane</p> }} />
    }
    render(<Panel />)
    screen.getByTestId('wb-side-tab-schema').focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByTestId('wb-side-tab-worksheets')).toHaveFocus()
    expect(screen.getByText('worksheets pane')).toBeVisible()
    expect(screen.getByText('schema pane')).not.toBeVisible()
    await user.keyboard('{End}')
    expect(screen.getByTestId('wb-side-tab-history')).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByTestId('wb-side-tab-schema')).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByTestId('wb-side-tab-history')).toHaveAttribute('aria-selected', 'true')
  })
})

describe('focusTrap.tabStops — what a Tab can actually land on', () => {
  it('skips tabindex -1 and anything under hidden, so a wrap keyed on its ends fires', () => {
    render(
      <div data-testid="panel">
        <button type="button" tabIndex={-1}>roving</button>
        <button type="button">first</button>
        <div hidden><button type="button">in a hidden pane</button></div>
        <button type="button" disabled>disabled</button>
        <a href="#x">last</a>
      </div>,
    )
    expect(tabStops(screen.getByTestId('panel')).map((el) => el.textContent)).toEqual(['first', 'last'])
  })
})
