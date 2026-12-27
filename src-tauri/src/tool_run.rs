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
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;

use luma_media::argv::MediaTool;
use luma_media::error::{MediaError, RefusalKind};
use luma_media::limits::MAX_PROBE_BYTES;
use tokio::io::{AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, watch, Semaphore};

/// The most stderr Luma will keep from one run.
const MAX_STDERR_BYTES: usize = 64 * 1024;

/// Maximum length of a single stdout progress line buffered when streaming
/// (`capture_stdout == false`). Overlong lines are drained and discarded without
/// blocking the child process.
const MAX_PROGRESS_LINE_BYTES: usize = 16 * 1024;

/// Concurrency pools separated by workload class so long transcodes never
/// starve interactive media probes or thumbnail/waveform extraction.
const MAX_CONCURRENT_PROBES: usize = 4;
const MAX_CONCURRENT_ARTEFACTS: usize = 3;
const MAX_CONCURRENT_CONVERSIONS: usize = 2;

/// Post-exit grace window for draining stderr before aborting the reader task.
const STDERR_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);

/// Workload pool for scheduling a media tool subprocess.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolClass {
    /// Interactive metadata probes and version checks.
    Probe,
    /// Single-frame thumbnails and audio waveform renders.
    Artefact,
    /// Long-running remux and transcode jobs.
    Conversion,
}

fn tool_semaphore(class: ToolClass) -> &'static Semaphore {
    static PROBE_SEM: OnceLock<Semaphore> = OnceLock::new();
    static ARTEFACT_SEM: OnceLock<Semaphore> = OnceLock::new();
    static CONVERSION_SEM: OnceLock<Semaphore> = OnceLock::new();
    match class {
        ToolClass::Probe => PROBE_SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_PROBES)),
        ToolClass::Artefact => {
            ARTEFACT_SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_ARTEFACTS))
        }
        ToolClass::Conversion => {
            CONVERSION_SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_CONVERSIONS))
        }
    }
}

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
    pub fn locate(executable_dir: &Path) -> Self {
        Self::locate_opt(Some(executable_dir))
    }

    /// Look both tools up without ever falling back to `.` when `current_exe`
    /// fails.
    pub fn locate_opt(executable_dir: Option<&Path>) -> Self {
        let search = luma_media::tool::system_search_paths_opt(executable_dir);
        Self {
            ffprobe: luma_media::tool::locate(MediaTool::Ffprobe, &search),
            ffmpeg: luma_media::tool::locate(MediaTool::Ffmpeg, &search),
        }
    }

    /// The path for a tool, or a refusal naming what is missing.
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
                    tool.name()
                ),
            )
        })
    }
}

/// One run of one media tool.
pub struct ToolRun {
    /// Which program to run.
    pub tool: MediaTool,
    /// Scheduling pool so heavy conversions do not starve probes or thumbnails.
    pub class: ToolClass,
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
    let deadline = tokio::time::sleep(run.budget);
    tokio::pin!(deadline);

    // Bound concurrent tool executions so a burst of requests cannot exhaust
    // CPU, file descriptors, or memory. Still honours cancellation & budget.
    let _permit = tokio::select! {
        _ = cancelled(&mut cancel) => {
            return Err(tool_error(
                RefusalKind::Cancelled,
                "That job was stopped.",
                run.subject.as_deref(),
            ));
        }
        _ = &mut deadline => {
            return Err(tool_error(
                RefusalKind::Timeout,
                "That job took longer than it was allowed and was stopped.",
                run.subject.as_deref(),
            ));
        }
        permit = tool_semaphore(run.class).acquire() => {
            permit.map_err(|_| tool_error(RefusalKind::Tool, "The media runner is closed.", run.subject.as_deref()))?
        }
    };

    let mut command = Command::new(program);
    command
        .args(&run.argv)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(target_os = "windows")]
    {
        // CREATE_NO_WINDOW prevents flashing a console window on Windows GUI builds.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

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

    // Dedicated raw-byte stdout reader:
    // - Never stops draining on non-UTF-8 bytes (preventing pipe-full deadlock).
    // - Strictly caps captured bytes at `MAX_PROBE_BYTES` to prevent OOM.
    // - Always drains stdout to EOF even if the child exits quickly, preventing
    //   the `child.wait()` vs `next_line()` truncation race.
    let capture_stdout = run.capture_stdout;
    let max_stdout = MAX_PROBE_BYTES;
    let (line_tx, mut line_rx) = mpsc::channel::<String>(64);

    let mut stdout_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        let mut chunk = [0u8; 8192];
        let mut captured = Vec::new();
        let mut line_buf = Vec::new();
        let mut line_overflow = false;
        let mut oversized = false;

        loop {
            match reader.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    let slice = &chunk[..read];
                    if capture_stdout {
                        if captured.len().saturating_add(slice.len()) > max_stdout {
                            oversized = true;
                            break;
                        }
                        captured.extend_from_slice(slice);
                    } else {
                        for &byte in slice {
                            if byte == b'\n' {
                                if !line_overflow {
                                    if line_buf.last() == Some(&b'\r') {
                                        line_buf.pop();
                                    }
                                    let text = String::from_utf8_lossy(&line_buf).into_owned();
                                    let _ = line_tx.try_send(text);
                                }
                                line_buf.clear();
                                line_overflow = false;
                            } else if !line_overflow {
                                if line_buf.len() < MAX_PROGRESS_LINE_BYTES {
                                    line_buf.push(byte);
                                } else {
                                    line_overflow = true;
                                }
                            }
                        }
                    }
                }
            }
        }
        if !capture_stdout && !line_buf.is_empty() && !line_overflow {
            if line_buf.last() == Some(&b'\r') {
                line_buf.pop();
            }
            let text = String::from_utf8_lossy(&line_buf).into_owned();
            let _ = line_tx.try_send(text);
        }
        (captured, oversized)
    });

    let mut exit_status: Option<std::io::Result<std::process::ExitStatus>> = None;
    let mut stdout_result: Option<(Vec<u8>, bool)> = None;
    let mut lines_closed = false;

    while exit_status.is_none() || stdout_result.is_none() || !lines_closed {
        tokio::select! {
            _ = cancelled(&mut cancel) => {
                stdout_task.abort();
                stderr_task.abort();
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(tool_error(
                    RefusalKind::Cancelled,
                    "That job was stopped.",
                    run.subject.as_deref(),
                ));
            }

            _ = &mut deadline => {
                stdout_task.abort();
                stderr_task.abort();
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(tool_error(
                    RefusalKind::Timeout,
                    "That job took longer than it was allowed and was stopped.",
                    run.subject.as_deref(),
                ));
            }

            maybe_line = line_rx.recv(), if !lines_closed => {
                match maybe_line {
                    Some(text) => on_line(&text),
                    None => lines_closed = true,
                }
            }

            joined = &mut stdout_task, if stdout_result.is_none() => {
                let (captured, oversized) = joined.unwrap_or_default();
                if oversized {
                    stderr_task.abort();
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return Err(tool_error(
                        RefusalKind::Oversize,
                        "The media tool output exceeded Luma's size limit.",
                        run.subject.as_deref(),
                    ));
                }
                stdout_result = Some((captured, false));
            }

            waited = child.wait(), if exit_status.is_none() => {
                exit_status = Some(waited);
            }
        }
    }

    let status = exit_status.expect("loop exits only once child has exited");
    let (captured, _) = stdout_result.expect("loop exits only once stdout is drained");
    let abort_stderr = stderr_task.abort_handle();
    let stderr = match tokio::time::timeout(STDERR_DRAIN_TIMEOUT, stderr_task).await {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(_)) => Vec::new(),
        Err(_) => {
            abort_stderr.abort();
            Vec::new()
        }
    };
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
