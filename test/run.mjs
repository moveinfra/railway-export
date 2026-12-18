// End-to-end: CLI against the fake API. Asserts secrets never leak without --show-values.
import { start } from './fake-api.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
const srv = await start();
const env = { ...process.env, RAILWAY_API_URL: `http://127.0.0.1:${srv.address().port}`, RAILWAY_API_TOKEN: 'test-token', HOME: '/nonexistent' };
const run = async (...a) => (await promisify(execFile)('node', ['cli.mjs', ...a], { env, encoding: 'utf8' })).stdout;
const out = new URL('./out/', import.meta.url).pathname;
rmSync(out, { recursive: true, force: true });
try {
  assert.match(await run('projects'), /p1\s+Shop Backend\s+\(Acme\)/);
  await run('export', 'p1', '--out', out);
  const md = readFileSync(out + 'inventory.md', 'utf8');
  const json = readFileSync(out + 'inventory.json', 'utf8');
  const compose = readFileSync(out + 'docker-compose.yml', 'utf8');
  for (const secret of ['FAKE0stripe0key', 'hunter2', 'abcdefghijklmnopqrstuv', 'abcdef0123456789']) {
    for (const [n, f] of [['md', md], ['json', json], ['compose', compose]]) assert.ok(!f.includes(secret), `${secret} leaked into ${n}`);
  }
  assert.ok(!/hunter2/.test(md + json + compose), 'short password under a plain name leaked');
  assert.match(md, /`NODE_ENV` \| `production`/);
  assert.match(md, /`PORT` \| `8080`/);
  assert.match(md, /PostgreSQL database/);
  assert.match(md, /api\.acme\.shop/);
  assert.match(md, /1835 of 5000 MB/);
  assert.match(md, /uploads \| 12840 \| 3072 MB/);
  assert.ok(!md.includes('pr-12'), 'ephemeral PR environment should be skipped');
  assert.match(compose, /image: postgres:16/);
  assert.match(compose, /image: redis:7\.2\.5/);
  assert.match(compose, /REDIS_URL: redis:\/\/default:\$\{REDIS_PASSWORD\}@redis:6379/);
  assert.match(compose, /DATABASE_URL: postgresql:\/\/\$\{POSTGRES_USER\}:\$\{POSTGRES_PASSWORD\}@postgres:5432\/\$\{PGDATABASE\}/);
  assert.match(compose, /restart: "no"/);
  const dotenv = readFileSync(out + '.env.example', 'utf8');
  for (const k of ['REDIS_PASSWORD', 'POSTGRES_PASSWORD', 'PGDATABASE']) assert.match(dotenv, new RegExp('^' + k + '=', 'm'));
  assert.match(readFileSync(out + '.env.example', 'utf8'), /STRIPE_SECRET_KEY=/);
  await run('export', 'p1', '--out', out + 'withvalues', '--show-values');
  assert.ok(readFileSync(out + 'withvalues/inventory.json', 'utf8').includes('FAKE0stripe0key'), '--show-values should include values');
  // Terraform: no secret in it, import blocks present, and the provider accepts it
  const tfDir = out + 'terraform/';
  const tf = ['versions.tf', 'main.tf', 'imports.tf', 'variables.tf'].map((f) => readFileSync(tfDir + f, 'utf8')).join('\n');
  for (const secret of ['FAKE0stripe0key', 'hunter2']) assert.ok(!tf.includes(secret), `${secret} leaked into terraform`);
  assert.match(tf, /resource "railway_service" "postgres"/);
  assert.match(tf, /source_image\s+= "ghcr.io\/railwayapp-templates\/postgres-ssl:16"/);
  assert.match(tf, /cron_schedule\s+= "0 3 \* \* \*"/);
  assert.match(tf, /value\s+= "\$\$\{\{Postgres.DATABASE_URL\}\}"/);
  assert.match(tf, /to = railway_service.web/);
  assert.match(tf, /var\.web_stripe_secret_key/);
  let tfBin = true;
  try { await promisify(execFile)('terraform', ['version']); } catch { tfBin = false; }
  if (tfBin && !process.env.SKIP_TF_VALIDATE) {
    await promisify(execFile)('terraform', ['init', '-backend=false', '-input=false'], { cwd: tfDir });
    const v = await promisify(execFile)('terraform', ['validate', '-json'], { cwd: tfDir });
    assert.equal(JSON.parse(v.stdout).valid, true, v.stdout);
    console.log('terraform validate: ok');
  }
  console.log('all checks passed');
} finally {
  srv.close();
}
