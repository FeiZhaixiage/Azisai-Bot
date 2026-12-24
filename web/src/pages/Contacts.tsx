import { Copy } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { BotView, ContactsView } from '../../../server/types.ts';
import { api, useApi } from '../api.ts';
import { Button, useAction, useToast } from '../ui.tsx';

export function Contacts({ bot }: { bot: BotView }) {
  const { data, error, reload } = useApi<ContactsView>(`/bots/${bot.id}/contacts`, 5000);
  const [search, setSearch] = useState('');
  const word = search.trim().toLowerCase();
  const match = (...values: unknown[]) => !word || values.some((v) => String(v ?? '').toLowerCase().includes(word));
  const groups = data?.groups.filter((g) => match(g.openid, g.id, g.alias, g.name, ...g.members)) ?? [];
  const users = data?.users.filter((u) => match(u.openid, u.id, u.name)) ?? [];

  return (
    <section className='mt-10'>
      <h2 className='text-lg font-semibold'>群与用户 ID</h2>
      <p className='mt-1 mb-4 max-w-prose text-muted'>
        OneBot 11 程序使用这里的数字 ID。群或用户第一次发来消息后会自动出现。给群填上真实群号后，业务程序收发时都使用真实群号。
      </p>
      {!data && <p className={error ? 'text-bad' : 'text-muted'}>{error ?? '加载中…'}</p>}
      {data && !data.groups.length && !data.users.length && (
        <p className='panel p-6 text-center text-muted'>还没有记录。在群里 @ 机器人发一条消息试试。</p>
      )}
      {data && (data.groups.length > 0 || data.users.length > 0) && (
        <>
          <input
            type='search'
            aria-label='搜索群与用户'
            placeholder='搜索昵称、数字 ID 或 openid'
            className='field mb-4 max-w-md'
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className='panel divide-y'>
            <h3 className='px-4 py-2.5 font-medium'>群（{groups.length}）</h3>
            {groups.map((g) => (
              <GroupRow key={g.openid} botId={bot.id} group={g} reload={reload} />
            ))}
          </div>
          <div className='panel mt-4 divide-y'>
            <h3 className='px-4 py-2.5 font-medium'>用户（{users.length}）</h3>
            {users.map((u) => (
              <div key={u.openid} className='px-4 py-3'>
                <p className='flex flex-wrap items-center gap-x-3'>
                  <span className='font-medium'>{u.name || '未知昵称'}</span>
                  <CopyId id={u.id} />
                </p>
                <p className='font-mono text-xs break-all text-muted'>{u.openid}</p>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function CopyId({ id }: { id: number }) {
  const toast = useToast();
  const copy = async () => {
    try {
      // 通过 http 的局域网地址访问时，浏览器不提供剪贴板接口
      await navigator.clipboard.writeText(String(id));
      toast('已复制');
    } catch {
      toast('浏览器不允许自动复制，请手动选择', true);
    }
  };
  return (
    <span className='inline-flex items-center font-mono'>
      {id}
      <Button variant='ghost' className='px-2' aria-label={`复制 ${id}`} onClick={copy}>
        <Copy size={14} />
      </Button>
    </span>
  );
}

function GroupRow({ botId, group: g, reload }: { botId: string; group: ContactsView['groups'][number]; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, run] = useAction();
  const saved = g.alias === null ? '' : String(g.alias);
  const value = draft ?? saved;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = value.trim();
    const ok = await run(
      async () => {
        if (text && !/^\d{5,10}$/.test(text)) throw new Error('群号应为 5 到 10 位数字');
        await api('PUT', `/bots/${botId}/contacts/groups/${encodeURIComponent(g.openid)}`, { alias: text ? Number(text) : null });
        await reload();
      },
      text ? '群号映射已保存' : '群号映射已取消',
    );
    if (ok) setDraft(null);
  };
  return (
    <div className='flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3'>
      <div className='min-w-0 flex-1 basis-64'>
        <p className='flex flex-wrap items-center gap-x-3'>
          <span className='font-medium'>{g.name || '未知群名'}</span>
          <CopyId id={g.alias ?? g.id} />
          {g.left && <span className='text-xs text-muted'>机器人已退出</span>}
        </p>
        {g.alias !== null && <p className='text-xs text-muted'>平台生成的 ID 为 {g.id}，仍可用于发送</p>}
        <p className='font-mono text-xs break-all text-muted'>{g.openid}</p>
        {g.members.length > 0 && (
          <p className='text-xs text-muted'>
            见过的成员：{g.members.slice(0, 5).join('、')}
            {g.members.length > 5 && ` 等 ${g.members.length} 人`}
          </p>
        )}
      </div>
      <form onSubmit={submit} className='flex items-center gap-2'>
        <input
          aria-label={`${g.openid} 的真实群号`}
          inputMode='numeric'
          autoComplete='off'
          placeholder='真实群号（选填）'
          className='field w-44 font-mono placeholder:font-sans'
          value={value}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button type='submit' disabled={busy || value.trim() === saved}>
          保存
        </Button>
      </form>
    </div>
  );
}
