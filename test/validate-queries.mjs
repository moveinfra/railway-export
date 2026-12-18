// Checks every query in lib.mjs against Railway's live schema (introspection needs no token).
import { buildClientSchema, getIntrospectionQuery, parse, validate } from 'graphql';
import * as lib from '../lib.mjs';
const r = await fetch(lib.API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: getIntrospectionQuery() }) });
const schema = buildClientSchema((await r.json()).data, { assumeValid: true }) // Railway's own schema has a small spec violation (deprecated Team.id);
let bad = 0;
for (const [name, q] of Object.entries(lib).filter(([k]) => k.startsWith('Q_'))) {
  const errs = validate(schema, parse(q));
  console.log(errs.length ? `FAIL ${name}: ${errs.map((e) => e.message).join('; ')}` : `ok   ${name}`);
  bad += errs.length;
}
process.exit(bad ? 1 : 0);
