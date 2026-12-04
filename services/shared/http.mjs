export function problem(statusCode, code) {
  return Object.assign(new Error(code), { statusCode, code });
}

export function hostIdentity(event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims;
  if (claims?.token_use !== 'access' || typeof claims.sub !== 'string' || !claims.sub.trim()) {
    throw problem(401, 'AUTHENTICATION_REQUIRED');
  }
  return claims.sub;
}

export function sessionParam(event) {
  const id = event.pathParameters?.sessionId;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(id))
    throw problem(400, 'INVALID_SESSION');
  return id;
}

export function bodyFields(event, allowed) {
  let input;
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
    input = JSON.parse(raw);
  } catch {
    throw problem(400, 'INVALID_JSON');
  }
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowed.includes(key))
  )
    throw problem(400, 'INVALID_INPUT');
  return input;
}

export function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  };
}

export function errorResponse(error) {
  if (['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT'].includes(error.code))
    return json(409, { error: error.code });
  if (error.statusCode) return json(error.statusCode, { error: error.code });
  console.error('Session request failed', {
    errorType: error.name,
    requestId: error.$metadata?.requestId,
  });
  return json(500, { error: 'INTERNAL_ERROR' });
}
