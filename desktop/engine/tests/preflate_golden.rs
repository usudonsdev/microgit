//! preflate-rs の互換の試験(preflate メモ §4 の 5、実装メモ §6)。
//!
//! 記録に残した補正データは、記録したときの preflate-rs(いまは =0.7.6)が作ったもの。preflate-rs の版を上げたときに、
//! **古い補正データから、元の圧縮データを作り直せるか**を確かめる。
//!
//! - `tests/fixtures/golden/<見本>.json` に、0.7.6 が作った部品ごとの補正データ(16 進)と、見本の SHA-256 を置く。
//!   作り直すときは `cargo test --test preflate_golden -- --ignored generate` を実行する(版を上げる前に一度だけ。上げた後に作り直すと試験の意味が無くなる)。
//! - 通常の試験は、いまの preflate-rs で見本を分けて「展開した中身」を得て(展開は版に依らない)、補正データだけを保存したものに差し替えて組み立て直し、
//!   見本とバイト単位で一致することを確かめる。
//! - 試験が壊れを見つけることは、補正データの途中のバイトを書き換えて確かめた(失敗する)。末尾の 1 バイトだけを変えても失敗しないことがあるが、
//!   それはビット列の詰め物で、作り直した圧縮データは変わらない(戻せることには関係しない)。
//! - 補正データが、いまの preflate-rs で作り直したものと同じかも見る。違っても戻せれば互換は保たれる(重複の省き方が変わるだけ)ので、失敗にはせず、知らせるだけにする。
use engine::ooxml::{self, PartData, Split};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

const SAMPLES: [&str; 2] = ["sample.xlsx", "sample.docx"];

#[derive(serde::Serialize, serde::Deserialize)]
struct Golden {
    preflate: String,
    format: u32,
    sha256: String,
    /// 部品の名前 → 補正データ(16 進)
    corrections: BTreeMap<String, String>,
}

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn split_of(name: &str) -> (Vec<u8>, Vec<u8>, Vec<u64>, Vec<ooxml::Part>) {
    let bytes = fs::read(dir().join(name)).unwrap();
    let Split::Zip { skeleton, offsets, parts } = ooxml::split(&bytes) else { panic!("{name} を分けられない") };
    (bytes, skeleton, offsets, parts)
}

#[test]
#[ignore]
fn generate() {
    for name in SAMPLES {
        let (bytes, _, _, parts) = split_of(name);
        let mut corrections = BTreeMap::new();
        for p in &parts {
            if let PartData::Preflate { corrections: c, .. } = &p.data {
                corrections.insert(p.name.clone(), hex::encode(c));
            }
        }
        let g = Golden { preflate: ooxml::PREFLATE_VERSION.into(), format: ooxml::FORMAT_VERSION, sha256: engine::util::sha256_hex(&bytes), corrections };
        fs::write(dir().join("golden").join(format!("{name}.json")), serde_json::to_string_pretty(&g).unwrap() + "\n").unwrap();
    }
}

#[test]
fn corrections_made_by_the_recorded_version_still_rebuild_byte_exact() {
    for name in SAMPLES {
        let g: Golden = serde_json::from_str(&fs::read_to_string(dir().join("golden").join(format!("{name}.json"))).unwrap()).unwrap();
        let (bytes, skeleton, offsets, parts) = split_of(name);
        assert_eq!(engine::util::sha256_hex(&bytes), g.sha256, "{name} が、補正データを作ったときの見本と違う");
        let mut used = 0;
        let mut same = true;
        let parts: Vec<ooxml::Part> = parts
            .into_iter()
            .map(|p| {
                let data = match p.data {
                    PartData::Preflate { plain, corrections } => {
                        let old = hex::decode(g.corrections.get(&p.name).unwrap_or_else(|| panic!("{name} の {} の補正データが保存に無い", p.name))).unwrap();
                        used += 1;
                        same &= old == corrections;
                        PartData::Preflate { plain, corrections: old }
                    }
                    d => d,
                };
                ooxml::Part { name: p.name, data }
            })
            .collect();
        assert_eq!(used, g.corrections.len(), "{name}: preflate で分けた部品の数が、保存したときと違う");
        let rebuilt = ooxml::rebuild(&Split::Zip { skeleton, offsets, parts }).unwrap_or_else(|e| panic!("{name}: {} の補正データから作り直せない: {e}", g.preflate));
        assert!(rebuilt == bytes, "{name}: {} の補正データから作り直したものが、元と一致しない(preflate-rs の互換が壊れた)", g.preflate);
        if !same {
            eprintln!("注意: {name} の補正データが、{} といまの preflate-rs で違う(戻すことはできる)", g.preflate);
        }
    }
}
