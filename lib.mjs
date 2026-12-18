// Read a Railway project through the public GraphQL API and turn it into an inventory
// you can read, diff, or use as the starting point of a move to another host.
// Read-only: every call below is a query. Nothing is created, changed or deleted on Railway.

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { classify, maskVars, ref, secret, tfName, HIDDEN } from 'paas-export-core';
import { createRequire } from 'node:module';
const VERSION = createRequire(import.meta.url)('./package.json').version;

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
    id name description createdAt updatedAt baseEnvironmentId
    workspace { name }
    services { edges { node { id name icon templateServiceId repoTriggers { edges { node { branch environmentId } } } } } }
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
  tcpProxies(environmentId: $environmentId, serviceId: $serviceId) { id domain proxyPort applicationPort }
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

const SKIP = /^RAILWAY_/;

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
    project: { id: p.id, name: p.name, description: p.description, workspace: p.workspace?.name || null, createdAt: p.createdAt, updatedAt: p.updatedAt, baseEnvironmentId: p.baseEnvironmentId || null },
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
    const shared = maskVars(await gql(Q_VARIABLES, { projectId: p.id, environmentId: env.id }).then((d) => d.variables).catch(() => ({})), showValues, { skip: SKIP });
    const svcs = [];
    for (const i of edges(env.serviceInstances)) {
      const [vars, tcp] = await Promise.all([
        gql(Q_VARIABLES, { projectId: p.id, environmentId: env.id, serviceId: i.serviceId }).then((d) => d.variables).catch(() => ({})),
        gql(Q_TCP, { environmentId: env.id, serviceId: i.serviceId }).then((d) => d.tcpProxies).catch(() => []),
      ]);
      const c = classify({ image: i.source?.image, cronSchedule: i.cronSchedule, repo: i.source?.repo });
      const pl = placement(i.serviceId);
      svcs.push({
        id: i.serviceId,
        name: i.serviceName,
        kind: c.kind,
        suggestedImage: c.image || null,
        source: { repo: i.source?.repo || null, branch: (services[i.serviceId]?.repoTriggers?.edges || []).map((e) => e.node).find((t) => t.environmentId === env.id)?.branch || null, image: i.source?.image || null, rootDirectory: i.rootDirectory || null, dockerfilePath: i.dockerfilePath || null, configFile: i.railwayConfigFile || null },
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
          platform: i.domains.serviceDomains.map((d) => ({ domain: d.domain, port: d.targetPort })),
          custom: i.domains.customDomains.map((d) => ({ domain: d.domain, port: d.targetPort })),
          tcp: tcp.map((t) => ({ id: t.id, host: `${t.domain}:${t.proxyPort}`, appPort: t.applicationPort })),
        },
        volumes: vols.filter((v) => v.serviceId === i.serviceId).map((v) => ({ name: v.volume.name, mountPath: v.mountPath, sizeMB: v.sizeMB, usedMB: Math.round(v.currentSizeMB) })),
        variables: maskVars(vars, showValues, { skip: SKIP }),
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

// ---------------------------------------------------------------- Terraform
// terraform-community-providers/railway. Service settings in Railway's provider are per service (they
// apply to the base environment); variables, domains and TCP proxies are per environment.
export function terraform(inv) {
  const R = [];
  const notes = [];
  const p = inv.project;
  const projectName = tfName(p.name);
  R.push({ type: 'railway_project', name: p.name, importId: p.id, comment: `Workspace: ${p.workspace || 'n/a'}`, body: { name: p.name, description: p.description || undefined } });
  const base = inv.environments.find((e) => e.id === p.baseEnvironmentId) || inv.environments.find((e) => e.name === 'production') || inv.environments[0];
  const envRef = (e) => (e === base ? ref(`railway_project.${projectName}.default_environment.id`) : ref(`railway_environment.${tfName(e.name)}.id`));
  for (const e of inv.environments) {
    if (e !== base) R.push({ type: 'railway_environment', name: e.name, importId: `${p.id}:${e.name}`, body: { name: e.name, project_id: ref(`railway_project.${projectName}.id`) } });
  }
  const svcName = (s) => tfName(s.name);
  for (const s of base.services) {
    const vol = s.volumes[0];
    if (s.source.repo && !s.source.branch) notes.push(`${s.name}: deploy branch not found, set to "main"; check it.`);
    if (s.volumes.length > 1) notes.push(`${s.name}: only the first volume fits the provider's single volume attribute.`);
    const regions = s.run.region ? s.run.region.split(', ').map((r) => ({ region: r, num_replicas: s.run.replicas || 1 })) : undefined;
    if (regions && regions.length > 1) notes.push(`${s.name}: runs in several regions; replica counts per region are approximate.`);
    R.push({
      type: 'railway_service', name: s.name, importId: s.id,
      comment: `${s.kind}${s.run.cronSchedule ? `, cron ${s.run.cronSchedule}` : ''}`,
      body: {
        name: s.name,
        project_id: ref(`railway_project.${projectName}.id`),
        source_image: s.source.image || undefined,
        source_repo: s.source.repo || undefined,
        root_directory: s.source.rootDirectory || undefined,
        dockerfile_path: s.source.dockerfilePath || undefined,
        config_path: s.source.configFile || undefined,
        build_command: s.build.buildCommand || undefined,
        start_command: s.run.startCommand || undefined,
        predeploy_command: s.run.preDeployCommand ? [].concat(s.run.preDeployCommand).join(' && ') : undefined,
        cron_schedule: s.run.cronSchedule || undefined,
        healthcheck_path: s.run.healthcheckPath || undefined,
        restart_policy_type: s.run.restart || undefined,
        restart_policy_max_retries: s.run.restartMaxRetries ?? undefined,
        regions,
        source_repo_branch: s.source.repo ? s.source.branch || 'main' : undefined,
        volume: vol ? { name: vol.name, mount_path: vol.mountPath } : undefined,
      },
    });
  }
  for (const e of inv.environments) {
    const envName = e === base ? '' : `_${tfName(e.name)}`;
    for (const [k, v] of Object.entries(e.sharedVariables || {})) {
      R.push({ type: 'railway_shared_variable', name: `shared${envName}_${k}`, importId: `${p.id}:${e.name}:${k}`,
        body: { name: k, value: v === HIDDEN || inv.valuesShown ? secret(tfName(`shared${envName}_${k}`), v === HIDDEN ? '' : v) : v, project_id: ref(`railway_project.${projectName}.id`), environment_id: envRef(e) } });
    }
    for (const s of e.services) {
      const sid = ref(`railway_service.${svcName(s)}.id`);
      if (!base.services.some((b) => b.id === s.id)) { notes.push(`${s.name} exists only in ${e.name}; its service settings are not exported.`); continue; }
      for (const [k, v] of Object.entries(s.variables)) {
        const secretValue = v === HIDDEN || (inv.valuesShown && !v.includes('${{') && !/^\d{1,6}$/.test(v));
        R.push({ type: 'railway_variable', name: `${s.name}${envName}_${k}`, importId: `${s.id}:${e.name}:${k}`,
          body: { name: k, value: secretValue ? secret(tfName(`${s.name}${envName}_${k}`), v === HIDDEN ? '' : v) : v, service_id: sid, environment_id: envRef(e) } });
      }
      for (const d of s.domains.platform || []) {
        R.push({ type: 'railway_service_domain', name: `${s.name}${envName}_domain`, importId: `${s.id}:${e.name}:${d.domain}`,
          body: { subdomain: d.domain.replace(/\.up\.railway\.app$/, ''), target_port: d.port ?? undefined, service_id: sid, environment_id: envRef(e) } });
      }
      for (const d of s.domains.custom) {
        R.push({ type: 'railway_custom_domain', name: `${s.name}${envName}_${d.domain}`, importId: `${s.id}:${e.name}:${d.domain}`,
          comment: 'DNS stays wherever it is hosted today.', body: { domain: d.domain, target_port: d.port ?? undefined, service_id: sid, environment_id: envRef(e) } });
      }
      for (const t of s.domains.tcp) {
        R.push({ type: 'railway_tcp_proxy', name: `${s.name}${envName}_tcp_${t.appPort}`, importId: t.id ? `${s.id}:${e.id}:${t.id}` : null,
          body: { application_port: t.appPort, service_id: sid, environment_id: envRef(e) } });
      }
    }
    if (e.buckets?.length) notes.push(`Buckets (${e.buckets.map((b) => b.name).join(', ')}) have no resource in the Railway provider yet.`);
  }
  return {
    provider: { name: 'railway', source: 'terraform-community-providers/railway', version: '~> 0.6', tokenEnv: 'RAILWAY_TOKEN', config: {} },
    resources: R,
    notes: [...new Set(notes)],
  };
}

export default {
  platform: 'railway', title: 'Railway', tool: 'railway-export', version: VERSION,
  auth: 'RAILWAY_API_TOKEN (account or workspace token, railway.com/account/tokens), RAILWAY_TOKEN (project token), or `railway login`.',
  listProjects, inventory, terraform,
};
