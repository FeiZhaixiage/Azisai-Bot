import { Play, RotateCw, Square } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { AdapterType, BotView, SystemInfo } from '../../../server/types.ts';
import { api, formatBytes, formatDuration, formatTime, useApi } from '../api.ts';
import { NoBots, useBots } from '../bots.tsx';
import { Avatar, Button, cx, PageHeader, StateLabel, useAction } from '../ui.tsx';
import { ADAPTER_LABEL } from './Network.tsx';

export function Home() {
  const { bots, error, current, select } = useBots();
  return (
    <>
      <PageHeader title='基础信息' />
      <div className='space-y-6'>
        {!bots && <p className={error ? 'text-bad' : 'text-muted'}>{error ?? '加载中…'}</p>}
        {bots && !current && <NoBots />}
        {bots && bots.length > 1 && (
          <section aria-label='切换机器人' className='grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3'>
            {bots.map((b) => (
              <button
                key={b.id}
                type='button'
                aria-pressed={b.id === current?.id}
                onClick={() => select(b.id)}
                className={cx(
                  'flex items-center gap-3 rounded-lg border p-3 text-left transition-colors',
                  b.id === current?.id ? 'border-accent bg-accent-soft' : 'bg-panel hover:border-accent',
                )}
              >
                <Avatar name={b.name} url={b.profile?.avatar} size={36} />
                <span className='min-w-0'>
                  <span className='block truncate font-medium'>{b.name}</span>
                  <span className='text-xs text-muted'>
                    <StateLabel state={b.state} />
                  </span>
                </span>
              </button>
            ))}
          </section>
        )}
        {current && <BotPanel key={current.id} bot={current} />}
        <SystemPanel />
      </div>
    </>
  );
}

function BotPanel({ bot }: { bot: BotView }) {
  const { reload } = useBots();
  const [busy, run] = useAction();
  const act = (action: string, done: string) =>
    run(async () => {
      await api('POST', `/bots/${bot.id}/${action}`);
      await reload();
    }, done);
  const { stats } = bot;
  const types = Object.keys(ADAPTER_LABEL) as AdapterType[];

  return (
    <section className='panel'>
      <div className='flex flex-wrap items-center gap-4 p-5'>
        <Avatar name={bot.name} url={bot.profile?.avatar} size={56} />
        <div className='min-w-0 flex-1 basis-48'>
          <h2 className='truncate text-lg font-semibold'>{bot.name}</h2>
          <p className='flex flex-wrap gap-x-4 text-muted'>
            <span>AppID {bot.appId}</span>
            {bot.profile && <span>平台昵称 {bot.profile.username}</span>}
          </p>
        </div>
        <div className='flex gap-2'>
          {bot.enabled ? (
            <>
              <Button disabled={busy} onClick={() => act('start', '正在重新连接')}>
                <RotateCw size={16} />
                重新连接
              </Button>
              <Button disabled={busy} onClick={() => act('stop', '机器人已停止')}>
                <Square size={16} />
                停止
              </Button>
            </>
          ) : (
            <Button variant='primary' disabled={busy} onClick={() => act('start', '正在启动')}>
              <Play size={16} />
              启动
            </Button>
          )}
        </div>
      </div>

      {bot.state === 'error' && (
        <p role='alert' className='border-t px-5 py-3 text-bad'>
          {bot.stateMessage}
        </p>
      )}

      <dl className='grid grid-cols-2 gap-x-6 gap-y-5 border-t p-5 sm:grid-cols-4'>
        <Stat label='状态'>
          <StateLabel state={bot.state} />
        </Stat>
        <Stat label='在线时长'>{bot.onlineSince ? formatDuration((Date.now() - bot.onlineSince) / 1000) : '—'}</Stat>
        <Stat label='接入方式'>{bot.mode === 'websocket' ? 'WebSocket' : 'Webhook'}</Stat>
        <Stat label='最近事件'>{stats.lastEventAt ? formatTime(stats.lastEventAt) : '—'}</Stat>
        <Stat label='收到事件'>{stats.events}</Stat>
        <Stat label='收到消息'>{stats.messages}</Stat>
        <Stat label='接口调用'>{stats.apiCalls}</Stat>
        <Stat label='调用失败'>{stats.apiErrors}</Stat>
      </dl>
      <p className='-mt-2 px-5 pb-4 text-xs text-muted'>计数从平台本次启动开始累计。</p>

      <div className='flex flex-wrap items-center gap-x-6 gap-y-2 border-t px-5 py-4'>
        {bot.network.length === 0 ? (
          <span className='text-muted'>尚未配置网络，业务程序还收不到事件。</span>
        ) : (
          types.map((t) => {
            const all = bot.network.filter((n) => n.type === t);
            if (!all.length) return null;
            return (
              <span key={t}>
                <span className='text-muted'>{ADAPTER_LABEL[t]}</span> {all.filter((n) => n.state === 'running').length}/{all.length} 运行中
              </span>
            );
          })
        )}
        <Link to='/network' className='ml-auto text-accent hover:underline'>
          管理网络配置
        </Link>
      </div>
    </section>
  );
}

const Stat = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt className='text-xs text-muted'>{label}</dt>
    <dd className='mt-0.5 text-base font-medium tabular-nums'>{children}</dd>
  </div>
);

function Meter({ label, value, text }: { label: string; value: number; text: string }) {
  return (
    <div>
      <div className='mb-1.5 flex justify-between'>
        <span>{label}</span>
        <span className='text-muted tabular-nums'>{text}</span>
      </div>
      <div className='h-1.5 overflow-hidden rounded-full bg-sunken'>
        <div className='h-full rounded-full bg-accent transition-[width]' style={{ width: `${Math.min(100, value * 100)}%` }} />
      </div>
    </div>
  );
}

function SystemPanel() {
  const { data: s } = useApi<SystemInfo>('/system', 3000);
  if (!s) return null;
  return (
    <section className='panel p-5'>
      <h2 className='mb-4 text-base font-semibold'>运行环境</h2>
      <div className='grid gap-x-10 gap-y-5 md:grid-cols-2'>
        <div className='space-y-4'>
          <Meter label='CPU' value={s.cpuUsage} text={`${(s.cpuUsage * 100).toFixed(0)}%`} />
          <Meter label={s.platform.startsWith('darwin') ? '内存（含系统缓存）' : '内存'} value={s.memUsed / s.memTotal} text={`${formatBytes(s.memUsed)} / ${formatBytes(s.memTotal)}`} />
        </div>
        <dl className='grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5'>
          {[
            ['平台版本', `v${s.version}`],
            ['Node.js', s.node],
            ['系统', `${s.platform} ${s.arch}`],
            ['处理器', `${s.cpuModel}，${s.cpuCores} 核`],
            ['平台占用内存', formatBytes(s.processMem)],
            ['已运行', formatDuration(s.uptime)],
          ].map(([k, v]) => (
            <div key={k} className='contents'>
              <dt className='text-muted'>{k}</dt>
              <dd className='min-w-0 break-words'>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
