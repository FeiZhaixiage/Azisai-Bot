import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { AdapterConfig, AdapterStatus, AdapterType, AdapterView, BotView } from '../../../server/types.ts';
import { api, useApi } from '../api.ts';
import { Contacts } from './Contacts.tsx';
import { Button, ConfirmDialog, cx, Dialog, Empty, Field, PageHeader, Switch, useAction } from '../ui.tsx';

export const ADAPTER_LABEL: Record<AdapterType, string> = {
  'http-server': 'HTTP 服务器',
  'http-client': 'HTTP 客户端',
  'sse-server': 'HTTP SSE 服务器',
  'ws-server': 'WebSocket 服务器',
  'ws-client': 'WebSocket 客户端',
};
const ADAPTER_NOTE: Record<AdapterType, string> = {
  'http-server': '业务程序向这里发 HTTP 请求来调用接口。不推送事件。',
  'http-client': '平台把收到的每个事件 POST 到业务地址。',
  'sse-server': '与 HTTP 服务器相同，另外可从 /_events 持续接收事件。',
  'ws-server': '业务程序连接到平台，通过同一条连接接收事件、调用接口。',
  'ws-client': '平台主动连接业务程序，断线后自动重连，可收事件也可调接口。',
};

type Draft = Omit<AdapterConfig, 'id'> & Record<string, any>;

function randomToken() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function newDraft(type: AdapterType): Draft {
  const base = { type, name: '', enabled: true, protocol: 'onebot11' as const, messageFormat: 'array' as const };
  switch (type) {
    case 'http-server':
      return { ...base, host: '127.0.0.1', port: 3000, token: randomToken(), cors: false };
    case 'sse-server':
      return { ...base, host: '127.0.0.1', port: 3002, token: randomToken(), cors: false };
    case 'http-client':
      return { ...base, url: 'http://127.0.0.1:8080/', token: '' };
    case 'ws-server':
      return { ...base, host: '127.0.0.1', port: 3001, token: randomToken(), heartInterval: 30000 };
    case 'ws-client':
      return { ...base, url: 'ws://127.0.0.1:8082/', token: '', heartInterval: 30000, reconnectInterval: 5000 };
  }
}

const STATUS: Record<AdapterStatus['state'], [string, string]> = {
  running: ['运行中', 'text-ok'],
  starting: ['启动中', 'text-warn'],
  error: ['异常', 'text-bad'],
  stopped: ['未运行', 'text-muted'],
};

export function NetworkPage({ bot }: { bot: BotView }) {
  const base = `/bots/${bot.id}/network`;
  const { data: list, error, reload } = useApi<AdapterView[]>(base, 3000);
  const [editing, setEditing] = useState<{ id?: string; draft: Draft } | null>(null);
  const [removing, setRemoving] = useState<AdapterView | null>(null);
  const [busy, run] = useAction();
  const edit = ({ id, status: _status, ...draft }: AdapterView) => setEditing({ id, draft });
  const add = () => setEditing({ draft: newDraft('ws-server') });

  return (
    <>
      <PageHeader title='网络配置'>
        <Button variant='primary' onClick={add}>
          <Plus size={16} />
          新建
        </Button>
      </PageHeader>
      <p className='mb-5 text-muted'>
        把「{bot.name}」接到你的业务程序。这里的配置只对这个机器人生效
        {bot.enabled ? '。' : '，机器人启动后才会运行。'}
      </p>

      {!list && <p className={error ? 'text-bad' : 'text-muted'}>{error ?? '加载中…'}</p>}
      {list?.length === 0 && (
        <Empty title='还没有网络配置'>
          <p>新建一个配置，业务程序就能接收这个机器人的事件并调用官方接口。</p>
        </Empty>
      )}
      <ul className='space-y-3'>
        {list?.map((n) => (
          <li key={n.id} className='panel flex flex-wrap items-center gap-x-5 gap-y-3 p-4'>
            <Switch
              label={`启用 ${n.name}`}
              checked={n.enabled}
              disabled={busy}
              onChange={(enabled) =>
                run(async () => {
                  const { id, status: _status, ...rest } = n;
                  await api('PUT', `${base}/${id}`, { ...rest, enabled });
                  await reload();
                })
              }
            />
            <div className='min-w-0 flex-1 basis-60'>
              <p className='flex flex-wrap items-baseline gap-x-3'>
                <span className='font-medium'>{n.name}</span>
                <span className='text-xs text-muted'>
                  {ADAPTER_LABEL[n.type]}，{n.protocol === 'onebot11' ? 'OneBot 11' : '官方原始格式'}
                </span>
              </p>
              <p className='font-mono text-[13px] break-all text-muted'>{address(n)}</p>
              {n.status.error && <p className='text-bad'>{n.status.error}</p>}
            </div>
            <span className={cx('whitespace-nowrap', STATUS[n.status.state][1])}>
              {STATUS[n.status.state][0]}
              {n.status.clients !== undefined && `，${n.status.clients} 个客户端`}
            </span>
            <div className='flex'>
              <Button variant='ghost' className='px-2.5' aria-label={`编辑 ${n.name}`} onClick={() => edit(n)}>
                <Pencil size={16} />
              </Button>
              <Button variant='ghost' className='px-2.5' aria-label={`删除 ${n.name}`} onClick={() => setRemoving(n)}>
                <Trash2 size={16} />
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <Contacts bot={bot} />

      {editing && (
        <AdapterDialog
          {...editing}
          onClose={() => setEditing(null)}
          onSave={async (draft) => {
            await (editing.id ? api('PUT', `${base}/${editing.id}`, draft) : api('POST', base, draft));
            await reload();
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title='删除网络配置'
          action='删除'
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await api('DELETE', `${base}/${removing.id}`);
            await reload();
          }}
        >
          <p>将删除「{removing.name}」并断开它的连接。</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function address(n: AdapterConfig) {
  if ('url' in n) return n.url;
  return `${n.type === 'ws-server' ? 'ws' : 'http'}://${n.host}:${n.port}${n.type === 'sse-server' ? '/_events' : ''}`;
}

function AdapterDialog({ id, draft: initial, onSave, onClose }: { id?: string; draft: Draft; onSave: (d: Draft) => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [busy, run] = useAction();
  const set = (patch: Record<string, unknown>) => setDraft((d) => ({ ...d, ...patch }) as Draft);
  const isServer = draft.type.endsWith('server');

  const text = (key: string, label: string, hint?: string, mono = false) => (
    <Field label={label} hint={hint}>
      {(fid) => (
        <input
          id={fid}
          className={cx('field', mono && 'font-mono')}
          autoComplete='off'
          value={draft[key]}
          onChange={(e) => set({ [key]: e.target.value })}
        />
      )}
    </Field>
  );
  const number = (key: string, label: string) => (
    <Field label={label}>
      {(fid) => (
        <input
          id={fid}
          type='number'
          className='field'
          value={Number.isNaN(draft[key]) ? '' : draft[key]}
          onChange={(e) => set({ [key]: e.target.valueAsNumber })}
        />
      )}
    </Field>
  );

  return (
    <Dialog
      title={id ? '编辑网络配置' : '新建网络配置'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant='primary' disabled={busy} onClick={async () => (await run(() => onSave(draft), '网络配置已保存')) && onClose()}>
            保存
          </Button>
        </>
      }
    >
      <Field label='类型' hint={ADAPTER_NOTE[draft.type]}>
        {(fid) => (
          <select
            id={fid}
            className='field'
            disabled={!!id}
            value={draft.type}
            onChange={(e) => setDraft({
                ...newDraft(e.target.value as AdapterType),
                name: draft.name,
                protocol: draft.protocol,
                messageFormat: draft.messageFormat,
              })}
          >
            {Object.entries(ADAPTER_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        )}
      </Field>
      {text('name', '名称')}
      <div className='grid grid-cols-2 gap-3'>
        <Field label='协议'>
          {(fid) => (
            <select id={fid} className='field' value={draft.protocol ?? 'official'} onChange={(e) => set({ protocol: e.target.value })}>
              <option value='onebot11'>OneBot 11</option>
              <option value='official'>官方原始格式</option>
            </select>
          )}
        </Field>
        {draft.protocol === 'onebot11' && (
          <Field label='消息格式'>
            {(fid) => (
              <select id={fid} className='field' value={draft.messageFormat ?? 'array'} onChange={(e) => set({ messageFormat: e.target.value })}>
                <option value='array'>消息段数组</option>
                <option value='string'>CQ 码字符串</option>
              </select>
            )}
          </Field>
        )}
      </div>
      {draft.protocol === 'onebot11' && (
        <p className='-mt-2 text-xs text-muted'>
          官方不提供真实 QQ 号和群号，业务程序看到的是平台生成的固定数字 ID，可在本页下方查看；群可以映射为真实群号。机器人账号为 AppID。支持群聊和单聊，不含频道。
        </p>
      )}
      {isServer ? (
        <div className='grid grid-cols-[2fr_1fr] gap-3'>
          {text('host', '监听地址', '127.0.0.1 仅本机可访问，0.0.0.0 对外开放')}
          {number('port', '端口')}
        </div>
      ) : (
        text('url', '业务地址', undefined, true)
      )}
      {text(
        'token',
        '访问令牌',
        isServer ? '必填。连接时放在 Authorization: Bearer 请求头或 access_token 参数中' : '选填。会以 Authorization: Bearer 请求头发给业务程序',
        true,
      )}
      {'heartInterval' in draft && (
        <div className='grid grid-cols-2 gap-3'>
          {number('heartInterval', '心跳间隔（毫秒）')}
          {'reconnectInterval' in draft && number('reconnectInterval', '重连间隔（毫秒）')}
        </div>
      )}
      {'cors' in draft && (
        <div className='flex items-center justify-between gap-4'>
          <span>允许浏览器跨域访问</span>
          <Switch label='允许浏览器跨域访问' checked={draft.cors} onChange={(cors) => set({ cors })} />
        </div>
      )}
    </Dialog>
  );
}
