import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DialogPrimaryButton, FieldLabel, FormDialogHeader } from './FormDialog'

/**
 * The form dialogs' shared parts. What they promise: the title bar's Close is named and cannot
 * close a dialog mid-save, a label names its field, and the primary button says it is working.
 */
describe('the form dialog kit', () => {
  it('a named Close, disabled while the dialog is busy, and the heading the dialog is labelled by', () => {
    const idle = renderToStaticMarkup(<FormDialogHeader title="add datasets" titleId="t" onClose={() => {}} busy={false} />)
    expect(idle).toMatch(/<h2 id="t"[^>]*>add datasets<\/h2>/)
    expect(idle).toMatch(/<button type="button" aria-label="Close"/)
    expect(idle).not.toContain('disabled=""')

    const busy = renderToStaticMarkup(<FormDialogHeader title="x" onClose={() => {}} busy prefix="#" />)
    expect(busy).toMatch(/<button type="button" disabled="" aria-label="Close"/)
    expect(busy).toContain('<span class="text-primary font-bold">#</span>x')
  })

  it('a label names its field', () => {
    expect(renderToStaticMarkup(<FieldLabel htmlFor="repoHost">Host</FieldLabel>)).toMatch(/<label for="repoHost"[^>]*>Host<\/label>/)
  })

  it('the primary button shows a spinner only while busy, and submits only when asked to', () => {
    const idle = renderToStaticMarkup(<DialogPrimaryButton>save</DialogPrimaryButton>)
    expect(idle).toContain('type="button"')
    expect(idle).not.toContain('animate-spin')
    const busy = renderToStaticMarkup(<DialogPrimaryButton type="submit" busy disabled>save</DialogPrimaryButton>)
    expect(busy).toContain('type="submit"')
    expect(busy).toContain('animate-spin')
  })
})
