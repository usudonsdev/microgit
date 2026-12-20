// ツールバーのボタンを押したときの画面(ホーム): 共有していない版の数と共有のボタン、最近変わったファイル
const main = document.getElementById("main");

async function render(message) {
  let s;
  try {
    s = await apiJson("/api/status");
  } catch (e) {
    main.replaceChildren(hostMissing(e.message));
    return;
  }
  const parts = [];
  if (message) parts.push(card(message.ok ? "ok" : "err", el("p", {}, message.text)));
  if (!s.configured) {
    parts.push(
      card(
        "",
        el("p", {}, "まだ共有フォルダを選んでいません。"),
        el("p", {}, el("button", { class: "primary", onclick: () => chrome.tabs.create({ url: s.setup_url }) }, "はじめの設定をする"))
      )
    );
    main.replaceChildren(...parts);
    return;
  }
  parts.push(el("p", { class: "sub" }, "共有フォルダ: " + s.shared_folder));
  if (s.last_error) parts.push(card("err", el("p", {}, "うまくいかなかったことがあります: " + s.last_error)));
  if (s.pending_long) parts.push(card("notice", el("p", {}, "まだ Google ドライブから届いていない版があります。しばらくしてからもう一度お試しください。")));
  if (s.online_only > 0)
    parts.push(
      card(
        "notice",
        el("p", {}, `このフォルダには、パソコンに保存されていない(オンライン専用の)ファイルが ${s.online_only} 個以上あります。オンライン専用のファイルは、保存しても過去のバージョンが残りません。Google ドライブの設定で、このフォルダを「オフラインで使用可能」にしてください。`)
      )
    );
  if (s.unpublished === 0) {
    parts.push(card("", el("p", {}, "あなたの版は、すべてチームに共有しています。")));
  } else {
    const btn = el("button", { class: "primary" }, "チームに共有する");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const r = await post("/api/publish", {});
      render({ ok: r.ok, text: r.message });
    });
    parts.push(
      card(
        "",
        el("p", {}, "まだチームに共有していない、あなたの版が ", el("b", {}, `${s.unpublished} 件`), "あります。共有すると、このフォルダを使っているチームの人が、あなたの版を見られるようになります。"),
        el("p", {}, btn)
      )
    );
  }
  const list = el("ul", { class: "files" });
  for (const f of s.files) {
    const state = f.state === "deleted" ? "(削除しました)" : f.state === "renamed" ? `(「${f.renamed_to}」に名前を変えました)` : "";
    list.append(el("li", { onclick: () => openVersions(f.abs) }, el("div", { class: "name" }, f.rel + state), el("div", { class: "meta" }, `${f.time} ・ ${f.who}`)));
  }
  if (s.files.length === 0) list.append(el("li", { class: "muted" }, "まだ版はありません。共有フォルダの中のファイルを保存すると、ここに出ます。"));
  parts.push(card("", el("h2", {}, "最近変わったファイル"), el("p", { class: "muted small" }, "ファイルを右クリックして「過去のバージョンを確認」を選んでも開けます。"), list));
  main.replaceChildren(...parts);
}

render();
