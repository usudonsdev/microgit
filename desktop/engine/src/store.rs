//! 内容アドレス型のチャンク置き場。ローカルの履歴ストアと、共有フォルダの履歴フォルダの両方で同じ形を使う。
//!
//! チャンクの名前は、**圧縮する前の中身**の SHA-256。ファイルの中身は zstd で圧縮したもの。
//! 読むときは、展開してハッシュを照らす。合わないチャンクは壊れているとみなす(設計メモ §4 の表)。
use crate::util::{sha256_hex, write_atomic};
use anyhow::{anyhow, Context, Result};
use std::fs;
use std::path::{Path, PathBuf};

/// 1 つのチャンクの展開後の大きさの上限
pub const MAX_CHUNK_PLAIN: u64 = 96 << 20;
pub const AVG_CHUNK: usize = 8192; // 計測メモ §3.3: 8 KB 前後がよい

#[derive(Clone, Debug)]
pub struct ChunkStore {
    pub root: PathBuf,
}

impl ChunkStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn path_of(&self, id: &str) -> PathBuf {
        self.root.join(&id[..2]).join(id)
    }

    pub fn has(&self, id: &str) -> bool {
        self.path_of(id).is_file()
    }

    /// 圧縮したままのバイト列(共有フォルダへの写しに使う)
    pub fn read_raw(&self, id: &str) -> Result<Vec<u8>> {
        fs::read(self.path_of(id)).with_context(|| format!("チャンク {id} が読めない"))
    }

    pub fn get(&self, id: &str) -> Result<Vec<u8>> {
        let raw = self.read_raw(id)?;
        decode_verify(id, &raw)
    }

    pub fn put(&self, data: &[u8]) -> Result<String> {
        let id = sha256_hex(data);
        if !self.has(&id) {
            let z = zstd::encode_all(data, 3)?;
            write_atomic(&self.path_of(&id), &z)?;
        }
        Ok(id)
    }

    /// 他の置き場から、圧縮したままのチャンクを、中身を確かめてから入れる
    pub fn put_raw_verified(&self, id: &str, raw: &[u8]) -> Result<()> {
        decode_verify(id, raw)?;
        if !self.has(id) {
            write_atomic(&self.path_of(id), raw)?;
        }
        Ok(())
    }

    /// 内容で分割して入れる。空のデータは、チャンク 0 個
    pub fn put_chunked(&self, data: &[u8]) -> Result<Vec<String>> {
        let mut ids = Vec::new();
        for c in fastcdc::v2020::FastCDC::new(data, AVG_CHUNK / 4, AVG_CHUNK, AVG_CHUNK * 8) {
            ids.push(self.put(&data[c.offset..c.offset + c.length])?);
        }
        Ok(ids)
    }

    pub fn get_concat(&self, ids: &[String]) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        for id in ids {
            out.extend_from_slice(&self.get(id)?);
        }
        Ok(out)
    }
}

impl ChunkStore {
    /// 置き場の中のファイルを、(名前, パス, 更新時刻, 大きさ) で並べる。チャンクの名前の形でないもの(書きかけの一時ファイルなど)も含める
    pub fn list_files(&self) -> Vec<(String, PathBuf, std::time::SystemTime, u64)> {
        let mut out = Vec::new();
        let Ok(top) = fs::read_dir(&self.root) else { return out };
        for d in top.flatten() {
            if !d.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let Ok(rd) = fs::read_dir(d.path()) else { continue };
            for f in rd.flatten() {
                let Ok(m) = f.metadata() else { continue };
                if !m.is_file() {
                    continue;
                }
                let t = m.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                out.push((f.file_name().to_string_lossy().to_string(), f.path(), t, m.len()));
            }
        }
        out
    }
}

/// チャンクの名前の形か(小文字の 16 進 64 桁)
pub fn is_chunk_name(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

pub fn decode_verify(id: &str, raw: &[u8]) -> Result<Vec<u8>> {
    // 展開の上限: 小さな圧縮データが巨大に膨らむもの(他の端末から来たチャンク)でメモリを使い切らないため。
    // 普通のチャンクは 64 KB 以下、補正データは 1 つのチャンクなので、部品の上限(64 MB)に余裕を足した値にする
    use std::io::Read;
    let mut d = Vec::new();
    let mut dec = zstd::Decoder::new(raw).map_err(|e| anyhow!("チャンク {id} を展開できない: {e}"))?;
    (&mut dec).take(MAX_CHUNK_PLAIN + 1).read_to_end(&mut d).map_err(|e| anyhow!("チャンク {id} を展開できない: {e}"))?;
    if d.len() as u64 > MAX_CHUNK_PLAIN {
        return Err(anyhow!("チャンク {id} が大きすぎる"));
    }
    if sha256_hex(&d) != id {
        return Err(anyhow!("チャンク {id} の中身がハッシュと合わない"));
    }
    Ok(d)
}

pub fn ensure_dir(p: &Path) -> Result<()> {
    fs::create_dir_all(p).with_context(|| format!("フォルダ {} を作れない", p.display()))
}
