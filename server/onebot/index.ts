// 把 QQ 官方 API v2 的事件和接口转换为 OneBot 11（群聊与单聊）
import type { RawRequest } from '../qq/api.ts';
import { VERSION } from '../store.ts';
import type { ApiResult, LogLevel, MessageFormat, Payload } from '../types.ts';
import { Contacts, groupId, type Group } from './contacts.ts';
import { parseMessage, toCQ, type Segment } from './message.ts';

export type OneBotEvent = Record<string, any> & { time: number; self_id: number; post_type: string };
export interface OneBotResponse {
  status: 'ok' | 'failed';
  retcode: number;
  data: unknown;
  message: string;
  wording: string;
  echo?: unknown;
}

export interface OneBotHost {
  appId: string;
  file: string;
  nickname(): string;
  online(): boolean;
  call(req: RawRequest): Promise<ApiResult>;
  log(level: LogLevel, message: string): void;
}

class ActionError extends Error {
  retcode: number;
  constructor(retcode: number, message: string) {
    super(message);
    this.retcode = retcode;
  }
}
const BAD_PARAM = 1400;
const UNSUPPORTED = 1404;

type Target = { kind: 'group' | 'user'; openid: string };
interface StoredMessage {
  id: number;
  target: Target;
  /** 官方消息 ID；一条 OneBot 消息可能拆成多条官方消息 */
  officialIds: string[];
  /** 官方引用索引 */
  refs: string[];
  event: Record<string, any>;
  /** 收到的消息的发送者 openid */
  author?: string;
  incoming: boolean;
  /** 被动回复用量 */
  replies: number;
  seq: number;
  at: number;
}

const MAX_MESSAGES = 2000;
const REPLY_WINDOW = 59 * 60_000;
const REPLY_LIMIT = { group: 5, user: 4 };
/** msg_id 失效或次数用尽，可改用主动消息 */
const REPLY_EXPIRED = new Set([40034005, 40034024, 40034031, 40034036, 40034128, 304103, 304027]);
const MAX_INLINE = 5 * 1024 * 1024;

const MEDIA: Record<string, number> = { image: 1, video: 2, record: 3, file: 4 };
const seconds = (v: unknown) => {
  const t = typeof v === 'number' ? v : Math.floor(Date.parse(String(v)) / 1000);
  return Number.isFinite(t) ? t : Math.floor(Date.now() / 1000);
};
const extOf = (d: any, key: string): string | undefined =>
  d.message_scene?.ext?.find?.((x: string) => x.startsWith(`${key}=`))?.slice(key.length + 1);
const fixUrl = (url: string) => (/^https?:\/\//.test(url) ? url : `https://${url.replace(/^\/\//, '')}`);
const enabled = (v: unknown) => v === true || v === 'true' || v === 1 || v === '1';

export class OneBot {
  readonly selfId: number;
  #host: OneBotHost;
  #contacts: Contacts;
  #messages = new Map<number, StoredMessage>();
  #byOfficial = new Map<string, StoredMessage>();
  #byRef = new Map<string, StoredMessage>();
  #nextId = Math.floor(Math.random() * 1_000_000_000) + 1;
  #infoTried = new Map<string, number>();

  constructor(host: OneBotHost) {
    this.#host = host;
    this.selfId = Number(host.appId);
    this.#contacts = new Contacts(host.file);
  }
  flush() {
    this.#contacts.flush();
  }
  discard() {
    this.#contacts.discard();
  }

  contacts() {
    return this.#contacts.view();
  }
  setGroupAlias(openid: string, alias: number | null) {
    return this.#contacts.setAlias(openid, alias);
  }

  /** 事件的单行说明，标出群和用户的数字 ID */
  describe(p: Payload): string {
    const d = p.d ?? {};
    const parts = [p.t ?? '未知事件'];
    if (d.group_openid) parts.push(`[群 ${this.#contacts.peekGroup(d.group_openid) ?? d.group_openid}]`);
    const a = d.author ?? {};
    const openid = a.member_openid ?? a.user_openid ?? d.member_openid ?? d.op_member_openid ?? d.openid ?? a.id;
    const user = this.#contacts.peekUser(openid);
    const name = a.username || user?.name;
    if (user) parts.push(`${name || '用户'}(${user.id})`);
    else if (name || openid) parts.push(name || openid);
    const line = parts.join(' ');
    if (!/MESSAGE_CREATE$/.test(p.t ?? '')) return line;
    const text = typeof d.content === 'string' ? d.content.trim() : '';
    return `${line}：${text || (d.attachments?.length ? '[附件]' : '[空消息]')}`;
  }

  /** 接口路径中 openid 对应的数字 ID，用于日志 */
  describePath(path: string): string {
    const m = path.match(/^\/v2\/(groups|users)\/([^/?]+)/);
    if (!m) return '';
    const id = m[1] === 'groups' ? this.#contacts.peekGroup(m[2]) : this.#contacts.peekUser(m[2])?.id;
    return id ? ` [${m[1] === 'groups' ? '群' : '用户'} ${id}]` : '';
  }

  // ---- 事件 ----

  #base(post_type: string, time: number) {
    return { time, self_id: this.selfId, post_type };
  }
  lifecycle(): OneBotEvent {
    return { ...this.#base('meta_event', seconds(NaN)), meta_event_type: 'lifecycle', sub_type: 'connect' };
  }
  heartbeat(interval: number): OneBotEvent {
    return { ...this.#base('meta_event', seconds(NaN)), meta_event_type: 'heartbeat', status: this.#status(), interval };
  }
  #status() {
    const online = this.#host.online();
    return { online, good: online };
  }

  /** 按配置的消息格式输出 */
  static format(event: OneBotEvent, format: MessageFormat): OneBotEvent {
    if (!Array.isArray(event.message)) return event;
    return { ...event, message: format === 'string' ? event.raw_message : event.message, message_format: format };
  }

  /** 转换官方事件；没有对应的 OneBot 事件或重复推送时返回 null */
  event(p: Payload): OneBotEvent | null {
    const d = p.d ?? {};
    const c = this.#contacts;
    const notice = (extra: object) => ({ ...this.#base('notice', seconds(d.timestamp)), ...extra });
    switch (p.t) {
      case 'C2C_MESSAGE_CREATE':
      case 'GROUP_AT_MESSAGE_CREATE':
      case 'GROUP_MESSAGE_CREATE':
        return this.#message(p.t, d);
      case 'FRIEND_ADD':
        return notice({ notice_type: 'friend_add', user_id: c.user(d.openid, { friend: true }).id });
      case 'FRIEND_DEL':
        c.user(d.openid, { friend: false });
        return null;
      case 'GROUP_ADD_ROBOT':
        return notice({
          notice_type: 'group_increase',
          sub_type: 'invite',
          group_id: groupId(c.group(d.group_openid, { left: false })),
          operator_id: d.op_member_openid ? c.user(d.op_member_openid).id : 0,
          user_id: this.selfId,
        });
      case 'GROUP_DEL_ROBOT':
        return notice({
          notice_type: 'group_decrease',
          sub_type: 'kick_me',
          group_id: groupId(c.group(d.group_openid, { left: true })),
          operator_id: d.op_member_openid ? c.user(d.op_member_openid).id : 0,
          user_id: this.selfId,
        });
      case 'GROUP_MEMBER_ADD': {
        c.member(d.group_openid, d.member_openid);
        const user_id = c.user(d.member_openid).id;
        return notice({ notice_type: 'group_increase', sub_type: 'approve', group_id: groupId(c.group(d.group_openid)), operator_id: user_id, user_id });
      }
      case 'GROUP_MEMBER_REMOVE': {
        c.removeMember(d.group_openid, d.member_openid);
        const user_id = c.user(d.member_openid).id;
        return notice({ notice_type: 'group_decrease', sub_type: 'leave', group_id: groupId(c.group(d.group_openid)), operator_id: user_id, user_id });
      }
      default:
        return null;
    }
  }

  #message(type: string, d: any): OneBotEvent | null {
    // 官方会重复推送同一条消息，全量模式下 @ 消息也可能同时触发两种事件
    if (!d.id || this.#byOfficial.has(d.id)) return null;
    const isGroup = type !== 'C2C_MESSAGE_CREATE';
    const author = d.author ?? {};
    const openid: string = (isGroup ? author.member_openid : author.user_openid) ?? author.id;
    const target: Target = isGroup ? { kind: 'group', openid: d.group_openid } : { kind: 'user', openid };
    if (!openid || !target.openid) return null;

    const user = this.#contacts.user(openid, { name: author.username, ...(isGroup ? {} : { friend: true }) });
    const message = this.#segments(type, d);
    const stored = this.#store(target, true, [d.id], [extOf(d, 'msg_idx')]);
    const member = isGroup
      ? this.#contacts.member(d.group_openid, openid, { card: author.member_nickname, role: author.member_role })
      : null;
    const event = {
      ...this.#base('message', seconds(d.timestamp)),
      message_type: isGroup ? 'group' : 'private',
      sub_type: isGroup ? 'normal' : 'friend',
      message_id: stored.id,
      message_seq: stored.id,
      real_id: stored.id,
      user_id: user.id,
      ...(isGroup ? { group_id: groupId(this.#contacts.group(d.group_openid, { left: false })), anonymous: null } : {}),
      message,
      raw_message: toCQ(message),
      font: 0,
      sender: { user_id: user.id, nickname: user.name, sex: 'unknown', age: 0, ...(member ? { card: member.card, role: member.role } : {}) },
    };
    stored.event = event;
    stored.author = openid;
    return event;
  }

  #segments(type: string, d: any): Segment[] {
    const out: Segment[] = [];
    const quoted = this.#byRef.get(extOf(d, 'ref_msg_idx') ?? '');
    if (quoted) out.push({ type: 'reply', data: { id: String(quoted.id) } });

    const mentions: any[] = d.mentions ?? [];
    const me = new Set(mentions.filter((m) => m.is_you).map((m) => m.member_openid ?? m.id));
    const content = String(d.content ?? '');
    // 该事件的 content 已被官方去掉 @机器人，补回来，业务程序才知道是在叫它
    if (type === 'GROUP_AT_MESSAGE_CREATE' && ![...me].some((id) => content.includes(`<@${id}>`))) {
      out.push({ type: 'at', data: { qq: String(this.selfId) } });
    }
    const text = (s: string) => s && out.push({ type: 'text', data: { text: s } });
    let last = 0;
    for (const m of content.matchAll(/<@!?([\w-]+)>/g)) {
      text(content.slice(last, m.index));
      const who = m[1]!;
      if (who === 'all') out.push({ type: 'at', data: { qq: 'all' } });
      else if (me.has(who)) out.push({ type: 'at', data: { qq: String(this.selfId) } });
      else {
        const known = mentions.find((x) => (x.member_openid ?? x.id) === who);
        const user = this.#contacts.user(who, { name: known?.username });
        out.push({ type: 'at', data: { qq: String(user.id), name: known?.member_nickname || user.name || undefined } });
      }
      last = m.index + m[0].length;
    }
    text(content.slice(last));

    for (const a of d.attachments ?? []) {
      if (!a?.url) continue;
      const url = fixUrl(a.url);
      const mime = String(a.content_type ?? '');
      if (mime.startsWith('image')) out.push({ type: 'image', data: { file: a.filename || url, url, file_size: a.size } });
      else if (mime.startsWith('voice') || mime.startsWith('audio')) {
        const wav = a.voice_wav_url ? fixUrl(a.voice_wav_url) : url;
        out.push({ type: 'record', data: { file: a.filename || wav, url: wav } });
      } else if (mime.startsWith('video')) out.push({ type: 'video', data: { file: a.filename || url, url } });
      else out.push({ type: 'file', data: { file: a.filename || url, name: a.filename, url, file_size: a.size } });
    }
    if (d.ark_data) text(`[${d.ark_data.ark_name || '卡片'}] ${d.ark_data.fields?.title || d.ark_data.prompt || ''}`.trim());
    return out;
  }

  #store(target: Target, incoming: boolean, officialIds: string[], refs: (string | undefined)[]): StoredMessage {
    const id = this.#nextId++;
    const msg: StoredMessage = {
      id, target, incoming, officialIds, refs: refs.filter((r) => r !== undefined), event: {}, replies: 0, seq: 0, at: Date.now(),
    };
    this.#messages.set(id, msg);
    for (const x of msg.officialIds) this.#byOfficial.set(x, msg);
    for (const x of msg.refs) this.#byRef.set(x, msg);
    if (this.#messages.size > MAX_MESSAGES) {
      const old = this.#messages.values().next().value!;
      this.#messages.delete(old.id);
      for (const x of old.officialIds) this.#byOfficial.delete(x);
      for (const x of old.refs) this.#byRef.delete(x);
    }
    return msg;
  }

  // ---- 接口 ----

  /** 处理 WebSocket 数据帧：{ action, params, echo } */
  async frame(raw: string): Promise<OneBotResponse> {
    let frame: any;
    try {
      frame = JSON.parse(raw);
    } catch {
      return this.#fail(BAD_PARAM, '数据不是合法的 JSON');
    }
    const echo = frame?.echo === undefined ? {} : { echo: frame.echo };
    if (typeof frame?.action !== 'string') return { ...this.#fail(BAD_PARAM, '缺少 action'), ...echo };
    return { ...(await this.action(frame.action, frame.params ?? {})), ...echo };
  }

  #fail(retcode: number, message: string): OneBotResponse {
    return { status: 'failed', retcode, data: null, message, wording: message };
  }

  async action(name: string, params: any): Promise<OneBotResponse> {
    const action = name.replace(/_(async|rate_limited)$/, '');
    const handler = Object.hasOwn(this.#actions, action) ? this.#actions[action] : undefined;
    if (!handler) {
      this.#host.log('warn', `业务程序调用了不支持的 OneBot 接口：${name}`);
      return this.#fail(UNSUPPORTED, `不支持的接口：${name}`);
    }
    try {
      const data = await handler(params && typeof params === 'object' ? params : {});
      return { status: 'ok', retcode: 0, data: data ?? null, message: '', wording: '' };
    } catch (err) {
      const message = (err as Error).message;
      this.#host.log('warn', `OneBot 接口 ${name} 失败：${message}`);
      return this.#fail(err instanceof ActionError ? err.retcode : 1500, message);
    }
  }

  /** HTTP 上报的快速操作：业务程序在响应体中直接给出回复 */
  async quick(event: OneBotEvent, op: any) {
    if (!op || typeof op !== 'object' || event.post_type !== 'message') return;
    const group = event.message_type === 'group';
    const ids = { group_id: event.group_id, user_id: event.user_id };
    if (op.reply) {
      const message = parseMessage(op.reply, enabled(op.auto_escape));
      if (group && op.at_sender !== false) message.unshift({ type: 'at', data: { qq: String(event.user_id) } });
      // 群里 at_sender 为 false 时不能走被动回复，否则仍会显示 @
      if (!group || op.at_sender !== false) message.unshift({ type: 'reply', data: { id: String(event.message_id), quiet: true } });
      await this.action('send_msg', { message_type: event.message_type, ...ids, message });
    }
    if (!group) return;
    if (op.delete) await this.action('delete_msg', { message_id: event.message_id });
    if (op.kick) await this.action('set_group_kick', ids);
    if (op.ban) await this.action('set_group_ban', { ...ids, duration: op.ban_duration ?? 1800 });
  }

  async #official(method: string, path: string, body?: unknown, query?: Record<string, string>): Promise<any> {
    const res = await this.#host.call({ method, path, body, query });
    const data = res.data as any;
    if (!res.ok) throw new ActionError(data?.err_code || res.status, `官方接口返回错误：${data?.message ?? `HTTP ${res.status}`}`);
    return data;
  }

  #group(id: unknown): Target {
    const openid = this.#contacts.groupOpenid(id);
    if (!openid) throw new ActionError(BAD_PARAM, `未知的群 ${id}。请使用事件中的 group_id，或在「网络配置」中设置群号映射`);
    return { kind: 'group', openid };
  }
  #user(id: unknown): Target {
    const openid = this.#contacts.userOpenid(id);
    if (!openid) throw new ActionError(BAD_PARAM, `未知的用户 ${id}。官方不提供真实 QQ 号，请使用事件中的 user_id`);
    return { kind: 'user', openid };
  }
  #path(t: Target) {
    return `/v2/${t.kind === 'group' ? 'groups' : 'users'}/${encodeURIComponent(t.openid)}`;
  }

  async #upload(target: Target, seg: Segment): Promise<string> {
    const source = String(seg.data.url || seg.data.file || '');
    const body: Record<string, unknown> = { file_type: MEDIA[seg.type], srv_send_msg: false };
    const inline = source.match(/^(?:base64:\/\/|data:[^,]*;base64,)(.*)$/s)?.[1];
    if (inline !== undefined) {
      const data = Buffer.from(inline, 'base64');
      if (!data.length) throw new ActionError(BAD_PARAM, `${seg.type} 的 base64 内容为空`);
      if (data.length > MAX_INLINE) throw new ActionError(BAD_PARAM, '直接上传的文件不能超过 5 MB，请改用 http(s) 链接');
      body.file_data = data.toString('base64');
      body.file_name = String(seg.data.name || { image: 'image.png', video: 'video.mp4', record: 'voice.silk' }[seg.type] || 'file');
    } else if (/^https?:\/\//.test(source)) {
      body.url = source;
      if (seg.data.name) body.file_name = String(seg.data.name);
    } else {
      // 不读取本机文件：否则对端可借此取走服务器上的任意文件
      throw new ActionError(BAD_PARAM, `${seg.type} 只支持 http(s) 链接或 base64，不支持本地路径`);
    }
    const res = await this.#official('POST', `${this.#path(target)}/files`, body);
    if (!res?.file_info) throw new ActionError(1500, '官方未返回 file_info');
    return res.file_info;
  }

  /**
   * 选择要回复的消息。群里的被动回复会让 QQ 显示为 @ 对方，
   * 因此只在业务程序明确引用或 @ 某人时使用；单聊没有这个问题，自动取最近一条。
   */
  #replySource(target: Target, quoted: StoredMessage | undefined, mentioned: string[]) {
    const usable = (m: StoredMessage) =>
      m.incoming &&
      m.target.kind === target.kind &&
      m.target.openid === target.openid &&
      m.replies < REPLY_LIMIT[target.kind] &&
      Date.now() - m.at < REPLY_WINDOW;
    if (quoted && usable(quoted)) return quoted;
    const recent = [...this.#messages.values()];
    if (target.kind === 'user') return recent.findLast(usable);
    for (const openid of mentioned) {
      const found = recent.findLast((m) => m.author === openid && usable(m));
      if (found) return found;
    }
    return undefined;
  }

  async #send(target: Target, segments: Segment[]) {
    const pieces: { text: string; at?: string }[] = [];
    const mentioned: string[] = [];
    let markdown = '';
    let quoted: StoredMessage | undefined;
    let showQuote = true;
    const media: Segment[] = [];
    const dropped = new Set<string>();
    for (const seg of segments) {
      const { type, data } = seg;
      if (type === 'text') pieces.push({ text: String(data.text ?? '') });
      else if (type === 'markdown') markdown += data.content ?? '';
      else if (type === 'reply') {
        quoted = this.#messages.get(Number(data.id));
        showQuote = !data.quiet;
      } else if (type === 'at') {
        if (data.qq === 'all') pieces.push({ text: '<qqbot-at-everyone />' });
        else if (Number(data.qq) !== this.selfId) {
          // 官方仅在 Markdown 消息中支持真正的 @，文本消息用昵称代替
          const openid = this.#contacts.userOpenid(data.qq);
          const card = openid && target.kind === 'group' ? this.#contacts.member(target.openid, openid).card : '';
          pieces.push({ text: `@${data.name || card || (openid && this.#contacts.user(openid).name) || data.qq} `, at: openid });
          if (openid) mentioned.push(openid);
        }
      } else if (type in MEDIA) media.push(seg);
      else if (type === 'share') pieces.push({ text: `${data.title ?? ''} ${data.url ?? ''}`.trim() });
      else dropped.add(type);
    }
    if (dropped.size) this.#host.log('warn', `官方不支持的消息段已忽略：${[...dropped].join('、')}`);

    // 先全部上传，任何一个失败都不会只发出半条消息
    const files: { info: string; image: boolean }[] = [];
    for (const m of media) files.push({ info: await this.#upload(target, m), image: m.type === 'image' });

    const full = pieces.map((p) => p.text).join('');
    // 被动回复时 QQ 已自动 @ 对方，去掉重复的 @昵称；若去掉后没有内容则保留
    const textFor = (repliedTo?: string) => {
      if (target.kind !== 'group' || !repliedTo || !mentioned.includes(repliedTo)) return full;
      const rest = pieces.filter((p) => p.at !== repliedTo).map((p) => p.text).join('').trimStart();
      return rest || full;
    };
    const parts: ((repliedTo?: string) => Record<string, unknown>)[] = [];
    if (markdown) parts.push((to) => ({ msg_type: 2, markdown: { content: textFor(to) + markdown } }));
    else if (full.trim()) {
      // 图文放在同一条里，节省被动回复次数
      const at = files.findIndex((f) => f.image);
      const image = at >= 0 ? files.splice(at, 1)[0] : undefined;
      parts.push((to) =>
        image ? { msg_type: 7, content: textFor(to), media: { file_info: image.info } } : { msg_type: 0, content: textFor(to) },
      );
    }
    for (const f of files) parts.push(() => ({ msg_type: 7, media: { file_info: f.info } }));
    if (!parts.length) throw new ActionError(BAD_PARAM, '消息内容为空');
    const ref = quoted?.refs[0];
    if (ref && showQuote) {
      const first = parts[0]!;
      parts[0] = (to) => ({ ...first(to), message_reference: { message_id: ref } });
    }

    const ids: string[] = [];
    const refs: string[] = [];
    for (const part of parts) {
      const res = await this.#post(target, part, quoted, mentioned);
      if (res?.id) ids.push(res.id);
      if (res?.ext_info?.ref_idx) refs.push(res.ext_info.ref_idx);
    }

    const stored = this.#store(target, false, ids, refs);
    const isGroup = target.kind === 'group';
    stored.event = {
      time: seconds(NaN),
      message_type: isGroup ? 'group' : 'private',
      message_id: stored.id,
      real_id: stored.id,
      ...(isGroup ? { group_id: groupId(this.#contacts.group(target.openid)) } : {}),
      sender: { user_id: this.selfId, nickname: this.#host.nickname() },
      message: segments,
      raw_message: toCQ(segments),
    };
    return { message_id: stored.id };
  }

  /** build 的参数为被动回复对象的 openid；主动发送时为 undefined */
  async #post(target: Target, build: (repliedTo?: string) => Record<string, unknown>, quoted: StoredMessage | undefined, mentioned: string[]) {
    const path = `${this.#path(target)}/messages`;
    const source = this.#replySource(target, quoted, mentioned);
    if (source) {
      source.replies++;
      try {
        return await this.#official('POST', path, { ...build(source.author), msg_id: source.officialIds[0], msg_seq: ++source.seq });
      } catch (err) {
        if (!(err instanceof ActionError) || !REPLY_EXPIRED.has(err.retcode)) throw err;
        source.replies = Infinity;
      }
    }
    return this.#official('POST', path, build());
  }

  async #groupInfo(openid: string, group: Group) {
    // 该官方接口仅对白名单机器人开放，失败后一段时间内不再尝试
    let count = Object.keys(group.members).length;
    if ((this.#infoTried.get(openid) ?? 0) < Date.now()) {
      try {
        const info = await this.#official('GET', `${this.#path({ kind: 'group', openid })}/info`);
        this.#contacts.group(openid, { name: info.group_name ?? '' });
        count = info.group_member_num ?? count;
      } catch {
        this.#infoTried.set(openid, Date.now() + 10 * 60_000);
      }
    }
    return this.#groupView(group, count);
  }
  #groupView(group: Group, count = Object.keys(group.members).length) {
    return { group_id: groupId(group), group_name: group.name || `群 ${groupId(group)}`, member_count: count, max_member_count: 0 };
  }
  #memberView(group: Group, openid: string) {
    const user = this.#contacts.user(openid);
    const m = group.members[openid]!;
    return {
      group_id: groupId(group), user_id: user.id, nickname: user.name, card: m.card, sex: 'unknown', age: 0, area: '',
      join_time: 0, last_sent_time: 0, level: '0', role: m.role, unfriendly: false, title: '', title_expire_time: 0, card_changeable: false,
    };
  }
  #selfMember(group: Group) {
    return {
      group_id: groupId(group), user_id: this.selfId, nickname: this.#host.nickname(), card: '', sex: 'unknown', age: 0, area: '',
      join_time: 0, last_sent_time: 0, level: '0', role: 'member', unfriendly: false, title: '', title_expire_time: 0, card_changeable: false,
    };
  }

  #stored(id: unknown) {
    const msg = this.#messages.get(Number(id));
    if (!msg) throw new ActionError(BAD_PARAM, `消息 ${id} 不存在，或已超出平台的保留范围`);
    return msg;
  }
  #forward(p: any): Segment[] {
    const nodes = parseMessage(p.messages ?? p.message);
    return nodes.flatMap((n, i) => {
      const who = n.data.nickname || n.data.name;
      const body = n.data.id ? ((this.#messages.get(Number(n.data.id))?.event.message ?? []) as Segment[]) : parseMessage(n.data.content ?? []);
      return [{ type: 'text', data: { text: `${i ? '\n' : ''}${who ? `${who}：` : ''}` } }, ...body];
    });
  }

  readonly #actions: Record<string, (p: any) => unknown> = {
    send_group_msg: (p) => this.#send(this.#group(p.group_id), parseMessage(p.message, enabled(p.auto_escape))),
    send_private_msg: (p) => this.#send(this.#user(p.user_id), parseMessage(p.message, enabled(p.auto_escape))),
    send_msg: (p) => {
      const group = p.message_type ? p.message_type === 'group' : !!p.group_id;
      return this.#send(group ? this.#group(p.group_id) : this.#user(p.user_id), parseMessage(p.message, enabled(p.auto_escape)));
    },
    // 官方没有合并转发，展开为一条普通消息
    send_group_forward_msg: (p) => this.#send(this.#group(p.group_id), this.#forward(p)),
    send_private_forward_msg: (p) => this.#send(this.#user(p.user_id), this.#forward(p)),
    delete_msg: async (p) => {
      const msg = this.#stored(p.message_id);
      for (const id of msg.officialIds) await this.#official('DELETE', `${this.#path(msg.target)}/messages/${encodeURIComponent(id)}`);
    },
    get_msg: (p) => this.#stored(p.message_id).event,
    get_login_info: () => ({ user_id: this.selfId, nickname: this.#host.nickname() }),
    get_stranger_info: async (p) => {
      if (Number(p.user_id) === this.selfId) return { user_id: this.selfId, nickname: this.#host.nickname(), sex: 'unknown', age: 0 };
      const { openid } = this.#user(p.user_id);
      const user = this.#contacts.user(openid);
      return { user_id: user.id, nickname: user.name, sex: 'unknown', age: 0 };
    },
    get_friend_list: () => this.#contacts.friends().map((u) => ({ user_id: u.id, nickname: u.name, remark: '' })),
    get_group_list: () => this.#contacts.groups().map((g) => this.#groupView(g)),
    get_group_info: (p) => {
      const { openid } = this.#group(p.group_id);
      return this.#groupInfo(openid, this.#contacts.group(openid));
    },
    get_group_member_info: (p) => {
      const group = this.#contacts.group(this.#group(p.group_id).openid);
      if (Number(p.user_id) === this.selfId) return this.#selfMember(group);
      const { openid } = this.#user(p.user_id);
      if (!group.members[openid]) throw new ActionError(BAD_PARAM, `群 ${p.group_id} 中没有见过用户 ${p.user_id}`);
      return this.#memberView(group, openid);
    },
    get_group_member_list: (p) => {
      const group = this.#contacts.group(this.#group(p.group_id).openid);
      return [this.#selfMember(group), ...Object.keys(group.members).map((openid) => this.#memberView(group, openid))];
    },
    set_group_ban: async (p) => {
      const duration = Number(p.duration ?? 1800);
      if (!(duration >= 0)) throw new ActionError(BAD_PARAM, 'duration 不正确');
      const member_openid = this.#user(p.user_id).openid;
      const until = new Date(Date.now() + Math.min(duration, 30 * 86400) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
      await this.#official('POST', `${this.#path(this.#group(p.group_id))}/restrict_chat_setting`, {
        members: [duration ? { op: 'add', member_openid, mute_expire_at: until } : { op: 'del', member_openid, mute_expire_at: '' }],
      });
    },
    set_group_kick: async (p) => {
      await this.#official('POST', `${this.#path(this.#group(p.group_id))}/batch_remove_members`, {
        member_openids: [this.#user(p.user_id).openid],
      });
    },
    can_send_image: () => ({ yes: true }),
    can_send_record: () => ({ yes: true }),
    get_status: () => this.#status(),
    get_version_info: () => ({ app_name: 'AzisaiBot', app_version: VERSION, protocol_version: 'v11' }),
    '.handle_quick_operation': (p) => this.quick(p.context ?? {}, p.operation),
  };
}
