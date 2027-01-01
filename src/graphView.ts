/**
 * 履歴の図の画面の HTML（左：ブランチと保存の図、右：選んだ保存の差分）。
 * 構成と操作の流れは GitLab のリポジトリのグラフとコミットの画面に寄せる（運営者の依頼 2026-12-29）。ロゴ・名前・絵の素材は使わない。
 *
 * - 点（行）を選ぶと、その保存で何が変わったかを右に出す。以前は選んだだけで過去へ戻っていた：見たいだけの人が誤って戻してしまうので、
 *   戻すのは「この時点に戻す」ボタンだけにした
 * - 配置は拡張機能の側で計算して渡す（graphLayout.ts）。差分の描画は diffRender.ts
 * - 件名・ファイル名は textContent で入れる。このファイルの中身はテンプレート文字列なので、スクリプトにバッククォートを使わない
 */
import { DIFF_RENDER_CSS, DIFF_RENDER_JS } from './diffRender';

export const GRAPH_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  :root { --line: var(--vscode-panel-border, rgba(128,128,128,.35)); --muted: var(--vscode-descriptionForeground, #888); --accent: var(--vscode-button-background, #1f75cb); }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; padding: 0; color: var(--vscode-foreground, #ccc); background: var(--vscode-editor-background, #1e1e1e); font-family: var(--vscode-font-family, sans-serif); font-size: 13px; display: flex; flex-direction: column; }
  button, select, input { font: inherit; color: inherit; }
  header { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 16px; border-bottom: 1px solid var(--line); }
  header select, header input { background: var(--vscode-input-background, transparent); color: var(--vscode-input-foreground, inherit); border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; max-width: 260px; }
  header input { flex: 1 1 160px; min-width: 120px; }
  #meta { color: var(--muted); font-size: 12px; margin-left: auto; }
  main { flex: 1; min-height: 0; display: flex; }
  #left { flex: 0 0 420px; min-width: 260px; max-width: 70%; overflow: auto; resize: horizontal; border-right: 1px solid var(--line); }
  #right { flex: 1; min-width: 0; overflow: auto; padding: 16px 20px 40px; }
  @media (max-width: 760px) { main { flex-direction: column; } #left { flex: 0 0 42%; max-width: none; resize: vertical; border-right: 0; border-bottom: 1px solid var(--line); } }
  #graph { position: relative; }
  #graph svg { position: absolute; left: 0; top: 0; pointer-events: none; }
  .day { height: 28px; line-height: 28px; font-size: 11px; font-weight: 600; color: var(--muted); padding-right: 12px; }
  .row { height: 48px; display: flex; align-items: center; gap: 8px; padding-right: 12px; cursor: pointer; border-radius: 0; outline-offset: -2px; }
  .row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,.12)); }
  .row[aria-selected=true] { background: var(--vscode-list-inactiveSelectionBackground, rgba(31,117,203,.22)); }
  .row.dim { opacity: .3; }
  .icon { flex: none; width: 26px; height: 26px; border-radius: 6px; color: #fff; font-size: 11px; font-weight: 700; display: grid; place-items: center; }
  .txt { min-width: 0; flex: 1; }
  .name { display: flex; gap: 6px; align-items: center; font-weight: 600; }
  .name > span:first-child, .row .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .what { color: var(--muted); font-size: 12px; }
  .tag { flex: none; font-size: 10px; line-height: 15px; font-weight: 600; padding: 0 6px; border-radius: 8px; border: 1px solid currentColor; }
  .tag.now { background: #108548; border-color: #108548; color: #fff; }
  .at { flex: none; color: var(--muted); font-size: 11px; }
  #more { margin: 12px 16px; }
  .btn { background: var(--vscode-button-secondaryBackground, transparent); color: var(--vscode-button-secondaryForeground, inherit); border: 1px solid var(--line); border-radius: 6px; padding: 5px 12px; cursor: pointer; }
  .btn.primary { background: var(--accent); color: var(--vscode-button-foreground, #fff); border-color: transparent; }
  .btn:disabled { opacity: .5; cursor: default; }
  .btn:focus-visible, .row:focus-visible { outline: 2px solid var(--vscode-focusBorder, #1f75cb); }
  .empty { padding: 32px 20px; color: var(--muted); text-align: center; line-height: 1.8; }
  #right h1 { font-size: 17px; margin: 0; overflow-wrap: anywhere; }
  #right .sub { color: var(--muted); margin: 4px 0 12px; overflow-wrap: anywhere; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
  .files { display: flex; gap: 6px; flex-wrap: wrap; margin: 10px 0; }
  .files button[aria-pressed=true] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .spin { display: inline-block; width: 14px; height: 14px; border: 2px solid var(--line); border-top-color: var(--accent); border-radius: 50%; animation: s 1s linear infinite; vertical-align: -3px; margin-right: 8px; }
  @keyframes s { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
${DIFF_RENDER_CSS}
</style>
</head>
<body>
<header>
  <select id="branch" aria-label="ブランチ"></select>
  <select id="interval" aria-label="メインコミット区間"></select>
  <input id="search" type="search" placeholder="ファイル名で探す" aria-label="ファイル名で探す" />
  <span id="meta"></span>
</header>
<main>
  <div id="left"><div id="graph" role="listbox" aria-label="保存の履歴（新しい順）"></div><button class="btn" id="more" hidden>さらに古い保存を表示</button></div>
  <div id="right"><div class="empty">左の保存を選ぶと、何が変わったかをここに出します。</div></div>
</main>
<script>
${DIFF_RENDER_JS}
  const vscode = acquireVsCodeApi();
  const $ = function (id) { return document.getElementById(id); };
  const graph = $('graph'), right = $('right');
  const NS = 'http://www.w3.org/2000/svg';
  const COLORS = ['#1f75cb', '#c95d0a', '#7b58cf', '#0e7c86', '#c4255c', '#8a6d00', '#3b7f3f', '#6b6875'];
  const LANE = 18, PAD = 18, ROW = 48, DAY = 28, PAGE = 300;
  const KINDS = [
    [/\\.(xlsx|xlsm|xltx|xltm|csv|tsv)$/i, '表', '#1d7044'], [/\\.(docx|docm|dotx)$/i, '文', '#2b579a'], [/\\.(pptx|pptm|potx)$/i, '面', '#c43e1c'],
    [/\\.(png|jpe?g|gif|bmp|webp|tiff?)$/i, '画', '#8a3ea8'], [/\\.(mp4|mov|m4v|mkv|webm|avi|mpe?g|wmv|flv|3gp)$/i, '動', '#b3261e'],
  ];
  const HEAVY = KINDS[4][0];
  let data = { rows: [] }, limit = PAGE, selected = null, selectedPath = null, chosen = false;

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) { e.className = cls; } if (text !== undefined && text !== null) { e.textContent = String(text); } return e; }
  function add(p, c) { p.appendChild(c); return c; }
  function svg(tag, attrs) { const e = document.createElementNS(NS, tag); Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); }); return e; }
  function color(c) { return COLORS[c % COLORS.length]; }
  function base(p) { const a = String(p).split('/'); return a[a.length - 1]; }
  function kindOf(p) { for (const k of KINDS) { if (k[0].test(p || '')) { return k; } } return [null, '字', '#5f6b7a']; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dayOf(ms) {
    if (!ms) { return ''; }
    const d = new Date(ms), t = new Date();
    const days = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    const s = (d.getFullYear() !== t.getFullYear() ? d.getFullYear() + '年' : '') + (d.getMonth() + 1) + '月' + d.getDate() + '日（' + '日月火水木金土'[d.getDay()] + '）';
    return days === 0 ? '今日  ' + s : days === 1 ? '昨日  ' + s : s;
  }
  function clock(ms) { if (!ms) { return ''; } const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function branchName(b) { return b || 'タグなし'; }

  function fill(sel, items, value) {
    sel.textContent = '';
    items.forEach(function (i) { const o = document.createElement('option'); o.value = i[0]; o.textContent = i[1]; sel.appendChild(o); });
    sel.value = value;
  }

  function matches(r) { const q = $('search').value.trim().toLowerCase(); return !q || (r.path || r.title).toLowerCase().indexOf(q) >= 0; }

  function draw() {
    const keep = $('left').scrollTop;
    const focused = document.activeElement && document.activeElement.classList.contains('row');
    graph.textContent = '';
    const rows = data.rows.slice(0, limit);
    $('more').hidden = data.rows.length <= limit;
    if (!rows.length) {
      add(graph, el('div', 'empty', data.total > 0 ? 'この条件に合う保存はありません。上の選択を変えてください。' : 'まだ履歴がありません。ファイルを保存すると、ここに並びます。'));
      return;
    }
    const width = PAD * 2 + (data.cols - 1) * LANE;
    const x = function (c) { return PAD + c * LANE; };
    const ys = [];
    let y = 0, day = null;
    const frag = document.createDocumentFragment();
    rows.forEach(function (r, i) {
      const d = dayOf(r.time);
      if (d !== day) { day = d; const h = add(frag, el('div', 'day', d)); h.style.paddingLeft = width + 'px'; h.style.minWidth = width + 320 + 'px'; h.setAttribute('role', 'presentation'); y += DAY; }
      ys[i] = y + ROW / 2; y += ROW;
      const e = add(frag, el('div', 'row' + (matches(r) ? '' : ' dim')));
      // ブランチが多くて図が広いときは、名前を潰さずに横へ送れるようにする
      e.style.paddingLeft = width + 'px'; e.style.minWidth = width + 320 + 'px';
      e.setAttribute('role', 'option'); e.setAttribute('aria-selected', String(r.hash === selected)); e.dataset.hash = r.hash;
      e.tabIndex = r.hash === selected || (!selected && i === 0) ? 0 : -1;
      const k = kindOf(r.path);
      const ic = add(e, el('span', 'icon', r.path ? k[1] : '複')); ic.style.background = r.path ? k[2] : '#5f6b7a'; ic.setAttribute('aria-hidden', 'true');
      const t = add(e, el('div', 'txt'));
      const n = add(t, el('div', 'name'));
      const nm = add(n, el('span', '', r.path ? base(r.path) : r.title)); nm.title = r.path || r.title;
      if (r.hash === data.head) { add(n, el('span', 'tag now', 'いまここ')); }
      r.tips.forEach(function (b) { const g = add(n, el('span', 'tag', b)); g.style.color = color(r.lane); g.title = 'ブランチ ' + b + ' のいちばん新しい保存'; });
      if (r.ai) { const a = add(n, el('span', 'tag', 'AI')); a.title = 'AI による編集'; }
      const dir = r.path && r.path.indexOf('/') >= 0 ? r.path.slice(0, r.path.lastIndexOf('/')) : '';
      const w = add(t, el('div', 'what', r.summary || (dir ? dir + ' に保存' : r.path ? '保存' : 'VS Code を通さない変更'))); w.title = w.textContent;
      const at = add(e, el('span', 'at', clock(r.time))); at.title = r.time ? new Date(r.time).toLocaleString() : '';
      e.onclick = function () { select(r.hash); };
    });
    const s = svg('svg', { width: width, height: y, 'aria-hidden': 'true' });
    data.edges.forEach(function (g) {
      if (g.row1 >= rows.length) { return; }
      const x1 = x(g.col1), y1 = ys[g.row1], out = g.row2 === undefined || g.row2 >= rows.length;
      const y2 = out ? y1 + ROW * 0.6 : ys[g.row2], x2 = out ? x1 : x(g.col2);
      const p = x1 === x2 ? 'M ' + x1 + ' ' + y1 + ' V ' + y2 : 'M ' + x1 + ' ' + y1 + ' V ' + (y2 - 26) + ' C ' + x1 + ' ' + (y2 - 8) + ' ' + x2 + ' ' + (y2 - 18) + ' ' + x2 + ' ' + y2;
      const line = svg('path', { d: out && g.row2 !== undefined ? 'M ' + x1 + ' ' + y1 + ' V ' + y : p, stroke: color(g.lane), 'stroke-width': 2, fill: 'none' });
      if (g.row2 === undefined) { line.setAttribute('stroke-dasharray', '3 3'); }
      s.appendChild(line);
    });
    rows.forEach(function (r, i) {
      const now = r.hash === data.head, sel = r.hash === selected;
      if (sel) { s.appendChild(svg('circle', { cx: x(r.col), cy: ys[i], r: 9.5, fill: 'none', stroke: color(r.lane), 'stroke-width': 2, opacity: .6 })); }
      s.appendChild(svg('circle', { cx: x(r.col), cy: ys[i], r: now ? 6.5 : 5, fill: now ? '#108548' : color(r.lane), stroke: 'var(--vscode-editor-background, #1e1e1e)', 'stroke-width': 1.5 }));
    });
    graph.appendChild(frag);
    graph.insertBefore(s, graph.firstChild);
    $('left').scrollTop = keep;
    if (focused) { const f = graph.querySelector('.row[aria-selected=true]'); if (f) { f.focus({ preventScroll: true }); } }
  }

  function rowOf(hash) { return data.rows.find(function (r) { return r.hash === hash; }); }

  function select(hash, path, auto) {
    if (!auto) { chosen = true; }
    selected = hash; selectedPath = path || null;
    const at = data.rows.findIndex(function (r) { return r.hash === hash; });
    if (at >= limit) { limit = at + 50; }
    draw();
    const r = rowOf(hash);
    if (!r) { return; }
    detail(r, null);
    if (auto && HEAVY.test(r.path || '')) {
      const box = add(right, el('div', 'empty', '動画の比較には時間がかかります。'));
      box.appendChild(document.createElement('br'));
      const b = add(box, el('button', 'btn primary', '差分を計算する')); b.onclick = function () { select(hash, path); };
      return;
    }
    const l = add(right, el('div', 'empty')); add(l, el('span', 'spin')); l.appendChild(document.createTextNode('差分を計算しています…'));
    vscode.postMessage({ command: 'select', hash: hash, path: selectedPath || r.path || undefined });
  }

  /** 右の見出しとボタン。m は届いた結果（まだなら null） */
  function detail(r, m) {
    right.textContent = '';
    const path = (m && m.path) || r.path;
    add(right, el('h1', '', path ? base(path) : r.title));
    const when = r.time ? new Date(r.time).toLocaleString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    add(right, el('div', 'sub', [path && path !== base(path) ? path : '', when + ' の保存', 'ブランチ ' + branchName(r.branch), r.ai ? 'AI による編集' : '', r.hash.slice(0, 7)].filter(Boolean).join(' ・ ')));
    const acts = add(right, el('div', 'actions'));
    const back = add(acts, el('button', 'btn primary', r.hash === data.head ? 'いまこの時点です' : 'この時点に戻す'));
    back.disabled = r.hash === data.head;
    back.title = 'フォルダ全体を、この保存をした時点の姿に戻す。いまの姿も履歴に残るので、あとで戻れる';
    back.onclick = function () { back.disabled = true; vscode.postMessage({ command: 'jumpToCommit', hash: r.hash }); };
    if (m && m.path) {
      const f = m.files.find(function (x) { return x.path === m.path; }) || {};
      if (f.status !== 'D') { copy(acts, 'この版のコピーを保存…', r.hash, m.path, 'new'); }
      if (f.status !== 'A') { copy(acts, '1 つ前の版のコピーを保存…', r.hash, m.path, 'old'); }
      if (m.diff && m.diff.kind === 'text') { const o = add(acts, el('button', 'btn', '差分エディタで開く')); o.onclick = function () { vscode.postMessage({ command: 'openDiff', hash: r.hash, path: m.path }); }; }
    }
    if (m && m.files.length > 1) {
      const fs = add(right, el('div', 'files'));
      m.files.slice(0, 200).forEach(function (f) {
        const b = add(fs, el('button', 'btn', base(f.path) + (f.status === 'A' ? '（追加）' : f.status === 'D' ? '（削除）' : ''))); b.title = f.path;
        b.setAttribute('aria-pressed', String(f.path === m.path)); b.onclick = function () { select(r.hash, f.path); };
      });
      if (m.files.length > 200) { add(fs, el('span', 'sub', 'ほか ' + (m.files.length - 200) + ' 個')); }
    }
  }
  function copy(p, label, hash, path, side) { const b = add(p, el('button', 'btn', label)); b.title = 'フォルダは戻さずに、この版のファイルだけを別の名前で取り出す'; b.onclick = function () { vscode.postMessage({ command: 'saveCopy', hash: hash, path: path, side: side }); }; }

  function update(p) {
    data = p;
    fill($('branch'), [['', 'すべてのブランチ']].concat(p.branches.map(function (b) { return [b.name, b.name + '（' + b.count + ' 件' + (b.from ? '、' + b.from + ' から分かれた' : '') + '）']; })), p.branch || '');
    fill($('interval'), p.intervals.map(function (i) { return [i.id, i.label]; }), p.interval);
    $('interval').hidden = p.intervals.length <= 1;
    $('meta').textContent = p.rows.length === p.total ? p.total + ' 件の保存' : p.rows.length + ' / ' + p.total + ' 件の保存';
    // 選んだ保存が一覧から消えた・まだ何も選んでいないときは、いまの時点を見せる
    const again = selected && rowOf(selected);
    if (!again || (!chosen && selected !== p.head)) {
      const first = rowOf(p.head) || p.rows[0];
      if (first) { select(first.hash, null, true); return; }
      selected = null; right.textContent = ''; add(right, el('div', 'empty', '左の保存を選ぶと、何が変わったかをここに出します。'));
    }
    draw();
    const b = right.querySelector('.actions .btn.primary');
    if (b && selected) { b.disabled = selected === p.head; b.textContent = selected === p.head ? 'いまこの時点です' : 'この時点に戻す'; }
  }

  $('branch').onchange = function () { limit = PAGE; vscode.postMessage({ command: 'setBranch', branch: $('branch').value }); };
  $('interval').onchange = function () { limit = PAGE; vscode.postMessage({ command: 'setInterval', intervalId: $('interval').value }); };
  $('search').oninput = draw;
  $('more').onclick = function () { limit += PAGE; draw(); };
  graph.addEventListener('keydown', function (e) {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step && e.key !== 'Enter' && e.key !== ' ') { return; }
    e.preventDefault();
    const list = data.rows.slice(0, limit).filter(matches);
    const now = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.hash : selected;
    const i = list.findIndex(function (r) { return r.hash === now; });
    const next = list[Math.min(list.length - 1, Math.max(0, i + step))];
    if (!next) { return; }
    select(next.hash);
    const f = graph.querySelector('.row[aria-selected=true]'); if (f) { f.focus(); f.scrollIntoView({ block: 'nearest' }); }
  });

  window.addEventListener('message', function (event) {
    const m = event.data;
    if (!m) { return; }
    if (m.type === 'update') { update(m.payload); return; }
    if (m.type === 'focus') { chosen = true; if (rowOf(m.hash)) { select(m.hash); const f = graph.querySelector('.row[aria-selected=true]'); if (f) { f.scrollIntoView({ block: 'center' }); } } return; }
    if (m.type !== 'detail' || m.hash !== selected || (selectedPath && m.path && m.path !== selectedPath)) { return; }
    const r = rowOf(m.hash);
    if (!r) { return; }
    detail(r, m);
    if (m.message) { add(right, el('div', 'empty', m.message)); return; }
    if (m.files.length === 1 && m.diff.kind !== 'error' && !r.summary) { r.summary = m.diff.summary; draw(); }
    vdMake(add(right, el('div')), m.diff);
  });
  vscode.postMessage({ command: 'ready' });
</script>
</body>
</html>`;
