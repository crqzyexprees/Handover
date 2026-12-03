import { useCallback, useEffect, useState } from 'react'
import * as updates from './updates.js'

/**
 * In-app updates. Only an AppImage in a writable folder offers them
 * (`canUpdate`). Checks shortly after start and then periodically; a manual
 * check also reports "up to date" and errors.
 *
 * `update` is the newer release to offer, or null (none found, or put off
 * with "Later" until the next start or a manual check).
 */
export function useAutoUpdate(pushToast) {
  const [canUpdate, setCanUpdate] = useState(false)
  const [found, setFound] = useState(null)
  const [status, setStatus] = useState('idle')
  const [progress, setProgress] = useState(null)
  const [errorText, setErrorText] = useState('')
  /** Version the user put off with "Later". */
  const [postponed, setPostponed] = useState(null)

  useEffect(() => {
    let ignore = false
    void updates.canSelfUpdate().then((ok) => {
      if (!ignore) setCanUpdate(ok)
    })
    return () => {
      ignore = true
    }
  }, [])

  const checkForUpdate = useCallback(
    async (manual) => {
      try {
        const next = await updates.findUpdate()
        if (next) {
          setFound(next)
          if (manual) setPostponed(null)
        } else if (manual) {
          pushToast('Handover is up to date.', 'info')
        }
      } catch (error) {
        if (manual) pushToast(`Could not check for updates: ${updates.updateErrorText(error)}`, 'error')
      }
    },
    [pushToast],
  )

  useEffect(() => {
    if (!canUpdate) return
    const first = window.setTimeout(() => void checkForUpdate(false), updates.FIRST_UPDATE_CHECK_DELAY_MS)
    const every = window.setInterval(() => void checkForUpdate(false), updates.UPDATE_CHECK_INTERVAL_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(every)
    }
  }, [canUpdate, checkForUpdate])

  const installUpdate = useCallback(async () => {
    if (!found) return
    setStatus('installing')
    setErrorText('')
    setProgress(null)
    try {
      await updates.installAndRestart(found, setProgress)
    } catch (error) {
      setStatus('error')
      setErrorText(updates.updateErrorText(error))
    }
  }, [found])

  const postpone = useCallback(() => {
    if (found) setPostponed(found.version)
  }, [found])

  return {
    canUpdate,
    update: found && postponed !== found.version ? found : null,
    status,
    progress,
    errorText,
    checkForUpdate,
    installUpdate,
    postpone,
  }
}
