#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { isInitialized, setPassword } from './auth.ts';
import { DATA_DIR, VERSION } from './store.ts';

const HELP = `Azisai Bot v${VERSION} — QQ 官方机器人管理与接入平台

用法:
  pnpm start [--host 地址] [--port 端口]      启动平台
  pnpm password                                 设置或修改登录密码
  echo "新密码" | pnpm password                 从标准输入读取新密码

环境变量:
  AZISAI_HOST / AZISAI_PORT   监听地址与端口，优先于网页中的设置
  AZISAI_DATA_DIR             数据目录，当前为 ${DATA_DIR}`;

async function start(host: string | undefined, port: number | undefined) {
  const { BotManager } = await import('./bot.ts');
  const { createApp } = await import('./app.ts');
  const { DEFAULT_LISTEN, Listener, savedListen } = await import('./listen.ts');
  const manager = new BotManager();
  manager.load();
  const listener = new Listener();
  listener.overridden = host !== undefined || port !== undefined;
  const saved = savedListen() ?? DEFAULT_LISTEN;
  const app = createApp(manager, listener);
  try {
    await listener.open(app, { host: host ?? saved.host, port: port ?? saved.port });
  } catch (err) {
    // 已保存的地址可能因换网络而失效，退回本机地址，避免平台无法启动
    if (listener.overridden || saved.host === DEFAULT_LISTEN.host) throw err;
    console.error(`${(err as Error).message}，暂时改为仅本机访问`);
    await listener.open(app, { host: DEFAULT_LISTEN.host, port: saved.port });
  }
  console.log(`Azisai Bot v${VERSION} 已启动: ${listener.view().urls.join('  ')}`);
  if (!isInitialized()) console.log('首次使用，请在浏览器中打开上面的地址设置登录密码。');
  await manager.startAll();

  let closing = false;
  const shutdown = async () => {
    if (closing) process.exit(1);
    closing = true;
    await manager.stopAll();
    listener.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

/** 隐藏输入内容的提问 */
function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const muted = new Writable({ write: (_c, _e, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  return new Promise((resolve, reject) => {
    rl.on('SIGINT', () => {
      rl.close();
      console.log();
      reject(new Error('已取消'));
    });
    rl.question('', (answer) => {
      rl.close();
      console.log();
      resolve(answer);
    });
  });
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk;
  return text.split(/\r?\n/)[0] ?? '';
}

async function password() {
  const existed = isInitialized();
  let next: string;
  if (process.stdin.isTTY) {
    next = await askHidden('新密码（至少 8 个字符）: ');
    if ((await askHidden('再次输入: ')) !== next) throw new Error('两次输入的密码不一致');
  } else {
    next = await readStdin();
  }
  await setPassword(next);
  console.log(existed ? '密码已修改，所有已登录的会话均已失效。' : '密码已设置。');
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { host: { type: 'string' }, port: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const command = values.help ? 'help' : (positionals[0] ?? 'help');
  if (command === 'start') {
    const rawPort = values.port ?? (process.env.AZISAI_PORT || undefined);
    const port = rawPort === undefined ? undefined : Number(rawPort);
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('端口范围为 1-65535');
    await start(values.host ?? (process.env.AZISAI_HOST || undefined), port);
  } else if (command === 'password') {
    await password();
  } else {
    console.log(HELP);
    if (command !== 'help') process.exitCode = 1;
  }
} catch (err) {
  console.error(`错误: ${(err as Error).message}`);
  process.exit(1);
}
