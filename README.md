# Sarashina ページ翻訳

TypeScript のソースは `src/`、Chrome API の型定義は `types/` にあります。

1. プロジェクトのルートで `npm ci` を実行し、`npm run build` でビルドします。
2. `chrome://extensions` のデベロッパーモードを有効にし、生成された `dist/` を「パッケージ化されていない拡張機能」として読み込みます。
3. 英文または日本語のページで拡張アイコンを押し、翻訳方向を選んで「翻訳する」を押します。初回は設定画面で API キーを保存し、ページに戻って再度「翻訳する」を押します。「原文に戻す」で停止・復元します。

翻訳リクエストは全タブ合計で直近60秒に最大30件です。同時通信は最大4件で、先読みはそのうち1件までです。最後の2回分は表示中の本文用に確保します。見出しや段落は応答が届いた順に表示し、近接する短いラベルはまとめて送ります。[Sarashinaのレート制限](https://docs.sarashina.ai/rate-limits)

利用制限（HTTP 429）で翻訳が止まると、ページ右下に通知が出ます。通知に残り秒数が表示され、待機時間が過ぎると表示中の本文から自動再開します。先読みだけが拡張側の送信枠を待っている場合、その部分にスクロールすると本文用の枠を使えます。

変更後は `npm run build` を実行し、拡張と対象ページを再読み込みしてください。型チェックのみ実行するには `npm run typecheck` を使います。

## DevTools で翻訳を調べる

- **API通信**　`chrome://extensions` で「Sarashina ページ翻訳」の「Service Worker」をクリックします。翻訳に使う拡張（開発版またはストア版）の Service Worker で Network を開きます。種類を All、Filter を空欄にして、左上の記録ボタンが赤い状態で対象ページの翻訳を開始します。一覧に `translate` が出たら、Filter に `domain:api.sarashina.ai method:POST` を入力します。記録中はスクロール後の通信も追記されます。Waterfall の棒が重なると並列通信です。ページ右下には全タブ合計の通信中・送信待ち件数と、拡張側の送信枠を待つ残り秒数が表示されます。件数は約1秒ごとに更新します。429 の待ち時間は Headers → Response Headers → `Retry-After` で確認できます。Headers や Payload を共有する場合は API キーと翻訳本文を伏せてください。
- **画面更新**　翻訳対象のタブで DevTools を開き、翻訳開始後に Sources → Content scripts でこの拡張の `page.js` を選びます。`apply` 内の `node.data = translation` にブレークポイントを置くと、どのテキストが置き換わるか確認できます。
- **ポップアップ**　拡張アイコンを押し、ポップアップ内を右クリックして「検証」を選びます。Sources の `popup.js` でボタン操作を追えます。

Service Worker の DevTools を開いている間はワーカーが稼働し続けます。停止・再起動を含む動作確認では閉じてください。[Chrome 公式デバッグガイド](https://developer.chrome.com/docs/extensions/get-started/tutorial/debug)
