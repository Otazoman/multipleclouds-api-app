# Getting started

[日本語](getting-started.ja.md)

This guide sets up the databases and the API on AWS, Google Cloud and Azure.
For the local environment, see [Local development](local-development.md). Daily
work after the setup is in [Operations](operations.md).

## Overview

| Step | What to do | Where | Chapter |
| --- | --- | --- | --- |
| 0 | Build the infrastructure at build stage 1 | Infrastructure repository ([operations](https://github.com/Otazoman/cdktn_multicloud_webinfra/blob/main/app/docs/operations.md)) | Before this guide |
| 1 | Set the same two database passwords on every cloud | Azure VM (one VM for all three clouds) | [Set the passwords](#set-the-passwords) |
| 2 | Build the infrastructure at build stage 2 (`npm run build-stage -- 2`, `cdktn deploy`) | Infrastructure repository ([operations](https://github.com/Otazoman/cdktn_multicloud_webinfra/blob/main/app/docs/operations.md)) | The Azure Container App reads the Key Vault secret set in step 1 |
| 3 | Set up the databases: a cluster, or one cloud alone | Azure VM (cluster), or each cloud's VM | [Set up a cluster](#set-up-a-cluster), [Use one cloud alone](#use-one-cloud-alone) |
| 4 | Create the first user | Asked by the step 3 script | [First user](#first-user) |
| 5 | Deploy the API | Azure VM | [Deploy the API](#deploy-the-api) |
| 6 | Build the infrastructure at build stage 3 (`npm run build-stage -- 3`, `cdktn deploy`) | Infrastructure repository ([operations](https://github.com/Otazoman/cdktn_multicloud_webinfra/blob/main/app/docs/operations.md)) | After the API is deployed (readiness checks, journal pruning jobs) |
| 7 | Check the endpoints and sign out | Azure VM, and a browser | [Verify](#verify) |

### Notes

- The clouds must already be built at build stage 1 by the infrastructure
  repository (`cdktn_multicloud_webinfra`): the network, a PostgreSQL 18
  database with logical replication, the container service and load balancer,
  the CI/CD pipeline, and the secret store.
- Step 2 must come after step 1: the Azure Container App cannot start until
  its Key Vault secret exists.
- Two topologies, set in the infrastructure (`apiContainerConfig.topology`):
  - **Cluster** (two or three clouds): the clouds share one set of data. Needs
    the site-to-site VPN and the private DNS between the clouds.
  - **Clouds alone** (`independent`): each cloud has its own data. No VPN and no
    private DNS.

## Prepare the VM and sign in

**When**: once, on the Azure VM. The Key Vault is reachable only from the Azure
VNet, so this VM is used for every step that needs all three clouds.

### Basic commands

1. On the Azure VM, install bash, `psql` 15 or later, and Node.js 24. Node.js is needed only for the first user (see [First user](#first-user)).
2. On the Azure VM, clone the repository. If it is already cloned, run `git pull` instead, then switch to the branch of the environment you set up (for example `dev`):

   ```bash
   git clone https://github.com/Otazoman/multipleclouds-api-app.git
   cd multipleclouds-api-app
   git switch dev
   ```

3. Sign in to the three CLIs, one after another:

   ```bash
   aws login --remote --region ap-northeast-1
   gcloud auth login --no-launch-browser
   gcloud config set project <project id>
   az login --use-device-code
   ```

   Success: `aws sts get-caller-identity` shows your account, and `az account show` shows your subscription.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| The CLI reports that you are not signed in | The CLI is not signed in on this VM | Sign in again (step 3) |
| The Key Vault cannot be reached | The command runs outside the Azure VNet | Run it on the Azure VM |

### Notes

- Sign out of the three CLIs when the setup is finished: see [Verify](#verify).
- If you prefer, AWS and Google Cloud steps can run from their own CloudShell or
  Cloud Shell with the same values. Azure steps must run on the Azure VM.

## Set the passwords

**When**: once, before the database setup. Run it again to change the passwords: see [Operations](operations.md#change-the-database-passwords).

### Basic commands

1. On the Azure VM, make two passwords and keep them in a password manager. Run the command twice, once for the API password and once for the replication password:

   ```bash
   openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32; echo
   ```

2. On the Azure VM, in the repository directory, run the script for each cloud, with the same two values every time:

   ```bash
   scripts/secrets-set.sh aws
   scripts/secrets-set.sh google
   scripts/secrets-set.sh azure
   ```

   | Prompt | Answer |
   | --- | --- |
   | `API password` | The API password (pasted, not shown) |
   | `Replication password` | The replication password. Press Enter to keep the current value (clouds alone do not use it) |

   Success: each script reads the values back and ends with `Done`.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| The CLI reports that you are not signed in | The CLI is not signed in on this VM | Sign in ([Prepare the VM and sign in](#prepare-the-vm-and-sign-in)) and run again |
| The Key Vault cannot be read or written | The command runs outside the Azure VNet | Run `scripts/secrets-set.sh azure` on the Azure VM |

### Notes

- The API password is one value for every database node. The replication
  password is one value too, and only a cluster uses it.
- AWS and Google Cloud can be set from their own CloudShell or Cloud Shell
  (`scripts/secrets-set.sh aws` / `google`) instead, with the same values.
  Azure must be set from the Azure VM.
- The values are not shown on the screen, in the shell history or in the
  process list. The script is safe to run again.
- Secret names default to the dev environment of the infrastructure. Override
  them in the environment when they differ: `AWS_API_SECRET`, `AWS_REPL_SECRET`,
  `GOOGLE_API_SECRET`, `GOOGLE_REPL_SECRET`, `AZURE_KEY_VAULT`, `AZURE_API_SECRET`,
  `AZURE_REPL_SECRET`, `AWS_REGION`.

## Set up a cluster

**When**: the clouds share one set of data (two or three clouds). Run this once, after the passwords are set on every cloud and the build stage 2 deploy is done.

### Basic commands

1. On the Azure VM, signed in to the three CLIs ([Prepare the VM and sign in](#prepare-the-vm-and-sign-in)), in the repository directory:

   ```bash
   scripts/cluster-setup.sh azure --primary aws
   ```

   `azure` is the cloud of this VM. `--primary aws` makes AWS the first primary.
2. Answer the prompts:

   | Prompt | Answer |
   | --- | --- |
   | `Database admin password of <node> (<user>)` | The admin password of that node, from the `.env.<env>` of the infrastructure. Not shown. Press Enter to repeat the previous node's value |
   | `Set up the cluster ... ? [y/N]` | Check the settings shown, then `y` |

3. Success: the status at the end shows the same primary and epoch on every node, every subscription enabled, every slot active, and no errors.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| The script stops and names a database that is not reachable | The VPN, the private DNS, or port 5432 in the firewall, security group or NSG | Check the network, then run the script again |
| `password authentication failed for user "..."` | The admin user name differs from the one the database was created with | Run it again with the right name, for example `NODE_AZURE_ADMIN_USER=<admin user> scripts/cluster-setup.sh azure --primary aws`. Nothing was changed |
| The private DNS names do not resolve | The infrastructure runs the cluster without private DNS | Put the line that the infrastructure's deploy printed (output `cluster-setup-hosts`) before the command (see Notes) |
| A subscription cannot connect in the status | The VPN, the firewall or security group rules for port 5432, or `REPL_HOST` | Check them, then run `scripts/replication-status.sh` |

### Notes

- The script does the following: `database-create.sh`, `migrate.sh`,
  `api-role-setup.sh`, `replication-setup.sh`, `switchover.sh <first primary>`,
  `replication-status.sh`. It connects to every database by its private DNS name
  and reads the API and replication passwords from the secret store of the VM's
  cloud. Nothing is written to a file.
- The default names are for the dev environment: `aurora-postgres.aws.inner`,
  `cloudsql-postgres.google.inner`, `postgres-prod.azure.inner`. The admin users
  are `root`, `root` and `azuredbadmin`. Override them in the environment when they
  differ: `NODES`, `NODE_<NODE>_HOST`, `NODE_<NODE>_ADMIN_USER`,
  `NODE_<NODE>_REPL_HOST`.
- Without `--primary`, the first primary is the cloud of this VM. Later runs keep
  the current primary unless `--primary` names another node (a planned switchover:
  [Operations](operations.md#move-the-primary-planned)).
- `scripts/cluster-setup.sh azure --status` only shows the status. It asks for the
  admin passwords and changes nothing. When a node is down, name only the
  reachable nodes: `NODES="aws azure" scripts/cluster-setup.sh azure --status`.
- `--force <node>` is the forced switchover when the primary is down:
  [Operations](operations.md#switch-over-when-the-primary-is-down-forced).
- Without the private DNS, put the line of the infrastructure's deploy before the
  command, and the databases reach each other by those addresses:

  ```bash
  NODE_AWS_HOST=<Aurora endpoint> NODE_GOOGLE_HOST=<Cloud SQL IP> NODE_AZURE_HOST=<Azure IP> scripts/cluster-setup.sh azure --primary aws
  ```

  If the Azure database's address changes, run it again with the new line.
- The script is safe to run again, for example for the migrations of a release.

## Use one cloud alone

**When**: a cloud runs its own API and its own database, with its own data. No VPN and no other clouds are needed.

### Basic commands

1. On the VM of that cloud (AWS: CloudShell or a VM; Google Cloud: Cloud Shell or a VM; Azure: the Azure VM), sign in to that cloud's CLI only:

   ```bash
   aws login --remote --region ap-northeast-1          # AWS
   gcloud auth login --no-launch-browser               # Google Cloud
   az login --use-device-code                          # Azure
   ```

2. Clone the repository and switch to its branch ([Prepare the VM and sign in](#prepare-the-vm-and-sign-in), step 2).
3. Run the script with the cloud of this machine:

   ```bash
   scripts/node-setup.sh aws        # google / azure on those clouds' VMs
   ```

4. Answer the prompts. The script asks only for what it cannot read from the cloud:

   | Prompt | Answer |
   | --- | --- |
   | `Database address [...]` | Press Enter to keep the value found, or type the address |
   | `Database admin user [...]` | Press Enter to keep the value found, or type the user |
   | `Database admin password` | The admin password (not shown) |
   | `API password` | Asked only when the `db-api-password` secret cannot be read (not shown) |
   | `Set up ... ? [y/N]` | `y` after checking the settings |

5. Success: the script ends with `Done: <cloud> runs alone ...`.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| The script asks for the address or the admin user | The CLI is not signed in, so the cloud's values cannot be read | Sign in (step 1), or type the values |
| The script stops because the secret still has its dummy value | `db-api-password` was not set | Run `scripts/secrets-set.sh <cloud>` ([Set the passwords](#set-the-passwords)) |
| The script fails on a name that does not exist | The infrastructure uses other names | Set the names in the environment (see Notes) and run again |

### Notes

- The script does the following: `database-create.sh`, `migrate.sh`,
  `api-role-setup.sh`, `switchover.sh <cloud>`, `replication-status.sh`, for
  this one node. No `replication/nodes.env` is needed. The temporary settings
  file has no passwords and is deleted at the end.
- Override the names when they differ: `AWS_REGION`, `AWS_DB_CLUSTER`,
  `AWS_API_SECRET`, `GOOGLE_SQL_INSTANCE`, `GOOGLE_API_SECRET`,
  `AZURE_RESOURCE_GROUP`, `AZURE_DB_SERVER`, `AZURE_KEY_VAULT`, `AZURE_API_SECRET`.
  Example: `AZURE_KEY_VAULT=multicloud-kv-001-stg scripts/node-setup.sh azure`.
- The script is safe to run again, for example for the migrations of a new release.

## First user

**When**: the database has no user yet. `cluster-setup.sh` and `node-setup.sh` ask for the first user at their end. Nothing is asked when a user already exists.

### Basic commands

1. When the setup asks, answer the prompts:

   | Prompt | Answer |
   | --- | --- |
   | `Email of the first user (Enter: skip):` | The login email (stored in lower case). Press Enter to skip |
   | `Display name:` | The name shown in the app |
   | `Password:` and `Repeat password:` | 12 to 128 characters, not shown |

2. Success: the setup ends. A wrong or short password is asked again.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| The output shows a command to run after installing Node.js | Node.js is missing or older than 24 | Install Node.js 24 on the VM, then run `scripts/cluster-setup.sh <cloud>` or `scripts/node-setup.sh <cloud>` again |

### Notes

- The database setup is complete even when Node.js is missing. Only the user is not created.
- To skip the user, press Enter at the email prompt. Run the setup again later to create one.
- Add or change other users later: [Operations](operations.md#manage-users).

## Deploy the API

**When**: after the databases are set up, and for each release. Right after the infrastructure is built, the registries are empty and no commit is new, so run each cloud's pipeline once. Later releases are a merge into the branch of the environment: [Operations](operations.md#release-a-change).

### Basic commands

1. On the Azure VM, signed in to the three CLIs, in the repository directory, run the script for all three clouds (or name some: `scripts/run-pipelines.sh aws google`):

   ```bash
   scripts/run-pipelines.sh
   ```

   Success: the script prints one result table. Its exit code is `0` only when every pipeline succeeded.
2. Start any pipeline by hand, on the branch `dev`:
   - AWS (CloudShell): `aws codebuild start-build --project-name api-service-cicd --source-version dev --region ap-northeast-1`
   - Google Cloud (Cloud Shell): `gcloud builds triggers run github-push-trigger --region=asia-northeast1 --branch=dev`
   - Azure: in Azure DevOps, open the pipeline `multicloud-api-deploy`, select **Run pipeline**, and choose the branch `dev`.

   Success: each build ends successfully. The results are emailed: Azure DevOps to the person who ran the pipeline, AWS and Google Cloud to the alert recipients (`ALERT_EMAILS` of the infrastructure).

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| Azure DevOps refuses `az login` in `run-pipelines.sh` | The script cannot sign in to Azure DevOps | Start the Azure pipeline by hand in Azure DevOps (step 2) |
| The script reports that a cloud is not signed in, and its runs are not started | The CLI of that cloud is not signed in | Sign in ([Prepare the VM and sign in](#prepare-the-vm-and-sign-in)) and run the script with that cloud's name |
| A build fails | The tests or the build failed | Open the build log (the table shows its link), fix the cause, and run that cloud's pipeline again |
| The script exits with `1` | A pipeline failed, did not finish within `WAIT_MINUTES`, or was refused | Read the table. The other clouds keep running. Run the failed clouds again |

### Notes

- Each cloud builds the same image. The build runs the tests and a check of the
  production dependencies. A new version becomes ready (`/readyz`) only after its
  migrations are applied on that cloud's database.
- The pipeline names are the defaults of the infrastructure's dev environment.
- After the API is deployed, build stage 3 of the infrastructure turns on the
  readiness checks and the journal pruning jobs (overview, step 6).

## Verify

**When**: after the API is deployed on every cloud.

### Basic commands

1. On the Azure VM, check each cloud through the frontend entry of that cloud. Replace `<frontend host>` with the cloud's public frontend host:

   ```bash
   curl https://<frontend host>/api/healthz   # {"status":"ok","cloud":"<cloud>","version":"<commit>"}
   curl https://<frontend host>/api/readyz    # 200 when the database answers and is migrated
   ```

   Success: `/api/healthz` shows the same `version` on every cloud, and `/api/readyz` returns `200`.
2. In a browser, open the public frontend name of a cloud and log in with the first user. Login works only on the public name.
3. Create a book, then find it in the list and open it. Do this once on each cloud.
4. Sign out of the CLIs on the Azure VM:

   ```bash
   aws logout
   gcloud auth revoke --all
   az logout
   ```

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `/api/readyz` returns `503` | The API cannot reach or log in to its database, or a migration is missing there | Check the `DB_*` settings. Run `scripts/migrate.sh` and `scripts/api-role-setup.sh` on that node. The API log names a missing migration |
| Login fails on the public name | Login works only on the public frontend name | Open the public name of the cloud in the browser |
| `401` with `UNAUTHENTICATED` when creating or listing books | The session has expired or you are not logged in | Log in again |
| `PRIMARY_UNAVAILABLE` on a write | The container cannot reach the primary's database | Check the routes, the firewall, the security group or NSG, and the private DNS |

### Notes

- The direct endpoints of each cloud refuse requests without the `X-Origin-Verify`
  header when `ORIGIN_VERIFY_TOKEN` is set. On AWS, `/healthz` and `/readyz` on the
  direct endpoint also return `403`. Use the frontend entry above for checks. To call
  `/graphql` on a direct endpoint, add the header; the value comes from the secret store:

  ```bash
  curl -H "X-Origin-Verify: $ORIGIN_VERIFY_TOKEN" https://<endpoint>/graphql ...
  ```

  A `POST` on a direct endpoint also needs an `Origin` header with the cloud's
  `ALLOWED_ORIGIN` value when that is set, and `/graphql` needs the session cookie
  when the cloud has `SESSION_SECRET`:

  ```bash
  curl -H "X-Origin-Verify: $ORIGIN_VERIFY_TOKEN" -H "Origin: https://<frontend host>" -H "Cookie: __Host-session=<value>" -H 'content-type: application/json' -d '{"query":"{ __typename }"}' https://<endpoint>/graphql
  ```

- In the API log, look for `Primary: <node> (epoch N)` to see which node is the primary.
- Old write-journal rows are deleted daily by the job the infrastructure creates.
  Do not schedule `scripts/journal-prune.sh` on the scripts host. To check the
  runs or prune by hand, see [Operations](operations.md).

## Set up by hand

**When**: only in special cases, such as other names or another infrastructure. Use the scripts of the chapters above otherwise.

### Basic commands

1. On the VM, in the repository directory, create the node settings file:

   ```bash
   cp replication/nodes.env.sample replication/nodes.env
   ```

2. Edit `replication/nodes.env`. Set the settings of each node (table below). Do not write passwords in the file; it is ignored by git.
3. In the shell, enter the passwords of each node without showing them, and export them. Do not put the values on the command line:

   ```bash
   read -rsp "admin password of <node>: " p; export NODE_<N>_ADMIN_PASSWORD="$p"; echo
   read -rsp "API password of <node>: " p; export NODE_<N>_API_PASSWORD="$p"; echo
   read -rsp "replication password of <node>: " p; export NODE_<N>_REPL_PASSWORD="$p"; echo
   ```

   Repeat for each node.
4. Run the scripts in this order:

   ```bash
   scripts/database-create.sh     # create the database (DB_NAME) on every node
   scripts/migrate.sh             # create the tables on every node
   scripts/api-role-setup.sh      # create app_api and grant access to schema "app"
   scripts/replication-setup.sh   # publications and subscriptions between every pair
   scripts/switchover.sh <node>   # first primary, e.g. the cloud closest to most users
   scripts/replication-status.sh  # check
   ```

   Success: the status shows the same primary on every node, every subscription enabled, every slot active, and no errors.
5. Remove the passwords from the shell when done:

   ```bash
   unset p NODE_<N>_ADMIN_PASSWORD NODE_<N>_API_PASSWORD NODE_<N>_REPL_PASSWORD
   ```

| Setting | Value |
| --- | --- |
| `NODE_<N>_HOST` | Database address reachable from this host |
| `NODE_<N>_REPL_HOST` | Address the other databases use to reach this one (only if different from `HOST`) |
| `NODE_<N>_ADMIN_USER` | Database admin user created by the infrastructure |
| `NODE_<N>_REPL_USER`, `NODE_<N>_API_USER` | Keep `app_repl` and `app_api` unless you have a reason to change them |

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `password authentication failed for user "..."` | The admin user name is wrong | Set `NODE_<N>_ADMIN_USER` to the name the database was created with. Nothing was changed |
| `database-create.sh` fails because the collations differ | The database exists with another collation | Use the same collation on every node. The default is the builtin `C.UTF-8` (see Notes) |
| A subscription cannot connect | The VPN, the firewall or security group rules for port 5432, or `REPL_HOST` | Check them, then run `scripts/replication-status.sh` |

### Notes

- `database-create.sh` prints the collation of the database on every node. Reads
  come from each cloud's own database, so every node needs the same collation.
  The database is created with PostgreSQL's builtin `C.UTF-8` locale.
  `DB_CREATE_OPTIONS` in `replication/nodes.env` changes it; it is used only when
  the database is created. The infrastructure does not create this database.
- Every script is safe to run again.

## Reference

### Container settings

Each cloud's container needs these environment variables. The infrastructure
repository sets them on the service its CI/CD deploys to
(`app/src/config/shared/apicontainer.ts` there), for the clouds whose database is
enabled. All variables: [Architecture: Reference](architecture.md#environment-variables)
and [.env.sample](../.env.sample).

| Variable | Value |
| --- | --- |
| `CLOUD_ID` | `aws`, `google` or `azure`. Must match the node name in `NODES` |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | That cloud's database |
| `DB_USER`, `DB_PASSWORD` | `app_api` and its password (from the secret store) |
| `DB_SSLMODE` | `require`, or `verify-full` with `DB_SSL_CA_FILE` |
| `GRAPHIQL_ENABLED` | `false` |
| `ORIGIN_VERIFY_TOKEN` | The `ORIGIN_VERIFY_TOKEN` of the infrastructure (`.env.<env>`, from the secret store). The frontend entries send it in the `X-Origin-Verify` header. Unset: no check |
| `ALLOWED_ORIGIN` | The frontend's origin, for example `https://app.example.com`. Every `POST` must send it in `Origin`. Unset: no check |
| `SESSION_SECRET` | Signs the session cookies. At least 32 bytes, the same in every cloud. Without it the API does not start |
| `PEER_NODES` | The other nodes, for example `google,azure` on AWS |
| `DB_<NODE>_HOST`, `DB_<NODE>_PASSWORD` | For each node in `PEER_NODES`: its database address reachable from this cloud (private DNS name), and the `app_api` password (the same value as `DB_PASSWORD`) |
| `WRITE_ACK_PEERS` | `1` (default) |

The other `DB_<NODE>_*` settings default to this cloud's values. Set them only
where a node differs (for example `DB_<NODE>_SSLMODE`).
