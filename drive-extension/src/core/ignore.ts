/**
 * 記録しないファイル・フォルダの決まり。
 *
 * なぜ要るか: Office・LibreOffice・OS・Drive for desktop・ブラウザ自身が、保存のたびに一時ファイルを作っては消す。
 * それを「保存」として記録すると、履歴がごみで埋まり、共有フォルダにも出てしまう。
 * 既定の一覧は外せない（利用者が消しても効く）。利用者の一覧は足すだけ。
 */

/** 名前（パスの最後の部品）で外すもの。大文字小文字を区別しない */
const BUILTIN_NAME_PATTERNS: readonly string[] = [
    // 履歴そのもの（共有フォルダの中の .microgit-history/）。自分の書いたチャンクを記録し直さないため
    '.microgit-history',
    // Office の所有者ファイル（開いている間だけある）と一時ファイル
    '~$*',
    '~*.tmp',
    '*.tmp',
    // LibreOffice のロック
    '.~lock.*#',
    // OS が作るもの
    'desktop.ini',
    'Thumbs.db',
    '.DS_Store',
    'Icon\r',
    '._*',
    // Chrome の File System Access が書き込み中に作る一時ファイル（createWritable は <名前>.crswap に書いて、閉じたときに置き換える。実測 2026-12-15）
    '*.crswap',
    // Drive for desktop の一時フォルダ（【未検証】名前は利用者の報告に基づく。実機で確かめる。docs/drive-extension-release.md）
    '.tmp.drivedownload',
    '.tmp.driveupload',
    // 復元の書き込み中の一時名（この拡張機能が作る）
    '.vereve-*',
    // Google ドキュメント等の「ショートカット」ファイル。中身はリンクだけで、本文は PC に無い（Google の版の履歴を使う）
    '*.gdoc', '*.gsheet', '*.gslides', '*.gdraw', '*.gform', '*.gmap', '*.gsite', '*.gjam', '*.gtable', '*.gscript',
];

export const BUILTIN_IGNORES: readonly string[] = BUILTIN_NAME_PATTERNS;

// globToRegExp は関数の宣言なので、下に書いてあってもここで使える
const BUILTIN_RES: readonly RegExp[] = BUILTIN_NAME_PATTERNS.map((p) => globToRegExp(p));

/**
 * パスのどれかの部品が、外せない既定の除外（一時ファイル・履歴のフォルダなど）に当たるか。
 * なぜ要るか: 他の端末の記録は信用しない（docs/drive-extension-design.md §5）。正直な端末の記録には、
 * 既定の除外に当たる名前は出てこない（記録のときに外すため）。出てきたら、細工された記録として扱う。
 */
export function isBuiltinIgnoredPath(path: string): boolean {
    return path.split('/').some((name) => BUILTIN_RES.some((re) => re.test(name)));
}

/** グロブ（* と ?）を正規表現にする。* は「/」をまたがない。** はまたぐ */
export function globToRegExp(glob: string): RegExp {
    let re = '';
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === '*') {
            if (glob[i + 1] === '*') { re += '.*'; i++; } else { re += '[^/]*'; }
        } else if (c === '?') {
            re += '[^/]';
        } else {
            re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    return new RegExp(`^${re}$`, 'i');
}

export interface IgnoreRules {
    /** path はフォルダの中の相対パス。isDir はフォルダかどうか */
    ignored(path: string, isDir: boolean): boolean;
    /**
     * パスそのものか、その上のどれかのフォルダが外されているか（ファイルのパスに使う）。
     * なぜ要るか: 利用者が「node_modules/」のようなフォルダを後から除外に足すと、その下のファイルは歩かなくなる。
     * 名前（最後の部品）だけを見ると「消えた」と見えて削除を記録し、共有にも出してしまう。
     */
    ignoredPath(path: string): boolean;
}

/**
 * 利用者の一行ずつのパターンを読む。
 * - 「/」を含まないパターンは、どの深さの名前にも当たる（例: *.bak）
 * - 「/」を含むパターンは、フォルダの直下からのパスに当たる（例: 下書き/**）
 * - 末尾の「/」はフォルダだけに当たる（例: 古い資料/）
 * - 「#」で始まる行と空行は飛ばす
 */
export function makeIgnoreRules(userPatterns: readonly string[]): IgnoreRules {
    const nameRes = BUILTIN_RES;
    const userName: { re: RegExp; dirOnly: boolean }[] = [];
    const userPath: { re: RegExp; dirOnly: boolean }[] = [];
    for (const raw of userPatterns) {
        let p = raw.trim();
        if (!p || p.startsWith('#')) { continue; }
        const dirOnly = p.endsWith('/');
        if (dirOnly) { p = p.slice(0, -1); }
        if (p.startsWith('/')) { p = p.slice(1); }
        if (!p) { continue; }
        (p.includes('/') ? userPath : userName).push({ re: globToRegExp(p), dirOnly });
    }
    return {
        ignored(path: string, isDir: boolean): boolean {
            const name = path.slice(path.lastIndexOf('/') + 1);
            if (nameRes.some((r) => r.test(name))) { return true; }
            for (const u of userName) { if ((!u.dirOnly || isDir) && u.re.test(name)) { return true; } }
            for (const u of userPath) { if ((!u.dirOnly || isDir) && u.re.test(path)) { return true; } }
            return false;
        },
        ignoredPath(path: string): boolean {
            const parts = path.split('/');
            for (let i = 1; i < parts.length; i++) {
                if (this.ignored(parts.slice(0, i).join('/'), true)) { return true; }
            }
            return this.ignored(path, false);
        },
    };
}
