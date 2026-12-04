import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createAccess, sessionKey } from '../join/access.mjs';
import { dynamoAccessStore } from '../join/store.mjs';
import { createSocket } from './index.mjs';
import { SessionStore } from '../sessions/store.mjs';
import { advanceForHost } from '../turns/index.mjs';

const endpoint = process.env.DYNAMODB_ENDPOINT;

async function committedVersion(configuration, arn, eventKey) {
  const {
    DynamoDBStreamsClient,
    DescribeStreamCommand,
    GetShardIteratorCommand,
    GetRecordsCommand,
  } = await import('@aws-sdk/client-dynamodb-streams');
  const streams = new DynamoDBStreamsClient(configuration);
  try {
    const { StreamDescription } = await streams.send(
      new DescribeStreamCommand({ StreamArn: arn }),
    );
    const iterators = await Promise.all(
      StreamDescription.Shards.map(
        async (shard) =>
          (
            await streams.send(
              new GetShardIteratorCommand({
                StreamArn: arn,
                ShardId: shard.ShardId,
                ShardIteratorType: 'TRIM_HORIZON',
              }),
            )
          ).ShardIterator,
      ),
    );
    for (let attempt = 0; attempt < 30; attempt++) {
      for (const [index, iterator] of iterators.entries()) {
        if (!iterator) continue;
        const page = await streams.send(
          new GetRecordsCommand({ ShardIterator: iterator }),
        );
        const record = page.Records.find(
          (row) =>
            row.eventName === 'INSERT' &&
            row.dynamodb.NewImage?.sk?.S === eventKey,
        );
        if (record) return { Records: [record] };
        iterators[index] = page.NextShardIterator;
      }
      await delay(250);
    }
    assert.fail('Expected the committed session version in DynamoDB Streams');
  } finally {
    streams.destroy();
  }
}

test(
  'DynamoDB admission, concurrent ticket consumption, recovery and authorized post-commit delivery',
  {
    skip:
      !endpoint &&
      'Set DYNAMODB_ENDPOINT to a loopback DynamoDB Local instance',
  },
  async (t) => {
    assert.ok(
      ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(endpoint).hostname),
    );
    const {
      DynamoDBClient,
      CreateTableCommand,
      DeleteTableCommand,
      waitUntilTableExists,
    } = await import('@aws-sdk/client-dynamodb');
    const commands = await import('@aws-sdk/lib-dynamodb');
    const configuration = {
      endpoint,
      region: 'us-east-1',
      credentials: { accessKeyId: 'fixture', secretAccessKey: 'fictional' },
    };
    const client = new DynamoDBClient(configuration);
    const table = 'realtime-' + randomUUID();
    t.after(() => client.destroy());
    const created = await client.send(
      new CreateTableCommand({
        TableName: table,
        BillingMode: 'PAY_PER_REQUEST',
        StreamSpecification: {
          StreamEnabled: true,
          StreamViewType: 'NEW_IMAGE',
        },
        AttributeDefinitions: ['pk', 'sk'].map((AttributeName) => ({
          AttributeName,
          AttributeType: 'S',
        })),
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'sk', KeyType: 'RANGE' },
        ],
      }),
    );
    try {
      await waitUntilTableExists(
        { client, maxWaitTime: 30, minDelay: 1 },
        { TableName: table },
      );
      const db = commands.DynamoDBDocumentClient.from(client);
      const store = dynamoAccessStore(db, table, commands);
      const put = (Item) =>
        db.send(new commands.PutCommand({ TableName: table, Item }));
      const sessionId = 'fictional-game';
      const seed = {
        ...sessionKey(sessionId, 'STATE'),
        sessionId,
        name: 'Fictional game',
        status: 'open',
        turnOrder: ['A', 'B'],
        activeIndex: 0,
        round: 1,
        version: 1,
        hostId: 'fictional-host',
      };
      await put(seed);
      await put({
        ...sessionKey(sessionId, 'MEMBER#fictional-host'),
        role: 'host',
        active: true,
      });
      let now = Math.floor(Date.now() / 1000);
      const access = createAccess(store, () => now);
      const sent = [];
      const socket = createSocket(
        store,
        (id, message) => sent.push({ id, ...message }),
        () => now,
      );
      const request = (routeKey, connectionId, body) =>
        socket.route({
          requestContext: { routeKey, connectionId },
          body: JSON.stringify(body),
        });
      const connect = (connectionId, ticket) =>
        socket.route({
          requestContext: { routeKey: '$connect', connectionId },
          queryStringParameters: { ticket },
        });
      const sync = (id) =>
        request('$default', id, {
          action: 'sync',
          sessionId: 'fictional-other',
        });
      const invite = () => access.invite(sessionId, seed.hostId);

      await assert.rejects(access.invite(sessionId, 'outsider'), {
        status: 403,
      });
      const revoked = await invite();
      await access.revoke(sessionId, seed.hostId, revoked.invitationId);
      await assert.rejects(access.redeem(revoked.invitation), { status: 403 });
      const expired = await invite();
      now = expired.expiresAt;
      await assert.rejects(access.redeem(expired.invitation), { status: 403 });
      const invitation = await invite();
      const admissions = await Promise.allSettled([
        access.redeem(invitation.invitation),
        access.redeem(invitation.invitation),
      ]);
      const winners = admissions.filter(
        (result) => result.status === 'fulfilled',
      );
      assert.equal(winners.length, 1);
      const guest = winners[0].value;
      const raced = await Promise.all([
        connect('phone-a', guest.ticket),
        connect('phone-b', guest.ticket),
      ]);
      assert.equal(
        raced.filter((result) => result.statusCode === 200).length,
        1,
      );
      assert.ok(raced.some((result) => [403, 409].includes(result.statusCode)));
      const phone = raced[0].statusCode === 200 ? 'phone-a' : 'phone-b';
      assert.equal((await sync(phone)).statusCode, 200);
      assert.deepEqual(sent.at(-1).state.turnOrder, ['A', 'B']);
      assert.equal(sent.at(-1).state.sessionId, sessionId);
      assert.equal(sent.at(-1).state.hostId, undefined);
      assert.equal((await request('$disconnect', phone)).statusCode, 200);
      assert.equal((await sync(phone)).statusCode, 403);
      const stale = await access.resume(guest.resumeToken);
      now = stale.expiresAt;
      assert.equal((await connect('phone-c', stale.ticket)).statusCode, 403);
      const newTicket = await access.resume(guest.resumeToken);
      assert.equal(newTicket.guestId, guest.guestId);
      assert.equal(
        (await connect('phone-c', newTicket.ticket)).statusCode,
        200,
      );
      const sessions = new SessionStore({ db, table, ...commands });
      await advanceForHost(sessions, sessionId, seed.hostId, {
        expectedVersion: 1,
        idempotencyKey: 'first-advance',
      });
      const event = await committedVersion(
        configuration,
        created.TableDescription.LatestStreamArn,
        'EVENT#0000000000000002',
      );
      await socket.publish(event);
      assert.deepEqual(
        [sent.at(-1).id, sent.at(-1).type, sent.at(-1).state.version],
        ['phone-c', 'state', 2],
      );
      // A gone callback removes the stale connection without rolling back the turn.
      const disconnected = createSocket(
        store,
        async () => {
          throw Object.assign(new Error(), { name: 'GoneException' });
        },
        () => now,
      );
      await disconnected.publish(event);
      assert.equal((await sync('phone-c')).statusCode, 403);
      const fresh = await access.resume(guest.resumeToken);
      assert.equal((await connect('phone-d', fresh.ticket)).statusCode, 200);
      assert.equal((await sync('phone-d')).statusCode, 200);
      assert.equal(sent.at(-1).state.version, 2);
      await put({
        ...sessionKey(sessionId, 'MEMBER#' + guest.guestId),
        role: 'guest',
        active: false,
      });
      const count = sent.length;
      await socket.publish(event);
      assert.equal(sent.length, count);
      assert.equal((await sync('phone-d')).statusCode, 403);
      await assert.rejects(access.resume(guest.resumeToken), { status: 403 });

      // Expiration releases a seat immediately even if DynamoDB hasn't physically deleted it.
      const occupied = Array.from({ length: 24 }, (_, index) => ({
        PutRequest: {
          Item: {
            ...sessionKey(sessionId, 'SLOT#' + index),
            expiresAt: now + 3600,
          },
        },
      }));
      await db.send(
        new commands.BatchWriteCommand({ RequestItems: { [table]: occupied } }),
      );
      const lastSeat = await invite();
      await assert.rejects(access.redeem(lastSeat.invitation), {
        status: 409,
        message: 'SESSION_FULL',
      });
      await put({ ...sessionKey(sessionId, 'SLOT#8'), expiresAt: now });
      assert.equal(
        (await access.redeem(lastSeat.invitation)).sessionId,
        sessionId,
      );

      const pending = await invite();
      const hostTicket = await access.hostTicket(sessionId, seed.hostId);
      await put({ ...seed, status: 'closed', version: 3 });
      await assert.rejects(access.redeem(pending.invitation), { status: 403 });
      assert.equal(
        (await connect('closed-host', hostTicket.ticket)).statusCode,
        403,
      );
    } finally {
      await client.send(new DeleteTableCommand({ TableName: table }));
    }
  },
);
