import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { DATA_DIR, readJson, writeJson } from './store.ts';
import type { ListenConfig, ListenView } from './types.ts';

const FILE = join(DATA_DIR, 'server.json');
export const DEFAULT_LISTEN: ListenConfig = { host: '127.0.0.1', port: 6199 };
export const savedListen = () => readJson<ListenConfig>(FILE);

const isAny = (host: string) => host === '0.0.0.0' || host === '::';
const toUrl = (host: string, port: number) => `http://${isIPv6(host) ? `[${host}]` : host}:${port}`;

function localAddresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => ({ name, address: a.address })),
  );
}

function explain(err: NodeJS.ErrnoException, { host, port }: ListenConfig) {
  switch (err.code) {
    case 'EADDRINUSE':
      return new Error(`端口 ${port} 已被占用`);
    case 'EADDRNOTAVAIL':
    case 'ENOTFOUND':
      return new Error(`本机没有地址 ${host}`);
    case 'EACCES':
      return new Error(`没有权限监听端口 ${port}`);
    default:
      return err;
  }
}

/** 管理平台自身的监听地址，可在运行中切换 */
export class Listener {
  current: ListenConfig = DEFAULT_LISTEN;
  /** 命令行参数或环境变量指定了地址，重启后会盖过已保存的设置 */
  overridden = false;
  #handler: RequestListener | null = null;
  #server: Server | null = null;
  #lock: Promise<unknown> = Promise.resolve();

  async open(handler: RequestListener, config: ListenConfig) {
    this.#handler = handler;
    await this.#listen(config);
  }

  async #listen(config: ListenConfig) {
    const server = createServer(this.#handler!);
    await new Promise<void>((resolve, reject) => {
      server.once('error', (err) => reject(explain(err, config)));
      server.listen(config.port, config.host, resolve);
    });
    this.#server = server;
    this.current = { host: config.host, port: (server.address() as AddressInfo).port };
  }

  /** 切换并保存；失败时恢复原来的监听 */
  change(next: ListenConfig): Promise<void> {
    const run = this.#lock.then(async () => {
      const previous = this.current;
      if (next.host !== previous.host || next.port !== previous.port) {
        const old = this.#server!;
        // 立即停止接受新连接，但保留现有连接，让本次请求能收到响应
        old.close();
        try {
          await this.#listen(next);
        } catch (err) {
          await this.#listen(previous);
          throw err;
        } finally {
          setTimeout(() => old.closeAllConnections(), 1000).unref();
        }
      }
      writeJson(FILE, next);
    });
    this.#lock = run.catch(() => {});
    return run;
  }

  view(): ListenView {
    const { host, port } = this.current;
    const addresses = localAddresses();
    const hosts = isAny(host) ? ['127.0.0.1', ...addresses.map((a) => a.address)] : [host];
    return { host, port, overridden: this.overridden, addresses, urls: hosts.map((h) => toUrl(h, port)) };
  }

  close(done: () => void) {
    if (!this.#server) return done();
    this.#server.close(done);
    this.#server.closeAllConnections();
  }
}
