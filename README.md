# AgileCampus 敏捷校园 — 盘古驱动的开放多智能体校园协同平台

[![CI](https://github.com/Rylin512/agilecampus-hw/actions/workflows/ci.yml/badge.svg)](https://github.com/Rylin512/agilecampus-hw/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Drizzle](https://img.shields.io/badge/ORM-Drizzle-C5F74F?logo=drizzle&logoColor=black)
![Vitest](https://img.shields.io/badge/Test-Vitest-6E9F18?logo=vitest&logoColor=white)
![Node](https://img.shields.io/badge/Node-24-5FA04E?logo=nodedotjs&logoColor=white)
![Gate](https://img.shields.io/badge/main-受PR+CI保护-2ea44f)

**面向高校实验室、大创与竞赛团队的开放多智能体校园协同平台**：以华为云 MaaS 盘古大模型为大脑，在完整项目管理底座（团队、看板、在线文档、消息、资源库、审批、资源占用、活跃度欢迎页）之上，构建「幽灵看板预演 → 6 维确定性防幻觉护栏 → 人工拍板 → 30 秒原子回滚 → SKILL.md 知识沉淀」的安全闭环，并通过原生 MCP 与双向 Webhook 把外部 Agent 接入同一套治理流水线。

AgileCampus 把「团队协作」拆成一组可独立演进的领域模块：`src/lib` 承担全部业务规则，`src/app` 只做路由编排与渲染，`src/db` 用 Drizzle 描述 47 张表。站内 AI 助手不是旁挂聊天框，而是复用同一批领域函数的工具层——只读工具直接返回数据，写工具一律产出草案卡，确认后落库；来自盘古守望、外部 MCP 与群聊听诊的写操作则先成为待拍板「幽灵提案」，通过 6 维纯数据库护栏与盘古复核后，由人类在项目看板或群聊中确认执行。

> **本仓库说明**：这是华为 ICT 大赛作品对应的 AgileCampus 开发副本（默认分支 `main`，创新集成分支 `feat/ict-innovation`），上游为 [`hch-Jack/agilecampus`](https://github.com/hch-Jack/agilecampus)。代码主体来自上游，本副本重点新增了盘古模型接入、幽灵看板与防幻觉治理、MCP / 双向 Webhook 开放协议、项目 Skill 资产化、免注册体验模式与新手教程等能力。

## 目录

- [项目简介](#项目简介)
- [功能特性](#功能特性)
- [系统架构](#系统架构)
- [快速开始](#快速开始)
- [使用说明](#使用说明)
- [项目结构](#项目结构)
- [开发检查与 CI](#开发检查与-ci)
- [分支保护与协作流程](#分支保护与协作流程)
- [常见问题](#常见问题)
- [已知限制](#已知限制)
- [路线图](#路线图)
- [安全说明](#安全说明)
- [贡献](#贡献)
- [说明与许可](#说明与许可)

## 项目简介

这是一套「能真用起来」的课程 / 实验室多智能体协同系统，而不是静态原型：

- **完整的校园协作闭环**：注册选身份（teacher / student）→ 建团队 → 拉成员 → 建项目 → 里程碑与任务 → 看板拖拽 → 甘特 / 燃尽 / 贡献度 / 流程图 / 关系图 / 附件中心复盘；资源库与消息中心提供右键菜单、复制/粘贴、转发与删除；全链路落在 PostgreSQL 里。
- **盘古驱动的安全治理**：站内助手拟草案、确认后落库；盘古自治守望在延期/完成审批时生成复核提案；外部 MCP 与群聊听诊提案先过 6 维确定性防幻觉护栏，再在幽灵看板或群聊确认卡上由人类拍板，落库后 30 秒内可原子回滚。
- **开放多智能体接入**：原生 MCP 网关（Streamable HTTP / JSON-RPC）开放工具目录、项目快照、项目 `SKILL.md` 与内置工作流；支持读取任务附件、下载资源库文件与项目 Skill 原文；个人访问令牌支持「幽灵审阅 / 直写」策略与 5 域权限；外部自治 Bot 通过 HMAC-SHA256 双向 Webhook 与站内互通。
- **知识资产沉淀**：群聊口头分工可一键上看板，团队共识可批准为个人 Skill 并自动追加至团队资源库的项目 `SKILL.md`，支持盘古 AI 归纳精简与行级 Diff 预览，并可通过 MCP 资源模板提供给外部智能体读取。
- **体验与引导**：欢迎页以 15 周活跃热力图与「今日聚焦 / 进行中项目」左右双翼呈现个人协作近况；支持一键免注册体验 5 小时（Cookie 凭证、数据隔离、到期自动清理、可转正式账号），自动预置示例团队/项目/群聊/私信/幽灵卡片/审批/多类型资源库文件，并配套完整版（75 步）与快速版（27 步）新手教程。
- **可交付形态与质量门禁**：本地一条 `docker compose up -d` 起步；生产用 `docker-compose.prod.yml` 起 `db + migrate + app` 三服务；CI 在 `main` 与 `feat/ict-innovation` 上执行 `lint` / `test` / `build`。

## 功能特性

| 能力 | 说明 |
|---|---|
| 团队与角色权限 | 创建 / 加入 / 解散团队；admin、teacher、student 三级角色，另按人授予「审核任务完成 / 审核资源占用 / 审核结题验收 / 项目看板置顶」四项团队权限；末位 admin 不可降级，退出须指定继任者 |
| 站内私信 | QQ 式消息栏：按用户名精确找人开聊，点对点收发消息与文件（单文件 ≤1GB），未读角标与已读标记；支持右键复制、转发、删除自己发送的消息与附件下载 |
| 群聊与群文件 | 建群、群邀请、群文件面板与多类型消息；群文件可预览/下载，并选择「实时跟进 / 仅当前版本」同步到个人或团队资源库；群消息支持右键转发与删除 |
| 群聊潜伏听诊 | 群消息发送后非阻塞触发盘古听诊：识别明确分工生成建任务幽灵提案（气泡下方极简确认条），识别团队共识生成 Skill 草稿确认卡，不刷屏、不擅自落库 |
| 项目与任务 | 里程碑 + 拖拽看板 + 任务增强（描述、完成情况、起止日、后置任务依赖、附件、自定义属性与任务数据库视图）；后置任务拒绝直接与间接成环 |
| 跨项目总览与可视化 | `/projects` 跨团队项目总览；项目内时间线甘特（逾期标红、今日线）、燃尽图、成员贡献度、依赖流程图与关系图、项目附件中心 |
| 双作用域任务置顶 | 工作台个人置顶（仅自己可见，`user_task_pins`）与项目看板团队置顶（`tasks.pinned_at`，受「项目看板置顶」权限控制）互相独立 |
| 欢迎页与活跃度双翼 | 左翼 15 周（105 天）协作活跃热力图：按主任务 +4 / 子任务 +2 / 推进与审批拍板 +2 / 附件资源库与 SKILL +2 / 评论群聊 +1（每日封顶 3 分）聚合 5 档色阶，悬停查看日期、活跃分与产出摘要，并展示连续活跃天数；右翼支持「今日聚焦 Top 3 / 进行中项目进度」切换，带待拍板提案与待我审批微角标；浅色与暗夜双主题适配 |
| 自定义工作台与日程 | 卡片化工作台支持拖动 / 缩放 / 网格吸附 / 增删 / 恢复默认、按用户保存布局；日程卡片与月历日详情展示任务官方具体起止时间与个人计划排期 |
| 审批与结题验收 | 任务完成审批（按任务 `requireApproval` 开关）、资源占用申请审批、项目结题验收申请/直接结题；结果进入系统消息，审批人可在工作台、消息页、项目/任务页处理 |
| 团队资源占用 | 团队成员登记服务器 / 算力 / 设备占用与起止时间，按成员与资源统计用时；无审核权成员登记自动进入审批流，有权限者登记即生效 |
| 资源库与右键菜单 | 个人库与团队库：默认按来源分文件夹，支持目录层级、搜索/类型筛选/排序、预览、在线编辑、版本历史与恢复、复制/移动/重命名/删除、操作日志；文件/文件夹采用资源管理器式右键菜单（预览、下载、复制/粘贴、跨库粘贴、删除、查看属性），空白区域右键可新建/上传/粘贴；自动汇总任务附件、私信、群文件、助手生成文件与手动上传 |
| 项目 Skill 资产化 | 每个项目在团队资源库「项目 Skill」文件夹维护标准 `<团队>-<项目>-SKILL.md`；批准的群聊共识自动追加；支持查看快照、历史版本、在线编辑与盘古 AI 归纳精简（新旧行级 Diff 后确认落库）；外部智能体可通过 MCP 工具或资源模板 `agilecampus://project/<id>/skill.md` 读取 |
| 在线文档 | 个人与团队文档在线编辑，带保存版本、锁与实时同步（SuperDoc 渲染，文本 / Word `.docx` / 表格 / PPT `.pptx` 在线编辑与导出） |
| AI 助手（2 层极简顶栏） | 右侧浮窗 / 独立整页 `/assistant` 双模式；顶部压减为主控栏 + 单行项目上下文，历史对话与生成文件使用互斥浮层收纳不挤压聊天流；历史对话支持「按项目 / 按分类 / 消息标签」三视角并按 `context_project_id` 持久化项目归属；生成文件角标与跨会话文件浮层；支持项目上下文、输入框粘贴/拖拽图片、自动增高、输入法回车保护、多会话与个人上下文、记忆导入导出 |
| 两段式写操作 | 站内助手的建任务、改排期、发消息、转发、建群、邀请、登记资源占用、增删标签、建团入团等全部先出确认卡，卡片可改字段、移除成员或附件，确认后才落库 |
| 个人技能与消息标签 | 内置技能 + 导入/手写自定义技能（支持 Claude `SKILL.md` / Markdown / JSON 提示词包），技能仅属于个人助手；助手回复支持私有消息标签，可在历史浮层按标签检索并跳转定位 |
| 幽灵看板与自治提案 | 统一 `ai_proposals` 提案表承载 `bot_watch`（盘古守望）、`mcp_external`（外部 MCP）、`chat_ambient`（群聊听诊）三类来源；项目看板幽灵卡片、群聊交互确认卡与气泡挂载条实时同步（SSE），悬停联动高亮受影响任务，6 维护栏硬拦截/预警，落库后 30 秒原子回滚 |
| 盘古自治守望与监理 | 任务延期或提交完成审批时异步生成救火/复核提案；外部 MCP 提案由盘古监理官旁路复核（approved / flagged / skipped）；模型异常有确定性规则兜底，不阻断主流程 |
| 个人访问令牌治理 | 令牌明文只在生成时返回一次，库中仅存 sha256；支持「幽灵审阅 / 直写」执行模式与 5 域权限（`read` / `task:write` / `resource:write` / `library:write` / `destructive`）；幽灵审阅下高危操作永不放行 |
| 原生 MCP 网关 | `/api/mcp` 以 Streamable HTTP 提供 JSON-RPC（initialize / ping / tools/list / tools/call / resources/list / resources/templates/list / resources/read / prompts/list / prompts/get）；除全平台动作工具外，开放任务附件列表/下载、资源库文件下载、项目 `SKILL.md` 读取等只读能力，`/api/mcp/sandbox` 支持登录用户现场试跑幽灵模式 |
| 外部 Bot 双向 Webhook | `/api/webhooks/external-agents` 支持外部自治 Bot 入站提交提案与审批回调（可选 HMAC-SHA256 验签），出站以标准事件包推送 `proposal.created` / `proposal.decided`，兼容 Grok Bot / OpenAI Dots / Meta Muse 等 |
| 助手写入 API | `/api/agent/*` 与 `/api/agent/actions` 供 Claude Code 等以本人身份读写全平台动作，行为与 REST 契约保持兼容 |
| 免注册体验模式 | 登录页一键创建 5 小时体验账号：签名 Cookie 免密进入、与正式账号数据完全隔离、到期自动清理全部数据与附件、可随时补全信息转正式账号；自动预置示例团队/项目/任务/群聊/私聊/幽灵卡片/资源占用/待办审批/多类型资源库文件/项目 Skill/技能与令牌示例 |
| 新手教程 | 首次登录可选完整版（75 步）、快速版（27 步）或跳过；driver.js 逐页高亮讲解核心协同、日程、幽灵治理、群聊听诊、右键菜单、MCP、多渠道消息推送、资源库与助手，可随时从设置菜单重新打开 |
| 动态流与通知 | 工作台、项目页、任务页的最新记录逐条可删（成员删除仅隐藏自己视图，管理员删除对所有人生效）；飞书 OAuth 绑定与消息卡片提醒；定时提醒与体验账号清理均有内置/外部触发入口 |
| 双主题与 BrandLogo | 浅色 Soft-UI 与暗夜玻璃（Night Glass）两套完整设计系统，支持站内切换；全站纯矢量双主题 BrandLogo 与 Favicon 自适应 |
| 移动端适配 | 手机端统计卡并排、卡片超长限高内滚、任务看板横向可滑动与吸附；欢迎页左右双翼与主时钟按小屏适配 |

## 系统架构

```mermaid
flowchart TD
    subgraph CLIENT["接入端"]
        BROWSER["浏览器<br/>欢迎页 / App Router RSC / Server Actions"]
        ASSISTANT["站内 AI 助手<br/>2 层顶栏 · 历史/文件浮层 · 右侧浮窗或整页 /assistant"]
        MCP_CLIENT["外部执行 Agent<br/>Claude Code / Cursor / OpenCode"]
        EXT_BOT["外部自治 Bot<br/>Grok Bot / Dots / Muse"]
        GUEST["免注册体验账号<br/>Cookie 凭证 · 5 小时"]
        CRON["宿主 crontab / 内置调度器"]
    end

    subgraph GATEWAY["协议与治理网关"]
        TOKEN["Personal API Token 治理<br/>ghost_review / direct · 5 域 scopes"]
        MCP["/api/mcp · /api/mcp/sandbox<br/>JSON-RPC · tools / resources / prompts"]
        DOWNLOAD["Bearer 下载路由<br/>任务附件 / 资源库版本 / SKILL.md"]
        WEBHOOK["/api/webhooks/external-agents<br/>入站提案 · 出站事件 HMAC-SHA256"]
        PROPOSAL["src/lib/proposals<br/>submitProposal 统一提案流水线"]
        GUARD["6 维确定性防幻觉护栏<br/>实体 · DAG · 时间窗 · 乐观锁 · 负载 · 权限"]
        PANGU["华为云 MaaS 盘古<br/>自治守望 · 监理复核 · 群聊听诊 · AI 归纳"]
        SSE["/api/projects/[projectId]/events<br/>SSE 实时推送"]
        DECIDE["/api/proposals/[proposalId]/decide<br/>commit / reject / rollback"]
    end

    subgraph APP["应用与领域层"]
        RSC["Server Components<br/>src/app/**/page.tsx"]
        ACT["Server Actions"]
        LIB["src/lib 领域模块<br/>任务 · 项目 · 团队 · 审批 · 消息 · 资源 · 文档"]
        AGENT["src/lib/agent<br/>orchestrator · tools · commit · vision · conversation"]
        SKILL["资源库 & 项目 SKILL.md<br/>版本 · 群文件同步 · AI 归纳精简"]
        DOCS["在线文档 / SuperDoc<br/>锁 · 版本历史 · 另存为"]
        WELCOME["欢迎页数据聚合<br/>15 周活跃度 · 今日聚焦 · 进行中项目"]
        LIFECYCLE["体验账号生命周期<br/>创建 · Cookie 恢复 · 清理 · 转正"]
    end

    subgraph DATA["数据与文件层"]
        SCHEMA["src/db/schema.ts<br/>Drizzle ORM · 47 张表"]
        PG[("PostgreSQL 16")]
        BLOB["附件 / 文档落盘<br/>UPLOAD_DIR · storageKey"]
    end

    BROWSER --> RSC
    BROWSER --> ACT
    GUEST --> RSC
    ASSISTANT --> AGENT
    MCP_CLIENT --> TOKEN --> MCP
    MCP --> DOWNLOAD
    EXT_BOT --> WEBHOOK
    MCP --> PROPOSAL
    WEBHOOK --> PROPOSAL
    PANGU --> PROPOSAL
    PROPOSAL --> GUARD --> PG
    PROPOSAL --> SSE --> BROWSER
    PROPOSAL --> DECIDE --> LIB
    DECIDE --> PANGU
    RSC --> WELCOME --> LIB
    RSC --> LIB
    ACT --> LIB
    RSC --> AGENT
    AGENT --> LIB
    AGENT --> PANGU
    LIB --> SCHEMA --> PG
    LIB --> SKILL --> BLOB
    LIB --> DOCS --> BLOB
    LIB <--> PANGU
    LIB --> LIFECYCLE --> PG
    CRON --> LIFECYCLE
    LIB <--> FS["飞书开放平台<br/>OAuth · 消息卡片"]
```

请求进入 `src/app` 的页面或 route handler 后，很快下沉到 `src/lib`：权限判定（`team-permissions`、`getProjectForUser`）、业务规则（`task`、`project`、`dm`、`group-chat`、`approval`、`library`、`proposals`）以及时间换算（`time`、`dbTimestamp`）都在这一层，`src/app` 只负责取数与渲染。

### 五条主链路

1. **站内协作链路**：RSC / Server Actions → `src/lib` → Drizzle → PostgreSQL；附件与文档正文走 `blob-store` 落盘，库里只存元数据与 `storageKey`；欢迎页由服务端并行聚合任务、审批、活跃度热力图、今日聚焦与进行中项目数据。
2. **站内 AI 助手链路**：`/api/chat` → `orchestrator`（工具循环，上限 8 步）→ `tools`：只读工具直接查询 lib，写工具仅产出草案对象；前端确认后由 `/api/chat/commit` 重校权限再调用 lib 写入口。个人会话按 `ownerId` 隔离，可通过 `context_project_id` 持久化项目归属；支持粘贴图片与视觉模型接入点。
3. **开放 MCP / 外部智能体链路**：外部 MCP 客户端或沙盒携带个人令牌 → `token → policy → tools/resources/prompts` 鉴权与权限域校验 → 只读工具直接查询 lib；写工具在幽灵模式下经 `submitProposal` 转提案；附件、资源库文件与项目 `SKILL.md` 按「轻文本直出 / 大文件与二进制返回同源 Bearer 下载地址」分流，由 `/api/agent/attachments/[attachmentId]` 与 `/api/agent/library/items/[itemId]/content` 执行 `read` scope 与库权限校验。
4. **自治提案治理链路（幽灵态）**：外部 MCP / Webhook / 盘古守望 / 群聊听诊统一调用 `submitProposal` → 6 维纯数据库护栏生成 `GuardrailReport` → 写入 `ai_proposals`（pending）→ SSE 推送到项目看板幽灵卡 / 群聊确认卡 → 人类 `commit / reject`；`commit` 先二次护栏与原子抢占，落库前拍摄任务快照，30 秒内可 `rollback`。批准 `create_skill_draft` 时还会创建个人 Skill 并追加至团队资源库的项目 `SKILL.md`。
5. **资源库与体验账号链路**：页面加载或主动同步时从任务附件、私信、群文件、助手生成文件汇总到个人/团队资源库并生成不可变版本；项目 Skill 通过 `library_source_links(project_skill)` 绑定到项目。体验账号通过签名 Cookie 建立短生命周期隔离数据池，由进程内定时器与 `/api/cron/guest-cleanup` 清理，转正式账号时保留全部数据。

### 关键模块

| 模块 | 职责 |
|---|---|
| `src/app` | 27 个页面 + 83 个 route handler；`(app)` 是登录后外壳（含助手面板、消息抽屉、常驻栏），`(auth)` 是登录/注册，`/welcome` 是落地页（活跃双翼），`/assistant` 是整页助手 |
| `src/components` | 58 个客户端组件：看板、任务详情、助手面板、草案卡、文件预览、工作台卡片、幽灵卡 / 护栏弹窗、群聊确认卡、通用右键菜单、转发弹窗、项目 Skill 弹窗等 |
| `src/db/schema.ts` | 47 张表与索引（含 `conversations.context_project_id`）；时间列统一由 `dbTimestamp` / `dbTimestampNow` 生成，按库会话时区换算 |
| `src/lib` | 85 个顶层领域模块 + `documents` / `library` / `agent` / `proposals` / `mcp` 子包 |
| `src/lib/proposals` | 自治提案公共契约、6 维护栏、盘古守望与监理复核、群聊听诊、SSE 事件总线、出站 Webhook、决策落库/回滚 |
| `src/lib/mcp` | 由平台动作注册表自动生成 MCP 工具目录、参数 Schema、项目快照 / 项目 SKILL 资源与提示词，以及 JSON-RPC 服务端 |
| `src/lib/library` | 资源库访问控制、汇总同步、版本管理、恢复/另存为、文件类型分类、项目 Skill 资产化、MCP 只读访问与 AI 归纳精简 |
| `src/lib/agent` | 36 个 AI 模块：`model`、`orchestrator`、`tools`、`commit`、`snapshot`、`memory`、`vision`、`conversation`、`message-tags`、`skill*`、文件生成等 |
| `src/lib/welcome-activity.ts` | 欢迎页 15 周活跃度查询与计分（主任务 / 子任务 / 流程 / 产出 / 协作去重） |
| `tests` | 134 个 Vitest 测试文件 + 共享夹具；`fileParallelism: false`，共用真实测试库并串行执行 |
| `docs/` | 设计文档、`docs/design-system.md`、技术债备案、Agent API 契约、项目实施记录 |

### 设计原则

- **提案先幽灵、落库可回滚**：AI 与外部 Agent 的写操作不直接改业务表；先过 6 维确定性护栏生成待拍板提案，人类确认才落库，落库快照支持 30 秒原子回滚。
- **两段式草稿铁律**：站内助手的写操作一律先草稿后确认；确认前不得声称「已发送 / 已创建」。
- **开放协议复用同一治理流水线**：MCP、双向 Webhook、盘古守望与群聊听诊最终都合流到 `submitProposal`，不存在绕过护栏的第二条写路径；只读下载与资源读取同样复用令牌 `read` scope 与 lib 权限校验。
- **身份只来自会话**：route handler 与 server action 的请求体没有身份字段，草案夹带的 `userId` 会被 lib 丢弃；外部调用走 `token → userId → policy → lib 权限校验`；下载链接要求同源 Bearer 令牌，绝不把令牌拼进 URL。
- **页面薄、lib 厚**：权限与不变量（末位 admin、依赖成环、版本并发、护栏校验）全部在 lib，测试直接测 lib。
- **时间显式换算**：无时区 `timestamp` 存钟面读数，读写一律经 `dbTimestamp`；新增时间列禁用 drizzle 原生 `timestamp()`；热力图按用户时区归日。
- **体验与正式隔离**：体验账号使用独立账号池与到期时间，清理只处理体验账号及其示例成员，转换正式账号时保留数据并迁移池归属。
- **测试打真库**：不 mock 数据库，测试库与 `.env.test` 指向同一实例，串行执行换取确定性。

## 快速开始

### 环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10/11、macOS、Linux（CI 用 `ubuntu-latest`） |
| Node.js | 24（CI 固定 `node-version: 24`；本地建议同版本） |
| 数据库 | PostgreSQL 16（本地由 `docker-compose.yml` 提供，首次启动自动建 dev 与 test 两库） |
| Docker | 本地跑库需要；已有 Postgres 16 也可直连 |
| AI 密钥 | `HUAWEI_MAAS_API_KEY`（可选 `HUAWEI_MAAS_BASE_URL` / `HUAWEI_MAAS_MODEL`，默认 `openpangu-2.1-pro`；`HUAWEI_MAAS_VISION=1` 启用视觉接入点） |
| 可选集成 | `EXTERNAL_AGENT_WEBHOOK_URL` / `EXTERNAL_AGENT_WEBHOOK_SECRET`（外部 Bot 双向 Webhook）、飞书应用配置 |
| 端口 | 默认 `3000`（可用 `npm run dev -- -p 3001` 改） |

### 步骤

```bash
git clone https://github.com/Rylin512/agilecampus-hw.git
cd agilecampus-hw

docker compose up -d          # 启动 Postgres 16（首次自动建 dev 与 test 两库）
cp .env.example .env          # 至少填 AUTH_SECRET（openssl rand -base64 32）与 DATABASE_URL
npm install                   # 含欢迎页的霞鹜文楷屏幕阅读字体依赖
npm run db:push               # 推送 schema 到开发库
npm run db:push:test          # 推送 schema 到测试库
npm run dev
```

> 从旧版本拉取最新 `feat/ict-innovation` 后，请执行一次 `npm install` 与 `npm run db:push`：最新分支新增可空列 `conversations.context_project_id` 与索引，属于非破坏性变更，不会清空原有数据。

打开 <http://localhost:3000>，可直接点击「免注册体验（5 小时）」进入预置示例环境，或注册正式账号（建团队时你就是 admin）。

> `scripts/init-test-db.sql` 只在 Postgres 数据卷**首次初始化**时执行。改过 init 脚本或测试库缺失时，`docker compose down -v` 重建数据卷再 `up`（会清空本地开发数据）。

### 跑测试

```bash
npm test        # = dotenv -e .env.test -- vitest run
```

测试需要 `.env.test`（本地自建、不入库）与已推过 schema 的测试库。CI 中由 workflow 自动准备；134 个测试文件串行执行，本地完整跑完通常需要数分钟。

## 使用说明

### 角色与权限

| 角色 | 主要权利 |
|---|---|
| `admin` | 团队全部管理动作与四项审核/置顶权限；创建项目、解散团队、管理成员、增删改团队标签、调整成员权限、结束他人的资源占用；末位 admin 不可降级/退出（须先指定继任者） |
| `teacher` / `student` | 团队内全部项目协作（建任务、留言、登记资源、使用助手、参与群聊/资源库）；审核任务完成 / 资源占用 / 结题验收 / 项目看板置顶四项权限默认按人勾选，由管理员在「权限管理」页授予，admin 天然拥有全部权限 |

### 主要路由

| 路由 | 说明 |
|---|---|
| `/welcome` | 欢迎页：主时钟、问候与统计胶囊；左翼近 15 周活跃热力图，右翼今日聚焦/进行中项目与待拍板/待审批微角标 |
| `/dashboard` | 工作台：自定义卡片布局、看板拖拽/项目筛选/个人置顶、日程与任务官方起止、待办审批、资源占用、摘要与动态 |
| `/teams`、`/teams/[teamId]/members` | 我的团队、成员管理与角色/退出 |
| `/teams/[teamId]/projects`、`/permissions`、`/resources`、`/labels`、`/library` | 团队项目、权限管理、资源占用、标签、团队资源库 |
| `/projects`、`/projects/[projectId]` | 跨团队项目总览；项目主页含里程碑、看板、幽灵提案、任务数据库、新建任务、附件中心、留言板与动态 |
| `/projects/[projectId]/timeline`、`/burndown`、`/contributors` | 时间线甘特、燃尽图、成员贡献度 |
| `/projects/[projectId]/flow`、`/graph`、`/attachments` | 依赖流、关系图、项目附件中心 |
| `/projects/[projectId]/tasks/[taskId]` | 任务详情：信息编辑、子任务、附件、留言、动态、依赖 |
| `/library`、`/documents/[documentId]` | 个人资源库（右键菜单 / 属性 / 跨库粘贴）、在线文档编辑 |
| `/messages` | 消息中心：私信 / 群聊 / 群文件 / 系统消息与审批，支持右键转发、删除与附件操作 |
| `/assistant` | 整页 AI 助手（可与右侧浮窗切换） |
| `/settings` | AI 配置四模块：`?tab=assistant`（记忆与个人背景）、`?tab=skills`（个人技能）、`?tab=tokens`（访问令牌）、`?tab=mcp`（开放控制台） |
| `/login`、`/register` | 登录（含免注册体验入口）与注册 |

### 欢迎页与工作台

- **近 15 周活跃热力图**：统计当前用户近 105 天真实协作行为，按主任务完成 +4、子任务完成 +2、推进任务状态 / 审批决定 / 拍板提案 +2、上传任务附件 / 有效资源库写入 / 项目 `SKILL.md` 版本变更 +2、任务与项目评论/群聊消息 +1（每日协作分封顶 3）聚合为 0 / 1–3 / 4–7 / 8–11 / 12+ 五档色阶；悬停任意格显示日期、活跃分与产出摘要，顶部展示活跃天数与连续活跃天数。
- **此刻聚焦与进行中项目**：右翼可在「今日聚焦 Top 3」与「进行中项目进度」之间切换，分别给出逾期/今日/近期截止任务和项目完成度；存在待拍板幽灵提案或待我审批时显示微角标。
- **工作台卡片**：支持自由拖动、缩放、网格吸附、增删卡片与恢复默认布局；日程安排可添加事项，点击月历日期查看当日任务的官方起止时间与个人计划排期。

### 资源库与右键菜单

- **默认文件夹**：个人库按来源分为任务附件 / 私信 / 群聊 / 助手生成 / 手动上传；团队库为任务附件 / 群文件 / 手动上传 / 项目 Skill。
- **版本与预览**：点击文件预览最新版，右侧查看历史版本与操作日志，可恢复历史版本或在线编辑；同名文件自动合并为多版本。
- **右键文件/文件夹**：支持打开、预览、下载、在线编辑、复制、粘贴（含跨资源库粘贴）、重命名、移动、删除与查看属性（大小、修改时间、版本数、来源、操作者、同步方式、标识等）；项目 Skill 文件支持「AI 归纳精简」。右键空白区域可新建文件夹、上传文件或粘贴当前剪贴板内容；按 `Esc` 或点击空白处关闭菜单。
- **操作日志**：记录上传、同步、重命名、移动、复制、版本恢复与删除等动作及操作者。

### 消息中心与右键菜单

- **会话列表**：私信、群聊、群聊邀请、系统消息统一列在左栏，支持搜索用户名开聊、发起群聊、拖拽调整栏宽与整页/浮窗切换。
- **会话右键菜单**：私信可打开对话、复制对方名称或最近消息；群聊可打开群聊、群管理、群文件或复制群名/最近消息；系统消息可打开或复制最近一条通知。
- **消息右键菜单**：复制消息内容、转发到其他私信/群聊（弹窗可选择最近会话或按用户名查找联系人，原文与附件原样转发）、删除自己发送的消息（二次确认，其他参与者同步不可见）、复制附件链接或下载附件。右键系统消息可复制通知内容或打开审批详情。
- **群聊与群文件**：群聊支持成员邀请、踢人、退群/解散、群文件面板与同步到团队/个人资源库（实时跟进或仅当前版本）；群聊内还展示盘古听诊确认条/确认卡和待拍板幽灵提案。

### AI 助手

- **入口与 2 层顶栏**：顶栏「AI 助手」打开右侧浮窗（桌面端挤压正文），主控栏包含历史对话下拉、新建对话、生成文件角标、整页/浮窗切换与收起；第二层为单行项目上下文绑定条。整页模式复用同一份助手正文。
- **历史对话浮层**：点击当前对话标题打开互斥浮层，支持三个视角——「按项目」按持久化 `context_project_id` 分组（含未指定项目兜底与已归档项目显示）、「按分类」支持自动归类与手动分类、「消息标签」检索助手回复上的私有标签并跳转定位。支持右键会话切换、复制标题、重命名、设为未指定项目/清除分类与删除。
- **生成文件浮层**：顶栏文件图标显示生成文件数量角标，点开可跨会话查看生成文件、跳回对应答复并预览/下载。
- **输入与上下文**：输入框支持自动增高、`Enter` 发送、`Shift+Enter` 换行与输入法选词保护；可粘贴或拖拽图片上传（图片作为文件读取/转存，配合 `HUAWEI_MAAS_VISION=1` 可接入视觉模型）；项目上下文选择会持久化到当前对话，未选择时默认跟随当前项目页。每轮带最近 N 条聊天记录（0–50，默认 10）。
- **两段式写操作**：写工具只返回草案，卡片可改字段 / 移除成员或附件；确认后由 `/api/chat/commit` 重校权限并落库。
- **消息右键菜单**：复制内容、为助手回复添加/管理标签、删除这一轮对话（提问与回复成对删除，已确认落库的改动不会撤销）。
- **记忆与文件**：`/settings` 管理个人背景、记忆导入导出与清空；助手可生成文件并转存到资源库或任务附件。

### 多智能体治理与开放协议

- **幽灵看板**：项目页看板顶部显示盘古守望在线状态与待审幽灵提案数；幽灵卡片展示来源、盘古复核状态、行内 Diff 与受影响任务联动高亮，可查看 6 维护栏详情、采纳落库（30 秒内可回滚）或忽略。群聊中同步显示气泡听诊条与群聊确认卡。
- **6 维确定性防幻觉护栏**：实体存在性、DAG 依赖成环、时间窗与因果、乐观锁防脏写、成员负载均衡、权限边界校验；任一项 `fail` 禁用落库，`warn` 允许人工拍板但高亮提示。
- **MCP 网关**：
  - `POST /api/mcp`：Streamable HTTP JSON-RPC，支持 `initialize` / `ping` / `tools/list` / `tools/call` / `resources/list` / `resources/templates/list` / `resources/read` / `prompts/list` / `prompts/get`。
  - 工具名由平台动作注册表自动生成（`task.create` → `task__create`），按令牌执行模式与权限域过滤；只读能力新增 `task__attachment__list`、`task__attachment__download`、`library__item__download`、`project__skill__read`。
  - 资源：项目快照 `agilecampus://project/<projectId>` 与项目 Skill 原文 `agilecampus://project/<projectId>/skill.md`（资源模板列出）；内置工作流 prompts 包含周报、任务拆解、风险扫描、会议纪要、项目复盘。读取资源与提示词需要 `read` 权限域。
  - 下载分流：轻文本直接返回 `text`；二进制或超过内联上限的文件返回 `downloadUrl`，客户端须携带**同一枚令牌**以 `Authorization: Bearer` 请求头下载，严禁把令牌放进查询参数。`GET /api/agent/attachments/[attachmentId]` 与 `GET /api/agent/library/items/[itemId]/content?version=N` 同样校验 `read` scope 与业务权限。
  - `POST /api/mcp/sandbox`：登录用户在开放控制台现场试跑工具，写操作只生成幽灵提案。
  - 设置页「开放控制台」提供工具目录、参数预览、客户端接入配置、试跑面板、外部 Webhook 与幽灵模式试跑。
- **个人访问令牌**：`/settings?tab=tokens` 生成 / 撤销 / 调整执行模式与权限域；`ghost_review` 下写操作转成提案，`direct` 下受信任脚本直写落库；`destructive` 仅直写且显式授权可用，幽灵态永不放行。库中只存 sha256，明文只显示一次。
- **双向 Webhook**：`/api/webhooks/external-agents` 支持外部 Bot 入站提交提案 / 审批回调；配置 `EXTERNAL_AGENT_WEBHOOK_URL` / `SECRET` 后站内提案事件异步推送并附带 HMAC-SHA256 签名。

### Agent 写入 API

供浏览器之外的程序（Claude Code、脚本）以用户身份读写，REST 行为保持兼容、不经过幽灵审阅：

```bash
curl -X POST "$AGILECAMPUS_URL/api/agent/tasks" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"<uuid>","title":"撰写调研问卷","startDate":"2026-07-01","dueDate":"2026-07-08","priority":"high"}'
```

| 端点 | 作用 |
|---|---|
| `POST /api/agent/tasks`、`POST /api/agent/tasks/complete` | 新建任务、标记完成并写完成说明 |
| `POST /api/agent/resource-usage` | 登记资源占用 |
| `POST /api/agent/actions`、`GET /api/agent/actions` | 统一动作入口与动作目录，覆盖团队、资源库、审批、设置等全平台操作 |
| `GET /api/agent/attachments/[attachmentId]` | Bearer 下载任务附件（须带 `read` 权限域） |
| `GET /api/agent/library/items/[itemId]/content?version=N` | Bearer 下载资源库文件（须带 `read` 权限域，可指定历史版本） |

完整契约见 [`docs/agent-api.md`](docs/agent-api.md)，仓库还带 `.claude/skills/agilecampus/` 供 Claude Code 直接调用。

### 体验模式与新手教程

- **一键体验**：登录页点击「免注册体验（5 小时）」，无需邮箱密码；服务端创建体验账号并通过签名 Cookie 保存凭证，返回访问稳定 `/welcome` 欢迎页。
- **预置示例**：自动生成示例团队与两个项目（任务、里程碑、依赖、子任务、留言、多类型附件）、3 位示例成员、示例私信与 `校园活动策划讨论群`（含群文件同步）、4 条幽灵提案（盘古守望 / 外部 MCP / 群聊听诊建任务 / 共识沉淀 Skill）、资源占用与待审批申请、多类型资源库文件、项目 Skill、个人技能、个人上下文、示例 AI 助手文件与幽灵审阅令牌。
- **隔离与清理**：体验数据与正式账号完全隔离；进程内调度器定时清理到期体验账号（也提供 `/api/cron/guest-cleanup` 外部触发）；有效期内可凭 Cookie 恢复体验进程（请勿清除 Cookie）。
- **转为正式账号**：顶部体验条点击「转为正式账号」，补全邮箱、密码、用户名与身份后保留全部数据并转为正式账号。
- **新手教程**：首次登录可选完整版（75 步）/ 快速版（27 步）/ 跳过，driver.js 按页面分阶段引导；可在设置菜单中随时重新打开。

### 飞书与定时提醒

- 飞书自建应用 OAuth 绑定成员：`FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `FEISHU_REDIRECT_URI`，后台须把回调地址加入重定向白名单。
- 临期 / 逾期提醒由宿主 crontab 每日打一次；体验账号清理可由内置调度器自动执行：

```bash
( crontab -l 2>/dev/null; \
  echo '0 9 * * * curl -fsS -X POST http://localhost:3000/api/cron/reminders -H "Authorization: Bearer <CRON_SECRET>" >/dev/null 2>&1' \
) | crontab -
```

### 生产部署

`docker-compose.prod.yml` 编排 `db` + `migrate`（自动建表）+ `app` 三服务：`migrate` 待 `db` healthcheck 通过后跑 `db:push`，成功退出后 `app` 才启动。

```bash
cp .env.example .env
# 填齐：AUTH_SECRET、POSTGRES_PASSWORD、AGILECAMPUS_URL、HUAWEI_MAAS_API_KEY、
#       FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_REDIRECT_URI、CRON_SECRET
# 可选：HUAWEI_MAAS_VISION、EXTERNAL_AGENT_WEBHOOK_URL / EXTERNAL_AGENT_WEBHOOK_SECRET
docker compose -f docker-compose.prod.yml up -d --build
```

`app` 的 `DATABASE_URL` 由 compose 指向服务名 `db`，覆盖 `.env` 里的 localhost 值，无需手改。升级已有部署时，先备份数据库，再构建新版本并运行 `npm run db:push` 对齐表结构（仅新增可空列/索引，不清空既有数据）。

也可以使用独立的 [ac-launcher](https://github.com/Rylin512/ac-launcher) 部署控制台进行本机或远端构建部署：它会同步源码并校验版本一致、上传独立 release 目录、执行「修复表结构（保留数据）」与健康检查；当前项目部署示例：`139.159.139.107`（`/opt/agilecampus`）。

## 项目结构

```text
agilecampus-hw/
├── src/
│   ├── app/                    # App Router：27 个页面 + 83 个 route handler
│   │   ├── (app)/              # 登录后外壳：dashboard / projects / teams / messages / library / settings / assistant
│   │   ├── (auth)/             # 登录（含免注册体验）、注册
│   │   ├── welcome/            # 欢迎页（15 周活跃双翼 + 今日聚焦）
│   │   └── api/                # agent / chat / auth / dm / library / documents / mcp / proposals / webhooks / cron / feishu…
│   ├── components/             # 58 个客户端组件（含 proposals/、library/ 子目录）
│   │   ├── context-menu.tsx    # 通用右键菜单（资源库 / 消息 / AI 助手复用）
│   │   ├── assistant-shell.tsx # 2 层顶栏助手面板 + 互斥浮层
│   │   ├── message-forward-dialog.tsx
│   │   └── ...
│   ├── db/
│   │   ├── index.ts            # 连接与库会话时区探测
│   │   └── schema.ts           # 47 张表（含 conversations.context_project_id）
│   ├── lib/                    # 85 个顶层领域模块（权限、任务、项目、消息、审批、资源库、文档、飞书、时间…）
│   │   ├── agent/              # 36 个 AI 模块（orchestrator / tools / commit / snapshot / memory / vision / conversation / message-tags…）
│   │   ├── proposals/          # 幽灵提案、6 维护栏、盘古守望/监理、群聊听诊、SSE、出站 Webhook
│   │   ├── mcp/                # MCP 动作目录、资源/模板/提示词与 JSON-RPC 服务端
│   │   ├── library/            # 资源库同步/版本/恢复/另存为/项目 Skill 资产化/MCP 读取
│   │   ├── documents/          # 在线文档格式、锁、保存、导出与来源适配器
│   │   ├── welcome-activity.ts # 欢迎页 15 周活跃度查询与计分
│   │   ├── onboarding*.ts      # 新手示例与体验账号示例数据
│   │   └── guest*.ts           # 免注册体验生命周期与清理
│   └── types/                  # next-auth 与 mammoth 等类型补丁
├── tests/                      # 134 个 Vitest 测试文件 + setup.ts / helpers.ts
├── scripts/                    # init-test-db.sql、build-superdoc-css.mjs
├── docs/                       # 设计文档、Agent API 契约、技术债备案
├── .github/workflows/ci.yml    # lint / test / build 三个检查
├── public/                     # 字体、背景图、图标与静态资源
├── docker-compose.yml / docker-compose.prod.yml / Dockerfile
├── next.config.ts / drizzle.config.ts / vitest.config.ts / eslint.config.mjs
```

## 开发检查与 CI

提交前在本地跑与 CI 等价的检查：

```bash
npm run lint     # eslint
npm test         # dotenv -e .env.test -- vitest run（需测试库已推 schema）
npm run build    # prebuild 生成 SuperDoc 样式 + next build
```

CI（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）在推送到 `main` / `feat/ict-innovation` 或向它们提 PR 时运行三个作业：

| 作业 | 内容 | 备注 |
|---|---|---|
| `lint` | `npm ci` → `npm run lint` | Node 24，缓存 npm |
| `test` | 起 `postgres:16` 服务 → `npm ci` → 现造 `.env.test` → `npm run db:push:test` → `npm test` | 数据库与本地 compose 同版本 |
| `build` | 同样起测试库并推 schema → `npm run build`（`AUTH_SECRET` / `AGILECAMPUS_URL` 用占位值） | 与上游同口径，避免构建期读库的页面炸在空库上 |

同一分支 / PR 的新提交会取消上一次仍在跑的任务（`concurrency`），`permissions` 只给 `contents: read`。

## 分支保护与协作流程

`main` 分支受 ruleset 保护（禁止删除与强推、必须 PR、要求 `lint` / `test` / `build` 全绿且分支保持最新）；`feat/ict-innovation` 作为创新集成分支同样运行 CI 门禁。

标准流程：

```bash
git switch -c feat/my-change     # 分支命名：feat/ fix/ docs/ chore/
# ... 修改 ...
npm run lint && npm test         # 推之前先本地绿
git commit -m "feat: 一句话说清改了什么"
git push -u origin feat/my-change
gh pr create --base feat/ict-innovation --fill   # 创新功能合并到 feat/ict-innovation；稳定功能可到 main
# 等 lint / test / build 变绿后合并（建议 Squash and merge）
```

## 常见问题

**`npm test` 报数据库连不上或表不存在？**
先 `docker compose up -d`，再确认 `.env.test` 存在且 `npm run db:push:test` 跑过。

**拉取最新创新分支后页面报 `context_project_id` 不存在？**
最新分支给 `conversations` 增加了可空列 `context_project_id` 及索引；执行一次 `npm run db:push`（或部署控制台的「修复表结构（保留数据）」）即可，原有对话与用户数据不会丢失。

**为什么欢迎页热力图现在只有少量色块？**
热力图只统计最近 105 天内当前用户的真实协作记录（主/子任务、状态推进、审批/拍板、附件与资源库操作、评论/群聊）；新账号刚创建时只有当天数据，随着使用会逐步铺满。可视化按用户偏好时区归日，悬停可查看每日明细。

**没配 `HUAWEI_MAAS_API_KEY` 会怎样？**
页面与协作功能照常，AI 助手、盘古守望 / 监理复核与 AI 归纳精简等请求会失败并给出可读错误；测试不依赖真密钥。

**幽灵提案和站内助手草案有什么区别？**
站内助手草案是前端确认卡，确认后由 `/api/chat/commit` 落库；幽灵提案持久化在 `ai_proposals` 中，来自盘古守望、MCP 或群聊听诊，必须经 6 维护栏与人类在看板/群聊拍板，支持 30 秒回滚。

**为什么体验账号不需要注册也能用？到期数据怎么办？**
体验入口通过签名 Cookie 认证，数据落在带 `guest_expires_at` 的隔离账号中；到期后由内置调度器 / `/api/cron/guest-cleanup` 清除账号、团队、项目、群聊、资源库与磁盘附件，正式账号不受影响。

**MCP 下载附件/资源库文件为什么要 Bearer？**
`task__attachment__download` / `library__item__download` 对大文件或二进制返回 `downloadUrl`，必须带同一枚个人访问令牌的 `Authorization: Bearer` 请求头访问；令牌不会也不能放在 URL 查询参数里。相应的 `/api/agent/*` 下载路由要求令牌包含 `read` 权限域。

**上传的文件落在哪？**
默认 `<cwd>/data/uploads`，可用 `UPLOAD_DIR` 覆盖；生产容器里须与 compose 的卷一致。单文件上限 1GB，走 route handler 流式写盘。

**Windows 上 `npm test` 很慢？**
测试串行执行（`fileParallelism: false`）且打真库，134 个测试文件跑完需要较长时间，属正常。

## 已知限制

- 站内助手回复目前是请求-响应式（`generateText`），不是真流式；未确认的站内草案刷新页面后会丢失（幽灵提案已持久化）。
- MCP / Webhook 提案的盘古复核为异步旁路：模型不可用时标记 `skipped`，仍可由人工拍板；出站 Webhook 3 秒超时且失败静默，不保证送达。
- 视觉能力默认关闭，需配置 `HUAWEI_MAAS_VISION=1` 且所选模型支持图片输入。
- 欢迎页活跃度只覆盖最近 15 周（105 天），更早数据不参与统计；计时与归日按用户设置时区而非浏览器本地时区。
- 没有项目级成员表：团队成员即可见团队全部项目；「参与的项目」是从宽口径。
- 看板列内手动排序未做（`sort_order` 已建，拖拽只改状态）。
- 单文件上限 1GB；聊天附件与任务附件是复制存储，同一文件占两份空间。

## 路线图

1. 决策账本（Decision Ledger / ADR）：把关键决策的背景、备选方案与被否决原因升格为一等实体。
2. 「时空沙盘」排期推演：基于 DAG 与幽灵看板预演延期对里程碑和燃尽曲线的连锁影响。
3. 管理视图：跨项目泳道 / 总甘特；项目与里程碑编辑、看板列内手动排序。
4. 助手真流式回复与草案持久化 / 消息分页。
5. QQ OneBot 双向桥接、昇腾算力队列联动与鸿蒙元服务卡片。
6. 安全收敛：短 JWT maxAge / 会话版本号、邀请码字母表与可见性、成员邮箱可见范围。

## 安全说明

- `.env` / `.env.test` 各自本地一份，**绝不提交**；`AUTH_SECRET`、`CRON_SECRET`、`HUAWEI_MAAS_API_KEY`、飞书密钥、Webhook Secret 都不进代码与文档。
- Personal API Token 库中只存 sha256，明文只在生成时返回一次；幽灵审阅下写操作只生成提案、高危 `destructive` 永不放行；外部写入一律 `token → userId → policy → lib 权限校验`。
- MCP 工具、资源与提示词按令牌执行模式和 5 域权限过滤；附件/资源库/SKILL 下载与读取同样校验 `read` 权限域与业务权限，下载链接要求同源 Bearer 令牌，禁止把令牌拼进 URL。
- 助手把留言、动态、私信、群消息等外部文本**一律当数据**处理；发送 / 邀请类动作永远只产草案。
- MCP / Webhook 入站提案统一过 6 维确定性护栏；出站 Webhook 可选 HMAC-SHA256 签名，入站验签；幽灵落库记录快照支持 30 秒原子回滚。
- 体验账号使用签名 Cookie（HMAC）与独立账号池，到期自动清理数据与磁盘附件，不触碰正式账号。
- 附件按 `UPLOAD_DIR` 落盘，单文件 1GB 上限在 lib 与上传端点双重校验；文档预览对 PPTX 做清洗（`pptx-sanitize`）。
- 定时任务端点需 `Authorization: Bearer <CRON_SECRET>`，未配置密钥时不放行。
- 生产部署需确保 `UPLOAD_DIR` 属主归一为运行应用的系统用户，避免新上传或体验账号示例附件写入被拒。

## 贡献

1. 基于 `main` 或 `feat/ict-innovation` 新建分支（`feat/`、`fix/`、`docs/`、`chore/`）；
2. 本地 `npm run lint` + `npm test` 全绿；
3. 涉及业务规则的改动补 `tests/` 用例（lib 层的纯函数最好测）；
4. 提交信息沿用 `类型: 简述`，缘由写清楚；
5. 推分支开 PR，等 `lint` / `test` / `build` 变绿后 Squash 合并。

## 说明与许可

- 本项目为 **厦门大学「用户说得都队」华为 ICT 大赛赛题 1 参赛作品** 对应的 AgileCampus 创新版本开发副本；上游项目地址：[`hch-Jack/agilecampus`](https://github.com/hch-Jack/agilecampus)。
- 仓库内未单独附带 `LICENSE` 文件，授权与使用范围以上游项目及赛事要求为准；引用或二次分发前请先确认上游许可与赛事规范。
- 示例账号、示例项目与体验数据均为演示用途，页面与文档中的真实密钥、令牌、密码不会提交到仓库。
