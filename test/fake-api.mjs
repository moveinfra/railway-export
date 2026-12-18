// Fake Railway API with a typical project (web app, worker cron, Postgres, Redis, a bucket), for tests.
import { createServer } from 'node:http';
const E = (arr) => ({ edges: arr.map((node) => ({ node })) });
const inst = (o) => ({ region: 'europe-west4-drams3a', numReplicas: 1, cronSchedule: null, sleepApplication: false, builder: 'RAILPACK', buildCommand: null, startCommand: null, preDeployCommand: null, rootDirectory: null, dockerfilePath: null, railwayConfigFile: null, healthcheckPath: null, healthcheckTimeout: null, restartPolicyType: 'ON_FAILURE', restartPolicyMaxRetries: 10, latestDeployment: { status: 'SUCCESS', createdAt: '2026-12-10T10:00:00Z' }, domains: { serviceDomains: [], customDomains: [] }, source: null, ...o });
const project = {
  id: 'p1', name: 'Shop Backend', description: 'API and workers', createdAt: '2025-03-01T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z', workspace: { name: 'Acme' },
  services: E([{ id: 's-web', name: 'web', icon: null, templateServiceId: null, repoTriggers: E([{ branch: 'main', environmentId: 'e-prod' }]) }, { id: 's-pg', name: 'Postgres', icon: null, templateServiceId: 't1' }, { id: 's-redis', name: 'Redis', icon: null, templateServiceId: 't2' }, { id: 's-cron', name: 'nightly-report', icon: null, templateServiceId: null, repoTriggers: E([{ branch: 'release', environmentId: 'e-prod' }]) }]),
  buckets: E([{ id: 'b1', name: 'uploads' }]),
  environments: E([
    { id: 'e-prod', name: 'production', isEphemeral: false,
      serviceInstances: E([
        inst({ serviceId: 's-web', serviceName: 'web', numReplicas: 2, startCommand: 'node dist/server.js', preDeployCommand: ['npx prisma migrate deploy'], healthcheckPath: '/healthz', source: { repo: 'acme/shop-backend', image: null }, domains: { serviceDomains: [{ domain: 'web-production-1a2b.up.railway.app', targetPort: 8080 }], customDomains: [{ domain: 'api.acme.shop', targetPort: 8080 }] } }),
        inst({ serviceId: 's-pg', serviceName: 'Postgres', source: { image: 'ghcr.io/railwayapp-templates/postgres-ssl:16', repo: null } }),
        inst({ serviceId: 's-redis', serviceName: 'Redis', source: { image: 'bitnami/redis:7.2.5', repo: null } }),
        inst({ serviceId: 's-cron', serviceName: 'nightly-report', cronSchedule: '0 3 * * *', startCommand: 'node dist/report.js', source: { repo: 'acme/shop-backend', image: null }, rootDirectory: 'jobs' }),
      ]),
      volumeInstances: E([{ mountPath: '/var/lib/postgresql/data', sizeMB: 5000, currentSizeMB: 1834.6, region: 'europe-west4', serviceId: 's-pg', volume: { name: 'postgres-volume' } }]) },
    { id: 'e-pr', name: 'pr-12', isEphemeral: true, serviceInstances: E([]), volumeInstances: E([]) },
  ]),
};
const vars = {
  's-web': { DATABASE_URL: '${{Postgres.DATABASE_URL}}', REDIS_URL: 'redis://default:${{Redis.REDIS_PASSWORD}}@${{Redis.RAILWAY_PRIVATE_DOMAIN}}:6379', STRIPE_SECRET_KEY: 'FAKE0stripe0key0for0tests0only', PORT: '8080', NODE_ENV: 'production', ADMIN: 'hunter2', RAILWAY_SERVICE_NAME: 'web' },
  's-pg': { POSTGRES_PASSWORD: 'hunter2hunter2hunter2', POSTGRES_USER: 'postgres', DATABASE_URL: 'postgresql://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{PGDATABASE}}' },
  's-redis': { REDIS_PASSWORD: 'abcdefghijklmnopqrstuv' },
  's-cron': { DATABASE_URL: '${{Postgres.DATABASE_URL}}' },
  shared: { SENTRY_DSN: 'https://abcdef0123456789@sentry.io/1' },
};
export function start(port = 0) {
  return new Promise((res) => {
    const srv = createServer((req, rsp) => {
      let b = ''; req.on('data', (d) => (b += d)).on('end', () => {
        const { query, variables: v } = JSON.parse(b);
        if (!req.headers.authorization && !req.headers['project-access-token']) { rsp.end(JSON.stringify({ errors: [{ message: 'Not Authorized' }] })); return; }
        let data;
        if (/^query \{ me \{/.test(query)) data = { me: { workspaces: [{ id: 'w1', name: 'Acme', projects: E([{ id: 'p1', name: 'Shop Backend', description: null, updatedAt: '2026-12-10' }]) }] } };
        else if (query.includes('project(id')) data = { project };
        else if (query.includes('variables(')) data = { variables: vars[v.serviceId || 'shared'] || {} };
        else if (query.includes('tcpProxies')) data = { tcpProxies: v.serviceId === 's-pg' ? [{ domain: 'roundhouse.proxy.rlwy.net', proxyPort: 41234, applicationPort: 5432 }] : [] };
        else if (query.includes('bucketInstanceDetails')) data = { bucketInstanceDetails: { objectCount: '12840', sizeBytes: '3221225472' } };
        rsp.setHeader('content-type', 'application/json'); rsp.end(JSON.stringify({ data }));
      });
    }).listen(port, () => res(srv));
  });
}
