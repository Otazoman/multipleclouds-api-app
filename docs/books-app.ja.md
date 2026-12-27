# 書籍管理アプリのサンプル（バックエンド）

[English](books-app.md)

> **状態: このページの内容は、このリポジトリではすべて実装済みです。クラウドの設定（10 節）とクラウドでの確認はまだです。** このページはサンプルの仕様です。
> 本文は現在形で書いています。部分を実装したら、下の表の状態を変えてください。

| 部分 | 状態 |
| --- | --- |
| books の表と API | 実装済み |
| 利用者とログイン | 実装済み |
| 保護の強化 | 実装済み |
| イメージのビルドでの依存の検査 | 実装済み |

## 1. 目的と範囲

書籍管理アプリは小さなサンプルです。3 つのクラウドすべてで作成・読み取り・更新・削除を試せます。
業務のルールは 1 つだけです。本を貸し出すことです。

表は `books` の 1 つだけです。貸し出しは本の変更です。借り手と返却日を設定します。
読み取りも書き込みも、すべてログインした利用者が必要です。

作らないもの：

- 同じ本の複数冊の管理、予約、棚卸し
- 貸出履歴、メールでの通知、延滞の督促
- 役割（有効な利用者は全員、どの本も編集できます）
- 自己登録、メールによるパスワードの再設定
- サーバーでのセッションの取り消し

サンプルのデータだけを使います。実在の人の名前は入れないでください。`Example Borrower` などを使います。
書き込みジャーナルには、借り手の名前を含め、すべての書き込みの引数が各ノードに
`JOURNAL_RETENTION_DAYS`（既定は 30 日）の間残ります。

画面はフロントエンドのリポジトリ `multipleclouds-frontend-app` にあります。
このページは API だけを扱います。

## 2. 要求の流れ

```
ブラウザ（React アプリ：/ のページ、/api/* への API 呼び出し）
  |
  | クラウドのフロントエンドの入口が /api/* を転送し、X-Origin-Verify を付ける
  v
同じクラウドの API
  1. X-Origin-Verify                    （ORIGIN_VERIFY_TOKEN）
  2. POST の Origin の確認              （ALLOWED_ORIGIN）
  3. /auth/* とセッションの確認          （SESSION_SECRET）
  4. GraphQL：読み取りはこのクラウドのデータベース、書き込みは primary
```

- ヘルスの経路 `/`、`/healthz`、`/readyz` は、手順 1 の前に応答します。
- 読み取りは、応答したクラウドのデータベースから行います。別のクラウドでの書き込みより
  遅れることがあります（5.4 節）。
- 書き込みは、すべてのモデルと同じく `PrimaryWriter` を通って primary のデータベースへ行きます
  （[アーキテクチャ](architecture.ja.md#書き込み)）。
- ログインは primary に依存しません。読み取りだけで `app.users` を見ます。

## 3. データ

### 3.1 表 `app.books`

| フィールド | GraphQL の型 | 必須 | 制限 | 補足 |
| --- | --- | --- | --- | --- |
| `title` | `String!` | はい | 200 文字。空白だけは不可 | 本の書名 |
| `author` | `String` | いいえ | 200 文字 | |
| `isbn` | `String` | いいえ | 20 文字 | ISBN としての検査はしない |
| `note` | `String` | いいえ | 1000 文字 | 自由記述 |
| `borrowerName` | `String` | いいえ | 100 文字 | 貸出中だけ設定。在庫では null |
| `dueOn` | `String` | いいえ | `YYYY-MM-DD` | 返却日。在庫では null |

システムのフィールドは、すべてのモデルに自動で付きます。YAML には書きません。

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `id` | `ID!` | データベースが生成する UUID |
| `ownerCloud` | `String!` | 本を作成した API のクラウド |
| `version` | `Int!` | 1 から始まり、更新のたびに 1 増えます |
| `createdAt`、`updatedAt` | `String!` | ISO 8601 形式の時刻 |

`borrowerName` が null の本は在庫です。

### 3.2 モデルのファイル

`models/book.yaml`：

```yaml
# Book management sample (docs/models.md). Table app.books, GraphQL Book.
name: Book
description: A book in the library. Lending is an update of borrowerName and dueOn.
fields:
  title:
    type: string
    required: true
    maxLength: 200
  author:
    type: string
    maxLength: 200
  isbn:
    type: string
    maxLength: 20
  note:
    type: string
    maxLength: 1000
  borrowerName:
    type: string
    maxLength: 100
    description: Name of the person who has the book. Null when it is in stock.
  dueOn:
    type: date
    description: Return date while the book is lent out. Null when it is in stock.
list:
  defaultLimit: 20
  maxLimit: 100
  filterable:
    title: [ilike]
    author: [ilike]
    borrowerName: [isNull]
    dueOn: [lt, lte]
  sortable: [title, author, dueOn, createdAt, updatedAt]
  defaultOrder:
    - field: title
      direction: asc
```

- `indexes` の定義はありません。表が小さいためです。件数が増えたら索引を追加します。
- `borrowerName` は必須ではないので、`isNull` を使えます。
- 文字列には `ilike`、日付には `lt` と `lte` を使えます（[モデル定義](models.ja.md#一覧の設定)）。

## 4. 貸し出しの規則

| 操作 | 呼び出し | 結果 |
| --- | --- | --- |
| 在庫の本を探す | `books(where: {borrowerName: {isNull: true}})` | 借り手のない本 |
| 貸し出す | `updateBook(id, version, input: {borrowerName, dueOn})` | 両方が設定される |
| 返却する | `updateBook(id, version, input: {borrowerName: null, dueOn: null})` | 両方が null になる |
| 延長する | 貸出中の本に `updateBook(id, version, input: {dueOn})` | 新しい返却日 |
| 同じ本の 2 回目の貸し出し | 1 回目と同じ `version` | `VERSION_CONFLICT`。何も変わらない |

- 更新のたびに、クライアントが読んだ `version` を送ります。一致しなければ `VERSION_CONFLICT` で断られ、
  何も書かれません。2 人が同じ本を貸し出すことを防ぎます。
- 延長は別の操作ではなく、`dueOn` の更新です。どの変更にも同じ版の確認が効きます。
- サーバーは、`borrowerName` と `dueOn` が両方そろっているか、両方とも空かを確かめません。
  クライアントは 1 回の更新で両方を送ります。
- サーバーは、延長する本が貸出中かどうかを確かめません。クライアントは、貸出中の本にだけ延長の操作を出します。
- 延滞は、`borrowerName` があり、`dueOn` が今日より前のときです。クライアントが計算します。
  API は保存しません。

## 5. API の使い方

### 5.1 生成される API

以下の名前、引数、型は、このモデルから生成される内容です。
[generated/schema.graphql](../generated/schema.graphql) の `Item` API と同じ形です。説明文は省略しています。

```graphql
type Query {
  book(id: ID!): Book
  books(where: BookWhere, orderBy: [BookOrderBy!], limit: Int = 20, offset: Int = 0): [Book!]!
}

type Mutation {
  createBook(input: CreateBookInput!, idempotencyKey: String): Book!
  updateBook(id: ID!, version: Int!, input: UpdateBookInput!, idempotencyKey: String): Book!
  deleteBook(id: ID!, version: Int!, idempotencyKey: String): Boolean!
}

type Book {
  id: ID!
  title: String!
  author: String
  isbn: String
  note: String
  borrowerName: String
  dueOn: String
  ownerCloud: String!
  version: Int!
  createdAt: String!
  updatedAt: String!
}

input CreateBookInput {
  title: String!
  author: String
  isbn: String
  note: String
  borrowerName: String
  dueOn: String
}

input UpdateBookInput {
  title: String
  author: String
  isbn: String
  note: String
  borrowerName: String
  dueOn: String
}

input BookWhere {
  title: BookTitleFilter
  author: BookAuthorFilter
  borrowerName: BookBorrowerNameFilter
  dueOn: BookDueOnFilter
}

input BookTitleFilter {
  "SQL ILIKE pattern (% and _ are wildcards)."
  ilike: String
}

input BookAuthorFilter {
  "SQL ILIKE pattern (% and _ are wildcards)."
  ilike: String
}

input BookBorrowerNameFilter {
  isNull: Boolean
}

input BookDueOnFilter {
  lt: String
  lte: String
}

enum BookSortField {
  title
  author
  dueOn
  createdAt
  updatedAt
}

input BookOrderBy {
  field: BookSortField!
  direction: SortDirection = ASC
}
```

- 日付は、入力も出力も `YYYY-MM-DD` 形式の文字列です。
- `UpdateBookInput` に必須のフィールドはありません。省略したフィールドは値を保ちます。
  必須でないフィールドに `null` を送ると消去されます。`title` に `null` を送っても無視されます。
- `CreateBookInput` は `borrowerName` と `dueOn` も受け付けます。両方を設定するか、どちらも設定しないでください。
- `book` は、該当する id の本がないと `null` を返します。エラーにはなりません。

### 5.2 一覧と検索

- `where` の条件は AND でつながります。書名と著者のどちらかに一致する（OR）検索は、1 回の要求では
  できません。画面で検索するフィールドを利用者に選んでもらいます。
- `ilike` は SQL のパターンを受け取ります。`%` は任意の文字列、`_` は 1 文字に一致します。
  API は値を変えずに PostgreSQL へ渡します。PostgreSQL は LIKE と ILIKE の既定のエスケープ文字として
  バックスラッシュを使うため、クライアントは利用者の入力をエスケープします：`\%`、`\_`、`\\`。
  GraphQL の文字列では、バックスラッシュを 2 つずつ書きます。
- ページングは `limit`（1 から 100、既定は 20）と `offset` を使います。件数の合計はありません。
  「もっと見る」は次の `offset` を指定します。2 ページの間に本が追加・削除されると、結果がずれることがあります。
  並び順の最後には必ず `id` が付くので、並べ替えの値が同じ本でも順番は変わりません。

在庫があり、書名に「Rust」を含む本を探す例：

```graphql
{
  books(
    where: {title: {ilike: "%Rust%"}, borrowerName: {isNull: true}}
    orderBy: [{field: title, direction: ASC}]
    limit: 20
    offset: 0
  ) { id title author borrowerName dueOn version }
}
```

書名から「100%」を探す例（`%` をエスケープします）：

```graphql
{ books(where: {title: {ilike: "%100\\%%"}}) { id title } }
```

### 5.3 取得、作成、更新、削除

1 冊を取得する例：

```graphql
{ book(id: "0b8f6c2e-3d4a-4f5b-9c6d-7e8f9a0b1c2d") { id title author borrowerName dueOn version } }
```

本を作成する例。キーはこの書き込みのための新しい UUID です：

```graphql
mutation {
  createBook(
    input: {title: "Example Book", author: "Example Author", isbn: "9780000000002"}
    idempotencyKey: "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f"
  ) { id title version ownerCloud createdAt }
}
```

応答には `"version": 1` が入ります。読んだ版を指定して、本を貸し出します：

```graphql
mutation {
  updateBook(
    id: "0b8f6c2e-3d4a-4f5b-9c6d-7e8f9a0b1c2d"
    version: 1
    input: {borrowerName: "Example Borrower", dueOn: "2027-01-15"}
    idempotencyKey: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d"
  ) { id borrowerName dueOn version }
}
```

応答には `"version": 2` が入ります。返却する例：

```graphql
mutation {
  updateBook(
    id: "0b8f6c2e-3d4a-4f5b-9c6d-7e8f9a0b1c2d"
    version: 2
    input: {borrowerName: null, dueOn: null}
  ) { id borrowerName dueOn version }
}
```

現在の版を指定して削除します。応答は `{"data": {"deleteBook": true}}` です：

```graphql
mutation { deleteBook(id: "0b8f6c2e-3d4a-4f5b-9c6d-7e8f9a0b1c2d", version: 3) }
```

すでにない本を削除すると `NOT_FOUND` を返します。古い `version` は `VERSION_CONFLICT` になります。

### 5.4 冪等キーと書き込み直後の読み取り

- すべての mutation は、省略できる `idempotencyKey`（1 から 200 文字）を受け付けます。
  新しい書き込みには、新しい UUID を使ってください。同じ要求を送り直すときだけ、キーを再利用します。
- 同じキーと同じ操作・引数なら、保存された結果を返します。もう一度書き込むことはありません。
- 同じキーで引数が違うと `IDEMPOTENCY_KEY_REUSED` を返します。別の利用者が使ったキーも、
  同じく `IDEMPOTENCY_KEY_REUSED` になります（7 節）。
- キーは、書き込みジャーナルがその書き込みを保持している間は有効です。
  `JOURNAL_RETENTION_DAYS`、既定は 30 日です。
- 読み取りは遅れることがあります。ひとつのクラウドで書いた本が、ほかのクラウドに見えるまで少し時間がかかります。
  書き込みの後は、mutation の応答にある本を使ってください。一覧をすぐに読み直さないでください。

## 6. 利用者とログイン

### 6.1 表 `app.users`

この表は、マイグレーションとして手で書きます。モデルではありません：

```sql
CREATE TABLE IF NOT EXISTS app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  display_name text NOT NULL,
  password_hash text NOT NULL,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

- モデルのフィールドはすべて GraphQL に出ます。パスワードのハッシュは API に出してはいけないので、
  この表はモデルにしません。書き込みジャーナルも同じ扱いです。
- `users` という名前はこの表のために予約します。どのモデルも使えません。
- この表は `app` のほかの表と同じく複製されます。切り替えの後も、利用者は新しい primary に同じものがあります。
- 今は、API のロールが `app` のすべての表を読み書きできます
  （[`scripts/api-role-setup.sh`](../scripts/api-role-setup.sh)）。API のロールは `app.users` を読むだけで、書けません。ほかの表は、API のロールが読み書きできます。

### 6.2 役割

役割はありません。有効な利用者は全員、どの本も作成・変更・削除できます。

### 6.3 利用者の管理

データベースに利用者がいないときは、セットアップ（`scripts/cluster-setup.sh`、`scripts/node-setup.sh`）が最初の利用者を尋ねます（[はじめに](getting-started.ja.md#最初の利用者)）。以下の表は、それ以外の利用者のための手順です。

| 操作 | 方法 |
| --- | --- |
| パスワードのハッシュを作る | `npm run -s hash-password` がパスワードを表示せずに尋ね、ハッシュを表示します |
| 利用者の追加・変更・無効化・有効化 | メールアドレスを付けて `scripts/user-set.sh` の `add`、`update`、`disable`、`enable` を使う。`add` と `update` は表示名も付ける |

```bash
npm run -s hash-password | scripts/user-set.sh add user@example.com "Example User"
npm run -s hash-password | scripts/user-set.sh update user@example.com "Example User"
scripts/user-set.sh disable user@example.com
scripts/user-set.sh enable user@example.com
```

- `npm run -s` を使います。`-s` がないと、npm は表示用の案内を標準出力に出します。それがパイプに入ってしまいます。
- `add` は、メールアドレスがすでにあると失敗します。`update`、`disable`、`enable` は、メールアドレスがないと失敗します。`disable` と `enable` は繰り返しても安全です。
- `enable` は `disable` を元に戻します。パスワードと名前は変わりません。

- `add` と `update` は、パスワードのハッシュを標準入力から読みます。そのため、パスワードはコマンドラインにも
  シェルの履歴にも残りません。`update` は、表示名とパスワードの両方を置き換えます。
- `disable` は `disabled = true` にします。`enable` は `false` に戻します。行は残るので、以前の書き込みの行為者を後からでも特定できます。
- このスクリプトは primary でだけ動きます。ジャーナルの削除スクリプトと同じく、
  すべてのトランザクションで primary を確かめます。
- 平文のパスワードは、どのデータベースにも、書き込みジャーナルにも、ログにも入りません。
- メールアドレスは小文字で保存します。
- コマンドは、[運用](operations.ja.md)に書かれたスクリプト用ホストから実行します。ローカル環境は、
  README の [ローカルテスト](../README.ja.md#ローカルテスト3-ノード)の節を見てください。

### 6.4 パスワード

- パスワードは `node:crypto` の scrypt で保存します。新しい依存は要りません。保存する値には、
  パラメータ、ランダムな 16 バイトのソルト、32 バイトの鍵が入ります：
  `scrypt$N=16384$r=8$p=5$<salt>$<key>`。ソルトと鍵は base64url の文字列です。N=16384、r=8、p=5 は
  OWASP が示す scrypt の最小値です（ハッシュ 1 件あたり約 16 MB のメモリ）。実装のときに計測しました。開発用のマシンでは、ハッシュ 1 件に約 0.2 秒かかります。
  保存するパラメータは後から上げられます。検証は、保存された値からパラメータを読みます（上限の範囲内）。
- パスワードは、ハッシュと比較の前に NFKC で正規化します。
- パスワードは 12 から 128 文字です（文字数はコードポイントで数えます）。上限は、scrypt の計算量を抑えるためのものです。
- ハッシュの比較には `timingSafeEqual` を使います。
- 存在しないメールアドレスでも、ダミーのハッシュに対して同じ計算をします。応答の時間から、
  アカウントがあるかどうかは分かりません。

### 6.5 ログインの API

| パス | メソッド | 入力 | 成功 | 失敗 |
| --- | --- | --- | --- | --- |
| `/auth/login` | POST | JSON `{email, password}` | 200。`user` とセッションの Cookie | 401 `INVALID_CREDENTIALS`。400 `BAD_USER_INPUT`。415。413。429 `LOCKED`。`Retry-After` を付ける（6.8 節） |
| `/auth/logout` | POST | なし | 204。Cookie を消す | なし |
| `/auth/me` | GET | セッションの Cookie | 200。`user` | 401 `UNAUTHENTICATED` |

- すべてのパスは `/api` を付けても使えます。例：`/api/auth/login`。
- 本文は JSON でなければなりません。ログインの本文は 4 KB までです（超えると 413）。ほかの Content-Type は 415 です。
- 429 の応答には `Retry-After` ヘッダー（秒）と `cache-control: no-store` を付けます。
- エラーは GraphQL のエラーの形式です。クライアントは 1 つの形式だけ読めば済みます。

ログイン：

```http
POST /api/auth/login
Content-Type: application/json

{"email": "user@example.com", "password": "<password>"}
```

```http
HTTP/1.1 200 OK
Content-Type: application/json
Set-Cookie: __Host-session=<signed value>; Path=/; HttpOnly; Secure; SameSite=Strict

{"user": {"id": "00000000-0000-4000-8000-000000000001", "email": "user@example.com", "displayName": "Example User"}}
```

パスワードの誤り、存在しないメールアドレス、無効な利用者は、同じ応答になります：

```json
{"errors": [{"message": "Invalid email or password", "extensions": {"code": "INVALID_CREDENTIALS"}}]}
```

現在の利用者：

```http
GET /api/auth/me
Cookie: __Host-session=<signed value>
```

```json
{"user": {"id": "00000000-0000-4000-8000-000000000001", "email": "user@example.com", "displayName": "Example User"}}
```

有効な Cookie がないと、応答は `401` で、
`{"errors": [{"message": "Not logged in", "extensions": {"code": "UNAUTHENTICATED"}}]}` になります。

ログアウトは `204 No Content` を返し、`Max-Age=0` の Cookie を送ります。

### 6.6 セッションの Cookie

| 項目 | 規則 |
| --- | --- |
| 形式 | 署名付きの Cookie。サーバーはセッションの表を持ちません |
| 中身 | 利用者の id と期限（8 時間）。HMAC-SHA256 で署名 |
| 鍵 | `SESSION_SECRET`。32 バイト以上。どのクラウドでも同じ値にするので、セッションはどのクラウドでも使えます |
| 名前と属性 | `__Host-session`。`HttpOnly`、`Secure`、`SameSite=Strict`、`Path=/` |
| 無効な利用者 | 要求ごとに、このクラウドのデータベースの `disabled` を読みます。変更がそのデータベースに届くと、無効な利用者は `401` になります |
| ログアウト | Cookie を消すだけです。有効な Cookie の写しは期限まで使えます。サーバーは取り消せないためです |
| 鍵の変更 | 全員がサインアウトされます |

- ローカル開発は `http://localhost` で行います。使うブラウザが `Secure` の Cookie をそこで受け付けるか確かめてください。
- フロントエンドと API は、フロントエンドの入口を通して同じサイトになります。そのため、
  `SameSite=Strict` の Cookie が API の呼び出しに付きます。

### 6.7 アクセスの規則

- すべての GraphQL の操作にセッションが必要です。読み取りも含みます。セッションがないと、
  `/graphql` は HTTP 401 と `UNAUTHENTICATED` を返します。
- セッションがなくても届くパスは次のとおりです：`/`、`/healthz`、`/readyz`、
  `POST /auth/login`、`GET /auth/me`、`POST /auth/logout`。
- 認証があるとき、`/graphql` は `POST` だけを受け付けます。
- 規則を 1 つにする理由：`borrowerName` は人の名前です。匿名の利用者に見せてはいけません。

### 6.8 ログインの試行回数の制限

- 同じメールアドレスで 5 回ログインに失敗すると、そのメールアドレスのログインは 15 分間 `LOCKED`（HTTP 429）になります。正しいパスワードでも同じです。ロックは 5 回目の失敗から 15 分後に終わります。応答には秒数の `Retry-After` ヘッダーを付けます。
- 存在しないメールアドレスも数えます。メッセージは、アカウントの有無を示しません。
- 15 分より前の失敗は数えません。成功すると回数をゼロに戻します。ロック中に拒否された要求はロックを延ばしません。
- 要求の確認を通過したログインは、パスワードを確かめる前に直ちに 1 回として数えます。そのため、並列の要求で 5 回を超えて試せません。
- 400、413、415 の応答は数えません。データベースのエラー（503）も数えません。
- ロック中は、API はデータベースを読まず、パスワードも確かめません。
- 回数はメモリに保存し、メールアドレスは SHA-256 のハッシュで扱います。再起動すると消えます。API のコンテナごとに別々に数えるため、全クラウドの試行回数の合計はコンテナの数に応じて増えます。
- メモリは 10,000 件のメールアドレスまで保持します。超えると、古いものから削除します。
- ロードバランサーでの制限は、この設計には含みません。

### 6.9 SESSION_SECRET が設定されていないとき

- API サーバーは起動しません。エラーに変数名を出します。鍵の設定を忘れたクラウドが、
  ログインなしで API を提供することはありません。
- ローカル開発だけの例外：`GRAPHIQL_ENABLED=true` のときは、鍵がなくても起動します。このときは
  セッションを確かめず、`/auth/*` も提供せず、起動時に警告をログに出します。
  クラウドでは `GRAPHIQL_ENABLED=true` を設定しないでください。
- 同じイメージを使うジョブ（ジャーナルの削除、複製の確認）には、鍵は要りません。

## 7. 誰が何を変えたか

- `app.write_journal` に列 `actor`（uuid、NULL 可）を追加します。既存の行は NULL のままです。
- すべての書き込みに行為者があります。すべての GraphQL の操作にセッションが必要だからです。
  行為者は、セッションの利用者 id です。
- ジャーナルの行には、操作、引数（借り手と返却日を含む）、結果、行為者、冪等キーが入ります。
- API は、本のフィールドに行為者を返しません。行為者は、データベースにアクセスできる人だけが
  ジャーナルで見られます（[運用](operations.ja.md#変更履歴ジャーナル)）。
- ほかの利用者がすでに使ったキーは `IDEMPOTENCY_KEY_REUSED` を返します。ある利用者が、
  別の利用者の書き込みの結果を受け取ることはありません。

## 8. 保護

| 対策 | 規則 |
| --- | --- |
| X-Origin-Verify | ヘルスの経路以外のすべての要求は、`ORIGIN_VERIFY_TOKEN` の値のヘッダーが必要（2 節） |
| Origin の確認 | `POST`（`/auth/login` と `/auth/logout` を含む）は、`Origin` ヘッダーが `ALLOWED_ORIGIN` と一致する必要があります。ない場合や違う場合は `403`。確認は `ALLOWED_ORIGIN` を設定したときだけ行い、`SESSION_SECRET` の有無は問いません。`GET` は確認しません。ブラウザは同じオリジンへの `GET` に `Origin` を付けないためです。Host ヘッダーでは比べません。フロントエンドの入口が Host を変えることがあるためです |
| 内容の型 | `POST /graphql` と `POST /auth/login` は `application/json` が必要です。`charset` などのパラメーターは使えます。ほかの型は `415` |
| メソッド | 認証を使うとき、`/graphql` は `POST` だけを受けます |
| 本文より前のセッション確認 | 認証を使うとき、`/graphql` のセッションは本文を読む前に確認します |
| CORS | 無効です。`Access-Control-*` ヘッダーは、`OPTIONS` を含めて返しません。ブラウザはオリジンをまたがず、フロントエンドの入口を通して API を呼びます |
| バッチ | 無効です。JSON の配列の本文は拒否します |
| イントロスペクション | `GRAPHIQL_ENABLED=true`（ローカルの開発）のときだけ有効です。それ以外では `__schema` と `__type` を拒否します。`__typename` は使えます |
| 問い合わせの深さ | 最大 10 段。ルートのフィールドは 1 段目です。フラグメントの展開と、インラインフラグメントを数えます |
| 別名 | 1 つの操作で最大 15 個。フラグメントの中の別名も数え、フラグメントは使われるたびに数えます |
| 問い合わせの長さ | 1 つの問い合わせで最大 1,000 トークン（名前、括弧、値）。検証の前に解析の段階で止めます。同じフィールドを何千回も並べると、検証に非常に長い時間がかかるためです |
| 本文の大きさ | GraphQL は 100 KB（超えると `413`）。読みながら数え、チャンク形式の本文も対象です。ログインは 4 KB |
| 依存の検査 | イメージのビルドは `npm ci` の後に `npm audit --omit=dev --audit-level=high` を実行します。本番の依存関係に high 以上の脆弱性があるとビルドが失敗します。ビルド引数 `AUDIT_LEVEL`（既定は `high`）で変えられます |
| ログインの試行回数 | 6.8 節 |

- 深さ、別名、長さの制限は、すべてのモードで有効です。イントロスペクションは `GRAPHIQL_ENABLED=true` のとき以外は無効です。制限を超える問い合わせには、GraphQL のエラーを返します。深さと別名は `BAD_USER_INPUT`、長さは `GRAPHQL_PARSE_FAILED`、イントロスペクションは `GRAPHQL_VALIDATION_FAILED` です。
- 循環するフラグメントや、互いに何度も展開するフラグメントも、速く応答します。各フラグメントは 1 回だけ測ります。

## 9. エラー

| コード | 出どころ | 意味 | クライアントの動き |
| --- | --- | --- | --- |
| `BAD_USER_INPUT` | 本：作成・更新、一覧の引数 | 引数が不正です。たとえば長すぎる、空白だけ、日付ではない | サーバーのメッセージを入力欄の近くに表示する |
| `NOT_FOUND` | 本：更新・削除 | この id の本がない | 本が削除されたと伝え、一覧へ戻る |
| `VERSION_CONFLICT` | 本：更新・削除 | `version` が一致しない。`extensions.currentVersion` に現在の版が入る | 本を読み直し、利用者に変更をやり直してもらう |
| `PRIMARY_UNAVAILABLE` | すべての書き込み | primary がない、届かない、または切り替わった直後。何も書かれていない | 少し待ってから再試行する |
| `COMMIT_UNCONFIRMED` | すべての書き込み | 書き込みは送られたが、コミットされ別のクラウドへ複製されたかは不明 | 同じ `idempotencyKey` で 1 回再試行する。それでも不明なら一覧を読んで確かめる |
| `IDEMPOTENCY_KEY_REUSED` | すべての書き込み | キーが別の書き込みに使われた、または別の利用者が使った | 新しいキーで書き込みを送り直す |
| `CONSTRAINT_VIOLATION` | 本では出ない | 一意制約か外部キーが書き込みを断った | 入力を直す |
| `TOO_MANY_ROWS` | 本では出ない | 一括書き込みだけ | `where` を絞る |
| `QUERY_TIMEOUT` | 本では出ない | 名前付きクエリだけ | パラメータを絞る |
| `UNAUTHENTICATED` | `/graphql`、`/auth/me` | 有効なセッションがない。未ログイン、期限切れ、または利用者が無効 | ログイン画面を出す。入力は残し、ログイン後に戻す |
| `INVALID_CREDENTIALS` | `/auth/login` | メールアドレスかパスワードが違う、または無効な利用者 | メッセージを出す。どちらが違ったかは言わない |
| `LOCKED` | `/auth/login`（HTTP 429） | このメールアドレスで失敗が多すぎる。`Retry-After` は待つ秒数 | `Retry-After` の秒数だけ待つ（最大 15 分） |

コードのない応答：

- `403` と `{"status": "forbidden"}`：`X-Origin-Verify` ヘッダーがない、または違う。または `POST` の `Origin` がない、または違う（`ALLOWED_ORIGIN`）。
- `400` と `BAD_USER_INPUT`：ログインの本文が、文字列の `email` と `password` を持つ JSON ではない。
- `405` と `{"status": "method not allowed"}`、および `Allow` ヘッダー：パスが受け付けないメソッド（`/graphql` は `POST` だけ、`/auth/login` は `POST` だけ、`/auth/me` は `GET` だけ）。
- `404` と `{"status": "not found"}`：知らない `/auth/*` のパス。または、セッションがあるときのほかのパス。
- `413`：ログインの本文が 4 KB を超える、または GraphQL の本文が 100 KB を超える。`415`：`/auth/login` または `POST /graphql` の本文が `application/json` ではない。
- `503` と `{"status": "unavailable"}`：このクラウドのデータベースが、ログインやセッションの確認に答えられない。サーバーは、エラーのメッセージだけをログに出す。

## 10. 設定

| 変数 | 意味 | 既定 |
| --- | --- | --- |
| `SESSION_SECRET` | セッションの Cookie に署名する鍵。32 バイト以上。どのクラウドでも同じ値 | なし。`GRAPHIQL_ENABLED=true` のとき以外、未設定ではサーバーが起動しない（6.9 節） |
| `ALLOWED_ORIGIN` | `POST` で許す唯一のオリジン。例：`https://app.example.com`。`http` か `https` のオリジンだけで、パスや末尾の `/` は付けません | 未設定：Origin の確認なし |

- どちらも起動時に `src/config.ts` で読みます。`SESSION_SECRET` と `ALLOWED_ORIGIN` は `.env.sample` と README に載せてあります。`SESSION_SECRET` があって `ALLOWED_ORIGIN` がないときは、起動時に警告します。
- 基盤の設定で、2 つの値を各クラウドの API に渡す必要があります。クラウドの設定は、このリポジトリにはありません。

## 11. ローカルでの設定

実装したあとは、いつもの手順が使えます。コマンドは README の
[ローカルテスト](../README.ja.md#ローカルテスト3-ノード)と[運用](operations.ja.md)にあります。
このページでは手順だけを挙げ、繰り返しません。

1. `npm run generate` で、書籍のモデルとスキーマを生成する。
2. `scripts/migrate.sh` で、新しいマイグレーションをローカルの各ノードに適用する。
3. `scripts/replication-setup.sh` で、新しい表を複製に加える。
4. `scripts/api-role-setup.sh` を、権限の変更の後に実行する（6.1 節）。
5. ローカルの API をセッションの鍵つきで起動する：`LOCAL_SESSION_SECRET=$(openssl rand -hex 32) docker compose up -d`。`compose.yaml` がこの値を `SESSION_SECRET` として渡します。鍵がないと、ローカルの API はログインなしで動きます（10 節）。
6. 利用者を作る（6.3 節）：

   ```bash
   printf '%s\n' 'local-example-password' | npm run -s hash-password \
     | docker compose run --rm -T tools scripts/user-set.sh add user@example.com "Example User"
   ```

7. `POST /auth/login` でログインし、5 節の本の操作を行う。Cookie は `Cookie` ヘッダーで送り返します（README にコマンドがあります）。

## 12. ファイルと実装の順番

| パス | 変更 | 内容 |
| --- | --- | --- |
| `models/book.yaml` | 新規 | 書籍のモデル（3.2 節） |
| `migrations/0006_create_table_books.sql` | 新規（生成） | 表 `app.books` |
| `migrations/0007_create_users.sql` | 新規（手書き） | 表 `app.users`（6.1 節） |
| `migrations/0008_write_journal_actor.sql` | 新規（手書き） | `app.write_journal` の列 `actor` |
| `migrations/models.snapshot.json`、`generated/schema.graphql` | 変更（生成） | 書籍 |
| `src/data/service.ts` | 変更 | 存在しない日付（2027-02-30 など）を `BAD_USER_INPUT` で拒否する |
| `src/auth/`（`password.ts`、`session.ts`、`users.ts`、`login.ts`、`limiter.ts`） | 新規 | パスワード、Cookie、利用者、ログイン、試行回数の制限 |
| `src/body.ts` | 新規 | サイズの上限付きで本文を読む（ログインと `/graphql`） |
| `src/query-limits.ts` | 新規 | 深さ、別名、問い合わせの長さの制限 |
| `src/server.ts` | 変更 | `/auth/*`、セッションの確認、GraphQL の設定 |
| `src/config.ts`、`.env.sample`、`compose.yaml` | 変更 | `SESSION_SECRET`、`ALLOWED_ORIGIN` |
| `src/cluster.ts` | 変更 | 書き込みのメタ情報とジャーナルの `actor`。冪等キーの比べ方 |
| `src/models/load.ts` | 変更 | 名前 `users` を予約する |
| `src/hash-password.ts`、`package.json` | 新規、変更 | `npm run -s hash-password` |
| `scripts/user-set.sh` | 新規 | 利用者の追加・変更・無効化・有効化（primary だけ） |
| `scripts/api-role-setup.sh` | 変更 | `app.users` への権限 |
| `__tests__/` | 新規、変更 | パスワード、Cookie、試行回数の制限、冪等キー、書籍の規則 |
| `docs/books-app.md`、`docs/books-app.ja.md` | 変更 | 各部分の状態 |
| `docs/models.md`、`docs/architecture.md`、`docs/operations.md`（と `.ja`） | 変更 | モデルの外にある利用者、認証と行為者、利用者の管理、鍵の変更、試行回数の制限 |
| `README.md`、`README.ja.md` | 変更 | 変数、エンドポイント、エラーコード |
| `AGENTS.md` | 変更 | データベースの規則の `user-set.sh` の例外、構成 |

実装の順番：

1. 書籍：モデル、生成、テスト、ローカルの各ノードでの作成・読み取り・更新・削除（貸し出しを含む）。
2. 利用者とログイン：利用者の表、パスワード、セッション、行為者、`/graphql` のセッションの確認、`user-set.sh`。
3. 保護：Origin の確認、内容の型、イントロスペクション、深さ、別名、問い合わせの長さ、本文の大きさ、ログインの試行回数。
4. 基盤：`SESSION_SECRET` と `ALLOWED_ORIGIN` を各クラウドに渡す（このリポジトリの外）。鍵がないとサーバーが起動しないので、手順 2 をクラウドにリリースする前に行う。
5. 3 つのクラウドの開発環境での確認：無効な利用者の複製の遅れ、フロントエンドの入口を通したログイン、ブラウザが Cookie を送るか。
