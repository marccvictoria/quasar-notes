//! Newer versions of Quasar, from its page on GitHub.
//!
//! Only this asks for them, and only after the user pressed the button or turned on the daily
//! check. The window can't name a version, an address or a file. An update has to be signed with
//! Quasar's key, for exactly the version it says it is. See docs/SECURITY.md.

use std::fmt;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use quasar_core::updates::ReleaseNotes;
use serde::Serialize;
use tauri::utils::config::BundleType;
use tauri::utils::platform::bundle_type;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::commands::{CommandError, CommandResult};
use crate::state::AppState;

/// Sent while an update downloads.
const PROGRESS: &str = "update-progress";
const ANSWER_WITHIN: Duration = Duration::from_secs(20);
/// How long a download may stand still. It has no limit in all, because the `AppImage` is large.
const STALLED_AFTER: Duration = Duration::from_secs(30);

/// How Quasar was installed, which decides who can replace it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub enum Way {
    Installer,
    AppImage,
    /// From a package, which the system's own tools have to replace. Also anything unknown.
    Package,
}

impl Way {
    pub fn current<R: Runtime>(app: &AppHandle<R>) -> Self {
        #[cfg(feature = "e2e")]
        match std::env::var("QUASAR_E2E_WAY").as_deref() {
            Ok("installer") => return Self::Installer,
            Ok("appImage") => return Self::AppImage,
            _ => {}
        }
        #[cfg(target_os = "linux")]
        let is_image = app.env().appimage.is_some();
        #[cfg(not(target_os = "linux"))]
        let is_image = {
            let _ = app;
            false
        };
        match bundle_type() {
            Some(BundleType::Nsis) => Self::Installer,
            // Unpacked, there is no file to replace.
            Some(BundleType::AppImage) if is_image => Self::AppImage,
            _ => Self::Package,
        }
    }

    /// Its name in `latest.json`, which `scripts/release.mjs` writes.
    const fn target(self) -> &'static str {
        match self {
            Self::Installer => "windows-x86_64-nsis",
            Self::AppImage => "linux-x86_64-appimage",
            Self::Package => "linux-x86_64-deb",
        }
    }
}

/// How much of an update has arrived, in bytes.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct UpdateProgress {
    #[cfg_attr(test, ts(type = "number"))]
    done: u64,
    /// 0 if the server didn't say.
    #[cfg_attr(test, ts(type = "number"))]
    total: u64,
}

/// An update that was found, and its file once it is here.
#[derive(Default)]
pub struct Updates {
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    stop: Mutex<Option<Box<dyn Fn() + Send>>>,
}

impl fmt::Debug for Updates {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Updates").finish_non_exhaustive()
    }
}

fn hold<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Updates {
    /// Ends a download. Nothing of it is kept.
    pub fn stop(&self) {
        if let Some(stop) = hold(&self.stop).take() {
            stop();
        }
    }
}

fn no_connection(error: impl ToString) -> CommandError {
    let error = CommandError::new("no_connection", error);
    tracing::warn!(?error, "could not ask for updates");
    error
}

/// Asks for the newest version. Returns nothing if this is it.
async fn look<R: Runtime>(app: &AppHandle<R>) -> CommandResult<Option<Update>> {
    let builder = app
        .updater_builder()
        .target(Way::current(app).target())
        .timeout(ANSWER_WITHIN)
        .configure_client(|client| client.read_timeout(STALLED_AFTER));
    #[cfg(feature = "e2e")]
    let builder = match (
        std::env::var("QUASAR_E2E_UPDATES"),
        std::env::var("QUASAR_E2E_UPDATE_KEY"),
    ) {
        (Ok(address), Ok(key)) => builder
            .pubkey(key)
            .endpoints(vec![address.parse().map_err(no_connection)?])
            .map_err(no_connection)?,
        // Tests never ask GitHub.
        _ => return Err(no_connection("no server for updates")),
    };
    let updater = builder.build().map_err(no_connection)?;
    updater.check().await.map_err(|error| {
        use tauri_plugin_updater::Error;
        match error {
            Error::Network(_) | Error::Reqwest(_) => no_connection(error),
            // GitHub answered, but not with a release that says what this needs.
            _ => {
                tracing::warn!(%error, "the newest release says nothing about updates");
                CommandError::new("no_release", error)
            }
        }
    })
}

/// Asks for a newer version and returns what changed in it.
pub async fn check<R: Runtime>(app: &AppHandle<R>) -> CommandResult<Option<ReleaseNotes>> {
    Ok(look(app).await?.map(|update| {
        let notes = update.raw_json.get("release").cloned();
        let notes: ReleaseNotes = notes
            .and_then(|notes| serde_json::from_value(notes).ok())
            .unwrap_or_default();
        ReleaseNotes {
            version: update.version,
            ..notes
        }
        .trimmed()
    }))
}

/// Downloads the newest version and checks its signature. Fails with `stopped` after
/// [`Updates::stop`].
pub async fn download<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    if Way::current(&app) == Way::Package {
        return Err(CommandError::new(
            "not_allowed",
            "a package is replaced by the system's own tools",
        ));
    }
    let state = app.state::<AppState>();
    state.updates.stop();
    *hold(&state.updates.ready) = None;
    let handle = app.clone();
    let work = tauri::async_runtime::spawn(async move {
        let update = look(&handle).await?;
        let mut update = update.ok_or_else(|| CommandError::new("not_found", "nothing newer"))?;
        update.timeout = None;
        let (mut done, mut shown) = (0, None);
        let bytes = update
            .download(
                |piece, total| {
                    done += piece as u64;
                    let total = total.unwrap_or(0);
                    // Once for each hundredth is as fine as the bar can show.
                    let part = (done * 100).checked_div(total);
                    if part.is_none() || part != shown {
                        shown = part;
                        let _ = handle.emit(PROGRESS, UpdateProgress { done, total });
                    }
                },
                || {},
            )
            .await
            .map_err(|error| {
                use tauri_plugin_updater::Error;
                tracing::warn!(%error, "an update could not be downloaded");
                match error {
                    Error::Network(_) | Error::Reqwest(_) => {
                        CommandError::new("no_connection", error)
                    }
                    // Its signature doesn't fit.
                    _ => CommandError::new("bad_update", error),
                }
            })?;
        *hold(&handle.state::<AppState>().updates.ready) = Some((update, bytes));
        Ok(())
    });
    let stop = work.inner().abort_handle();
    *hold(&state.updates.stop) = Some(Box::new(move || stop.abort()));
    work.await.unwrap_or_else(|error| {
        // Only `stop` ends it early.
        Err(CommandError::new("stopped", error))
    })
}

/// Replaces Quasar with the version that was downloaded and starts it. Only returns if that failed.
pub fn install<R: Runtime>(app: &AppHandle<R>) -> CommandResult<()> {
    let state = app.state::<AppState>();
    let ready = hold(&state.updates.ready).take();
    let Some((update, bytes)) = ready else {
        return Err(CommandError::new("not_found", "no update is ready"));
    };
    // On Windows, this starts the installer and ends the program.
    if let Err(error) = update.install(&bytes) {
        tracing::warn!(%error, "an update could not be installed");
        *hold(&state.updates.ready) = Some((update, bytes));
        return Err(CommandError::new("not_installed", error));
    }
    app.request_restart();
    Ok(())
}
