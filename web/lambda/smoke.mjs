import assert from 'node:assert/strict';
process.env.PUBLIC_ORIGIN = 'https://testing-rondamesa.lynxpardelle.com';
process.env.COGNITO_CLIENT_ID = 'test-client';
const { handler } = await import('../dist/lambda/index.mjs');
const request = (rawPath, method = 'GET') => ({
  rawPath, rawQueryString: 'code=never-serialize-this',
  headers: { host: 'example.invalid', 'x-forwarded-host': 'example.invalid' },
  requestContext: { http: { method } },
});
const html = await handler(request('/'));
assert.equal(html.statusCode, 200);
assert.match(html.body, /¿De quién es el turno\?/);
assert.match(html.body, /<app-workspace[^>]*>/);
assert.doesNotMatch(html.body, /never-serialize-this|example\.invalid/);
assert.match(html.headers['cache-control'], /no-store/);
assert.equal((await handler(request('/', 'HEAD'))).body, '');
assert.equal((await handler(request('/', 'POST'))).statusCode, 405);
assert.equal((await handler(request('/api/health'))).statusCode, 404);
const config = await handler(request('/runtime-config.json'));
assert.equal(JSON.parse(config.body).clientId, 'test-client');
console.log('Lambda SSR sirve Angular y configuración pública sin serializar parámetros OAuth.');
