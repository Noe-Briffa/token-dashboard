#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

#[cfg(windows)]
mod strip;

#[derive(Default)]
struct ServerState(Mutex<Option<Child>>);

#[derive(Default)]
struct QuitState(AtomicBool);

fn resource_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().resource_dir().map_err(|error| error.to_string())
}

fn app_root(app: &AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .ok_or_else(|| "Tauri project root unavailable".to_string())?
            .to_path_buf())
    } else {
        let resources = resource_dir(app)?;
        let unpacked = resources.join("_up_");
        if unpacked.join("src").exists() {
            Ok(unpacked)
        } else {
            Ok(resources)
        }
    }
}

fn node_runtime(app: &AppHandle) -> Result<PathBuf, String> {
    let resources = resource_dir(app)?;
    let root = app_root(app)?;
    [
        resources.join("runtime").join("node.exe"),
        root.join("runtime").join("node.exe"),
    ]
    .into_iter()
    .find(|path| path.exists())
    .ok_or_else(|| "Bundled Node runtime not found".to_string())
}

fn stop_server(app: &AppHandle) {
    let state = app.state::<ServerState>();
    let child = state.0.lock().expect("server state poisoned").take();
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
}

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct Preferences {
    launch: String,
    shortcut: String,
    monitor: bool,
    alerts: bool,
    predict: bool,
    anomalies: bool,
    automatic: bool,
    minimal: bool,
    screens: String,
    theme: String,
    accent: String,
    pinned: Option<(i32, i32)>,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            launch: "flyout".into(),
            shortcut: String::new(),
            monitor: false,
            alerts: false,
            predict: false,
            anomalies: false,
            automatic: false,
            minimal: false,
            screens: "all".into(),
            theme: "system".into(),
            accent: "blue".into(),
            pinned: None,
        }
    }
}

#[derive(Default)]
struct Desktop {
    prefs: Mutex<Preferences>,
    mode: Mutex<String>,
    origin: Mutex<String>,
    anchor: Mutex<Option<(i32, i32)>>,
    ready: AtomicBool,
    opening: AtomicBool,
    #[cfg(windows)]
    frame: Mutex<strip::Frame>,
    #[cfg(windows)]
    strip_dirty: AtomicBool,
    strip_visible: AtomicBool,
    #[cfg(windows)]
    strip_worker: std::sync::OnceLock<thread::Thread>,
}

fn prefs_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("dashboard.json"))
}

fn save_prefs(app: &AppHandle, prefs: &Preferences) -> Result<(), String> {
    let dest = prefs_path(app)?;
    let tmp = dest.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec(prefs).map_err(|e| e.to_string())?)
        .and_then(|_| std::fs::rename(tmp, dest))
        .map_err(|e| e.to_string())
}

fn remember_widget(window: &WebviewWindow) {
    let state = window.state::<Desktop>();
    if *state.mode.lock().unwrap() != "mini" {
        return;
    }
    if let Ok(p) = window.outer_position() {
        let mut prefs = state.prefs.lock().unwrap();
        prefs.pinned = Some((p.x, p.y));
        let _ = save_prefs(window.app_handle(), &prefs);
    }
}

fn clamp_axis(value: i32, origin: i32, extent: u32, length: u32) -> i32 {
    value.clamp(origin, origin + extent.saturating_sub(length) as i32)
}

fn strip_slot(left: i32, buttons: i32, scale: f64, width: i32) -> Option<i32> {
    // Ancrer le bord droit à Démarrer, même si les icônes se décalent vers la droite.
    let px = |v: f64| (v * scale).ceil() as i32;
    let end = buttons - px(8.);
    let preferred = if width <= px(184.) { width } else { px(286.) };
    let start = (end - preferred).max(left + px(112.));
    (start + width <= end).then_some(start)
}

fn is_strip(label: &str) -> bool {
    label == "strip"
        || label
            .strip_prefix("strip-")
            .is_some_and(|id| id.parse::<usize>().is_ok())
}

#[cfg(windows)]
fn taskbar_at(left: i32, top: i32, bottom: i32) -> windows_sys::Win32::Foundation::HWND {
    use std::ptr::null_mut;
    use windows_sys::{core::w, Win32::UI::WindowsAndMessaging::*};
    unsafe {
        for class in [w!("Shell_TrayWnd"), w!("Shell_SecondaryTrayWnd")] {
            let mut bar = null_mut();
            loop {
                bar = FindWindowExW(null_mut(), bar, class, null_mut());
                if bar.is_null() {
                    break;
                }
                let mut r = std::mem::zeroed();
                if GetWindowRect(bar, &mut r) != 0
                    && r.left == left
                    && r.top >= top
                    && r.top < bottom
                {
                    return bar;
                }
            }
        }
        null_mut()
    }
}

#[cfg(windows)]
fn bar_exposed(bar: windows_sys::Win32::Foundation::HWND, bottom: i32) -> bool {
    use windows_sys::Win32::{Foundation::POINT, UI::WindowsAndMessaging::*};
    unsafe {
        let mut r = std::mem::zeroed();
        if bar.is_null()
            || IsWindowVisible(bar) == 0
            || GetWindowRect(bar, &mut r) == 0
            || r.bottom > bottom + 1
        {
            return false;
        }
        // Plusieurs points hors du bandeau évitent de le masquer pour un simple menu.
        [1, 50, 98].iter().any(|pct| {
            let hit = WindowFromPoint(POINT {
                x: r.left + (r.right - r.left) * pct / 100,
                y: (r.top + r.bottom) / 2,
            });
            GetAncestor(hit, GA_ROOT) == bar
        })
    }
}

#[cfg(not(windows))]
fn align_strip(
    window: &WebviewWindow,
    monitor: &tauri::Monitor,
    _: &tauri::Monitor,
) -> tauri::Result<bool> {
    let area = monitor.work_area();
    let px = |v: f64| (v * monitor.scale_factor()).round() as i32;
    let minimal = window.state::<Desktop>().prefs.lock().unwrap().minimal;
    let width = px(if minimal { 184. } else { 286. }).min(area.size.width as i32);
    window.set_size(PhysicalSize::new(width as u32, px(56.) as u32))?;
    window.set_position(PhysicalPosition::new(
        area.position.x + px(8.),
        area.position.y + area.size.height as i32 - px(64.),
    ))?;
    Ok(true)
}

// En cas de débranchement, garder le choix enregistré pour le retour de l’écran.
fn select_screens<T>(mut monitors: Vec<T>, selection: &str) -> Vec<T> {
    if let Ok(index) = selection.parse::<usize>() {
        if index < monitors.len() {
            monitors.swap(0, index);
        }
        monitors.truncate(1);
    }
    monitors
}

#[cfg(windows)]
fn sync_monitor(app: &AppHandle) {
    use std::io::Write;
    let state = app.state::<Desktop>();
    let prefs = state.prefs.lock().unwrap().clone();
    let config = json!({
        "strip":state.strip_visible.load(Ordering::SeqCst),
        "visible":!matches!(state.mode.lock().unwrap().as_str(),"hidden"|"strip"|""),
        "monitor":prefs.monitor,"alerts":prefs.alerts,"predict":prefs.predict,"anomalies":prefs.anomalies
    });
    let server = app.state::<ServerState>();
    let mut child = server.0.lock().unwrap();
    if let Some(pipe) = child.as_mut().and_then(|c| c.stdin.as_mut()) {
        if writeln!(pipe, "{config}").is_err() {
            eprintln!("Serveur de quotas indisponible");
        }
    }
}

fn set_strip(app: &AppHandle, visible: bool) -> Result<(), String> {
    app.state::<Desktop>()
        .strip_visible
        .store(visible, Ordering::SeqCst);
    #[cfg(windows)]
    if visible {
        if let Some(worker) = app.state::<Desktop>().strip_worker.get() {
            worker.unpark();
        }
    }
    #[cfg(windows)]
    sync_monitor(app);
    #[cfg(not(windows))]
    for strip in app
        .webview_windows()
        .into_values()
        .filter(|w| is_strip(w.label()))
    {
        strip
            .eval(if visible {
                "window.tdShow?.('strip')"
            } else {
                "window.tdShow?.('hidden')"
            })
            .map_err(|e| e.to_string())?;
        if !visible {
            strip.hide().map_err(|e| e.to_string())?;
        }
        #[cfg(not(windows))]
        if visible {
            if let Some(m) = strip.primary_monitor().map_err(|e| e.to_string())? {
                align_strip(&strip, &m, &m).map_err(|e| e.to_string())?;
            }
            strip.show().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[test]
fn strip_keeps_clear_of_start() {
    assert_eq!(strip_slot(0, 600, 1.25, 358), Some(232));
    assert_eq!(strip_slot(0, 545, 1.25, 313), Some(177));
    assert_eq!(strip_slot(0, 628, 1., 250), Some(334));
    assert_eq!(strip_slot(0, 550, 1.25, 358), Some(182));
    assert_eq!(strip_slot(0, 571, 1.25, 313), Some(203));
    assert_eq!(strip_slot(0, 516, 1.25, 313), Some(148));
    assert_eq!(strip_slot(0, 413, 1., 250), Some(119));
    assert_eq!(strip_slot(-1920, -1507, 1., 250), Some(-1801));
    assert_eq!(strip_slot(0, 516, 1.25, 230), Some(276));
    assert_eq!(strip_slot(0, 463, 1.25, 313), Some(140));
    assert_eq!(strip_slot(0, 462, 1.25, 313), None);
    assert_eq!(strip_slot(0, 0, 1., 286), None);
}

fn place(window: &WebviewWindow, mode: &str) -> tauri::Result<()> {
    let state = window.state::<Desktop>();
    let pinned = state
        .prefs
        .lock()
        .unwrap()
        .pinned
        .filter(|_| mode == "mini");
    let anchor = *state.anchor.lock().unwrap();
    let monitor = match pinned.or(anchor) {
        Some((x, y)) => window.monitor_from_point(x as f64, y as f64)?,
        None => window.current_monitor()?,
    }
    .or(window.primary_monitor()?);
    let Some(monitor) = monitor else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as i32;
    let (w, h) = match mode {
        "side" => (320., 494.),
        "mini" => (248., 88.),
        "analysis" => (880., 556.),
        _ => (332., 278.),
    };
    let full = mode == "analysis";
    let x = area.position.x;
    let y = area.position.y;
    let aw = area.size.width;
    let ah = area.size.height;
    let pad = px(12.);
    let width = px(w).min(aw as i32 - 2 * pad).max(1);
    let height = px(h)
        .min(ah as i32 - if full { px(70.) } else { 2 * pad })
        .max(1);
    if window.is_maximized()? {
        window.unmaximize()?;
    }
    if window.is_minimized()? {
        window.unminimize()?;
    }
    window.set_min_size(None::<PhysicalSize<u32>>)?;
    window.set_resizable(full)?;
    window.set_decorations(full)?;
    window.set_skip_taskbar(!full)?;
    window.set_always_on_top(!full)?;
    #[cfg(windows)]
    window.set_shadow(true)?;
    let (left, top) = if full {
        (
            x + (aw as i32 - width) / 2,
            y + (ah as i32 - height - px(36.)) / 2,
        )
    } else if mode == "mini" {
        pinned.unwrap_or((x + aw as i32 - width - pad, y + pad))
    } else {
        let near = anchor
            .map(|p| p.0 - width / 2)
            .unwrap_or(x + aw as i32 - width - pad);
        (
            near.clamp(x + pad, (x + aw as i32 - width - pad).max(x + pad)),
            y + ah as i32 - height - pad,
        )
    };
    window.set_position(PhysicalPosition::new(
        clamp_axis(left, x, aw, width as u32),
        clamp_axis(top, y, ah, height as u32),
    ))?;
    window.set_size(PhysicalSize::new(width as u32, height as u32))?;
    if full {
        window.set_min_size(Some(PhysicalSize::new(
            width.min(px(460.)) as u32,
            height.min(px(350.)) as u32,
        )))?;
    }
    Ok(())
}

// Older WebView2 runtimes can keep their default policy. Hidden pages still
// need to handle quota alerts and signed updates, so do not suspend JavaScript.
#[cfg(windows)]
fn memory_target(window: &WebviewWindow, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;
    let _ = window.with_webview(move |webview| unsafe {
        if let Ok(core) = webview
            .controller()
            .CoreWebView2()
            .and_then(|v| v.cast::<ICoreWebView2_19>())
        {
            let _ = core.SetMemoryUsageTargetLevel(if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            });
        }
    });
}

fn show_mode(app: &AppHandle, mode: &str) -> Result<(), String> {
    if !matches!(
        mode,
        "flyout" | "side" | "mini" | "strip" | "analysis" | "hidden"
    ) {
        return Err("Vue inconnue".into());
    }
    let state = app.state::<Desktop>();
    let url = state.origin.lock().unwrap().clone();
    if url.is_empty() {
        *state.mode.lock().unwrap() = mode.into();
        return Ok(());
    }
    if mode == "strip" {
        set_strip(app, true)?;
        return show_mode(app, "hidden");
    }
    let existing = app.get_webview_window("main");
    if existing.is_none() || !state.ready.load(Ordering::SeqCst) {
        *state.mode.lock().unwrap() = mode.into();
        #[cfg(windows)]
        sync_monitor(app);
        if mode != "hidden" && existing.is_none() && !state.opening.swap(true, Ordering::SeqCst) {
            let handle = app.clone();
            thread::spawn(move || {
                if let Err(e) = open_window(&handle, &url) {
                    eprintln!("Ouverture du tableau de bord impossible : {e}");
                }
                handle
                    .state::<Desktop>()
                    .opening
                    .store(false, Ordering::SeqCst);
            });
        }
        return Ok(());
    }
    let Some(window) = existing else {
        return Ok(());
    };
    remember_widget(&window);
    let previous = std::mem::replace(&mut *state.mode.lock().unwrap(), mode.into());
    #[cfg(windows)]
    if mode != previous {
        sync_monitor(app);
        memory_target(&window, mode == "hidden");
    }
    let result = (|| -> tauri::Result<()> {
        if mode != "hidden" && (previous != mode || mode == "side") {
            place(&window, mode)?;
        }
        window.eval(format!("window.tdShow?.('{mode}')"))?;
        if mode == "hidden" {
            window.hide()?;
        } else {
            if window.is_minimized()? {
                window.unminimize()?;
            }
            window.show()?;
            window.set_focus()?;
        }
        Ok(())
    })();
    result.map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn build_strip(app: &AppHandle, parsed: &url::Url, label: &str) -> Result<WebviewWindow, String> {
    let strip_origin = parsed.origin();
    let page = parsed.join("/strip.html").map_err(|e| e.to_string())?;
    let strip_builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(page));
    let strip = strip_builder
        .title("Token Dashboard · Bandeau")
        .visible(false)
        .focused(false)
        .decorations(false)
        .resizable(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .inner_size(286., 48.)
        .on_navigation(move |next| next.origin() == strip_origin && next.path() == "/strip.html")
        .initialization_script("window.tdNative=true;window.tdStrip=true;")
        .build()
        .map_err(|e| e.to_string())?;
    let owner = app.clone();
    strip.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if !owner.state::<QuitState>().0.load(Ordering::SeqCst) {
                api.prevent_close();
                let _ = set_strip(&owner, false);
            }
        }
    });
    Ok(strip)
}

fn open_window(app: &AppHandle, url: &str) -> Result<(), String> {
    let parsed = url.parse::<url::Url>().map_err(|e| e.to_string())?;
    if parsed.scheme() != "http" || parsed.host_str() != Some("127.0.0.1") {
        return Err("Serveur local attendu".into());
    }
    let origin = parsed.origin();
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed));
    #[cfg(windows)]
    let builder = builder.transparent(true);
    let window = builder
        .title("Token Dashboard")
        .visible(false)
        .inner_size(332., 278.)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .shadow(true)
        .on_navigation(move |next| next.origin() == origin && next.path() == "/")
        .initialization_script(if cfg!(windows) {
            "window.tdNative=true;window.tdWin32=true;"
        } else {
            "window.tdNative=true;"
        })
        .build()
        .map_err(|e| e.to_string())?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if !handle.state::<QuitState>().0.load(Ordering::SeqCst) {
                api.prevent_close();
                let _ = show_mode(&handle, "hidden");
            }
        }
    });
    Ok(())
}

fn change_preference(app: &AppHandle, key: &str, v: Value) -> Result<(), String> {
    let state = app.state::<Desktop>();
    let mut prefs = state.prefs.lock().unwrap().clone();
    let value = v.as_str().unwrap_or("");
    let flag = || v.as_bool().ok_or("Valeur invalide");
    match key {
        "launch"
            if matches!(
                value,
                "flyout" | "side" | "mini" | "strip" | "analysis" | "hidden"
            ) =>
        {
            prefs.launch = value.into()
        }
        "theme" if matches!(value, "system" | "light" | "dark") => prefs.theme = value.into(),
        "accent" if matches!(value, "blue" | "orange" | "violet") => prefs.accent = value.into(),
        "automatic" => prefs.automatic = flag()?,
        "minimal" => prefs.minimal = flag()?,
        "screens" if value == "all" || value.parse::<usize>().is_ok_and(|i| i < 64) => {
            prefs.screens = value.into()
        }
        "monitor" => prefs.monitor = flag()?,
        "alerts" => prefs.alerts = flag()?,
        "predict" => prefs.predict = flag()?,
        "anomalies" => prefs.anomalies = flag()?,
        "autostart" => {
            let auto = app.autolaunch();
            if flag()? {
                auto.enable()
            } else {
                auto.disable()
            }
            .map_err(|e| e.to_string())?;
            return Ok(());
        }
        "shortcut" if matches!(value, "" | "Ctrl+Alt+T" | "Ctrl+Shift+F12" | "Alt+Shift+Q") => {
            let keys = app.global_shortcut();
            if value == prefs.shortcut {
                return Ok(());
            }
            if !value.is_empty() {
                keys.register(value).map_err(|_| "Raccourci déjà utilisé")?;
            }
            if !prefs.shortcut.is_empty() {
                let _ = keys.unregister(prefs.shortcut.as_str());
            }
            prefs.shortcut = value.into();
        }
        _ => return Err("Préférence invalide".into()),
    }
    let mut saved = state.prefs.lock().unwrap();
    prefs.pinned = saved.pinned;
    save_prefs(app, &prefs)?;
    *saved = prefs;
    Ok(())
}

fn release_url(version: &str) -> String {
    format!("https://github.com/Noe-Briffa/token-dashboard/releases/download/v{version}/Token-Dashboard-Windows-x64.exe")
}

async fn update_dashboard(app: &AppHandle, action: &str, text: &str) -> Result<Value, String> {
    let state = app.state::<Desktop>();
    use tauri_plugin_updater::UpdaterExt;
    let owner = app.clone();
    let updater = app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(90))
        .on_before_exit(move || stop_server(&owner))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(Value::Null);
    };
    let expected = release_url(&update.version);
    if update.download_url.as_str() != expected {
        return Err("Source de mise à jour inattendue".into());
    }
    if action == "background" {
        // Une ouverture de la fenêtre annule toute installation silencieuse.
        if !state.prefs.lock().unwrap().automatic || app.get_webview_window("main").is_some() {
            return Ok(Value::Null);
        }
        let bytes = update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?;
        if !state.prefs.lock().unwrap().automatic || app.get_webview_window("main").is_some() {
            return Ok(Value::Null);
        }
        update.verify(&bytes).map_err(|e| e.to_string())?;
        update.install(bytes).map_err(|e| e.to_string())?;
    }
    if action == "install-update" {
        if text != update.version {
            return Err("Version modifiée, relancez la vérification".into());
        }
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?;
    }
    return Ok(
        json!({"version":update.version, "automatic":!cfg!(windows) && state.prefs.lock().unwrap().automatic && std::env::args().any(|a| a == "--hidden")}),
    );
}

#[tauri::command]
async fn desktop(window: WebviewWindow, action: String, value: Value) -> Result<Value, String> {
    let app = window.app_handle();
    let state = app.state::<Desktop>();
    if (window.label() != "main" && !is_strip(window.label()))
        || window
            .url()
            .map_err(|e| e.to_string())?
            .origin()
            .ascii_serialization()
            != *state.origin.lock().unwrap()
    {
        return Err("Origine non autorisée".into());
    }
    let text = value.as_str().unwrap_or("");
    if is_strip(window.label()) {
        match (action.as_str(), text) {
            ("ready", _) => {
                let mode = if state.strip_visible.load(Ordering::SeqCst) {
                    "strip"
                } else {
                    "hidden"
                };
                return Ok(json!({"prefs":state.prefs.lock().unwrap().clone(),"mode":mode}));
            }
            ("show", "hidden") => set_strip(app, false)?,
            ("show", "side") => {
                let p = window.outer_position().map_err(|e| e.to_string())?;
                *state.anchor.lock().unwrap() = Some((p.x + 1, p.y + 1));
                show_mode(app, "side")?;
            }
            ("tooltip", _) | ("alert", _) => {}
            _ => return Err("Commande du bandeau inconnue".into()),
        }
        return Ok(Value::Null);
    }
    match action.as_str() {
        "screens" => {
            return Ok(json!(app
                .available_monitors()
                .map_err(|e| e.to_string())?
                .len()))
        }
        "check-update" | "install-update" => return update_dashboard(app, &action, text).await,
        #[cfg(windows)]
        "release" => {
            if *state.mode.lock().unwrap() == "hidden"
                && !window.is_visible().map_err(|e| e.to_string())?
            {
                state.ready.store(false, Ordering::SeqCst);
                if let Err(error) = window.destroy() {
                    state.ready.store(true, Ordering::SeqCst);
                    return Err(error.to_string());
                }
            }
        }
        "ready" => {
            let mode = state.mode.lock().unwrap().clone();
            let prefs = state.prefs.lock().unwrap().clone();
            state.ready.store(true, Ordering::SeqCst);
            // La première ouverture doit appliquer la géométrie même au rechargement.
            *state.mode.lock().unwrap() = String::new();
            show_mode(app, &mode)?;
            return Ok(
                json!({"prefs":prefs, "autostart":app.autolaunch().is_enabled().unwrap_or(false),"mode":if mode=="strip" {"hidden"}else{&mode}}),
            );
        }
        "show" => show_mode(app, text)?,
        "drag" => window.start_dragging().map_err(|e| e.to_string())?,
        "save" => remember_widget(&window),
        "preference" => {
            change_preference(
                app,
                value["key"].as_str().unwrap_or(""),
                value["value"].clone(),
            )?;
            #[cfg(windows)]
            {
                state.strip_dirty.store(true, Ordering::SeqCst);
                sync_monitor(app);
            }
            #[cfg(not(windows))]
            for strip in app
                .webview_windows()
                .into_values()
                .filter(|w| is_strip(w.label()))
            {
                let prefs = state.prefs.lock().unwrap().clone();
                let _ = strip.eval(format!(
                    "window.tdStyle?.({},{},{})",
                    json!(prefs.theme),
                    json!(prefs.accent),
                    prefs.minimal
                ));
            }
        }
        "tooltip" => {
            if let Some(icon) = app.tray_by_id("main") {
                icon.set_tooltip(Some(text.chars().take(120).collect::<String>()))
                    .map_err(|e| e.to_string())?;
            }
        }
        "alert" => {
            let prefs = state.prefs.lock().unwrap().clone();
            if prefs.alerts || prefs.predict || prefs.anomalies {
                app.notification()
                    .builder()
                    .title("Token Dashboard · Codex")
                    .body(text.chars().take(130).collect::<String>())
                    .show()
                    .map_err(|e| e.to_string())?;
            }
        }
        _ => return Err("Action inconnue".into()),
    }
    Ok(Value::Null)
}
fn start_server(app: &AppHandle) -> Result<(), String> {
    if app
        .state::<ServerState>()
        .0
        .lock()
        .expect("server state poisoned")
        .is_some()
    {
        return Ok(());
    }

    let root = app_root(app)?;
    let script = PathBuf::from("src").join("server.js");
    let node = if cfg!(debug_assertions) {
        PathBuf::from("node")
    } else {
        node_runtime(app)?
    };
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("data");
    let data_dir = if cfg!(windows) {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| app_data_dir.clone())
            .join("ai-usage-monitor")
            .join("data")
    } else {
        app_data_dir.clone()
    };
    let legacy_data_dir = if cfg!(windows) {
        app_data_dir
    } else {
        root.join("data")
    };
    let mut command = Command::new(node);
    #[cfg(windows)]
    command
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .env("AI_USAGE_WIN32", "1");
    let mut child = command
        .arg("--optimize-for-size")
        .arg("--max-semi-space-size=1")
        .arg(script)
        .env("AI_USAGE_TRAY", "1")
        .current_dir(&root)
        .env("AI_USAGE_DATA_DIR", data_dir)
        .env("AI_USAGE_LEGACY_DATA_DIR", legacy_data_dir)
        .env("AI_USAGE_MIGRATION_KEY", "migration.tauri.v1")
        .stdout(Stdio::piped())
        .stderr(if cfg!(debug_assertions) {
            Stdio::inherit()
        } else {
            Stdio::null()
        })
        .spawn()
        .map_err(|error| format!("Unable to start Node server: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Node server stdout unavailable".to_string())?;
    app.state::<ServerState>()
        .0
        .lock()
        .expect("server state poisoned")
        .replace(child);

    let handle = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(url) = line.strip_prefix("Token Dashboard: ") {
                let Ok(parsed) = url.parse::<url::Url>() else {
                    continue;
                };
                if parsed.scheme() != "http" || parsed.host_str() != Some("127.0.0.1") {
                    continue;
                }
                let state = handle.state::<Desktop>();
                let mut origin = state.origin.lock().unwrap();
                if !origin.is_empty() {
                    continue;
                }
                *origin = parsed.origin().ascii_serialization();
                drop(origin);
                #[cfg(windows)]
                {
                    strip::watch_strip(handle.clone());
                    if std::env::args().any(|a| a == "--hidden")
                        && state.prefs.lock().unwrap().automatic
                    {
                        let owner = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = update_dashboard(&owner, "background", "").await {
                                eprintln!("Mise à jour : {e}");
                            }
                        });
                    }
                }
                #[cfg(not(windows))]
                if let Err(e) = build_strip(&handle, &parsed, "strip") {
                    eprintln!("Bandeau indisponible : {e}");
                }
                let mode = state.mode.lock().unwrap().clone();
                if let Err(e) = show_mode(&handle, &mode) {
                    eprintln!("Fenêtre indisponible : {e}");
                }
            }
            #[cfg(windows)]
            if let Some(frame) = line.strip_prefix("Quota: ") {
                strip::receive(&handle, frame);
            }
        }
    });
    Ok(())
}

fn show_or_start(app: &AppHandle) {
    if let Err(e) = show_mode(app, "flyout") {
        eprintln!("Ouverture impossible : {e}");
    }
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_or_start(app)
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg("--hidden")
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state() == ShortcutState::Pressed {
                        let dismiss = matches!(
                            app.state::<Desktop>().mode.lock().unwrap().as_str(),
                            "flyout" | "side"
                        );
                        let _ = show_mode(app, if dismiss { "hidden" } else { "flyout" });
                    }
                })
                .build(),
        )
        .manage(ServerState::default())
        .manage(QuitState::default())
        .manage(Desktop::default())
        .invoke_handler(tauri::generate_handler![desktop])
        .setup(|app| {
            let mut prefs: Preferences = std::fs::read(prefs_path(app.handle())?)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default();
            if !prefs.shortcut.is_empty()
                && app
                    .global_shortcut()
                    .register(prefs.shortcut.as_str())
                    .is_err()
            {
                prefs.shortcut.clear();
            }
            let state = app.state::<Desktop>();
            *state.mode.lock().unwrap() = if std::env::args().any(|a| a == "--hidden") {
                "hidden".into()
            } else {
                prefs.launch.clone()
            };
            *state.prefs.lock().unwrap() = prefs;
            let menu = MenuBuilder::new(app)
                .text("strip", "Afficher dans la barre des tâches")
                .text("flyout", "Afficher les quotas")
                .text("side", "Panneau latéral")
                .text("mini", "Épingler le mini-widget")
                .text("analysis", "Ouvrir l’analyse")
                .separator()
                .text("quit", "Quitter")
                .build()?;
            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or("Icône manquante")?;
            TrayIconBuilder::with_id("main")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .icon(icon)
                .tooltip("Token Dashboard")
                .on_menu_event(|app, event| {
                    let mode = event.id().as_ref();
                    if mode == "quit" {
                        if let Some(window) = app.get_webview_window("main") {
                            remember_widget(&window);
                        }
                        app.state::<QuitState>().0.store(true, Ordering::SeqCst);
                        stop_server(app);
                        app.exit(0);
                    } else {
                        let _ = show_mode(app, mode);
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button,
                        button_state: MouseButtonState::Up,
                        position,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        *app.state::<Desktop>().anchor.lock().unwrap() =
                            Some((position.x as i32, position.y as i32));
                        if button == MouseButton::Left {
                            show_or_start(app);
                        }
                    }
                })
                .build(app)?;
            start_server(app.handle())?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Impossible de lancer Token Dashboard")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                if !app.state::<QuitState>().0.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
        });
}

#[test]
fn disconnected_screen_uses_primary_until_reconnected() {
    assert_eq!(select_screens(vec![1, 2], "all"), vec![1, 2]);
    assert_eq!(select_screens(vec![1, 2], "1"), vec![2]);
    assert_eq!(select_screens(vec![1], "1"), vec![1]);
    assert_eq!(select_screens(vec![1, 2], "1"), vec![2]);
    assert!(select_screens(Vec::<u8>::new(), "1").is_empty());
}

#[cfg(all(test, windows, target_arch = "x86_64"))]
#[test]
#[ignore = "Télécharge la release GitHub signée sans exécuter l’installateur"]
fn live_signed_update() {
    use tauri_plugin_updater::UpdaterExt;
    let mut context = tauri::generate_context!();
    context.package_info_mut().version = "0.3.0".parse().unwrap();
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    tauri::async_runtime::block_on(async {
        let updater = app
            .updater_builder()
            .timeout(std::time::Duration::from_secs(90))
            .build()
            .unwrap();
        let update = updater
            .check()
            .await
            .unwrap()
            .expect("Release supérieure à 0.3.0");
        assert_eq!(update.download_url.as_str(), release_url(&update.version));
        let bytes = update.download(|_, _| {}, || {}).await.unwrap();
        update.verify(&bytes).unwrap();
        assert!(bytes.starts_with(b"MZ"));
        println!(
            "{} vers {} : {} octets vérifiés",
            update.current_version,
            update.version,
            bytes.len()
        );
    });
}

#[test]
fn widget_stays_in_work_area() {
    assert_eq!(clamp_axis(-1111, -1080, 1032, 88), -1080);
    assert_eq!(clamp_axis(900, -1080, 1032, 88), -136);
    assert_eq!(clamp_axis(9999, 0, 1536, 248), 1288);
    assert_eq!(clamp_axis(0, 0, 140, 248), 0);
}
