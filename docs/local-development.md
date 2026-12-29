# Local development

[日本語](local-development.ja.md)

This guide runs the three nodes on your own machine with Docker Compose. For
the clouds, see [Getting started](getting-started.md). The passwords in
`compose.yaml` are for these throwaway containers only.

## Set up the development environment

**When**: once on a new machine, before the other steps of this guide.

### Basic commands

1. On the host: install [mise](https://mise.jdx.dev/) and Docker with Docker Compose v2. `psql` is not needed on the host.
2. On the host, in the repository root: run `mise trust` (first time only), then `mise install node`.
   Success: `node --version` prints `v24.x`.
3. On the host: run `npm ci`. Success: it ends without errors.
4. On the host: run `npm run typecheck && npm test`. Success: no type errors, all tests pass.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `node --version` shows a version below v24 | mise is not installed or not active here | Run `mise install node` in the repository root |
| mise asks to trust the configuration | First use of `mise.toml` | Run `mise trust` |
| `npm test` fails on a migration or on `generated/schema.graphql` | `models/*.yaml` changed without generating | Run `npm run generate` and review the new files ([Model definitions](models.md)) |

### Notes

- The unit tests need no database.
- `npm run build` compiles `src/` to `dist/`.

## Start the three nodes and set up the databases

**When**: the first time, and again after `docker compose down -v`.

### Basic commands

1. On the host, in the repository root: `docker compose up -d --build`.
   Success: `docker compose ps` lists `pg-aws`, `pg-google`, `pg-azure`, `api-aws`, `api-google` and `api-azure` as running.
2. On the host, run these in order. Each command runs in the `tools` container and is safe to run again:

   ```bash
   docker compose run --rm tools scripts/database-create.sh     # database appdb on every node
   docker compose run --rm tools scripts/migrate.sh             # tables and functions on every node
   docker compose run --rm tools scripts/api-role-setup.sh      # role the API connects as
   docker compose run --rm tools scripts/replication-setup.sh   # bidirectional replication
   docker compose run --rm tools scripts/switchover.sh aws      # first primary
   docker compose run --rm tools scripts/replication-status.sh  # check
   ```

   Success: the status output shows `primary_node = aws` on every node, `enabled = t` for every subscription, `active = t` for every slot, and `0` for the error counts.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `/readyz` returns `503` | `migrate.sh` and `api-role-setup.sh` have not run yet | Run both (step 2) |
| Writes fail with `PRIMARY_UNAVAILABLE` | `switchover.sh aws` has not run yet | Run `docker compose run --rm tools scripts/switchover.sh aws` |
| Subscriptions or slots are not `t` in the status | `replication-setup.sh` has not run, or a node is stopped | Run `replication-setup.sh`, then `replication-status.sh` |

### Notes

- URLs on the host: `api-aws` is `http://localhost:8081/graphql`, `api-google` is `http://localhost:8082/graphql`, `api-azure` is `http://localhost:8083/graphql`. The PostgreSQL nodes are not published to the host.
- GraphiQL is enabled locally, so each URL above also opens the GraphQL IDE in a browser.
- The APIs pick up the primary within 5 seconds (`PRIMARY_REFRESH_INTERVAL_MS`).
- To use other passwords, set `LOCAL_ADMIN_PASSWORD`, `LOCAL_API_PASSWORD` and `LOCAL_REPL_PASSWORD` in the environment before `docker compose up`.

## Check the APIs

**When**: after the setup, to confirm writes and replication locally.

### Basic commands

1. On the host, check the `aws` API: `curl localhost:8081/healthz` (liveness) and `curl localhost:8081/readyz` (readiness).
2. Create an item through `aws`:

   ```bash
   curl -s localhost:8081/graphql -H 'content-type: application/json' \
     -d '{"query":"mutation { createItem(input: {name: \"hello\"}) { id ownerCloud version } }"}'
   ```

   Success: the response contains `id`. Copy it for the next steps.
3. Read the item through `azure` (replace `<id>`):

   ```bash
   curl -s localhost:8083/graphql -H 'content-type: application/json' \
     -d '{"query":"{ cloud item(id: \"<id>\") { name ownerCloud version } }"}'
   ```

4. Update the item through `google` with the `version` you read (here `1`):

   ```bash
   curl -s localhost:8082/graphql -H 'content-type: application/json' \
     -d '{"query":"mutation { updateItem(id: \"<id>\", version: 1, input: {name: \"updated\"}) { name version } }"}'
   ```

   Success: `version` is `2`.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `VERSION_CONFLICT` | The `version` is out of date | Read the item again and use its current `version` |
| `PRIMARY_UNAVAILABLE` | No switchover has been run yet | Run `scripts/switchover.sh aws` (see [Start the three nodes](#start-the-three-nodes-and-set-up-the-databases)) |
| The item is not found on `azure` | Reads can lag behind a write made through another node | Wait a moment and read again |

### Notes

- Writes through any API succeed; they run on the primary (`aws`).
- Error codes: [Architecture: Reference](architecture.md#errors).

## Turn on login

**When**: to try the books app with login ([Books app sample](books-app.md)).

### Basic commands

1. On the host, start the stack with a session key of at least 32 bytes:

   ```bash
   LOCAL_SESSION_SECRET=$(openssl rand -hex 32) docker compose up -d
   ```

2. On the host, create a user. `hash-password` asks for the password twice without showing it, so the password does not appear on the command line:

   ```bash
   npm run -s hash-password | docker compose run --rm -T tools scripts/user-set.sh add user@example.com "Example User"
   ```

   Success: the command reports that the user was added.
3. On the host, log in. The password is typed, not put on the command line: the request body is built from the input of `read -rs` and piped to `curl`:

   ```bash
   read -rs -p "Password: " pw; echo
   printf '{"email":"user@example.com","password":"%s"}' "$pw" \
     | curl -si -H 'content-type: application/json' -d @- localhost:8081/auth/login
   unset pw
   ```

   Success: `200` and a `Set-Cookie: __Host-session=...` header.
4. Send the cookie with a request. Copy the value of `__Host-session` from the `Set-Cookie` header of step 3:

   ```bash
   curl -s -H 'cookie: __Host-session=<value>' -H 'content-type: application/json' \
     -d '{"query":"{ books { id title } }"}' localhost:8081/graphql
   ```

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `401` with `UNAUTHENTICATED` on `/graphql` | No cookie, or the session has expired | Log in again and send the cookie (step 4) |
| `403` with `{"status": "forbidden"}` on a `POST` | `LOCAL_ALLOWED_ORIGIN` is set and the request has no `Origin` header | Add `-H 'Origin: <LOCAL_ALLOWED_ORIGIN>'` |
| `INVALID_CREDENTIALS` | Wrong email or password, or the user is disabled | Check the email and password |
| `LOCKED` with `429` | Five failed logins for this email | Wait for the `Retry-After` seconds (15 minutes at most) |

### Notes

- Login is off by default. Without `LOCAL_SESSION_SECRET`, GraphiQL works without a login.
- To use the local frontend, set `LOCAL_ALLOWED_ORIGIN=http://localhost:5173` in the same `docker compose up` command as in step 1. Then every `POST` needs that `Origin`. Log in through the frontend, or send the header yourself (`-H 'Origin: http://localhost:5173'`).
- The password is put into the JSON as it is, so do not use `"` or `\` in it.
- `curl` does not send `Secure` cookies over plain HTTP, so copy the cookie value by hand, as in step 4.
- Login and sessions: [Books app sample](books-app.md#6-users-and-login).

## Try a switchover

**When**: to practise moving the primary, or to rehearse a primary outage.

### Basic commands

Planned switchover (the primary is up). On the host:

```bash
docker compose run --rm tools scripts/switchover.sh google
```

Success: `scripts/replication-status.sh` shows `google` as the primary.

Outage of the primary:

1. On the host, stop the primary's database: `docker compose stop pg-google`.
   Writes now fail with `PRIMARY_UNAVAILABLE`.
2. On the host, switch to another node. Use `--no-deps`, so that `docker compose run` does not start the stopped database again:

   ```bash
   docker compose run --rm --no-deps tools scripts/switchover.sh --force azure
   ```

   Success: writes work again within a few seconds.
3. Before the stopped node rejoins, it must be reset and added back: see [Operations](operations.md#switch-over-when-the-primary-is-down-forced). The quickest way back to a clean local state is [Logs and cleanup](#logs-and-cleanup).

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| The stopped database starts again during the forced switchover | `docker compose run` starts the stopped dependencies | Add `--no-deps` |
| `PRIMARY_UNAVAILABLE` right after the switchover | The primary has just changed | Retry after a short wait |

### Notes

- The planned procedure for the clouds: [Operations](operations.md#move-the-primary-planned).

## Change the code

**When**: after you change code, a model or a migration.

### Basic commands

1. On the host: run `npm run typecheck && npm test`.
2. If you changed `models/*.yaml`, on the host: run `npm run generate`. Review the new migration and `generated/schema.graphql`.
3. If you added a file in `migrations/`, run the migration and the replication setup in the `tools` container:

   ```bash
   docker compose run --rm tools scripts/migrate.sh
   docker compose run --rm tools scripts/replication-setup.sh
   ```

4. On the host: rebuild and restart the APIs with `docker compose up -d --build`.
   Success: the new code and models are running (the APIs read the models at startup).

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| `npm test` fails: a migration or the printout is missing | The model changed without `npm run generate` | Run `npm run generate` and commit the YAML, migration, snapshot and printout together |
| The API still shows old fields | The containers were not rebuilt | Run `docker compose up -d --build` |

### Notes

- A new table must be in replication before the API writes to it. Logical replication does not copy DDL.
- Release a change to the clouds: [Operations](operations.md#release-a-change).

## Logs and cleanup

**When**: to read the API logs, or to start again from empty databases.

### Basic commands

1. On the host, follow the API logs: `docker compose logs -f api-aws`.
2. On the host, stop the containers and delete their volumes: `docker compose down -v`.
3. To start over, run the steps of [Start the three nodes](#start-the-three-nodes-and-set-up-the-databases) again.

### If an error occurs

| Message | Cause | Fix |
| --- | --- | --- |
| Old volumes pile up after `docker compose down` | Without `-v`, the database volumes are left behind | Run `docker compose down -v` |

### Notes

- The PostgreSQL data is stored in anonymous volumes. `down -v` removes them.
