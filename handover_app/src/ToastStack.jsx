const TOAST_VARIANT_CLASS = {
  error: 'border-ui-error-border bg-ui-error-bg text-ui-error',
  success: 'border-ui-ok-border bg-ui-ok-bg text-ui-ok',
  warn: 'border-ui-warn-border bg-ui-warn-bg text-ui-warn',
  info: 'border-ui-border bg-ui-panel text-ui-fg',
}

export default function ToastStack({ toasts }) {
  return (
    <div className="pointer-events-none fixed bottom-9 right-4 z-50 flex max-w-sm flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto rounded-sm border px-3 py-2 text-sm shadow-lg ${
            TOAST_VARIANT_CLASS[t.variant] ?? TOAST_VARIANT_CLASS.info
          }`}
        >
          {t.message}
        </div>
      ))}
    </div>
  )
}
