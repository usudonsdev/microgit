//! 常駐の処理: 共有フォルダの監視(保存ごとの記録)、自動の Fetch、裏での ZIP の分割。
//!
//! - 監視は、同じファイルの変更が 1.5 秒止まってから記録する(Office は保存の途中で何度も書くため)。
//! - 履歴フォルダの `log/` が変わったら、少し待って Fetch する。念のため 3 分おきにも Fetch する(設計メモ §4.1)。
//! - 起動したときは、共有フォルダの全ファイルを見て、最新の版と中身が違うものを記録する(止まっていた間の変更を拾う)。
//! - ZIP の分割は、保存が 5 秒止まってから行う(保存を遅くしない。preflate メモ §5)。
use crate::engine::Engine;
use crate::share::{self, HISTORY_DIR};
use crate::util::rel_posix;
use notify::{RecursiveMode, Watcher};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

pub const QUIET: Duration = Duration::from_millis(1500);
pub const FETCH_EVERY: Duration = Duration::from_secs(180);
pub const CONVERT_AFTER: Duration = Duration::from_secs(5);
/// 無くなったパスは、もう少し待ってから扱う。名前の変更では、新しい名前の側を先に記録しておき、古い名前の削除と結び付けるため
/// 古いチャンクの整理: 起動して最初の裏の分割の後と、それから 6 時間おき。更新から 10 分たったものだけを消す
pub const GC_EVERY: Duration = Duration::from_secs(6 * 3600);
pub const GC_MIN_AGE: Duration = Duration::from_secs(600);
pub const QUIET_GONE: Duration = Duration::from_millis(3000);

/// 画面に出す状態
#[derive(Default)]
pub struct Status {
    pub last_fetch_unix: AtomicU64,
    pub pending: AtomicUsize,
    /// 保留が最初に見えた時刻(0 = 保留なし)。長く続くときだけ画面に出す(設計メモ §4.1)
    pub pending_since_unix: AtomicU64,
    pub last_error: Mutex<Option<String>>,
}

pub fn now_unix() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn run_fetch(e: &Engine, st: &Status) {
    match share::fetch(e) {
        Ok(s) => {
            st.pending.store(s.pending, Ordering::Relaxed);
            if s.pending == 0 {
                st.pending_since_unix.store(0, Ordering::Relaxed);
            } else if st.pending_since_unix.load(Ordering::Relaxed) == 0 {
                st.pending_since_unix.store(now_unix(), Ordering::Relaxed);
            }
            *st.last_error.lock().unwrap() = None;
        }
        Err(err) => *st.last_error.lock().unwrap() = Some(format!("{err:#}")),
    }
    st.last_fetch_unix.store(now_unix(), Ordering::Relaxed);
}

/// 共有フォルダの全ファイルを記録する(起動時)。
/// 起動時には削除を記録しない(ドライブがまだつながっていないときに、全ファイルを削除と誤らないため。実装メモ §6)
pub fn scan_all(e: &Engine) -> usize {
    scan_dir(e, e.shared())
}

/// フォルダの中を記録する(起動時の全体と、監視で現れたフォルダ。フォルダの名前の変更や移動では、中のファイルの通知が来ないため)
pub fn scan_dir(e: &Engine, dir: &Path) -> usize {
    let mut n = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for f in rd.flatten() {
            let p = f.path();
            let Ok(ft) = f.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                if f.file_name() != HISTORY_DIR {
                    stack.push(p);
                }
            } else if ft.is_file() {
                if unchanged_since_last_record(e, &p) {
                    continue; // 中身を読まずに済ませる(起動のたびに全ファイルを読まない)
                }
                if let Ok(Some(_)) = e.record_file(&p) {
                    n += 1;
                }
            }
        }
    }
    n
}

/// 大きさが最新の版と同じで、更新時刻が最新の版の記録より前なら、変わっていないとみなす(起動時の確認だけで使う)
fn unchanged_since_last_record(e: &Engine, p: &Path) -> bool {
    let (Some(rel), Ok(meta)) = (e.rel_of(p), std::fs::metadata(p)) else { return false };
    let Some(last) = e.latest(&rel) else { return false };
    let Ok(mtime) = meta.modified() else { return false };
    let Ok(t) = chrono::DateTime::parse_from_rfc3339(&last.time) else { return false };
    let mtime: chrono::DateTime<chrono::Utc> = mtime.into();
    meta.len() == last.size && mtime <= t.with_timezone(&chrono::Utc)
}

/// 監視と自動の Fetch を、呼び出したスレッドで回し続ける
pub fn run_loop(e: Arc<Engine>, st: Arc<Status>) -> anyhow::Result<()> {
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let mut w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            if matches!(ev.kind, notify::EventKind::Access(_)) {
                return;
            }
            for p in ev.paths {
                let _ = tx.send(p);
            }
        }
    })?;
    w.watch(e.shared(), RecursiveMode::Recursive)?;
    // 先にチームの版を取り込んでから、全ファイルを見る。逆だと、Drive が届けた他の人の本文を自分の保存として記録してしまう(レビュー #3)
    run_fetch(&e, &st);
    scan_all(&e);
    let root = std::fs::canonicalize(e.shared()).unwrap_or_else(|_| e.shared().to_path_buf());
    let mut dirty: HashMap<PathBuf, Instant> = HashMap::new();
    let mut log_changed: Option<Instant> = None;
    let mut last_fetch = Instant::now();
    let mut last_save = Instant::now();
    let mut need_convert = true;
    let mut last_gc: Option<Instant> = None;
    loop {
        match rx.recv_timeout(Duration::from_millis(300)) {
            Ok(p) => {
                if is_under_log(&root, e.shared(), &p) {
                    log_changed = Some(Instant::now());
                } else {
                    dirty.insert(p, Instant::now());
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => anyhow::bail!("監視が止まりました"),
        }
        let now = Instant::now();
        // ある(ファイル・フォルダ)ものを先に、無くなったものを後に扱う(名前の変更を見分けるため)
        let mut ready: Vec<(bool, PathBuf)> = dirty
            .iter()
            .filter_map(|(p, t)| {
                let here = std::fs::symlink_metadata(p).is_ok();
                (now.duration_since(*t) >= if here { QUIET } else { QUIET_GONE }).then(|| (!here, p.clone()))
            })
            .collect();
        ready.sort();
        for (gone, p) in ready {
            dirty.remove(&p);
            let res = if gone {
                e.record_gone(&p).map(|v| v.len())
            } else if p.is_dir() {
                Ok(if e.rel_of(&p).is_some() { scan_dir(&e, &p) } else { 0 })
            } else {
                e.record_file(&p).map(|r| r.is_some() as usize)
            };
            match res {
                Ok(0) => {}
                Ok(_) => {
                    last_save = Instant::now();
                    need_convert = true;
                }
                Err(err) => *st.last_error.lock().unwrap() = Some(format!("{}: {err:#}", p.display())),
            }
        }
        if let Some(t) = log_changed {
            if now.duration_since(t) >= Duration::from_secs(2) {
                log_changed = None;
                run_fetch(&e, &st);
                last_fetch = Instant::now();
            }
        }
        if now.duration_since(last_fetch) >= FETCH_EVERY {
            run_fetch(&e, &st);
            last_fetch = Instant::now();
        }
        if need_convert && dirty.is_empty() && now.duration_since(last_save) >= CONVERT_AFTER {
            need_convert = false;
            if let Err(err) = e.convert_pending() {
                *st.last_error.lock().unwrap() = Some(format!("裏での整理に失敗: {err:#}"));
            }
        }
        if !need_convert && dirty.is_empty() && last_gc.is_none_or(|t| now.duration_since(t) >= GC_EVERY) {
            last_gc = Some(Instant::now());
            if let Err(err) = e.gc_local(GC_MIN_AGE) {
                eprintln!("古いチャンクの整理をしなかった: {err:#}"); // 画面には出さない(利用者にできることが無く、履歴は失われていない)
            }
        }
    }
}

fn is_under_log(root: &Path, shared: &Path, p: &Path) -> bool {
    let rel = rel_posix(root, p).or_else(|| rel_posix(shared, p));
    match rel {
        Some(r) => r.starts_with(&format!("{HISTORY_DIR}/log/")),
        None => false,
    }
}
