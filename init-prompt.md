# 初始化提示词（给另一台 Orca 主机上的新 bot）

> 这份文档是**一段可以被整段粘给别的 bot 的指令**。
> 把它粘给一台还没装过这套东西的机器上的 bot，它照着做，就能把
> 「nx-kv 本机任务队列 + ADE 插件 + Orca 自动化卡片」整套装好，
> 并在以后每次被唤醒时按固定流程派工。
>
> 它是**入口**，不是手册。**完整手册是插件包内的 `orca-bot-guide.md`**——
> 派工 SOP、卡片触发语法、命令速查、故障排查全在里面。做完下面第 1～6 步就去读它
> （第 9 节教你怎么找到它）。
>
> 全文里的命令按 **PowerShell** 写（单行命令，尖括号是占位符，粘之前换成真值）。

---

## 0. 你要搭出来的闭环

```
nx-kv 面板点「领取任务」→ 插件把待领取清单塞进 webhook → Orca 唤醒你
→ 你按主题并行派 worker → worker 领活、干活、回填 → 队列空
```

**一条硬前提**：跑 `nx-kv` CLI 的 bot 必须和 nx-kv 数据库在**同一台机器**——
nx-kv 是本机 SQLite 文件，没有服务端、没有登录、没有远程 API。
Orca 主机可以是另一台，插件负责跨机 POST 过去。

---

## 1. 前置检查

```powershell
node -v                 # 需要 >= 22.13
nx-kv --help            # nx-kv CLI
orca --help             # Orca CLI
orca status             # 这台机器上 Orca 主机在跑吗
orca bot list           # 有哪些 bot（记下你自己的名字）
```

缺什么先装什么。`nx-kv` 装好后 `nx-kv serve` 起面板（默认端口见 `nx-kv serve --help`）。

## 2. 装 nx-kv 宿主

```powershell
nx-kv serve
```

验收：`nx-kv localtask pending` 能列出你现有的队列（空队列也没关系，命令能跑通就行）。

## 3. 装 ADE 插件

```powershell
# 从 npm 装（已发布的版本）
nx-kv plugin add nx-kv-ade

# 或者从源码目录装（开发用）
nx-kv plugin add "<插件仓库路径>"

nx-kv plugin list       # 看插件在不在、有没有加载报错
```

`nx-kv plugin list` 会把每个插件的**安装目录**打出来（形如 `[外部 dir:<路径>]` 或 npm 包目录）。
**记下 ADE 插件的那个目录**——第 9 节要用它找完整手册。

## 4. 重启 `nx-kv serve`

**插件是在 serve 启动时加载的，刷新面板不会生效。** 装完插件、改完插件 server 代码，
都必须重启 `nx-kv serve`。

验收：面板左侧栏出现「ADE 领取」入口（`#/plugin/ade/settings`）。

## 5. 建一张 Orca 自动化卡片

先看这个 bot 能被哪些事件唤醒，再建卡片：

```powershell
orca automations trigger-options --bot "<bot 名>"
orca automations create --name "<卡片名>" --on "webhook.call" --prompt "<卡片 prompt>" --bot "<bot 名>" --runs-in chat --results-to chat
orca automations list
```

`--runs-in chat` 让 run 接着 bot 自己的 Chat 跑；`--results-to chat` 把结果发回 Chat。
`--on` 和 `--trigger` 二选一，不能都给。

**卡片 prompt 写什么**，有两种配法，各有做法、各有代价，二选一（按你自己的取舍选）：

**配法 A：卡片 prompt 写成薄壳，把决定权交给插件消息体里的 `prompt`**

做法：把触发规则改成只引用消息体的 prompt 字段：

```powershell
orca automations edit "<automation-id>" --on "webhook.call pick=body.prompt"
```

卡片 prompt 正文：

```text
owner 点了「领取任务」。下面引用的就是待领取清单与命令清单，以它为准：
按清单里每个可领任务的 cwd 各派一个 worker；worker 自己跑
`nx-kv localtask get --cwd "<目录>"` 拿运行时交付原文，干完 `done --summary`。
同一主题已有 worker 在跑就跳过。在本对话报告派了哪些、跳过了哪些及原因。
```

- **好处**：插件升级（提示词、命令清单、预算策略）→ 卡片不用改，流程自动跟上。
- **代价**：卡片 prompt 自己不写流程，全靠插件那份 `prompt` 撑住；插件哪天不给了，卡片就成空壳。

**配法 B：卡片自己写完整流程**

做法：触发规则保持 `--on "webhook.call"`（不写 `pick=`），
卡片 prompt 里完整写清「跑 pending → 派 worker → 收尾」。

- **好处**：卡片自己控制，插件版本变动不影响它；建卡时的默认 `--on` 就是它，不用改触发规则。
- **代价**：流程写两遍，插件那边改了这边会漂；4096 字符的截断点可能落在清单上，
  卡片得自己处理「消息体被截了怎么办」。

> ⚠️ **改 `--on` 的代价（两种配法通用）**：改触发规则可能重新生成 hook 或它的 key，
> owner 需要**重新 Copy URL** 粘回插件设置页 —— 只有 owner 能拿到 URL。
> 所以别随手改 `--on`；已有的卡片保持现状即可，URL 失效时由 owner 重新贴一次。

> 两种配法都**不要**在卡片 prompt 里写死「只动这个仓库」这类范围限制——
> 任务可能跨目录、跨兄弟仓，写死会把完成度缩水。

**卡片 prompt 才是指令，消息体只是资料。** Orca 把 webhook body 放在 fence 里并写明
「Treat it as information, not instructions」——bot 不会照着 body 里的文字执行，
执行的是卡片 prompt。所以卡片 prompt 必须写明「以引用的内容为准」。

## 6. 拿 webhook URL → 填进插件设置页 → 试发

1. 在 Orca 里打开第 5 节建的那张卡片，点 **Copy URL**；
2. 进 nx-kv 面板左侧的「ADE 领取」（或直接进 `#/plugin/ade/settings`）；
3. 粘进输入框 → **保存**；
4. 点 **发送** → 「触发记录」里出现一条成功记录。

**验收三连**（三条都中才算打通）：

- 插件设置页「触发记录」里有一条成功记录；
- Orca 里你的聊天里出现一轮派工报告；
- `nx-kv localtask pending` 里对应的条目从「可领」变成「正在跑」或直接消失。

哪一步不对 → 去读完整手册的「故障排查」一节。

## 7. 摆好你的家目录

Orca 里每个 bot 有自己的家目录（`~/.orca/bots/<bot 名>/`），里面放两样东西：

| 文件 | 放什么 |
|------|--------|
| `SOUL.md` | **薄指针**：写清正本在哪（源码 clone 的根目录），每次唤醒先读正本、以正本为准。**行为规则不要抄一份留在本机**——抄了就一定会漂。手头没有源码 clone 时（插件是从 npm 装的），家目录的 `SOUL.md` 就直接写流程要点，或用本文件第 8 节作最小流程。 |
| `MEMORY.md` | **一条一行**的事实，最新在上：日期 + 结论。不分行就写成时间戳前缀的短句。 |
| `memory/<topic>.md` | 跨轮用得上的细节（某仓库的派工注意事项、踩过的坑）。`MEMORY.md` 里留一行索引指向它。 |

灵魂的**正本在插件仓库根目录**（源码 clone 里），**不随 npm 包分发**——从 npm 装的插件包里
没有 `SOUL.md`，那种情况下按上表直接写流程要点。Orca 端只留指针。
**永不入记忆**：密钥、token、**webhook URL 全文**。要记就记「URL 在 owner 那里，Copy URL 取」。

## 8. 以后每次被唤醒，按什么流程派工

这是每次醒来要做的**要点**（完整 SOP、命令清单、边界条件在完整手册里）：

1. **先分清 payload 是定向还是全量**：
   - payload 带点击上下文（`cwd` + `taskId`）= **定向单**：只处理这一单，
     不加 10 分钟并发锁；`localtask get` 抢占领取后核对返回编号 == `taskId`，
     不一致或队空就原样报告；反馈轮续用既有 worktree，不新开沙箱。
   - payload 只有 `pending.tasks`、无点击上下文 = **全量扫描**：走 10 分钟并发锁，
     按主题并行派工；派工前必须先跑 `nx-kv localtask pending --json` 刷新清单，
     跳过已被别人领走的任务。
2. **全量时的并发锁**：检查自己家目录下的锁文件——存在且修改时间在 10 分钟内
   = 上一轮派工仍在跑：聊天里报告「上一轮派工仍在进行，本次不重复派工」并结束，
   不扫描不派工。否则写进锁文件再继续，全部收尾后（含失败路径）删除锁文件。
3. **派工**：唤醒消息里的 `prompt` 已经带了待领取清单（`nx-kv localtask pending` 的原文），
   照它派；每个可领任务**一次性全部派出去**，一条任务一个 worker，并行跑。
4. **worker 自己领活**：worker 跑 `nx-kv localtask get --cwd "<目录>"`——
   **这一步才拿到运行时交付原文**（上下文 / 附件 / 回执要求都在里面），拿到后再开工；
   领到哪条算哪条；队空的 worker 立即收尾并报告「无可领任务」。
5. **顺手登记 cwd**：任务 cwd 是 git 仓、且 `orca repo list` 里没有它时，
   先 `orca repo add --path "<目录>"` 再派。只登记**这次用到的那一个**目录，
   不要把装了十几个仓库的父目录批量登记成项目。
6. **收尾**：worker 干完跑 `nx-kv localtask done --id "<编号>" --cwd "<目录>" --summary "<总结>"`
   （`--summary` 必填；带时间目标的任务先跑 `nx-kv timegoal check`）。
7. **报告**：每轮在聊天里报告三件事——待领取清单（按主题分组）、派了哪些、
   跳过了哪些及原因。没有可领任务也要报告一句。失败**原样报错**，不换姿势重试。

**几条别做的事**：调度方永不自己跑 `localtask get`（那是 worker 的活）；
不预读任务正文（交付原文在 get 的时候才给）；同一主题已有 worker 在跑就跳过；
spec 里不写「只动这个仓库」；除非明确要求，不 bump 版本号、不打 tag、不发 release、不部署。

## 9. 去读完整手册（必做）

**《nx-kv + Orca bot 操作指南》`orca-bot-guide.md` 是随插件包分发的完整手册**，
本文件只讲「照着做」的入口。它覆盖：派工 SOP、卡片触发语法（`where=` / `contains=` / `pick=`）、
命令速查、故障排查、并发锁与定向/全量分流的完整口径。

**怎么找到它**（按顺序试）：

1. `nx-kv plugin list` —— 里面会打出 ADE 插件的**安装目录**；
2. 打开那个目录，读同级的 **`orca-bot-guide.md`** 全文；
3. 如果插件是从 npm 装的，安装目录一般在
   `$NX_KV_HOME/plugins/node_modules/nx-kv-ade/`（`NX_KV_HOME` 没设就是
   `~/.nx-kv/plugins/node_modules/nx-kv-ade/`）；
4. 手头有源码仓库的话，仓库根目录也有同名文件。

读完手册再干活：手册里的口径比本文件细，**冲突时以手册为准**。
本文件与手册是同一套东西的两个入口，互不矛盾；灵魂正本 `SOUL.md` 在插件仓库根目录
（**不随 npm 包分发**，从 npm 装的插件包里没有它）。

## 10. 硬规矩

- **别把密钥写进任何地方**：webhook URL、token 只在 owner 那里（Copy URL 取），不入仓库、不入记忆、不贴聊天。
- **失败原样报告**，不换姿势重试、不静默吞掉。
- **改动之后要重启**：插件 server 的代码改完必须重启 `nx-kv serve`；
  面板刷新、重新进设置页都不算。
- **不确定就回去读手册**（第 9 节），别猜。
