# Status

Where Handover stands, so work can pick up later. Last updated 2026-11-29 (version 1.0.9).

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

3. **Confirm today's two fixes in the installed app:**
   - a bash terminal keeps a single prompt while you drag the window or toggle the sidebar;
   - hiding or showing the sidebar, and maximizing, no longer freeze the window.

### Not fixed yet

4. **Black and gray bands in the terminal area (desktop app only).** A screenshot showed patches of the window that weren't redrawn. In WebKitGTK the terminal always filled its area correctly, so this looks like a WebKitGTK repaint problem, likely tied to fractional scaling (1.6) on KDE Wayland with the AMD GPU. Not reproduced. Next step: if it happens again, start the app with
   `WEBKIT_DISABLE_DMABUF_RENDERER=1 ~/Applications/Handover.AppImage`.
   If the bands go away, make the app set that variable itself on Linux.

### Small, optional

5. The Terminal Preferences window jumps up a little when the "Use my shell config" warning appears.
6. Project Settings has only a Close button, while Terminal Preferences has Close and Cancel.

### Known limits (by design, for now)

- A login refreshed inside a Docker terminal isn't saved back to your PC; the container's copy goes away when it closes.
- A hidden terminal takes the window's new size only when you switch to it.
- Windows isn't supported (the backend is Unix-only). macOS isn't tested.

## Done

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
