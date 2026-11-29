"""Backend end-to-end checks (native + docker). Usage: e2e_basic.py PORT ROOT_DIR; needs HANDOVER_TOKEN."""
import asyncio, json, os, re, subprocess, sys, time, urllib.parse, urllib.request
import websockets

PORT = int(sys.argv[1]); ROOT = sys.argv[2]
TOKEN = os.environ["HANDOVER_TOKEN"]
BASE = f"http://127.0.0.1:{PORT}"
CP = "__handover_control__:"

def http(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Content-Type": "application/json", "X-Handover-Token": TOKEN})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw or b"{}")
        except ValueError: return e.code, {"raw": raw.decode(errors="replace")}

def ws_url(iid): return f"ws://127.0.0.1:{PORT}/ws/pty/{iid}?token={TOKEN}"

async def read_until(ws, needle, timeout=8):
    buf, end = "", time.time() + timeout
    while time.time() < end:
        try: m = await asyncio.wait_for(ws.recv(), timeout=max(0.1, end - time.time()))
        except (asyncio.TimeoutError, websockets.ConnectionClosed): break
        if not m.startswith(CP): buf += m
        if needle in buf: return buf
    return buf

def alive(pid):
    try: os.kill(pid, 0); return True
    except ProcessLookupError: return False

def prefs(shell, own=False):
    return http("PUT", "/api/terminal-preferences", {"shell": shell, "docker_shell_config": own})

# Prints which shell runs and which config it loaded, e.g. "SH=zsh CFG=zshrc".
WHO = 'echo "SH=${ZSH_VERSION:+zsh}${BASH_VERSION:+bash} CFG=${HANDOVER_OWN_CONFIG:-none} DEF=$(grep -qs "Default Shell Setup for zsh" ~/.zshrc && echo 1 || echo 0) E""ND"\r'

async def who(iid, timeout=10):
    async with websockets.connect(ws_url(iid)) as ws:
        await ws.send(WHO)
        out = await read_until(ws, "END", timeout)
    m = re.search(r"SH=(\w*) CFG=(\w+) DEF=(\d*) END", out)
    if not m: print("  shell printed:", repr(out[-600:]), file=sys.stderr)
    return m.groups() if m else (None, None, None)

async def native_default_zsh(r, p):
    """A native zsh user with no zsh setup gets the Default Shell Setup."""
    home = os.path.join(ROOT, "home")
    aside = [f for f in (".zshrc", ".zshenv") if os.path.exists(os.path.join(home, f))]
    for f in aside: os.rename(os.path.join(home, f), os.path.join(ROOT, "aside" + f))
    try:
        prefs("zsh")
        _, inst = http("POST", "/api/instances/start", {"project_id": p["id"]})
        async with websockets.connect(ws_url(inst["id"])) as ws:
            await ws.send('echo "Z=${ZSH_VERSION:+zsh}${+functions[_zsh_autosuggest_start]}" ZD_E""ND\r')
            out = await read_until(ws, "ZD_END", 15)
        r["native zsh without a setup gets the default setup"] = (
            "Using Handover's default zsh setup" in out and re.search(r"Z=zsh\d ZD_END", out) is not None)
        setup_files = [f for f in os.listdir(home)
                       if f in (".zshenv", ".zprofile", ".zshrc", ".zlogin") or f.startswith(".zcompdump")]
        r["the default setup writes no setup files into the home"] = setup_files == []
        http("DELETE", f"/api/instances/{inst['id']}")
    finally:
        for f in aside: os.rename(os.path.join(ROOT, "aside" + f), os.path.join(home, f))

async def native_shells(r):
    d = os.path.join(ROOT, "shellproj"); os.makedirs(d, exist_ok=True)
    _, p = http("POST", "/api/projects", {"path": d, "sandbox_mode": "native"})
    _, pr = http("GET", "/api/terminal-preferences")
    r["own shell config is off by default"] = pr.get("docker_shell_config") is False
    for shell in ("bash", "zsh"):
        prefs(shell)
        st, inst = http("POST", "/api/instances/start", {"project_id": p["id"]})
        if shell not in pr["native_shells"]:
            r[f"native {shell} missing gives a plain error"] = st == 503 and "isn't installed" in inst.get("detail", "")
            continue
        sh, cfg, _ = await who(inst["id"])
        r[f"native {shell} runs with the user's config"] = inst.get("shell") == shell and sh == shell and cfg == shell + "rc"
        http("DELETE", f"/api/instances/{inst['id']}")
        if shell == "zsh":
            await native_default_zsh(r, p)
    http("POST", f"/api/projects/{p['id']}/unload")
    prefs("bash")

async def docker_shells(r):
    d = os.path.join(ROOT, "dshellproj"); os.makedirs(d, exist_ok=True)
    _, p = http("POST", "/api/projects", {"path": d, "sandbox_mode": "docker"})
    cases = [("zsh", False, ("zsh", "none", "1")), ("zsh", True, ("zsh", "zshrc", "0")),
             ("bash", False, ("bash", "none", "1")), ("bash", True, ("bash", "bashrc", "1"))]
    for shell, own, want in cases:
        prefs(shell, own)
        st, inst = http("POST", "/api/instances/start", {"project_id": p["id"]})
        got = await who(inst["id"], 20) if st == 200 else None
        label = "own config" if own else "default setup"
        r[f"docker {shell} with {label}"] = got == want
        if own:
            async with websockets.connect(ws_url(inst["id"])) as ws:
                await ws.send('echo "A=$(ls ~/.config/atuin) H=$(ls ~/.local/share/atuin 2>/dev/null)" AT_E""ND\r')
                out = await read_until(ws, "AT_END", 10)
            r[f"docker {shell} gets atuin settings, never its history"] = "A=config.toml H= AT_END" in out
        if shell == "bash" and not own:
            async with websockets.connect(ws_url(inst["id"])) as ws:
                await ws.send('echo "B=$(type -t __fzf_history__)-$STARSHIP_SHELL-$(type -t __zoxide_z)" BA_E""ND\r')
                out = await read_until(ws, "BA_END", 10)
            r["docker bash default has fzf, starship, zoxide"] = "B=function-bash-function BA_END" in out
        if shell == "zsh" and not own:
            async with websockets.connect(ws_url(inst["id"])) as ws:
                await ws.send('echo "T=$(command -v fzf starship | wc -l)$(print -l $plugins >/dev/null; echo ${+functions[_zsh_autosuggest_start]}${+ZSH_HIGHLIGHT_VERSION})" TOOLS_E""ND\r')
                out = await read_until(ws, "TOOLS_END", 10)
            r["docker zsh has fzf, starship, autosuggestions, highlighting"] = "T=211" in out
        http("DELETE", f"/api/instances/{inst['id']}")
    http("POST", f"/api/projects/{p['id']}/unload")
    prefs("bash")

async def native(r):
    prefs("bash")
    d = os.path.join(ROOT, "proj"); os.makedirs(d, exist_ok=True)
    subprocess.run(["git", "init", "-q", d], check=True)
    _, p = http("POST", "/api/projects", {"path": d, "sandbox_mode": "native"}); pid_ = p["id"]
    http("PUT", f"/api/projects/{pid_}/config", {"sandbox_mode": "native", "handoff_method": "summary"})
    cfg_path = os.path.join(d, ".handover/config.yml")
    text = open(cfg_path).read()
    open(cfg_path, "w").write(text.replace("handoff_method: summary", "handoff_method: git"))
    _, c = http("GET", f"/api/projects/{pid_}/config")
    r["config file edit wins"] = c.get("handoff_method") == "git"
    st, _ = http("GET", f"/api/projects/{pid_}/git-diff?from=--output=/tmp/pwned_handover&to=HEAD")
    r["git-diff rejects --output"] = st == 400 and not os.path.exists("/tmp/pwned_handover")
    # Settings come from the project's config (config.yml edits included).
    text = open(cfg_path).read()
    open(cfg_path, "w").write(text.replace("custom_env_vars: {}", "custom_env_vars:\n  HANDOVER_SMOKE: env_ok_42"))
    _, inst = http("POST", "/api/instances/start", {"project_id": pid_})
    iid = inst["id"]
    st, stats = http("GET", f"/api/instances/{iid}/stats")
    r["native has no memory limit"] = inst.get("mem_limit") is None and stats.get("mem_limit_mb") == 0
    async with websockets.connect(ws_url(iid)) as ws:
        await ws.send('echo "VAR=$HANDOVER_SMOKE PI""D=$$"\r')
        out = await read_until(ws, "VAR=env_ok_42")
        r["native env vars applied"] = "VAR=env_ok_42" in out
        out += await read_until(ws, "\n", 1)
        m = re.search(r"PID=(\d+)", out); shell_pid = int(m.group(1)) if m else None
        await ws.send("python3 -c \"print('→'*20000 + 'END_ARROWS')\"\r")
        out = await read_until(ws, "END_ARROWS", 10)
        r["no U+FFFD in multibyte output"] = "END_ARROWS" in out and "�" not in out
        http("POST", f"/api/projects/{pid_}/broadcast", {"prompt": "echo BR''OAD\ncast_ok"})
        out = await read_until(ws, "BROAD cast_ok", 5)
        r["broadcast submits (\\r, newlines collapsed)"] = "BROAD cast_ok" in out
        st, ho = http("POST", "/api/handoff", {"project_id": pid_, "from_instance_id": iid,
            "to_instance_id": iid, "method": "git", "task_description": "e2e"})
        r["git handoff reports a kind"] = st == 200 and ho.get("kind") in ("git_committed", "git_no_changes")
        http("DELETE", f"/api/instances/{iid}")
        await asyncio.sleep(1.5)
        r["delete kills shell"] = shell_pid is not None and not alive(shell_pid)

def existing_settings(r):
    d = os.path.join(ROOT, "teamproj"); os.makedirs(os.path.join(d, ".handover"), exist_ok=True)
    cfg = os.path.join(d, ".handover/config.yml")
    team = "# shared with the team\nproject_name: Team App\nsandbox_mode: native\nmem_limit: 4g\n"
    open(cfg, "w").write(team)
    _, fs = http("GET", "/api/folders/settings?path=" + urllib.parse.quote(d, safe=""))
    r["folder settings preselect native"] = fs == {"has_settings": True, "sandbox_mode": "native"}
    _, p = http("POST", "/api/projects", {"path": d, "sandbox_mode": "native"})
    r["adding keeps the team settings file"] = open(cfg).read() == team and p["config"]["mem_limit"] == "4g"
    open(cfg, "w").write("sandbox_mode: native\nmem_limit: [oops\n")
    st, err = http("POST", "/api/instances/start", {"project_id": p["id"]})
    r["broken settings file blocks with its line"] = st == 422 and "at line" in err.get("detail", "")
    _, listed = http("GET", "/api/projects")
    r["project list flags the broken file"] = any(x.get("settings_error") for x in listed if x["id"] == p["id"])
    http("POST", f"/api/projects/{p['id']}/unload")

async def docker(r):
    d = os.path.join(ROOT, "dproj"); os.makedirs(d, exist_ok=True)
    _, p = http("POST", "/api/projects", {"path": d, "sandbox_mode": "docker"}); pid_ = p["id"]
    http("PUT", f"/api/projects/{pid_}/config", {"sandbox_mode": "docker", "mem_limit": "1g",
        "custom_env_vars": {"HANDOVER_SMOKE": "dock_ok_7"}})
    st, inst = http("POST", "/api/instances/start", {"project_id": pid_})
    r["config mem_limit applied"] = inst.get("mem_limit") == "1g"
    r["docker instance starts"] = st == 200 and bool(inst.get("container_id"))
    iid = inst["id"]
    async with websockets.connect(ws_url(iid)) as ws:
        await ws.send('echo "V=$HANDOVER_SMOKE N=$(node --version) C=$(claude --version | cut -d" " -f1)"; echo "DO""NE"\r')
        out = await read_until(ws, "DONE", 15)
        r["env var reaches container"] = "V=dock_ok_7" in out
        r["node 24 in sandbox"] = "N=v24." in out
        r["claude on PATH"] = "C=2." in out
        st, stats = http("GET", f"/api/instances/{iid}/stats")
        r["container stats"] = st == 200 and stats.get("mem_limit_mb", 0) > 900
        st, _ = http("GET", f"/api/projects/{pid_}/resources")
        r["resources endpoint"] = st == 200
        r["no out-of-memory kills yet"] = stats.get("oom_kills") == 0
        await ws.send('echo "CL=$(ls -A ~/.claude | tr "\\n" ,) CX=$(ls -A ~/.codex | tr "\\n" ,) CJ=$(grep -c projects ~/.claude.json)" LO""GIN_END\r')
        out = await read_until(ws, "LOGIN_END", 10)
        r["docker gets AI logins and skills, never history"] = "CL=.credentials.json,skills, CX=auth.json,skills, CJ=0 LOGIN_END" in out
        await ws.send('python3 -c "b=bytearray(1536*1024*1024)"; echo "OO""M_DONE"\r')
        await read_until(ws, "OOM_DONE", 30)
        st, stats = http("GET", f"/api/instances/{iid}/stats")
        r["out-of-memory kill is reported"] = stats.get("oom_kills", 0) >= 1
    http("DELETE", f"/api/instances/{iid}")
    await asyncio.sleep(3)
    left = subprocess.run(["docker", "ps", "-aq", "--filter", f"label=handover.instance_id={iid}"],
                          capture_output=True, text=True).stdout.split()
    r["delete removes container"] = left == []

async def main():
    r = {}
    _, pr = http("GET", "/api/terminal-preferences")
    r["shell follows the login shell until picked"] = pr.get("shell_chosen") is False
    await native(r)
    await native_shells(r)
    existing_settings(r)
    if not os.environ.get("HANDOVER_E2E_NATIVE_ONLY"):
        await docker(r)
        await docker_shells(r)
    for k, v in r.items(): print(("PASS " if v else "FAIL ") + k)
    sys.exit(0 if all(r.values()) else 1)
asyncio.run(main())
