#!/usr/bin/env node
// railway-export: read a Railway project into inventory.md, inventory.json and a docker-compose draft.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listProjects, inventory, toMarkdown, toCompose } from './lib.mjs';

const HELP = `railway-export: read-only export of a Railway project

Usage:
  railway-export projects
  railway-export export <projectId> [--env production] [--out ./railway-export-out] [--show-values]
  railway-export show <projectId> [--env production] [--json]
  railway-export mcp            start the MCP server on stdio

Auth (first one found): RAILWAY_API_TOKEN (account/workspace token), RAILWAY_TOKEN (project token),
or the login saved by \`railway login\`.

--show-values  write real variable values (passwords, keys) into the output. Off by default:
               names and Railway references are kept, literal values become ••••.`;

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--env', '--out'].includes(argv[i - 1])));
const [cmd, projectId] = positional;

try {
  if (!cmd || flag('--help') || flag('-h')) {
    console.log(HELP);
  } else if (cmd === 'mcp') {
    await import('./mcp.mjs');
  } else if (cmd === 'projects') {
    const ps = await listProjects();
    if (!ps.length) console.log('No projects visible to this token.');
    for (const p of ps) console.log(`${p.id}  ${p.name}${p.workspace ? `  (${p.workspace})` : ''}`);
  } else if (cmd === 'show') {
    const inv = await inventory(projectId, { environment: opt('--env'), showValues: false });
    console.log(flag('--json') ? JSON.stringify(inv, null, 2) : toMarkdown(inv));
  } else if (cmd === 'export') {
    const showValues = flag('--show-values');
    const inv = await inventory(projectId, { environment: opt('--env'), showValues });
    const out = opt('--out') || `./railway-export-${inv.project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'inventory.md'), toMarkdown(inv));
    writeFileSync(join(out, 'inventory.json'), JSON.stringify(inv, null, 2));
    const envNames = inv.environments.map((e) => e.name);
    for (const e of envNames) {
      const { compose, envExample } = toCompose(inv, e);
      const suffix = envNames.length > 1 ? `.${e}` : '';
      writeFileSync(join(out, `docker-compose${suffix}.yml`), compose);
      writeFileSync(join(out, `.env.example${suffix}`), envExample, { mode: 0o600 });
    }
    console.log(`Wrote ${out}/: inventory.md, inventory.json, docker-compose and .env.example for ${envNames.join(', ')}`);
    if (showValues) console.log('Warning: the files contain real secrets. Do not commit them.');
  } else {
    console.error(`Unknown command "${cmd}".\n\n${HELP}`);
    process.exit(2);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
