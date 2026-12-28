//! Notices when notes change outside Quasar.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::thread;
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind};
use notify::{Event, RecursiveMode, Watcher as _};

use crate::Result;
use crate::library::{Kind, kind_by_name};
use crate::vault::{NotePath, Vault};

/// Programs often save in several steps. Waiting this long joins them into one change.
const QUIET: Duration = Duration::from_millis(150);
/// But a program that never stops writing must not hold everything up.
const LONGEST_WAIT: Duration = Duration::from_secs(1);

/// What happened in the vault. Quasar's own writes are reported too; comparing contents
/// shows there is nothing new in them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    /// These notes were added, changed or removed.
    Notes(Vec<NotePath>),
    /// Folders changed, or events were lost. The whole vault needs a look.
    Everything,
}

/// Watches until it is dropped.
#[derive(Debug)]
pub struct Watcher {
    _inner: notify::RecommendedWatcher,
}

impl Watcher {
    /// Starts watching and calls `on_change` from another thread.
    ///
    /// # Errors
    /// If the system refuses, for example because the limit on watched folders is reached.
    /// Refresh the index now and then instead.
    pub fn start(vault: &Vault, on_change: impl Fn(Change) + Send + 'static) -> Result<Self> {
        let (send, receive) = channel();
        // The receiver only goes away together with the watcher, so there is nobody to tell.
        let mut inner = notify::recommended_watcher(move |event| drop(send.send(event)))?;
        inner.watch(vault.root(), RecursiveMode::Recursive)?;
        let root = vault.root().to_owned();
        thread::Builder::new()
            .name("vault-watcher".to_owned())
            .spawn(move || collect(&receive, &root, on_change))
            .map_err(notify::Error::io)?;
        Ok(Self { _inner: inner })
    }
}

fn collect(events: &Receiver<notify::Result<Event>>, root: &Path, on_change: impl Fn(Change)) {
    while let Ok(first) = events.recv() {
        let started = Instant::now();
        let mut notes = BTreeSet::new();
        let mut everything = false;
        let mut next = Some(first);
        loop {
            if let Some(event) = next.take() {
                everything |= !sort(event, root, &mut notes);
            }
            let left = LONGEST_WAIT.saturating_sub(started.elapsed()).min(QUIET);
            match events.recv_timeout(left) {
                Ok(event) if !left.is_zero() => next = Some(event),
                Ok(event) => {
                    everything |= !sort(event, root, &mut notes);
                    break;
                }
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
            }
        }
        if everything {
            on_change(Change::Everything);
        } else if !notes.is_empty() {
            on_change(Change::Notes(notes.into_iter().collect()));
        }
    }
}

/// Adds the notes an event is about. Returns false if the event says too little.
fn sort(event: notify::Result<Event>, root: &Path, notes: &mut BTreeSet<NotePath>) -> bool {
    let event = match event {
        Ok(event) => event,
        Err(error) => {
            tracing::warn!(%error, "lost track of changes in the vault");
            return false;
        }
    };
    if event.need_rescan() {
        return false;
    }
    // Reading a file or changing only its permissions isn't a change.
    if matches!(
        event.kind,
        EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_))
    ) {
        return true;
    }
    let mut understood = true;
    for path in &event.paths {
        let Some(relative) = path.strip_prefix(root).ok().and_then(Path::to_str) else {
            understood = false;
            continue;
        };
        let relative = relative.replace(std::path::MAIN_SEPARATOR, "/");
        if relative.split('/').any(|part| part.starts_with('.')) {
            continue;
        }
        if let Ok(note) = NotePath::new(relative.as_str()) {
            notes.insert(note);
        } else if path.extension().is_none()
            || path.is_dir()
            || matches!(kind_by_name(&relative), Some(Kind::Image | Kind::Pdf))
        {
            // Probably a folder. If it was removed there is no way to ask. Or a picture or PDF
            // that a note shows.
            understood = false;
        }
    }
    understood
}
