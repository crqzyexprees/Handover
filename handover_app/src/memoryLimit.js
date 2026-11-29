/**
 * Memory Limit (see GLOSSARY.md): the most memory a `docker` Instance may
 * use. `native` Instances have none.
 */

/** The choices offered in Project Settings. */
export const MEMORY_LIMIT_OPTIONS = ['1g', '2g', '4g', '8g']

/** Below this, AI CLIs (Node programs) tend to be killed for memory. */
export const RECOMMENDED_MIN_GB = 1

/** `"512m"` → 0.5, `"2g"` → 2; 0 when unreadable. */
export function memoryLimitGb(limit) {
  const value = String(limit ?? '').trim().toLowerCase()
  const number = Number.parseFloat(value)
  if (!Number.isFinite(number)) return 0
  if (value.endsWith('g')) return number
  if (value.endsWith('m')) return number / 1024
  return 0
}

/** `"2g"` → "2 GB", `"512m"` → "512 MB"; anything else as written. */
export function formatMemoryLimit(limit) {
  const value = String(limit ?? '').trim().toLowerCase()
  const number = Number.parseFloat(value)
  if (Number.isFinite(number) && value.endsWith('g')) return `${number} GB`
  if (Number.isFinite(number) && value.endsWith('m')) return `${number} MB`
  return String(limit ?? '')
}

/**
 * The options to show for `current`: the standard ones, plus `current`
 * itself when a settings file holds another value (kept, never rewritten).
 */
export function memoryLimitChoices(current) {
  const options = MEMORY_LIMIT_OPTIONS.map((value) => ({
    value,
    label: formatMemoryLimit(value),
  }))
  if (current && !MEMORY_LIMIT_OPTIONS.includes(current)) {
    options.unshift({ value: current, label: `${formatMemoryLimit(current)} (custom)` })
  }
  return options
}

export function isBelowRecommended(limit) {
  const gb = memoryLimitGb(limit)
  return gb > 0 && gb < RECOMMENDED_MIN_GB
}

/**
 * The terminal corner's memory text. `outOfMemory` is true once a program
 * in the Instance was stopped for exceeding its Memory Limit.
 */
export function memoryStatus(stats, sandboxMode) {
  const used = `${stats.mem_used_mb}MB`
  const outOfMemory = (stats.oom_kills ?? 0) > 0
  let text
  if (sandboxMode === 'native') text = `${used} · no limit`
  else if (stats.mem_limit_mb > 0) text = `${used} / ${stats.mem_limit_mb}MB`
  else text = used
  // A count since the terminal opened, not current usage: say what happened.
  const kills = stats.oom_kills ?? 0
  const stopped = `${kills} ${kills === 1 ? 'program' : 'programs'} stopped (out of memory)`
  return { text: outOfMemory ? `${text} · ${stopped}` : text, outOfMemory }
}

/** True when `next` stats show a kill that `previous` hadn't. */
export function hasNewOutOfMemoryKill(previous, next) {
  if (previous == null) return false
  return (next?.oom_kills ?? 0) > (previous.oom_kills ?? 0)
}
