// 从 QQ 机器人官方文档生成「接口调试」使用的接口目录。
// 用法: pnpm catalog   （官方文档更新后重新执行即可）
import { writeFile, mkdir } from 'node:fs/promises';

const WIKI = 'https://bot.q.qq.com/wiki';
const OUT = new URL('../web/src/data/api-catalog.json', import.meta.url);

const get = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
};

const decode = (s) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
const text = (s) => decode(s).replace(/\s+/g, ' ').trim();

const CATEGORIES = [
  [/\/v2_users.*(messages|files|upload)/, '单聊消息'],
  [/\/v2_groups.*(messages|files|upload)/, '群聊消息'],
  [/\/v2_groups/, '群聊管理'],
  [/\/(v2_menu|v2_panels)/, '菜单与面板'],
  [/\/(users_me\.|v2_users|v2_generate|gateway|interactions)/, '机器人与用户'],
  [/channel\/message/, '频道消息'],
  [/channel\/content/, '频道内容'],
  [/channel\/(role-group|role|speak|api_permissions)/, '频道成员与权限'],
  [/./, '频道管理'],
];
const ORDER = ['机器人与用户', '单聊消息', '群聊消息', '群聊管理', '菜单与面板', '频道消息', '频道管理', '频道成员与权限', '频道内容'];

/** 过长的说明截到完整的句子为止 */
function brief(s) {
  if (s.length <= 160) return s;
  const end = Math.max(...['。', '；', '. '].map((c) => s.lastIndexOf(c, 159)));
  return end > 20 ? s.slice(0, end).trim() + '。' : `${s.slice(0, 159)}…`;
}

function parseTable(html) {
  const head = [...(html.match(/<thead>.*?<\/thead>/s)?.[0] ?? '').matchAll(/<th[^>]*>(.*?)<\/th>/gs)].map((m) => text(m[1]));
  const body = html.match(/<tbody>.*?<\/tbody>/s)?.[0] ?? '';
  return [...body.matchAll(/<tr>(.*?)<\/tr>/gs)].map((row) => {
    const cells = [...row[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((m) => text(m[1]));
    return Object.fromEntries(head.map((h, i) => [h, cells[i] ?? '']));
  });
}

const toField = (row) => {
  const name = row['名称'] ?? row['字段名'] ?? row['字段'] ?? row['属性'];
  if (!name) return null;
  const desc = row['描述'] ?? row['说明'] ?? '';
  const flag = row['必填'];
  return { name, type: row['类型'] ?? '', required: flag ? flag.startsWith('是') : /^必填/.test(desc), desc };
};

/** 从一段 HTML 里取第一个能解析的 JSON 请求示例。 */
function exampleBody(html) {
  for (const m of html.matchAll(/<pre[^>]*>(.*?)<\/pre>/gs)) {
    const code = decode(m[1]);
    const start = code.indexOf('{\n');
    if (start < 0) continue;
    const end = code.lastIndexOf('}');
    try {
      return JSON.stringify(JSON.parse(code.slice(start, end + 1)), null, 2);
    } catch {
      /* 文档中的示例偶有注释或语法错误，跳过 */
    }
  }
  return '';
}

/** 按标题切分为 [{ level, title, html }] */
function sections(html) {
  const marks = [...html.matchAll(/<h([1-4]) id=[^>]*>(.*?)<\/h\1>/gs)];
  return marks.map((m, i) => ({
    level: Number(m[1]),
    title: text(m[2]).replace(/^#\s*/, ''),
    html: html.slice(m.index + m[0].length, marks[i + 1]?.index ?? html.length),
  }));
}

function parsePage(page, html) {
  const main = html.match(/<div class="theme-default-content.*?<\/main>/s)?.[0] ?? '';
  const secs = sections(main);
  const pageTitle = secs[0]?.title ?? page;
  const category = CATEGORIES.find(([re]) => re.test(page))[1];
  const doc = `${WIKI}${page}`;
  const offline = /已下线/.test(main.slice(0, 1500));
  const make = (title, method, rawPath, desc, fields, example) => {
    const [path, queryString] = rawPath.replace(/&amp;/g, '&').split('?');
    const names = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    const pathParams = names.map((name) => ({
      name,
      desc: fields.find((f) => f.name === name)?.desc ?? '',
    }));
    const rest = fields.filter((f) => !names.includes(f.name));
    const inQuery = method === 'GET' || (method === 'DELETE' && !example);
    const query = inQuery ? [...rest] : [];
    for (const pair of queryString?.split('&') ?? []) {
      const name = pair.split('=')[0];
      if (name && !query.some((q) => q.name === name)) query.push({ name, type: '', required: false, desc: '' });
    }
    return {
      id: `${method} ${path}`,
      category,
      title,
      method,
      path,
      desc: brief(desc),
      pathParams,
      query,
      body: inQuery ? [] : rest,
      example: inQuery ? '' : example,
      doc,
      offline,
    };
  };

  if (page.includes('/autogen/')) {
    const base = secs.find((s) => s.title === '基础信息');
    const info = Object.fromEntries(parseTable(base?.html ?? '').map((r) => [r['字段'], r['值']]));
    if (!info['HTTP URL']) return [];
    const fields = [];
    let example = '';
    for (const s of secs) {
      if (s.title === '响应') break;
      if (/路径参数|请求体|查询参数|请求参数/.test(s.title)) {
        const first = s.html.match(/<table>.*?<\/table>/s)?.[0];
        if (first) fields.push(...parseTable(first).map(toField).filter(Boolean));
      }
      if (/请求示例/.test(s.title)) example ||= exampleBody(s.html);
    }
    const path = info['HTTP URL'].replace(/^https?:\/\/[^/]+/, '');
    return [make(pageTitle, info['HTTP Method'].toUpperCase(), path, text(secs[0].html), fields, example)];
  }

  // 旧版页面：一页内可能包含多个「接口」小节
  const found = [];
  let current = null;
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i];
    const hit = decode(s.html).match(/^\s*(GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/m);
    if (/^接口/.test(s.title) && hit) {
      const parent = secs.slice(0, i).findLast((x) => x.level < s.level);
      current = { title: parent?.title ?? pageTitle, method: hit[1], path: hit[2], desc: '', fields: [], example: '' };
      found.push(current);
    } else if (current) {
      if (/功能描述/.test(s.title)) current.desc ||= text(s.html);
      if (/参数/.test(s.title) && !current.fields.length) {
        const first = s.html.match(/<table>.*?<\/table>/s)?.[0];
        if (first) current.fields = parseTable(first).map(toField).filter(Boolean);
      }
      if (/示例/.test(s.title)) {
        // 只取「请求数据包」，避免把响应当作请求示例
        const part = s.html.split(/响应数据包|返回数据包|响应示例/)[0];
        if (/请求/.test(text(part))) current.example ||= exampleBody(part);
      }
    }
  }
  return found.map((f) => make(f.title, f.method, f.path, f.desc, f.fields, f.example));
}

const home = await get(`${WIKI}/develop/api-v2/changelog.html`);
const bundle = home.match(/(?:https:\/\/[^"]+)?\/assets\/js\/app\.[^"]+\.js/)?.[0];
if (!bundle) throw new Error('未找到官方文档的页面索引');
const app = await get(new URL(bundle, WIKI).href);
const pages = [...new Set([...app.matchAll(/\/develop\/api-v2\/(?:autogen\/api|server-inter\/channel)\/[\w/.-]+\.html/g)].map((m) => m[0]))].sort();

const all = new Map();
for (let i = 0; i < pages.length; i += 6) {
  const batch = await Promise.all(pages.slice(i, i + 6).map(async (p) => parsePage(p, await get(WIKI + p))));
  for (const api of batch.flat()) if (!all.has(api.id)) all.set(api.id, api);
}
const apis = [...all.values()]
  .filter((a) => !a.offline)
  .map(({ offline, ...a }) => a)
  .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category));

await mkdir(new URL('.', OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ generatedAt: new Date().toISOString().slice(0, 10), apis }, null, 1) + '\n');
console.log(`已生成 ${apis.length} 个接口（扫描 ${pages.length} 个文档页面）`);
