/** Last segment of a path (Windows or POSIX). */
export function folderNameFromPath(path) {
  if (path == null || path === '') return 'Unknown'
  const s = String(path).replace(/\\/g, '/').replace(/\/+$/, '')
  const parts = s.split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : 'Unknown'
}

/** User-facing project title for sidebar and UI. */
export function getProjectDisplayName(project) {
  if (!project) return ''
  return (
    project.config.project_name?.trim() ||
    project.name?.trim() ||
    folderNameFromPath(project.path)
  )
}

/** Sidebar label for a terminal row under a project. */
/** "Docker · zsh": where a terminal runs and which shell it runs. */
export function terminalKindLabel(instance) {
  const mode = instance.sandbox_mode === 'native' ? 'Native' : 'Docker'
  return instance.shell ? `${mode} · ${instance.shell}` : mode
}

export function getTerminalSidebarLabel(instance, index) {
  return `Terminal ${index + 1} (${terminalKindLabel(instance)})`
}

export const SHELLS = ['bash', 'zsh']

/** Whether `shell` can run in a `sandboxMode` terminal (Docker has both). */
export function shellAvailable(prefs, shell, sandboxMode) {
  if (sandboxMode === 'docker') return true
  return prefs?.native_shells?.includes(shell) ?? true
}

/**
 * What the Terminal Preferences window saves. The shell is left out while
 * it is still the login shell and the user didn't change it, so the
 * default keeps following their login shell.
 */
export function preferenceChanges(prefs, shell, dockerShellConfig) {
  const changes = { docker_shell_config: dockerShellConfig }
  if (prefs.shell_chosen || shell !== prefs.shell) changes.shell = shell
  return changes
}
