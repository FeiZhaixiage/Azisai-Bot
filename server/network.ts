import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { safeEqual } from './auth.ts';
import { OneBot, type OneBotEvent } from './onebot/index.ts';
import { netError, type RawRequest } from './qq/api.ts';
import type {
  AdapterConfig,
  AdapterStatus,
  ApiResult,
  HttpClientAdapter,
  HttpServerAdapter,
  LogLevel,
  Payload,
  WsClientAdapter,
  WsServerAdapter,
} from './types.ts';

const MAX_BODY = 20 * 1024 * 1024;

export interface AdapterContext {
  appId: string;
  onebot: OneBot;
  call(req: RawRequest): Promise<ApiResult>;
  log(level: LogLevel, message: string, data?: unknown): void;
}

export abstract class Adapter<C extends AdapterConfig = AdapterConfig> {
  readonly config: C;
  protected ctx: AdapterContext;
  protected state: AdapterStatus = { state: 'stopped' };

  constructor(config: C, ctx: AdapterContext) {
    this.config = config;
    this.ctx = ctx;
  }
  get status(): AdapterStatus {
    return this.state;
  }
  abstract start(): void;
  abstract stop(): Promise<void>;
  /** 发送一条已编码的事件；event 仅 OneBot 协议时存在 */
  protected abstract push(data: unknown, event?: OneBotEvent): void;

  protected get isOneBot() {
    return this.config.protocol === 'onebot11';
  }
  protected encode(event: OneBotEvent) {
    return OneBot.format(event, this.config.messageFormat ?? 'array');
  }
  /** 按本配置的协议分发事件 */
  deliver(payload: Payload, event: OneBotEvent | null) {
    if (!this.isOneBot) this.push(payload);
    else if (event) this.push(this.encode(event), event);
  }
  protected handle(raw: string): Promise<unknown> {
    return this.isOneBot ? this.ctx.onebot.frame(raw) : handleFrame(this.ctx, raw);
  }
  /** 接通一条 WebSocket：接受接口调用，并在 OneBot 协议下发送元事件 */
  protected attach(ws: WebSocket, interval: number, role: { api: boolean; event: boolean } = { api: true, event: true }) {
    const send = (data: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(data));
    if (role.api) ws.on('message', async (raw) => send(await this.handle(String(raw))));
    const open = () => {
      keepAlive(ws, interval);
      if (!this.isOneBot || !role.event) return;
      send(this.ctx.onebot.lifecycle());
      const timer = setInterval(() => send(this.ctx.onebot.heartbeat(interval)), interval);
      ws.on('close', () => clearInterval(timer));
    };
    if (ws.readyState === WebSocket.OPEN) open();
    else ws.once('open', open);
  }

  protected log(level: LogLevel, message: string, data?: unknown) {
    this.ctx.log(level, `[${this.config.name}] ${message}`, data);
  }
}

function authorized(req: IncomingMessage, token: string) {
  const header = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const query = new URL(req.url ?? '/', 'http://x').searchParams.get('access_token');
  return safeEqual(header ?? query ?? '', token);
}

/** 处理 WebSocket 客户端发来的接口调用：{ echo, method, path, query, body } */
async function handleFrame(ctx: AdapterContext, raw: string) {
  let frame: any;
  try {
    frame = JSON.parse(raw);
  } catch {
    return { echo: null, ok: false, status: 400, data: { message: '数据不是合法的 JSON' } };
  }
  const echo = frame?.echo ?? null;
  if (typeof frame?.method !== 'string' || typeof frame?.path !== 'string') {
    return { echo, ok: false, status: 400, data: { message: '缺少 method 或 path' } };
  }
  try {
    const { ok, status, data } = await ctx.call({ method: frame.method, path: frame.path, query: frame.query, body: frame.body });
    return { echo, ok, status, data };
  } catch (err) {
    return { echo, ok: false, status: 502, data: { message: (err as Error).message } };
  }
}

/** 定时 ping，未在一个周期内响应则断开；从不应答 ping 的对端不强制断开 */
function keepAlive(ws: WebSocket, interval: number) {
  let alive = true;
  let answers = false;
  ws.on('pong', () => (alive = answers = true));
  const timer = setInterval(() => {
    if (!alive && answers) return ws.terminate();
    alive = false;
    if (ws.readyState === WebSocket.OPEN) ws.ping();
  }, interval);
  ws.on('close', () => clearInterval(timer));
}

abstract class ListeningAdapter<C extends HttpServerAdapter | WsServerAdapter> extends Adapter<C> {
  protected server: Server | null = null;

  protected listen(server: Server) {
    this.server = server;
    this.state = { state: 'starting' };
    server.on('error', (err: NodeJS.ErrnoException) => {
      const error = err.code === 'EADDRINUSE' ? `端口 ${this.config.port} 已被占用` : err.message;
      this.state = { state: 'error', error };
      this.log('error', `启动失败：${error}`);
    });
    server.listen(this.config.port, this.config.host, () => {
      this.state = { state: 'running' };
      this.log('info', `已监听 ${this.config.host}:${(server.address() as AddressInfo).port}`);
    });
  }

  protected async close() {
    const server = this.server;
    this.server = null;
    this.state = { state: 'stopped' };
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

/** HTTP / SSE 服务器：把请求转发到官方接口并自动附加凭证 */
class HttpServer extends ListeningAdapter<HttpServerAdapter> {
  #streams = new Set<ServerResponse>();
  #timer: NodeJS.Timeout | undefined;

  override get status() {
    return this.config.type === 'sse-server' && this.state.state === 'running'
      ? { ...this.state, clients: this.#streams.size }
      : this.state;
  }

  start() {
    this.listen(createServer((req, res) => void this.#handle(req, res)));
    this.#timer = setInterval(() => {
      for (const s of this.#streams) s.write(': ping\n\n');
    }, 15_000);
  }

  async stop() {
    clearInterval(this.#timer);
    for (const s of this.#streams) s.end();
    this.#streams.clear();
    await this.close();
  }

  protected push(data: unknown) {
    const frame = `data: ${JSON.stringify(data)}\n\n`;
    for (const s of this.#streams) s.write(frame);
  }

  async #handle(req: IncomingMessage, res: ServerResponse) {
    const json = (status: number, data: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(status === 204 || data === null ? undefined : JSON.stringify(data));
    };
    if (this.config.cors) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
      if (req.method === 'OPTIONS') return json(204, null);
    }
    try {
      if (!authorized(req, this.config.token)) return json(401, { message: '访问令牌无效' });
      const url = new URL(req.url ?? '/', 'http://x');
      url.searchParams.delete('access_token');

      if (this.config.type === 'sse-server' && url.pathname === '/_events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
        res.write(': connected\n\n');
        this.#streams.add(res);
        res.on('close', () => this.#streams.delete(res));
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return json(413, { message: '请求体过大' });
        chunks.push(chunk);
      }
      if (this.isOneBot) return json(...(await this.#onebot(req, url, Buffer.concat(chunks))));
      const result = await this.ctx.call({
        method: req.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        raw: { contentType: req.headers['content-type'] ?? 'application/json', data: Buffer.concat(chunks) },
      });
      json(result.status, result.data);
    } catch (err) {
      json(502, { message: (err as Error).message });
    }
  }

  /** OneBot 11 的 HTTP 调用：/接口名，参数取自查询串、表单或 JSON */
  async #onebot(req: IncomingMessage, url: URL, body: Buffer): Promise<[number, unknown]> {
    let params: Record<string, unknown> = Object.fromEntries(url.searchParams);
    if (body.length) {
      if (req.headers['content-type']?.includes('x-www-form-urlencoded')) {
        params = { ...params, ...Object.fromEntries(new URLSearchParams(body.toString())) };
      } else {
        try {
          params = { ...params, ...JSON.parse(body.toString()) };
        } catch {
          return [400, { status: 'failed', retcode: 1400, data: null, message: '请求体不是合法的 JSON' }];
        }
      }
    }
    const res = await this.ctx.onebot.action(url.pathname.replace(/^\/+|\/+$/g, ''), params);
    return [res.retcode === 1404 ? 404 : 200, res];
  }
}

/** WebSocket 服务器：推送事件，并接受接口调用 */
class WsServer extends ListeningAdapter<WsServerAdapter> {
  #wss: WebSocketServer | null = null;
  #listeners = new Set<WebSocket>();

  override get status() {
    return this.state.state === 'running' ? { ...this.state, clients: this.#wss?.clients.size ?? 0 } : this.state;
  }

  start() {
    const server = createServer((_req, res) => res.writeHead(426).end('Upgrade Required'));
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY });
    this.#wss = wss;
    server.on('upgrade', (req, socket, head) => {
      if (!authorized(req, this.config.token)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.log('info', `客户端已连接（${req.socket.remoteAddress}）`);
        ws.on('error', (err) => this.log('warn', `客户端连接异常：${err.message}`));
        ws.on('close', () => this.log('info', '客户端已断开'));
        // OneBot 11 约定：/api 只调接口，/event 只收事件，其余两者皆可
        const path = new URL(req.url ?? '/', 'http://x').pathname.replace(/\/+$/, '');
        const role = this.isOneBot ? { api: path !== '/event', event: path !== '/api' } : { api: true, event: true };
        if (role.event) this.#listeners.add(ws);
        ws.on('close', () => this.#listeners.delete(ws));
        this.attach(ws, this.config.heartInterval, role);
      });
    });
    this.listen(server);
  }

  async stop() {
    for (const ws of this.#wss?.clients ?? []) ws.terminate();
    this.#wss = null;
    await this.close();
  }

  protected push(data: unknown) {
    const frame = JSON.stringify(data);
    for (const ws of this.#listeners) if (ws.readyState === WebSocket.OPEN) ws.send(frame);
  }
}

/** WebSocket 客户端：主动连接到业务服务，断线自动重连 */
class WsClient extends Adapter<WsClientAdapter> {
  #ws: WebSocket | null = null;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  start() {
    this.state = this.state.state === 'error' ? this.state : { state: 'starting' };
    const ws = new WebSocket(this.config.url, {
      handshakeTimeout: 10_000,
      maxPayload: MAX_BODY,
      headers: {
        'X-Bot-Appid': this.ctx.appId,
        ...(this.isOneBot
          ? { 'X-Self-ID': String(this.ctx.onebot.selfId), 'X-Client-Role': 'Universal', 'User-Agent': 'OneBot/11' }
          : {}),
        ...(this.config.token ? { Authorization: `Bearer ${this.config.token}` } : {}),
      },
    });
    this.#ws = ws;
    let error = '';
    let openedAt = 0;
    ws.on('open', () => {
      openedAt = Date.now();
      this.state = { state: 'running' };
      this.log('info', `已连接到 ${this.config.url}（${this.isOneBot ? 'OneBot 11' : '官方原始格式'}）`);
    });
    ws.on('error', (err: NodeJS.ErrnoException) => (error = err.message || err.code || '连接失败'));
    ws.on('close', (code, reason) => {
      if (this.#stopped) return;
      if (openedAt) {
        const lasted = Math.round((Date.now() - openedAt) / 1000);
        // 1006 表示没有收到关闭帧，其余关闭码均由对方给出
        const how = code === 1006 ? '连接异常中断' : '对方关闭了连接';
        error = `${error || how}（关闭码 ${code}${String(reason) ? `，${reason}` : ''}，持续 ${lasted} 秒）`;
      }
      error ||= '连接失败';
      // 重连期间只在错误变化时记录，避免刷屏
      if (this.state.error !== error) this.log('warn', `${error}，每 ${this.config.reconnectInterval / 1000} 秒重试一次`);
      this.state = { state: 'error', error };
      this.#timer = setTimeout(() => this.start(), this.config.reconnectInterval);
    });
    this.attach(ws, this.config.heartInterval);
  }

  async stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#ws?.terminate();
    this.state = { state: 'stopped' };
  }

  protected push(data: unknown) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(data));
  }
}

/** HTTP 客户端：把事件依次 POST 到业务地址 */
class HttpClient extends Adapter<HttpClientAdapter> {
  #queue: { data: unknown; event?: OneBotEvent }[] = [];
  #busy = false;

  start() {
    this.state = { state: 'running' };
  }
  async stop() {
    this.#queue = [];
    this.state = { state: 'stopped' };
  }
  protected push(data: unknown, event?: OneBotEvent) {
    if (this.#queue.length >= 500) {
      this.log('warn', '上报队列已满，丢弃一条事件');
      return;
    }
    this.#queue.push({ data, event });
    if (!this.#busy) void this.#drain();
  }

  async #drain() {
    this.#busy = true;
    for (let p = this.#queue.shift(); p; p = this.#queue.shift()) {
      let error = '';
      let quick: unknown;
      const body = JSON.stringify(p.data);
      try {
        const res = await fetch(this.config.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Bot-Appid': this.ctx.appId,
            ...(this.isOneBot ? { 'X-Self-ID': String(this.ctx.onebot.selfId) } : {}),
            ...(this.isOneBot && this.config.token
              ? { 'X-Signature': `sha1=${createHmac('sha1', this.config.token).update(body).digest('hex')}` }
              : {}),
            ...(this.config.token ? { Authorization: `Bearer ${this.config.token}` } : {}),
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        const text = await res.text();
        if (p.event && res.ok && text.trimStart().startsWith('{')) quick = JSON.parse(text);
        if (!res.ok) error = `HTTP ${res.status}`;
      } catch (err) {
        error = netError(err);
      }
      if (this.state.state === 'stopped') break;
      this.state = error ? { state: 'error', error } : { state: 'running' };
      if (error) this.log('warn', `事件上报失败：${error}`);
      if (p.event && quick) await this.ctx.onebot.quick(p.event, quick);
    }
    this.#busy = false;
  }
}

export function createAdapter(config: AdapterConfig, ctx: AdapterContext): Adapter {
  switch (config.type) {
    case 'http-server':
    case 'sse-server':
      return new HttpServer(config, ctx);
    case 'http-client':
      return new HttpClient(config, ctx);
    case 'ws-server':
      return new WsServer(config, ctx);
    case 'ws-client':
      return new WsClient(config, ctx);
  }
}
