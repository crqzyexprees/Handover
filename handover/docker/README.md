# Docker sandbox base image

Builds `handover-base:latest`, used by Rust sandboxes when starting Docker terminals.

Pre-installed CLIs (on `PATH` inside every sandbox):

- `claude` — Claude Code (native installer under `/opt/claude`, also linked at `~/.local/bin/claude`)
- `codex` — OpenAI Codex CLI (`@openai/codex`)
- `cursor-agent` / `agent` — Cursor CLI

Shells: `bash` and `zsh`, picked per terminal from **Terminal Preferences**
(the **+** menu). zsh comes with completion, `zsh-autosuggestions`,
`zsh-syntax-highlighting`, `fzf` key bindings (Ctrl-R / Ctrl-T / Alt-C),
`zoxide` (`z`) and the Starship prompt, set up by [`zshrc`](zshrc). Turn on
"Use my shell config" to get your own setup instead: `~/.zshrc`,
`~/.zprofile`, `~/.zshenv`, `~/.zlogin`, `~/.p10k.zsh`, `~/.oh-my-zsh`,
`~/.zsh`, `~/.zinit`, `~/.antidote`, `~/.config/zsh` for zsh, or `~/.bashrc`,
`~/.bash_profile`, `~/.bash_aliases`, `~/.profile`, `~/.bash_it`,
`~/.oh-my-bash` for bash, plus `~/.config/starship.toml`, are copied
read-only into the container. It is off by default, because anything in those
files (an exported API key, say) becomes readable inside the sandbox. A tool
your setup starts must be in the image to work there; others print "command
not found" and the shell carries on.

**Secrets:** API keys and auth files are **not** baked into the image and must
never be committed. At container start Handover may forward host env vars
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) and copy host config dirs into the
ephemeral sandbox only.

Host auth/config is copied in at container start (`~/.claude`, `~/.codex`,
`~/.cursor`, `~/.config/cursor`, etc.). Absolute symlinks inside those dirs
(e.g. Codex `packages/app-server-daemon/current`) are rewritten to the sandbox
`$HOME` so tools keep working. **CLI binaries are not shared from the host** —
rebuild this image whenever you want newer Claude / Codex / Cursor versions in
Docker.

```bash
./handover/docker/build-base.sh
```

To force a fresh pull of Claude / Codex / Cursor (skip Docker layer cache):

```bash
./handover/docker/build-base.sh --no-cache
```

Or from `handover_app`:

```bash
npm run build:docker-base
```

Then open a **new** Docker terminal in Handover (existing containers keep the
old image until stopped/recreated).
