# FEATURE-PLAN: multicloud_api_apps と cdktn_multicloud_webinfra の残課題

- 最終更新: 2026-12-12。**再開時は §2「次にやる順番」から。**
- このファイルには、今の状態・次にやること・残課題・今も有効な決定・注意点だけを書く。終わった課題の経緯は Git の履歴と各設計書にある（この書き換えの前の版: `git show a4cdb1d:docs/ai/FEATURE-PLAN.md`）。
- 設計書（cdktn の `app/docs/ai/`）: `feat05_frontend_design.md`（FE-01。配信と API-23 は §16）、`feat06_replication_monitoring_design.md`（API-20a）、`feat07_layout_cleanup_design.md`（ディレクトリとファイル名の整理）。削除済みの FEAT-01・03・04 の設計書は cdktn で `git show c423582^:app/docs/ai/<file>`。
- 手順: 構築・destroy・既知の問題は cdktn の `app/docs/operations.md`（英・日）。アプリ側は `docs/getting-started.md`・`docs/operations.md`。

## 1. 今の状態

**リポジトリ**

| 対象 | 状態 |
|---|---|
| アプリ（`multicloud_api_apps`） | `dev` は `a4cdb1d`（PR #11 まで。API-20a のチェックジョブとパイプライン）。`staging`・`prod`・`main` は `cfe7426`（2026-10-12）のまま。PR は #9〜#11 までマージ済み |
| cdktn（`cdktn_multicloud_webinfra`） | `main` は `a359777`（PR #10 まで）。開いている PR: #11（資料を 3 スタック構成に）、#12（FEAT-07 PR-c2。#11 の上に積んである）。PR #10 は FEAT-07 PR-c1（ファイル名の書き方の統一）。PR #1〜#9: スタックを base・backend・frontend に分割、3 クラウドの静的サイト、公開の名前（FE-01 PR1〜5）、レプリケーションの監視（API-20a）、`api-errors` を段階 3 から（API-20b、`b34b289`）、設定の整理と `src/` への移動（FEAT-07 PR-a・PR-b） |
| dev の環境 | destroy 済み。`state/dev/` の `base`・`backend` の state は空（2026-12-06）。分割後の 3 スタックの構成はまだ一度も構築していない |
| バージョン | cdktn 0.25.1、プロバイダー aws 26.0.1・azurerm 19.1.0・google 22.1.0。構成は cdktn の `app/src/config/commonsettings.ts` |

**できていること（分割前の構成で、dev で確認済み）**

- 3 クラウドのクラスタ: 書き込みはプライマリ 1 か所、読み取りは自クラウド、準同期（他ノード 1 つ以上の確定を待つ）、変更履歴と冪等キー。プライベート DNS あり・なし、VPN `haBgp`・`singleTunnel`、HTTP・HTTPS で動作。
- 切り替え（計画的・強制）、旧プライマリの初期化と復帰。DB のフェイルオーバーの後もレプリケーションが続く。API 各 2 台で同時書き込みと冪等キーが正しく動く。
- 変更履歴の削除ジョブ、アラート、証明書の自動発行と更新、NS の委任。
- 実測（東京の 3 リージョン）: クラウド間の往復 5〜6ms。書き込みはプライマリと同じクラウドから 19ms、他から 31〜38ms。

**実装済み・構築で未確認**: フロントエンド（3 クラウドの静的サイトと公開の名前）、レプリケーションの監視、`api-errors` の段階 3 化。確認の項目は §4。

## 2. 次にやる順番

1. **cdktn の PR #11（資料）と #12（FEAT-07 PR-c2）のマージ**。#12 は #11 の上に積んである（#11 のマージの後に base が `main` に変わる）
2. **FE-01 PR6 と API-23 の実装**（設計は cdktn の feat05 §16。方針決定 2026-12-12）。先に §16.6 の要決定（ヘッダーの名前など）を決める。順番は §16.5: アプリのミドルウェア（API-23a）→ cdktn backend のシークレット（API-23b）→ cdktn frontend の `/api/*` の経路（PR6a）→ 配信の ID と GitHub のプロバイダー（PR6b。依存関係の追加の承認）→ フロントエンドのリポジトリ（PR6c）。課金なし
3. **次の構築でまとめて確認**（§4）。課金あり。構築の前に Cloud SQL の名前を新しい日時に変える（§6）

## 3. 残課題（テーマ別）

優先度: P2 = 本番の前に必要、P3 = 改善。

### 3.1 構成の整理・資料（cdktn）

| ID | 優先度 | 内容 | 状態と次の一手 |
|---|---|---|---|
| FEAT07-c2 | P3 | 名前の意味の統一（入口を `orchestrator.ts` に、`crosscloud.ts` の削除、CI/CD・監視の設定名、単数と複数、未使用ファイルの削除） | 実装済み、PR #12（レビュー待ち）。決定は feat07 §11.7、実装メモは §13 |
| DOC | P3 | 3 スタック構成に合わせた資料の書き直し | 実装済み、PR #11（誤りの修正と frontend の追記）。重複の整理・長い文書の分割・日本語版の同期は対象外（必要なら別に） |
| INFRA | P3 | deploy のたびに出る差分の整理、Google のアラートの部品の型から使えない比較を外す。backend の合成マトリクスで 32 ケース中 8 ケースが合成エラー（PR-a の前から。原因は未調査） | 未着手 |

### 3.2 監視

| ID | 優先度 | 内容 | 状態と次の一手 |
|---|---|---|---|
| API-20a | P2 | レプリケーションの遅延・停止、スロットの WAL のたまり | 実装済み（2026-12-06。アプリ PR #10・#11、cdktn PR #3）。構築で確認（§4。feat06 §7） |
| API-20b | P2 | Azure の `api-errors` の誤報 | 実装済み（`api-errors` を段階 3 から。cdktn `b34b289`）。destroy の確認は §4 |
| API-20c | P2 | 台数が上限に達した | AWS は Container Insights が必要。見送り中 |
| API-20e | P2 | Google のアラートに severity がない | 軽微 |
| CERT | — | Azure の Let's Encrypt の自動更新（期限の 30 日前） | 環境を 60 日以上残したときだけ関係する。未確認 |

### 3.3 フロントエンド・セキュリティ

| ID | 優先度 | 内容 | 状態と次の一手 |
|---|---|---|---|
| FE-01 PR6 | P2 | フロントエンド用リポジトリと各クラウドへの配信（CI/CD） | 方針決定（2026-12-12、feat05 §16）: リポジトリ `multipleclouds-frontend-app` の GitHub Actions で 1 回ビルドし、OIDC で 3 クラウドへ配る。cdktn が各クラウドの ID と GitHub の environment・Variables（GitHub のプロバイダー）を作る。ブランチはバックエンドと同じ。実装は未着手（§2 の 2） |
| FE-01 残り | P3 | 公開の名前の既存ゾーン（`createZone: false`）、Azure の synth テスト、Blob の匿名読み取りを閉じる、stg・prod での `feweb` の扱い（`clouds` が環境ごとでないため `build: true` になる。feat07 §9.3） | PR6 の後か本番の構成を決めるとき |
| API-23 | P2 | API にフロントエンドからだけ届く仕組み | 方針決定（2026-12-12、feat05 §16）: フロントエンドの入口が `/api/*` を同じクラウドの API に転送して秘密のヘッダーを付け、アプリのミドルウェアがヘッダーのない要求を 403 にする（`/`・`/healthz`・`/readyz` は除く）。値は cdktn の `.env.<env>` に 1 つ。WAF は使わない。運用者はヘッダー付きで直接呼ぶ。実装は未着手（§2 の 2） |
| API-25 | P2 | WAF・レート制限 | 費用のため当面は使わない（API-23 は WAF なしの方式にした）。必要になったら Azure の入り口（§5）と一緒に再検討 |
| API-26 | P2 | 本番の DB の管理者パスワード | dev は公開されているサンプルの値（了承済み）。stg・prod では必ず変える。state は作業端末だけに置く |
| API-27 | P3 | API から DB への TLS の証明書の検証 | 今は `require`。`verify-full` と CA の配布 |
| API-28 | P3 | 作業用 VM のセキュリティグループ | AWS の VM が 3 クラウドと Cloud SQL の範囲から全ポートを受け付ける。必要なポートだけに |

### 3.4 性能・運用・環境

| ID | 優先度 | 内容 | 状態と次の一手 |
|---|---|---|---|
| API-05 | P2 | 同時の書き込みの実測 | 構築で確認（§4） |
| API-06 | P2 | 接続数の見直し | 最大の台数で Google か Azure がプライマリのとき、`max_connections = 100` への余裕は 10〜15 本（§5）。台数の上限を上げるときと本番の前に見直す |
| API-09 | P2 | 運用手順のリハーサルの残り（パスワードの変更、`--force` をクラウドで） | 構築で確認（§4） |
| ENV | P2 | stg・prod の環境 | 各アカウントの CI/CD の接続、`.env.stg`・`.env.prod`、`dev` → `staging` → `prod` → `main` への昇格（アプリは 2026-10-12 から未昇格） |

### 3.5 機能拡張

| ID | 優先度 | 内容 | 状態と次の一手 |
|---|---|---|---|
| API-10 | P3 | MySQL 対応 | 3 クラウドのマネージド MySQL で双方向の複製・確認待ち・切り替えができるかの PoC から |
| API-11 | P3 | 強制切り替えで受信が少なかったノードを、変更履歴から修復 | 今は `journal-diff.sh` で一覧にするだけ |
| API-12 | P3 | 名前付きクエリの SQL の検証（起動時か `npm run generate` 時） | 今は実行するまで分からない |

### 3.6 完了

API-01〜04、API-06（プールの分離）、API-07、API-08、API-13〜19、API-21、API-22、API-24、API-29、PR #9（`cluster-setup.sh --status`・`--force`、`buildspec.yml`）、FE-01 PR1〜5、FEAT07 PR-a・PR-b・PR-c1（cdktn PR #10）、API-20a・API-20b の実装。内容は Git の履歴と各設計書。

## 4. 次の構築で確認すること

構築が要る（課金あり）。3 スタック（`cdktn deploy base backend frontend`）で行う初めての構築。

| 確認 | 見ること | 関連 |
|---|---|---|
| 3 スタックの deploy と destroy | base → backend → frontend の順で通り、`npm run before-destroy` の後の `cdktn destroy frontend backend base` で全部消える。「Provider configuration not present」が出ず、`api-errors` が削除の対象に入る | FE-01 PR1、API-20b |
| 3 クラウドの HTTPS のクラスタ | 証明書の発行、`/readyz` が 200、死活監視が 443 で緑 | — |
| Azure の可用性テスト | `AppAvailabilityResults` に 3 地点の `Success = True` | API-20d |
| `cluster-setup.sh --force` をクラウドで | プライマリの DB を止めて、生きているクラウドの VM から実行 | API-09 |
| `buildspec.yml` | ECS のデプロイを 20 分まで待ち、ロールバックで失敗になる | PR #9 |
| パスワードの変更 | `app_api`・`app_repl` を変え、API を作り直してつながる | API-09 |
| 同時の書き込み | 毎秒 700〜800 件という上限の想定 | API-05、API-06 |
| PSA の接続 | `deletion_policy = "REMOVE_PEERING"` で、手で消さずに destroy が通る | — |
| レプリケーションの監視 | チェックジョブが 3 クラウドで 5 分ごとに動き、止めると `replication-check-failed` が鳴る。標準メトリクスのアラーム。未確認の項目は feat06 §7（`OldestReplicationSlotLag`、`pg_monitor`、閾値、費用、Azure の自動拡張） | API-20a |
| フロントエンド | 3 クラウドのサイトと公開の名前 `feweb.tohonokai.com`。重み付け（エイリアスと A の混在、ヘルスチェック）、1 クラウドを止めたときに外れるか、各証明書の発行（ACM の SAN、Google の DNS 認証を Route 53 に、Azure の lego が CNAME をたどる）、Basic SKU（課金、固定 IP、プローブ、同じサブネットに複数）、GCS を非公開で LB から読めるか。一覧は feat05 §13・§15.5 | FE-01 |

## 5. 決定事項（今も有効なもの）

| 項目 | 決定 |
|---|---|
| 書き込みの方式 | プライマリに集約。障害時は数分以内の切り替えを許容。各 API がプライマリの DB に VPN 経由で直接接続（内部 LB なし）。マネージド DB は同期レプリケーションを設定できないので、アプリ側の準同期で代替 |
| 分担 | クラウド間の複製は PostgreSQL の論理レプリケーション（VPN、5432、TLS）。アプリは書き込みの集約、確認待ち、変更履歴、冪等キー、切り替え。HTTPS はクライアントからロードバランサーまで。クラウドの中の DB の冗長化は各クラウドの機能 |
| API の構成 | cdktn の `apiContainerConfig.topology`: `cluster` か `independent`。単体から後でクラスタにすると、データが残るのは 1 つのクラウドだけ |
| キュー | トランザクションのデータには使わない。後続の処理（通知など）だけ |
| シークレット（A'） | `app_api`・`app_repl` のパスワードは全ノードで同じ値。`scripts/secrets-set.sh <cloud>` で入れる。cdktn は入れ物とダミーの値だけ。Azure Key Vault（バックエンド）は公開しない。管理者のパスワードは cdktn の `.env` と state |
| 接続数 | `DB_POOL_MAX` 4、`DB_PEER_POOL_MAX` 3。プライマリへの接続は最大約 76 本。マネージドの接続プーリングは使わない。上限を超えた書き込みは 5 秒で `PRIMARY_UNAVAILABLE`。`max_connections` は Aurora 401、Cloud SQL 100、Azure B1ms 100 |
| 変更履歴の削除 | マネージドのジョブ（`src/prune.ts`、既定 30 日）。cdktn が段階 3 で作る |
| ブランチと環境 | `dev` → dev、`staging` → stg、`prod` → prod。`main` は prod に出したコードの記録。昇格はすべて PR。hotfix は `prod` から作って `staging`・`dev` に戻す。各環境では、ブランチを進める前に DB を更新する |
| リポジトリ | 両リポジトリとも公開。作成者のメールは GitHub の noreply。アカウント ID などはコミットしない |
| cdktn の構成 | スタックは base（公開ゾーン）・backend・frontend。frontend は backend に依存しない（ゾーンを名前で探す）。コードは `app/src/`（`stacks/<stack>/`、`config/` は値だけ、`loaders/`）。ファイル名の決まりは feat07 §11.2 |
| フロントエンド | 静的サイト。AWS は CloudFront＋S3、Google はグローバル LB＋GCS、Azure は Application Gateway（検証は Basic）＋Blob。公開の名前は Route 53 の重み付けとヘルスチェック。詳細は feat05 §11 |
| Azure の入り口（バックエンド） | Front Door は保留し、Application Gateway のまま Let's Encrypt を自動更新（2026-11-01）。WAF の強化（API-25）が必要になったら、送信元 IP の扱いを確かめてから再検討 |

## 6. 構築の前に

- 手順は cdktn の `app/docs/operations.md`「環境を構築する」（段階 1〜3 の 3 回の deploy、シークレット、DB のセットアップ、パイプラインの手動実行）。
- Cloud SQL の名前を新しい日時に変える（cdktn の `app/src/config/backend/google/cloudsql/cloudsql.ts`。今は `…-2026-1101-1600`）。
- フロントエンドを作るなら: Azure のリソースグループを先に作る、Basic SKU の機能の登録（済み）、親アカウントのポリシーに `feweb` を足す（cdktn の `docs/configuration/frontend.md`「運用者の作業」）。
- 削除ジョブの確認・アラートを鳴らす・死活監視の確認のコマンドは、この書き換えの前の版の §5 にある（`git show a4cdb1d:docs/ai/FEATURE-PLAN.md`）。

## 7. 運用で分かった注意点

**構築・destroy**

- ALB の DNS 名と Cloud SQL の IP は構築のたびに変わる。確認には `cdktn output` の `api-health-urls` を使う。Azure の DB はふだん `10.2.32.4`、HA のフェイルオーバーで `.5`（プライベート DNS なしでは記録し直す）。
- 段階 3 の deploy は API のビルドの後に行う（先に行うと仮のイメージが `/readyz` に落ちる）。
- 最初の deploy で CodeBuild の `OAuthProviderException` が出ることがある（再実行で通る）。
- Google の destroy は、PSA の接続と Cloud Run のサブネット（1〜2 時間）で止まることがある。cdktn の operations の「既知の問題」。手で消したリソースが state に残ったら `terraform state rm`。
- 段階 3 でしか作らないリソースのプロバイダー（AWS の us-east-1）は、段階 1 でも定義しておく（destroy は段階 1 で合成するため）。

**シークレット・作業用 VM**

- AWS の VM では `aws login` に `--remote`。Google の VM では自分のアカウントで `gcloud auth login`。Cloud Shell では先に `gcloud config set project`。
- `cluster-setup.sh` は export 済みの `NODE_<N>_ADMIN_PASSWORD` をそのまま使う。作業の後は unset し、CLI からサインアウトする。
- SNS の購読は確認のメールを承認するまで届かない。死活監視（us-east-1）は別のトピックで、確認のメールも別。

**DB・レプリケーション**

- 管理者ユーザー: Aurora `root`、Cloud SQL `root`、Azure `azuredbadmin`。どれもスーパーユーザーではない。
- Cloud SQL と Azure の管理者はレプリケーションのスロットを削除できない。`app_repl` で削除する。
- `journal-diff.sh` は書き込みを止めてから実行する。`SINCE` は日付とタイムゾーンつき。
- 戻したノードの状態は `cluster-setup.sh` では配り直されない。最後に `switchover.sh <現在のプライマリ>`。
- Azure の HA でスロットを引き継ぐには `sync_replication_slots`・`hot_standby_feedback` とサブスクリプションの `failover = true`（常に有効）。

**監視**

- Azure の `Application Insights Smart Detection` のアクション グループは destroy で消えない。そのままにする（2026-11-23 決定）。
- `az containerapp job start --image --env-vars` は、その実行のコンテナの定義をまるごと置き換える。
- Azure の Let's Encrypt は、同じ名前の証明書が 7 日に 5 枚まで。
