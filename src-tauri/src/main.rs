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
    strip_visible: AtomicBool,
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
    let start = left + (168. * scale).ceil() as i32;
    (start + width + (8. * scale).ceil() as i32 <= buttons).then_some(start)
}

fn align_strip(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.primary_monitor()? else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as i32;
    let mut width = px(286.).min(area.size.width as i32);
    let left = area.position.x;
    let bottom = area.position.y + area.size.height as i32;
    let mut pos = (left + px(8.), bottom - px(64.), px(56.));
    let mut docked = false;
    #[cfg(windows)]
    {
        use std::ptr::null_mut;
        use windows_sys::{
            core::w,
            Win32::{
                Foundation::RECT,
                UI::WindowsAndMessaging::{FindWindowExW, FindWindowW, GetWindowRect},
            },
        };
        // Lecture seule des limites de la barre principale. Ne pas modifier Explorer.
        unsafe {
            let bar = FindWindowW(w!("Shell_TrayWnd"), null_mut());
            if !bar.is_null() {
                let buttons = FindWindowExW(bar, null_mut(), w!("ReBarWindow32"), null_mut());
                let (mut r, mut b) = (RECT::default(), RECT::default());
                if !buttons.is_null()
                    && GetWindowRect(bar, &mut r) != 0
                    && GetWindowRect(buttons, &mut b) != 0
                    && r.left == left
                    && r.top == bottom
                    && r.bottom - r.top >= px(48.)
                    && b.left < r.right
                {
                    if let Some(x) = strip_slot(left, b.left, scale, px(250.)) {
                        width = width.min(b.left - x - px(8.));
                        pos = (x, r.top + (r.bottom - r.top - px(48.)) / 2, px(48.));
                        docked = true;
                    }
                }
            }
        }
    }
    let size = PhysicalSize::new(width as u32, pos.2 as u32);
    let point = PhysicalPosition::new(pos.0, pos.1);
    if window.inner_size()? != size {
        window.set_size(size)?;
    }
    if window.outer_position()? != point {
        window.set_position(point)?;
    }
    let _ = window.eval(format!(
        "document.documentElement.classList.toggle('docked',{docked})"
    ));
    Ok(())
}

#[cfg(windows)]
fn watch_strip(window: WebviewWindow) {
    use windows_sys::{
        core::w,
        Win32::{
            Foundation::{HWND, POINT},
            UI::{Accessibility::*, WindowsAndMessaging::*},
        },
    };
    // Le rappel hors processus ne lit que l'ordre des fenêtres. Ne jamais activer le bandeau.
    thread_local! { static STRIP: std::cell::Cell<HWND> = const {std::cell::Cell::new(std::ptr::null_mut())}; }
    unsafe fn restore(hwnd: HWND) {
        let mut rect = std::mem::zeroed();
        if IsWindowVisible(hwnd) == 0 || GetWindowRect(hwnd, &mut rect) == 0 {
            return;
        }
        let hit = WindowFromPoint(POINT {
            x: (rect.left + rect.right) / 2,
            y: (rect.top + rect.bottom) / 2,
        });
        if !hit.is_null()
            && GetAncestor(hit, GA_ROOT) == FindWindowW(w!("Shell_TrayWnd"), std::ptr::null())
        {
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
    unsafe extern "system" fn changed(
        _: HWINEVENTHOOK,
        _: u32,
        _: HWND,
        _: i32,
        _: i32,
        _: u32,
        _: u32,
    ) {
        STRIP.with(|slot| restore(slot.get()));
    }
    thread::spawn(move || {
        let Ok(handle) = window.hwnd() else { return };
        let hwnd = handle.0;
        STRIP.with(|slot| slot.set(hwnd));
        unsafe {
            let timer = SetTimer(std::ptr::null_mut(), 0, 2000, None);
            let mut msg = std::mem::zeroed();
            while IsWindow(hwnd) != 0 {
                if IsWindowVisible(hwnd) == 0 {
                    thread::sleep(std::time::Duration::from_millis(150));
                    continue;
                }
                let hooks = [EVENT_SYSTEM_FOREGROUND, EVENT_OBJECT_REORDER].map(|event| {
                    SetWinEventHook(
                        event,
                        event,
                        std::ptr::null_mut(),
                        Some(changed),
                        0,
                        0,
                        WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                    )
                });
                while IsWindowVisible(hwnd) != 0
                    && GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0
                {
                    if msg.message == WM_TIMER {
                        let _ = align_strip(&window);
                        restore(hwnd);
                    } else {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
                for hook in hooks {
                    if !hook.is_null() {
                        UnhookWinEvent(hook);
                    }
                }
            }
            KillTimer(std::ptr::null_mut(), timer);
        }
    });
}

fn set_strip(app: &AppHandle, visible: bool) -> Result<(), String> {
    let strip = app
        .get_webview_window("strip")
        .ok_or("Bandeau indisponible")?;
    app.state::<Desktop>()
        .strip_visible
        .store(visible, Ordering::SeqCst);
    if visible {
        align_strip(&strip).map_err(|e| e.to_string())?;
    }
    strip
        .eval(if visible {
            "window.tdShow?.('strip')"
        } else {
            "window.tdShow?.('hidden')"
        })
        .map_err(|e| e.to_string())?;
    if visible { strip.show() } else { strip.hide() }.map_err(|e| e.to_string())
}

#[test]
fn strip_keeps_clear_of_start() {
    assert_eq!(strip_slot(0, 600, 1.25, 358), Some(210));
    assert_eq!(strip_slot(0, 550, 1.25, 358), None);
    assert_eq!(strip_slot(0, 571, 1.25, 313), Some(210));
    assert_eq!(strip_slot(0, 528, 1.25, 313), None);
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

fn show_mode(app: &AppHandle, mode: &str) -> Result<(), String> {
    if !matches!(
        mode,
        "flyout" | "side" | "mini" | "strip" | "analysis" | "hidden"
    ) {
        return Err("Vue inconnue".into());
    }
    let state = app.state::<Desktop>();
    if !state.ready.load(Ordering::SeqCst) {
        *state.mode.lock().unwrap() = mode.into();
        return Ok(());
    }
    let Some(window) = app.get_webview_window("main") else {
        return start_server(app);
    };
    if mode == "strip" {
        set_strip(app, true)?;
        return show_mode(app, "hidden");
    }
    remember_widget(&window);
    let previous = std::mem::replace(&mut *state.mode.lock().unwrap(), mode.into());
    let result = (|| -> tauri::Result<()> {
        if mode != "hidden" && previous != mode {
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

fn open_window(app: &AppHandle, url: &str) -> Result<(), String> {
    let parsed = url.parse::<url::Url>().map_err(|e| e.to_string())?;
    if parsed.scheme() != "http" || parsed.host_str() != Some("127.0.0.1") {
        return Err("Serveur local attendu".into());
    }
    let origin = parsed.origin();
    *app.state::<Desktop>().origin.lock().unwrap() = origin.ascii_serialization();
    let strip_origin = origin.clone();
    let strip_builder =
        WebviewWindowBuilder::new(app, "strip", WebviewUrl::External(parsed.clone()));
    #[cfg(windows)]
    let strip_builder = strip_builder.transparent(true);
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
        .on_navigation(move |next| next.origin() == strip_origin && next.path() == "/")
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
    #[cfg(windows)]
    watch_strip(strip);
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
        .initialization_script("window.tdNative = true;")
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
        "monitor" => prefs.monitor = flag()?,
        "alerts" => prefs.alerts = flag()?,
        "predict" => prefs.predict = flag()?,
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

#[tauri::command]
async fn desktop(window: WebviewWindow, action: String, value: Value) -> Result<Value, String> {
    let app = window.app_handle();
    let state = app.state::<Desktop>();
    if !matches!(window.label(), "main" | "strip")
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
    if window.label() == "strip" {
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
            ("show", "side") => show_mode(app, "side")?,
            ("tooltip", _) | ("alert", _) => {}
            _ => return Err("Commande du bandeau inconnue".into()),
        }
        return Ok(Value::Null);
    }
    match action.as_str() {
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
            if let Some(strip) = app.get_webview_window("strip") {
                let prefs = state.prefs.lock().unwrap().clone();
                let _ = strip.eval(format!(
                    "window.tdStyle?.({},{})",
                    json!(prefs.theme),
                    json!(prefs.accent)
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
            if prefs.alerts || prefs.predict {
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
    command.creation_flags(0x08000000);
    let mut child = command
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
                if let Err(error) = open_window(&handle, url) {
                    eprintln!("Unable to open dashboard: {error}");
                }
                break;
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
fn widget_stays_in_work_area() {
    assert_eq!(clamp_axis(-1111, -1080, 1032, 88), -1080);
    assert_eq!(clamp_axis(900, -1080, 1032, 88), -136);
    assert_eq!(clamp_axis(9999, 0, 1536, 248), 1288);
    assert_eq!(clamp_axis(0, 0, 140, 248), 0);
}
