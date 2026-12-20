---
title: "ラズパイとゲーミングノートで、自宅 k8s を実アプリで学ぶ"
emoji: "🏠"
type: "tech"
topics: ["kubernetes", "k3s", "ollama", "raspberrypi", "tailscale"]
published: false
---

Kubernetes（以下 k8s）を勉強しようとして、チュートリアルのサンプルを動かしてみた。動くには動く。ただ、Namespace をどう切るのか、Job をどこで使うのかが、いまひとつ腹に落ちない。

そこで、自分で使うアプリを 2 つ作り、それを自宅のマシンに載せながら k8s を練習することにした。使っているのは、Raspberry Pi、GPU 付きの Windows ゲーミングノート、普段の開発用デスクトップの 3 台である。

題材にしたアプリはこの 2 つ。

- **job-hunting**：就活で書いた経験のメモを、ローカルの AI（Ollama で動かす LLM）に検索させて引き出すツール
- **video-analysis**：ゲーム（Valorant など）のプレイ動画をラウンドごとに切り分け、AI に振り返りメモを書かせるツール

どちらも個人データを扱うので、クラウドの AI には送らない。

この記事の主張は 1 つである。**実アプリの制約（常時動かしたいものと重い処理、対話とバッチ）を先に並べると、どのマシンに何を置き、どこでサービスを切るかが決まり、その切れ目が Namespace や Job を使う理由になる。** サンプルだけで学ぶより、Namespace / Quota / Job を使う理由を自分の言葉で説明しやすくなる。

:::message
**この記事で書くこと**
- 1 台に全部載せず、3 台のマシンと 2 つのサービスに処理を分けた理由
- 「まず Docker Compose、あとで k8s」をやめて、最初から k3s（軽量版の k8s）にした判断
- AI の推論エンジン（Ollama）を、あえてクラスタの外に置いた判断
- 公開リポジトリで学習しつつ、秘密情報をコミットしない線引き

自宅のマシンで k8s を学びたい人、ローカル LLM を使うアプリの置き場所に迷っている人向け。構築手順の細部は扱わない。
:::

ここで言う「分散構成」は、クラウドの大規模分散ではなく、自宅の複数マシンと複数サービスに処理を分けた構成のことである。マシン同士は Tailscale（自分の端末だけをつなぐ VPN）でつないでいる。

## 出発点：制約が先に分かれていた

分散構成にしたのは、アプリと開発の制約が、最初から別々の置き場所を求めていたからである。

最初のイメージは、だいたい次のどちらかに寄りがちだった。

- 1 台のノートに Web・API・DB・推論を全部載せる
- Docker Compose でコンテナを並べて、あとで必要なら k8s へ移す

どちらも「動かす」までは早い。ただ、学習目的と実運用の制約を並べると、単一筐体・単一プロセス寄りのままでは足りないことが見えてきた。

### 4 つの制約

| 制約 | 向いている置き場 |
|------|------------------|
| Web は常時ほしい | 電気代の安い Pi |
| LLM・動画解析は重い | GPU 付き Windows ノート（必要なときだけ起こす） |
| 実装と試行錯誤は毎日やる | デスクトップ（本番ノートを常時開発に使わない） |
| 就活は対話、動画はバッチ | 同じマシンでもライフサイクルが違う |

「全部ノート」にすると、常時配信と重い Job が競合する。Compose 一本だと、Namespace や Job で隔離・解放する練習にならない。そこで **物理ノードの分担** と **論理サービスの分割** を先に決めた。

### もう 1 つの前提：個人データはクラウドに出さない

就活ログやプレイ動画はクラウドに投げたくない。学習題材としても、外部 API に依存すると「クラスタの話」と「課金・キー管理の話」が混ざる。

そのため次を固定した。

- 推論は自宅の Ollama（既定モデル `qwen3.5:9b`）
- クラウド LLM API は使わない
- Ollama・Postgres・API をインターネットへ直接公開しない（Tailscale 等の私有網）

### 分散の二層

この制約から、構成は次の二層で分かれている。以降の 2 節で、それぞれを具体的に書く。

1. **ノード分散（マシン単位）**  
   Pi（静的 Web / Tailscale / WOL＝ネットワーク越しに他のマシンを起動する仕組み）・Windows（k3s + Ollama）・デスクトップ（デモ開発）。ブラウザは Tailscale 経由で各所に届く。
2. **サービス分散（プロセス／Namespace 単位）**  
   job-hunting と video-analysis を別 API・別 DB にする。動画側はさらにゲーム別 pipeline と Job に分ける。推論（Ollama）はクラスタの外のホストに置く。

```mermaid
flowchart TB
  subgraph nodes["ノード分散"]
    Desk["デスクトップ<br/>デモ / push"]
    Pi["Raspberry Pi<br/>静的 Web / Tailscale / WOL"]
    Win["Windows ノート<br/>k3s + ホスト Ollama"]
  end

  subgraph services["サービス分散（主に Windows 上）"]
    JH["job-hunting<br/>API + Postgres"]
    VA["video-analysis<br/>ingest + Job + Postgres"]
    OL["Ollama<br/>クラスタ外"]
  end

  Desk -.->|Git| Win
  Pi -->|API 呼び出し| JH
  Pi -->|API 呼び出し| VA
  JH --> OL
  VA --> OL
```

k8s クラスタ自体は主に Windows 上の単一ノード（デモはデスクトップの k3d）である。マルチマスターのクラウドクラスタではない。それでも、リクエスト経路は「ブラウザ → Pi の Web → Windows の API →（必要なら）ホスト Ollama / Job」と複数の失敗点をまたぐ。分散構成としての運用課題（どのマシンの話か、どこが DOWN か）は最初から題材に含める、という選択である。

## マシンで分ける：常時面と計算面

ノード分散の中心は、常に開いていてほしい「常時面」と、必要なときだけ動けばよい「計算面」を別のマシンにすることである。

ノートに Web まで載せると、常時配信と LLM・動画 Job が同じ筐体で競合する。電気代と WOL とも相性が悪い。具体的には、ノートは電気代のために使わないときは寝かせておき、必要なときだけ WOL で起こしたい。ところが Web もノートに置くと、寝ている間はサイトごと開けなくなる。起きていても、動画の解析 Job が GPU とメモリを使い切っている間は、就活メモを引きたいだけのページまで重くなる。

```mermaid
flowchart TB
  subgraph always["常時面"]
    Pi2["Raspberry Pi<br/>静的 Web / Tailscale / WOL"]
  end
  subgraph heavy["計算面（必要時）"]
    Win2["Windows<br/>k3s API / DB / Job"]
    Ol2["ホスト Ollama"]
  end
  Pi2 -->|API| Win2
  Win2 --> Ol2
  Pi2 -.->|Magic Packet| Win2
```

- **Pi**: 薄いフロントを常時配信する（クラスタの外）
- **Windows**: k3s 上の API / DB / Job とホスト Ollama
- Pi に DB・LLM・動画 Job は載せない

学習上も、「常時面」と「計算面」を分けると、クラスタに何を載せるべきかがはっきりする。API 停止中のフロント挙動は実装時に詰める前提で、まず配置を固定した。

### 全体の置き方

3 台の分担をまとめると、次のようになる。

```mermaid
flowchart TB
  Browser["ブラウザ"]

  subgraph ts["Tailscale（私有網）"]
    Pi["Raspberry Pi<br/>静的 Web"]
    subgraph win["Windows ノート"]
      subgraph k3s["k3s"]
        JH["Namespace: job-hunting<br/>API + Postgres"]
        VA["Namespace: video-analysis<br/>ingest + Jobs + Postgres"]
      end
      Ollama["ホスト Ollama :11434"]
    end
  end

  Browser -->|ページ取得| Pi
  Browser -->|就活 API| JH
  Browser -->|動画 API / アップロード| VA
  Pi -.->|フロントは静的のみ<br/>動画は中継しない| Browser
  JH -->|推論| Ollama
  VA -->|推論| Ollama
```

| マシン | 担当 | 載せないもの |
|--------|------|--------------|
| デスクトップ | 実装・デモ（k3d 等）・GitHub Push | 本番の個人データ |
| ゲーミングノート | 本番の k3s（API / DB / Job）と Ollama | Web の常時配信 |
| Raspberry Pi | 静的フロント、Tailscale、WOL | DB、LLM、動画処理 |

学習フローは **デスクトップでデモ → push → ノートで pull して本番相当**。クラスタ操作とアプリ変更を同じリズムで回すためである。

```mermaid
flowchart LR
  D["デスクトップ<br/>実装・デモ"] -->|git push| GH["GitHub"]
  GH -->|git pull| N["ノート<br/>本番相当 k3s"]
  D -->|静的ビルドを配置| P["Pi<br/>本番 Web"]
```

### 動画のアップロードは Pi を通さない

常時面の Pi は軽く保ちたいので、重いデータの通り道にもしない。Pi を multipart の中継にすると、長尺でタイムアウトや帯域、Pi のディスクを圧迫する。クラスタ学習の本題でもない。

- クライアント →（Tailscale）→ Windows の ingest API へ直送
- Pi は静的 Web のみ。動画バイナリのプロキシはしない
- 超巨大や回線が厳しいときだけ、解析ノードの inbox 手置きを例外にする

`.dem` 直接解析は可否未確認のため、いまは動画（mp4 等）を正とする。大容量転送で Tailscale がボトルネックになる可能性は別判断として残す。

## サービスで分ける：対話とバッチ

サービス分散の中心は、性質の違う 2 つのワークロードを、同じクラスタに同居させつつ境界で分けることである。

1. **job-hunting**  
   対話寄り。API + PostgreSQL。常時使える前提の薄いサービス。
2. **video-analysis**  
   バッチ寄り。取り込み → ゲーム別の分割 → 単位ごとの Job。終わるときにリソースを解放したい。

```mermaid
flowchart LR
  subgraph interactive["対話寄り"]
    JH2["job-hunting"]
  end
  subgraph batch["バッチ寄り"]
    VA2["video-analysis"]
  end
  JH2 -.->|同居するが境界は分ける| VA2
```

この差があるので、Compose 一本より **Namespace / Quota / Job** を使う理由が自分の言葉で説明しやすい。

### 2 つの題材を独立サービスにする

ノードを分けただけでは、アプリが巨大な一塊のままだと障害範囲もデプロイ単位も一緒である。動画の成果を就活 DB に自動で流し込むと、Namespace・スキーマ・障害範囲が一度に結合する。学習題材としては分離した方がよい。

```mermaid
flowchart TB
  Web["Pi 上の Web"]

  subgraph ns1["Namespace: job-hunting"]
    JAPI["API"]
    JDB["Postgres"]
    JAPI --> JDB
  end

  subgraph ns2["Namespace: video-analysis"]
    VAPI["ingest API"]
    VDB["Postgres"]
    VJobs["segmenter / analyzer Jobs"]
    VAPI --> VDB
    VJobs --> VDB
  end

  Web -->|別 URL| JAPI
  Web -->|別 URL| VAPI
  JAPI snk@{ shape: text, label: "自動連携しない" }
  VAPI snk
```

| ドメイン | 内容 |
|----------|------|
| job-hunting | 就活経験・タグ・RAG のみ。専用 Postgres |
| video-analysis | ingest・分割・analyzer・試合/ラウンド DB・Tip。専用 Postgres |

フロントは両 API を別 URL で呼ぶ。将来つなぐなら、ユーザー明示のエクスポートだけにする。自動連携はしない。

ここで練習したいのは、**サービス境界と Namespace の対応**である。

### 動画はゲーム別 pipeline にし、Job の単位を分ける

バッチ側の video-analysis は、さらに Job の単位で分ける。共通化できるのは受付・保存・結果の薄い層くらいで、分割の仕方はタイトルで違う。

| ゲーム | 分割の考え方（方針） |
|--------|----------------------|
| Valorant | ラウンド間ロゴ検出などを優先し、ラウンド単位クリップへ |
| TFT（後続） | 時間基準のセグメント |

流れ:

1. ingest（共通）で受付・保存・`game` 解決
2. segmenter（ゲーム別）でカット点とクリップ作成
3. analyzer **Job** で単位ごとにメモ生成（ホスト Ollama）
4. sink で video-analysis 専用 DB に保存

ワーカーをひとつの巨大サービスに溶かさない。Job 定義と並列度をタイトルごとに変えられるようにするためである。

### Job の成果物を先に決める

Job を回すなら、「Job が終わった」で終わらせず、意味のある成果物を決めておく。そうしないと Job を回す動機が薄い。欲しいのは次である。

- 試合単位の詳細な振り返り
- 注目ラウンド（ハイライト）
- ラウンド単位の短いメモ
- 横断の傾向要約と短い上達 Tip

Tip 用コンテキストは最大 3〜5 件程度に絞る。試合詳細の全文を毎回プロンプトに載せない。就活 RAG も同じ考え方である。

## だから、最初から k3s にした

分散にしたあとで必要になるのが、サービス境界・リソース上限・バッチのライフサイクルである。単体スクリプトの集合のままだと、その練習場所がない。ここまでの 2 つの分け方（マシンとサービス）を前提にすると、オーケストレーションも最初からその前提にした方がよい。「まず Compose、あとで k8s」も考えたが、学習目的なら触りたい抽象を先に使う方が総コストが明確だと思い、案は捨てた。

理由は次のとおり。

- 対話系とバッチ系を同居させるので、**Namespace と ResourceQuota** で上限を分けたい
- 動画は常時コンテナより **Job** の方が、終了時にリソースを解放しやすい
- ゲームごとに pipeline が違う。最初から分割を前提にした方がよい（巨大ワーカーを作ってからばらすのは、練習としても遠回りになる）
- Swarm は単機＋バッチ Job にはあまり旨味がないので使わない

デモはデスクトップの k3d、本番相当は Windows 上の k3s。Compose は局所的な補助に限る。

## クラスタに載せないもの：Ollama

一方で、推論エンジンの Ollama はクラスタの外に置いた。「全部を Pod に入れる」のが学習として綺麗に見えるが、GPU 透過まで含めると切り分けが重い。ここは意図的にクラスタの外に出した。

```mermaid
flowchart LR
  subgraph k3sbox["k3s"]
    API["API Pod"]
    Job["analyzer Job"]
  end
  Host["Windows ホスト<br/>Ollama :11434"]
  API -->|HTTP| Host
  Job -->|HTTP| Host
```

- WSL2／コンテナ経由の GPU は環境依存が強い
- Ollama を共有の推論 API として外に置くと、マニフェストが単純になる
- デモ機からノートへ移すときも、ホスト側設定の差し替えで済みやすい

Pod からはネットワークで呼ぶ。到達ホスト名は環境ごとに違う（k3d デモでは `host.docker.internal` など）。リポジトリには実 IP を書かない。

重い推論はホスト Ollama にあり、k3s の Quota の外側で動く。k8s で練習するのはあくまで API / DB / Job の側で、隔離・並列度・Job のライフサイクルである。

「クラスタに載せない判断」も、k8s 学習の一部だと思っている。

## 公開リポジトリで学ぶための線引き

この節は本筋（構成の分け方）から外れる補足である。

学習用でも、リポジトリは公開にする。その代わり、自宅の構成を特定できる値、認証情報、個人データはコミットしない。

コミットしないもの:

- 実 IP（LAN / Tailscale）、MAC、ホスト名の実体
- パスワード、kubeconfig、Tailscale auth key、SSH 秘密鍵
- 経験ログの生データや実プレイ動画

公開してよいのは、アーキテクチャ説明、プレースホルダ付きの設定例、ダミーのスモーク用データ、マニフェスト骨格、`*.example` 類である。

実値は gitignored な private 領域や、クラスタへ直接入れる Secret に置く。API は Tailscale 内＋認証前提（本番前に必須化する方針）。

## 学習として先に揃えるもの

ここまでの分け方を、手で再現できる形にするのが次の段階である。機能より先に、管理プレーンを揃える方針にしている。

1. デスクトップでデモクラスタ（k3d 等）
2. Namespace / Quota / LimitRange
3. Secret の生成手順（実値はローカル）
4. job-hunting / video-analysis の適用スクリプト
5. ノートへの移植、Pi への静的 Web 配置
6. Valorant pipeline → その後 TFT など

マニフェストとスクリプトで「どのマシンで何を適用するか」を再現できるようにするのが、ここでの k8s 練習の本体である。

## まとめ：捨てたものと残したもの

| 残した | 捨てた／後回し |
|--------|----------------|
| 自宅規模の分散構成（ノード＋サービス） | 1 台・1 塊への寄せ集め |
| 実アプリを題材にした k8s 学習 | サンプルだけのチュートリアル完結 |
| 最初から k3s / Job / Namespace | Compose 本番、Swarm |
| Pi Web + Windows 計算 | Windows への Web 常時配信 |
| ホスト Ollama | GPU 透過込みの Ollama Pod |
| 題材サービスの分離 | 自動 sink による DB 共有 |
| ゲーム別 pipeline | 単一巨大ワーカー |
| クライアント直アップロード | Pi 経由の長尺中継 |
| 公開リポ + private 実値 | 実 IP・生データのコミット |

分散にしたのは、流行りだからではなく、常時面と計算面・対話とバッチの制約が最初から分かれていたからである。そのうえで k8s を選ぶと、その切れ目がそのまま Namespace と Job の練習場所になる。同じように自宅クラスタを組む人は、先に「どのマシンに何を置き、どこでサービスを切るか」を決めるとよいかもしれない。
