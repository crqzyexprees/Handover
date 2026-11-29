#!/usr/bin/env bash
# Live end-to-end checks against a real backend (native shells and Docker).
# Needs: Docker running, the handover-base:latest image and python3; the
# `websockets` package is put in e2e/.venv on first run.
# Usage: handover_rust/e2e/run.sh [--native-only]
#   --native-only  skip every Docker check (no Docker or image needed; CI)
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
modes="native docker"
if [ "${1:-}" = "--native-only" ]; then
  export HANDOVER_E2E_NATIVE_ONLY=1
  modes="native"
fi
cd "$here/.."
py=python3
if ! "$py" -c "import websockets" 2>/dev/null; then
  [ -x "$here/.venv/bin/python" ] || python3 -m venv "$here/.venv" || exit 1
  py="$here/.venv/bin/python"
  "$py" -c "import websockets" 2>/dev/null || "$py" -m pip install -q websockets || exit 1
fi
cargo build -q || exit 1
bin="$PWD/target/debug/handover-backend"
work="$(mktemp -d)"
export HANDOVER_TOKEN="e2e-$RANDOM$RANDOM"
port=18765
# A home of its own: native shells and "use my shell config" read these
# instead of your real dotfiles.
mkdir -p "$work/home"
printf 'export HANDOVER_OWN_CONFIG=zshrc\n' >"$work/home/.zshrc"
# Skip the system-wide compinit, which can stop to ask about "insecure
# directories" on shared machines such as CI runners.
printf 'skip_global_compinit=1\n' >"$work/home/.zshenv"
printf 'export HANDOVER_OWN_CONFIG=bashrc\n' >"$work/home/.bashrc"
printf '[ -f ~/.bashrc ] && . ~/.bashrc\n' >"$work/home/.bash_profile"
# atuin: its settings belong to the Shell Config, its history never does.
mkdir -p "$work/home/.config/atuin" "$work/home/.local/share/atuin"
printf '# e2e\n' >"$work/home/.config/atuin/config.toml"
printf 'secret history\n' >"$work/home/.local/share/atuin/history.db"
# AI CLIs: Docker terminals get their logins and skills, never history.
mkdir -p "$work/home/.claude/skills/demo" "$work/home/.claude/projects" "$work/home/.codex/skills" "$work/home/.codex/sessions"
printf '{}\n' >"$work/home/.claude/.credentials.json"
printf '# demo\n' >"$work/home/.claude/skills/demo/SKILL.md"
printf 'old transcript\n' >"$work/home/.claude/projects/t.jsonl"
printf '{}\n' >"$work/home/.codex/auth.json"
printf 'old session\n' >"$work/home/.codex/sessions/s.jsonl"
printf '{"userID":"e2e","projects":{"/secret":{}}}\n' >"$work/home/.claude.json"
HOME="$work/home" HANDOVER_STATE_PATH="$work/state.json" "$bin" --host 127.0.0.1 --port "$port" \
  >"$work/backend.log" 2>&1 &
backend=$!
trap 'kill $backend 2>/dev/null; wait $backend 2>/dev/null; rm -rf "$work"' EXIT
for _ in $(seq 1 50); do curl -sf "http://127.0.0.1:$port/" >/dev/null && break; sleep 0.1; done

failed=0
"$py" "$here/e2e_basic.py" "$port" "$work" || failed=1
for mode in $modes; do
  "$py" "$here/smoke_persist.py" "$port" "$work" "$mode" || failed=1
done
"$py" "$here/lifecycle.py" "$bin" "$work" || failed=1
[ "$failed" = 0 ] && echo "e2e: all passed" || echo "e2e: FAILURES (backend log: $work/backend.log)"
exit "$failed"
