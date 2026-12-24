import { Bot, Cable, ExternalLink, ShieldCheck, SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { SystemInfo } from '../../../server/types.ts';
import { useApi } from '../api.ts';
import { PageHeader } from '../ui.tsx';

const FEATURES = [
  { icon: ShieldCheck, title: '官方接口', note: '只使用 QQ 开放平台公开的 API v2，不登录个人 QQ 号，也不需要安装 QQ 客户端。' },
  { icon: Cable, title: '兼容 OneBot 11', note: '支持 HTTP、SSE 和正反向 WebSocket，现有的 OneBot 程序可以直接连接。' },
  { icon: Bot, title: '多机器人管理', note: '在一个平台里管理多个机器人，它们的配置、网络和日志互不影响。' },
  { icon: SquareTerminal, title: '日志与调试', note: '实时查看事件和接口调用，并可在网页中直接调试官方接口。' },
];

const DIFFERENCES = [
  ['登录方式', '登录 QQ 号', '填写 AppID 和 AppSecret'],
  ['运行依赖', 'QQ 客户端（NTQQ）', '只需 Node.js'],
  ['用户 ID', '真实 QQ 号', '平台生成的固定数字 ID'],
  ['群 ID', '真实群号', '平台生成的固定数字 ID，可映射为真实群号'],
  ['群内主动发言', '与普通账号相同', '需群主开启，并受官方频率限制'],
  ['好友、群和成员列表', '账号的完整列表', '只包含平台见过的对象'],
  ['合并转发', '支持', '展开为普通消息发送'],
  ['发送本地文件', '支持本地路径', '只支持 http(s) 链接，或 5 MB 内的 base64'],
];

const STEPS: [string, ReactNode][] = [
  ['创建官方机器人', '在 QQ 开放平台创建机器人，取得 AppID 和 AppSecret。原来的 QQ 号不能直接转为官方机器人。'],
  ['添加到平台', <>在<PageLink to='/config'>系统配置</PageLink>中添加机器人，填入 AppID 和 AppSecret。</>],
  ['连接业务程序', <>在<PageLink to='/network'>网络配置</PageLink>中新建配置，协议选 OneBot 11，类型、地址和令牌与原来保持一致。沿用原端口时，请先停用 NapCat 中的对应配置。</>],
  ['替换写死的号码', <>在<PageLink to='/network'>网络配置</PageLink>的「群与用户 ID」中填写真实群号；业务程序里的管理员等 QQ 号，要改成这里显示的数字 ID。对方先发过消息才会出现。</>],
];

const LINKS = [
  ['QQ 开放平台', 'https://q.qq.com/#/', '创建机器人，获取 AppID 和 AppSecret'],
  ['官方开发文档', 'https://bot.q.qq.com/wiki/develop/api-v2/', '接口、事件与错误码说明'],
  ['官方变更记录', 'https://bot.q.qq.com/wiki/develop/api-v2/changelog.html', '接口的新增、调整与下线'],
  ['平台运营规范', 'https://bot.q.qq.com/wiki/business/', '机器人内容与行为要求'],
  ['OneBot 11 标准', 'https://github.com/botuniverse/onebot-11', '事件、接口与消息段的定义'],
  ['NapCatQQ', 'https://github.com/NapNeko/NapCatQQ', '本项目界面参考的项目'],
];

const STACK = ['TypeScript', 'Node.js', 'Express', 'React', 'Vite', 'Tailwind CSS'];

function PageLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className='text-accent hover:underline'>
      {children}
    </Link>
  );
}

export function About() {
  const { data } = useApi<SystemInfo>('/system');
  return (
    <>
      <PageHeader title='关于我们' />
      <div className='grid items-start gap-6 lg:grid-cols-3'>
        <div className='min-w-0 space-y-6 lg:col-span-2'>
          <section className='panel p-6'>
            <div className='flex items-center gap-4'>
              <img src='/favicon.svg' alt='' width={52} height={52} />
              <div>
                <h2 className='text-lg font-semibold'>Azisai Bot</h2>
                <p className='text-muted'>QQ 官方机器人的管理与接入平台{data && `，v${data.version}`}</p>
              </div>
            </div>
            <p className='mt-5 max-w-prose leading-relaxed'>
              Azisai Bot 负责维护凭证和官方连接，把事件送到你的业务程序，并替业务程序调用官方接口。
            </p>
            <p className='mt-3 max-w-prose leading-relaxed'>
              如果你用过 NapCat，这里的栏目和网络配置会很熟悉。我们希望让已有的 OneBot 程序以尽量少的改动，从个人 QQ 号迁移到官方机器人。
            </p>
            <ul className='mt-6 grid gap-x-8 gap-y-5 border-t pt-6 sm:grid-cols-2'>
              {FEATURES.map(({ icon: Icon, title, note }) => (
                <li key={title} className='flex gap-3'>
                  <Icon size={20} strokeWidth={1.8} className='mt-0.5 shrink-0 text-accent' />
                  <div>
                    <h3 className='font-medium'>{title}</h3>
                    <p className='mt-0.5 text-muted'>{note}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section className='panel'>
            <div className='p-6'>
              <h2 className='text-base font-semibold'>从 NapCat 迁移</h2>
              <ol className='mt-4 space-y-4'>
                {STEPS.map(([title, note], i) => (
                  <li key={title} className='flex gap-3'>
                    <span aria-hidden className='grid size-6 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent'>
                      {i + 1}
                    </span>
                    <div className='min-w-0'>
                      <h3 className='font-medium'>{title}</h3>
                      <p className='mt-0.5 max-w-prose text-muted'>{note}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <div className='border-t p-6'>
              <h3 className='font-semibold'>迁移前需要了解的区别</h3>
              <div className='mt-3 overflow-x-auto'>
                <table className='w-full text-left'>
                  <thead className='text-xs text-muted'>
                    <tr className='border-b'>
                      <th scope='col' className='py-2 pr-4 font-normal'>项目</th>
                      <th scope='col' className='py-2 pr-4 font-normal'>NapCat</th>
                      <th scope='col' className='py-2 font-normal'>Azisai Bot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {DIFFERENCES.map(([name, before, after]) => (
                      <tr key={name} className='border-b align-top last:border-b-0'>
                        <th scope='row' className='py-2.5 pr-4 font-medium sm:whitespace-nowrap'>{name}</th>
                        <td className='py-2.5 pr-4 text-muted'>{before}</td>
                        <td className='py-2.5'>{after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className='mt-3 text-muted'>OneBot 11 目前支持群聊和单聊，不含频道；NapCat 的扩展接口大多不可用。</p>
            </div>
          </section>
        </div>

        <div className='min-w-0 space-y-6'>
          <section className='panel'>
            <h2 className='px-6 pt-5 pb-2 text-base font-semibold'>相关资源</h2>
            <ul className='pb-2'>
              {LINKS.map(([name, href, note]) => (
                <li key={href}>
                  <a href={href} target='_blank' rel='noreferrer' className='flex items-center gap-3 px-6 py-3 hover:bg-sunken'>
                    <span className='min-w-0 flex-1'>
                      <span className='font-medium'>{name}</span>
                      <span className='block text-muted'>{note}</span>
                    </span>
                    <ExternalLink size={16} className='shrink-0 text-muted' />
                  </a>
                </li>
              ))}
            </ul>
          </section>
          <section className='panel p-6'>
            <h2 className='text-base font-semibold'>技术栈</h2>
            <ul className='mt-3 flex flex-wrap gap-2'>
              {STACK.map((name) => (
                <li key={name} className='rounded-md bg-sunken px-2.5 py-1 text-muted'>{name}</li>
              ))}
            </ul>
          </section>
        </div>
      </div>
      <p className='mt-6 text-muted'>
        界面栏目参考了 NapCatQQ 的 WebUI，代码为独立实现。本项目与 NapCat 团队、腾讯公司均没有隶属关系。
      </p>
      <p className='mt-1 text-muted'>
        全部代码由 Claude Opus 5.6 编写，以 Unlicense 协议开源。
      </p>
    </>
  );
}
