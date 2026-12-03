import { useCallback, useState } from 'react'

/** Short-lived messages in the corner. `pushToast(message, variant, durationMs)`. */
export function useToasts() {
  const [toasts, setToasts] = useState([])

  const pushToast = useCallback((message, variant = 'error', durationMs = 5000) => {
    const id =
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(16).slice(2)}`
    setToasts((prev) => [...prev, { id, message, variant }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id))
    }, durationMs)
  }, [])

  return { toasts, pushToast }
}
