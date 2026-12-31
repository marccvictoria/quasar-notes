//! What Settings says about Quasar itself, and updating it.

use std::time::{SystemTime, UNIX_EPOCH};

use quasar_core::updates::LastCheck;
use semver::Version;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use super::app::wrap_up;
use super::{CommandError, CommandResult, blocking};
use crate::state::AppState;
use crate::updates::{self, Way};

/// Facts about this copy of Quasar and the computer. People copy them into bug reports, so
/// nothing here says who they are or where their notes are.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "camelCase")]
pub struct About {
    version: String,
    way: Way,
    /// Such as "Ubuntu 24.04.3 LTS".
    system: String,
    /// Such as "WebKitGTK 2.50.4".
    engine: String,
    last_check: Option<LastCheck>,
}

#[tauri::command]
pub async fn about<R: Runtime>(app: AppHandle<R>) -> CommandResult<About> {
    let handle = app.clone();
    blocking(app, move |state| {
        let current = &handle.package_info().version;
        let last_check = state.lock().settings.last_check.clone();
        let engine = if cfg!(windows) {
            "WebView2"
        } else {
            "WebKitGTK"
        };
        Ok(About {
            version: current.to_string(),
            way: Way::current(&handle),
            system: system(),
            engine: match tauri::webview_version() {
                Ok(version) => format!("{engine} {version}"),
                Err(_) => engine.to_owned(),
            },
            last_check: last_check.map(|check| LastCheck {
                // It may be installed by now.
                found: check
                    .found
                    .filter(|found| is_newer(&found.version, current)),
                ..check
            }),
        })
    })
    .await
}

fn is_newer(version: &str, current: &Version) -> bool {
    Version::parse(version).is_ok_and(|version| version > *current)
}

#[cfg(windows)]
fn system() -> String {
    let version = windows_version::OsVersion::current();
    // Windows 11 still calls itself 10.
    let name = if version.build >= 22000 { 11 } else { 10 };
    format!("Windows {name}, build {}", version.build)
}

#[cfg(not(windows))]
fn system() -> String {
    let release = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
    name_in(&release).unwrap_or("Linux").to_owned()
}

/// The name in the text of `/etc/os-release`.
#[cfg_attr(windows, allow(dead_code))]
fn name_in(release: &str) -> Option<&str> {
    let line = release
        .lines()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))?;
    Some(line.trim_matches(['"', '\''])).filter(|name| !name.is_empty())
}

/// Asks for a newer version and remembers the answer.
#[tauri::command]
pub async fn check_for_update<R: Runtime>(app: AppHandle<R>) -> CommandResult<LastCheck> {
    let found = updates::check(&app).await?;
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| CommandError::new("internal", error))?;
    let check = LastCheck {
        at: i64::try_from(at.as_millis()).unwrap_or_default(),
        found,
    };
    blocking(app, move |state| {
        let mut inner = state.lock();
        inner.settings.last_check = Some(check.clone());
        // Worth no message: then it only asks again sooner.
        if let Err(error) = inner.settings.save(&state.settings_file) {
            tracing::warn!(%error, "could not remember the search for updates");
        }
        Ok(check)
    })
    .await
}

#[tauri::command]
pub async fn download_update<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    updates::download(app).await
}

#[tauri::command]
pub async fn stop_update<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    app.state::<AppState>().updates.stop();
    Ok(())
}

/// Installs what was downloaded and starts again. The interface has saved everything by then.
#[tauri::command]
pub async fn install_update<R: Runtime>(app: AppHandle<R>) -> CommandResult<()> {
    wrap_up(app.clone()).await?;
    let handle = app.clone();
    blocking(app, move |_| updates::install(&handle)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_system_by_name() {
        let text = "ID=ubuntu\nPRETTY_NAME=\"Ubuntu 24.04.3 LTS\"\n";
        assert_eq!(name_in(text), Some("Ubuntu 24.04.3 LTS"));
        assert_eq!(name_in("PRETTY_NAME=\"\"\nID=x"), None);
        assert_eq!(name_in(""), None);
    }

    #[test]
    fn compares_versions_as_numbers() {
        let current = Version::new(0, 9, 0);
        assert!(is_newer("0.10.0", &current));
        for version in ["0.9.0", "0.8.12", "0.9.0-beta", "newest", ""] {
            assert!(!is_newer(version, &current), "{version}");
        }
    }
}
