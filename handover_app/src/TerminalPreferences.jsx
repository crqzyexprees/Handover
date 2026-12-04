import { useState } from 'react'
import { SHELLS, preferenceChanges, shellAvailable } from './projectUtils.js'
import { useDialogKeys } from './useDialogKeys.js'

/**
 * The user's own Terminal Preferences (kept in the app, never in a project's
 * shared settings file). They apply to terminals opened afterwards.
 */
export default function TerminalPreferences({ prefs, onSave, onClose }) {
  const [shell, setShell] = useState(prefs.shell)
  const [ownConfig, setOwnConfig] = useState(prefs.docker_shell_config)
  const [isSaving, setIsSaving] = useState(false)
  const [errorText, setErrorText] = useState('')
  useDialogKeys({ onCancel: onClose })

  const handleSave = async () => {
    setIsSaving(true)
    setErrorText('')
    const error = await onSave(preferenceChanges(prefs, shell, ownConfig))
    setIsSaving(false)
    if (error) setErrorText(error)
    else onClose()
  }

  const configFiles =
    shell === 'zsh'
      ? '~/.zshrc, ~/.zprofile, ~/.zshenv, Oh My Zsh and other plugin folders, and Starship and atuin settings'
      : '~/.bashrc, ~/.bash_profile, ~/.profile, and Starship and atuin settings'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-md border border-ui-border bg-ui-panel p-5 text-ui-fg shadow-2xl"
      >
        <h2 className="mb-4 shrink-0 text-base font-semibold text-ui-strong">
          Terminal Preferences
        </h2>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <p className="text-xs text-ui-muted">
            Your own choices, for every project. They apply to terminals you open from now on;
            open terminals keep their shell.
          </p>

          <section className="rounded border border-ui-border p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ui-muted">
              Shell
            </div>
            <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Shell">
              {SHELLS.map((s) => {
                const native = shellAvailable(prefs, s, 'native')
                return (
                  <label key={s} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="shell"
                      value={s}
                      checked={shell === s}
                      onChange={() => setShell(s)}
                    />
                    <span>{s}</span>
                    {!prefs.shell_chosen && s === prefs.shell ? (
                      <span className="text-[11px] text-ui-muted">your login shell</span>
                    ) : null}
                    {native ? null : (
                      <span className="text-[11px] text-ui-warn">
                        not installed on this computer; Docker terminals only
                      </span>
                    )}
                  </label>
                )
              })}
            </div>
            <p className="mt-2 text-[11px] text-ui-muted">
              Native terminals run your installed shell with your own setup (zsh without one gets
              Handover&apos;s default setup, outside your home folder). Docker terminals have both
              shells, set up with completion, fzf, zoxide and Starship, plus autosuggestions and
              syntax highlighting for zsh.
            </p>
          </section>

          <section className="rounded border border-ui-border p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ui-muted">
              Docker terminals
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={ownConfig}
                onChange={(e) => setOwnConfig(e.target.checked)}
              />
              <span>
                Use my shell config
                <span className="block text-[11px] text-ui-muted">
                  Copies {configFiles} into each new Docker terminal (read-only, never into the
                  project). Never your command history. Off: Docker terminals use Handover&apos;s
                  default setup.
                </span>
              </span>
            </label>
            {/* Always shown, same text either way, so the dialog doesn't
                jump when the box is ticked; it only turns into a warning. */}
            <p
              className={`mt-2 rounded border p-2 text-[11px] ${
                ownConfig
                  ? 'border-ui-warn-border bg-ui-warn-bg text-ui-warn'
                  : 'border-ui-border text-ui-muted'
              }`}
            >
              When on, anything in those files, such as an exported API key or token, becomes
              readable by the programs running in the sandbox, including AI agents.
            </p>
          </section>

          {errorText ? <p className="text-xs text-ui-error">{errorText}</p> : null}
        </div>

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
