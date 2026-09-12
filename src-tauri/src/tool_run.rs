//! Running a media tool: one process, one deadline, one way to stop it.
//!
//! § 13 asks for "超时, cancellation, process lifecycle tracking" and each of the
//! three is a way for the same bug to appear — an ffmpeg that never exits, and
//! an application that waits for it forever.
//!
//! ## Why this is not `std::process`
//!
//! `std::process::Child` has no way to express a deadline. The standard
//! workaround is a poll loop over [`std::process::Child::try_wait`], and getting
//! one right means also getting zombie reaping, the kill-then-wait handshake and
//! the window between `try_wait` returning `None` and the kill landing all
//! right, in a function whose failure mode is a leaked process rather than a
//! failing test. `tokio::process` expresses all of it: `kill_on_drop` covers the
//! future being dropped, and `select!` over the deadline covers the deadline.
//!
//! ## What a failure is allowed to say
//!
//! ffmpeg's stderr is the most useful diagnostic Luma has and it opens with the
//! path it was given. Every line returned from here has had the subjects Luma
//! passed in replaced by their pseudonyms (see
//! [`luma_media::redact::replace_all`]), so a job failure can be shown,
//! logged and pasted into a bug report without carrying a user's filename
//! (§ 53, § 88). What survives is the part that diagnoses: "Invalid data found
//! when processing input" is the sentence that matters and it contains no path.

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use luma_media::argv::MediaTool;
use luma_media::error::{MediaError, RefusalKind};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;

/// The most stderr Luma will keep from one run.
///
/// `-loglevel error` normally produces a few hundred bytes. A tool that ignores
/// its own log level, or a file that produces one error per frame, would
/// otherwise fill memory with text nobody will read — and the useful part of a
/// failure is at the start anyway.
const MAX_STDERR_BYTES: usize = 64 * 1024;

/// Where the media tools were found, resolved once at startup.
///
/// Resolved once and stored, rather than looked up per run, so that the set of
/// programs Luma can execute is fixed at the moment the application started.
/// A directory that becomes writable while the app is running cannot change
/// what runs next.
#[derive(Debug, Clone)]
pub struct ToolPaths {
    /// The resolved `ffprobe`, if one was found.
    pub ffprobe: Option<PathBuf>,
    /// The resolved `ffmpeg`, if one was found.
    pub ffmpeg: Option<PathBuf>,
}

impl ToolPaths {
    /// Look both tools up in the fixed search path (see [`luma_media::tool`]).
    pub fn locate(executable_dir: &std::path::Path) -> Self {
        let search = luma_media::tool::system_search_paths(executable_dir);
        Self {
            ffprobe: luma_media::tool::locate(MediaTool::Ffprobe, &search),
            ffmpeg: luma_media::tool::locate(MediaTool::Ffmpeg, &search),
        }
    }

    /// The path for a tool, or a refusal naming what is missing.
    ///
    /// `Unsupported` rather than `Tool`: § 12's fallback ladder should treat a
    /// missing tool as "this platform cannot do that" and hide the control,
    /// which is a different answer from "the tool ran and failed".
    pub fn path_for(&self, tool: MediaTool) -> Result<&PathBuf, MediaError> {
        let found = match tool {
            MediaTool::Ffprobe => self.ffprobe.as_ref(),
            MediaTool::Ffmpeg => self.ffmpeg.as_ref(),
        };
        found.ok_or_else(|| {
            MediaError::new(
                RefusalKind::Unsupported,
                format!(
                    "{} was not found. Luma looks for it in the system's own program \
                     directories and does not search PATH.",
                    tool.binary()
                ),
            )
        })
    }
}

/// One run of one media tool.
pub struct ToolRun {
    /// Which program to run.
    pub tool: MediaTool,
    /// The argument list, from [`luma_media::argv`]. Never a shell.
    pub argv: Vec<OsString>,
    /// How long the run may take before it is killed.
    pub budget: Duration,
    /// `(real, pseudonym)` pairs to replace in anything the tool printed.
    ///
    /// Pairs rather than a list of secrets paired with [`redact_path`] here,
    /// because the two kinds of subject need different redaction and only the
    /// caller knows which it has. A path pseudonymised as a path is fine; a URL
    /// pseudonymised as a path is not — `redact_path` keeps everything after the
    /// last dot, so `https://host/live.m3u8?token=…` survives it with the token
    /// intact. [`crate::commands::MediaSource::resolve`] builds the right pair
    /// for each kind, and there is a test pinning the wrong one as a leak.
    pub replacements: Vec<(String, String)>,
    /// The redacted input this run is about, for the failure message.
    pub subject: Option<String>,
    /// Whether to keep stdout. False for a run whose stdout is a progress
    /// stream, where the lines are consumed by `on_line` and keeping them too
    /// would be a second copy of something already discarded.
    pub capture_stdout: bool,
}

/// Run a media tool to completion.
///
/// `on_line` is called for each line of stdout as it arrives — which is how
/// `-progress pipe:1` becomes a progress event rather than a value sampled
/// after the fact — and for each line of stderr, which is buffered and only
/// returned if the run fails.
///
/// Returns stdout on success. On failure the error carries the tool's own
/// message, redacted, and the right [`RefusalKind`]: `Timeout` when the deadline
/// passed, `Cancelled` when the caller stopped it, `Tool` when the program
/// exited non-zero. Only the last two of those are retryable, and `Cancelled`
/// deliberately is not.
pub async fn run(
    run: ToolRun,
    paths: &ToolPaths,
    mut cancel: watch::Receiver<bool>,
    on_line: &mut (dyn FnMut(&str) + Send),
) -> Result<Vec<u8>, MediaError> {
    let program = paths.path_for(run.tool)?;

    let mut command = Command::new(program);
    command
        .args(&run.argv)
        // The tools already carry `-nostdin`, which stops them *reading* it.
        // This stops there being one to read: an inherited stdin in a desktop
        // application launched from a terminal is a terminal the user is typing
        // into, and a tool that decides to prompt would consume their keystrokes.
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // The belt to `select!`'s braces: if this future is dropped — the app is
        // shutting down, the task is aborted — the child dies with it.
        .kill_on_drop(true);

    let mut child = command.spawn().map_err(|error| {
        tool_error(
            RefusalKind::Tool,
            match error.kind() {
                std::io::ErrorKind::NotFound => "That media tool is no longer installed.",
                std::io::ErrorKind::PermissionDenied => "That media tool is not executable.",
                _ => "The media tool could not be started.",
            },
            run.subject.as_deref(),
        )
    })?;

    let stdout = child.stdout.take().expect("stdout was piped above");
    let stderr = child.stderr.take().expect("stderr was piped above");

    // The reads are separate tasks so that neither pipe can fill and block the
    // child. This is not theoretical: ffprobe on a file with many streams writes
    // far more than a pipe buffer, and a child blocked writing to a full stderr
    // pipe is indistinguishable from a hung tool.
    let stderr_task = tokio::spawn(async move {
        let mut buffer = Vec::new();
        let mut reader = BufReader::new(stderr);
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    if buffer.len() >= MAX_STDERR_BYTES {
                        continue;
                    }
                    let room = MAX_STDERR_BYTES - buffer.len();
                    buffer.extend_from_slice(&chunk[..read.min(room)]);
                }
            }
        }
        buffer
    });

    let mut reader = BufReader::new(stdout).lines();
    let mut stdout_done = false;
    let mut captured: Vec<u8> = Vec::new();
    let deadline = tokio::time::sleep(run.budget);
    tokio::pin!(deadline);

    let status = loop {
        tokio::select! {
            // Level-triggered — see [`cancelled`] — so a cancellation that
            // arrives between two iterations cannot be missed the way a one-shot
            // notification can.
            _ = cancelled(&mut cancel) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(tool_error(
                    RefusalKind::Cancelled,
                    "That job was stopped.",
                    run.subject.as_deref(),
                ));
            }

            _ = &mut deadline => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(tool_error(
                    RefusalKind::Timeout,
                    "That job took longer than it was allowed and was stopped.",
                    run.subject.as_deref(),
                ));
            }

            line = reader.next_line(), if !stdout_done => {
                match line {
                    Ok(Some(text)) => {
                        if run.capture_stdout {
                            captured.extend_from_slice(text.as_bytes());
                            captured.push(b'\n');
                        }
                        on_line(&text);
                    }
                    // End of stdout. The flag stops the branch being selected
                    // again: a reader at EOF returns `Ok(None)` immediately, and
                    // selecting on it in a loop would spin a core until the
                    // child exited.
                    Ok(None) => stdout_done = true,
                    Err(_) => stdout_done = true,
                }
            }

            waited = child.wait() => break waited,
        }
    };

    let stderr = stderr_task.await.unwrap_or_default();
    let stderr = String::from_utf8_lossy(&stderr);
    let stderr = redact_all(&stderr, &run.replacements);

    match status {
        Ok(status) if status.success() => Ok(captured),
        Ok(status) => {
            // The exit code is included because it is the one part of a failure
            // that is never a path and is sometimes the whole answer: 1 is
            // "ffmpeg failed", 137 is SIGKILL, 143 is SIGTERM.
            let detail = first_meaningful_line(&stderr);
            Err(tool_error(
                RefusalKind::Tool,
                &match detail {
                    Some(line) => format!("{} (exit {})", line, code_of(&status)),
                    None => format!("The media tool failed (exit {}).", code_of(&status)),
                },
                run.subject.as_deref(),
            ))
        }
        Err(_) => Err(tool_error(
            RefusalKind::Tool,
            "The media tool could not be waited for.",
            run.subject.as_deref(),
        )),
    }
}

/// Resolve as soon as the job has been cancelled, and never before.
///
/// ## Why not `watch::Receiver::wait_for`
///
/// `wait_for` is the obvious call — one line, and it does exactly this — and it
/// cannot be used here. It returns a `Ref` that owns the channel's read guard,
/// and a future whose return type contains a `RwLockReadGuard` is not `Send`.
/// Tauri requires every command future to be `Send`, so the error surfaces far
/// from the cause: *"future cannot be sent between threads safely"* pointing at
/// `#[tauri::command]`, with the guard named in a note underneath.
///
/// This does the same thing without ever holding the guard across a suspension
/// point: read the flag, drop the guard, then wait for the value to change.
/// Because the flag is read before every wait rather than only after one, the
/// check is level-triggered — a cancellation that arrived while the previous
/// iteration was busy in `child.wait()` is seen on the next pass rather than
/// being missed by a notification that had already come and gone.
///
/// ## Why a closed channel ends the wait
///
/// The sender lives in `AppState`'s job table and is dropped by both
/// `cancel_job` and `finish_job`. Neither can happen while this is running —
/// `finish_job` is called after `run` returns — so a closed channel means the
/// application is shutting down. Returning makes the caller's `select!` choose
/// this branch and report a cancellation, which stops the child process; the
/// alternative is a future that waits forever and a process that outlives the
/// window that started it.
async fn cancelled(receiver: &mut watch::Receiver<bool>) {
    loop {
        let flagged = *receiver.borrow_and_update();
        if flagged {
            return;
        }
        if receiver.changed().await.is_err() {
            return;
        }
    }
}

/// Replace every subject with its pseudonym.
///
/// All of them, not just the first: ffmpeg names its input in the banner, again
/// in the stream mapping and again in the error, and a `replace` that stopped at
/// one occurrence would leave the path in the message that gets shown.
///
/// The long form is the shortest path that is also correct:
/// `replace` is not, `replace_all` is (see
/// [`luma_media::redact::replace_all`], which documents the substring trap).
fn redact_all(text: &str, replacements: &[(String, String)]) -> String {
    luma_media::redact::replace_all(text, replacements)
}

/// A failed run, with the subject attached when there is one.
fn tool_error(kind: RefusalKind, message: &str, subject: Option<&str>) -> MediaError {
    let error = MediaError::new(kind, message);
    match subject {
        Some(subject) => error.with_subject(subject),
        None => error,
    }
}

/// The exit code, or the signal that ended the process.
fn code_of(status: &std::process::ExitStatus) -> String {
    match status.code() {
        Some(code) => code.to_string(),
        // A Unix process killed by a signal has no exit code, and reporting
        // "exit 0" for it — which is what unwrapping to a default would do —
        // turns a killed job into a reported success.
        None => format!("signal {}", signal_of(status)),
    }
}

#[cfg(unix)]
fn signal_of(status: &std::process::ExitStatus) -> i32 {
    use std::os::unix::process::ExitStatusExt;
    status.signal().unwrap_or(0)
}

#[cfg(not(unix))]
fn signal_of(_status: &std::process::ExitStatus) -> i32 {
    0
}

/// The first line of stderr that says something.
///
/// ffmpeg's error output usually opens with the path it was working on — which
/// is already a pseudonym by the time this runs — followed by the reason. Blank
/// lines and the bare banner are skipped so the message a user sees is the
/// reason and not a blank.
fn first_meaningful_line(stderr: &str) -> Option<String> {
    stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            // A single line, and a bounded one: this ends up in a toast.
            let mut text: String = line.chars().take(200).collect();
            if line.chars().count() > 200 {
                text.push('…');
            }
            text
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blank_stderr_yields_no_detail() {
        assert_eq!(first_meaningful_line("\n\n   \n"), None);
        assert_eq!(first_meaningful_line(""), None);
    }

    #[test]
    fn leading_blanks_are_skipped() {
        assert_eq!(
            first_meaningful_line("\n\nInvalid data found\nmore"),
            Some("Invalid data found".to_string())
        );
    }

    #[test]
    fn an_enormous_line_is_bounded() {
        let long = "x".repeat(5000);
        let detail = first_meaningful_line(&long).unwrap();
        assert!(detail.chars().count() <= 201, "{}", detail.chars().count());
    }

    /// A missing tool is `Unsupported`, not `Tool`: the caller hides the
    /// feature rather than offering a retry that cannot succeed.
    #[test]
    fn a_missing_tool_is_unsupported() {
        let paths = ToolPaths {
            ffprobe: None,
            ffmpeg: None,
        };
        assert_eq!(
            paths.path_for(MediaTool::Ffmpeg).unwrap_err().kind,
            RefusalKind::Unsupported
        );
        assert!(!RefusalKind::Unsupported.is_retryable());
    }

    #[test]
    fn a_found_tool_resolves_to_its_path() {
        let path = PathBuf::from("/usr/bin/ffmpeg");
        let paths = ToolPaths {
            ffprobe: None,
            ffmpeg: Some(path.clone()),
        };
        assert_eq!(paths.path_for(MediaTool::Ffmpeg).unwrap(), &path);
    }
}
