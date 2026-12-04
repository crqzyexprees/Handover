import { useMemo, useState } from 'react'
import * as api from './api.js'
import { useDialogKeys } from './useDialogKeys.js'
import { instanceLabel } from './projectUtils.js'
import { noAiToolWarning, withoutAiTool } from './aiTools.js'

export default function BroadcastModal({
  open,
  projectId,
  instances,
  ptyConnections = {},
  instanceTools = {},
  onClose,
}) {
  const [prompt, setPrompt] = useState('')
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState(null)
  const [errorText, setErrorText] = useState('')
  useDialogKeys({ open, onCancel: onClose, cancelDisabled: sending })

  const instanceList = useMemo(
    () => instances.map((instance) => ({ id: instance.id, label: instanceLabel(instance, { kind: true }) })),
    [instances],
  )

  const disconnectedCount = useMemo(
    () =>
      instanceList.filter(
        (inst) => ptyConnections[inst.id] !== 'connected',
      ).length,
    [instanceList, ptyConnections],
  )

  if (!open) return null

  // Warns, never blocks: the user may mean to type into a shell.
  const toolWarning = noAiToolWarning(withoutAiTool(instances, instanceTools))
  const trimmed = prompt.trim()
  const canSend = trimmed !== '' && projectId != null && !sending

  const handleSend = async () => {
    if (!canSend) return
    setSending(true)
    setErrorText('')
    setResult(null)
    const { data, error } = await api.broadcastPrompt(projectId, trimmed)
    setSending(false)
    if (error) {
      setErrorText(
        typeof error.detail === 'string'
          ? error.detail
          : 'Could not broadcast prompt.',
      )
      return
    }
    setResult({
      sent: data?.sent ?? 0,
      total: data?.total ?? instanceList.length,
    })
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md rounded-md border border-ui-border bg-ui-panel p-4 text-ui-fg shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-sm font-semibold">Broadcast to All Terminals</h2>
        <p className="mt-1 text-xs text-ui-muted">
          Sends the same prompt to every terminal in this project.
        </p>

        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="e.g., run the test suite and report failures"
          rows={4}
          className="mt-4 w-full resize-y rounded border border-ui-border bg-ui-bg px-2 py-1.5 text-sm text-ui-fg placeholder:text-ui-muted focus:border-ui-accent focus:outline-none"
        />

        {toolWarning ? <p className="mt-3 text-xs text-ui-warn">{toolWarning}</p> : null}

        {disconnectedCount > 0 ? (
          <p className="mt-3 text-xs text-ui-warn">
            {disconnectedCount} of {instanceList.length} terminal
            {instanceList.length === 1 ? '' : 's'} not connected — prompt may not
            reach disconnected sessions.
          </p>
        ) : instanceList.length > 0 ? (
          <p className="mt-3 text-xs text-ui-muted">
            All {instanceList.length} terminal
            {instanceList.length === 1 ? '' : 's'} connected.
          </p>
        ) : null}

        {result ? (
          <p className="mt-3 text-xs text-ui-ok">
            Sent to {result.sent} of {result.total} terminal
            {result.total === 1 ? '' : 's'}.
            {result.sent < result.total
              ? ' Some terminals had no active PTY session.'
              : ''}
          </p>
        ) : null}

        {errorText ? (
          <p className="mt-3 text-xs text-ui-error">{errorText}</p>
        ) : null}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="rounded border border-ui-border bg-ui-bg px-3 py-1.5 text-sm text-ui-fg hover:bg-ui-hover disabled:opacity-40"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={!canSend}
            onClick={() => void handleSend()}
            className="rounded border border-ui-border bg-ui-active px-3 py-1.5 text-sm text-ui-fg hover:bg-ui-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {sending ? 'Sending…' : 'Send to All'}
          </button>
        </div>
      </div>
    </div>
  )
}
