import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { arch, cpus, freemem, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import * as auth from './auth.ts';
import { UserError, type BotManager } from './bot.ts';
import type { Listener } from './listen.ts';
import { ApiError, OpenApi } from './qq/api.ts';
import { ROOT, VERSION } from './store.ts';
import { INTENTS, type AdapterConfig, type IntentKey, type SystemInfo } from './types.ts';

const COOKIE = 'azisai_session';

const botSchema = z.object({
  name: z.string().trim().min(1, '请填写名称').max(40, '名称不能超过 40 个字符'),
  appId: z.string().trim().regex(/^\d{4,20}$/, 'AppID 应为纯数字'),
  appSecret: z.string().trim().max(200).optional(),
  enabled: z.boolean(),
  mode: z.enum(['websocket', 'webhook']),
  intents: z.array(z.enum(INTENTS.map((i) => i.key) as [IntentKey, ...IntentKey[]])),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']),
  logRetentionDays: z.number().int().min(1).max(365),
}).refine((b) => b.mode !== 'websocket' || b.intents.length > 0, 'WebSocket 模式至少要订阅一类事件');

const common = {
  name: z.string().trim().min(1, '请填写名称').max(40),
  enabled: z.boolean(),
  protocol: z.enum(['official', 'onebot11']).default('official'),
  messageFormat: z.enum(['array', 'string']).default('array'),
};
const port = z.number().int().min(1, '端口范围为 1-65535').max(65535, '端口范围为 1-65535');
const host = z.string().trim().min(1, '请填写监听地址');
// 服务器类适配器能直接操作机器人，必须有令牌
const required = z.string().trim().min(8, '访问令牌至少 8 个字符').max(200);
const optional = z.string().trim().max(200);
const url = (re: RegExp, message: string) => z.string().trim().regex(re, message).refine((u) => URL.canParse(u), '地址格式不正确');
const interval = z.number().int().min(1000, '间隔不能小于 1000 毫秒').max(600_000);
const adapterSchema = z.discriminatedUnion('type', [
  z.object({ ...common, type: z.literal('http-server'), host, port, token: required, cors: z.boolean() }),
  z.object({ ...common, type: z.literal('sse-server'), host, port, token: required, cors: z.boolean() }),
  z.object({ ...common, type: z.literal('http-client'), url: url(/^https?:\/\//, '地址应以 http:// 或 https:// 开头'), token: optional }),
  z.object({ ...common, type: z.literal('ws-server'), host, port, token: required, heartInterval: interval }),
  z.object({
    ...common,
    type: z.literal('ws-client'),
    url: url(/^wss?:\/\//, '地址应以 ws:// 或 wss:// 开头'),
    token: optional,
    heartInterval: interval,
    reconnectInterval: interval,
  }),
]);

const passwordBody = z.object({ password: z.string() });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const res = schema.safeParse(value);
  if (!res.success) throw new UserError(res.error.issues[0]?.message ?? '参数不正确');
  return res.data;
}

const sessionOf = (req: Request) =>
  req.headers.cookie
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

function setSession(req: Request, res: Response) {
  res.cookie(COOKIE, auth.createSession(), { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: auth.SESSION_TTL, path: '/' });
}

function cpuSampler() {
  const snap = () =>
    cpus().reduce(
      (sum, c) => {
        const total = Object.values(c.times).reduce((a, b) => a + b, 0);
        return { idle: sum.idle + c.times.idle, total: sum.total + total };
      },
      { idle: 0, total: 0 },
    );
  let last = snap();
  let usage = 0;
  setInterval(() => {
    const now = snap();
    const total = now.total - last.total;
    if (total > 0) usage = 1 - (now.idle - last.idle) / total;
    last = now;
  }, 2000).unref();
  return () => usage;
}

export function createApp(manager: BotManager, listener: Listener) {
  const app = express();
  const limiter = new auth.LoginLimiter();
  const cpu = cpuSampler();
  app.disable('x-powered-by');
  // 仅信任来自本机反向代理的 X-Forwarded-* 头
  app.set('trust proxy', 'loopback');
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    next();
  });

  // 官方平台回调，靠签名鉴权
  app.post('/webhook/:appId', express.raw({ type: () => true, limit: '5mb' }), (req, res) => {
    const bot = manager.byAppId(String(req.params.appId));
    if (!bot || !Buffer.isBuffer(req.body)) return void res.status(404).json({ message: 'not found' });
    const out = bot.webhook(req.body, req.get('X-Signature-Timestamp') ?? '', req.get('X-Signature-Ed25519') ?? '');
    res.status(out.status).json(out.data);
  });

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // 自定义请求头会触发跨域预检，而本服务不放行跨域，由此阻止 CSRF
    if (req.method !== 'GET' && !req.get('X-Azisai')) return void res.status(403).json({ message: '缺少请求标识' });
    next();
  });
  api.use(express.json({ limit: '5mb' }));

  api.get('/session', (req, res) => {
    res.json({ initialized: auth.isInitialized(), authenticated: auth.verifySession(sessionOf(req)) });
  });

  api.post('/setup', async (req, res) => {
    if (auth.isInitialized()) throw new UserError('平台已完成初始化', 409);
    await auth.setPassword(parse(passwordBody, req.body).password, { firstOnly: true });
    setSession(req, res);
    res.json({ ok: true });
  });

  const guardedCheck = async (req: Request, password: string, wrong: string) => {
    const ip = req.ip ?? '';
    const wait = limiter.retryAfter(ip);
    if (wait) throw new UserError(`尝试次数过多，请 ${wait} 秒后再试`, 429);
    // 先计入失败再校验，避免并发请求绕过次数限制
    limiter.fail(ip);
    if (!(await auth.checkPassword(password))) throw new UserError(wrong, 400);
    limiter.reset(ip);
  };

  api.post('/login', async (req, res) => {
    await guardedCheck(req, parse(passwordBody, req.body).password, '密码不正确');
    setSession(req, res);
    res.json({ ok: true });
  });

  api.post('/logout', (_req, res) => {
    res.clearCookie(COOKIE, { path: '/' }).json({ ok: true });
  });

  // ---- 以下接口均需登录 ----
  api.use((req, res, next) => {
    if (!auth.verifySession(sessionOf(req))) return void res.status(401).json({ message: '请先登录' });
    next();
  });

  api.put('/password', async (req, res) => {
    const body = parse(z.object({ current: z.string(), next: z.string() }), req.body);
    await guardedCheck(req, body.current, '当前密码不正确');
    await auth.setPassword(body.next);
    setSession(req, res);
    res.json({ ok: true });
  });

  api.get('/system', (_req, res) => {
    const list = cpus();
    res.json({
      version: VERSION,
      node: process.version,
      platform: `${platform()} ${release()}`,
      arch: arch(),
      cpuModel: list[0]?.model ?? '未知',
      cpuCores: list.length,
      cpuUsage: cpu(),
      memTotal: totalmem(),
      memUsed: totalmem() - freemem(),
      processMem: process.memoryUsage().rss,
      uptime: process.uptime(),
    } satisfies SystemInfo);
  });

  api.get('/listen', (_req, res) => void res.json(listener.view()));
  api.put('/listen', async (req, res) => {
    const next = parse(z.object({ host: z.string().trim().refine((h) => isIP(h) > 0, '请填写正确的 IP 地址'), port }), req.body);
    try {
      await listener.change(next);
    } catch (err) {
      throw new UserError(`切换失败，仍使用原来的地址：${(err as Error).message}`);
    }
    // 不复用旧连接，它即将关闭
    res.set('Connection', 'close').json(listener.view());
  });

  api.get('/bots', (_req, res) => void res.json(manager.list().map((b) => b.view())));
  api.post('/bots', async (req, res) => {
    const bot = await manager.create(parse(botSchema, req.body));
    res.status(201).json(bot.view());
  });
  api.post('/bots/verify', async (req, res) => {
    const body = parse(z.object({ id: z.string().optional(), appId: z.string().trim(), appSecret: z.string().trim() }), req.body);
    const secret = body.appSecret || (body.id ? manager.get(body.id).config.appSecret : '');
    if (!body.appId || !secret) throw new UserError('请填写 AppID 和 AppSecret');
    const client = new OpenApi(body.appId, secret);
    const me = await client.call({ method: 'GET', path: '/users/@me' });
    res.json({ username: (me.data as any)?.username ?? null });
  });

  const botOf = (req: Request) => manager.get(String(req.params.id));
  api.get('/bots/:id', (req, res) => void res.json(botOf(req).view()));
  api.put('/bots/:id', async (req, res) => {
    await manager.update(String(req.params.id), parse(botSchema, req.body));
    res.json(botOf(req).view());
  });
  api.delete('/bots/:id', async (req, res) => {
    await manager.remove(String(req.params.id));
    res.json({ ok: true });
  });
  api.post('/bots/:id/start', async (req, res) => {
    await manager.setEnabled(String(req.params.id), true);
    res.json(botOf(req).view());
  });
  api.post('/bots/:id/stop', async (req, res) => {
    await manager.setEnabled(String(req.params.id), false);
    res.json(botOf(req).view());
  });

  // 网络配置
  api.get('/bots/:id/network', (req, res) => void res.json(botOf(req).adapters()));
  api.post('/bots/:id/network', async (req, res) => {
    const bot = botOf(req);
    await bot.putAdapter({ ...parse(adapterSchema, req.body), id: randomUUID() } as AdapterConfig);
    res.status(201).json(bot.adapters());
  });
  api.put('/bots/:id/network/:nid', async (req, res) => {
    const bot = botOf(req);
    const old = bot.config.network.find((n) => n.id === req.params.nid);
    if (!old) throw new UserError('网络配置不存在', 404);
    await bot.putAdapter({ ...parse(adapterSchema, req.body), id: old.id } as AdapterConfig);
    res.json(bot.adapters());
  });
  api.delete('/bots/:id/network/:nid', async (req, res) => {
    const bot = botOf(req);
    await bot.removeAdapter(String(req.params.nid));
    res.json(bot.adapters());
  });

  // 群与用户 ID
  api.get('/bots/:id/contacts', (req, res) => void res.json(botOf(req).contacts()));
  api.put('/bots/:id/contacts/groups/:openid', (req, res) => {
    const { alias } = parse(
      z.object({ alias: z.number('群号应为 5 到 10 位数字').int().min(10_000, '群号应为 5 到 10 位数字').max(9_999_999_999, '群号应为 5 到 10 位数字').nullable() }),
      req.body,
    );
    const bot = botOf(req);
    bot.setGroupAlias(String(req.params.openid), alias);
    res.json(bot.contacts());
  });

  // 猫猫日志
  api.get('/bots/:id/logs/days', (req, res) => void res.json(botOf(req).log.days()));
  api.get('/bots/:id/logs/day/:day', (req, res) => void res.json(botOf(req).log.read(String(req.params.day))));
  api.delete('/bots/:id/logs', (req, res) => {
    botOf(req).log.clear();
    res.json({ ok: true });
  });
  api.get('/bots/:id/logs/stream', (req, res) => {
    const { log } = botOf(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.write(`event: recent\ndata: ${JSON.stringify(log.recent)}\n\n`);
    const off = log.subscribe((entry) => res.write(`data: ${JSON.stringify(entry)}\n\n`));
    const timer = setInterval(() => {
      // 改密后旧会话失效，已建立的日志流也要一并断开
      if (auth.verifySession(sessionOf(req))) res.write(': ping\n\n');
      else res.end();
    }, 10_000);
    res.on('close', () => {
      clearInterval(timer);
      off();
    });
  });

  // 接口调试
  api.get('/bots/:id/events', (req, res) => void res.json(botOf(req).events));
  api.post('/bots/:id/call', async (req, res) => {
    const body = parse(
      z.object({ method: z.string(), path: z.string(), query: z.record(z.string(), z.string()).optional(), body: z.unknown().optional() }),
      req.body,
    );
    res.json(await botOf(req).call(body));
  });

  api.use((_req, res) => void res.status(404).json({ message: '接口不存在' }));

  const dist = join(ROOT, 'web/dist');
  app.use(express.static(dist, { index: false }));
  app.get('/{*path}', (_req, res) => {
    const index = join(dist, 'index.html');
    if (existsSync(index)) res.set('Cache-Control', 'no-cache').sendFile(index);
    else res.status(503).type('text').send('前端尚未构建，请先执行 pnpm build');
  });

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof UserError) return void res.status(err.status).json({ message: err.message });
    if (err instanceof auth.PasswordError) return void res.status(400).json({ message: err.message });
    if (err instanceof ApiError) return void res.status(502).json({ message: err.message });
    if (err?.type === 'entity.parse.failed') return void res.status(400).json({ message: '请求体不是合法的 JSON' });
    if (err?.type === 'entity.too.large') return void res.status(413).json({ message: '请求体过大' });
    console.error(err);
    res.status(500).json({ message: '服务器内部错误' });
  });
  return app;
}
