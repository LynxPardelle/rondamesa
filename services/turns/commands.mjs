import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { advanceTurn } from '../domain/turn.mjs';
import { isContention } from '../sessions/store.mjs';
import { problem } from '../shared/http.mjs';

function closeSession(state, command, priorReceipt) {
  const commandDigest = createHash('sha256')
    .update(
      JSON.stringify(['close-session', state.sessionId, command.actorId, command.expectedVersion]),
    )
    .digest('hex');
  if (priorReceipt) {
    if (priorReceipt.commandDigest !== commandDigest) throw problem(409, 'IDEMPOTENCY_CONFLICT');
    return { state: priorReceipt.result, receipt: priorReceipt, replayed: true };
  }
  if (state.status !== 'open') throw problem(409, 'SESSION_CLOSED');
  if (state.version !== command.expectedVersion) throw problem(409, 'VERSION_CONFLICT');
  const closedAt = Math.floor(Date.now() / 1000);
  const result = {
    ...state,
    status: 'closed',
    closedAt,
    expiresAt: closedAt + 90 * 86400,
    version: state.version + 1,
  };
  return {
    state: result,
    receipt: {
      sessionId: state.sessionId,
      actorId: command.actorId,
      idempotencyKey: command.idempotencyKey,
      commandDigest,
      result,
    },
    replayed: false,
  };
}

export async function mutateForHost(store, id, actorId, operation, body) {
  if (
    !body ||
    Object.keys(body).some((key) => !['expectedVersion', 'idempotencyKey'].includes(key)) ||
    !Number.isSafeInteger(body.expectedVersion) ||
    body.expectedVersion < 0 ||
    typeof body.idempotencyKey !== 'string' ||
    !body.idempotencyKey.trim() ||
    body.idempotencyKey.length > 128
  ) {
    throw problem(400, 'INVALID_COMMAND');
  }
  const command = { ...body, actorId };
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const { state, receipt } = await store.snapshot(
        id,
        actorId,
        operation,
        command.idempotencyKey,
      );
      if (!state) throw problem(404, 'SESSION_NOT_FOUND');
      if (operation === 'advance' && state.status !== 'open' && !receipt)
        throw problem(409, 'SESSION_CLOSED');
      const next =
        operation === 'advance'
          ? advanceTurn(state, command, receipt)
          : closeSession(state, command, receipt);
      if (next.replayed || (await store.commit(actorId, operation, next))) return next;
    } catch (error) {
      if (!isContention(error)) throw error;
    }
    // Refresh membership, state and receipt together after any racing transaction.
    await delay(2 ** attempt * 15 + Math.random() * 12);
  }
  throw problem(503, 'SESSION_BUSY');
}
