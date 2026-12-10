import { describe, expect, it } from 'vitest'
import { FIRST_RUN_LOG_COMMAND } from './FirstRunCard'

/**
 * The card's log command must find the owner's username whichever way the install announced it
 * (`AdminBootstrap.announce`): the generated-password banner, or — with `ARAN_ADMIN_PASSWORD` set,
 * which prints no banner — the one line "Bootstrapped tenant '…' with owner '…'". The command used
 * to grep for the banner alone, so on a configured install it printed nothing and the reader never
 * learned the username (C6 review). The sample lines are `AdminBootstrap`'s own log texts.
 */

const pattern = (): RegExp => {
  const match = FIRST_RUN_LOG_COMMAND.match(/grep (?:-\S+ )*-E '([^']+)'/)
  expect(match, 'the command greps with -E and a quoted pattern').not.toBeNull()
  return new RegExp(match![1])
}

describe('the first-run card\'s log command', () => {
  it('finds the generated-password banner', () => {
    expect('│  Aran first-run administrator                                      │').toMatch(pattern())
  })

  it('finds the line a configured-password install prints instead of a banner', () => {
    expect("Bootstrapped tenant 'default' with owner 'alice'.").toMatch(pattern())
  })

  it('still asks the standalone stack\'s app container, and keeps the banner\'s password lines', () => {
    expect(FIRST_RUN_LOG_COMMAND).toContain('compose.standalone.yml logs aran-app')
    // The password sits three lines under the banner title.
    expect(FIRST_RUN_LOG_COMMAND).toMatch(/grep -A3 /)
  })
})
