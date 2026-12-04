// Runs the packaged Lambda HTML and real Angular browser bundles against fictitious service responses.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { handler } from '../dist/lambda/index.mjs';

const publicDir = new URL('../dist/browser/', import.meta.url);
let state;
let challenge;
let refreshCount = 0;
let resumeCount = 0;
let currentHostSocket;
const turns = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const json = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  const body = async () => { let raw = ''; for await (const chunk of req) raw += chunk; return JSON.parse(raw); };
  try {
    if (path === '/oauth2/authorize') {
      const params = new URL(req.url, origin).searchParams;
      assert.equal(params.get('client_id'), 'fixture-client');
      assert.equal(params.get('redirect_uri'), origin + '/');
      assert.equal(params.get('code_challenge_method'), 'S256');
      challenge = params.get('code_challenge');
      assert.ok(challenge);
      res.writeHead(302, { location: '/?' + new URLSearchParams({ code: 'fixture-code', state: params.get('state') }) });
      return res.end();
    }
    if (path === '/oauth2/token') {
      let form = '';
      for await (const chunk of req) form += chunk;
      const params = new URLSearchParams(form);
      if (params.get('grant_type') === 'refresh_token') {
        assert.equal(params.get('refresh_token'), 'fixture-refresh-' + refreshCount);
        refreshCount++;
        return json({ access_token: 'fixture-access-' + refreshCount, expires_in: 900, refresh_token: 'fixture-refresh-' + refreshCount });
      }
      assert.equal(params.get('code'), 'fixture-code');
      assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'), challenge);
      return json({ access_token: 'fixture-access', expires_in: 900, refresh_token: 'fixture-refresh-0' });
    }
    if (path === '/api/health') return json({ service: 'rondamesa', status: 'ok', stage: 'testing' });
    if (path === '/api/sessions') {
      assert.equal(req.headers.authorization, 'Bearer fixture-access');
      const { name, turnOrder } = await body();
      state = { name, turnOrder, sessionId: 'mesa-ficticia', activeIndex: 0, round: 1, version: 0, status: 'open' };
      return json(state, 201);
    }
    if (path.endsWith('/invitations')) return json({ invitation: 'invitacion-ficticia' });
    if (path.endsWith('/tickets')) return json({ ticket: 'ticket-host' });
    if (path.endsWith('/turns')) {
      assert.equal(req.headers.authorization, 'Bearer fixture-access-' + refreshCount);
      const command = await body();
      turns.push(command);
      if (turns.length === 1) {
        state = { ...state, activeIndex: 1, version: 1 };
        currentHostSocket.send(JSON.stringify({ type: 'state', state }));
        return json({}, 503); // The live update arrives but the HTTP receipt is lost.
      }
      assert.deepEqual(turns[0], command);
      return json({ state, replayed: true });
    }
    if (path === '/api/join') {
      assert.deepEqual(await body(), { invitation: 'invitacion-ficticia' });
      return json({ sessionId: state.sessionId, resumeToken: 'guest-ficticio', ticket: 'ticket-guest' });
    }
    if (path === '/api/join/resume') {
      assert.deepEqual(await body(), { resumeToken: 'guest-ficticio' });
      resumeCount++;
      return json({ sessionId: state.sessionId, ticket: 'nuevo-ticket' });
    }
    if (path === '/' || path === '/runtime-config.json') {
      const result = await handler({ rawPath: path, requestContext: { http: { method: 'GET' } } });
      res.writeHead(result.statusCode, result.headers); return res.end(result.body);
    }
    if (/^\/[\w-]+\.(js|css|ico)$/.test(path)) {
      const file = await readFile(new URL(path.slice(1), publicDir));
      res.writeHead(200, { 'content-type': path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'image/x-icon' });
      return res.end(file);
    }
    res.writeHead(404); res.end();
  } catch (error) { console.error(error); res.writeHead(500); res.end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
process.env.PUBLIC_ORIGIN = origin;
process.env.COGNITO_DOMAIN = origin;
process.env.COGNITO_CLIENT_ID = 'fixture-client';
process.env.WEBSOCKET_URL = origin.replace('http:', 'ws:') + '/socket';
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true });
  const host = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const guest = await browser.newContext({ viewport: { width: 360, height: 780 } });
  let currentGuestSocket;
  for (const context of [host, guest]) {
    await context.routeWebSocket('**/socket?*', socket => {
      if (context === guest) currentGuestSocket = socket;
      else currentHostSocket = socket;
      socket.onMessage(message => {
        assert.deepEqual(JSON.parse(message), { action: 'sync' });
        socket.send(JSON.stringify({ type: 'snapshot', state }));
      });
    });
  }
  const owner = await host.newPage();
  await owner.goto(origin);
  await owner.getByRole('button', { name: 'Ingresar como anfitrión' }).click();
  await owner.getByLabel('Nombre de la mesa').fill('La torre ficticia');
  await owner.getByLabel('Participantes, uno por línea').fill('Ada\nSol');
  await owner.getByRole('button', { name: 'Crear mesa' }).click();
  await owner.getByText('Conexión en vivo').waitFor();
  await owner.getByRole('button', { name: 'Crear invitación' }).click();
  const link = await owner.getByLabel('Enlace de invitación').inputValue();
  assert.ok(link.endsWith('/#invitacion=invitacion-ficticia'));
  const player = await guest.newPage();
  await player.goto(link);
  await player.getByRole('button', { name: 'Aceptar invitación' }).click();
  await player.getByText('Conexión en vivo').waitFor();
  assert.equal(await player.getByRole('button', { name: 'Avanzar turno' }).count(), 0);
  await owner.evaluate(() => {
    const token = JSON.parse(sessionStorage.getItem('rondamesa.host'));
    sessionStorage.setItem('rondamesa.host', JSON.stringify({ ...token, expires: Date.now() - 1000 }));
  });
  await owner.getByRole('button', { name: 'Avanzar turno' }).click();
  await owner.getByRole('alert').waitFor();
  await owner.getByRole('heading', { name: 'Sol', exact: true }).waitFor();
  await owner.evaluate(() => {
    const token = JSON.parse(sessionStorage.getItem('rondamesa.host'));
    sessionStorage.setItem('rondamesa.host', JSON.stringify({ ...token, expires: Date.now() - 1000 }));
  });
  await Promise.all([
    owner.waitForResponse(response => response.url().endsWith('/turns') && response.ok()),
    owner.getByRole('button', { name: 'Avanzar turno' }).click(),
  ]);
  await owner.getByRole('heading', { name: 'Sol', exact: true }).waitFor();
  assert.equal(turns.length, 2);
  assert.equal(refreshCount, 2);
  assert.equal(state.version, 1);
  currentGuestSocket.close({ code: 1001 });
  await player.getByRole('heading', { name: 'Sol', exact: true }).waitFor();
  assert.equal(resumeCount, 1);
  assert.equal(await player.evaluate(() => location.hash), '');
  assert.equal(await player.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log('Chromium móvil: crear mesa, invitar, ver como jugador, reintentar un turno confirmado y recuperar el snapshot.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
