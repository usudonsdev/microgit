//! Chrome 拡張機能のための API(実装メモ §8)。
//!
//! 拡張機能は、パソコン側のアプリ(ネイティブメッセージングのホスト、`main.rs` の `native_host`)から、常駐の待ち受けの番号と
//! 合言葉を受け取り、この API を `fetch` で呼ぶ。合言葉は、クエリの `t` か、ヘッダー `X-VerEve-Token` で渡す。
//! 拡張機能のページは `host_permissions` で 127.0.0.1 への読み書きを許されているので、CORS のヘッダーは返さない
//! (返さないことで、ふつうのウェブページからは読めない)。
//!
//! 版の言葉(設計メモ §7.3)は、HTML の画面と同じ `ui::version_labels` で作る。拡張機能の側では言葉を作らない。
use crate::engine::RestoreOutcome;
use crate::model::Kind;
use crate::service;
use crate::share;
use crate::ui::{self, App};
use crate::util::abs_from_rel;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tiny_http::{Header, Response};

type Resp = Response<std::io::Cursor<Vec<u8>>>;

/// 拡張機能が「開いてほしいファイル」を待つ長さ(ホストは、返ってきたらすぐまた待つ)
pub const WAIT_OPEN: Duration = Duration::from_secs(25);

fn json_resp(v: Value) -> Resp {
    Response::from_data(v.to_string().into_bytes())
        .with_header(Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap())
        .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap())
        .with_header(Header::from_bytes("X-Content-Type-Options", "nosniff").unwrap())
}

fn err(status: u16, msg: &str) -> Resp {
    json_resp(json!({"ok": false, "message": msg})).with_status_code(status)
}

pub fn status(app: &Arc<App>) -> Resp {
    let base = format!("http://127.0.0.1:{}", app.port);
    let Some(e) = app.engine() else {
        return json_resp(json!({
            "ok": true, "configured": false,
            "setup_url": format!("{base}/setup?t={}", app.token),
        }));
    };
    let st = &app.status;
    let since = st.pending_since_unix.load(Ordering::Relaxed);
    let pending_long = st.pending.load(Ordering::Relaxed) > 0 && since > 0 && service::now_unix().saturating_sub(since) >= 60;
    let (_, online) = ui::online_only_count(e.shared());
    let files: Vec<Value> = e
        .all_paths()
        .into_iter()
        .take(50)
        .map(|(rel, r)| {
            let state = match (&r.kind, &r.renamed_to) {
                (Kind::Delete, Some(_)) => "renamed",
                (Kind::Delete, None) => "deleted",
                _ => "",
            };
            json!({
                "rel": rel,
                "name": rel.rsplit('/').next().unwrap_or(&rel),
                "abs": abs_from_rel(e.shared(), &rel).display().to_string(),
                "time": ui::local_time(&r.time),
                "who": ui::who(&e, &r.device, &r.author),
                "state": state,
                "renamed_to": r.renamed_to,
            })
        })
        .collect();
    json_resp(json!({
        "ok": true, "configured": true,
        "shared_folder": e.shared().display().to_string(),
        "display_name": e.cfg.display_name,
        "unpublished": e.unpublished_count(),
        "pending_long": pending_long,
        "last_error": st.last_error.lock().unwrap().clone(),
        "online_only": online,
        "files": files,
        "home_url": format!("{base}/?t={}", app.token),
    }))
}

/// 版の一覧。版の画面を開いたときと同じく、いまの中身の記録・消えたファイルの記録・取り込みを先に行う(設計メモ §4.1)
pub fn versions(app: &Arc<App>, q: &HashMap<String, String>) -> Resp {
    let Some(e) = app.engine() else { return err(409, "まだ設定されていません") };
    let abs = PathBuf::from(q.get("path").cloned().unwrap_or_default());
    let Some(rel) = e.rel_of(&abs) else {
        return json_resp(json!({"ok": true, "targeted": false, "name": abs.file_name().map(|n| n.to_string_lossy().to_string()), "abs": abs.display().to_string()}));
    };
    let _ = e.record_file(&abs);
    let _ = e.record_gone(&abs);
    service::run_fetch(&e, &app.status);
    let vs: Vec<Value> = e
        .versions(&rel)
        .iter()
        .map(|v| {
            let (what, tags) = ui::version_labels(&rel, v);
            let deleted = v.kind == Kind::Delete;
            json!({
                "id": v.id,
                "time": ui::local_time(&v.time),
                "who": ui::who(&e, if v.mine { &e.cfg.device_id } else { "" }, &v.author),
                "what": what,
                "tags": tags.iter().map(|(k, t)| json!({"kind": k, "text": t})).collect::<Vec<_>>(),
                "size": if deleted { String::new() } else { ui::size_text(v.size) },
                "can_restore": !deleted && !v.is_current,
                "can_export": !deleted,
            })
        })
        .collect();
    json_resp(json!({
        "ok": true, "targeted": true,
        "name": rel.rsplit('/').next().unwrap_or(&rel),
        "rel": rel,
        "abs": abs.display().to_string(),
        "exists": abs.exists(),
        "pending_long": app.status.pending.load(Ordering::Relaxed) > 0,
        "versions": vs,
    }))
}

pub fn restore(app: &Arc<App>, q: &HashMap<String, String>) -> Resp {
    let Some(e) = app.engine() else { return err(409, "まだ設定されていません") };
    let abs = PathBuf::from(q.get("path").cloned().unwrap_or_default());
    let Some(rel) = e.rel_of(&abs) else { return err(400, "このファイルは対象外です。") };
    let id = q.get("id").cloned().unwrap_or_default();
    let time = e.get(&id).map(|r| ui::short_time(&r.time)).unwrap_or_default();
    match e.restore(&rel, &id) {
        Ok(RestoreOutcome::Stacked { .. }) => json_resp(json!({"ok": true, "message": format!("{time} の版に戻しました。戻す前の内容は、ひとつ前の版として残っています。")})),
        Ok(RestoreOutcome::Unchanged) => json_resp(json!({"ok": true, "message": "いまの内容が、その版と同じなので、何もしませんでした。"})),
        Err(er) => json_resp(json!({"ok": false, "message": format!("戻せませんでした: {er:#}")})),
    }
}

pub fn publish(app: &Arc<App>) -> Resp {
    let Some(e) = app.engine() else { return err(409, "まだ設定されていません") };
    match share::publish(&e) {
        Ok(s) => json_resp(json!({"ok": true, "message": format!("{} 件の版を、チームに共有しました。Google ドライブの同期が終わると、チームの人に見えるようになります。", s.records)})),
        Err(er) => json_resp(json!({"ok": false, "message": format!("共有できませんでした: {er:#}")})),
    }
}

/// 版の中身。名前は `X-VerEve-Filename`(パーセント符号化)で返す。拡張機能は、これを「名前を付けて保存」の初めの名前にする
pub fn download(app: &Arc<App>, q: &HashMap<String, String>) -> Resp {
    let Some(e) = app.engine() else { return err(409, "まだ設定されていません") };
    let id = q.get("id").cloned().unwrap_or_default();
    let Some(r) = e.get(&id).filter(|r| r.kind != Kind::Delete) else { return err(404, "その版が見つかりません") };
    match e.materialize(&r) {
        Ok(bytes) => {
            let (ext, fname) = ui::download_name(&r);
            Response::from_data(bytes)
                .with_header(Header::from_bytes("Content-Type", "application/octet-stream").unwrap())
                .with_header(ui::content_disposition(&ext, &fname))
                .with_header(Header::from_bytes("X-VerEve-Filename", ui::enc(&fname)).unwrap())
        }
        Err(er) => err(500, &format!("この版を組み立て直せませんでした: {er:#}")),
    }
}

/// 右クリックの「過去のバージョンを確認」から: 拡張機能がつながっていれば、拡張機能に開いてもらう(返り値 "queued")。
/// つながっていなければ "no-host" を返し、呼び出し側(`vereve-desk show`)は、これまでどおりブラウザで画面を開く
pub fn open_request(app: &Arc<App>, q: &HashMap<String, String>) -> Resp {
    let path = q.get("path").cloned().unwrap_or_default();
    if !app.host_connected() {
        return json_resp(json!({"ok": true, "result": "no-host"}));
    }
    let mut g = app.open_requests.lock().unwrap();
    g.push_back(path);
    app.open_cv.notify_all();
    json_resp(json!({"ok": true, "result": "queued"}))
}

/// ネイティブメッセージングのホストが呼ぶ: 開いてほしいファイルを、最大 `WAIT_OPEN` 待って返す(無ければ path は null)
pub fn wait_open(app: &Arc<App>) -> Resp {
    let _waiting = app.host_waiting();
    let mut g = app.open_requests.lock().unwrap();
    if g.is_empty() {
        g = app.open_cv.wait_timeout(g, WAIT_OPEN).unwrap().0;
    }
    let path = g.pop_front();
    json_resp(json!({"ok": true, "path": path}))
}
