import { cp, mkdir } from 'node:fs/promises';
const dist = new URL('../dist/', import.meta.url);
const lambda = new URL('lambda/', dist);
await mkdir(lambda, { recursive: true });
await cp(new URL('server/', dist), new URL('server/', lambda), { recursive: true, filter: (file) => !file.endsWith('.map') });
await cp(new URL('index.mjs', import.meta.url), new URL('index.mjs', lambda));
