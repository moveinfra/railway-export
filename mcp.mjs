#!/usr/bin/env node
// MCP server: the same read-only Railway export as the CLI. Variable values are never returned here.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { listProjects, inventory, toMarkdown, toCompose } from './lib.mjs';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const server = new McpServer({ name: 'railway-export', version: '0.1.0' });

server.registerTool('railway_projects', {
  description: 'List Railway projects the token can see (id, name, workspace).',
  inputSchema: {},
}, async () => text(await listProjects()));

server.registerTool('railway_inventory', {
  description: 'Read one Railway project: services, what each one is (app, Postgres, Redis, cron...), source repo or image, build and start commands, domains, volumes with used size, buckets, variable names. Literal variable values are hidden; Railway references are kept. Read-only.',
  inputSchema: {
    projectId: z.string().optional().describe('From railway_projects; optional with a project token'),
    environment: z.string().optional().describe('Environment name or id; default all non-PR environments'),
    format: z.enum(['markdown', 'json']).default('markdown'),
  },
}, async (a) => {
  const inv = await inventory(a.projectId, { environment: a.environment, showValues: false });
  return text(a.format === 'json' ? inv : toMarkdown(inv));
});

server.registerTool('railway_compose', {
  description: 'Draft a docker-compose.yml (plus .env.example with the hidden variable names) that runs one Railway environment elsewhere. A starting point for a move, to be reviewed.',
  inputSchema: {
    projectId: z.string().optional(),
    environment: z.string().optional().describe('Default production, else the first environment'),
  },
}, async (a) => {
  const inv = await inventory(a.projectId, { environment: a.environment, showValues: false });
  const { compose, envExample } = toCompose(inv, a.environment);
  return text(`docker-compose.yml\n\n${compose}\n\n.env.example\n\n${envExample}`);
});

await server.connect(new StdioServerTransport());
