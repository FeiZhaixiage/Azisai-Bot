// 前后端共用的类型与常量（不得引入 Node 专有模块）

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogSource = 'system' | 'gateway' | 'event' | 'api' | 'network';

export interface LogEntry {
  id: number;
  time: number;
  level: LogLevel;
  source: LogSource;
  message: string;
  data?: unknown;
}

export type ConnectMode = 'websocket' | 'webhook';
export type BotState = 'stopped' | 'connecting' | 'online' | 'error';

/** 官方事件订阅 Intents，见 dev-prepare/event-emit/payload.html */
export const INTENTS = [
  { key: 'GUILDS', bit: 0, label: '频道变更', note: '频道与子频道的创建、更新、删除' },
  { key: 'GUILD_MEMBERS', bit: 1, label: '频道成员', note: '成员加入、资料变更、移除' },
  { key: 'GUILD_MESSAGES', bit: 9, label: '频道全部消息', note: '仅私域机器人可用' },
  { key: 'GUILD_MESSAGE_REACTIONS', bit: 10, label: '表情表态', note: '频道消息的表情表态' },
  { key: 'DIRECT_MESSAGE', bit: 12, label: '频道私信', note: '用户发给机器人的频道私信' },
  { key: 'GROUP_MEMBER_EVENT', bit: 24, label: '群成员变动', note: '成员进群、退群与入群申请' },
  { key: 'GROUP_AND_C2C_EVENT', bit: 25, label: '群聊与单聊', note: '群消息、单聊消息、好友与进退群' },
  { key: 'INTERACTION', bit: 26, label: '互动事件', note: '消息按钮等互动回调' },
  { key: 'MESSAGE_AUDIT', bit: 27, label: '消息审核', note: '消息审核通过或不通过' },
  { key: 'FORUMS_EVENT', bit: 28, label: '论坛事件', note: '仅私域机器人可用' },
  { key: 'AUDIO_ACTION', bit: 29, label: '音频事件', note: '音频播放与上下麦' },
  { key: 'PUBLIC_GUILD_MESSAGES', bit: 30, label: '频道 @ 消息', note: '公域机器人接收 @ 消息' },
] as const;

export type IntentKey = (typeof INTENTS)[number]['key'];
export const DEFAULT_INTENTS: IntentKey[] = ['GUILDS', 'GUILD_MEMBERS', 'GROUP_AND_C2C_EVENT', 'PUBLIC_GUILD_MESSAGES'];

/** 官方网关与 Webhook 共用的数据结构 */
export interface Payload {
  id?: string;
  op: number;
  s?: number;
  t?: string;
  d?: any;
}

/** official：官方原始结构；onebot11：转换为 OneBot 11 */
export type Protocol = 'official' | 'onebot11';
export type MessageFormat = 'array' | 'string';

interface AdapterBase {
  id: string;
  name: string;
  enabled: boolean;
  token: string;
  /** 旧配置没有这两项，按 official / array 处理 */
  protocol?: Protocol;
  messageFormat?: MessageFormat;
}
export interface HttpServerAdapter extends AdapterBase {
  type: 'http-server' | 'sse-server';
  host: string;
  port: number;
  cors: boolean;
}
export interface HttpClientAdapter extends AdapterBase {
  type: 'http-client';
  url: string;
}
export interface WsServerAdapter extends AdapterBase {
  type: 'ws-server';
  host: string;
  port: number;
  heartInterval: number;
}
export interface WsClientAdapter extends AdapterBase {
  type: 'ws-client';
  url: string;
  heartInterval: number;
  reconnectInterval: number;
}
export type AdapterConfig = HttpServerAdapter | HttpClientAdapter | WsServerAdapter | WsClientAdapter;
export type AdapterType = AdapterConfig['type'];

export interface AdapterStatus {
  state: 'stopped' | 'starting' | 'running' | 'error';
  error?: string;
  /** 服务器类适配器当前的客户端数量 */
  clients?: number;
}
export type AdapterView = AdapterConfig & { status: AdapterStatus };

/** 落盘的机器人配置；每个机器人一个独立目录 */
export interface BotConfig {
  id: string;
  name: string;
  appId: string;
  appSecret: string;
  enabled: boolean;
  mode: ConnectMode;
  intents: IntentKey[];
  logLevel: LogLevel;
  logRetentionDays: number;
  createdAt: number;
  network: AdapterConfig[];
}

export interface BotProfile {
  id: string;
  username: string;
  avatar?: string;
}

/** 返回给前端的机器人信息，不包含 AppSecret */
export interface BotView extends Omit<BotConfig, 'appSecret' | 'network'> {
  state: BotState;
  stateMessage: string;
  profile: BotProfile | null;
  onlineSince: number | null;
  stats: { events: number; messages: number; apiCalls: number; apiErrors: number; lastEventAt: number | null };
  network: { type: AdapterType; enabled: boolean; state: AdapterStatus['state'] }[];
}

export interface ApiRequest {
  method: string;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}
export interface ApiResult {
  ok: boolean;
  status: number;
  data: unknown;
  traceId: string | null;
  ms: number;
}

export interface SystemInfo {
  version: string;
  node: string;
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  cpuUsage: number;
  memTotal: number;
  memUsed: number;
  processMem: number;
  uptime: number;
}

/** 管理平台自身的监听地址 */
export interface ListenConfig {
  host: string;
  port: number;
}
export interface ListenView extends ListenConfig {
  overridden: boolean;
  addresses: { name: string; address: string }[];
  urls: string[];
}

/** 平台见过的群和用户，以及它们在 OneBot 中的数字 ID */
export interface ContactsView {
  groups: { openid: string; id: number; alias: number | null; name: string; left: boolean; members: string[] }[];
  users: { openid: string; id: number; name: string }[];
}
