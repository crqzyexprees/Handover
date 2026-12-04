# Status

Where Handover stands, so work can pick up later. Last updated 2026-12-04 (version 1.1.0).

## Left to do

### Needs you (on your PC)

1. **Guard kitty's shell integration in `~/.bashrc`.** Your `.bashrc` loads kitty's bash integration in every bash, not only inside kitty. Outside kitty (Handover, VS Code) it redraws the prompt on each resize in a way only kitty cleans up. Handover no longer triggers the pile-up, but the integration is still useless outside kitty and it still reacts to single resizes. Add `[ "$TERM" = xterm-kitty ] &&` to the start of both kitty `if` lines (about lines 39 and 45):

   ```bash
   if [ "$TERM" = xterm-kitty ] && test -n "$KITTY_INSTALLATION_DIR"; then
   ...
   if [ "$TERM" = xterm-kitty ] && [ -z "$KITTY_INSTALLATION_DIR" ] && [ -f "/usr/lib64/kitty/shell-integration/bash/kitty.bash" ]; then
   ```

2. **Look at the screens that only exist in the desktop app.** They were never seen running, because the browser version can't show them:
   - the native folder picker when adding a project;
   - the "current setting" hint after picking a folder that already has `.handover/config.yml`;
   - the title bar;
   - the "Handoff Method" label in the Handover window (it opens only when a project has two terminals).
   - Ctrl+click on a link in a terminal opening your browser (the browser version was tested; the desktop app's opener plugin wasn't clicked for real).

3. **Confirm today's two fixes in the installed app:**
   - a bash terminal keeps a single prompt while you drag the window or toggle the sidebar;
   - hiding or showing the sidebar, and maximizing, no longer freeze the window.

4. **Fix the hand-made launcher entry on your laptop.** `~/.local/share/applications/com.crqzyexprees.handover.desktop` (made by hand on Oct 4) says `StartupWMClass=com.crqzyexprees.handover`, but the window's app id is `handover-desktop`. Delete it and let the AppImage write its own entry, or change that line to `StartupWMClass=handover-desktop`.

5. **Check the taskbar logo on another laptop** after rebuilding (`npm run build:tauri`). The first launch may still show a generic icon while the desktop notices the new entry; the second should show the logo.

6. **Back up the updater signing key** somewhere off this laptop, such as a password manager. It is `~/.config/handover-release/updater.key` (made 2026-12-01; no password), with a copy in `~/Documents/projects/signingkeys/`. Every release is signed with it; if it's lost, installed copies stop accepting updates. Never commit it.

7. **When releasing, upload `latest.json` with the AppImage.** The build writes it to `handover_app/src-tauri/target/release/bundle/appimage/latest.json`. The release must be marked "latest" on GitHub, since that's the one the app reads.

8. **Install 1.1.0 by hand on other computers.** 1.0.10 and older have no updater; from 1.1.0 on, updates install from inside the app.

### Not fixed yet

9. **Black and gray bands in the terminal area (desktop app only).** A screenshot showed patches of the window that weren't redrawn. In WebKitGTK the terminal always filled its area correctly, so this looks like a WebKitGTK repaint problem, likely tied to fractional scaling (1.6) on KDE Wayland with the AMD GPU. Not reproduced. Next step: if it happens again, start the app with
   `WEBKIT_DISABLE_DMABUF_RENDERER=1 ~/Applications/Handover.AppImage`.
   If the bands go away, make the app set that variable itself on Linux.

### Known limits (by design, for now)

- A login refreshed inside a Docker terminal isn't saved back to your PC; the container's copy goes away when it closes.
- A hidden terminal takes the window's new size only when you switch to it.
- Windows isn't supported (the backend is Unix-only). macOS isn't tested.

## Done

### 2026-12-04

- **Toasts no longer cover a dialog's buttons.** They never take clicks now, so one can't block what's under it, and while a dialog is open they move to the top centre, above its backdrop. Before, saving Project Settings and opening it again within 5 s could leave "Project settings saved" over the Save button, and a click on Save hit the toast (reproduced in Firefox at 760 px wide; the same check passes now). `useDialogOpen()` in `useDialogKeys.js` tells the toast stack when a dialog is open.
- `npm audit fix`: cross-spawn 7.0.6 → 7.1.2 (Windows-only advisories in a dev dependency of eslint).

### 2026-12-03

- **Tabs and sidebar show which AI Tool each terminal is running**: Claude Code, Codex, Cursor or Gemini CLI, as an accent tag beside its name. A terminal running only a Model Server (Lemonade, Ollama's `ollama serve`, llama.cpp's `llama-server`, LM Studio or vLLM) gets a muted "⛁ Ollama" instead, since it isn't something you can hand off to. Read from processes, not the title: a native terminal's shell process tree, or a Docker terminal's container (`docker top`). It shows the outermost AI Tool, so Claude Code running Codex shows Claude Code. Both lists are one table in `ai_tools.rs`. The app asks every 3 s while its window is visible (`GET /api/instances/tools`), and the backend reuses a check for 2 s (the stats cache, now a generic `ttl_cache.rs`), so tags follow a switch from one tool to another within about 5 s.
- **Handover and Broadcast warn, without blocking, when a terminal they'll type into has no AI Tool**: "Terminal 2 isn't running an AI tool, so the prompt will be typed into its shell." A Summary handover checks both terminals, a Git one only the receiving terminal.
- **Alt+1…9 and Ctrl+Tab put focus in the terminal even when it's already the one shown.** After closing a dialog, focus goes back to the button that opened it, so these keys seemed to do nothing.
- Checked in Firefox with stand-ins named `claude`, `codex`, `llama-server` and (in a Docker terminal) `gemini`: 10 checks, tags appearing in 0.5–3 s and leaving when the program exits.
- **Terminals keep their number, and can have a name.** A terminal's number (its Instance Number) is fixed when it opens: closing Terminal 1 leaves Terminal 2 as Terminal 2, and the next one is Terminal 3. Double-click a tab or a sidebar row to name it (up to 40 characters; Enter or clicking away saves, Escape keeps the old name, an empty box goes back to "Terminal N"). The name replaces "Terminal N · Native · zsh" everywhere: tabs, sidebar, the Handover, Broadcast and Resources dialogs, the close question and out-of-memory messages, all built by one `instanceLabel()`. The backend keeps numbers and names (`PUT /api/instances/{id}/name`), so they survive reloads and app restarts while the terminal runs; it no longer sends "Terminal N" labels. Numbers missing from an older backend are filled in by the app.
- **The tab's tooltip shows the Terminal Title**, what the running program calls itself (a shell's `user@host:~/dir`), above its shortcuts.
- **A terminal coming on screen no longer takes focus from a text box or the + menu.** Double-clicking another terminal's row to rename it switched to it, and the terminal grabbed focus and closed the name box; pressing Ctrl+Shift+T just as a new terminal appeared could send Enter to the shell instead of the menu.
- Checked in Firefox: 17 checks of numbering, renaming from tab and sidebar, the 40-character limit, the title tooltip, the dialogs, and a reload.
- **Find in a terminal: Ctrl+Shift+F.** Each terminal has its own find bar, which stays open when you switch away and back. Typing jumps to the first match and highlights them all in the Theme's yellow; Enter and Shift+Enter go to the next and previous; **Aa** matches case; a count shows "3 of 12" (or "No results"); Escape closes it and clears the highlights. Uses xterm's search addon, which keeps its old count when only Match case changes, so the terminal clears its highlights first.
- **Links open on Ctrl+click.** Web addresses in terminal output, and the hidden links AI tools print (OSC 8), open in your browser on Ctrl+click; a plain click still selects text, and hovering one says "Ctrl+click to open". Only http and https open, so output can't make the app open a file. The desktop app opens them through Tauri's opener plugin, allowed http(s) URLs only. Before, plain addresses weren't links at all, and an OSC 8 link opened on a plain click after a browser `confirm()` prompt, which blocks the whole window.
- Checked in Firefox: 18 checks of the find bar and links, including a `file://` link that must not open.
- **Keyboard shortcuts** (all in one table, `keymap.js`, so they can be remapped later; each shows in its button's tooltip):
  - **Alt+1…8** jumps to that terminal, **Alt+9** to the last.
  - **Ctrl+Tab** moves to the next terminal in the project, looping round. **Ctrl+Shift+Tab** moves to the next project and lands on the terminal you last used there; a project with no terminals opens one in its Default Sandbox Mode, as a click does.
  - **Ctrl+Shift+T** opens the **+** menu with the Default Sandbox Mode picked, so Enter opens a terminal. **Ctrl+Shift+W** closes the current terminal, after asking. **Ctrl+Shift+B** hides or shows the sidebar.
  - While a dialog is open the shortcuts are off, and **Escape** cancels it (not while its Cancel is greyed out, as during a handover). Focus goes back to the terminal afterwards.
  - The terminal's own keys (copy, paste, zoom…) moved into the same table. Ctrl+Shift+0 (reset zoom) works now; on a US keyboard it never matched before, because Shift turns the key into ")".
- **Closing asks first.** The tab's × and Ctrl+Shift+W ask before closing a terminal, since that stops its shell and any AI tool in it. Closing a project asks too, unless it has no terminals. Cancel has focus, so a stray Enter keeps everything.
- Checked in Firefox against a test backend: 32 checks of the keys, the menu, the confirmations, Escape in every dialog and where focus lands, with no console errors.
- **Stats are measured once per 2 seconds per terminal** (`ttl_cache.rs`). The status line, hidden Docker terminals and the Resources dialog used to each start their own measurement; now a result is reused for 2 s, and requests that arrive while one is being measured wait for it. Nothing measures in the background, since the backend keeps running after the app closes.
- **Docker CPU % shows current use.** It asked Docker for a single sample, which has no earlier sample to compare with, so the figure was an average over the computer's uptime. Tested on a container using one full core: it read 0.4%, now 99%. A container that had just gone idle read 0.8%, now 0%.
- **Tighter security.**
  - The desktop app has a strict Content Security Policy: scripts only from the app, network only to the local backend. It was off before.
  - The unused shell plugin is gone.
  - The backend accepts its token in the URL only for terminal WebSockets; every other request must send it as a header.
  - `state.json` is readable only by you, because project settings can hold secrets.
  - The backend's idle exit uses the monotonic clock, so a system clock change can't trigger or block it.
  - CI also runs the desktop crate's tests.
  - Tested in the real desktop app: the policy blocks inline scripts and off-site images, while terminals, themes and the API work. Tauri applies no policy to the Vite dev server, so dev mode is unaffected.
- **Code tidy-up.**
  - The backend's API moved out of `main.rs` into `routes.rs`.
  - `App.jsx` uses hooks for toasts, theme and updates.
  - Only one dialog can be open at a time, and closing a project closes its dialogs.
- **Dialog polish.**
  - Project Settings and Terminal Preferences both end with Cancel and Save, sized like the other dialogs; the extra Close at the top is gone.
  - Terminal Preferences no longer jumps when "Use my shell config" is ticked: its note is always shown and only turns into a warning.
  - Checked by clicking through every dialog in Firefox.

### 2026-12-01

- **In-app updates for the AppImage.** Shortly after start, every 12 hours, and from **+** → **Check for updates…**, the app reads `latest.json` from the newest GitHub release. If that release is newer, a card offers **Install and restart** or **Later**. Installing downloads the new AppImage, checks its signature against the public key in `tauri.conf.json`, puts it in place of the running AppImage (same path, so launchers and symlinks keep working) and restarts. Uses Tauri's updater plugin. Only AppImages in a folder you can write to offer updates (`src-tauri/src/self_update.rs`). deb/rpm installs and dev builds don't, and neither does the browser version. Tested with a local release server: a tampered AppImage was refused, with a message, and the installed file stayed as it was; a correctly signed one replaced the file and the app restarted. Terminals keep running through the restart (the backend stays up).

### 2026-11-29 (later)

- **Themes.** **+** menu → **Theme…** picks one; it applies at once to the window and every open terminal and is saved in the app's settings (`/api/appearance`). Built in: Dark (default, the app's old grays), Black (kitty's colors, pitch black), OLED (black everywhere, sidebar too), Light, and Catppuccin, Dracula, Everforest, GitHub Dark, Gruvbox, Kanagawa, Monokai, Nord, One Dark, Rosé Pine, Solarized and Tokyo Night, from iTerm2-Color-Schemes. Any theme file for kitty, Ghostty, Alacritty, WezTerm, foot, Windows Terminal, iTerm2 or Xresources imports from a file or the clipboard. The whole UI now uses theme colors (`bg-ui-panel`, `text-ui-muted`…, defined in `index.css`) instead of hardcoded hex. The terminal was navy (`#0f1117`) before; it now matches the window.
- **The window draws at 120 fps on a 120 Hz screen (was 60).** WebKitGTK paces pages near 60 fps by default ("Prefer Page Rendering Updates near 60fps"); the desktop app turns that off when its window opens and reloads the page once, since WebKit reads it at load (`src-tauri/src/refresh_rate.rs`). Measured in the desktop app with a real shell echoing keys: 60 → 120 fps idle and while typing, worst frame 10–17 ms. It follows the screen: the same laptop switched to 60 Hz ran at 60 fps; faster screens get their full rate, uncapped (chosen: WebKit can only skip whole frames, so a 144 Hz screen could be held to 72, not 120). Older WebKitGTK (before 2.42) keeps 60 fps. `HANDOVER_LIMIT_60FPS=1` keeps the old pacing, e.g. to save battery.
- **The AppImage registers its logo with the desktop** (`src-tauri/src/desktop_entry.rs`). On first run it writes a launcher entry and icons to `~/.local/share` pointing at the AppImage, and updates them if the AppImage moves. Before, only computers with a hand-made entry showed the logo, because the window's app id `handover-desktop` matched nothing. The deb/rpm entry had the wrong icon name too.

### 2026-11-29

- **Prompts no longer pile up when resizing.** The shell is told a terminal's size once it holds for 100 ms, not on every frame of a window drag or the sidebar's animation. In an xterm.js replay, bash with kitty's integration went from 11 stacked lines to 1, and zsh from 3 to 1. A terminal whose box measures zero (minimized window) is no longer shrunk to 2×1.
- **No more freeze when hiding the sidebar or maximizing.** Terminals re-wrap once, 60 ms after their size settles, and hidden terminals only when shown. In WebKitGTK with four 5,000-line terminals, the worst frame went from 0.5–0.6 s to 31–57 ms.

### 2026-11-28

- **zsh alongside bash**, chosen in Terminal Preferences (the **+** menu or its own window). New terminals default to your login shell. Each terminal keeps its shell for life, and the shell shows in tab and sidebar labels.
- **Default Shell Setup** for terminals without your own config: a ready zsh (autosuggestions, syntax highlighting, fzf, zoxide, Starship) and bash. "Use my shell config" copies your rc files into Docker read-only, and is off by default.
- **Docker terminals get only the AI tools' logins and skills** (Claude, Codex, Cursor), not whole tool folders: 12 MB instead of 2.3 GB, opening in 0.6–1.3 s instead of about 5 s. Your conversations from other projects stay on your PC.
- **Backends no longer wipe each other's terminals.** Containers and temp folders record which backend owns them, and startup cleanup removes only orphans.
- **Sandbox image downloads pinned** (NodeSource key fingerprint, Starship and atuin versions with checksums).
- **Removed** the unused `/api/config` endpoint and everything Windows-only.
- **Released 1.0.9** on GitHub.
- **Fixes found by looking at the new screens:** Shell choice above "Open as" in the **+** menu; a broken settings file's message at the top of Project Settings, naming the right line; toasts above the status corner; "1 program stopped (out of memory)" instead of a permanent "out of memory"; "Handoff Method" wording.

### 2026-11-26

- Clear messages for a broken `.handover/config.yml`, with live checks in CI.
- Sandbox Mode and Memory Limit made unambiguous in the UI.
- Dependency advisories fixed.

### 2026-11-10

- **Security:** a per-launch token on every request and WebSocket, and CORS limited to the app's own origins.
- **Shells survive** reconnects and app restarts.
- **Architecture review, all six items:** one owner for Projects and Instances; the backend decides a new terminal's settings; one frontend project store; one shape for handoff results; native/Docker differences behind the sandbox seam; the "reuse or start a backend" decision made pure and tested.
- API keys reach containers through a private mounted file, not `docker inspect`-visible environment variables.
- CI (backend, frontend, desktop shell, live native checks), readable small icons, a complete macOS icon set, and an end-to-end test suite.
