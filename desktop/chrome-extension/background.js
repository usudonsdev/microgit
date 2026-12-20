// verEve 拡張機能の service worker(実装メモ §8)。
// - パソコン用の verEve(ネイティブメッセージングのホスト "com.vereve.desk")につなぎ、常駐の待ち受けの番号と合言葉をもらう。
// - つながっている間は、この service worker は止まらない(Chrome の仕様)。右クリックの「過去のバージョンを確認」は、
//   ホストから {type:"open"} で届くので、版の画面のタブを開く。
// - 画面(popup.html・versions.html)は {type:"runtime"} で番号と合言葉を受け取り、API を直接呼ぶ。
const HOST = "com.vereve.desk";
let port = null;
let rt = null; // {port, token}
let lastError = null;
let retryMs = 2000;
let waiters = [];

function settle() {
  const w = waiters;
  waiters = [];
  for (const f of w) f();
}

function connect() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (e) {
    port = null;
    lastError = String(e);
    settle();
    return;
  }
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => {
    lastError = (chrome.runtime.lastError && chrome.runtime.lastError.message) || "パソコン用の verEve との接続が切れました";
    port = null;
    rt = null;
    settle();
    // 入っていない・動かないときに、何度もすぐ試さない(最長 1 分おき)
    setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 60000);
  });
  port.postMessage({ type: "hello" });
}

function onMessage(msg) {
  if (msg.type === "hello") {
    if (msg.ok) {
      rt = { port: msg.port, token: msg.token };
      lastError = null;
      retryMs = 2000;
    } else {
      rt = null;
      lastError = msg.message || "パソコン用の verEve を起動できませんでした";
    }
    settle();
  } else if (msg.type === "open" && msg.path) {
    chrome.tabs.create({ url: chrome.runtime.getURL("versions.html?path=" + encodeURIComponent(msg.path)) });
  }
}

// 画面から: 番号と合言葉を返す。まだなら、つながるまで最大 15 秒待つ
chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (req.type === "runtime" || req.type === "refresh") {
    if (req.type === "refresh") {
      rt = null;
      if (port) port.postMessage({ type: "hello" });
    }
    if (rt) {
      sendResponse({ ok: true, ...rt });
      return;
    }
    connect();
    let done = false;
    const reply = () => {
      if (done) return;
      done = true;
      sendResponse(rt ? { ok: true, ...rt } : { ok: false, message: lastError || "パソコン用の verEve につながりませんでした" });
    };
    waiters.push(reply);
    setTimeout(reply, 15000);
    return true; // あとで答える
  }
});

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
