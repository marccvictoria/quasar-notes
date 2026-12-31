//! What the app keeps in memory: settings and the open vault.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use quasar_core::Workspace;
use quasar_core::blocks::Known;
use quasar_core::preferences::Settings;
use quasar_core::watch::{Change, Watcher};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::commands::transfer::Transfer;
use crate::guard::Running;
use crate::player::Player;
use crate::updates::Updates;

/// Sent when the user closes the window, so that the interface can save first.
const CLOSING: &str = "closing";
/// Sent when notes or folders changed outside Quasar.
const CHANGED: &str = "vault-changed";
const BETWEEN_BACKUP_CHECKS: Duration = Duration::from_secs(60 * 60);

/// Shared by all commands.
#[derive(Debug)]
pub struct AppState {
    pub data: PathBuf,
    pub cache: PathBuf,
    pub settings_file: PathBuf,
    /// The user's documents folder, if the system has one.
    pub documents: Option<PathBuf>,
    /// Only used to shorten paths on screen.
    pub home: Option<PathBuf>,
    /// True while the interface is saving before the window closes.
    closing: AtomicBool,
    /// Interactive blocks that may run by themselves.
    known: Mutex<Known>,
    /// Has a lock of its own, because a frame loading its page must not wait for the disk.
    pub running: Running,
    /// Imports and exports. Apart from the rest, so that they can be stopped while they run.
    pub transfer: Transfer,
    pub updates: Updates,
    /// Plays videos in the window.
    pub player: Player,
    /// True between pressing Record and the system's question about the microphone.
    microphone: AtomicBool,
    inner: Mutex<Inner>,
}

#[derive(Debug)]
pub struct Inner {
    pub settings: Settings,
    pub open: Option<Open>,
    /// Folders the user chose since the app started.
    pub allowed: HashSet<PathBuf>,
}

/// The open vault.
#[derive(Debug)]
pub struct Open {
    pub workspace: Workspace,
    /// Nothing if the system refused to watch. Then the vault is checked when the window
    /// gets focus.
    watcher: Option<Watcher>,
}

impl AppState {
    pub fn new(
        data: PathBuf,
        cache: PathBuf,
        config: PathBuf,
        documents: Option<PathBuf>,
        home: Option<PathBuf>,
        player: Player,
    ) -> Self {
        let settings_file = config.join("settings.json");
        Self {
            inner: Mutex::new(Inner {
                settings: Settings::load(&settings_file),
                open: None,
                allowed: HashSet::new(),
            }),
            known: Mutex::new(Known::load(data.join("blocks.json"))),
            data,
            cache,
            settings_file,
            documents,
            home,
            closing: AtomicBool::new(false),
            running: Running::default(),
            transfer: Transfer::default(),
            updates: Updates::default(),
            player,
            microphone: AtomicBool::new(false),
        }
    }

    /// Apart from the other state, because the window's own thread needs it after a crash and
    /// must not wait for a vault that is opening.
    pub fn known(&self) -> MutexGuard<'_, Known> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Asks the interface to save and close. Returns false if it was asked before and hasn't
    /// answered. Then the window should simply close, or a broken page could never be closed.
    pub fn ask_to_close<R: Runtime>(&self, app: &AppHandle<R>) -> bool {
        !self.closing.swap(true, Ordering::Relaxed) && app.emit(CLOSING, ()).is_ok()
    }

    pub fn allow_microphone(&self, once: bool) {
        self.microphone.store(once, Ordering::Relaxed);
    }

    /// Uses up the permission, so that nothing else can.
    pub fn take_microphone(&self) -> bool {
        self.microphone.swap(false, Ordering::Relaxed)
    }

    pub fn answer_close(&self) {
        self.closing.store(false, Ordering::Relaxed);
    }

    /// A panic elsewhere doesn't make this data wrong: files and databases change in single
    /// steps. So the lock stays usable after one.
    pub fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Open {
    pub fn new<R: Runtime>(workspace: Workspace, app: &AppHandle<R>) -> Self {
        let handle = app.clone();
        let root = workspace.vault().root().to_owned();
        let watcher = Watcher::start(workspace.vault(), move |change| {
            let state = handle.state::<AppState>();
            let mut inner = state.lock();
            // Events can still arrive just after another vault was opened.
            let Some(open) = inner
                .open
                .as_mut()
                .filter(|open| open.workspace.vault().root() == root)
            else {
                return;
            };
            if open.catch_up(&change) {
                let _ = handle.emit(CHANGED, ());
            }
        });
        Self {
            workspace,
            watcher: watcher
                .inspect_err(
                    |error| tracing::warn!(%error, "changes will show when the window gets focus"),
                )
                .ok(),
        }
    }

    /// Returns true if there is something new to show.
    fn catch_up(&mut self, change: &Change) -> bool {
        match self.take_in(change) {
            Ok(new) => new,
            Err(error) => {
                tracing::error!(%error, "could not take in changes to the vault");
                false
            }
        }
    }

    fn take_in(&mut self, change: &Change) -> quasar_core::Result<bool> {
        let Change::Notes(notes) = change else {
            self.workspace.refresh()?;
            // Folders aren't in the index, so a changed one can't be told apart here.
            return Ok(true);
        };
        if !self.workspace.refresh_some(notes)?.is_empty() {
            return Ok(true);
        }
        // Quasar's own saves end up here and need no news. A file it can't read isn't in the
        // index, but the sidebar shows it.
        for note in notes {
            if self.workspace.index().note(note)?.is_none() {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// Called when the window gets focus. Only does something if the vault can't be watched.
pub fn check_unwatched<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut inner = state.lock();
        if let Some(open) = inner.open.as_mut().filter(|open| open.watcher.is_none())
            && open.catch_up(&Change::Everything)
        {
            let _ = app.emit(CHANGED, ());
        }
    });
}

/// Backs up the review history every hour that something was reviewed.
pub fn back_up_hourly<R: Runtime>(app: &AppHandle<R>) -> std::io::Result<()> {
    let app = app.clone();
    std::thread::Builder::new()
        .name("backup".to_owned())
        .spawn(move || {
            loop {
                std::thread::sleep(BETWEEN_BACKUP_CHECKS);
                let state = app.state::<AppState>();
                let inner = state.lock();
                if let Some(Err(error)) = inner
                    .open
                    .as_ref()
                    .map(|open| open.workspace.snapshot_if_due())
                {
                    tracing::warn!(%error, "could not back up the review history");
                }
            }
        })
        .map(drop)
}
