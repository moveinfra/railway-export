// Live test against a real Railway account: creates a small project (Postgres with volume and TCP proxy,
// Redis, a web app with a domain, a cron job, a bucket), exports it, checks the export, then deletes
// exactly that project. Needs RAILWAY_API_TOKEN (account token). Uses a few cents of Railway credit.
//   RAILWAY_API_TOKEN=... node test/live.mjs            (add --keep to leave the project for a look)
import { gql, inventory, toMarkdown, toCompose } from '../lib.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
const rnd = () => randomBytes(18).toString('base64url');
const created = { secrets: { pg: rnd(), redis: rnd(), api: 'sk' + rnd() }, steps: [] };
const save = () => {};
const step = async (name, q, v) => { try { const d = await gql(q, v); created.steps.push({ name, ok: true }); return d; } catch (e) { created.steps.push({ name, ok: false, error: e.message }); save(); console.log('FAIL', name, e.message); return null; } };

const ws = (await gql('query{ me { workspaces { id } } }')).me.workspaces[0].id;
const p = (await gql(`mutation($i: ProjectCreateInput!){ projectCreate(input:$i){ id environments { edges { node { id name } } } } }`,
  { i: { name: `railway-export-live-${Date.now().toString(36)}`, description: 'Test project for github.com/moveinfra/railway-export. Safe to delete.', workspaceId: ws, defaultEnvironmentName: 'production' } })).projectCreate;
created.projectId = p.id; created.environmentId = p.environments.edges[0].node.id; save();
const projectId = p.id, environmentId = created.environmentId;
const svc = async (name, image, variables) => (await step(`service ${name}`, `mutation($i: ServiceCreateInput!){ serviceCreate(input:$i){ id } }`, { i: { projectId, environmentId, name, source: { image }, variables } }))?.serviceCreate.id;
const upd = (serviceId, input) => step(`update ${serviceId}`, `mutation($s:String!,$e:String,$i:ServiceInstanceUpdateInput!){ serviceInstanceUpdate(serviceId:$s, environmentId:$e, input:$i) }`, { s: serviceId, e: environmentId, i: input });

const pg = await svc('Postgres', 'ghcr.io/railwayapp-templates/postgres-ssl:16', {
  POSTGRES_PASSWORD: created.secrets.pg, POSTGRES_USER: 'postgres', POSTGRES_DB: 'railway', PGDATA: '/var/lib/postgresql/data/pgdata',
  PGUSER: '${{POSTGRES_USER}}', PGPASSWORD: '${{POSTGRES_PASSWORD}}', PGDATABASE: '${{POSTGRES_DB}}',
  DATABASE_URL: 'postgresql://${{PGUSER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{PGDATABASE}}',
});
await step('volume', `mutation($i: VolumeCreateInput!){ volumeCreate(input:$i){ id } }`, { i: { projectId, environmentId, serviceId: pg, mountPath: '/var/lib/postgresql/data' } });
await step('tcp proxy', `mutation($i: TCPProxyCreateInput!){ tcpProxyCreate(input:$i){ id } }`, { i: { serviceId: pg, environmentId, applicationPort: 5432 } });

const redis = await svc('Redis', 'redis:7.4', { REDIS_PASSWORD: created.secrets.redis });
await upd(redis, { startCommand: "/bin/sh -c 'redis-server --requirepass $REDIS_PASSWORD'" });

const web = await svc('web', 'nginxdemos/hello:latest', {
  DATABASE_URL: '${{Postgres.DATABASE_URL}}',
  REDIS_URL: 'redis://default:${{Redis.REDIS_PASSWORD}}@${{Redis.RAILWAY_PRIVATE_DOMAIN}}:6379',
  API_KEY: created.secrets.api, PORT: '80',
});
await upd(web, { healthcheckPath: '/', numReplicas: 1 });
await step('domain', `mutation($i: ServiceDomainCreateInput!){ serviceDomainCreate(input:$i){ domain } }`, { i: { serviceId: web, environmentId, targetPort: 80 } });

const cron = await svc('nightly-report', 'alpine:3.20', { DATABASE_URL: '${{Postgres.DATABASE_URL}}' });
await upd(cron, { cronSchedule: '0 3 * * *', startCommand: 'echo report done' });

await step('bucket', `mutation($i: BucketCreateInput!){ bucketCreate(input:$i){ id } }`, { i: { projectId, environmentId, name: 'uploads' } });
const failed = created.steps.filter((s) => !s.ok);
try {
  assert.equal(failed.length, 0, 'setup failed: ' + JSON.stringify(failed));
  console.log('created', projectId, '- waiting 90 s for deploys');
  await new Promise((r) => setTimeout(r, 90_000));
  const inv = await inventory(projectId);
  const env = inv.environments[0];
  const md = toMarkdown(inv);
  const { compose, envExample } = toCompose(inv);
  const all = md + JSON.stringify(inv) + compose + envExample;
  for (const [k, v] of Object.entries(created.secrets)) assert.ok(!all.includes(v), `secret ${k} leaked`);
  const by = Object.fromEntries(env.services.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(by).sort(), ['Postgres', 'Redis', 'nightly-report', 'web']);
  assert.equal(by.Postgres.kind, 'postgres');
  assert.equal(by.Redis.kind, 'redis');
  assert.equal(by['nightly-report'].kind, 'cron');
  assert.equal(by['nightly-report'].run.cronSchedule, '0 3 * * *');
  assert.equal(by.Postgres.volumes[0]?.mountPath, '/var/lib/postgresql/data');
  assert.equal(by.Postgres.domains.tcp.length, 1);
  assert.match(by.web.domains.railway[0]?.domain || '', /\.up\.railway\.app$/);
  assert.ok(by.web.run.region, 'region missing');
  assert.equal(by.web.variables.PORT, '80');
  assert.equal(by.web.variables.API_KEY, '••••');
  assert.ok(env.buckets.some((b) => b.name === 'uploads'), 'bucket missing');
  assert.match(compose, /image: postgres:16/);
  assert.match(compose, /@postgres:5432/);
  console.log('live test passed');
} finally {
  if (process.argv.includes('--keep')) console.log('kept project', projectId);
  else { await gql('mutation($id:String!){ projectDelete(id:$id) }', { id: projectId }); console.log('deleted', projectId); }
}
