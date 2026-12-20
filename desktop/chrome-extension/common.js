// 画面に共通の部品: API の呼び出しと、要素を作る小さな関数(データは必ず textContent で入れる。innerHTML は使わない)
async function runtime(refresh) {
  return chrome.runtime.sendMessage({ type: refresh ? "refresh" : "runtime" });
}

// 常駐の API を呼ぶ。つながらなければ(常駐が起動し直して番号が変わった、など)一度だけ番号をもらい直す
async function api(path, opts = {}, retried = false) {
  const rt = await runtime(retried);
  if (!rt || !rt.ok) throw new Error((rt && rt.message) || "パソコン用の verEve につながりませんでした");
  try {
    const res = await fetch(`http://127.0.0.1:${rt.port}${path}`, {
      ...opts,
      headers: { "X-VerEve-Token": rt.token, ...(opts.headers || {}) },
    });
    if (res.status === 403 && !retried) return api(path, opts, true);
    return res;
  } catch (e) {
    if (!retried) return api(path, opts, true);
    throw e;
  }
}

async function apiJson(path, opts) {
  const res = await api(path, opts);
  return res.json();
}

function post(path, params) {
  return apiJson(path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

function card(cls, ...children) {
  return el("div", { class: "card " + (cls || "") }, ...children);
}

function openVersions(abs) {
  chrome.tabs.create({ url: chrome.runtime.getURL("versions.html?path=" + encodeURIComponent(abs)) });
}

// パソコン用の verEve につながらないときの案内
function hostMissing(msg) {
  return card(
    "err",
    el("p", {}, "パソコン用の verEve につながりませんでした。"),
    el("p", { class: "muted" }, "この拡張機能は、パソコン用の verEve と一緒に使います。パソコン用の verEve を入れてから、Chrome を開き直してください。"),
    el("p", { class: "muted small" }, "詳しい理由: " + msg)
  );
}
