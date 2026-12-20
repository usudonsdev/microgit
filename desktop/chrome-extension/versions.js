// 版の画面(右クリックの「過去のバージョンを確認」や、ホームのファイルから開く)。言葉は常駐の API が作ったものをそのまま出す
const main = document.getElementById("main");
const abs = new URLSearchParams(location.search).get("path") || "";

async function render(message) {
  let d;
  try {
    d = await apiJson("/api/versions?path=" + encodeURIComponent(abs));
  } catch (e) {
    main.replaceChildren(hostMissing(e.message));
    return;
  }
  if (!d.ok) {
    main.replaceChildren(card("err", el("p", {}, d.message)));
    return;
  }
  document.title = `${d.name || "ファイル"} の過去のバージョン - verEve`;
  const parts = [el("h1", {}, d.name || ""), el("p", { class: "sub" }, d.abs)];
  if (!d.targeted) {
    parts.push(card("notice", el("p", {}, "このファイルは、verEve の共有フォルダの外にあるか、履歴を取らない種類のファイルです。")));
    main.replaceChildren(...parts);
    return;
  }
  if (message) parts.push(card(message.ok ? "ok" : "err", el("p", {}, message.text)));
  if (!d.exists && d.versions.length > 0)
    parts.push(card("notice", el("p", {}, "このファイルは、いまはありません(削除されたか、名前が変わりました)。「この版に戻す」を押すと、その版の内容でファイルを作り直します。")));
  const table = el("table", {}, el("tr", {}, el("th", {}, "日時"), el("th", {}, "だれ"), el("th", {}, "内容"), el("th", {}, "大きさ"), el("th", {}, "")));
  for (const v of d.versions) {
    const tags = v.tags.map((t) => el("span", { class: "tag " + t.kind }, t.text));
    const actions = el("td", { class: "actions" });
    if (v.can_restore) {
      const b = el("button", {}, "この版に戻す");
      b.addEventListener("click", async () => {
        b.disabled = true;
        const r = await post("/api/restore", { path: d.abs, id: v.id });
        render({ ok: r.ok, text: r.message });
      });
      actions.append(b);
    }
    if (v.can_export) {
      const b = el("button", {}, "この版を書き出す");
      b.addEventListener("click", () => exportVersion(v.id, b));
      actions.append(b);
    }
    table.append(
      el("tr", {}, el("td", { class: "time" }, v.time), el("td", { class: "who" }, v.who), el("td", {}, el("div", {}, v.what), el("div", {}, ...tags)), el("td", { class: "size" }, v.size), actions)
    );
  }
  if (d.versions.length === 0) table.append(el("tr", {}, el("td", { colspan: "5", class: "muted" }, "まだ版はありません。ファイルを保存すると、ここに版が増えていきます。")));
  parts.push(card("", table, el("p", { class: "muted", style: "margin-top:10px" }, "「この版に戻す」を押しても、いまの内容は消えません。ひとつ前の版として残り、いつでも戻せます。")));
  main.replaceChildren(...parts);
}

// 書き出し: Chrome の「名前を付けて保存」で、場所と名前を選んでもらう
async function exportVersion(id, button) {
  button.disabled = true;
  try {
    const res = await api("/api/download?path=" + encodeURIComponent(abs) + "&id=" + encodeURIComponent(id));
    if (!res.ok) throw new Error((await res.json()).message);
    const name = decodeURIComponent(res.headers.get("X-VerEve-Filename") || "version");
    const url = URL.createObjectURL(await res.blob());
    await chrome.downloads.download({ url, filename: name.replace(/[\\/:*?"<>|]/g, "_"), saveAs: true });
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    render({ ok: false, text: "書き出せませんでした: " + e.message });
  } finally {
    button.disabled = false;
  }
}

render();
