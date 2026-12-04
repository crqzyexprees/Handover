import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import * as api from './api.js'
import { formatApiError } from './api.js'
import { getProjectDisplayName, instanceLabel } from './projectUtils.js'
import {
  allInstances as listAllInstances,
  findProject,
  initialProjectState,
  instanceIdAt,
  nextInstanceId,
  nextProject,
  projectActions,
  projectReducer,
} from './projectStore.js'
import { actionFor, instancePosition, withShortcut } from './keymap.js'
import { isDialogOpen } from './useDialogKeys.js'
import { focusActiveTerminal } from './terminalSession.js'
import ConfirmDialog from './ConfirmDialog.jsx'
import HandoverModal from './HandoverModal.jsx'
import HandoffHistoryPanel from './HandoffHistoryPanel.jsx'
import BroadcastModal from './BroadcastModal.jsx'
import ResourceDashboardPanel from './ResourceDashboardPanel.jsx'
import ProjectSettings from './ProjectSettings.jsx'
import TerminalPreferences from './TerminalPreferences.jsx'
import ThemePicker from './ThemePicker.jsx'
import UpdateBanner from './UpdateBanner.jsx'
import Sidebar from './Sidebar.jsx'
import TabBar from './TabBar.jsx'
import TerminalView from './TerminalView.jsx'
import TitleBar from './TitleBar.jsx'
import ToastStack from './ToastStack.jsx'
import { useAppearance } from './useAppearance.js'
import { useAutoUpdate } from './useAutoUpdate.js'
import { useToasts } from './useToasts.js'
import { useInstanceTools } from './useInstanceTools.js'

/**
 * Dialogs, one at a time: `activeModal` is `{ name, projectId }` or null.
 * `projectId` is the Project the dialog was opened for (Project-wide
 * dialogs only); closing that Project closes the dialog.
 */
const MODAL = {
  handover: 'handover',
  history: 'history',
  resources: 'resources',
  broadcast: 'broadcast',
  projectSettings: 'projectSettings',
  terminalPrefs: 'terminalPrefs',
  theme: 'theme',
}

export default function App() {
  const [store, dispatch] = useReducer(projectReducer, initialProjectState)
  const { projects, focusedProjectId, focusedInstanceId } = store
  const { toasts, pushToast } = useToasts()
  const { appearance, saveAppearance } = useAppearance(pushToast)
  const autoUpdate = useAutoUpdate(pushToast)
  const [activeModal, setActiveModal] = useState(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  /** A close waiting for the user's yes: `{ kind: 'instance' | 'project', id }`. */
  const [pendingClose, setPendingClose] = useState(null)
  const [ptyConnections, setPtyConnections] = useState({})
  /** Instance id → its live Terminal Title (shown as the tab's tooltip). */
  const [terminalTitles, setTerminalTitles] = useState({})
  const [terminalPrefs, setTerminalPrefs] = useState(null)
  const restoreToastShownRef = useRef(false)

  const openModal = useCallback((name, projectId = null) => {
    setActiveModal({ name, projectId })
  }, [])
  /** Closes `name` if it is still the open dialog (a late close never closes another). */
  const closeModal = useCallback((name) => {
    setActiveModal((current) => (current?.name === name ? null : current))
  }, [])

  const handlePtyConnectionChange = useCallback((instanceId, status) => {
    if (!instanceId) return
    setPtyConnections((prev) => {
      if (prev[instanceId] === status) return prev
      return { ...prev, [instanceId]: status }
    })
  }, [])

  const handleTitleChange = useCallback((instanceId, title) => {
    setTerminalTitles((prev) => (prev[instanceId] === title ? prev : { ...prev, [instanceId]: title }))
  }, [])

  /** Reloads every Project; returns the list, or null on failure. */
  const refreshProjects = useCallback(async () => {
    const { data, error } = await api.listProjects()
    if (error) {
      pushToast(`Could not load projects: ${formatApiError(error)}`, 'error')
      return null
    }
    dispatch(projectActions.loaded(data))
    if (!restoreToastShownRef.current && data.length > 0) {
      restoreToastShownRef.current = true
      const runningTerminals = data.some((project) => project.instances.length > 0)
      pushToast(
        runningTerminals
          ? 'Projects restored; terminals that kept running are reattached.'
          : 'Projects restored from your last session. Open a terminal to continue.',
        'info',
      )
    }
    return data
  }, [pushToast])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshProjects()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [refreshProjects])

  useEffect(() => {
    let ignore = false
    void api.getTerminalPreferences().then(({ data }) => {
      if (!ignore && data) setTerminalPrefs(data)
    })
    return () => {
      ignore = true
    }
  }, [])

  /** Saves Terminal Preferences; returns an error message, or null. */
  const saveTerminalPrefs = useCallback(async (next) => {
    const { data, error } = await api.saveTerminalPreferences(next)
    if (error) return `Could not save Terminal Preferences: ${formatApiError(error)}`
    setTerminalPrefs(data)
    return null
  }, [])

  const handleChangeShell = useCallback(
    async (shell) => {
      if (!terminalPrefs) return
      if (terminalPrefs.shell_chosen && terminalPrefs.shell === shell) return
      const error = await saveTerminalPrefs({ shell })
      if (error) pushToast(error, 'error')
    },
    [pushToast, saveTerminalPrefs, terminalPrefs],
  )

  const focusedProject = useMemo(
    () => findProject(store, focusedProjectId),
    [store, focusedProjectId],
  )
  const allInstances = useMemo(() => listAllInstances(store), [store])
  const instanceTools = useInstanceTools(allInstances.length > 0)

  const startInstanceForProject = useCallback(async (projectId, sandboxMode) => {
    if (projectId == null) {
      pushToast('Select a project before opening a terminal', 'warn')
      return null
    }
    const { data, error } = await api.startInstance(projectId, sandboxMode)
    if (error) {
      pushToast(`Could not start terminal: ${formatApiError(error)}`, 'error')
      return null
    }
    dispatch(projectActions.instanceOpened(data))
    return data.id
  }, [pushToast])

  const handleStartInstance = useCallback(
    (sandboxMode) => startInstanceForProject(focusedProjectId, sandboxMode),
    [focusedProjectId, startInstanceForProject],
  )

  const handleSelectProject = useCallback(async (projectId) => {
    const { error } = await api.activateProject(projectId)
    if (error) {
      pushToast(`Could not activate project: ${formatApiError(error)}`, 'error')
      return
    }
    // The backend now has it focused; follow it even if the reload fails.
    dispatch(projectActions.projectFocused(projectId))
    const refreshed = await refreshProjects()
    const selected = refreshed?.find((p) => p.id === projectId)
    if (selected && selected.instances.length === 0) {
      await startInstanceForProject(projectId)
    }
  }, [pushToast, refreshProjects, startInstanceForProject])

  const handleAddProject = useCallback(
    async (path, sandboxMode) => {
      const { data, error } = await api.createProject(path, sandboxMode)
      if (error) {
        pushToast(`Could not create project: ${formatApiError(error)}`, 'error')
        return
      }
      dispatch(projectActions.projectAdded(data))
      await handleSelectProject(data.id)
    },
    [handleSelectProject, pushToast],
  )

  const handleFocusInstance = useCallback(async (id) => {
    const { error } = await api.focusInstance(id)
    if (error) {
      pushToast(`Could not focus terminal: ${formatApiError(error)}`, 'error')
      return
    }
    dispatch(projectActions.instanceFocused(id))
  }, [pushToast])

  /** Sets an Instance Name; empty goes back to "Terminal N". */
  const handleRenameInstance = useCallback(
    async (instanceId, name) => {
      const { data, error } = await api.renameInstance(instanceId, name)
      if (error) {
        pushToast(`Could not rename terminal: ${formatApiError(error)}`, 'error')
        return
      }
      dispatch(projectActions.instanceRenamed(data))
    },
    [pushToast],
  )

  const handleSidebarSelectInstance = useCallback(
    async (projectId, instanceId) => {
      if (focusedProjectId !== projectId) {
        const { error } = await api.activateProject(projectId)
        if (error) {
          pushToast(`Could not activate project: ${formatApiError(error)}`, 'error')
          return
        }
        dispatch(projectActions.projectFocused(projectId))
      }
      await handleFocusInstance(instanceId)
    },
    [focusedProjectId, handleFocusInstance, pushToast],
  )

  const handleCloseProject = useCallback(
    async (projectId) => {
      const { error } = await api.unloadProject(projectId)
      if (error) {
        pushToast(`Could not unload project: ${formatApiError(error)}`, 'error')
        return
      }
      setActiveModal((current) => (current?.projectId === projectId ? null : current))
      dispatch(projectActions.projectClosed(projectId))
    },
    [pushToast],
  )

  /** Closing kills the shell and anything in it, so it always asks first. */
  const requestStopInstance = useCallback((instanceId) => {
    if (instanceId) setPendingClose({ kind: 'instance', id: instanceId })
  }, [])

  /** Asks first, unless the Project has no terminals to lose. */
  const requestCloseProject = useCallback(
    (projectId) => {
      const project = findProject(store, projectId)
      if (project && project.instances.length > 0) {
        setPendingClose({ kind: 'project', id: projectId })
      } else {
        void handleCloseProject(projectId)
      }
    },
    [handleCloseProject, store],
  )

  const handleStopInstance = useCallback((instanceId) => {
    if (!instanceId) return
    dispatch(projectActions.instanceClosed(instanceId))
    void api.stopInstance(instanceId).then(({ error }) => {
      if (error) {
        console.error(`Could not stop terminal ${instanceId}:`, error)
      }
    })
  }, [])

  const handleExecuteHandover = useCallback(
    async (payload) => {
      const result = await api.executeHandover(payload)
      if (!result.ok) {
        pushToast(result.message, 'error', 9000)
        return false
      }
      const isSummarySuccess = result.kind === 'summary_written'
      pushToast(result.message ?? 'Handover complete', 'success', isSummarySuccess ? 7000 : 5000)
      return true
    },
    [pushToast],
  )

  const handleOpenProjectSettings = useCallback(
    (projectId) => openModal(MODAL.projectSettings, projectId),
    [openModal],
  )

  /** `config` is what the backend saved (and will use). */
  const handleSaveProjectConfig = useCallback((projectId, config) => {
    dispatch(projectActions.configSaved(projectId, config))
    pushToast('Project settings saved', 'info')
  }, [pushToast])

  /** A program in a Docker terminal was stopped for exceeding its Memory Limit. */
  const handleOutOfMemory = useCallback((instanceId, stats) => {
    const project = store.projects.find((p) => p.instances.some((i) => i.id === instanceId))
    const instance = project?.instances.find((i) => i.id === instanceId)
    const terminal = instance ? `${instanceLabel(instance)} (Docker)` : 'A Docker terminal'
    const where = project ? ` in ${getProjectDisplayName(project)}` : ''
    const limit = stats.mem_limit_mb > 0 ? ` of ${stats.mem_limit_mb} MB` : ''
    pushToast(
      `${terminal}${where} ran out of its Memory Limit${limit}; a program was stopped. ` +
        'Raise the limit in Project Settings, then open a new Docker terminal.',
      'error',
      12000,
    )
  }, [pushToast, store.projects])

  /**
   * Moves to an Instance by keyboard. The one already shown still gets
   * keyboard focus, which may have been on a button.
   */
  const goToInstance = useCallback(
    (id) => {
      if (!id) return
      if (id === focusedInstanceId) focusActiveTerminal()
      else void handleFocusInstance(id)
    },
    [focusedInstanceId, handleFocusInstance],
  )

  /** What each `KEYMAP.app` shortcut does (`newProject` lives in the Sidebar). */
  const runAppAction = useCallback(
    (action) => {
      const position = instancePosition(action)
      if (position != null) {
        goToInstance(instanceIdAt(store, position))
        return true
      }
      switch (action) {
        case 'newInstance':
          if (focusedProjectId != null) setCreateMenuOpen(true)
          return true
        case 'closeInstance':
          if (focusedInstanceId) requestStopInstance(focusedInstanceId)
          return true
        case 'toggleSidebar':
          setSidebarOpen((open) => !open)
          return true
        case 'nextInstance':
          goToInstance(nextInstanceId(store))
          return true
        case 'nextProject': {
          const project = nextProject(store)
          if (project && project.id !== focusedProjectId) void handleSelectProject(project.id)
          return true
        }
        default:
          return false
      }
    },
    [
      focusedInstanceId,
      focusedProjectId,
      goToInstance,
      handleSelectProject,
      requestStopInstance,
      store,
    ],
  )

  const runAppActionRef = useRef(runAppAction)
  useEffect(() => {
    runAppActionRef.current = runAppAction
  }, [runAppAction])

  // App shortcuts, caught before the terminal sees them. Off while a
  // dialog is open.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (isDialogOpen()) return
      const action = actionFor('app', event)
      if (action == null || !runAppActionRef.current(action)) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const confirmClose = useCallback(() => {
    if (pendingClose?.kind === 'instance') handleStopInstance(pendingClose.id)
    else if (pendingClose?.kind === 'project') void handleCloseProject(pendingClose.id)
    setPendingClose(null)
  }, [handleCloseProject, handleStopInstance, pendingClose])

  /** The question for `pendingClose`, or null if what it names is gone. */
  const closeQuestion = useMemo(() => {
    if (pendingClose?.kind === 'instance') {
      const project = store.projects.find((p) =>
        p.instances.some((i) => i.id === pendingClose.id),
      )
      const instance = project?.instances.find((i) => i.id === pendingClose.id)
      if (!instance) return null
      const docker = instance.sandbox_mode === 'docker'
      return {
        title: `Close ${instanceLabel(instance, { kind: true })}?`,
        message:
          'Its shell and everything running in it stop, including any AI tool mid-task.' +
          (docker ? ' Its Docker container is removed.' : ''),
        confirmLabel: 'Close terminal',
      }
    }
    if (pendingClose?.kind === 'project') {
      const project = findProject(store, pendingClose.id)
      if (!project) return null
      const count = project.instances.length
      return {
        title: `Close ${getProjectDisplayName(project)}?`,
        message:
          `Its ${count === 1 ? 'terminal' : `${count} terminals`} close, and everything ` +
          'running in them stops, including any AI tool mid-task. The project leaves ' +
          'the sidebar; its folder and settings stay, so you can add it again.',
        confirmLabel: 'Close project',
      }
    }
    return null
  }, [pendingClose, store])

  const modalName = activeModal?.name ?? null
  /** The Project a Project-wide dialog was opened for. */
  const modalProject = findProject(store, activeModal?.projectId)
  const modalProjectId = modalProject?.id ?? null

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-ui-bg text-ui-fg">
      <TitleBar />
      <div className="flex min-h-0 min-w-0 flex-1">
        <div
          className={`relative shrink-0 overflow-hidden border-r border-ui-border transition-[width] duration-200 ease-in-out ${
            sidebarOpen ? 'w-[260px]' : 'w-0 border-r-0'
          }`}
        >
          <Sidebar
            projects={projects}
            focusedProjectId={focusedProjectId}
            focusedInstanceId={focusedInstanceId}
            onSelectProject={handleSelectProject}
            onSelectInstance={handleSidebarSelectInstance}
            instanceTools={instanceTools}
            onRenameInstance={handleRenameInstance}
            onAddProject={handleAddProject}
            onCloseProject={requestCloseProject}
            onOpenSettings={handleOpenProjectSettings}
            onToggleSidebar={() => setSidebarOpen((open) => !open)}
          />
        </div>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-stretch">
            {!sidebarOpen ? (
              <button
                type="button"
                title={withShortcut('Show projects sidebar', 'toggleSidebar')}
                onClick={() => setSidebarOpen(true)}
                className="flex h-10 w-8 shrink-0 items-center justify-center border-r border-b border-ui-border bg-ui-panel text-ui-muted hover:bg-ui-hover hover:text-ui-fg"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                  <path d="M2 2.5h5.5v11H2V2.5zm6.5 0H14v11H8.5V2.5z" opacity="0.9" />
                </svg>
              </button>
            ) : null}
            <div className="min-w-0 flex-1">
        <TabBar
          focusedProject={focusedProject}
          focusedInstanceId={focusedInstanceId}
          ptyConnections={ptyConnections}
          terminalTitles={terminalTitles}
          instanceTools={instanceTools}
          onStartInstance={handleStartInstance}
          onFocusInstance={handleFocusInstance}
          onRenameInstance={handleRenameInstance}
          onStopInstance={requestStopInstance}
          createMenuOpen={createMenuOpen}
          onCreateMenuOpenChange={setCreateMenuOpen}
          onOpenHandover={() => openModal(MODAL.handover, focusedProjectId)}
          onOpenHandoffHistory={() => openModal(MODAL.history, focusedProjectId)}
          onOpenResources={() => openModal(MODAL.resources, focusedProjectId)}
          onOpenBroadcast={() => openModal(MODAL.broadcast, focusedProjectId)}
          terminalPrefs={terminalPrefs}
          onChangeShell={handleChangeShell}
          onOpenTerminalPreferences={() => openModal(MODAL.terminalPrefs)}
          onOpenThemePicker={appearance ? () => openModal(MODAL.theme) : null}
          onCheckForUpdates={
            autoUpdate.canUpdate ? () => void autoUpdate.checkForUpdate(true) : null
          }
        />
            </div>
          </div>
        <div className="relative flex min-h-0 min-w-0 flex-1">
          {allInstances.length === 0 ? (
            <div className="box-border flex min-h-0 min-w-0 flex-1 items-center justify-center bg-ui-bg px-4 text-center text-sm text-ui-muted">
              Create a project and open a terminal to get started
            </div>
          ) : focusedInstanceId == null || focusedInstanceId === '' ? (
            <div className="box-border flex min-h-0 min-w-0 flex-1 items-center justify-center bg-ui-bg px-4 text-center text-sm text-ui-muted">
              Select a terminal tab to continue
            </div>
          ) : null}
          {/* Keep every instance mounted (native + docker) so tab switches
              do not dispose xterm or close the PTY WebSocket. */}
          {allInstances.map((instance) => (
            <TerminalView
              key={instance.id}
              instanceId={instance.id}
              sandboxMode={instance.sandbox_mode}
              isActive={instance.id === focusedInstanceId}
              onConnectionChange={handlePtyConnectionChange}
              onTitleChange={handleTitleChange}
              onOutOfMemory={handleOutOfMemory}
            />
          ))}
        </div>
        </div>
      </div>
      <HandoverModal
        key={`${modalProjectId ?? 'none'}-${modalName === MODAL.handover ? 'open' : 'closed'}`}
        open={modalName === MODAL.handover}
        projectId={modalProjectId}
        instances={modalProject?.instances ?? []}
        ptyConnections={ptyConnections}
        instanceTools={instanceTools}
        defaultMethod={modalProject?.config.handoff_method}
        onClose={() => closeModal(MODAL.handover)}
        onExecute={handleExecuteHandover}
      />
      <HandoffHistoryPanel
        open={modalName === MODAL.history}
        projectId={modalProjectId}
        projectName={getProjectDisplayName(modalProject)}
        onClose={() => closeModal(MODAL.history)}
      />
      <ResourceDashboardPanel
        open={modalName === MODAL.resources}
        projectId={modalProjectId}
        onClose={() => closeModal(MODAL.resources)}
      />
      <BroadcastModal
        key={`broadcast-${modalProjectId ?? 'none'}-${modalName === MODAL.broadcast ? 'open' : 'closed'}`}
        open={modalName === MODAL.broadcast}
        projectId={modalProjectId}
        instances={modalProject?.instances ?? []}
        ptyConnections={ptyConnections}
        instanceTools={instanceTools}
        onClose={() => closeModal(MODAL.broadcast)}
      />
      {modalName === MODAL.projectSettings && modalProject ? (
        <ProjectSettings
          key={modalProject.id}
          isOpen
          onClose={() => closeModal(MODAL.projectSettings)}
          focusedProjectId={modalProject.id}
          initialConfig={modalProject.config}
          fallbackName={getProjectDisplayName(modalProject)}
          onSaveConfig={handleSaveProjectConfig}
        />
      ) : null}
      {modalName === MODAL.terminalPrefs && terminalPrefs ? (
        <TerminalPreferences
          prefs={terminalPrefs}
          onSave={saveTerminalPrefs}
          onClose={() => closeModal(MODAL.terminalPrefs)}
        />
      ) : null}
      {modalName === MODAL.theme && appearance ? (
        <ThemePicker
          appearance={appearance}
          onChange={saveAppearance}
          onClose={() => closeModal(MODAL.theme)}
        />
      ) : null}
      {autoUpdate.update ? (
        <UpdateBanner
          update={autoUpdate.update}
          status={autoUpdate.status}
          progress={autoUpdate.progress}
          errorText={autoUpdate.errorText}
          onInstall={() => void autoUpdate.installUpdate()}
          onLater={autoUpdate.postpone}
        />
      ) : null}
      {closeQuestion ? (
        <ConfirmDialog
          title={closeQuestion.title}
          message={closeQuestion.message}
          confirmLabel={closeQuestion.confirmLabel}
          onConfirm={confirmClose}
          onCancel={() => setPendingClose(null)}
        />
      ) : null}
      <ToastStack toasts={toasts} />
    </div>
  )
}
