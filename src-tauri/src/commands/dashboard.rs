//! The dashboard's blocks and the links its constellation draws.

use quasar_core::dashboard::Block;
use tauri::{AppHandle, Runtime};

use super::{CommandResult, with_vault};

/// Returns nothing if the user never changed the dashboard.
#[tauri::command]
pub async fn dashboard<R: Runtime>(app: AppHandle<R>) -> CommandResult<Option<Vec<Block>>> {
    with_vault(app, |workspace| workspace.store().dashboard()).await
}

#[tauri::command]
pub async fn save_dashboard<R: Runtime>(
    app: AppHandle<R>,
    blocks: Vec<Block>,
) -> CommandResult<()> {
    with_vault(app, move |workspace| {
        workspace.store().save_dashboard(&blocks)
    })
    .await
}

/// Pairs of notes with a link between them, each pair once.
#[tauri::command]
pub async fn connections<R: Runtime>(app: AppHandle<R>) -> CommandResult<Vec<(String, String)>> {
    with_vault(app, |workspace| {
        let pairs = workspace.index().connections()?;
        Ok(pairs
            .into_iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use ts_rs::TS;

    #[test]
    fn types_are_exported() {
        super::Block::export_all(&ts_rs::Config::from_env()).expect("writes the types");
    }
}
