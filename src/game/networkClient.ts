import { ClientMessage, ServerMessage, PlayerInput, Position, WORLD_SIZE } from '../shared/types';

/**
 * Why a typed address cannot be opened from this page, or null when it can.
 *
 * An `https:` page may not open a plain-`http:` server: the browser rewrites the
 * attempt to https/wss, nothing answers TLS, and what the player sees is a bare
 * handshake error with no explanation. Loopback is excused because browsers
 * treat `http://localhost` as a trustworthy origin and allow it. A bare
 * `host:port` is not judged here — it is assumed to speak the page's protocol,
 * which is what a server behind TLS does.
 */
export function httpAddressBlockReason(raw: string | undefined, pageProtocol: string): string | null {
  const typed = (raw ?? '').trim();
  if (!typed || pageProtocol !== 'https:') return null;
  if (!/^(http|ws):\/\//i.test(typed)) return null;
  let hostname: string;
  try {
    // ws:// is not a URL scheme the parser knows; http:// is the same authority.
    hostname = new URL(typed.replace(/^ws:/i, 'http:')).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null; // not an address at all; the connect path reports it
  }
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname.endsWith('.localhost')) return null;
  const address = typed.replace(/^(http|ws):\/\//i, '');
  return `This page is https, so the browser blocks a plain-http server — ${address} can't be opened from here. Open http://${address} in this browser instead, or use an https address for the game.`;
}

/** The WebSocket URL for a server address however it was typed or pasted.
 *
 *  Accepts `http://host:port`, `https://host`, `ws://…`, `wss://…` and a bare
 *  `host:port`. The WebSocket constructor takes only ws/wss, so prefixing an
 *  explicit `http://` address produced `ws://http//host` — a hostname no browser
 *  can resolve — and an invite link with a pasted or typed http address could
 *  never connect. An explicit scheme keeps its TLS choice (http → ws,
 *  https → wss); a bare address speaks the page's protocol. */
export function websocketUrlOf(raw: string, pageProtocol: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const scheme = /^(wss?|https?):\/\//i.exec(trimmed);
  const name = scheme?.[1].toLowerCase();
  // Not "ends with s": that reads plain `ws` as secure and would upgrade it.
  const secure = name ? name === 'https' || name === 'wss' : pageProtocol === 'https:';
  const address = scheme ? trimmed.slice(scheme[0].length) : trimmed;
  return `${secure ? 'wss:' : 'ws:'}//${address}`;
}

/** Most fallback posts kept waiting for a slow server. The game sends input at
 *  20 Hz, so a backlog without a limit would hold minutes of stale moves. */
const MAX_PENDING_HTTP_SENDS = 20;

/** Continuous state that a newer message makes stale: the player's input and a
 *  driven vehicle's throttle. Only the newest one is worth sending. */
function isStaleInput(message: ClientMessage): boolean {
  return message.type === 'playerInput' || message.type === 'driveJeep';
}

/** One-shot messages that only spark a local effect. They are dropped under
 *  pressure; no game state depends on them. */
function isDisposable(message: ClientMessage): boolean {
  return message.type === 'footstep' || message.type === 'ping';
}

export class NetworkClient {
  private ws: WebSocket | null = null;
  private sse: EventSource | null = null;
  private channel: BroadcastChannel | null = null;
  private messageHandlers: Map<string, (message: any) => void> = new Map();
  private reconnectDelay = 2000;
  /** Pending retry after a fallback stream is dropped by a proxy. */
  private reconnectTimer: number | null = null;
  private serverUrl: string;
  private onConnectCallback: (() => void) | null = null;
  private onDisconnectCallback: (() => void) | null = null;
  /** Set once per lost session, so the game hears "disconnected" exactly once. */
  private disconnectNotified = false;
  /** True after an intentional teardown: its socket events are not failures. */
  private closedByUser = false;
  /** Timers owned by an in-flight connect(); none may outlive a teardown. */
  private connectTimers: ReturnType<typeof setTimeout>[] = [];
  
  public localPeerId: string;
  public assignedPlayerId: string | null = null;
  /** Session token from `init`; the HTTP/SSE fallback must present it so the
   *  server can bind a POSTed message to this connection's player. */
  private sessionToken: string | null = null;
  /** Messages sent before `init` (token) arrives, flushed once it does. */
  private queuedMessages: ClientMessage[] = [];
  /** Fallback posts waiting for their turn. They go out one at a time, in send
   *  order, so a later action cannot overtake an earlier one. The list is
   *  capped: under pressure a stale input is folded into the newest one or
   *  dropped, never queued forever. */
  private httpPending: Array<{ url: string; body: string; message: ClientMessage }> = [];
  private httpSending = false;
  /** True after a fallback POST failed, until one succeeds. The game hears
   *  about the lost action once per failure streak, not once per frame. */
  private httpSendFailed = false;
  private onSendErrorCallback: ((message: ClientMessage, error: unknown) => void) | null = null;
  public transport: 'websocket' | 'sse' | 'broadcast' | 'connecting' = 'connecting';
  /** Identity asserted on every session — see adoptSession(). */
  private team: 'red' | 'blue';
  private name: string;
  /** Sent only when the host made the server private; never logged. */
  private password: string;
  private lastKnownPos: Position = { x: 0, y: 10, z: 0 };
  private connectedPeers: Set<string> = new Set();
  private wsConnected = false;
  private sseConnected = false;

  constructor(serverUrl?: string, team: 'red' | 'blue' = 'blue', name = 'Soldier', password = '') {
    this.localPeerId = `peer_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    this.team = team;
    this.name = name;
    this.password = password;

    // Every address reaches the socket through websocketUrlOf: an invite link's
    // `&server=`, the lobby field and a discovered server were each typed,
    // pasted or advertised in whatever form they had. No address named means
    // the page's own host serves the game; with no page (a test, a headless
    // import) there is nobody to ask, so dial the local server.
    const page = typeof window !== 'undefined' ? window.location : null;
    this.serverUrl = websocketUrlOf(
      serverUrl?.trim() || (page ? page.host : 'localhost:3000'),
      page ? page.protocol : 'http:',
    );

    // Initialize BroadcastChannel for instant zero-latency multi-tab/window mesh sync
    this.initBroadcastChannel();
  }

  private initBroadcastChannel(): void {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.channel = new BroadcastChannel('voxel_fps_multiplayer_mesh');
        this.channel.onmessage = (event) => {
          this.handleBroadcastMessage(event.data);
        };
      } catch (err) {
        console.warn('BroadcastChannel not available:', err);
      }
    }
  }

  private handleBroadcastMessage(data: any): void {
    if (!data || !data.senderId || data.senderId === this.localPeerId) return;
    // When a server is active it owns player and vehicle state. BroadcastChannel
    // peer duplicates otherwise appear as ghost on-foot players beside jeeps.
    if (this.wsConnected || this.sseConnected) return;

    switch (data.type) {
      case 'peer_join':
        this.connectedPeers.add(data.senderId);
        // Dispatch playerJoined
        this.handleMessage({
          type: 'playerJoined',
          playerId: data.senderId,
          state: {
            id: data.senderId,
            name: data.name || 'Remote Soldier',
            team: (data.team as 'red' | 'blue') || 'red',
            position: data.position || { x: 0, y: 10, z: 0 },
            rotation: { yaw: 0, pitch: 0 },
            velocity: { x: 0, y: 0, z: 0 },
            hp: 100,
            isDead: false,
            equipment: 'rifle',
            isAiming: false,
            isCrouching: false,
            isSprinting: false,
            carryingFlag: false,
          },
        } as any);

        // Reply with our presence so the new peer knows about us!
        this.channel?.postMessage({
          type: 'peer_announce',
          senderId: this.localPeerId,
          name: this.name,
          team: this.team,
          position: this.lastKnownPos,
        });
        break;

      case 'peer_announce':
        this.connectedPeers.add(data.senderId);
        this.handleMessage({
          type: 'playerJoined',
          playerId: data.senderId,
          state: {
            id: data.senderId,
            name: data.name || 'Remote Soldier',
            team: (data.team as 'red' | 'blue') || 'red',
            position: data.position || { x: 0, y: 10, z: 0 },
            rotation: { yaw: 0, pitch: 0 },
            velocity: { x: 0, y: 0, z: 0 },
            hp: 100,
            isDead: false,
            equipment: 'rifle',
            isAiming: false,
            isCrouching: false,
            isSprinting: false,
            carryingFlag: false,
          },
        } as any);
        break;

      case 'peer_input':
        this.handleMessage({
          type: 'playerUpdated',
          playerId: data.senderId,
          state: {
            id: data.senderId,
            name: data.name || 'Remote Soldier',
            team: (data.team as 'red' | 'blue') || 'red',
            position: data.input.position || { x: 0, y: 10, z: 0 },
            rotation: { yaw: data.input.yaw, pitch: data.input.pitch },
            velocity: { x: 0, y: 0, z: 0 },
            hp: 100,
            isDead: false,
            equipment: data.input.equipment || 'rifle',
            isAiming: false,
            isCrouching: data.input.crouch || false,
            isSprinting: data.input.sprint || false,
            carryingFlag: false,
          },
        } as any);
        break;

      case 'peer_shot':
        this.handleMessage({
          type: 'playerShot',
          playerId: data.senderId,
          origin: data.origin,
          direction: data.direction,
          weapon: data.weapon || 'rifle',
        } as any);
        break;

      case 'peer_flag_picked':
        this.handleMessage({
          type: 'flagPickedUp',
          playerId: data.senderId,
          flagTeam: data.flagTeam,
        } as any);
        break;

      case 'peer_flag_dropped':
        this.handleMessage({
          type: 'flagDropped',
          position: data.position,
          flagTeam: data.flagTeam,
        } as any);
        break;

      case 'peer_flag_returned':
        this.handleMessage({
          type: 'flagReturned',
          flagTeam: data.flagTeam,
        } as any);
        break;

      case 'peer_flag_captured':
        this.handleMessage({
          type: 'flagCaptured',
          playerId: data.senderId,
          team: data.team,
          captures: data.captures || { red: 0, blue: 0 },
        } as any);
        break;

      case 'peer_leave':
        this.connectedPeers.delete(data.senderId);
        this.handleMessage({
          type: 'playerLeft',
          playerId: data.senderId,
        } as any);
        break;
    }
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  /** HTTP origin of the configured game server, for the SSE/HTTP fallback.
   *
   *  It must follow `&server=`, not the page origin: on a static host (GitHub
   *  Pages) a relative path asks the static host for game routes it does not
   *  serve, so the fallback 404s and the game looks dead even when a server is
   *  configured. */
  private httpBaseUrl(): string {
    return this.serverUrl.replace(/^ws/i, 'http').replace(/\/+$/, '');
  }

  /** True while the socket can still carry this session (open or handshaking).
   *
   *  A handshake that has not finished is not a dead socket: while the arena
   *  boots the main thread is blocked ~50s (measured: 21s WebGL context, 28s
   *  first frame), so the upgrade sits CONNECTING in the browser's network
   *  service long past a fallback timer's deadline. Falling back then opened an
   *  SSE stream that registered a SECOND server player beside a socket that
   *  connected a moment later — two roster entries, one human. */
  private socketPending(): boolean {
    const socket = this.ws;
    // No socket at all is not a pending one: the fallback is the only transport.
    if (!socket) return false;
    return socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING;
  }

  /** Drop a fallback stream that a live socket has superseded.
   *
   *  The server registers one player per stream, so a stream left open beside a
   *  healthy socket was a duplicate session for the same human. Only a
   *  supersession closes a stream this way: a stream that is *lost* still
   *  reports its disconnect through sse.onerror. */
  private closeSseStream(): void {
    this.sseConnected = false;
    // Inputs queued for a stream that will never carry them are stale by the
    // time they could be posted, and the socket is sending live ones.
    this.queuedMessages = [];
    if (!this.sse) return;
    this.sse.onopen = null;
    this.sse.onmessage = null;
    this.sse.onerror = null;
    try { this.sse.close(); } catch { /* already closed */ }
    this.sse = null;
  }

  getTransport(): string {
    if (this.wsConnected) return 'WebSocket';
    if (this.sseConnected) return 'HTTP SSE';
    if (this.channel) return 'Multi-Tab Mesh';
    return 'Connecting...';
  }

  getConnectedPeerCount(): number {
    return this.connectedPeers.size;
  }

  connect(): Promise<void> {
    this.closedByUser = false;
    // disconnect() closes the BroadcastChannel; a reconnect opens a fresh one.
    if (!this.channel) this.initBroadcastChannel();
    // A previous connect() must not act on the socket this one is opening.
    this.clearConnectTimers();
    return new Promise((resolve) => {
      let settled = false;

      const finishConnect = (transportType: 'websocket' | 'sse', connectedBefore?: boolean) => {
        // A real transport makes this client connected even when connect() has
        // already given up and settled on the multi-tab mesh. Booting the arena
        // blocks the main thread for ~50s on a slow GPU (measured: 21s WebGL
        // context, 28s first frame), so the socket's `init` is only handled after
        // the 3.5s mesh fallback has fired. The old `if (!settled)` guard treated
        // that late socket as "nothing to do" and left wsConnected false for the
        // whole session: state streamed in while the loading screen told the
        // player the server never answered and the match gave up on them.
        const wasConnected = connectedBefore ?? this.isConnected();
        if (transportType === 'websocket') {
          this.wsConnected = true;
          // The socket owns the session now: a stream opened while it was
          // handshaking must not stay open as a second server player.
          if (this.sse || this.sseConnected) this.closeSseStream();
        } else {
          this.sseConnected = true;
        }
        if (!wasConnected) {
          // First real transport of this connect(): it owns the session. A
          // transport that replaces an ended one is a fresh server session and
          // must send join again, which is what onConnect does.
          this.transport = transportType;
          this.disconnectNotified = false;
          this.onConnectCallback?.();
        } else if (transportType === 'websocket' && this.transport !== 'websocket') {
          // The stream that was carrying the session has been superseded.
          this.transport = 'websocket';
        }
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      // 1. Try WebSocket primary connection
      try {
        // A retry must not leave the previous socket dangling.
        if (this.ws) {
          // Detach every handler: a retry must not have the old socket report a
          // connect, a message or a failure for the session this call opens.
          // Only `onclose` was detached, so a late `init` from the old socket
          // could mark this client connected on a socket it was closing.
          this.ws.onopen = null;
          this.ws.onmessage = null;
          this.ws.onclose = null;
          this.ws.onerror = null;
          try { this.ws.close(); } catch { /* already closed */ }
          this.ws = null;
        }
        this.ws = new WebSocket(this.serverUrl);

        // A slow upgrade is not a failure. Over a tunnel or a slow mobile link
        // the handshake plus the ~100 KB `init` frame takes a couple of seconds,
        // and the old 2.2s cut-off moved those players onto the SSE stream. Any
        // proxy that caps long-lived responses (Serveo closes a stream at ~10s)
        // then closed that stream, EventSource silently re-opened it as a
        // brand-new player, and the game looped connect -> join -> leave forever
        // while looking "connected". Only fall back once the socket is really
        // unusable, and give the init frame time to arrive.
        // A handshake still in progress is not a failure either. Poll it a
        // bounded number of times instead of falling back onto it, because
        // opening the stream beside a CONNECTING socket is what minted the
        // duplicate session above. A handshake that never completes after those
        // polls is treated as dead: its handlers are detached, it is closed, and
        // only then does the fallback stream open.
        const WS_HANDSHAKE_POLLS = 3;
        let handshakePolls = 0;
        let wsTimeout: ReturnType<typeof setTimeout> | null = null;
        const armWsTimeout = (): void => {
          wsTimeout = setTimeout(() => {
            if (this.closedByUser) return;
            if (this.wsConnected || this.sseConnected) return;
            // Still open: the 8s init timeout below is what decides a silent socket.
            if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
            if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
              if (handshakePolls < WS_HANDSHAKE_POLLS) {
                handshakePolls++;
                armWsTimeout();
                return;
              }
              const stuck = this.ws;
              stuck.onopen = null;
              stuck.onmessage = null;
              stuck.onclose = null;
              stuck.onerror = null;
              try { stuck.close(); } catch { /* already closed */ }
              this.ws = null;
            }
            this.connectSSE(finishConnect);
          }, 10000);
          this.connectTimers.push(wsTimeout);
        };
        armWsTimeout();

        // An accepted upgrade is not a working session: a proxy or a half-open
        // socket can complete the handshake and never deliver the `init` frame.
        // Treating that as connected made Beta look alive while no state ever
        // arrived — bots frozen and every mine/build/shoot silently dropped.
        let initTimeout: ReturnType<typeof setTimeout> | null = null;
        const failSilentSocket = (why: string) => {
          if (initTimeout) { clearTimeout(initTimeout); initTimeout = null; }
          if (this.closedByUser) return;
          if (this.wsConnected || this.sseConnected) return;
          console.warn(`WebSocket ${why} — dropping it and retrying`);
          try { this.ws?.close(); } catch { /* ignore */ }
          this.ws = null;
          this.connectSSE(finishConnect);
        };

        this.ws.onopen = () => {
          if (wsTimeout) clearTimeout(wsTimeout);
          initTimeout = setTimeout(() => failSilentSocket('delivered no init within 8s'), 8000);
          this.connectTimers.push(initTimeout);
        };

        this.ws.onmessage = (event) => {
          if (!this.wsConnected) {
            if (initTimeout) { clearTimeout(initTimeout); initTimeout = null; }
            finishConnect('websocket');
          }
          try {
            this.handleMessage(JSON.parse(event.data) as ServerMessage);
          } catch (error) {
            console.error('Error parsing WS message:', error);
          }
        };

        this.ws.onclose = () => {
          const hadSession = this.wsConnected;
          this.wsConnected = false;
          // Leaving online play (or being kicked) closes this socket on purpose:
          // it must not look like a dropped session or start a reconnect.
          if (this.closedByUser) return;
          if (hadSession) this.notifyDisconnect();
          if (!this.sseConnected) {
            this.connectSSE(finishConnect);
          }
        };

        this.ws.onerror = (error) => {
          if (this.closedByUser) return;
          console.warn('WebSocket connection note (initiating fallback):', error);
          if (!this.wsConnected && !this.sseConnected) {
            this.connectSSE(finishConnect);
          }
        };
      } catch (error) {
        console.warn('WebSocket init exception, falling back to SSE:', error);
        this.connectSSE(finishConnect);
      }

      // If both fail, resolve with Multi-Tab mesh active
      const broadcastFallback = setTimeout(() => {
        if (this.closedByUser) return;
        if (!settled) {
          settled = true;
          this.transport = 'broadcast';
          if (this.onConnectCallback) this.onConnectCallback();
          resolve();
        }
      }, 3500);
      this.connectTimers.push(broadcastFallback);
    });
  }

  private connectSSE(onSuccess?: (type: 'sse', connectedBefore?: boolean) => void): void {
    // A fallback timer from the previous connection can fire after the player
    // left; it must not revive a session that was deliberately ended.
    if (this.closedByUser) return;
    if (this.sse || this.sseConnected || typeof window === 'undefined') return;
    // Never open a second session beside a socket that is open or handshaking;
    // its own close/error handlers call back in once it is really down.
    if (this.socketPending()) return;

    try {
      const sseUrl = `${this.httpBaseUrl()}/api/game/events`;
      const stream = new EventSource(sseUrl);
      this.sse = stream;

      stream.onopen = () => {
        if (this.sse !== stream) return;
        // A socket that took the session while this stream was handshaking
        // outranks it: close the stream instead of keeping two server sessions.
        if (this.wsConnected) {
          this.closeSseStream();
          return;
        }
        // Measure connectivity before marking the stream open: finishConnect
        // uses this to tell a first connection from a fallback replacement.
        const wasConnected = this.isConnected();
        this.sseConnected = true;
        this.disconnectNotified = false;
        this.transport = 'sse';
        if (onSuccess) onSuccess('sse', wasConnected);
        else if (!wasConnected) this.onConnectCallback?.();
      };

      stream.onmessage = (event) => {
        if (this.sse !== stream) return;
        try {
          if (!event.data || event.data.startsWith(':')) return;
          this.handleMessage(JSON.parse(event.data) as ServerMessage);
        } catch (err) {
          console.error('Error parsing SSE event data:', err);
        }
      };

      // EventSource reopens by itself, but a reopened stream is a *new* server
      // session: the old player leaves and a fresh one joins. Behind a proxy that
      // cuts long-lived streams that is an endless join/leave loop, so drop the
      // dead stream and go back to the WebSocket transport instead. The error
      // fires while EventSource is still auto-reconnecting (readyState
      // CONNECTING), so waiting for CLOSED never closed it and the loop ran on.
      stream.onerror = () => {
        if (this.closedByUser || this.sse !== stream) return;
        console.warn('SSE stream interrupted — closing it and retrying');
        const hadSession = this.sseConnected;
        try { stream.close(); } catch { /* already closed */ }
        this.sse = null;
        this.sseConnected = false;
        if (hadSession) this.notifyDisconnect();
        if (this.transport === 'sse') this.transport = 'connecting';
        if (this.reconnectTimer === null) {
          this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            if (this.wsConnected || this.sseConnected) return;
            this.connect();
          }, this.reconnectDelay);
        }
      };
    } catch (err) {
      console.warn('SSE fallback error:', err);
    }
  }

  private handleMessage(message: ServerMessage): void {
    // Both transports funnel through here, so a session is adopted — and joined —
    // in exactly one place, whether it arrived on the socket or a reopened stream.
    if (message.type === 'init') this.adoptSession(message);
    const handler = this.messageHandlers.get(message.type);
    if (handler) {
      handler(message);
    }
  }

  /** Take ownership of a freshly opened server session and join it. */
  private adoptSession(message: ServerMessage): void {
    const init = message as { playerId?: string; sessionToken?: unknown };
    if (typeof init.playerId === 'string') this.assignedPlayerId = init.playerId;
    this.sessionToken = typeof init.sessionToken === 'string' ? init.sessionToken : null;
    this.send({
      type: 'join',
      team: this.team,
      name: this.name,
      // The arena was already built from /api/status before this session, so
      // name its size here: the server refuses a client whose world differs.
      mapSize: WORLD_SIZE,
      ...(this.password ? { password: this.password } : {}),
    });
    // Actions queued before init are only valid after the session has joined;
    // the server rejects every non-join message from an unjoined player.
    this.flushQueuedMessages();
  }

  send(message: ClientMessage): void {
    // 1. Send via WebSocket if open
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    } else if (this.sseConnected && this.sessionToken) {
      // 2. Send via HTTP POST, authenticated by the session token from `init`.
      this.postSse(message);
    } else if (this.sseConnected) {
      // A latency probe is disposable. Queueing it until init would answer a
      // timestamp from before the session existed, so drop it and let the next
      // probe measure the live connection.
      if (message.type === 'ping') return;
      // init has not landed yet — hold the message (bounded) until it does.
      if (this.queuedMessages.length < 50) this.queuedMessages.push(message);
    }

    // 3. Always mirror to local browser tabs for immediate zero-latency peer sync
    if (this.channel) {
      this.mirrorToLocalPeers(message);
    }
  }

  private postSse(message: ClientMessage): void {
    if (!this.sessionToken) return;
    const url = `${this.httpBaseUrl()}/api/game/message`;
    // Serialise the body now, so the action is exactly what the game sent even
    // if the object is reused before this post runs.
    const body = JSON.stringify({ token: this.sessionToken, message });
    // The fallback has no socket ordering of its own, so posts wait in a queue
    // and leave one at a time. A slow server must not grow that queue without
    // limit: stale input is folded into the newest copy or dropped, while real
    // actions always keep their place.
    this.enqueueHttpSend({ url, body, message });
    void this.drainHttpSends();
  }

  /** Add one fallback post to the queue, or drop/fold it when the queue is full.
   *  A real action is never dropped: it evicts a stale input instead. */
  private enqueueHttpSend(entry: { url: string; body: string; message: ClientMessage }): void {
    const pending = this.httpPending;
    const full = pending.length >= MAX_PENDING_HTTP_SENDS;
    if (isStaleInput(entry.message)) {
      // Fold the newest input into the queued copy of the same kind, so the list
      // never holds two versions of one moving player or one vehicle. This only
      // moves a state update earlier; real actions keep their relative order.
      for (let i = pending.length - 1; i >= 0; i--) {
        if (pending[i].message.type === entry.message.type) {
          pending[i] = entry;
          return;
        }
      }
      // No queued input to fold into: under pressure this move is stale by the
      // time it would be sent, so drop it.
      if (full) return;
      pending.push(entry);
      return;
    }
    if (full && isDisposable(entry.message)) return;
    if (full) {
      // Make room for a real action: the oldest stale input is the least worth
      // keeping.
      const stale = pending.findIndex(item => isStaleInput(item.message) || isDisposable(item.message));
      if (stale >= 0) pending.splice(stale, 1);
    }
    pending.push(entry);
  }

  /** Send the waiting fallback posts one at a time, in queue order. */
  private async drainHttpSends(): Promise<void> {
    if (this.httpSending) return;
    this.httpSending = true;
    try {
      while (this.httpPending.length > 0) {
        const entry = this.httpPending.shift();
        if (!entry) break;
        try {
          await this.postOneSse(entry.url, entry.body);
        } catch (err) {
          // Keep sending the actions behind the lost one.
          console.warn('HTTP game message send failed:', err);
          if (!this.httpSendFailed) {
            this.httpSendFailed = true;
            this.onSendErrorCallback?.(entry.message, err);
          }
        }
      }
    } finally {
      this.httpSending = false;
    }
  }

  /** One fallback POST. A non-2xx answer is a lost action, not a success. */
  private async postOneSse(url: string, body: string): Promise<void> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status || 'error'} from the game server`);
    }
    this.httpSendFailed = false;
  }

  private flushQueuedMessages(): void {
    if (!this.sessionToken || !this.sseConnected || this.queuedMessages.length === 0) return;
    const queued = this.queuedMessages;
    this.queuedMessages = [];
    for (const message of queued) this.postSse(message);
  }

  private mirrorToLocalPeers(message: ClientMessage): void {
    switch (message.type) {
      case 'join':
        this.channel?.postMessage({
          type: 'peer_join',
          senderId: this.localPeerId,
          team: message.team,
          name: message.name,
          position: message.position,
        });
        break;

      case 'playerInput':
        this.channel?.postMessage({
          type: 'peer_input',
          senderId: this.localPeerId,
          input: message.input,
          team: this.team,
          name: this.name,
        });
        break;

      case 'shoot':
        this.channel?.postMessage({
          type: 'peer_shot',
          senderId: this.localPeerId,
          origin: message.origin,
          direction: message.direction,
          weapon: message.weapon,
        });
        break;

      case 'pickupFlag':
        this.channel?.postMessage({
          type: 'peer_flag_picked',
          senderId: this.localPeerId,
          flagTeam: this.team === 'blue' ? 'red' : 'blue',
        });
        break;

      case 'captureFlag':
        this.channel?.postMessage({
          type: 'peer_flag_captured',
          senderId: this.localPeerId,
          team: message.team,
        });
        break;
    }
  }

  onMessage(type: string, handler: (message: any) => void): void {
    this.messageHandlers.set(type, handler);
  }

  onConnect(callback: () => void): void {
    this.onConnectCallback = callback;
    if (this.wsConnected || this.sseConnected) {
      callback();
    }
  }

  onDisconnect(callback: () => void): void {
    this.onDisconnectCallback = callback;
  }

  /** Report a game action the HTTP fallback could not deliver. The client
   *  retries nothing, so the game must tell the player the action was lost. */
  onSendError(callback: (message: ClientMessage, error: unknown) => void): void {
    this.onSendErrorCallback = callback;
  }

  /** Tell the game that a live session ended, once, before any reconnect. */
  private notifyDisconnect(): void {
    if (this.disconnectNotified) return;
    this.disconnectNotified = true;
    this.onDisconnectCallback?.();
  }

  /** Cancel the protocol timers a pending connect() left behind. */
  private clearConnectTimers(): void {
    for (const timer of this.connectTimers) clearTimeout(timer);
    this.connectTimers = [];
  }

  disconnect(): void {
    this.closedByUser = true;
    this.clearConnectTimers();
    if (this.reconnectTimer !== null) {
      // No window in a headless run (tests, server-side imports); the timer id
      // still belongs to a real timer there, so clear it the plain way.
      if (typeof window !== 'undefined') window.clearTimeout(this.reconnectTimer);
      else clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.channel) {
      this.channel.postMessage({
        type: 'peer_leave',
        senderId: this.localPeerId,
      });
      this.channel.close();
      this.channel = null;
    }
    if (this.ws) {
      // Detach every handler before closing: a late event must neither look
      // like a lost session nor re-enter the join path.
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try { this.ws.close(); } catch { /* already closed */ }
      this.ws = null;
    }
    if (this.sse) {
      this.sse.onopen = null;
      this.sse.onmessage = null;
      this.sse.onerror = null;
      try { this.sse.close(); } catch { /* already closed */ }
      this.sse = null;
    }
    this.wsConnected = false;
    this.sseConnected = false;
    // A closed client must not keep a session token or a half-sent queue: a
    // later reconnect that reused them would post with a dead session.
    this.sessionToken = null;
    this.queuedMessages = [];
    this.httpPending = [];
    this.assignedPlayerId = null;
    this.transport = 'connecting';
  }

  isConnected(): boolean {
    // Only a real server connection counts. The BroadcastChannel merely mirrors
    // messages between this browser's own tabs, so including it made online/Beta
    // play report "connected" with no server: no state arrived (no bots) and
    // every action was dropped silently.
    return this.wsConnected || this.sseConnected;
  }

  // Helper methods for common messages
  sendPlayerInput(input: PlayerInput): void {
    this.send({ type: 'playerInput', input });
  }

  sendShoot(origin: Position, direction: Position, hitTarget?: { targetId: string; isHeadshot: boolean }, latencyMs?: number, weapon?: string): void {
    this.send({
      type: 'shoot',
      origin,
      direction,
      targetId: hitTarget?.targetId,
      isHeadshot: hitTarget?.isHeadshot,
      // The server rewinds the target by half of this plus its own smoothing lag.
      latencyMs: Math.max(0, Math.round(latencyMs ?? 0)),
      ...(weapon ? { weapon } : {}),
    });
  }

  sendReload(): void {
    this.send({ type: 'reload' });
  }

  sendThrowGrenade(): void {
    this.send({ type: 'throwGrenade' });
  }

  sendUseTool(tool: 'pickaxe' | 'spade', target: Position): void {
    this.send({ type: 'useTool', tool, target });
  }

  sendBuild(position: Position): void {
    this.send({ type: 'build', position });
  }

  sendToggleSpectator(): void {
    this.send({ type: 'toggleSpectator' });
  }

  /** Ask for a safe spawn. The position is where we are: when we fell, that is
   *  the out-of-world spot the server needs to see the death in. */
  sendRequestRespawn(position?: Position): void {
    this.send({ type: 'requestRespawn', position });
  }

  sendFootstep(volume: number, pitch: number): void {
    this.send({ type: 'footstep', volume, pitch });
  }

  /** Round-trip latency probe: the server echoes the timestamp straight back. */
  ping(t: number): void {
    this.send({ type: 'ping', t });
  }
}
