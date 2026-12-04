import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { cleanupFixture, withHost } from '../web/lambda/cloud-qa.mjs';

const stage = 'testing';

function connect(base, ticket) {
  const url = new URL(base);
  assert.equal(url.protocol, 'wss:');
  url.searchParams.set('ticket', ticket);
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('WebSocket handshake timed out'));
    }, 30000);
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve(socket);
      },
      { once: true },
    );
    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error('WebSocket handshake rejected'));
      },
      { once: true },
    );
  });
}

function receive(socket, type, version) {
  return new Promise((resolve, reject) => {
    function message(event) {
      const data = JSON.parse(event.data);
      if (data.type === type && data.state.version === version) {
        clearTimeout(timer);
        socket.removeEventListener('message', message);
        resolve(data.state);
      }
    }
    const timer = setTimeout(() => {
      socket.removeEventListener('message', message);
      reject(
        new Error('Expected WebSocket state ' + version + ' (' + type + ')'),
      );
    }, 30000);
    socket.addEventListener('message', message);
  });
}

async function acceptance({ owner, token, origin, outputs }, other) {
  assert.equal(origin, 'https://testing-rondamesa.lynxpardelle.com');
  const host = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub;
  assert.notEqual(
    host,
    JSON.parse(Buffer.from(other.token.split('.')[1], 'base64url')).sub,
  );
  const name = 'QA RondaMesa ' + randomUUID();
  const aux = [];
  const sockets = [];
  let id;
  async function request(method, path, body, bearer) {
    const { status, value } = await owner.evaluate(async ({ method, path, body, bearer }) => {
      const headers = { 'content-type': 'application/json' };
      if (bearer) headers.authorization = 'Bearer ' + bearer;
      const response = await fetch('/api/' + path, {
        method, headers, body: body ? JSON.stringify(body) : undefined,
        redirect: 'error', signal: AbortSignal.timeout(30000),
      });
      return { status: response.status, value: response.status === 204 ? {} : await response.json() };
    }, { method, path, body, bearer });
    for (const [field, prefix, sk] of [
      ['invitation', 'INVITATION', 'JOIN'],
      ['ticket', 'TICKET', 'CONNECT'],
      ['resumeToken', 'RESUME', 'GUEST'],
    ]) {
      if (typeof value[field] === 'string') {
        aux.push({
          pk:
            prefix +
            '#' +
            createHash('sha256').update(value[field]).digest('hex'),
          sk,
        });
      }
    }
    return { status, value };
  }
  async function expected(status, ...args) {
    const result = await request(...args);
    assert.equal(
      result.status,
      status,
      args[0] + ' ' + args[1] + ' returned ' + result.status,
    );
    return result.value;
  }
  try {
    console.log('Testing session ownership with two authenticated Cognito users');
    const created = await expected(
      201,
      'POST',
      'sessions',
      { name, turnOrder: ['Ada ficticia', 'Teo ficticio'] },
      token,
    );
    id = created.sessionId;
    assert.match(id, /^[0-9a-f-]{36}$/);
    const path = 'sessions/' + id;
    await expected(404, 'GET', path, null, other.token);
    await expected(403, 'POST', path + '/invitations', {}, other.token);

    const invite = await expected(
      201,
      'POST',
      path + '/invitations',
      {},
      token,
    );
    const expiredTicket = await expected(
      201,
      'POST',
      path + '/tickets',
      {},
      token,
    );
    console.log('Testing concurrent admission and WebSocket connection');
    const admissions = await Promise.all(
      Array.from({ length: 2 }, () =>
        request('POST', 'join', { invitation: invite.invitation }),
      ),
    );
    const admitted = admissions.filter((r) => r.status === 201);
    assert.equal(admitted.length, 1);
    assert.ok(admissions.some((r) => [403, 409].includes(r.status)));
    const guest = admitted[0].value;
    const race = await Promise.allSettled([
      connect(outputs.WebSocketUrl, guest.ticket),
      connect(outputs.WebSocketUrl, guest.ticket),
    ]);
    sockets.push(
      ...race.filter((r) => r.status === 'fulfilled').map((r) => r.value),
    );
    assert.equal(sockets.length, 1);
    const first = sockets[0];
    const snapshot = receive(first, 'snapshot', 0);
    first.send(JSON.stringify({ action: 'sync' }));
    assert.equal((await snapshot).sessionId, id);

    console.log('Racing two commands and waiting for the committed broadcast');
    const commands = ['alpha', 'beta'].map((idempotencyKey) => ({
      expectedVersion: 0,
      idempotencyKey,
    }));
    const broadcast = receive(first, 'state', 1);
    // Observe both operations, even if the broadcast rejects during a slow HTTP request.
    const [results, state] = await Promise.all([
      Promise.all(
        commands.map((body) => request('POST', path + '/turns', body, token)),
      ),
      broadcast,
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const index = results.findIndex((r) => r.status === 200);
    assert.equal(results[1 - index].value.error, 'VERSION_CONFLICT');
    assert.equal(state.activeIndex, 1);
    assert.equal(state.sessionId, id);
    const repeated = await expected(
      200,
      'POST',
      path + '/turns',
      commands[index],
      token,
    );
    assert.equal(repeated.replayed, true);
    assert.deepEqual(repeated.receipt, results[index].value.receipt);
    await expected(404, 'POST', path + '/turns', commands[index], other.token);
    const changed = await expected(
      409,
      'POST',
      path + '/turns',
      { ...commands[index], expectedVersion: 1 },
      token,
    );
    assert.equal(changed.error, 'IDEMPOTENCY_CONFLICT');

    first.close();
    const resume = await expected(200, 'POST', 'join/resume', {
      resumeToken: guest.resumeToken,
    });
    assert.equal(resume.guestId, guest.guestId);
    const next = await connect(outputs.WebSocketUrl, resume.ticket);
    sockets.push(next);
    const recovered = receive(next, 'snapshot', 1);
    next.send(JSON.stringify({ action: 'sync' }));
    assert.deepEqual(await recovered, state);
    const untilExpired = expiredTicket.expiresAt * 1000 - Date.now() + 2000;
    assert.ok(untilExpired <= 65000);
    if (untilExpired > 0) await delay(untilExpired);
    await assert.rejects(
      connect(outputs.WebSocketUrl, expiredTicket.ticket),
      /handshake rejected/,
    );

    console.log('Testing closed-session retention and denied admission');
    const pending = await expected(
      201,
      'POST',
      path + '/invitations',
      {},
      token,
    );
    const closed = await expected(
      200,
      'POST',
      path + '/close',
      { expectedVersion: 1, idempotencyKey: 'close' },
      token,
    );
    assert.equal(closed.state.version, 2);
    assert.equal(closed.state.expiresAt - closed.state.closedAt, 90 * 86400);
    await expected(403, 'POST', 'join', { invitation: pending.invitation });
    await expected(403, 'POST', 'join/resume', {
      resumeToken: guest.resumeToken,
    });
    console.log(
      JSON.stringify({
        stage,
        session: id,
        cognitoOwners: 2,
        admissions: 1,
        socketConnectionsAccepted: 1,
        turnHttpStatuses: results.map((r) => r.status),
        broadcastVersion: state.version,
        closeVersion: closed.state.version,
        checkedAt: new Date().toISOString(),
      }),
    );
  } finally {
    for (const socket of sockets) socket.close();
    if (id) cleanupFixture(stage, id, host, name, aux);
  }
}

await withHost(stage, (owner) =>
  withHost(stage, (other) => acceptance(owner, other)),
);
