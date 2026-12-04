import { useDialogOpen } from './useDialogKeys.js'

const TOAST_VARIANT_CLASS = {
  error: 'border-ui-error-border bg-ui-error-bg text-ui-error',
  success: 'border-ui-ok-border bg-ui-ok-bg text-ui-ok',
  warn: 'border-ui-warn-border bg-ui-warn-bg text-ui-warn',
  info: 'border-ui-border bg-ui-panel text-ui-fg',
}

/**
 * Short messages, bottom right. Toasts never take clicks, so one can't
 * block what's under it; and while a dialog is open they move to the top,
 * clear of its buttons and above its backdrop.
 */
export default function ToastStack({ toasts }) {
  const dialogOpen = useDialogOpen()
  const place = dialogOpen
    ? 'top-4 left-1/2 -translate-x-1/2'
    : 'bottom-9 right-4'
  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed z-[70] flex max-w-sm flex-col gap-2 ${place}`}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`rounded-sm border px-3 py-2 text-sm shadow-lg ${
            TOAST_VARIANT_CLASS[t.variant] ?? TOAST_VARIANT_CLASS.info
          }`}
        >
          {t.message}
        </div>
      ))}
    </div>
  )
}
