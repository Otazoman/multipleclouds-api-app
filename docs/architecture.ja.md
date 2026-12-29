# アーキテクチャ

[English](architecture.md)

## 概要

```
                 クライアント
        ┌───────────┼───────────┐
        ▼           ▼           ▼
   AWS (ALB)   Google (LB)  Azure (App Gateway)
        │           │           │
   ECS: API    Cloud Run: API  Container Apps: API     CLOUD_ID = aws / google / azure
        │  読み取り │  読み取り │  読み取り
        ▼           ▼           ▼
   RDS / Aurora  Cloud SQL   Flexible Server          PostgreSQL 18、スキーマ "app"
        └──── 論理レプリケーション（フルメッシュ、サイト間 VPN 経由） ────┘

   書き込み：すべての API → プライマリのデータベース（3つのうち1つ、VPN 経由）
```

- すべてのクラウドで同じコンテナイメージを動かします。`CLOUD_ID` で、
  そのインスタンスがどのクラウド（ノード）で動いているかを示します。
- 各 API は自クラウドのデータベースから**読み取り**、**書き込み**はどのクラウドに
  あってもプライマリのデータベースに送ります。
- データベース同士は PostgreSQL 標準の論理レプリケーションで変更を送り合うので、
  どのクラウドからでも全行を読めます。
- ネットワーク、VPN、プライベート DNS、データベース、コンテナサービス、CI/CD は
  インフラのリポジトリ（`cdktn_multicloud_webinfra`）で作成します。

### クラスタとクラウド単体

上の図は3クラウドの**クラスタ**です。2クラウドでも同じように動きます。ノードは `PEER_NODES`（他のノード）と
`replication/nodes.env`（スクリプト用）で指定するので、コードはノードの数に依存しません。

クラウドを**単体**（1ノードのクラスタ）で動かすこともできます。`PEER_NODES` は空で、レプリケーションはなく、
書き込みは他ノードの確認を待ちません（`WRITE_ACK_PEERS` は `0` になります）。VPN とプライベート DNS は不要です
（API は自クラウドのデータベースに、データベース自身の接続先で接続します）。複数のクラウドをそれぞれ単体で
並べて動かすこともでき、データはクラウドごとに別々です（インフラのリポジトリの `apiContainerConfig.topology`：
`cluster` または `independent`）。単体で動かしたクラウドを後からクラスタにすると、データが残るのは1つのクラウド
だけで、他はリセットしてそこからコピーします（[運用](operations.ja.md)）。

## コンポーネント

| パス | 役割 |
| --- | --- |
| `src/index.ts` | 設定の読み込み、ノードごとのコネクションプールの作成、サーバーの起動、`SIGTERM` / `SIGINT` での正常終了 |
| `src/config.ts` | 環境変数の読み込みと検証。設定に誤りがあるコンテナは起動時に失敗する |
| `src/server.ts` | HTTP サーバー：`/`・`/healthz`（liveness）、`/readyz`（自クラウドの DB の readiness。マイグレーションの適用を含む）、`/graphql`。`/api` で始まるパスも同じに扱い、`ORIGIN_VERIFY_TOKEN` が設定されていると、ヘルスチェック以外のパスに `X-Origin-Verify` ヘッダーを要求。`ALLOWED_ORIGIN` が設定されていると、すべての `POST` にその `Origin` を要求。`SESSION_SECRET` が設定されていると、`/auth/*` を提供し、ヘルスチェック以外のほかのパスにセッションを要求。`/graphql` は 100 KB までの JSON だけを受け、CORS とバッチは無効、イントロスペクションは GraphiQL が有効なときだけ使える |
| `src/body.ts` | 本文をサイズの上限付きで読む（ログインと `/graphql`） |
| `src/query-limits.ts` | 問い合わせの制限：1 つの操作で深さ 10 段、別名 15 個まで（フラグメントを含む）。1 つの問い合わせで 1,000 トークンまで |
| `src/auth/limiter.ts` | メールアドレスごとのログインの試行回数（メモリ内）：5 回の失敗で 15 分ロック |
| `src/auth/` | ログインとセッション：`password.ts`（scrypt のハッシュ）、`session.ts`（署名つき Cookie）、`users.ts`（`app.users` の読み取り）、`login.ts`（`/auth/*` とセッションの確認） |
| `src/hash-password.ts` | `npm run -s hash-password`：パスワードを尋ね、そのハッシュを表示する。`scripts/user-set.sh` に渡す |
| `src/cluster.ts` | 書き込みの経路：プライマリの特定（`ClusterState`）、プライマリでのトランザクション実行、変更履歴への記録、冪等キーの処理、確認待ち（`PrimaryWriter`） |
| `models/*.yaml` | モデル定義。テーブルごとに1つ（[models.ja.md](models.ja.md)） |
| `src/models/` | 定義の読み込みと検証（`load.ts`）、DDL とスナップショットとの差分（`ddl.ts`） |
| `src/schema.ts` | モデルから生成する GraphQL スキーマとリゾルバー |
| `src/data/service.ts` | すべてのモデル共通の業務ルール：入力の検証と変換、楽観ロック、エラーコード |
| `src/data/repository.ts` | すべてのモデル共通のテーブルの SQL（値はパラメータのみ。識別子は検証済みの名前から） |
| `src/data/loaders.ts` | リレーションの読み取りをリクエスト単位でまとめる |
| `src/data/queries.ts` | 名前付きクエリ：自クラウドのデータベースで、タイムアウト付きの読み取り専用トランザクションで実行 |
| `src/generate.ts` | `npm run generate`：マイグレーションと `generated/schema.graphql` |
| `migrations/` | スキーマ変更。`scripts/migrate.sh` で全ノードに適用 |
| `scripts/` | DB 管理：マイグレーション、API ロール、レプリケーション、切り替え |

## データモデル

レプリケーションするテーブルはスキーマ `app` に置きます。各テーブルは次の列を持ちます：

| 列 | 用途 |
| --- | --- |
| `id uuid` | データベースが生成（`gen_random_uuid()`） |
| `owner_cloud text` | その行を作成した API のクラウド（記録用） |
| `version integer` | 更新のたびに加算。楽観ロックに使う |
| `created_at`, `updated_at` | タイムスタンプ |

`app.write_journal`（レプリケーションする）は、すべての書き込みトランザクションを記録します：
プライマリの世代番号とノード、mutation 名、引数、結果、冪等キー、時刻。後述の「変更履歴」を参照してください。

スキーマ `ops` はノードごとのデータで、レプリケーションしません：`ops.schema_migrations`
（適用済みのマイグレーション）と `ops.cluster_state`（このノードから見たプライマリ。後述）。

## 書き込み

### プライマリを1つにする理由

標準の論理レプリケーションには**競合を解決する仕組みがありません**。他ノードから届いた変更は、
ローカルの行をそのまま上書きします。2つのクラウドが同じ行を同時に更新すると、互いに相手の変更を
適用し、エラーもなくデータベースごとに異なる値が残ります。ロックは1つのデータベースの中でしか
効かないので、この問題を防げません。

そこで、すべての書き込みを1つのデータベース（**プライマリ**）に送ります。プライマリ上では、
行ロック、楽観ロック（`version`）、複数の SQL からなるトランザクションが、通常の PostgreSQL と
同じように効きます。他のデータベースはレプリケーションで変更を受け取ります。

### どのノードがプライマリか

各ノードは `ops.cluster_state` に、自分の名前、プライマリの名前、**世代番号（epoch）**
（切り替えのたびに加算）を持ちます。設定は `scripts/switchover.sh` で行います。各 API は
`PRIMARY_REFRESH_INTERVAL_MS` ごとに全ノードの状態を読み、見えている中で**世代番号が最も大きい**
プライマリを使います。世代番号は戻らないので、古い状態のまま復帰したノードが API を誤らせることはありません。

### 書き込みトランザクション

```
BEGIN; SELECT ops.assert_primary(<epoch>)                  -- 往復 1 回
  [; SELECT … FROM app.write_journal WHERE idempotency_key = …]
<mutation の SQL>                                           -- 1 文につき往復 1 回
INSERT INTO app.write_journal …; COMMIT;
  SELECT ops.wait_for_peers(<n>, <timeout>)                 -- 往復 1 回
```

1. `ops.assert_primary` は、そのノードがその世代のプライマリでなければ失敗します
   （`PRIMARY_UNAVAILABLE`。API はプライマリを確認し直します）。状態の行に共有ロックを取るので、
   切り替えは実行中の書き込みが終わるのを待ちます。
2. `COMMIT` の後、`ops.wait_for_peers` は、他の `WRITE_ACK_PEERS` 個以上のノードが、
   それまでに書かれた内容をすべて**ディスクに確定**するまで待ちます（各レプリケーションスロットの
   `confirmed_flush_lsn`）。サブスクリプションは `synchronous_commit = on` なので、
   クラウド間の往復 1 回＋数 ms で済みます。
3. その後で、API は成功を返します。`WRITE_ACK_TIMEOUT_MS` 以内に確認できなければ
   `COMMIT_UNCONFIRMED` を返します。この場合、書き込みはプライマリにはコミットされていますが、
   この時点でプライマリが落ちると失われる可能性があります。

このため、成功を返した書き込みは必ず2つ以上のクラウドに存在し、他から切り離されたプライマリは
何も確認できません。

別のクラウドの API から送る SQL は、1 文ごとにクラウド間の往復が発生します。mutation の SQL は少なく保ってください。

計測値（dev、2026-12-29）：3 つのクラウドの合計で、約 220 書き込み/秒。エラーはありませんでした。
各クラウドで 10 並列のとき p50 は約 0.1 秒、60 並列のとき 0.6〜1 秒でした。並列数を増やすと待ち時間が
長くなるだけです。

### 変更履歴（ジャーナル）と冪等キー

すべての書き込みトランザクションは、同じトランザクション内で `COMMIT` と同じ往復で
`app.write_journal` に1行を追加します。このテーブルはレプリケーションされるので、切り替え時もデータと一緒に移ります。

- **冪等キー。** `idempotencyKey` があると、最初の往復でそのキーも検索します。見つかった場合は何も実行せず、
  操作と引数が同じことを確認し（違えば `IDEMPOTENCY_KEY_REUSED`）、新しい書き込みと同じく確認を待ってから、
  保存しておいた結果を返します。同じキーの書き込みが同時に来た場合は、一意インデックスによって後の方が
  先の方の完了を待ち、その結果を返します。
- **復旧。** `scripts/journal-diff.sh` は、あるノードにあって別のノードにない書き込みを、引数と結果つきで
  一覧にします。例：旧プライマリを初期化する前に、その未確認の書き込みを確認する。
- **保持期間。** 毎日のジョブ（`src/prune.ts`。各クラウドのスケジュール実行）が、プライマリ上で古い行を
  削除します（既定 30 日。手動では `scripts/journal-prune.sh`）。
  これが冪等キーの有効期間にもなります。
- **行為者。** 各行には、書き込みを送ったセッションの利用者の ID が入ります（`actor`。ログイン導入前の書き込みは NULL）。
  別の利用者が使ったキーは、ほかの引数で使われたキーと同じく拒否します。

### 切り替え

`scripts/switchover.sh` でプライマリを移します（[運用](operations.ja.md)）：

- **計画的な切り替え**（旧プライマリに接続できる）：旧プライマリに先に新しい世代を設定して
  書き込みを止め、切り替え先がすべてを確定するのを待ってから、他のノードに新しい世代を設定します。
  切り替えの間、書き込みは `PRIMARY_UNAVAILABLE` で失敗します。
- **強制切り替え**（旧プライマリが停止、または他のデータベースから切り離されている、`--force`）：
  旧プライマリにスクリプトから接続できる場合は、先にその書き込みを止めます。接続できる他の各ノードで、
  旧プライマリからのサブスクリプションを無効にし（未確認の書き込みが後から届いて新しいデータを
  上書きしないように）、新しい状態を設定します。切り替え先は、旧プライマリから最も多く受け取った
  ノードでなければなりません。旧プライマリは、初期化してから戻す必要があります。

他ノードから受け取った変更は転送されません（`origin = none`）。残ったノードが旧プライマリから
受け取った量に差がある場合、少ない方のノードはその書き込みが欠けるので、初期化が必要です
（スクリプトが警告します）。

計測値（dev、2026-12-29）、強制切り替え：プライマリのデータベースを止めると、旧プライマリの API は 1 分以内に
`/readyz` が `503` を返し、約 1 分 45 秒後にパブリック DNS から外れました。切り替えのあと、書き込みは再び
できました。旧データベースを起動すると、その API は約 1 分で DNS に戻りました。1 つのクラウドの API を止めると、
約 1 分 40 秒で DNS から外れ、復旧してから約 1 分 20 秒で戻りました。

## レプリケーション

`scripts/replication-setup.sh` が、`NODES` のすべてのノードの組み合わせに対して設定します：

- 各ノードは、スキーマ `app` の全テーブルをパブリケーション `mc_pub` として公開します。
- 各ノードは、他のすべてのノードをサブスクライブします：`mc_sub_<publisher>_to_<subscriber>`
- `origin = none`：他ノードから受け取った変更は転送しないので、変更がループしません。
- `copy_data = false`：サブスクリプション作成時に既存の行をコピーしません
  （`SEED_FROM` で新しいノードに初期データを入れる場合を除く）。
- `synchronous_commit = on`：受信側は適用したトランザクションをすぐにディスクに確定するので、
  プライマリの確認待ちが短くなります。

DDL はレプリケーションされません。各マイグレーションは `scripts/migrate.sh` で全ノードに適用し、
`ops.schema_migrations` に記録します。パブリケーションが公開するのは INSERT・UPDATE・DELETE だけで、
`TRUNCATE` はレプリケーションされません（全ノードから消す必要があるデータには `DELETE` を使います）。

サブスクリプションの接続文字列（レプリケーション用パスワードを含む）は、変更があれば
`scripts/replication-setup.sh` が更新します。

各ノードのスロットとサブスクリプションは、スケジュール実行のジョブ（`src/replication-check.ts`。スキーマ `ops` の
`ops.replication_health()` を使用）が確認します。非アクティブ・消失したスロット、上限を超えて保持される WAL、
無効または受信が止まったサブスクリプションがあると失敗します（[運用](operations.ja.md)）。

計測値（dev、2026-12-29）：書き込みの変更は、約 50〜120 ミリ秒で他のクラウドから見えます。

## 認証

- **パスワード** は scrypt のハッシュで保存します（`src/auth/password.ts`。
  [books-app.ja.md](books-app.ja.md#64-パスワード)）。書き込むのは `scripts/user-set.sh` だけで、primary でだけ行います。
- **セッション** は署名つきの Cookie です（`SESSION_SECRET` による HMAC-SHA256）。サーバーはセッションの表を持ちません。
  リクエストごとに、このクラウドのデータベースから `disabled` も読みます。そのため、無効にした利用者は、変更がそのクラウドに
  複製された後で拒否されます（`src/auth/login.ts`）。
- **行為者。** セッションの利用者の ID はリクエストのコンテキストを通って、すべての書き込みに渡されます。
  `PrimaryWriter` がそれをジャーナルに記録します（`WriteMeta.actor`）。

- **試行回数の制限。** 同じメールアドレスで 5 回ログインに失敗すると、そのメールアドレスを 15 分間ロックします。回数はメモリに保存し、API のコンテナごとに別々です（`src/auth/limiter.ts`）。
- **要求の確認。** `POST` には `ALLOWED_ORIGIN` のオリジンが必要です。`/graphql` は 100 KB までの JSON だけを受け、セッションは本文を読む前に確認します（`src/server.ts`）。

エンドポイントの詳細は [books-app.ja.md](books-app.ja.md#6-利用者とログイン)、保護の規則は [books-app.ja.md](books-app.ja.md#8-保護) を見てください。

## データベースのロール

| ロール | 作成元 | 用途 |
| --- | --- | --- |
| 管理者 | クラウド（インフラのリポジトリ） | マイグレーション、レプリケーションの設定、切り替え |
| `app_api` | `scripts/api-role-setup.sh` | API の接続用。スキーマ `app` に `SELECT, INSERT, UPDATE, DELETE`（`app.users` は `SELECT` のみ）。`ops` は関数の `EXECUTE` のみ |
| `app_repl` | `scripts/replication-setup.sh` | 他ノードのサブスクリプションが接続に使う |

`ops` の関数は `SECURITY DEFINER` です。API のロールは、`ops` のテーブルやレプリケーションの
統計情報へのアクセス権を必要としません。

## 設定

環境変数を `src/config.ts` で読みます。[.env.sample](../.env.sample) と[環境変数](#環境変数)を参照してください。
各 API は全ノードの接続設定を必要とします（自ノードは `DB_*`、`PEER_NODES` の他ノードは `DB_<NODE>_*`）。
クラウドではコンテナ基盤が設定し、パスワードは各クラウドのシークレットストアから渡します。

## ビルドとデプロイ

各クラウドがそれぞれの CI/CD で同じ `Dockerfile` をビルドします：

| クラウド | ファイル | デプロイ先 |
| --- | --- | --- |
| AWS | `buildspec.yml`（CodeBuild） | ECS（Blue/Green） |
| Google Cloud | `cloudbuild.yaml`（Cloud Build） | Cloud Run |
| Azure | `azure-pipelines.yml`（Azure Pipelines） | Container Apps |

ビルド段階では、まず本番で使う依存に既知の脆弱性がないかを調べます（`npm audit`）。次に `npm test` を実行します。テストが失敗すると（マイグレーションの不足や `generated/schema.graphql` の古さを含む）ビルドが止まり、どのクラウドにもデプロイされません。パイプラインはコミットを `APP_VERSION` として渡し、ヘルスチェックがそれを返します。新しい版は、そのクラウドの DB にマイグレーションが適用されるまで準備完了（`/readyz`）になりません（`src/migrations.ts`）。DB の更新を忘れても、コンテナ基盤は古い版でサービスを続けます。

パイプライン、トリガー、変数はインフラのリポジトリで作成します。

## リファレンス

### 環境変数

API は環境変数から設定を読みます（`src/config.ts`）。[.env.sample](../.env.sample) を
参照してください。ローカル環境では `compose.yaml` が設定します。クラウドでは
コンテナ基盤が設定し、シークレットは各クラウドのシークレットストアから渡します。各クラウドのコンテナの設定：
[はじめに](getting-started.ja.md#コンテナの設定)。

| 変数               | 説明                                                |
| ------------------ | --------------------------------------------------- |
| `CLOUD_ID`         | このインスタンスが動くクラウド（`aws`、`google`、`azure`） |
| `PORT`             | 待ち受けポート（既定 `8080`）                       |
| `GRAPHIQL_ENABLED` | `true` で `/graphql` に GraphiQL を提供（ローカル専用） |
| `SESSION_SECRET` | セッションの Cookie に署名する鍵。32 バイト以上。どのクラウドでも同じ値にします。設定がないと API は起動しません（`GRAPHIQL_ENABLED=true` のときを除く。その場合はセッションを確認せず、`/auth/*` も提供しません）。ジョブのスクリプトには不要です。変更すると全員がログアウトします |
| `ORIGIN_VERIFY_TOKEN` | 設定すると、`GET /`・`/healthz`・`/readyz` 以外のすべてのリクエストに、この値と同じ `X-Origin-Verify` ヘッダーが必要です。ない場合は `403` を返します。空なら確認しません（既定） |
| `ALLOWED_ORIGIN` | 設定すると（例：`https://app.example.com`）、すべての `POST` に、この値と同じ `Origin` ヘッダーが必要です。ない場合は `403` を返します。`http` か `https` のオリジンだけです。空なら確認しません（既定） |
| `APP_VERSION`      | イメージのコミット。ヘルスチェックの応答に含める（`Dockerfile` が設定。既定 `unknown`） |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | 自クラウドのデータベース |
| `DB_SSLMODE`       | `disable`、`require`（既定）、`verify-full`         |
| `DB_SSL_CA_FILE`   | `verify-full` 用の CA バンドル                      |
| `DB_POOL_MAX`      | 自クラウドのデータベースのコネクションプールのサイズ（既定 `4`） |
| `DB_PEER_POOL_MAX` | `PEER_NODES` の各ノードのコネクションプールのサイズ。書き込みに使う（既定 `3`） |
| `PEER_NODES`       | 他のノード（カンマ区切り。例：`google,azure`）      |
| `DB_<NODE>_HOST`, `DB_<NODE>_PASSWORD` | `PEER_NODES` の各ノードのデータベース（必須） |
| `DB_<NODE>_PORT`, `_NAME`, `_USER`, `_SSLMODE`, `_SSL_CA_FILE` | 任意。省略時は自クラウドの `DB_*` と同じ（ポートは `5432`） |
| `WRITE_ACK_PEERS`  | 書き込みを確認する必要がある他ノードの数（既定 `1`。他ノードがなければ `0`） |
| `WRITE_ACK_TIMEOUT_MS` | 確認を待つ時間（既定 `3000`）                   |
| `PRIMARY_REFRESH_INTERVAL_MS` | プライマリを確認する間隔（既定 `5000`）  |
| `JOURNAL_RETENTION_DAYS` | ジャーナルの削除ジョブ（`node dist/prune.js`）のみ：書き込みと冪等キーを保持する日数（既定 `30`） |
| `REPLICATION_MAX_SLOT_WAL_BYTES` | レプリケーションの確認ジョブ（`node dist/replication-check.js`）のみ：1 つのサブスクライバーのために保持する WAL の上限（バイト。超えると失敗。既定 `1073741824`、1 GiB） |
| `REPLICATION_MAX_RECEIVE_DELAY_MINUTES` | レプリケーションの確認ジョブのみ：パブリッシャーからメッセージが届かない時間の上限（分。超えると失敗。既定 `10`） |

### エラー

`BAD_USER_INPUT`、`NOT_FOUND`、`VERSION_CONFLICT` のほかに、書き込みは次のエラー
（`extensions.code`）で失敗することがあります：

| コード | 意味 | クライアントの対応 |
| --- | --- | --- |
| `UNAUTHENTICATED` | `/graphql`・`/auth/me`：有効なセッションがない（未ログイン、期限切れ、利用者が無効） | ログインし直す |
| `INVALID_CREDENTIALS` | `/auth/login`：メールアドレスかパスワードが違う、または無効な利用者。どちらかは言わない | メッセージを出す。どの部分が違ったかは言わない |
| `BAD_USER_INPUT` | `/auth/login`：本文が、文字列の `email` と `password` を持つ JSON ではない（`400`） | リクエストを直す |
| `PRIMARY_UNAVAILABLE` | プライマリが不明・接続できない・切り替わった直後。何も書き込まれていない | 少し待って再送 |
| `COMMIT_UNCONFIRMED` | プライマリに送ったが、コミットされたか・他クラウドに複製されたかが不明 | 同じ `idempotencyKey` で再送するか、再送の前に読み取りで確認 |
| `IDEMPOTENCY_KEY_REUSED` | その `idempotencyKey` は別の書き込みに使用済み、または別の利用者が使用済み | 書き込みごとに新しいキーを使う |
| `CONSTRAINT_VIOLATION` | 一意制約または外部キーが書き込みを拒否した | 入力を直す |
| `TOO_MANY_ROWS` | 条件指定の更新・削除の対象が `maxRows` を超えた。何も書き込まれていない | `where` を絞る |
| `QUERY_TIMEOUT` | 名前付きクエリが `timeoutMs` を超えた | パラメータを絞る |

ログインの試行回数の制限（`LOCKED`、HTTP `429`）は、[書籍管理アプリのサンプル](books-app.ja.md#68-ログインの試行回数の制限)
を見てください。

### 冪等キー

すべての mutation は任意の引数 `idempotencyKey`（1〜200 文字。例：書き込みごとにクライアントが生成した
UUID）を受け付けます。同じキー・同じ引数で再送すると、書き込みをやり直さずに最初の結果を返します。
別のクラウドの API 経由でも、切り替えの後でも同じです。これにより、`COMMIT_UNCONFIRMED`・
`PRIMARY_UNAVAILABLE`・タイムアウトの後の再送が安全になります：

```graphql
mutation {
  createItem(input: {name: "hello"}, idempotencyKey: "7f9c…") { id }
}
```

キーは、変更履歴（ジャーナル）がその書き込みを保持している間だけ有効です
（毎日の削除ジョブ。既定 30 日。手動では `scripts/journal-prune.sh`）。

### エンドポイント

| パス       | 説明                                         |
| ---------- | -------------------------------------------- |
| `/`, `/healthz` | liveness（データベースにアクセスしない）|
| `/readyz`  | readiness：自クラウドのデータベースが応答し、イメージに含まれるマイグレーションがすべて適用済み（そのノードで `scripts/migrate.sh` を実行するまで `503`）。プライマリは確認しない |
| `/graphql` | GraphQL API（`SESSION_SECRET` があるときは `POST` だけで、セッションが必要） |
| `/auth/login` | `POST` で JSON `{email, password}`。`200` と `user`、セッションの Cookie。失敗は `401` `INVALID_CREDENTIALS` |
| `/auth/logout` | `POST`。`204`、Cookie を消す |
| `/auth/me` | `GET`。有効なセッションなら `200` と `user`。ないなら `401` `UNAUTHENTICATED` |

すべてのパスは `/api` を付けても同じように使えます（`/api/graphql` は `/graphql`、`/api/healthz` は `/healthz`、`/api` は `/`）。フロントエンドはこの接頭辞を使います。`ORIGIN_VERIFY_TOKEN` を設定すると、`/`・`/healthz`・`/readyz`（`/api` を付けた場合も含む）以外のパスには `X-Origin-Verify: <token>` ヘッダーが必要です。ない場合は `403` を返します。

`SESSION_SECRET` があるときは、ほかのパスもセッションが必要です（なければ `401`、あれば `404`）。`/graphql` は、`POST` 以外のメソッドに `405` を返します。`/graphql` とログインは `application/json` だけを受けます（ほかは `415`）。本文は `/graphql` が 100 KB まで、ログインが 4 KB までです（超えると `413`）。`ALLOWED_ORIGIN` を設定すると、すべての `POST` にその `Origin` が必要です（ない場合は `403`）。ログインは、同じメールアドレスで 5 回失敗すると、そのメールアドレスを 15 分間ロックします（`LOCKED`、`429`、`Retry-After` 付き）。詳しくは [書籍管理アプリのサンプル](books-app.ja.md#6-利用者とログイン) を見てください。

ヘルスチェックはどれも `{"status", "cloud", "version"}` を返します。`version` はイメージのビルド元の
コミットで、すべてのクラウドで同じ版が動いているかの確認に使います。
