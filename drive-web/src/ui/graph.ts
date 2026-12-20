/**
 * 版とブランチの図（GitLab の「リポジトリのグラフ」の位置づけ）: 左に線と点、右に 1 行ずつ版の説明。配置の計算は core/layout.ts。
 */
import { layoutGraph } from '../core/layout.ts';
import { MAIN, orderCommits, type Commit, type Repo } from '../core/repo.ts';
import { avatar, formatBytes, h, s, timeAgo } from './dom.ts';

export const ROW = 40;
const LANE = 20;
const PAD = 14;
// 線の色（本線は青。ほかは見分けやすい順）
const COLORS = ['#1f75cb', '#c95d0a', '#108548', '#7b58cf', '#ab6100', '#0e7c86', '#c4255c', '#535158'];

export const KIND_LABEL: Record<Commit['kind'], string> = {
    import: 'Drive の版',
    record: '記録',
    upload: '上げた',
    restore: '戻した',
    adopt: '採用',
};

export function branchLabel(name: string): string {
    return name === MAIN ? '本線' : name;
}

export function renderGraph(repo: Repo, selected: string | null, onSelect: (id: string) => void): HTMLElement {
    const ordered = orderCommits(repo);
    const lay = layoutGraph(ordered);
    const width = PAD * 2 + (lay.width - 1) * LANE;
    const height = Math.max(ROW, ordered.length * ROW);
    const x = (col: number) => PAD + col * LANE;
    const y = (row: number) => row * ROW + ROW / 2;
    const svg = s('svg', { class: 'graph-svg', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
    for (const e of lay.edges) {
        const x0 = x(e.fromCol), y0 = y(e.fromRow), xl = x(e.lane), x1 = x(e.toCol), y1 = y(e.toRow);
        const color = COLORS[e.lane % COLORS.length];
        // 子 → (線の列へ曲がる) → まっすぐ下る → (親の列へ曲がる) → 親
        const ya = y0 + ROW / 2;
        const yb = y1 - ROW / 2;
        let d = `M ${x0} ${y0}`;
        d += xl === x0 ? ` L ${xl} ${ya}` : ` C ${x0} ${y0 + ROW / 3} ${xl} ${ya - ROW / 3} ${xl} ${ya}`;
        if (yb > ya) { d += ` L ${xl} ${yb}`; }
        d += xl === x1 ? ` L ${x1} ${y1}` : ` C ${xl} ${yb + ROW / 3} ${x1} ${y1 - ROW / 3} ${x1} ${y1}`;
        svg.append(s('path', { d, stroke: color, 'stroke-width': 2, fill: 'none' }));
    }
    const heads = new Map<string, string[]>();
    for (const [name, id] of Object.entries(repo.branches)) { heads.set(id, [...(heads.get(id) ?? []), name]); }
    for (const n of lay.nodes) {
        const c = repo.commits[n.id];
        const color = COLORS[n.col % COLORS.length];
        const isHead = heads.has(n.id);
        svg.append(s('circle', { cx: x(n.col), cy: y(n.row), r: isHead ? 6 : 4.5, fill: c.parents.length > 1 ? 'var(--panel)' : color, stroke: color, 'stroke-width': c.parents.length > 1 ? 3 : 1.5 }));
    }
    const rows = h('div', { class: 'graph-rows', role: 'listbox', 'aria-label': '版の一覧（新しい順）' });
    for (const n of lay.nodes) {
        const c = repo.commits[n.id];
        const names = (heads.get(n.id) ?? []).sort((a, b) => (a === MAIN ? -1 : b === MAIN ? 1 : a.localeCompare(b)));
        rows.append(h('div', {
            class: `graph-row${selected === n.id ? ' is-selected' : ''}`, role: 'option', tabindex: 0,
            'aria-selected': selected === n.id ? 'true' : 'false', 'data-testid': 'row', 'data-id': n.id,
            style: `height:${ROW}px;padding-left:${width + 6}px`,
            onclick: () => onSelect(n.id),
            onkeydown: (e: Event) => { const k = (e as KeyboardEvent).key; if (k === 'Enter' || k === ' ') { e.preventDefault(); onSelect(n.id); } },
        },
            ...names.map((b) => h('span', { class: `chip${b === MAIN ? ' chip-main' : ''}`, 'data-testid': 'branch-chip' }, branchLabel(b))),
            h('span', { class: 'msg', title: c.message }, c.message),
            h('span', { class: 'kind' }, KIND_LABEL[c.kind]),
            avatar(c.author, 18),
            h('span', { class: 'meta' }, c.author),
            h('span', { class: 'meta' }, timeAgo(c.time)),
            h('code', { class: 'sha' }, c.id.slice(0, 8)),
            h('span', { class: `layer${c.added === 0 ? ' layer-zero' : ''}`, title: 'この版で新しく層に入れた量' }, c.added === 0 ? '±0' : `+${formatBytes(c.added)}`)));
    }
    return h('div', { class: 'graph' }, svg, rows);
}
