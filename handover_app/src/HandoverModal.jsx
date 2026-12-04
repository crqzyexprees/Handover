import { useMemo, useState } from 'react'
import { useDialogKeys } from './useDialogKeys.js'
import { instanceLabel } from './projectUtils.js'
import { noAiToolWarning, withoutAiTool } from './aiTools.js'

const METHOD_HELP = {
  git: 'Team checkpoint: commits code changes, then prompts the receiving terminal. Use when switching teams on the same repo. Requires only the receiving terminal to be connected.',
  summary:
    'Default for AI handoffs. Prompts the source terminal to write `.handover/handoffs/latest.md`, waits up to 60s for the file to finish writing, then prompts the target to read it. Both terminals must stay connected.',
}

function connectionLabel(status) {
  if (status === 'connected') return 'connected'
  if (status === 'connecting') return 'connecting…'
  return 'disconnected'
}

function formatOptionLabel(baseLabel, status) {
  const conn = connectionLabel(status)
  return `${baseLabel} · ${conn}`
}

export default function HandoverModal({
  open,
  projectId,
  instances,
  ptyConnections = {},
  instanceTools = {},
  defaultMethod = 'summary',
  onClose,
  onExecute,
}) {
  const instanceOptions = useMemo(
    () => instances.map((instance) => ({ id: instance.id, label: instanceLabel(instance, { kind: true }) })),
    [instances],
  )

  const [fromInstanceId, setFromInstanceId] = useState('')
  const [toInstanceId, setToInstanceId] = useState('')
  const initialMethod = defaultMethod === 'summary' ? 'summary' : 'git'
  const [method, setMethod] = useState(initialMethod)
  const [taskDescription, setTaskDescription] = useState('')
  const [executing, setExecuting] = useState(false)
  useDialogKeys({ open, onCancel: onClose, cancelDisabled: executing })

  if (!open) return null

  const first = instanceOptions[0]?.id ?? ''
  const second = instanceOptions.find((x) => x.id !== first)?.id ?? ''
  const effectiveFrom = fromInstanceId || first
  const effectiveTo = toInstanceId || second
  const trimmedTask = taskDescription.trim()

  const fromConnected = ptyConnections[effectiveFrom] === 'connected'
  const toConnected = ptyConnections[effectiveTo] === 'connected'
  const connectionsReady =
    method === 'summary' ? fromConnected && toConnected : toConnected

  const canExecute =
    trimmedTask !== '' &&
    effectiveFrom !== '' &&
    effectiveTo !== '' &&
    effectiveFrom !== effectiveTo &&
    instanceOptions.length >= 2 &&
    connectionsReady &&
    !executing

  const connectionWarning = (() => {
    if (instanceOptions.length < 2) {
      return 'Open a second terminal to hand over.'
    }
    if (connectionsReady) return null
    if (method === 'summary' && !fromConnected) {
      return 'Source terminal is not connected — open it and wait for ● Connected.'
    }
    if (!toConnected) {
      return 'Receiving terminal is not connected — open it and wait for ● Connected.'
    }
    return null
  })()

  // A Summary handoff prompts both terminals; Git only the receiving one.
  // Warns, never blocks: the user may mean to type into a shell.
  const prompted = instances.filter(
    (i) => i.id === effectiveTo || (method === 'summary' && i.id === effectiveFrom),
  )
  const toolWarning =
    effectiveFrom !== effectiveTo ? noAiToolWarning(withoutAiTool(prompted, instanceTools)) : ''

  const handleExecute = async () => {
    if (!canExecute) return
    setExecuting(true)
    try {
      const ok = await onExecute({
        from_instance_id: effectiveFrom,
        to_instance_id: effectiveTo,
        project_id: projectId,
        method,
        task_description: trimmedTask,
      })
      if (ok !== false) onClose()
    } finally {
      setExecuting(false)
    }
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
        <h2 className="text-sm font-semibold">Handover</h2>

        <div className="mt-4 space-y-3">
          <div>
            <label
              htmlFor="handover-task"
              className="block text-xs font-semibold uppercase tracking-wide text-ui-muted"
            >
              Goal for the next AI
            </label>
            <textarea
              id="handover-task"
              value={taskDescription}
              onChange={(e) => setTaskDescription(e.target.value)}
              placeholder="e.g., finish the Rust backend persistence work"
              rows={3}
              className="mt-1 w-full resize-y rounded border border-ui-border bg-ui-bg px-2 py-1.5 text-sm text-ui-fg placeholder:text-ui-muted focus:border-ui-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="handover-from"
              className="block text-xs font-semibold uppercase tracking-wide text-ui-muted"
            >
              From Terminal
            </label>
            <select
              id="handover-from"
              value={effectiveFrom}
              onChange={(e) => setFromInstanceId(e.target.value)}
              className="mt-1 w-full rounded border border-ui-border bg-ui-bg px-2 py-1.5 text-sm text-ui-fg"
            >
              {instanceOptions.map((opt) => (
                <option key={`from-${opt.id}`} value={opt.id}>
                  {formatOptionLabel(opt.label, ptyConnections[opt.id])}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="handover-to"
              className="block text-xs font-semibold uppercase tracking-wide text-ui-muted"
            >
              To Terminal
            </label>
            <select
              id="handover-to"
              value={effectiveTo}
              onChange={(e) => setToInstanceId(e.target.value)}
              className="mt-1 w-full rounded border border-ui-border bg-ui-bg px-2 py-1.5 text-sm text-ui-fg"
            >
              {instanceOptions.map((opt) => (
                <option key={`to-${opt.id}`} value={opt.id}>
                  {formatOptionLabel(opt.label, ptyConnections[opt.id])}
                </option>
              ))}
            </select>
          </div>
        </div>

        <fieldset className="mt-4 rounded border border-ui-border p-3">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-ui-muted">
            Handoff Method
          </legend>
          <div className="mt-2 flex flex-col gap-3 text-sm">
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name="handoverMethod"
                value="summary"
                checked={method === 'summary'}
                onChange={(e) => setMethod(e.target.value)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">Summary File</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-ui-muted">
                  {METHOD_HELP.summary}
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name="handoverMethod"
                value="git"
                checked={method === 'git'}
                onChange={(e) => setMethod(e.target.value)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">Git Commit</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-ui-muted">
                  {METHOD_HELP.git}
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        {toolWarning ? <p className="mt-3 text-xs text-ui-warn">{toolWarning}</p> : null}

        {connectionWarning ? (
          <p className="mt-3 text-xs text-ui-warn">{connectionWarning}</p>
        ) : null}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={executing}
            className="rounded border border-ui-border bg-ui-bg px-3 py-1.5 text-sm text-ui-fg hover:bg-ui-hover disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canExecute}
            onClick={() => void handleExecute()}
            className="rounded border border-ui-border bg-ui-active px-3 py-1.5 text-sm text-ui-fg hover:bg-ui-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {executing ? 'Executing…' : 'Execute Handover'}
          </button>
        </div>
      </div>
    </div>
  )
}
