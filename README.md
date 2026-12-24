<div align="center">

<img src="web/public/favicon.svg" width="88" alt="Azisai Bot 图标">

# Azisai Bot

QQ 官方机器人的管理与接入平台，让现有的 OneBot 11 程序连接官方机器人

[快速开始](#快速开始) · [从 NapCat 迁移](#从-napcat-迁移) · [OneBot 11 兼容说明](#onebot-11-兼容说明)

</div>

> [!NOTE]
> 本项目的全部代码由 **Claude Opus 5.6** 编写，没有人类编写的代码。请自行评估后再用于重要场景。

![基础信息页面](docs/screenshots/home.png)

## 特性

- **官方接口**：基于 [QQ 机器人 API v2](https://bot.q.qq.com/wiki/develop/api-v2/)，用 AppID 和 AppSecret 接入，不登录个人 QQ 号，也不需要 QQ 客户端。
- **兼容 OneBot 11**：支持 HTTP、SSE 和正反向 WebSocket，也可以直接使用官方原始格式。
- **多机器人**：在一个网页里管理多个机器人，配置、网络和日志互不影响。
- **日志与调试**：实时查看事件和接口调用，在网页中直接调试官方接口。

<details>
<summary>接口调试页面截图</summary>

![接口调试页面](docs/screenshots/debug.png)

</details>

## 与 NapCat、QQ 官方机器人的关系

```
QQ 官方机器人（QQ 开放平台） ←→ Azisai Bot ←→ 你的业务程序（OneBot 11 或官方格式）
```

### NapCat

[NapCatQQ](https://github.com/NapNeko/NapCatQQ) 基于 QQ 客户端（NTQQ），让个人 QQ 号作为机器人运行。Azisai Bot 面向想从这种方式转到官方机器人的用户：

- 网页的栏目划分和网络配置方式参考了 NapCat 的 WebUI，方便原有用户上手。
- 代码为独立实现，不包含 NapCat 的代码，也不依赖 NapCat 运行。
- 本项目不是 NapCat 的分支、插件或后续版本，与 NapCat 团队没有隶属或合作关系。

两者都提供 OneBot 11，但底层不同，因此不能完全互换，见下文的[区别](#主要区别)。

### QQ 官方机器人（QQBot）

QQ 官方机器人是腾讯在 [QQ 开放平台](https://q.qq.com/#/)提供的服务，机器人账号、消息收发和权限都由官方管理。Azisai Bot 是连接它的第三方工具：

- 只调用官方公开的接口，能做什么、频率多高，都以官方授予机器人的权限为准。
- 使用前需要自行在开放平台创建机器人，并遵守[平台运营规范](https://bot.q.qq.com/wiki/business/)。
- 本项目不是腾讯的产品，与腾讯公司没有隶属或合作关系。

## 快速开始

需要 Node.js 22.18 以上和 pnpm。

```bash
# 在项目目录中执行
pnpm install
pnpm build
pnpm start          # http://127.0.0.1:6199
```

首次打开会要求设置登录密码，之后在「系统配置 → 机器人」中添加 AppID 和 AppSecret。

监听地址和端口可在「系统配置 → 访问地址」中修改，立即生效并保存。也可以在启动时指定，优先于网页中的设置：

| 参数 | 环境变量 | 默认值 |
| --- | --- | --- |
| `--host` | `AZISAI_HOST` | `127.0.0.1` |
| `--port` | `AZISAI_PORT` | `6199` |
| | `AZISAI_DATA_DIR` | `./data` |

在服务器上部署时，建议保持默认监听地址，用 Nginx 或 Caddy 反向代理并启用 HTTPS。请先完成首次密码设置，再对外开放。

## 从 NapCat 迁移

1. 在 [QQ 开放平台](https://q.qq.com/#/)创建机器人，取得 AppID 和 AppSecret。原来的 QQ 号不能直接转为官方机器人。
2. 在「系统配置」中添加机器人。
3. 在「网络配置」中新建配置，协议选 OneBot 11，类型、地址和令牌与原来保持一致。沿用原端口时，先停用 NapCat 中的对应配置。
4. 在「网络配置 → 群与用户 ID」中填写真实群号，并把业务程序里写死的 QQ 号（如管理员）改成这里显示的数字 ID。对方先发过消息才会出现。

### 主要区别

| | NapCat | Azisai Bot |
| --- | --- | --- |
| 登录方式 | 登录 QQ 号 | 填写 AppID 和 AppSecret |
| 运行依赖 | QQ 客户端（NTQQ） | 只需 Node.js |
| 用户 ID | 真实 QQ 号 | 平台生成的固定数字 ID |
| 群 ID | 真实群号 | 平台生成的固定数字 ID，可映射为真实群号 |
| 群内主动发言 | 与普通账号相同 | 需群主开启，并受官方频率限制 |
| 好友、群和成员列表 | 账号的完整列表 | 只包含平台见过的对象 |
| 合并转发 | 支持 | 展开为普通消息发送 |
| 发送本地文件 | 支持本地路径 | 只支持 http(s) 链接，或 5 MB 内的 base64 |

NapCat 的扩展接口大多不可用，支持的接口见 [OneBot 11 兼容说明](#onebot-11-兼容说明)。

## 接入方式

- **WebSocket**：平台主动连接官方网关，不需要公网地址。
- **Webhook**：在开放平台把回调地址设为 `https://你的域名/webhook/<AppID>`。需要公网 HTTPS，端口限 80、443、8080、8443。平台会应答地址验证，并校验每次回调的签名。

## 网络配置

每个机器人有自己的一组配置，用于连接业务程序。每条配置可选协议：

- **OneBot 11**（新建时默认）：兼容现有的 OneBot 程序，见下文。
- **官方原始格式**：事件为官方结构 `{ id, op, s, t, d }`，接口按官方路径调用。下表和示例说明的是这种格式。

| 类型 | 收事件 | 调接口 |
| --- | --- | --- |
| HTTP 服务器 | | 按官方路径请求，如 `POST /v2/groups/{group_openid}/messages` |
| HTTP SSE 服务器 | `GET /_events` | 同上 |
| HTTP 客户端 | 平台 POST 到业务地址 | |
| WebSocket 服务器 / 客户端 | 推送到连接 | 在同一连接上发送请求 |

服务器类必须设置访问令牌，放在 `Authorization: Bearer <令牌>` 请求头或 `access_token` 参数中。业务程序无需处理官方的 access_token。

通过 WebSocket 调用接口，`echo` 会原样返回，用于对应请求：

```json
{ "echo": 1, "method": "POST", "path": "/v2/groups/GROUP_OPENID/messages", "body": { "msg_type": 0, "content": "你好", "msg_id": "MSG_ID" } }
```

```json
{ "echo": 1, "ok": true, "status": 200, "data": { "id": "ROBOT1.0_xxx" } }
```

## OneBot 11 兼容说明

把群聊和单聊转换为 OneBot 11，不含频道。HTTP 接口为 `/接口名`；WebSocket 服务器支持 `/`、`/api`、`/event`。

- **ID**：官方只提供 openid，平台为每个用户和群生成固定的 10 位数字 ID，存在 `bots/<id>/onebot.json`。`self_id` 为 AppID。各群和用户的 ID 可在「网络配置 → 群与用户 ID」中查看，猫猫日志也会标出。对方需先发过消息，或机器人进群时收到过事件，平台才有对应的 ID。
- **群号映射**：在「群与用户 ID」中给群填上真实群号后，业务程序收到的 `group_id` 就是真实群号，也用它发送。平台生成的 ID 仍可用于发送。不支持映射用户 QQ 号。
- **ID 算法**：取 openid（UTF-8 文本）的 SHA-256 前 4 字节，按大端无符号整数对 `1147483648` 取余，再加 `1000000000`。极少数情况下与已有 ID 冲突时依次加 1。
  ```bash
  node -e 'const h=require("crypto").createHash("sha256").update(process.argv[1]).digest();console.log(1e9+h.readUInt32BE(0)%1147483648)' <openid>
  ```
- **消息段**：收发支持文本、图片、语音、视频、文件、@、引用，另可发送 markdown。其他类型会忽略并记录日志。发送文件只接受 http(s) 链接或 5 MB 内的 base64。
- **@ 用户**：对方近期发过言时通过被动回复 @；否则官方文本消息不支持真正的 @，会显示为 `@昵称`。
- **群消息是否 @ 人由业务程序决定**：官方的被动回复会在群里显示为 @ 对方，因此只有消息中带 `reply` 或 `at` 消息段，且对方 60 分钟内发过言时才使用（每条消息最多回复 5 次）。其他群消息都按主动消息发送，需要群主开启「机器人主动在群聊内发言」，并受频率限制。
- **单聊**：自动回复对方最近的消息（60 分钟内 4 次），用尽后改为主动消息。
- **接口**：`send_msg`、`send_group_msg`、`send_private_msg`、`send_group_forward_msg`、`send_private_forward_msg`（展开为普通消息）、`delete_msg`、`get_msg`、`get_login_info`、`get_stranger_info`、`get_friend_list`、`get_group_list`、`get_group_info`、`get_group_member_info`、`get_group_member_list`、`set_group_ban`、`set_group_kick`、`can_send_image`、`can_send_record`、`get_status`、`get_version_info`。
- 好友、群和成员列表只包含平台见过的对象。`get_msg` 和 `delete_msg` 只能处理本次启动后最近 2000 条消息。

## 修改密码

- 网页：「系统配置 → 登录密码」，需要当前密码。
- 命令行：`pnpm password`，不需要当前密码，可用于找回。也可以从标准输入读取：`echo "新密码" | pnpm password`。

两种方式都立即生效，无需重启，其他已登录的会话随即失效。

## 数据

```
data/
  auth.json                     密码哈希（scrypt）
  server.json                   监听地址与端口
  bots/<id>/config.json         机器人配置与网络配置
  bots/<id>/onebot.json         用户与群的数字 ID、群号映射
  bots/<id>/logs/<日期>.jsonl    日志
```

`config.json` 中的 AppSecret 是明文，文件权限为仅本人可读写。日志包含消息内容。`data` 目录已被 `.gitignore` 排除，请勿提交或公开。

## 开发

```bash
pnpm dev          # 后端，修改后自动重启
pnpm dev:web      # 前端，代理到 6199 端口
pnpm typecheck
pnpm test         # 使用模拟的官方平台，不访问外网
pnpm catalog      # 从官方文档重新生成接口调试的接口目录
```

## 许可证

本项目以 [Unlicense](LICENSE) 发布，放弃版权并进入公有领域：可以自由使用、修改、分发和商用，无需署名。软件按原样提供，不作任何担保。

第三方依赖遵循各自的许可证。`web/src/data/api-catalog.json` 中的接口说明整理自 QQ 机器人官方文档，相关权利归原权利人所有，不在上述授权范围内。QQ 及相关商标归腾讯公司所有。
