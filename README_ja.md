<div align="center">

[English](README_en.md) | [中文](README.md) | **日本語**

<img src="docs/assets/brand/pagekin-icon-256.png" width="96" height="96" alt="Pagekin のロゴ：角がめくれた一枚の紙と、2 つの丸い目" />

# Pagekin

**作者が主導する、オープンソースの AI 長編小説執筆ソフト。書くのはあなた、Pagekin は手伝い役です。**

無料 · Windows / macOS · 作品は自分のパソコンに保存 · モデルは自分で選んで接続（DeepSeek、OpenAI、Gemini、または Ollama のローカルモデル）

<a href="https://github.com/EthanYoQ/Pagekin/releases/latest"><img src="https://img.shields.io/badge/%E7%84%A1%E6%96%99%E3%83%80%E3%82%A6%E3%83%B3%E3%83%AD%E3%83%BC%E3%83%89-Windows%20%7C%20macOS-2b4c8c?style=for-the-badge" alt="Windows 版と macOS 版のインストーラーを無料ダウンロード" /></a>
<a href="https://github.com/EthanYoQ/Pagekin"><img src="https://img.shields.io/github/stars/EthanYoQ/Pagekin?style=for-the-badge&logo=github&label=Star&color=e3a008" alt="GitHub で Pagekin に Star を付ける" /></a>

<sub>旧名は「AI 小说作家 / AI Novel Writer」。中国語名は「书童」で、昔の書生に付き添った少年の世話係を指します。</sub>

</div>

<p align="center">
  <img src="docs/assets/readme/pagekin-hero-en.webp" alt="Pagekin の画面（英語表示）：本棚、章の本文、登場人物のタイムライン、ブループリントの AI チェック、注釈による改稿、実行状況" width="100%" />
</p>

> [!TIP]
> **右上の ⭐ Star を押しておくと、あとで Pagekin をすぐに見つけられます。** Star が増えると、長編を書くほかの作者も GitHub で Pagekin を見つけやすくなります。新しいバージョンの通知を受け取るには、Watch → Custom → Releases を選んでください。

## Pagekin を選ぶ理由

**小説を書く人へ：**

- **どの工程も、決めるのはあなたです。** AI が草稿を書きます。改稿は段落ごとに元の文章と見比べて、どちらを残すかを選べます。AI があなたの文章を勝手に上書きすることはありません。
- **第 100 章を書くときも、第 3 章を覚えています。** 登場人物の状態は章ごとに管理され、伏線は回収の時期が来ると知らせてくれます。書き始める前に、章のブループリントで各章の内容を固められます。
- **インストールしたら、すぐ書き始められます。** インストーラーをダウンロードし、モデルを 1 つ追加して（クラウドの API キー、またはパソコン上の Ollama のアドレス）、作品を作るだけです。書きかけの原稿を取り込んで続きを書くこともできます。

**AI ツールを作る人へ：**

- **製品としての考え方：** 長編小説のための AI は、ワンクリックで作品を生成するものではなく、作者がすべての工程を主導するものであるべきです。
- **オープンソースの長編向け状態管理：** 章のブループリント、章ごとにさかのぼれる登場人物の状態と関係、回収予定の章を持つ伏線を備えています。長くなり続ける会話には頼らず、章ごとに必要なコンテキストを組み立てます。
- **ローカルファーストで、モデルは自由：** 作品はパソコン上の作品フォルダーと SQLite データベースに保存されます。OpenAI 互換、OpenAI Responses、Gemini、Anthropic の各プロトコルに対応し、Ollama を使えばすべてローカルで動かせます。ライセンスは GPL-3.0 です。

## 3 ステップで始める

1. [Releases](https://github.com/EthanYoQ/Pagekin/releases/latest) から、お使いの OS 用のインストーラーをダウンロードします（Windows では `winget install --id EthanYoQ.Pagekin --exact --source winget` でもインストールできます）。
2. 「設定」でモデルを 1 つ追加します。プロバイダー、モデル名、API キーを入力するか、パソコン上の Ollama のアドレスを入力します。
3. 作品を新規作成し、「作品設定 → 物語の構成 → ブループリント → 本文」の順に進めます。

<details>
<summary><b>インストーラーとシステムの警告</b></summary>

| システム | インストーラー |
| --- | --- |
| Windows x64 | `ai-novel-writer-setup-<バージョン>.exe` |
| macOS Apple Silicon（M1～M4 など） | `ai-novel-writer-mac-arm64-<バージョン>-installer.dmg` |
| macOS Intel | `ai-novel-writer-mac-x64-<バージョン>-installer.dmg` |

Windows 版のインストーラーはコード署名されていないため、発行元不明の警告が表示されることがあります。Mac 版のインストーラーは ad-hoc 署名のみで、Developer ID による署名も公証も受けていないため、Gatekeeper にブロックされることがあります。このプロジェクトの公式 GitHub Release から入手したものであることを確認してから、開くことを許可してください。手順は[ダウンロードとインストール（英語）](docs/guide/install.en.md)にあります。

</details>

まだモデルがない場合は、[2 章分のサンプル原稿で章分割を試す（英語）](https://www.orz.md/en/ai-novel-writer/#manuscript-import)か、[デモ動画（英語）](https://www.orz.md/en/ai-novel-writer/watch/grayglass/)をご覧ください。

## ドキュメント

詳しいガイドは、現在のところ英語版と中国語版だけです。次のリンクは英語版を開きます。

| 知りたいこと | リンク先 |
| --- | --- |
| 各機能の使い方（本棚、小説の分析と模倣、ブループリント、登場人物のタイムライン、伏線、レビューと改稿、注釈、ゴミ箱、ナレッジベース、執筆 Skill） | [機能ガイド](docs/guide/features.en.md) |
| 対応モデルと、Ollama のローカルモデルの接続方法 | [モデルとサービス](docs/guide/models.en.md) |
| インストール、アップグレード、署名に関する警告への対処 | [ダウンロードとインストール](docs/guide/install.en.md) |
| データの保存場所と送信先、オフラインでの利用 | [データ、プライバシー、よくある質問](docs/guide/faq.en.md) |
| 自分の原稿を使った練習（英語・中国語） | [小説作者のための練習室](docs/examples/fiction-workbench/README.md) |
| 動画チュートリアルと公式サイト | [Pagekin 公式サイト](https://www.orz.md/en/ai-novel-writer/) |

<details>
<summary><b>よくある質問</b></summary>

**Pagekin は無料ですか？** 無料です。GPL-3.0 のオープンソースソフトウェアです。クラウドモデルの利用料金は、プロバイダーに直接お支払いください。Ollama のローカルモデルなら費用はかかりません。

**日本語で使えますか？** 画面の表示言語には日本語を選べます。ただし、作品の執筆言語は中国語と英語だけで、日本語での執筆にはまだ対応していません。

**作品はアップロードされますか？** 作品は自分のパソコンに保存されます。モデルを使う操作では、次の内容があなたの設定したモデルサービスに送信されます。

- 執筆やレビューなどに使うモデル：関連する本文や設定。
- 検索モデル：検索語と、定稿や分析のために取り込んだ参考小説の段落。検索モデルを設定していなくても、デフォルトモデルが埋め込みに対応していれば、同じ内容がデフォルトモデルに送信されます。
- リランクモデル（設定した場合）：検索語と、検索で見つかった段落。

このほか、WebDAV を接続してバックアップを開始したときは、作品のアーカイブがその WebDAV にアップロードされます。送信先の一覧は[データの保存場所と送信先（英語）](docs/guide/faq.en.md#data-and-privacy)にあります。

オフラインで書くには、デフォルトモデル、「工程別モデル」、検索モデル、リランクモデルのうち、使うものをすべてパソコン上か LAN 内に置く必要があります。検索モデルもリランクモデルも設定せず、デフォルトモデルも埋め込みに対応していない場合、検索はローカルの全文検索になり、ネットワークは不要です。

中国語の画面では、最初に匿名の利用統計についての説明が表示されます。「知道了」（「了解」の意味）を押すか、自分で設定から有効にするまで、送信は始まりません。有効にすると、週に 1 回送信されるほか、新規ユーザーの場合は進み具合も数回送信されます。どちらにも作品の内容は含まれず、設定からいつでも無効にできます。詳しくは[利用統計の説明（英語）](docs/guide/faq.en.md#does-pagekin-collect-usage-data)をご覧ください。

**どのくらいの長さまで書けますか？前後で矛盾しませんか？** 総章数は自分で決められ、固定の上限はありません。AI には作品全体ではなく、その章に必要なブループリント、登場人物、世界観、それまでのあらすじ、直前の章の全文、扱うべき伏線を渡します。ナレッジベースに関連する段落があれば、それも加わります。登場人物の状態は、その章の時点のものを使います。登場人物のタイムラインができると、「AIチェック」で、保存済みでまだ定稿にしていない章のブループリントをタイムラインと照合できます。

**書きかけの小説を取り込んで、続きを書けますか？** 書けます。本棚の「小説の分析と模倣」で .txt、.md、.epub のいずれかを取り込み、用途に「自分の原稿」を選ぶと、次の章から続きを書けます。

**以前のバージョンから 1.5.6 にアップグレードするときの注意点は？** 先に大切な作品をバックアップしてください。1.2.x 以降をお使いの場合は、今のバージョンで作品を開き、「設定」の「プロジェクトのバックアップ」（Project backup）で「ローカルアーカイブをエクスポート」（Export local archive）を押します。1.5.6 で作品を開くと、作品のデータがアップグレードされます。その後、1.5.5 以前のバージョンでは、その作品を開くことも、1.5.6 でエクスポートしたアーカイブを復元することもできません。同じ作品を複数のパソコンで書いている場合は、すべてのパソコンを 1.5.6 にアップグレードしてください。1.1.0 以前の作品の扱いなど、詳しくは[アップグレードの説明（英語）](docs/guide/install.en.md#how-do-i-upgrade-to-15x)をご覧ください。

</details>

## コミュニティ

[GitHub Discussions](https://github.com/EthanYoQ/Pagekin/discussions) · [バグ報告と機能の提案](https://github.com/EthanYoQ/Pagekin/issues) · [リリースノート](https://github.com/EthanYoQ/Pagekin/releases)

開発に参加したい方は、先に[コントリビューションガイド（英語）](CONTRIBUTING_en.md)をお読みください。ソースからのビルド方法も載っています。

## Star の推移

Pagekin が役に立ったら、右上の ⭐ Star を押してください。このグラフに点が 1 つ増えます。

<a href="https://star-history.com/#EthanYoQ/Pagekin&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=EthanYoQ/Pagekin&type=Date&theme=dark" />
    <img alt="Pagekin の Star 数の推移" src="https://api.star-history.com/svg?repos=EthanYoQ/Pagekin&type=Date" />
  </picture>
</a>

## ライセンス

デスクトップアプリは [GPL-3.0](LICENSE) のオープンソースで、EthanYoQ がメンテナンスしています。DeepSeek Harness プラグイン（開発凍結中、MIT）については、[プラグインの README](plugins/dsh-ai-novel-writer/README.md) をご覧ください。
