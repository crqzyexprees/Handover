import { useEffect, useRef, useState } from 'react'
import { getInstanceStats } from './api'
import { hasNewOutOfMemoryKill, memoryStatus } from './memoryLimit.js'
import './terminalSessionDeps.js'
import { TerminalSession } from './terminalSession.js'
import { attachTerminalShortcuts } from './terminalShortcuts.js'
import FindBar from './FindBar.jsx'

const STATS_POLL_MS = 5000
/** Hidden Docker terminals are still checked, so an out-of-memory stop is noticed. */
const HIDDEN_STATS_POLL_MS = 15000

/**
 * Whether the user is typing in a text box (a terminal's name, the find
 * box, a search field) or using a menu marked `data-keeps-focus`. A
 * terminal coming on screen mustn't take focus from those: renaming a
 * terminal by double-clicking switches to it first, and Ctrl+Shift+T can
 * open the + menu just as the last new terminal appears.
 */
function typingElsewhere() {
  const element = document.activeElement
  if (!(element instanceof HTMLElement) || element.classList.contains('xterm-helper-textarea')) {
    return false
  }
  return (
    element.matches('input, textarea, select, [contenteditable="true"]') ||
    element.closest('[data-keeps-focus]') != null
  )
}

const STATUS_LABEL = {
  connecting: 'Connecting…',
  connected: 'Connected',
  disconnected: 'Disconnected',
}

const STATUS_COLOR = {
  connecting: 'text-ui-warn',
  connected: 'text-ui-ok',
  disconnected: 'text-ui-error',
}

/**
 * Thin view over a TerminalSession (one per instanceId, native or docker).
 * When inactive, stay mounted + connected — only hide visually so scrollback survives tab switches.
 */
export default function TerminalView({
  instanceId,
  sandboxMode,
  isActive = true,
  onConnectionChange,
  onTitleChange,
  onOutOfMemory,
}) {
  const containerRef = useRef(null)
  const sessionRef = useRef(null)
  const isActiveRef = useRef(isActive)
  const onConnectionChangeRef = useRef(onConnectionChange)
  const onTitleChangeRef = useRef(onTitleChange)
  const [statsState, setStatsState] = useState(null)
  const [connectionStatus, setConnectionStatus] = useState('disconnected')
  /** The live session, for the find bar (the ref is for effects and handlers). */
  const [session, setSession] = useState(null)
  /** Null while the find bar is closed; bumped by each Ctrl+Shift+F to refocus it. */
  const [findRequest, setFindRequest] = useState(null)

  useEffect(() => {
    onConnectionChangeRef.current = onConnectionChange
    onTitleChangeRef.current = onTitleChange
  }, [onConnectionChange, onTitleChange])

  useEffect(() => {
    isActiveRef.current = isActive
  }, [isActive])

  // One session per instanceId. Tab switches and reconnects must NOT remount it.
  useEffect(() => {
    if (instanceId == null || instanceId === '') return
    const container = containerRef.current
    if (!container) return

    const session = new TerminalSession({ instanceId, container })
    sessionRef.current = session
    session.setActive(isActiveRef.current)

    const report = (status) => {
      setConnectionStatus(status)
      onConnectionChangeRef.current?.(instanceId, status)
    }
    report(session.status)
    const unsubscribe = session.onStatus(report)
    const unsubscribeTitle = session.onTitle((title) => onTitleChangeRef.current?.(instanceId, title))
    const detachShortcuts = attachTerminalShortcuts(session, container, {
      onFind: () => setFindRequest((n) => (n ?? 0) + 1),
    })
    setSession(session)

    const focusTimer = window.setTimeout(() => {
      if (isActiveRef.current && !typingElsewhere()) session.focus()
    }, 50)

    return () => {
      window.clearTimeout(focusTimer)
      detachShortcuts()
      unsubscribe()
      unsubscribeTitle()
      session.dispose()
      onConnectionChangeRef.current?.(instanceId, 'disconnected')
      sessionRef.current = null
      setSession(null)
    }
  }, [instanceId])

  // When tab becomes active: refit + focus (no reconnect / no PTY respawn).
  useEffect(() => {
    sessionRef.current?.setActive(isActive)
    if (!isActive) return
    const timer = window.setTimeout(() => {
      if (!typingElsewhere()) sessionRef.current?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [isActive, instanceId])

  const onOutOfMemoryRef = useRef(onOutOfMemory)
  useEffect(() => {
    onOutOfMemoryRef.current = onOutOfMemory
  }, [onOutOfMemory])
  // Last stats seen for this Instance, across visible/hidden switches.
  const lastStatsRef = useRef(null)

  useEffect(() => {
    if (instanceId == null || instanceId === '') return
    // Native terminals have no Memory Limit; only the visible one is measured.
    if (!isActive && sandboxMode === 'native') return

    let cancelled = false

    const fetchStats = async () => {
      const { data, error } = await getInstanceStats(instanceId)
      if (cancelled || !data || error) return
      if (hasNewOutOfMemoryKill(lastStatsRef.current, data)) {
        onOutOfMemoryRef.current?.(instanceId, data)
      }
      lastStatsRef.current = data
      setStatsState({ instanceId, data })
    }

    fetchStats()
    const intervalId = setInterval(
      fetchStats,
      isActive ? STATS_POLL_MS : HIDDEN_STATS_POLL_MS,
    )

    return () => {
      cancelled = true
      clearInterval(intervalId)
    }
  }, [instanceId, isActive, sandboxMode])

  const stats = statsState?.instanceId === instanceId ? statsState.data : null

  const memory = stats != null ? memoryStatus(stats, sandboxMode) : null
  const memOverLimit =
    stats != null &&
    (memory.outOfMemory ||
      (stats.mem_limit_mb > 0 && stats.mem_used_mb / stats.mem_limit_mb > 0.8))

  // Keep inactive panes sized (absolute fill) instead of display:none so
  // xterm's canvas stays valid; WS/PTY stay open for native and docker alike.
  return (
    <div
      className={
        isActive
          ? 'relative z-10 flex min-h-0 min-w-0 flex-1 flex-col'
          : 'pointer-events-none invisible absolute inset-0 z-0 flex min-h-0 min-w-0 flex-col'
      }
      aria-hidden={!isActive}
    >
      <div className="box-border flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ui-bg">
        <div
          className="relative min-h-0 min-w-0 flex-1"
          onClick={() => {
            if (!isActive) return
            sessionRef.current?.focus()
          }}
        >
          <div ref={containerRef} className="h-full min-h-0 min-w-0" />
          {findRequest != null && session ? (
            <FindBar
              session={session}
              focusRequest={findRequest}
              onClose={() => {
                setFindRequest(null)
                sessionRef.current?.focus()
              }}
            />
          ) : null}
          {isActive ? (
            <div className="pointer-events-none absolute right-2 bottom-2 z-10">
              <div className="flex items-center gap-1.5 rounded bg-ui-bg/80 px-2 py-1 text-[10px]">
                <span className={STATUS_COLOR[connectionStatus] ?? STATUS_COLOR.disconnected}>
                  ● {STATUS_LABEL[connectionStatus] ?? connectionStatus}
                </span>
                {stats != null && (
                  <span
                    className={
                      memOverLimit ? 'text-ui-error' : 'text-ui-muted'
                    }
                  >
                    {memory.text} | {stats.cpu_percent}% CPU
                  </span>
                )}
                {connectionStatus === 'disconnected' ? (
                  <button
                    type="button"
                    onClick={() => sessionRef.current?.reconnect()}
                    className="pointer-events-auto cursor-pointer border-0 bg-transparent p-0 text-ui-muted hover:text-ui-fg"
                    title="Reconnect terminal"
                    aria-label="Reconnect terminal"
                  >
                    ↻
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => sessionRef.current?.clear()}
                  className="pointer-events-auto cursor-pointer border-0 bg-transparent p-0 text-ui-muted leading-none hover:text-ui-muted"
                  title="Clear terminal"
                  aria-label="Clear terminal"
                >
                  🗑️
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
