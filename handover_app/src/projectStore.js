/**
 * The UI's copy of Projects and their Instances, plus which one is focused.
 *
 * Projects arrive from the backend as one shape (`ProjectView`): the
 * Project's fields, its effective `config`, and its open `instances`, each
 * an `Instance` with an `id` and `project_id`. The store trusts that shape;
 * the backend owns defaults and validation.
 *
 * `projectReducer` is pure, so every transition is testable without React.
 */

export const initialProjectState = {
  projects: [],
  focusedProjectId: null,
  focusedInstanceId: null,
  /** Project id → the Instance last focused there, for switching back. */
  lastInstanceIds: {},
}

export const projectActions = {
  /** Full list from GET /api/projects; the server is the truth. */
  loaded: (projects) => ({ type: 'loaded', projects }),
  /** A Project created (or re-opened) by POST /api/projects. */
  projectAdded: (project) => ({ type: 'projectAdded', project }),
  /** Focus a Project and the Instance last used there (else its first). */
  projectFocused: (projectId) => ({ type: 'projectFocused', projectId }),
  /**
   * A new Instance from POST /api/instances/start. It takes focus only if
   * its Project is still the focused one (the user may have moved on while
   * a container was starting; the backend's focus moved with them).
   */
  instanceOpened: (instance) => ({ type: 'instanceOpened', instance }),
  /** Focus an Instance (and the Project it belongs to). */
  instanceFocused: (instanceId) => ({ type: 'instanceFocused', instanceId }),
  /** An Instance closed; focus moves to its neighbour. */
  instanceClosed: (instanceId) => ({ type: 'instanceClosed', instanceId }),
  /** A Project unloaded; focus clears if it was focused. */
  projectClosed: (projectId) => ({ type: 'projectClosed', projectId }),
  /** An Instance renamed by PUT /api/instances/{id}/name (the backend's copy). */
  instanceRenamed: (instance) => ({ type: 'instanceRenamed', instance }),
  /** Config returned by PUT /api/projects/{id}/config. */
  configSaved: (projectId, config) => ({ type: 'configSaved', projectId, config }),
}

export function findProject(state, projectId) {
  return state.projects.find((p) => p.id === projectId) ?? null
}

function projectOfInstance(projects, instanceId) {
  return projects.find((p) => p.instances.some((i) => i.id === instanceId)) ?? null
}

function firstInstanceId(project) {
  return project?.instances[0]?.id ?? null
}

/** The Instance last focused in `project` if still open, else its first. */
function lastUsedInstanceId(state, project) {
  const last = state.lastInstanceIds?.[project.id]
  return project.instances.some((i) => i.id === last) ? last : firstInstanceId(project)
}

/** Focuses an Instance of `projectId` and remembers it as that Project's last used. */
function focusInstance(state, projectId, instanceId) {
  return {
    ...state,
    focusedProjectId: projectId,
    focusedInstanceId: instanceId,
    lastInstanceIds:
      instanceId == null
        ? state.lastInstanceIds
        : { ...state.lastInstanceIds, [projectId]: instanceId },
  }
}

/** Keeps focus pointing at things that still exist. */
function withValidFocus(state) {
  const project = findProject(state, state.focusedProjectId)
  if (!project) {
    return { ...state, focusedProjectId: null, focusedInstanceId: null }
  }
  const instanceStillOpen = project.instances.some(
    (i) => i.id === state.focusedInstanceId,
  )
  return instanceStillOpen ? state : focusInstance(state, project.id, firstInstanceId(project))
}

/**
 * Fills in Instance Numbers an older backend (which outlives app updates)
 * didn't send: each missing one takes one more than the highest so far.
 */
function withNumbers(instances) {
  let highest = Math.max(0, ...instances.map((i) => i.number ?? 0))
  if (instances.every((i) => i.number)) return instances
  return instances.map((i) => (i.number ? i : { ...i, number: ++highest }))
}

function withInstanceNumbers(project) {
  const instances = withNumbers(project.instances)
  return instances === project.instances ? project : { ...project, instances }
}

function updateProject(state, projectId, update) {
  return {
    ...state,
    projects: state.projects.map((p) => (p.id === projectId ? update(p) : p)),
  }
}

export function projectReducer(state, action) {
  switch (action.type) {
    case 'loaded':
      return withValidFocus({ ...state, projects: action.projects.map(withInstanceNumbers) })

    case 'projectAdded': {
      const exists = state.projects.some((p) => p.id === action.project.id)
      return {
        ...state,
        projects: exists
          ? state.projects.map((p) =>
              p.id === action.project.id ? withInstanceNumbers(action.project) : p,
            )
          : [...state.projects, withInstanceNumbers(action.project)],
      }
    }

    case 'projectFocused': {
      const project = findProject(state, action.projectId)
      if (!project) return state
      return focusInstance(state, project.id, lastUsedInstanceId(state, project))
    }

    case 'instanceOpened': {
      const { instance } = action
      if (!findProject(state, instance.project_id)) return state
      const next = updateProject(state, instance.project_id, (p) =>
        p.instances.some((i) => i.id === instance.id)
          ? p
          : { ...p, instances: withNumbers([...p.instances, instance]) },
      )
      return state.focusedProjectId === instance.project_id
        ? focusInstance(next, instance.project_id, instance.id)
        : next
    }

    case 'instanceFocused': {
      const project = projectOfInstance(state.projects, action.instanceId)
      if (!project) return state
      return focusInstance(state, project.id, action.instanceId)
    }

    case 'instanceClosed': {
      const project = projectOfInstance(state.projects, action.instanceId)
      if (!project) return state
      const index = project.instances.findIndex((i) => i.id === action.instanceId)
      const remaining = project.instances.filter((i) => i.id !== action.instanceId)
      const next = updateProject(state, project.id, (p) => ({ ...p, instances: remaining }))
      if (state.focusedInstanceId !== action.instanceId) return next
      const neighbour = remaining[index] ?? remaining[index - 1] ?? null
      return focusInstance(next, project.id, neighbour?.id ?? null)
    }

    case 'instanceRenamed': {
      const { instance } = action
      return updateProject(state, instance.project_id, (p) => ({
        ...p,
        instances: p.instances.map((i) =>
          i.id === instance.id ? { ...i, name: instance.name ?? null } : i,
        ),
      }))
    }

    case 'projectClosed':
      return withValidFocus({
        ...state,
        projects: state.projects.filter((p) => p.id !== action.projectId),
      })

    case 'configSaved':
      return updateProject(state, action.projectId, (p) => ({
        ...p,
        name: action.config.project_name || p.name,
        config: action.config,
      }))

    default:
      return state
  }
}

/** Every open Instance across all Projects, in sidebar order. */
export function allInstances(state) {
  return state.projects.flatMap((p) => p.instances)
}

/** The Project after the focused one in sidebar order, wrapping around. */
export function nextProject(state) {
  const { projects, focusedProjectId } = state
  if (projects.length === 0) return null
  const at = projects.findIndex((p) => p.id === focusedProjectId)
  return projects[(at + 1) % projects.length]
}

/** The focused Project's Instance after the focused one, wrapping around. */
export function nextInstanceId(state) {
  const instances = findProject(state, state.focusedProjectId)?.instances ?? []
  if (instances.length === 0) return null
  const at = instances.findIndex((i) => i.id === state.focusedInstanceId)
  return instances[(at + 1) % instances.length].id
}

/** The focused Project's Nth Instance (1-based; Infinity = the last), if open. */
export function instanceIdAt(state, position) {
  const instances = findProject(state, state.focusedProjectId)?.instances ?? []
  if (instances.length === 0) return null
  const index = position === Infinity ? instances.length - 1 : position - 1
  return instances[index]?.id ?? null
}
