import { describe, expect, it } from 'vitest'
import { getTerminalSidebarLabel, shellAvailable, terminalKindLabel } from './projectUtils.js'

describe('terminal labels', () => {
  it('name where a terminal runs and its shell', () => {
    expect(terminalKindLabel({ sandbox_mode: 'docker', shell: 'zsh' })).toBe('Docker · zsh')
    expect(getTerminalSidebarLabel({ sandbox_mode: 'native', shell: 'bash' }, 1)).toBe(
      'Terminal 2 (Native · bash)',
    )
  })

  it('leave out the shell when an older backend sent none', () => {
    expect(terminalKindLabel({ sandbox_mode: 'native' })).toBe('Native')
  })
})

describe('shellAvailable', () => {
  const prefs = { shell: 'bash', native_shells: ['bash'] }
  it('Docker terminals have both shells', () => {
    expect(shellAvailable(prefs, 'zsh', 'docker')).toBe(true)
  })
  it('native terminals need the shell installed', () => {
    expect(shellAvailable(prefs, 'zsh', 'native')).toBe(false)
    expect(shellAvailable(prefs, 'bash', 'native')).toBe(true)
  })
})
