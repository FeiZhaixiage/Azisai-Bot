import { useCallback, useEffect, useRef, useState } from 'react';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 会话失效时通知应用回到登录页 */
export const session = new EventTarget();

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'X-Azisai': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new HttpError(0, '无法连接到平台服务');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) session.dispatchEvent(new Event('expired'));
    throw new HttpError(res.status, data?.message ?? `请求失败（${res.status}）`);
  }
  return data as T;
}

/** 读取数据，可选轮询；path 变化时丢弃旧结果 */
export function useApi<T>(path: string | null, interval = 0) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path: null });
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const seq = ++latest.current;
    try {
      const data = await api<T>('GET', path);
      if (seq === latest.current) setState({ path, data });
    } catch (err) {
      if (seq === latest.current) {
        setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: (err as Error).message }));
      }
    }
  }, [path]);

  useEffect(() => {
    void reload();
    const timer = interval ? setInterval(() => document.hidden || void reload(), interval) : undefined;
    return () => {
      clearInterval(timer);
      latest.current++;
    };
  }, [reload, interval]);

  const current = state.path === path;
  return { data: current ? state.data : undefined, error: current ? state.error : undefined, reload };
}

export function useStored(key: string, initial: string) {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? initial);
  const set = useCallback(
    (v: string) => {
      localStorage.setItem(key, v);
      setValue(v);
    },
    [key],
  );
  return [value, set] as const;
}

export const formatBytes = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.round(n / 2 ** 20)} MB`);

export function formatDuration(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  if (m) return `${m} 分钟`;
  return `${Math.floor(seconds)} 秒`;
}

export const formatTime = (time: number) => new Date(time).toLocaleTimeString('zh-CN', { hour12: false });
