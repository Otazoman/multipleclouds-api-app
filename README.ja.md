# マルチクラウド API アプリ

[English](README.md)

AWS、Google Cloud、Azure で **アクティブ/アクティブ** に動く GraphQL の CRUD API です。
各クラウドで同じコンテナが動き、それぞれ自分の PostgreSQL 18 のデータベースを使います。
データベースどうしは双方向の論理レプリケーションで複製されます。書き込みはすべて 1 つの
プライマリのデータベースに行われ、別のクラウドが確認するまで成功になりません。

- Node.js 24、TypeScript、GraphQL Yoga、node-postgres
- テーブルと GraphQL の API は YAML で定義します（`models/*.yaml`）
- `version` による楽観的ロック。安全な再送のための冪等キー

## やりたいこと → 文書

| やりたいこと | 文書 |
| --- | --- |
| 設計を理解する（書き込み、切り替え、レプリケーション） | [アーキテクチャ](docs/architecture.ja.md) |
| テーブルや API の項目を定義・変更する | [モデル定義](docs/models.ja.md) |
| クラウドにデータベースと API をセットアップする | [はじめに](docs/getting-started.ja.md) |
| Docker で 3 つのノードを自分のマシンで動かす | [ローカル開発](docs/local-development.ja.md) |
| プライマリを切り替える、パスワードを変える、利用者を管理する、変更をリリースする | [運用](docs/operations.ja.md) |
| 環境変数、エラーコード、エンドポイントを調べる | [アーキテクチャ：リファレンス](docs/architecture.ja.md#リファレンス) |
| サンプルアプリ（本、貸し出し、ログイン）を試す | [書籍管理アプリのサンプル](docs/books-app.ja.md) |

## リポジトリの構成

| パス | 内容 |
| --- | --- |
| `models/` | モデル定義。テーブルごとに 1 つの YAML ファイル |
| `src/` | API のソースコード |
| `generated/` | `npm run generate` が書く `schema.graphql`（手で編集しない） |
| `__tests__/` | ユニットテスト（Jest。データベース不要） |
| `migrations/` | SQL のマイグレーションと `models.snapshot.json`。`scripts/migrate.sh` がすべてのノードに適用 |
| `scripts/` | データベースと運用のスクリプト（[はじめに](docs/getting-started.ja.md) を参照） |
| `replication/` | スクリプト用のノードの設定 |
| `compose.yaml` | ローカル環境：PostgreSQL のノード 3 つと、ノードごとの API 1 つ |
| `Dockerfile` | API のコンテナイメージ |
| `buildspec.yml`、`cloudbuild.yaml`、`azure-pipelines.yml` | AWS、Google Cloud、Azure の CI/CD |
| `.env.sample` | API が読む環境変数 |
| `docs/` | ドキュメント（英語と日本語） |

## ライセンス

[MIT](LICENSE)
