import { useEffect, useRef, useState } from 'react'
import { actionFor, shortcutLabel } from './keymap.js'
import { findCountLabel } from './terminalFind.js'

/**
 * Finds text in one terminal's output. Typing jumps to the first match;
 * Enter and Shift+Enter move to the next and previous; Escape closes the
 * bar and clears the highlights. `focusRequest` refocuses the box each
 * time it changes (Ctrl+Shift+F while the bar is already open).
 */
export default function FindBar({ session, focusRequest, onClose }) {
  const inputRef = useRef(null)
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [results, setResults] = useState(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusRequest])

  useEffect(() => session?.onFindResults(setResults), [session])

  // Clear the highlights when the bar closes.
  useEffect(() => () => session?.clearFind(), [session])

  const run = (text, options = {}) => {
    if (!session) return
    if (!text) {
      session.clearFind()
      setResults(null)
      return
    }
    session.find(text, { caseSensitive, ...options })
  }

  const onKeyDown = (event) => {
    if (actionFor('terminal', event) === 'find') {
      event.preventDefault()
      inputRef.current?.select()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      run(query, { backwards: event.shiftKey })
    }
  }

  const count = findCountLabel(query, results)
  const button =
    'flex h-6 min-w-6 items-center justify-center rounded px-1 text-ui-muted hover:bg-ui-hover hover:text-ui-fg disabled:opacity-40'

  return (
    <div
      role="search"
      // Clicks here mustn't reach the terminal behind, which takes focus on click.
      onClick={(event) => event.stopPropagation()}
      className="absolute top-2 right-4 z-20 flex items-center gap-1 rounded-md border border-ui-border bg-ui-panel p-1 text-xs text-ui-fg shadow-lg"
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        aria-label="Find in terminal"
        placeholder="Find"
        spellCheck={false}
        onChange={(event) => {
          setQuery(event.target.value)
          run(event.target.value, { incremental: true })
        }}
        onKeyDown={onKeyDown}
        className="w-48 rounded border border-ui-border bg-ui-bg px-2 py-1 text-xs text-ui-fg placeholder:text-ui-faint focus:border-ui-accent focus:outline-none"
      />
      <span className="min-w-16 px-1 text-center text-[11px] text-ui-muted" aria-live="polite">
        {count}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={caseSensitive}
        aria-label="Match case"
        title="Match case"
        onClick={() => {
          const next = !caseSensitive
          setCaseSensitive(next)
          if (query && session) session.find(query, { caseSensitive: next, incremental: true })
          inputRef.current?.focus()
        }}
        className={`${button} font-semibold ${caseSensitive ? 'bg-ui-active text-ui-strong' : ''}`}
      >
        Aa
      </button>
      <button
        type="button"
        title="Previous match (Shift+Enter)"
        disabled={!query}
        onClick={() => run(query, { backwards: true })}
        className={button}
      >
        ↑
      </button>
      <button
        type="button"
        title="Next match (Enter)"
        disabled={!query}
        onClick={() => run(query)}
        className={button}
      >
        ↓
      </button>
      <button
        type="button"
        title={`Close (Escape) · ${shortcutLabel('find', 'terminal')} to find again`}
        onClick={onClose}
        className={button}
      >
        ×
      </button>
    </div>
  )
}
