import { useEffect, useRef, useState } from 'react'
import InlineRename from './InlineRename.jsx'
import ToolTag from './ToolTag.jsx'
import { instanceAction, shortcutLabel, withShortcut } from './keymap.js'
import { SHELLS, instanceLabel, shellAvailable } from './projectUtils.js'

/**
 * The tab's tooltip: the live Terminal Title (if the program set one), its
 * Alt shortcut and how to move on, and how to rename.
 */
function tabTooltip(index, count, terminalTitle) {
  const action = instanceAction(index + 1) ?? (index === count - 1 ? 'lastInstance' : null)
  const jump = action ? `${shortcutLabel(action)} · ` : ''
  const keys = `${jump}${shortcutLabel('nextInstance')}: next terminal · Double-click to rename`
  return terminalTitle ? `${terminalTitle}\n${keys}` : keys
}

function ConnectionDot({ status }) {
  const color =
    status === 'connected'
      ? 'bg-ui-ok'
      : status === 'connecting'
        ? 'bg-ui-warn'
        : 'bg-ui-faint'
  return (
    <span
      className={`inline-block size-1.5 shrink-0 rounded-full ${color}`}
      title={
        status === 'connected'
          ? 'PTY connected'
          : status === 'connecting'
            ? 'PTY connecting'
            : 'PTY disconnected'
      }
    />
  )
}

export default function TabBar({
  focusedProject,
  focusedInstanceId,
  ptyConnections = {},
  terminalTitles = {},
  instanceTools = {},
  onStartInstance,
  onFocusInstance,
  onRenameInstance,
  onStopInstance,
  createMenuOpen = false,
  onCreateMenuOpenChange,
  onOpenHandover,
  onOpenHandoffHistory,
  onOpenResources,
  onOpenBroadcast,
  terminalPrefs,
  onChangeShell,
  onOpenTerminalPreferences,
  onOpenThemePicker,
  onCheckForUpdates,
}) {
  /** The tab whose name is being edited. */
  const [renamingId, setRenamingId] = useState(null)
  const showCreateMenu = createMenuOpen && focusedProject != null
  const setShowCreateMenu = (update) =>
    onCreateMenuOpenChange?.(typeof update === 'function' ? update(createMenuOpen) : update)
  const menuRef = useRef(null)
  const plusRef = useRef(null)
  const defaultModeRef = useRef(null)

  const instances = focusedProject?.instances ?? []
  const defaultMode = focusedProject?.config.sandbox_mode === 'native' ? 'native' : 'docker'

  // Open: focus the Default Sandbox Mode's button, so Enter opens one.
  // Escape or a click elsewhere closes the menu.
  useEffect(() => {
    if (!showCreateMenu) return
    const returnFocusTo = document.activeElement
    defaultModeRef.current?.focus()
    const close = (restoreFocus) => {
      onCreateMenuOpenChange?.(false)
      if (restoreFocus && returnFocusTo?.isConnected) returnFocusTo.focus?.()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    const onPointerDown = (event) => {
      if (menuRef.current?.contains(event.target) || plusRef.current?.contains(event.target)) return
      close(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [showCreateMenu, onCreateMenuOpenChange])

  const handleStart = async (sandboxMode) => {
    if (!focusedProject) return
    setShowCreateMenu(false)
    await onStartInstance(sandboxMode)
  }

  return (
    <header className="relative box-border flex h-10 min-h-10 shrink-0 items-stretch gap-1 overflow-visible border-b border-ui-border bg-ui-panel px-1 text-xs text-ui-fg">
      <div className="flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto">
        {instances.map((instance, index) => {
          const sid = instance.id
          const selected = sid === focusedInstanceId
          const connStatus = ptyConnections[sid]

          return (
            <div
              key={sid}
              className={`group flex shrink-0 items-stretch overflow-hidden rounded-sm border border-ui-border ${
                selected ? 'bg-ui-active' : 'bg-ui-panel hover:bg-ui-hover'
              }`}
            >
              <button
                type="button"
                onClick={() => onFocusInstance(sid)}
                onDoubleClick={() => setRenamingId(sid)}
                title={tabTooltip(index, instances.length, terminalTitles[sid])}
                className={`flex max-w-[260px] min-w-0 items-center gap-1.5 border-b px-2 py-1 text-left font-medium ${
                  selected
                    ? 'border-ui-accent text-ui-fg'
                    : 'border-transparent text-ui-fg'
                }`}
              >
                <ConnectionDot status={connStatus} />
                {renamingId === sid ? (
                  <InlineRename
                    name={instance.name}
                    placeholder={instanceLabel({ ...instance, name: null })}
                    onSave={(name) => {
                      setRenamingId(null)
                      onRenameInstance?.(sid, name)
                    }}
                    onCancel={() => setRenamingId(null)}
                    className="w-36 py-0 text-xs font-medium"
                  />
                ) : (
                  <span className="truncate">{instanceLabel(instance, { kind: true })}</span>
                )}
                <ToolTag tool={instanceTools[sid]} />
              </button>
              <button
                type="button"
                title={withShortcut('Close terminal', 'closeInstance')}
                onClick={() => onStopInstance(sid)}
                className="flex w-6 shrink-0 items-center justify-center text-[11px] text-ui-muted opacity-0 transition-opacity hover:bg-ui-hover hover:text-ui-fg group-hover:opacity-100"
              >
                ×
              </button>
            </div>
          )
        })}
      </div>

      <div className="relative my-0.5 flex shrink-0 items-center gap-1 self-center">
        {focusedProject && instances.length > 0 ? (
          <>
            <button
              type="button"
              title="View system RAM and terminal resource usage"
              onClick={onOpenResources}
              className="rounded-sm border border-ui-border bg-ui-bg px-2 py-1 text-[11px] font-medium text-ui-fg hover:bg-ui-hover"
            >
              Resources
            </button>
            <button
              type="button"
              title="Send a prompt to all project terminals"
              onClick={onOpenBroadcast}
              className="rounded-sm border border-ui-border bg-ui-bg px-2 py-1 text-[11px] font-medium text-ui-fg hover:bg-ui-hover"
            >
              Broadcast
            </button>
          </>
        ) : null}
        {focusedProject ? (
          <button
            type="button"
            title="View handoff history and preview latest.md"
            onClick={onOpenHandoffHistory}
            className="rounded-sm border border-ui-border bg-ui-bg px-2 py-1 text-[11px] font-medium text-ui-fg hover:bg-ui-hover"
          >
            Handoffs
          </button>
        ) : null}
        {instances.length >= 2 ? (
          <button
            type="button"
            title="Hand over work between terminals (Summary requires both connected)"
            onClick={onOpenHandover}
            className="rounded-sm border border-ui-border bg-ui-bg px-2 py-1 text-[11px] font-medium text-ui-fg hover:bg-ui-hover"
          >
            Handover
          </button>
        ) : null}
        <button
          type="button"
          ref={plusRef}
          title={withShortcut('New terminal', 'newInstance')}
          disabled={!focusedProject}
          onClick={() => setShowCreateMenu((v) => !v)}
          className="flex w-8 items-center justify-center rounded-sm border border-ui-border bg-ui-bg text-base leading-none text-ui-fg hover:bg-ui-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          +
        </button>
        {showCreateMenu ? (
          <div
            ref={menuRef}
            data-keeps-focus
            className="absolute right-0 top-full z-50 mt-1 min-w-[190px] rounded-sm border border-ui-border bg-ui-bg p-2 shadow-xl"
          >
            {terminalPrefs ? (
              <>
                <div className="mb-1 text-[11px] font-medium text-ui-muted">Shell:</div>
                <div className="flex gap-1" role="radiogroup" aria-label="Shell for new terminals">
                  {SHELLS.map((shell) => {
                    const selected = terminalPrefs.shell === shell
                    const native = shellAvailable(terminalPrefs, shell, 'native')
                    return (
                      <button
                        key={shell}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        title={native ? undefined : `${shell} isn't installed here, so it works in Docker terminals only`}
                        onClick={() => onChangeShell(shell)}
                        className={`flex-1 rounded-sm border px-2 py-1 text-xs ${
                          selected
                            ? 'border-ui-accent bg-ui-active text-ui-strong'
                            : 'border-ui-border text-ui-fg hover:bg-ui-hover'
                        }`}
                      >
                        {shell}
                        {native ? '' : ' *'}
                      </button>
                    )
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateMenu(false)
                    onOpenTerminalPreferences()
                  }}
                  className="mt-1.5 mb-1 w-full text-left text-[11px] text-ui-accent hover:underline"
                >
                  Terminal Preferences…
                </button>
              </>
            ) : null}
            {onOpenThemePicker ? (
              <button
                type="button"
                onClick={() => {
                  setShowCreateMenu(false)
                  onOpenThemePicker()
                }}
                className="mb-3 block w-full text-left text-[11px] text-ui-accent hover:underline"
              >
                Theme…
              </button>
            ) : null}
            {onCheckForUpdates ? (
              <button
                type="button"
                onClick={() => {
                  setShowCreateMenu(false)
                  onCheckForUpdates()
                }}
                className="-mt-2 mb-3 block w-full text-left text-[11px] text-ui-accent hover:underline"
              >
                Check for updates…
              </button>
            ) : null}
            <div className="mb-2 text-[11px] font-medium text-ui-muted">Open as:</div>
            <div className="flex flex-col gap-1">
              <button
                type="button"
                ref={defaultMode === 'docker' ? defaultModeRef : undefined}
                onClick={() => void handleStart('docker')}
                className="rounded-sm border border-ui-border px-2 py-1 text-left text-xs text-ui-fg outline-none hover:bg-ui-hover focus:border-ui-accent focus:bg-ui-hover"
              >
                Sandboxed (Docker)
              </button>
              <button
                type="button"
                ref={defaultMode === 'native' ? defaultModeRef : undefined}
                onClick={() => void handleStart('native')}
                className="rounded-sm border border-ui-border px-2 py-1 text-left text-xs text-ui-fg outline-none hover:bg-ui-hover focus:border-ui-accent focus:bg-ui-hover"
              >
                Native (Host)
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </header>
  )
}
