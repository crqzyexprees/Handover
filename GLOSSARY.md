# Handover

Handover runs several AI coding CLIs side by side on one project and passes the work from one to another.

## Language

**Project**:
A folder on the user's machine that Handover manages, with its own settings and terminals.
_Avoid_: Workspace, repo

**Instance**:
One terminal belonging to a Project, running in a single Sandbox Mode for its whole life.
_Avoid_: Tab, container, shell

**Terminal Session**:
The live connection between an Instance and the window showing it: what the user types goes in, and what the terminal prints comes out.
_Avoid_: Bridge, socket, PTY bridge

**Sandbox Mode**:
Where an Instance runs: `native` on the user's machine, or `docker` in an isolated container.
_Avoid_: Runtime, environment, normal mode

**Default Sandbox Mode**:
The Sandbox Mode a Project's new Instances start in. A Project itself runs nowhere; changing its default never moves Instances that are already open.
_Avoid_: The Project's Sandbox Mode

**Memory Limit**:
The most memory a `docker` Instance may use, set per Project and fixed when the Instance opens. `native` Instances have no Memory Limit.
_Avoid_: RAM limit, mem limit

**Project Settings**:
A Project's name, Default Sandbox Mode, Memory Limit, Handoff Method, Handoff Template and environment variables, kept in the project folder so everyone working on the Project shares them.
_Avoid_: Project config, preferences

**Shell**:
The program an Instance's terminal runs: `bash` or `zsh`. Chosen from Terminal Preferences when the Instance opens and fixed for its life, like its Sandbox Mode.
_Avoid_: terminal type, console

**Terminal Preferences**:
One user's own choices for new Instances, for every Project: their Shell, and whether `docker` Instances get their Shell Config. Kept in the app, never in Project Settings, because they are personal, not the team's.
_Avoid_: app settings, global config

**Shell Config**:
A user's own setup for a Shell: rc and profile files, plugin folders such as Oh My Zsh, and the Starship prompt config. `native` Instances always use it; a `docker` Instance gets a read-only copy only when Terminal Preferences say so, and otherwise starts from the sandbox image's default setup.
_Avoid_: dotfiles, shell profile

**Handoff**:
Passing a Project's in-progress work from one Instance's AI to another's, so the second can continue where the first stopped.
_Avoid_: Handover (that is the product name), transfer

**Handoff Method**:
How a Handoff carries the work: `summary` (the source AI writes a handoff file) or `git` (the work is committed).

**Handoff Template**:
A preset that tailors the summary a source AI is asked to write to a kind of project (`generic`, `nextjs`, `rust-cli`).

**Broadcast**:
Sending one prompt to every Instance of a Project at once.

**Governor**:
The watchdog that, when the machine runs low on memory, pauses the `docker` Instances of the Projects the user isn't looking at, least recently used first.
