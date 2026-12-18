#!/usr/bin/env node
// Zenn・Qiita に新しく出した記事を X（旧 Twitter）に投稿する。
// .github/workflows/tweet-articles.yml から定期的に呼ばれる。設計・却下した案は docs/tweet-articles.md。
//
// 使い方:
//   node scripts/tweet-new-articles.mjs --state <tweeted.json> [--dry-run]
//
// 環境変数:
//   ZENN_USER / QIITA_USER        フィードを読む利用者名（片方を空にするとその媒体は見ない）
//   X_API_KEY / X_API_SECRET      X の Consumer Key / Secret
//   X_ACCESS_TOKEN / X_ACCESS_TOKEN_SECRET  投稿するアカウントの Access Token / Secret（Read and write）
//   TWEET_TEMPLATE                文面の型（省略時は DEFAULT_TEMPLATE）。{site} {title} {url} を置き換える
//   MAX_AGE_HOURS                 これより古い記事は投稿しない（既定 72）
//   MAX_POSTS_PER_RUN             1 回に投稿する上限（既定 3）
//
// 不変条件（壊すと二重投稿や大量投稿になる）:
// - 状態ファイルが無い初回は、今フィードにある記事を「投稿済み」として記録するだけで投稿しない（種まき）。
// - 投稿に成功したらすぐ状態ファイルに書く（後の投稿が失敗しても、成功した分は二度と出さない）。
// - URL はクエリ・ハッシュを落として比べる。

import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DEFAULT_TEMPLATE = '{site}に記事を書きました📝\n\n{title}\n{url}';
const SITE_LABEL = { zenn: 'Zenn', qiita: 'Qiita' };

// ---------- フィード ----------

function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .trim();
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1]) : '';
}

export function normalizeUrl(u) {
  try {
    const url = new URL(u);
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return u.trim();
  }
}

/** RSS 2.0（Zenn）と Atom（Qiita）の両方を読む。依存を増やさないため正規表現で足りる範囲だけ。 */
export function parseFeed(xml, site) {
  const items = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
    const b = m[0];
    items.push({ site, title: tag(b, 'title'), url: normalizeUrl(tag(b, 'link')), published: tag(b, 'pubDate') });
  }
  for (const m of xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/g)) {
    const b = m[0];
    const href = (b.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/) || b.match(/<link[^>]*href="([^"]+)"/) || [])[1] || tag(b, 'url');
    items.push({ site, title: tag(b, 'title'), url: normalizeUrl(decodeEntities(href || '')), published: tag(b, 'published') || tag(b, 'updated') });
  }
  return items.filter((i) => i.title && i.url);
}

export function feedUrl(site, user) {
  return site === 'zenn' ? `https://zenn.dev/${user}/feed` : `https://qiita.com/${user}/feed`;
}

async function fetchFeed(site, user) {
  const res = await fetch(feedUrl(site, user), { headers: { 'user-agent': 'article-tweet-bot' } });
  if (!res.ok) throw new Error(`${site} のフィードが読めない: HTTP ${res.status}`);
  return parseFeed(await res.text(), site);
}

// ---------- 文面 ----------

/** X の文字数（twitter-text の重み）。ラテン文字などは 1、日本語などは 2、URL は 23。上限 280。 */
export function weightedLength(text) {
  let n = 0;
  const parts = text.split(/(https?:\/\/\S+)/);
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) { n += 23; continue; }
    for (const ch of parts[i]) {
      const c = ch.codePointAt(0);
      const light = c <= 4351 || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247);
      n += light ? 1 : 2;
    }
  }
  return n;
}

export function composeTweet(article, template = DEFAULT_TEMPLATE) {
  const fill = (title) => template
    .replaceAll('{site}', SITE_LABEL[article.site] ?? article.site)
    .replaceAll('{title}', title)
    .replaceAll('{url}', article.url);
  let title = article.title;
  let text = fill(title);
  // 長すぎる題は末尾を「…」で切る（URL は切らない）
  while (weightedLength(text) > 280 && title.length > 1) {
    title = [...title].slice(0, -2).join('') + '…';
    text = fill(title);
  }
  return text;
}

// ---------- X API（OAuth 1.0a のユーザー文脈で POST /2/tweets） ----------

const pct = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export function oauthHeader(method, url, creds, nonce = randomBytes(16).toString('hex'), timestamp = Math.floor(Date.now() / 1000).toString()) {
  const params = {
    oauth_consumer_key: creds.apiKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: timestamp,
    oauth_token: creds.accessToken,
    oauth_version: '1.0',
  };
  // JSON 本文は署名に入れない（OAuth 1.0a は form 形式の本文だけを署名に含める）
  const paramStr = Object.keys(params).sort().map((k) => `${pct(k)}=${pct(params[k])}`).join('&');
  const base = [method.toUpperCase(), pct(url), pct(paramStr)].join('&');
  const key = `${pct(creds.apiSecret)}&${pct(creds.accessTokenSecret)}`;
  params.oauth_signature = createHmac('sha1', key).update(base).digest('base64');
  return 'OAuth ' + Object.keys(params).sort().map((k) => `${pct(k)}="${pct(params[k])}"`).join(', ');
}

async function postTweet(text, creds) {
  const url = 'https://api.x.com/2/tweets';
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: oauthHeader('POST', url, creds), 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`X への投稿に失敗: HTTP ${res.status} ${body}`);
  return JSON.parse(body).data?.id;
}

// ---------- 本体 ----------

function parseArgs(argv) {
  const a = { state: 'tweeted.json', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--state') a.state = argv[++i];
    else if (argv[i] === '--dry-run') a.dryRun = true;
  }
  return a;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const maxAgeMs = Number(env.MAX_AGE_HOURS || 72) * 3600_000;
  const maxPosts = Number(env.MAX_POSTS_PER_RUN || 3);
  const template = env.TWEET_TEMPLATE || DEFAULT_TEMPLATE;

  const sources = [['zenn', env.ZENN_USER], ['qiita', env.QIITA_USER]].filter(([, u]) => u);
  if (sources.length === 0) throw new Error('ZENN_USER と QIITA_USER のどちらも空');

  const articles = [];
  for (const [site, user] of sources) {
    try {
      articles.push(...await fetchFeed(site, user));
    } catch (e) {
      // 片方の障害でもう片方を止めない。読めなかった媒体は次の回に回る
      console.error(`::warning::${e.message}`);
    }
  }

  const seeding = !existsSync(args.state);
  const state = seeding ? { tweeted: {} } : JSON.parse(readFileSync(args.state, 'utf8'));
  const save = () => writeFileSync(args.state, JSON.stringify(state, null, 2) + '\n');

  if (seeding) {
    for (const a of articles) state.tweeted[a.url] = { title: a.title, site: a.site, seededAt: new Date().toISOString() };
    if (!args.dryRun) save();
    console.log(`状態ファイルが無いので、今ある ${articles.length} 本を投稿済みとして記録した（投稿はしない）`);
    return;
  }

  const now = Date.now();
  const fresh = articles
    .filter((a) => !state.tweeted[a.url])
    .filter((a) => {
      const t = Date.parse(a.published);
      return Number.isNaN(t) || now - t <= maxAgeMs;
    })
    .sort((x, y) => (Date.parse(x.published) || 0) - (Date.parse(y.published) || 0));

  if (fresh.length === 0) { console.log('新しい記事は無い'); return; }

  const creds = {
    apiKey: env.X_API_KEY, apiSecret: env.X_API_SECRET,
    accessToken: env.X_ACCESS_TOKEN, accessTokenSecret: env.X_ACCESS_TOKEN_SECRET,
  };
  if (!args.dryRun && Object.values(creds).some((v) => !v)) throw new Error('X の鍵（X_API_KEY など 4 つ）が足りない');

  let failed = false;
  for (const a of fresh.slice(0, maxPosts)) {
    const text = composeTweet(a, template);
    if (args.dryRun) { console.log(`[dry-run] 投稿する文面:\n${text}\n`); continue; }
    try {
      const id = await postTweet(text, creds);
      state.tweeted[a.url] = { title: a.title, site: a.site, tweetId: id, tweetedAt: new Date().toISOString() };
      save();
      console.log(`投稿した: ${a.title} → https://x.com/i/web/status/${id}`);
    } catch (e) {
      failed = true;
      console.error(`::error::${a.url}: ${e.message}`);
    }
  }
  if (fresh.length > maxPosts) console.log(`残り ${fresh.length - maxPosts} 本は次の回に投稿する`);
  if (failed) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
