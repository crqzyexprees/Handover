/**
 * The Theme in use: which one the user's Appearance picks, and painting it
 * onto the window (CSS variables) and every terminal (xterm theme).
 */
import { setTerminalTheme } from '../terminalSession.js'
import { BUILTIN_THEMES, DEFAULT_THEME_ID } from './builtinThemes.js'
import { isLightTheme, terminalTheme, uiColors } from './uiColors.js'

/** Last applied Theme, so the next start paints it before the backend answers. */
const CACHE_KEY = 'handover.theme'

export const IMPORTED_PREFIX = 'imported:'

export const EMPTY_APPEARANCE = { imported_themes: [] }

/** Built-in Themes, then the user's imported ones. */
export function allThemes(appearance) {
  const imported = (appearance?.imported_themes ?? []).map((t) => ({ ...t, imported: true }))
  return [...BUILTIN_THEMES, ...imported]
}

/** The Theme `appearance` picks; the default one if it is gone. */
export function currentTheme(appearance) {
  const themes = allThemes(appearance)
  const id = appearance?.theme ?? DEFAULT_THEME_ID
  return themes.find((t) => t.id === id) ?? themes.find((t) => t.id === DEFAULT_THEME_ID)
}

/** An id for a newly imported Theme that no other Theme has. */
export function importedThemeId(name, appearance) {
  const slug =
    String(name)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'theme'
  const taken = new Set(allThemes(appearance).map((t) => t.id))
  let id = `${IMPORTED_PREFIX}${slug}`
  for (let n = 2; taken.has(id); n++) id = `${IMPORTED_PREFIX}${slug}-${n}`
  return id
}

/** Appearance with `parsed` ({ name, colors }) added and chosen. */
export function withImportedTheme(appearance, parsed) {
  const base = appearance ?? EMPTY_APPEARANCE
  const id = importedThemeId(parsed.name, base)
  return {
    ...base,
    theme: id,
    imported_themes: [...(base.imported_themes ?? []), { id, name: parsed.name, colors: parsed.colors }],
  }
}

/** Appearance without imported Theme `id` (back to the default if it was chosen). */
export function withoutImportedTheme(appearance, id) {
  const next = {
    ...appearance,
    imported_themes: (appearance.imported_themes ?? []).filter((t) => t.id !== id),
  }
  if (next.theme === id) delete next.theme
  return next
}

/** What painting a Theme sets: CSS variables, color scheme, terminal colors. */
export function themePaint(theme) {
  const light = isLightTheme(theme)
  return {
    vars: uiColors(theme),
    scheme: light ? 'light' : 'dark',
    terminal: terminalTheme(theme),
    // Prompts and tools assume a dark terminal; keep their text readable on
    // light themes. Dark themes show their colors exactly.
    minimumContrastRatio: light ? 4.5 : 1,
  }
}

function paint({ vars, scheme, terminal, minimumContrastRatio }) {
  const root = document.documentElement
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(`--${name}`, value)
  root.style.colorScheme = scheme
  root.dataset.theme = scheme
  setTerminalTheme(terminal, minimumContrastRatio ?? 1)
}

export function applyTheme(theme) {
  const p = themePaint(theme)
  paint(p)
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(p))
  } catch {
    // private mode or storage off: the next start just paints after loading
  }
}

/** Paints the last session's Theme right away (before the backend answers). */
export function applyCachedTheme() {
  try {
    const p = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null')
    if (p?.vars && p.terminal) paint(p)
  } catch {
    // nothing cached
  }
}
