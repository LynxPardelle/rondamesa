import { randomUUID } from 'node:crypto';
import { getSessionStore } from './store.mjs';
import { mutateForHost } from '../turns/commands.mjs';
import {
  bodyFields,
  errorResponse,
  hostIdentity,
  json,
  problem,
  sessionParam,
} from '../shared/http.mjs';

function newSession(input) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const order = input.turnOrder;
  if (
    !name ||
    name.length > 100 ||
    !Array.isArray(order) ||
    order.length === 0 ||
    order.length > 32 ||
    order.some(
      (player) => typeof player !== 'string' || !player.trim() || player.trim().length > 80,
    )
  ) {
    throw problem(400, 'INVALID_SESSION');
  }
  const turnOrder = order.map((player) => player.trim());
  if (new Set(turnOrder).size !== turnOrder.length) throw problem(400, 'INVALID_TURN_ORDER');
  return {
    sessionId: randomUUID(),
    name,
    turnOrder,
    activeIndex: 0,
    round: 1,
    version: 0,
    status: 'open',
  };
}

export async function sessionsHttp(event, store) {
  try {
    const actor = hostIdentity(event);
    if (event.routeKey === 'POST /api/sessions') {
      const state = newSession(bodyFields(event, ['name', 'turnOrder']));
      await store.create(state, actor);
      return json(201, state);
    }
    const id = sessionParam(event);
    if (event.routeKey === 'GET /api/sessions/{sessionId}') {
      const { state } = await store.snapshot(id, actor);
      if (!state) throw problem(404, 'SESSION_NOT_FOUND');
      return json(200, state);
    }
    if (event.routeKey === 'POST /api/sessions/{sessionId}/close') {
      const body = bodyFields(event, ['expectedVersion', 'idempotencyKey']);
      return json(200, await mutateForHost(store, id, actor, 'close', body));
    }
    return json(404, { error: 'NOT_FOUND' });
  } catch (error) {
    return errorResponse(error);
  }
}

export const handler = async (event) => sessionsHttp(event, await getSessionStore());
