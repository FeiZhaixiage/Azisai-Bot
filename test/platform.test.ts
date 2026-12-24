import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sign } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcp, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { startMock } from './mock-qq.ts';

const A = { appId: '10001', appSecret: 'secret-aaaa' };
const B = { appId: '10002', appSecret: 'secret-bbbb' };
const dataDir = mkdtempSync(join(tmpdir(), 'azisai-test-'));
const mock = await startMock({ [A.appId]: A.appSecret, [B.appId]: B.appSecret });
process.env.AZISAI_DATA_DIR = dataDir;
process.env.AZISAI_API_BASE = mock.base;
const { BotManager } = await import('../server/bot.ts');
const { createApp } = await import('../server/app.ts');
const { Listener, savedListen } = await import('../server/listen.ts');
const { answerChallenge, deriveKey, verifySignature } = await import('../server/qq/webhook.ts');

const manager = new BotManager();
const listener = new Listener();
let base = '';
let cookie = '';

async function http(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'X-Azisai': '1', 'Content-Type': 'application/json', cookie, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
}
async function until(fn: () => unknown, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`等待超时: ${what}`);
}
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createTcp().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
const botBody = (c: typeof A, extra = {}) => ({
  name: `bot-${c.appId}`,
  ...c,
  enabled: true,
  mode: 'websocket',
  intents: ['GROUP_AND_C2C_EVENT', 'PUBLIC_GUILD_MESSAGES'],
  logLevel: 'info',
  logRetentionDays: 7,
  ...extra,
});
const view = async (id: string) => (await http('GET', `/api/bots/${id}`)).data;

before(async () => {
  await listener.open(createApp(manager, listener), { host: '127.0.0.1', port: 0 });
  base = listener.view().urls[0]!;
});
after(async () => {
  await manager.stopAll();
  listener.close(() => {});
  mock.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('首次设置密码与登录保护', async () => {
  assert.deepEqual((await http('GET', '/api/session')).data, { initialized: false, authenticated: false });
  assert.equal((await http('GET', '/api/bots')).status, 401);
  assert.equal((await http('POST', '/api/setup', { password: 'short' })).status, 400);
  assert.equal((await fetch(`${base}/api/setup`, { method: 'POST' })).status, 403, '缺少自定义头应拒绝');
  const race = await Promise.all(['password-1', 'password-1'].map((password) => http('POST', '/api/setup', { password })));
  assert.equal(race.filter((r) => r.status === 200).length, 1, '并发初始化只能成功一次');
  cookie = '';
  assert.equal((await http('POST', '/api/login', { password: 'wrong-pass' })).status, 400);
  assert.equal((await http('POST', '/api/login', { password: 'password-1' })).status, 200);
  assert.equal((await http('GET', '/api/bots')).status, 200);
  const file = join(dataDir, 'auth.json');
  assert.ok(!readFileSync(file, 'utf8').includes('password-1'));
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

let a = '';
let b = '';
test('接入多个机器人，AppSecret 不外泄', async () => {
  assert.match((await http('POST', '/api/bots/verify', { ...A, appSecret: 'bad' })).data.message, /不正确/);
  assert.equal((await http('POST', '/api/bots/verify', A)).data.username, '测试机器人10001');
  const res = await http('POST', '/api/bots', botBody(A));
  assert.equal(res.status, 201);
  a = res.data.id;
  b = (await http('POST', '/api/bots', botBody(B))).data.id;
  assert.match((await http('POST', '/api/bots', botBody(A))).data.message, /已被/);
  await until(async () => (await view(a)).state === 'online' && (await view(b)).profile, '两个机器人上线');
  assert.equal(mock.identifies[0].intents, 2 ** 25 + 2 ** 30);
  assert.ok(!JSON.stringify((await http('GET', '/api/bots')).data).includes('secret-'));
});

test('网络配置：各类适配器收事件、调接口，且机器人之间隔离', async () => {
  const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
  const posted: any[] = [];
  const sink = createServer(async (req, res) => {
    let s = '';
    for await (const c of req) s += c;
    posted.push({ appid: req.headers['x-bot-appid'], auth: req.headers.authorization, body: JSON.parse(s) });
    res.end();
  }).listen(0, '127.0.0.1');
  await new Promise((r) => sink.once('listening', r));
  const { WebSocketServer } = await import('ws');
  const biz = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => biz.once('listening', r));
  const bizFrames: any[] = [];
  biz.on('connection', (ws) => ws.on('message', (m) => bizFrames.push(JSON.parse(String(m)))));

  const net = `/api/bots/${a}/network`;
  const token = 'token-12345';
  const srv = { enabled: true, host: '127.0.0.1', token };
  assert.equal((await http('POST', net, { ...srv, name: 'x', type: 'http-server', port: p1, cors: false, token: '' })).status, 400);
  for (const n of [
    { ...srv, name: 'http', type: 'http-server', port: p1, cors: false },
    { ...srv, name: 'sse', type: 'sse-server', port: p2, cors: true },
    { ...srv, name: 'ws', type: 'ws-server', port: p3, heartInterval: 30000 },
    { enabled: true, name: 'post', type: 'http-client', url: `http://127.0.0.1:${(sink.address() as AddressInfo).port}/`, token },
    {
      enabled: true, name: 'wsc', type: 'ws-client', token: '', heartInterval: 30000, reconnectInterval: 1000,
      url: `ws://127.0.0.1:${(biz.address() as AddressInfo).port}/`,
    },
  ]) assert.equal((await http('POST', net, n)).status, 201);
  await until(async () => (await http('GET', net)).data.every((n: any) => n.status.state === 'running'), '适配器全部运行');

  // 端口冲突应显示为该配置的错误，而不是让进程崩溃
  await http('POST', `/api/bots/${b}/network`, { ...srv, name: 'dup', type: 'http-server', port: p1, cors: false });
  await until(async () => (await http('GET', `/api/bots/${b}/network`)).data[0].status.error?.includes('已被占用'), '端口冲突');

  const ws = new WebSocket(`ws://127.0.0.1:${p3}/?access_token=${token}`);
  const frames: any[] = [];
  ws.on('message', (m) => frames.push(JSON.parse(String(m))));
  await new Promise((r, j) => ws.once('open', r).once('error', j));
  const denied = new WebSocket(`ws://127.0.0.1:${p3}/`);
  await new Promise<void>((r) => denied.once('error', (e) => (assert.match(e.message, /401/), r())));
  assert.equal((await fetch(`http://127.0.0.1:${p2}/_events`)).status, 401);
  const sse = await fetch(`http://127.0.0.1:${p2}/_events?access_token=${token}`);
  const reader = sse.body!.getReader();
  let sseText = '';
  void (async () => {
    for (let r = await reader.read(); !r.done; r = await reader.read()) sseText += new TextDecoder().decode(r.value);
  })().catch(() => {});

  mock.emit(A.appId, 'GROUP_AT_MESSAGE_CREATE', { id: 'm1', group_openid: 'G1', content: ' 你好 ', author: { username: '小明' } });
  mock.emit(B.appId, 'C2C_MESSAGE_CREATE', { id: 'm2', content: '给B的', author: { user_openid: 'U' } });
  await until(() => frames.length && posted.length && bizFrames.length && sseText.includes('m1'), '四种推送');
  await until(async () => (await view(b)).stats.messages === 1, 'B 收到消息');
  assert.equal(frames[0].d.id, 'm1');
  assert.deepEqual([posted[0].appid, posted[0].auth, posted[0].body.d.id], [A.appId, `Bearer ${token}`, 'm1']);
  for (const seen of [frames, posted, bizFrames, sseText]) assert.ok(!JSON.stringify(seen).includes('m2'), 'B 的事件不应出现在 A 的网络');

  // 调接口：WS 帧、HTTP 透传（含非 JSON 请求体）
  ws.send(JSON.stringify({ echo: 7, method: 'POST', path: '/v2/groups/G1/messages', body: { content: 'hi' } }));
  await until(() => frames.find((f) => f.echo === 7), 'WS 接口回执');
  assert.equal(frames.find((f) => f.echo === 7).data.id, 'ROBOT1.0_reply');
  assert.equal(mock.calls.at(-1)!.appId, A.appId);
  const form = new FormData();
  form.set('content', 'form-hi');
  const auth = { Authorization: `Bearer ${token}` };
  assert.equal((await fetch(`http://127.0.0.1:${p1}/channels/1/messages`, { method: 'POST', body: form, headers: auth })).status, 200);
  assert.match(mock.calls.at(-1)!.contentType!, /^multipart\/form-data; boundary=/);
  assert.match(mock.calls.at(-1)!.body, /form-hi/);
  assert.equal((await fetch(`http://127.0.0.1:${p1}/channels/1`, { method: 'DELETE', headers: auth })).status, 204);
  assert.equal((await fetch(`http://127.0.0.1:${p1}/users/@me`)).status, 401);

  // 停用后端口释放
  const first = (await http('GET', net)).data[0];
  await http('PUT', `${net}/${first.id}`, { ...first, enabled: false });
  await assert.rejects(fetch(`http://127.0.0.1:${p1}/`));

  ws.close();
  await reader.cancel();
  biz.close();
  for (const c of biz.clients) c.terminate();
  sink.close();
  sink.closeAllConnections();
});

test('接口调试与日志按机器人隔离', async () => {
  const call = (body: object) => http('POST', `/api/bots/${a}/call`, body);
  assert.equal((await call({ method: 'GET', path: '/users/@me' })).data.data.id, 'id-10001');
  const miss = (await call({ method: 'GET', path: '/nope' })).data;
  assert.deepEqual([miss.ok, miss.status, miss.traceId], [false, 404, 'trace-mock']);
  assert.equal((await call({ method: 'GET', path: '//evil.example/x' })).data?.ok ?? false, false);
  assert.ok(mock.calls.every((c) => c.appId), '凭证只发往官方地址');

  const before = mock.state.tokenRequests;
  mock.expireTokens();
  assert.equal((await call({ method: 'GET', path: '/users/@me' })).data.ok, true, '凭证失效后自动刷新重试');
  assert.equal(mock.state.tokenRequests, before + 1);

  const day = (await http('GET', `/api/bots/${a}/logs/days`)).data[0];
  const logs = JSON.stringify((await http('GET', `/api/bots/${a}/logs/day/${day}`)).data);
  assert.ok(logs.includes('小明') && !logs.includes('给B的'));
  assert.ok(!logs.includes('secret-') && !logs.includes('tk-10001'), '日志不含密钥');
  assert.deepEqual((await http('GET', `/api/bots/${a}/logs/day/..%2F..%2Fconfig`)).data, []);
  await http('DELETE', `/api/bots/${a}/logs`);
  assert.deepEqual((await http('GET', `/api/bots/${a}/logs/days`)).data, []);
  assert.equal((await http('GET', `/api/bots/${b}/logs/days`)).data.length, 1);
});

test('网关断线后恢复会话；无权限的 intent 不重试', async () => {
  mock.sockets.get(A.appId)!.close(4009);
  await until(() => mock.resumes.length === 1, 'resume');
  assert.equal(mock.resumes[0].session_id, 'sess-10001');
  assert.ok(mock.resumes[0].seq > 0);
  await until(async () => (await view(a)).state === 'online', '重新上线');

  mock.state.rejectIntent = true;
  const count = mock.identifies.length;
  await http('POST', `/api/bots/${b}/start`);
  await until(async () => /没有权限/.test((await view(b)).stateMessage), '报告权限错误');
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(mock.identifies.length, count + 1);
  mock.state.rejectIntent = false;
});

test('Webhook：官方示例向量、验签与分发', async () => {
  assert.equal(
    answerChallenge('DG5g3B4j9X2KOErG', { plain_token: 'Arq0D5A61EgUu4OxUvOp', event_ts: '1725442341' })!.signature,
    '87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706',
  );
  assert.equal(answerChallenge('s', { plain_token: '{"op":0}', event_ts: '1' }), null, '不为可伪造事件的内容签名');
  assert.equal(verifySignature('s', '1', Buffer.from('x'), 'zz'), false);

  const { appSecret: _s, ...rest } = botBody(B, { mode: 'webhook' });
  assert.equal((await http('PUT', `/api/bots/${b}`, rest)).status, 200, '留空 AppSecret 保持不变');
  await until(async () => (await view(b)).state === 'online', 'webhook 就绪');
  const n = (await view(b)).stats.events;
  const raw = JSON.stringify({ op: 0, id: 'w1', t: 'C2C_MESSAGE_CREATE', d: { id: 'wm', content: 'hook' } });
  const signature = sign(null, Buffer.from(`1725442341${raw}`), deriveKey(B.appSecret)).toString('hex');
  const send = (sig: string) =>
    fetch(`${base}/webhook/${B.appId}`, {
      method: 'POST', body: raw, headers: { 'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': '1725442341' },
    });
  assert.equal((await send('0'.repeat(128))).status, 401);
  const ok = await send(signature);
  assert.deepEqual([ok.status, await ok.json()], [200, { op: 12 }]);
  assert.equal((await view(b)).stats.events, n + 1);
});

test('前端与命令行修改密码，旧会话立即失效', async () => {
  const old = cookie;
  assert.equal((await http('PUT', '/api/password', { current: 'nope-nope', next: 'password-2' })).status, 400);
  assert.equal((await http('PUT', '/api/password', { current: 'password-1', next: 'password-2' })).status, 200);
  assert.equal((await http('GET', '/api/bots')).status, 200, '当前会话保留');
  assert.equal((await http('GET', '/api/bots', undefined, { cookie: old })).status, 401);

  const cli = new URL('../server/cli.ts', import.meta.url).pathname;
  const out = execFileSync(process.execPath, [decodeURIComponent(cli), 'password'], { input: 'password-3\n', encoding: 'utf8' });
  assert.match(out, /密码已修改/);
  assert.equal((await http('GET', '/api/bots')).status, 401, '服务无需重启');
  assert.equal((await http('POST', '/api/login', { password: 'password-3' })).status, 200);
});

test('配置可重新加载；删除机器人会清除其数据', async () => {
  const again = new BotManager();
  again.load();
  assert.deepEqual(again.list().map((x) => x.config.appId), [A.appId, B.appId]);
  assert.equal(again.get(a).config.network.length, 5);
  await http('DELETE', `/api/bots/${b}`);
  assert.deepEqual(readdirSync(join(dataDir, 'bots')), [a]);
});

test('运行中切换监听地址，失败时保持原地址', async () => {
  const { port } = new URL(base);
  const busy = createTcp().listen(0, '0.0.0.0');
  await new Promise((r) => busy.once('listening', r));
  const taken = (busy.address() as AddressInfo).port;
  assert.match((await http('PUT', '/api/listen', { host: '0.0.0.0', port: taken })).data.message, /已被占用/);
  assert.match((await http('PUT', '/api/listen', { host: '192.0.2.1', port: Number(port) })).data.message, /本机没有地址/);
  assert.equal((await http('PUT', '/api/listen', { host: 'abc', port: 80 })).status, 400);
  assert.equal((await http('GET', '/api/bots')).status, 200, '失败后仍可访问');
  assert.equal(savedListen(), null, '失败的设置不保存');
  busy.close();

  // 同端口从本机切到所有网卡
  const wide = await http('PUT', '/api/listen', { host: '0.0.0.0', port: Number(port) });
  assert.equal(wide.status, 200);
  assert.deepEqual(savedListen(), { host: '0.0.0.0', port: Number(port) });
  for (const url of wide.data.urls) assert.equal((await fetch(`${url}/api/session`)).status, 200, url);
  // 换端口后旧端口不再服务
  const next = await freePort();
  await http('PUT', '/api/listen', { host: '127.0.0.1', port: next });
  // 旧连接保留 1 秒用于送达响应，之后必须彻底关闭
  await until(() => fetch(`${base}/api/session`).then(() => false, () => true), '旧端口关闭');
  base = `http://127.0.0.1:${next}`;
  assert.equal((await http('GET', '/api/bots')).status, 200, '会话不受影响');
});

test('连续输错密码会被限速', async () => {
  for (let i = 0; i < 5; i++) await http('POST', '/api/login', { password: 'wrong' });
  assert.equal((await http('POST', '/api/login', { password: 'password-3' })).status, 429);
});
