// Read a Railway project through the public GraphQL API and turn it into an inventory
// you can read, diff, or use as the starting point of a move to another host.
// Read-only: every call below is a query. Nothing is created, changed or deleted on Railway.

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import YAML from 'yaml';

export const API = process.env.RAILWAY_API_URL || 'https://backboard.railway.com/graphql/v2';

// Token lookup, same names as the Railway CLI:
//   RAILWAY_API_TOKEN  account or workspace token  -> Authorization: Bearer
//   RAILWAY_TOKEN      project token               -> Project-Access-Token
//   ~/.railway/config.json from `railway login`    -> Authorization: Bearer
export function authHeaders() {
  if (process.env.RAILWAY_API_TOKEN) return { Authorization: `Bearer ${process.env.RAILWAY_API_TOKEN}` };
  if (process.env.RAILWAY_TOKEN) return { 'Project-Access-Token': process.env.RAILWAY_TOKEN };
  const cfg = `${homedir()}/.railway/config.json`;
  if (existsSync(cfg)) {
    try {
      const t = JSON.parse(readFileSync(cfg, 'utf8'))?.user?.token;
      if (t) return { Authorization: `Bearer ${t}` };
    } catch {}
  }
  throw new Error('No Railway token. Set RAILWAY_API_TOKEN (account or workspace token from railway.com/account/tokens), RAILWAY_TOKEN (project token), or run `railway login`.');
}

export async function gql(query, variables = {}) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'railway-export', ...authHeaders() },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.errors?.length) {
    const msg = body.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
    throw new Error(`Railway API: ${msg}`);
  }
  return body.data;
}

export const Q_ME = `query { me { workspaces { id name projects { edges { node { id name description updatedAt } } } } } }`;
export const Q_PROJECT_TOKEN = `query { projectToken { projectId environmentId project { id name description updatedAt } } }`;

export const Q_PROJECT = `query project($id: String!) {
  project(id: $id) {
    id name description createdAt updatedAt
    workspace { name }
    services { edges { node { id name icon templateServiceId } } }
    buckets { edges { node { id name } } }
    environments { edges { node {
      id name isEphemeral
      serviceInstances { edges { node {
        serviceId serviceName region numReplicas cronSchedule sleepApplication
        builder buildCommand startCommand preDeployCommand rootDirectory dockerfilePath railwayConfigFile
        healthcheckPath healthcheckTimeout restartPolicyType restartPolicyMaxRetries
        source { image repo }
        latestDeployment { status createdAt }
        domains { serviceDomains { domain targetPort } customDomains { domain targetPort } }
      } } }
      volumeInstances { edges { node { mountPath sizeMB currentSizeMB region serviceId volume { name } } } }
    } } }
  }
}`;

export const Q_VARIABLES = `query vars($projectId: String!, $environmentId: String!, $serviceId: String) {
  variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId, unrendered: true)
}`;
// Newer Railway projects keep region and replica counts only in the environment config.
export const Q_ENV_CONFIG = `query envConfig($id: String!) { environment(id: $id) { config } }`;
export const Q_TCP = `query tcp($environmentId: String!, $serviceId: String!) {
  tcpProxies(environmentId: $environmentId, serviceId: $serviceId) { domain proxyPort applicationPort }
}`;
export const Q_BUCKET = `query bucket($bucketId: String!, $environmentId: String!) {
  bucketInstanceDetails(bucketId: $bucketId, environmentId: $environmentId) { objectCount sizeBytes }
}`;

const edges = (c) => (c?.edges || []).map((e) => e.node);

export async function listProjects() {
  const h = authHeaders();
  if (h['Project-Access-Token']) {
    const { projectToken: t } = await gql(Q_PROJECT_TOKEN);
    return [{ workspace: null, ...t.project }];
  }
  const { me } = await gql(Q_ME);
  return me.workspaces.flatMap((w) => edges(w.projects).map((p) => ({ workspace: w.name, ...p })));
}

// Known database and storage images on Railway, mapped to the plain upstream image.
const KINDS = [
  { re: /postgres|postgis|timescale|pgvector/i, kind: 'postgres', image: 'postgres', port: 5432, data: '/var/lib/postgresql/data' },
  { re: /mysql/i, kind: 'mysql', image: 'mysql', port: 3306, data: '/var/lib/mysql' },
  { re: /mariadb/i, kind: 'mariadb', image: 'mariadb', port: 3306, data: '/var/lib/mysql' },
  { re: /redis|valkey/i, kind: 'redis', image: 'redis', port: 6379, data: '/data' },
  { re: /mongo/i, kind: 'mongodb', image: 'mongo', port: 27017, data: '/data/db' },
  { re: /minio/i, kind: 'minio', image: 'minio/minio', port: 9000, data: '/data' },
  { re: /clickhouse/i, kind: 'clickhouse', image: 'clickhouse/clickhouse-server', port: 8123, data: '/var/lib/clickhouse' },
];
export function classify(inst) {
  const img = inst.source?.image || '';
  const k = img && KINDS.find((x) => x.re.test(img));
  if (k) {
    const tag = (img.split(':')[1] || '').match(/^\d+(\.\d+)*/)?.[0];
    return { ...k, image: tag ? `${k.image}:${tag}` : k.image };
  }
  if (inst.cronSchedule) return { kind: 'cron' };
  if (inst.source?.repo) return { kind: 'app-from-repo' };
  if (img) return { kind: 'app-from-image' };
  return { kind: 'app-local-upload' };
}

// A value is safe to show when it is built from Railway references plus short connective text,
// e.g. postgresql://${{PGUSER}}:${{PGPASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{PGDATABASE}}.
// Any literal run of 12+ letters/digits (a key, password, token) keeps the value hidden.
function refSafe(v) {
  if (typeof v !== 'string' || !v.includes('${{')) return false;
  const literal = v.replace(/\$\{\{[^}]*\}\}/g, ' ');
  return !/[A-Za-z0-9_\-+/=]{12,}/.test(literal);
}

// Plain settings are shown so the inventory is useful (PORT=80, NODE_ENV=production, PGDATA=/var/lib/...).
// Allowlist, not blocklist: a value is shown only when it has a shape no credential has, and the name
// does not sound secret. Everything else, including short words that could be a password, stays hidden.
const SECRET_NAME = /PASS|PWD|\bPW|PIN|SECRET|TOKEN|KEY|PRIVATE|CREDENTIAL|AUTH|SALT|SIGNING|COOKIE|SESSION|DSN|CERT|PEM/i;
const PLAIN_VALUE = [
  /^\d{1,6}$/,                                                     // ports, counts, sizes
  /^(true|false|yes|no|on|off|enabled|disabled|0|1)$/i,
  /^(production|prod|development|dev|staging|stage|test|testing|preview|local|debug|info|warn|warning|error|trace|fatal|silent|verbose)$/i,
  /^\/[\w./-]{0,120}$/,                                            // absolute paths
  /^[\d.]+(ms|s|m|h|d|mb|gb|kb|k|M|G)?$/,                          // durations, sizes, versions
];
function plainSafe(k, v) {
  return typeof v === 'string' && !SECRET_NAME.test(k) && PLAIN_VALUE.some((re) => re.test(v));
}

// showValues=false keeps names, Railway references (${{Postgres.DATABASE_URL}}) and plain settings; hides the rest.
export function maskVars(vars, showValues) {
  const out = {};
  for (const [k, v] of Object.entries(vars || {})) {
    if (k.startsWith('RAILWAY_')) continue; // injected by Railway itself
    out[k] = showValues || refSafe(v) || plainSafe(k, v) ? v : '••••';
  }
  return out;
}

export async function inventory(projectId, { environment, showValues = false } = {}) {
  if (!projectId) {
    const h = authHeaders();
    if (h['Project-Access-Token']) projectId = (await gql(Q_PROJECT_TOKEN)).projectToken.projectId;
    else throw new Error('projectId is required (list them with the projects command)');
  }
  const { project: p } = await gql(Q_PROJECT, { id: projectId });
  let envs = edges(p.environments).filter((e) => !e.isEphemeral);
  if (environment) {
    envs = envs.filter((e) => e.name === environment || e.id === environment);
    if (!envs.length) throw new Error(`No environment "${environment}" in ${p.name}`);
  }
  const services = Object.fromEntries(edges(p.services).map((s) => [s.id, s]));
  const buckets = edges(p.buckets);

  const result = {
    exportedAt: new Date().toISOString(),
    project: { id: p.id, name: p.name, description: p.description, workspace: p.workspace?.name || null, createdAt: p.createdAt, updatedAt: p.updatedAt },
    valuesShown: showValues,
    environments: [],
  };

  for (const env of envs) {
    const vols = edges(env.volumeInstances);
    const cfg = await gql(Q_ENV_CONFIG, { id: env.id }).then((d) => d.environment.config || {}).catch(() => ({}));
    const placement = (sid) => {
      const mr = cfg.services?.[sid]?.deploy?.multiRegionConfig || {};
      const regions = Object.entries(mr).map(([r, x]) => ({ region: r, replicas: x?.numReplicas ?? 1 }));
      return { regions, replicas: regions.reduce((a, r) => a + r.replicas, 0) || null };
    };
    const shared = maskVars(await gql(Q_VARIABLES, { projectId: p.id, environmentId: env.id }).then((d) => d.variables).catch(() => ({})), showValues);
    const svcs = [];
    for (const i of edges(env.serviceInstances)) {
      const [vars, tcp] = await Promise.all([
        gql(Q_VARIABLES, { projectId: p.id, environmentId: env.id, serviceId: i.serviceId }).then((d) => d.variables).catch(() => ({})),
        gql(Q_TCP, { environmentId: env.id, serviceId: i.serviceId }).then((d) => d.tcpProxies).catch(() => []),
      ]);
      const c = classify(i);
      const pl = placement(i.serviceId);
      svcs.push({
        id: i.serviceId,
        name: i.serviceName,
        kind: c.kind,
        suggestedImage: c.image || null,
        source: { repo: i.source?.repo || null, image: i.source?.image || null, rootDirectory: i.rootDirectory || null, dockerfilePath: i.dockerfilePath || null, configFile: i.railwayConfigFile || null },
        build: { builder: i.builder, buildCommand: i.buildCommand || null },
        run: {
          startCommand: i.startCommand || null, preDeployCommand: i.preDeployCommand || null,
          cronSchedule: i.cronSchedule || null, replicas: pl.replicas ?? i.numReplicas ?? 1,
          region: pl.regions.map((r) => r.region).join(', ') || i.region || null,
          sleepWhenIdle: !!i.sleepApplication, healthcheckPath: i.healthcheckPath || null,
          restart: i.restartPolicyType, restartMaxRetries: i.restartPolicyMaxRetries,
        },
        status: i.latestDeployment?.status || 'NEVER_DEPLOYED',
        lastDeployAt: i.latestDeployment?.createdAt || null,
        domains: {
          railway: i.domains.serviceDomains.map((d) => ({ domain: d.domain, port: d.targetPort })),
          custom: i.domains.customDomains.map((d) => ({ domain: d.domain, port: d.targetPort })),
          tcp: tcp.map((t) => ({ host: `${t.domain}:${t.proxyPort}`, appPort: t.applicationPort })),
        },
        volumes: vols.filter((v) => v.serviceId === i.serviceId).map((v) => ({ name: v.volume.name, mountPath: v.mountPath, sizeMB: v.sizeMB, usedMB: Math.round(v.currentSizeMB) })),
        variables: maskVars(vars, showValues),
        fromTemplate: !!services[i.serviceId]?.templateServiceId,
      });
    }
    const bkt = [];
    for (const b of buckets) {
      const d = await gql(Q_BUCKET, { bucketId: b.id, environmentId: env.id }).then((x) => x.bucketInstanceDetails).catch(() => null);
      bkt.push(d ? { name: b.name, objects: Number(d.objectCount), sizeMB: Math.round(Number(d.sizeBytes) / 1048576) } : { name: b.name, objects: null, sizeMB: null, note: 'not deployed in this environment' });
    }
    result.environments.push({ id: env.id, name: env.name, sharedVariables: shared, services: svcs, buckets: bkt });
  }
  return result;
}

// ---------------------------------------------------------------- Markdown

const KIND_TEXT = {
  postgres: 'PostgreSQL database', mysql: 'MySQL database', mariadb: 'MariaDB database', redis: 'Redis', mongodb: 'MongoDB',
  minio: 'MinIO object storage', clickhouse: 'ClickHouse', cron: 'Cron job', 'app-from-repo': 'App built from Git',
  'app-from-image': 'App from a Docker image', 'app-local-upload': 'App deployed with `railway up`',
};
const MOVE_HINT = {
  postgres: 'Managed PostgreSQL at the new host, or the same image on a VM. Copy with `pg_dump -Fc` / `pg_restore`.',
  mysql: 'Managed MySQL, or the image on a VM. Copy with `mysqldump --single-transaction`.',
  mariadb: 'Managed MariaDB/MySQL or the image. Copy with `mariadb-dump`.',
  redis: 'Managed Redis/Valkey or the image. Copy the RDB file, or start empty if it is only a cache.',
  mongodb: 'The image on a VM, or a managed MongoDB. Copy with `mongodump` / `mongorestore`.',
  minio: 'S3-compatible object storage at the new host. Copy with `rclone sync`.',
  clickhouse: 'The image on a VM. Copy with `BACKUP ... TO` or `clickhouse-backup`.',
  cron: 'A scheduled container: Kubernetes CronJob, systemd timer, or cron on the host.',
  'app-from-repo': 'Build the same repo into an image (Railpack/Nixpacks output, or add a Dockerfile) and run it as a container.',
  'app-from-image': 'Run the same image.',
  'app-local-upload': 'Code lives on someone\'s machine, not in Git. Find it before the move.',
};

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|');

export function toMarkdown(inv) {
  const L = [];
  const p = inv.project;
  L.push(`# Railway project: ${p.name}`, '');
  if (p.description) L.push(p.description, '');
  L.push(`Workspace: ${p.workspace || 'n/a'} · Exported ${inv.exportedAt.slice(0, 16).replace('T', ' ')} UTC · Variable values ${inv.valuesShown ? '**shown**' : 'hidden'}`, '');
  for (const env of inv.environments) {
    const s = env.services;
    const diskMB = s.flatMap((x) => x.volumes).reduce((a, v) => a + (v.usedMB || 0), 0) + env.buckets.reduce((a, b) => a + (b.sizeMB || 0), 0);
    L.push(`## Environment: ${env.name}`, '');
    L.push(`${s.length} service${s.length === 1 ? '' : 's'}, ${s.filter((x) => x.volumes.length).length} with volumes, ${env.buckets.length} bucket${env.buckets.length === 1 ? '' : 's'}, about ${diskMB >= 1024 ? (diskMB / 1024).toFixed(1) + ' GB' : diskMB + ' MB'} of data to copy.`, '');
    L.push('| Service | What it is | Source | Status | Public address | Data |', '|---|---|---|---|---|---|');
    for (const x of s) {
      const src = x.source.repo ? `${x.source.repo}${x.source.rootDirectory ? '/' + x.source.rootDirectory : ''}` : x.source.image || 'local upload';
      const addr = [...x.domains.custom.map((d) => d.domain), ...x.domains.railway.map((d) => d.domain), ...x.domains.tcp.map((t) => t.host + ' (TCP)')].join('<br>') || 'private only';
      const data = x.volumes.map((v) => `${v.mountPath}: ${v.usedMB} of ${v.sizeMB} MB`).join('<br>') || '-';
      L.push(`| ${esc(x.name)} | ${KIND_TEXT[x.kind]} | ${esc(src)} | ${x.status} | ${esc(addr)} | ${esc(data)} |`);
    }
    L.push('');
    for (const x of s) {
      L.push(`### ${x.name}`, '');
      L.push(`- **Moving it:** ${MOVE_HINT[x.kind]}`);
      if (x.build.buildCommand) L.push(`- Build: \`${x.build.buildCommand}\` (${x.build.builder})`); else if (x.source.repo) L.push(`- Builder: ${x.build.builder}${x.source.dockerfilePath ? `, Dockerfile ${x.source.dockerfilePath}` : ''}`);
      if (x.run.startCommand) L.push(`- Start: \`${x.run.startCommand}\``);
      if (x.run.preDeployCommand) L.push(`- Before each deploy: \`${[].concat(x.run.preDeployCommand).join(' && ')}\``);
      if (x.run.cronSchedule) L.push(`- Schedule: \`${x.run.cronSchedule}\` (UTC)`);
      L.push(`- Replicas: ${x.run.replicas}${x.run.region ? `, region ${x.run.region}` : ''}${x.run.sleepWhenIdle ? ', sleeps when idle' : ''}`);
      if (x.run.healthcheckPath) L.push(`- Health check: \`${x.run.healthcheckPath}\``);
      if (x.domains.custom.length) L.push(`- DNS to change: ${x.domains.custom.map((d) => d.domain).join(', ')}`);
      const vars = Object.entries(x.variables);
      if (vars.length) {
        L.push(`- Variables (${vars.length}):`, '', '  | Name | Value |', '  |---|---|');
        for (const [k, v] of vars) L.push(`  | \`${k}\` | ${v === '••••' ? 'hidden' : '`' + esc(v) + '`'} |`);
      }
      L.push('');
    }
    if (env.buckets.length) {
      L.push('### Buckets', '', '| Bucket | Objects | Size |', '|---|---|---|');
      for (const b of env.buckets) L.push(b.note ? `| ${esc(b.name)} | - | ${b.note} |` : `| ${esc(b.name)} | ${b.objects} | ${b.sizeMB} MB |`);
      L.push('', 'Copy with `rclone sync` to any S3-compatible storage.', '');
    }
    const sv = Object.keys(env.sharedVariables);
    if (sv.length) L.push(`### Shared variables`, '', sv.map((k) => `\`${k}\``).join(', '), '');
  }
  L.push('---', 'Values that look like `${{Service.NAME}}` are Railway references: on the new host they become the other service\'s hostname, port or password.');
  return L.join('\n');
}

// ---------------------------------------------------------------- docker-compose draft

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'svc';

// Railway references are resolved the way Railway does it:
//   ${{Svc.RAILWAY_PRIVATE_DOMAIN}} / ${{RAILWAY_PRIVATE_DOMAIN}} -> the compose service name
//   ${{Svc.KEY}}  -> Svc's own value for KEY, resolved again in Svc's context
//   ${{shared.KEY}} -> shared variable
// A hidden (secret) value becomes ${ENV_NAME}, collected for .env.example.
function makeResolver(env, names) {
  const bySvc = Object.fromEntries(env.services.map((s) => [s.name, s.variables]));
  const hiddenCount = {};
  for (const s of env.services) for (const [k, v] of Object.entries(s.variables)) if (v === '••••') hiddenCount[k] = (hiddenCount[k] || 0) + 1;
  const envName = (svc, key) => (hiddenCount[key] > 1 && svc ? `${names[svc].toUpperCase().replace(/-/g, '_')}_${key}` : key);
  const dotenv = new Set();
  const resolve = (value, svc, depth = 0) => String(value).replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (m, ref) => {
    const dot = ref.indexOf('.');
    let owner = dot > 0 ? ref.slice(0, dot) : svc;
    const key = dot > 0 ? ref.slice(dot + 1) : ref;
    if (owner === 'shared') {
      const v = env.sharedVariables[key];
      if (v !== undefined && v !== '••••' && depth < 5) return resolve(v, svc, depth + 1);
      dotenv.add(key); return '${' + key + '}';
    }
    if (key === 'RAILWAY_PRIVATE_DOMAIN') return names[owner] || owner;
    if (key === 'RAILWAY_TCP_PROXY_DOMAIN' || key === 'RAILWAY_PUBLIC_DOMAIN') { dotenv.add(key); return '${' + key + '}'; }
    const v = bySvc[owner]?.[key];
    if (v !== undefined && v !== '••••' && depth < 5) return resolve(v, owner, depth + 1);
    const n = v === '••••' ? envName(owner, key) : key;
    dotenv.add(n); return '${' + n + '}';
  });
  return { resolve, envName, dotenv };
}

export function toCompose(inv, envName) {
  const env = envName ? inv.environments.find((e) => e.name === envName) : inv.environments.find((e) => e.name === 'production') || inv.environments[0];
  if (!env) throw new Error('No environment to export');
  const names = Object.fromEntries(env.services.map((s) => [s.name, slug(s.name)]));
  const services = {};
  const volumes = {};
  const { resolve, envName: secretName, dotenv } = makeResolver(env, names);
  for (const s of env.services) {
    const c = { };
    if (s.suggestedImage) c.image = s.suggestedImage;
    else if (s.source.image) c.image = s.source.image;
    else if (s.source.repo) c.build = { context: `./${slug(s.name)}`, ...(s.source.dockerfilePath ? { dockerfile: s.source.dockerfilePath } : {}) };
    else c.build = { context: `./${slug(s.name)}` };
    if (s.run.startCommand && !s.suggestedImage) c.command = s.run.startCommand;
    const envs = {};
    for (const [k, v] of Object.entries(s.variables)) {
      if (v === '••••') { const n = secretName(s.name, k); envs[k] = '${' + n + '}'; dotenv.add(n); }
      else envs[k] = resolve(v, s.name);
    }
    if (Object.keys(envs).length) c.environment = envs;
    const pub = [...s.domains.railway, ...s.domains.custom].map((d) => d.port).filter(Boolean);
    if (pub.length) c.ports = [...new Set(pub)].map((p) => `${p}:${p}`);
    if (s.volumes.length) {
      c.volumes = s.volumes.map((v) => { const n = slug(v.name || s.name + '-data'); volumes[n] = {}; return `${n}:${v.mountPath}`; });
    }
    if (s.run.replicas > 1) c.deploy = { replicas: s.run.replicas };
    c.restart = s.kind === 'cron' ? Object.assign(new YAML.Scalar('no'), { type: 'QUOTE_DOUBLE' }) : 'unless-stopped';
    services[names[s.name]] = c;
  }
  const head = [
    `# Draft generated by railway-export from Railway project "${inv.project.name}", environment "${env.name}".`,
    '# Review before use: build contexts, ports and database passwords need your input.',
    '# Cron jobs (restart: no) need a scheduler on the new host; see inventory.md.',
    '',
  ].join('\n');
  const doc = { services };
  if (Object.keys(volumes).length) doc.volumes = volumes;
  return { compose: head + YAML.stringify(doc), envExample: [...dotenv].sort().map((k) => `${k}=`).join('\n') + '\n' };
}
