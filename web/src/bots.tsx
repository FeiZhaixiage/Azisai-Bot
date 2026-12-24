import { createContext, useContext, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { BotView } from '../../server/types.ts';
import { useApi, useStored } from './api.ts';
import { Empty } from './ui.tsx';

interface BotsState {
  bots: BotView[] | undefined;
  error: string | undefined;
  current: BotView | undefined;
  select: (id: string) => void;
  reload: () => Promise<void>;
}
const BotsContext = createContext<BotsState>(null!);
export const useBots = () => useContext(BotsContext);

export function BotsProvider({ children }: { children: ReactNode }) {
  const { data: bots, error, reload } = useApi<BotView[]>('/bots', 3000);
  const [selected, select] = useStored('azisai.bot', '');
  const current = bots?.find((b) => b.id === selected) ?? bots?.[0];
  return <BotsContext value={{ bots, error, current, select, reload }}>{children}</BotsContext>;
}

/** 需要选中机器人的页面；切换机器人时整体重新挂载，互不串数据 */
export function WithBot({ children }: { children: (bot: BotView) => ReactNode }) {
  const { bots, error, current } = useBots();
  if (!bots) return <p className={error ? 'text-bad' : 'text-muted'}>{error ?? '加载中…'}</p>;
  if (!current) return <NoBots />;
  return <div key={current.id}>{children(current)}</div>;
}

export function NoBots() {
  return (
    <Empty title='还没有机器人'>
      <p>在 QQ 开放平台创建机器人后，用 AppID 和 AppSecret 接入。</p>
      <Link
        to='/config?new'
        className='inline-flex min-h-9 items-center rounded-md bg-accent px-4 font-medium text-accent-ink hover:opacity-90'
      >
        添加机器人
      </Link>
    </Empty>
  );
}
