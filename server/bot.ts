import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BotLogger } from './logger.ts';
import { createAdapter, type Adapter } from './network.ts';
import { OneBot, type OneBotEvent } from './onebot/index.ts';
import { CredentialError, OpenApi, type RawRequest } from './qq/api.ts';
import { backoff, Gateway } from './qq/gateway.ts';
import { answerChallenge, verifySignature } from './qq/webhook.ts';
import { BOTS_DIR, readJson, writeJson } from './store.ts';
import { INTENTS, type AdapterConfig, type AdapterView, type BotConfig, type BotProfile, type BotState, type BotView, type Payload } from './types.ts';

export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const RECENT_EVENTS = 50;

/** 写日志前截断过长的字段（如 base64 文件） */
const brief = (value: unknown) =>
  value === undefined
    ? undefined
    : JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'string' && v.length > 2000 ? `${v.slice(0, 100)}…（共 ${v.length} 字符）` : v)));

export class Bot {
  config: BotConfig;
  readonly log: BotLogger;
  events: { time: number; payload: Payload }[] = [];
  #api: OpenApi;
  #onebot: OneBot;
  #gateway: Gateway | null = null;
  #adapters = new Map<string, Adapter>();
  #state: BotState = 'stopped';
  #message = '未启动';
  #profile: BotProfile | null = null;
  #onlineSince: number | null = null;
  #stats = { events: 0, messages: 0, apiCalls: 0, apiErrors: 0, lastEventAt: null as number | null };
  /** 每次启停自增，用于丢弃过期的异步结果 */
  #run = 0;
  #retry: NodeJS.Timeout | undefined;
  /** 串行化启停与配置变更 */
  #lock: Promise<unknown> = Promise.resolve();

  constructor(config: BotConfig) {
    this.config = config;
    this.#api = new OpenApi(config.appId, config.appSecret);
    this.log = new BotLogger(join(this.dir, 'logs'), config.logLevel, config.logRetentionDays);
    this.#onebot = this.#createOneBot();
  }

  #createOneBot() {
    return new OneBot({
      appId: this.config.appId,
      file: join(this.dir, 'onebot.json'),
      nickname: () => this.#profile?.username ?? this.config.name,
      online: () => this.#state === 'online',
      call: (req) => this.call(req, 'OneBot'),
      log: (level, message) => this.log.write(level, 'network', message),
    });
  }

  get dir() {
    return join(BOTS_DIR, this.config.id);
  }
  save() {
    writeJson(join(this.dir, 'config.json'), this.config);
  }

  view(): BotView {
    const { appSecret: _secret, network, ...rest } = this.config;
    return {
      ...rest,
      state: this.#state,
      stateMessage: this.#message,
      profile: this.#profile,
      onlineSince: this.#onlineSince,
      stats: this.#stats,
      network: network.map((n) => ({ type: n.type, enabled: n.enabled, state: this.#adapters.get(n.id)?.status.state ?? 'stopped' })),
    };
  }

  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#lock.then(fn);
    this.#lock = next.catch(() => {});
    return next;
  }

  #setState(state: BotState, message: string) {
    if (state === 'online' && this.#state !== 'online') this.#onlineSince = Date.now();
    if (state !== 'online') this.#onlineSince = null;
    this.#state = state;
    this.#message = message;
  }

  async start() {
    await this.stop(true);
    if (this.#onebot.selfId !== Number(this.config.appId)) {
      // 换了 AppID，openid 全部失效
      this.#onebot.discard();
      rmSync(join(this.dir, 'onebot.json'), { force: true });
      this.#onebot = this.#createOneBot();
      this.#profile = null;
    }
    const run = ++this.#run;
    this.#api = new OpenApi(this.config.appId, this.config.appSecret);
    this.log.write('info', 'system', `启动机器人（${this.config.mode === 'websocket' ? 'WebSocket' : 'Webhook'} 模式）`);
    this.#setState('connecting', '正在验证凭证');
    for (const n of this.config.network) if (n.enabled) this.#startAdapter(n);

    if (this.config.mode === 'websocket') {
      const intents = INTENTS.filter((i) => this.config.intents.includes(i.key)).reduce((sum, i) => sum + 2 ** i.bit, 0);
      this.#gateway = new Gateway(this.#api, intents, {
        onState: (state, message) => {
          if (run !== this.#run) return;
          this.#setState(state, message);
          if (state === 'online' && !this.#profile) void this.#loadProfile(run).catch(() => {});
        },
        onDispatch: (p) => run === this.#run && this.dispatch(p),
        onLog: (level, message, data) => this.log.write(level, 'gateway', message, data),
      });
      void this.#gateway.start();
    } else {
      void this.#startWebhook(run, 0);
    }
  }

  async #startWebhook(run: number, attempt: number) {
    try {
      await this.#loadProfile(run);
      if (run !== this.#run) return;
      this.#setState('online', '等待回调');
      this.log.write('info', 'gateway', '凭证有效，等待官方平台回调');
    } catch (err) {
      if (run !== this.#run) return;
      const message = (err as Error).message;
      this.#setState('error', message);
      this.log.write('error', 'gateway', message);
      if (!(err instanceof CredentialError)) {
        this.#retry = setTimeout(() => void this.#startWebhook(run, attempt + 1), backoff(attempt + 1));
      }
    }
  }

  async #loadProfile(run: number) {
    const res = await this.#api.call({ method: 'GET', path: '/users/@me' });
    const d = res.data as any;
    if (!res.ok) throw new Error(`获取机器人资料失败：${d?.message ?? `HTTP ${res.status}`}`);
    if (run === this.#run) this.#profile = { id: String(d.id), username: d.username, avatar: d.avatar };
  }

  async stop(quiet = false) {
    this.#run++;
    clearTimeout(this.#retry);
    this.#gateway?.stop();
    this.#gateway = null;
    await Promise.all([...this.#adapters.values()].map((a) => a.stop()));
    this.#adapters.clear();
    this.#onebot.flush();
    if (!quiet && this.#state !== 'stopped') this.log.write('info', 'system', '机器人已停止');
    this.#setState('stopped', '未启动');
  }

  /** 收到官方事件：记录并分发给该机器人自己的网络适配器 */
  dispatch(payload: Payload) {
    const now = Date.now();
    this.#stats.events++;
    this.#stats.lastEventAt = now;
    if (/MESSAGE_CREATE$/.test(payload.t ?? '')) this.#stats.messages++;
    this.events.unshift({ time: now, payload });
    if (this.events.length > RECENT_EVENTS) this.events.pop();
    let event: OneBotEvent | null = null;
    let failure = '';
    try {
      event = this.#onebot.event(payload);
    } catch (err) {
      failure = `${payload.t} 转换为 OneBot 事件失败：${(err as Error).message}`;
    }
    // 转换之后再记录，新出现的群和用户此时才有数字 ID
    this.log.write('info', 'event', this.#onebot.describe(payload), payload);
    if (failure) this.log.write('error', 'network', failure);
    for (const a of this.#adapters.values()) a.deliver(payload, event);
  }

  webhook(body: Buffer, timestamp: string, signature: string): { status: number; data: unknown } {
    if (this.config.mode !== 'webhook' || !this.config.enabled) return { status: 404, data: { message: 'not found' } };
    let payload: Payload;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      return { status: 400, data: { message: 'invalid json' } };
    }
    if (payload?.op === 13) {
      const answer = answerChallenge(this.config.appSecret, payload.d);
      this.log.write(answer ? 'info' : 'warn', 'gateway', answer ? '已应答回调地址验证' : '拒绝了格式异常的回调地址验证请求');
      return answer ? { status: 200, data: answer } : { status: 400, data: { message: 'invalid challenge' } };
    }
    if (!verifySignature(this.config.appSecret, timestamp, body, signature)) {
      this.log.write('warn', 'gateway', '回调签名校验失败，已拒绝');
      return { status: 401, data: { message: 'invalid signature' } };
    }
    if (payload.op === 0) this.dispatch(payload);
    return { status: 200, data: { op: 12 } };
  }

  async call(req: RawRequest, from = '调试') {
    this.#stats.apiCalls++;
    const label = `${req.method.toUpperCase()} ${req.path}${this.#onebot.describePath(req.path)}`;
    try {
      const res = await this.#api.call(req);
      if (!res.ok) this.#stats.apiErrors++;
      this.log.write(res.ok ? 'info' : 'warn', 'api', `[${from}] ${label} → ${res.status}（${res.ms} ms）`, {
        ...(req.query && Object.keys(req.query).length ? { query: req.query } : {}),
        ...(req.body === undefined ? {} : { request: brief(req.body) }),
        response: res.data,
      });
      return res;
    } catch (err) {
      this.#stats.apiErrors++;
      this.log.write('error', 'api', `[${from}] ${label} 失败：${(err as Error).message}`);
      throw err;
    }
  }

  contacts() {
    return this.#onebot.contacts();
  }
  setGroupAlias(openid: string, alias: number | null) {
    const error = this.#onebot.setGroupAlias(openid, alias);
    if (error) throw new UserError(error);
    this.log.write('info', 'network', alias === null ? `已取消群 ${openid} 的群号映射` : `群 ${openid} 已映射为群号 ${alias}`);
  }

  // ---- 网络配置 ----

  adapters(): AdapterView[] {
    return this.config.network.map((n) => ({ ...n, status: this.#adapters.get(n.id)?.status ?? { state: 'stopped' } }));
  }

  #startAdapter(config: AdapterConfig) {
    const adapter = createAdapter(config, {
      appId: this.config.appId,
      onebot: this.#onebot,
      call: (req) => this.call(req, config.name),
      log: (level, message, data) => this.log.write(level, 'network', message, data),
    });
    this.#adapters.set(config.id, adapter);
    adapter.start();
  }

  putAdapter(config: AdapterConfig) {
    return this.exclusive(async () => {
      const list = this.config.network;
      if (list.some((n) => n.id !== config.id && n.name === config.name)) throw new UserError('已存在同名的网络配置');
      const index = list.findIndex((n) => n.id === config.id);
      if (index >= 0) list[index] = config;
      else list.push(config);
      this.save();
      await this.#dropAdapter(config.id);
      if (config.enabled && this.#state !== 'stopped') this.#startAdapter(config);
    });
  }

  removeAdapter(id: string) {
    return this.exclusive(async () => {
      this.config.network = this.config.network.filter((n) => n.id !== id);
      this.save();
      await this.#dropAdapter(id);
    });
  }

  async #dropAdapter(id: string) {
    const old = this.#adapters.get(id);
    this.#adapters.delete(id);
    await old?.stop();
  }
}

export type BotInput = Pick<BotConfig, 'name' | 'appId' | 'enabled' | 'mode' | 'intents' | 'logLevel' | 'logRetentionDays'> & {
  /** 编辑时留空表示保持不变 */
  appSecret?: string;
};

export class BotManager {
  #bots = new Map<string, Bot>();

  load() {
    if (!existsSync(BOTS_DIR)) return;
    const configs = readdirSync(BOTS_DIR).flatMap((id) => readJson<BotConfig>(join(BOTS_DIR, id, 'config.json')) ?? []);
    configs.sort((a, b) => a.createdAt - b.createdAt);
    for (const c of configs) this.#bots.set(c.id, new Bot(c));
  }
  async startAll() {
    await Promise.all(this.list().map((b) => b.config.enabled && b.exclusive(() => b.start())));
  }
  async stopAll() {
    await Promise.all(this.list().map((b) => b.exclusive(() => b.stop())));
  }
  list() {
    return [...this.#bots.values()];
  }
  get(id: string) {
    const bot = this.#bots.get(id);
    if (!bot) throw new UserError('机器人不存在', 404);
    return bot;
  }
  byAppId(appId: string) {
    return this.list().find((b) => b.config.appId === appId);
  }

  #assertUnique(appId: string, except?: string) {
    const same = this.byAppId(appId);
    if (same && same.config.id !== except) throw new UserError(`AppID ${appId} 已被「${same.config.name}」使用`);
  }

  async create(input: BotInput) {
    if (!input.appSecret) throw new UserError('请填写 AppSecret');
    this.#assertUnique(input.appId);
    const bot = new Bot({ ...input, appSecret: input.appSecret, id: randomUUID(), createdAt: Date.now(), network: [] });
    bot.save();
    this.#bots.set(bot.config.id, bot);
    if (input.enabled) await bot.exclusive(() => bot.start());
    return bot;
  }

  update(id: string, input: BotInput) {
    const bot = this.get(id);
    return bot.exclusive(async () => {
      this.#assertUnique(input.appId, id);
      const before = bot.config;
      bot.config = { ...before, ...input, appSecret: input.appSecret || before.appSecret };
      bot.save();
      bot.log.level = input.logLevel;
      bot.log.retentionDays = input.logRetentionDays;
      bot.log.prune();
      const key = (c: BotConfig) => JSON.stringify([c.appId, c.appSecret, c.mode, c.intents, c.enabled]);
      if (key(before) !== key(bot.config)) await (bot.config.enabled ? bot.start() : bot.stop());
    });
  }

  setEnabled(id: string, enabled: boolean) {
    const bot = this.get(id);
    return bot.exclusive(async () => {
      bot.config.enabled = enabled;
      bot.save();
      await (enabled ? bot.start() : bot.stop());
    });
  }

  async remove(id: string) {
    const bot = this.get(id);
    this.#bots.delete(id);
    await bot.exclusive(async () => {
      await bot.stop(true);
      rmSync(bot.dir, { recursive: true, force: true });
    });
  }
}
