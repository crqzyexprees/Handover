/**
 * Every keyboard shortcut in one table, so they can be listed or remapped
 * in one place.
 *
 * `app` shortcuts work anywhere in the window (unless a dialog is open);
 * `terminal` shortcuts work while a terminal has focus. A shortcut can have
 * several key combinations; the first is the one shown in tooltips.
 *
 * Letters and digits match the physical key (`event.code`), so Ctrl+Shift+0
 * still works when Shift turns the key into ")".
 */

export const KEYMAP = {
  app: {
    newProject: ['Ctrl+N'],
    newInstance: ['Ctrl+Shift+T'],
    closeInstance: ['Ctrl+Shift+W'],
    toggleSidebar: ['Ctrl+Shift+B'],
    nextInstance: ['Ctrl+Tab'],
    nextProject: ['Ctrl+Shift+Tab'],
    instance1: ['Alt+1'],
    instance2: ['Alt+2'],
    instance3: ['Alt+3'],
    instance4: ['Alt+4'],
    instance5: ['Alt+5'],
    instance6: ['Alt+6'],
    instance7: ['Alt+7'],
    instance8: ['Alt+8'],
    lastInstance: ['Alt+9'],
  },
  terminal: {
    copy: ['Ctrl+Shift+C', 'Ctrl+Insert'],
    // Only while text is selected; otherwise Ctrl+C goes to the shell.
    copySelection: ['Ctrl+C'],
    paste: ['Ctrl+Shift+V', 'Shift+Insert'],
    selectAll: ['Ctrl+Shift+A'],
    find: ['Ctrl+Shift+F'],
    zoomIn: ['Ctrl+Shift+=', 'Ctrl+Shift++'],
    zoomOut: ['Ctrl+Shift+-'],
    zoomReset: ['Ctrl+Shift+0'],
    scrollToTop: ['Ctrl+Shift+Home'],
    scrollToBottom: ['Ctrl+Shift+End'],
  },
}

/** Keys whose `event.code` doesn't follow from their name. */
const SYMBOL_CODES = {
  '=': ['Equal', 'NumpadEqual'],
  '+': ['Equal', 'NumpadAdd'],
  '-': ['Minus', 'NumpadSubtract'],
}

/** `'Ctrl+Shift+T'` → `{ ctrl, shift, alt, key }`. */
export function parseCombo(combo) {
  // The last part is the key itself, which may be "+".
  const parts = combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo.split('+')
  const key = parts.pop()
  const mods = new Set(parts.map((p) => p.toLowerCase()))
  return { ctrl: mods.has('ctrl'), shift: mods.has('shift'), alt: mods.has('alt'), key }
}

function keyMatches(key, event) {
  if (/^[a-z]$/i.test(key)) return event.code === `Key${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) return event.code === `Digit${key}` || event.code === `Numpad${key}`
  if (SYMBOL_CODES[key]) return SYMBOL_CODES[key].includes(event.code) || event.key === key
  return event.key === key
}

/** Whether a keydown event is exactly `combo` (Cmd counts as Ctrl). */
export function matchesCombo(combo, event) {
  const want = parseCombo(combo)
  const ctrl = event.ctrlKey || event.metaKey
  return (
    ctrl === want.ctrl &&
    event.shiftKey === want.shift &&
    event.altKey === want.alt &&
    keyMatches(want.key, event)
  )
}

/** The name of the shortcut in `scope` that `event` presses, or null. */
export function actionFor(scope, event) {
  for (const [action, combos] of Object.entries(KEYMAP[scope])) {
    if (combos.some((combo) => matchesCombo(combo, event))) return action
  }
  return null
}

/** The combination shown for an action, e.g. `'Ctrl+Shift+T'`. */
export function shortcutLabel(action, scope = 'app') {
  return KEYMAP[scope][action]?.[0] ?? ''
}

/** A tooltip with its shortcut: `'New terminal (Ctrl+Shift+T)'`. */
export function withShortcut(text, action, scope = 'app') {
  const keys = shortcutLabel(action, scope)
  return keys ? `${text} (${keys})` : text
}

/** The app action that focuses the Nth terminal (1-based), if there is one. */
export function instanceAction(n) {
  return n >= 1 && n <= 8 ? `instance${n}` : null
}

/** For `instanceN`, N; for `lastInstance`, Infinity; otherwise null. */
export function instancePosition(action) {
  if (action === 'lastInstance') return Infinity
  const match = /^instance([1-8])$/.exec(action ?? '')
  return match ? Number(match[1]) : null
}
