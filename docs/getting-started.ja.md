# はじめに

[English](getting-started.md)

このガイドでは、AWS、Google Cloud、Azure にデータベースと API をセットアップします。
ローカル環境は [ローカル開発](local-development.ja.md) を、セットアップのあとの日々の作業は
[運用](operations.ja.md) を見てください。

## 全体の流れ

| 手順 | 内容 | 場所 | 章 |
| --- | --- | --- | --- |
| 0 | インフラを構築段階 1 で構築する | インフラのリポジトリ（[運用](https://github.com/Otazoman/cdktn_multicloud_webinfra/blob/main/app/docs/operations.md)） | このガイドの前 |
| 1 | 3 つのクラウドに、同じ 2 つのデータベースのパスワードを入れる | Azure の VM（3 つのクラウドすべてを 1 台で行う） | [パスワードを入れる](#パスワードを入れる) |
| 2 | インフラを構築段階 2 でデプロイする（`npm run build-stage -- 2`、`cdktn deploy`） | インフラのリポジトリ（[運用](https://github.com/Otazoman/cdktn_multicloud_webinfra/blob/main/app/docs/operations.md)） | 手順 1 で入れた Key Vault のシークレットを、Azure の Container App が読む |
| 3 | データベースをセットアップする：クラスタ、または 1 つのクラウドだけ | Azure の VM（クラスタ）、または各クラウドの VM | [クラスタをセットアップする](#クラスタをセットアップする)、[1つのクラウドだけで使う](#1つのクラウドだけで使う) |
| 4 | 最初の利用者を作成する | 手順 3 のスクリプトが尋ねる | [最初の利用者](#最初の利用者) |
| 5 | API をデプロイする | Azure の VM | [APIをデプロイする](#apiをデプロイする) |
| 6 | インフラを構築段階 3 でデプロイする（`npm run build-stage -- 3`、`cdktn deploy`） | インフラのリポジトリ（[運用](https://github.com/Otazoman/cdktn_multicloud_webinfra/blob/main/app/docs/operations.md)） | API のデプロイのあと（準備完了の確認、変更履歴の削除ジョブ） |
| 7 | エンドポイントを確認し、サインアウトする | Azure の VM と、ブラウザ | [動作を確認する](#動作を確認する) |

### 補足

- クラウドは、インフラのリポジトリで構築段階 1 まで構築済みである必要があります。
  ネットワーク、論理レプリケーションを有効にした PostgreSQL 18、コンテナのサービスとロードバランサー、
  CI/CD のパイプライン、シークレットストアです。
- 手順 2 は手順 1 のあとに行います。Azure の Container App は、Key Vault のシークレットがないと起動できません。
- 構成は 2 通りで、インフラ側で設定します（`apiContainerConfig.topology`）：
  - **クラスタ**（2 または 3 つのクラウド）：クラウドどうしでデータを共有します。クラウド間の
    サイト間 VPN とプライベート DNS が必要です。
  - **クラウド単体**（`independent`）：各クラウドが自分のデータを持ちます。VPN もプライベート DNS も不要です。

## VMを準備してサインインする

**使うとき**：1 回だけ、Azure の VM で行います。Key Vault は Azure の VNet からしか届かないため、
3 つのクラウドすべてが必要な手順は、この VM で行います。

### 基本のコマンド

1. Azure の VM に、bash、`psql` 15 以上、Node.js 24 を入れます。Node.js が必要なのは最初の利用者の手順だけです（[最初の利用者](#最初の利用者)）。
2. Azure の VM で、リポジトリを取得し、セットアップする環境のブランチに切り替えます（例：`dev`）。取得済みなら `git pull` を実行します：

   ```bash
   git clone https://github.com/Otazoman/multipleclouds-api-app.git
   cd multipleclouds-api-app
   git switch dev
   ```

3. 3 つの CLI に順にサインインします：

   ```bash
   aws login --remote --region ap-northeast-1
   gcloud auth login --no-launch-browser
   gcloud config set project <プロジェクト ID>
   az login --use-device-code
   ```

   成功：`aws sts get-caller-identity` でアカウントが表示され、`az account show` でサブスクリプションが表示されます。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| CLI がサインインしていないと表示する | この VM で CLI にサインインしていない | もう一度サインインする（手順 3） |
| Key Vault に接続できない | Azure の VNet の外でコマンドを実行した | Azure の VM で実行する |

### 補足

- セットアップが終わったら、3 つの CLI からサインアウトします：[動作を確認する](#動作を確認する)。
- AWS と Google Cloud の手順は、それぞれの CloudShell や Cloud Shell から、同じ値で実行することもできます。Azure の手順は Azure の VM で行います。

## パスワードを入れる

**使うとき**：データベースのセットアップの前に一度行います。パスワードを変えるときも同じ手順です。
その場合は [運用](operations.ja.md#db-のパスワードを変える) を見てください。

### 基本のコマンド

1. Azure の VM で、パスワードを 2 つ作り、パスワードマネージャーに保存します。API 用と、レプリケーション用に、コマンドを 2 回実行します：

   ```bash
   openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32; echo
   ```

2. Azure の VM で、リポジトリのディレクトリにいて、クラウドごとにスクリプトを実行します。毎回同じ 2 つの値を入力します：

   ```bash
   scripts/secrets-set.sh aws
   scripts/secrets-set.sh google
   scripts/secrets-set.sh azure
   ```

   | 尋ねられる項目 | 答え |
   | --- | --- |
   | `API password` | API のパスワード（貼り付け。表示されない） |
   | `Replication password` | レプリケーションのパスワード。Enter で現在の値を保つ（クラウド単体では使わない） |

   成功：スクリプトごとに値を読み直して確認し、`Done` で終わります。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| CLI がサインインしていないと表示する | この VM で CLI にサインインしていない | [VMを準備してサインインする](#vmを準備してサインインする) を行い、もう一度実行する |
| Key Vault を読み書きできない | Azure の VNet の外でコマンドを実行した | Azure の VM で `scripts/secrets-set.sh azure` を実行する |

### 補足

- API のパスワードは、すべてのデータベースのノードで 1 つの値です。レプリケーションのパスワードも
  1 つの値で、使うのはクラスタだけです。
- AWS と Google Cloud は、それぞれの CloudShell や Cloud Shell から `scripts/secrets-set.sh aws` / `google` を、同じ値で実行することもできます。Azure は Azure の VM から行います。
- 値は、画面にもシェルの履歴にもプロセス一覧にも出ません。スクリプトは何度実行しても安全です。
- シークレット名は、インフラの開発環境の既定値です。違うときは環境変数で上書きします：
  `AWS_API_SECRET`、`AWS_REPL_SECRET`、`GOOGLE_API_SECRET`、`GOOGLE_REPL_SECRET`、`AZURE_KEY_VAULT`、
  `AZURE_API_SECRET`、`AZURE_REPL_SECRET`、`AWS_REGION`。

## クラスタをセットアップする

**使うとき**：クラウドどうしでデータを共有するとき（2 または 3 つのクラウド）。すべてのクラウドでパスワードを入れ、構築段階 2 のデプロイが終わったあとに、1 回実行します。

### 基本のコマンド

1. Azure の VM で、3 つの CLI にサインインした状態で（[VMを準備してサインインする](#vmを準備してサインインする)）、リポジトリのディレクトリにいて実行します：

   ```bash
   scripts/cluster-setup.sh azure --primary aws
   ```

   `azure` は、この VM のクラウドです。`--primary aws` で、最初のプライマリを AWS にします。
2. 尋ねられる項目に答えます：

   | 尋ねられる項目 | 答え |
   | --- | --- |
   | `Database admin password of <node> (<user>)` | そのノードの管理者パスワード。インフラの `.env.<env>` にあります。表示されません。Enter で前のノードの値を繰り返します |
   | `Set up the cluster ... ? [y/N]` | 表示された設定を確認し、`y` を入力する |

3. 成功：最後に表示される状態で、すべてのノードのプライマリと epoch が同じ、すべてのサブスクリプションが有効、すべてのスロットが有効、エラーがない、と表示されます。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| スクリプトが止まり、接続できないデータベース名を表示する | VPN、プライベート DNS、または ファイアウォール・セキュリティグループ・NSG のポート 5432 | ネットワークを確認し、スクリプトをもう一度実行する |
| `password authentication failed for user "..."` | データベースを作成したときの管理者ユーザー名と違う | 正しい名前を指定してもう一度実行する。例：`NODE_AZURE_ADMIN_USER=<管理者ユーザー> scripts/cluster-setup.sh azure --primary aws`。何も変わっていない |
| プライベート DNS の名前が引けない | インフラがプライベート DNS なしでクラスタを動かしている | インフラの deploy が表示した 1 行（出力 `cluster-setup-hosts`）をコマンドの前に付ける（補足を見る） |
| 状態の表示で、サブスクリプションが接続できない | VPN、ポート 5432 のファイアウォールやセキュリティグループ、または `REPL_HOST` | 確認したあと、`scripts/replication-status.sh` を実行する |

### 補足

- スクリプトは次を順に行います：`database-create.sh`、`migrate.sh`、`api-role-setup.sh`、
  `replication-setup.sh`、`switchover.sh <最初のプライマリ>`、`replication-status.sh`。
  各データベースにはプライベート DNS の名前で接続し、API とレプリケーションのパスワードは
  この VM のクラウドのシークレットストアから読みます。ファイルには何も書きません。
- 既定の名前は開発環境のものです：`aurora-postgres.aws.inner`、`cloudsql-postgres.google.inner`、
  `postgres-prod.azure.inner`。管理者ユーザーは `root`、`root`、`azuredbadmin` です。違うときは
  環境変数で上書きします：`NODES`、`NODE_<NODE>_HOST`、`NODE_<NODE>_ADMIN_USER`、`NODE_<NODE>_REPL_HOST`。
- `--primary` を付けないと、最初のプライマリは、この VM のクラウドです。2 回目以降の実行では、`--primary` で別のノードを指定しない限り、現在のプライマリを保ちます
  （計画的な切り替え：[運用](operations.ja.md#プライマリを切り替える計画的)）。
- `scripts/cluster-setup.sh azure --status` は状態を表示するだけです。管理者パスワードを尋ね、何も変えません。
  ノードが 1 つ止まっているときは、接続できるノードだけを指定します：
  `NODES="aws azure" scripts/cluster-setup.sh azure --status`。
- `--force <node>` は、プライマリが止まったときの強制切り替えです
  （[運用](operations.ja.md#プライマリが止まったときに切り替える強制)）。
- プライベート DNS がない場合は、インフラの deploy が表示した行をコマンドの前に付けます。
  データベースどうしは、その住所で接続します：

  ```bash
  NODE_AWS_HOST=<Aurora のエンドポイント> NODE_GOOGLE_HOST=<Cloud SQL の IP> NODE_AZURE_HOST=<Azure の IP> scripts/cluster-setup.sh azure --primary aws
  ```

  Azure のデータベースの住所が変わったら、新しい行で実行し直します。
- スクリプトは何度実行しても安全です。たとえば、リリースのマイグレーションのあとにもう一度実行できます。

## 1つのクラウドだけで使う

**使うとき**：あるクラウドが、自分の API と自分のデータベースを、自分のデータだけで動かすとき。
VPN も、ほかのクラウドも必要ありません。

### 基本のコマンド

1. そのクラウドの VM（AWS は CloudShell か VM、Google Cloud は Cloud Shell か VM、Azure は Azure の VM）で、そのクラウドの CLI だけにサインインします：

   ```bash
   aws login --remote --region ap-northeast-1          # AWS
   gcloud auth login --no-launch-browser               # Google Cloud
   az login --use-device-code                          # Azure
   ```

2. リポジトリを取得し、ブランチを切り替えます（[VMを準備してサインインする](#vmを準備してサインインする) の手順 2）。
3. この VM のクラウドを指定してスクリプトを実行します：

   ```bash
   scripts/node-setup.sh aws        # ほかのクラウドは、それぞれの VM で google / azure
   ```

4. 尋ねられる項目に答えます。スクリプトは、クラウドから読めなかったものだけを尋ねます：

   | 尋ねられる項目 | 答え |
   | --- | --- |
   | `Database address [...]` | Enter で見つかった値を使う。または住所を入力する |
   | `Database admin user [...]` | Enter で見つかった値を使う。または利用者名を入力する |
   | `Database admin password` | 管理者のパスワード（表示されない） |
   | `API password` | `db-api-password` のシークレットを読めなかったときだけ尋ねる（表示されない） |
   | `Set up ... ? [y/N]` | 設定を確認して `y` |

5. 成功：`Done: <クラウド> runs alone ...` と表示されて終わります。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| 住所や管理者ユーザーを尋ねられる | CLI がサインインしていないため、クラウドの値を読めない | 手順 1 でサインインする。または値を入力する |
| シークレットが初期値のままで、スクリプトが止まる | `db-api-password` が設定されていない | `scripts/secrets-set.sh <クラウド>` を実行する（[パスワードを入れる](#パスワードを入れる)） |
| 存在しない名前が原因で失敗する | インフラが別の名前を使っている | 環境変数で名前を設定してから実行する（補足を見る） |

### 補足

- スクリプトは、この 1 ノードについて次を順に行います：`database-create.sh`、`migrate.sh`、
  `api-role-setup.sh`、`switchover.sh <クラウド>`、`replication-status.sh`。`replication/nodes.env` は
  要りません。一時的な設定ファイルはパスワードを含まず、終わると削除されます。
- 名前が違うときは環境変数で上書きします：`AWS_REGION`、`AWS_DB_CLUSTER`、`AWS_API_SECRET`、
  `GOOGLE_SQL_INSTANCE`、`GOOGLE_API_SECRET`、`AZURE_RESOURCE_GROUP`、`AZURE_DB_SERVER`、
  `AZURE_KEY_VAULT`、`AZURE_API_SECRET`。例：`AZURE_KEY_VAULT=multicloud-kv-001-stg scripts/node-setup.sh azure`。
- スクリプトは何度実行しても安全です。たとえば、新しいリリースのマイグレーションのあとにもう一度実行できます。

## 最初の利用者

**使うとき**：データベースにまだ利用者がいないとき。`cluster-setup.sh` と `node-setup.sh` は、最後に最初の利用者を
尋ねます。利用者がすでにいる場合は、何も尋ねられません。

### 基本のコマンド

1. 尋ねられたら、次の項目に答えます：

   | 尋ねられる項目 | 答え |
   | --- | --- |
   | `Email of the first user (Enter: skip):` | ログイン用のメールアドレス（小文字で保存される）。Enter で飛ばす |
   | `Display name:` | アプリに表示する名前 |
   | `Password:` と `Repeat password:` | 12〜128 文字。表示されない |

2. 成功：セットアップが最後まで進んで終わります。短すぎるパスワードや、2 回の入力が違う場合は、もう一度尋ねられます。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| 表示に、Node.js を入れたあとに実行するコマンドが出る | Node.js がないか、24 より古い | VM に Node.js 24 を入れ、`scripts/cluster-setup.sh <クラウド>` または `scripts/node-setup.sh <クラウド>` をもう一度実行する |

### 補足

- Node.js がなくても、データベースのセットアップは完了しています。作られていないのは利用者だけです。
- 利用者を作らずに進むには、メールアドレスの入力で Enter を押します。あとでセットアップをもう一度実行すると作れます。
- あとから利用者を追加・変更する方法：[運用](operations.ja.md#利用者を管理する)。

## APIをデプロイする

**使うとき**：データベースのセットアップのあと、また、リリースのたびに。インフラを構築した直後は、
レジストリが空で、マージできる新しいコミットもないため、各クラウドのパイプラインを 1 回実行します。
それ以降のリリースは、環境のブランチへのマージです：[運用](operations.ja.md#変更をリリースする)。

### 基本のコマンド

1. Azure の VM で、3 つの CLI にサインインした状態で、リポジトリのディレクトリにいて、3 つのクラウドすべてのスクリプトを実行します（一部だけなら `scripts/run-pipelines.sh aws google` のように指定します）：

   ```bash
   scripts/run-pipelines.sh
   ```

   成功：スクリプトが結果の表を 1 つ表示します。終了コードは、すべてのパイプラインが成功したときだけ `0` です。
2. 任意のパイプラインを手作業で開始します。ブランチ `dev` で実行します：
   - AWS（CloudShell）：`aws codebuild start-build --project-name api-service-cicd --source-version dev --region ap-northeast-1`
   - Google Cloud（Cloud Shell）：`gcloud builds triggers run github-push-trigger --region=asia-northeast1 --branch=dev`
   - Azure：Azure DevOps で、パイプライン `multicloud-api-deploy` を開き、**Run pipeline** を選んで、ブランチ `dev` を指定します。

   成功：各ビルドが成功して終わります。結果はメールで届きます。Azure DevOps は実行した人に、AWS と Google Cloud は
   インフラの通知先（`ALERT_EMAILS`）に届きます。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `run-pipelines.sh` で Azure DevOps が `az login` を拒否する | スクリプトが Azure DevOps にサインインできない | Azure DevOps で Azure のパイプラインを手作業で開始する（手順 2） |
| スクリプトがクラウドのサインインを確認できず、そのクラウドのパイプラインを開始しない | そのクラウドの CLI にサインインしていない | [VMを準備してサインインする](#vmを準備してサインインする) を行い、そのクラウド名を指定して実行する |
| ビルドが失敗する | テストまたはビルドが失敗した | ビルドのログを開き（表のリンク）、原因を直して、そのクラウドのパイプラインをもう一度実行する |
| スクリプトが `1` で終わる | パイプラインが失敗した、`WAIT_MINUTES` 内に終わらなかった、または開始を拒否された | 表を読む。ほかのクラウドは動き続ける。失敗したクラウドをもう一度実行する |

### 補足

- どのクラウドも同じイメージをビルドします。ビルドはテストと、本番の依存関係の検査を行います。
  新しい版は、そのクラウドのデータベースにマイグレーションが適用されるまで、準備完了（`/readyz`）になりません。
- パイプラインの名前は、インフラの開発環境の既定値です。
- API のデプロイのあと、インフラの構築段階 3 で、準備完了の確認と変更履歴の削除ジョブが有効になります（全体の流れ、手順 6）。

## 動作を確認する

**使うとき**：すべてのクラウドで API をデプロイしたあと。

### 基本のコマンド

1. Azure の VM で、各クラウドのフロントエンドの入口を通して確認します。`<フロントエンドのホスト>` を、そのクラウドの公開されたフロントエンドのホストに置き換えます：

   ```bash
   curl https://<フロントエンドのホスト>/api/healthz   # {"status":"ok","cloud":"<クラウド>","version":"<コミット>"}
   curl https://<フロントエンドのホスト>/api/readyz    # データベースが応答し、マイグレーション済みなら 200
   ```

   成功：`/api/healthz` の `version` がすべてのクラウドで同じになり、`/api/readyz` が `200` を返します。
2. ブラウザで、あるクラウドの公開されたフロントエンドの名前を開き、最初の利用者でログインします。ログインできるのは公開された名前だけです。
3. 本を 1 冊作成し、一覧から探して開きます。これを各クラウドで 1 回ずつ行います。
4. Azure の VM で、CLI からサインアウトします：

   ```bash
   aws logout
   gcloud auth revoke --all
   az logout
   ```

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `/api/readyz` が `503` を返す | API がデータベースに接続・ログインできない、またはそのノードにマイグレーションがない | `DB_*` の設定を確認する。そのノードで `scripts/migrate.sh` と `scripts/api-role-setup.sh` を実行する。API のログに不足しているマイグレーションが出る |
| 公開された名前でもログインできない | ログインできるのは公開されたフロントエンドの名前だけ | ブラウザで、そのクラウドの公開された名前を開く |
| 本の作成や一覧で `401` と `UNAUTHENTICATED` | セッションの期限が切れた、またはログインしていない | もう一度ログインする |
| 書き込みが `PRIMARY_UNAVAILABLE` になる | そのコンテナがプライマリのデータベースに届かない | 経路、ファイアウォール、セキュリティグループや NSG、プライベート DNS を確認する |

### 補足

- `ORIGIN_VERIFY_TOKEN` が設定されているとき、各クラウドの直接のエンドポイントは、`X-Origin-Verify` ヘッダーのないリクエストを拒否します。AWS では、直接のエンドポイントの `/healthz` と `/readyz` も `403` を返します。確認には上のフロントエンドの入口を使ってください。直接のエンドポイントで `/graphql` を呼ぶときは、ヘッダーを付けます。値はシークレットストアから取得します：

  ```bash
  curl -H "X-Origin-Verify: $ORIGIN_VERIFY_TOKEN" https://<エンドポイント>/graphql ...
  ```

  直接のエンドポイントへの `POST` には、設定されていればそのクラウドの `ALLOWED_ORIGIN` の値の `Origin` ヘッダーが必要です。クラウドに `SESSION_SECRET` があるときは、`/graphql` にセッションの Cookie も必要です：

  ```bash
  curl -H "X-Origin-Verify: $ORIGIN_VERIFY_TOKEN" -H "Origin: https://<フロントエンドのホスト>" -H "Cookie: __Host-session=<値>" -H 'content-type: application/json' -d '{"query":"{ __typename }"}' https://<エンドポイント>/graphql
  ```

- API のログで `Primary: <ノード> (epoch N)` を見ると、どのノードがプライマリかわかります。
- 書き込みの変更履歴の古い行は、インフラが作る削除ジョブが毎日削除します。スクリプトのホストで
  `scripts/journal-prune.sh` を定期実行する必要はありません。実行結果の確認や手動での削除は、
  [運用](operations.ja.md) を見てください。

## 手作業でセットアップする

**使うとき**：名前が違う、別のインフラを使うなど、特別な場合だけ。それ以外は、上の章のスクリプトを使ってください。

### 基本のコマンド

1. VM で、リポジトリのディレクトリにノードの設定ファイルを作ります：

   ```bash
   cp replication/nodes.env.sample replication/nodes.env
   ```

2. `replication/nodes.env` を編集し、各ノードの設定を書きます（下の表）。パスワードはファイルに書きません。
   このファイルは git の対象外です。
3. シェルで、各ノードのパスワードを表示せずに入力し、export します。値をコマンドラインに書かないでください：

   ```bash
   read -rsp "ノード <N> の管理者パスワード: " p; export NODE_<N>_ADMIN_PASSWORD="$p"; echo
   read -rsp "ノード <N> の API のパスワード: " p; export NODE_<N>_API_PASSWORD="$p"; echo
   read -rsp "ノード <N> のレプリケーションのパスワード: " p; export NODE_<N>_REPL_PASSWORD="$p"; echo
   ```

   ノードごとに繰り返します。
4. 次の順にスクリプトを実行します：

   ```bash
   scripts/database-create.sh     # すべてのノードに、データベース（DB_NAME）を作成
   scripts/migrate.sh             # すべてのノードにテーブルを作成
   scripts/api-role-setup.sh      # app_api を作成し、スキーマ "app" への権限を与える
   scripts/replication-setup.sh   # すべての組のノード間に、公開とサブスクリプションを作成
   scripts/switchover.sh <ノード>  # 最初のプライマリ。例：ほとんどの利用者に近いクラウド
   scripts/replication-status.sh  # 確認
   ```

   成功：状態の表示で、すべてのノードが同じプライマリ、すべてのサブスクリプションが有効、すべてのスロットが有効、
   エラーなし、と表示されます。
5. 終わったら、シェルからパスワードを消します：

   ```bash
   unset p NODE_<N>_ADMIN_PASSWORD NODE_<N>_API_PASSWORD NODE_<N>_REPL_PASSWORD
   ```

| 設定 | 値 |
| --- | --- |
| `NODE_<N>_HOST` | このホストから届くデータベースの住所 |
| `NODE_<N>_REPL_HOST` | ほかのデータベースがこのノードに接続するときの住所（`HOST` と違う場合だけ） |
| `NODE_<N>_ADMIN_USER` | インフラが作った、データベースの管理者ユーザー |
| `NODE_<N>_REPL_USER`、`NODE_<N>_API_USER` | 理由がなければ `app_repl` と `app_api` のまま |

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `password authentication failed for user "..."` | 管理者ユーザー名が違う | `NODE_<N>_ADMIN_USER` を、データベースを作成したときの名前にする。何も変わっていない |
| `database-create.sh` が、照合順序の違いで失敗する | 同じ名前のデータベースが、別の照合順序で存在する | すべてのノードで同じ照合順序にする。既定は組み込みの `C.UTF-8`（補足を見る） |
| サブスクリプションが接続できない | VPN、ポート 5432 のファイアウォールやセキュリティグループ、または `REPL_HOST` | 確認したあと、`scripts/replication-status.sh` を実行する |

### 補足

- `database-create.sh` は、各ノードのデータベースの照合順序を表示します。読み取りはそれぞれのクラウドの
  データベースから行われるため、すべてのノードで照合順序が同じである必要があります。
  データベースは PostgreSQL の組み込みロケール `C.UTF-8` で作られます。`replication/nodes.env` の
  `DB_CREATE_OPTIONS` で変えられますが、作成するときだけ使われます。このデータベースはインフラが作りません。
- どのスクリプトも、何度実行しても安全です。

## リファレンス

### コンテナの設定

各クラウドのコンテナには、次の環境変数が必要です。インフラのリポジトリが、データベースを使う各クラウドの、
CI/CD がデプロイするサービスに設定します（そこの `app/src/config/shared/apicontainer.ts`）。
すべての変数：[アーキテクチャ：リファレンス](architecture.ja.md#環境変数)、[.env.sample](../.env.sample)。

| 変数 | 値 |
| --- | --- |
| `CLOUD_ID` | `aws`、`google`、`azure` のいずれか。`NODES` のノード名と一致させる |
| `DB_HOST`、`DB_PORT`、`DB_NAME` | そのクラウドのデータベース |
| `DB_USER`、`DB_PASSWORD` | `app_api` とそのパスワード（シークレットストアから） |
| `DB_SSLMODE` | `require`、または `verify-full`（`DB_SSL_CA_FILE` と一緒に） |
| `GRAPHIQL_ENABLED` | `false` |
| `ORIGIN_VERIFY_TOKEN` | インフラの `ORIGIN_VERIFY_TOKEN`（`.env.<env>`、シークレットストアから）。フロントエンドの入口が `X-Origin-Verify` ヘッダーで送る。未設定ならチェックしない |
| `ALLOWED_ORIGIN` | フロントエンドのオリジン（例：`https://app.example.com`）。すべての `POST` が `Origin` で送る必要がある。未設定ならチェックしない |
| `SESSION_SECRET` | セッションの Cookie に署名する鍵。32 バイト以上で、すべてのクラウドで同じ値。なければ API は起動しない |
| `PEER_NODES` | ほかのノード（例：AWS では `google,azure`） |
| `DB_<NODE>_HOST`、`DB_<NODE>_PASSWORD` | `PEER_NODES` の各ノードについて、このクラウドから届くデータベースの住所（プライベート DNS 名）と、`app_api` のパスワード（`DB_PASSWORD` と同じ値） |
| `WRITE_ACK_PEERS` | `1`（既定） |

ほかの `DB_<NODE>_*` は、このクラウドの値が既定です。ノードごとに違うときだけ設定します
（例：`DB_<NODE>_SSLMODE`）。
