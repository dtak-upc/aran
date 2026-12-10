import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { EditorView } from '@codemirror/view'
import { OqlPlanView } from '@/views/OqlPlanView'
import { operatorOk } from './handlers'
import { withQueryClient } from './withQueryClient'
import { useProjectsStore } from '@/stores/projectsStore'

/**
 * The workbench mounted under a router and a query client, returned once its editor — CodeMirror,
 * its own lazy chunk — is on screen and, unless `waitForClass` is false, the schema list shows
 * that class (the catalog answered). The test's own `queryEngine` must already be in place.
 * A query runs over one project's schema, so with none active the workbench runs in `project`;
 * `project: null` keeps a test's "no project chosen".
 */
export async function mountWorkbench(
  { waitForClass = 'Int_acm', project = 'p1' }: { waitForClass?: string | false; project?: string | null } = {},
) {
  if (project !== null && !useProjectsStore.getState().activeProjectId) useProjectsStore.setState({ activeProjectId: project })
  render(withQueryClient(<MemoryRouter><OqlPlanView /></MemoryRouter>))
  // The first import of the editor's chunk in a test file can take longer than the default
  // second on a loaded machine, and the test then failed here with nothing wrong.
  await screen.findByTestId('oql-editor', {}, { timeout: 10_000 })
  if (waitForClass) await screen.findByTestId(`catalog-class-${waitForClass}`)
  return userEvent.setup()
}

export function editorView(): EditorView {
  const view = EditorView.findFromDOM(screen.getByTestId('oql-editor'))
  if (!view) throw new Error('no EditorView behind oql-editor')
  return view
}

/** Playwright's `fill()` on the contenteditable: the whole document replaced, as user input. */
export function fillEditor(text: string) {
  const view = editorView()
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: 'input' })
}

export const editorText = () => editorView().state.doc.toString()

/** `check-oql` for a text that parses and lowers with nothing to report. */
export const checkOqlOk = () => operatorOk({ status: 'ok', columns: '[]', classes: '[]', datasetIds: '[]' })
