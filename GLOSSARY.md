# Handover

Handover runs several AI coding CLIs side by side on one project and passes the work from one to another.

## Language

**Project**:
A folder on the user's machine that Handover manages, with its own settings and terminals.
_Avoid_: Workspace, repo

**Instance**:
One terminal belonging to a Project, running in a single Sandbox Mode for its whole life.
_Avoid_: Tab, container, shell

**Instance Number**:
The number an Instance gets when it opens, counted within its Project and kept until it closes: closing Terminal 1 leaves Terminal 2 as Terminal 2. A new Instance takes one more than the highest number still open.
_Avoid_: index, position, tab number

**Instance Name**:
An optional name the user gives an Instance, shown wherever the Instance appears in place of "Terminal" and its Instance Number. It lasts as long as the Instance; two Instances may share one.
_Avoid_: tab name, terminal name, title

**Terminal Title**:
What the program running in an Instance currently calls itself, such as a shell's `user@host:~/dir`. Set by that program, never by the user, and never saved.
_Avoid_: OSC title, window title

**AI Tool**:
An AI coding CLI running in an Instance, such as Claude Code, Codex, Cursor or Gemini CLI: the program a Handoff's prompts are typed into. An Instance shows the outermost one running in it, or none.
_Avoid_: agent, CLI, model, assistant

**Model Server**:
A local program serving AI models to AI Tools, such as Lemonade or Ollama. Nobody types prompts into it, so an Instance running only a Model Server has no AI Tool.
_Avoid_: AI Tool, LLM, backend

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
The program an Instance's terminal runs: `bash` or `zsh`. Chosen from Terminal Preferences when the Instance opens and fixed for its life, like its Sandbox Mode, so a shell restarted in the same Instance is the same Shell. A Project never chooses it.
_Avoid_: terminal type, console

**Terminal Preferences**:
One user's own choices for new Instances, for every Project: their Shell, and whether `docker` Instances get their Shell Config. Kept in the app, never in Project Settings, because they are personal, not the team's. Until the user picks a Shell, it is their login shell (bash if that is neither); picking one, from anywhere, saves it.
_Avoid_: app settings, global config

**Shell Config**:
A user's own setup for a Shell: rc and profile files, plugin folders such as Oh My Zsh, and tool settings such as the Starship prompt's. Never their command history. `native` Instances use it whenever the user has one; a `docker` Instance gets a copy, taken as it opens, only when Terminal Preferences say so, and otherwise starts from the Default Shell Setup. One switch covers both Shells.
_Avoid_: dotfiles, shell profile

**Theme**:
The colors of every terminal and of the window around them (sidebar, tabs, dialogs), all from one terminal color scheme: background, foreground, cursor, selection and the 16 ANSI colors. Handover ships some (Dark, the default; Black; OLED, black everywhere; Light; and popular open-source ones such as Dracula and Nord); others are imported from another terminal's theme file. Changing it recolors open terminals at once.
_Avoid_: color scheme, skin, dark mode

**Appearance**:
One user's chosen Theme and the Themes they imported. Kept in the app like Terminal Preferences, never in Project Settings.
_Avoid_: theme settings, UI preferences

**Default Shell Setup**:
Handover's own ready-to-use setup for a Shell: completion, history search, directory jumping and a prompt, plus suggestions and highlighting for zsh. Every `docker` Instance without a Shell Config starts from it; a `native` zsh Instance uses it only when the user has no zsh setup at all, and says so. Never written into the user's home.
_Avoid_: default dotfiles, starter config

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
