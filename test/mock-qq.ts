// 模拟 QQ 官方平台：access_token、网关、OpenAPI。供测试和本地演示使用。
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

export async function startMock(secrets: Record<string, string>, port = 0) {
  const tokens = new Map<string, string>();
  const calls: { appId: string; method: string; url: string; body: string; contentType?: string }[] = [];
  const identifies: any[] = [];
  const resumes: any[] = [];
  const sockets = new Map<string, WebSocket>();
  const state = { tokenRequests: 0, rejectIntent: false, seq: 1 };

  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'x-tps-trace-id': 'trace-mock' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/app/getAppAccessToken') {
      state.tokenRequests++;
      const { appId, clientSecret } = JSON.parse(body);
      if (secrets[appId] !== clientSecret) return json(200, { code: 100016, message: 'invalid appid or secret' });
      const token = `tk-${appId}-${state.tokenRequests}`;
      tokens.set(token, appId);
      return json(200, { access_token: token, expires_in: '7200' });
    }
    const appId = tokens.get(req.headers.authorization?.replace('QQBot ', '') ?? '');
    if (!appId) return json(401, { err_code: 40011027, message: 'AccessToken无效或过期' });
    calls.push({ appId, method: req.method!, url: req.url!, body, contentType: req.headers['content-type'] });
    if (req.url === '/gateway/bot') {
      return json(200, {
        url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`,
        shards: 1,
        session_start_limit: { total: 1000, remaining: 1000, reset_after: 1, max_concurrency: 1 },
      });
    }
    if (req.url === '/users/@me') return json(200, { id: `id-${appId}`, username: `测试机器人${appId}`, bot: true });
    if (req.url!.endsWith('/messages')) return json(200, { id: 'ROBOT1.0_reply', timestamp: '2026-12-24T00:00:00+08:00' });
    if (req.method === 'DELETE') return void res.writeHead(204).end();
    json(404, { err_code: 40011028, message: '请求的资源不存在' });
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 200 } }));
    ws.on('message', (raw) => {
      const p = JSON.parse(String(raw));
      if (p.op === 1) ws.send(JSON.stringify({ op: 11 }));
      if (p.op === 2) {
        identifies.push(p.d);
        if (state.rejectIntent) return ws.close(4014);
        const appId = tokens.get(p.d.token.replace('QQBot ', ''))!;
        sockets.set(appId, ws);
        ws.send(JSON.stringify({ op: 0, s: state.seq++, t: 'READY', d: { session_id: `sess-${appId}`, user: { id: '1' } } }));
      }
      if (p.op === 6) {
        resumes.push(p.d);
        sockets.set(p.d.session_id.replace('sess-', ''), ws);
        ws.send(JSON.stringify({ op: 0, s: state.seq++, t: 'RESUMED', d: '' }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));

  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    identifies,
    resumes,
    state,
    sockets,
    expireTokens: () => tokens.clear(),
    emit(appId: string, t: string, d: unknown) {
      sockets.get(appId)!.send(JSON.stringify({ op: 0, id: `ev-${state.seq}`, s: state.seq++, t, d }));
    },
    close() {
      for (const c of wss.clients) c.terminate();
      server.close();
      server.closeAllConnections();
    },
  };
}
