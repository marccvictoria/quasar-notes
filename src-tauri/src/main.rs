//! Quasar's desktop shell. It opens the window and connects it to `quasar-core`.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod guard;
mod player;
mod protocols;
mod state;
mod updates;
mod webview;
mod youtube;

use std::time::Duration;

use state::AppState;
use tauri::utils::config::Csp;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder, Wry};

/// Refuses the camera, location and everything else a page can ask for. The microphone is
/// allowed once each time the user starts a recording, because the question doesn't say
/// which frame it came from.
fn permit(state: &AppState, kind: &PermissionKind) -> PermissionResponse {
    if matches!(kind, PermissionKind::Microphone) && state.take_microphone() {
        return PermissionResponse::Allow;
    }
    PermissionResponse::Deny
}

/// Lets the window show the player's page. Its port is only known now.
fn allow_player(config: &mut tauri::Config, player: &player::Player) {
    if let (Some(origin), Some(Csp::DirectiveMap(policy))) =
        (player.origin(), config.app.security.csp.as_mut())
        && let Some(frames) = policy.get_mut("default-src")
    {
        frames.push(origin);
    }
}

#[cfg(not(feature = "e2e"))]
fn app_state(app: &AppHandle, player: player::Player) -> tauri::Result<AppState> {
    let paths = app.path();
    Ok(AppState::new(
        paths.app_data_dir()?,
        paths.app_cache_dir()?,
        paths.app_config_dir()?,
        paths.document_dir().ok(),
        paths.home_dir().ok(),
        player,
    ))
}

/// Tests get folders of their own, so they never touch the user's settings or history.
#[cfg(feature = "e2e")]
fn app_state(_app: &AppHandle, player: player::Player) -> tauri::Result<AppState> {
    let home = std::env::var_os("QUASAR_E2E_HOME").map_or_else(std::env::temp_dir, Into::into);
    Ok(AppState::new(
        home.join("data"),
        home.join("cache"),
        home.join("config"),
        Some(home.join("documents")),
        Some(home),
        player,
    ))
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Opens the window. On Windows, Edge can still refuse while the last one ends. Trying again
/// starts a new one.
fn open_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let config = app.config().app.windows.first();
    let config = config.ok_or(tauri::Error::WindowNotFound)?;
    #[cfg(windows)]
    webview::wait_for_last(app);
    let tries = if cfg!(windows) { 20 } else { 1 };
    retry(tries, Duration::from_millis(250), || {
        WebviewWindowBuilder::from_config(app, config)?.build()
    })
}

/// Runs `act` until it works, `tries` times at most, and returns its last answer.
fn retry<T, E: std::fmt::Display>(
    tries: u32,
    pause: Duration,
    mut act: impl FnMut() -> Result<T, E>,
) -> Result<T, E> {
    for tried in 1..tries {
        match act() {
            Err(error) => tracing::warn!(%error, tried, "the window didn't open, trying again"),
            done => {
                if tried > 1 {
                    tracing::info!(tried, "the window opened after trying again");
                }
                return done;
            }
        }
        std::thread::sleep(pause);
    }
    act()
}

/// Every command, plus any given here.
macro_rules! handler {
    ($($extra:path),*) => {
        tauri::generate_handler![
            commands::app::start,
            commands::app::save_preferences,
            commands::app::pick_folder,
            commands::app::create_vault,
            commands::app::open_vault,
            commands::app::forget_vault,
            commands::app::open_link,
            commands::app::close_window,
            commands::app::keep_open,
            commands::updates::about,
            commands::updates::check_for_update,
            commands::updates::download_update,
            commands::updates::stop_update,
            commands::updates::install_update,
            commands::vault::vault,
            commands::vault::save_session,
            commands::vault::read_note,
            commands::vault::save_note,
            commands::vault::settle_conflict,
            commands::vault::put_back,
            commands::vault::follow_link,
            commands::vault::name_for_link,
            commands::vault::search,
            commands::vault::create_note,
            commands::vault::retitle_note,
            commands::vault::move_note,
            commands::vault::rename_note,
            commands::vault::set_stage,
            commands::vault::create_folder,
            commands::vault::rename_folder,
            commands::vault::set_order,
            commands::vault::trash,
            commands::vault::trashed,
            commands::vault::restore,
            commands::vault::empty_trash,
            commands::vault::reveal,
            commands::review::reviews,
            commands::review::flashcards,
            commands::review::review_card,
            commands::review::finish_test,
            commands::dashboard::dashboard,
            commands::dashboard::save_dashboard,
            commands::dashboard::connections,
            commands::blocks::block_standing,
            commands::blocks::run_block,
            commands::blocks::end_block,
            commands::blocks::block_state,
            commands::blocks::save_block_state,
            commands::attachments::find_picture,
            commands::attachments::picture,
            commands::attachments::attach,
            commands::attachments::attach_files,
            commands::library::library,
            commands::library::add_to_library,
            commands::library::add_library_files,
            commands::library::update_library_item,
            commands::library::remove_from_library,
            commands::library::library_file,
            commands::library::library_cover,
            commands::library::save_library_cover,
            commands::bookshelf::bookshelf,
            commands::bookshelf::save_bookshelf,
            commands::bookshelf::reading,
            commands::bookshelf::save_reading,
            commands::library::follow_library_link,
            commands::library::library_links,
            commands::library::color_passage,
            commands::library::find_library_file,
            commands::library::start_recording,
            commands::library::continue_recording,
            commands::library::finish_recording,
            commands::library::discard_recording,
            commands::library::video_details,
            commands::library::video_cover,
            commands::library::play_video,
            commands::library::stop_video,
            commands::transfer::choose_import,
            commands::transfer::import_clashes,
            commands::transfer::import_notes,
            commands::transfer::stop_transfer,
            commands::transfer::forget_import,
            commands::transfer::undo_import,
            commands::transfer::export_size,
            commands::transfer::export_vault,
            commands::transfer::show_export,
            commands::transfer::backups,
            commands::transfer::restore_backup,
            $($extra),*
        ]
    };
}

fn main() -> tauri::Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .init();
    let mut context = tauri::generate_context!();
    let player = player::Player::start();
    allow_player(context.config_mut(), &player);
    #[cfg(windows)]
    for window in &mut context.config_mut().app.windows {
        window.additional_browser_args = Some(webview::ARGUMENTS.to_owned());
        #[cfg(feature = "e2e")]
        if let Ok(port) = std::env::var("QUASAR_E2E_DEBUG_PORT") {
            // Edge ignores its driver's own way of asking for this when run as administrator.
            // GitHub's computers have no microphone, so Edge pretends to have one.
            window.additional_browser_args = Some(format!(
                "{} --remote-debugging-port={port} --use-fake-device-for-media-stream",
                webview::ARGUMENTS
            ));
        }
    }
    let builder = tauri::Builder::<Wry>::default();
    // Lets only the app's own page call native code. See docs/SECURITY.md.
    #[cfg(windows)]
    let builder = builder.invoke_system(include_str!("windows-calls.js"));
    // Two copies would write to the same databases. It has to be the first plugin. Tests
    // skip it, or they would only bring up the user's own window.
    #[cfg(not(feature = "e2e"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        show_window(app)
    }));

    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_uri_scheme_protocol(protocols::sandbox::SCHEME, |context, request| {
            let state = context.app_handle().state::<AppState>();
            protocols::sandbox::respond(&state.running, &request)
        })
        .on_permission_request(|webview, kind| {
            permit(&webview.app_handle().state::<AppState>(), &kind)
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(true) => state::check_unwatched(window.app_handle()),
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let app = window.app_handle();
                if app.state::<AppState>().ask_to_close(app) {
                    api.prevent_close();
                }
            }
            _ => {}
        })
        .setup(move |app| {
            app.manage(app_state(app.handle(), player)?);
            state::back_up_hourly(app.handle())?;
            webview::prepare(&open_window(app.handle())?)?;
            #[cfg(feature = "e2e")]
            {
                show_window(app.handle());
                app.add_capability(include_str!("../e2e-capability.json"))?;
            }
            Ok(())
        });

    #[cfg(not(feature = "e2e"))]
    let builder = builder.invoke_handler(handler!());
    #[cfg(feature = "e2e")]
    let builder = builder.invoke_handler(handler!(
        commands::e2e::e2e_trip,
        commands::e2e::e2e_trips,
        commands::e2e::e2e_close
    ));

    builder.run(context)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tries_again_until_it_works_or_the_tries_run_out() {
        let mut count = 0;
        let mut works_at = |at: u32| {
            count = 0;
            let answer = retry(3, Duration::ZERO, || {
                count += 1;
                if count == at { Ok(count) } else { Err(count) }
            });
            (answer, count)
        };
        assert_eq!(works_at(1), (Ok(1), 1));
        assert_eq!(works_at(3), (Ok(3), 3));
        assert_eq!(works_at(4), (Err(3), 3));
    }
}
