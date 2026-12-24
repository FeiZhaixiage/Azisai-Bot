import { createHash } from 'node:crypto';
import { readJson, writeJson } from '../store.ts';
import type { ContactsView } from '../types.ts';

interface User {
  id: number;
  name: string;
  friend?: boolean;
}
export interface Group {
  /** 由 openid 算出的数字 */
  id: number;
  /** 用户手动填写的真实群号，设置后对外使用它 */
  alias?: number;
  name: string;
  left?: boolean;
  members: Record<string, { card: string; role: string }>;
}
interface File {
  users: Record<string, User>;
  groups: Record<string, Group>;
}

// 落在 10 位、且不超过 int32 的范围内，兼容用 32 位整数存 ID 的程序
const MIN = 1_000_000_000;
const SPAN = 2 ** 31 - MIN;

/** 对业务程序展示的群 ID */
export const groupId = (g: Group) => g.alias ?? g.id;

/**
 * 官方只提供 openid，而 OneBot 11 要求数字 ID。
 * 数字由 openid 哈希得出，因此即使映射文件丢失，同一个 openid 仍会得到同一个数字。
 */
export class Contacts {
  #file: string;
  #data: File;
  #userIds = new Map<number, string>();
  #groupIds = new Map<number, string>();
  #timer: NodeJS.Timeout | undefined;

  constructor(file: string) {
    this.#file = file;
    this.#data = readJson<File>(file) ?? { users: {}, groups: {} };
    for (const [openid, u] of Object.entries(this.#data.users)) this.#userIds.set(u.id, openid);
    for (const [openid, g] of Object.entries(this.#data.groups)) {
      this.#groupIds.set(g.id, openid);
      if (g.alias) this.#groupIds.set(g.alias, openid);
    }
  }

  #allocate(openid: string, used: Map<number, string>) {
    let id = MIN + (createHash('sha256').update(openid).digest().readUInt32BE(0) % SPAN);
    while (used.has(id)) id = id + 1 >= MIN + SPAN ? MIN : id + 1;
    used.set(id, openid);
    return id;
  }

  user(openid: string, patch: Partial<Omit<User, 'id'>> = {}): User {
    const user = (this.#data.users[openid] ??= { id: this.#allocate(openid, this.#userIds), name: '' });
    if (!patch.name) delete patch.name;
    this.#merge(user, patch);
    return user;
  }

  group(openid: string, patch: Partial<Pick<Group, 'name' | 'left'>> = {}): Group {
    const group = (this.#data.groups[openid] ??= { id: this.#allocate(openid, this.#groupIds), name: '', members: {} });
    this.#merge(group, patch);
    return group;
  }

  member(groupOpenid: string, openid: string, patch: { card?: string; role?: string } = {}) {
    const member = (this.group(groupOpenid).members[openid] ??= { card: '', role: 'member' });
    this.#merge(member, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    return member;
  }
  removeMember(groupOpenid: string, openid: string) {
    delete this.group(groupOpenid).members[openid];
    this.#save();
  }

  userOpenid(id: unknown) {
    return this.#lookup(id, this.#userIds, this.#data.users);
  }
  groupOpenid(id: unknown) {
    return this.#lookup(id, this.#groupIds, this.#data.groups);
  }
  /** 允许直接传入已知的 openid */
  #lookup(id: unknown, ids: Map<number, string>, known: object) {
    return ids.get(Number(id)) ?? (typeof id === 'string' && Object.hasOwn(known, id) ? id : undefined);
  }

  /** 设置或清除（null）群号映射；返回错误说明，成功时返回 null */
  setAlias(openid: string, alias: number | null): string | null {
    const group = Object.hasOwn(this.#data.groups, openid) ? this.#data.groups[openid] : undefined;
    if (!group) return '平台还没有见过这个群';
    if (alias !== null) {
      const owner = this.#groupIds.get(alias);
      if (owner && owner !== openid) return `${alias} 已被另一个群使用`;
    }
    if (group.alias && group.alias !== group.id) this.#groupIds.delete(group.alias);
    if (alias === null || alias === group.id) delete group.alias;
    else {
      group.alias = alias;
      this.#groupIds.set(alias, openid);
    }
    this.#save();
    this.flush();
    return null;
  }

  /** 只查询、不新建，供日志标注使用 */
  peekGroup(openid: unknown) {
    return typeof openid === 'string' && Object.hasOwn(this.#data.groups, openid) ? groupId(this.#data.groups[openid]!) : undefined;
  }
  peekUser(openid: unknown) {
    return typeof openid === 'string' && Object.hasOwn(this.#data.users, openid) ? this.#data.users[openid] : undefined;
  }

  view(): ContactsView {
    const { users, groups } = this.#data;
    return {
      groups: Object.entries(groups).map(([openid, g]) => ({
        openid,
        id: g.id,
        alias: g.alias ?? null,
        name: g.name,
        left: !!g.left,
        members: Object.entries(g.members).flatMap(([m, info]) => info.card || users[m]?.name || []),
      })),
      users: Object.entries(users).map(([openid, u]) => ({ openid, id: u.id, name: u.name })),
    };
  }

  friends() {
    return Object.values(this.#data.users).filter((u) => u.friend);
  }
  groups() {
    return Object.values(this.#data.groups).filter((g) => !g.left);
  }

  #merge(target: object, patch: object) {
    Object.assign(target, patch);
    this.#save();
  }
  #save() {
    this.#timer ??= setTimeout(() => this.flush(), 1000);
  }
  flush() {
    if (!this.#timer) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    try {
      writeJson(this.#file, this.#data);
    } catch (err) {
      console.error('保存 OneBot 联系人失败:', (err as Error).message);
    }
  }
  /** 放弃未保存的内容，用于删除机器人 */
  discard() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
