/** Last segment of a path. */
export function folderNameFromPath(path) {
  if (path == null || path === '') return 'Unknown'
  const s = String(path).replace(/\/+$/, '')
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

/** "Docker · zsh": where a terminal runs and which shell it runs. */
export function terminalKindLabel(instance) {
  const mode = instance.sandbox_mode === 'native' ? 'Native' : 'Docker'
  return instance.shell ? `${mode} · ${instance.shell}` : mode
}

/** The longest Instance Name, in characters (the backend checks it too). */
export const MAX_INSTANCE_NAME_CHARS = 40

/**
 * What an Instance is called everywhere it appears: its Instance Name, else
 * "Terminal" and its Instance Number. With `kind`, an unnamed one also says
 * where it runs and its shell ("Terminal 2 · Docker · zsh"); a name stands
 * alone, since the user chose it.
 */
export function instanceLabel(instance, { kind = false } = {}) {
  if (instance.name) return instance.name
  const base = `Terminal ${instance.number}`
  return kind ? `${base} · ${terminalKindLabel(instance)}` : base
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
