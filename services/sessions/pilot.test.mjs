import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionsHttp } from './index.mjs';
import { SessionStore } from './store.mjs';
import { turnsHttp } from '../turns/index.mjs';
import { createAccess } from '../join/access.mjs';
import { makeJoinHandler } from '../join/index.mjs';
import { dynamoAccessStore } from '../join/store.mjs';
import { createSocket } from '../socket/index.mjs';
import { createFixtureTable } from '../test-support/dynamo-local.mjs';

const endpoint = process.env.DYNAMODB_ENDPOINT;
test(
  'a host and two guests play, reconnect and close one session using the deployed handler contracts',
  { skip: !endpoint },
  async (t) => {
    const { db, table, commands } = await createFixtureTable(t, endpoint);
    const store = new SessionStore({ ...commands, db, table });
    const accessStore = dynamoAccessStore(db, table, commands);
    const join = makeJoinHandler(createAccess(accessStore));
    const sent = new Map();
    const socket = createSocket(accessStore, (id, msg) => sent.set(id, msg.state));
    let sessionId;
    const hostEvent = (routeKey, body, actor = 'host-fictional') => ({
      routeKey,
      body: JSON.stringify(body),
      pathParameters: { sessionId },
      requestContext: { authorizer: { jwt: { claims: { sub: actor, token_use: 'access' } } } },
    });
    const publicEvent = (routeKey, body) => ({ routeKey, body: JSON.stringify(body) });
    function payload(result, expected) {
      assert.equal(
        result.statusCode,
        expected,
        result.body?.includes('"error"') ? result.body : undefined,
      );
      return JSON.parse(result.body);
    }
    const connect = (connectionId, ticket) =>
      socket.route({
        requestContext: { connectionId, routeKey: '$connect' },
        queryStringParameters: { ticket },
      });
    const sync = (connectionId) =>
      socket.route({
        requestContext: { connectionId, routeKey: '$default' },
        body: JSON.stringify({ action: 'sync' }),
      });
    const first = payload(
      await sessionsHttp(
        hostEvent('POST /api/sessions', { name: 'Piloto ficticio', turnOrder: ['Luna', 'Sol'] }),
        store,
      ),
      201,
    );
    sessionId = first.sessionId;
    const inviteGuest = async () =>
      payload(await join(hostEvent('POST /api/sessions/{sessionId}/invitations')), 201);
    async function admit(connectionId) {
      const { invitation } = await inviteGuest();
      const guest = payload(await join(publicEvent('POST /api/join', { invitation })), 201);
      assert.equal((await connect(connectionId, guest.ticket)).statusCode, 200);
      assert.equal((await sync(connectionId)).statusCode, 200);
      assert.deepEqual(sent.get(connectionId), first);
      return guest;
    }
    const luna = await admit('mobile-luna');
    const sol = await admit('mobile-sol');
    assert.notEqual(luna.guestId, sol.guestId);
    assert.equal(
      (
        await socket.route({
          requestContext: { routeKey: '$disconnect', connectionId: 'mobile-luna' },
        })
      ).statusCode,
      200,
    );
    const play = (body, actor) =>
      turnsHttp(hostEvent('POST /api/sessions/{sessionId}/turns', body, actor), store);
    const one = { expectedVersion: 0, idempotencyKey: 'turn-one' };
    assert.equal((await play(one, sol.guestId)).statusCode, 404);
    const advanced = payload(await play(one), 200);
    assert.equal(advanced.state.activeIndex, 1);
    const round = payload(await play({ expectedVersion: 1, idempotencyKey: 'turn-two' }), 200);
    assert.equal(round.state.round, 2);
    const resume = () =>
      join(publicEvent('POST /api/join/resume', { resumeToken: luna.resumeToken }));
    const fresh = payload(await resume(), 200);
    assert.equal(fresh.guestId, luna.guestId);
    assert.equal((await connect('mobile-luna-reconnected', fresh.ticket)).statusCode, 200);
    for (const id of ['mobile-luna-reconnected', 'mobile-sol']) {
      assert.equal((await sync(id)).statusCode, 200);
      assert.deepEqual(sent.get(id), round.state);
    }
    const unused = await inviteGuest();
    const close = () =>
      sessionsHttp(
        hostEvent('POST /api/sessions/{sessionId}/close', {
          expectedVersion: 2,
          idempotencyKey: 'close-once',
        }),
        store,
      );
    const closed = payload(await close(), 200);
    assert.equal(closed.state.status, 'closed');
    assert.equal(closed.state.expiresAt - closed.state.closedAt, 90 * 86400);
    const closedAgain = payload(await close(), 200);
    assert.equal(closedAgain.replayed, true);
    assert.deepEqual(closedAgain.receipt, closed.receipt);
    // A lost HTTP confirmation remains recoverable without changing the closed state.
    assert.deepEqual(payload(await play(one), 200).receipt, advanced.receipt);
    const persisted = payload(
      await sessionsHttp(hostEvent('GET /api/sessions/{sessionId}'), store),
      200,
    );
    assert.deepEqual(persisted, closed.state);
    assert.equal((await resume()).statusCode, 403);
    assert.equal(
      (await join(publicEvent('POST /api/join', { invitation: unused.invitation }))).statusCode,
      403,
    );
    assert.equal((await sync('mobile-sol')).statusCode, 200);
    assert.equal(sent.get('mobile-sol').status, 'closed');
    assert.equal(sent.get('mobile-sol').version, persisted.version);
  },
);
