/**
 * 差分の描画（Webview の中で動くスクリプトとスタイル）。差分のパネル（diffView.ts）と履歴の図（graphView.ts）が共通で使う。
 *
 * 見せ方の方針（運営者の依頼 2026-12-29）：番地や部品の一覧ではなく、そのファイルをふだん使っている人の見え方に寄せる。
 *   Excel・CSV は表、Word は紙面、PowerPoint はスライド、画像は前後を重ねてつまみで比べる、動画は時間の帯。
 *   「前・後・重ねて」を切り替えられる。番地つきの一覧は、下に畳んで残す。
 *
 * 安全のための決まり（docs/structured-diff-implementation.md）：
 * - ファイルから来た文字は、必ず textContent で入れる。innerHTML は使わない
 * - 画像は data:image/png か jpeg の base64 だけ。色は #RRGGBB だけを、CSSOM（el.style）で付ける（CSP は style 属性を止める）
 * - このファイルの中身はテンプレート文字列なので、バッククォートと \${ を使わない
 */
export const DIFF_RENDER_CSS = `
  .vd { --add: rgba(63,185,80,.20); --del: rgba(248,81,73,.18); --mod: rgba(210,153,34,.20); --add-fg: #2da44e; --del-fg: #e5534b; --mod-fg: #c69026;
    --line: var(--vscode-panel-border, rgba(128,128,128,.35)); --muted: var(--vscode-descriptionForeground, #888); --soft: var(--vscode-editorWidget-background, rgba(128,128,128,.08));
    --mono: var(--vscode-editor-font-family, monospace); }
  .vd h2 { font-size: 13px; margin: 20px 0 8px; font-weight: 600; }
  .vd .muted { color: var(--muted); }
  .vd .warn { color: var(--mod-fg); margin: 6px 0; }
  .vd .chip { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 11px; line-height: 16px; background: var(--soft); border: 1px solid var(--line); margin-right: 6px; white-space: nowrap; }
  .vd .st-added { background: var(--add); border-color: transparent; }
  .vd .st-deleted { background: var(--del); border-color: transparent; }
  .vd .st-modified, .vd .st-renamed, .vd .st-moved { background: var(--mod); border-color: transparent; }
  .vd .ins { background: var(--add); border-radius: 2px; }
  .vd .del { background: var(--del); border-radius: 2px; text-decoration: line-through; }
  .vd[data-mode=old] .ins, .vd[data-mode=new] .del { display: none; }
  .vd[data-mode=old] .del { text-decoration: none; }
  .vd .bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 10px 0 14px; }
  .vd .seg { display: inline-flex; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
  .vd .seg button { border: 0; background: transparent; color: inherit; font: inherit; font-size: 12px; padding: 4px 14px; cursor: pointer; }
  .vd .seg button + button { border-left: 1px solid var(--line); }
  .vd .seg button[aria-pressed=true] { background: var(--vscode-button-background, #1f75cb); color: var(--vscode-button-foreground, #fff); }
  .vd .headline { font-size: 14px; font-weight: 600; }
  .vd details { margin: 14px 0; }
  .vd summary { cursor: pointer; color: var(--muted); }
  .vd table.list { border-collapse: collapse; margin: 6px 0; }
  .vd table.list th, .vd table.list td { border: 1px solid var(--line); padding: 4px 8px; text-align: left; vertical-align: top; }
  .vd table.list th { color: var(--muted); font-weight: 500; background: var(--soft); white-space: nowrap; }
  .vd table.list td { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 48px; }
  .vd table.list td.nowrap { white-space: nowrap; }

  .vd .tabs { display: flex; gap: 2px; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 10px; }
  .vd .tabs button { border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--muted); font: inherit; padding: 6px 12px; cursor: pointer; }
  .vd .tabs button[aria-selected=true] { color: inherit; border-bottom-color: var(--vscode-focusBorder, #1f75cb); font-weight: 600; }

  .vd .sheet { overflow: auto; max-height: 62vh; border: 1px solid var(--line); border-radius: 6px; }
  .vd table.grid { border-collapse: separate; border-spacing: 0; font-size: 12px; }
  .vd table.grid th { position: sticky; background: var(--vscode-editorWidget-background, #f3f3f3); color: var(--muted); font-weight: 500; text-align: center; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 3px 8px; z-index: 1; }
  .vd table.grid thead th { top: 0; }
  .vd table.grid tbody th { left: 0; min-width: 28px; }
  .vd table.grid thead th:first-child { left: 0; z-index: 2; }
  .vd table.grid td { border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 4px 8px; min-width: 64px; max-width: 280px; white-space: pre-wrap; overflow-wrap: anywhere; vertical-align: top; }
  .vd table.grid td.num { text-align: right; }
  .vd table.grid td.c { background: var(--mod); box-shadow: inset 0 0 0 1px var(--mod-fg); }
  .vd table.grid td.c-added, .vd table.grid .op-ins { background: var(--add); }
  .vd table.grid th .ins, .vd table.grid th .del { background: none; text-decoration: none; } .vd:not([data-mode=old]) table.grid th .del { display: none; }
  .vd table.grid td.c-added { box-shadow: none; }
  .vd table.grid td.c-removed, .vd table.grid .op-del { background: var(--del); }
  .vd table.grid td.c-removed { box-shadow: none; }
  .vd table.grid td.c-computed { background: transparent; box-shadow: inset 0 0 0 1px var(--line); }
  .vd table.grid .was { display: block; font-size: 11px; color: var(--del-fg); text-decoration: line-through; background: none; }
  .vd table.grid .note { display: block; font-size: 10px; color: var(--mod-fg); }
  .vd table.grid tr.gap td, .vd table.grid tr.gap th { padding: 0; height: 9px; background: var(--soft); border-right: 0; }
  .vd table.grid .colgap { border-left: 5px double var(--line); }
  .vd[data-mode=old] table.grid .is { display: none; }
  .vd[data-mode=old] table.grid .was { font-size: 12px; color: inherit; text-decoration: none; }
  .vd[data-mode=new] table.grid .was { display: none; }
  .vd[data-mode=old] table.grid .op-ins, .vd[data-mode=new] table.grid .op-del { display: none; }
  .vd .legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11px; color: var(--muted); margin: 8px 0; }
  .vd .legend i { display: inline-block; width: 12px; height: 12px; border-radius: 3px; vertical-align: -2px; margin-right: 5px; }

  .vd .paper { background: #fff; color: #1f1f1f; border: 1px solid var(--line); border-radius: 4px; padding: 32px 40px; max-width: 760px; line-height: 1.75; box-shadow: 0 1px 4px rgba(0,0,0,.18); }
  .vd .paper { --add: #c9f0d0; --del: #ffd3cf; --muted: #6b6b6b; --line: #d9d9d9; --mod-fg: #9a6700; }
  .vd .paper .para { margin: 0 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; position: relative; }
  .vd .paper .para.changed::before { content: ''; position: absolute; left: -16px; top: 2px; bottom: 2px; width: 3px; border-radius: 2px; background: #d29922; }
  .vd .paper .para.p-insert::before { background: #2da44e; } .vd .paper .para.p-delete::before { background: #e5534b; }
  .vd .paper .k-heading { font-size: 1.3em; font-weight: 700; }
  .vd .paper .k-table-cell { border: 1px solid #d0d0d0; padding: 4px 10px; margin-left: 0; }
  .vd .paper table.word { border-collapse: collapse; margin: 0 0 14px; width: 100%; } .vd .paper table.word td { border: 1px solid #c4c4c4; padding: 6px 10px; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; }
  .vd .paper .w-modify, .vd .paper .w-format { box-shadow: inset 0 0 0 2px #d29922; } .vd:not(.whole) .paper .w-insert { background: var(--add); } .vd .paper .w-delete { background: var(--del); }
  .vd.whole .ins, .vd.whole table.grid td, .vd.whole table.grid .op-ins { background: none; } .vd.whole .paper .para.changed::before { display: none; } .vd.whole .slide .box.ch { outline: none; } .vd.whole .code .l-ins { background: none; }
  .vd .paper .where { font-size: 11px; color: var(--muted); display: block; line-height: 1.4; }
  .vd .paper .skip { color: var(--muted); font-size: 12px; text-align: center; border-top: 1px dashed #ccc; border-bottom: 1px dashed #ccc; margin: 14px 0; padding: 2px; }
  .vd[data-mode=old] .p-insert, .vd[data-mode=new] .p-delete { display: none; }

  .vd .card { border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin: 0 0 14px; }
  .vd .pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; margin: 10px 0; }
  .vd[data-mode=old] .side-new, .vd[data-mode=new] .side-old { display: none; }
  .vd .side > .cap { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
  .vd .slide { position: relative; background: #fff; color: #222; border: 1px solid var(--line); overflow: hidden; container-type: inline-size; box-shadow: 0 1px 4px rgba(0,0,0,.18); }
  .vd .slide .box { position: absolute; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.2; box-sizing: border-box; padding: .6cqw .9cqw; }
  .vd .slide .box img { width: 100%; height: 100%; object-fit: fill; position: absolute; inset: 0; }
  .vd .slide .box.b-image, .vd .slide .box.b-other { outline: 1px dashed #bbb; }
  .vd .slide .box.ch { outline: 2px solid #d29922; outline-offset: -1px; } .vd .slide .box.ch-added { outline-color: #2da44e; } .vd .slide .box.ch-deleted { outline-color: #e5534b; }
  .vd ul.changes { margin: 8px 0 0; padding-left: 20px; } .vd ul.changes li { margin: 3px 0; white-space: pre-wrap; overflow-wrap: anywhere; }

  .vd .both { display: inline-block; max-width: 100%; } .vd .both input[type=range] { max-width: none; margin: 8px 0; }
  .vd .compare { position: relative; display: inline-block; max-width: 100%; border: 1px solid var(--line); line-height: 0; background: repeating-conic-gradient(rgba(128,128,128,.25) 0 25%, transparent 0 50%) 0 0/16px 16px; }
  .vd .compare img { max-width: 100%; display: block; }
  .vd .compare img.over { position: absolute; inset: 0; width: 100%; height: 100%; }
  .vd .compare .edge { position: absolute; top: 0; bottom: 0; width: 2px; background: #1f75cb; }
  .vd input[type=range] { width: 100%; max-width: 900px; display: block; margin: 8px 0; }
  .vd .imgs { display: flex; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
  .vd .one { display: none; } .vd[data-mode=old] .one-old, .vd[data-mode=new] .one-new { display: block; }
  .vd[data-mode=old] .both, .vd[data-mode=new] .both { display: none; }
  .vd figure { margin: 0; } .vd figure img { max-width: 100%; border: 1px solid var(--line); }
  .vd figcaption { color: var(--muted); font-size: 11px; margin-top: 3px; }
  .vd .thumbs img { width: 200px; }
  .vd .timeline { position: relative; height: 22px; background: var(--soft); border: 1px solid var(--line); border-radius: 4px; margin: 3px 0 10px; overflow: hidden; }
  .vd .timeline div { position: absolute; top: 0; bottom: 0; min-width: 3px; cursor: pointer; }
  .vd .seg-modified { background: var(--mod-fg); } .vd .seg-inserted { background: var(--add-fg); } .vd .seg-deleted { background: var(--del-fg); }

  .vd .code { font-family: var(--mono); font-size: 12px; border: 1px solid var(--line); border-radius: 6px; overflow: auto; }
  .vd .code div { display: grid; grid-template-columns: 44px 44px 1fr; white-space: pre-wrap; overflow-wrap: anywhere; min-height: 18px; line-height: 18px; }
  .vd .code span.no { color: var(--muted); text-align: right; padding-right: 8px; user-select: none; }
  .vd .code .l-ins { background: var(--add); } .vd .code .l-del { background: var(--del); }
  .vd .code .l-gap { display: block; background: var(--soft); color: var(--muted); padding: 2px 12px; }
  .vd[data-mode=old] .code .l-ins, .vd[data-mode=new] .code .l-del { display: none; }
`;

/** renderDiff(host, diff) を定義するスクリプト。host の中を作り直す */
export const DIFF_RENDER_JS = `
  const vdMake = (function () {
    function el(tag, cls, text) {
      const e = document.createElement(tag);
      if (cls) { e.className = cls; }
      if (text !== undefined && text !== null) { e.textContent = String(text); }
      return e;
    }
    function add(p, c) { p.appendChild(c); return c; }
    const IMAGE = /^data:image\\/(?:png|jpeg);base64,[A-Za-z0-9+\\/=]+$/;
    const COLOR = /^#[0-9a-fA-F]{6}$/;
    function image(src, alt) {
      if (typeof src !== 'string' || !IMAGE.test(src)) { return null; }
      const i = document.createElement('img');
      i.src = src; i.alt = alt || ''; i.draggable = false;
      return i;
    }
    function figure(src, caption) {
      const f = el('figure');
      const i = image(src, caption);
      if (i) { f.appendChild(i); }
      add(f, el('figcaption', '', caption));
      return f;
    }
    const STATUS = { added: '追加', deleted: '削除', modified: '変更', unchanged: '変更なし', renamed: '名前を変更', moved: '並べ替え' };
    function chip(s) { return el('span', 'chip st-' + s, STATUS[s] || s); }
    function inline(p, parts) { (parts || []).forEach(function (x) { add(p, el('span', x.op === 'eq' ? '' : x.op, x.text)); }); }
    function col(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
    function time(sec) {
      if (typeof sec !== 'number' || !isFinite(sec)) { return '-'; }
      const t = Math.max(0, sec), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), r = t - h * 3600 - m * 60;
      return (h > 0 ? h + ':' + (m < 10 ? '0' : '') + m : String(m)) + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
    }
    function details(parent, title) { const d = add(parent, el('details')); add(d, el('summary', '', title)); return d; }
    function list(parent, heads, rows) {
      const t = add(parent, el('table', 'list'));
      const hr = add(t, el('tr'));
      heads.forEach(function (x) { add(hr, el('th', '', x)); });
      rows.forEach(function (r) { const tr = add(t, el('tr')); r.forEach(function (c) { add(tr, el('td', c && c.cls || '', c && c.cls !== undefined ? c.text : c)); }); });
      return t;
    }

    // ---------- Excel・CSV ----------
    const CELL = { value: '値を変更', formula: '式を変更', computed: '計算の結果が変わった', style: '書式を変更', added: '入力', removed: '削除' };
    const FEATURE = { conditionalFormat: '条件付き書式', validation: '入力規則', link: 'リンク', comment: 'コメント', chart: 'グラフ', image: '画像', shape: '図形', name: '名前の定義', setting: '設定' };
    function cellText(c) {
      if (!c) { return ''; }
      let s = c.d ? c.d : (c.v !== undefined ? c.v : '');
      if (c.f) { s = '=' + c.f + (s !== '' ? '  → ' + s : ''); }
      return s;
    }
    function features(parent, items) {
      if (!items || !items.length) { return; }
      list(parent, ['そのほかの変更', '場所', '', '前', '後'], items.map(function (f) {
        return [FEATURE[f.kind] || f.kind, f.oldWhere ? f.oldWhere + ' → ' + f.where : f.where, { cls: 'nowrap', text: (STATUS[f.status] || '') + (f.note ? '（' + f.note + '）' : '') }, f.old || '', f.new || ''];
      }));
    }
    function grid(parent, p) {
      const wrap = add(parent, el('div', 'sheet'));
      const t = add(wrap, el('table', 'grid'));
      const hr = add(add(t, el('thead')), el('tr'));
      add(hr, el('th'));
      p.cols.forEach(function (c) { add(hr, el('th', (c.op ? 'op-' + c.op : '') + (c.gap ? ' colgap' : ''), col(c.n || c.o))); });
      const body = add(t, el('tbody'));
      p.rows.forEach(function (r) {
        if (r.gap) { const g = add(body, el('tr', 'gap')); add(g, el('th')); const td = add(g, el('td')); td.colSpan = p.cols.length; td.title = 'この間の行は変わっていない'; }
        const tr = add(body, el('tr', r.op ? 'op-' + r.op : ''));
        const no = add(tr, el('th', r.op ? 'op-' + r.op : ''));
        if (r.n && r.o && r.n !== r.o) { add(no, el('span', 'ins', r.n)); add(no, el('span', 'del', r.o)); } else { no.textContent = r.n || r.o; }
        r.cells.forEach(function (c, i) {
          const h = p.cols[i];
          const td = add(tr, el('td', (c.num ? 'num ' : '') + (h.op ? 'op-' + h.op + ' ' : '') + (h.gap ? 'colgap ' : '') + (c.k && !r.op && !h.op ? 'c c-' + c.k : '')));
          // 行や列ごと消えたときは、消えた印は色で分かるので、値はそのまま見せる
          const gone = r.op === 'del' || h.op === 'del';
          if (gone) { add(td, el('span', '', c.o || '')); return; }
          if (c.o !== undefined && c.o !== '') { add(td, el('span', 'was', c.o)); }
          add(td, el('span', c.o !== undefined ? 'is' : '', c.t));
          if (c.k === 'style') { add(td, el('span', 'note', '書式：' + (c.a || []).join('・'))); }
          if (c.k === 'formula') { add(td, el('span', 'note', '式を変更')); }
          const tip = [];
          if (c.k) { tip.push(CELL[c.k]); }
          if (c.of) { tip.push('前の式：=' + c.of); }
          if (c.f) { tip.push((c.of ? '後の式：=' : '式：=') + c.f); }
          if (tip.length) { td.title = tip.join('\\n'); }
        });
      });
      if (p.cut) { add(parent, el('div', 'warn', '変わった所が多いので、途中までを表にしている。全部は下の一覧にある')); }
    }
    function sheet(parent, s) {
      const facts = [];
      const span = function (o, unit, name) { return (o.type === 'insert' ? '挿入：' : '削除：') + name(o.at) + (o.count > 1 ? '〜' + name(o.at + o.count - 1) : '') + unit; };
      if (s.oldName) { facts.push('シートの名前：' + s.oldName + ' → ' + s.name); }
      if (s.oldIndex !== undefined && s.newIndex !== undefined && s.oldIndex !== s.newIndex) { facts.push('シートの並び：' + (s.oldIndex + 1) + ' 番目 → ' + (s.newIndex + 1) + ' 番目'); }
      (s.rowOps || []).forEach(function (o) { facts.push(span(o, ' 行目', String)); });
      (s.colOps || []).forEach(function (o) { facts.push(span(o, ' 列', col)); });
      if (s.mergesAdded) { facts.push('セルを結合：' + s.mergesAdded.join('、')); }
      if (s.mergesRemoved) { facts.push('結合を解除：' + s.mergesRemoved.join('、')); }
      if (facts.length) { const b = add(parent, el('div', 'bar')); facts.slice(0, 12).forEach(function (f) { add(b, el('span', 'chip', f)); }); }
      if (s.preview) {
        grid(parent, s.preview);
        const g = el('div', 'legend'); if (s.status !== 'added' && s.status !== 'deleted') { parent.appendChild(g); }
        [['var(--mod)', '変えたセル（上が前、下が後）'], ['var(--add)', '足した'], ['var(--del)', '消した']].forEach(function (x) { const i = el('span'); const b = add(i, el('i')); b.style.background = x[0]; i.appendChild(document.createTextNode(x[1])); add(g, i); });
      }
      features(parent, s.features);
      if (s.cells && s.cells.length) {
        list(details(parent, '変更の一覧（' + s.cells.length + (s.truncated ? ' 件以上' : ' 件') + '。番地と式）'), ['番地', '変更', '前', '後'], s.cells.map(function (c) {
          return [c.oldRef && c.newRef && c.oldRef !== c.newRef ? c.oldRef + ' → ' + c.newRef : (c.newRef || c.oldRef || ''), (CELL[c.change] || c.change) + (c.styleAspects ? '（' + c.styleAspects.join('・') + '）' : ''), cellText(c.old), cellText(c.new)];
        }));
      }
    }
    function table(d, out) {
      const all = d.sheets || [];
      const changed = all.filter(function (s) { return s.status !== 'unchanged'; });
      if (d.features && d.features.length) { features(out, d.features); }
      if (!changed.length) { return; }
      const body = el('div');
      const show = function (s) { body.textContent = ''; sheet(body, s); };
      if (all.length > 1) {
        const tabs = add(out, el('div', 'tabs')); tabs.setAttribute('role', 'tablist');
        changed.forEach(function (s, i) {
          const b = add(tabs, el('button', '', s.name + (s.status !== 'modified' ? '（' + STATUS[s.status] + '）' : '')));
          b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(i === 0));
          b.onclick = function () { Array.from(tabs.children).forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); }); show(s); };
        });
        const same = all.length - changed.length;
        if (same) { const m = add(tabs, el('span', 'muted', 'ほか ' + same + ' 枚は変更なし')); m.style.padding = '6px 12px'; }
      }
      out.appendChild(body);
      show(changed[0]);
    }

    // ---------- Word ----------
    function documentView(d, out, host) {
      const paper = add(out, el('div', 'paper'));
      const para = function (kind, cls) { return add(paper, el('p', 'para k-' + (/^[a-z-]+$/.test(kind || '') ? kind : 'paragraph') + (cls ? ' ' + cls : ''))); };
      const WHERE = { header: 'ヘッダー', footer: 'フッター', footnote: '脚注', endnote: '文末脚注', comment: 'コメント', section: 'ページの設定', table: '表の書式' };
      // 変わった表は、その表の段落が最初に出てくる所に、表のまま 1 回だけ出す
      const drawn = {};
      const inTable = function (no) {
        const t = no === undefined ? null : (d.tables || [])[no];
        if (!t) { return false; }
        if (drawn[no]) { return true; }
        drawn[no] = true;
        const e = add(paper, el('table', 'word'));
        t.rows.forEach(function (r) {
          if (r.gap) { const td = add(add(e, el('tr')), el('td', 'where', '⋮ 変わらない行')); td.colSpan = r.cells.length; }
          const tr = add(e, el('tr'));
          r.cells.forEach(function (c) { const td = add(tr, el('td', c.k ? 'w-' + c.k : '')); inline(td, c.parts); if (c.k === 'format') { add(td, el('span', 'where', '書式だけ変更')); } });
        });
        if (t.cut) { add(paper, el('div', 'skip', '大きい表なので、一部の行と列だけを出している。出していない所の変更は、表の外に並べる')); }
        return true;
      };
      const same = function (c) { if (c && !inTable(c.table)) { para(c.kind).textContent = c.text; } };
      (d.blocks || []).forEach(function (b) {
        if (b.type === 'equal') {
          const c = b.context || [];
          same(c[0]);
          if (b.hidden) { add(paper, el('div', 'skip', 'この間の ' + b.hidden + ' 段落は変わっていない')); }
          same(c[1]);
          return;
        }
        if (inTable(b.table)) { return; }
        const p = para(b.blockKind, 'changed p-' + b.type);
        const where = [host.classList.contains('whole') ? '' : b.location, WHERE[b.blockKind], b.type === 'format' ? '書式だけ変更' : '', b.revisions ? '変更履歴：' + b.revisions.join('、') : ''].filter(Boolean).join('・');
        if (where) { add(p, el('span', 'where', where)); }
        if (b.type === 'modify' && b.inline) { inline(p, b.inline); }
        else if (b.type === 'insert') { add(p, el('span', 'ins', b.newText || '（空の段落）')); }
        else if (b.type === 'delete') { add(p, el('span', 'del', b.oldText || '（空の段落）')); }
        else if (b.blockKind !== 'section' && b.blockKind !== 'table') { p.appendChild(document.createTextNode(b.newText || b.oldText || '')); }
      });
    }

    // ---------- PowerPoint ----------
    function slidePicture(pic) {
      const s = el('div', 'slide');
      s.style.aspectRatio = String(1 / (pic.ratio > 0 ? pic.ratio : 0.75));
      // 背景が画像などで分からないときは、白い文字も黒い文字も読める灰色にする
      const bg = pic.bg === 'unknown' ? '#8c8c8c' : COLOR.test(pic.bg || '') ? pic.bg : '#ffffff';
      s.style.background = bg;
      const dark = function (c) { return parseInt(c.slice(1, 3), 16) * 0.3 + parseInt(c.slice(3, 5), 16) * 0.59 + parseInt(c.slice(5, 7), 16) * 0.11 < 128; };
      pic.boxes.forEach(function (b) {
        const e = add(s, el('div', 'box b-' + b.kind + (b.change ? ' ch ch-' + b.change : '')));
        e.style.left = b.x * 100 + '%'; e.style.top = b.y * 100 + '%'; e.style.width = b.w * 100 + '%'; e.style.height = b.h * 100 + '%';
        e.style.fontSize = Math.min(20, Math.max(1, (b.size || 0.02) * 100)) + 'cqw';
        if (b.bold) { e.style.fontWeight = '700'; }
        if (b.align) { e.style.textAlign = b.align; }
        if (b.fill && COLOR.test(b.fill)) { e.style.background = b.fill; }
        if (b.color && COLOR.test(b.color)) { e.style.color = b.color; }
        else { e.style.color = dark(b.fill && COLOR.test(b.fill) ? b.fill : bg) ? '#fff' : '#222'; }
        const i = image(b.image, '');
        if (i) { e.appendChild(i); } else if (b.kind === 'image') { e.textContent = '画像'; }
        if (b.text) { add(e, el('span', '', b.text)); }
      });
      return s;
    }
    function slides(d, out) {
      const same = (d.slides || []).filter(function (s) { return s.status === 'unchanged'; }).length;
      (d.slides || []).forEach(function (s) {
        if (s.status === 'unchanged') { return; }
        const card = add(out, el('div', 'card'));
        const h = add(card, el('div', 'headline'));
        h.appendChild(document.createTextNode(s.newIndex !== undefined ? 'スライド ' + (s.newIndex + 1) + ' ' : '消したスライド（前の ' + (s.oldIndex + 1) + ' 枚目） '));
        h.appendChild(chip(s.status));
        if (s.status === 'moved') { h.appendChild(el('span', 'muted', '前は ' + (s.oldIndex + 1) + ' 枚目')); }
        if (s.before || s.after) {
          const pair = add(card, el('div', 'pair'));
          [['old', '前', s.before], ['new', '後', s.after]].forEach(function (x) {
            if (!x[2]) { return; }
            const side = add(pair, el('div', 'side side-' + x[0]));
            add(side, el('div', 'cap', x[1]));
            side.appendChild(slidePicture(x[2]));
          });
        }
        else { add(card, el('div', 'muted', (s.title ? '「' + s.title + '」。' : '') + '絵は、変わったスライドの最初の 40 枚だけ')); }
        const ul = el('ul', 'changes');
        if (s.aspects) { add(ul, el('li', '', s.aspects.join('・') + 'を変更')); }
        (s.shapes || []).forEach(function (sh) {
          const li = add(ul, el('li'));
          const what = [sh.moved ? '位置や大きさ' : '', (sh.formatAspects || []).join('・')].filter(Boolean).join('・');
          add(li, el('span', 'muted', (sh.status === 'added' ? '足した図形：' : sh.status === 'deleted' ? '消した図形：' : what && !sh.inline ? what + 'を変更：' : '') ));
          if (sh.inline) { inline(li, sh.inline); if (what) { add(li, el('span', 'muted', '（' + what + 'も変更）')); } }
          else { li.appendChild(document.createTextNode(sh.newText || sh.oldText || sh.name)); }
        });
        if (s.notesChange) { const li = add(ul, el('li')); add(li, el('span', 'muted', 'ノート：')); if (s.notesChange.inline) { inline(li, s.notesChange.inline); } else { li.appendChild(document.createTextNode(s.notesChange.newText || '')); } }
        if (ul.children.length) { card.appendChild(ul); }
      });
      if (same) { add(out, el('div', 'muted', 'ほか ' + same + ' 枚のスライドは変更なし')); }
      add(out, el('div', 'muted', 'スライドの絵は、図形の位置・文字・色だけを写したおおよそのもの'));
    }

    // ---------- 画像 ----------
    function imageView(d, out) {
      const size = function (s) { return s ? s.w + '×' + s.h : ''; };
      const p = d.previews || {};
      if (d.sizeChanged) { add(out, el('div', '', '大きさ：' + size(d.oldSize) + ' → ' + size(d.newSize))); }
      const both = image(p.old, '前') && image(p.new, '後');
      if (both && !d.sizeChanged) {
        const box = el('div', 'both');
        const c = add(box, el('div', 'compare'));
        c.appendChild(image(p.new, '後'));
        const over = image(p.old, '前'); over.className = 'over'; c.appendChild(over);
        const edge = add(c, el('div', 'edge'));
        const r = document.createElement('input'); r.type = 'range'; r.min = '0'; r.max = '100'; r.value = '50'; r.setAttribute('aria-label', '左が前、右が後。つまみで境目を動かす');
        const set = function () { over.style.clipPath = 'inset(0 ' + (100 - Number(r.value)) + '% 0 0)'; edge.style.left = r.value + '%'; };
        r.oninput = set; set();
        box.appendChild(r);
        add(box, el('div', 'muted', '左が前、右が後。つまみを動かして比べる'));
        out.appendChild(box);
        const o = add(out, el('div', 'one one-old')); o.appendChild(figure(p.old, '前'));
        const n = add(out, el('div', 'one one-new')); n.appendChild(figure(p.new, '後'));
        if (p.heat) { add(out, el('h2', '', '変わった所（赤）')); out.appendChild(figure(p.heat, (d.changedRatio * 100).toFixed(2) + '% の画素が変わった')); }
        return;
      }
      const row = add(out, el('div', 'pair'));
      [['old', '前', p.old, d.oldSize], ['new', '後', p.new, d.newSize]].forEach(function (x) { if (x[2]) { const s = add(row, el('div', 'side side-' + x[0])); s.appendChild(figure(x[2], x[1] + '（' + size(x[3]) + '）')); } });
    }

    // ---------- 動画 ----------
    const SEG = { equal: '同じ', modified: '差し替え', inserted: '追加', deleted: '削除' };
    function video(d, out) {
      const segs = (d.segments || []).filter(function (s) { return s.type !== 'equal'; });
      const cards = segs.map(function (s) {
        const c = el('div', 'card');
        const h = add(c, el('div', 'headline'));
        h.appendChild(el('span', 'chip st-' + { modified: 'modified', inserted: 'added', deleted: 'deleted' }[s.type], SEG[s.type]));
        const o = typeof s.oldStart === 'number' ? time(s.oldStart) + '〜' + time(s.oldEnd) : '', n = typeof s.newStart === 'number' ? time(s.newStart) + '〜' + time(s.newEnd) : '';
        h.appendChild(document.createTextNode(s.type === 'inserted' ? n : s.type === 'deleted' ? '前の動画の ' + o : o === n ? n : '前 ' + o + ' → 後 ' + n));
        const t = add(c, el('div', 'imgs thumbs')); t.style.marginTop = '8px';
        if (s.thumbOld) { t.appendChild(figure(s.thumbOld, '前')); }
        if (s.thumbNew) { t.appendChild(figure(s.thumbNew, '後')); }
        if (s.heat) { t.appendChild(figure(s.heat, '変わった所（赤）')); }
        return c;
      });
      const line = function (label, info, side) {
        if (!info || !(info.durationSec > 0)) { return; }
        add(out, el('div', 'muted', label + '（' + time(info.durationSec) + '）'));
        const bar = add(out, el('div', 'timeline'));
        segs.forEach(function (s, i) {
          const a = s[side + 'Start'], b = s[side + 'End'];
          if (typeof a !== 'number' || typeof b !== 'number') { return; }
          const x = add(bar, el('div', 'seg-' + s.type));
          x.style.left = 100 * a / info.durationSec + '%'; x.style.width = 100 * (b - a) / info.durationSec + '%';
          x.title = SEG[s.type] + ' ' + time(a) + '〜' + time(b);
          x.onclick = function () { cards[i].scrollIntoView({ block: 'center', behavior: 'smooth' }); };
        });
      };
      line('前の動画', d.oldInfo, 'old');
      line('後の動画', d.newInfo, 'new');
      cards.forEach(function (c) { out.appendChild(c); });
      if (d.audio) {
        const ch = (d.audio.segments || []).filter(function (s) { return s.type !== 'equal'; });
        add(out, el('h2', '', '音声'));
        if (d.audio.note) { add(out, el('div', 'muted', d.audio.note)); }
        if (!ch.length) { add(out, el('div', 'muted', '変わった所はない')); }
        ch.forEach(function (s) { add(out, el('div', '', SEG[s.type] + '：' + (typeof s.newStart === 'number' ? time(s.newStart) + '〜' + time(s.newEnd) : '前の ' + time(s.oldStart) + '〜' + time(s.oldEnd)))); });
      }
      const spec = function (i) { return i ? [i.width ? i.width + '×' + i.height : '', i.fps ? i.fps.toFixed(2) + ' fps' : '', i.videoCodec || ''].filter(Boolean).join('、') : '-'; };
      if (d.oldInfo && d.newInfo && spec(d.oldInfo) !== spec(d.newInfo)) { add(out, el('div', 'muted', '形式：' + spec(d.oldInfo) + ' → ' + spec(d.newInfo))); }
    }

    // ---------- テキスト ----------
    function textView(d, out) {
      if (!d.lines) { add(out, el('div', 'muted', '大きいので、ここには行を出していない。「差分エディタで開く」で見られる')); return; }
      const c = add(out, el('div', 'code'));
      d.lines.forEach(function (l) {
        if (l.op === 'cut') { add(c, el('div', 'l-gap', '… 変わった所が多いので、残りの ' + l.text + 'は出していない（「差分エディタで開く」で全部を見られる）')); return; }
        if (l.op === 'gap') { add(c, el('div', 'l-gap', '… 変わらない ' + l.text)); return; }
        const r = add(c, el('div', 'l-' + l.op));
        add(r, el('span', 'no', l.o || '')); add(r, el('span', 'no', l.n || '')); add(r, el('span', '', l.text));
      });
    }

    return function renderDiff(host, d) {
      host.textContent = '';
      host.classList.add('vd');
      host.dataset.mode = 'both';
      // ファイルごと足した・消したときは、全部が「変わった所」なので、色を付けずに中身をそのまま見せる
      host.classList.toggle('whole', d.status === 'added');
      const bar = add(host, el('div', 'bar'));
      if (d.status) { bar.appendChild(chip(d.status)); }
      add(bar, el('span', 'headline', d.summary || ''));
      const single = d.status === 'added' || d.status === 'deleted';
      if (!single && ['table', 'document', 'slides', 'image', 'text'].indexOf(d.kind) >= 0 && d.status !== 'unchanged') {
        const seg = add(bar, el('div', 'seg')); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', '見せ方');
        [['both', '重ねて'], ['old', '前'], ['new', '後']].forEach(function (m) {
          const b = add(seg, el('button', '', m[1])); b.setAttribute('aria-pressed', String(m[0] === 'both'));
          b.onclick = function () { host.dataset.mode = m[0]; Array.from(seg.children).forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); };
        });
      }
      (d.warnings || []).forEach(function (w) { add(host, el('div', 'warn', w)); });
      const out = add(host, el('div'));
      if (d.kind === 'table') { table(d, out); }
      else if (d.kind === 'document') { documentView(d, out, host); }
      else if (d.kind === 'slides') { slides(d, out); }
      else if (d.kind === 'image') { imageView(d, out); }
      else if (d.kind === 'video') { video(d, out); }
      else if (d.kind === 'text') { textView(d, out); }
      else if (d.kind === 'binary') { add(out, el('p', '', 'この形式の中身は見せられない。「この版のコピーを保存」で取り出して、ふだんのアプリで開いて比べられる。')); }
      if (d.otherParts && d.otherParts.length) {
        const box = details(host, 'そのほかに変わった部品（' + d.otherParts.length + ' 個。テーマなど、中身は見ていない）');
        d.otherParts.forEach(function (p) { const r = add(box, el('div')); r.appendChild(chip(p.status)); r.appendChild(document.createTextNode(p.name)); });
      }
    };
  })();
`;
