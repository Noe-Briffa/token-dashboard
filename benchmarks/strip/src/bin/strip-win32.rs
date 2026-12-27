#![windows_subsystem = "windows"]
use std::ptr::null_mut;
use td_strip_bench::*;
use windows_sys::{
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
    core::w,
};

fn bgr(rgb: u32) -> u32 {
    (rgb & 255) << 16 | (rgb & 0xff00) | rgb >> 16
}

unsafe fn paint(hwnd: HWND) {
    unsafe {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(hwnd, &mut ps);
        if dc.is_null() {
            return;
        }
        let dpi = GetDpiForWindow(hwnd) as i32;
        let px = |n: i32| (n * dpi + 48) / 96;
        let second = GetWindowLongPtrW(hwnd, GWLP_USERDATA) % 2 == 1;
        let fill = |x, y, end, bottom, rgb| {
            let rect = RECT {
                left: px(x),
                top: px(y),
                right: px(end),
                bottom: px(bottom),
            };
            SetDCBrushColor(dc, bgr(rgb));
            FillRect(dc, &rect, GetStockObject(DC_BRUSH));
        };
        fill(0, 0, WIDTH, HEIGHT, BG);
        for (left, right, color) in gauge(second) {
            fill(left, 20, right, 24, color);
        }
        SetBkMode(dc, TRANSPARENT as i32);
        for (label, x, y, size, color) in labels(second) {
            let font = CreateFontW(
                -px(size),
                0,
                0,
                0,
                FW_NORMAL as i32,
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
            let old = SelectObject(dc, font);
            SetTextColor(dc, bgr(color));
            let wide: Vec<_> = label.encode_utf16().collect();
            TextOutW(dc, px(x), px(y), wide.as_ptr(), wide.len() as i32);
            SelectObject(dc, old);
            DeleteObject(font);
        }
        EndPaint(hwnd, &ps);
    }
}

unsafe extern "system" fn procedure(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_PAINT => paint(hwnd),
            WM_TIMER => {
                let step = GetWindowLongPtrW(hwnd, GWLP_USERDATA) + 1;
                if step >= 24 {
                    PostQuitMessage(0);
                }
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, step);
                InvalidateRect(hwnd, null_mut(), 0);
            }
            _ => return DefWindowProcW(hwnd, msg, wp, lp),
        }
    }
    0
}

unsafe extern "system" fn display(monitor: HMONITOR, _: HDC, _: *mut RECT, _: LPARAM) -> i32 {
    unsafe {
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return 0;
        }
        let (mut x, mut y) = (96, 96);
        if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y) < 0 {
            return 0;
        }
        let px = |n: i32| (n * x as i32 + 48) / 96;
        let hwnd = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOPMOST,
            w!("TD Win32"),
            w!("TD Win32"),
            WS_POPUP,
            info.rcWork.left + px(INSET),
            info.rcWork.bottom - px(HEIGHT + MARGIN),
            px(WIDTH),
            px(HEIGHT),
            null_mut(),
            null_mut(),
            GetModuleHandleW(null_mut()),
            null_mut(),
        );
        if hwnd.is_null()
            || SetLayeredWindowAttributes(hwnd, 0, 247, LWA_ALPHA) == 0
            || SetTimer(hwnd, 1, INTERVAL_MS, None) == 0
        {
            return 0;
        }
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        eprintln!("surface GDI");
    }
    1
}

fn main() {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let class = WNDCLASSW {
            hInstance: GetModuleHandleW(null_mut()),
            lpszClassName: w!("TD Win32"),
            lpfnWndProc: Some(procedure),
            ..Default::default()
        };
        assert_ne!(RegisterClassW(&class), 0);
        assert_ne!(
            EnumDisplayMonitors(null_mut(), null_mut(), Some(display), 0),
            0
        );
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
