export interface Runtime {
  cognitoDomain: string;
  clientId: string;
  socketUrl: string;
}

const transactionKey = 'rondamesa.oauth';
const accessKey = 'rondamesa.host';

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function startLogin(config: Runtime): Promise<void> {
  if (!config.cognitoDomain || !config.clientId) throw new Error('El acceso de anfitrión requiere configurar Cognito en este ambiente.');
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = crypto.randomUUID();
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(transactionKey, JSON.stringify({ state, verifier }));
  const url = new URL('/oauth2/authorize', config.cognitoDomain);
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: location.origin + '/', response_type: 'code',
    scope: 'openid email', state, code_challenge_method: 'S256', code_challenge: challenge,
  }).toString();
  location.assign(url.href);
}

export async function restoreHost(config: Runtime): Promise<string | null> {
  const query = new URLSearchParams(location.search);
  if (query.has('code') || query.has('error')) {
    const saved = sessionStorage.getItem(transactionKey);
    sessionStorage.removeItem(transactionKey);
    history.replaceState(null, '', location.pathname + location.hash);
    if (!saved || query.has('error')) throw new Error('El ingreso no se completó. Puedes intentarlo de nuevo.');
    const tx = JSON.parse(saved);
    if (tx.state !== query.get('state')) throw new Error('La solicitud de ingreso caducó.');
    const response = await fetch(new URL('/oauth2/token', config.cognitoDomain), {
      method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: query.get('code')!,
        client_id: config.clientId, redirect_uri: location.origin + '/', code_verifier: tx.verifier }),
    });
    if (!response.ok) throw new Error('No se pudo completar el ingreso.');
    return saveToken(await response.json());
  }
  return currentAccess(config);
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
}

function saveToken(token: TokenResponse, previousRefresh?: string): string {
  if (!token || typeof token.access_token !== 'string' || !token.access_token ||
      !Number.isFinite(token.expires_in) || token.expires_in <= 0) throw new Error('Respuesta de identidad inválida.');
  sessionStorage.setItem(accessKey, JSON.stringify({
    value: token.access_token, expires: Date.now() + token.expires_in * 1000,
    refresh: token.refresh_token || previousRefresh,
  }));
  return token.access_token;
}

let renewal: Promise<string | null> | null = null;

export async function currentAccess(config: Runtime): Promise<string | null> {
  const saved = sessionStorage.getItem(accessKey);
  if (!saved) return null;
  const token = JSON.parse(saved);
  if (token.expires > Date.now() + 30000) return token.value;
  if (!token.refresh) {
    if (token.expires > Date.now()) return token.value;
    clearHost();
    return null;
  }
  // One in-flight exchange per tab also handles a provider that rotates refresh tokens.
  renewal ??= refresh(config, saved, token.refresh).finally(() => { renewal = null; });
  return renewal;
}

async function refresh(config: Runtime, previous: string, refreshToken: string): Promise<string | null> {
  const response = await fetch(new URL('/oauth2/token', config.cognitoDomain), {
    method: 'POST', body: new URLSearchParams({
      grant_type: 'refresh_token', client_id: config.clientId, refresh_token: refreshToken,
    }),
  });
  if (sessionStorage.getItem(accessKey) !== previous) return null;
  if (!response.ok) {
    if (response.status === 400 || response.status === 401) {
      clearHost();
      return null;
    }
    throw new Error('No se pudo renovar la sesión. Inténtalo de nuevo.');
  }
  const token = await response.json();
  if (sessionStorage.getItem(accessKey) !== previous) return null;
  return saveToken(token, refreshToken);
}

export function clearHost() {
  sessionStorage.removeItem(accessKey);
  sessionStorage.removeItem(transactionKey);
}
