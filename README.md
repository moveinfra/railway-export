# railway-export

[![npm](https://img.shields.io/npm/v/railway-export)](https://www.npmjs.com/package/railway-export) [![test](https://github.com/moveinfra/railway-export/actions/workflows/test.yml/badge.svg)](https://github.com/moveinfra/railway-export/actions/workflows/test.yml)

Read a [Railway](https://railway.com) project and write down what is in it, in a form a person can read and another host can use:

- `inventory.md`: every service, what it is (app from Git, Postgres, Redis, cron job...), where its code comes from, build and start commands, public addresses, custom domains that need a DNS change, volumes with used size, buckets, and variable names
- `inventory.json`: the same data, for scripts
- `docker-compose.yml` and `.env.example`: a draft that runs the same environment somewhere else, with Railway references (`${{Postgres.DATABASE_URL}}`) turned into service hostnames and env vars
- `terraform/`: the project as Terraform for the [Railway provider](https://registry.terraform.io/providers/terraform-community-providers/railway/latest), with `import` blocks, so `terraform plan` shows whether the export matches what runs. Secrets become sensitive variables

It also runs as an MCP server, so Claude or another agent can read a Railway project and plan the move with you.

**Read-only.** It only sends GraphQL queries. Nothing on Railway is created, changed, redeployed or deleted.

**Secrets stay hidden by default.** Variable names and Railway references are kept. Plain settings are shown when the value has a shape no credential has (a port number, `true`, `production`, a file path) and the name doesn't sound secret. Everything else becomes `••••` and ends up as an empty entry in `.env.example`. Use `--show-values` in the CLI if you want them in the files. The MCP server has no such option, so hidden values never reach the agent.

Built by [MoveInfra](https://moveinfra.eu), where we move companies off US clouds to EU ones. Not affiliated with Railway.

One of a family of exporters with the same output format ([moveinfra.inventory/v1](https://github.com/moveinfra/paas-export-core/blob/main/FORMAT.md)): Railway, Heroku, Render, Fly.io, DigitalOcean App Platform, Supabase, Vercel, Netlify. See [paas-export-core](https://github.com/moveinfra/paas-export-core).

## Use

Node 20 or newer.

```sh
export RAILWAY_API_TOKEN=...               # railway.com/account/tokens (account or workspace token)
npx railway-export projects                # ids and names
npx railway-export export <projectId>      # writes ./railway-export-<name>/
npx railway-export show <projectId>        # inventory to stdout (--json for JSON)
```

Options: `--env production` for one environment (default: all, PR environments skipped), `--out <dir>`, `--show-values`.

Token lookup, first found wins:

| Source | Header |
|---|---|
| `RAILWAY_API_TOKEN` (account or workspace token) | `Authorization: Bearer` |
| `RAILWAY_TOKEN` (project token, one project and environment) | `Project-Access-Token` |
| `~/.railway/config.json` after `railway login` | `Authorization: Bearer` |

## MCP server

Listed in the [MCP registry](https://registry.modelcontextprotocol.io) as `io.github.moveinfra/railway-export`.

```sh
claude mcp add -s user railway-export -e RAILWAY_API_TOKEN=... -- npx -y railway-export mcp
```

Claude Desktop, Cursor and other clients:

```json
{
  "mcpServers": {
    "railway-export": {
      "command": "npx",
      "args": ["-y", "railway-export", "mcp"],
      "env": { "RAILWAY_API_TOKEN": "..." }
    }
  }
}
```

| Tool | What it does |
|---|---|
| `railway_projects` | Projects the token can see |
| `railway_inventory` | One project as Markdown or JSON |
| `railway_compose` | docker-compose draft and `.env.example` for one environment |
| `railway_terraform` | The project as Terraform with import blocks |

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

Against a real account:

```sh
RAILWAY_API_TOKEN=... node test/live.mjs
```

Creates a small project (Postgres with a volume and TCP proxy, Redis, a web app with a domain, a cron job, a bucket), waits for the deploys, exports it, checks every part and that no generated secret appears in the output, then deletes that project. It costs a few cents of Railway credit; on the free plan, run it with no other projects in the account. Last passed 2026-12-18.

## Releasing

Bump the version in `package.json`, `server.json` (twice) and `mcp.mjs`, then push a tag `vX.Y.Z`. The release workflow checks the versions match, runs the tests and publishes to npm (trusted publishing, no token) and the MCP registry.

## License

Apache-2.0
