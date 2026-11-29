import { describe, expect, it } from 'vitest'
import { BUILTIN_THEMES } from './builtinThemes.js'
import { COLOR_KEYS } from './parseTheme.js'
import {
  EMPTY_APPEARANCE,
  currentTheme,
  importedThemeId,
  withImportedTheme,
  withoutImportedTheme,
} from './theme.js'
import { contrast, isLightTheme, uiColors } from './uiColors.js'

const byId = (id) => BUILTIN_THEMES.find((t) => t.id === id)
const colors = { ...byId('black').colors }

describe('built-in themes', () => {
  it('each sets every color as #rrggbb, with unique ids', () => {
    expect(new Set(BUILTIN_THEMES.map((t) => t.id)).size).toBe(BUILTIN_THEMES.length)
    for (const theme of BUILTIN_THEMES) {
      expect(Object.keys(theme.colors).sort(), theme.id).toEqual([...COLOR_KEYS].sort())
      for (const value of Object.values(theme.colors)) expect(value).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('Black and OLED are pitch black; OLED keeps the whole window black', () => {
    expect(byId('black').colors.background).toBe('#000000')
    const oled = uiColors(byId('oled'))
    expect([oled['ui-bg'], oled['ui-sidebar'], oled['ui-panel']]).toEqual(['#000000', '#000000', '#000000'])
    expect(uiColors(byId('black'))['ui-panel']).not.toBe('#000000')
  })
})

describe('uiColors', () => {
  it('Dark keeps the app’s old VS Code grays', () => {
    const ui = uiColors(byId('dark'))
    expect(ui['ui-bg']).toBe('#1e1e1e')
    expect(ui['ui-sidebar']).toBe('#181818')
    expect(ui['ui-border']).toBe('#333333')
    expect(ui['ui-fg']).toBe('#cccccc')
  })

  it.each(BUILTIN_THEMES.map((t) => [t.name, t]))('%s: text and status colors read on the background', (_n, theme) => {
    const ui = uiColors(theme)
    // ui-fg is the theme's own text color (Solarized Light's is 4.1:1 by design).
    expect(contrast(ui['ui-fg'], ui['ui-bg'])).toBeGreaterThanOrEqual(4)
    expect(contrast(ui['ui-strong'], ui['ui-bg'])).toBeGreaterThanOrEqual(4.5)
    for (const key of ['ui-accent', 'ui-warn', 'ui-error', 'ui-ok']) {
      expect(contrast(ui[key], ui['ui-bg']), key).toBeGreaterThanOrEqual(2.9)
    }
    expect(contrast(ui['ui-border'], ui['ui-bg'])).toBeGreaterThanOrEqual(1.29)
  })

  it('tells light themes from dark ones', () => {
    expect(isLightTheme(byId('light'))).toBe(true)
    expect(isLightTheme(byId('solarized-light'))).toBe(true)
    expect(isLightTheme(byId('dracula'))).toBe(false)
  })
})

describe('Appearance helpers', () => {
  it('falls back to Dark when nothing or a removed theme is chosen', () => {
    expect(currentTheme(EMPTY_APPEARANCE).id).toBe('dark')
    expect(currentTheme({ theme: 'imported:gone', imported_themes: [] }).id).toBe('dark')
    expect(currentTheme({ theme: 'nord', imported_themes: [] }).id).toBe('nord')
  })

  it('imports a theme under a fresh id and chooses it', () => {
    let a = withImportedTheme(EMPTY_APPEARANCE, { name: 'My Theme!', colors })
    expect(a.theme).toBe('imported:my-theme')
    a = withImportedTheme(a, { name: 'My theme', colors })
    expect(a.theme).toBe('imported:my-theme-2')
    expect(currentTheme(a).name).toBe('My theme')
    expect(importedThemeId('Ünïcode ✨', a)).toBe('imported:unicode')
  })

  it('removing the chosen imported theme goes back to the default', () => {
    const a = withImportedTheme(EMPTY_APPEARANCE, { name: 'Mine', colors })
    const removed = withoutImportedTheme(a, a.theme)
    expect(removed.imported_themes).toEqual([])
    expect(currentTheme(removed).id).toBe('dark')
    const other = withoutImportedTheme({ ...a, theme: 'nord' }, a.theme)
    expect(other.theme).toBe('nord')
  })
})
