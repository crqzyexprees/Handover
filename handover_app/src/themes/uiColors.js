/**
 * The app's own colors (sidebar, tabs, borders, buttons, warnings) from a
 * Theme's terminal colors, so any terminal theme dresses the whole window.
 * Numbers were tuned so the Dark theme reproduces the app's old VS Code
 * grays (#1e1e1e editor, #252526 panels, #333333 borders, #808080 hints).
 */

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function hex([r, g, b]) {
  return `#${[r, g, b].map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join('')}`
}

/** `a` moved `amount` (0–1) of the way to `b`. */
export function mix(a, b, amount) {
  const x = rgb(a)
  const y = rgb(b)
  return hex(x.map((c, i) => c + (y[i] - c) * amount))
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(color) {
  const [r, g, b] = rgb(color).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

export function isLightTheme(theme) {
  return luminance(theme.colors.background) > 0.4
}

/** `color`, moved toward `toward` until it reads on `bg` (WCAG ratio `min`). */
function readable(color, bg, toward, min = 3) {
  let out = color
  for (let step = 1; step <= 10 && contrast(out, bg) < min; step++) {
    out = mix(color, toward, step / 10)
  }
  return out
}

/**
 * CSS custom properties (without the leading `--`) for a Theme.
 * `theme.flat` keeps every surface the terminal's own background (OLED).
 * @returns {Record<string, string>}
 */
export function uiColors(theme) {
  const c = theme.colors
  const bg = c.background
  const fg = c.foreground
  const light = isLightTheme(theme)
  const flat = Boolean(theme.flat)
  const ink = light ? '#000000' : '#ffffff'
  const surface = (amount) => (flat ? bg : mix(bg, fg, amount))
  /** bg moved toward fg by at least `amount`, and further until it stands out by `min`. */
  const lift = (amount, min) => {
    let out = mix(bg, fg, amount)
    for (let a = amount; a < 0.5 && contrast(out, bg) < min; a += 0.01) out = mix(bg, fg, a)
    return out
  }

  // On dark themes the bright colors are the ones that read as UI text
  // (Dark's bright blue is VS Code's #3794ff family).
  const pick = (name) => {
    const bright = c[`bright${name[0].toUpperCase()}${name.slice(1)}`]
    return readable(light ? c[name] : (bright ?? c[name]), bg, ink)
  }
  const accent = pick('blue')
  const warn = pick('yellow')
  const error = pick('red')
  const ok = pick('green')
  const tint = (color) => ({
    bg: mix(bg, color, light ? 0.12 : 0.14),
    border: mix(bg, color, light ? 0.45 : 0.38),
  })
  const warnTint = tint(warn)
  const errorTint = tint(error)
  const okTint = tint(ok)

  return {
    'ui-bg': bg,
    'ui-sidebar': flat ? bg : light ? mix(bg, fg, 0.03) : mix(bg, '#000000', 0.2),
    'ui-panel': surface(0.04),
    'ui-hover': lift(flat ? 0.1 : 0.08, 1.12),
    'ui-active': lift(flat ? 0.16 : 0.13, 1.25),
    'ui-border': lift(flat ? 0.16 : 0.12, 1.3),
    'ui-fg': fg,
    'ui-strong': mix(fg, ink, light ? 0.4 : 0.6),
    'ui-muted': mix(fg, bg, 0.45),
    'ui-faint': mix(fg, bg, 0.62),
    'ui-accent': accent,
    'ui-accent-bg': mix(bg, accent, 0.16),
    'ui-warn': warn,
    'ui-warn-bg': warnTint.bg,
    'ui-warn-border': warnTint.border,
    'ui-error': error,
    'ui-error-bg': errorTint.bg,
    'ui-error-border': errorTint.border,
    'ui-ok': ok,
    'ui-ok-bg': okTint.bg,
    'ui-ok-border': okTint.border,
  }
}

/** xterm.js theme for a Theme (its colors plus a readable selection). */
export function terminalTheme(theme) {
  const c = theme.colors
  return {
    ...c,
    selectionBackground: c.selectionBackground ?? mix(c.background, c.foreground, 0.25),
  }
}
