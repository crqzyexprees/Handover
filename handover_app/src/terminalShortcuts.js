/**
 * Linux-style terminal keyboard shortcuts for xterm: copy, paste, select
 * all, font zoom and scrolling. Their keys are in `keymap.js`.
 */
import { readClipboard, writeClipboard } from './clipboard.js'
import { actionFor } from './keymap.js'

const DEFAULT_FONT_SIZE = 14
const MIN_FONT_SIZE = 8
const MAX_FONT_SIZE = 32

async function copySelection(term) {
  if (!term.hasSelection()) return false
  const selection = term.getSelection()
  if (!selection) return false
  return writeClipboard(selection)
}

async function pasteFromClipboard(session) {
  pasteText(session, await readClipboard())
}

function pasteText(session, text) {
  if (!text) return
  session.paste(text)
  session.term.focus()
}

function isModifierOnly(event) {
  return event.key === 'Control' || event.key === 'Shift' || event.key === 'Alt' || event.key === 'Meta'
}

function handleZoom(term, delta) {
  const current = term.options.fontSize ?? DEFAULT_FONT_SIZE
  const next = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, current + delta))
  if (next !== current) {
    term.options.fontSize = next
  }
}

/** What each `KEYMAP.terminal` shortcut does; `find` is the view's (`onFind`). */
const TERMINAL_ACTIONS = {
  copy: (session) => void copySelection(session.term),
  copySelection: (session) => void copySelection(session.term),
  paste: (session) => void pasteFromClipboard(session),
  selectAll: (session) => session.term.selectAll(),
  zoomIn: (session) => handleZoom(session.term, 1),
  zoomOut: (session) => handleZoom(session.term, -1),
  zoomReset: (session) => {
    session.term.options.fontSize = DEFAULT_FONT_SIZE
  },
  scrollToTop: (session) => session.term.scrollToTop(),
  scrollToBottom: (session) => session.term.scrollToBottom(),
}

/**
 * @param {import('./terminalSession.js').TerminalSession} session
 * @param {HTMLElement} container
 * @param {{ onFind?: () => void }} [handlers]  What the view does for its own shortcuts.
 * @returns {() => void}
 */
export function attachTerminalShortcuts(session, container, handlers = {}) {
  const term = session.term
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown' || isModifierOnly(event)) {
      return true
    }
    const action = actionFor('terminal', event)
    if (action == null || (action === 'copySelection' && !term.hasSelection())) {
      return true
    }
    event.preventDefault()
    if (action === 'find') handlers.onFind?.()
    else TERMINAL_ACTIONS[action](session)
    return false
  })

  const onMouseDown = (event) => {
    // Middle-click paste (Linux). The webview can't read the X11/Wayland
    // primary selection, so approximate it: paste this terminal's current
    // selection if there is one, otherwise the clipboard.
    if (event.button === 1) {
      event.preventDefault()
      const selection = term.hasSelection() ? term.getSelection() : ''
      if (selection) {
        pasteText(session, selection)
      } else {
        void pasteFromClipboard(session)
      }
    }
    // Right-click copy is handled once, in onContextMenu.
  }

  const onContextMenu = (event) => {
    if (term.hasSelection()) {
      event.preventDefault()
      void copySelection(term)
    }
  }

  container.addEventListener('mousedown', onMouseDown)
  container.addEventListener('contextmenu', onContextMenu)

  return () => {
    term.attachCustomKeyEventHandler(() => true)
    container.removeEventListener('mousedown', onMouseDown)
    container.removeEventListener('contextmenu', onContextMenu)
  }
}
