import { useEffect, useRef } from 'react'

/**
 * Open dialogs, newest last. While any is open, the app's shortcuts are
 * off, and Escape presses the newest dialog's Cancel.
 */
const openDialogs = []
/**
 * The last thing focused outside any dialog, to give focus back to when
 * the dialogs close. Tracked all along, because a dialog's autofocused
 * button takes focus before its effects run.
 */
let lastFocusOutside = null
let trackingFocus = false

function trackFocus() {
  if (trackingFocus || typeof document === 'undefined') return
  trackingFocus = true
  document.addEventListener('focusin', (event) => {
    if (!event.target.closest?.('[aria-modal="true"]')) lastFocusOutside = event.target
  })
}
trackFocus()

/** Whether a dialog is open (the app's shortcuts are then off). */
export function isDialogOpen() {
  return openDialogs.length > 0
}

function onKeyDown(event) {
  if (event.key !== 'Escape' || openDialogs.length === 0) return
  event.preventDefault()
  event.stopPropagation()
  const top = openDialogs[openDialogs.length - 1].current
  if (!top.cancelDisabled) top.onCancel?.()
}

/**
 * Registers a dialog while `open`: shortcuts go quiet, and Escape calls
 * `onCancel` unless `cancelDisabled` (as when its Cancel button is greyed
 * out).
 */
export function useDialogKeys({ open = true, onCancel, cancelDisabled = false }) {
  const ref = useRef({ onCancel, cancelDisabled })
  useEffect(() => {
    ref.current = { onCancel, cancelDisabled }
  })

  useEffect(() => {
    if (!open) return
    if (openDialogs.length === 0) window.addEventListener('keydown', onKeyDown, true)
    openDialogs.push(ref)
    return () => {
      const at = openDialogs.indexOf(ref)
      if (at >= 0) openDialogs.splice(at, 1)
      if (openDialogs.length > 0) return
      window.removeEventListener('keydown', onKeyDown, true)
      // Back to the terminal (or whatever had focus), if it's still there.
      window.setTimeout(() => {
        const previous = lastFocusOutside
        if (previous?.isConnected && !isDialogOpen()) previous.focus?.()
      }, 0)
    }
  }, [open])
}
