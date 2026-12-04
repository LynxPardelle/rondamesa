import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccess } from './access.mjs';
import { makeJoinHandler } from './index.mjs';
import { makeAuthorizer } from '../socket/index.mjs';

test('HTTP invitation management accepts only authenticated access-token identities', async () => {
  const event = {
    routeKey: 'POST /api/sessions/{sessionId}/invitations',
    pathParameters: { sessionId: 'fixture' },
    body: JSON.stringify({ hostId: 'someone-else' }),
  };
  const handler = makeJoinHandler({
    invite: (sessionId, actorId) => ({ sessionId, actorId }),
  });
  assert.equal((await handler(event)).statusCode, 401);
  event.requestContext = {
    authorizer: { jwt: { claims: { sub: 'host', token_use: 'id' } } },
  };
  assert.equal((await handler(event)).statusCode, 401);
  event.requestContext.authorizer.jwt.claims.token_use = 'access';
  assert.deepEqual(JSON.parse((await handler(event)).body), {
    sessionId: 'fixture',
    actorId: 'host',
  });
});

test('malformed credentials fail before storage and expired tickets deny the WebSocket authorizer', async () => {
  const handler = makeJoinHandler(createAccess({}));
  const event = { routeKey: 'POST /api/join', body: '{' };
  assert.equal((await handler(event)).statusCode, 400);
  event.body = JSON.stringify({ invitation: 'arbitrarily-short' });
  assert.equal((await handler(event)).statusCode, 403);
  const authorize = makeAuthorizer(
    createAccess({ get: () => ({ actorId: 'guest', expiresAt: 7 }) }, () => 7),
  );
  const result = await authorize({
    methodArn: 'arn:example:fixture',
    queryStringParameters: { ticket: 'a'.repeat(43) },
  });
  assert.equal(result.policyDocument.Statement[0].Effect, 'Deny');
  assert.equal(result.principalId, 'unadmitted');
});
