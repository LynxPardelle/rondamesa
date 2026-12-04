import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

const nowSeconds = () => Math.floor(Date.now() / 1000);
const secret = () => randomBytes(32).toString('base64url');
const digest = (value) => createHash('sha256').update(value).digest('hex');
export const sessionKey = (sessionId, sk) => ({
  pk: 'SESSION#' + sessionId,
  sk,
});
export const connectionKey = (connectionId) => ({
  pk: 'CONNECTION#' + connectionId,
  sk: 'BINDING',
});
const invitationKey = (id) => ({ pk: 'INVITATION#' + id, sk: 'JOIN' });
const ticketKey = (id) => ({ pk: 'TICKET#' + id, sk: 'CONNECT' });
const resumeKey = (id) => ({ pk: 'RESUME#' + id, sk: 'GUEST' });
const guestCapacity = 24;

export class AccessError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function secretHash(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new AccessError(403, 'ACCESS_DENIED');
  }
  return digest(value);
}

function check(
  Key,
  ConditionExpression,
  ExpressionAttributeValues,
  ExpressionAttributeNames,
) {
  return {
    ConditionCheck: {
      Key,
      ConditionExpression,
      ExpressionAttributeValues,
      ExpressionAttributeNames,
    },
  };
}
function openSession(sessionId, hostId) {
  const names = { '#status': 'status' };
  return hostId
    ? check(
        sessionKey(sessionId, 'STATE'),
        '#status = :open AND hostId = :host',
        { ':open': 'open', ':host': hostId },
        names,
      )
    : check(
        sessionKey(sessionId, 'STATE'),
        '#status = :open',
        { ':open': 'open' },
        names,
      );
}
function activeMember(sessionId, actorId, role, now) {
  return check(
    sessionKey(sessionId, 'MEMBER#' + actorId),
    '#active = :yes AND #role = :role AND (attribute_not_exists(expiresAt) OR expiresAt > :now)',
    { ':yes': true, ':role': role, ':now': now },
    { '#active': 'active', '#role': 'role' },
  );
}
const putNew = (Item) => ({
  Put: { Item, ConditionExpression: 'attribute_not_exists(pk)' },
});

function newTicket(sessionId, actorId, role, now) {
  const ticket = secret();
  const expiresAt = now + 60;
  return {
    response: { ticket, expiresAt },
    write: putNew({
      ...ticketKey(digest(ticket)),
      sessionId,
      actorId,
      role,
      expiresAt,
    }),
  };
}

export function createAccess(store, clock = nowSeconds) {
  return {
    async invite(sessionId, hostId) {
      const invitation = secret();
      const invitationId = digest(invitation);
      const expiresAt = clock() + 15 * 60;
      await store.write([
        openSession(sessionId, hostId),
        activeMember(sessionId, hostId, 'host', clock()),
        putNew({ ...invitationKey(invitationId), sessionId, expiresAt }),
      ]);
      return { invitationId, invitation, expiresAt };
    },

    async revoke(sessionId, hostId, invitationId) {
      if (!/^[a-f0-9]{64}$/.test(invitationId))
        throw new AccessError(400, 'INVALID_INVITATION_ID');
      await store.write([
        openSession(sessionId, hostId),
        activeMember(sessionId, hostId, 'host', clock()),
        {
          Delete: {
            Key: invitationKey(invitationId),
            ConditionExpression: 'sessionId = :session',
            ExpressionAttributeValues: { ':session': sessionId },
          },
        },
      ]);
    },

    async redeem(invitation) {
      const key = invitationKey(secretHash(invitation));
      const record = await store.get(key);
      const now = clock();
      if (!record || record.expiresAt <= now)
        throw new AccessError(403, 'ACCESS_DENIED');
      const { sessionId } = record;
      const guestId = 'guest-' + randomUUID();
      const resumeToken = secret();
      const ticket = newTicket(sessionId, guestId, 'guest', now);
      // TTL is cleanup only. Both redemption and reconnect enforce the logical deadline.
      const expiresAt = now + 24 * 3600;
      const admissions = [
        openSession(sessionId),
        {
          Delete: {
            Key: key,
            ConditionExpression: 'expiresAt > :now AND sessionId = :id',
            ExpressionAttributeValues: { ':now': now, ':id': sessionId },
          },
        },
        putNew({
          ...sessionKey(sessionId, 'MEMBER#' + guestId),
          role: 'guest',
          active: true,
          expiresAt,
        }),
        putNew({
          ...resumeKey(digest(resumeToken)),
          sessionId,
          actorId: guestId,
          expiresAt,
        }),
        ticket.write,
      ];
      const taken = new Set(
        (await store.guestSlots(sessionId))
          .filter((slot) => slot.expiresAt > now)
          .map((slot) => slot.sk),
      );
      const start = randomInt(guestCapacity);
      for (let offset = 0; offset < guestCapacity; offset++) {
        const sk = 'SLOT#' + ((start + offset) % guestCapacity);
        if (taken.has(sk)) continue;
        try {
          await store.write([
            ...admissions,
            {
              Put: {
                Item: { ...sessionKey(sessionId, sk), guestId, expiresAt },
                ConditionExpression:
                  'attribute_not_exists(pk) OR expiresAt <= :now',
                ExpressionAttributeValues: { ':now': now },
              },
            },
          ]);
          return { sessionId, guestId, resumeToken, ...ticket.response };
        } catch (error) {
          if (
            error.failedOperations?.at(-1) !== 'ConditionalCheckFailed' ||
            error.failedOperations.slice(0, -1).some((code) => code !== 'None')
          )
            throw error;
        }
      }
      // Report capacity only while the invitation and the session are still valid.
      await store.write([
        openSession(sessionId),
        check(key, 'expiresAt > :now', { ':now': clock() }),
      ]);
      throw new AccessError(409, 'SESSION_FULL');
    },

    async resume(resumeToken) {
      const key = resumeKey(secretHash(resumeToken));
      const record = await store.get(key);
      const now = clock();
      if (!record || record.expiresAt <= now)
        throw new AccessError(403, 'ACCESS_DENIED');
      const { sessionId, actorId } = record;
      const ticket = newTicket(sessionId, actorId, 'guest', now);
      await store.write([
        check(key, 'expiresAt > :now', { ':now': now }),
        openSession(sessionId),
        activeMember(sessionId, actorId, 'guest', now),
        ticket.write,
      ]);
      return { sessionId, guestId: actorId, ...ticket.response };
    },

    async hostTicket(sessionId, actorId) {
      const ticket = newTicket(sessionId, actorId, 'host', clock());
      await store.write([
        openSession(sessionId, actorId),
        activeMember(sessionId, actorId, 'host', clock()),
        ticket.write,
      ]);
      return ticket.response;
    },

    async inspectTicket(ticket) {
      const key = ticketKey(secretHash(ticket));
      const binding = await store.get(key);
      if (!binding || binding.expiresAt <= clock())
        throw new AccessError(403, 'ACCESS_DENIED');
      return binding;
    },

    async connect(ticket, connectionId) {
      const binding = await this.inspectTicket(ticket);
      const { sessionId, actorId, role } = binding;
      const now = clock();
      // API Gateway WebSocket connections have a maximum lifetime of two hours.
      const link = {
        sessionId,
        actorId,
        role,
        connectionId,
        expiresAt: now + 7200,
      };
      await store.write([
        openSession(sessionId, role === 'host' ? actorId : undefined),
        activeMember(sessionId, actorId, role, now),
        {
          Delete: {
            Key: ticketKey(secretHash(ticket)),
            ConditionExpression: 'expiresAt > :now',
            ExpressionAttributeValues: { ':now': now },
          },
        },
        putNew({ ...connectionKey(connectionId), ...link }),
        putNew({
          ...sessionKey(sessionId, 'CONNECTION#' + connectionId),
          ...link,
        }),
      ]);
    },
  };
}
