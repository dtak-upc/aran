import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api, ApiError } from '@/services/api'
import { useJobsStore } from '@/stores/jobsStore'
import { UploadVersionControl } from './UploadVersionControl'
import { MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE } from '@/lib/uploadLimit'

/**
 * "Upload new version" (J2-F23) uses the one file chooser the Add sheet uses — so it takes a
 * dropped file too — and a chosen file is not thrown away by a stray Escape (J2-F26), as the C3
 * review found it was.
 */

const dataset = { id: 'ds-acm', name: 'acm_papers.csv', displayLabel: null, projectId: 'p1', repositoryId: 'r1' }

function openDialog() {
  render(<UploadVersionControl dataset={dataset} />)
  fireEvent.click(screen.getByTestId('dataset-upload-version'))
  return screen.getByTestId('dataset-version-dialog')
}

describe('the new-version dialog', () => {
  it('takes a dropped file, and a dismissal with a file chosen asks before dropping it', async () => {
    const user = userEvent.setup()
    const dialog = openDialog()
    const file = new File(['paper_id,author_id\n1,R-1\n'], 'acm_v2.csv', { type: 'text/csv' })
    fireEvent.drop(within(dialog).getByTestId('dataset-version-file-input-zone'), { dataTransfer: { files: [file] } })
    expect(within(dialog).getByTestId('dataset-version-file-input-chosen')).toHaveTextContent('acm_v2.csv')

    await user.keyboard('{Escape}')
    expect(within(dialog).getByTestId('discard-changes-bar')).toHaveTextContent('Discard your changes to the new version?')
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(within(dialog).getByTestId('dataset-version-file-input-chosen')).toHaveTextContent('acm_v2.csv')

    await user.keyboard('{Escape}')
    await user.click(within(dialog).getByTestId('discard-changes-confirm'))
    expect(screen.queryByTestId('dataset-version-dialog')).toBeNull()
  })

  it('the drop zone the keyboard reaches is announced as the dialog’s file field (C3 review)', () => {
    const dialog = openDialog()
    expect(within(dialog).getByTestId('dataset-version-file-input-zone'))
      .toHaveAccessibleName('file drop a file here or choose one')
  })

  it('closes at once with no file chosen', async () => {
    const user = userEvent.setup()
    openDialog()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('dataset-version-dialog')).toBeNull()
  })

  it('sends the chosen file and closes without asking', async () => {
    const upload = vi.spyOn(api, 'uploadDatasetVersion').mockResolvedValue({ jobId: 'job-v' })
    // Following the job is the store's (tested there); here it is only told.
    const started = useJobsStore.getState().started
    const follow = vi.fn(async () => {})
    useJobsStore.setState({ started: follow })
    const onStarted = vi.fn()
    const user = userEvent.setup()
    render(<UploadVersionControl dataset={dataset} onStarted={onStarted} />)
    await user.click(screen.getByTestId('dataset-upload-version'))
    await user.upload(screen.getByTestId('dataset-version-file-input'), new File(['a\n1\n'], 'acm_v2.csv'))
    await user.click(screen.getByTestId('dataset-version-submit'))
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith('job-v'))
    expect(upload).toHaveBeenCalledWith('p1', 'r1', 'ds-acm', expect.any(File),
      { signal: expect.any(AbortSignal), onProgress: expect.any(Function) })
    expect(screen.queryByTestId('dataset-version-dialog')).toBeNull()
    expect(screen.queryByTestId('discard-changes-bar')).toBeNull()
    expect(follow).toHaveBeenCalledWith('job-v')
    upload.mockRestore()
    useJobsStore.setState({ started })
  })
})

describe('a new version over the upload limit', () => {
  it('is refused before a byte is sent, with the limit and the way round it named', async () => {
    const upload = vi.spyOn(api, 'uploadDatasetVersion')
    const user = userEvent.setup()
    render(<UploadVersionControl dataset={dataset} />)
    await user.click(screen.getByTestId('dataset-upload-version'))
    const big = new File(['a'], 'acm_v2.csv')
    Object.defineProperty(big, 'size', { value: MAX_UPLOAD_BYTES + 1 })
    await user.upload(screen.getByTestId('dataset-version-file-input'), big)
    await user.click(screen.getByTestId('dataset-version-submit'))
    expect(screen.getByRole('alert')).toHaveTextContent(UPLOAD_TOO_LARGE)
    expect(upload).not.toHaveBeenCalled()
    expect(screen.getByTestId('dataset-version-dialog')).toBeInTheDocument()
    upload.mockRestore()
  })
})

describe('sending a new version shows how far it got and can be given up (D5, J8-F21)', () => {
  it('shows the bytes sent, cancels before the last byte, and keeps the file chosen to send again', async () => {
    let report: (p: import('@/lib/transfer').TransferProgress) => void = () => {}
    const upload = vi.spyOn(api, 'uploadDatasetVersion').mockImplementation((_p, _r, _d, _f, opts) => new Promise((_resolve, reject) => {
      report = (p) => opts?.onProgress?.(p)
      opts?.signal?.addEventListener('abort', () => reject(new ApiError(0, null, 'Upload cancelled — nothing changed.', { kind: 'cancelled' })))
    }))
    const onStarted = vi.fn()
    const user = userEvent.setup()
    render(<UploadVersionControl dataset={dataset} onStarted={onStarted} />)
    await user.click(screen.getByTestId('dataset-upload-version'))
    await user.upload(screen.getByTestId('dataset-version-file-input'), new File(['a\n1\n'], 'acm_v2.csv'))
    await user.click(screen.getByTestId('dataset-version-submit'))

    expect(await screen.findByTestId('dataset-version-progress')).toHaveTextContent('Uploading acm_v2.csv')
    report({ phase: 'sending', loaded: 1024, total: 4096 })
    await waitFor(() => expect(screen.getByTestId('dataset-version-progress-text')).toHaveTextContent('1.0 KB of 4.0 KB (25%)'))

    await user.click(screen.getByRole('button', { name: 'Cancel upload' }))

    const note = await screen.findByTestId('dataset-version-note')
    expect(note).toHaveTextContent('Upload cancelled — nothing changed.')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByTestId('dataset-version-progress')).toBeNull()
    expect(onStarted).not.toHaveBeenCalled()
    expect(screen.getByTestId('dataset-version-file-input-chosen')).toHaveTextContent('acm_v2.csv')
    expect(screen.getByTestId('dataset-version-submit')).toBeEnabled()
    upload.mockRestore()
  })

  // Tier D review: Stop unmounts with its bar, focus fell to <body>, and the dialog's Escape and Tab
  // trap (its own keydown) stopped answering. It now lands on Cancel.
  it('after Stop, focus is on Cancel inside the dialog, so Escape still reaches it', async () => {
    let report: (p: import('@/lib/transfer').TransferProgress) => void = () => {}
    const upload = vi.spyOn(api, 'uploadDatasetVersion').mockImplementation((_p, _r, _d, _f, opts) => new Promise((_resolve, reject) => {
      report = (p) => opts?.onProgress?.(p)
      opts?.signal?.addEventListener('abort', () => reject(new ApiError(0, null, 'Upload cancelled — nothing changed.', { kind: 'cancelled' })))
    }))
    const user = userEvent.setup()
    render(<UploadVersionControl dataset={dataset} />)
    await user.click(screen.getByTestId('dataset-upload-version'))
    await user.upload(screen.getByTestId('dataset-version-file-input'), new File(['a\n1\n'], 'acm_v2.csv'))
    await user.click(screen.getByTestId('dataset-version-submit'))
    await screen.findByTestId('dataset-version-progress')
    report({ phase: 'sending', loaded: 1024, total: 4096 })

    const stop = await screen.findByRole('button', { name: 'Cancel upload' })
    stop.focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('dataset-version-note')
    const dialog = screen.getByTestId('dataset-version-dialog')
    const cancel = within(dialog).getByRole('button', { name: 'cancel' })
    await waitFor(() => expect(cancel).toHaveFocus())

    // A chosen file asks before it is dropped (J2-F26): the dialog heard the Escape.
    await user.keyboard('{Escape}')
    expect(await within(dialog).findByTestId('discard-changes-bar')).toBeInTheDocument()
    await user.click(screen.getByTestId('discard-changes-confirm'))
    expect(screen.queryByTestId('dataset-version-dialog')).toBeNull()
    upload.mockRestore()
  })

  it('a refusal stays an error beside the file, with nothing sent', async () => {
    const upload = vi.spyOn(api, 'uploadDatasetVersion').mockRejectedValue(
      new ApiError(409, null, 'This dataset is read live — there is no copy to replace.', { kind: 'conflict' }))
    const user = userEvent.setup()
    render(<UploadVersionControl dataset={dataset} />)
    await user.click(screen.getByTestId('dataset-upload-version'))
    await user.upload(screen.getByTestId('dataset-version-file-input'), new File(['a\n1\n'], 'acm_v2.csv'))
    await user.click(screen.getByTestId('dataset-version-submit'))

    expect(await screen.findByRole('alert')).toHaveTextContent('read live')
    expect(screen.queryByTestId('dataset-version-progress')).toBeNull()
    upload.mockRestore()
  })
})
