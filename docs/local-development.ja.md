# ローカル開発

[English](local-development.md)

このガイドでは、Docker Compose で 3 つのノードを自分のマシン上で動かします。クラウドでの
セットアップは [はじめに](getting-started.ja.md) を見てください。`compose.yaml` のパスワードは、
この使い捨てのコンテナ専用です。

## 開発環境を準備する

**使うとき**：新しいマシンで一度だけ行います。このガイドのほかの手順より前に行ってください。

### 基本のコマンド

1. ホストで、[mise](https://mise.jdx.dev/) と Docker（Docker Compose v2 付き）を入れます。ホストに `psql` は必要ありません。
2. ホストで、リポジトリのルートに移動し、`mise trust`（初回だけ）、`mise install node` を実行します。
   成功：`node --version` が `v24.x` と表示します。
3. ホストで `npm ci` を実行します。成功：エラーなく終わります。
4. ホストで `npm run typecheck && npm test` を実行します。成功：型エラーがなく、すべてのテストが通ります。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `node --version` が v24 より古い版を表示する | mise が入っていない、またはこの場所で有効でない | リポジトリのルートで `mise install node` を実行する |
| mise が設定を信頼するか尋ねる | `mise.toml` を初めて使う | `mise trust` を実行する |
| `npm test` が、マイグレーションや `generated/schema.graphql` の不足で失敗する | `models/*.yaml` を変えたのに生成していない | `npm run generate` を実行し、増えたファイルを確認する（[モデル定義](models.ja.md)） |

### 補足

- ユニットテストにデータベースは必要ありません。
- `npm run build` は `src/` を `dist/` にコンパイルします。

## ノードを起動してデータベースを準備する

**使うとき**：初めて行うとき、および `docker compose down -v` のあとにもう一度行うとき。

### 基本のコマンド

1. ホストで、リポジトリのルートから `docker compose up -d --build` を実行します。
   成功：`docker compose ps` で `pg-aws`、`pg-google`、`pg-azure`、`api-aws`、`api-google`、`api-azure` が起動中と表示されます。
2. ホストで、次を順に実行します。各コマンドは `tools` コンテナで動き、何度実行しても安全です。

   ```bash
   docker compose run --rm tools scripts/database-create.sh     # すべてのノードに appdb を作成
   docker compose run --rm tools scripts/migrate.sh             # すべてのノードにテーブルと関数を作成
   docker compose run --rm tools scripts/api-role-setup.sh      # API が接続するロールを作成
   docker compose run --rm tools scripts/replication-setup.sh   # 双方向のレプリケーションを設定
   docker compose run --rm tools scripts/switchover.sh aws      # 最初のプライマリ
   docker compose run --rm tools scripts/replication-status.sh  # 確認
   ```

   成功：状態の表示で、すべてのノードの `primary_node` が `aws`、すべてのサブスクリプションが `enabled = t`、すべてのスロットが `active = t`、エラーの数が `0` になります。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `/readyz` が `503` を返す | `migrate.sh` と `api-role-setup.sh` がまだ実行されていない | 両方を実行する（手順 2） |
| 書き込みが `PRIMARY_UNAVAILABLE` で失敗する | `switchover.sh aws` がまだ実行されていない | `docker compose run --rm tools scripts/switchover.sh aws` を実行する |
| 状態の表示で、サブスクリプションやスロットが `t` でない | `replication-setup.sh` が実行されていない、またはノードが止まっている | `replication-setup.sh` を実行し、そのあと `replication-status.sh` で確認する |

### 補足

- ホストから見た URL：`api-aws` は `http://localhost:8081/graphql`、`api-google` は `http://localhost:8082/graphql`、`api-azure` は `http://localhost:8083/graphql` です。PostgreSQL のノードはホストに公開されていません。
- ローカルでは GraphiQL が有効なので、上の各 URL をブラウザで開くと GraphQL の IDE が表示されます。
- API は 5 秒以内にプライマリを確認します（`PRIMARY_REFRESH_INTERVAL_MS`）。
- ほかのパスワードを使うときは、`docker compose up` の前に `LOCAL_ADMIN_PASSWORD`、`LOCAL_API_PASSWORD`、`LOCAL_REPL_PASSWORD` を環境変数に設定します。

## APIを確認する

**使うとき**：セットアップのあと、ローカルで書き込みとレプリケーションを確かめるとき。

### 基本のコマンド

1. ホストで `aws` の API を確認します：`curl localhost:8081/healthz`（生存確認）と `curl localhost:8081/readyz`（準備完了の確認）。
2. `aws` を通して項目を作成します：

   ```bash
   curl -s localhost:8081/graphql -H 'content-type: application/json' \
     -d '{"query":"mutation { createItem(input: {name: \"hello\"}) { id ownerCloud version } }"}'
   ```

   成功：応答に `id` が含まれます。次の手順のためにコピーしてください。
3. `azure` を通して項目を読みます（`<id>` を置き換えます）：

   ```bash
   curl -s localhost:8083/graphql -H 'content-type: application/json' \
     -d '{"query":"{ cloud item(id: \"<id>\") { name ownerCloud version } }"}'
   ```

4. 読んだ `version`（ここでは `1`）を付けて、`google` を通して項目を更新します：

   ```bash
   curl -s localhost:8082/graphql -H 'content-type: application/json' \
     -d '{"query":"mutation { updateItem(id: \"<id>\", version: 1, input: {name: \"updated\"}) { name version } }"}'
   ```

   成功：`version` が `2` になります。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `VERSION_CONFLICT` | `version` が古い（ほかの人が項目を更新した） | 項目を読み直し、現在の `version` を使う |
| `PRIMARY_UNAVAILABLE` | まだ切り替えを実行していない | `scripts/switchover.sh aws` を実行する（[ノードを起動してデータベースを準備する](#ノードを起動してデータベースを準備する)） |
| `azure` で項目が見つからない | 読み取りは、ほかのノードを通した書き込みより遅れることがある | 少し待ってから読み直す |

### 補足

- どの API を通した書き込みも成功します。書き込みはプライマリ（`aws`）で実行されます。
- エラーコード：[アーキテクチャ：リファレンス](architecture.ja.md#エラー)。

## ログインを試す

**使うとき**：ログインつきで書籍管理アプリを試すとき（[書籍管理アプリのサンプル](books-app.ja.md)）。

### 基本のコマンド

1. ホストで、32 バイト以上のセッションキーを指定して起動します：

   ```bash
   LOCAL_SESSION_SECRET=$(openssl rand -hex 32) docker compose up -d
   ```

2. ホストで利用者を作成します。`hash-password` はパスワードを 2 回尋ね、画面には表示しません。そのためパスワードはコマンドラインに現れません：

   ```bash
   npm run -s hash-password | docker compose run --rm -T tools scripts/user-set.sh add user@example.com "Example User"
   ```

   成功：利用者を追加したと表示されます。
3. ホストでログインします。パスワードはコマンドラインに書かず、入力したものを使います。`read -rs` で受け取った値から本文を作り、`curl` に渡します：

   ```bash
   read -rs -p "Password: " pw; echo
   printf '{"email":"user@example.com","password":"%s"}' "$pw" \
     | curl -si -H 'content-type: application/json' -d @- localhost:8081/auth/login
   unset pw
   ```

   成功：`200` と `Set-Cookie: __Host-session=...` のヘッダーが返ります。
4. Cookie を付けてリクエストします。手順 3 の `Set-Cookie` ヘッダーから `__Host-session` の値をコピーします：

   ```bash
   curl -s -H 'cookie: __Host-session=<値>' -H 'content-type: application/json' \
     -d '{"query":"{ books { id title } }"}' localhost:8081/graphql
   ```

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `/graphql` が `401` と `UNAUTHENTICATED` を返す | Cookie がない、またはセッションの期限が切れた | もう一度ログインし、Cookie を送る（手順 4） |
| `POST` が `403` と `{"status": "forbidden"}` を返す | `LOCAL_ALLOWED_ORIGIN` を設定したのに `Origin` ヘッダーがない | `-H 'Origin: <LOCAL_ALLOWED_ORIGIN>'` を付ける |
| `INVALID_CREDENTIALS` | メールアドレスかパスワードが違う、または利用者が無効 | メールアドレスとパスワードを確認する |
| `LOCKED` と `429` | このメールアドレスで 5 回ログインに失敗した | `Retry-After` の秒数（最大 15 分）待つ |

### 補足

- ログインは既定では無効です。`LOCAL_SESSION_SECRET` がなければ、GraphiQL はログインなしで動きます。
- ローカルのフロントエンド（例：`http://localhost:5173`）と組み合わせるときは、手順 1 と同じ `docker compose up` のコマンドで `LOCAL_ALLOWED_ORIGIN=http://localhost:5173` も設定します。そうすると、すべての `POST` にその `Origin` が必要になります。フロントエンドからログインするか、`-H 'Origin: http://localhost:5173'` を自分で付けます。
- パスワードは JSON にそのまま入ります。`"` と `\` は使わないでください。
- `curl` は、平文の HTTP では `Secure` の Cookie を送りません。そのため、手順 4 のように Cookie の値を手でコピーします。
- ログインとセッションの詳細：[書籍管理アプリのサンプル](books-app.ja.md#6-利用者とログイン)。

## 切り替えを試す

**使うとき**：プライマリを移す練習をするとき、またはプライマリの障害を想定して練習するとき。

### 基本のコマンド

計画的な切り替え（プライマリが動いている）。ホストで実行します：

```bash
docker compose run --rm tools scripts/switchover.sh google
```

成功：`scripts/replication-status.sh` でプライマリが `google` と表示されます。

プライマリの障害：

1. ホストで、プライマリのデータベースを止めます：`docker compose stop pg-google`。
   書き込みは `PRIMARY_UNAVAILABLE` で失敗するようになります。
2. ホストで、別のノードに切り替えます。`docker compose run` が止めたデータベースを起動し直さないように、`--no-deps` を付けます：

   ```bash
   docker compose run --rm --no-deps tools scripts/switchover.sh --force azure
   ```

   成功：数秒以内に書き込みが再び成功します。
3. 止めたノードは、戻す前にリセットして追加し直す必要があります。[運用](operations.ja.md#プライマリが止まったときに切り替える強制) を見てください。ローカルを早く初期状態に戻すには、[ログと後片付け](#ログと後片付け) を使います。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| 強制の切り替え中に、止めたデータベースが起動し直す | `docker compose run` が、止めた依存を起動する | `--no-deps` を付ける |
| 切り替えの直後に `PRIMARY_UNAVAILABLE` | プライマリが切り替わったばかり | 少し待ってから再試行する |

### 補足

- クラウドでの計画的な手順：[運用](operations.ja.md#プライマリを切り替える計画的)。

## コードを変更したら

**使うとき**：コード、モデル、マイグレーションを変えたあと。

### 基本のコマンド

1. ホストで `npm run typecheck && npm test` を実行します。
2. `models/*.yaml` を変えたら、ホストで `npm run generate` を実行します。増えたマイグレーションと `generated/schema.graphql` を確認してください。
3. `migrations/` にファイルを追加したら、`tools` コンテナでマイグレーションとレプリケーションの設定を実行します：

   ```bash
   docker compose run --rm tools scripts/migrate.sh
   docker compose run --rm tools scripts/replication-setup.sh
   ```

4. ホストで、`docker compose up -d --build` を実行して API を作り直し、再起動します。
   成功：新しいコードとモデルが動きます（API は起動時にモデルを読みます）。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `npm test` が失敗する：マイグレーションや出力が見つからない | モデルを変えたのに `npm run generate` を実行していない | `npm run generate` を実行し、YAML、マイグレーション、スナップショット、出力を一緒にコミットする |
| API に古いフィールドが残っている | コンテナを作り直していない | `docker compose up -d --build` を実行する |

### 補足

- 新しいテーブルは、API が書き込む前にレプリケーションに入っている必要があります（`replication-setup.sh`）。論理レプリケーションは DDL を複製しません。
- クラウドへの変更のリリース：[運用](operations.ja.md#変更をリリースする)。

## ログと後片付け

**使うとき**：API のログを見るとき、または空のデータベースからやり直すとき。

### 基本のコマンド

1. ホストで API のログを追いかけます：`docker compose logs -f api-aws`。
2. ホストで、コンテナを止めてボリュームを削除します：`docker compose down -v`。
3. やり直すときは、[ノードを起動してデータベースを準備する](#ノードを起動してデータベースを準備する) の手順をもう一度行います。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `docker compose down` のあとも古いボリュームが残る | `-v` を付けないと、データベースのボリュームは残る | `docker compose down -v` を実行する |

### 補足

- PostgreSQL のデータは匿名のボリュームに保存されます。`down -v` で削除されます。
