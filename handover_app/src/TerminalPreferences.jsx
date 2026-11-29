import { useState } from 'react'
import { SHELLS, preferenceChanges, shellAvailable } from './projectUtils.js'

/**
 * The user's own Terminal Preferences (kept in the app, never in a project's
 * shared settings file). They apply to terminals opened afterwards.
 */
export default function TerminalPreferences({ prefs, onSave, onClose }) {
  const [shell, setShell] = useState(prefs.shell)
  const [ownConfig, setOwnConfig] = useState(prefs.docker_shell_config)
  const [isSaving, setIsSaving] = useState(false)
  const [errorText, setErrorText] = useState('')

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
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-md border border-[#333333] bg-[#252526] p-5 text-[#cccccc] shadow-2xl">
        <div className="mb-4 flex shrink-0 items-center justify-between">
          <h2 className="text-base font-semibold text-white">Terminal Preferences</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[#333333] px-2 py-0.5 text-xs text-[#cccccc] hover:bg-[#2a2d2e]"
          >
            Close
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <p className="text-xs text-[#808080]">
            Your own choices, for every project. They apply to terminals you open from now on;
            open terminals keep their shell.
          </p>

          <section className="rounded border border-[#333333] p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#808080]">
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
                      <span className="text-[11px] text-[#808080]">your login shell</span>
                    ) : null}
                    {native ? null : (
                      <span className="text-[11px] text-[#d7ba7d]">
                        not installed on this computer; Docker terminals only
                      </span>
                    )}
                  </label>
                )
              })}
            </div>
            <p className="mt-2 text-[11px] text-[#808080]">
              Native terminals run your installed shell with your own setup (zsh without one gets
              Handover&apos;s default setup, outside your home folder). Docker terminals have both
              shells, set up with completion, fzf, zoxide and Starship, plus autosuggestions and
              syntax highlighting for zsh.
            </p>
          </section>

          <section className="rounded border border-[#333333] p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#808080]">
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
                <span className="block text-[11px] text-[#808080]">
                  Copies {configFiles} into each new Docker terminal (read-only, never into the
                  project). Never your command history. Off: Docker terminals use Handover&apos;s
                  default setup.
                </span>
              </span>
            </label>
            {ownConfig ? (
              <p className="mt-2 rounded border border-[#5a4a1e] bg-[#2d2a1e] p-2 text-[11px] text-[#d7ba7d]">
                Anything in those files, such as an exported API key or token, becomes readable by
                the programs running in the sandbox, including AI agents.
              </p>
            ) : null}
          </section>

          {errorText ? <p className="text-xs text-[#f48771]">{errorText}</p> : null}
        </div>

        <div className="mt-4 flex shrink-0 justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[#333333] px-3 py-1 text-xs text-[#cccccc] hover:bg-[#2a2d2e]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSave()}
            className="rounded border border-[#333333] bg-[#37373d] px-3 py-1 text-xs font-medium text-white hover:bg-[#2a2d2e] disabled:opacity-50"
          >
            {isSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
