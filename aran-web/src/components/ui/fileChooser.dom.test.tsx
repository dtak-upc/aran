import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { FileChooser } from './FileChooser'

/**
 * The one file picker (C3 review): keyboard focus follows the control across its two states — the
 * zone unmounts when a file is chosen, Remove unmounts itself — and the zone, which is what the
 * keyboard reaches, is announced as the field it fills.
 */

function Harness({ initial = null }: { initial?: File | null }) {
  const [file, setFile] = useState<File | null>(initial)
  return (
    <div>
      <label id="file-label" htmlFor="file">file — csv, json or parquet</label>
      <FileChooser id="file" labelId="file-label" file={file} onChoose={setFile} testId="file-input" />
      <button type="button">after</button>
    </div>
  )
}

describe('FileChooser', () => {
  it('announces the zone as the field it fills, then what to do', () => {
    render(<Harness />)
    expect(screen.getByTestId('file-input-zone'))
      .toHaveAccessibleName('file — csv, json or parquet drop a file here or choose one')
  })

  it('a chosen file puts focus on its Remove; removing it puts focus back on the zone', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    screen.getByTestId('file-input-zone').focus()

    // What the system picker does when it closes: a change on the input, focus untouched (the zone
    // opened it programmatically). user.upload would click the input itself and focus it.
    fireEvent.change(screen.getByTestId('file-input'), { target: { files: [new File(['a\n1\n'], 'acm_v2.csv')] } })
    const remove = screen.getByRole('button', { name: 'Remove acm_v2.csv' })
    expect(remove).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(screen.queryByTestId('file-input-chosen')).toBeNull()
    expect(screen.getByTestId('file-input-zone')).toHaveFocus()
  })

  it('a file set from outside does not take the focus', () => {
    const { rerender } = render(<Harness />)
    screen.getByRole('button', { name: 'after' }).focus()
    rerender(<Harness initial={new File(['a'], 'x.csv')} />)
    expect(screen.getByRole('button', { name: 'after' })).toHaveFocus()
  })
})
