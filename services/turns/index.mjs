import { getSessionStore } from '../sessions/store.mjs';
import { mutateForHost } from './commands.mjs';
import { bodyFields, errorResponse, hostIdentity, json, sessionParam } from '../shared/http.mjs';

export function advanceForHost(store, sessionId, actorId, command) {
  return mutateForHost(store, sessionId, actorId, 'advance', command);
}

export async function turnsHttp(event, store) {
  try {
    const actor = hostIdentity(event);
    const id = sessionParam(event);
    const command = bodyFields(event, ['expectedVersion', 'idempotencyKey']);
    return json(200, await advanceForHost(store, id, actor, command));
  } catch (error) {
    return errorResponse(error);
  }
}

export const handler = async (event) => turnsHttp(event, await getSessionStore());
