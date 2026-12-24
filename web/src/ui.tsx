import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { BotState } from '../../server/types.ts';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

const VARIANTS = {
  primary: 'bg-accent text-accent-ink border-accent hover:opacity-90',
  default: 'bg-panel text-text border-line hover:bg-sunken',
  danger: 'bg-panel text-bad border-line hover:border-bad',
  ghost: 'border-transparent text-muted hover:bg-sunken hover:text-text',
};
export function Button({
  variant = 'default',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS }) {
  return (
    <button
      type='button'
      className={cx(
        'inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border px-3 font-medium transition-colors disabled:opacity-50',
        VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className='mb-1 block font-medium'>
        {label}
      </label>
      {children(id)}
      {hint && <p className='mt-1 text-xs text-muted'>{hint}</p>}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type='button'
      role='switch'
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx('relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-accent' : 'bg-muted/40')}
    >
      <span className={cx('absolute top-1 left-1 size-4 rounded-full bg-white transition-transform', checked && 'translate-x-4')} />
    </button>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, string][] }) {
  return (
    <div className='flex w-fit rounded-md bg-sunken p-0.5'>
      {items.map(([key, label]) => (
        <button
          key={key}
          type='button'
          aria-pressed={key === value}
          onClick={() => onChange(key)}
          className={cx('min-h-8 whitespace-nowrap rounded px-3', key === value ? 'bg-panel font-medium shadow-sm' : 'text-muted hover:text-text')}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Dialog({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className='panel m-auto w-[min(34rem,calc(100vw-2rem))] p-0 text-text shadow-xl'
    >
      <div className='flex max-h-[85dvh] flex-col'>
        <header className='flex items-center justify-between border-b py-2 pr-2 pl-5'>
          <h2 className='text-base font-semibold'>{title}</h2>
          <Button variant='ghost' aria-label='关闭' className='px-2' onClick={onClose}>
            <X size={18} />
          </Button>
        </header>
        <div className='space-y-4 overflow-y-auto px-5 py-4'>{children}</div>
        <footer className='flex justify-end gap-2 border-t px-5 py-3'>{footer}</footer>
      </div>
    </dialog>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className='panel px-6 py-12 text-center'>
      <p className='text-base font-medium'>{title}</p>
      {children && <div className='mx-auto mt-2 max-w-md space-y-4 text-muted'>{children}</div>}
    </div>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className='mb-5 flex min-h-9 flex-wrap items-center justify-between gap-3'>
      <h1 className='text-xl font-semibold'>{title}</h1>
      <title>{`${title} - Azisai Bot`}</title>
      {children && <div className='flex flex-wrap items-center gap-2'>{children}</div>}
    </header>
  );
}

const STATES: Record<BotState, [string, string]> = {
  online: ['在线', 'bg-ok'],
  connecting: ['连接中', 'bg-warn'],
  error: ['异常', 'bg-bad'],
  stopped: ['已停止', 'bg-muted'],
};
export function StateDot({ state, className }: { state: BotState; className?: string }) {
  return <span className={cx('inline-block size-2 shrink-0 rounded-full', STATES[state][1], className)} />;
}
export function StateLabel({ state }: { state: BotState }) {
  return (
    <span className='inline-flex items-center gap-1.5 whitespace-nowrap'>
      <StateDot state={state} />
      {STATES[state][0]}
    </span>
  );
}

export function Avatar({ name, url, size }: { name: string; url?: string; size: number }) {
  const [broken, setBroken] = useState('');
  if (url && broken !== url) {
    return (
      <img
        src={url}
        alt=''
        referrerPolicy='no-referrer'
        width={size}
        height={size}
        onError={() => setBroken(url)}
        className='shrink-0 rounded-full object-cover'
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className='grid shrink-0 place-items-center rounded-full bg-accent font-semibold text-accent-ink'
      style={{ width: size, height: size, fontSize: size * 0.42 }}
    >
      {[...name][0] ?? '?'}
    </span>
  );
}

// ---- 提示 ----

type Toast = { id: number; text: string; bad: boolean };
const ToastContext = createContext<(text: string, bad?: boolean) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const push = useCallback((text: string, bad = false) => {
    const id = Math.random();
    setList((l) => [...l.slice(-2), { id, text, bad }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), bad ? 6000 : 3000);
  }, []);
  useEffect(() => {
    // 用 popover 进入顶层，才能显示在对话框之上；每次重新打开以保持在最上面
    const el = ref.current;
    if (!el) return;
    if (el.matches(':popover-open')) el.hidePopover();
    if (list.length) el.showPopover();
  }, [list]);
  return (
    <ToastContext value={push}>
      {children}
      <div
        ref={ref}
        popover='manual'
        role='status'
        className='fixed inset-auto top-4 left-1/2 m-0 w-max max-w-[90vw] -translate-x-1/2 space-y-2 overflow-visible bg-transparent p-0'
      >
        {list.map((t) => (
          <div key={t.id} className={cx('panel px-4 py-2 shadow-lg', t.bad ? 'text-bad' : 'text-text')}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext>
  );
}
export const useToast = () => useContext(ToastContext);

/** 执行异步操作：期间置忙，失败时弹出提示 */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (fn: () => Promise<unknown>, done?: string) => {
      setBusy(true);
      try {
        await fn();
        if (done) toast(done);
        return true;
      } catch (err) {
        toast((err as Error).message, true);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return [busy, run] as const;
}

export function ConfirmDialog({
  title,
  children,
  action,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, run] = useAction();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant='danger' disabled={busy} onClick={async () => (await run(onConfirm)) && onClose()}>
            {action}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
