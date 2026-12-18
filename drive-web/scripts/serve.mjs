// dist/ を http://localhost:<port>/ で出す（試すため。本番の置き場所は運営者が決める。docs/drive-web-setup.md）
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json' };

export function serve(port = 0) {
    const server = createServer(async (req, res) => {
        const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
        const file = join(root, p === '' ? 'index.html' : p);
        if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
        try {
            const b = await readFile(file);
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(b);
        } catch {
            res.writeHead(404).end('not found');
        }
    });
    return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const s = await serve(Number(process.env.PORT ?? 8787));
    console.log(`http://localhost:${s.address().port}/?demo=1 で見本を開けます`);
}
