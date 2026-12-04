import { useEffect, useRef, useState } from 'react'
import { MAX_INSTANCE_NAME_CHARS } from './projectUtils.js'
import { focusActiveTerminal } from './terminalSession.js'

/**
 * Edits an Instance Name in place (a tab or a sidebar row). Enter or
 * clicking away saves, Escape keeps the old name, and an empty box goes
 * back to the default label shown as the placeholder.
 */
export default function InlineRename({ name, placeholder, onSave, onCancel, className = '' }) {
  const inputRef = useRef(null)
  const [value, setValue] = useState(name ?? '')
  const doneRef = useRef(false)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const finish = (save) => {
    if (doneRef.current) return
    doneRef.current = true
    const trimmed = value.trim()
    if (save && trimmed !== (name ?? '')) onSave(trimmed)
    else onCancel()
  }

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      maxLength={MAX_INSTANCE_NAME_CHARS}
      placeholder={placeholder}
      aria-label="Terminal name"
      spellCheck={false}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        // Keep Enter, Escape and typing away from the terminal and shortcuts.
        event.stopPropagation()
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault()
          finish(event.key === 'Enter')
          // Back to typing in the terminal.
          window.setTimeout(focusActiveTerminal, 0)
        }
      }}
      onBlur={() => finish(true)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={`min-w-0 rounded-sm border border-ui-accent bg-ui-bg px-1 text-ui-fg outline-none placeholder:text-ui-faint ${className}`}
    />
  )
}
