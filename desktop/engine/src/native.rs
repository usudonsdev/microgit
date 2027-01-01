//! Chrome 拡張機能のための「ネイティブメッセージングのホスト」(実装メモ §8)。
//!
//! Chrome は、拡張機能が `chrome.runtime.connectNative("com.vereve.desk")` を呼ぶと、登録ファイル(マニフェスト)に書いた
//! この exe を起動し、標準入出力で JSON をやり取りする(4 バイトの長さ(リトルエンディアン) + UTF-8 の JSON)。
//! つながっている間、拡張機能の service worker は止まらない。
//!
//! やり取り:
//! - 拡張機能 → `{"type":"hello"}`: 常駐を(動いていなければ)起動し、待ち受けの番号と合言葉を返す
//!   `{"type":"hello","ok":true,"port":…,"token":"…"}`。拡張機能は、それで `api.rs` の API を呼ぶ。
//! - ホスト → `{"type":"open","path":"…"}`: 右クリックの「過去のバージョンを確認」で選ばれたファイル。拡張機能が版の画面を開く。
//!   ホストは常駐の `/api/wait-open` を待ち続け、届いたら送る。常駐が止まったら起動し直し、新しい番号で `hello` を送り直す。
//! - 標準入力が閉じたら(拡張機能が切った、Chrome が終わった)終わる。
//!
//! 安全: 呼び出し元の拡張機能は、Chrome が登録ファイルの `allowed_origins` で確かめる。念のため、ここでも引数の拡張機能を確かめる。
//! 合言葉は、許した拡張機能にだけ渡る。
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const HOST_NAME: &str = "com.vereve.desk";

/// ホストを使ってよい拡張機能の ID。
/// - `dngpkpnibnipahceijpmeejgppocfbcl`: 開発用。`desktop/chrome-extension/manifest.json` の `key`(公開鍵)から決まる。秘密鍵は持っていない
///   (未圧縮のまま読み込む開発用の ID を固定するためだけの鍵)。
/// - Chrome ウェブストアに出したら、ストアの ID をここに足す(実装メモ §8.4)
pub const ALLOWED_EXTENSION_IDS: &[&str] = &["dngpkpnibnipahceijpmeejgppocfbcl"];

pub fn allowed_origins() -> Vec<String> {
    ALLOWED_EXTENSION_IDS.iter().map(|id| format!("chrome-extension://{id}/")).collect()
}

/// 登録ファイル(マニフェスト)の中身
pub fn manifest_json(exe: &Path) -> String {
    serde_json::to_string_pretty(&serde_json::json!({
        "name": HOST_NAME,
        "description": "verEve(ファイルの過去のバージョン)",
        "path": exe.display().to_string(),
        "type": "stdio",
        "allowed_origins": allowed_origins(),
    }))
    .unwrap()
}

/// 登録ファイルを `dir/com.vereve.desk.json` に書く
pub fn write_manifest(dir: &Path, exe: &Path) -> anyhow::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let p = dir.join(format!("{HOST_NAME}.json"));
    engine::util::write_atomic(&p, manifest_json(exe).as_bytes())?;
    Ok(p)
}

fn read_msg(r: &mut impl Read) -> Option<serde_json::Value> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).ok()?;
    let n = u32::from_le_bytes(len) as usize;
    if n > 1 << 20 {
        return None; // 拡張機能から送るものは小さい
    }
    let mut b = vec![0u8; n];
    r.read_exact(&mut b).ok()?;
    serde_json::from_slice(&b).ok()
}

fn send(out: &Mutex<std::io::Stdout>, v: &serde_json::Value) {
    let b = v.to_string().into_bytes();
    let mut o = out.lock().unwrap();
    let _ = o.write_all(&(b.len() as u32).to_le_bytes());
    let _ = o.write_all(&b);
    let _ = o.flush();
}

fn hello() -> serde_json::Value {
    match crate::ensure_running() {
        Ok(rt) => serde_json::json!({"type": "hello", "ok": true, "port": rt.port, "token": rt.token, "version": env!("CARGO_PKG_VERSION")}),
        Err(e) => serde_json::json!({"type": "hello", "ok": false, "message": format!("{e:#}")}),
    }
}

pub fn host(origin: &str) -> anyhow::Result<()> {
    if !allowed_origins().iter().any(|o| o == origin) {
        anyhow::bail!("この拡張機能({origin})には、verEve を使う許可がありません");
    }
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let mut input = std::io::stdin().lock();
    let mut watching = false;
    while let Some(msg) = read_msg(&mut input) {
        if msg.get("type").and_then(|t| t.as_str()) == Some("hello") {
            send(&out, &hello());
            if !watching {
                watching = true;
                let out = out.clone();
                std::thread::spawn(move || watch_open(out));
            }
        }
    }
    Ok(())
}

/// 右クリックから来た「開いて」を待ち続けて、拡張機能に送る
fn watch_open(out: Arc<Mutex<std::io::Stdout>>) {
    let dir = engine::config::data_dir();
    loop {
        let Some(rt) = crate::alive(&dir) else {
            std::thread::sleep(Duration::from_secs(2));
            // 常駐が止まった: 起動し直して、新しい番号を知らせる
            send(&out, &hello());
            continue;
        };
        let path = format!("/api/wait-open?t={}", rt.token);
        match crate::http_req("GET", rt.port, &path, engine::api::WAIT_OPEN + Duration::from_secs(10)) {
            Some(body) => {
                let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                if let Some(p) = v.get("path").and_then(|p| p.as_str()) {
                    send(&out, &serde_json::json!({"type": "open", "path": p}));
                }
            }
            None => std::thread::sleep(Duration::from_secs(1)),
        }
    }
}
