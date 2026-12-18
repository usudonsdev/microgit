// scripts/tweet-new-articles.mjs の単体テスト。実行: node --test scripts/test/tweet-new-articles.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, composeTweet, weightedLength, normalizeUrl, oauthHeader } from '../tweet-new-articles.mjs';

test('Zenn の RSS を読む', () => {
  const xml = `<rss><channel><title>x</title><item><title><![CDATA[題 & 名]]></title><link>https://zenn.dev/u/articles/abc?utm=1</link><pubDate>Fri, 18 Dec 2026 02:49:02 GMT</pubDate></item></channel></rss>`;
  assert.deepEqual(parseFeed(xml, 'zenn'), [
    { site: 'zenn', title: '題 & 名', url: 'https://zenn.dev/u/articles/abc', published: 'Fri, 18 Dec 2026 02:49:02 GMT' },
  ]);
});

test('Qiita の Atom を読む', () => {
  const xml = `<feed><title>t</title><entry><id>tag:qiita</id><published>2026-12-18T11:13:31+09:00</published><link rel="alternate" type="text/html" href="https://qiita.com/u/items/123"/><url>https://qiita.com/u/items/123</url><title>A &amp; B</title></entry></feed>`;
  const [a] = parseFeed(xml, 'qiita');
  assert.equal(a.url, 'https://qiita.com/u/items/123');
  assert.equal(a.title, 'A & B');
  assert.equal(a.published, '2026-12-18T11:13:31+09:00');
});

test('重み付きの文字数', () => {
  assert.equal(weightedLength('abc'), 3);
  assert.equal(weightedLength('日本'), 4);
  assert.equal(weightedLength('a https://example.com/very/long/path'), 2 + 23);
});

test('長い題は 280 に収まるよう切る（URL は残す）', () => {
  const t = composeTweet({ site: 'zenn', title: 'あ'.repeat(300), url: 'https://zenn.dev/u/articles/x' });
  assert.ok(weightedLength(t) <= 280);
  assert.ok(t.endsWith('https://zenn.dev/u/articles/x'));
  assert.ok(t.includes('…'));
});

test('URL の正規化', () => {
  assert.equal(normalizeUrl('https://qiita.com/u/items/1#c'), 'https://qiita.com/u/items/1');
});

test('OAuth 1.0a のヘッダーの形', () => {
  // 鍵・nonce・時刻は X の資料（creating-a-signature）の例のもの。署名の値そのものは実際の投稿で確かめる
  const h = oauthHeader('POST', 'https://api.x.com/2/tweets', {
    apiKey: 'xvz1evFS4wEEPTGEFPHBog', apiSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
    accessToken: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', accessTokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
  }, 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', '1318622958');
  assert.match(h, /^OAuth oauth_consumer_key="xvz1evFS4wEEPTGEFPHBog", oauth_nonce=.*oauth_signature="[^"]+".*oauth_version="1.0"$/);
});
