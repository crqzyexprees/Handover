/**
 * TerminalSession: one xterm + one PTY WebSocket per terminal instance.
 *
 * This module is the only place that wires keystrokes, pastes and output
 * between xterm and the backend PTY (native or Docker; same /ws/pty/{id}).
 * Every byte the user sends goes through `term.onData` → `#send`, so there is
 * exactly one write path. A registry keyed by instance id guarantees at most
 * one live session per instance across React remounts and HMR.
 *
 * The backend shell outlives the socket. The session remembers which shell
 * it is showing and how much of its output it has (`#offset`, in string
 * length units), and on reconnect asks only for what it missed, so a
 * dropped connection never restarts the running CLI. See handover_rust/src/pty.rs.
 */
import { BUILTIN_THEMES, DEFAULT_THEME_ID } from './themes/builtinThemes.js'
import { findDecorations } from './terminalFind.js'
const CONTROL_PREFIX = '__handover_control__:'
const REGISTRY_KEY = '__handover_terminal_sessions__'
const MAX_AUTO_RECONNECTS = 5
const RECONNECT_BASE_MS = 500
/**
 * How long the terminal's size must hold before the shell is told. A window
 * drag or the sidebar's animation resizes many times a second; shells redraw
 * their prompt on each size they're told, and when those redraws land after
 * xterm has already moved on, copies of the prompt pile up on screen.
 */
export const RESIZE_SETTLE_MS = 100
/**
 * How long a terminal's box must hold its size before xterm re-wraps to it.
 * Re-wrapping thousands of scrollback lines takes tens of milliseconds, so
 * doing it on every frame of the sidebar's animation or a window resize froze
 * the window for half a second.
 */
export const FIT_SETTLE_MS = 60

export const TERMINAL_OPTIONS = {
  cursorBlink: true,
  fontSize: 14,
  fontFamily: 'JetBrains Mono, Fira Code, monospace',
  rightClickSelectsWord: true,
  scrollback: 5000,
  /** The search addon's match highlights use xterm's decorations, still marked proposed. */
  allowProposedApi: true,
  /** Replaced by setTerminalTheme once the user's Theme is known. */
  theme: { ...BUILTIN_THEMES.find((t) => t.id === DEFAULT_THEME_ID).colors },
}

/**
 * Recolors every open terminal and the ones opened after. A
 * `minimumContrastRatio` above 1 makes xterm lighten or darken text that
 * would vanish (a prompt in white on a light theme), as VS Code does.
 */
export function setTerminalTheme(theme, minimumContrastRatio = 1) {
  TERMINAL_OPTIONS.theme = theme
  TERMINAL_OPTIONS.minimumContrastRatio = minimumContrastRatio
  for (const session of registry().values()) session.setTheme(theme, minimumContrastRatio)
}

function registry() {
  if (!globalThis[REGISTRY_KEY]) {
    globalThis[REGISTRY_KEY] = new Map()
  }
  return globalThis[REGISTRY_KEY]
}

/** The live session for an instance, if any. */
export function getTerminalSession(instanceId) {
  return registry().get(String(instanceId ?? '')) ?? null
}

/** Focuses the terminal on screen, if there is one. */
export function focusActiveTerminal() {
  for (const session of registry().values()) {
    if (session.active) {
      session.focus()
      return
    }
  }
}

/** Dispose every live session (HMR / app teardown). */
export function disposeAllTerminalSessions() {
  for (const session of [...registry().values()]) {
    session.dispose()
  }
}

/**
 * @typedef {'connecting' | 'connected' | 'disconnected'} ConnectionStatus
 *
 * @typedef {object} SessionDeps  Injected so tests can run without a browser.
 * @property {() => {term: any, fit: () => void, search?: any}} createTerminal
 *   `search`: xterm's search addon, if loaded.
 * @property {typeof WebSocket} WebSocket
 * @property {typeof ResizeObserver | null} ResizeObserver
 * @property {(path: string) => string} wsUrl
 * @property {typeof setTimeout} [setTimeout]
 * @property {typeof clearTimeout} [clearTimeout]
 */

/** @type {SessionDeps} */
let defaultDeps = null

/** Set by terminalSessionDeps.js (browser build); kept separate so tests don't load xterm. */
export function setDefaultTerminalDeps(deps) {
  defaultDeps = deps
}

export class TerminalSession {
  #instanceId
  #deps
  #term
  #fit
  /** xterm's search addon, or null (tests). */
  #search = null
  /** Match case setting of the last find, or null after clearFind. */
  #findCaseSensitive = null
  #ws = null
  #disposables = []
  #status = 'disconnected'
  #statusListeners = new Set()
  #disposed = false
  #decoder = new TextDecoder()
  /** Backend shell this terminal shows, from the server's `attached` frame. */
  #shellSession = null
  /** How much of that shell's output this terminal has (string length units). */
  #offset = 0
  /** Why the server ended the connection ('exit' | 'replaced' | 'error'); suppresses auto-reconnect. */
  #endReason = null
  #retries = 0
  #retryTimer = null
  #container
  /** Pending "tell the shell the new size" timer; see RESIZE_SETTLE_MS. */
  #resizeTimer = null
  /** Size the shell was last told on the current socket ("colsxrows"). */
  #sentSize = null
  /** Pending fit after the box changed size; see FIT_SETTLE_MS. */
  #fitTimer = null
  /** Whether this terminal is the one on screen; hidden ones fit when shown. */
  #active = true

  /**
   * @param {object} opts
   * @param {string} opts.instanceId
   * @param {HTMLElement} opts.container
   * @param {SessionDeps} [opts.deps]
   */
  constructor({ instanceId, container, deps }) {
    this.#instanceId = String(instanceId)
    this.#deps = deps ?? defaultDeps
    if (!this.#deps) {
      throw new Error('TerminalSession deps not configured')
    }

    // At most one session per instance: replace any survivor from a remount.
    registry().get(this.#instanceId)?.dispose()
    registry().set(this.#instanceId, this)

    this.#container = container
    const { term, fit, search = null } = this.#deps.createTerminal()
    this.#term = term
    this.#fit = fit
    this.#search = search
    container.replaceChildren?.()
    term.open(container)

    this.#disposables.push(
      term.onData((data) => this.#send(data)),
      term.onResize(() => this.#scheduleResize()),
    )

    if (this.#deps.ResizeObserver) {
      const observer = new this.#deps.ResizeObserver(() => this.#scheduleFit())
      observer.observe(container)
      this.#disposables.push({ dispose: () => observer.disconnect() })
    }

    this.#connect()
  }

  get instanceId() {
    return this.#instanceId
  }

  /** Whether this terminal is the one on screen. */
  get active() {
    return this.#active
  }

  /** The underlying xterm instance (for shortcuts / selection). */
  get term() {
    return this.#term
  }

  /** @returns {ConnectionStatus} */
  get status() {
    return this.#status
  }

  /**
   * Subscribe to the Terminal Title, what the running program calls itself
   * (set with an OSC 0/2 sequence); returns an unsubscribe function.
   */
  onTitle(listener) {
    const subscription = this.#term.onTitleChange?.(listener)
    return () => subscription?.dispose()
  }

  /** Subscribe to status changes; returns an unsubscribe function. */
  onStatus(listener) {
    this.#statusListeners.add(listener)
    return () => this.#statusListeners.delete(listener)
  }

  /**
   * Paste text as the user would. xterm normalizes newlines and adds
   * bracketed-paste markers only when the running program enabled that
   * mode, then emits it through onData → the single write path.
   */
  paste(text) {
    if (this.#disposed || typeof text !== 'string' || text.length === 0) return
    this.#term.paste(text)
  }

  /**
   * Finds `query` in the output and scrolls to it: the next match, or the
   * previous with `backwards`. Every match is highlighted. False if none.
   */
  find(query, { caseSensitive = false, backwards = false, incremental = false } = {}) {
    if (this.#disposed || !this.#search || !query) return false
    // The addon keeps its old highlights and count when only Match case
    // changes; clearing them first makes it count again.
    if (this.#findCaseSensitive != null && this.#findCaseSensitive !== caseSensitive) {
      this.#search.clearDecorations()
    }
    this.#findCaseSensitive = caseSensitive
    const options = { caseSensitive, incremental, decorations: findDecorations(TERMINAL_OPTIONS.theme) }
    return backwards
      ? this.#search.findPrevious(query, options)
      : this.#search.findNext(query, options)
  }

  /** Removes find highlights and the selected match. */
  clearFind() {
    if (this.#disposed || !this.#search) return
    this.#findCaseSensitive = null
    this.#search.clearDecorations()
    this.#term.clearSelection?.()
  }

  /**
   * Subscribe to find results (`{ resultIndex, resultCount }`); returns an
   * unsubscribe function.
   */
  onFindResults(listener) {
    if (!this.#search) return () => {}
    const subscription = this.#search.onDidChangeResults(listener)
    return () => subscription.dispose()
  }

  /**
   * Reattach to the instance's shell, keeping xterm and its scrollback. If
   * the shell has exited, the backend starts a new one.
   */
  reconnect() {
    if (this.#disposed) return
    this.#cancelRetry()
    this.#retries = 0
    this.#endReason = null
    this.#connect()
  }

  /**
   * Whether this terminal is on screen. A hidden one skips re-wrapping while
   * the window changes size and fits once when it is shown again.
   */
  setActive(active) {
    this.#active = Boolean(active)
    if (!this.#active) this.#cancelFit()
  }

  setTheme(theme, minimumContrastRatio = 1) {
    if (this.#disposed) return
    this.#term.options.theme = theme
    this.#term.options.minimumContrastRatio = minimumContrastRatio
  }

  fit() {
    if (this.#disposed) return
    this.#cancelFit()
    // A box with no size (window minimized, layout settling) would make the
    // fit shrink the terminal to 2 columns by 1 row; keep the last size.
    const box = this.#container
    if (box && (box.clientWidth === 0 || box.clientHeight === 0)) return
    try {
      this.#fit()
    } catch {
      // zero-size layout while hidden or settling
    }
  }

  focus() {
    if (this.#disposed) return
    this.fit()
    this.#term.refresh?.(0, Math.max(0, this.#term.rows - 1))
    this.#term.focus()
  }

  clear() {
    if (!this.#disposed) this.#term.clear()
  }

  dispose() {
    if (this.#disposed) return
    this.#disposed = true
    this.#cancelRetry()
    this.#cancelResize()
    this.#cancelFit()
    this.#closeSocket()
    for (const d of this.#disposables) d.dispose()
    this.#disposables = []
    this.#setStatus('disconnected')
    this.#statusListeners.clear()
    this.#term.dispose()
    if (registry().get(this.#instanceId) === this) {
      registry().delete(this.#instanceId)
    }
  }

  // ── internals ────────────────────────────────────────────────────────────

  #setStatus(status) {
    if (this.#status === status) return
    this.#status = status
    for (const listener of this.#statusListeners) listener(status)
  }

  #send(data) {
    if (typeof data !== 'string' || data.length === 0) return
    const ws = this.#ws
    if (!ws || ws.readyState !== this.#deps.WebSocket.OPEN) return
    ws.send(data)
  }

  #scheduleFit() {
    if (this.#disposed || !this.#active) return
    this.#cancelFit()
    this.#fitTimer = (this.#deps.setTimeout ?? setTimeout)(() => {
      this.#fitTimer = null
      this.fit()
    }, FIT_SETTLE_MS)
  }

  #cancelFit() {
    if (this.#fitTimer === null) return
    ;(this.#deps.clearTimeout ?? clearTimeout)(this.#fitTimer)
    this.#fitTimer = null
  }

  #scheduleResize() {
    this.#cancelResize()
    this.#resizeTimer = (this.#deps.setTimeout ?? setTimeout)(() => {
      this.#resizeTimer = null
      this.#sendResize()
    }, RESIZE_SETTLE_MS)
  }

  #cancelResize() {
    if (this.#resizeTimer === null) return
    ;(this.#deps.clearTimeout ?? clearTimeout)(this.#resizeTimer)
    this.#resizeTimer = null
  }

  #sendResize() {
    if (this.#disposed) return
    const { cols, rows } = this.#term
    if (!cols || !rows) return
    const size = `${cols}x${rows}`
    if (size === this.#sentSize) return
    const ws = this.#ws
    if (!ws || ws.readyState !== this.#deps.WebSocket.OPEN) return
    this.#sentSize = size
    ws.send(`${CONTROL_PREFIX}${JSON.stringify({ type: 'resize', cols, rows })}`)
  }

  #closeSocket() {
    const ws = this.#ws
    if (!ws) return
    this.#ws = null
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null
    const { OPEN, CONNECTING } = this.#deps.WebSocket
    if (ws.readyState === OPEN || ws.readyState === CONNECTING) ws.close()
  }

  #note(text, color = 90) {
    this.#term.write(`\r\n\x1b[${color}m[handover] ${text}\x1b[0m\r\n`)
  }

  #write(text) {
    this.#term.write(text)
    this.#offset += text.length
  }

  #handleControl(msg) {
    switch (msg?.type) {
      case 'attached':
        if (this.#shellSession !== null && msg.session !== this.#shellSession) {
          this.#note('new shell started')
        } else if (msg.session === this.#shellSession && msg.from > this.#offset) {
          this.#note('some output was lost while disconnected')
        }
        this.#shellSession = msg.session
        this.#offset = msg.from
        this.#retries = 0
        break
      case 'exit':
        this.#endReason = 'exit'
        this.#note('shell exited — click ↻ to start a new one')
        break
      case 'replaced':
        this.#endReason = 'replaced'
        this.#note('terminal opened in another window — click ↻ to take it back')
        break
      case 'error':
        this.#endReason = 'error'
        this.#note(msg.message ?? 'terminal error', 31)
        break
      default:
        break
    }
  }

  #cancelRetry() {
    if (this.#retryTimer === null) return
    ;(this.#deps.clearTimeout ?? clearTimeout)(this.#retryTimer)
    this.#retryTimer = null
  }

  /** Reconnect after an unexpected drop, backing off; the shell keeps running meanwhile. */
  #scheduleRetry() {
    if (this.#disposed || this.#endReason !== null || this.#retryTimer !== null) return
    if (this.#retries >= MAX_AUTO_RECONNECTS) return
    const delay = RECONNECT_BASE_MS * 2 ** this.#retries
    this.#retries += 1
    this.#retryTimer = (this.#deps.setTimeout ?? setTimeout)(() => {
      this.#retryTimer = null
      if (!this.#disposed) this.#connect()
    }, delay)
  }

  #connect() {
    this.#closeSocket()
    this.#decoder = new TextDecoder()
    this.#setStatus('connecting')

    let path = `/ws/pty/${encodeURIComponent(this.#instanceId)}`
    if (this.#shellSession !== null) {
      path += `?session=${this.#shellSession}&since=${this.#offset}`
    }
    const url = this.#deps.wsUrl(path)
    const ws = new this.#deps.WebSocket(url)
    ws.binaryType = 'arraybuffer'
    this.#ws = ws
    // Handlers check identity so a superseded socket can never write.
    const current = () => this.#ws === ws && !this.#disposed

    ws.onopen = () => {
      if (!current()) return
      this.#setStatus('connected')
      this.fit()
      // A new socket may be a new shell: tell it the size now.
      this.#cancelResize()
      this.#sentSize = null
      this.#sendResize()
    }
    ws.onmessage = (event) => {
      if (!current()) return
      if (typeof event.data === 'string') {
        if (event.data.startsWith(CONTROL_PREFIX)) {
          let msg = null
          try {
            msg = JSON.parse(event.data.slice(CONTROL_PREFIX.length))
          } catch {
            // malformed control frame; ignore
          }
          this.#handleControl(msg)
          return
        }
        this.#write(event.data)
      } else if (event.data instanceof ArrayBuffer) {
        // stream: true keeps a split multi-byte character for the next chunk.
        this.#write(this.#decoder.decode(event.data, { stream: true }))
      }
    }
    ws.onerror = () => {
      if (current()) this.#setStatus('disconnected')
    }
    ws.onclose = () => {
      if (!current()) return
      this.#setStatus('disconnected')
      this.#scheduleRetry()
    }
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => disposeAllTerminalSessions())
}
