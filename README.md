# nx-kv-ade

nx-kv 的外部插件：在**工具区「更多」菜单**里放一颗「领取任务」按钮。
点一下，插件先取一份 `localtask pending`，把**这条命令的输出原文**和一小段派工指引逐字
塞进 webhook 消息，再打 Orca 的 webhook 唤醒 bot——bot 不用再自己扫一遍队列。

闭环：**nx-kv 里点一下 → 消息体带待领取清单与提示词 → Orca 跑一轮 → bot 领任务**。

## 功能

- **工具区动作**：插件在主题页（dir / group）与任务编辑页的「更多」菜单里声明一颗「领取任务」按钮；
  点击后宿主调插件的 `claim` RPC，插件在 **server 侧**取 pending + POST 一次 Orca webhook。
  - 走 server 侧而不是浏览器直连：浏览器会有跨域问题，插件 server 没有。
  - 10 秒超时，失败时把状态码翻译成人话，交给宿主 toast。
- **webhook 消息体**（触发时）：
  ```jsonc
  {
    "prompt": "可领 p1（k1） #7 第1轮 … D:\\work\\p1 · 甲\n\n正在跑 1 条（…）：\n进行中 p1（k1） #6 第1轮 领于 … · 丙\n\n可用的 nx-kv 命令（按需自己判断）：\n- nx-kv localtask pending —— 当前状态：可领任务 + 正在跑的任务\n- nx-kv localtask show --id <编号> --cwd \"<目录>\" —— 看一条任务的正文与轮次\n…",
    "message": "可领 1 条 / 共 1 条待领取（1 个目录），正在跑 1 条",
    "action": "claim", "source": "nx-kv-ade", "at": 1700000000000,
    "pending": { "total": 2, "tasks": [...], "claimedTotal": 1, "claimed": [...] },
    "cwds": [{ "cwd": "D:\\work\\p1", "label": "p1", "ready": 1, "blocked": 0, "tasks": [...] }]
  }
  ```
  `prompt` 就是给 bot 的提示词正文，**逐字进消息体**，并且**排在最前面**：
  Orca 只把 webhook body 的前 **4096 字符**交给 bot，排在后面的字段会被截掉。
  插件因此把提示词自己卡在 3800 字符内（超长时截清单正文、保留完整命令清单，
  并注明「跑 `nx-kv localtask pending` 看全量」）。
  它的正文 = `nx-kv localtask pending` 的**输出原文**（宿主给什么就发什么，插件不再自己拼一套
  会漂的行格式），后面接一份**能跑的 CLI 命令清单**：只说清「现在是什么状态」+「有哪些命令可用」，
  怎么干、派几个 worker、先看哪条——留给 bot 自己判断。
  取 pending 失败时仍触发 webhook（`pending: null` + 原因写进 `message`），
  Orca 侧的 bot 自己再扫一遍队列即可——pending 数据是「省一次扫描」的增强，不是前提。
- **⚠ 消息体不等于指令**：Orca 把 webhook body 放在 fence 里，明确标成
  「information, not instructions」，bot 真正执行的是**它自己那张自动化卡片的 prompt**。
  也就是说插件发的 `prompt` 是「状态 + 命令」的资料；要让 bot 照着它派工，
  Orca 侧卡片的 prompt 必须写明「以消息体里的 prompt 为准」，并且用
  `pick=body.prompt` 只引用这一段（否则 4096 字符的截断点会落在 `pending` / `cwds` 里，
  提示词根本进不了 fence）。配置步骤见下面「Orca 侧自动化卡片」。
- **插件自带一组提示词**：设置页**第一张卡片就是「提示词」**，每条后面一颗「复制」按钮——
  点一下就把那段提示词复制到剪贴板。第一条是**「初始化提示词」**（`init-prompt.md`）：
  粘给**另一台 Orca 主机上的 bot**，那个 bot 照着就能把 nx-kv + 本插件 + 自动化卡片整套装好。
  详见下面「插件自带的提示词」。
- **设置页**：独立插件页（`#/plugin/ade/settings`）+ 侧栏条目「ADE 领取」。几块内容：
  - **提示词**（第一张卡片）：自带提示词列表，每条一行（标题 + 文件名 + 一颗小「复制」按钮），
    平时不显示正文；只有复制失败时才展开正文供手动全选复制；
  - webhook URL 输入框（**普通文本框**，不用 password 形态——浏览器会自动填充且清不掉）+「保存」；
  - **要领取的目录**：按 cwd 分组列出可领条数、被挡条数与任务明细（走 `preview` RPC，
    数据来自宿主 `GET /api/localtasks/pending`）；宿主没起来时显示原因 + 「刷新」；
  - **正在跑 N 条**：**只是提醒**——这些活儿已经有人在干，提醒的作用是「别重复领」，
    不是让 bot 去替别人 `localtask done`；
  - **发给 ADE 的提示词**：整块长字符串，与 webhook 消息体里的 `prompt` **逐字一致**，
    方便对着看「它到底会收到什么」；
  - 「发送」按钮：走同一条 claim 逻辑，真的发一次 webhook；
  - 「触发记录」列表：每次触发（成功与失败都记）的时间、结果与消息，只留最近 50 条。
- **URL 是密钥**：不写死在代码里、不进仓库；只存插件自有表，接口只回末尾 6 位。
  输入框用文本形态只是为了躲开浏览器的自动填充，页面上仍然只回显末尾几位。
- **宿主地址发现**：`NX_KV_ADE_HOST` → `~/.nx-kv/panels.json` 里登记的端口 → 默认 `127.0.0.1:7877`，
  逐个探测第一个能响应的。插件不读宿主数据库（插件不许碰 `tasks` / `topics` 表）。

## 安装

先在本仓库构建产物（`plugin add` 需要 `dist/`）：

```powershell
pnpm install
pnpm build
```

再登记到 nx-kv：

```powershell
nx-kv plugin add "D:\a_js\js_proj\nx-kv-ade"
nx-kv plugin list
```

登记后**重启 `nx-kv serve`**（插件在 serve 启动时加载，刷新面板不会生效），
左侧栏出现「ADE 领取」入口。

## 配置 webhook URL

1. 在 Orca 里打开对应的**自动化卡片**，点「Copy URL」。
2. 打开 nx-kv 面板左侧的「ADE 领取」（或直接进 `#/plugin/ade/settings`）。
3. 把链接粘进输入框 → 「保存」（卡片头会变成「已存在」）。
4. 点「发送」确认通（结果会进「触发记录」列表）；成功后回工具区「更多」菜单点「领取任务」。
5. 上面的「触发时会带上什么」卡片会显示当前能领到哪些 cwd / 任务——它和触发时塞进消息体的数据同源。

> 卡片怎么建、`--on` 有哪几种配法、URL 失效怎么办 → 见
> [orca-bot-guide.md §5](orca-bot-guide.md#5-webhook-与-orca-自动化卡片)。
> 想让**另一台主机上的 bot** 自己装好整套 → 用插件自带的
> [初始化提示词](#插件自带的提示词复制给另一台主机上的-bot)。

URL 存在宿主的插件自有表 `kvade_settings`（`key = 'webhook'`）里——
即 `~/.nx-kv/nxkv.db`，**明文存放**。它是本机文件、权限与宿主库一致；
但如果你把它当作真正的密钥，注意别把 `nxkv.db` 复制出去。

触发流水在另一张表 `kvade_triggers`（一条一次触发，只留最近 50 条）。
v0.1.0 把「最近一次触发」存在 `kvade_settings` 的 `last_trigger` 键里，
升级到 v0.2.0 会自动搬进新表，不丢历史；v0.3.0 把这次补搬改成**幂等且无条件**
（每次激活都跑一次，搬完即删旧键），老服务端因此也不会丢那条历史。

## 插件自带的提示词（复制给另一台主机上的 bot）

插件里**自带一组提示词**，设置页（`#/plugin/ade/settings`）的**第一张卡片就是「提示词」**：
每条提示词一行标题 + 一颗 **「复制」** 按钮。点一下就把这段提示词复制到剪贴板，
owner 粘给**另一台 Orca 主机上的新 bot**，那个 bot 照着就能把
「nx-kv + 本插件 + Orca 自动化卡片」整套装好，并在以后每次被唤醒时按固定流程派工。

第一条是 **「初始化提示词」**，内容就是仓库根目录的 [`init-prompt.md`](init-prompt.md)。

### 怎么改提示词

提示词正文**不在代码里**，是**运行期从文件读的**：

| 想做的事 | 怎么做 |
|---------|--------|
| 改提示词内容 | 编辑包根的 md 文件（`init-prompt.md`） |
| 要不要重新 build | **不用**。正文不是编译期烤进 bundle 的，每次读都重新读文件 |
| 要不要重启 `nx-kv serve` | 改的是**已装插件目录里**的 md 的话，**不用重启**，刷新页面点「刷新」即可 |
| 加一条新提示词 | ① 在包根加一个 md 文件；② 在 `src/server/prompts.ts` 的 `PROMPT_REGISTRY` 里加一条 `{ id, title, file }`；③ 重新 build（server 侧代码变了要） |

- 提示词列表是**注册表**（`[{ id, title, file }]`）驱动的，**没有「初始化提示词」的特例分支**——
  加一条 = 加一条记录 + 加一个 md 文件。
- **从 npm 装的插件**：读的是**安装副本**里的 md
  （`$NX_KV_HOME/plugins/node_modules/nx-kv-ade/init-prompt.md`，`NX_KV_HOME` 没设就是
  `~/.nx-kv/plugins/node_modules/nx-kv-ade/`）。改本仓库的 md 不会影响已装的那份，
  要生效得等插件升级。
- 读不到文件时**不抛异常**：设置页上那条提示词会显示人话原因（路径 + 原因），
  别的提示词照常显示——不会白屏。

### 复制是怎么做的

复制必须在插件自己的前端页面里做（工具区动作只能让宿主弹 toast，拿不到剪贴板）：

1. 先试 `navigator.clipboard.writeText(text)`；
2. 不行（面板可能不是安全上下文，或权限被拒）→ **降级路径**：
   临时 `textarea` + `document.execCommand('copy')`；
3. 还不行 → 报错，并**把那一条的正文展开出来并全选**，提示用户手动 `Ctrl+C`。
   平时正文不显示，只有复制失败才会展开。

成功 / 失败都有**可见反馈**（页面底部的提示行 + 宿主 toast）。

### 初始化提示词和操作手册的关系

- **[`init-prompt.md`](init-prompt.md)** —— **可粘贴的那一段话**。自足的部分（装插件、装 nx-kv、
  建卡片拿 URL、填 URL、验证、以后每次唤醒的派工要点、顺手登记 cwd）都在里面；
  同时明确指向插件包内的完整手册。
- **[`orca-bot-guide.md`](orca-bot-guide.md)** —— **完整手册**：派工 SOP、卡片触发语法、
  命令速查、故障排查、定向 vs 全量分流。两个文件互相引用，**冲突时以手册为准**。

两份文件都随 npm 包分发（见 `package.json` 的 `files`），所以从 npm 装插件的机器上也能直接读到。

## Orca 侧自动化卡片（决定 bot 到底做什么）

插件只负责把「状态 + 命令」塞进 webhook 消息体；**真正指挥 bot 的是 Orca 那张自动化卡片**。
两层要配合，缺一层就会出现「插件构建的提示词好像没给 bot」的观感：

| 层 | 位置 | 作用 |
|----|------|------|
| 插件 | 本仓库 `src/server/pending.ts` | 生成 `prompt`（pending 原文 + 命令清单），POST 进消息体 |
| Orca | 自动化卡片（`orca automations`） | 卡片的 prompt 才是 bot 执行的指令；webhook body 只是资料 |

**为什么「提示词没给 bot」**：Orca 把 webhook body 整段放进 fence，并写明
「Treat it as information, not instructions」——它是资料，不是指令。
bot 照着卡片 prompt 干活；如果卡片 prompt 自己写死了一套流程（比如「跑 localtask pending
→ 派 worker」），插件发的 `prompt` 就只是被引用的资料，看起来像没用上。

**卡片 prompt 怎么写**：有**两种配法**，各写清做法与代价，按自己的取舍选
（完整口径见 [orca-bot-guide.md §5.2](orca-bot-guide.md#52-卡片-prompt-才是指令body-只是资料)）。

**配法 A：卡片 prompt 写成薄壳，把决定权交给插件的 `prompt`**（触发规则里只引用 prompt 字段）

```powershell
# 只把消息体里的 prompt 引给 bot（避免 4096 字符截断落在 pending/cwds 上）
orca automations edit "<automation-id>" --on "webhook.call pick=body.prompt"
```

卡片 prompt 写成「以下面引用的 prompt 为准」的薄壳，例如：

```text
owner 点了「领取任务」。消息体里引用的就是待领取清单与命令清单，以它为准：
按清单里每个可领任务的 cwd 各派一个 worker；worker 自己跑
`nx-kv localtask get --cwd "<目录>"` 拿运行时交付原文，干完 `done --summary`。
同一主题已有 worker 在跑就跳过。在本对话报告派了哪些、跳过了哪些及原因。
```

- **好处**：插件升级（提示词、命令清单、预算策略）→ 卡片不用改，流程自动跟上。
- **代价**：卡片 prompt 自己不写流程，全靠插件那份 `prompt` 撑住；
  且要改 `--on`，**改 `--on` 可能重新生成 hook 或它的 key → owner 必须重新 Copy URL 粘回插件设置页**。

**配法 B：卡片自己写流程**（触发规则保持 `--on "webhook.call"`，不写 `pick=`），
卡片 prompt 里完整写清「跑 pending → 派 worker → 收尾」。

- **好处**：卡片自己控制，插件版本变动不影响它；建卡时的默认 `--on` 就是它，不用改触发规则。
- **代价**：流程写两遍，插件那边改了这边会漂；4096 字符的截断点可能落在清单上，
  卡片得自己处理「消息体被截了怎么办」。

> ⚠️ **改 `--on` 的代价（两种配法通用）**：改触发规则可能重新生成 hook 或它的 key，
> owner 需要**重新 Copy URL** 粘回插件设置页 —— 只有 owner 能拿到 URL。
> 所以别随手改 `--on`；已有的卡片保持现状即可，URL 失效时由 owner 重新贴一次。
>
> 卡片 prompt 不要写死「只动这个仓库」这类限制——任务可能跨目录/跨兄弟仓。

## 别的 bot 怎么用：操作指南（orca-bot-guide.md）

插件说明书是本文；**`orca-bot-guide.md` 是给别的 Orca 主机上的 bot 看的操作手册**——
「你的机器上要怎么装、怎么接 webhook、怎么按 nx-kv 队列派工、坏了怎么查」。

它面向的是「一个刚接手这套东西的 bot」：读完一份文档就能跑通
nx-kv 队列 + 本插件的完整闭环，不用来读本仓库的源码。

- **[orca-bot-guide.md](orca-bot-guide.md)** —— 三分钟上手、派工 SOP、初始化清单、
  Webhook 与 Orca 自动化卡片的完整配置（`where=` / `contains=` / `pick=` 语法）、
  命令速查、故障排查、**定向 vs 全量 payload 分流**。
- **[init-prompt.md](init-prompt.md)** —— 同一套东西的**可粘贴版**：整段粘给一台新主机上的 bot，
  它照着做就能把整套装好。设置页第一张卡片「提示词」点「复制」就能拿到。
- 内容上不重复本文：插件的内部细节（消息体字段、设置页每块干什么、宿主地址发现）
  仍在本文，两边互相指路。

本文件、`orca-bot-guide.md`、`init-prompt.md` 都随 npm 包分发
（见 `package.json` 的 `files`），所以从 npm 装插件的机器上也能直接读到，不用再 clone 仓库。

## 灵魂正本在仓库里，不随 npm 包分发（SOUL.md）

webhook 唤醒的 bot（如 Orca 的 `nx-kv-claim`）需要一套领取流程 + 命令速查 + 记忆协议，
这就是 bot 的「灵魂」。**`SOUL.md` 是灵魂正本，留在本仓库根目录**，随仓库版本演进；
它**不在 npm 包里**（`files` 里没有它）。

从 npm 装插件时怎么拿到灵魂：

```powershell
# 方式一：让插件从 GitHub 装（clone 下来的是完整仓库，根目录有 SOUL.md）
nx-kv plugin add github:On-DevPlan/nx-kv-ade

# 方式二：直接 clone 仓库，读根目录的 SOUL.md
git clone https://github.com/On-DevPlan/nx-kv-ade
```

- **Orca 端薄指针**：bot 家目录的 `SOUL.md` 写清正本在哪（源码 clone 的路径），
  每次唤醒先读正本、以正本为准。
- **手头没有源码 clone**（只从 npm 装了插件）：家目录的 `SOUL.md` 就直接写流程要点，
  或者用 `init-prompt.md` 第 8 节「以后每次被唤醒，按什么流程派工」作最小流程。
- webhook payload 是 `{prompt, message, action, source, at, pending, cwds}`——**无点击上下文**
  （bot 一次接多个任务并行跑，定向领取没意义），但 `prompt` 里带着待领取清单的原文；
  灵魂里写的是「照清单派 worker + worker 自己 get 拿运行时交付原文」的语义。

## 开发

```powershell
pnpm install
pnpm build      # tsc 类型检查 / 声明 + 打包 server（单文件 ESM）与 client（IIFE）
pnpm test       # node:test + tsx：webhook 触发逻辑 + 插件 RPC
pnpm dev        # = nx-kv plugin dev .：隔离存储 + 插件页 + RPC + 热刷新
pnpm dev:check  # = nx-kv plugin dev . --check：清单 / 产物 / 加载 / RPC 契约检查
```

插件只依赖宿主提供的 `nx-kv/plugin-sdk` 与 `nx-kv/plugin-sdk/client`
（插件生命周期 / UI 类型），构建期从 npm 安装宿主包，构建时会被内联进产物，
所以发布出去的包不依赖宿主版本，运行期只要求宿主 API 版本匹配（`nxkv.api = "^1"`）。

本地联调宿主未发布的新改动时，可临时改成 `file:` 依赖指向宿主仓库：

```json
{ "devDependencies": { "nx-kv": "file:../nx-kv" } }
```

此时宿主仓库需先构建 SDK（`cd ..\nx-kv` → `pnpm run build:packages`），再回到本仓库安装。

### 宿主契约：`toolbar` 生命周期点

宿主的 SDK 类型改动可能还没发布到 npm，所以本仓库在 `src/server/types.ts` 里
**按契约原样补了一份** `PluginToolbarAction`（不因为类型缺失就改契约）：

```ts
export interface PluginToolbarAction {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  scopes: Array<'topic' | 'task'>;
  rpc: string;
}
```

运行时以对象形状为准。宿主点击时 `POST /api/plugins/rpc`，
参数 `{ pluginId, method, params: {}, ctx }`，`method` 就是声明里的 `rpc`；
RPC 返回 `{ message }` 时宿主 toast 这段文案，抛错时 toast 错误信息。

## 目录

```
assets/icon.svg        插件图标（包内 SVG，宿主按 /plugins/ade/assets/icon.svg 发）
scripts/               构建后处理：复制图标 + 断言产物不引用宿主包
src/client/            UI 半侧：设置页 + 侧栏条目注册（IIFE）
src/server/            服务半侧：toolbar 声明、claim RPC、提示词列表 RPC、存储（单文件 ESM）
tests/                 node:test 用例（webhook 触发 + 插件 RPC + 提示词列表）
SOUL.md                bot 灵魂正本（只在仓库里，不随 npm 包分发）：领取流程/命令速查/记忆协议
orca-bot-guide.md      给别的 Orca 主机上的 bot 的操作手册：怎么用 nx-kv + 怎么接 webhook
init-prompt.md         初始化提示词（可粘贴给别的 bot 的一整段话）+ 指向操作手册
```

## License

MIT
