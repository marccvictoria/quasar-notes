//! Keeps interactive blocks from taking the window down with them.
//!
//! All frames share one process with the app's own page, so a block that never stops, or
//! never stops taking memory, would freeze everything. While blocks run, a thread checks that
//! the page answers and how much memory it uses. If something is wrong, it ends the page's
//! process, turns off the block that ran last and loads the page again.

use std::collections::HashMap;
use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime};

use crate::state::AppState;
use crate::webview;

const EVERY: Duration = Duration::from_millis(100);
/// How much memory may be used on top of what was used before any block ran.
const MOST_MEMORY: u64 = 1024 * 1024 * 1024;
/// Loops are stopped after 2 seconds by a check in the block itself, so this is for what
/// slips through.
const NO_ANSWER: Duration = Duration::from_secs(6);
const BETWEEN_QUESTIONS: Duration = Duration::from_millis(500);
/// Stopping twice in this time means that the wrong block was turned off.
const SOON: Duration = Duration::from_secs(120);

/// The blocks whose frames are on screen.
#[derive(Debug, Default)]
pub struct Running(Mutex<Inner>);

#[derive(Debug, Default)]
struct Inner {
    /// Pages that their frames haven't loaded yet.
    pages: HashMap<String, String>,
    /// The code of every running block, by run.
    live: HashMap<String, String>,
    last: Option<String>,
    stopped: Option<Instant>,
    watched: bool,
}

/// What to do after the page's process ended.
#[derive(Debug, PartialEq, Eq)]
pub struct Aftermath {
    /// The code of the blocks to turn off.
    pub blamed: Vec<String>,
    /// False if the page keeps failing without any block. Loading it again would never end.
    pub reload: bool,
}

impl Running {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Returns the run's name, and whether a thread has to start watching.
    fn add(&self, code: String, page: String) -> (String, bool) {
        let mut inner = self.lock();
        // Can't be guessed, so a block can't load another block's page.
        let part = || RandomState::new().hash_one(Instant::now());
        let run = format!("{:016x}{:016x}", part(), part());
        inner.pages.insert(run.clone(), page);
        inner.live.insert(run.clone(), code);
        inner.last = Some(run.clone());
        (run, !std::mem::replace(&mut inner.watched, true))
    }

    /// Hands out a page once.
    pub fn take_page(&self, run: &str) -> Option<String> {
        self.lock().pages.remove(run)
    }

    pub fn end(&self, run: &str) {
        let mut inner = self.lock();
        inner.pages.remove(run);
        inner.live.remove(run);
    }

    /// Forgets every run without blaming any, because the page loaded again by itself.
    pub fn forget(&self) {
        let mut inner = self.lock();
        inner.pages.clear();
        inner.live.clear();
        inner.last = None;
    }

    /// False once nothing runs. The thread that asked has to stop then.
    fn still_watched(&self) -> bool {
        let mut inner = self.lock();
        inner.watched = !inner.live.is_empty();
        inner.watched
    }

    /// Forgets everything that ran and decides who is to blame.
    pub fn clear(&self) -> Aftermath {
        let mut inner = self.lock();
        let again = inner.stopped.is_some_and(|then| then.elapsed() < SOON);
        let live = std::mem::take(&mut inner.live);
        let last = inner.last.take().and_then(|run| live.get(&run).cloned());
        inner.pages.clear();
        inner.stopped = Some(Instant::now());
        let reload = !live.is_empty() || !again;
        let blamed = match last {
            Some(code) if !again => vec![code],
            // The system doesn't say which block it was.
            _ => live.into_values().collect(),
        };
        Aftermath { blamed, reload }
    }
}

/// Registers a run and watches it. Returns its name.
pub fn start<R: Runtime>(
    app: &AppHandle<R>,
    running: &Running,
    code: String,
    page: String,
) -> String {
    let (run, watch) = running.add(code, page);
    if watch {
        let app = app.clone();
        let before = webview::memory();
        let thread = std::thread::Builder::new().name("blocks".to_owned());
        if let Err(error) = thread.spawn(move || watch_over(&app, before)) {
            tracing::error!(%error, "blocks run without a guard");
        }
    }
    run
}

fn watch_over<R: Runtime>(app: &AppHandle<R>, before: u64) {
    let running = &app.state::<AppState>().running;
    let answered = Arc::new(AtomicBool::new(true));
    let mut asked = Instant::now();
    let mut ended: Option<Instant> = None;
    loop {
        std::thread::sleep(EVERY);
        if !running.still_watched() {
            return;
        }
        let reason = if webview::memory() > before + MOST_MEMORY {
            // Usually that is the block's own process, and the page loads again once it is gone.
            // If the memory is still in use after that, everything has to end.
            if ended.is_none_or(|then| then.elapsed() > SOON) && webview::end_largest() {
                tracing::warn!("a block used too much memory, so its process was ended");
                ended = Some(Instant::now());
                std::thread::sleep(Duration::from_secs(1));
                continue;
            }
            Some("used too much memory")
        } else if answered.load(Ordering::Relaxed) {
            if asked.elapsed() > BETWEEN_QUESTIONS {
                asked = Instant::now();
                answered.store(false, Ordering::Relaxed);
                webview::ask(app, Arc::clone(&answered));
            }
            None
        } else {
            (asked.elapsed() > NO_ANSWER).then_some("stopped answering")
        };
        if let Some(reason) = reason {
            tracing::warn!("the page {reason} while blocks ran, so it starts again");
            webview::stop(app);
            // Loading again takes a moment. Memory is only given back after that.
            std::thread::sleep(Duration::from_secs(2));
            asked = Instant::now();
            answered.store(true, Ordering::Relaxed);
        }
    }
}

/// Called when the page's process ended for any reason. Returns whether to load it again.
pub fn page_ended<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<AppState>();
    let Aftermath { blamed, reload } = state.running.clear();
    let mut known = state.known();
    for code in &blamed {
        if let Err(error) = known.turn_off(code) {
            tracing::error!(%error, "a block that was turned off may run again after a restart");
        }
    }
    reload
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running(codes: &[&str]) -> (Running, Vec<String>) {
        let running = Running::default();
        let runs = codes
            .iter()
            .map(|code| running.add((*code).to_owned(), format!("<p>{code}</p>")).0)
            .collect();
        (running, runs)
    }

    #[test]
    fn a_page_is_handed_out_once() {
        let (running, runs) = running(&["a", "b"]);
        assert_ne!(runs[0], runs[1]);
        assert_eq!(running.take_page(&runs[0]).as_deref(), Some("<p>a</p>"));
        assert_eq!(running.take_page(&runs[0]), None);
        assert_eq!(running.take_page("guess"), None);
    }

    #[test]
    fn one_thread_watches_until_nothing_runs() {
        let running = Running::default();
        let (a, first) = running.add("a".into(), String::new());
        let (b, second) = running.add("b".into(), String::new());
        assert!(first && !second);
        running.end(&a);
        assert!(running.still_watched());
        running.end(&b);
        assert!(!running.still_watched());
        assert!(running.add("c".into(), String::new()).1);
    }

    #[test]
    fn the_last_block_is_blamed_and_then_all_of_them() {
        let (running, _) = running(&["a", "b"]);
        let first = running.clear();
        assert_eq!(first.blamed, ["b"]);
        assert!(first.reload);
        running.add("a".into(), String::new());
        running.add("c".into(), String::new());
        let mut second = running.clear();
        second.blamed.sort();
        assert_eq!(second.blamed, ["a", "c"]);
        assert!(second.reload);
        // Nothing ran this time, so loading again won't help.
        assert_eq!(
            running.clear(),
            Aftermath {
                blamed: vec![],
                reload: false
            }
        );
    }

    #[test]
    fn a_block_that_already_left_is_not_blamed_alone() {
        let (running, runs) = running(&["a", "b"]);
        running.end(&runs[1]);
        assert_eq!(running.clear().blamed, ["a"]);
    }
}
