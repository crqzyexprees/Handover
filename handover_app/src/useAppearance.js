import { useCallback, useEffect, useState } from 'react'
import * as api from './api.js'
import { EMPTY_APPEARANCE, applyTheme, currentTheme } from './themes/theme.js'

/**
 * The Theme choice and imported Themes, loaded from the backend and applied
 * to the window. `appearance` is null until loaded (the cached Theme shows
 * meanwhile).
 */
export function useAppearance(pushToast) {
  const [appearance, setAppearance] = useState(null)

  useEffect(() => {
    let ignore = false
    void api.getAppearance().then(({ data, error }) => {
      if (ignore) return
      if (error) pushToast(`Could not load your theme: ${api.formatApiError(error)}`, 'error')
      setAppearance(data ?? EMPTY_APPEARANCE)
    })
    return () => {
      ignore = true
    }
  }, [pushToast])

  useEffect(() => {
    if (appearance) applyTheme(currentTheme(appearance))
  }, [appearance])

  /** Shows `next` at once and saves it; returns an error message, or null. */
  const saveAppearance = useCallback(
    async (next) => {
      const previous = appearance
      setAppearance(next)
      const { data, error } = await api.saveAppearance(next)
      if (error) {
        setAppearance(previous)
        return `Could not save the theme: ${api.formatApiError(error)}`
      }
      setAppearance(data)
      return null
    },
    [appearance],
  )

  return { appearance, saveAppearance }
}
