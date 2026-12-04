import { useDialogKeys } from './useDialogKeys.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as api from './api.js'
import {
  RECOMMENDED_MIN_GB,
  isBelowRecommended,
  memoryLimitChoices,
  memoryLimitGb,
} from './memoryLimit.js'

/** The form's fields, from a config the backend sent. */
function formFromConfig(config, fallbackName) {
  return {
    project_name: config.project_name?.trim() || fallbackName,
    sandbox_mode: config.sandbox_mode,
    mem_limit: config.mem_limit,
    handoff_method: config.handoff_method,
    handoff_template: config.handoff_template,
  }
}

const HANDOFF_TEMPLATES = [
  {
    value: 'generic',
    label: 'Generic',
    description:
      'Goal, context, files changed, commands run, tests/results, decisions, blockers, and next steps.',
  },
  {
    value: 'nextjs',
    label: 'Next.js',
    description:
      'App router routes, API routes, React components/hooks, env vars (.env.local), and npm/pnpm scripts.',
  },
  {
    value: 'rust-cli',
    label: 'Rust CLI',
    description:
      'Crates/modules changed, public APIs, cargo commands (build/test/clippy), test output, and CLI flags.',
  },
]

const inputClassName =
  'min-w-0 flex-1 rounded border border-ui-border bg-ui-bg px-2 py-2 text-sm text-ui-fg placeholder:text-ui-faint focus:border-ui-accent focus:outline-none'

function newEnvRow(key = '', value = '') {
  return {
    id:
      globalThis.crypto?.randomUUID?.() ??
      `env-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    key,
    value,
  }
}

function defaultCustomEnvVars() {
  return [newEnvRow('', '')]
}

function dictToCustomEnvVars(dict) {
  if (!dict || typeof dict !== 'object') {
    return defaultCustomEnvVars()
  }
  const entries = Object.entries(dict)
  if (entries.length === 0) {
    return defaultCustomEnvVars()
  }
  return entries.map(([key, value]) => newEnvRow(key, String(value ?? '')))
}

function customEnvVarsToDict(rows) {
  const out = {}
  for (const row of rows) {
    const k = row.key?.trim()
    if (!k) continue
    out[k] = row.value ?? ''
  }
  return out
}

function isSensitiveEnvKey(key) {
  const upper = String(key ?? '').toUpperCase()
  return upper.includes('KEY') || upper.includes('SECRET')
}

export default function ProjectSettings({
  isOpen,
  onClose,
  focusedProjectId,
  initialConfig,
  fallbackName = '',
  onSaveConfig,
}) {
  // Mounted per open (see App), so the project's config seeds the form;
  // a fresh read below picks up hand edits to `.handover/config.yml`.
  const [config, setFormConfig] = useState(() => formFromConfig(initialConfig, fallbackName))
  const [customEnvVars, setFormEnvVars] = useState(() =>
    dictToCustomEnvVars(initialConfig.custom_env_vars),
  )
  // Once the user edits, the fresh read below must not overwrite the form.
  const editedRef = useRef(false)
  const setConfig = (update) => {
    editedRef.current = true
    setFormConfig(update)
  }
  const setCustomEnvVars = (update) => {
    editedRef.current = true
    setFormEnvVars(update)
  }
  const [isSaving, setIsSaving] = useState(false)
  const [errorText, setErrorText] = useState('')
  // Why the latest settings couldn't be read (e.g. a mistake in the file);
  // shown at the top, where it is seen before the form.
  const [loadError, setLoadError] = useState('')
  useDialogKeys({ open: isOpen, onCancel: onClose })

  const systemRamGb =
    typeof navigator !== 'undefined' && Number.isFinite(navigator.deviceMemory)
      ? Number(navigator.deviceMemory)
      : 16

  const showMemoryWarning = useMemo(
    () => memoryLimitGb(config.mem_limit) > systemRamGb / 2,
    [config.mem_limit, systemRamGb],
  )

  useEffect(() => {
    if (focusedProjectId == null) return
    let ignore = false
    void api.getProjectConfig(focusedProjectId).then(({ data, error }) => {
      if (ignore || editedRef.current) return
      if (error) {
        setLoadError(
          typeof error.detail === 'string'
            ? error.detail
            : 'Could not load the latest project settings.',
        )
        return
      }
      setFormConfig(formFromConfig(data, fallbackName))
      setFormEnvVars(dictToCustomEnvVars(data.custom_env_vars))
    })
    return () => {
      ignore = true
    }
  }, [fallbackName, focusedProjectId])

  if (!isOpen) return null

  const addCustomEnvVar = () => {
    setCustomEnvVars((prev) => [...prev, newEnvRow('', '')])
  }

  const updateCustomEnvVar = (id, field, nextValue) => {
    setCustomEnvVars((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: nextValue } : row)),
    )
  }

  const removeCustomEnvVar = (id) => {
    setCustomEnvVars((prev) => {
      const next = prev.filter((row) => row.id !== id)
      return next.length > 0 ? next : defaultCustomEnvVars()
    })
  }

  const handleSave = async () => {
    if (focusedProjectId == null) return
    if (!config.project_name?.trim()) {
      setErrorText('Project name is required.')
      return
    }
    setIsSaving(true)
    setErrorText('')
    const custom_env_vars = customEnvVarsToDict(customEnvVars)
    const payload = {
      ...config,
      project_name: config.project_name.trim(),
      custom_env_vars,
    }
    const { data: saved, error } = await api.saveProjectConfig(focusedProjectId, payload)
    setIsSaving(false)
    if (error) {
      setErrorText(
        typeof error.detail === 'string'
          ? `Could not save project settings: ${error.detail}`
          : 'Could not save project settings.',
      )
      return
    }
    onSaveConfig?.(focusedProjectId, saved)
    window.setTimeout(() => {
      onClose()
    }, 250)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[92vh] w-full max-w-xl flex-col rounded-md border border-ui-border bg-ui-panel p-5 text-ui-fg shadow-2xl"
      >
        <h2 className="mb-4 shrink-0 text-base font-semibold text-ui-strong">Project Settings</h2>

        {loadError ? (
          <p
            role="alert"
            className="mb-3 shrink-0 rounded border border-ui-error-border bg-ui-error-bg p-2 text-xs text-ui-error"
          >
            {loadError}
          </p>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <section className="rounded border border-ui-border p-3">
            <label
              htmlFor="project-name"
              className="mb-2 block text-xs font-semibold uppercase tracking-wide text-ui-muted"
            >
              Project Name
            </label>
            <input
              id="project-name"
              type="text"
              value={config.project_name}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, project_name: e.target.value }))
              }
              placeholder="e.g. Todo API"
              className="w-full rounded border border-ui-border bg-ui-bg px-2 py-1.5 text-sm text-ui-fg placeholder:text-ui-faint focus:border-ui-accent focus:outline-none"
            />
          </section>

          <section className="rounded border border-ui-border p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ui-muted">
              Default Sandbox Mode
            </div>
            <label className="mb-2 flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="sandbox_mode"
                checked={config.sandbox_mode === 'docker'}
                onChange={() =>
                  setConfig((prev) => ({ ...prev, sandbox_mode: 'docker' }))
                }
              />
              Docker (Sandboxed)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="sandbox_mode"
                checked={config.sandbox_mode === 'native'}
                onChange={() =>
                  setConfig((prev) => ({ ...prev, sandbox_mode: 'native' }))
                }
              />
              Native (Host)
            </label>
          </section>

          <section className="rounded border border-ui-border p-3">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-ui-muted">
              Memory Limit
            </div>
            <p className="mb-2 text-xs text-ui-muted">
              Docker terminals only. Native terminals have no limit. A change applies to
              Docker terminals opened after you save.
            </p>
            <select
              value={config.mem_limit}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, mem_limit: e.target.value }))
              }
              className="w-full rounded border border-ui-border bg-ui-bg px-2 py-1 text-sm text-ui-fg"
            >
              {memoryLimitChoices(config.mem_limit).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {isBelowRecommended(config.mem_limit) ? (
              <div className="mt-2 rounded border border-ui-warn-border bg-ui-warn-bg px-2 py-1 text-xs text-ui-warn">
                Below {RECOMMENDED_MIN_GB} GB: AI CLIs such as Claude Code and Codex are
                likely to be stopped for running out of memory.
              </div>
            ) : null}
            {showMemoryWarning ? (
              <div className="mt-2 rounded border border-ui-warn-border bg-ui-warn-bg px-2 py-1 text-xs text-ui-warn">
                Warning: selected memory is above half of system RAM (~{systemRamGb}g).
              </div>
            ) : null}
          </section>

          <section className="rounded border border-ui-border p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ui-muted">
              Default Handoff Method
            </div>
            <p className="mb-3 text-xs text-ui-muted">
              Saved to `.handover/config.yml` in the project repo for team sharing.
            </p>
            <div className="mb-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="handoff_method"
                  checked={config.handoff_method === 'summary'}
                  onChange={() =>
                    setConfig((prev) => ({ ...prev, handoff_method: 'summary' }))
                  }
                />
                Summary File
              </label>
              <p className="mt-1 pl-5 text-xs text-ui-muted">
                Default for AI handoffs. Source AI writes `.handover/handoffs/latest.md`;
                backend waits up to 60s for the file, then prompts the target. Both
                terminals must be connected.
              </p>
            </div>
            <div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="handoff_method"
                  checked={config.handoff_method === 'git'}
                  onChange={() =>
                    setConfig((prev) => ({ ...prev, handoff_method: 'git' }))
                  }
                />
                Git Commit
              </label>
              <p className="mt-1 pl-5 text-xs text-ui-muted">
                Team checkpoint for switching teams on the same repo. Commits changes,
                then prompts the receiving terminal only.
              </p>
            </div>
          </section>

          {config.handoff_method === 'summary' ? (
            <section className="rounded border border-ui-border p-3">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ui-muted">
                Summary Handoff Template
              </div>
              <p className="mb-3 text-xs text-ui-muted">
                Guides what the source AI includes when writing `.handover/handoffs/latest.md`.
              </p>
              <div className="space-y-3">
                {HANDOFF_TEMPLATES.map((template) => (
                  <div key={template.value}>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="handoff_template"
                        checked={config.handoff_template === template.value}
                        onChange={() =>
                          setConfig((prev) => ({
                            ...prev,
                            handoff_template: template.value,
                          }))
                        }
                      />
                      {template.label}
                    </label>
                    <p className="mt-1 pl-5 text-xs text-ui-muted">
                      {template.description}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          <section className="rounded-lg border-2 border-ui-accent/40 bg-ui-bg p-4">
            <h3 className="mb-1 text-lg font-bold text-ui-strong">
              Custom API Endpoints &amp; Keys
            </h3>
            <p className="mb-4 text-xs text-ui-muted">
              Passed into Docker containers as environment variables when you start a
              terminal.
            </p>

            <ul className="space-y-3">
              {customEnvVars.map((row) => (
                <li key={row.id} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={row.key}
                    onChange={(e) =>
                      updateCustomEnvVar(row.id, 'key', e.target.value)
                    }
                    placeholder="ENV_KEY (e.g., OPENAI_BASE_URL)"
                    className={inputClassName}
                  />
                  <input
                    type={isSensitiveEnvKey(row.key) ? 'password' : 'text'}
                    value={row.value}
                    onChange={(e) =>
                      updateCustomEnvVar(row.id, 'value', e.target.value)
                    }
                    placeholder="Value (e.g., https://openrouter.ai/api/v1)"
                    className={inputClassName}
                  />
                  <button
                    type="button"
                    title="Remove variable"
                    onClick={() => removeCustomEnvVar(row.id)}
                    className="flex size-9 shrink-0 items-center justify-center rounded border border-ui-error-border bg-ui-error-bg text-lg font-bold text-ui-error hover:bg-ui-error-bg hover:text-ui-error"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>

            <button
              type="button"
              onClick={addCustomEnvVar}
              className="mt-4 w-full rounded-md border border-ui-accent bg-ui-panel px-4 py-3 text-sm font-semibold text-ui-strong hover:bg-ui-hover"
            >
              + Add Environment Variable
            </button>
          </section>
        </div>

        {errorText ? <p className="mt-3 shrink-0 text-xs text-ui-error">{errorText}</p> : null}
        <div className="mt-4 flex shrink-0 justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-ui-border bg-ui-bg px-3 py-1.5 text-sm text-ui-fg hover:bg-ui-hover disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSave()}
            className="rounded border border-ui-border bg-ui-active px-3 py-1.5 text-sm font-medium text-ui-strong hover:bg-ui-hover disabled:opacity-50"
          >
            {isSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
