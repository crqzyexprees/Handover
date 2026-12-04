/**
 * Finding text in a terminal's output: highlight colors that suit the
 * current Theme, and the "3 of 12" count.
 */

const FALLBACK_BG = '#1e1e1e'
const FALLBACK_MATCH = '#e5c07b'

/** `#rgb` or `#rrggbb` → [r, g, b]; null for anything else. */
function parseHex(color) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color ?? '')
  if (!m) return null
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
}

/** `amount` of the way from color `a` to `b`, as `#rrggbb`. */
export function mixColors(a, b, amount) {
  const from = parseHex(a) ?? parseHex(FALLBACK_BG)
  const to = parseHex(b) ?? parseHex(FALLBACK_MATCH)
  return `#${from
    .map((c, i) => Math.round(c + (to[i] - c) * amount))
    .map((c) => c.toString(16).padStart(2, '0'))
    .join('')}`
}

/**
 * Search decorations for xterm's search addon, from the Theme's yellow:
 * every match tinted, the current one stronger and outlined.
 */
export function findDecorations(theme = {}) {
  const bg = theme.background
  const accent = parseHex(theme.yellow) ? theme.yellow : FALLBACK_MATCH
  return {
    matchBackground: mixColors(bg, accent, 0.3),
    matchOverviewRuler: mixColors(bg, accent, 0.6),
    activeMatchBackground: mixColors(bg, accent, 0.6),
    activeMatchBorder: mixColors(bg, accent, 1),
    activeMatchColorOverviewRuler: mixColors(bg, accent, 1),
  }
}

/**
 * The count shown beside the find box, or '' with nothing typed. The
 * search addon reports index -1 when there are more matches than it marks.
 */
export function findCountLabel(query, results) {
  if (!query) return ''
  if (!results) return ''
  const { resultIndex, resultCount } = results
  if (resultCount === 0) return 'No results'
  if (resultIndex < 0) return `${resultCount}+ matches`
  return `${resultIndex + 1} of ${resultCount}`
}
