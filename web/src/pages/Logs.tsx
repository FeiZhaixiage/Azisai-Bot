import { ArrowDown, Download, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotView, LogEntry, LogLevel, LogSource } from '../../../server/types.ts';
import { api, formatTime, useApi } from '../api.ts';
import { Button, ConfirmDialog, cx, PageHeader, Tabs } from '../ui.tsx';

const LEVELS: [LogLevel, string, string][] = [
  ['debug', '调试', 'text-muted'],
  ['info', '信息', 'text-accent'],
  ['warn', '警告', 'text-warn'],
  ['error', '错误', 'text-bad'],
];
const SOURCES: Record<LogSource, string> = { system: '系统', gateway: '网关', event: '事件', api: '接口', network: '网络' };
const MAX = 1000;

export function Logs({ bot }: { bot: BotView }) {
  const [tab, setTab] = useState<'live' | 'history'>('live');
  const [level, setLevel] = useState<LogLevel>('debug');
  const [source, setSource] = useState<LogSource | ''>('');
  const [keyword, setKeyword] = useState('');
  const [live, setLive] = useState<LogEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [day, setDay] = useState('');
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    const es = new EventSource(`/api/bots/${bot.id}/logs/stream`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('recent', (e) => setLive(JSON.parse(e.data)));
    es.onmessage = (e) => setLive((l) => [...l.slice(-MAX + 1), JSON.parse(e.data)]);
    return () => es.close();
  }, [bot.id]);

  const { data: days, reload: reloadDays } = useApi<string[]>(tab === 'history' ? `/bots/${bot.id}/logs/days` : null);
  const chosen = day || days?.[0];
  const { data: history, reload } = useApi<LogEntry[]>(tab === 'history' && chosen ? `/bots/${bot.id}/logs/day/${chosen}` : null);

  const source_ = tab === 'live' ? live : history;
  const entries = useMemo(() => {
    const rank = LEVELS.findIndex(([l]) => l === level);
    const word = keyword.trim().toLowerCase();
    return (source_ ?? []).filter(
      (e) =>
        LEVELS.findIndex(([l]) => l === e.level) >= rank &&
        (!source || e.source === source) &&
        (!word || `${e.message} ${e.data === undefined ? '' : JSON.stringify(e.data)}`.toLowerCase().includes(word)),
    );
  }, [source_, level, source, keyword]);

  const download = () => {
    const text = entries.map((e) => JSON.stringify({ ...e, time: new Date(e.time).toISOString() })).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' }));
    a.download = `${bot.name}-${tab === 'live' ? '实时' : chosen}.jsonl`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <PageHeader title='猫猫日志'>
        <Button disabled={!entries.length} onClick={download}>
          <Download size={16} />
          导出
        </Button>
        <Button variant='danger' onClick={() => setClearing(true)}>
          <Trash2 size={16} />
          清空
        </Button>
      </PageHeader>

      <div className='mb-3 flex flex-wrap items-center gap-2'>
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            ['live', '实时'],
            ['history', '历史'],
          ]}
        />
        {tab === 'history' && (
          <select aria-label='日期' className='field w-auto' value={chosen ?? ''} onChange={(e) => setDay(e.target.value)}>
            {!days?.length && <option value=''>暂无记录</option>}
            {days?.map((d) => <option key={d}>{d}</option>)}
          </select>
        )}
        <select aria-label='最低级别' className='field w-auto' value={level} onChange={(e) => setLevel(e.target.value as LogLevel)}>
          <option value='debug'>全部级别</option>
          <option value='info'>信息及以上</option>
          <option value='warn'>警告及以上</option>
          <option value='error'>仅错误</option>
        </select>
        <select aria-label='来源' className='field w-auto' value={source} onChange={(e) => setSource(e.target.value as LogSource | '')}>
          <option value=''>全部来源</option>
          {Object.entries(SOURCES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input
          type='search'
          aria-label='搜索日志'
          placeholder='搜索内容'
          className='field min-w-40 flex-1'
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>

      <LogView key={tab + chosen} entries={entries} empty={source_?.length ? '没有符合条件的日志' : '还没有日志'} />
      <p className='mt-2 text-xs text-muted'>
        {tab === 'live' ? (connected ? '实时更新中' : '连接已断开，正在重试') : '最多显示当天最后 2000 条'}，共 {entries.length} 条
      </p>

      {clearing && (
        <ConfirmDialog
          title='清空日志'
          action='清空'
          onClose={() => setClearing(false)}
          onConfirm={async () => {
            await api('DELETE', `/bots/${bot.id}/logs`);
            setLive([]);
            setDay('');
            await Promise.all([reloadDays(), reload()]);
          }}
        >
          <p>将永久删除「{bot.name}」的全部日志，包括历史记录。其他机器人不受影响。</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function LogView({ entries, empty }: { entries: LogEntry[]; empty: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  useLayoutEffect(() => {
    if (stick && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [entries, stick]);

  return (
    <div className='relative'>
      <div
        ref={box}
        tabIndex={0}
        role='log'
        aria-label='日志内容'
        onScroll={(e) => {
          const el = e.currentTarget;
          setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
        }}
        className='panel h-[calc(100dvh-17rem)] min-h-72 overflow-y-auto py-2 font-mono text-[13px]'
      >
        {!entries.length && <p className='px-4 py-10 text-center font-sans text-muted'>{empty}</p>}
        {entries.map((e) => (
          <Line key={e.id} entry={e} />
        ))}
      </div>
      {!stick && (
        <Button className='absolute right-5 bottom-4 shadow-md' onClick={() => setStick(true)}>
          <ArrowDown size={16} />
          回到最新
        </Button>
      )}
    </div>
  );
}

function Line({ entry: e }: { entry: LogEntry }) {
  const [, label, color] = LEVELS.find(([l]) => l === e.level)!;
  const row = (
    <>
      <span className='text-muted'>{formatTime(e.time)}</span>
      <span className={color}>{label}</span>
      <span className='text-muted'>{SOURCES[e.source]}</span>
      <span className={cx('basis-full break-all sm:min-w-0 sm:flex-1 sm:basis-0', e.level === 'error' && 'text-bad')}>{e.message}</span>
    </>
  );
  const cls = 'flex flex-wrap gap-x-3 px-4 py-1';
  if (e.data === undefined) return <div className={cls}>{row}</div>;
  return (
    <details className='open:bg-sunken'>
      <summary className={cx(cls, 'hover:bg-sunken')}>{row}</summary>
      <pre className='overflow-x-auto px-4 pt-1 pb-3 text-xs text-muted'>{JSON.stringify(e.data, null, 2)}</pre>
    </details>
  );
}
