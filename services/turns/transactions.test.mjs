import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixtureTable } from '../test-support/dynamo-local.mjs';
import { sessionsHttp } from '../sessions/index.mjs';
import { SessionStore } from '../sessions/store.mjs';
import { advanceForHost } from './index.mjs';

// CI supplies a disposable DynamoDB Local endpoint. Never create fixture tables in AWS.
const endpoint = process.env.DYNAMODB_ENDPOINT;
test(
  'DynamoDB Local commits one competing turn and rechecks access on retry',
  { skip: !endpoint },
  async (t) => {
    const { db, table, commands } = await createFixtureTable(t, endpoint);
    const store = new SessionStore({ ...commands, db, table });
    const event = (routeKey, body, sessionId) => ({
      routeKey,
      body: JSON.stringify(body),
      pathParameters: { sessionId },
      requestContext: { authorizer: { jwt: { claims: { token_use: 'access', sub: 'host-a' } } } },
    });
    const created = await sessionsHttp(
      event('POST /api/sessions', { name: 'Ficticia', turnOrder: ['A', 'B'] }),
      store,
    );
    assert.equal(created.statusCode, 201, created.body);
    const { sessionId } = JSON.parse(created.body);
    const race = ['first', 'second'].map((idempotencyKey) => ({
      expectedVersion: 0,
      idempotencyKey,
    }));
    const results = await Promise.allSettled(
      race.map((command) => advanceForHost(store, sessionId, 'host-a', command)),
    );
    const winner = results.findIndex((result) => result.status === 'fulfilled');
    assert.notEqual(winner, -1, JSON.stringify(results));
    assert.equal(results[1 - winner].reason?.code, 'VERSION_CONFLICT', JSON.stringify(results));
    const replay = await advanceForHost(store, sessionId, 'host-a', race[winner]);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.receipt, results[winner].value.receipt);
    const same = { expectedVersion: 1, idempotencyKey: 'concurrent-retry' };
    const duplicates = await Promise.all(
      [1, 2].map(() => advanceForHost(store, sessionId, 'host-a', same)),
    );
    assert.deepEqual(duplicates.map((x) => x.replayed).sort(), [false, true]);
    assert.deepEqual(duplicates[0].receipt, duplicates[1].receipt);
    const { Items } = await db.send(
      new commands.QueryCommand({
        TableName: table,
        ConsistentRead: true,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': 'SESSION#' + sessionId },
      }),
    );
    assert.deepEqual(
      Items.filter((item) => item.sk.startsWith('EVENT#')).map((item) => item.state.version),
      [1, 2],
    );
    assert.equal(Items.filter((item) => item.sk.startsWith('IDEMP#')).length, 2);
    const state = (await store.snapshot(sessionId, 'host-a')).state;
    assert.deepEqual([state.version, state.activeIndex, state.round], [2, 0, 2]);
    assert.equal((await store.snapshot(sessionId, 'host-b')).state, null);
    const closed = await sessionsHttp(
      event(
        'POST /api/sessions/{sessionId}/close',
        { expectedVersion: 2, idempotencyKey: 'end' },
        sessionId,
      ),
      store,
    );
    assert.equal(closed.statusCode, 200, closed.body);
    assert.equal(JSON.parse(closed.body).state.status, 'closed');
    await db.send(
      new commands.UpdateCommand({
        TableName: table,
        Key: { pk: 'SESSION#' + sessionId, sk: 'MEMBER#host-a' },
        UpdateExpression: 'SET expiresAt = :expired',
        ExpressionAttributeValues: { ':expired': 0 },
      }),
    );
    assert.equal((await store.snapshot(sessionId, 'host-a')).state, null);
    await db.send(
      new commands.DeleteCommand({
        TableName: table,
        Key: { pk: 'SESSION#' + sessionId, sk: 'MEMBER#host-a' },
      }),
    );
    await assert.rejects(advanceForHost(store, sessionId, 'host-a', race[winner]), {
      statusCode: 404,
    });
  },
);
