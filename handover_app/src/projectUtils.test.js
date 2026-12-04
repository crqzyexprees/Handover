import { describe, expect, it } from 'vitest'
import {
  instanceLabel,
  preferenceChanges,
  shellAvailable,
  terminalKindLabel,
} from './projectUtils.js'

describe('terminal labels', () => {
  it('name where a terminal runs and its shell', () => {
    expect(terminalKindLabel({ sandbox_mode: 'docker', shell: 'zsh' })).toBe('Docker · zsh')
  })

  it('use the Instance Name, else the Instance Number', () => {
    const unnamed = { number: 3, name: null, sandbox_mode: 'native', shell: 'bash' }
    expect(instanceLabel(unnamed)).toBe('Terminal 3')
    expect(instanceLabel(unnamed, { kind: true })).toBe('Terminal 3 · Native · bash')
    expect(instanceLabel({ ...unnamed, name: 'api' }, { kind: true })).toBe('api')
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

describe('preferenceChanges', () => {
  const loginZsh = { shell: 'zsh', shell_chosen: false }
  it('keeps following the login shell when only the config switch changed', () => {
    expect(preferenceChanges(loginZsh, 'zsh', true)).toEqual({ docker_shell_config: true })
  })
  it('saves a different shell as a pick', () => {
    expect(preferenceChanges(loginZsh, 'bash', false)).toEqual({
      docker_shell_config: false,
      shell: 'bash',
    })
  })
  it('keeps an earlier pick saved', () => {
    expect(preferenceChanges({ shell: 'bash', shell_chosen: true }, 'bash', false)).toEqual({
      docker_shell_config: false,
      shell: 'bash',
    })
  })
})
