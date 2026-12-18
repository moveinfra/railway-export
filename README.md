# railway-export

Read a [Railway](https://railway.com) project and write down what is in it, in a form a person can read and another host can use:

- `inventory.md`: every service, what it is (app from Git, Postgres, Redis, cron job...), where its code comes from, build and start commands, public addresses, custom domains that need a DNS change, volumes with used size, buckets, and variable names
- `inventory.json`: the same data, for scripts
- `docker-compose.yml` and `.env.example`: a draft that runs the same environment somewhere else, with Railway references (`${{Postgres.DATABASE_URL}}`) turned into service hostnames and env vars

It also runs as an MCP server, so Claude or another agent can read a Railway project and plan the move with you.

**Read-only.** It only sends GraphQL queries. Nothing on Railway is created, changed, redeployed or deleted.

**Secrets stay hidden by default.** Variable names and Railway references are kept; literal values (passwords, API keys) become `••••` and end up as empty entries in `.env.example`. Use `--show-values` in the CLI if you want them in the files. The MCP server never returns values.

Built by [MoveInfra](https://moveinfra.eu), where we move companies off US clouds to EU ones. Not affiliated with Railway.

## Use

Node 20 or newer.

```sh
git clone https://github.com/moveinfra/railway-export && cd railway-export && npm install

export RAILWAY_API_TOKEN=...          # railway.com/account/tokens (account or workspace token)
node cli.mjs projects                 # ids and names
node cli.mjs export <projectId>       # writes ./railway-export-<name>/
node cli.mjs show <projectId>         # inventory to stdout (--json for JSON)
```

Options: `--env production` for one environment (default: all, PR environments skipped), `--out <dir>`, `--show-values`.

Token lookup, first found wins:

| Source | Header |
|---|---|
| `RAILWAY_API_TOKEN` (account or workspace token) | `Authorization: Bearer` |
| `RAILWAY_TOKEN` (project token, one project and environment) | `Project-Access-Token` |
| `~/.railway/config.json` after `railway login` | `Authorization: Bearer` |

## MCP server

```sh
claude mcp add -s user railway-export -e RAILWAY_API_TOKEN=... -- node /path/to/railway-export/mcp.mjs
```

| Tool | What it does |
|---|---|
| `railway_projects` | Projects the token can see |
| `railway_inventory` | One project as Markdown or JSON |
| `railway_compose` | docker-compose draft and `.env.example` for one environment |

## What the compose draft does and doesn't do

It does:
- use the plain upstream image for databases Railway runs from templates (`ghcr.io/railwayapp-templates/postgres-ssl:16` becomes `postgres:16`; same for MySQL, MariaDB, Redis/Valkey, MongoDB, MinIO, ClickHouse)
- keep volumes at the same mount paths, replicas and start commands
- resolve `${{Service.KEY}}` through the other service's variables, and `${{Service.RAILWAY_PRIVATE_DOMAIN}}` to its compose name

It doesn't:
- build your apps. Services built from Git get `build: ./<service>`; put the repo there, with a Dockerfile or the image Railpack/Nixpacks gives you
- copy data. `inventory.md` says how for each database and bucket (`pg_dump`, `mysqldump`, `rclone sync`...) and how much there is
- schedule cron services. They get `restart: "no"` and the schedule is in `inventory.md`

Treat it as a first draft for review, not a deploy file.

## Tests

```sh
npm test
```

Checks every query against Railway's live schema (no token needed for that), runs the CLI and MCP server against a fake API with a sample project, and fails if a secret from the sample shows up in any output.

## License

Apache-2.0
