//! Bandeaux Win32 non activants. Un seul thread possède les HWND et leurs ressources GDI.
use super::{bar_exposed, select_screens, set_strip, show_mode, strip_slot, taskbar_at, Desktop};
use serde::Deserialize;
use std::{cell::OnceCell, ptr::null_mut, sync::atomic::Ordering, thread};
use tauri::{AppHandle, Manager};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::{LibraryLoader::GetModuleHandleW, Registry::*},
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

const CLASS: *const u16 = w!("TokenDashboard.NativeStrip");
thread_local! {static OWNER: OnceCell<AppHandle> = const { OnceCell::new() };}

#[derive(Default, Deserialize)]
pub(super) struct Frame {
    title: String,
    pace: String,
    remaining: f64,
    target: f64,
    short: String,
    reset: String,
    estimate: String,
    recharge: String,
    alert: String,
}

pub(super) fn receive(app: &AppHandle, line: &str) {
    use tauri_plugin_notification::NotificationExt;
    let Ok(frame) = serde_json::from_str::<Frame>(line) else {
        return;
    };
    let state = app.state::<Desktop>();
    let tip = format!(
        "{} · {}\n{} · {}",
        frame.title, frame.pace, frame.estimate, frame.recharge
    );
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(tip.chars().take(120).collect::<String>()));
    }
    let prefs = state.prefs.lock().unwrap().clone();
    if !frame.alert.is_empty() && (prefs.alerts || prefs.predict || prefs.anomalies) {
        let _ = app
            .notification()
            .builder()
            .title("Token Dashboard · Codex")
            .body(frame.alert.chars().take(130).collect::<String>())
            .show();
    }
    *state.frame.lock().unwrap() = frame;
    state.strip_dirty.store(true, Ordering::SeqCst);
}

fn bgr(rgb: u32) -> u32 {
    (rgb & 255) << 16 | rgb & 0xff00 | rgb >> 16
}

fn system_dark() -> bool {
    let mut light = 1u32;
    let mut size = 4;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut light as *mut u32).cast(),
            &mut size,
        );
    }
    light == 0
}

fn gauge(remaining: f64, target: f64, width: i32) -> (i32, i32) {
    let pos = |n: f64| (n.clamp(0., 100.) * width as f64 / 100.).round() as i32;
    (pos(remaining), pos(target))
}

unsafe fn update(hwnd: HWND, state: &Desktop) {
    let frame = state.frame.lock().unwrap();
    let name = format!(
        "Token Dashboard · Bandeau · {} {} {} {}",
        frame.title, frame.pace, frame.estimate, frame.recharge
    );
    let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    drop(frame);
    SetWindowTextW(hwnd, name.as_ptr());
    InvalidateRect(hwnd, null_mut(), 0);
}

unsafe fn paint(hwnd: HWND, state: &Desktop) {
    let mut ps = PAINTSTRUCT::default();
    let dest = BeginPaint(hwnd, &mut ps);
    if dest.is_null() {
        return;
    }
    let mut rect = RECT::default();
    GetClientRect(hwnd, &mut rect);
    let (width, height) = (rect.right, rect.bottom);
    let dpi = GetDpiForWindow(hwnd).max(96) as i32;
    let px = |n: i32| (n * dpi + 48) / 96;
    let dc = CreateCompatibleDC(dest);
    let surface = CreateCompatibleBitmap(dest, width, height);
    if dc.is_null() || surface.is_null() {
        if !dc.is_null() {
            DeleteDC(dc);
        }
        if !surface.is_null() {
            DeleteObject(surface);
        }
        EndPaint(hwnd, &ps);
        return;
    }
    let old = SelectObject(dc, surface);
    let prefs = state.prefs.lock().unwrap().clone();
    let f = state.frame.lock().unwrap();
    let dark = prefs.theme == "dark" || (prefs.theme == "system" && system_dark());
    let (bg, ink, muted, track) = if dark {
        (0x252731, 0xf2f5fc, 0xc0c8d8, 0x444854)
    } else {
        (0xf2f6ff, 0x18263a, 0x42546c, 0xd5deec)
    };
    let accent = match prefs.accent.as_str() {
        "violet" => 0x9960ed,
        "orange" => 0xf18332,
        _ => 0x3096f7,
    };
    let pace = if f.remaining < f.target {
        if dark {
            0xff9696
        } else {
            0xbd2430
        }
    } else if f.remaining > f.target {
        if dark {
            0x63dfab
        } else {
            0x087248
        }
    } else {
        muted
    };
    let fill = |left, top, right, bottom, rgb| {
        SetDCBrushColor(dc, bgr(rgb));
        FillRect(
            dc,
            &RECT {
                left,
                top,
                right,
                bottom,
            },
            GetStockObject(DC_BRUSH),
        );
    };
    let label = |s: &str, x, y, end, size, bold, right, color| {
        if s.is_empty() || end <= x {
            return;
        }
        let font = CreateFontW(
            -px(size),
            0,
            0,
            0,
            if bold { 600 } else { 400 },
            0,
            0,
            0,
            DEFAULT_CHARSET.into(),
            0,
            0,
            CLEARTYPE_QUALITY.into(),
            0,
            w!("Segoe UI"),
        );
        let previous = SelectObject(dc, font);
        let mut text: Vec<u16> = s.encode_utf16().collect();
        let mut bounds = RECT {
            left: x,
            top: y,
            right: end,
            bottom: y + px(16),
        };
        SetTextColor(dc, bgr(color));
        DrawTextW(
            dc,
            text.as_mut_ptr(),
            text.len() as i32,
            &mut bounds,
            DT_NOPREFIX
                | DT_SINGLELINE
                | DT_VCENTER
                | DT_END_ELLIPSIS
                | if right { DT_RIGHT } else { DT_LEFT },
        );
        SelectObject(dc, previous);
        DeleteObject(font);
    };
    SetBkMode(dc, TRANSPARENT as i32);
    fill(0, 0, width, height, bg);
    let pad = px(7);
    let right = width - px(19);
    let mini = prefs.minimal;
    let top = (height - px(if mini { 24 } else { 42 })) / 2;
    let small = width < px(274);
    let split = if mini { right } else { width / 2 };
    let title = if f.title.is_empty() {
        "Chargement…"
    } else {
        &f.title
    };
    label(
        title,
        pad,
        top,
        split,
        if small && !mini { 11 } else { 12 },
        true,
        false,
        ink,
    );
    label("×", right, top, width - px(4), 14, false, true, muted);
    if !mini {
        label(
            &f.pace,
            split,
            top,
            right,
            if small { 11 } else { 12 },
            true,
            true,
            pace,
        );
        let size = if small { 10 } else { 11 };
        let edge = if f.reset.is_empty() {
            width - pad
        } else {
            width * 52 / 100
        };
        label(&f.short, pad, top + px(25), edge, size, false, false, muted);
        label(
            &f.reset,
            edge,
            top + px(25),
            width - pad,
            size,
            false,
            true,
            muted,
        );
    }
    let y = top + px(18);
    let (used, target) = gauge(f.remaining, f.target, width - 2 * pad);
    fill(pad, y, width - pad, y + px(4), track);
    fill(pad, y, pad + used.min(target), y + px(4), accent);
    if used != target {
        fill(
            pad + used.min(target),
            y,
            pad + used.max(target),
            y + px(4),
            if used < target { 0xef4752 } else { 0x16b47e },
        );
        fill(pad + used - 1, y, pad + used + 1, y + px(4), bg);
    }
    BitBlt(dest, 0, 0, width, height, dc, 0, 0, SRCCOPY);
    SelectObject(dc, old);
    DeleteObject(surface);
    DeleteDC(dc);
    EndPaint(hwnd, &ps);
}

unsafe extern "system" fn procedure(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as isize,
        WM_ERASEBKGND => return 1,
        WM_SIZE => {
            let (w, h) = (lp as i32 & 0xffff, (lp as i32 >> 16) & 0xffff);
            let d = GetDpiForWindow(hwnd) as i32 / 8;
            let region = CreateRoundRectRgn(0, 0, w + 1, h + 1, d, d);
            if !region.is_null() && SetWindowRgn(hwnd, region, 1) == 0 {
                DeleteObject(region);
            }
        }
        WM_PAINT | WM_CLOSE | WM_LBUTTONUP | WM_RBUTTONUP | WM_SETTINGCHANGE | WM_THEMECHANGED => {
            OWNER.with(|owner| {
                let Some(app) = owner.get() else { return };
                let state = app.state::<Desktop>();
                match msg {
                    WM_PAINT => paint(hwnd, &state),
                    WM_SETTINGCHANGE | WM_THEMECHANGED => {
                        InvalidateRect(hwnd, null_mut(), 0);
                    }
                    _ => {
                        let mut r = RECT::default();
                        GetWindowRect(hwnd, &mut r);
                        let x = lp as i16 as i32;
                        if msg != WM_LBUTTONUP
                            || x >= r.right - r.left - 19 * GetDpiForWindow(hwnd) as i32 / 96
                        {
                            let _ = set_strip(app, false);
                        } else {
                            *state.anchor.lock().unwrap() = Some((r.left + 1, r.top + 1));
                            let _ = show_mode(app, "side");
                        }
                    }
                }
            })
        }
        _ => return DefWindowProcW(hwnd, msg, wp, lp),
    }
    0
}

#[test]
fn gauge_clamps_quota_and_preserves_pace_direction() {
    assert_eq!(gauge(48., 70., 200), (96, 140));
    assert_eq!(gauge(70., 48., 200), (140, 96));
    assert_eq!(gauge(-1., 101., 200), (0, 200));
}

use windows::Win32::{
    System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED},
    UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, TreeScope_Descendants,
        UIA_AutomationIdPropertyId,
    },
};

// Le ReBarWindow32 peut commencer après Démarrer. Interroger le bouton XAML
// de chaque barre et ne refaire la recherche que si Explorer le recrée.
#[derive(Default)]
struct StartButtons {
    client: Option<IUIAutomation>,
    buttons: std::collections::HashMap<HWND, IUIAutomationElement>,
}

impl StartButtons {
    fn left(&mut self, bar: HWND, area: RECT) -> Option<i32> {
        unsafe {
            if self.client.is_none() {
                self.client = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
            }
            let client = self.client.as_ref()?;
            if !self.buttons.contains_key(&bar) {
                let root = client
                    .ElementFromHandle(windows::Win32::Foundation::HWND(bar))
                    .ok()?;
                let condition = client
                    .CreatePropertyCondition(UIA_AutomationIdPropertyId, &"StartButton".into())
                    .ok()?;
                let button = root.FindFirst(TreeScope_Descendants, &condition).ok()?;
                self.buttons.insert(bar, button);
            }
            if let Ok(r) = self.buttons[&bar].CurrentBoundingRectangle() {
                if r.left >= area.left
                    && r.right <= area.right
                    && r.left < r.right
                    && r.top < area.bottom
                    && r.bottom > area.top
                {
                    return Some(r.left);
                }
            }
            self.buttons.remove(&bar);
            None
        }
    }
}

fn bounds(
    monitor: &tauri::Monitor,
    starts: &mut StartButtons,
    minimal: bool,
) -> Option<(i32, i32, i32, i32)> {
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |v: f64| (v * scale).round() as i32;

    let mut width = px(if minimal { 184. } else { 286. }).min(area.size.width as i32);
    let left = area.position.x;
    let bottom = area.position.y + area.size.height as i32;
    let mut pos = (left + px(8.), bottom - px(64.), px(56.));

    {
        unsafe {
            let screen_bottom = monitor.position().y + monitor.size().height as i32;
            let bar = taskbar_at(monitor.position().x, monitor.position().y, screen_bottom);
            if !bar_exposed(bar, screen_bottom) {
                return None;
            }
            let mut r = RECT::default();
            if GetWindowRect(bar, &mut r) != 0
                && r.left == left
                && (r.top == bottom || r.bottom == bottom)
                && r.bottom - r.top >= px(48.)
            {
                let limit = starts.left(bar, r).unwrap_or(left);
                if let Some(x) =
                    strip_slot(left, limit, scale, px(if minimal { 184. } else { 250. }))
                {
                    width = width.min(limit - x - px(8.));
                    pos = (x, r.top + (r.bottom - r.top - px(48.)) / 2, px(48.));
                }
            }
        }
    }

    let pad = px(2.);
    Some((pos.0, pos.1 + pad, width, pos.2 - 2 * pad))
}

pub(super) fn watch_strip(app: AppHandle) {
    use windows_sys::Win32::{
        Foundation::{HWND, POINT},
        UI::{Accessibility::*, WindowsAndMessaging::*},
    };
    thread_local! { static STRIPS: std::cell::RefCell<Vec<(HWND,HWND)>> = const {std::cell::RefCell::new(Vec::new())}; }
    unsafe fn restore(hwnd: HWND, bar: HWND) {
        let mut rect = std::mem::zeroed();
        if IsWindowVisible(hwnd) == 0 || GetWindowRect(hwnd, &mut rect) == 0 {
            return;
        }
        let hit = WindowFromPoint(POINT {
            x: (rect.left + rect.right) / 2,
            y: (rect.top + rect.bottom) / 2,
        });
        if !hit.is_null() && GetAncestor(hit, GA_ROOT) == bar {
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
        STRIPS.with(|slots| {
            for &(hwnd, bar) in slots.borrow().iter() {
                restore(hwnd, bar);
            }
        });
    }
    thread::spawn(move || {
        OWNER.with(|owner| {
            let _ = owner.set(app.clone());
        });
        let state = app.state::<Desktop>();
        let _ = state.strip_worker.set(thread::current());
        unsafe {
            let class = WNDCLASSW {
                hInstance: GetModuleHandleW(null_mut()),
                lpszClassName: CLASS,
                lpfnWndProc: Some(procedure),
                hCursor: LoadCursorW(null_mut(), IDC_HAND),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                eprintln!("Impossible de créer la classe du bandeau");
                return;
            }
            // Le thread du bandeau reste actif pendant toute la durée de l'application.
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let mut msg = std::mem::zeroed();
            loop {
                while !state.strip_visible.load(Ordering::SeqCst) {
                    thread::park();
                }
                let mut strips = Vec::new();
                let mut starts = StartButtons::default();
                let timer = SetTimer(std::ptr::null_mut(), 0, 500, None);
                if timer == 0 {
                    state.strip_visible.store(false, Ordering::SeqCst);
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
                while app.state::<Desktop>().strip_visible.load(Ordering::SeqCst)
                    && GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0
                {
                    if msg.message != WM_TIMER || msg.wParam != timer {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                        continue;
                    }
                    let (Ok(Some(primary)), Ok(mut monitors)) =
                        (app.primary_monitor(), app.available_monitors())
                    else {
                        continue;
                    };
                    if monitors.is_empty() {
                        continue;
                    }
                    monitors.sort_by_key(|m| {
                        (
                            m.position() != primary.position(),
                            m.position().x,
                            m.position().y,
                        )
                    });
                    let selection = app.state::<Desktop>().prefs.lock().unwrap().screens.clone();
                    let monitors = select_screens(monitors, &selection);
                    while strips.len() < monitors.len() {
                        let hwnd = CreateWindowExW(
                            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TOPMOST,
                            CLASS,
                            w!("Token Dashboard · Bandeau"),
                            WS_POPUP,
                            0,
                            0,
                            1,
                            1,
                            null_mut(),
                            null_mut(),
                            class.hInstance,
                            null_mut(),
                        );
                        if hwnd.is_null() {
                            break;
                        }
                        SetLayeredWindowAttributes(hwnd, 0, 242, LWA_ALPHA);
                        strips.push(hwnd);
                    }
                    let mut slots = Vec::new();
                    while strips.len() > monitors.len().max(1) {
                        if let Some(extra) = strips.pop() {
                            DestroyWindow(extra);
                        }
                    }
                    let repaint = state.strip_dirty.swap(false, Ordering::SeqCst);
                    let minimal = state.prefs.lock().unwrap().minimal;
                    for (&hwnd, m) in strips.iter().zip(&monitors) {
                        let Some((x, y, w, h)) = bounds(m, &mut starts, minimal) else {
                            if IsWindowVisible(hwnd) != 0 {
                                ShowWindow(hwnd, SW_HIDE);
                            }
                            continue;
                        };
                        if !state.strip_visible.load(Ordering::SeqCst) {
                            break;
                        }
                        let mut rect = RECT::default();
                        GetWindowRect(hwnd, &mut rect);
                        let resize = rect.right - rect.left != w || rect.bottom - rect.top != h;
                        let show = IsWindowVisible(hwnd) == 0;
                        if show || resize || rect.left != x || rect.top != y {
                            SetWindowPos(
                                hwnd,
                                HWND_TOPMOST,
                                x,
                                y,
                                w,
                                h,
                                SWP_NOACTIVATE | SWP_SHOWWINDOW,
                            );
                        }
                        if repaint || resize || show {
                            update(hwnd, &state);
                        }
                        let bar = taskbar_at(
                            m.position().x,
                            m.position().y,
                            m.position().y + m.size().height as i32,
                        );
                        slots.push((hwnd, bar));
                        restore(hwnd, bar);
                    }
                    STRIPS.with(|s| s.replace(slots));
                }
                STRIPS.with(|s| s.borrow_mut().clear());
                KillTimer(std::ptr::null_mut(), timer);
                for strip in strips {
                    DestroyWindow(strip);
                }
                for hook in hooks {
                    if !hook.is_null() {
                        UnhookWinEvent(hook);
                    }
                }
            }
        }
    });
}
