import { ExternalLink, Send } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ApiResult, BotView, Payload } from '../../../server/types.ts';
import { api, formatTime, useApi } from '../api.ts';
import catalog from '../data/api-catalog.json';
import { Button, cx, Field, PageHeader, Tabs } from '../ui.tsx';

interface FieldDoc {
  name: string;
  type: string;
  required: boolean;
  desc: string;
}
interface ApiDoc {
  id: string;
  category: string;
  title: string;
  method: string;
  path: string;
  desc: string;
  pathParams: { name: string; desc: string }[];
  query: FieldDoc[];
  body: FieldDoc[];
  example: string;
  doc: string;
}
const APIS = catalog.apis as ApiDoc[];
const CUSTOM: ApiDoc = {
  id: 'custom',
  category: '',
  title: '自定义请求',
  method: 'GET',
  path: '',
  desc: '填写任意官方接口路径，查询参数可直接写在路径后面。',
  pathParams: [],
  query: [],
  body: [],
  example: '',
  doc: 'https://bot.q.qq.com/wiki/develop/api-v2/',
};
const METHOD_COLOR: Record<string, string> = { GET: 'text-ok', DELETE: 'text-bad' };
const Method = ({ name }: { name: string }) => (
  <span className={cx('w-14 shrink-0 font-mono text-xs font-semibold', METHOD_COLOR[name] ?? 'text-accent')}>{name}</span>
);

/** 把收到的消息事件转换为对应的被动回复请求 */
function replyTo(p: Payload): { id: string; params: Record<string, string>; body: unknown } | null {
  const d = p.d ?? {};
  const v2 = { msg_type: 0, content: '你好', msg_id: d.id, msg_seq: 1 };
  switch (p.t) {
    case 'C2C_MESSAGE_CREATE':
      return { id: 'POST /v2/users/{user_openid}/messages', params: { user_openid: d.author?.user_openid ?? d.author?.id }, body: v2 };
    case 'GROUP_AT_MESSAGE_CREATE':
    case 'GROUP_MESSAGE_CREATE':
      return { id: 'POST /v2/groups/{group_openid}/messages', params: { group_openid: d.group_openid }, body: v2 };
    case 'AT_MESSAGE_CREATE':
    case 'MESSAGE_CREATE':
      return { id: 'POST /channels/{channel_id}/messages', params: { channel_id: d.channel_id }, body: { content: '你好', msg_id: d.id } };
    case 'DIRECT_MESSAGE_CREATE':
      return { id: 'POST /dms/{guild_id}/messages', params: { guild_id: d.guild_id }, body: { content: '你好', msg_id: d.id } };
    default:
      return null;
  }
}

export default function Debug({ bot }: { bot: BotView }) {
  const [side, setSide] = useState<'apis' | 'events'>('apis');
  const [search, setSearch] = useState('');
  const [doc, setDoc] = useState<ApiDoc>(APIS.find((a) => a.path === '/users/@me')!);
  const [method, setMethod] = useState('GET');
  const [path, setPath] = useState('');
  const [params, setParams] = useState<Record<string, string>>({});
  const [body, setBody] = useState('');
  const [result, setResult] = useState<ApiResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const groups = useMemo(() => {
    const word = search.trim().toLowerCase();
    const hit = APIS.filter((a) => !word || `${a.title} ${a.id}`.toLowerCase().includes(word));
    return Map.groupBy(hit, (a) => a.category);
  }, [search]);

  const choose = (next: ApiDoc) => {
    setDoc(next);
    setParams({});
    setBody(next.example);
    setResult(null);
    setError('');
  };
  const reply = (p: Payload) => {
    const r = replyTo(p);
    const target = r && APIS.find((a) => a.id === r.id);
    if (!target) return;
    choose(target);
    setParams(r.params);
    setBody(JSON.stringify(r.body, null, 2));
  };

  const custom = doc === CUSTOM;
  const verb = custom ? method : doc.method;

  const send = async () => {
    setError('');
    setResult(null);
    try {
      let target = path.trim();
      const query: Record<string, string> = {};
      if (custom) {
        if (!target.startsWith('/')) throw new Error('接口路径必须以 / 开头');
      } else {
        target = doc.path.replace(/\{(\w+)\}/g, (_, name: string) => {
          const value = params[name]?.trim();
          if (!value) throw new Error(`请填写路径参数 ${name}`);
          return encodeURIComponent(value);
        });
        for (const q of doc.query) if (params[q.name]) query[q.name] = params[q.name]!;
      }
      let json: unknown;
      if (verb !== 'GET' && body.trim()) {
        try {
          json = JSON.parse(body);
        } catch (err) {
          throw new Error(`请求体不是合法的 JSON：${(err as Error).message}`);
        }
      }
      setBusy(true);
      setResult(await api<ApiResult>('POST', `/bots/${bot.id}/call`, { method: verb, path: target, query, body: json }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title='接口调试' />
      <div className='grid items-start gap-5 lg:grid-cols-[19rem_minmax(0,1fr)]'>
        <aside className='panel flex max-h-80 flex-col lg:sticky lg:top-8 lg:max-h-[calc(100dvh-8rem)]'>
          <div className='space-y-2 border-b p-3'>
            <Tabs
              value={side}
              onChange={setSide}
              items={[
                ['apis', '官方接口'],
                ['events', '最近事件'],
              ]}
            />
            {side === 'apis' && (
              <input
                type='search'
                aria-label='搜索接口'
                placeholder={`搜索 ${APIS.length} 个接口`}
                className='field'
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
          </div>
          <div className='overflow-y-auto p-2'>
            {side === 'events' ? (
              <Events bot={bot} onReply={reply} />
            ) : (
              <>
                <ApiItem doc={CUSTOM} active={custom} onClick={() => choose(CUSTOM)} />
                {[...groups].map(([name, list]) => (
                  <section key={name}>
                    <h2 className='px-2 pt-3 pb-1 text-xs text-muted'>{name}</h2>
                    {list.map((a) => (
                      <ApiItem key={a.id} doc={a} active={a === doc} onClick={() => choose(a)} />
                    ))}
                  </section>
                ))}
                {!groups.size && <p className='p-4 text-center text-muted'>没有匹配的接口</p>}
              </>
            )}
          </div>
        </aside>

        <div className='min-w-0 space-y-5'>
          <section className='panel space-y-4 p-5'>
            <div>
              <div className='flex flex-wrap items-baseline justify-between gap-2'>
                <h2 className='text-base font-semibold'>{doc.title}</h2>
                <a href={doc.doc} target='_blank' rel='noreferrer' className='inline-flex items-center gap-1 text-accent hover:underline'>
                  官方文档 <ExternalLink size={14} />
                </a>
              </div>
              {doc.desc && <p className='mt-1 text-muted'>{doc.desc}</p>}
            </div>
            {custom ? (
              <div className='flex gap-2'>
                <select aria-label='请求方法' className='field w-auto' value={method} onChange={(e) => setMethod(e.target.value)}>
                  {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
                <input
                  aria-label='接口路径'
                  placeholder='/users/@me/guilds?limit=10'
                  className='field font-mono'
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                />
              </div>
            ) : (
              <p className='flex items-baseline rounded-md bg-sunken px-3 py-2 font-mono text-[13px] break-all'>
                <Method name={doc.method} />
                {doc.path}
              </p>
            )}
            {[...doc.pathParams.map((p) => ({ ...p, required: true })), ...doc.query].map((p) => (
              <Field key={doc.id + p.name} label={p.required ? p.name : `${p.name}（选填）`} hint={p.desc}>
                {(id) => (
                  <input
                    id={id}
                    className='field font-mono'
                    autoComplete='off'
                    value={params[p.name] ?? ''}
                    onChange={(e) => setParams({ ...params, [p.name]: e.target.value })}
                  />
                )}
              </Field>
            ))}
            {verb !== 'GET' && (
              <Field label='请求体（JSON）'>
                {(id) => (
                  <textarea
                    id={id}
                    spellCheck={false}
                    rows={Math.min(18, Math.max(5, body.split('\n').length + 1))}
                    className='field resize-y font-mono text-[13px]'
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                  />
                )}
              </Field>
            )}
            {doc.body.length > 0 && (
              <details>
                <summary className='text-accent'>请求体字段说明</summary>
                <div className='mt-2 overflow-x-auto'>
                  <table className='w-full min-w-md text-left'>
                    <tbody>
                      {doc.body.map((f) => (
                        <tr key={f.name} className='border-t align-top'>
                          <td className='py-2 pr-4 font-mono text-[13px]'>
                            {f.name}
                            {f.required && <span className='text-bad'> *</span>}
                          </td>
                          <td className='py-2 pr-4 whitespace-nowrap text-muted'>{f.type}</td>
                          <td className='py-2'>{f.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
            <div className='flex flex-wrap items-center gap-3'>
              <Button variant='primary' disabled={busy} onClick={send}>
                <Send size={16} />
                {busy ? '请求中…' : '发送请求'}
              </Button>
              <span className='text-muted'>以「{bot.name}」的身份真实调用</span>
            </div>
            {error && (
              <p role='alert' className='text-bad'>
                {error}
              </p>
            )}
          </section>

          {result && (
            <section className='panel' aria-label='响应'>
              <div className='flex flex-wrap items-center gap-x-5 gap-y-1 border-b px-5 py-3'>
                <span className={cx('font-semibold', result.ok ? 'text-ok' : 'text-bad')}>
                  {result.ok ? '成功' : '失败'} {result.status}
                </span>
                <span className='text-muted'>{result.ms} ms</span>
                {result.traceId && <span className='font-mono text-xs break-all text-muted'>trace_id {result.traceId}</span>}
              </div>
              <pre className='max-h-[32rem] overflow-auto p-5 font-mono text-[13px]'>
                {result.data === null ? '（无响应内容）' : typeof result.data === 'string' ? result.data : JSON.stringify(result.data, null, 2)}
              </pre>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

function ApiItem({ doc, active, onClick }: { doc: ApiDoc; active: boolean; onClick: () => void }) {
  return (
    <button
      type='button'
      aria-pressed={active}
      title={doc.path}
      onClick={onClick}
      className={cx('flex w-full items-baseline rounded px-2 py-1.5 text-left', active ? 'bg-accent-soft font-medium' : 'hover:bg-sunken')}
    >
      {doc === CUSTOM ? null : <Method name={doc.method} />}
      <span className='min-w-0'>{doc.title}</span>
    </button>
  );
}

function Events({ bot, onReply }: { bot: BotView; onReply: (p: Payload) => void }) {
  const { data } = useApi<{ time: number; payload: Payload }[]>(`/bots/${bot.id}/events`, 2000);
  if (!data) return null;
  if (!data.length) return <p className='p-4 text-center text-muted'>还没有收到事件。给机器人发一条消息试试。</p>;
  return data.map(({ time, payload }, i) => (
    <details key={payload.id ?? `${time}-${i}`} className='rounded open:bg-sunken'>
      <summary className='rounded px-2 py-1.5 hover:bg-sunken'>
        <span className='text-xs text-muted'>{formatTime(time)}</span> <span className='font-mono text-xs break-all'>{payload.t}</span>
        {typeof payload.d?.content === 'string' && <span className='block truncate'>{payload.d.content}</span>}
      </summary>
      <div className='px-2 pb-2'>
        <pre className='max-h-60 overflow-auto text-xs text-muted'>{JSON.stringify(payload, null, 2)}</pre>
        {replyTo(payload) && (
          <Button className='mt-2' onClick={() => onReply(payload)}>
            填入回复请求
          </Button>
        )}
      </div>
    </details>
  ));
}
