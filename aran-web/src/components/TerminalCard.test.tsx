import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PromptHeader } from './TerminalCard'

/** The `$ command` bar: a card's or a list's command is chrome, a dialog's can be selected. */

function commandClass(html: string): string | undefined {
  return /<span class="([^"]*)"><span><span class="text-primary">\$<\/span>/.exec(html)?.[1]
}

describe('PromptHeader', () => {
  it('keeps a card\'s command out of a text selection', () => {
    expect(commandClass(renderToStaticMarkup(<PromptHeader command="ls datasets" />)))
      .toBe('text-[11px] font-mono text-muted-foreground select-none inline-flex items-center gap-1.5')
  })

  it('leaves a selectable command selectable', () => {
    expect(commandClass(renderToStaticMarkup(<PromptHeader command="cat cube/cube.yaml" nbsp selectable />)))
      .toBe('text-[11px] font-mono text-muted-foreground inline-flex items-center gap-1.5')
  })
})
