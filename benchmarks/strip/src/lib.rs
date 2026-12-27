//! Shared, deterministic fixture. No access to accounts, sessions or a running server.
pub const WIDTH: i32 = 286;
pub const HEIGHT: i32 = 48;
pub const INTERVAL_MS: u32 = 5000;
pub const MARGIN: i32 = 12;
pub const INSET: i32 = 168;
pub const BG: u32 = 0xeff5ff;
pub const INK: u32 = 0x172437;
pub const BLUE: u32 = 0x338ff5;
pub const RED: u32 = 0xcc3039;
pub const TRACK: u32 = 0xd4dfed;

pub fn labels(second: bool) -> [(&'static str, i32, i32, i32, u32); 4] {
    [
        (
            if second {
                "7 j · 47 % restants"
            } else {
                "7 j · 48 % restants"
            },
            8,
            3,
            12,
            INK,
        ),
        (
            if second {
                "23 % d’avance"
            } else {
                "22 % d’avance"
            },
            181,
            3,
            12,
            RED,
        ),
        ("Fin prévue 29/12 12:30", 8, 28, 11, INK),
        ("Recharge 31/12 13:30", 153, 28, 11, INK),
    ]
}

pub fn gauge(second: bool) -> [(i32, i32, u32); 3] {
    let remaining = if second { 47 } else { 48 };
    let boundary = 8 + 270 * remaining / 100;
    [(8, boundary, BLUE), (boundary, 197, RED), (197, 278, TRACK)]
}

#[test]
fn gauge_matches_labels_and_keeps_a_fixed_reference() {
    for second in [false, true] {
        let segments = gauge(second);
        assert_eq!(segments[0].1, segments[1].0);
        assert_eq!(segments[1].1, segments[2].0);
        assert_eq!(segments[2].1 - segments[0].0, WIDTH - 16);
        assert!(
            labels(second)[0]
                .0
                .contains(if second { "47 %" } else { "48 %" })
        );
    }
}
