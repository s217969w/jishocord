# jishocord

## サーバー管理者の方々へ
セキュリティ上の観点より、サーバー設定→連携サービス→じしょこーど 内のコマンドメニューから、`/approve` と `/edit` にはロールの制限を掛けるようお願いします。

## 用語の説明レベル

サーバー管理者は `/server-level level:2` のように既定の説明レベルを設定できます。初期値とDMでの既定値は1です。`/ask word:BFS level:0` と指定すると、その回答だけ初学者向けになります。選べるレベルは0〜3です。

AIは新しい用語の小分野、単語自体のレベル、レベル0〜3の説明を一度に生成します。`/edit` の `field` と `word-level` で分類を、`detail-level` と `detail` で各説明を修正できます。説明の編集レベルを省略すると1が対象になります。

更新時はBotの起動前に `supabase/migrations/20261213000000_dictionary_levels.sql` を適用してください。既存の説明はレベル1として利用でき、他のレベルの説明は順次追加できます。

## フェーズ3のWeb UI

`/add` は投稿者用、`/manage` は「サーバー管理」権限を持つ利用者用です。Discordの返信に表示されるリンクは発行から15分間有効です。発行を受けた本人がDiscordでログインするとブラウザーにセッションが作成されます。管理画面で「終了」を押すとセッションを失効させます。

### 起動

1. Supabaseに `supabase/migrations` の未適用SQLをファイル名順に適用します。Web UIには `20261213010000_web_dictionary.sql` まで必要です。
2. BotとWebプロセスの両方に `WEB_ORIGIN` を設定します。公開環境の例は `https://dictionary.example.jp`、ローカル開発の例は `http://localhost:3000` です。Discord Developer Portal の OAuth2 Redirects に、同じオリジンの `/callback` を登録します。
3. Webプロセスに `DISCORD_CLIENT_ID`、`DISCORD_CLIENT_SECRET`、`DISCORD_TOKEN`、`SUPABASE_URL`、`SUPABASE_SECRET_KEY` を設定します。パブリック投稿の審査には `GEMINI_API_KEY` も必要です。
4. プロジェクトのルートで `npm ci` と `npm run build` を実行します。`npm start` でBotを、別プロセスで `npm run start:web` を起動します。Webは既定で `127.0.0.1:3000` を使用します。`WEB_HOST` と `WEB_PORT` で変更できます。
5. 公開環境ではHTTPSのリバースプロキシからWebに転送します。ログイン開始からコールバックまでは同じWebプロセスにルーティングしてください。アクセスログでは `/open/` のトークン部分と `/callback` のクエリを伏せます。

### 辞書ごとの審査

- ローカル投稿は承認待ちになります。通知は投稿と同時にキューに保存し、Webプロセスが1分ごとにサーバー所有者へのDM配信を試みます。DMを受け取れない場合も `/manage` の状態フィルターで確認できます。
- パブリック投稿は `guild_settings.public_submission_enabled` が有効なサーバーで受け付けます。AIの確認結果と根拠を保存し、通過した投稿は運営確認待ちになります。パブリック辞書の管理には `public_approval_enabled` が必要です。
- 編集の保存後は再審査に進みます。管理者は変更前後と4段階の説明を確認できます。新規登録の4件はすべて必須です。既存語の未登録の説明は空欄で表示します。
- 削除後は検索から外れます。`/manage` の「削除済み」から復元でき、操作は監査履歴に残ります。

`npm test` で入力検証・権限・リクエスト検証・表示のテストを実行できます。マイグレーション済みの検証用PostgreSQLでは `psql -v ON_ERROR_STOP=1 -f tests/web-flow.sql` で投稿・審査・復元のトランザクションも検証できます。
