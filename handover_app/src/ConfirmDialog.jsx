import { useDialogKeys } from './useDialogKeys.js'

/**
 * Asks before something that can't be undone, such as closing a terminal
 * with an AI tool working in it. Cancel has focus, so a stray Enter keeps
 * things as they are; Escape cancels too.
 */
export default function ConfirmDialog({ title, message, confirmLabel, onConfirm, onCancel }) {
  useDialogKeys({ onCancel })

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      role="presentation"
      onClick={onCancel}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        className="w-full max-w-sm rounded-md border border-ui-border bg-ui-panel p-4 text-ui-fg shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-title" className="text-sm font-semibold text-ui-strong">
          {title}
        </h2>
        <p id="confirm-message" className="mt-2 text-xs leading-relaxed text-ui-muted">
          {message}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={onCancel}
            className="rounded border border-ui-border bg-ui-bg px-3 py-1.5 text-sm text-ui-fg outline-none hover:bg-ui-hover focus:ring-1 focus:ring-ui-accent"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded border border-ui-error-border bg-ui-error-bg px-3 py-1.5 text-sm text-ui-error outline-none hover:bg-ui-hover focus:ring-1 focus:ring-ui-accent"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
