/**
 * In-app updates for the desktop AppImage. The updater plugin reads
 * latest.json from the newest GitHub release, checks its signature against
 * the public key in tauri.conf.json, swaps the AppImage and restarts.
 * Browser dev builds, deb/rpm installs and read-only folders don't update
 * themselves (src-tauri/src/self_update.rs).
 */

/** How often a running app looks again; it also looks shortly after start. */
export const UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000
export const FIRST_UPDATE_CHECK_DELAY_MS = 10 * 1000

const isDesktop = Boolean(import.meta.env.TAURI_ENV_PLATFORM)

/** Whether this copy can install updates (an AppImage in a writable folder). */
export async function canSelfUpdate() {
  if (!isDesktop) return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    return Boolean(await invoke('can_self_update'))
  } catch {
    return false
  }
}

/**
 * The newest release if it is newer than this one, else null.
 * @returns {Promise<{ version: string, currentVersion: string, downloadAndInstall: Function } | null>}
 */
export async function findUpdate() {
  const { check } = await import('@tauri-apps/plugin-updater')
  return check({ timeout: 30000 })
}

/**
 * Downloads, verifies and installs `update`, then restarts the app.
 * `onProgress` gets 0–1 while downloading (null when the size is unknown).
 */
export async function installAndRestart(update, onProgress) {
  const progress = downloadProgress(onProgress)
  await update.downloadAndInstall(progress)
  const { relaunch } = await import('@tauri-apps/plugin-process')
  await relaunch()
}

/** An updater event handler reporting the downloaded fraction to `onProgress`. */
export function downloadProgress(onProgress) {
  let total = 0
  let received = 0
  return (event) => {
    if (event.event === 'Started') {
      total = event.data?.contentLength ?? 0
      onProgress(total ? 0 : null)
    } else if (event.event === 'Progress') {
      received += event.data?.chunkLength ?? 0
      onProgress(total ? Math.min(1, received / total) : null)
    } else if (event.event === 'Finished') {
      onProgress(1)
    }
  }
}

/** Error text from the updater (it rejects with strings). */
export function updateErrorText(error) {
  const text = typeof error === 'string' ? error : (error?.message ?? String(error))
  if (/signature/i.test(text)) return `The download's signature didn't match, so it wasn't installed (${text}).`
  if (/404|not found/i.test(text)) return "Couldn't find release information on GitHub."
  return text
}
