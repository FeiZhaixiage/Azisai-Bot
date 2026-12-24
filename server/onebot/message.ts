// OneBot 11 消息段与 CQ 码的互相转换

export interface Segment {
  type: string;
  data: Record<string, any>;
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/\[/g, '&#91;').replace(/\]/g, '&#93;');
const escapeParam = (s: string) => escapeText(s).replace(/,/g, '&#44;');
const unescape = (s: string) => s.replace(/&#44;/g, ',').replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&amp;/g, '&');

export function toCQ(segments: Segment[]): string {
  return segments
    .map(({ type, data }) => {
      if (type === 'text') return escapeText(String(data.text ?? ''));
      const params = Object.entries(data)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `,${k}=${escapeParam(String(v))}`);
      return `[CQ:${type}${params.join('')}]`;
    })
    .join('');
}

export function fromCQ(text: string): Segment[] {
  const out: Segment[] = [];
  const pushText = (raw: string) => {
    if (raw) out.push({ type: 'text', data: { text: unescape(raw) } });
  };
  let last = 0;
  for (const m of text.matchAll(/\[CQ:([\w-]+)((?:,[^\]]*)?)\]/g)) {
    pushText(text.slice(last, m.index));
    const data: Record<string, string> = {};
    for (const pair of m[2]!.split(',')) {
      const eq = pair.indexOf('=');
      if (eq > 0) data[pair.slice(0, eq).trim()] = unescape(pair.slice(eq + 1));
    }
    out.push({ type: m[1]!, data });
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  return out;
}

/** 接受 CQ 码字符串、单个消息段或消息段数组 */
export function parseMessage(message: unknown, autoEscape = false): Segment[] {
  if (typeof message === 'string') return autoEscape ? [{ type: 'text', data: { text: message } }] : fromCQ(message);
  if (typeof message === 'number') return [{ type: 'text', data: { text: String(message) } }];
  const list = Array.isArray(message) ? message : [message];
  return list.flatMap((s: any) => {
    if (typeof s === 'string') return fromCQ(s);
    return typeof s?.type === 'string' ? [{ type: s.type, data: s.data ?? {} }] : [];
  });
}
