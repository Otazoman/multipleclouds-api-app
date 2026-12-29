# Multi-Cloud API App

[日本語](README.ja.md)

A GraphQL CRUD API that runs active/active on AWS, Google Cloud and Azure.
Each cloud runs the same container with its own PostgreSQL 18 database. The
databases replicate to each other with bidirectional logical replication.
Every write goes to one primary database, and a write succeeds only after
another cloud has confirmed it.

- Node.js 24, TypeScript, GraphQL Yoga, node-postgres
- Tables and the GraphQL API are defined in YAML (`models/*.yaml`)
- Optimistic locking with `version`, idempotency keys for safe retries

## What do you want to do?

| What you want to do | Document |
| --- | --- |
| Understand the design (writes, switchover, replication) | [Architecture](docs/architecture.md) |
| Define a table or an API field | [Model definitions](docs/models.md) |
| Set up the databases and the API on the clouds | [Getting started](docs/getting-started.md) |
| Run the three nodes on your own machine with Docker | [Local development](docs/local-development.md) |
| Switch the primary, change passwords, manage users, release a change | [Operations](docs/operations.md) |
| Look up environment variables, error codes, endpoints | [Architecture: Reference](docs/architecture.md#reference) |
| Try the sample app (books, lending, login) | [Books app sample](docs/books-app.md) |

## Repository layout

| Path | Description |
| --- | --- |
| `models/` | Model definitions, one YAML file per table |
| `src/` | API source code |
| `generated/` | `schema.graphql`, written by `npm run generate` (do not edit) |
| `__tests__/` | Unit tests (Jest; no database needed) |
| `migrations/` | SQL migrations and `models.snapshot.json`, applied to every node by `scripts/migrate.sh` |
| `scripts/` | Database and operation scripts (see [Getting started](docs/getting-started.md)) |
| `replication/` | Node settings for the scripts |
| `compose.yaml` | Local environment: three PostgreSQL nodes and one API per node |
| `Dockerfile` | API container image |
| `buildspec.yml`, `cloudbuild.yaml`, `azure-pipelines.yml` | CI/CD for AWS, Google Cloud and Azure |
| `.env.sample` | Environment variables read by the API |
| `docs/` | Documentation (English and Japanese) |

## License

[MIT](LICENSE)
