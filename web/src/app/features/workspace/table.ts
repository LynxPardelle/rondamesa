export interface TableState {
  sessionId: string;
  name: string;
  turnOrder: string[];
  activeIndex: number;
  round: number;
  version: number;
  status: string;
}

export interface SocketUpdate { type: string; state: TableState }

export function decideUpdate(current: TableState | null, update: SocketUpdate, sessionId: string): 'apply' | 'ignore' | 'sync' {
  if (!['snapshot', 'state'].includes(update?.type)) return 'ignore';
  const s = update.state;
  if (!s || s.sessionId !== sessionId || !Array.isArray(s.turnOrder) || !s.turnOrder.length ||
      !s.turnOrder.every(p => typeof p === 'string') || !Number.isSafeInteger(s.activeIndex) ||
      s.activeIndex < 0 || s.activeIndex >= s.turnOrder.length || !Number.isSafeInteger(s.version) ||
      s.version < 0 || !Number.isSafeInteger(s.round) || s.round < 1) return 'ignore';
  if (current && s.version <= current.version) return 'ignore';
  if (update.type === 'state' && (!current || s.version !== current.version + 1)) return 'sync';
  return 'apply';
}

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(({ 401: 'Tu acceso caducó. Vuelve a ingresar.', 403: 'No tienes acceso a esta mesa.',
      404: 'No se encontró la mesa o la invitación.', 409: 'La mesa cambió. Revisa el turno actual.',
      410: 'La invitación o la mesa ha caducado.', 429: 'Demasiadas solicitudes. Espera un momento.'
    } as Record<number, string>)[status] ?? 'No se pudo completar la solicitud. Inténtalo de nuevo.');
  }
}

export async function api<T>(path: string, body?: unknown, token?: string): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST', cache: 'no-store',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new ApiError(response.status);
  return response.json();
}
