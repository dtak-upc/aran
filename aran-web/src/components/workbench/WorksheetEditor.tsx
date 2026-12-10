import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { Annotation, Compartment, EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state'
import {
  EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands'
import { bracketMatching } from '@codemirror/language'
import {
  acceptCompletion, autocompletion, completionStatus, selectedCompletionIndex, setSelectedCompletion,
} from '@codemirror/autocomplete'
import { lintGutter, lintKeymap, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import type { QueryCatalog } from '@/services/types'
import type { QueryLang } from '@/lib/workbenchRun'
import type { CheckFinding } from '@/lib/oqlFindings'
import { minimalChange, oqlCompletions, oqlHighlighting, oqlLanguage, sqlSchema } from './oqlLanguage'

/**
 * The worksheet's editor (audit §4.3 S3): CodeMirror 6, the verdict of UI Tier B0's go/no-go.
 * Loaded as its own chunk, and
 * `@codemirror/lang-sql` only on the first switch to the SQL tier (B0 condition 1).
 *
 * Controlled — the worksheet owns the text — under B0's rule (condition 2):
 * - a `value` the editor did not emit (the builder updating a tab it owns) lands as ONE
 *   transaction isolated in the history and marked so the update listener does not echo it back,
 *   so Ctrl+Z takes back exactly that change (rule R2);
 * - a `value` equal to the last text the editor emitted is an echo and is dropped, even when the
 *   document has moved on since — otherwise a render lagging a fast typist would put older text
 *   back over keystrokes.
 *
 * Every gesture from INSIDE the worksheet (a catalog click, a did-you-mean, Format) goes through
 * the handle below as an ordinary editor transaction: undoable, and reported like typing.
 *
 * One `EditorState` per `docKey` (a tab's buffer in one tier), so switching tabs or tiers keeps
 * each buffer's own undo history and selection, the way a code editor keeps one per file.
 */

export interface CursorInfo {
  line: number
  column: number
  /** Characters selected; 0 for a plain caret. */
  selected: number
}

export interface WorksheetEditorHandle {
  focus(): void
  /** Put `text` at the caret (over the selection, if any), as one undoable edit. None while read-only. */
  insertAtCaret(text: string): void
  /** Replace `[from, to)` — a did-you-mean — as one undoable edit. */
  replaceRange(from: number, to: number, insert: string): void
  /** Turn the document into `text` by the smallest change — Format — as one undoable edit. */
  rewrite(text: string): void
  /** Move the caret (or select `[from, to)`), scroll it into view and focus the editor. */
  select(from: number, to?: number): void
  selection(): { from: number; to: number; head: number }
  /**
   * The buffer on screen as the editor holds it this instant, with the `docKey` it belongs to — a
   * keystroke React has not rendered yet included. What a save sends must be this, or Ctrl+S
   * pressed right after typing would save the text one keystroke short.
   */
  current(): { docKey: string; text: string } | null
}

export interface WorksheetEditorProps {
  /** Which buffer this is — a tab and a tier. A new key swaps in that buffer's own state. */
  docKey: string
  value: string
  onChange: (text: string) => void
  lang: QueryLang
  catalog: QueryCatalog | null
  /** check-oql's findings and the text they were computed for; shown only while it still matches. */
  findings: { text: string; items: CheckFinding[] } | null
  onRun?: () => void
  onRunAtCursor?: () => void
  onExplain?: () => void
  onCursor?: (cursor: CursorInfo) => void
  /** The id of the element that describes the editor (the status bar). */
  describedBy?: string
  /**
   * Another member's saved worksheet (§4.3 S9): the text can be read, selected, copied and run,
   * not typed into. A change from `value` still lands — the owner's newer version, loaded.
   */
  readOnly?: boolean
  ref?: Ref<WorksheetEditorHandle>
}

/** Marks a transaction that came from `value`, not from the user, so it is not echoed back. */
const fromProps = Annotation.define<boolean>()

/**
 * `EditorState.readOnly` stops typing and the editor's own commands, not a `dispatch` made by code
 * — a schema-list insert, a did-you-mean, the path tool. Such a change would show text the
 * worksheet refuses to store (its reducer drops `setText` on another member's worksheet), so Run,
 * the stale banner and save-as-product would read one text while the screen showed another (R1).
 * The change filter drops every document change that did not come from `value`; the owner's newer
 * version, loaded, still lands.
 */
function accessExtensions(readOnly: boolean): Extension {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.contentAttributes.of({ 'aria-readonly': String(readOnly) }),
    readOnly ? EditorState.changeFilter.of((tr) => !!tr.annotation(fromProps)) : [],
  ]
}

type SqlModule = typeof import('@codemirror/lang-sql')

const theme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '12.5px',
    backgroundColor: 'transparent',
    color: 'var(--foreground)',
  },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '22px', overflow: 'auto' },
  '.cm-content': { padding: '10px 0', caretColor: 'var(--foreground)' },
  '.cm-line': { padding: '0 14px 0 8px' },
  // WCAG 2.4.7: the keyboard focus must be visible — the skin's ring, not CodeMirror's dotted line.
  '&.cm-focused': { outline: '2px solid var(--ring)', outlineOffset: '-2px' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--muted-foreground)',
    borderRight: '1px solid color-mix(in srgb, var(--border) 70%, transparent)',
  },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--muted) 45%, transparent)', color: 'var(--foreground)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--muted) 35%, transparent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--primary) 28%, transparent)',
  },
  '.cm-placeholder': { color: 'var(--muted-foreground)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--card)', color: 'var(--foreground)', border: '1px solid var(--border)',
    fontFamily: 'var(--font-mono)', fontSize: '11.5px',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'color-mix(in srgb, var(--primary) 22%, transparent)', color: 'var(--foreground)',
  },
  '.cm-completionDetail': { color: 'var(--muted-foreground)', fontStyle: 'normal', marginLeft: '12px' },
  '.cm-diagnostic-error': { borderLeft: '3px solid var(--error)' },
  '.cm-diagnosticAction': {
    backgroundColor: 'color-mix(in srgb, var(--primary) 18%, transparent)', color: 'var(--foreground)',
    border: '1px solid color-mix(in srgb, var(--primary) 40%, transparent)', borderRadius: '4px',
  },
})

/**
 * Tab accepts a completion (selecting the first one if the highlight never moved); with no list
 * open Tab is not bound at all, so it moves focus on — no keyboard trap (WCAG 2.1.2, B0 condition
 * 3). Enter accepts only after the highlight moved (`selectOnOpen: false`), so Enter after a
 * class name is a newline, never an accept (J5-F3).
 */
function tabAccepts(view: EditorView): boolean {
  if (completionStatus(view.state) !== 'active') return false
  if (selectedCompletionIndex(view.state) === null) view.dispatch({ effects: setSelectedCompletion(0) })
  return acceptCompletion(view)
}

function toDiagnostics(items: CheckFinding[], docLength: number, readOnly: boolean): Diagnostic[] {
  return items.map((f) => ({
    from: Math.min(f.from, docLength),
    to: Math.min(Math.max(f.to, f.from), docLength),
    severity: f.severity,
    source: 'check-oql',
    markClass: 'oql-squiggle',
    message: f.message,
    // A fix offered on a read-only worksheet would be a button that does nothing (R1 holds it out).
    actions: (readOnly ? [] : f.fixes).map((fix) => ({
      name: fix.label,
      apply: (view: EditorView, from: number, to: number) =>
        view.dispatch({ changes: { from, to, insert: fix.insert }, userEvent: 'input.fix', scrollIntoView: true }),
    })),
  }))
}

export default function WorksheetEditor(props: WorksheetEditorProps) {
  const { docKey, value, lang, catalog, findings, ref } = props
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const latest = useRef(props)
  /**
   * Texts this editor emitted that no render has handed back yet, oldest first. A `value` found
   * here is an echo — of the latest emit, or of an older one a lagging render still carries — and
   * is dropped with everything emitted before it; any other `value` is a change from outside.
   */
  const unacknowledged = useRef<string[]>([])
  const language = useRef(new Compartment())
  const access = useRef(new Compartment())
  const states = useRef(new Map<string, EditorState>())
  const currentKey = useRef(props.docKey)
  const [sqlModule, setSqlModule] = useState<SqlModule | null>(null)

  useLayoutEffect(() => {
    latest.current = props
  })

  function languageExtensions(lang: QueryLang, catalog: QueryCatalog | null, sqlMod: SqlModule | null): Extension {
    const common = [
      EditorView.contentAttributes.of({
        'data-testid': 'oql-editor',
        'aria-label': lang === 'sql' ? 'SQL query' : 'OQL query',
        ...(latest.current.describedBy ? { 'aria-describedby': latest.current.describedBy } : {}),
      }),
      placeholder(lang === 'sql'
        ? 'SELECT * FROM <source table or int_ view> …'
        : 'SELECT Class.property FROM Class …'),
    ]
    if (lang === 'sql') {
      return sqlMod
        ? [...common, sqlMod.sql({ dialect: sqlMod.PostgreSQL, schema: sqlSchema(catalog), upperCaseKeywords: true })]
        : common
    }
    return [
      ...common,
      oqlLanguage,
      oqlHighlighting,
      oqlLanguage.data.of({ autocomplete: oqlCompletions(() => latest.current.catalog) }),
    ]
  }

  function createState(doc: string, lang: QueryLang, sqlMod: SqlModule | null): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        Prec.highest(keymap.of([
          { key: 'Mod-Enter', run: () => { latest.current.onRun?.(); return true } },
          { key: 'Mod-Alt-Enter', run: () => { latest.current.onRunAtCursor?.(); return true } },
          { key: 'Shift-Mod-Enter', run: () => { latest.current.onExplain?.(); return true } },
          { key: 'Tab', run: tabAccepts },
        ])),
        lineNumbers(),
        lintGutter(),
        highlightActiveLineGutter(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        bracketMatching(),
        autocompletion({ selectOnOpen: false, icons: false }),
        keymap.of([...historyKeymap, ...lintKeymap, ...defaultKeymap]),
        language.current.of(languageExtensions(lang, latest.current.catalog, sqlMod)),
        access.current.of(accessExtensions(!!latest.current.readOnly)),
        EditorView.lineWrapping,
        theme,
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromProps))) {
            const text = u.state.doc.toString()
            const pending = unacknowledged.current
            pending.push(text)
            if (pending.length > 64) pending.splice(0, pending.length - 64)
            latest.current.onChange(text)
          }
          if (u.docChanged || u.selectionSet) {
            const sel = u.state.selection.main
            const line = u.state.doc.lineAt(sel.head)
            latest.current.onCursor?.({ line: line.number, column: sel.head - line.from + 1, selected: sel.to - sel.from })
          }
        }),
      ],
    })
  }

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: createState(latest.current.value, latest.current.lang, null),
    })
    view.current = v
    return () => {
      v.destroy()
      view.current = null
    }
    // Mounted once; everything that changes afterwards goes through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Another buffer: keep this one's state (its undo history, its selection) and swap in the next.
  useLayoutEffect(() => {
    const v = view.current
    if (!v || currentKey.current === docKey) return
    states.current.set(currentKey.current, v.state)
    currentKey.current = docKey
    const cached = states.current.get(docKey)
    v.setState(cached ?? createState(value, lang, sqlModule))
    unacknowledged.current = []
    // The cached state was configured for the catalog — and the worksheet — of its day.
    v.dispatch({ effects: [
      language.current.reconfigure(languageExtensions(lang, catalog, sqlModule)),
      access.current.reconfigure(accessExtensions(!!props.readOnly)),
    ] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey])

  // A value the editor did not emit is a change from outside it: one isolated, undoable edit.
  // After a buffer swap the swapped-in document is the reference: a background change (the builder
  // updating a tab it owns while another was shown) is applied here as that one edit.
  useLayoutEffect(() => {
    const v = view.current
    if (!v) return
    const echo = unacknowledged.current.indexOf(value)
    if (echo >= 0) {
      unacknowledged.current.splice(0, echo + 1)
      return
    }
    unacknowledged.current = []
    const change = minimalChange(v.state.doc.toString(), value)
    if (!change) return
    v.dispatch({ changes: change, annotations: [fromProps.of(true), isolateHistory.of('full')] })
  }, [value, docKey])

  // `@codemirror/lang-sql` is fetched the first time the SQL tier is shown (B0 condition 1).
  useEffect(() => {
    if (lang !== 'sql' || sqlModule) return
    let live = true
    void import('@codemirror/lang-sql').then((m) => { if (live) setSqlModule(m) })
    return () => { live = false }
  }, [lang, sqlModule])

  useEffect(() => {
    view.current?.dispatch({ effects: language.current.reconfigure(languageExtensions(lang, catalog, sqlModule)) })
  }, [lang, catalog, sqlModule])

  const readOnly = !!props.readOnly
  useEffect(() => {
    view.current?.dispatch({ effects: access.current.reconfigure(accessExtensions(readOnly)) })
  }, [readOnly])

  // check-oql's squiggles — only over the text they were computed for; anything else clears them.
  useEffect(() => {
    const v = view.current
    if (!v) return
    const doc = v.state.doc.toString()
    const items = findings && findings.text === doc ? findings.items : []
    v.dispatch(setDiagnostics(v.state, toDiagnostics(items, doc.length, readOnly)))
  }, [findings, docKey, readOnly])

  useImperativeHandle(ref, () => ({
    focus: () => view.current?.focus(),
    insertAtCaret(text: string) {
      const v = view.current
      if (!v || v.state.readOnly) return
      const sel = v.state.selection.main
      v.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: EditorSelection.cursor(sel.from + text.length),
        userEvent: 'input.insert',
        scrollIntoView: true,
      })
      v.focus()
    },
    replaceRange(from: number, to: number, insert: string) {
      const v = view.current
      if (!v || v.state.readOnly) return
      const len = v.state.doc.length
      v.dispatch({
        changes: { from: Math.min(from, len), to: Math.min(to, len), insert },
        userEvent: 'input.fix',
        scrollIntoView: true,
      })
      v.focus()
    },
    rewrite(text: string) {
      const v = view.current
      if (!v || v.state.readOnly) return
      const change = minimalChange(v.state.doc.toString(), text)
      if (change) v.dispatch({ changes: change, userEvent: 'input.format', scrollIntoView: true })
      v.focus()
    },
    select(from: number, to?: number) {
      const v = view.current
      if (!v) return
      const len = v.state.doc.length
      v.dispatch({
        selection: EditorSelection.range(Math.min(from, len), Math.min(to ?? from, len)),
        scrollIntoView: true,
      })
      v.focus()
    },
    selection() {
      const sel = view.current?.state.selection.main
      return sel ? { from: sel.from, to: sel.to, head: sel.head } : { from: 0, to: 0, head: 0 }
    },
    current() {
      const v = view.current
      return v ? { docKey: currentKey.current, text: v.state.doc.toString() } : null
    },
  }), [])

  return <div ref={host} className="wb-cm" />
}
