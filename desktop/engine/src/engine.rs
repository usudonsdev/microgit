//! 履歴エンジン: 保存ごとの記録、ZIP 文書の分割(裏で)、版の一覧、同じファイルに版を重ねる復元。
//!
//! 不変条件(設計メモ §5、§7.1、preflate メモ §4・§5):
//! - 保存ごとの記録は、共有フォルダに書かない(書くのは Publish だけ)。
//! - 記録はまずファイル全体で持つ。ZIP の分割は後で行い、組み立て直しが SHA-256 で一致したときだけ置き換える。
//! - Publish した記録は書き換えない。
//! - 戻すときは、組み立て直した中身を記録の SHA-256 と照らしてから書く。
//! - 同じファイルに版を重ねる前に、いまの中身が履歴にあることを確かめ、無ければ先に記録する。
use crate::config::{store_dir, Config};
use crate::model::{Content, Kind, Record, ZipPart, RECORD_FORMAT};
use crate::ooxml;
use crate::store::{ensure_dir, ChunkStore};
use crate::util::{abs_from_rel, is_ignored_rel, path_key, rel_posix, sha256_hex, write_atomic};
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Default, Serialize, Deserialize)]
struct State {
    next_seq: u64,
    /// この連番までの自分の記録は、共有フォルダに出してある
    published_upto: u64,
}

struct Inner {
    state: State,
    /// path_key → その path の記録(時刻の古い順)
    by_path: HashMap<String, Vec<Record>>,
    /// id → (path_key, 何番目)
    ids: HashMap<String, (String, usize)>,
}

pub struct Engine {
    pub cfg: Config,
    /// チーム ID。まだ何も Publish していない端末は、履歴フォルダの目印に合わせて変えることがある(share::effective_team)
    team: Mutex<String>,
    /// Publish・Fetch・裏での分割を、1 つずつ行うための錠(レビュー #6・#7: 分割と Publish、取り込みと Publish の食い違いを防ぐ)
    pub(crate) op: Mutex<()>,
    /// 分けられない(ZIP でない、分けても一致しない、読めない)と分かった記録。毎回読み直さないため(レビュー #5)
    no_convert: Mutex<std::collections::HashSet<String>>,
    /// チャンクを入れてから記録を書くまでの間は read で持つ。古いチャンクの整理(gc_local)は write で持つ。
    /// 整理が、入れたばかりでまだ記録に載っていないチャンク(または、すでにあったので入れ直さなかったチャンク)を消さないため
    chunk_use: std::sync::RwLock<()>,
    /// 戻すときの、利用者のファイルへの書き込みの間だけ持つ。トレイの「終了」は、これを待ってから終わる(書きかけで切らないため)
    writing: Mutex<()>,
    /// ファイルを読んだときに見た (更新時刻, 大きさ)。起動時などの確認で、両方が同じなら読まない(レビュー 2026-12-19 #2)
    seen: Mutex<HashMap<String, (i128, u64)>>,
    seen_dirty: std::sync::atomic::AtomicBool,
    seen_path: PathBuf,
    pub dir: PathBuf,
    pub local: ChunkStore,
    records_dir: PathBuf,
    state_path: PathBuf,
    inner: Mutex<Inner>,
}

#[derive(Debug, PartialEq)]
pub enum RestoreOutcome {
    /// 新しい版として重ねた。いまの中身を先に記録したなら `saved_current` が true
    Stacked { new_id: String, saved_current: bool },
    /// 戻したい版と、いまの中身が同じだった。何もしていない(設計メモ §7.1)
    Unchanged,
}

/// 版の画面に出す 1 行分(設計メモ §7.2・§7.3 の言葉は画面の側で付ける)
#[derive(Debug, Clone, Serialize)]
pub struct VersionView {
    pub id: String,
    pub time: String,
    pub author: String,
    pub mine: bool,
    pub kind: Kind,
    pub restored_from_time: Option<String>,
    pub size: u64,
    pub published: bool,
    /// 他の人が、この前の版を知らずに別に編集した版
    pub diverged: bool,
    pub is_current: bool,
    /// この版を記録したときのファイルの名前(名前を変える前の版なら、古い名前)
    pub path: String,
    /// 削除の記録で、名前の変更だったときの新しい名前
    pub renamed_to: Option<String>,
}

impl Engine {
    pub fn open(cfg: Config, dir: &Path) -> Result<Self> {
        let sd = store_dir(dir, &cfg.shared_folder);
        ensure_dir(&sd)?;
        let local = ChunkStore::new(sd.join("chunks"));
        let records_dir = sd.join("records");
        ensure_dir(&records_dir)?;
        let state_path = sd.join("state.json");
        let state: State = match fs::read_to_string(&state_path) {
            Ok(s) => serde_json::from_str(&s).context("state.json の形式が正しくない")?,
            Err(_) => State::default(),
        };
        let e = Engine {
            team: Mutex::new(cfg.team_id.clone()),
            op: Mutex::new(()),
            no_convert: Mutex::new(Default::default()),
            chunk_use: std::sync::RwLock::new(()),
            writing: Mutex::new(()),
            seen: Mutex::new(fs::read_to_string(sd.join("seen.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()),
            seen_dirty: Default::default(),
            seen_path: sd.join("seen.json"),
            cfg,
            dir: dir.to_path_buf(),
            local,
            records_dir,
            state_path,
            inner: Mutex::new(Inner { state, by_path: HashMap::new(), ids: HashMap::new() }),
        };
        e.load_records()?;
        Ok(e)
    }

    fn load_records(&self) -> Result<()> {
        let mut all = Vec::new();
        for dev in fs::read_dir(&self.records_dir)? {
            let dev = dev?;
            if !dev.file_type()?.is_dir() {
                continue;
            }
            for f in fs::read_dir(dev.path())? {
                let f = f?;
                let name = f.file_name().to_string_lossy().to_string();
                if !crate::model::is_record_file_name(&name) {
                    continue;
                }
                let s = fs::read_to_string(f.path())?;
                match serde_json::from_str::<Record>(&s) {
                    Ok(r) => all.push(r),
                    Err(e) => eprintln!("記録 {} を読めない: {e}", f.path().display()),
                }
            }
        }
        let mut g = self.inner.lock().unwrap();
        let mut max_seq = 0;
        for r in all {
            if r.device == self.cfg.device_id {
                max_seq = max_seq.max(r.seq);
            }
            insert(&mut g, r);
        }
        if g.state.next_seq <= max_seq {
            g.state.next_seq = max_seq + 1;
        }
        if g.state.next_seq == 0 {
            g.state.next_seq = 1;
        }
        Ok(())
    }

    fn save_state(&self, st: &State) -> Result<()> {
        write_atomic(&self.state_path, serde_json::to_string(st)?.as_bytes())?;
        Ok(())
    }

    fn record_path(&self, r: &Record) -> PathBuf {
        self.records_dir.join(&r.device).join(r.file_name())
    }

    fn write_record(&self, r: &Record) -> Result<()> {
        write_atomic(&self.record_path(r), serde_json::to_string_pretty(r)?.as_bytes())?;
        Ok(())
    }

    pub fn team_id(&self) -> String {
        self.team.lock().unwrap().clone()
    }

    /// チーム ID を変えて、設定にも書く(share::effective_team からだけ呼ぶ)
    pub(crate) fn adopt_team(&self, team: &str) -> Result<()> {
        let mut c = self.cfg.clone();
        c.team_id = team.to_string();
        c.team_generated = false;
        crate::config::save(&self.dir, &c)?;
        *self.team.lock().unwrap() = team.to_string();
        Ok(())
    }

    pub fn published_upto(&self) -> u64 {
        self.inner.lock().unwrap().state.published_upto
    }

    pub fn shared(&self) -> &Path {
        &self.cfg.shared_folder
    }

    /// 履歴の対象か: 共有フォルダの中の、無視しないファイル(設計メモ §7.2。アップロード済みかは判定できないので、中にあることで代える)
    pub fn rel_of(&self, abs: &Path) -> Option<String> {
        let root = crate::util::norm_path(self.shared());
        let abs = crate::util::norm_path(abs);
        let rel = rel_posix(&root, &abs)?;
        (!is_ignored_rel(&rel)).then_some(rel)
    }

    pub fn latest(&self, rel: &str) -> Option<Record> {
        let g = self.inner.lock().unwrap();
        g.by_path.get(&path_key(rel)).and_then(|v| v.last().cloned())
    }

    pub fn get(&self, id: &str) -> Option<Record> {
        let g = self.inner.lock().unwrap();
        let (k, i) = g.ids.get(id)?;
        g.by_path.get(k).and_then(|v| v.get(*i)).cloned()
    }

    pub fn has_record(&self, id: &str) -> bool {
        self.inner.lock().unwrap().ids.contains_key(id)
    }

    pub fn all_paths(&self) -> Vec<(String, Record)> {
        let g = self.inner.lock().unwrap();
        let mut v: Vec<_> = g.by_path.values().filter_map(|v| v.last().map(|r| (r.path.clone(), r.clone()))).collect();
        v.sort_by(|a, b| b.1.time.cmp(&a.1.time));
        v
    }

    /// ファイルを読む。Office が書いている途中などで読めないときは、少し待って数回やり直す
    fn read_file(abs: &Path) -> Result<Vec<u8>> {
        let mut last = None;
        for i in 0..5 {
            match fs::read(abs) {
                Ok(b) => return Ok(b),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(e.into()),
                Err(e) => last = Some(e),
            }
            std::thread::sleep(std::time::Duration::from_millis(200 * (i + 1)));
        }
        Err(anyhow!("{} を読めない: {}", abs.display(), last.unwrap()))
    }

    /// 保存を記録する。中身が、そのファイルの最新の版と同じなら記録しない(None)。
    /// 最新の版が他の人のもので、中身が同じなら、Drive が届けた本文なので記録しない(設計メモ §4 の表)。
    pub fn record_file(&self, abs: &Path) -> Result<Option<Record>> {
        let Some(rel) = self.rel_of(abs) else { return Ok(None) };
        let Ok(meta) = fs::metadata(abs) else { return Ok(None) };
        if !meta.is_file() {
            return Ok(None);
        }
        // オンライン専用のファイルは読まない(読むとダウンロードが始まる。手元にあるのは他の人の変更なので、取り込みで足りる)
        if crate::util::is_online_only(&meta) {
            return Ok(None);
        }
        // 読む前に見る(読んでいる間に変わったら、更新時刻が変わるので、次の確認で読み直す)
        let stamp = file_stamp(&meta);
        let bytes = Self::read_file(abs)?;
        let r = self.record_bytes(&rel, &bytes, Kind::Save, None)?;
        if let Some(st) = stamp {
            self.seen.lock().unwrap().insert(path_key(&rel), st);
            self.seen_dirty.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        Ok(r)
    }

    /// 前に読んだときから、更新時刻も大きさも変わっていないか(変わっていなければ読まなくてよい)
    pub fn unchanged_since_seen(&self, abs: &Path) -> bool {
        let (Some(rel), Ok(meta)) = (self.rel_of(abs), fs::metadata(abs)) else { return false };
        let Some(st) = file_stamp(&meta) else { return false };
        self.seen.lock().unwrap().get(&path_key(&rel)) == Some(&st) && self.latest(&rel).is_some_and(|l| l.kind != Kind::Delete)
    }

    /// 見た (更新時刻, 大きさ) を書き出す(変わっていれば)
    pub fn flush_seen(&self) {
        if self.seen_dirty.swap(false, std::sync::atomic::Ordering::Relaxed) {
            let s = serde_json::to_vec(&*self.seen.lock().unwrap()).unwrap_or_default();
            let _ = write_atomic(&self.seen_path, &s);
        }
    }

    /// 終了の前に呼ぶ: 戻しの書き込みと、Publish・Fetch・分割・整理が終わるのを待ち、その後は始めさせない
    pub fn quiesce(&self) -> (std::sync::MutexGuard<'_, ()>, std::sync::MutexGuard<'_, ()>) {
        let w = self.writing.lock().unwrap();
        let o = self.op.lock().unwrap();
        self.flush_seen();
        (w, o)
    }

    fn record_bytes(&self, rel: &str, bytes: &[u8], kind: Kind, restored_from: Option<String>) -> Result<Option<Record>> {
        let sha = sha256_hex(bytes);
        let latest = self.latest(rel);
        if kind == Kind::Save {
            if let Some(l) = &latest {
                if l.sha256 == sha {
                    return Ok(None);
                }
            }
        }
        let _use = self.chunk_use.read().unwrap();
        let chunks = self.local.put_chunked(bytes)?;
        let mut g = self.inner.lock().unwrap();
        // ロックを取り直した後で、もう一度だけ確かめる(監視と復元が同時に来たとき)
        if kind == Kind::Save {
            if let Some(l) = g.by_path.get(&path_key(rel)).and_then(|v| v.last()) {
                if l.sha256 == sha {
                    return Ok(None);
                }
            }
        }
        let r = self.push_record(&mut g, rel, kind, restored_from, None, bytes.len() as u64, sha, Content::Whole { chunks })?;
        Ok(Some(r))
    }

    /// 記録を 1 つ作って書く(`inner` の錠を持って呼ぶ)
    #[allow(clippy::too_many_arguments)]
    fn push_record(
        &self,
        g: &mut Inner,
        rel: &str,
        kind: Kind,
        restored_from: Option<String>,
        renamed_to: Option<String>,
        size: u64,
        sha: String,
        content: Content,
    ) -> Result<Record> {
        let seq = g.state.next_seq;
        let parent = g.by_path.get(&path_key(rel)).and_then(|v| v.last()).map(|r| r.id.clone());
        let mut r = Record {
            format: RECORD_FORMAT,
            id: String::new(),
            device: self.cfg.device_id.clone(),
            author: self.cfg.display_name.clone(),
            seq,
            path: rel.to_string(),
            time: now_rfc3339(g, rel),
            kind,
            restored_from,
            parent,
            renamed_to,
            size,
            sha256: sha,
            content,
        };
        r.id = r.compute_id();
        self.write_record(&r)?;
        g.state.next_seq = seq + 1;
        let st = State { next_seq: g.state.next_seq, published_upto: g.state.published_upto };
        self.save_state(&st)?;
        insert(g, r.clone());
        Ok(r)
    }

    /// ファイル(またはフォルダ)が無くなったことを記録する(監視から。実装メモ §6)。
    /// フォルダなら、その中の、履歴のあるファイルをすべて扱う。
    /// 同じ中身のファイルが、少し前に別の名前で現れていれば、削除ではなく名前の変更として記録する。
    /// 共有フォルダそのものが見えないとき(ドライブが外れている、など)は、何も記録しない(全ファイルを削除と誤らないため)
    pub fn record_gone(&self, abs: &Path) -> Result<Vec<Record>> {
        if !self.shared().is_dir() || exists(abs) {
            return Ok(Vec::new());
        }
        let Some(rel) = self.rel_of(abs) else { return Ok(Vec::new()) };
        let key = path_key(&rel);
        let prefix = format!("{key}/");
        let mut g = self.inner.lock().unwrap();
        let mut gone: Vec<Record> = g
            .by_path
            .iter()
            .filter(|(k, _)| **k == key || k.starts_with(&prefix))
            .filter_map(|(_, v)| v.last())
            .filter(|l| l.kind != Kind::Delete && !exists(&abs_from_rel(self.shared(), &l.path)))
            .cloned()
            .collect();
        gone.sort_by(|a, b| a.path.cmp(&b.path));
        let now = chrono::Utc::now();
        let mut claimed: Vec<String> = Vec::new();
        let mut out = Vec::new();
        for l in gone {
            // 消えたフォルダより後ろの部分(ファイルそのものが消えたときは、ファイル名)
            let suffix = if path_key(&l.path) == key { l.path.rsplit('/').next().unwrap_or(&l.path).to_string() } else { l.path[rel.len() + 1..].to_string() };
            let to = self.rename_target(&g, &l, &suffix, now, &claimed);
            if let Some(t) = &to {
                claimed.push(path_key(t));
            }
            let r = self.push_record(&mut g, &l.path, Kind::Delete, None, to, 0, String::new(), Content::Whole { chunks: Vec::new() })?;
            out.push(r);
        }
        Ok(out)
    }

    /// 無くなったファイル `l` の行き先らしい、新しい名前を探す: この端末が少し前(2 分以内)に記録した「保存」で、
    /// 中身が同じで、その名前で最初の版(または削除の後の最初の版)で、いまもあるもの
    /// 候補が複数あるときは、消えたフォルダより後ろの部分が同じもの、次にファイル名が同じものを選ぶ。それでも決まらなければ、名前の変更とみなさない
    /// (同じ中身のファイルが複数あるフォルダの名前の変更で、対応が入れ替わらないように。レビュー 2026-12-19 #4)
    fn rename_target(&self, g: &Inner, l: &Record, suffix: &str, now: chrono::DateTime<chrono::Utc>, claimed: &[String]) -> Option<String> {
        let me = &self.cfg.device_id;
        let lk = path_key(&l.path);
        let mut cands: Vec<&Record> = Vec::new();
        for (k, v) in &g.by_path {
            if *k == lk || claimed.contains(k) {
                continue;
            }
            let Some(r) = v.last() else { continue };
            let fresh = v.len() == 1 || v[v.len() - 2].kind == Kind::Delete;
            let recent = chrono::DateTime::parse_from_rfc3339(&r.time)
                .map(|t| now.signed_duration_since(t.with_timezone(&chrono::Utc)) <= chrono::Duration::seconds(RENAME_WINDOW_SECS))
                .unwrap_or(false);
            if fresh && recent && &r.device == me && r.kind == Kind::Save && r.sha256 == l.sha256 && exists(&abs_from_rel(self.shared(), &r.path)) {
                cands.push(r);
            }
        }
        if cands.len() == 1 {
            return Some(cands[0].path.clone());
        }
        let sk = path_key(suffix);
        let by_suffix: Vec<_> = cands.iter().filter(|r| { let k = path_key(&r.path); k == sk || k.ends_with(&format!("/{sk}")) }).collect();
        if by_suffix.len() == 1 {
            return Some(by_suffix[0].path.clone());
        }
        let name = path_key(l.path.rsplit('/').next().unwrap_or(&l.path));
        let by_name: Vec<_> = cands.iter().filter(|r| path_key(r.path.rsplit('/').next().unwrap_or(&r.path)) == name).collect();
        (by_name.len() == 1).then(|| by_name[0].path.clone())
    }

    /// そのファイルの版を、古い名前のときの版も含めて、古い順に並べる(名前の変更の記録をたどる)。
    /// 古い名前の版は、その名前の「その回」の分だけ: 名前の変更の削除の記録より前で、その名前の直前の削除より後のもの。
    /// たどった先でも、その時間の幅の中の名前の変更だけをたどる(同じ名前を使い直したとき、別のファイルの版を混ぜないため。レビュー 2026-12-19 #3)
    fn lineage(g: &Inner, rel: &str) -> Vec<Record> {
        let start = path_key(rel);
        let mut out: Vec<Record> = g.by_path.get(&start).cloned().unwrap_or_default();
        let mut seen_deletes: Vec<String> = Vec::new();
        // (名前, 幅の下限(これより後), 幅の上限(これ以下))
        let mut queue: Vec<(String, Option<String>, Option<String>)> = vec![(start, None, None)];
        while let Some((k, lo, hi)) = queue.pop() {
            let in_window = |t: &str| lo.as_deref().is_none_or(|l| t > l) && hi.as_deref().is_none_or(|h| t <= h);
            let froms: Vec<&Record> = g
                .by_path
                .values()
                .flatten()
                .filter(|r| r.kind == Kind::Delete && r.renamed_to.as_deref().map(path_key).as_ref() == Some(&k) && in_window(&r.time))
                .collect();
            for d in froms {
                if seen_deletes.contains(&d.id) {
                    continue;
                }
                seen_deletes.push(d.id.clone());
                let dk = path_key(&d.path);
                let Some(v) = g.by_path.get(&dk) else { continue };
                let prev_delete = v.iter().filter(|r| r.kind == Kind::Delete && r.id != d.id && r.time < d.time).map(|r| r.time.clone()).max();
                out.extend(v.iter().filter(|r| prev_delete.as_deref().is_none_or(|p| r.time.as_str() > p) && r.time <= d.time).cloned());
                queue.push((dk, prev_delete, Some(d.time.clone())));
            }
        }
        out.sort_by(|a, b| (a.time.as_str(), a.device.as_str(), a.seq).cmp(&(b.time.as_str(), b.device.as_str(), b.seq)));
        out.dedup_by(|a, b| a.id == b.id);
        out
    }

    /// 記録から、ファイルの中身を組み立てる。記録の SHA-256 と合わなければ失敗する
    pub fn materialize(&self, r: &Record) -> Result<Vec<u8>> {
        if r.kind == Kind::Delete {
            bail!("削除の記録には、中身がない");
        }
        // 組み立てている間に、整理がチャンクを消さないように(レビュー 2026-12-19 #9)
        let _use = self.chunk_use.read().unwrap();
        let bytes = match &r.content {
            Content::Whole { chunks } => self.local.get_concat(chunks)?,
            Content::Zip { skeleton, offsets, parts, preflate, format } => {
                if preflate != ooxml::PREFLATE_VERSION || *format != ooxml::FORMAT_VERSION {
                    bail!("この版は、別の版の preflate({preflate}、形式 {format})で記録されていて、この版のアプリでは戻せない");
                }
                let mut ps = Vec::new();
                for p in parts {
                    let data = match p.mode.as_str() {
                        "preflate" => ooxml::PartData::Preflate {
                            plain: self.local.get_concat(&p.data)?,
                            corrections: self.local.get_concat(&p.corrections)?,
                        },
                        "stored" => ooxml::PartData::Stored { plain: self.local.get_concat(&p.data)? },
                        "raw" => ooxml::PartData::Raw { compressed: self.local.get_concat(&p.data)? },
                        m => bail!("部品の種類 {m} を知らない"),
                    };
                    ps.push(ooxml::Part { name: p.name.clone(), data });
                }
                let s = ooxml::Split::Zip { skeleton: self.local.get_concat(skeleton)?, offsets: offsets.clone(), parts: ps };
                ooxml::rebuild(&s).map_err(|e| anyhow!(e))?
            }
        };
        if sha256_hex(&bytes) != r.sha256 {
            bail!("版 {} を組み立て直した中身が、記録したときと一致しない", r.id);
        }
        Ok(bytes)
    }

    /// まだ Publish していない自分の記録のうち、ZIP の文書を分けた形に置き換える(裏の処理。preflate メモ §5)。
    /// 置き換えた数を返す
    pub fn convert_pending(&self) -> Result<usize> {
        let _op = self.op.lock().unwrap();
        self.convert_pending_locked()
    }

    /// `op` の錠を持っている呼び出し元から使う
    pub(crate) fn convert_pending_locked(&self) -> Result<usize> {
        let skip = self.no_convert.lock().unwrap().clone();
        let todo: Vec<Record> = {
            let g = self.inner.lock().unwrap();
            g.by_path
                .values()
                .flatten()
                .filter(|r| r.device == self.cfg.device_id && r.seq > g.state.published_upto)
                .filter(|r| r.kind != Kind::Delete && matches!(r.content, Content::Whole { .. }) && !skip.contains(&r.id))
                .cloned()
                .collect()
        };
        let mut n = 0;
        for r in todo {
            // 1 つの記録が読めなくても、ほかの記録の分割と Publish を止めない(レビュー #5)
            let give_up = |id: &str| {
                self.no_convert.lock().unwrap().insert(id.to_string());
            };
            let Ok(bytes) = self.materialize(&r) else {
                give_up(&r.id);
                continue;
            };
            if !bytes.starts_with(b"PK\x03\x04") {
                give_up(&r.id);
                continue;
            }
            let split = ooxml::split(&bytes);
            let ooxml::Split::Zip { skeleton, offsets, parts } = split else {
                give_up(&r.id);
                continue;
            };
            let mut zp = Vec::new();
            for p in parts {
                let (mode, data, corr) = match p.data {
                    ooxml::PartData::Preflate { plain, corrections } => ("preflate", plain, corrections),
                    ooxml::PartData::Stored { plain } => ("stored", plain, Vec::new()),
                    ooxml::PartData::Raw { compressed } => ("raw", compressed, Vec::new()),
                };
                zp.push(ZipPart {
                    name: p.name,
                    mode: mode.into(),
                    data: self.local.put_chunked(&data)?,
                    corrections: if corr.is_empty() { Vec::new() } else { vec![self.local.put(&corr)?] },
                });
            }
            let mut nr = r.clone();
            nr.content = Content::Zip {
                preflate: ooxml::PREFLATE_VERSION.into(),
                format: ooxml::FORMAT_VERSION,
                skeleton: self.local.put_chunked(&skeleton)?,
                offsets,
                parts: zp,
            };
            // 置き換える前に、新しい形から元に戻ることを確かめる
            if self.materialize(&nr).is_err() {
                give_up(&r.id);
                continue;
            }
            let mut g = self.inner.lock().unwrap();
            if r.seq <= g.state.published_upto || !g.ids.contains_key(&r.id) {
                continue; // 途中で Publish された、または写しとして消された。書き戻さない(レビュー #6)
            }
            self.write_record(&nr)?;
            replace(&mut g, nr);
            n += 1;
        }
        Ok(n)
    }

    /// 版の一覧(新しい順)
    pub fn versions(&self, rel: &str) -> Vec<VersionView> {
        let g = self.inner.lock().unwrap();
        let v = Self::lineage(&g, rel);
        let v = &v;
        // 「いまの内容」は、一覧の最後ではなく、ディスクのファイルの中身で決める(時計のずれや、同じ中身に戻したときも正しく出す)
        let abs = abs_from_rel(self.shared(), rel);
        // オンライン専用のファイルは読まない(読むとダウンロードが始まる)。そのときは「いまの内容」を出さない
        let online_only = fs::metadata(&abs).map(|m| crate::util::is_online_only(&m)).unwrap_or(false);
        let disk = if online_only { None } else { fs::read(&abs).ok().map(|b| sha256_hex(&b)) };
        let cur_idx = disk.as_ref().and_then(|d| v.iter().rposition(|r| &r.sha256 == d));
        let times: HashMap<&str, &str> = v.iter().map(|r| (r.id.as_str(), r.time.as_str())).collect();
        let mut out = Vec::new();
        for (i, r) in v.iter().enumerate() {
            let prev = if i > 0 { Some(&v[i - 1]) } else { None };
            // 親が一覧に無い(消した写しを指している、など)ときは、分岐とはみなさない
            let diverged = match (prev, r.parent.as_deref()) {
                (Some(p), Some(par)) => par != p.id && r.device != p.device && times.contains_key(par),
                (Some(p), None) => r.device != p.device,
                _ => false,
            };
            out.push(VersionView {
                id: r.id.clone(),
                time: r.time.clone(),
                author: r.author.clone(),
                mine: r.device == self.cfg.device_id,
                kind: r.kind.clone(),
                restored_from_time: r.restored_from.as_deref().and_then(|id| times.get(id).map(|s| s.to_string())),
                path: r.path.clone(),
                renamed_to: r.renamed_to.clone(),
                size: r.size,
                published: r.device != self.cfg.device_id || r.seq <= g.state.published_upto,
                diverged,
                is_current: Some(i) == cur_idx,
            });
        }
        out.reverse();
        out
    }

    pub fn unpublished_count(&self) -> usize {
        let g = self.inner.lock().unwrap();
        g.by_path.values().flatten().filter(|r| r.device == self.cfg.device_id && r.seq > g.state.published_upto).count()
    }

    /// 過去の版を、同じファイルに新しい版として重ねる(設計メモ §7.1)
    pub fn restore(&self, rel: &str, id: &str) -> Result<RestoreOutcome> {
        let target = self.get(id).ok_or_else(|| anyhow!("その版が見つからない"))?;
        let in_lineage = {
            let g = self.inner.lock().unwrap();
            Self::lineage(&g, rel).iter().any(|r| r.id == target.id)
        };
        if !in_lineage {
            bail!("その版は、このファイルのものではない");
        }
        if target.kind == Kind::Delete {
            bail!("削除の記録には戻せない");
        }
        let bytes = self.materialize(&target)?;
        let abs = abs_from_rel(self.shared(), rel);
        let mut saved_current = false;
        if abs.is_file() {
            let cur = Self::read_file(&abs)?;
            if sha256_hex(&cur) == target.sha256 {
                return Ok(RestoreOutcome::Unchanged);
            }
            // いまの中身が履歴に無ければ、先に記録する。記録できなければ置き換えない
            if self.record_bytes(rel, &cur, Kind::Save, None)?.is_some() {
                saved_current = true;
            }
        }
        let _w = self.writing.lock().unwrap();
        if let Some(dir) = abs.parent() {
            fs::create_dir_all(dir).context("フォルダを作れない")?; // 消したフォルダの中のファイルを戻すとき
        }
        // そのまま上書きする(一時名からの改名にしない)。Drive for desktop が同じファイルの新しい版として扱う見込みが高いため
        // (設計メモ §6 の検証 7 で確かめる)。開いているアプリが書き込みを拒んだら、置き換えない
        let res = fs::OpenOptions::new().write(true).create(true).truncate(true).open(&abs).and_then(|mut f| {
            f.write_all(&bytes)?;
            f.sync_all()
        });
        if let Err(e) = res {
            if is_sharing_violation(&e) {
                bail!("このファイルは、ほかのアプリ(Word や Excel など)で開かれています。閉じてから、もう一度お試しください");
            }
            return Err(anyhow!("ファイルに書き込めない: {e}"));
        }
        if sha256_hex(&Self::read_file(&abs)?) != target.sha256 {
            bail!("書き込んだ中身を確かめたところ、一致しなかった。ほかのアプリが同時に書き換えた可能性がある");
        }
        let r = self
            .record_bytes(rel, &bytes, Kind::Restore, Some(target.id.clone()))?
            .ok_or_else(|| anyhow!("版を記録できなかった"))?;
        Ok(RestoreOutcome::Stacked { new_id: r.id, saved_current })
    }

    // ---- Publish / Fetch から使う ----

    pub(crate) fn my_unpublished(&self) -> (Vec<Record>, u64) {
        let g = self.inner.lock().unwrap();
        let mut v: Vec<Record> = g
            .by_path
            .values()
            .flatten()
            .filter(|r| r.device == self.cfg.device_id && r.seq > g.state.published_upto)
            .cloned()
            .collect();
        v.sort_by_key(|r| r.seq);
        (v, g.state.published_upto)
    }

    pub(crate) fn mark_published(&self, upto: u64) -> Result<()> {
        let mut g = self.inner.lock().unwrap();
        if upto > g.state.published_upto {
            g.state.published_upto = upto;
        }
        let st = State { next_seq: g.state.next_seq, published_upto: g.state.published_upto };
        self.save_state(&st)
    }

    /// 他の端末の記録を取り込む(チャンクは呼び出し側が先に入れておく)。
    /// 取り込んだ版と同じ中身の、自分のまだ出していない「保存」の版は、Drive が本文を先に届けたために監視が拾った写しなので、消す
    /// (設計メモ §4 の表「取り込んだ他人の本文を、自分の保存と誤認する」)。中身は取り込んだ版に残るので、失われるものは無い
    pub(crate) fn import(&self, r: Record) -> Result<()> {
        if self.has_record(&r.id) {
            return Ok(());
        }
        self.write_record(&r)?;
        let mut g = self.inner.lock().unwrap();
        let k = path_key(&r.path);
        let sha = r.sha256.clone();
        let (kind, renamed_to, parent) = (r.kind.clone(), r.renamed_to.clone(), r.parent.clone());
        insert(&mut g, r);
        let upto = g.state.published_upto;
        let me = self.cfg.device_id.clone();
        let echoes: Vec<Record> = g
            .by_path
            .get(&k)
            .map(|v| v.iter().filter(|x| x.device == me && x.seq > upto && x.kind == kind && x.sha256 == sha && match kind {
                Kind::Save => true,
                // 削除の写しは、同じ版を消したものだけ(作り直して、また消したものは写しではない。レビュー 2026-12-19 #6)
                Kind::Delete => x.renamed_to == renamed_to && x.parent == parent,
                Kind::Restore => false,
            }).cloned().collect())
            .unwrap_or_default();
        for x in &echoes {
            let _ = fs::remove_file(self.record_path(x));
            g.ids.remove(&x.id);
        }
        if !echoes.is_empty() {
            if let Some(v) = g.by_path.get_mut(&k) {
                v.retain(|x| !echoes.iter().any(|e| e.id == x.id));
            }
            reindex(&mut g, &k);
        }
        Ok(())
    }
}

fn insert(g: &mut Inner, r: Record) {
    if g.ids.contains_key(&r.id) {
        return;
    }
    let k = path_key(&r.path);
    let v = g.by_path.entry(k.clone()).or_default();
    v.push(r);
    // 時刻の古い順。同じ時刻なら端末と連番で決める(どの端末でも同じ並びになるように)
    v.sort_by(|a, b| (a.time.as_str(), a.device.as_str(), a.seq).cmp(&(b.time.as_str(), b.device.as_str(), b.seq)));
    reindex(g, &k);
}

fn replace(g: &mut Inner, r: Record) {
    let k = path_key(&r.path);
    if let Some(v) = g.by_path.get_mut(&k) {
        if let Some(x) = v.iter_mut().find(|x| x.id == r.id) {
            *x = r;
        }
    }
}

fn reindex(g: &mut Inner, k: &str) {
    if let Some(v) = g.by_path.get(k) {
        for (i, r) in v.iter().enumerate() {
            g.ids.insert(r.id.clone(), (k.to_string(), i));
        }
    }
}

/// 記録の時刻。同じファイルの最新の版より前にならないようにする(時計のずれで並びが逆にならないように)
fn now_rfc3339(g: &Inner, rel: &str) -> String {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    match g.by_path.get(&path_key(rel)).and_then(|v| v.last()) {
        Some(l) if l.time >= now => {
            let t = chrono::DateTime::parse_from_rfc3339(&l.time).map(|t| t.with_timezone(&chrono::Utc)).unwrap_or_else(|_| chrono::Utc::now());
            (t + chrono::Duration::milliseconds(1)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        }
        _ => now,
    }
}

/// 古いチャンクの整理の結果
#[derive(Debug, Default, PartialEq)]
pub struct GcSummary {
    pub removed: usize,
    pub bytes: u64,
}

impl Engine {
    /// 手元の置き場から、どの記録も使っていないチャンクを消す(実装メモ §6)。
    /// 使っていないチャンクができるのは、裏で ZIP を分けた形に置き換えたとき(元の全体の形のチャンク)、写しの記録を消したとき、
    /// 取り込みで確かめて捨てた記録のチャンク、など。
    /// - 共有フォルダの履歴フォルダのチャンクは、決して消さない(チームの人の記録が使う。Drive のゴミ箱にも入るため)。
    /// - 使っているかは、記録のファイルをディスクから読み直し、中の 64 桁の 16 進の文字列をすべて「使っている」とみなす。
    ///   この版のアプリが読めない記録(新しい版のアプリが書いたもの、など)のチャンクも消さないため。JSON として読めない記録が 1 つでもあれば、何も消さない。
    /// - 更新から `min_age` たっていないファイルは消さない(念のため)。
    pub fn gc_local(&self, min_age: std::time::Duration) -> Result<GcSummary> {
        let _op = self.op.lock().unwrap();
        let _use = self.chunk_use.write().unwrap();
        let mut used = std::collections::HashSet::new();
        for dev in fs::read_dir(&self.records_dir)? {
            let dev = dev?;
            if !dev.file_type()?.is_dir() {
                continue;
            }
            for f in fs::read_dir(dev.path())? {
                let f = f?;
                let name = f.file_name().to_string_lossy().to_string();
                if name.starts_with(".tmp-") {
                    // 書きかけで残った一時ファイル(改名されていないので、記録として読まれたことはない)
                    let old = f.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).is_some_and(|d| d >= min_age);
                    if old {
                        let _ = fs::remove_file(f.path());
                    }
                    continue;
                }
                // 記録の名前の形のものだけを読む(load_records と同じ。レビュー 2026-12-19 #1)
                if !crate::model::is_record_file_name(&name) {
                    continue;
                }
                let s = match fs::read_to_string(f.path()) {
                    Ok(s) => s,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue, // 写しとして消された
                    Err(e) => return Err(e.into()),
                };
                let v: serde_json::Value = serde_json::from_str(&s).with_context(|| format!("記録 {} が JSON として読めないので、整理しない", f.path().display()))?;
                collect_hex64(&v, &mut used);
            }
        }
        let now = std::time::SystemTime::now();
        let mut sum = GcSummary::default();
        for (name, path, mtime, len) in self.local.list_files() {
            let old = now.duration_since(mtime).map(|d| d >= min_age).unwrap_or(false);
            let garbage = if crate::store::is_chunk_name(&name) { !used.contains(&name) } else { name.starts_with(".tmp-") };
            if old && garbage && fs::remove_file(&path).is_ok() {
                sum.removed += 1;
                sum.bytes += len;
            }
        }
        Ok(sum)
    }
}

fn collect_hex64(v: &serde_json::Value, out: &mut std::collections::HashSet<String>) {
    match v {
        serde_json::Value::String(s) if crate::store::is_chunk_name(s) => {
            out.insert(s.clone());
        }
        serde_json::Value::Array(a) => a.iter().for_each(|x| collect_hex64(x, out)),
        serde_json::Value::Object(o) => o.values().for_each(|x| collect_hex64(x, out)),
        _ => {}
    }
}

/// 名前の変更とみなす時間の幅(新しい名前の版を記録してから、古い名前が無くなったと分かるまで)
const RENAME_WINDOW_SECS: i64 = 120;

use crate::util::exists;

/// ファイルの (更新時刻(ナノ秒), 大きさ)
fn file_stamp(m: &fs::Metadata) -> Option<(i128, u64)> {
    let t = m.modified().ok()?;
    let ns = match t.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => d.as_nanos() as i128,
        Err(e) => -(e.duration().as_nanos() as i128),
    };
    Some((ns, m.len()))
}

fn is_sharing_violation(e: &std::io::Error) -> bool {
    // Windows: ERROR_SHARING_VIOLATION(32)、ERROR_LOCK_VIOLATION(33)
    matches!(e.raw_os_error(), Some(32) | Some(33)) && cfg!(windows) || e.kind() == std::io::ErrorKind::PermissionDenied
}
