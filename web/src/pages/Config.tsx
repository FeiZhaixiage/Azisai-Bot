import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { DEFAULT_INTENTS, INTENTS, type BotView, type ConnectMode, type IntentKey, type ListenView, type LogLevel } from '../../../server/types.ts';
import { api, useApi, useStored } from '../api.ts';
import { NoBots, useBots } from '../bots.tsx';
import { Avatar, Button, ConfirmDialog, Dialog, Field, PageHeader, StateLabel, Switch, Tabs, useAction } from '../ui.tsx';
import { MIN_PASSWORD } from './Auth.tsx';

type Section = 'bots' | 'listen' | 'password' | 'theme';

export function Config() {
  const [section, setSection] = useState<Section>('bots');
  return (
    <>
      <PageHeader title='系统配置' />
      <div className='mb-5'>
        <Tabs
          value={section}
          onChange={setSection}
          items={[
            ['bots', '机器人'],
            ['listen', '访问地址'],
            ['password', '登录密码'],
            ['theme', '外观'],
          ]}
        />
      </div>
      {section === 'bots' && <Bots />}
      {section === 'listen' && <Listen />}
      {section === 'password' && <Password />}
      {section === 'theme' && <Theme />}
    </>
  );
}

function Bots() {
  const { bots, error, reload, select } = useBots();
  const [query, setQuery] = useSearchParams();
  const [editing, setEditing] = useState<BotView | 'new' | null>(query.has('new') ? 'new' : null);
  const [removing, setRemoving] = useState<BotView | null>(null);
  const [busy, run] = useAction();
  const close = () => {
    setEditing(null);
    if (query.has('new')) setQuery({}, { replace: true });
  };

  if (!bots) return <p className={error ? 'text-bad' : 'text-muted'}>{error ?? '加载中…'}</p>;
  return (
    <>
      <div className='mb-4 flex flex-wrap items-center justify-between gap-3'>
        <p className='text-muted'>每个机器人的配置、网络和日志相互独立。</p>
        <Button variant='primary' onClick={() => setEditing('new')}>
          <Plus size={16} />
          添加机器人
        </Button>
      </div>
      {!bots.length && <NoBots />}
      <ul className='space-y-3'>
        {bots.map((b) => (
          <li key={b.id} className='panel flex flex-wrap items-center gap-x-4 gap-y-3 p-4'>
            <Avatar name={b.name} url={b.profile?.avatar} size={40} />
            <div className='min-w-0 flex-1 basis-48'>
              <p className='truncate font-medium'>{b.name}</p>
              <p className='text-muted'>
                AppID {b.appId}，{b.mode === 'websocket' ? 'WebSocket' : 'Webhook'}
              </p>
            </div>
            <StateLabel state={b.state} />
            <Switch
              label={`启用 ${b.name}`}
              checked={b.enabled}
              disabled={busy}
              onChange={(on) =>
                run(async () => {
                  await api('POST', `/bots/${b.id}/${on ? 'start' : 'stop'}`);
                  await reload();
                })
              }
            />
            <div className='flex'>
              <Button variant='ghost' className='px-2.5' aria-label={`编辑 ${b.name}`} onClick={() => setEditing(b)}>
                <Pencil size={16} />
              </Button>
              <Button variant='ghost' className='px-2.5' aria-label={`删除 ${b.name}`} onClick={() => setRemoving(b)}>
                <Trash2 size={16} />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {editing && (
        <BotDialog
          bot={editing === 'new' ? null : editing}
          onClose={close}
          onSaved={async (saved) => {
            if (editing === 'new') select(saved.id);
            await reload();
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title='删除机器人'
          action='删除'
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await api('DELETE', `/bots/${removing.id}`);
            await reload();
          }}
        >
          <p>将断开「{removing.name}」，并永久删除它的凭证、网络配置和全部日志。QQ 开放平台上的机器人不受影响。</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function BotDialog({ bot, onClose, onSaved }: { bot: BotView | null; onClose: () => void; onSaved: (b: BotView) => Promise<void> }) {
  const [form, setForm] = useState({
    name: bot?.name ?? '',
    appId: bot?.appId ?? '',
    appSecret: '',
    enabled: bot?.enabled ?? true,
    mode: bot?.mode ?? ('websocket' as ConnectMode),
    intents: bot?.intents ?? DEFAULT_INTENTS,
    logLevel: bot?.logLevel ?? ('info' as LogLevel),
    logRetentionDays: bot?.logRetentionDays ?? 7,
  });
  const [verified, setVerified] = useState('');
  const [busy, run] = useAction();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const setCredential = (patch: Partial<typeof form>) => {
    set(patch);
    setVerified('');
  };
  const toggle = (key: IntentKey, on: boolean) => set({ intents: on ? [...form.intents, key] : form.intents.filter((k) => k !== key) });

  const verify = () =>
    run(async () => {
      const res = await api<{ username: string | null }>('POST', '/bots/verify', { id: bot?.id, appId: form.appId, appSecret: form.appSecret });
      setVerified(res.username ? `凭证有效，机器人昵称：${res.username}` : '凭证有效');
      if (!form.name && res.username) set({ name: res.username });
    });
  const save = async () => {
    const ok = await run(
      async () => onSaved(bot ? await api('PUT', `/bots/${bot.id}`, form) : await api('POST', '/bots', form)),
      bot ? '配置已保存' : '机器人已添加',
    );
    if (ok) onClose();
  };

  return (
    <Dialog
      title={bot ? '编辑机器人' : '添加机器人'}
      onClose={onClose}
      footer={
        <>
          <Button className='mr-auto' disabled={busy} onClick={verify}>
            验证凭证
          </Button>
          <Button onClick={onClose}>取消</Button>
          <Button variant='primary' disabled={busy} onClick={save}>
            保存
          </Button>
        </>
      }
    >
      <Field
        label='AppID'
        hint={
          <>
            在{' '}
            <a href='https://q.qq.com/#/' target='_blank' rel='noreferrer' className='text-accent hover:underline'>
              QQ 开放平台
            </a>
            的机器人开发设置中查看。
          </>
        }
      >
        {(id) => (
          <input
            id={id}
            inputMode='numeric'
            autoComplete='off'
            className='field font-mono'
            value={form.appId}
            onChange={(e) => setCredential({ appId: e.target.value })}
          />
        )}
      </Field>
      <Field label='AppSecret' hint={verified ? <span className='text-ok'>{verified}</span> : '只保存在本机，保存后不再显示。'}>
        {(id) => (
          <input
            id={id}
            type='password'
            autoComplete='new-password'
            placeholder={bot ? '留空则保持不变' : ''}
            className='field font-mono'
            value={form.appSecret}
            onChange={(e) => setCredential({ appSecret: e.target.value })}
          />
        )}
      </Field>
      <Field label='名称' hint='只在本平台内显示。'>
        {(id) => <input id={id} autoComplete='off' className='field' value={form.name} onChange={(e) => set({ name: e.target.value })} />}
      </Field>
      <Field
        label='接入方式'
        hint={
          form.mode === 'websocket' ? (
            '平台主动连接官方网关，不需要公网地址。'
          ) : (
            <>
              在开放平台把回调地址设为 <code className='break-all'>https://你的域名/webhook/{form.appId || 'AppID'}</code>
              。需要公网 HTTPS，端口限 80、443、8080、8443。
            </>
          )
        }
      >
        {(id) => (
          <select id={id} className='field' value={form.mode} onChange={(e) => set({ mode: e.target.value as ConnectMode })}>
            <option value='websocket'>WebSocket</option>
            <option value='webhook'>Webhook</option>
          </select>
        )}
      </Field>
      {form.mode === 'websocket' && (
        <fieldset>
          <legend className='font-medium'>事件订阅</legend>
          <p className='mb-2 text-xs text-muted'>勾选没有权限的事件会导致连接被官方拒绝。</p>
          <div className='grid gap-x-4 sm:grid-cols-2'>
            {INTENTS.map((i) => (
              <label key={i.key} className='flex gap-2.5 py-1.5'>
                <input
                  type='checkbox'
                  className='mt-1 size-4 shrink-0 accent-accent'
                  checked={form.intents.includes(i.key)}
                  onChange={(e) => toggle(i.key, e.target.checked)}
                />
                <span>
                  {i.label}
                  <span className='block text-xs text-muted'>{i.note}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className='grid grid-cols-2 gap-3'>
        <Field label='日志级别'>
          {(id) => (
            <select id={id} className='field' value={form.logLevel} onChange={(e) => set({ logLevel: e.target.value as LogLevel })}>
              <option value='debug'>调试</option>
              <option value='info'>信息</option>
              <option value='warn'>警告</option>
              <option value='error'>错误</option>
            </select>
          )}
        </Field>
        <Field label='日志保留天数'>
          {(id) => (
            <input
              id={id}
              type='number'
              min={1}
              max={365}
              className='field'
              value={Number.isNaN(form.logRetentionDays) ? '' : form.logRetentionDays}
              onChange={(e) => set({ logRetentionDays: e.target.valueAsNumber })}
            />
          )}
        </Field>
      </div>
      <div className='flex items-center justify-between gap-4'>
        <span className='font-medium'>启用机器人</span>
        <Switch label='启用机器人' checked={form.enabled} onChange={(enabled) => set({ enabled })} />
      </div>
    </Dialog>
  );
}

function Listen() {
  const { data, error } = useApi<ListenView>('/listen');
  if (!data) return <p className={error ? 'text-bad' : 'text-muted'}>{error ?? '加载中…'}</p>;
  return <ListenForm initial={data} />;
}

function ListenForm({ initial }: { initial: ListenView }) {
  const [view, setView] = useState(initial);
  const known = ['127.0.0.1', '0.0.0.0', ...initial.addresses.map((a) => a.address)];
  const [choice, setChoice] = useState(known.includes(initial.host) ? initial.host : 'custom');
  const [custom, setCustom] = useState(initial.host);
  const [port, setPort] = useState(initial.port);
  const [busy, run] = useAction();
  const host = choice === 'custom' ? custom.trim() : choice;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => setView(await api('PUT', '/listen', { host, port })), '访问地址已更新');
  };
  return (
    <form onSubmit={submit} className='panel max-w-lg space-y-4 p-5'>
      <p className='text-muted'>设置管理平台自身监听的地址。保存后立即切换，机器人不会断开。</p>
      <Field label='监听 IP'>
        {(id) => (
          <select id={id} className='field' value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value='127.0.0.1'>仅本机（127.0.0.1）</option>
            <option value='0.0.0.0'>所有网卡（0.0.0.0）</option>
            {initial.addresses.map((a) => (
              <option key={a.name + a.address} value={a.address}>
                {a.address}（{a.name}）
              </option>
            ))}
            <option value='custom'>自定义</option>
          </select>
        )}
      </Field>
      {choice === 'custom' && (
        <Field label='自定义 IP'>
          {(id) => <input id={id} className='field font-mono' value={custom} onChange={(e) => setCustom(e.target.value)} />}
        </Field>
      )}
      <Field label='端口'>
        {(id) => (
          <input
            id={id}
            type='number'
            min={1}
            max={65535}
            required
            className='field'
            value={Number.isNaN(port) ? '' : port}
            onChange={(e) => setPort(e.target.valueAsNumber)}
          />
        )}
      </Field>
      {host !== '127.0.0.1' && (
        <p className='text-warn'>其他设备将能打开登录页。连接未加密，密码会明文传输，请只在可信网络中使用；对公网开放时请用反向代理启用 HTTPS。</p>
      )}
      {view.overridden && (
        <p className='text-warn'>本次启动用命令行参数或环境变量指定了地址，重启后仍以它为准。要使用这里的设置，请去掉这些参数。</p>
      )}
      <Button type='submit' variant='primary' disabled={busy}>
        保存
      </Button>
      <div className='border-t pt-4'>
        <p className='mb-1 font-medium'>当前可用地址</p>
        <ul>
          {view.urls.map((u) => (
            <li key={u}>
              <a href={u} className='font-mono break-all text-accent hover:underline'>
                {u}
              </a>
            </li>
          ))}
        </ul>
        <p className='mt-1 text-xs text-muted'>更换地址后，如果本页无法继续使用，请从上面的链接重新进入。</p>
      </div>
    </form>
  );
}

function Password() {
  const blank = { current: '', next: '', again: '' };
  const [form, setForm] = useState(blank);
  const [busy, run] = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(async () => {
      if (form.next !== form.again) throw new Error('两次输入的新密码不一致');
      await api('PUT', '/password', { current: form.current, next: form.next });
    }, '密码已修改，其他设备需要重新登录');
    if (ok) setForm(blank);
  };
  const input = (key: keyof typeof form, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <input
          id={id}
          type='password'
          required
          autoComplete={key === 'current' ? 'current-password' : 'new-password'}
          minLength={key === 'next' ? MIN_PASSWORD : undefined}
          className='field'
          value={form[key]}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        />
      )}
    </Field>
  );
  return (
    <form onSubmit={submit} className='panel max-w-md space-y-4 p-5'>
      {input('current', '当前密码')}
      {input('next', '新密码', `至少 ${MIN_PASSWORD} 个字符`)}
      {input('again', '确认新密码')}
      <Button type='submit' variant='primary' disabled={busy}>
        修改密码
      </Button>
      <p className='border-t pt-4 text-muted'>
        也可以在服务器的项目目录中执行 <code className='font-mono text-text'>pnpm password</code>，无需当前密码，立即生效。
      </p>
    </form>
  );
}

function Theme() {
  const [theme, setTheme] = useStored('azisai.theme', 'auto');
  const apply = (value: string) => {
    setTheme(value);
    const dark = value === 'dark' || (value === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  };
  return (
    <section className='panel max-w-md space-y-3 p-5'>
      <h2 className='font-medium'>主题</h2>
      <Tabs
        value={theme}
        onChange={apply}
        items={[
          ['auto', '跟随系统'],
          ['light', '浅色'],
          ['dark', '深色'],
        ]}
      />
      <p className='text-xs text-muted'>仅对当前浏览器生效。</p>
    </section>
  );
}
