# 運用

[English](operations.md)

デプロイ済みの環境を運用する手順です。やりたいことから節を探してください。

| やりたいこと | 節 |
| --- | --- |
| 書き込めない | [状態を確認する](#状態を確認する)、[プライマリが止まったときに切り替える（強制）](#プライマリが止まったときに切り替える強制) |
| 1つのクラウドが止まった | [状態を確認する](#状態を確認する)、[プライマリが止まったときに切り替える（強制）](#プライマリが止まったときに切り替える強制)、[ノードを追加する・外す・戻す](#ノードを追加する外す戻す) |
| 複製が止まった | [状態を確認する](#状態を確認する)、[複製のエラーを直す](#複製のエラーを直す) |
| プライマリを計画的に切り替える | [プライマリを切り替える（計画的）](#プライマリを切り替える計画的) |
| 強制切り替えの後に古いプライマリを戻す | [強制切り替えのあと、古いプライマリを戻す](#強制切り替えのあと古いプライマリを戻す) |
| 変更をリリースする、戻す、hotfix を出す | [変更をリリースする](#変更をリリースする) |
| DB のスキーマを変える | [DB のスキーマを変える](#db-のスキーマを変える) |
| DB のパスワードを変える | [DB のパスワードを変える](#db-のパスワードを変える) |
| 利用者を管理する | [利用者を管理する](#利用者を管理する) |
| 変更履歴を使う | [変更履歴を使う](#変更履歴を使う) |
| ログを見る、アラートに対応する | [ログとアラート](#ログとアラート) |
| 脆弱性の検査でビルドが止まった | [脆弱性の検査で止まったとき](#脆弱性の検査で止まったとき) |
| ローカル環境を作り直す | [ローカル環境を作り直す](#ローカル環境を作り直す) |

## 状態を確認する

**使うとき**: 書き込めない、複製が止まったとき。切り替えの前後。

### 基本のコマンド

1. いずれかのクラウドの VM で、そのクラウドの CLI にサインインして実行します（例は Azure）。全ノードの状態を表示します。
   ```bash
   scripts/cluster-setup.sh azure --status
   ```
   成功：ノードごとに `cluster state`、`subscriptions`、`replication slots`、`apply errors` が表示されます。管理者パスワードを聞かれますが、何も変更しません。
2. 止まっているノードがある場合は、接続できるノードだけを `NODES` に指定します。
   ```bash
   NODES="aws azure" scripts/cluster-setup.sh azure --status
   ```
3. 次の基準で読みます。

| 項目 | 正常 | 注意 |
| --- | --- | --- |
| cluster state | 全ノードで `primary_node` と `epoch` が同じ | `epoch` が小さいノードがある（補足を参照） |
| subscriptions | `enabled = t`、`latest_end_time` が最近 | 古い。パブリッシャーに接続できないか、適用ワーカーが失敗している（[複製のエラーを直す](#複製のエラーを直す)） |
| replication slots | `active = t`、`retained_wal` が小さい | `active = f` で増え続ける。相手が止まり、このノードに WAL が溜まっている（[複製のエラーを直す](#複製のエラーを直す)） |
| apply errors | 前回から増えていない（累計の回数） | 増えている（[複製のエラーを直す](#複製のエラーを直す)） |

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `Not reachable: <node>. Check the VPN, the private DNS ...` | そのノードの DB に接続できない | VPN、プライベート DNS（`getent hosts <名前>`）、ポート 5432 の許可を確認する。戻らなければ `NODES` から外す |

### 補足

- 止まったノードがプライマリでなければ、残りは読み書きを続けます。複製は止まり、どのノードでも `retained_wal` が増えます。長引くなら [ノードを追加する・外す・戻す](#ノードを追加する外す戻す) で外すことを検討します。
- 止まったノードがプライマリだった場合は、切り替えるまで書き込みが失敗します（[プライマリが止まったときに切り替える（強制）](#プライマリが止まったときに切り替える強制)）。
- `epoch` が小さいノードは、`scripts/switchover.sh <現在のプライマリ>` で揃えます。
- 直接実行するスクリプト（`scripts/replication-status.sh`、`scripts/switchover.sh`、`scripts/migrate.sh`、`scripts/journal-*.sh`、`scripts/user-set.sh`）は、`replication/nodes.env` と、export した管理者パスワードが必要です。`scripts/cluster-setup.sh` は不要です。

## プライマリを切り替える（計画的）

**使うとき**: 現在のプライマリが動いていて、メンテナンスや、利用者に近いクラウドへの移動をするとき。

### 基本のコマンド

1. [状態を確認する](#状態を確認する) で、現在のプライマリを確認します。
2. いずれかのクラウドの VM で、切り替え先を指定して実行します。
   ```bash
   scripts/cluster-setup.sh azure --primary <切り替え先>
   ```
   セットアップを最初から繰り返してから（何度行っても安全です）、プライマリを切り替えて状態を表示します。表示を確認して `y` で続けます。管理者パスワードを聞かれます。
   成功：`Done: the cluster (...) runs with primary = <切り替え先>.` が表示されます。
3. [状態を確認する](#状態を確認する) で、全ノードが同じ `primary_node` と `epoch` を示すことを確認します。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `<切り替え先> did not catch up within 60s.` | 切り替え先が旧プライマリの書き込みに追いつかなかった。旧プライマリは書き込みを止めたまま | 同じコマンドを再実行する。旧プライマリが使えないなら、強制切り替えを使う |
| `Not reachable: <node>. ...` | 計画的な切り替えには、全ノードへの接続が必要 | 接続を直す。止まったノードがあるなら、強制切り替えを使う |
| `<node>: unreachable; run this script again when it is back` | 切り替え時に接続できなかったノードがある | 戻ったら `scripts/switchover.sh <現在のプライマリ>` を実行する（`replication/nodes.env` が必要） |

### 補足

- 旧プライマリが書き込みを止めてから切り替え先が追いつくまでの約 1 秒、書き込みは `PRIMARY_UNAVAILABLE` で失敗します。待ち時間は `CATCHUP_TIMEOUT`（既定 60 秒）で変えられます。
- 最初のプライマリは `scripts/cluster-setup.sh` が設定します（[はじめに](getting-started.ja.md#クラスタをセットアップする)）。

## プライマリが止まったときに切り替える（強制）

**使うとき**: 現在のプライマリが停止している、または他のデータベースから切り離されていて、計画的な切り替えが完了しないとき。

### 基本のコマンド

1. 旧プライマリが本当に停止、または切り離されていることを確認します。
2. 止まっていないクラウドの VM で、そのクラウドの CLI にサインインして実行します。
   ```bash
   scripts/cluster-setup.sh <この VM のクラウド> --force <切り替え先>
   ```
   プライベート DNS がない VM では、deploy の出力にある `cluster-setup-hosts` の行を、このコマンドの前に付けます。
   表示を確認して `y` で続けます。接続できるノードの管理者パスワードだけを聞かれます。
   成功：`Done: <切り替え先> is the primary.` が表示されます。
3. 旧プライマリは、[強制切り替えのあと、古いプライマリを戻す](#強制切り替えのあと古いプライマリを戻す) を終えるまで戻しません。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `The target <node> is not reachable: choose a reachable node` | 切り替え先に接続できない | 接続できるノードを選ぶ |
| `<node> received more than <切り替え先>` と `Choose the node that received the most, or use --allow-behind` | 切り替え先が旧プライマリから、他のノードより少なく受け取っている。他のノードだけが確認した書き込みが欠ける | 受け取りが最も多いノードを選ぶ。やむを得ない場合だけ `--allow-behind` を付け、[強制切り替えのあと、古いプライマリを戻す](#強制切り替えのあと古いプライマリを戻す) で欠けた書き込みを確認する |
| `WARNING: <node> received less from <旧プライマリ> than <切り替え先> and miss some of its writes.` | 切り替え後、そのノードには旧プライマリの書き込みの一部が永久に欠けている | [強制切り替えのあと、古いプライマリを戻す](#強制切り替えのあと古いプライマリを戻す) の手順で、そのノードを初期化して戻す |

### 補足

- 切り替え先は、旧プライマリから最も多く受け取ったノードにします（足りなければ止まります）。接続できる各ノードで旧プライマリからのサブスクリプションを無効にするのは、未確認の書き込みが後から届いて新しいデータを上書きしないためです。
- VM がない場合は、`replication/nodes.env` を設定し、管理者パスワードを履歴に残さずに export してから、スクリプト用ホストで `scripts/switchover.sh --force <切り替え先>` を実行します。
  ```bash
  read -rsp "admin password: " p; export NODE_<N>_ADMIN_PASSWORD="$p"
  ```
- 実績（dev, 2026-12-29）：旧プライマリの DB を停止 → その API の `/readyz` が約 1 分で `503` → 公開 DNS から外れるまで約 1 分 45 秒 → `cluster-setup.sh --force` で書き込みが再開。

## 強制切り替えのあと、古いプライマリを戻す

**使うとき**: 強制切り替えの後、停止していた旧プライマリが復旧したとき。**旧プライマリをそのまま戻さないでください。** 確認されなかった書き込みを持っている可能性があります。

### 基本のコマンド

1. **全ノードで書き込みを止めます。** 各クラウドの API を停止し、この節が終わるまで再開しません。旧プライマリのサブスクリプションは新しいプライマリの書き込みを受け取り続けるため、止めないと次の手順 2 で、届いている行を「欠けている」と表示します。
2. 旧プライマリにあって他に届いていない書き込みを一覧にします（読み取りのみ）。`SINCE` には強制切り替えの直前より前の時刻を、日付とタイムゾーン付きで指定します。出力は保存します。
   ```bash
   SINCE='2026-12-29 07:30+09' scripts/journal-diff.sh <旧プライマリ> <現在のプライマリ>
   ```
3. 各書き込みを確認します。クライアントには `COMMIT_UNCONFIRMED`（または応答なし）が返っています。同じ冪等キーで再送されたものは、新しいプライマリで書き込み済みです。それ以外は内容を確認し、必要なら API から再送します。
4. 旧プライマリを初期化して戻します（[ノードを追加する・外す・戻す](#ノードを追加する外す戻す) の「外す」と「戻す」）。
5. 戻したノードに、現在のプライマリの状態を配ります。
   ```bash
   scripts/switchover.sh <現在のプライマリ>
   ```
6. 各クラウドの API を再開し、[状態を確認する](#状態を確認する) で全ノードを確認します。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `WARNING: <node> received less ... miss some of its writes.` | そのノードに欠けている書き込みがある | 手順 2 と 3 で確認し、手順 4 で初期化する |
| `replication-check-failed`（`subscription <name> is disabled`） | 強制切り替えで無効にされたサブスクリプションが残っている | 手順 4 で旧プライマリを初期化して戻す |
| クライアントに `COMMIT_UNCONFIRMED` | 切り替え時に確定を確認できなかった書き込み | 手順 2 と 3 で確認し、必要なものだけ再送する |

### 補足

- 旧プライマリの DB を起動してから、その API が公開 DNS に戻るまで約 1 分です（dev, 2026-12-29）。
- 初期化すると、そのノードにだけあった行は失われます。必要な行は、手順 2 の出力を見て先にエクスポートします。
- 旧プライマリを初期化するまで、`replication-check-failed` のメールが届き続けます。

## 複製のエラーを直す

**使うとき**: `Replication check failed` のログや `replication-check-failed` のアラートが出たとき。[状態を確認する](#状態を確認する) の `apply errors` が増えているとき。

### 基本のコマンド

1. エラーを確認します。アラートのメールと、[ログとアラート](#ログとアラート) の方法でログの `Replication check failed: <問題>` の行を見ます。
2. 下の表で原因を確認し、直します。
3. 適用エラー（`apply errors` が増えている）の場合は、そのノードのデータベースのログで内容を確認し、原因を取り除きます。テーブルや列がないなら、次を実行します。ワーカーは次の再試行で自動的に再開します。
   ```bash
   scripts/cluster-setup.sh <cloud>
   ```
4. [状態を確認する](#状態を確認する) で、`enabled = t`、`active = t`、`apply errors` がそれ以上増えないことを確認します（累計なので 0 には戻りません）。

### エラーが出た場合

| 表示（`Replication check failed:` の後） | 原因 | 対処 |
| --- | --- | --- |
| `slot <name> is not active` | 受け取る側のノードが止まっているか、接続できない | 相手ノードを状態確認で見て、復旧させる |
| `slot <name> has wal_status lost` または `unreserved` | 必要な WAL が失われている | 相手ノードを確認し、そのノードを初期化して戻す（[ノードを追加する・外す・戻す](#ノードを追加する外す戻す)） |
| `slot <name> retains <N> bytes of WAL (max <M>)` | 相手が止まり、WAL が溜まっている | 相手ノードを復旧する。戻らないなら外す |
| `subscription <name> is disabled` | 強制切り替えで旧プライマリからのサブスクリプションが無効になった | [強制切り替えのあと、古いプライマリを戻す](#強制切り替えのあと古いプライマリを戻す) |
| `subscription <name> has no apply worker running` | 適用ワーカーがない | 無効なら [強制切り替えのあと、古いプライマリを戻す](#強制切り替えのあと古いプライマリを戻す)。そうでなければ[状態を確認する](#状態を確認する) |
| `subscription <name> has never received a message` または `last received a message <N> minutes ago (max <M>)` | 受信が止まっている、または一度も受信していない | 相手ノードと接続を確認する。初回なら補足を見る |
| `Replication check failed: <接続のエラー>` | DB に接続できない | `Readiness check failed: <接続のエラー>` と同じ対処（[ログとアラート](#ログとアラート)） |

### 補足

- 確認ジョブ（`node dist/replication-check.js`）は、API のイメージで数分ごとに各ノードで動き、既定では WAL が 1 GiB（`REPLICATION_MAX_SLOT_WAL_BYTES`）を超えるか、受信が 10 分（`REPLICATION_MAX_RECEIVE_DELAY_MINUTES`）止まると失敗します。初回のビルドで、書き込みがない間も `last_msg_receipt_time` が進むことを確認します。進まない場合は、`REPLICATION_MAX_RECEIVE_DELAY_MINUTES` を大きくするか、確認を外してください。
- 適用エラーのとき、そのノードでは同じ変更を再試行し続け、以後の変更も適用されません。`ALTER SUBSCRIPTION ... SKIP` で飛ばすとその変更は失われ、データベース間に差異が残ります。修復方法を決めてから行ってください。
- AWS のアラートは、原因が直った後も ALARM のまま残ることがあります。その間の別の障害ではメールは届きません。

## 変更をリリースする

**使うとき**: コードや DB の変更を dev、stg、prod に届けるとき。hotfix と戻しもこの節です。

### 基本のコマンド

準備（clone ごとに一度。GitHub のブランチは作成済みなので、作り直さないでください）。
```bash
git clone https://github.com/Otazoman/multipleclouds-api-app.git && cd multipleclouds-api-app
git config user.email "<ID>+<ユーザー名>@users.noreply.github.com"   # 自分の GitHub の noreply アドレス
gh auth login                                                        # gh pr の操作用（端末ごとに一度）
```

1. 手元で開発し、[ローカル開発](local-development.ja.md) で確認します。
   ```bash
   git switch dev && git pull
   git switch -c feature/<name>
   npm run typecheck && npm test      # models/*.yaml を変えたら npm run generate を先に（DB 作業は下）
   ```
2. push して、dev へのプルリクエストを作ります。プルリクエストには、DB の作業（マイグレーションの有無、新しいテーブルや関数）を書きます。
   ```bash
   git push -u origin feature/<name>
   gh pr create --base dev --title "<変更内容>" --body "<理由、マイグレーション、実行するスクリプト>"
   ```
3. 環境ごとに dev、stg、prod の順に進めます（stg は `dev` → `staging`、prod は `staging` → `prod`）。各環境で次を行います。
   1. **先に DB を更新します。** その環境のいずれかのクラウドの VM（CLI にサインイン済み）で、リリースするブランチを取り出してからセットアップを実行します。マイグレーション、新しいテーブルの複製、API 用の関数を全ノードに反映します。マイグレーションがなくても、何度行っても安全です。
      ```bash
      git fetch && git switch --detach origin/<リリースするブランチ>   # 例：stg へのリリースなら origin/dev
      scripts/cluster-setup.sh <cloud>
      ```
      この手順を飛ばすと、新しい版の `/readyz` は `503` のままになります。
   2. **プルリクエストをマージします。** dev は feature のプルリクエストをマージします。stg と prod は昇格のプルリクエストを作ってマージします。
      ```bash
      gh pr merge <番号> --merge --delete-branch                                   # dev
      gh pr create --base staging --head dev --title "Release to stg" --body ""    # stg
      gh pr create --base prod --head staging --title "Release to prod" --body ""  # prod
      gh pr merge <番号> --merge
      ```
      各クラウドがイメージをビルドしてデプロイします。ビルドでテストが失敗すると止まります。
   3. **すべてのクラウドで確認します。**
      ```bash
      curl https://<endpoint>/healthz   # 3 クラウドで同じ "version"
      curl https://<endpoint>/readyz    # 200
      ```
      `ORIGIN_VERIFY_TOKEN` を設定したクラウドでは、`/graphql` などに `X-Origin-Verify` ヘッダーが必要です（ない場合は `403`）。`ALLOWED_ORIGIN`、`SESSION_SECRET` を設定したクラウドでは、`Origin`、`Cookie` も付けます。プライマリ以外の API からの書き込みも確認します（書き方は [ローカル開発](local-development.ja.md#apiを確認する)）。
      ```bash
      curl -H "X-Origin-Verify: $ORIGIN_VERIFY_TOKEN" -H 'Origin: https://<frontend>' -H 'Cookie: __Host-session=<value>' \
        -H 'content-type: application/json' -d '{"query":"{ __typename }"}' https://<endpoint>/graphql
      ```
   4. 一部のクラウドだけ失敗したら、原因を直して、そのクラウドのビルドを再実行します（[はじめに](getting-started.ja.md#apiをデプロイする)）。次の環境へ進む前に、機能、性能、ログを確認します。
4. prod の確認が済んだら、`main` に記録します（任意で tag を付けます）。
   ```bash
   gh pr create --base main --head prod --title "Released to prod" --body ""
   gh pr merge <番号> --merge
   git fetch && git tag vX.Y.Z origin/main && git push origin vX.Y.Z   # 任意
   ```

### 緊急の修正（hotfix）

```bash
git switch -c hotfix/<name> origin/prod
# ... 修正、npm run typecheck && npm test、ローカルで確認 ...
git push -u origin hotfix/<name>
gh pr create --base prod --title "Hotfix: <内容>" --body ""
```

stg で先に確認するなら、prod の前に `staging` にマージします。リリースの後は、次の昇格で修正が消えないように戻します。
```bash
gh pr create --base staging --head prod --title "Back-merge hotfix" --body ""
gh pr create --base dev --head staging --title "Back-merge hotfix" --body ""
```

### 戻す（revert）

```bash
git switch -c revert/<name> origin/<ブランチ>
git revert -m 1 <マージコミット>     # そのリリースのマージコミット
git push -u origin revert/<name>
gh pr create --base <ブランチ> --title "Revert <リリース>" --body ""
```

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `/readyz` が `503`、`Readiness check failed: migrations not applied: <バージョン>` | DB にこの版のマイグレーションが足りない。コンテナ基盤は古い版でサービスを続ける | 手順 3 の 1 を実行し、`/readyz` を確認する |
| `healthz` の `version` が 3 クラウドで違う | どこかのデプロイが終わっていない、または失敗した | 残りを待つ。失敗したクラウドは手順 3 の 4 で再実行する |
| Azure DevOps が `az login` を拒否し、`scripts/run-pipelines.sh` の Azure 部分が動かない | Azure DevOps の認証 | Azure DevOps の画面で 2 本のパイプラインを手で開始する（Run pipeline、ブランチ `dev`） |
| ビルドが `npm audit` で止まる | 本番の依存に high か critical の脆弱性がある | [脆弱性の検査で止まったとき](#脆弱性の検査で止まったとき) |

### 補足

| ブランチ | デプロイ先 | 更新の方法 |
| --- | --- | --- |
| `feature/*`、`hotfix/*` | なし | 自分で push |
| `dev` | dev 環境 | `feature/*` からのプルリクエスト |
| `staging` | stg 環境 | `dev` からのプルリクエスト |
| `prod` | prod 環境 | `staging`（または `hotfix/*`）からのプルリクエスト |
| `main` | なし（prod にリリースしたコードの記録） | `prod` からのプルリクエスト |

- `dev`、`staging`、`prod`、`main` はプルリクエストが必須で、強制 push と削除は拒否されます。`staging`、`prod`、`main` のマージ方法は **Create a merge commit** だけです（squash や rebase をすると、次の昇格でブランチの履歴が衝突します）。`/healthz` の `version` は環境ごとに違いますが、同じ環境の中では全クラウドで同じでなければなりません。
- 戻しても DB の変更は残ります（追加のみで、前の版は無視します）。修正は前のブランチ（例：`dev`）で直して、通常どおり昇格します。列やテーブルの削除は [DB のスキーマを変える](#db-のスキーマを変える) を参照してください。

## DB のスキーマを変える

**使うとき**: テーブルや列を追加、変更、削除、リネームするとき。

### 基本のコマンド

1. マイグレーションを用意します。`models/*.yaml` を変えたら `npm run generate` で生成します（[models.ja.md](models.ja.md)）。生成されない変更は、新しいファイル `migrations/NNNN_description.sql`（次の番号）を手で書きます。適用済みの可能性があるファイルは編集しません。
2. 稼働中の API と互換を保つため、テーブルや、NULL 許可か既定値付きの列を先に追加します。それを使う API は後でデプロイします。
3. いずれかのクラウドの VM で、セットアップを実行します。全ノードにマイグレーションを適用し、新しいテーブルを複製に含め、API 用の関数を反映します。
   ```bash
   scripts/cluster-setup.sh <cloud>
   ```
   成功：未適用のマイグレーションごとに `applying <version>` が表示され、最後に状態が表示されます。
4. API をデプロイします（[変更をリリースする](#変更をリリースする)）。API が書き込むテーブルは、この手順 3 の後にだけ使います。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| 新しい版の `/readyz` が `503` | マイグレーションが一部のノードに未適用 | 手順 3 を実行する |
| 複製のログに適用エラー（テーブルや列がない） | 変更を受け取ったノードに、その表や列がない | 手順 3 を実行する（[複製のエラーを直す](#複製のエラーを直す)） |
| `generate` がその変更を拒否する（列の削除、リネーム、型の変更） | ジェネレータはこれらを扱わない | 手書きのマイグレーションを作る。`npm run generate -- --baseline` などは開発者の作業で、承認が必要 |

### 補足

- ロジカル複製は DDL を複製しません。すべてのノードに、すべてのマイグレーションを適用します。
- 順番が重要です。まだないテーブルや列への変更を受け取ったノードは適用に失敗し、マイグレーションが適用されるまでそのサブスクリプションが止まります。
- 列の削除やリネームは 2 段階です。先にその列を使わない API を全環境にデプロイし、次のリリースで手書きのマイグレーションを適用します。列を使う版が動いているうちに削除すると、その版が失敗します。

## DB のパスワードを変える

**使うとき**: API 用（`app_api`）またはレプリケーション用（`app_repl`）の DB パスワードを変えるとき。

### 基本のコマンド

1. 3 つのクラウドで、それぞれのクラウドの CLI にサインインして実行します。値は入力を求められ、表示も保存もされません。
   ```bash
   scripts/secrets-set.sh aws      # Google は google、Azure は azure
   ```
   - API 用の値は必ず聞かれます。新しい値を全クラウドで同じように入力します（変えない場合は現在の値を入力）。
   - レプリケーション用の値は、変えるときだけ入力します（Enter で変更なし）。
2. いずれか 1 つのクラウドの VM で、セットアップを実行します。ロールのパスワードを設定し、サブスクリプションの接続先を更新します。管理者パスワードを聞かれます。
   ```bash
   scripts/cluster-setup.sh <cloud>
   ```
3. **すぐに**、全クラウドの API を再起動します。コンテナは起動時にシークレットを読むため、新しいデプロイが必要です。
   ```bash
   # AWS（ECS）
   aws ecs update-service --cluster main-cluster --service api-service --force-new-deployment --region ap-northeast-1 --query service.status --output text
   # Google（Cloud Run）
   gcloud run services update web-service-with-lb --region asia-northeast1 --update-labels restart=<任意の新しい値>
   # Azure（Container Apps）
   az containerapp update -n backend-api-service -g rg_multicloud --revision-suffix <新しい接尾辞> --query properties.provisioningState -o tsv
   ```
   成功：各コマンドがエラーなく終わり、API の `/readyz` が 200 を返します。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `The passwords still have their dummy value: set them on every cloud with scripts/secrets-set.sh` | シークレットがまだ初期値のまま | 全クラウドで `scripts/secrets-set.sh <cloud>` を実行する |
| `The passwords could not be read from the <cloud> secret store.` | その CLI のサインインが切れている、または権限がない | その CLI にサインインし直し、シークレットへのアクセスを確認する |
| API のログに `Readiness check failed: <接続のエラー>` | DB のパスワードを変えた後で、API はまだ古い値を使っている | 手順 3 を速やかに実行する |
| `replication-check-failed` が 1 回届く | 手順 2 と 3 の間に、新しい接続が失敗した | 1 回なら待つ。続くなら [複製のエラーを直す](#複製のエラーを直す) |

### 補足

- 手順 2 と 3 の間は、新しい DB 接続が失敗します。利用の少ない時間に、間を空けずに行ってください。
- `app_api` と `app_repl` のパスワードは全ノードで同じです。

## 利用者を管理する

**使うとき**: 利用者を追加する、パスワードを変える、利用を止める。ログインできない。`SESSION_SECRET` を変える。

### 基本のコマンド

`replication/nodes.env` を設定し、管理者パスワードを export した状態で、スクリプト用ホストのリポジトリのディレクトリから実行します。ハッシュは同じマシンで作られ、パスワードは表示もコマンドラインへの記載もされません。
```bash
npm run -s hash-password | scripts/user-set.sh add user@example.com "Example User"
npm run -s hash-password | scripts/user-set.sh update user@example.com "Example User"   # 新しいパスワード
scripts/user-set.sh disable user@example.com    # ログインもセッションの利用もできなくなる
scripts/user-set.sh enable user@example.com     # disable を元に戻す
```
成功：コマンドが終了し、警告が出ない。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `a user with this email already exists` | `add` で、既存のメールアドレスを使った | `update` を使う |
| `Not an email address: <値>` / `The display name must not be blank` | 引数が正しくない | 引数を直す |
| `warning: no other node confirmed the change within 5 seconds; ...` | 他のノードが 5 秒以内に変更を受け取らなかった | [状態を確認する](#状態を確認する) で確認する |
| `No primary found (scripts/switchover.sh)` | どのノードからもプライマリが見つからない | [プライマリを切り替える（計画的）](#プライマリを切り替える計画的) か、強制切り替え |
| ログインが `429` で、`LOCKED`（`Too many failed login attempts. Try again later.`） | 同じメールアドレスで 5 回続けて失敗した。正しいパスワードでも 15 分間拒否される | 15 分待つ（`Retry-After`）。または API のコンテナを再起動する（回数は消える） |
| どのログインも `403` で `{"status": "forbidden"}` | そのクラウドの `ALLOWED_ORIGIN` がフロントエンドのオリジンと一致しない | 完全に一致させる（例：`https://app.example.com`。パスや末尾の `/` は付けない）。`Origin` のない `POST` は拒否される |

### 補足

- 利用者が 1 人もいなければ、`scripts/cluster-setup.sh` の最後で最初の利用者を作ります。手動では `scripts/first-user.sh` を実行します。
- `update` をしても既存のセッションは切れず、期限の 8 時間まで使えます。パスワードが漏れたおそれがあるときは、先に `disable` を実行し、8 時間たってから `enable` を実行します。無効化は、変更がそのクラウドに複製されると効きます。
- ログイン失敗の回数は、クラウドごと、API のコンテナごとに別々に数えられます。API のロールは `app.users` を読めますが書けません（`scripts/api-role-setup.sh`）。

### SESSION_SECRET を変える

- 鍵は、すべてのセッションに署名します。変更すると全員がログアウトします。古い鍵で署名したセッションは新しい鍵のクラウドでは使えず、逆も同じです。
- 3 クラウドすべてに同じ新しい値（32 バイト以上）を、各クラウドのシークレットストアに設定します。すべての API を、間を空けずに順に再起動します（[DB のパスワードを変える](#db-のパスワードを変える) の手順 3 のコマンド）。
- 値を、このリポジトリのファイルやログに書かないでください。

## ノードを追加する・外す・戻す

**使うとき**: クラスタに新しいクラウドを加えるとき、長く止まったノードを外すとき、外したノードを戻すとき。以下の手順は `replication/nodes.env` と、export した管理者パスワードが必要です。

### 追加する

1. `replication/nodes.env` の `NODES` にノードを加え、`NODE_<N>_*` を設定します。
2. 新しいノードでデータベースを作り、マイグレーションを適用し、API のロールを作ります（`database-create.sh` は、照合順序が他のノードと同じかも確認します）。
   ```bash
   scripts/database-create.sh <new>
   scripts/migrate.sh <new>
   scripts/api-role-setup.sh <new>
   ```
3. **全ノードで書き込みを止めます**（API を停止）。止めないと、コピー中に書かれた行が新しいノードに入らないことがあります。
4. 既存のノードの 1 つから既存の行をコピーしつつ、サブスクリプションを作ります。
   ```bash
   SEED_FROM=<existing> scripts/replication-setup.sh
   scripts/replication-status.sh
   ```
5. 現在のプライマリを新しいノードに設定します。
   ```bash
   scripts/switchover.sh <現在のプライマリ>
   ```
6. 新しいノードにデータが入るまで待ってから（初期コピーはバックグラウンドで行われます）、API を再開します。
7. 初めてクラスタに加わるノードは、他のすべての API の `PEER_NODES` と `DB_<NODE>_*` に加えます。そのノードの API も、他のノードを `PEER_NODES` に入れてデプロイします（[変更をリリースする](#変更をリリースする)）。

### 外す

1. プライマリは外しません。先に[プライマリを切り替える（計画的）](#プライマリを切り替える計画的)で切り替えます。
2. 外すノードに接続できるなら、そのノードで、他のノードからのサブスクリプションを削除します（対応するスロットも削除されます）。
   ```sql
   DROP SUBSCRIPTION mc_sub_<other>_to_<removed>;   -- 他の各ノードについて
   ```
3. **残る各ノード**で、管理者ユーザーとして実行します。外すノードに接続できないときは、先にスロットを切り離します。
   ```sql
   ALTER SUBSCRIPTION mc_sub_<removed>_to_<this> DISABLE;
   ALTER SUBSCRIPTION mc_sub_<removed>_to_<this> SET (slot_name = NONE);
   DROP SUBSCRIPTION mc_sub_<removed>_to_<this>;
   -- 切り離されたノードは、スロットを wal_sender_timeout（1 分）の間使用中のままにすることがあるので、先に接続を終了する
   SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots
    WHERE slot_name = 'mc_sub_<this>_to_<removed>' AND active;
   ```
4. スロットを**レプリケーションのロールで**削除します。Cloud SQL と Azure の管理者は、スロットを使えません。`REPL_PASSWORD` は各クラウドのシークレットストアの `db-repl-password` の値で、画面に表示せずに読み込みます。
   ```bash
   read -rsp "replication password: " REPL_PASSWORD; echo
   PGPASSWORD="$REPL_PASSWORD" psql -h <このノードのホスト> -U app_repl -d appdb \
     -c "SELECT pg_drop_replication_slot('mc_sub_<this>_to_<removed>')"
   ```
5. `NODES` からノードを外します。

### 戻す

外したノードのデータは古く、古いサブスクリプションも残っています。初期化してから、新しいノードとして追加します。

1. 外したノードで、管理者ユーザーとして実行します。**このノードのデータを消します。** 必要な行は先にエクスポートしてください。
   ```sql
   SELECT format('ALTER SUBSCRIPTION %I DISABLE', subname)
     FROM pg_subscription WHERE subname LIKE 'mc\_sub\_%' \gexec
   SELECT format('ALTER SUBSCRIPTION %I SET (slot_name = NONE)', subname)
     FROM pg_subscription WHERE subname LIKE 'mc\_sub\_%' \gexec
   SELECT format('DROP SUBSCRIPTION %I', subname)
     FROM pg_subscription WHERE subname LIKE 'mc\_sub\_%' \gexec
   -- TRUNCATE は複製されない。パブリケーションも削除して、このノードから他へ何も届かないようにする
   DROP PUBLICATION IF EXISTS mc_pub;
   TRUNCATE app.items, app.books, app.write_journal, app.users;   -- スキーマ "app" のすべてのテーブル
   ```
2. 他のノード向けのスロットを、「外す」の手順 4 と同じく、レプリケーションのロールで削除します。
   ```bash
   PGPASSWORD="$REPL_PASSWORD" psql -h <外したノードのホスト> -U app_repl -d appdb -c \
     "SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name LIKE 'mc\_sub\_%' AND NOT active"
   ```
3. 「追加する」の手順 1 から行います。クラスタでは、手順 2〜4 を次の 1 コマンドで代えられます。初期化したノードだけがコピーされ、「別の origin のデータをコピーするかもしれない」という WARNING は想定どおりです。
   ```bash
   SEED_FROM=<現在のプライマリ> scripts/cluster-setup.sh <cloud>
   ```
4. 最後に「追加する」の手順 5 の `scripts/switchover.sh` を実行し、API を再開します。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `must be superuser or replication role to use replication slots` | Cloud SQL と Azure の管理者はスロットを削除できない | レプリケーションのロールで実行する（「外す」の手順 4） |
| `WARNING: the nodes differ; recreate the database where it differs before it holds data` | 新しいノードの照合順序が他と違う | データが入る前に、違うノードのデータベースを作り直す（`DB_CREATE_OPTIONS` を確認） |
| `replication-check-failed`（`subscription <name> has never received a message`） | 初期コピーの途中 | 完了を待つ（[複製のエラーを直す](#複製のエラーを直す)） |

### 補足

- 外したノードには、他に届いていない書き込みが残っている可能性があります。戻す前に[強制切り替えのあと、古いプライマリを戻す](#強制切り替えのあと古いプライマリを戻す)の手順で確認します。外している間、残りのノードは `retained_wal` で WAL を保持するので、ディスク使用量を監視します。

## 変更履歴を使う

**使うとき**: 強制切り替えの後に書き込みを比べるとき。古い変更履歴を削除するとき。誰が変えたかを調べるとき。

### 基本のコマンド

1. ノード `<node>` にあって `<reference>` にない書き込みを一覧にします（読み取りのみ）。`SINCE` を省くと、7 日前からの一覧になります。
   ```bash
   SINCE='2026-12-29 07:30+09' scripts/journal-diff.sh <node> <reference>
   ```
2. 古い行を手で削除します（既定は 30 日。プライマリで実行され、削除は他のノードにも複製されます）。
   ```bash
   DAYS=30 scripts/journal-prune.sh
   ```
3. Google のジョブは、Cloud Shell から手で実行できます。成功：`Execution [...] has successfully completed.` が表示されます。
   ```bash
   gcloud run jobs execute multicloud-google-journal-prune --region asia-northeast1 --wait
   ```
4. 誰が書いたかを調べます。`actor` は利用者の ID です（ログイン導入前の行は NULL）。
   ```sql
   SELECT committed_at, operation, actor, args FROM app.write_journal ORDER BY committed_at DESC LIMIT 20;
   ```

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| `No primary found (scripts/switchover.sh)`、またはログの `Journal pruning failed: No reachable primary` | どのノードからもプライマリが見えない | [状態を確認する](#状態を確認する) で確認し、切り替える |
| `DAYS must be a positive integer` | `DAYS` が 1 以上の整数ではない | 整数を指定する |
| ログの `Journal pruning failed: <理由>` | 毎日の削除ジョブが失敗した | 理由を確認する（[ログとアラート](#ログとアラート)） |

### 補足

- 毎日のジョブは、どのクラウドでも `JOURNAL_RETENTION_DAYS`（既定 30 日）より古い行を削除します。他のクラウドのジョブは何もせずに終わるので、あるクラウドが止まっていても続きます。結果は各クラウドのコンソールで確認します（`Deleted N journal rows ...`）。保持期間は冪等キーの有効期間でもあるので、クライアントが再送する期間より長くしてください。
- `journal-diff.sh` と `journal-prune.sh` は、`replication/nodes.env` と管理者パスワードが必要です。

## ログとアラート

**使うとき**: アラートのメールが届いたとき。API やジョブのエラーを調べるとき。

### 基本のコマンド

API と変更履歴のジョブは、標準出力と標準エラーにログを出します。保存先は、AWS が CloudWatch Logs の `/aws/ecs/api-service`、Google が Cloud Run のサービスとジョブの Cloud Logging、Azure が Log Analytics の `ContainerAppConsoleLogs` です。

1. AWS では、直近 20 分のレプリケーション確認の行を見ます。
   ```bash
   aws logs filter-log-events --region ap-northeast-1 --log-group-name /aws/ecs/api-service \
     --filter-pattern '"Replication check"' --start-time $(( ($(date +%s) - 1200) * 1000 )) \
     --query 'events[].message' --output text | tail -5
   ```
   Google は Cloud Logging、Azure は Log Analytics で同じ内容を検索します。`gcloud logging read` は、ホストでは `--project` がないと失敗するので、Cloud Shell で実行します。
2. AWS のアラートの状態を確認します。`OK` が正常で、`ALARM` は原因を確認します。
   ```bash
   aws cloudwatch describe-alarms --region ap-northeast-1 \
     --query "MetricAlarms[?contains(AlarmName,'replication-check')].[AlarmName,StateValue,StateUpdatedTimestamp]" --output table
   ```

### エラーが出た場合

| 表示（ログ） | 意味 | 対処 |
| --- | --- | --- |
| `Readiness check failed: migrations not applied: <バージョン>` | DB にこの版のマイグレーションが足りない。コンテナ基盤は古い版でサービスを続ける | そのクラウドのセットアップを実行する（[変更をリリースする](#変更をリリースする)） |
| `Readiness check failed: <接続のエラー>` | API が DB に接続・ログインできない | DB、`DB_*`、シークレット `db-api-password` が `app_api` のパスワードと一致するか確認する（[DB のパスワードを変える](#db-のパスワードを変える)） |
| `Idle connection to <host> failed` | あるノードへの接続が切れた（他のクラウドの障害など） | 多くは一時的。繰り返すなら状態を確認する |
| `Journal pruning failed: <理由>` | 毎日の変更履歴の削除ジョブが失敗した | [変更履歴を使う](#変更履歴を使う) |
| `Replication check failed: <問題>` | 複製の確認がこのノードの問題を見つけた | [複製のエラーを直す](#複製のエラーを直す) |
| `Replication check OK on <node>: ...`、`Primary: <node> (epoch N)` | 正常な出力（エラーではない） | 対処は不要 |
| Azure の HTML の `403` | Azure の WAF が、攻撃に見える文字列（`<script>`、SQL、`../../etc/passwd`、`$(whoami)` など）を含むリクエストを止めた | 仕様で、障害ではない。そのような文字列を送らない |

### 補足

- インフラのリポジトリが、これらのログとロードバランサーの 5xx にアラートを作り、`ALERT_EMAILS` に通知します。5xx は同じ時間帯の readiness の失敗や API のエラーと一緒に起きることが多いので、まず API のログを見てください。
- AWS のアラートは、原因が直った後も ALARM のまま残ることがあります。その間に起きた新しい障害ではメールが届かないので、メールだけでなく上のアラートの状態も確認してください。

## 脆弱性の検査で止まったとき

**使うとき**: イメージのビルドが `npm audit` で止まったとき。

イメージのビルドは `npm audit --omit=dev --audit-level=high` を実行します。本番で使う依存に high か critical の既知の脆弱性があると、どのクラウドでもデプロイの前にビルドが止まります。新しい脆弱性が公表されると、コードを変えていなくてもビルドが失敗することがあります。

### 基本のコマンド

1. 手元で確認し、直します。
   ```bash
   npm audit --omit=dev --audit-level=high
   npm audit fix    # package.json の範囲の中で更新する
   npm run typecheck && npm test
   ```
2. 変わった `package-lock.json` をコミットし、[変更をリリースする](#変更をリリースする) でリリースします。
3. 修正版がない、またはすぐ直せないときは、脆弱性の説明を読み、API に影響するかを判断します。待てると判断したら、`Dockerfile` の `AUDIT_LEVEL` を `critical` に上げる変更を PR で確認してから入れ、できるだけ早く `high` に戻します（`none` は結果を表示するだけ）。

### エラーが出た場合

| 表示 | 原因 | 対処 |
| --- | --- | --- |
| ビルドが `npm audit` で止まる | 本番の依存に既知の high か critical の脆弱性がある | 基本のコマンドの 1〜3 |
| `npm audit fix` で直らない | 修正版がない | 基本のコマンドの 3 |

### 補足

- イメージの OS のパッケージは、この検査の対象外です。AWS では、push したイメージを ECR が検査します（インフラのリポジトリで設定）。結果は ECR のコンソールに表示され、デプロイは止まりません。

## ローカル環境を作り直す

**使うとき**: ローカルの compose 環境を最初からやり直すとき。

手順は [ローカル開発](local-development.ja.md) にあります。コンテナとボリュームを削除するのは「[ログと後片付け](local-development.ja.md#ログと後片付け)」（`docker compose down -v`）、作り直してデータベースを準備するのは「[ノードを起動してデータベースを準備する](local-development.ja.md#ノードを起動してデータベースを準備する)」です。
