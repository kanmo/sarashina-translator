# Sarashina ページ翻訳

Sarashina API を使って、閲覧中のページを英語から日本語へ、または日本語から英語へ翻訳する Chrome 拡張です。訳文はページ内に表示され、「原文に戻す」で元の文章に戻せます。利用には Sarashina API キーが必要です。

[Chrome ウェブストアからインストール](https://chromewebstore.google.com/detail/sarashina-%E3%83%9A%E3%83%BC%E3%82%B8%E7%BF%BB%E8%A8%B3/kpicaaaldinbladckfieddlefpappelp)

| 日本語 | English |
| --- | --- |
| ![更級日記「門出」の日本語本文](docs/images/sarashina-diary-ja.jpg) | ![更級日記「門出」の英訳](docs/images/sarashina-diary-en.jpg) |

## サポート

Safari 版「更級ページ翻訳」と Chrome 版「Sarashina ページ翻訳」の不具合報告・ご質問・ご要望は [GitHub Issues](https://github.com/kanmo/sarashina-translator/issues) で受け付けています。

不具合の報告には、ブラウザ名とバージョン、再現手順、エラーメッセージを添えてください。投稿は公開されるため、API キーや非公開のページ本文は伏せてください。

## ローカルで試す

TypeScript のソースは `src/`、Chrome API の型定義は `types/` にあります。

1. プロジェクトのルートで `npm ci` を実行し、`npm run build` でビルドします。
2. `chrome://extensions` のデベロッパーモードを有効にし、生成された `dist/` を「パッケージ化されていない拡張機能」として読み込みます。
3. 英文または日本語のページで拡張アイコンを押し、翻訳方向を選んで「翻訳する」を押します。初回は設定画面で API キーを保存し、ページに戻って再度「翻訳する」を押します。「原文に戻す」で停止・復元します。

翻訳を開始すると、読み込み済みのページ本文を文書順にまとめ、スクロール位置に関係なく送信します。翻訳開始ごとに初回は最大1,000文字、2回目以降は最大2,000文字（区切りを含む）、全タブ合計で最大4並列、直近60秒に最大60件です。取得中は右下に通信件数を表示し、取得できた部分から次の描画で反映します。画面外の文章もその時点で書き換えます。[Sarashinaのレート制限](https://docs.sarashina.ai/rate-limits)

ライブデモやカウンターが自動更新されたときは、取得済みの訳文だけを再利用します。新しい文章はスクロール時に表示中の範囲を翻訳するか、「翻訳する」をもう一度押してページ全体を翻訳できます。

HTTP 429 の場合はページ右下に残り秒数を表示し、待機後に自動再開します。

変更後は `npm run build` を実行し、拡張と対象ページを再読み込みしてください。型チェックのみ実行するには `npm run typecheck` を使います。

## DevTools で翻訳を調べる

- **API通信**　`chrome://extensions` で「Sarashina ページ翻訳」の「Service Worker」をクリックします。翻訳に使う拡張（開発版またはストア版）の Service Worker で Network を開きます。種類を All、Filter を空欄にして、左上の記録ボタンが赤い状態で対象ページの翻訳を開始します。一覧に `translate` が出たら、Filter に `domain:api.sarashina.ai method:POST` を入力します。記録中はスクロール後の通信も追記されます。Waterfall の棒が重なると並列通信です。ページ右下には全タブ合計の通信中・送信待ち件数と、拡張側の送信枠を待つ残り秒数が表示されます。件数は約1秒ごとに更新します。429 の待ち時間は Headers → Response Headers → `Retry-After` で確認できます。Headers や Payload を共有する場合は API キーと翻訳本文を伏せてください。
- **画面更新**　翻訳対象のタブで DevTools を開き、翻訳開始後に Sources → Content scripts でこの拡張の `page.js` を選びます。`apply` 内の `node.data = translation` にブレークポイントを置くと、どのテキストが置き換わるか確認できます。
- **ポップアップ**　拡張アイコンを押し、ポップアップ内を右クリックして「検証」を選びます。Sources の `popup.js` でボタン操作を追えます。

Service Worker の DevTools を開いている間はワーカーが稼働し続けます。停止・再起動を含む動作確認では閉じてください。[Chrome 公式デバッグガイド](https://developer.chrome.com/docs/extensions/get-started/tutorial/debug)
