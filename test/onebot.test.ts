import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { WebSocketServer } from 'ws';
import type { ApiResult } from '../server/types.ts';

const dir = mkdtempSync(join(tmpdir(), 'azisai-ob-'));
process.env.AZISAI_DATA_DIR = dir;
const { OneBot } = await import('../server/onebot/index.ts');
const { fromCQ, toCQ } = await import('../server/onebot/message.ts');
const { createAdapter } = await import('../server/network.ts');
after(() => rmSync(dir, { recursive: true, force: true }));

const calls: any[] = [];
let respond: (req: any) => { status?: number; data: any } | undefined = () => undefined;
let n = 0;
const make = (name: string) =>
  new OneBot({
    appId: '1020000001',
    file: join(dir, `${name}.json`),
    nickname: () => '绣球花',
    online: () => true,
    log: () => {},
    call: async (req): Promise<ApiResult> => {
      calls.push(req);
      const r = respond(req) ?? { data: req.path.endsWith('/files') ? { file_info: `F${++n}` } : { id: `OUT${++n}`, ext_info: { ref_idx: `R${n}` } } };
      const status = r.status ?? 200;
      return { ok: status < 400, status, data: r.data, traceId: null, ms: 1 };
    },
  });
let mid = 0;
const groupMsg = (content: string, extra: any = {}, t = 'GROUP_AT_MESSAGE_CREATE') => ({
  op: 0, t,
  d: {
    id: `IN${++mid}`, group_openid: 'GROUP', content, timestamp: '2026-07-21T10:00:00+08:00',
    author: { member_openid: 'ALICE', username: '小明', member_nickname: '明', member_role: 'admin' }, ...extra,
  },
});

test('CQ 码往返与转义', () => {
  const segs = [{ type: 'text', data: { text: 'a[b]&,c' } }, { type: 'image', data: { file: 'http://x/?a=1&b=[2],3' } }];
  assert.deepEqual(fromCQ(toCQ(segs)), segs);
});

test('群消息：补回 @机器人、转换提及和附件、去重', () => {
  const ob = make('a');
  const p = groupMsg(' 看 <@BOB> <@all>', {
    mentions: [{ member_openid: 'BOB', username: '小红' }],
    attachments: [{ content_type: 'image/png', filename: 'a.png', url: 'm.qq.com/a' }, { content_type: 'voice', url: 'https://v/s', voice_wav_url: 'https://v/w' }],
  });
  const e = ob.event(p)!;
  assert.deepEqual(e.message.map((s: any) => s.type), ['at', 'text', 'at', 'text', 'at', 'image', 'record']);
  assert.equal(e.message[0].data.qq, '1020000001');
  assert.equal(e.message[5].data.url, 'https://m.qq.com/a');
  assert.equal(e.message[6].data.url, 'https://v/w');
  assert.equal(e.time, 1784599200);
  assert.deepEqual([e.sender.nickname, e.sender.card, e.sender.role], ['小明', '明', 'admin']);
  for (const id of [e.group_id, e.user_id, e.message_id]) assert.ok(Number.isInteger(id) && id > 0 && id < 2 ** 31);
  assert.equal(ob.event(p), null, '重复推送');
  assert.equal(OneBot.format(e, 'string').message, e.raw_message);
  const full = ob.event(groupMsg('<@ME> hi', { mentions: [{ member_openid: 'ME', is_you: true }] }, 'GROUP_MESSAGE_CREATE'))!;
  assert.equal(full.message[0].data.qq, '1020000001');
  assert.equal(ob.event(groupMsg('闲聊', {}, 'GROUP_MESSAGE_CREATE'))!.message.length, 1, '未 @ 时不应补 at');
  ob.flush();
  const again = make('a').event(groupMsg('x'))!;
  assert.deepEqual([again.group_id, again.user_id], [e.group_id, e.user_id], '重启后 ID 不变');
});

test('发送：被动回复额度、图文合并、引用、撤回', async () => {
  const ob = make('b');
  const e = ob.event(groupMsg('hi', { message_scene: { ext: ['msg_idx=REF_IN'] } }))!;
  calls.length = 0;
  const res: any = await ob.action('send_group_msg', {
    group_id: String(e.group_id),
    message: `[CQ:reply,id=${e.message_id}][CQ:at,qq=${e.user_id}]看图[CQ:image,file=https://x/a.png]`,
  });
  assert.equal(res.status, 'ok');
  assert.deepEqual(calls[0].body, { file_type: 1, srv_send_msg: false, url: 'https://x/a.png' });
  assert.deepEqual(calls[1].body, {
    msg_type: 7, content: '看图', media: { file_info: 'F1' }, message_reference: { message_id: 'REF_IN' }, msg_id: e && `IN${mid}`, msg_seq: 1,
  });
  await ob.action('delete_msg', { message_id: res.data.message_id });
  assert.deepEqual([calls[2].method, calls[2].path], ['DELETE', '/v2/groups/GROUP/messages/OUT2']);

  calls.length = 0;
  for (let i = 0; i < 5; i++) await ob.action('send_msg', { group_id: e.group_id, message: `[CQ:reply,id=${e.message_id}]x` });
  assert.deepEqual(calls.map((c) => c.body.msg_seq), [2, 3, 4, 5, undefined], '额度用尽后改为主动消息');

  // 用户引用机器人发出的消息
  const quoted = ob.event(groupMsg('re', { message_scene: { ext: ['ref_msg_idx=R2'] } }))!;
  assert.deepEqual(quoted.message[0], { type: 'reply', data: { id: String(res.data.message_id) } });
});

test('被动回复过期时改发主动消息；其他错误如实返回', async () => {
  const ob = make('c');
  const e = ob.event(groupMsg('hi'))!;
  const at = `[CQ:at,qq=${e.user_id}] x`;
  calls.length = 0;
  respond = (r) => (r.body?.msg_id ? { status: 400, data: { err_code: 40034005, message: '过期' } } : undefined);
  assert.equal((await ob.action('send_group_msg', { group_id: e.group_id, message: at })).status, 'ok');
  assert.deepEqual(calls.map((c) => c.body.content), ['x', '@明  x'], '改为主动消息时恢复 @昵称');
  respond = () => ({ status: 400, data: { err_code: 40034105, message: '开关未开' } });
  const bad = await ob.action('send_group_msg', { group_id: e.group_id, message: 'x' });
  assert.deepEqual([bad.status, bad.retcode], ['failed', 40034105]);
  respond = () => undefined;
  assert.match((await ob.action('send_group_msg', { group_id: 123456789, message: 'x' })).message, /未知的群/);
  assert.match((await ob.action('send_group_msg', { group_id: e.group_id, message: '[CQ:image,file=file:///etc/passwd]' })).message, /不支持本地路径/);
  assert.equal((await ob.action('constructor', {})).retcode, 1404);
});

test('群播报不挂靠他人消息；只有明确 @ 或引用时才回复', async () => {
  const ob = make('n');
  const e = ob.event(groupMsg('今日天气'))!;
  const aliceMsg = `IN${mid}`;
  const bob = ob.event(groupMsg('hi', { author: { member_openid: 'BOB', username: '小红' } }))!;
  const send = async (message: unknown) => {
    calls.length = 0;
    assert.equal((await ob.action('send_group_msg', { group_id: e.group_id, message })).status, 'ok');
    return calls.at(-1).body;
  };
  assert.deepEqual(await send('定时播报'), { msg_type: 0, content: '定时播报' });
  assert.equal((await send('[CQ:image,file=https://x/a.png]')).msg_id, undefined);
  assert.equal((await send('[CQ:at,qq=all]')).msg_id, undefined);
  const at = await send(`[CQ:at,qq=${e.user_id}] 当前 3 人`);
  assert.deepEqual([at.msg_id, at.content], [aliceMsg, '当前 3 人'], '挂到被 @ 者的消息，而不是最近一条');
  assert.equal((await send(`[CQ:at,qq=${e.user_id}][CQ:at,qq=${bob.user_id}]hi`)).content, '@小红 hi');
  assert.equal((await send(`[CQ:at,qq=${e.user_id}]`)).content, '@明 ', '只有 @ 时不能变成空消息');
  calls.length = 0;
  await ob.quick(e as any, { reply: 'ok', at_sender: false });
  assert.deepEqual(calls[0].body, { msg_type: 0, content: 'ok' });

  const dm = ob.event({ op: 0, t: 'C2C_MESSAGE_CREATE', d: { id: 'DM1', content: 'hi', author: { user_openid: 'ALICE' } } })!;
  calls.length = 0;
  await ob.action('send_private_msg', { user_id: dm.user_id, message: 'x' });
  assert.equal(calls[0].body.msg_id, 'DM1', '单聊仍自动回复');
});

test('通知、资料与群管理', async () => {
  const ob = make('d');
  const join_ = ob.event({ op: 0, t: 'GROUP_ADD_ROBOT', d: { group_openid: 'G2', op_member_openid: 'ALICE', timestamp: 1784570534 } })!;
  assert.deepEqual([join_.notice_type, join_.user_id, join_.time], ['group_increase', 1020000001, 1784570534]);
  assert.equal(((await ob.action('get_group_list', {})).data as any[]).length, 1);
  calls.length = 0;
  await ob.action('set_group_ban', { group_id: join_.group_id, user_id: join_.operator_id, duration: 0 });
  assert.deepEqual(calls[0].body.members[0], { op: 'del', member_openid: 'ALICE', mute_expire_at: '' });
  ob.event({ op: 0, t: 'GROUP_DEL_ROBOT', d: { group_openid: 'G2', timestamp: 1 } });
  assert.deepEqual((await ob.action('get_group_list', {})).data, []);
  assert.equal(ob.event({ op: 0, t: 'GUILD_CREATE', d: {} }), null);
});

test('群号映射：收发双向生效、可持久化、日志标注', async () => {
  const ob = make('m');
  const p = groupMsg('hi');
  const id = ob.event(p)!.group_id;
  assert.match(ob.describe(p), new RegExp(`^GROUP_AT_MESSAGE_CREATE \\[群 ${id}\\] 小明\\(\\d{10}\\)：hi$`));
  assert.equal(ob.setGroupAlias('GROUP', 123456789), null);
  const other = ob.event(groupMsg('x', { group_openid: 'OTHER' }))!;
  assert.match(ob.setGroupAlias('OTHER', 123456789)!, /已被/);
  assert.match(ob.setGroupAlias('GROUP', other.group_id)!, /已被/);
  assert.match(ob.setGroupAlias('toString', 12345)!, /没有见过/);

  const again = make('m');
  const e = again.event(groupMsg('yo'))!;
  assert.equal(e.group_id, 123456789);
  assert.equal(((await again.action('get_group_list', {})).data as any[])[0].group_id, 123456789);
  assert.equal(((await again.action('get_group_member_info', { group_id: 123456789, user_id: e.user_id })).data as any).group_id, 123456789);
  for (const group_id of [123456789, '123456789', id]) {
    calls.length = 0;
    assert.equal((await again.action('send_group_msg', { group_id, message: 'x' })).status, 'ok');
    assert.equal(calls[0].path, '/v2/groups/GROUP/messages');
  }
  assert.equal(again.describePath('/v2/groups/GROUP/messages'), ' [群 123456789]');
  again.setGroupAlias('GROUP', null);
  assert.equal(again.event(groupMsg('z'))!.group_id, id);
  assert.equal((await again.action('send_group_msg', { group_id: 123456789, message: 'x' })).status, 'failed');
});

test('适配器：反向 WebSocket、HTTP 上报快速回复、HTTP 接口', async () => {
  const ob = make('e');
  const ctx = { appId: '1020000001', onebot: ob, call: async () => assert.fail('不应直连官方'), log: () => {} };
  const frames: any[] = [];
  let headers: any;
  const biz = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => biz.once('listening', r));
  biz.on('connection', (ws, req) => {
    headers = req.headers;
    ws.on('message', (m) => frames.push(JSON.parse(String(m))));
    ws.send(JSON.stringify({ action: 'get_login_info', params: {}, echo: 'E1' }));
  });
  let signed = false;
  const sink = createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    signed = req.headers['x-signature'] === `sha1=${createHmac('sha1', 'tok').update(b).digest('hex')}`;
    res.end(JSON.stringify({ reply: '收到' }));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => sink.once('listening', r));
  const common = { enabled: true, protocol: 'onebot11' as const, messageFormat: 'string' as const };
  const adapters = [
    createAdapter({ ...common, id: '1', name: 'w', type: 'ws-client', token: 'tok', url: `ws://127.0.0.1:${(biz.address() as AddressInfo).port}`, heartInterval: 1000, reconnectInterval: 1000 }, ctx),
    createAdapter({ ...common, id: '2', name: 'h', type: 'http-client', token: 'tok', url: `http://127.0.0.1:${(sink.address() as AddressInfo).port}` }, ctx),
    createAdapter({ ...common, id: '3', name: 's', type: 'http-server', token: 'tok', host: '127.0.0.1', port: 36991, cors: false }, ctx),
  ];
  for (const a of adapters) a.start();
  const until = async (fn: () => unknown) => {
    for (let i = 0; i < 120 && !fn(); i++) await new Promise((r) => setTimeout(r, 25));
    assert.ok(fn());
  };
  await until(() => frames.length >= 2);
  assert.deepEqual([headers['x-self-id'], headers['x-client-role'], headers.authorization], ['1020000001', 'Universal', 'Bearer tok']);
  assert.ok(frames.some((f) => f.meta_event_type === 'lifecycle'));
  assert.deepEqual(frames.find((f) => f.echo === 'E1').data, { user_id: 1020000001, nickname: '绣球花' });
  calls.length = 0;
  const p = groupMsg('hi');
  const event = ob.event(p);
  for (const a of adapters) a.deliver(p, event);
  await until(() => calls.length && frames.some((f) => f.post_type === 'message') && frames.some((f) => f.meta_event_type === 'heartbeat'));
  assert.equal(frames.find((f) => f.post_type === 'message').message, '[CQ:at,qq=1020000001]hi');
  assert.ok(signed);
  assert.equal(calls[0].body.content, '收到');
  assert.ok(calls[0].body.msg_id);
  const r = await fetch('http://127.0.0.1:36991/get_status', { headers: { Authorization: 'Bearer tok' } });
  assert.deepEqual(((await r.json()) as any).data, { online: true, good: true });
  await Promise.all(adapters.map((a) => a.stop()));
  for (const c of biz.clients) c.terminate();
  biz.close();
  sink.close();
  sink.closeAllConnections();
});
