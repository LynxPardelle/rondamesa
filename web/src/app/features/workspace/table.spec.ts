import { describe, it, expect } from 'vitest';
import { decideUpdate, TableState } from './table';

const snapshot: TableState = { sessionId: 'mesa-ficticia', name: 'La torre', turnOrder: ['Ada', 'Sol'], round: 1, version: 5, activeIndex: 0, status: 'active' };
describe('actualizaciones de la mesa', () => {
  it('recupera saltos con snapshot e ignora duplicados y sesiones ajenas', () => {
    const next = { ...snapshot, version: 8 };
    expect(decideUpdate(snapshot, { type: 'state', state: next }, snapshot.sessionId)).toBe('sync');
    expect(decideUpdate(snapshot, { type: 'snapshot', state: next }, snapshot.sessionId)).toBe('apply');
    expect(decideUpdate(next, { type: 'state', state: next }, snapshot.sessionId)).toBe('ignore');
    expect(decideUpdate(null, { type: 'snapshot', state: next }, 'otra')).toBe('ignore');
  });
});
