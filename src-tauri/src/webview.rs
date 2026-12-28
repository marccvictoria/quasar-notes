//! What Quasar needs from the system's web view beyond what Tauri offers. Linux and Windows
//! only: elsewhere, a block that freezes the window is not stopped.

#[cfg(not(windows))]
pub use everywhere::{ask, end_largest};
#[cfg(target_os = "linux")]
pub use linux::{memory, prepare, stop};

#[cfg(windows)]
pub use windows::{ARGUMENTS, ask, end_largest, memory, prepare, stop, wait_for_last};

#[cfg(not(any(target_os = "linux", windows)))]
pub use other::{memory, prepare, stop};

#[cfg(not(windows))]
mod everywhere {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use tauri::{AppHandle, Manager, Runtime};

    /// Sets `answered` once the page reacts. Its frames share its process, so they do too.
    pub fn ask<R: Runtime>(app: &AppHandle<R>, answered: Arc<AtomicBool>) {
        if let Some(window) = app.get_webview_window("main") {
            let _ =
                window.eval_with_callback("1", move |_| answered.store(true, Ordering::Relaxed));
        }
    }

    /// Blocks have no process of their own here, so there is none to end by itself.
    pub fn end_largest() -> bool {
        false
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::sync::{Mutex, PoisonError};
    use std::time::{Duration, Instant};

    use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
    use webkit2gtk::{CacheModel, SecurityManagerExt, SettingsExt, WebContextExt, WebViewExt};

    use crate::guard;
    use crate::protocols::sandbox;

    /// A block's page could contact any address with these, whatever its policy says.
    const LEAKS: [&str; 3] = ["LinkPreconnect", "LinkPreload", "LinkPrefetch"];

    /// Sets up the window's view before any block can run.
    pub fn prepare<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
        let app = window.app_handle().clone();
        window.with_webview(move |platform| {
            let view = platform.inner();
            if let Some(settings) = WebViewExt::settings(&view) {
                turn_off(&settings, &LEAKS);
                settings.set_enable_dns_prefetching(false);
                // A microphone that beeps, so the tests don't listen in on the real one.
                #[cfg(feature = "e2e")]
                settings.set_enable_mock_capture_devices(true);
            }
            let context = view.web_context();
            // The app's own files are in the program. Without this, whatever YouTube's player
            // loads would pile up on the disk.
            if let Some(context) = &context {
                context.set_cache_model(CacheModel::DocumentViewer);
            }
            // Blocks import libraries from the sandbox's address, and imports need this.
            if let Some(manager) = context.and_then(|c| c.security_manager()) {
                manager.register_uri_scheme_as_cors_enabled(sandbox::SCHEME);
            }
            view.connect_web_process_terminated(move |view, reason| {
                tracing::warn!(?reason, "the page's process ended");
                if guard::page_ended(&app) {
                    view.reload();
                }
            });
        })
    }

    /// Ends the page's process, even if it no longer reacts to anything.
    pub fn stop<R: Runtime>(app: &AppHandle<R>) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.with_webview(|platform| platform.inner().terminate_web_process());
        }
    }

    /// The Rust bindings lack these functions, though the library has had them since 2.42.
    #[allow(unsafe_code)]
    fn turn_off(settings: &webkit2gtk::Settings, names: &[&str]) {
        use std::ffi::CStr;
        use webkit2gtk::glib::translate::ToGlibPtr;
        use webkit2gtk_sys as ffi;

        // SAFETY: the list is ours until `unref`, and features and their names live as long as
        // the list. `settings` is a valid object for the whole call. GTK calls this on its
        // main thread, where web views must be used.
        unsafe {
            let features = ffi::webkit_settings_get_all_features();
            for i in 0..ffi::webkit_feature_list_get_length(features) {
                let feature = ffi::webkit_feature_list_get(features, i);
                let name = CStr::from_ptr(ffi::webkit_feature_get_identifier(feature));
                if names.iter().any(|n| name.to_bytes() == n.as_bytes()) {
                    ffi::webkit_settings_set_feature_enabled(settings.to_glib_none().0, feature, 0);
                }
            }
            ffi::webkit_feature_list_unref(features);
        }
    }

    struct Processes {
        found: Instant,
        ids: Vec<u32>,
    }
    static PROCESSES: Mutex<Option<Processes>> = Mutex::new(None);

    /// The bytes used by the page's process and the one that holds its files.
    pub fn memory() -> u64 {
        let mut processes = PROCESSES.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(known) = processes.as_ref()
            && known.found.elapsed() < Duration::from_secs(2)
        {
            let each: Option<Vec<u64>> = known.ids.iter().map(|&id| used_by(id)).collect();
            if let Some(each) = each.filter(|each| !each.is_empty()) {
                return each.iter().sum();
            }
        }
        let ids = web_processes(own_id());
        if ids.is_empty() {
            tracing::warn!("can't see the page's process, so its memory isn't limited");
        }
        let total = ids.iter().filter_map(|&id| used_by(id)).sum();
        *processes = Some(Processes {
            found: Instant::now(),
            ids,
        });
        total
    }

    /// This process as `/proc` names it. In a container, that can differ from what the process
    /// is told, and then none of its children would be found.
    fn own_id() -> u32 {
        std::fs::read_link("/proc/self")
            .ok()
            .and_then(|link| link.to_str()?.parse().ok())
            .unwrap_or_else(std::process::id)
    }

    fn used_by(id: u32) -> Option<u64> {
        let status = std::fs::read_to_string(format!("/proc/{id}/status")).ok()?;
        Some(used(&status))
    }

    /// Memory that was moved to the disk counts too.
    fn used(status: &str) -> u64 {
        status
            .lines()
            .filter(|line| line.starts_with("VmRSS:") || line.starts_with("VmSwap:"))
            .filter_map(|line| line.split_whitespace().nth(1)?.parse::<u64>().ok())
            .sum::<u64>()
            * 1024
    }

    /// WebKit's processes among the children of this one, however deep.
    fn web_processes(root: u32) -> Vec<u32> {
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return Vec::new();
        };
        let all: Vec<(u32, u32, String)> = entries
            .flatten()
            .filter_map(|entry| {
                let id = entry.file_name().to_str()?.parse().ok()?;
                let stat = std::fs::read_to_string(entry.path().join("stat")).ok()?;
                let (name, parent) = name_and_parent(&stat)?;
                Some((id, parent, name.to_owned()))
            })
            .collect();
        let mut family = vec![root];
        let mut found = Vec::new();
        while let Some(parent) = family.pop() {
            for (id, _, name) in all.iter().filter(|(_, p, _)| *p == parent) {
                family.push(*id);
                if name.starts_with("WebKit") {
                    found.push(*id);
                }
            }
        }
        found
    }

    /// The name is in brackets and can itself contain brackets and spaces.
    fn name_and_parent(stat: &str) -> Option<(&str, u32)> {
        let (start, end) = (stat.find('(')?, stat.rfind(')')?);
        let parent = stat.get(end + 1..)?.split_whitespace().nth(1)?;
        Some((stat.get(start + 1..end)?, parent.parse().ok()?))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn reads_the_systems_process_files() {
            assert_eq!(
                name_and_parent("42 (a (b) c) S 7 42 42 0"),
                Some(("a (b) c", 7))
            );
            assert_eq!(name_and_parent("broken"), None);
            let status = "Name:\tx\nVmRSS:\t  100 kB\nVmSwap:\t   20 kB\nVmPeak:\t 900 kB\n";
            assert_eq!(used(status), 120 * 1024);
            assert_eq!(own_id(), std::process::id());
            assert!(used_by(own_id()).unwrap() > 0);
            assert!(web_processes(std::process::id()).is_empty());
        }
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod windows {
    use std::cell::RefCell;
    use std::collections::{HashMap, HashSet};
    use std::io::ErrorKind;
    use std::path::Path;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::time::{Duration, Instant};

    use ::windows::Win32::Foundation::{CloseHandle, HANDLE};
    use ::windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use ::windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use ::windows::Win32::System::Threading::{
        OpenProcess, PROCESS_ACCESS_RIGHTS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
        TerminateProcess,
    };
    use ::windows::core::{Interface, PCWSTR, Result, w};
    use tauri::webview::PlatformWebview;
    use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_KIND,
        COREWEBVIEW2_PROCESS_KIND_RENDERER, ICoreWebView2, ICoreWebView2_4,
        ICoreWebView2Environment8, ICoreWebView2Frame2,
    };
    use webview2_com::{
        ExecuteScriptCompletedHandler, FrameCreatedEventHandler, FrameDestroyedEventHandler,
        ProcessFailedEventHandler,
    };

    use crate::guard;

    macro_rules! youtube_only {
        () => {
            "EXCLUDE localhost, EXCLUDE *.localhost, EXCLUDE 127.0.0.1, \
             EXCLUDE www.youtube-nocookie.com, EXCLUDE *.youtube.com, EXCLUDE *.ytimg.com, \
             EXCLUDE *.googlevideo.com, EXCLUDE *.ggpht.com, EXCLUDE *.gstatic.com, \
             EXCLUDE *.googleapis.com, EXCLUDE *.google.com"
        };
    }

    /// How the web view is started. A block could contact any address with
    /// `<link rel="preconnect">`, whatever its policy says, so no name can be looked up except
    /// those YouTube's player needs. The second rule is for computers behind a proxy, which
    /// looks names up itself. Calls between browsers follow no policy at all: the third setting
    /// allows them only through a proxy, and the rules keep them from finding one. The features are the ones Tauri turns off by default, because
    /// setting anything replaces its list.
    pub const ARGUMENTS: &str = concat!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
        " --dns-prefetch-disable",
        " --host-resolver-rules=\"MAP * ~NOTFOUND, ",
        youtube_only!(),
        "\" --host-rules=\"MAP * 0.0.0.0:1, ",
        youtube_only!(),
        "\" --webrtc-ip-handling-policy=disable_non_proxied_udp"
    );
    /// The process every other process of the web view belongs to.
    static BROWSER: AtomicU32 = AtomicU32::new(0);

    /// Waits until the Edge of the last Quasar has ended, which can take a moment after it
    /// closed. Windows runs one Edge for each app's data, so Quasar would join it. If it ends
    /// before it answers, no error comes back and the window stays empty for good.
    pub fn wait_for_last<R: Runtime>(app: &AppHandle<R>) {
        const LONGEST: Duration = Duration::from_secs(10);
        let Ok(data) = app.path().app_local_data_dir() else {
            return;
        };
        let lock = data.join("EBWebView").join("lockfile");
        let start = Instant::now();
        while in_use(&lock) {
            if start.elapsed() > LONGEST {
                tracing::warn!("the last window's Edge is still running, so this one may fail");
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let waited = start.elapsed();
        if waited > Duration::from_millis(40) {
            tracing::info!(?waited, "waited for the last window's Edge to end");
        }
    }

    /// Edge keeps this file open, and Windows deletes it when Edge ends. One that is left after
    /// a power cut belongs to nobody and can be deleted, while one in use can't.
    fn in_use(lock: &Path) -> bool {
        match std::fs::remove_file(lock) {
            Ok(()) => false,
            Err(error) => error.kind() != ErrorKind::NotFound,
        }
    }

    /// Sets up the window's view before any block can run.
    pub fn prepare<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
        let app = window.app_handle().clone();
        window.with_webview(move |platform| {
            if let Err(error) = watch(&platform, app) {
                tracing::error!(%error, "blocks that freeze the window can't be stopped");
            }
        })
    }

    fn watch<R: Runtime>(platform: &PlatformWebview, app: AppHandle<R>) -> Result<()> {
        // SAFETY: Tauri calls this on the thread the view belongs to, and `id` and `token`
        // outlive the calls that fill them.
        unsafe {
            let view = platform.controller().CoreWebView2()?;
            let mut id = 0;
            view.BrowserProcessId(&raw mut id)?;
            BROWSER.store(id, Ordering::Relaxed);
            let handler = ProcessFailedEventHandler::create(Box::new(move |view, event| {
                let (Some(view), Some(event)) = (view, event) else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                event.ProcessFailedKind(&raw mut kind)?;
                tracing::warn!(?kind, "a process of the page ended");
                // Edge may give a block a process of its own.
                let of_a_page = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED;
                if of_a_page {
                    // Frames of a process that ended may not say goodbye.
                    PAGES.take();
                    if guard::page_ended(&app) {
                        view.Reload()?;
                    }
                }
                Ok(())
            }));
            let mut token = 0;
            view.add_ProcessFailed(&handler, &raw mut token)?;
            follow_frames(&view.cast()?)
        }
    }

    /// Edge gives blocks a process of their own, so the page answers even if a block doesn't.
    /// Each one is asked by itself.
    #[derive(Default)]
    struct Pages {
        frames: HashMap<u32, ICoreWebView2Frame2>,
        named: u32,
        /// Who hasn't answered yet. The app's own page is number 0.
        waiting: HashSet<u32>,
        answered: Option<Arc<AtomicBool>>,
    }
    thread_local! {
        /// Only the window's thread may use frames.
        static PAGES: RefCell<Pages> = RefCell::default();
    }

    fn heard_from(id: u32) {
        PAGES.with_borrow_mut(|pages| {
            pages.waiting.remove(&id);
            if pages.waiting.is_empty()
                && let Some(answered) = pages.answered.take()
            {
                answered.store(true, Ordering::Relaxed);
            }
        });
    }

    fn follow_frames(view: &ICoreWebView2_4) -> Result<()> {
        let created = FrameCreatedEventHandler::create(Box::new(|_, event| {
            let Some(event) = event else { return Ok(()) };
            // SAFETY: Edge calls this on the window's thread, and `token` outlives the call.
            unsafe {
                let frame: ICoreWebView2Frame2 = event.Frame()?.cast()?;
                let id = PAGES.with_borrow_mut(|pages| {
                    pages.named += 1;
                    pages.frames.insert(pages.named, frame.clone());
                    pages.named
                });
                let gone = FrameDestroyedEventHandler::create(Box::new(move |_, _| {
                    PAGES.with_borrow_mut(|pages| pages.frames.remove(&id));
                    heard_from(id);
                    Ok(())
                }));
                let mut token = 0;
                frame.add_Destroyed(&gone, &raw mut token)
            }
        }));
        let mut token = 0;
        // SAFETY: `watch` runs on the window's thread, and `token` outlives the call.
        unsafe { view.add_FrameCreated(&created, &raw mut token) }
    }

    /// Sets `answered` once the page and every frame in it react.
    pub fn ask<R: Runtime>(app: &AppHandle<R>, answered: Arc<AtomicBool>) {
        const QUESTION: PCWSTR = w!("1");
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let _ = window.with_webview(move |platform| {
            let frames = PAGES.with_borrow_mut(|pages| {
                pages.waiting = pages.frames.keys().copied().chain([0]).collect();
                pages.answered = Some(answered);
                pages.frames.clone()
            });
            let answer = |id| {
                ExecuteScriptCompletedHandler::create(Box::new(move |_, _| {
                    heard_from(id);
                    Ok(())
                }))
            };
            // SAFETY: Tauri calls this on the window's thread.
            unsafe {
                let page: Result<ICoreWebView2> = platform.controller().CoreWebView2();
                if let Ok(page) = page {
                    let _ = page.ExecuteScript(QUESTION, &answer(0));
                }
                for (id, frame) in frames {
                    // A frame that can't be asked is on its way out.
                    if frame.ExecuteScript(QUESTION, &answer(id)).is_err() {
                        heard_from(id);
                    }
                }
            }
        });
    }

    /// Ends the processes of the page and its frames, even if they no longer react to anything.
    pub fn stop<R: Runtime>(app: &AppHandle<R>) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.with_webview(|platform| {
                if let Err(error) = end_pages(&platform) {
                    tracing::error!(%error, "can't end the page's process");
                }
            });
        }
    }

    fn end_pages(platform: &PlatformWebview) -> Result<()> {
        // SAFETY: as in `watch`. The view lists only its own processes.
        unsafe {
            let all = platform
                .environment()
                .cast::<ICoreWebView2Environment8>()?
                .GetProcessInfos()?;
            let mut count = 0;
            all.Count(&raw mut count)?;
            for at in 0..count {
                let process = all.GetValueAtIndex(at)?;
                let mut kind = COREWEBVIEW2_PROCESS_KIND::default();
                process.Kind(&raw mut kind)?;
                if kind != COREWEBVIEW2_PROCESS_KIND_RENDERER {
                    continue;
                }
                let mut id = 0;
                process.ProcessId(&raw mut id)?;
                // One may have ended by itself. The others still have to.
                if let Ok(process) = Process::open(id.cast_unsigned(), PROCESS_TERMINATE) {
                    let _ = TerminateProcess(process.0, 1);
                }
            }
        }
        Ok(())
    }

    /// Closes its handle when dropped.
    struct Process(HANDLE);

    impl Process {
        fn open(id: u32, access: PROCESS_ACCESS_RIGHTS) -> Result<Self> {
            // SAFETY: takes no pointers.
            unsafe { OpenProcess(access, false, id) }.map(Self)
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            // SAFETY: the handle is ours and nothing uses it after this.
            let _ = unsafe { CloseHandle(self.0) };
        }
    }

    /// Every process of the web view with its memory. Edge starts new ones all the time, so
    /// they are looked up every time.
    fn processes() -> Vec<(u32, u64)> {
        let ids = children(BROWSER.load(Ordering::Relaxed)).unwrap_or_default();
        if ids.is_empty() {
            tracing::warn!("can't see the page's process, so its memory isn't limited");
        }
        ids.into_iter()
            .filter_map(|id| Some((id, used_by(id)?)))
            .collect()
    }

    /// The bytes used by the web view's processes.
    pub fn memory() -> u64 {
        processes().iter().map(|&(_, used)| used).sum()
    }

    /// Ends the process that uses the most memory, and returns whether that worked. When memory
    /// is short the window's thread may take seconds to react, so this doesn't wait for it.
    pub fn end_largest() -> bool {
        let Some((id, _)) = processes().into_iter().max_by_key(|&(_, used)| used) else {
            return false;
        };
        Process::open(id, PROCESS_TERMINATE)
            // SAFETY: the handle is open until the end of the call.
            .and_then(|process| unsafe { TerminateProcess(process.0, 1) })
            .is_ok()
    }

    /// Memory that was moved to the disk counts too.
    fn used_by(id: u32) -> Option<u64> {
        let process = Process::open(id, PROCESS_QUERY_LIMITED_INFORMATION).ok()?;
        let mut used = PROCESS_MEMORY_COUNTERS_EX::default();
        let size = u32::try_from(size_of_val(&used)).ok()?;
        // SAFETY: the system takes the longer form in place of the shorter one and tells them
        // apart by the size, which is that of `used`.
        unsafe {
            GetProcessMemoryInfo(
                process.0,
                (&raw mut used).cast::<PROCESS_MEMORY_COUNTERS>(),
                size,
            )
        }
        .ok()?;
        Some(used.PrivateUsage as u64)
    }

    fn children(parent: u32) -> Result<Vec<u32>> {
        let mut found = Vec::new();
        if parent == 0 {
            return Ok(found);
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: u32::try_from(size_of::<PROCESSENTRY32W>()).unwrap_or_default(),
            ..Default::default()
        };
        // SAFETY: `entry` says how large it is and outlives the calls. `list` is closed on drop.
        unsafe {
            let list = Process(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?);
            let mut next = Process32FirstW(list.0, &raw mut entry);
            while next.is_ok() {
                if entry.th32ParentProcessID == parent {
                    found.push(entry.th32ProcessID);
                }
                next = Process32NextW(list.0, &raw mut entry);
            }
        }
        Ok(found)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_lock_is_in_use_until_its_owner_closes_it() {
            use std::os::windows::fs::OpenOptionsExt;

            let lock = std::env::temp_dir().join(format!("quasar-lock-{}", std::process::id()));
            assert!(!in_use(&lock));
            let owner = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .share_mode(0)
                .open(&lock)
                .unwrap();
            assert!(in_use(&lock));
            drop(owner);
            assert!(!in_use(&lock));
            assert!(!lock.exists());
        }

        #[test]
        fn sees_processes_and_their_memory() {
            let mut child = std::process::Command::new("ping")
                .args(["-n", "30", "127.0.0.1"])
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap();
            let found = children(std::process::id()).unwrap();
            let used = used_by(child.id());
            child.kill().unwrap();
            child.wait().unwrap();
            assert!(found.contains(&child.id()));
            assert!(used.unwrap() > 0);
            assert!(children(0).unwrap().is_empty());
        }
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
mod other {
    use tauri::{AppHandle, Runtime, WebviewWindow};

    pub fn prepare<R: Runtime>(_window: &WebviewWindow<R>) -> tauri::Result<()> {
        Ok(())
    }
    pub fn stop<R: Runtime>(_app: &AppHandle<R>) {}
    pub fn memory() -> u64 {
        0
    }
}
