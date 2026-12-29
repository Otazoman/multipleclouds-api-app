# Operations

[日本語](operations.ja.md)

Operating procedures for the deployed environments. Find the section by what you want to do.

| What you want to do | Section |
| --- | --- |
| Writes fail | [Check the state](#check-the-state), [Switch over when the primary is down (forced)](#switch-over-when-the-primary-is-down-forced) |
| One cloud is down | [Check the state](#check-the-state), [Switch over when the primary is down (forced)](#switch-over-when-the-primary-is-down-forced), [Add, remove or return a node](#add-remove-or-return-a-node) |
| Replication has stopped | [Check the state](#check-the-state), [Fix replication errors](#fix-replication-errors) |
| Move the primary (planned) | [Move the primary (planned)](#move-the-primary-planned) |
| Bring the old primary back after a forced switchover | [Bring the old primary back after a forced switchover](#bring-the-old-primary-back-after-a-forced-switchover) |
| Release a change, roll it back, or ship a hotfix | [Release a change](#release-a-change) |
| Change the database schema | [Change the database schema](#change-the-database-schema) |
| Change the database passwords | [Change the database passwords](#change-the-database-passwords) |
| Manage users | [Manage users](#manage-users) |
| Use the write journal | [Use the write journal](#use-the-write-journal) |
| Read logs, respond to alerts | [Logs and alerts](#logs-and-alerts) |
| The build stopped at the vulnerability check | [When the vulnerability check stops the build](#when-the-vulnerability-check-stops-the-build) |
| Reset the local environment | [Reset the local environment](#reset-the-local-environment) |

## Check the state

**When**: Writes fail, or replication has stopped. Before and after a switchover.

### Basic commands

1. On a VM of any cloud, signed in to that cloud's CLI, run (the example uses Azure). This shows the state of all nodes.
   ```bash
   scripts/cluster-setup.sh azure --status
   ```
   Success: for each node, tables for `cluster state`, `subscriptions`, `replication slots`, and `apply errors` are printed. You are asked for the admin passwords, but nothing is changed.
2. If a node is down, put only the reachable nodes in `NODES`.
   ```bash
   NODES="aws azure" scripts/cluster-setup.sh azure --status
   ```
3. Read the tables with these criteria.

| Item | Normal | Attention |
| --- | --- | --- |
| cluster state | `primary_node` and `epoch` are the same on every node | A node has a smaller `epoch` (see the notes) |
| subscriptions | `enabled = t`, `latest_end_time` is recent | Old. The publisher cannot be reached, or the apply worker keeps failing ([Fix replication errors](#fix-replication-errors)) |
| replication slots | `active = t`, `retained_wal` is small | `active = f` and `retained_wal` keeps growing. The other side has stopped, and WAL builds up on this node ([Fix replication errors](#fix-replication-errors)) |
| apply errors | Not growing since the last check (the count is cumulative) | Growing ([Fix replication errors](#fix-replication-errors)) |

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `Not reachable: <node>. Check the VPN, the private DNS ...` | The database of that node cannot be reached | Check the VPN, the private DNS (`getent hosts <name>`), and the port 5432 rules. If it stays down, leave the node out of `NODES` |

### Notes

- If a node that is not the primary stops, the remaining nodes keep serving reads and writes. Replication to the stopped node stops, and `retained_wal` grows on every node. For a long outage, consider removing the node ([Add, remove or return a node](#add-remove-or-return-a-node)).
- If the stopped node was the primary, writes fail until a switchover ([Switch over when the primary is down (forced)](#switch-over-when-the-primary-is-down-forced)).
- A node with a smaller `epoch` is aligned with `scripts/switchover.sh <current primary>`.
- Scripts run directly (`scripts/replication-status.sh`, `scripts/switchover.sh`, `scripts/migrate.sh`, `scripts/journal-*.sh`, `scripts/user-set.sh`) need `replication/nodes.env` and the admin passwords exported. `scripts/cluster-setup.sh` does not.

## Move the primary (planned)

**When**: The current primary is running, and you move it for maintenance or to a cloud closer to the users.

### Basic commands

1. Check the current primary in [Check the state](#check-the-state).
2. On a VM of any cloud, run this with the target node.
   ```bash
   scripts/cluster-setup.sh azure --primary <target>
   ```
   It repeats the whole setup first (safe to repeat), then moves the primary and shows the state. Check the settings shown, then answer `y`. You are asked for the admin passwords.
   Success: `Done: the cluster (...) runs with primary = <target>.` is printed.
3. Check in [Check the state](#check-the-state) that every node shows the same `primary_node` and `epoch`.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `<target> did not catch up within 60s.` | The target did not catch up with the old primary's writes. The old primary stays fenced: no node accepts writes | Run the same command again. If the old primary cannot be used, use the forced switchover |
| `Not reachable: <node>. ...` | A planned switchover needs every node reachable | Fix the connection. If a node stays down, use the forced switchover |
| `<node>: unreachable; run this script again when it is back` | A node could not be reached during the switchover | When it is back, run `scripts/switchover.sh <current primary>` (needs `replication/nodes.env`) |

### Notes

- For about 1 second, from when the old primary stops accepting writes until the target catches up, writes fail with `PRIMARY_UNAVAILABLE`. The wait is set by `CATCHUP_TIMEOUT` (default 60 seconds).
- The first primary is set by `scripts/cluster-setup.sh` ([Getting started](getting-started.md#set-up-a-cluster)).

## Switch over when the primary is down (forced)

**When**: The current primary is stopped, or it is cut off from the other databases, and a planned switchover cannot complete.

### Basic commands

1. Confirm that the old primary is really stopped or cut off.
2. On a VM of a cloud that is still up, signed in to that cloud's CLI, run this.
   ```bash
   scripts/cluster-setup.sh <cloud of this VM> --force <target>
   ```
   On a VM without private DNS, put the `cluster-setup-hosts` line of the deploy output in front of this command, as in the setup.
   Check the settings shown, then answer `y`. You are asked only for the admin passwords of the reachable nodes.
   Success: `Done: <target> is the primary.` is printed.
3. Do not bring the old primary back until you have finished [Bring the old primary back after a forced switchover](#bring-the-old-primary-back-after-a-forced-switchover).

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `The target <node> is not reachable: choose a reachable node` | The target cannot be reached | Choose a reachable node |
| `<node> received more than <target>` and `Choose the node that received the most, or use --allow-behind` | The target received less from the old primary than another node. Writes confirmed only by that other node would be missing | Choose the node that received the most. Use `--allow-behind` only when you must, and check the missing writes in [Bring the old primary back after a forced switchover](#bring-the-old-primary-back-after-a-forced-switchover) |
| `WARNING: <node> received less from <old primary> than <target> and miss some of its writes.` | After the switchover, that node permanently lacks some of the old primary's writes | Reset that node and return it as in [Bring the old primary back after a forced switchover](#bring-the-old-primary-back-after-a-forced-switchover) |

### Notes

- Choose the node that received the most from the old primary (the script compares them and stops if the target is behind). On every reachable node, the subscription from the old primary is disabled, so its unconfirmed writes cannot arrive later and overwrite the new data.
- Without a VM, set `replication/nodes.env`, export each admin password without saving it in the shell history, and run `scripts/switchover.sh --force <target>` on the script host.
  ```bash
  read -rsp "admin password: " p; export NODE_<N>_ADMIN_PASSWORD="$p"
  ```
- Measured (dev, 2026-12-29): the old primary's database was stopped → its API's `/readyz` returned `503` within about 1 minute → it left the public DNS about 1 minute 45 seconds later → `cluster-setup.sh --force` → writes worked again.

## Bring the old primary back after a forced switchover

**When**: After a forced switchover, the old primary that was stopped is back. **Do not bring the old primary back as it is.** It may hold writes that were never confirmed.

### Basic commands

1. **Stop writes on every node.** Stop the API in each cloud, and do not start it again until this section is finished. The old primary's subscription keeps receiving writes from the new primary. If you do not stop writes, step 2 shows rows as "missing" even though they did arrive.
2. List the writes that the old primary has and the other nodes do not (read only). For `SINCE`, give a time before the forced switchover, with date and time zone (example). Save the output.
   ```bash
   SINCE='2026-12-29 07:30+09' scripts/journal-diff.sh <old primary> <current primary>
   ```
3. Check each listed write. Clients got `COMMIT_UNCONFIRMED` (or no answer). A write re-sent with the same idempotency key was already written on the new primary. Check the others, and send them again through the API if needed.
4. Reset the old primary and return it, using "Remove" and "Return a removed node" in [Add, remove or return a node](#add-remove-or-return-a-node).
5. Give the returned node the current primary's state.
   ```bash
   scripts/switchover.sh <current primary>
   ```
6. Start the API of each cloud again, and check every node in [Check the state](#check-the-state).

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `WARNING: <node> received less ... and miss some of its writes.` | That node lacks some writes | Check them in steps 2 and 3, and reset the node in step 4 |
| `replication-check-failed` (`subscription <name> is disabled`) | The subscription that the forced switchover disabled is still there | Reset the old primary and return it in step 4 |
| `COMMIT_UNCONFIRMED` returned to a client | The write could not be confirmed at the switchover | Check it in steps 2 and 3, and re-send only what is needed |

### Notes

- When the old primary's database starts, its API returns to the public DNS in about 1 minute (dev, 2026-12-29).
- Resetting the node deletes the rows that existed only on that node. Export the rows you need first, using the list from step 2.
- Until the old primary is reset, `replication-check-failed` mails keep arriving.

## Fix replication errors

**When**: A `Replication check failed` log line or a `replication-check-failed` alert appears, or `apply errors` in [Check the state](#check-the-state) is growing.

### Basic commands

1. Read the error: the alert mail, and the `Replication check failed: <problem>` line in the logs ([Logs and alerts](#logs-and-alerts)).
2. Find the cause in the table below and fix it.
3. For apply errors (`apply errors` is growing), check the error in the database log of that node. If a table or column is missing, run this. The worker restarts by itself at its next retry.
   ```bash
   scripts/cluster-setup.sh <cloud>
   ```
4. Check in [Check the state](#check-the-state) that `enabled = t`, `active = t`, and `apply errors` no longer grows (the count is cumulative and does not go back to 0).

### If an error occurs

| Message (after `Replication check failed:`) | Cause | Fix |
| --- | --- | --- |
| `slot <name> is not active` | The receiving node is stopped or cannot be reached | Check the other node with [Check the state](#check-the-state) and bring it back |
| `slot <name> has wal_status lost` or `unreserved` | The WAL the slot needs is gone | Check the other node. Reset this node and return it ([Add, remove or return a node](#add-remove-or-return-a-node)) |
| `slot <name> retains <N> bytes of WAL (max <M>)` | The other node has stopped, and WAL builds up | Bring the other node back. If it stays down, remove it |
| `subscription <name> is disabled` | The forced switchover disabled the subscription from the old primary | [Bring the old primary back after a forced switchover](#bring-the-old-primary-back-after-a-forced-switchover) |
| `subscription <name> has no apply worker running` | No apply worker runs | If the subscription is disabled, see [Bring the old primary back after a forced switchover](#bring-the-old-primary-back-after-a-forced-switchover). Otherwise, [Check the state](#check-the-state) |
| `subscription <name> has never received a message` or `last received a message <N> minutes ago (max <M>)` | Receiving has stopped, or nothing has been received yet | Check the connection to the other node. On a first build, see the notes |
| `Replication check failed: <connection error>` | The database cannot be reached | Same fix as `Readiness check failed: <connection error>` ([Logs and alerts](#logs-and-alerts)) |

### Notes

- The check job (`node dist/replication-check.js`) runs in the API image every few minutes on each node. By default it fails when WAL retained by a slot exceeds 1 GiB (`REPLICATION_MAX_SLOT_WAL_BYTES`), or when a subscription has received nothing for 10 minutes (`REPLICATION_MAX_RECEIVE_DELAY_MINUTES`). On a first build, check that `last_msg_receipt_time` keeps moving while no writes happen. If it does not, raise `REPLICATION_MAX_RECEIVE_DELAY_MINUTES` or turn the check off.
- On an apply error, the worker keeps retrying the same change, and no later change is applied on that node. Skipping a change with `ALTER SUBSCRIPTION ... SKIP` loses it on that node and leaves the databases different. Decide how to repair the data first.
- An AWS alarm can stay in ALARM after its cause is gone. A new fault in that time sends no mail.

## Release a change

**When**: You deliver a code or database change to dev, stg, or prod. Hotfixes and reverts are in this section too.

### Basic commands

Setup (once per clone). The GitHub branches already exist. Do not recreate them.
```bash
git clone https://github.com/Otazoman/multipleclouds-api-app.git && cd multipleclouds-api-app
git config user.email "<ID>+<user name>@users.noreply.github.com"   # your GitHub noreply address
gh auth login                                                        # for gh pr (once per terminal)
```

1. Develop locally, and check in [Local development](local-development.md).
   ```bash
   git switch dev && git pull
   git switch -c feature/<name>
   npm run typecheck && npm test      # run npm run generate first when you change models/*.yaml (database work below)
   ```
2. Push, and open a pull request to dev. Write the database work the release needs in the pull request (whether there are migrations, new tables, new functions).
   ```bash
   git push -u origin feature/<name>
   gh pr create --base dev --title "<change>" --body "<reason, migrations, scripts to run>"
   ```
3. Release to each environment in this order: dev, stg, prod (stg: `dev` → `staging`; prod: `staging` → `prod`). In each environment:
   1. **Update the database first.** On a VM of a cloud of that environment (signed in to that cloud's CLI), fetch the branch being released, and then run the setup. It applies the migrations, the replication of new tables, and the API functions to every node. It is safe to run even without migrations.
      ```bash
      git fetch && git switch --detach origin/<branch being released>   # e.g. origin/dev for a release to stg
      scripts/cluster-setup.sh <cloud>
      ```
      If you skip this, the `/readyz` of the new version stays `503`.
   2. **Merge the pull request.** For dev, merge the feature pull request. For stg and prod, open and merge a promotion pull request.
      ```bash
      gh pr merge <number> --merge --delete-branch                                   # dev
      gh pr create --base staging --head dev --title "Release to stg" --body ""      # stg
      gh pr create --base prod --head staging --title "Release to prod" --body ""    # prod
      gh pr merge <number> --merge
      ```
      Each cloud builds and deploys the image. If the tests fail in the build, it stops.
   3. **Check every cloud.**
      ```bash
      curl https://<endpoint>/healthz   # the same "version" on the 3 clouds
      curl https://<endpoint>/readyz    # 200
      ```
      On a cloud that sets `ORIGIN_VERIFY_TOKEN`, requests such as `/graphql` need the `X-Origin-Verify` header (without it, `403`). On a cloud that sets `ALLOWED_ORIGIN` or `SESSION_SECRET`, also send `Origin` or `Cookie`. Also check writes through the API of a cloud that is not the primary (how: [Local development](local-development.md#check-the-apis)).
      ```bash
      curl -H "X-Origin-Verify: $ORIGIN_VERIFY_TOKEN" -H 'Origin: https://<frontend>' -H 'Cookie: __Host-session=<value>' \
        -H 'content-type: application/json' -d '{"query":"{ __typename }"}' https://<endpoint>/graphql
      ```
   4. If only some clouds fail, fix the cause and run that cloud's build again ([Getting started](getting-started.md#deploy-the-api)). Before you go on to the next environment, check the features, the performance, and the logs.
4. When prod is verified, record the release in `main` (optional tag).
   ```bash
   gh pr create --base main --head prod --title "Released to prod" --body ""
   gh pr merge <number> --merge
   git fetch && git tag vX.Y.Z origin/main && git push origin vX.Y.Z   # optional
   ```

### Hotfix

```bash
git switch -c hotfix/<name> origin/prod
# ... fix, npm run typecheck && npm test, check locally ...
git push -u origin hotfix/<name>
gh pr create --base prod --title "Hotfix: <summary>" --body ""
```

To check in stg first, merge into `staging` before `prod`. After the release, bring the fix back so that the next promotion does not undo it.
```bash
gh pr create --base staging --head prod --title "Back-merge hotfix" --body ""
gh pr create --base dev --head staging --title "Back-merge hotfix" --body ""
```

### Rollback (revert)

```bash
git switch -c revert/<name> origin/<branch>
git revert -m 1 <merge commit>     # the merge commit of that release
git push -u origin revert/<name>
gh pr create --base <branch> --title "Revert <release>" --body ""
```

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `/readyz` returns `503`, `Readiness check failed: migrations not applied: <version>` | The database lacks this version's migrations. The container platform keeps serving with the old version | Run step 3, 1, and check `/readyz` |
| The `version` in `healthz` differs between the 3 clouds | A deployment has not finished, or failed, on some cloud | Wait for the others. Re-run the failed cloud as in step 3, 4 |
| Azure DevOps refuses `az login`, so the Azure part of `scripts/run-pipelines.sh` does not start the pipelines | Azure DevOps sign-in | Start the two pipelines by hand in Azure DevOps (Run pipeline, branch `dev`) |
| The build stops at `npm audit` | A production dependency has a high or critical vulnerability | [When the vulnerability check stops the build](#when-the-vulnerability-check-stops-the-build) |

### Notes

| Branch | Deploys to | How it is updated |
| --- | --- | --- |
| `feature/*`, `hotfix/*` | Nothing | You push it |
| `dev` | The dev environment | Pull request from `feature/*` |
| `staging` | The stg environment | Pull request from `dev` |
| `prod` | The prod environment | Pull request from `staging` (or `hotfix/*`) |
| `main` | Nothing (a record of the code in prod) | Pull request from `prod` |

- `dev`, `staging`, `prod`, and `main` require pull requests, and force pushes and deletions are refused. Only **Create a merge commit** is allowed for `staging`, `prod`, and `main` (a squash or a rebase splits the branch history, and the next promotion then conflicts). The `version` in `/healthz` differs between environments, but within one environment every cloud must show the same `version`.
- A revert keeps the database changes (they are additive, and the old version ignores them). Fix the change on the earlier branch (for example `dev`), then promote it as usual. For dropping columns or tables, see [Change the database schema](#change-the-database-schema).

## Change the database schema

**When**: You add, change, drop, or rename tables or columns.

### Basic commands

1. Prepare the migration. When you change `models/*.yaml`, generate it with `npm run generate` ([models.md](models.md)). For a change the generator does not produce, write a new file `migrations/NNNN_description.sql` by hand (the next number). Never edit a migration that may have been applied.
2. To keep the running API compatible, add tables, and columns that allow NULL or have a default, first. Deploy the API that uses them later.
3. On a VM of any cloud, run the setup. It applies the migrations to every node, adds new tables to replication, and applies the API functions.
   ```bash
   scripts/cluster-setup.sh <cloud>
   ```
   Success: `applying <version>` is printed for each migration not yet applied, and the state is shown at the end.
4. Deploy the API ([Release a change](#release-a-change)). The API may use a new table only after step 3.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `/readyz` of the new version returns `503` | A migration is not applied on some node | Run step 3 |
| An apply error in the replication log (a table or column is missing) | The node that receives the change does not have that table or column | Run step 3 ([Fix replication errors](#fix-replication-errors)) |
| `generate` refuses the change (dropping, renaming, or changing a column) | The generator does not handle these | Write a hand-made migration. `npm run generate -- --baseline` and the rest are for developers, and need approval |

### Notes

- Logical replication does not replicate DDL, so apply every migration to every node.
- The order matters. A node that receives a change for a table or column it does not have fails to apply it, and that subscription stops until the migration is applied.
- To drop or rename a column, first deploy an API that does not use it to every environment, and apply the hand-made migration in the next release. Dropping a column while a running version still uses it makes that version fail.

## Change the database passwords

**When**: You change the DB password of the API role (`app_api`) or the replication role (`app_repl`).

### Basic commands

1. On each of the 3 clouds, signed in to that cloud's CLI, run this. The values are typed when asked. They are not shown or saved.
   ```bash
   scripts/secrets-set.sh aws      # Google: google, Azure: azure
   ```
   - The API value is always asked. Type the new value on every cloud (or the current value, if it does not change).
   - The replication value is asked too. Type a new value only when it changes (Enter leaves it unchanged).
2. On a VM of one cloud, run the setup. It sets the role passwords and updates the subscriptions' connection strings. You are asked for the admin passwords.
   ```bash
   scripts/cluster-setup.sh <cloud>
   ```
3. **Right away**, restart the APIs of every cloud. The containers read the secret at start, so a new deployment is needed.
   ```bash
   # AWS (ECS)
   aws ecs update-service --cluster main-cluster --service api-service --force-new-deployment --region ap-northeast-1 --query service.status --output text
   # Google (Cloud Run)
   gcloud run services update web-service-with-lb --region asia-northeast1 --update-labels restart=<any new value>
   # Azure (Container Apps)
   az containerapp update -n backend-api-service -g rg_multicloud --revision-suffix <new suffix> --query properties.provisioningState -o tsv
   ```
   Success: each command finishes without error, and the API's `/readyz` returns 200.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `The passwords still have their dummy value: set them on every cloud with scripts/secrets-set.sh` | The secret still has its initial value | Run `scripts/secrets-set.sh <cloud>` on every cloud |
| `The passwords could not be read from the <cloud> secret store.` | That CLI's sign-in has expired, or it lacks access | Sign in to that CLI again, and check the access to the secrets |
| `Readiness check failed: <connection error>` in the API log | The DB role's password has changed, but the API still uses the old one | Run step 3 right away |
| One `replication-check-failed` mail | A new connection failed between steps 2 and 3 | If it comes once, wait. If it continues, see [Fix replication errors](#fix-replication-errors) |

### Notes

- New DB connections fail between steps 2 and 3. Do this at a quiet time, without a long gap. The `app_api` and `app_repl` passwords are the same on every node.

## Manage users

**When**: You add a user, change a password, stop a user, a user cannot log in, or you change `SESSION_SECRET`.

### Basic commands

Set `replication/nodes.env` and export the admin passwords. Then, on the script host, run this from the repository directory. The hash is made on the same machine. The password is not shown and not put on the command line.

```bash
npm run -s hash-password | scripts/user-set.sh add user@example.com "Example User"
npm run -s hash-password | scripts/user-set.sh update user@example.com "Example User"   # new password
scripts/user-set.sh disable user@example.com    # the user can no longer log in or use sessions
scripts/user-set.sh enable user@example.com     # undoes disable
```

Success: the command ends, and no warning is printed.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `a user with this email already exists` | `add` was used for an email that exists | Use `update` |
| `Not an email address: <value>` / `The display name must not be blank` | An argument is not valid | Correct the argument |
| `warning: no other node confirmed the change within 5 seconds; ...` | No other node received the change within 5 seconds | Check with [Check the state](#check-the-state) |
| `No primary found (scripts/switchover.sh)` | No node reports a primary | [Move the primary (planned)](#move-the-primary-planned), or the forced switchover |
| Login returns `429` with `LOCKED` (`Too many failed login attempts. Try again later.`) | Five failed logins in a row for the same email. Even the correct password is refused for 15 minutes | Wait 15 minutes (`Retry-After`), or restart that cloud's API container (the count is cleared) |
| Every login returns `403` with `{"status": "forbidden"}` | `ALLOWED_ORIGIN` of that cloud does not match the frontend origin | Match it exactly (for example `https://app.example.com`, with no path and no trailing `/`). A `POST` without an `Origin` header is refused |

### Notes

- If no user exists, `scripts/cluster-setup.sh` creates the first user at its end. To do it by hand, run `scripts/first-user.sh`.
- `update` does not end the user's existing sessions. They last until they expire (8 hours). If a password may have leaked, run `disable` first, wait 8 hours, and then run `enable`. A disable takes effect on a cloud once the change has replicated there.
- Failed-login counts are kept separately for each cloud and each API container. The API role can read `app.users` but cannot write it (`scripts/api-role-setup.sh`).

### Changing SESSION_SECRET

- The key signs every session. Changing it logs everyone out. A session signed with the old key does not work on a cloud with the new key, and the reverse.
- Set the same new value (32 bytes or more) in the secret store of all 3 clouds. Restart every API in turn, without a long gap (step 3 in [Change the database passwords](#change-the-database-passwords)).
- Do not write the value in a file in this repository or in a log.

## Add, remove or return a node

**When**: You add a new cloud to the cluster, remove a node that has been down for a long time, or return a removed node. The steps below need `replication/nodes.env` and the admin passwords exported.

### Add

1. Add the node to `NODES` in `replication/nodes.env`, and set `NODE_<N>_*`.
2. On the new node, create the database, apply the migrations, and create the API role. `database-create.sh` also checks that the collation matches the other nodes.
   ```bash
   scripts/database-create.sh <new>
   scripts/migrate.sh <new>
   scripts/api-role-setup.sh <new>
   ```
3. **Stop writes on every node** (stop the APIs). Otherwise rows written during the copy may not reach the new node.
4. Copy the existing rows from one existing node, and create the subscriptions.
   ```bash
   SEED_FROM=<existing> scripts/replication-setup.sh
   scripts/replication-status.sh
   ```
5. Give the new node the current primary.
   ```bash
   scripts/switchover.sh <current primary>
   ```
6. Wait until the new node has its data (the initial copy runs in the background), and then start the APIs again.
7. A node that joins the cluster for the first time is added to `PEER_NODES` and `DB_<NODE>_*` of every other API. Deploy its API with the other nodes in its `PEER_NODES` ([Release a change](#release-a-change)).

### Remove

1. Do not remove the primary. Switch over first ([Move the primary (planned)](#move-the-primary-planned)).
2. If you can reach the node to remove, delete on that node the subscriptions from the other nodes (their slots are deleted too).
   ```sql
   DROP SUBSCRIPTION mc_sub_<other>_to_<removed>;   -- for each other node
   ```
3. On **each remaining node**, as the admin user. If the node to remove cannot be reached, cut its slot first.
   ```sql
   ALTER SUBSCRIPTION mc_sub_<removed>_to_<this> DISABLE;
   ALTER SUBSCRIPTION mc_sub_<removed>_to_<this> SET (slot_name = NONE);
   DROP SUBSCRIPTION mc_sub_<removed>_to_<this>;
   -- A cut-off node can keep the slot in use for wal_sender_timeout (1 minute), so end that connection first
   SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots
    WHERE slot_name = 'mc_sub_<this>_to_<removed>' AND active;
   ```
4. Drop the slot **as the replication role**. The admin users of Cloud SQL and Azure cannot use replication slots. `REPL_PASSWORD` is the value of `db-repl-password` in the secret store of that cloud. It is read without being shown on screen.
   ```bash
   read -rsp "replication password: " REPL_PASSWORD; echo
   PGPASSWORD="$REPL_PASSWORD" psql -h <host of this node> -U app_repl -d appdb \
     -c "SELECT pg_drop_replication_slot('mc_sub_<this>_to_<removed>')"
   ```
5. Remove the node from `NODES`.

### Return

The data on a removed node is old, and its old subscriptions are still there. Reset it, then add it as a new node.

1. On the removed node, as the admin user. **This deletes the node's data.** Export the rows you need first.
   ```sql
   SELECT format('ALTER SUBSCRIPTION %I DISABLE', subname)
     FROM pg_subscription WHERE subname LIKE 'mc\_sub\_%' \gexec
   SELECT format('ALTER SUBSCRIPTION %I SET (slot_name = NONE)', subname)
     FROM pg_subscription WHERE subname LIKE 'mc\_sub\_%' \gexec
   SELECT format('DROP SUBSCRIPTION %I', subname)
     FROM pg_subscription WHERE subname LIKE 'mc\_sub\_%' \gexec
   -- TRUNCATE is not replicated. Drop the publication too, so that nothing from this node reaches the others
   DROP PUBLICATION IF EXISTS mc_pub;
   TRUNCATE app.items, app.books, app.write_journal, app.users;   -- every table in schema "app"
   ```
2. Drop the slots for the other nodes **as the replication role**, as in step 4 of "Remove".
   ```bash
   PGPASSWORD="$REPL_PASSWORD" psql -h <host of the removed node> -U app_repl -d appdb -c \
     "SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name LIKE 'mc\_sub\_%' AND NOT active"
   ```
3. Start from step 1 of "Add". In a cluster, steps 2 to 4 can be replaced by one command. Only the node that was reset is copied, and the WARNING about copying data from another origin is expected.
   ```bash
   SEED_FROM=<current primary> scripts/cluster-setup.sh <cloud>
   ```
4. Finally, run step 5 of "Add" (`scripts/switchover.sh`), and start the APIs again.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `must be superuser or replication role to use replication slots` | The admin users of Cloud SQL and Azure cannot drop a slot | Run it as the replication role (step 4 of "Remove") |
| `WARNING: the nodes differ; recreate the database where it differs before it holds data` | The collation of the new node differs from the others | Before the database holds data, recreate it where it differs (check `DB_CREATE_OPTIONS`) |
| `replication-check-failed` (`subscription <name> has never received a message`) | The initial copy is in progress | Wait until it finishes ([Fix replication errors](#fix-replication-errors)) |

### Notes

- A removed node may hold writes that the other nodes did not receive. Check them as in [Bring the old primary back after a forced switchover](#bring-the-old-primary-back-after-a-forced-switchover) before you return it. While a node is removed, the remaining nodes keep WAL for it in `retained_wal`, so watch the disk usage.

## Use the write journal

**When**: You compare writes after a forced switchover, delete old journal rows, or find out who made a change.

### Basic commands

1. List the writes that are on node `<node>` and not on `<reference>` (read only). If you omit `SINCE`, the list starts 7 days ago. Run it with the settings of [Manage users](#manage-users).
   ```bash
   SINCE='2026-12-29 07:30+09' scripts/journal-diff.sh <node> <reference>
   ```
2. Delete old rows by hand (the default is 30 days). The deletion runs on the primary only and replicates to the other nodes.
   ```bash
   DAYS=30 scripts/journal-prune.sh
   ```
3. On Google, you can run the scheduled job from Cloud Shell. Success: `Execution [...] has successfully completed.` is printed.
   ```bash
   gcloud run jobs execute multicloud-google-journal-prune --region asia-northeast1 --wait
   ```
4. Find out who wrote a change. `actor` is the user's ID (NULL for rows written before login was introduced).
   ```sql
   SELECT committed_at, operation, actor, args FROM app.write_journal ORDER BY committed_at DESC LIMIT 20;
   ```

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `No primary found (scripts/switchover.sh)`, or `Journal pruning failed: No reachable primary` in the log | No reachable node reports a primary | Check the state in [Check the state](#check-the-state), and switch over |
| `DAYS must be a positive integer` | `DAYS` is not an integer of 1 or more | Give an integer of 1 or more |
| `Journal pruning failed: <reason>` in the log | The daily pruning job failed | Check the reason ([Logs and alerts](#logs-and-alerts)) |

### Notes

- The daily job on each cloud deletes rows older than `JOURNAL_RETENTION_DAYS` (default 30 days). The jobs on the other clouds finish without doing anything, so pruning continues even if one cloud is down. Check the results in each cloud's console (`Deleted N journal rows ...`). The retention period is also how long idempotency keys work, so keep it longer than the period in which clients retry.
- `journal-diff.sh` and `journal-prune.sh` need `replication/nodes.env` and the admin passwords.

## Logs and alerts

**When**: An alert mail arrives, or you want to find out why an API or job failed.

### Basic commands

The API and the journal jobs write logs to standard output and standard error. AWS stores them in CloudWatch Logs `/aws/ecs/api-service`, Google in Cloud Logging for the Cloud Run services and jobs, and Azure in the Log Analytics table `ContainerAppConsoleLogs`.

1. On AWS, look at the replication check lines of the last 20 minutes.
   ```bash
   aws logs filter-log-events --region ap-northeast-1 --log-group-name /aws/ecs/api-service \
     --filter-pattern '"Replication check"' --start-time $(( ($(date +%s) - 1200) * 1000 )) \
     --query 'events[].message' --output text | tail -5
   ```
   On Google, search the same content in Cloud Logging; on Azure, in Log Analytics. `gcloud logging read` fails on a host without `--project`, so run it in Cloud Shell.
2. Check the state of the AWS alarm. `OK` is normal, and for `ALARM`, check the cause.
   ```bash
   aws cloudwatch describe-alarms --region ap-northeast-1 \
     --query "MetricAlarms[?contains(AlarmName,'replication-check')].[AlarmName,StateValue,StateUpdatedTimestamp]" --output table
   ```

### If an error occurs

| Message (log) | Meaning | Fix |
| --- | --- | --- |
| `Readiness check failed: migrations not applied: <version>` | The database lacks this version's migrations. The container platform keeps serving with the old version | Run the setup on that cloud ([Release a change](#release-a-change)) |
| `Readiness check failed: <connection error>` | The API cannot connect to or log in to the database | Check that the DB, `DB_*`, and the secret `db-api-password` match the `app_api` password ([Change the database passwords](#change-the-database-passwords)) |
| `Idle connection to <host> failed` | A connection to a node was lost (for example, a failure on another cloud) | Usually temporary. If it repeats, check the state |
| `Journal pruning failed: <reason>` | The daily journal pruning job failed | [Use the write journal](#use-the-write-journal) |
| `Replication check failed: <problem>` | The replication check found a problem on this node | [Fix replication errors](#fix-replication-errors) |
| `Replication check OK on <node>: ...`, `Primary: <node> (epoch N)` | Normal output (not an error) | No action |
| `403` with an HTML body (Azure) | The Azure WAF blocked a request that contains text that looks like an attack (`<script>`, SQL, `../../etc/passwd`, `$(whoami)`, and so on) | By design, not a fault. Do not send such text |

### Notes

- The infrastructure repository creates alarms for these logs and for the load balancer's 5xx, and they notify `ALERT_EMAILS`. 5xx errors often come with readiness failures or API errors in the same period, so check the API logs first.
- An AWS alarm can stay in ALARM after its cause is gone, and a new fault in that time sends no mail, so check the alarm state above as well.

## When the vulnerability check stops the build

**When**: The image build stops at `npm audit`.

The image build runs `npm audit --omit=dev --audit-level=high`. If a production dependency has a known vulnerability of high or critical severity, the build stops before deployment on every cloud. When a new vulnerability is published, a build can fail even though no code changed.

### Basic commands

1. Check and fix it locally.
   ```bash
   npm audit --omit=dev --audit-level=high
   npm audit fix    # updates within the ranges in package.json
   npm run typecheck && npm test
   ```
2. Commit the changed `package-lock.json`, and release it in [Release a change](#release-a-change).
3. If no fixed version exists, or you cannot fix it right away, read the description of the vulnerability and decide whether the API is affected. If you decide you can wait, a PR that raises `AUDIT_LEVEL` in the `Dockerfile` to `critical` (`none` only shows the results) can be reviewed and merged. Set it back to `high` as soon as possible.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| The build stops at `npm audit` | A production dependency has a known high or critical vulnerability | Steps 1 to 3 of the basic commands |
| `npm audit fix` does not resolve it | No fixed version exists | Step 3 of the basic commands |

### Notes

- Packages of the image's OS are not checked by this step. On AWS, ECR scans the pushed image (set up in the infrastructure repository). Its results appear in the ECR console, and the deployment does not stop.

## Reset the local environment

**When**: You want to start the local compose environment again from scratch.

The steps are in [Local development](local-development.md). Deleting the containers and volumes is in [Logs and cleanup](local-development.md#logs-and-cleanup) (`docker compose down -v`), and building again and preparing the databases is in [Start the three nodes and set up the databases](local-development.md#start-the-three-nodes-and-set-up-the-databases).
