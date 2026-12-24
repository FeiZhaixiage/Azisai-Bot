import { Cat, Info, LayoutDashboard, LogOut, Menu, Network, Settings, SquareTerminal } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router';
import { api, session } from './api.ts';
import { BotsProvider, useBots, WithBot } from './bots.tsx';
import { About } from './pages/About.tsx';
import { Login, Setup } from './pages/Auth.tsx';
import { Config } from './pages/Config.tsx';
import { Home } from './pages/Home.tsx';
import { Logs } from './pages/Logs.tsx';
import { NetworkPage } from './pages/Network.tsx';
import { Button, cx, StateDot, useAction } from './ui.tsx';

const Debug = lazy(() => import('./pages/Debug.tsx'));

const NAV = [
  { to: '/', label: '基础信息', icon: LayoutDashboard },
  { to: '/network', label: '网络配置', icon: Network },
  { to: '/logs', label: '猫猫日志', icon: Cat },
  { to: '/debug', label: '接口调试', icon: SquareTerminal },
  { to: '/config', label: '系统配置', icon: Settings },
  { to: '/about', label: '关于我们', icon: Info },
];

export function App() {
  const [state, setState] = useState<{ initialized: boolean; authenticated: boolean } | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setState(await api('GET', '/session'));
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const expired = () => setState((s) => s && { ...s, authenticated: false });
    session.addEventListener('expired', expired);
    return () => session.removeEventListener('expired', expired);
  }, [refresh]);

  if (error) {
    return (
      <div className='grid min-h-dvh place-content-center justify-items-center gap-3'>
        <p>{error}</p>
        <Button onClick={refresh}>重试</Button>
      </div>
    );
  }
  if (!state) return null;
  if (!state.initialized) return <Setup onDone={refresh} />;
  if (!state.authenticated) return <Login onDone={refresh} />;
  return (
    <BotsProvider>
      <Shell onLogout={refresh} />
    </BotsProvider>
  );
}

function BotSwitcher() {
  const { bots, current, select } = useBots();
  if (!bots?.length || !current) return null;
  return (
    <label className='relative block'>
      <span className='mb-1 block text-xs text-muted'>当前机器人</span>
      <StateDot state={current.state} className='pointer-events-none absolute bottom-3.5 left-3' />
      <select value={current.id} onChange={(e) => select(e.target.value)} className='field truncate pl-7 font-medium'>
        {bots.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, run] = useAction();
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);

  return (
    <div className='min-h-dvh md:pl-56'>
      <div className='sticky top-0 z-20 flex items-center gap-2 border-b bg-panel px-3 py-2 md:hidden'>
        <Button variant='ghost' className='px-2' aria-label='打开菜单' aria-expanded={open} onClick={() => setOpen(true)}>
          <Menu size={20} />
        </Button>
        <img src='/favicon.svg' alt='' width={22} height={22} />
        <span className='font-semibold'>Azisai Bot</span>
      </div>
      {open && <div className='fixed inset-0 z-30 bg-black/40 md:hidden' onClick={() => setOpen(false)} />}
      <aside
        className={cx(
          'fixed inset-y-0 left-0 z-40 w-56 flex-col gap-5 overflow-y-auto border-r bg-panel p-3 md:flex',
          open ? 'flex' : 'hidden',
        )}
      >
        <div className='flex items-center gap-2.5 px-2 pt-2'>
          <img src='/favicon.svg' alt='' width={26} height={26} />
          <span className='text-base font-semibold'>Azisai Bot</span>
        </div>
        <BotSwitcher />
        <nav className='flex flex-col gap-0.5'>
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                cx(
                  'flex min-h-10 items-center gap-3 rounded-md px-3',
                  isActive ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-sunken hover:text-text',
                )
              }
            >
              <Icon size={18} strokeWidth={1.8} />
              {label}
            </NavLink>
          ))}
        </nav>
        <Button
          variant='ghost'
          className='mt-auto justify-start gap-3'
          disabled={busy}
          onClick={async () => (await run(() => api('POST', '/logout'))) && onLogout()}
        >
          <LogOut size={18} strokeWidth={1.8} />
          退出登录
        </Button>
      </aside>
      <main className='mx-auto max-w-6xl p-4 md:p-8'>
        <Suspense fallback={<p className='text-muted'>加载中…</p>}>
          <Routes>
            <Route path='/' element={<Home />} />
            <Route path='/network' element={<WithBot>{(bot) => <NetworkPage bot={bot} />}</WithBot>} />
            <Route path='/logs' element={<WithBot>{(bot) => <Logs bot={bot} />}</WithBot>} />
            <Route path='/debug' element={<WithBot>{(bot) => <Debug bot={bot} />}</WithBot>} />
            <Route path='/config' element={<Config />} />
            <Route path='/about' element={<About />} />
            <Route path='*' element={<Navigate to='/' replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}
