import assert from 'node:assert/strict';

const [origin, stage] = process.argv.slice(2);
const base = new URL(origin);
async function get(path) {
  const url = new URL(path, base);
  assert.equal(url.origin, base.origin);
  const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(result.status, 200, url.pathname);
  return result;
}

const page = await (await get('/')).text();
assert.match(page, /ng-server-context=/, 'Angular debe renderizar HTML en la Lambda');
assert.match(page, /RondaMesa/i);
const script = page.match(/<script\b[^>]*\bsrc="([^"]+\.js)"/i);
assert.ok(script, 'Falta el JavaScript de Angular');
const asset = await get(script[1]);
assert.match(asset.headers.get('content-type') ?? '', /javascript/);
const runtime = await (await get('/runtime-config.json')).json();
assert.match(runtime.clientId ?? '', /^[a-z0-9]+$/);
assert.equal(new URL(runtime.cognitoDomain).protocol, 'https:');
const socket = new URL(runtime.socketUrl);
assert.equal(socket.protocol, 'wss:');
assert.equal(socket.pathname, '/' + stage);
const health = await (await get('/api/health')).json();
assert.deepEqual(health, { status: 'ok', service: 'rondamesa', stage });
const denied = await fetch(new URL('/api/sessions', base), { method: 'POST', redirect: 'error' });
assert.equal(denied.status, 401, 'La creación de mesa requiere identidad');
console.log(`Entrega verificada en ${base.host} (${stage})`);
