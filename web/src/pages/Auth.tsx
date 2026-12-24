import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from '../api.ts';
import { Button, Field } from '../ui.tsx';

export const MIN_PASSWORD = 8;

function Frame({ title, intro, children, onSubmit }: { title: string; intro: string; children: ReactNode; onSubmit: (e: FormEvent) => void }) {
  return (
    <main className='grid min-h-dvh place-items-center p-4'>
      <title>{`${title} - Azisai Bot`}</title>
      <form onSubmit={onSubmit} className='panel w-full max-w-sm space-y-5 p-7'>
        <div>
          <div className='mb-6 flex items-center gap-2.5'>
            <img src='/favicon.svg' alt='' width={30} height={30} />
            <span className='text-base font-semibold'>Azisai Bot</span>
          </div>
          <h1 className='text-xl font-semibold'>{title}</h1>
          <p className='mt-1 text-muted'>{intro}</p>
        </div>
        {children}
      </form>
    </main>
  );
}

function useSubmit(fn: () => Promise<unknown>, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await fn();
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

const ErrorText = ({ children }: { children: string }) =>
  children ? (
    <p role='alert' className='text-bad'>
      {children}
    </p>
  ) : null;

export function Setup({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const { busy, error, submit } = useSubmit(async () => {
    if (password !== again) throw new Error('两次输入的密码不一致');
    await api('POST', '/setup', { password });
  }, onDone);
  return (
    <Frame title='设置登录密码' intro='首次使用，请先设置管理平台的登录密码。' onSubmit={submit}>
      <Field label='登录密码' hint={`至少 ${MIN_PASSWORD} 个字符`}>
        {(id) => (
          <input
            id={id}
            type='password'
            autoComplete='new-password'
            autoFocus
            required
            minLength={MIN_PASSWORD}
            className='field'
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
      </Field>
      <Field label='确认密码'>
        {(id) => (
          <input
            id={id}
            type='password'
            autoComplete='new-password'
            required
            className='field'
            value={again}
            onChange={(e) => setAgain(e.target.value)}
          />
        )}
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type='submit' variant='primary' className='w-full' disabled={busy}>
        完成设置
      </Button>
    </Frame>
  );
}

export function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const { busy, error, submit } = useSubmit(() => api('POST', '/login', { password }), onDone);
  return (
    <Frame title='登录' intro='输入管理平台的登录密码。' onSubmit={submit}>
      <Field
        label='登录密码'
        hint={
          <>
            忘记密码时，可在服务器上执行 <code className='font-mono'>pnpm password</code> 重设。
          </>
        }
      >
        {(id) => (
          <input
            id={id}
            type='password'
            autoComplete='current-password'
            autoFocus
            required
            className='field'
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type='submit' variant='primary' className='w-full' disabled={busy}>
        登录
      </Button>
    </Frame>
  );
}
