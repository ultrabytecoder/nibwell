//! "Open console" — open a new OS terminal window with an interactive shell
//! session in the given directory.
//!
//! Strategy: pick a suitable terminal emulator and have it run the user's
//! login shell with a command that `cd`s into the target directory and then
//! `exec`s the user's shell again. The second `exec` is required because the
//! launcher runs the shell with `-c` (which exits when the command
//! finishes); exec-ing the login shell is what keeps the window open with a
//! live prompt in the right working directory. Using a login shell (`-l`)
//! is what puts tools (often on the `PATH` via a shell rc file) into scope.
//!
//! The launch is fire-and-forget: the terminal is a detached child process,
//! so the command returns as soon as the spawn succeeds.
//!
//! Each platform only compiles the helpers it uses (see the `#[cfg]` gates),
//! so the crate stays warning-free in the all-platforms release CI.

use crate::errors::{AppError, AppResult};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Spawn a detached child process and reap it in a background thread (so the
/// launcher never blocks and no zombie is left behind).
fn spawn_detached(program: &str, args: &[String]) -> AppResult<()> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| AppError::Io(format!("failed to launch {program}: {e}")))?;
    // Reap the child when it exits; we do not care about its output/status.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

// --- command built for a POSIX shell (Linux + macOS) -----------------------

/// Single-quote `s` for a POSIX shell, escaping any embedded single quotes
/// (`'` → `'\''`) so the result is safe to interpolate into a shell line.
#[cfg(not(target_os = "windows"))]
fn posix_shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The command line the terminal runs for the target directory: `cd` into
/// it, then `exec` the user's login shell so the window stays open with an
/// interactive prompt. `${SHELL:-/bin/sh}` is the safety net for an unset
/// or empty `$SHELL`.
#[cfg(not(target_os = "windows"))]
fn console_command(dir: &Path) -> String {
    let quoted = posix_shell_quote(dir.to_string_lossy().as_ref());
    format!("cd {} && exec \"${{SHELL:-/bin/sh}}\"", quoted)
}

/// Locate `name` on the current `PATH` (first match, must be a regular file).
#[cfg(not(target_os = "macos"))]
fn find_on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let cand = if dir.as_os_str().is_empty() {
            Path::new(name).to_path_buf()
        } else {
            dir.join(name)
        };
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

// --- macOS: drive Terminal.app via AppleScript ------------------------------

#[cfg(target_os = "macos")]
fn spawn_in_terminal(dir: &Path) -> AppResult<()> {
    // The command is passed as `argv` (not embedded in the script source) to
    // avoid AppleScript string escaping.
    let script = "on run argv\ntell application \"Terminal\"\n\tdo script (item 1 of argv)\nend tell\nend run";
    spawn_detached(
        "osascript",
        &["-e".into(), script.into(), console_command(dir)],
    )
}

// --- Windows: Windows Terminal, else a classic `cmd` window ----------------

#[cfg(target_os = "windows")]
fn spawn_in_terminal(dir: &Path) -> AppResult<()> {
    // Prefer Windows Terminal; fall back to a classic `cmd` window.
    if find_on_path("wt").is_some() {
        // No command: `wt` opens the default profile's shell in the dir.
        return spawn_detached("wt", &["-d".into(), dir.to_string_lossy().into_owned()]);
    }
    // `start` opens a new console window; `/D` sets its working directory.
    // `cmd` without a `/c`/`/k` command stays interactive, so the window
    // persists. The arg after the dir is passed individually (not as one
    // quoted string) so `start` does not mistake the first token for a
    // window title.
    spawn_detached(
        "cmd",
        &[
            "/c".into(),
            "start".into(),
            "/D".into(),
            dir.to_string_lossy().into_owned(),
            "cmd".into(),
        ],
    )
}

// --- Linux: auto-detect a terminal and run the login shell -----------------

/// The user's login shell (`$SHELL`), falling back to `/bin/sh`.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn user_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "/bin/sh".to_string())
}

/// The argv a terminal should run: the login shell executing `shell_cmd`.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn run_argv(shell: &str, shell_cmd: &str) -> Vec<String> {
    vec![shell.to_string(), "-lc".to_string(), shell_cmd.to_string()]
}

/// Ordered list of Linux terminal emulators to try (most common first).
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn linux_terminals() -> &'static [&'static str] {
    &[
        "gnome-terminal",
        "konsole",
        "xfce4-terminal",
        "alacritty",
        "kitty",
        "foot",
        "tilix",
        "termite",
        "x-terminal-emulator",
        "xterm",
    ]
}

/// First terminal in the priority list that is present on `PATH`.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn pick_linux_terminal() -> Option<&'static str> {
    linux_terminals()
        .iter()
        .copied()
        .find(|t| find_on_path(t).is_some())
}

/// `(program, args)` that make terminal `term` run `run_argv` (the shell
/// command). Each emulator has a different flag for "run this command";
/// `title` is used only by xterm (no other emulator takes a title flag).
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn linux_launch(term: &str, run_argv: &[String], title: &str) -> (String, Vec<String>) {
    let mut args: Vec<String> = match term {
        "gnome-terminal" => vec!["--".into()],
        "konsole" | "alacritty" => vec!["-e".into()],
        "xfce4-terminal" | "tilix" | "termite" => vec!["-x".into()],
        // xterm: give the window a title, then run the command with `-e`.
        "xterm" => vec!["-T".into(), title.to_string(), "-e".into()],
        // kitty / foot / x-terminal-emulator run the command directly.
        _ => Vec::new(),
    };
    args.extend(run_argv.iter().cloned());
    (term.to_string(), args)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn spawn_in_terminal(dir: &Path) -> AppResult<()> {
    let run = run_argv(&user_shell(), &console_command(dir));
    let term = pick_linux_terminal().ok_or_else(|| {
        AppError::NoTerminal(format!(
            "none of {} are on the PATH",
            linux_terminals().join(", ")
        ))
    })?;
    // Window title (xterm): the folder name, or a generic fallback.
    let title = dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "console".to_string());
    let (program, args) = linux_launch(term, &run, &title);
    spawn_detached(&program, &args)
}

/// Open a new terminal window with an interactive shell in `path`.
#[tauri::command]
pub fn open_console(path: String) -> AppResult<()> {
    let dir = PathBuf::from(&path);
    if !dir.exists() {
        return Err(AppError::NotFound(path.clone()));
    }
    if !dir.is_dir() {
        return Err(AppError::NotADirectory(path.clone()));
    }
    spawn_in_terminal(&dir)
}

#[cfg(test)]
mod tests {
    // `posix_shell_quote` / `console_command` exist on Linux + macOS.
    #[cfg(not(target_os = "windows"))]
    mod posix {
        use super::super::*;

        #[test]
        fn quote_plain_path() {
            assert_eq!(posix_shell_quote("/home/me"), "'/home/me'");
        }

        #[test]
        fn quote_path_with_spaces() {
            assert_eq!(posix_shell_quote("/home/me/my docs"), "'/home/me/my docs'");
        }

        #[test]
        fn quote_path_with_single_quote() {
            // An embedded ' becomes '\'' — the classic POSIX shell escape.
            assert_eq!(posix_shell_quote("/home/me/it's"), "'/home/me/it'\\''s'");
        }

        #[test]
        fn quote_path_with_dollar_and_backtick() {
            // These are single-quoted, so shell metacharacters stay literal.
            assert_eq!(posix_shell_quote("$HOME/`x`"), "'$HOME/`x`'");
        }

        #[test]
        fn command_cds_and_execs_user_shell() {
            let cmd = console_command(Path::new("/home/me/proj"));
            assert_eq!(cmd, "cd '/home/me/proj' && exec \"${SHELL:-/bin/sh}\"");
        }
    }

    // The Linux terminal-selection + argv-building helpers.
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    mod linux {
        use super::super::*;

        #[test]
        fn run_argv_is_login_shell() {
            let argv = run_argv("/bin/bash", "cd '/x' && exec sh");
            assert_eq!(argv, vec!["/bin/bash", "-lc", "cd '/x' && exec sh"]);
        }

        #[test]
        fn launch_gnome_terminal() {
            let run = vec!["/bin/bash".into(), "-lc".into(), "C".into()];
            let (prog, args) = linux_launch("gnome-terminal", &run, "t");
            assert_eq!(prog, "gnome-terminal");
            assert_eq!(args, vec!["--", "/bin/bash", "-lc", "C"]);
        }

        #[test]
        fn launch_konsole() {
            let run = vec!["/bin/zsh".into(), "-lc".into(), "C".into()];
            let (prog, args) = linux_launch("konsole", &run, "t");
            assert_eq!(prog, "konsole");
            assert_eq!(args, vec!["-e", "/bin/zsh", "-lc", "C"]);
        }

        #[test]
        fn launch_kitty_runs_command_directly() {
            let run = vec!["/bin/bash".into(), "-lc".into(), "C".into()];
            let (prog, args) = linux_launch("kitty", &run, "t");
            assert_eq!(prog, "kitty");
            assert_eq!(args, vec!["/bin/bash", "-lc", "C"]);
        }

        #[test]
        fn launch_xterm_sets_title() {
            let run = vec!["/bin/bash".into(), "-lc".into(), "C".into()];
            let (prog, args) = linux_launch("xterm", &run, "my proj");
            assert_eq!(prog, "xterm");
            assert_eq!(args, vec!["-T", "my proj", "-e", "/bin/bash", "-lc", "C"]);
        }

        #[test]
        fn launch_falls_back_to_direct_run() {
            // An unknown emulator: no leading flag, run the argv directly.
            let run = vec!["/bin/bash".into(), "-lc".into(), "C".into()];
            let (prog, args) = linux_launch("wezterm", &run, "t");
            assert_eq!(prog, "wezterm");
            assert_eq!(args, vec!["/bin/bash", "-lc", "C"]);
        }

        #[test]
        fn terminal_priority_is_stable() {
            // The priority list is ordered; first entry is the most common one.
            assert_eq!(linux_terminals()[0], "gnome-terminal");
            // Every entry is a valid binary name (no slashes).
            assert!(linux_terminals().iter().all(|t| !t.contains('/')));
        }
    }
}
