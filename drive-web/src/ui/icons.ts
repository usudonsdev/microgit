/**
 * 画面で使う小さな絵（自前で描いた 16×16 の線画）。外の絵の素材は使わない（CSP と、他社の素材を持ち込まないため）。
 */
import { s } from './dom.ts';

type IconName = 'commit' | 'branch' | 'graph' | 'compare' | 'overview' | 'file' | 'download' | 'upload' | 'merge' | 'restore' | 'drive' | 'layers';

const PATHS: Record<IconName, string[]> = {
    commit: ['M1 8h4.2', 'M10.8 8H15', 'M8 5.2a2.8 2.8 0 1 1 0 5.6a2.8 2.8 0 1 1 0-5.6z'],
    branch: ['M4.5 2.5v11', 'M4.5 10c0-3 7-2 7-5', 'M11.5 2.2a1.6 1.6 0 1 1 0 3.2a1.6 1.6 0 1 1 0-3.2z', 'M4.5 11.4a1.6 1.6 0 1 1 0 3.2a1.6 1.6 0 1 1 0-3.2z'],
    graph: ['M4 2v12', 'M4 6c0 3 8 1 8 5v3', 'M4 3.5a1.5 1.5 0 1 1 0-.01', 'M12 9.5a1.5 1.5 0 1 1 0-.01'],
    compare: ['M5 2v9', 'M2.5 8.5L5 11l2.5-2.5', 'M11 14V5', 'M8.5 7.5L11 5l2.5 2.5'],
    overview: ['M2.5 2.5h11v11h-11z', 'M2.5 6h11', 'M6 6v7.5'],
    file: ['M4 1.5h5l3 3v10H4z', 'M9 1.5v3h3'],
    download: ['M8 2v8', 'M5 7l3 3l3-3', 'M2.5 12.5v1h11v-1'],
    upload: ['M8 10V2', 'M5 5l3-3l3 3', 'M2.5 12.5v1h11v-1'],
    merge: ['M4.5 2.5v11', 'M4.5 5c0 4 7 3 7 7', 'M11.5 12a1.6 1.6 0 1 1 0 3.2', 'M4.5 1a1.6 1.6 0 1 1 0 3.2'],
    restore: ['M3 3v3.5h3.5', 'M3.4 6.3A5.5 5.5 0 1 1 3 9.5'],
    drive: ['M5.5 2h5l4 7h-5z', 'M5.5 2L1.5 9l2.5 4.5L8 6.5', 'M4 13.5h8l2.5-4.5h-8z'],
    layers: ['M8 2l6 3l-6 3l-6-3z', 'M2 8l6 3l6-3', 'M2 11l6 3l6-3'],
};

export function icon(name: IconName, size = 16): SVGSVGElement {
    const svg = s('svg', { class: 'icon', width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    for (const d of PATHS[name]) { svg.append(s('path', { d })); }
    return svg;
}
