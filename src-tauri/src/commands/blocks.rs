//! Interactive blocks: whether they may run, and what they saved.

use quasar_core::blocks::Standing;
use tauri::{AppHandle, Runtime};

use super::{CommandError, CommandResult, blocking, with_vault};
use crate::guard;

/// Larger than any page a person writes. A page is kept in memory until its frame loads it.
const LARGEST_PAGE: usize = 8 * 1024 * 1024;

/// Whether a block with exactly this code may run by itself.
#[tauri::command]
pub async fn block_standing<R: Runtime>(
    app: AppHandle<R>,
    code: String,
) -> CommandResult<Standing> {
    blocking(app, move |state| Ok(state.known().standing(&code))).await
}

/// Gets a block's page ready and returns the name its frame loads it by.
///
/// `asked` says that the user pressed Run. Without it, only code that ran here before may run.
#[tauri::command]
pub async fn run_block<R: Runtime>(
    app: AppHandle<R>,
    code: String,
    page: String,
    asked: bool,
) -> CommandResult<String> {
    let handle = app.clone();
    blocking(app, move |state| {
        if page.len() > LARGEST_PAGE {
            return Err(CommandError::new("too_large", "the block is too large"));
        }
        let mut known = state.known();
        if asked {
            if let Err(error) = known.allow(&code) {
                // It still runs. It only asks again next time.
                tracing::warn!(%error, "could not remember that a block ran");
            }
        } else if known.standing(&code) != Standing::Ran {
            return Err(CommandError::new("not_allowed", "this code never ran here"));
        }
        drop(known);
        Ok(guard::start(&handle, &state.running, code, page))
    })
    .await
}

/// Says that a block's frame is gone.
#[tauri::command]
pub async fn end_block<R: Runtime>(app: AppHandle<R>, run: String) -> CommandResult<()> {
    blocking(app, move |state| {
        state.running.end(&run);
        Ok(())
    })
    .await
}

/// What a block saved, as JSON.
#[tauri::command]
pub async fn block_state<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> CommandResult<Option<String>> {
    with_vault(app, move |workspace| workspace.store().block_state(&id)).await
}

#[tauri::command]
pub async fn save_block_state<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    data: String,
) -> CommandResult<()> {
    with_vault(app, move |workspace| {
        workspace.store().save_block_state(&id, &data)
    })
    .await
}

#[cfg(test)]
mod tests {
    use ts_rs::TS;

    #[test]
    fn types_are_exported() {
        super::Standing::export_all(&ts_rs::Config::from_env()).expect("writes the types");
    }
}
