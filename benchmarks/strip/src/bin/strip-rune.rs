#![windows_subsystem = "windows"]
use rune::{
    Align, App, AppSpec, Color, Cx, DisplayTarget, El, OverlayInput, OverlayLevel, OverlayOptions,
    OverlayPlacement, OverlaySpec, RendererKind, RunOptions, ScreenEdge, TextStyle, WindowSpec, el,
    text,
};
use std::time::Duration;
use td_strip_bench::*;

fn rgb(hex: u32) -> Color {
    let channel = |shift: u32| ((hex >> shift) & 255) as f32 / 255.0;
    Color {
        r: channel(16),
        g: channel(8),
        b: channel(0),
        a: 1.0,
    }
}

fn view(second: &bool, cx: &mut Cx<bool>) -> El {
    assert!(cx.renderer_kind().is_cpu(), "unexpected GPU fallback");
    let mut root = el().w_full().h_full().fill(rgb(BG).alpha(0.97));
    for (label, x, y, size, color) in labels(*second) {
        root = root.child(
            text(label)
                .font(TextStyle::new(size as f32, 400.0))
                .color(rgb(color))
                .absolute(x as f32, y as f32),
        );
    }
    for (left, right, color) in gauge(*second) {
        root = root.child(
            el().size((right - left) as f32, 4.0)
                .fill(rgb(color))
                .absolute(left as f32, 20.0),
        );
    }
    root
}

fn main() {
    rune::run_windows_with(RunOptions { accessory: true }, |displays| {
        let size = (WIDTH as f32, HEIGHT as f32);
        let mut app = App::new(AppSpec {
            title: "TD benchmark".into(),
            size,
            min_size: None,
            init: || false,
            view,
            scenes: &[],
            fonts: &[],
            families: ("sans-serif", "monospace"),
            setup: None,
            poll: None,
            on_key: None,
        })
        .windowless();
        let mut strips = Vec::new();
        for screen in displays {
            let config = OverlayOptions {
                display: screen
                    .id
                    .clone()
                    .map_or(DisplayTarget::Primary, DisplayTarget::Id),
                placement: Some(OverlayPlacement::Edge {
                    edge: ScreenEdge::Bottom,
                    margin: MARGIN as f32,
                    align: Align::Start,
                    inset: INSET as f32,
                }),
                input: OverlayInput::None,
                level: OverlayLevel::AboveStatus,
                ..Default::default()
            };
            let strip = app.overlay(
                OverlaySpec::new("TD Rune", size, view)
                    .options(config)
                    .renderer(RendererKind::Cpu),
                false,
            );
            strip.show();
            strips.push(strip);
        }
        let app_handle = app.handle();
        std::thread::spawn(move || {
            for step in 1..=24 {
                std::thread::sleep(Duration::from_millis(INTERVAL_MS.into()));
                for strip in &strips {
                    if step == 1 {
                        eprintln!("surface {:?}", strip.surface_description());
                    }
                    strip.update(|second, _| *second = !*second);
                }
            }
            app_handle.quit();
        });
        vec![WindowSpec::from_app("strip-test", app)]
    });
}
