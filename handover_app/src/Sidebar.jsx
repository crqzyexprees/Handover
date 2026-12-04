import { useCallback, useEffect, useMemo, useState } from 'react'
import { pickDirectory } from './platform.js'
import { getFolderSettings } from './api.js'
import InlineRename from './InlineRename.jsx'
import ToolTag from './ToolTag.jsx'
import { getProjectDisplayName, instanceLabel } from './projectUtils.js'
import { actionFor, shortcutLabel, withShortcut } from './keymap.js'
import { isDialogOpen, useDialogKeys } from './useDialogKeys.js'

function IconButton({ title, onClick, disabled, children }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded text-ui-muted hover:bg-ui-hover hover:text-ui-fg disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  )
}

function PanelLeftIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M2 2.5h5.5v11H2V2.5zm6.5 0H14v11H8.5V2.5z" opacity="0.9" />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="7" cy="7" r="4.25" stroke="currentColor" strokeWidth="1.25" />
      <path d="M10.2 10.2L13.5 13.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  )
}

function ChevronDownIcon({ className = '' }) {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.25" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function NewProjectIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M8 3.5v9M3.5 8h9"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  )
}

const MODE_CHOICES = [
  { mode: 'docker', title: 'Sandboxed (Docker)', detail: 'Isolated container with a Memory Limit.' },
  { mode: 'native', title: 'Native (Host)', detail: 'Uses your local system tools. No sandbox isolation, no memory limit.' },
]

/** `suggested`: the Default Sandbox Mode from the folder's own settings file, if any. */
function SandboxChoiceModal({ path, suggested, onChoose, onCancel }) {
  useDialogKeys({ onCancel })
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      role="presentation"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-sm rounded-md border border-ui-border bg-ui-panel p-4 text-ui-fg shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-sm font-semibold">New project</h2>
        <p className="mt-2 text-xs leading-relaxed text-ui-muted">
          How do you want to run terminals in this project?
        </p>
        <p
          className="mt-1 truncate text-[11px] text-ui-faint"
          title={path}
        >
          {path}
        </p>

        {suggested ? (
          <p className="mt-2 text-[11px] leading-snug text-ui-accent">
            This folder&apos;s settings use {suggested === 'native' ? 'Native' : 'Docker'}.
            Choosing the other mode updates its shared settings file.
          </p>
        ) : null}

        <div className="mt-4 flex flex-col gap-2">
          {MODE_CHOICES.map(({ mode, title, detail }) => (
            <button
              key={mode}
              type="button"
              autoFocus={mode === suggested}
              onClick={() => onChoose(mode)}
              className={`rounded-md border px-3 py-2.5 text-left hover:bg-ui-hover ${
                mode === suggested
                  ? 'border-ui-accent bg-ui-accent-bg'
                  : 'border-ui-border bg-ui-bg'
              }`}
            >
              <span className="block text-sm text-ui-fg">
                {title}
                {mode === suggested ? (
                  <span className="ml-2 text-[11px] text-ui-accent">current setting</span>
                ) : null}
              </span>
              <span className="mt-1 block text-[11px] leading-snug text-ui-muted">{detail}</span>
            </button>
          ))}
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-ui-border px-3 py-1.5 text-xs text-ui-muted hover:bg-ui-hover hover:text-ui-fg"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

export default function Sidebar({
  projects,
  focusedProjectId,
  focusedInstanceId,
  onSelectProject,
  onSelectInstance,
  onRenameInstance,
  instanceTools = {},
  onAddProject,
  onCloseProject,
  onOpenSettings,
  onToggleSidebar,
}) {
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [collapsedProjects, setCollapsedProjects] = useState(() => new Set())
  const [pendingProjectPath, setPendingProjectPath] = useState(null)
  const [suggestedMode, setSuggestedMode] = useState(null)
  /** The terminal row whose name is being edited. */
  const [renamingId, setRenamingId] = useState(null)

  const openDirectoryPicker = useCallback(async () => {
    const path = await pickDirectory()
    if (path == null) return
    const trimmed = path.trim()
    if (!trimmed) return
    // Preselect the mode the folder's own settings file already uses.
    const { data } = await getFolderSettings(trimmed)
    setSuggestedMode(data?.has_settings ? (data.sandbox_mode ?? null) : null)
    setPendingProjectPath(trimmed)
  }, [])

  const handleSandboxChoice = useCallback(
    (sandboxMode) => {
      if (pendingProjectPath == null) return
      const path = pendingProjectPath
      setPendingProjectPath(null)
      void onAddProject(path, sandboxMode)
    },
    [onAddProject, pendingProjectPath],
  )

  const cancelSandboxChoice = useCallback(() => {
    setPendingProjectPath(null)
  }, [])

  useEffect(() => {
    const onKeyDown = (e) => {
      if (!isDialogOpen() && actionFor('app', e) === 'newProject') {
        e.preventDefault()
        void openDirectoryPicker()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openDirectoryPicker])

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return projects
    return projects.filter((project) => {
      const title = getProjectDisplayName(project).toLowerCase()
      return title.includes(q)
    })
  }, [projects, searchQuery])

  const toggleProjectCollapsed = (projectId) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev)
      if (next.has(projectId)) {
        next.delete(projectId)
      } else {
        next.add(projectId)
      }
      return next
    })
  }

  return (
    <>
    <aside className="box-border flex h-full w-[260px] flex-col bg-ui-sidebar text-[13px] text-ui-fg">
      <div className="flex shrink-0 items-center gap-0.5 px-2 pt-2 pb-1">
        <IconButton title={withShortcut('Hide sidebar', 'toggleSidebar')} onClick={onToggleSidebar}>
          <PanelLeftIcon />
        </IconButton>
        <IconButton
          title="Search projects"
          onClick={() => setSearchOpen((v) => !v)}
        >
          <SearchIcon />
        </IconButton>
      </div>

      {searchOpen ? (
        <div className="shrink-0 px-3 pb-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search projects..."
            className="w-full rounded border border-ui-border bg-ui-bg px-2 py-1 text-xs text-ui-fg placeholder:text-ui-faint focus:border-ui-accent focus:outline-none"
          />
        </div>
      ) : null}

      <div className="shrink-0 px-1">
        <button
          type="button"
          onClick={() => void openDirectoryPicker()}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-ui-fg hover:bg-ui-hover"
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-ui-muted">
            <NewProjectIcon />
          </span>
          <span className="min-w-0 flex-1 truncate">New Project</span>
          <span className="shrink-0 text-[11px] text-ui-faint">{shortcutLabel('newProject')}</span>
        </button>
      </div>

      <div className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {filteredProjects.length === 0 ? (
          <p className="px-2 py-1 text-xs text-ui-faint">No projects yet</p>
        ) : (
          filteredProjects.map((project) => {
            const pid = project.id
            const title = getProjectDisplayName(project)
            const instances = project.instances
            const projectSelected =
              pid !== '' && pid === String(focusedProjectId ?? '')
            const isCollapsed = collapsedProjects.has(pid)
            const defaultSandbox = project.config.sandbox_mode
            const sandboxLabel =
              defaultSandbox === 'native' ? 'Native' : 'Docker'

            return (
              <section key={pid || title} className="mb-3">
                <div className="group flex items-center gap-0.5 px-0.5">
                  <button
                    type="button"
                    title={isCollapsed ? 'Expand project' : 'Collapse project'}
                    onClick={() => pid !== '' && toggleProjectCollapsed(pid)}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-ui-faint hover:bg-ui-hover hover:text-ui-fg"
                  >
                    <ChevronDownIcon
                      className={`transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                    />
                  </button>
                  <button
                    type="button"
                    title={`${shortcutLabel('nextProject')}: next project`}
                    onClick={() => {
                      if (pid === '') return
                      if (isCollapsed) toggleProjectCollapsed(pid)
                      onSelectProject(pid)
                    }}
                    className={`min-w-0 flex-1 truncate text-left text-xs hover:text-ui-fg ${
                      projectSelected ? 'text-ui-muted' : 'text-ui-muted'
                    }`}
                  >
                    {title}
                  </button>
                  {project.settings_error ? (
                    <button
                      type="button"
                      title={project.settings_error}
                      aria-label="This project's settings file has a mistake"
                      onClick={() => onOpenSettings(pid)}
                      className="shrink-0 rounded px-1 text-[11px] text-ui-warn hover:bg-ui-hover"
                    >
                      ⚠
                    </button>
                  ) : null}
                  <span
                    className="shrink-0 rounded px-1 text-[10px] text-ui-faint"
                    title="Default sandbox for new terminals"
                  >
                    {sandboxLabel}
                  </span>
                  <button
                    type="button"
                    title="Project settings"
                    onClick={() => pid !== '' && onOpenSettings(pid)}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-[11px] text-ui-faint opacity-0 hover:bg-ui-hover hover:text-ui-fg group-hover:opacity-100"
                  >
                    ⚙
                  </button>
                  <button
                    type="button"
                    title="Close project"
                    onClick={() => pid !== '' && onCloseProject(pid)}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-[11px] text-ui-faint opacity-0 hover:bg-ui-hover hover:text-ui-fg group-hover:opacity-100"
                  >
                    ×
                  </button>
                </div>

                {!isCollapsed ? (
                  instances.length === 0 ? (
                    <p className="mt-0.5 pl-6 text-xs text-ui-faint">
                      - No terminals yet
                    </p>
                  ) : (
                    <ul className="mt-0.5 space-y-0.5">
                      {instances.map((instance) => {
                        const sid = instance.id
                        const selected = sid === focusedInstanceId
                        const label = instanceLabel(instance, { kind: true })

                        return (
                          <li key={sid}>
                            <button
                              type="button"
                              onClick={() => onSelectInstance(pid, sid)}
                              onDoubleClick={() => setRenamingId(sid)}
                              title="Double-click to rename"
                              className={`flex w-full items-center gap-2 rounded-md py-1 pr-2 pl-5 text-left text-[13px] ${
                                selected
                                  ? 'bg-ui-hover text-ui-strong'
                                  : 'text-ui-fg hover:bg-ui-panel'
                              }`}
                            >
                              <span
                                className={`size-1.5 shrink-0 rounded-full ${
                                  selected ? 'bg-ui-muted' : 'bg-ui-faint'
                                }`}
                              />
                              {renamingId === sid ? (
                                <InlineRename
                                  name={instance.name}
                                  placeholder={instanceLabel({ ...instance, name: null })}
                                  onSave={(name) => {
                                    setRenamingId(null)
                                    onRenameInstance?.(sid, name)
                                  }}
                                  onCancel={() => setRenamingId(null)}
                                  className="flex-1 py-0 text-[13px]"
                                />
                              ) : (
                                <span className="min-w-0 flex-1 truncate">{label}</span>
                              )}
                              <ToolTag tool={instanceTools[sid]} />
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )
                ) : null}
              </section>
            )
          })
        )}
      </div>
    </aside>
    {pendingProjectPath != null ? (
      <SandboxChoiceModal
        path={pendingProjectPath}
        suggested={suggestedMode}
        onChoose={handleSandboxChoice}
        onCancel={cancelSandboxChoice}
      />
    ) : null}
    </>
  )
}
