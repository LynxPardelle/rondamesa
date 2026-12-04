import { afterNextRender, Component, DestroyRef, inject, signal } from '@angular/core';
import { clearHost, currentAccess, restoreHost, Runtime, startLogin } from './auth';
import { api, ApiError, decideUpdate, TableState } from './table';
import { HealthStore } from './health.store';

interface Admission { sessionId: string; ticket: string; resumeToken?: string }
interface Guest { sessionId: string; resumeToken: string }

@Component({ selector: 'app-workspace', templateUrl: './workspace.html' })
export class Workspace {
  readonly health = inject(HealthStore);
  readonly table = signal<TableState | null>(null);
  readonly ready = signal(false);
  readonly host = signal(false);
  readonly waitingGuest = signal(false);
  readonly connected = signal(false);
  readonly busy = signal(false);
  readonly message = signal('');
  readonly inviteLink = signal('');
  readonly joining = signal(false);

  private config: Runtime = { cognitoDomain: '', clientId: '', socketUrl: '' };
  private token: string | null = null;
  private guest: Guest | null = null;
  private socket?: WebSocket;
  private target = '';
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private backoff = 1000;
  private retry?: { action: string; version: number; key: string };
  private incomingInvite = '';

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopSocket());
    afterNextRender(() => { void this.load(); void this.health.refresh(); });
  }

  private async load() {
    try {
      this.incomingInvite = new URLSearchParams(location.hash.slice(1)).get('invitacion') || '';
      this.joining.set(!!this.incomingInvite);
      const response = await fetch('/runtime-config.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('No se pudo cargar la configuración.');
      this.config = await response.json();
      this.token = await restoreHost(this.config);
      this.host.set(!!this.token);
      if (this.incomingInvite) return;
      const guest = sessionStorage.getItem('rondamesa.guest');
      const last = sessionStorage.getItem('rondamesa.table');
      if (guest) {
        this.guest = JSON.parse(guest);
        this.target = this.guest!.sessionId;
        this.waitingGuest.set(true);
        await this.openSocket();
      } else if (this.token && last) {
        await this.openTable(last);
      }
    } catch (e) { this.showError(e); }
    finally { this.ready.set(true); }
  }

  async run(work: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set('');
    try { await work(); } catch (e) { this.showError(e); }
    finally { this.busy.set(false); }
  }

  private showError(e: unknown) {
    if (e instanceof ApiError && e.status === 401 && !this.guest) {
      clearHost(); this.token = null; this.host.set(false);
      this.stopSocket(); this.table.set(null);
    }
    this.message.set(e instanceof Error ? e.message : 'No se pudo completar la operación.');
  }

  private async access() {
    this.token = await currentAccess(this.config);
    if (!this.token) throw new ApiError(401);
    return this.token;
  }

  login() { return this.run(() => startLogin(this.config)); }

  create(name: string, players: string) {
    return this.run(async () => {
      const turnOrder = players.split(/\r?\n/).map(p => p.trim()).filter(Boolean);
      if (!name.trim() || !turnOrder.length || new Set(turnOrder).size !== turnOrder.length)
        throw new Error('Escribe un nombre para la mesa y participantes distintos, uno por línea.');
      const state = await api<TableState>('sessions', { name: name.trim(), turnOrder }, await this.access());
      await this.useTable(state);
    });
  }

  reopen(id: string) { return this.run(() => this.openTable(id.trim())); }
  private async openTable(id: string) {
    if (!id) throw new Error('Escribe la clave de la mesa.');
    await this.useTable(await api<TableState>('sessions/' + encodeURIComponent(id), undefined, await this.access()));
  }
  private async useTable(state: TableState) {
    this.retry = undefined;
    this.stopSocket();
    this.target = state.sessionId;
    sessionStorage.setItem('rondamesa.table', this.target);
    this.table.set(state);
    if (state.status !== 'closed') await this.openSocket();
  }

  change(action: 'turns' | 'close') {
    return this.run(async () => {
      const state = this.table()!;
      if (action === 'close' && !confirm('¿Cerrar esta mesa? Se cancelarán las nuevas conexiones.')) return;
      // A live update may arrive after the commit but before its HTTP receipt.
      // Keep the original command until the server acknowledges it.
      if (this.retry?.action !== action)
        this.retry = { action, version: state.version, key: crypto.randomUUID() };
      try {
        const result = await api<{ state: TableState }>(this.path(action), {
          expectedVersion: this.retry.version, idempotencyKey: this.retry.key,
        }, await this.access());
        if (result.state.version >= (this.table()?.version ?? 0)) this.table.set(result.state);
        this.retry = undefined;
        if (this.table()?.status === 'closed') { this.inviteLink.set(''); this.stopSocket(); }
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          this.retry = undefined;
          await this.openTable(this.target);
        }
        throw error;
      }
    });
  }

  invite() {
    return this.run(async () => {
      const result = await api<{ invitation: string }>(this.path('invitations'), {}, await this.access());
      this.inviteLink.set(location.origin + '/#' + new URLSearchParams({ invitacion: result.invitation }));
    });
  }

  join(value = '') {
    return this.run(async () => {
      let invitation = value.trim() || this.incomingInvite;
      if (invitation.includes('#')) invitation = new URLSearchParams(invitation.split('#')[1]).get('invitacion') || '';
      if (!invitation) throw new Error('Escribe la invitación que te compartió el anfitrión.');
      const admission = await api<Admission>('join', { invitation });
      this.stopSocket();
      this.target = admission.sessionId;
      this.guest = { sessionId: this.target, resumeToken: admission.resumeToken! };
      sessionStorage.setItem('rondamesa.guest', JSON.stringify(this.guest));
      history.replaceState(null, '', '/');
      this.waitingGuest.set(true);
      this.table.set(null);
      this.joining.set(false);
      await this.openSocket(admission.ticket);
    });
  }

  private path(action: string) { return 'sessions/' + encodeURIComponent(this.target) + '/' + action; }

  private async openSocket(firstTicket?: string) {
    if (!this.config.socketUrl) throw new Error('La conexión en vivo requiere configurar el servicio WebSocket.');
    const generation = this.generation;
    try {
      const admission = firstTicket ? { ticket: firstTicket } : this.guest
        ? await api<Admission>('join/resume', { resumeToken: this.guest.resumeToken })
        : await api<Admission>(this.path('tickets'), {}, await this.access());
      if (generation !== this.generation) return;
      const url = new URL(this.config.socketUrl);
      url.searchParams.set('ticket', admission.ticket);
      const socket = this.socket = new WebSocket(url);
      socket.onopen = () => {
        if (generation !== this.generation) return;
        socket.send(JSON.stringify({ action: 'sync' }));
      };
      socket.onmessage = event => {
        if (generation !== this.generation) return;
        let update; try { update = JSON.parse(event.data); } catch { return; }
        const decision = decideUpdate(this.table(), update, this.target);
        if (decision === 'sync') socket.send(JSON.stringify({ action: 'sync' }));
        if (decision === 'apply') this.table.set(update.state);
        if (update.type === 'snapshot' && update.state?.sessionId === this.target) {
          this.connected.set(true); this.waitingGuest.set(false); this.backoff = 1000;
        }
        if (this.table()?.status === 'closed') this.stopSocket();
      };
      socket.onclose = () => { if (generation === this.generation) this.scheduleReconnect(); };
    } catch (e) {
      if (generation !== this.generation) return;
      if (!(e instanceof ApiError) || e.status >= 500 || e.status === 429) this.scheduleReconnect();
      throw e;
    }
  }

  private scheduleReconnect() {
    this.connected.set(false);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => { void this.openSocket().catch(e => this.showError(e)); }, this.backoff);
    this.backoff = Math.min(30000, this.backoff * 2);
  }

  private stopSocket() {
    this.generation++;
    clearTimeout(this.reconnectTimer);
    this.socket?.close();
    this.socket = undefined;
    this.connected.set(false);
    this.backoff = 1000;
  }

  leave() {
    this.stopSocket();
    this.guest = null; this.table.set(null); this.target = ''; this.incomingInvite = '';
    this.retry = undefined; this.inviteLink.set(''); this.joining.set(false);
    this.waitingGuest.set(false); this.message.set('');
    sessionStorage.removeItem('rondamesa.guest'); sessionStorage.removeItem('rondamesa.table');
    history.replaceState(null, '', '/');
  }

  logout() {
    this.leave(); clearHost(); this.token = null; this.host.set(false);
    if (this.config.cognitoDomain) {
      const url = new URL('/logout', this.config.cognitoDomain);
      url.search = new URLSearchParams({ client_id: this.config.clientId, logout_uri: location.origin + '/' }).toString();
      location.assign(url.href);
    }
  }

  isHostTable() { return !!this.token && !this.guest; }
}
