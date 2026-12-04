import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionsHttp } from './index.mjs';
import { turnsHttp } from '../turns/index.mjs';

const create = 'POST /api/sessions';
const read = 'GET /api/sessions/{sessionId}';
const advance = 'POST /api/sessions/{sessionId}/turns';
const close = 'POST /api/sessions/{sessionId}/close';
const command = { expectedVersion: 0, idempotencyKey: 'action-1' };
const initial = { name: 'Campaña ficticia', turnOrder: ['A', 'B'] };

function event(routeKey, actor, body, sessionId) {
  return {
    routeKey,
    requestContext: { authorizer: { jwt: { claims: { token_use: 'access', sub: actor } } } },
    body: JSON.stringify(body),
    pathParameters: { sessionId },
  };
}

function fixtureStore() {
  let session, member;
  const receipts = new Map();
  return {
    async create(state, actor) {
      session = state;
      member = actor;
    },
    revoke() {
      member = undefined;
    },
    async snapshot(id, actor, operation, key) {
      return {
        state: session?.sessionId === id && actor === member ? session : null,
        receipt: receipts.get(operation + key),
      };
    },
    async commit(actor, operation, result) {
      if (session.version !== result.state.version - 1 || member !== actor) return false;
      session = result.state;
      receipts.set(operation + result.receipt.idempotencyKey, result.receipt);
      return true;
    },
  };
}

test('authenticated creation binds ownership, rejects untrusted identity and protects reads', async () => {
  const store = fixtureStore();
  const other = event(create, 'host-a', initial);
  other.requestContext.authorizer.jwt.claims.token_use = 'id';
  assert.equal((await sessionsHttp(other, store)).statusCode, 401);
  assert.equal((await sessionsHttp(event(create, undefined, initial), store)).statusCode, 401);
  for (const invalid of [
    { ...initial, actorId: 'host-b' },
    { ...initial, turnOrder: ['a', ' a '] },
    { ...initial, name: '' },
  ]) {
    assert.equal((await sessionsHttp(event(create, 'host-a', invalid), store)).statusCode, 400);
  }
  const created = await sessionsHttp(event(create, 'host-a', initial), store);
  assert.equal(created.statusCode, 201);
  const state = JSON.parse(created.body);
  assert.equal(state.version, 0);
  assert.equal(
    (await sessionsHttp(event(read, 'host-b', null, state.sessionId), store)).statusCode,
    404,
  );
  assert.deepEqual(
    JSON.parse((await sessionsHttp(event(read, 'host-a', null, state.sessionId), store)).body),
    state,
  );
});

test('concurrent turns produce one advance, replay the receipt and recheck revoked membership', async () => {
  const store = fixtureStore();
  const id = JSON.parse(
    (await sessionsHttp(event(create, 'host-a', initial), store)).body,
  ).sessionId;
  const send = (body) => turnsHttp(event(advance, 'host-a', body, id), store);
  const [a, b] = await Promise.all([
    send(command),
    send({ ...command, idempotencyKey: 'action-2' }),
  ]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
  const winningKey = a.statusCode === 200 ? command.idempotencyKey : 'action-2';
  const response = JSON.parse((a.statusCode === 200 ? a : b).body);
  assert.equal(response.state.version, 1);
  const replay = JSON.parse((await send({ ...command, idempotencyKey: winningKey })).body);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.receipt, response.receipt);
  assert.equal((await send({ expectedVersion: 1, idempotencyKey: winningKey })).statusCode, 409);
  store.revoke();
  assert.equal((await send({ ...command, idempotencyKey: winningKey })).statusCode, 404);
});

test('closure advances version, retains snapshot and rejects subsequent commands', async () => {
  const store = fixtureStore();
  const id = JSON.parse(
    (await sessionsHttp(event(create, 'host-a', initial), store)).body,
  ).sessionId;
  const first = JSON.parse((await sessionsHttp(event(close, 'host-a', command, id), store)).body);
  assert.equal(first.state.status, 'closed');
  assert.equal(first.state.version, 1);
  assert.equal(first.state.expiresAt - first.state.closedAt, 90 * 86400);
  assert.equal(
    (await turnsHttp(event(advance, 'host-a', { ...command, expectedVersion: 1 }, id), store))
      .statusCode,
    409,
  );
  assert.equal(
    JSON.parse((await sessionsHttp(event(close, 'host-a', command, id), store)).body).replayed,
    true,
  );
});
