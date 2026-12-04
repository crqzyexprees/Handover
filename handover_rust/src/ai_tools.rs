//! Which AI Tool or Model Server an Instance is running (see GLOSSARY.md),
//! read from its processes: the shell's process tree for a `native`
//! Instance, the container's process list for a `docker` one. Processes
//! are more reliable than the Terminal Title, which a tool may leave
//! behind after it exits.
//!
//! An Instance gets one tag: the outermost AI Tool (closest to the shell,
//! so Claude Code running Codex shows Claude Code), else the outermost
//! Model Server, else none.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::Serialize;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    /// An AI coding CLI: the program a Handoff's prompts are typed into.
    AiTool,
    /// Serves models to AI Tools; nobody types prompts into it.
    ModelServer,
}

/// The tag an Instance shows.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tool {
    pub name: &'static str,
    pub kind: ToolKind,
}

/// How to recognise one program from its command line.
struct Rule {
    name: &'static str,
    kind: ToolKind,
    /// Program names (file names, as run or as the script an interpreter
    /// runs).
    programs: &'static [&'static str],
    /// Text found in any argument's path, e.g. an npm package folder.
    paths: &'static [&'static str],
    /// An argument that must also be present (`ollama serve`, not
    /// `ollama run`).
    with_arg: Option<&'static str>,
}

const fn rule(
    name: &'static str,
    kind: ToolKind,
    programs: &'static [&'static str],
    paths: &'static [&'static str],
) -> Rule {
    Rule {
        name,
        kind,
        programs,
        paths,
        with_arg: None,
    }
}

use ToolKind::{AiTool, ModelServer};

/// Every program recognised, AI Tools first.
const RULES: &[Rule] = &[
    rule(
        "Claude Code",
        AiTool,
        &["claude"],
        &["@anthropic-ai/claude-code"],
    ),
    rule("Codex", AiTool, &["codex"], &["@openai/codex"]),
    rule("Cursor", AiTool, &["cursor-agent"], &["/cursor-agent/"]),
    rule("Gemini CLI", AiTool, &["gemini"], &["@google/gemini-cli"]),
    rule(
        "Lemonade",
        ModelServer,
        &["lemonade-server", "lemonade-server-dev", "lemonade-router"],
        &["lemonade_server"],
    ),
    Rule {
        with_arg: Some("serve"),
        ..rule("Ollama", ModelServer, &["ollama"], &[])
    },
    rule("llama.cpp", ModelServer, &["llama-server"], &[]),
    Rule {
        with_arg: Some("server"),
        ..rule("LM Studio", ModelServer, &["lms"], &[])
    },
    rule("LM Studio", ModelServer, &["llmster"], &[]),
    rule("vLLM", ModelServer, &["vllm"], &["vllm.entrypoints"]),
];

/// Programs that run a script named by their first non-option argument.
const INTERPRETERS: &[&str] = &["node", "nodejs", "bun", "deno", "python", "python3"];

fn file_name(arg: &str) -> &str {
    arg.rsplit('/').next().unwrap_or(arg)
}

fn is_interpreter(name: &str) -> bool {
    INTERPRETERS.contains(&name)
        || name
            .strip_prefix("python3.")
            .is_some_and(|v| v.chars().all(|c| c.is_ascii_digit()))
}

/// The names a command line runs as: its program, and the script when the
/// program is an interpreter (`node …/bin/gemini` is Gemini CLI, while
/// `vim claude` is not Claude Code).
fn program_names(argv: &[String]) -> Vec<&str> {
    let Some(first) = argv.first() else {
        return Vec::new();
    };
    let program = file_name(first);
    let mut names = vec![program];
    if is_interpreter(program) {
        if let Some(script) = argv[1..].iter().find(|a| !a.starts_with('-')) {
            names.push(file_name(script));
        }
    }
    names
}

/// The program a command line runs, if it is one in the table.
pub fn recognise(argv: &[String]) -> Option<Tool> {
    let names = program_names(argv);
    RULES
        .iter()
        .find(|r| {
            let by_name = names.iter().any(|n| r.programs.contains(n));
            let by_path = argv.iter().any(|a| r.paths.iter().any(|p| a.contains(p)));
            let arg_ok = r
                .with_arg
                .is_none_or(|want| argv.iter().skip(1).any(|a| a == want));
            (by_name || by_path) && arg_ok
        })
        .map(|r| Tool {
            name: r.name,
            kind: r.kind,
        })
}

/// One process as listed by the system or `docker top`.
#[derive(Clone, Debug)]
pub struct Proc {
    pub pid: u32,
    pub ppid: Option<u32>,
    pub argv: Vec<String>,
}

/// The tag for the processes under `roots`, nearest the roots first: the
/// outermost AI Tool, else the outermost Model Server.
pub fn detect(procs: &[Proc], roots: &[u32]) -> Option<Tool> {
    let mut children: HashMap<u32, Vec<&Proc>> = HashMap::new();
    for p in procs {
        if let Some(parent) = p.ppid {
            children.entry(parent).or_default().push(p);
        }
    }
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();

    // Breadth first, so the first match of each kind is the outermost.
    let mut queue: VecDeque<&Proc> = roots
        .iter()
        .filter_map(|r| by_pid.get(r).copied())
        .collect();
    let mut seen: HashSet<u32> = queue.iter().map(|p| p.pid).collect();
    let mut model_server = None;
    while let Some(p) = queue.pop_front() {
        match recognise(&p.argv) {
            Some(tool) if tool.kind == ToolKind::AiTool => return Some(tool),
            Some(tool) => {
                model_server.get_or_insert(tool);
            }
            None => {}
        }
        for child in children.get(&p.pid).into_iter().flatten() {
            if seen.insert(child.pid) {
                queue.push_back(child);
            }
        }
    }
    model_server
}

/// Processes whose parent isn't in the list: the tops of a container's
/// process trees.
pub fn roots_of(procs: &[Proc]) -> Vec<u32> {
    let pids: HashSet<u32> = procs.iter().map(|p| p.pid).collect();
    procs
        .iter()
        .filter(|p| p.ppid.is_none_or(|parent| !pids.contains(&parent)))
        .map(|p| p.pid)
        .collect()
}

/// Every process on this machine, for `native` Instances.
pub fn host_processes() -> Vec<Proc> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System, UpdateKind};
    let kind = ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always);
    let Ok(mut sys) = System::new_with_specifics(RefreshKind::nothing().with_processes(kind))
    else {
        return Vec::new();
    };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    sys.processes()
        .iter()
        .map(|(pid, p)| Proc {
            pid: pid.as_u32(),
            ppid: p.parent().map(|pp| pp.as_u32()),
            argv: p
                .cmd()
                .iter()
                .map(|a| a.to_string_lossy().into_owned())
                .collect(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(line: &str) -> Vec<String> {
        line.split_whitespace().map(String::from).collect()
    }

    fn name(line: &str) -> Option<&'static str> {
        recognise(&argv(line)).map(|t| t.name)
    }

    #[test]
    fn recognises_ai_tools_however_they_were_installed() {
        assert_eq!(name("claude"), Some("Claude Code"));
        assert_eq!(
            name("/home/u/.local/share/claude/versions/2.1.3/claude --resume"),
            Some("Claude Code")
        );
        assert_eq!(
            name("node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"),
            Some("Claude Code")
        );
        assert_eq!(name("node /home/u/.nvm/bin/codex"), Some("Codex"));
        assert_eq!(
            name("/x/@openai/codex/vendor/x86_64-unknown-linux-musl/codex/codex"),
            Some("Codex")
        );
        assert_eq!(
            name("/home/u/.local/share/cursor-agent/versions/1/node /home/u/.local/share/cursor-agent/versions/1/index.js"),
            Some("Cursor")
        );
        assert_eq!(
            name("node --no-warnings /usr/bin/gemini"),
            Some("Gemini CLI")
        );
    }

    #[test]
    fn recognises_model_servers() {
        assert_eq!(name("lemonade-server serve"), Some("Lemonade"));
        assert_eq!(
            name("python3.12 -m lemonade_server.cli serve"),
            Some("Lemonade")
        );
        assert_eq!(name("/usr/bin/ollama serve"), Some("Ollama"));
        assert_eq!(name("llama-server -m model.gguf"), Some("llama.cpp"));
        assert_eq!(name("lms server start"), Some("LM Studio"));
        assert_eq!(name("python /venv/bin/vllm serve Qwen"), Some("vLLM"));
        assert_eq!(
            name("python -m vllm.entrypoints.openai.api_server"),
            Some("vLLM")
        );
        assert_eq!(
            recognise(&argv("ollama serve")).map(|t| t.kind),
            Some(ToolKind::ModelServer)
        );
    }

    #[test]
    fn ignores_lookalikes() {
        assert_eq!(name("vim claude"), None);
        assert_eq!(name("cat notes/codex.md"), None);
        assert_eq!(name("ollama run llama3"), None);
        assert_eq!(name("lms ls"), None);
        assert_eq!(name("bash"), None);
        assert_eq!(name(""), None);
    }

    fn proc(pid: u32, ppid: u32, line: &str) -> Proc {
        Proc {
            pid,
            ppid: Some(ppid),
            argv: argv(line),
        }
    }

    #[test]
    fn shows_the_outermost_ai_tool() {
        let procs = vec![
            proc(10, 1, "zsh"),
            proc(11, 10, "claude"),
            proc(12, 11, "node /x/@openai/codex/bin/codex.js"),
            proc(20, 1, "codex"), // another terminal's
        ];
        assert_eq!(detect(&procs, &[10]).map(|t| t.name), Some("Claude Code"));
    }

    #[test]
    fn an_ai_tool_beats_a_nearer_model_server() {
        let procs = vec![
            proc(10, 1, "zsh"),
            proc(11, 10, "ollama serve"),
            proc(12, 10, "bash"),
            proc(13, 12, "codex"),
        ];
        assert_eq!(detect(&procs, &[10]).map(|t| t.name), Some("Codex"));
        let only_server = &procs[..2];
        assert_eq!(
            detect(only_server, &[10]),
            Some(Tool {
                name: "Ollama",
                kind: ToolKind::ModelServer
            })
        );
    }

    #[test]
    fn nothing_running_is_no_tag() {
        let procs = vec![proc(10, 1, "zsh"), proc(11, 10, "vim claude")];
        assert_eq!(detect(&procs, &[10]), None);
        assert_eq!(detect(&procs, &[999]), None);
    }

    #[test]
    fn container_roots_are_processes_without_a_listed_parent() {
        let procs = vec![
            proc(100, 50, "sleep infinity"),
            proc(200, 60, "zsh"),
            proc(201, 200, "gemini"),
        ];
        assert_eq!(roots_of(&procs), vec![100, 200]);
        assert_eq!(
            detect(&procs, &roots_of(&procs)).map(|t| t.name),
            Some("Gemini CLI")
        );
    }
}
