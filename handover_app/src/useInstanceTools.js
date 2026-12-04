import { useEffect, useState } from 'react'
import { getInstanceTools } from './api.js'

/** How often to ask; with the backend's 2 s cache, tags follow within about 5 s. */
const POLL_MS = 3000

/**
 * The AI Tool or Model Server each open Instance is running:
 * `{ [instanceId]: { name, kind } | null }`. Polls while there are
 * Instances and the window is visible.
 */
export function useInstanceTools(hasInstances) {
  const [tools, setTools] = useState({})

  useEffect(() => {
    if (!hasInstances) return
    let cancelled = false
    const load = async () => {
      if (document.hidden) return
      const { data, error } = await getInstanceTools()
      if (!cancelled && data && !error) setTools(data)
    }
    void load()
    const timer = window.setInterval(load, POLL_MS)
    const onVisible = () => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [hasInstances])

  return tools
}
