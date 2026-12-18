---
title: "Ctrl+Z で消えるコードを残す VS Code 拡張を作った"
emoji: "⏱️"
type: "tech" # tech: 技術記事 / idea: アイデア
topics: ["vscode", "git", "typescript", "svg", "webview"]
published: true
---

> この記事は v2.0.0 時点の記録です。現行は v5 系で、シャドウ領域は `.microgit_overlay` を使う構成に変わりました。その後の設計は「[Git 高速化の論文を読んで、保存ごとに履歴を残す拡張を作った](https://zenn.dev/usudonsdev/articles/article-zenn-microgit-overlaygit)」（v4）と「[保存ごとの自動コミットで、戻るときの待ち時間を縮めた](https://zenn.dev/usudonsdev/articles/microgit-v5-kernel-overlay)」（v5）に書いています。

Ctrl+Z で少し前のコードまで戻して、そこから別の書き方を試し始める。その瞬間、戻る前に書いていたコードは Undo の履歴から消えて、もう取り戻せません。

コミットするほどではないけれど、消えると惜しい数分間の試行錯誤。これを残すために、**ファイルを保存するたびに裏で自動コミットを作り、過去の保存点をグラフでたどれる VS Code 拡張「MicroGit」** を作りました。

v2.0.0 時点の考え方は 2 段です。まず、**保存のたびに自動でコミットするので、Ctrl+Z で消すことになるアイデア A も、保存した時点で履歴に残ります。** 次に、**`git commit` ではなく `git commit-tree` で「どのコミットの続きか（親）」を自分で指定するので、グラフから過去の保存点に戻って試したアイデア B は、A の続きではなく、戻った時点から分かれた別の枝として残ります。** A の枝はそのままに、A と B を別々の枝として両方残せるわけです。

なお、残せるのは「保存した時点」のコードです。保存しないまま Ctrl+Z で消したコードは、この仕組みでも残りません。

:::message
**この記事で書くこと**
- 保存のたびに、普段の `.git` とは別の隠しリポジトリへ自動でコミットする仕組み
- `git commit` ではなく `git commit-tree` で親コミットを指定し、過去の保存点から枝分かれさせる方法
- VS Code の Webview に SVG でコミットグラフを描く方法

VS Code 拡張から git を操作したい人、Git の内部コマンドに興味がある人向けです。
:::

---

## 解決したかった課題

一般的な開発フローでは、次のような「あるある」が起きます。

1. アイデア A を試すためにコードを 10 行書き、保存する
2. 「うーん、やっぱりイマイチだな」と思い、**Ctrl+Z を連打して元に戻す**
3. 別のアイデア B を試すために 1 行書き換えて**保存**する（ファイルは B の内容で上書きされる）
4. **結果：アイデア A の 10 行は、Undo の履歴からも、保存したファイルからも復元できない**

Git で細かくブランチを切れば防げますが、数分単位のちょっとした実験のために手動でブランチを作るのはあまりにも面倒です。

そこで、**「ファイル保存をトリガーに、裏側で自動的にコミットし、過去に戻ってからの保存では歴史を枝分かれ（フォーク）させる」** 仕組みを実装しました。保存のたびのコミットで A が残り、枝分かれで、グラフで過去に戻ってから試した B は A の続きではなく別の枝として残ります。なお、Ctrl+Z で戻してから保存した B は、A の次の保存点として同じ枝に残ります（A のコミットは消えません）。枝が分かれるのは、グラフで過去の保存点に戻ってから保存したときです。

---

## 仕組み：隠しリポジトリに、枝分かれするコミットを作る

この拡張機能は、メインプロジェクトの `.git` とは独立した、独自の隠しリポジトリ（`.microgit_shadow`、以下シャドウリポジトリ）を裏側で管理しています。保存のたびに、ここへコミットを作ります。

ポイントは、通常の `git commit` コマンドを使わず、**Git の低レベルな配管コマンドである `git commit-tree` を直接呼んでいる点**です。`git commit-tree` では、現在の HEAD（過去に戻っているならその時点）を親（`-p`）として明示的に指定できます。これにより、保存と同時に、過去の時点から枝分かれする非線形な歴史を自動で作れます。

### 核心となるシャドウコミット処理（TypeScript）

```typescript
// ファイル保存時に裏側で自動的に歴史を構築する
async function runShadowCommit(mainRepoPath: string, savedFilePath: string): Promise<void> {
    // ...（シャドウ領域へのファイル同期などの前処理）

    // 💡 通常の git commit は使わない！
    // 過去の特定地点（headHash）を明示的に親に指定してコミットオブジェクトを手動構築
    const treeHash = execSync('git write-tree', { cwd: shadowRepoPath }).toString().trim();
    let commitHash = '';
    
    if (!headHash) {
        commitHash = execSync(`git commit-tree ${treeHash} -m "${commitMessage}"`, { cwd: shadowRepoPath }).toString().trim();
    } else {
        // ここで過去の任意のコミットを親（-p）に結びつけることで、Ctrl+Zで戻った後の分岐を可能にする
        commitHash = execSync(`git commit-tree ${treeHash} -p ${headHash} -m "${commitMessage}"`, { cwd: shadowRepoPath }).toString().trim();
    }

    // HEADポインタをこの新しいコミットに移動
    execSync(`git update-ref HEAD ${commitHash}`, { cwd: shadowRepoPath });

    // 直列前進なら既存タグを移動、過去からの分岐なら新しい連番タグ（mb-2など）を生成
    if (isForwarding) {
        execSync(`git tag -f ${currentMicroBranchTag} ${commitHash}`, { cwd: shadowRepoPath });
    } else {
        const nextTag = getNextTagCode(shadowRepoPath);
        execSync(`git tag ${nextTag} ${commitHash}`, { cwd: shadowRepoPath });
        currentMicroBranchTag = nextTag;
    }
}
```

コメントの「Ctrl+Zで戻った後」は当時のコードのままです。実際に枝が分かれるのは、グラフで過去の保存点を復元してから保存したときです。

まっすぐ先へ進む保存では、いまの枝のタグ（`mb-1` など）を新しいコミットへ動かします。過去の時点から保存したときは、新しい連番のタグ（`mb-2` など）を付けて、別の枝として残します。

---

## 枝分かれを SVG のグラフで見せる

2 段目の枝分かれは、グラフから過去の保存点に戻ることが前提です。また、履歴が自動で枝分かれするようになると、今度は、自分がいまどの枝にいるのかが CLI の文字列だけでは分からなくなります。残した試行錯誤に戻れなければ、残した意味がありません。そこで、VS Code の Webview を使い、親子関係を解析して線で結ぶ SVG のグラフビューアを実装しました。

Webview 側では、拡張機能の本体から送られてきた `parents`（親コミットのハッシュの配列）を元に、子ノードから親ノードへ向かって SVG の `<line>` 要素を引いています。

```javascript
// 各コミットの親子関係をループで回してSVGの線を引く
commits.forEach((c) => {
    const childPos = nodeMap.get(c.hash);
    c.parents.forEach(pHash => {
        const parentPos = nodeMap.get(pHash);
        if (parentPos) {
            const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
            line.setAttribute("x1", childPos.x);
            line.setAttribute("y1", childPos.y);
            line.setAttribute("x2", parentPos.x);
            line.setAttribute("y2", parentPos.y);
            line.setAttribute("class", "line"); // CSSで太さや色を調整
            svg.appendChild(line);
        }
    });
});
```

---

## 動かしてみる

保存した試行錯誤まで戻り、そこから別の書き方を試す流れを順に追います。

1. アイデア A を書きながらファイルを何回か保存すると、Webview 上にノードが縦に並び、線でつながります。この時点で、A は保存点として残っています。
2. グラフ上の「丸（ノード）」をクリックすると、フロントからバックエンドへメッセージが飛び、その時点のコードがエディタに復元されます。
3. 過去に戻った状態でアイデア B を書いて保存すると、古いノードから新しい線が枝分かれして伸びます。A の枝はそのまま残ります。

「別の書き方も試したいが、今のコードが消えるのは困る」という状況でも、戻る前の状態（A）も、戻ってから試した状態（B）も、保存点として残ります。

---

## まとめ

上書きでしかなかった「保存」を自動コミットにしたことで、Ctrl+Z で消すことになるコードも保存した時点で残るようになりました。さらに `git commit-tree` で親を指定して保存を分岐点として扱うことで、過去に戻ってから試した別の書き方も、もとの枝とは別の枝として残せるようになりました（どちらも v2.0.0 時点の仕組みです）。

今後は、分岐した歴史同士の差分（diff）を VS Code 標準の差分ビューで確認できる機能や、このマイクロ履歴を別の端末と共有する仕組みを試したいと考えています。

拡張機能から `git commit-tree` を直接呼ぶ構成に興味がある方の参考になれば幸いです。

- リポジトリ: [usudonsdev/microgit](https://github.com/usudonsdev/microgit)
- VS Code 拡張: [MicroGit](https://marketplace.visualstudio.com/items?itemName=usudonsdev.microgit)
