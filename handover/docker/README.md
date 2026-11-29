# Docker sandbox base image

Builds `handover-base:latest`, used by Rust sandboxes when starting Docker terminals.

Pre-installed CLIs (on `PATH` inside every sandbox):

- `claude` — Claude Code (native installer under `/opt/claude`, also linked at `~/.local/bin/claude`)
- `codex` — OpenAI Codex CLI (`@openai/codex`)
- `cursor-agent` / `agent` — Cursor CLI

Shells: `bash` and `zsh`, picked from **Terminal Preferences** (the **+**
menu); until you pick, new terminals use your login shell. Without your own
config, Docker terminals start from Handover's Default Shell Setup:
completion, `fzf` key bindings (Ctrl-R / Ctrl-T / Alt-C), `zoxide` (`z`) and
the Starship prompt, plus `zsh-autosuggestions` and `zsh-syntax-highlighting`
for zsh ([`zshrc`](zshrc), [`bashrc`](bashrc)). Native zsh uses the same
setup when you have no zsh setup of your own, from Handover's data folder,
never your home (history still goes to `~/.zsh_history`).

Turn on "Use my shell config" to get your own setup instead, copied
read-only into each new container as it opens: `~/.zshrc`, `~/.zprofile`,
`~/.zshenv`, `~/.zlogin`, `~/.p10k.zsh`, `~/.oh-my-zsh`, `~/.zsh`,
`~/.zinit`, `~/.antidote`, `~/.config/zsh` for zsh, or `~/.bashrc`,
`~/.bash_profile`, `~/.bash_aliases`, `~/.profile`, `~/.bash_it`,
`~/.oh-my-bash` for bash, plus `~/.config/starship.toml` and atuin's settings
(`~/.config/atuin`, never its history). It is off by default, because
anything in those files (an exported API key, say) becomes readable inside
the sandbox. The image also has `atuin` for setups that start it; any other
tool your setup starts prints "command not found" and the shell carries on.

**Secrets:** API keys and auth files are **not** baked into the image and must
never be committed. At container start Handover may forward host env vars
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) and copy the CLIs' logins into the
ephemeral sandbox only.

Each Docker terminal gets the AI CLIs' **logins and skills, nothing else**,
copied in as it starts:

| CLI | Login | Skills |
|-----|-------|--------|
| Claude Code | `~/.claude/.credentials.json`, and only the account fields of `~/.claude.json` | `~/.claude/skills` |
| Codex | `~/.codex/auth.json` | `~/.codex/skills` |
| Cursor | `~/.config/cursor/auth.json`, and only the account field of `~/.cursor/cli-config.json` | `~/.cursor/skills`, `~/.cursor/skills-cursor` |

History, sessions, transcripts, memories, caches, logs and plugins stay on
your computer, so an AI in one project's sandbox can't read your other
projects' conversations. Whatever a CLI writes inside the sandbox stays there
and is gone with the container, including a refreshed login. **CLI binaries
are not shared from the host** — rebuild this image whenever you want newer
Claude / Codex / Cursor versions in Docker.

Everything else the image downloads is pinned (see the `ARG` lines in
[`Dockerfile.base`](Dockerfile.base)): Starship and atuin to exact releases
with SHA-256 checksums, and Node.js to NodeSource's apt repository with a
fixed signing-key fingerprint. A rebuild fails rather than install something
else. To update one, change its version and checksums together.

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
