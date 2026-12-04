import { AccessError, createAccess } from './access.mjs';
import { getAccessStore } from './store.mjs';
import {
  bodyFields,
  errorResponse,
  hostIdentity,
  json,
  sessionParam,
} from '../shared/http.mjs';

function credentialBody(event, field) {
  if (typeof event.body !== 'string' || event.body.length > 2048)
    throw new AccessError(400, 'INVALID_BODY');
  return bodyFields(event, [field])[field];
}

export function makeJoinHandler(access) {
  return async (event) => {
    try {
      if (event.routeKey === 'POST /api/join')
        return json(
          201,
          await access.redeem(credentialBody(event, 'invitation')),
        );
      if (event.routeKey === 'POST /api/join/resume')
        return json(
          200,
          await access.resume(credentialBody(event, 'resumeToken')),
        );
      const hostId = hostIdentity(event);
      const sessionId = sessionParam(event);
      switch (event.routeKey) {
        case 'POST /api/sessions/{sessionId}/invitations':
          return json(201, await access.invite(sessionId, hostId));
        case 'DELETE /api/sessions/{sessionId}/invitations/{invitationId}':
          await access.revoke(
            sessionId,
            hostId,
            event.pathParameters.invitationId,
          );
          return { statusCode: 204, headers: { 'cache-control': 'no-store' } };
        case 'POST /api/sessions/{sessionId}/tickets':
          return json(201, await access.hostTicket(sessionId, hostId));
        default:
          return json(404, { error: 'NOT_FOUND' });
      }
    } catch (error) {
      if (error instanceof AccessError)
        return json(error.status, { error: error.message });
      return errorResponse(error);
    }
  };
}

export const handler = async (event) =>
  makeJoinHandler(createAccess(await getAccessStore()))(event);
