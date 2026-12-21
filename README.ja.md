<div align="center">
  <img src="gchat-stickers/icons/icon-128.png" width="112" alt="スタンプヒーローのアイコン">
  <h1>スタンプヒーロー · ImageHero</h1>
  <p><a href="README.md">繁體中文</a> · <a href="README.en.md">English</a> · <strong>日本語</strong></p>
  <p>Google Chatでの毎日の会話に、もう少し表情を。<br>お気に入りのスタンプを整理して、使いたいときにすぐ見つけられます。</p>
  <p><strong>Chrome 123+ · Manifest V3 · 繁體中文 / English / 日本語</strong></p>
  <p><a href="https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb?utm_source=item-share-cb"><strong>✨ Chrome ウェブストアからスタンプヒーローを入手</strong></a></p>
  <img src="docs/images/sticker-hero.jpg" width="720" alt="スタンプヒーローの機能紹介（繁体字中国語）">
</div>

## スタンプヒーローについて

スタンプヒーローは、Google Chatのウェブ版に向けたChrome拡張機能です。仕事で「了解です！」と伝えたいときも、日常の会話で面白いGIFを送りたいときも、端末内のスタンプライブラリからぴったりの画像をすぐに見つけて、メッセージ入力欄に挿入できます。

既存の画像フォルダーを使ったり、お気に入りのスタンプをピン留めしたり、利用許諾のあるTelegramスタンプパックをGoogle Chatで活用したりできます。

## 主な機能

| 機能 | 説明 |
| --- | --- |
| 📂 スタンプの整理 | ローカルフォルダーごとに自動分類。複数のフォルダーに対応。 |
| 🔍 クイック検索 | チャット入力欄に `;キーワード` を入力して、ファイル名や分類から検索。 |
| 📌 お気に入り・履歴 | よく使うスタンプをピン留めし、最近使用したスタンプをすぐに表示。 |
| 🖼️ 画像とアニメーション | 一般的な画像形式とGIFアニメーションに対応し、送信サイズを調整可能。 |
| 📥 かんたん取り込み | 画像のドラッグ＆ドロップや、Telegram公式APIからのスタンプパック取り込みに対応。 |
| 🎨 カスタマイズ | フローティングボタンのアイコンやサイズ、ライト・ダークテーマを選択可能。 |
| 🏆 ヒーロークエスト | デイリークエストをクリアして経験値を獲得し、レベルアップや実績バッジの解除を楽しめる。 |

![スタンプパネルの操作イメージ](docs/images/sticker-panel.png)

<sub>テスト用チャットとサンプル画像を使った操作イメージです。画面は繁体字中国語で表示されています。</sub>

## はじめに

### 拡張機能のインストール

[Chrome ウェブストア](https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb?utm_source=item-share-cb)で「Chrome に追加」を選択すれば、すぐに始められます。いつものチャットをもっと楽しくしてみませんか？

### ソースコードからインストール（開発・テスト用）

1. Chrome 123以上を使用してください。
2. [ImageHeroリポジトリ](https://github.com/ghostwolf90/ImageHero)の「Code → Download ZIP」からダウンロードし、解凍します。
3. Chromeで `chrome://extensions` を開き、「デベロッパー モード」を有効にします。
4. 「パッケージ化されていない拡張機能を読み込む」を選択し、解凍したプロジェクト内の `gchat-stickers` フォルダーを指定します。
5. [Google Chat](https://chat.google.com/)を開き、利用規約を読んで同意すると使用できます。チャットページをすでに開いている場合は再読み込みしてください。

### 自分のスタンプを使う

1. 好きな画像のうち、利用する権利のあるものを専用フォルダーに用意します。
2. スタンプパネルを開き、「＋取り込み → フォルダーを追加」を選択してアクセスを許可します。
3. チャット入力欄をクリックし、スタンプを選択して挿入します。内容を確認してEnterキーで送信します。

チャット入力欄に `;ありがとう` と入力してみましょう。該当するスタンプを検索できます。矢印キーで選択し、EnterまたはTabキーで挿入、Escキーで検索を閉じられます。

### Telegramスタンプパックを取り込む（任意）

Telegram公式の [@BotFather](https://t.me/BotFather) で専用のBotを作成し、Botトークンを取得します。スタンプパネルから「＋取り込み → Telegram スタンプパック」を選択し、トークンとパックのリンク、保存先フォルダーを指定します。利用許諾を確認したうえで取り込んでください。

静止画スタンプはPNGに、対応するTGS・WebMのアニメーションスタンプはGIFに変換されるため、Google Chatでも利用できます。同じ保存先フォルダーをスタンプパネルに追加し、再読み込みすると取り込んだ画像を利用できます。

その他の設定、ショートカット、詳しい取り込み手順は[ユーザーガイド（繁体字中国語）](gchat-stickers/README.md)をご覧ください。

## プライバシーと動作環境

- スタンプの管理、画像変換、サイズ変更は端末内で処理され、設定やヒーロークエストの進捗はChromeプロファイルに保存されます。
- Telegram公式APIへの接続はユーザーが取り込みを開始したときのみ行います。Botトークンは初期設定では現在のChromeセッション内にのみ保存され、記憶・消去を選択できます。
- このバージョンには開発者が運営するデータ収集サーバー、アクセス解析、広告プログラムはありません。入力欄に挿入した画像はGoogle Chatで処理されます。
- 現在はGoogle Chatの独立したウェブ版に対応しています。Gmailに組み込まれたChatには未対応です。

詳しくは拡張機能に同梱されている[プライバシーポリシー](gchat-stickers/privacy.html)と[ユーザーガイド](gchat-stickers/README.md)をご覧ください。素材の制作者の利用条件や、所属組織のルールを尊重してご利用ください。

## 開発者向け

このプロジェクトはChrome Manifest V3、JavaScript、HTML、CSSを使用しています。画像処理は拡張機能に同梱された変換コンポーネントを使って端末内で行います。

| ディレクトリ | 内容 |
| --- | --- |
| [`gchat-stickers/`](gchat-stickers/) | Chrome拡張機能と多言語インターフェース |
| [`docs/images/`](docs/images/) | 公開用の機能紹介画像と操作イメージ |

開発・テストには `gchat-stickers` フォルダーを直接読み込めます。同梱しているサードパーティーコンポーネントのライセンスについては [Third-party notices](gchat-stickers/vendor/THIRD-PARTY-NOTICES.md) をご確認ください。

## ご意見・ご感想をお待ちしています

スタンプで仕事や日常の会話をもっと楽しくしたい方は、ぜひImageHeroをお試しください！不具合の報告、機能のご提案、楽しい活用方法など、[GitHub Issues](https://github.com/ghostwolf90/ImageHero/issues) でお聞かせいただけるとうれしいです。

この小さなツールが日々の楽しみにつながったら、プロジェクトに ⭐ を付けて応援していただけると励みになります。

---

スタンプヒーローは独立した非公式の拡張機能で、GoogleまたはTelegramとの提携・推奨関係はありません。
