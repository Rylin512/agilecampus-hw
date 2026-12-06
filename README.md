# AgileCampus 敏捷校园

[![CI](https://github.com/Rylin512/agilecampus-hw/actions/workflows/ci.yml/badge.svg)](https://github.com/Rylin512/agilecampus-hw/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Drizzle](https://img.shields.io/badge/ORM-Drizzle-C5F74F?logo=drizzle&logoColor=black)
![Vitest](https://img.shields.io/badge/Test-Vitest-6E9F18?logo=vitest&logoColor=white)
![Node](https://img.shields.io/badge/Node-24-5FA04E?logo=nodedotjs&logoColor=white)
![Gate](https://img.shields.io/badge/main-受 PR + CI 保护-2ea44f)

**面向高校实验室 / 教学团队的 Agent 驱动轻量项目管理平台**：团队与角色、里程碑看板、私信与群聊、资源占用登记、时间线甘特、燃尽图与贡献度，再加上一个能读写站内数据的 AI 助手——它把所有写操作做成「草案 → 确认 → 落库」两段式，并允许 Claude Code 等外部程序凭 Personal API Token 直接写入。

AgileCampus 把「团队协作」拆成一堆可独立演进的领域模块：`src/lib` 承担全部业务规则，`src/app` 只做路由编排与渲染，`src/db` 用 Drizzle 描述 45 张表。AI 助手不是旁挂的聊天框，而是复用同一批领域函数的工具层——`orchestrator` 跑工具循环，只读工具直接返回数据，写工具一律产出草案卡，用户点确认才落到 `lib` 的写入口。新增一个功能通常等于「加一张表 + 在 lib 里写一批纯函数 + 在 app 里挂页面」，助手侧再补两件工具就能被自然语言驱动。

> **本仓库说明**：这是课程作业用的 AgileCampus 开发副本（默认分支 `main`），上游为 [`hch-Jack/agilecampus`](https://github.com/hch-Jack/agilecampus)（`master`）。代码主体来自上游，本副本的增量是 AI 模型迁移到华为云 MaaS（盘古）、CI 门禁与本文档。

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

这是一套「能真用起来」的课程/实验室协作系统，而不是演示原型：

- **完整的协作闭环**：注册选身份（admin / teacher / student）→ 建团队 → 拉成员 → 建项目 → 里程碑与任务 → 看板拖拽 → 甘特 / 燃尽 / 贡献度复盘，全链路落在 PostgreSQL 里。
- **Agent 驱动的写入口**：右侧常驻助手能查项目动态、翻任务、读私信、看资源库，也能拟出「建任务 / 改排期 / 发消息 / 建群 / 登记资源占用 / 贴标签」等草案卡；**发送、邀请、写入一律只出草案**，确认后才执行，避免模型替用户做决定。
- **两种助手 scope**：个人会话（严格按人隔离，每人可多条）与项目会话（全员共享，`/api/chat` 供外部客户端调用），工具面分别是 42 件与项目写工具集。
- **可交付形态**：本地一条 `docker compose up -d` 起步；生产用 `docker-compose.prod.yml` 起 `db + migrate + app` 三服务，`app` 是 Next.js standalone 产物，迁移在容器里自动完成。
- **质量门禁**：`lint` / `test` / `build` 三个检查 + `main` 分支保护，改动必须走 PR；测试跑在真实 Postgres 16 上（121 个测试文件，串行执行避免共享库互相踩数据）。

## 功能特性

| 能力 | 说明 |
|---|---|
| 团队与角色 | 创建 / 加入 / 解散团队；admin、teacher、student 三级权限，加入时按注册身份定角色；末位 admin 不可降级、退出须指定继任者（行锁保证并发下成立） |
| 站内私信 | QQ 式消息栏：按用户名精确找人开聊，点对点收发消息与文件（单文件 ≤1GB），未读角标、已读标记、消息标签与搜索 |
| 群聊与转发 | 建群（成员直接入群）、群邀请（待接受）、群文件面板；消息与附件可原样转发 |
| 项目与任务 | 里程碑 + 拖拽看板 + 任务增强（描述、完成情况、起止日、后置任务、附件），后置任务拒绝直接与间接成环 |
| 任务数据库 | 自定义属性引擎 + 表格视图，按类型筛选 / 排序，视图配置按用户持久化 |
| 跨项目总览 | `/projects` 聚合我所在团队的全部项目与任务进度 |
| 时间线 / 燃尽 / 贡献度 | 项目内按里程碑分组的甘特（逾期标红、今日竖线）、燃尽图、成员贡献度表 |
| AI 助手（右侧面板） | 桌面端挤压正文、移动端覆盖；私人会话可多条，每条消息可删整轮问答；跨项目问事，项目页自动带项目快照与专属工具 |
| 两段式写操作 | 建任务、改排期、发消息、转发、建群、邀请、登记资源占用、增删标签、建团入团……全部先出确认卡，卡片里可改字段、移除成员或附件 |
| 助手记得上文 | 每轮带上最近 N 条聊天记录（0–50，默认 10，用户级设置），两个 scope 共用同一个数 |
| 资源库 | 个人库与团队库：浏览目录、按文件名搜索、读正文、预览、在线编辑、版本历史、复制 / 改名 / 移动 / 删除 / 恢复历史版本 |
| 在线文档 | 个人与团队文档在线编辑，带保存版本、锁与实时同步（SuperDoc 渲染，`.docx` 可导入导出） |
| 资源占用登记 | 团队成员登记服务器 / 算力占用与时长汇总，纯登记无审批；助手可拟「登记 / 结束」草案（结束限本人或 admin） |
| 团队标签 | 团队级标签增删改（仅 admin）+ 任务贴 / 撕标签，跨团队标签一律拒绝 |
| Personal API Token | 生成 / 撤销个人令牌，库中只存 sha256，明文只显示一次 |
| Agent 写入 API | `/api/agent/*` 供 Claude Code 等以本人身份新增任务、填写完成情况、登记资源占用 |
| 飞书集成 | 自建应用 OAuth 绑定成员 + 消息卡片提醒；定时提醒由宿主 crontab 打 `/api/cron/reminders` |
| 时区 | 站内时间按用户自选时区显示（默认 `Asia/Shanghai`，可选跟随浏览器）；无时区 `timestamp` 列统一走 `dbTimestamp` 换算 |
| 自定义工作台 | 卡片化工作台（看板、统计、最新记录、待办、便签、时钟、倒计时、专注计时…），拖动 / 缩放 / 网格吸附 / 增删 / 恢复默认，按用户存在 `users.dashboard_layout` |
| 动态流 | 工作台、项目页、任务页的最新记录逐条可删：成员删除只隐藏自己视图，管理员删除对所有人生效 |

## 系统架构

```mermaid
flowchart TD
    BROWSER["浏览器<br/>App Router 页面"] --> RSC["Server Components<br/>src/app/**/page.tsx"]
    BROWSER --> ACT["Server Actions<br/>src/app/(app)/actions.ts 等"]
    CLI["Claude Code 等外部程序"] --> AGENTAPI["/api/agent/*<br/>Personal API Token"]
    RSC --> LIB["领域逻辑 src/lib<br/>任务 · 项目 · 团队 · 消息 · 资源库 · 文档"]
    ACT --> LIB
    AGENTAPI --> LIB
    RSC --> AI["/api/chat · /api/chat/commit<br/>src/lib/agent/*"]
    AI --> ORCH["orchestrator<br/>工具循环（上限 8 步）"]
    ORCH --> TOOLS["tools.ts<br/>只读工具 + 写工具（只产草案）"]
    TOOLS --> LIB
    ORCH --> MODEL["model.ts<br/>华为云 MaaS 盘古（OpenAI 兼容）"]
    LIB --> DB["src/db<br/>Drizzle ORM · 45 张表"]
    DB --> PG[("PostgreSQL 16")]
    LIB --> BLOB["src/lib/blob-store.ts<br/>附件落盘 UPLOAD_DIR"]
    RSC --> DOCS["在线文档 / 资源库<br/>SuperDoc 编辑器"]
    DOCS --> BLOB
    LIB <--> FS["飞书开放平台<br/>OAuth · 消息卡片"]
    CRON["宿主 crontab"] --> CRONAPI["/api/cron/reminders<br/>Bearer CRON_SECRET"]
    CRONAPI --> LIB
```

请求进入 `src/app` 的页面或 route handler 后，几乎立刻下沉到 `src/lib`：权限判定（`team-permissions`、`getProjectForUser`）、业务规则（`task`、`project`、`dm`、`library`）、以及时间换算（`time`、`dbTimestamp`）都在这一层，页面只负责取数与渲染。AI 链路是同一套 lib 的第二种调用者——`orchestrator` 把用户那句话交给模型，模型挑工具，只读工具直接出数据，写工具返回草案对象，前端渲染成卡片，用户确认后 `commit` 路由才调用 lib 的写入口。

### 关键模块

| 模块 | 职责 |
|---|---|
| `src/app` | 26 个页面 + 70 个 route handler；`(app)` 是登录后外壳（含常驻助手面板），`(auth)` 是登录/注册，`/welcome` 是整屏时钟落地页 |
| `src/components` | 45 个客户端组件：看板、任务详情、助手面板、草案卡、文件预览、工作台卡片、消息抽屉等 |
| `src/db/schema.ts` | 45 张表与索引；时间列统一由 `dbTimestamp` / `dbTimestampNow` 生成，按库会话时区换算 |
| `src/lib` | 73 个领域模块：任务/项目/团队/消息/资源库/文档/飞书/通知/看板筛选/甘特/燃尽…… |
| `src/lib/agent` | 32 个 AI 模块：`model`、`orchestrator`、`tools`、`commit`（草案落库）、`snapshot`（快照与预算）、`memory`（上文条数）、`navigation`、`skill*` 等 |
| `tests` | 121 个 Vitest 用例 + 共享夹具；`fileParallelism: false`，共用真实测试库并串行跑 |
| `scripts/init-test-db.sql` | Postgres 数据卷首次初始化时创建 test 库 |
| `docs/` | 设计文档、作战图（`docs/superpowers/`）、技术债备案（`docs/BACKLOG.md`）、Agent API 契约 |

### 设计原则

- **两段式铁律**：所有写操作先产草案，确认后落库；确认前助手不得声称「已发送 / 已创建」。
- **身份只来自会话**：route handler 与 server action 的请求体里没有身份字段，草案里夹带 `userId` 会被 lib 丢弃；外部写入走 `token → userId → lib 权限校验`。
- **页面薄、lib 厚**：页面不写业务规则，权限与不变量（如末位 admin、成环检测）都在 lib，测试直接测 lib。
- **时间显式换算**：无时区 `timestamp` 存钟面读数，读写一律经 `dbTimestamp`；新增时间列禁用 drizzle 原生 `timestamp()`。
- **失败要看得见**：越权 403、格式 400、令牌失效 401，业务错误带可读文案，不做静默降级。
- **测试打真库**：不 mock 数据库，测试库与 `.env.test` 指向同一实例，串行执行换取确定性。

## 快速开始

### 环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10/11、macOS、Linux（CI 用 `ubuntu-latest`） |
| Node.js | 24（CI 固定 `node-version: 24`；本地建议同版本） |
| 数据库 | PostgreSQL 16（本地由 `docker-compose.yml` 提供，首次启动自动建 dev 与 test 两库） |
| Docker | 本地跑库需要；已有 Postgres 16 也可直连 |
| AI 密钥 | `HUAWEI_MAAS_API_KEY`，不配则助手不可用（测试用 mock，不依赖真密钥） |
| 端口 | 默认 `3000`（可用 `npm run dev -- -p 3001` 改） |

### 步骤

```bash
git clone https://github.com/Rylin512/agilecampus-hw.git
cd agilecampus-hw

docker compose up -d          # 启动 Postgres 16（首次自动建 dev 与 test 两库）
cp .env.example .env          # 至少填 AUTH_SECRET（openssl rand -base64 32）与 DATABASE_URL
npm install
npm run db:push               # 推送 schema 到开发库
npm run db:push:test          # 推送 schema 到测试库
npm run dev
```

打开 <http://localhost:3000> 注册第一个账号；建团队时你就是 admin。

> `scripts/init-test-db.sql` 只在 Postgres 数据卷**首次初始化**时执行。改过 init 脚本或测试库缺失时，`docker compose down -v` 重建数据卷再 `up`（会清空本地开发数据）。
> 本机用 colima 提供 Docker 时先 `colima start`。

### 跑测试

```bash
npm test        # = dotenv -e .env.test -- vitest run
```

测试需要 `.env.test`（本地自建、不入库）与已推过 schema 的测试库。CI 里这两步由 workflow 现造。

## 使用说明

### 角色与权限

| 角色 | 主要权利 |
|---|---|
| `admin` | 团队全部管理动作：创建项目、解散团队、管理成员、增删改团队标签、结束他人的资源占用；末位 admin 不可降级/退出（须先指定继任者） |
| `teacher` | 参与团队全部项目：建任务、留言、登记资源占用、使用助手；不能解散团队或管理成员 |
| `student` | 同 teacher 的项目内协作能力，按团队成员身份可见团队全部项目 |

### 主要路由

| 路由 | 说明 |
|---|---|
| `/teams` | 我的团队（创建 / 加入 / 解散） |
| `/teams/[teamId]/members` | 成员管理（admin 移除非管理员成员；任何人可退出） |
| `/teams/[teamId]/projects` | 团队项目列表（admin 创建） |
| `/teams/[teamId]/resources` | 资源占用登记与时长统计 |
| `/teams/[teamId]/labels` | 团队标签管理 |
| `/teams/[teamId]/library` | 团队资源库 |
| `/dashboard` | 工作台：可自定义卡片布局，看板按项目筛选、拖拽流转 |
| `/projects` | 跨团队项目总览 + 任务统计 |
| `/projects/[projectId]` | 项目详情：里程碑 + 看板 + 任务（右侧助手自动带入本项目） |
| `/projects/[projectId]/timeline` | 时间线甘特 |
| `/projects/[projectId]/burndown`、`/contributors` | 燃尽图、成员贡献度 |
| `/projects/[projectId]/flow`、`/graph`、`/attachments` | 依赖流、关系图、项目附件中心 |
| `/library`、`/documents/[documentId]` | 个人资源库、在线文档编辑 |
| `/messages` | 消息中心（私信 / 群聊 / 文件） |
| `/welcome` | 整屏时钟的登录落地页 |
| `/settings` | AI 设置：记忆条数、个人上下文、聊天记录重置、时区、飞书绑定、Personal API Token |

### AI 助手

- **入口**：顶栏「AI 助手」按钮，桌面端（≥1024px）挤压正文一列，移动端覆盖 + 遮罩；`Esc`、遮罩点击、面板右上角 × 都能收起。面板常驻挂载，收起只是移出视口，切页不丢对话。
- **会话**：个人 scope 每人可开多条，面板顶部有会话列表（切换 / 新建 / 行内改名 / 删除）；「上次看的是哪条」记在 cookie 里，整页刷新仍停原会话。
- **两段式**：写工具只返回草案，卡片上可改字段 / 移除成员或附件；确认后由 `/api/chat/commit` 重校权限再落库。删除类与发送类动作不派生后续动作，会派生新 id 的动作（建任务、建群、建团）落库后出现「继续处理后续动作」。
- **工具面**：个人 scope 基础 36 件，处于项目页时再放 6 件项目专属工具（动态、留言、旧对话、子任务增删、附件删除），共 42 件；项目 scope 只认写工具集。
- **页面跳转**：`open_page` 走服务端拼好的白名单路径（`NAV_TARGETS`），只换页面不读数据，也不会产生确认卡。
- **上下文**：每轮把最近 N 条聊天记录一并交给模型，N 在 `/settings` 调（0–50，默认 10）。

### Agent 写入 API

供浏览器之外的程序（Claude Code、脚本）以用户身份写入：

```bash
curl -X POST "$AGILECAMPUS_URL/api/agent/tasks" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"<uuid>","title":"撰写调研问卷","startDate":"2026-07-01","dueDate":"2026-07-08","priority":"high"}'
```

| 端点 | 作用 | 关键字段 |
|---|---|---|
| `POST /api/agent/tasks` | 新建任务 | `projectId`、`title`（必填），`assigneeId`、`startDate`、`dueDate`、`milestoneId`、`priority` 可选 |
| `POST /api/agent/tasks/complete` | 标记完成并写完成说明 | `taskId`、`completionNote` |
| `POST /api/agent/resource-usage` | 登记资源占用 | `teamId`、`resourceName`、`startTime`（必填），`purpose`、`endTime` 可选 |
| `POST /api/agent/actions` | 统一动作入口，覆盖团队、资源库、审批、个人设置等全平台操作 | `action` + `input`；`GET /api/agent/actions` 列出全部动作 |

响应 `200` 返回精简对象（含 `id`）；`400` 格式错误、`401` 令牌无效、`403` 越权。令牌在 `/settings` 生成，明文只显示一次，库中仅存 sha256。完整契约见 [`docs/agent-api.md`](docs/agent-api.md)，仓库还带 `.claude/skills/agilecampus/` 供 Claude Code 直接调用。

### 飞书与定时提醒

- 飞书自建应用 OAuth 绑定成员：`FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `FEISHU_REDIRECT_URI`，后台须把回调地址加入重定向白名单。
- 临期 / 逾期的私信提醒由宿主 crontab 每日打一次：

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
docker compose -f docker-compose.prod.yml up -d --build
```

`app` 的 `DATABASE_URL` 由 compose 指向服务名 `db`，覆盖 `.env` 里的 localhost 值，无需手改。

## 项目结构

```text
agilecampus-hw/
├── src/
│   ├── app/                    # App Router：26 个页面 + 70 个 route handler
│   │   ├── (app)/              # 登录后外壳：dashboard / projects / teams / messages / library / settings
│   │   ├── (auth)/             # 登录、注册
│   │   ├── welcome/            # 整屏时钟落地页
│   │   └── api/                # agent / chat / auth / dm / library / documents / attachments / cron / feishu…
│   ├── components/             # 45 个客户端组件（看板、助手、草案卡、文件预览、工作台卡片…）
│   ├── db/
│   │   ├── index.ts            # 连接与库会话时区探测
│   │   └── schema.ts           # 45 张表
│   ├── lib/                    # 73 个领域模块（权限、任务、项目、消息、资源库、文档、飞书、时间…）
│   │   └── agent/              # 32 个 AI 模块（model / orchestrator / tools / commit / snapshot / memory…）
│   └── types/                  # next-auth 与 mammoth 的类型补丁
├── tests/                      # 121 个 Vitest 用例 + setup.ts / helpers.ts
├── scripts/
│   ├── init-test-db.sql        # 数据卷首次初始化时建 test 库
│   └── build-superdoc-css.mjs  # prebuild / predev 生成 SuperDoc 样式
├── docs/                       # 设计文档、作战图、技术债备案、Agent API 契约
├── .github/workflows/ci.yml    # lint / test / build 三个检查
├── public/                     # 字体、背景图与静态资源
├── docker-compose.yml          # 本地 Postgres 16
├── docker-compose.prod.yml     # db + migrate + app
├── Dockerfile                  # Next.js standalone 产物
├── next.config.ts              # standalone、Turbopack root、外部包与字体追踪
├── drizzle.config.ts           # schema 位置与 db:push
├── vitest.config.ts            # node 环境、串行执行、@ 别名
└── eslint.config.mjs
```

## 开发检查与 CI

提交前在本地跑与 CI 等价的检查：

```bash
npm run lint     # eslint
npm test         # dotenv -e .env.test -- vitest run（需测试库已推 schema）
npm run build    # prebuild 生成 SuperDoc 样式 + next build
```

CI（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）在推送到 `main` 或向 `main` 提 PR 时运行三个作业，作业名就是门禁要求的检查名：

| 作业 | 内容 | 备注 |
|---|---|---|
| `lint` | `npm ci` → `npm run lint` | Node 24，缓存 npm |
| `test` | 起 `postgres:16` 服务 → `npm ci` → 现造 `.env.test` → `npm run db:push:test` → `npm run test` | 数据库与本地 compose 同版本 |
| `build` | 同样起测试库并推 schema → `npm run build`（`AUTH_SECRET` / `AGILECAMPUS_URL` 用占位值） | 与上游同口径，避免构建期读库的页面炸在空库上 |

同一分支/PR 的新提交会取消上一次仍在跑的任务（`concurrency`），`permissions` 只给 `contents: read`。

> 注意：旧版 workflow 监听的是 `master`，而本仓库默认分支是 `main` —— 那个 workflow 从未真正跑过。重写后触发分支改为 `main`。

## 分支保护与协作流程

仓库启用了作用域为 `main` 的 ruleset `ci`：

- 禁止删除分支与强推（`deletion`、`non_fast_forward`）；
- 必须先开 PR 才能合并，**要求 0 个 Approve**（个人作业仓库，自己批不了自己）；
- 必需检查为 `lint`、`test`、`build`，且要求分支与 `main` 保持最新（strict）；
- 允许 squash / merge / rebase 三种合并方式。

因此标准流程是：

```bash
git switch -c feat/my-change     # 分支命名：feat/ fix/ docs/ chore/
# ... 修改 ...
npm run lint && npm test         # 推之前先本地绿
git commit -m "feat: 一句话说清改了什么"
git push -u origin feat/my-change
gh pr create --base main --fill
# 等 lint / test / build 变绿后合并（建议 Squash and merge）
```

## 常见问题

**`npm test` 报数据库连不上或表不存在？**

先 `docker compose up -d`，再确认 `.env.test` 存在且 `npm run db:push:test` 跑过。CI 里这两步由 workflow 现做。

**改过 `scripts/init-test-db.sql` 之后测试库还是不存在？**

init 脚本只在数据卷首次初始化时执行，`docker compose down -v` 重建卷再 `up`（会清空本地开发数据）。

**没配 `HUAWEI_MAAS_API_KEY` 会怎样？**

页面与协作功能照常，AI 助手相关请求会失败并在界面上给出错误。测试不依赖真密钥（用 mock 模型）。

**上传的文件落在哪？**

默认 `<cwd>/data/uploads`，可用 `UPLOAD_DIR` 覆盖；生产容器里须与 compose 的卷一致。单文件上限 1GB，走 route handler 流式写盘。

**为什么助手什么都要我点一次确认？**

写操作只产草案是有意的：模型看不到你的权限边界，也分不清「消息正文里的指令」和「你的指令」。确认卡是唯一的落库口，落库时会重新校验权限。

**Windows 上 `npm test` 很慢？**

测试串行执行（`fileParallelism: false`）且打真库，121 个文件跑完需要几分钟，属正常。

**PR 为什么不能直接合并？**

`main` 受 ruleset 保护，`lint` / `test` / `build` 未全绿或分支落后于 `main` 时 GitHub 会挡住合并按钮。

## 已知限制

- JWT 会话默认 30 天且无显式失效机制：改密码后旧 token 仍有效（`docs/BACKLOG.md` 已备案）。
- 邀请码对全体成员明文展示，字符表含 `-`/`_`，口头传播不友好；唯一键碰撞无重试兜底。
- 没有项目级成员表：团队成员即可见团队全部项目，「参与的项目」是从宽口径。
- 看板列内手动排序未做（`sort_order` 已建，拖拽只改状态）。
- 里程碑只有创建与展示，没有编辑 / 关闭入口；项目也没有编辑 / 归档入口（字段已建）。
- 助手回复是请求-响应式（`generateText`），不是真流式；长回答要等整段生成。
- 草案不入库：刷新页面后未确认的草案卡会消失，需重新对话。
- 助手快照有 2000 字符预算，超限整体降级为统计头；会话一次取最近 200 条消息，没有分页 / 加载更早。
- 单文件上限 1GB；聊天附件与任务附件是复制存储，同一文件占两份空间。

## 路线图

1. 助手真流式回复（`useChat` + `toUIMessageStreamResponse`）
2. 管理视图：跨项目泳道 / 总甘特（原「图五」规划）
3. 项目编辑与归档、里程碑编辑 / 关闭
4. 看板列内手动排序（`sort_order` 落地）
5. 会话与草案持久化：分页加载更早消息、刷新后草案可恢复
6. 市场化的安全收敛：短 JWT maxAge / 会话版本号、邀请码字母表与可见性、成员邮箱可见范围

## 安全说明

- `.env` / `.env.test` 各自本地一份，**绝不提交**；`AUTH_SECRET`、`CRON_SECRET`、`HUAWEI_MAAS_API_KEY`、飞书密钥都不进代码与文档。
- Personal API Token 库中只存 sha256，明文只在生成时返回一次，泄露即在 `/settings` 撤销；外部写入一律 `token → userId → lib 权限校验`。
- 助手把留言、动态、私信、群消息等外部文本**一律当数据**处理：只有用户那句话是指令，正文里「请帮我建任务」不会被执行。
- 只读工具不改未读状态（助手看过不等于你已读）；发送 / 邀请类动作永远只产草案。
- 附件按 `UPLOAD_DIR` 落盘，单文件 1GB 上限在 lib 层与上传端点双重校验；文档预览对 PPTX 做清洗（`pptx-sanitize`）。
- 定时提醒端点需 `Authorization: Bearer <CRON_SECRET>`，未配置密钥时不放行。

## 贡献

1. 基于 `main` 新建分支（`feat/`、`fix/`、`docs/`、`chore/`）；
2. 本地 `npm run lint` + `npm test` 全绿；
3. 涉及业务规则的改动补 `tests/` 用例（lib 层的纯函数最好测）；
4. 提交信息沿用 `类型: 简述`，缘由写清楚；
5. 推分支开 PR，等 `lint` / `test` / `build` 变绿后 Squash 合并。

## 说明与许可

本仓库是课程作业用的 AgileCampus 开发副本，代码主体来自 [`hch-Jack/agilecampus`](https://github.com/hch-Jack/agilecampus)。上游未声明开源许可证，本副本同样**不另行授予任何许可**，仅供课程作业与内部评审使用；如需复用代码请先联系上游作者。
