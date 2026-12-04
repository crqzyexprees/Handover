import { describe, expect, it } from 'vitest'
import { actionFor, instancePosition, matchesCombo, parseCombo, withShortcut } from './keymap.js'

const key = (over) => ({
  key: '',
  code: '',
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...over,
})

describe('keymap', () => {
  it('parses combinations, including a "+" key', () => {
    expect(parseCombo('Ctrl+Shift+T')).toEqual({ ctrl: true, shift: true, alt: false, key: 'T' })
    expect(parseCombo('Ctrl+Shift++')).toEqual({ ctrl: true, shift: true, alt: false, key: '+' })
  })

  it('matches letters and digits by physical key', () => {
    expect(matchesCombo('Ctrl+Shift+T', key({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }))).toBe(true)
    // Shift turns 0 into ")" on a US keyboard.
    expect(matchesCombo('Ctrl+Shift+0', key({ key: ')', code: 'Digit0', ctrlKey: true, shiftKey: true }))).toBe(true)
  })

  it('needs exactly the listed modifiers', () => {
    expect(matchesCombo('Ctrl+Tab', key({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(matchesCombo('Alt+1', key({ key: '1', code: 'Digit1', altKey: true, ctrlKey: true }))).toBe(false)
  })

  it('finds the action in a scope', () => {
    expect(actionFor('app', key({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true }))).toBe('nextProject')
    expect(actionFor('app', key({ key: '9', code: 'Digit9', altKey: true }))).toBe('lastInstance')
    expect(actionFor('terminal', key({ key: 'Insert', code: 'Insert', shiftKey: true }))).toBe('paste')
    expect(actionFor('app', key({ key: 'a', code: 'KeyA' }))).toBeNull()
  })

  it('writes tooltips and terminal positions', () => {
    expect(withShortcut('New terminal', 'newInstance')).toBe('New terminal (Ctrl+Shift+T)')
    expect(instancePosition('instance3')).toBe(3)
    expect(instancePosition('lastInstance')).toBe(Infinity)
    expect(instancePosition('toggleSidebar')).toBeNull()
  })
})
