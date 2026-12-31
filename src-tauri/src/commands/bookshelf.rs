//! The bookshelf in the Library, and where the user stopped in the books on it.

use quasar_core::bookshelf::{Bookshelf, Reading};
use tauri::{AppHandle, Runtime};

use super::{CommandResult, with_vault};

/// Returns nothing if the user never changed the bookshelf.
#[tauri::command]
pub async fn bookshelf<R: Runtime>(app: AppHandle<R>) -> CommandResult<Option<Bookshelf>> {
    with_vault(app, |workspace| workspace.store().bookshelf()).await
}

#[tauri::command]
pub async fn save_bookshelf<R: Runtime>(app: AppHandle<R>, shelf: Bookshelf) -> CommandResult<()> {
    with_vault(app, move |workspace| {
        workspace.store().save_bookshelf(&shelf)
    })
    .await
}

#[tauri::command]
pub async fn reading<R: Runtime>(app: AppHandle<R>) -> CommandResult<Vec<Reading>> {
    with_vault(app, |workspace| workspace.store().reading()).await
}

#[tauri::command]
pub async fn save_reading<R: Runtime>(app: AppHandle<R>, reading: Reading) -> CommandResult<()> {
    with_vault(app, move |workspace| {
        workspace.store().save_reading(&reading)
    })
    .await
}

#[cfg(test)]
mod tests {
    use ts_rs::TS;

    #[test]
    fn types_are_exported() {
        let config = ts_rs::Config::from_env();
        super::Bookshelf::export_all(&config).expect("writes the types");
        super::Reading::export_all(&config).expect("writes the types");
    }
}
