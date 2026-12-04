import { useDialogKeys } from './useDialogKeys.js'
import { useRef, useState } from 'react'
import { readClipboard } from './clipboard.js'
import { SUPPORTED_FORMATS, THEME_FILE_ACCEPT, ThemeParseError, parseTheme } from './themes/parseTheme.js'
import {
  allThemes,
  currentTheme,
  withImportedTheme,
  withoutImportedTheme,
} from './themes/theme.js'

/** Theme files are a few kilobytes; anything far bigger isn't one. */
const MAX_THEME_FILE_BYTES = 512 * 1024

const SWATCHES = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan']

function ThemeCard({ theme, selected, onChoose, onRemove }) {
  const c = theme.colors
  return (
    <div className="relative">
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={onChoose}
        className={`w-full rounded border p-0 text-left ${
          selected ? 'border-ui-accent ring-1 ring-ui-accent' : 'border-ui-border hover:border-ui-muted'
        }`}
      >
        <div
          className="rounded-t px-2 pt-1.5 pb-2 font-mono text-[11px] leading-tight"
          style={{ background: c.background, color: c.foreground }}
        >
          <div className="truncate">
            <span style={{ color: c.green }}>~</span> <span style={{ color: c.blue }}>ls</span>{' '}
            <span style={{ color: c.brightBlack }}>-la</span>
          </div>
          <div className="mt-1.5 flex gap-1">
            {SWATCHES.map((key) => (
              <span key={key} className="h-2.5 w-2.5 rounded-sm" style={{ background: c[key] }} />
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between gap-1 rounded-b bg-ui-panel px-2 py-1 text-xs">
          <span className="truncate">{theme.name}</span>
          {selected ? <span className="text-[10px] text-ui-accent">in use</span> : null}
        </div>
      </button>
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          title={`Remove ${theme.name}`}
          aria-label={`Remove ${theme.name}`}
          className="absolute top-1 right-1 rounded bg-ui-panel/90 px-1 text-[11px] leading-4 text-ui-muted hover:text-ui-error"
        >
          ✕
        </button>
      ) : null}
    </div>
  )
}

/**
 * Picks the app's Theme. A click applies and saves it right away; themes
 * from other terminals come in by file or clipboard.
 */
export default function ThemePicker({ appearance, onChange, onClose }) {
  const fileRef = useRef(null)
  const [errorText, setErrorText] = useState('')
  const [notice, setNotice] = useState('')
  useDialogKeys({ onCancel: onClose })
  const themes = allThemes(appearance)
  const chosen = currentTheme(appearance)
  const builtin = themes.filter((t) => !t.imported)
  const imported = themes.filter((t) => t.imported)

  const save = async (next, message = '') => {
    setErrorText('')
    setNotice('')
    const error = await onChange(next)
    if (error) setErrorText(error)
    else setNotice(message)
  }

  const importText = async (text, fileName) => {
    let parsed
    try {
      parsed = parseTheme(text, fileName)
    } catch (e) {
      setNotice('')
      setErrorText(e instanceof ThemeParseError ? e.message : `Couldn't read the theme: ${e}`)
      return
    }
    await save(withImportedTheme(appearance, parsed), `Imported “${parsed.name}”.`)
  }

  const handleFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > MAX_THEME_FILE_BYTES) {
      setErrorText(`${file.name} is too big to be a theme file.`)
      return
    }
    await importText(await file.text(), file.name)
  }

  const handlePaste = async () => {
    const text = await readClipboard()
    if (!text) {
      setErrorText('The clipboard is empty. Copy the text of a theme file first.')
      return
    }
    await importText(text, '')
  }

  const grid = (list) => (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
      {list.map((theme) => (
        <ThemeCard
          key={theme.id}
          theme={theme}
          selected={theme.id === chosen.id}
          onChoose={() => void save({ ...appearance, theme: theme.id })}
          onRemove={
            theme.imported
              ? () => void save(withoutImportedTheme(appearance, theme.id), `Removed “${theme.name}”.`)
              : null
          }
        />
      ))}
    </div>
  )

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-md border border-ui-border bg-ui-panel p-5 text-ui-fg shadow-2xl"
      >
        <div className="mb-4 flex shrink-0 items-center justify-between">
          <h2 className="text-base font-semibold text-ui-strong">Theme</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-ui-border px-2 py-0.5 text-xs text-ui-fg hover:bg-ui-hover"
          >
            Done
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <p className="text-xs text-ui-muted">
            Colors the terminals and the rest of the window. Applies right away, to open terminals
            too.
          </p>

          {grid(builtin)}

          <section className="rounded border border-ui-border p-3">
            <div className="mb-2 text-xs font-semibold tracking-wide text-ui-muted uppercase">
              From other terminals
            </div>
            <p className="mb-2 text-[11px] text-ui-muted">
              Import a theme file made for {SUPPORTED_FORMATS}. For example, iterm2colorschemes.com
              has hundreds: download any scheme in one of those formats.
            </p>
            <div className="mb-3 flex gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="rounded border border-ui-border bg-ui-active px-3 py-1 text-xs font-medium text-ui-strong hover:bg-ui-hover"
              >
                Import theme file…
              </button>
              <button
                type="button"
                onClick={() => void handlePaste()}
                className="rounded border border-ui-border px-3 py-1 text-xs text-ui-fg hover:bg-ui-hover"
              >
                Paste theme text
              </button>
              <input
                ref={fileRef}
                type="file"
                accept={THEME_FILE_ACCEPT}
                className="hidden"
                onChange={(e) => void handleFile(e)}
              />
            </div>
            {imported.length ? (
              grid(imported)
            ) : (
              <p className="text-[11px] text-ui-faint">No imported themes yet.</p>
            )}
          </section>

          {errorText ? <p className="text-xs text-ui-error">{errorText}</p> : null}
          {notice ? <p className="text-xs text-ui-ok">{notice}</p> : null}
        </div>
      </div>
    </div>
  )
}
