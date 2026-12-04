import { reqHandler } from './server/server.mjs';

// Only HTML and public browser configuration belong to this origin.
// S3 handles assets; API Gateway handles /api/* and credentials.
export async function handler(event) {
  const headers = {
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
  };
  const method = event.requestContext?.http?.method;
  if (!['GET', 'HEAD'].includes(method)) return { statusCode: 405, headers: { ...headers, allow: 'GET, HEAD' }, body: '' };
  const path = event.rawPath;
  if (path === '/runtime-config.json') {
    const config = {
      cognitoDomain: process.env.COGNITO_DOMAIN || '',
      clientId: process.env.COGNITO_CLIENT_ID || '',
      socketUrl: process.env.WEBSOCKET_URL || '',
    };
    return { statusCode: 200, headers: { ...headers, 'content-type': 'application/json' }, body: method === 'HEAD' ? '' : JSON.stringify(config) };
  }
  if (path !== '/') return { statusCode: 404, headers, body: '' };
  // The landing page never needs OAuth callback values or invitation secrets.
  const url = new URL('/', process.env.PUBLIC_ORIGIN);
  const response = await reqHandler(new Request(url));
  if (!response) return { statusCode: 404, headers, body: '' };
  return {
    statusCode: response.status,
    headers: { ...Object.fromEntries(response.headers), ...headers },
    body: method === 'HEAD' ? '' : await response.text(),
  };
}
