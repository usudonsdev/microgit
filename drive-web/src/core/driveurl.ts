/**
 * Drive・Google の編集画面の URL から、ファイルの ID を取り出す（拡張機能のボタンと、入口の「URL を貼る」で使う）。
 *
 *   https://drive.google.com/file/d/<ID>/view              Drive のプレビュー
 *   https://drive.google.com/open?id=<ID>                   共有のリンク
 *   https://docs.google.com/spreadsheets/d/<ID>/edit?rtpof=true   Office のファイルを Google の編集画面で開いたとき
 *     （rtpof の無いものは Google スプレッドシート・ドキュメントそのもの。対象外だが、ID は返し、開いたときに断る）
 * フォルダ（/drive/folders/<ID>）は返さない。
 */
const ID = /^[A-Za-z0-9_-]{10,200}$/;

export function fileIdFromUrl(raw: string): string | null {
    let u: URL;
    try { u = new URL(raw.trim()); } catch { return null; }
    if (u.protocol !== 'https:' || (u.hostname !== 'drive.google.com' && u.hostname !== 'docs.google.com')) { return null; }
    const m = u.pathname.match(/^\/(?:u\/\d+\/)?(?:file|document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([^/]+)/);
    const id = m?.[1] ?? (/^\/(?:open|uc)$/.test(u.pathname) ? u.searchParams.get('id') : null);
    return id && ID.test(id) ? id : null;
}

export function validFileId(id: string | null | undefined): id is string {
    return typeof id === 'string' && ID.test(id);
}
