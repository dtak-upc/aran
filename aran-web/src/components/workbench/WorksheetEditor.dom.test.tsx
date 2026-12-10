import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { redo, undo } from '@codemirror/commands'
import { forEachDiagnostic } from '@codemirror/lint'
import { language } from '@codemirror/language'
import WorksheetEditor, { type WorksheetEditorHandle, type WorksheetEditorProps } from './WorksheetEditor'
import type { CheckFinding } from '@/lib/oqlFindings'

/**
 * The worksheet editor in jsdom. jsdom has no layout, so typing key by key is the browser's job
 * (`e2e/demo/cm-gonogo.spec.ts`); here the view is reached through its DOM
 * (`EditorView.findFromDOM`) and driven by transactions — B0's recipe.
 */

function viewOf(el: HTMLElement = screen.getByTestId('oql-editor')): EditorView {
  const view = EditorView.findFromDOM(el)
  if (!view) throw new Error('no EditorView behind oql-editor')
  return view
}

const docOf = (v: EditorView = viewOf()) => v.state.doc.toString()

function mount(overrides: Partial<WorksheetEditorProps> = {}) {
  const ref = createRef<WorksheetEditorHandle>()
  const props: WorksheetEditorProps = {
    docKey: 't1:oql', value: 'SELECT a', onChange: vi.fn(), lang: 'oql', catalog: null, findings: null, ref,
    ...overrides,
  }
  const utils = render(<WorksheetEditor {...props} />)
  const rerender = (next: Partial<WorksheetEditorProps>) => {
    Object.assign(props, next)
    utils.rerender(<WorksheetEditor {...props} />)
  }
  return { ref, props, rerender }
}

describe('WorksheetEditor', () => {
  it('mounts oql-editor as a named, multi-line textbox with line numbers', () => {
    mount({ value: 'SELECT IPaper.title\nFROM IPaper', describedBy: 'wb-status' })
    const editor = screen.getByTestId('oql-editor')
    expect(editor).toHaveAttribute('role', 'textbox')
    expect(editor).toHaveAttribute('aria-multiline', 'true')
    expect(editor).toHaveAttribute('aria-describedby', 'wb-status')
    expect(screen.getByRole('textbox', { name: 'OQL query' })).toBe(editor)
    expect(docOf()).toBe('SELECT IPaper.title\nFROM IPaper')
    expect(document.querySelectorAll('.cm-lineNumbers .cm-gutterElement').length).toBeGreaterThan(0)
  })

  it('an edit through the view reaches onChange; a value from outside does not echo back and is one undo step (R2)', async () => {
    const onChange = vi.fn()
    const { rerender } = mount({ onChange })
    const view = viewOf()

    view.dispatch({ changes: { from: view.state.doc.length, insert: ' FROM A' } })
    expect(onChange).toHaveBeenLastCalledWith('SELECT a FROM A')

    onChange.mockClear()
    rerender({ value: 'SELECT b FROM B' })
    await waitFor(() => expect(docOf(view)).toBe('SELECT b FROM B'))
    expect(onChange).not.toHaveBeenCalled()

    undo(view)
    expect(docOf(view)).toBe('SELECT a FROM A')
    expect(onChange).toHaveBeenLastCalledWith('SELECT a FROM A')
  })

  it('an echo of the last emitted text is dropped even when the document has moved on', () => {
    const onChange = vi.fn()
    const { rerender } = mount({ onChange })
    const view = viewOf()
    view.dispatch({ changes: { from: 8, insert: 'b' } }) // emits 'SELECT ab'
    view.dispatch({ changes: { from: 9, insert: 'c' } }) // emits 'SELECT abc'
    // A render that lags the typist hands back the first of the two.
    rerender({ value: 'SELECT ab' })
    expect(docOf(view)).toBe('SELECT abc')
  })

  it('a catalog insert at the caret is one undoable edit, reported like typing', () => {
    const onChange = vi.fn()
    const { ref } = mount({ value: 'SELECT  FROM IPaper', onChange })
    const view = viewOf()
    ref.current!.select(7)
    ref.current!.insertAtCaret('IPaper.title')
    expect(docOf(view)).toBe('SELECT IPaper.title FROM IPaper')
    expect(onChange).toHaveBeenLastCalledWith('SELECT IPaper.title FROM IPaper')
    expect(view.state.selection.main.head).toBe('SELECT IPaper.title'.length)
    undo(view)
    expect(docOf(view)).toBe('SELECT  FROM IPaper')
    redo(view)
    expect(docOf(view)).toBe('SELECT IPaper.title FROM IPaper')
  })

  it('read-only: no code-made edit reaches the document or onChange, and a value from outside still lands (R1)', async () => {
    const onChange = vi.fn()
    const { ref, rerender } = mount({ value: 'SELECT IPaper.title FROM IPaper', onChange, readOnly: true })
    const view = viewOf()
    ref.current!.select(7)
    ref.current!.insertAtCaret('IPaper.year, ')
    ref.current!.replaceRange(7, 13, 'X')
    ref.current!.rewrite('SELECT IPaper.title\nFROM IPaper')
    // A lint action or any other caller that reaches the view directly, not through the handle.
    view.dispatch({ changes: { from: 0, insert: 'IPaper' }, userEvent: 'input.fix' })
    expect(docOf(view)).toBe('SELECT IPaper.title FROM IPaper')
    expect(onChange).not.toHaveBeenCalled()

    rerender({ value: 'SELECT IPaper.year FROM IPaper' })
    await waitFor(() => expect(docOf(view)).toBe('SELECT IPaper.year FROM IPaper'))

    rerender({ readOnly: false })
    await waitFor(() => expect(screen.getByTestId('oql-editor')).toHaveAttribute('aria-readonly', 'false'))
    ref.current!.select(0)
    ref.current!.insertAtCaret('-- mine\n')
    expect(docOf(view)).toBe('-- mine\nSELECT IPaper.year FROM IPaper')
    expect(onChange).toHaveBeenLastCalledWith('-- mine\nSELECT IPaper.year FROM IPaper')
  })

  it('Format rewrites by the smallest change, as one undoable edit', () => {
    const { ref } = mount({ value: 'SELECT IPaper.title FROM IPaper' })
    const view = viewOf()
    ref.current!.rewrite('SELECT IPaper.title\nFROM IPaper')
    expect(docOf(view)).toBe('SELECT IPaper.title\nFROM IPaper')
    undo(view)
    expect(docOf(view)).toBe('SELECT IPaper.title FROM IPaper')
  })

  it("each buffer keeps its own document and undo history across a swap", async () => {
    const onChange = vi.fn()
    const { rerender } = mount({ docKey: 't1:oql', value: 'SELECT one', onChange })
    let view = viewOf()
    view.dispatch({ changes: { from: 10, insert: ' FROM One' } })

    rerender({ docKey: 't2:oql', value: 'SELECT two' })
    view = viewOf()
    expect(docOf(view)).toBe('SELECT two')
    undo(view) // nothing to undo in a fresh buffer
    expect(docOf(view)).toBe('SELECT two')

    rerender({ docKey: 't1:oql', value: 'SELECT one FROM One' })
    view = viewOf()
    expect(docOf(view)).toBe('SELECT one FROM One')
    undo(view)
    expect(docOf(view)).toBe('SELECT one')
  })

  it('the SQL tier relabels the textbox, keeps its text, and loads lang-sql on first use', async () => {
    const { rerender } = mount({ value: 'SELECT 1' })
    rerender({ lang: 'sql', docKey: 't1:sql', value: 'SELECT * FROM acm' })
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'SQL query' })).toBeInTheDocument())
    expect(docOf()).toBe('SELECT * FROM acm')
    await waitFor(() => expect(viewOf().state.facet(language)?.name).toBe('sql'))
  })

  it("shows check-oql's findings only over the text they were computed for", () => {
    const finding: CheckFinding = {
      from: 7, to: 12, severity: 'error', heading: 'Unknown name', message: 'Unknown class: Paper',
      line: 1, column: 8, fixes: [{ label: 'IPaper', insert: 'IPaper' }],
    }
    const { rerender } = mount({ value: 'SELECT Paper.title FROM Paper' })
    const view = viewOf()
    const diagnostics = () => {
      const out: string[] = []
      forEachDiagnostic(view.state, (d, from, to) => out.push(`${from}-${to} ${d.message}`))
      return out
    }
    rerender({ findings: { text: 'SELECT Paper.title FROM Paper', items: [finding] } })
    expect(diagnostics()).toEqual(['7-12 Unknown class: Paper'])
    expect(document.querySelector('.oql-squiggle')).toHaveTextContent('Paper')
    // A finding for other text is not drawn over this one.
    rerender({ findings: { text: 'SELECT Paper.x FROM Paper', items: [finding] } })
    expect(diagnostics()).toEqual([])

    // Read-only, the finding is still shown, but offers no fix: it would be a button doing nothing.
    const fixes = () => {
      const out: string[] = []
      forEachDiagnostic(view.state, (d) => out.push(...(d.actions ?? []).map((a) => a.name)))
      return out
    }
    rerender({ findings: { text: 'SELECT Paper.title FROM Paper', items: [finding] } })
    expect(fixes()).toEqual(['IPaper'])
    rerender({ readOnly: true })
    expect(diagnostics()).toEqual(['7-12 Unknown class: Paper'])
    expect(fixes()).toEqual([])
  })

  it('Ctrl+Enter runs, Ctrl+Alt+Enter runs the statement at the cursor, Ctrl+Shift+Enter explains', () => {
    const onRun = vi.fn()
    const onRunAtCursor = vi.fn()
    const onExplain = vi.fn()
    mount({ onRun, onRunAtCursor, onExplain })
    const editor = screen.getByTestId('oql-editor')
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13, ctrlKey: true })
    expect(onRun).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13, ctrlKey: true, altKey: true })
    expect(onRunAtCursor).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 13, ctrlKey: true, shiftKey: true })
    expect(onExplain).toHaveBeenCalledTimes(1)
    expect(docOf()).toBe('SELECT a')
  })

  it('reports the caret as line and column', () => {
    const onCursor = vi.fn()
    const { ref } = mount({ value: 'SELECT a\nFROM A', onCursor })
    ref.current!.select(11)
    expect(onCursor).toHaveBeenLastCalledWith({ line: 2, column: 3, selected: 0 })
    ref.current!.select(9, 13)
    expect(onCursor).toHaveBeenLastCalledWith({ line: 2, column: 5, selected: 4 })
  })
})
