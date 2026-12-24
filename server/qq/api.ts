import type { ApiRequest, ApiResult } from '../types.ts';

/** 官方统一请求地址；仅测试或自建代理时通过环境变量覆盖 */
export const API_BASE = (process.env.AZISAI_API_BASE || 'https://api.bot.qq.com').replace(/\/+$/, '');
const TIMEOUT = 20_000;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const TOKEN_INVALID = 40011027;

export class ApiError extends Error {}
/** 凭证本身有误，重试没有意义 */
export class CredentialError extends ApiError {}

export interface RawRequest extends ApiRequest {
  /** 原样转发的请求体（如 multipart/form-data），优先于 body */
  raw?: { contentType: string; data: Buffer };
}

const CREDENTIAL_HINT: Record<number, string> = {
  100007: 'AppID 无效，或机器人已被封禁或删除',
  100016: 'AppID 或 AppSecret 不正确',
  10004: 'AppID 对应的机器人不存在',
};

export function netError(err: unknown): string {
  const e = err as Error & { cause?: { code?: string; message?: string } };
  if (e.name === 'TimeoutError') return '请求超时';
  return e.cause?.code || e.cause?.message || e.message;
}

export class OpenApi {
  readonly appId: string;
  readonly #secret: string;
  #token = '';
  #expiresAt = 0;
  #pending: Promise<string> | null = null;

  constructor(appId: string, secret: string) {
    this.appId = appId;
    this.#secret = secret;
  }

  invalidate() {
    this.#expiresAt = 0;
  }

  /** 取得 access_token；并发调用共用同一次刷新 */
  token(): Promise<string> {
    // 官方在过期前 60 秒内才会签发新凭证，提前 50 秒刷新可稳定拿到新值
    if (this.#token && Date.now() < this.#expiresAt - 50_000) return Promise.resolve(this.#token);
    this.#pending ??= this.#refresh().finally(() => (this.#pending = null));
    return this.#pending;
  }

  async #refresh() {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/app/getAppAccessToken`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: this.appId, clientSecret: this.#secret }),
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch (err) {
      throw new ApiError(`获取 access_token 失败：${netError(err)}`);
    }
    // 该接口业务失败时 HTTP 状态仍为 200，需要看响应体
    const data = (await res.json().catch(() => null)) as any;
    if (!data?.access_token) {
      const hint = CREDENTIAL_HINT[data?.code];
      if (hint) throw new CredentialError(`${hint}（${data.code}）`);
      throw new ApiError(`获取 access_token 失败：${data?.message ?? `HTTP ${res.status}`}${data?.code ? `（${data.code}）` : ''}`);
    }
    this.#token = data.access_token;
    this.#expiresAt = Date.now() + Number(data.expires_in) * 1000;
    return this.#token;
  }

  async call(req: RawRequest): Promise<ApiResult> {
    const method = req.method.toUpperCase();
    if (!METHODS.has(method)) throw new ApiError(`不支持的请求方法：${method}`);
    if (!req.path.startsWith('/')) throw new ApiError('接口路径必须以 / 开头');
    const url = new URL(API_BASE + req.path);
    // access_token 会随请求发出，必须确保目标仍是官方地址
    if (url.origin !== new URL(API_BASE).origin) throw new ApiError('接口路径不合法');
    for (const [k, v] of Object.entries(req.query ?? {})) url.searchParams.append(k, v);

    const started = performance.now();
    const send = async () => {
      const headers: Record<string, string> = { Authorization: `QQBot ${await this.token()}` };
      let body: string | Uint8Array<ArrayBuffer> | undefined;
      if (method !== 'GET') {
        if (req.raw?.data.length) {
          headers['Content-Type'] = req.raw.contentType;
          body = new Uint8Array(req.raw.data);
        } else if (req.body !== undefined && req.body !== null) {
          headers['Content-Type'] = 'application/json; charset=utf-8';
          body = JSON.stringify(req.body);
        }
      }
      let res: Response;
      let text: string;
      try {
        res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(TIMEOUT) });
        text = await res.text();
      } catch (err) {
        throw new ApiError(`请求官方接口失败：${netError(err)}`);
      }
      let data: any = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      return { res, data };
    };

    let { res, data } = await send();
    if (data?.err_code === TOKEN_INVALID) {
      this.invalidate();
      ({ res, data } = await send());
    }
    return {
      ok: res.ok && !data?.err_code,
      status: res.status,
      data,
      traceId: res.headers.get('x-tps-trace-id') ?? data?.trace_id ?? null,
      ms: Math.round(performance.now() - started),
    };
  }
}
