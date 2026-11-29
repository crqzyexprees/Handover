/**
 * Reads another terminal's theme file into a Theme's colors (xterm.js
 * names). Handles kitty, Ghostty, Alacritty (TOML and YAML), WezTerm, foot,
 * Windows Terminal, iTerm2 (.itermcolors), Xresources and Handover's own
 * export, which covers the formats iTerm2-Color-Schemes and most theme
 * repositories publish.
 */

export const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
]

export const COLOR_KEYS = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  'selectionForeground',
  ...ANSI_KEYS,
]

export const SUPPORTED_FORMATS =
  'kitty, Ghostty, Alacritty, WezTerm, foot, Windows Terminal, iTerm2 (.itermcolors) and Xresources'

/** File extensions the import picker offers (theme files often have none). */
export const THEME_FILE_ACCEPT =
  '.conf,.toml,.yml,.yaml,.json,.itermcolors,.ini,.Xresources,.xresources,.theme,.txt,text/plain,application/json'

export class ThemeParseError extends Error {}

/** `#rrggbb` from `#rgb`, `#rrggbb`, `0xrrggbb`, `rgb:rr/gg/bb` or bare hex; else null. */
export function normalizeColor(value) {
  if (typeof value !== 'string') return null
  const s = value.trim().replace(/^['"]|['"]$/g, '')
  let m = /^(?:#|0x)?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s)
  if (m) return `#${m[1].toLowerCase()}`
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s)
  if (m) return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase()
  m = /^rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})$/i.exec(s)
  if (m) {
    const channel = (h) => Math.round((parseInt(h, 16) / (16 ** h.length - 1)) * 255)
    return toHex([channel(m[1]), channel(m[2]), channel(m[3])])
  }
  return null
}

function toHex(rgb) {
  return `#${rgb.map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`
}

/**
 * @param {string} text  the file's contents
 * @param {string} [fileName]
 * @returns {{ name: string, colors: Record<string, string> }}
 */
export function parseTheme(text, fileName = '') {
  if (typeof text !== 'string' || !text.trim()) {
    throw new ThemeParseError('The file is empty.')
  }
  const trimmed = text.trim()
  let parsed
  if (trimmed.startsWith('<')) parsed = parsePlist(trimmed)
  // A JSON array, not an INI/TOML section header like foot's [colors-dark].
  else if (/^(\{|\[\s*[{[])/.test(trimmed)) parsed = parseJson(trimmed)
  else parsed = parseLines(text)

  const colors = complete(parsed.colors)
  const name = cleanName(parsed.name) || nameFromFile(fileName) || 'Imported theme'
  return { name, colors }
}

function cleanName(name) {
  return typeof name === 'string' ? name.trim().slice(0, 80) : ''
}

function nameFromFile(fileName) {
  const base = String(fileName).split(/[\\/]/).pop() ?? ''
  return cleanName(base.replace(/\.(conf|toml|ya?ml|json|itermcolors|ini|theme|txt|xresources)$/i, ''))
}

/** Checks the required colors and fills what a theme may leave out. */
function complete(found) {
  const missing = ['background', 'foreground', ...ANSI_KEYS.slice(0, 8)].filter((k) => !found[k])
  if (missing.includes('background') || missing.includes('foreground')) {
    throw new ThemeParseError(
      `No background and foreground colors found. Handover reads ${SUPPORTED_FORMATS} theme files.`,
    )
  }
  if (missing.length > 0) {
    throw new ThemeParseError(`The theme doesn't set these colors: ${missing.join(', ')}.`)
  }
  const colors = {}
  for (const key of COLOR_KEYS) {
    if (found[key]) colors[key] = found[key]
  }
  // Bright colors default to the normal ones, like most terminals.
  ANSI_KEYS.slice(8).forEach((key, i) => {
    colors[key] ??= colors[ANSI_KEYS[i]]
  })
  colors.cursor ??= colors.foreground
  colors.cursorAccent ??= colors.background
  return colors
}

// ── JSON: Windows Terminal scheme (or settings.json), xterm.js / Handover ──

const JSON_ALIASES = {
  purple: 'magenta',
  brightPurple: 'brightMagenta',
  cursorColor: 'cursor',
  selectionForeground: 'selectionForeground',
}

function parseJson(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new ThemeParseError("The file looks like JSON but isn't valid JSON.")
  }
  // Windows Terminal settings.json: take its first color scheme.
  if (Array.isArray(data?.schemes)) data = data.schemes[0]
  if (Array.isArray(data)) data = data[0]
  if (data && typeof data.colors === 'object' && !Array.isArray(data.colors)) {
    data = { name: data.name, ...data.colors }
  }
  if (!data || typeof data !== 'object') throw new ThemeParseError('No theme found in the JSON.')
  const colors = {}
  for (const [rawKey, value] of Object.entries(data)) {
    const key = JSON_ALIASES[rawKey] ?? rawKey
    const color = normalizeColor(value)
    if (color && COLOR_KEYS.includes(key)) colors[key] = color
  }
  return { name: data.name, colors }
}

// ── iTerm2 .itermcolors (XML property list) ──────────────────────────────

const PLIST_KEYS = {
  'Background Color': 'background',
  'Foreground Color': 'foreground',
  'Cursor Color': 'cursor',
  'Cursor Text Color': 'cursorAccent',
  'Selection Color': 'selectionBackground',
  'Selected Text Color': 'selectionForeground',
}

function parsePlist(text) {
  const colors = {}
  const entry = /<key>([^<]+)<\/key>\s*<dict>([\s\S]*?)<\/dict>/g
  for (const [, rawKey, body] of text.matchAll(entry)) {
    const ansi = /^Ansi (\d+) Color$/.exec(rawKey)
    const key = ansi ? ANSI_KEYS[Number(ansi[1])] : PLIST_KEYS[rawKey]
    if (!key) continue
    const component = (name) => {
      const m = new RegExp(`<key>${name} Component</key>\\s*<(?:real|integer)>([^<]+)<`).exec(body)
      return m ? Number(m[1]) : NaN
    }
    const rgb = ['Red', 'Green', 'Blue'].map((c) => Math.round(component(c) * 255))
    if (rgb.every(Number.isFinite)) colors[key] = toHex(rgb)
  }
  return { name: '', colors }
}

// ── Line-based: kitty, Ghostty, Alacritty, WezTerm, foot, Xresources ────

/** Sections whose colors aren't the terminal's own (Alacritty, WezTerm). */
const IGNORED_SECTION =
  /search|vi_mode|hints|footer|line_indicator|dim|matches|focused|tab_bar|indexed|scrollbar|split|compose|visual_bell|copy_mode|quick_select|launcher/

const DIRECT_KEYS = {
  background: 'background',
  foreground: 'foreground',
  cursor: 'cursor',
  cursor_color: 'cursor',
  cursorcolor: 'cursor',
  cursor_bg: 'cursor',
  cursor_text_color: 'cursorAccent',
  cursor_text: 'cursorAccent',
  cursor_fg: 'cursorAccent',
  selection_background: 'selectionBackground',
  selection_bg: 'selectionBackground',
  selection_foreground: 'selectionForeground',
  selection_fg: 'selectionForeground',
}

/** Alacritty's named colors under [colors.normal] / [colors.bright]. */
const NAMED = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

function parseLines(text) {
  const colors = {}
  let name = ''
  let section = ''
  let yamlStack = []
  const set = (key, value) => {
    const color = normalizeColor(value)
    if (key && color) colors[key] = color
  }
  const setIndex = (i, value) => {
    if (i >= 0 && i < 16) set(ANSI_KEYS[i], value)
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '')
    const trimmed = line.trim()
    if (!trimmed) continue
    // kitty themes: "## name: Dracula"
    const named = /^#+\s*name:\s*(.+)$/i.exec(trimmed)
    if (named) {
      name ||= named[1]
      continue
    }
    if (/^[#!;]/.test(trimmed)) continue

    const header = /^\[([^\]]+)\]$/.exec(trimmed)
    if (header) {
      section = header[1].toLowerCase()
      yamlStack = []
      continue
    }

    const m = /^([A-Za-z0-9_.*-]+)\s*(?:[:=]\s*|\s+)(.*)$/.exec(trimmed)
    if (!m) continue
    let [, rawKey, value] = m
    value = value.replace(/\s+#.*$/, '').trim()

    // YAML nesting (Alacritty .yml): "  normal:" opens a section.
    if (/^[\w-]+:$/.test(trimmed)) {
      const indent = line.length - line.trimStart().length
      yamlStack = yamlStack.filter((s) => s.indent < indent)
      yamlStack.push({ indent, key: rawKey.toLowerCase() })
      continue
    }
    if (yamlStack.length) {
      const indent = line.length - line.trimStart().length
      yamlStack = yamlStack.filter((s) => s.indent < indent)
    }
    const where = [section, ...yamlStack.map((s) => s.key)].join('.')
    if (IGNORED_SECTION.test(where)) continue

    // Xresources: "*.color0", "URxvt*background", "XTerm.vt100.foreground".
    const key = rawKey.split(/[.*]/).filter(Boolean).pop().toLowerCase().replace(/-/g, '_')
    const leaf = where.split('.').pop()

    // WezTerm: ansi = [...] / brights = [...]
    if ((key === 'ansi' || key === 'brights') && value.startsWith('[')) {
      const list = value.match(/["']([^"']+)["']/g) ?? []
      list.forEach((c, i) => setIndex(i + (key === 'brights' ? 8 : 0), c))
      continue
    }
    // Ghostty: palette = 0=#21222c
    if (key === 'palette') {
      const p = /^(\d+)\s*=\s*(\S+)$/.exec(value)
      if (p) setIndex(Number(p[1]), p[2])
      continue
    }
    // kitty / Xresources "color0", foot "regular0" / "bright0"
    const idx = /^(?:color_?|regular)(\d+)$/.exec(key)
    if (idx) {
      setIndex(Number(idx[1]), value)
      continue
    }
    const brightIdx = /^bright(\d)$/.exec(key)
    if (brightIdx) {
      setIndex(Number(brightIdx[1]) + 8, value)
      continue
    }
    // Alacritty [colors.normal] black = '#...' / [colors.bright]
    if (NAMED.includes(key) && (leaf === 'normal' || leaf === 'bright')) {
      setIndex(NAMED.indexOf(key) + (leaf === 'bright' ? 8 : 0), value)
      continue
    }
    // Alacritty [colors.cursor] cursor/text, [colors.selection] background/text
    if (leaf === 'cursor' && (key === 'cursor' || key === 'text')) {
      set(key === 'cursor' ? 'cursor' : 'cursorAccent', value)
      continue
    }
    if (leaf === 'selection' && (key === 'background' || key === 'text')) {
      set(key === 'background' ? 'selectionBackground' : 'selectionForeground', value)
      continue
    }
    // foot: "cursor=<text> <cursor>"
    if (key === 'cursor' && /^\S+\s+\S+$/.test(value)) {
      const [textColor, cursorColor] = value.split(/\s+/)
      set('cursorAccent', textColor)
      set('cursor', cursorColor)
      continue
    }
    set(DIRECT_KEYS[key], value.split(/\s+/)[0])
  }
  return { name, colors }
}
