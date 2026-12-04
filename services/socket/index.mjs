import {
  AccessError,
  connectionKey,
  createAccess,
  sessionKey,
} from '../join/access.mjs';
import { getAccessStore } from '../join/store.mjs';

const seconds = () => Math.floor(Date.now() / 1000);

export function makeAuthorizer(access) {
  return async (event) => {
    let effect = 'Deny';
    let principalId = 'unadmitted';
    try {
      const binding = await access.inspectTicket(
        event.queryStringParameters?.ticket,
      );
      effect = 'Allow';
      principalId = binding.actorId;
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
    }
    return {
      principalId,
      policyDocument: {
        Version: '2012-10-17',
        Statement: [
          {
            Action: 'execute-api:Invoke',
            Effect: effect,
            Resource: event.methodArn,
          },
        ],
      },
    };
  };
}

async function disconnect(store, connectionId, knownBinding) {
  const key = connectionKey(connectionId);
  const binding = knownBinding ?? (await store.get(key));
  if (!binding) return;
  await store.write([
    { Delete: { Key: key } },
    {
      Delete: {
        Key: sessionKey(binding.sessionId, 'CONNECTION#' + connectionId),
      },
    },
  ]);
}

function publicState(item) {
  const { sessionId, name, status, turnOrder, activeIndex, round, version } =
    item;
  return { sessionId, name, status, turnOrder, activeIndex, round, version };
}

// Read the current binding, membership and snapshot at one serializable point.
// Messages never supply an authoritative session ID or actor ID.
async function authorizedState(store, link, now) {
  const { sessionId, connectionId, actorId } = link;
  const [binding, member, state] = await store.readTogether([
    connectionKey(connectionId),
    sessionKey(sessionId, 'MEMBER#' + actorId),
    sessionKey(sessionId, 'STATE'),
  ]);
  if (
    !binding ||
    binding.expiresAt <= now ||
    binding.actorId !== actorId ||
    binding.sessionId !== sessionId ||
    !member?.active ||
    member.role !== binding.role ||
    (member.expiresAt != null && member.expiresAt <= now) ||
    !state ||
    state.sessionId !== sessionId ||
    !['open', 'closed'].includes(state.status) ||
    (member.role === 'host' && state.hostId !== actorId)
  )
    return null;
  return publicState(state);
}

export function createSocket(store, post, clock = seconds) {
  const access = createAccess(store, clock);
  async function deliver(link, type) {
    const state = await authorizedState(store, link, clock());
    if (!state) return false;
    try {
      await post(link.connectionId, { type, state });
      return true;
    } catch (error) {
      if (
        error.name !== 'GoneException' &&
        error.$metadata?.httpStatusCode !== 410
      )
        throw error;
      await disconnect(store, link.connectionId, link);
      return false;
    }
  }

  return {
    async route(event) {
      const { routeKey, connectionId } = event.requestContext;
      try {
        if (routeKey === '$connect') {
          await access.connect(
            event.queryStringParameters?.ticket,
            connectionId,
          );
        } else if (routeKey === '$disconnect') {
          await disconnect(store, connectionId);
        } else {
          let message;
          try {
            message = JSON.parse(event.body);
          } catch {
            throw new AccessError(400, 'INVALID_MESSAGE');
          }
          if (message?.action !== 'sync')
            throw new AccessError(400, 'UNKNOWN_ACTION');
          const link = await store.get(connectionKey(connectionId));
          if (!link || !(await deliver(link, 'snapshot')))
            throw new AccessError(403, 'ACCESS_DENIED');
        }
        return { statusCode: 200 };
      } catch (error) {
        if (!(error instanceof AccessError)) throw error;
        return { statusCode: error.status, body: error.message };
      }
    },

    async publish(event) {
      for (const record of event.Records) {
        const keys = record.dynamodb.Keys;
        if (record.eventName !== 'INSERT' || !keys.sk.S.startsWith('EVENT#'))
          continue;
        for await (const links of store.connections(keys.pk.S)) {
          await Promise.all(links.map((link) => deliver(link, 'state')));
        }
      }
    },
  };
}

let gateway;
async function send(connectionId, message) {
  const { ApiGatewayManagementApiClient, PostToConnectionCommand } =
    await import('@aws-sdk/client-apigatewaymanagementapi');
  gateway ??= new ApiGatewayManagementApiClient({
    endpoint: process.env.SOCKET_ENDPOINT,
  });
  await gateway.send(
    new PostToConnectionCommand({
      ConnectionId: connectionId,
      Data: Buffer.from(JSON.stringify(message)),
    }),
  );
}

export const authorize = async (event) =>
  makeAuthorizer(createAccess(await getAccessStore()))(event);
export const handler = async (event) =>
  createSocket(await getAccessStore(), send).route(event);
export const publish = async (event) =>
  createSocket(await getAccessStore(), send).publish(event);
