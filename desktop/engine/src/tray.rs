//! タスクトレイ(設計メモ §9.4「タスクトレイに状態を出す」)。Windows だけ。
//!
//! - アイコン: いつもは青。まだチームに共有していない版があるときは、右下に橙の点。うまくいかなかったことがあるときは赤い点。
//! - アイコンにマウスを載せると、状態を一言で出す(例:「verEve: まだ共有していない版 3 件」)。
//! - 右クリックのメニュー: 「ホームを開く」「チームに共有する…」「終了」。
//!   「チームに共有する…」はホームの画面を開くだけにする(共有の結果を画面で確かめられるように。共有は画面のボタンで行う)。
//! - Windows のトレイは、アイコンを作ったスレッドでメッセージを回す必要がある。`run` の主スレッドで回し、画面の待ち受けは別のスレッドで回す。
#![cfg(windows)]

use engine::ui::App;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIconBuilder};
use windows_sys::Win32::UI::WindowsAndMessaging::{DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE};

#[derive(Clone, Copy, PartialEq)]
enum Badge {
    None,
    Unpublished,
    Error,
}

/// 32×32 のアイコンを描く(画像ファイルを同梱しないため)
fn icon(badge: Badge) -> Icon {
    const N: i32 = 32;
    let mut px = vec![0u8; (N * N * 4) as usize];
    let mut put = |x: i32, y: i32, c: [u8; 4]| {
        let i = ((y * N + x) * 4) as usize;
        px[i..i + 4].copy_from_slice(&c);
    };
    let blue = [0x1f, 0x6f, 0xeb, 0xff];
    let white = [0xff, 0xff, 0xff, 0xff];
    for y in 0..N {
        for x in 0..N {
            let (dx, dy) = (x as f32 - 15.5, y as f32 - 15.5);
            if dx * dx + dy * dy <= 15.0 * 15.0 {
                put(x, y, blue);
            }
        }
    }
    // 白い「v」の字(重なった版のしるし)
    for t in 0..12 {
        for w in 0..3 {
            put(9 + t / 2 + w, 9 + t, white);
            put(22 - t / 2 - w, 9 + t, white);
        }
    }
    let dot = match badge {
        Badge::None => None,
        Badge::Unpublished => Some([0xf0, 0x8c, 0x00, 0xff]),
        Badge::Error => Some([0xd9, 0x30, 0x25, 0xff]),
    };
    if let Some(c) = dot {
        for y in 0..N {
            for x in 0..N {
                let (dx, dy) = (x as f32 - 25.0, y as f32 - 25.0);
                let d = dx * dx + dy * dy;
                if d <= 6.5 * 6.5 {
                    put(x, y, if d >= 5.0 * 5.0 { white } else { c });
                }
            }
        }
    }
    Icon::from_rgba(px, N as u32, N as u32).expect("アイコンを作れない")
}

fn state(app: &App) -> (Badge, String) {
    if let Some(err) = app.status.last_error.lock().unwrap().clone() {
        let short: String = err.chars().take(60).collect();
        return (Badge::Error, format!("verEve: うまくいかなかったことがあります({short})"));
    }
    let Some(e) = app.engine() else { return (Badge::Error, "verEve: まだ設定されていません".into()) };
    let n = e.unpublished_count();
    let pending = app.status.pending.load(Ordering::Relaxed);
    let mut s = if n > 0 { format!("verEve: まだ共有していない版 {n} 件") } else { "verEve: すべて共有しています".into() };
    if pending > 0 {
        s.push_str("(届いていない版があります)");
    }
    (if n > 0 { Badge::Unpublished } else { Badge::None }, s)
}

/// トレイを出して、「終了」が選ばれるまで回す
pub fn run(app: Arc<App>) -> anyhow::Result<()> {
    let menu = Menu::new();
    let open = MenuItem::new("ホームを開く", true, None);
    let share = MenuItem::new("チームに共有する…", true, None);
    let quit = MenuItem::new("終了", true, None);
    menu.append(&open)?;
    menu.append(&share)?;
    menu.append(&PredefinedMenuItem::separator())?;
    menu.append(&quit)?;
    let (mut badge, mut tip) = state(&app);
    let tray = TrayIconBuilder::new().with_menu(Box::new(menu)).with_tooltip(&tip).with_icon(icon(badge)).build()?;
    let home = format!("http://127.0.0.1:{}/?t={}", app.port, app.token);
    let mut last = Instant::now();
    loop {
        unsafe {
            let mut msg: MSG = std::mem::zeroed();
            while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        while let Ok(ev) = MenuEvent::receiver().try_recv() {
            if ev.id == *quit.id() {
                // 戻しの書き込みや Publish の途中で切らないよう、終わるのを待ってから終わる
                if let Some(e) = app.engine() {
                    let _g = e.quiesce();
                    std::process::exit(0);
                }
                return Ok(());
            }
            if ev.id == *open.id() || ev.id == *share.id() {
                let _ = crate::win::open_browser(&home);
            }
        }
        if last.elapsed() >= Duration::from_secs(3) {
            last = Instant::now();
            let (b, t) = state(&app);
            if b != badge {
                badge = b;
                let _ = tray.set_icon(Some(icon(b)));
            }
            if t != tip {
                tip = t;
                let _ = tray.set_tooltip(Some(&tip));
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
