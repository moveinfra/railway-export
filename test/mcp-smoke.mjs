import { start } from './fake-api.mjs';
import { spawn } from 'node:child_process';
const srv = await start();
const p = spawn('node', ['mcp.mjs'], { env: { ...process.env, RAILWAY_API_URL: `http://127.0.0.1:${srv.address().port}`, RAILWAY_API_TOKEN: 't', HOME: '/nonexistent' } });
let buf = ''; const got = {};
p.stdout.on('data', (d) => { buf += d; for (const l of buf.split('\n').slice(0, -1)) { const j = JSON.parse(l); got[j.id] = j; } buf = buf.split('\n').pop(); });
const send = (o) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
send({ method: 'notifications/initialized' });
send({ id: 2, method: 'tools/list' });
send({ id: 3, method: 'tools/call', params: { name: 'railway_inventory', arguments: { projectId: 'p1' } } });
send({ id: 4, method: 'tools/call', params: { name: 'railway_compose', arguments: { projectId: 'p1' } } });
send({ id: 5, method: 'tools/call', params: { name: 'railway_terraform', arguments: { projectId: 'p1' } } });
await new Promise((r) => setTimeout(r, 4000));
console.log('tools:', got[2].result.tools.map((t) => t.name).join(', '));
for (const id of [3, 4, 5]) { const t = got[id].result.content[0].text; console.log(id, got[id].result.isError ? 'ERROR ' + t : `ok ${t.length} chars, leaks secret: ${/FAKE0stripe0key|hunter2/.test(t)}`); }
p.kill(); srv.close();
