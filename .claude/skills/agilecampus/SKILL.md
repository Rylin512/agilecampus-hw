---
name: agilecampus
description: 读写 AgileCampus 敏捷校园——查项目与任务、新建项目/任务/子任务、填写完成情况、改项目或归档、登记资源占用、创建团队、管理资源库（浏览/搜索/上传/删除/版本）、处理审批、修改个人设置。当用户说"我有哪些项目""这个项目进度如何""列一下待办任务""给项目X加任务Y""在任务Z下面加个子任务""把任务Z标记完成，情况是…""归档某项目""登记我占用了 GPU-01 三小时""建一个团队叫X""把资源库里的某文件删掉"时触发。需事先配置 AGILECAMPUS_URL 与 AGILECAMPUS_TOKEN。
---

# AgileCampus 读写

以用户身份读写 AgileCampus，有两种接入方式，都凭 Personal API Token（`Authorization: Bearer <token>`）：

- **MCP（推荐）**：把本站配成 MCP 服务端，全平台动作自动成为工具，写操作受令牌治理约束（默认「幽灵审阅」：只生成待用户拍板的提案）。见下一节。
- **REST**：直接调 `/api/agent/*`。注意它**不经幽灵审阅**，写操作立即生效，只应在用户明确要求直接写入、或所用客户端不支持 MCP 时使用。

## 方式一：MCP（推荐）

### 接入

用户在网页「设置 → AI配置 → 个人访问令牌」生成令牌（明文只显一次），然后：

```bash
claude mcp add --transport http agilecampus "$AGILECAMPUS_URL/api/mcp" \
  --header "Authorization: Bearer $AGILECAMPUS_TOKEN"
```

Cursor / Cline 等客户端的通用配置（地址与请求头）：

```json
{ "mcpServers": { "agilecampus": { "url": "<站点地址>/api/mcp",
  "headers": { "Authorization": "Bearer <令牌明文>" } } } }
```

接入后用 `tools/list` 看到的就是本令牌能调用的全部工具，无需记忆下面的清单。

### 工具命名与常用工具

工具名 = 平台动作名里的 `.` 换成 `__`，例如 `task.create` → `task__create`。常用：

| 工具 | 作用 |
|---|---|
| `project__list`、`project__milestone__list` | 拿 projectId、teamId、里程碑 |
| `task__list`、`task__get` | 拿 taskId；看任务现状、前后置依赖 |
| `task__create`、`task__update`、`task__complete` | 建任务 / 改任务 / 标记完成并填完成说明 |
| `team__resource__list`、`team__resource__create`、`team__resource__end` | 查、登记、结束算力占用 |
| `approval__pending`、`approval__decide` | 待办审批 / 审批决定 |

### 治理：令牌的执行模式与权限域

令牌带两项策略，用户可在「设置 → AI配置 → 个人访问令牌」里调整：

- **执行模式**
  - `ghost_review`（新令牌默认）：写工具**不落库**，只生成一条待人类在看板幽灵卡或群聊确认卡上拍板的提案。
  - `direct`：写工具立即生效。
- **权限域**：`read`、`task:write`、`resource:write`、`library:write`、`destructive`。删除 / 解散 / 清空类动作，以及团队管理、群聊、审批这类未单列的写操作，都算高危，须显式勾选 `destructive`。

**幽灵审阅下的汇报纪律**：写工具立刻返回一份回执——`structuredContent` 顶层是 `applied = false`、`proposalId`、`status`，并随附完整的 `proposal`。这表示「已提交待审，尚未生效」——必须这样如实告诉用户，**不得说已创建、已完成、已写入**。可以提醒用户去项目看板或群聊里拍板。回执里的 `status` 是提交那一刻的状态，之后是否落库要凭 `proposalId` 另查。

提案上显示的来源名是「<令牌名称> via MCP」，取自用户给令牌起的名字，不由调用方指定。

删除 / 解散类动作在幽灵审阅令牌下永不执行；遇到「该动作无法转成待审提案」的提示，如实转告用户，让他决定是否把令牌改成直接写入，不要改走 REST 去绕过。

### 资源与提示词（resources / prompts）

除工具外，网关还开放两类只读内容，都需要令牌带 `read` 权限域：

- **项目快照**：`resources/list` 列出用户能访问的项目，URI 形如 `agilecampus://project/<projectId>`；`resources/read` 返回一段 JSON——项目基本信息、我在项目里的角色、任务状态计数、里程碑、未完成任务（最多 30 条，按截止日排序）。想快速了解一个项目的全貌，读它比连调几个工具省事。
- **内置工作流**：`prompts/list` 列出内置技能（`weekly-report` 周报、`task-breakdown` 任务拆解、`risk-scan` 风险扫描、`meeting-minutes` 会议纪要、`project-retro` 项目复盘）；`prompts/get` 取正文。正文开头附了一段「站内工具 → MCP 工具」的对照，照着把里面的工具名换成 MCP 工具再用；其中生成文档一类的步骤在 MCP 里没有对应工具，成稿直接以文字交付。

### `_meta`：给提案补动机与归属

四个会转成提案的工具（`task__create`、`task__update`、`task__complete`、`team__resource__end`）入参里可以带一个可选的 `_meta` 对象：

```json
{ "taskId": "<uuid>", "completionNote": "Top-1 精度 92.4%，报告已归档",
  "_meta": { "reason": "实验指标已达标，申请标记完成" } }
```

- `reason`：一句话动机，原样展示给拍板的人。建议每次写操作都带上。
- `projectId`：仅 `team__resource__end` 生效（任务类提案固定归属任务所在项目），不填取该团队最近的进行中项目。
- `groupId`：指定提案路由到本人在的哪个群聊（须是本人加入的群）；不填则按项目 / 团队自动匹配。

### 不经 MCP 客户端直接调用

端点是标准 MCP Streamable HTTP（JSON-RPC 2.0），支持 `initialize`、`tools/list`、`tools/call`、`resources/list`、`resources/read`、`prompts/list`、`prompts/get`。网关无状态，不签发会话。

```bash
curl -sS "$AGILECAMPUS_URL/api/mcp" -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"task__list","arguments":{"projectId":"<uuid>"}}}'
```

工具执行失败（越权、缺权限域、参数不合法）返回 `result.isError = true`，原因在 `result.content[0].text`；未知工具才是 JSON-RPC 错误（`-32602`）。

自己拼 JSON-RPC 时，上面的 `_meta` 也可以写在 `params._meta`（与 `name`、`arguments` 平级），两处都有时以 `params._meta` 为准。

## 前置配置

需要两个环境变量（用户在网页「设置 → 个人访问令牌」生成令牌）：

- `AGILECAMPUS_URL`：站点地址，如 `http://localhost:3000`
- `AGILECAMPUS_TOKEN`：令牌明文

**若两者任一缺失**，先停下，引导用户：①登录 AgileCampus →「设置 → 个人访问令牌」生成令牌（明文只显一次）；②把令牌与站点地址配置为上述环境变量（如写入 shell profile 或 `.env`）。配齐后再继续。

## 方式二：REST（`/api/agent/*`）

**注意**：从这里往后的端点都直接写入、**不经幽灵审阅**，写操作立即生效。只在客户端不支持 MCP、或用户明确要求直接写入时使用；执行前向用户确认对象，删除类动作不可恢复。

## 先读后写：自己查 id，别问用户要 uuid

用户只会给名字（「赤壁演习那个项目」）。**先调读端点自行查得 uuid**，不要让用户去地址栏抄。

### 列我的项目（拿 projectId / teamId）

```bash
curl -sS "$AGILECAMPUS_URL/api/agent/projects" -H "Authorization: Bearer $AGILECAMPUS_TOKEN"
# → {"projects":[{"id":"...","name":"赤壁演习","status":"active","teamId":"...",
#     "teamName":"东吴实验室","taskTotal":12,"doneCount":5}]}
```

按 `name` 匹配即得 `id`；同名多个则列出让用户选。

### 项目详情（进度、里程碑）

```bash
curl -sS "$AGILECAMPUS_URL/api/agent/projects/<projectId>" -H "Authorization: Bearer $AGILECAMPUS_TOKEN"
# → {"name":"赤壁演习","myRole":"admin","taskTotal":12,"byStatus":{"todo":5,"doing":2,"done":5},
#     "milestones":[{"id":"...","title":"中期答辩","targetDate":"2026-09-01"}]}
```

### 列任务（拿 taskId）

可选参数：`status`（`todo`/`doing`/`done`）、`assigneeId`、`dueBefore`（`YYYY-MM-DD`）。

```bash
curl -sS "$AGILECAMPUS_URL/api/agent/projects/<projectId>/tasks?status=todo" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN"
```

### 任务详情 / 子任务清单

任务详情含描述、起止日、完成说明、负责人，以及 `predecessors` / `successors`（紧邻的前置/后置任务）。

```bash
curl -sS "$AGILECAMPUS_URL/api/agent/tasks/<taskId>" -H "Authorization: Bearer $AGILECAMPUS_TOKEN"
curl -sS "$AGILECAMPUS_URL/api/agent/tasks/<taskId>/subtasks" -H "Authorization: Bearer $AGILECAMPUS_TOKEN"
```

### 看依赖图（关系图 / 流程图）

```bash
curl -sS "$AGILECAMPUS_URL/api/agent/projects/<projectId>/dependencies" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN"
# → {"dependencies":[{predecessorId, predecessorTitle, successorId, successorTitle, crossLevel, ...}]}
```

## 写入

用 `curl` 调用，读取环境变量，勿把令牌明文写进任何文件或回显。

### 新建项目

需要 `teamId`（从上面列项目的响应里取）与 `name`。**须为该团队 admin**，否则 403。

```bash
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/projects" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"teamId":"<uuid>","name":"<项目名>","startDate":"2026-09-01"}'
```

### 改项目 / 归档

至少给一个字段：`name`、`description`、`startDate`、`endDate`、`status`（`active`/`archived`）。须为 admin。

```bash
curl -sS -X PATCH "$AGILECAMPUS_URL/api/agent/projects/<projectId>" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status":"archived"}'
```

### 在任务下加子任务

所属项目由父任务推得，**无须传 projectId**。父任务删除时子任务级联删除。

```bash
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/tasks/<taskId>/subtasks" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<子任务标题>","priority":"medium"}'
```

### 添加任务

需要 `projectId`（uuid）与 `title`。可选 `description`、`assigneeId`、`startDate`、`dueDate`（`YYYY-MM-DD`）、`milestoneId`、`priority`（`low`/`medium`/`high`）。

```bash
# 推荐：projectId 走路径
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/projects/<projectId>/tasks" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<标题>","priority":"medium"}'

# 旧约（等效）：projectId 走 body
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/tasks" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"<uuid>","title":"<标题>","priority":"medium"}'
```

### 改任务详情

至少给一个字段。`null` = 清空，空串 = 没给（不改）。teacher 只读。

```bash
curl -sS -X PATCH "$AGILECAMPUS_URL/api/agent/tasks/<taskId>" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" -H "Content-Type: application/json" \
  -d '{"description":"新描述","startDate":"2026-11-01","status":"doing"}'
```

可改：`title`、`description`、`assigneeId`、`milestoneId`、`startDate`、`dueDate`、
`status`、`priority`、`completionNote`。

### 调后置任务（依赖）

**增量**语义：`add` 只加、`remove` 只删，没提到的旧后置原样保留；相交时 remove 优先。
路径里的 id 是**前置任务**。后置任务**须与前置任务同级**（同一个父任务，或同为顶层）。
先 `GET /tasks/<id>` 看清现有前后置再动手。

```bash
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/tasks/<predecessorId>/successors" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" -H "Content-Type: application/json" \
  -d '{"add":["<uuid>"],"remove":["<uuid>"]}'
```

护栏：自环/成环、跨项目、跨层级一律 400；历史跨层级边只读，`remove` 它会明确报错。
不确定边界时先问用户，别硬试。

### 填写完成情况（标记完成）

需要 `taskId`（uuid）与 `completionNote`（完成说明）。会把任务置为 `done`。

```bash
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/tasks/complete" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"taskId":"<uuid>","completionNote":"<完成说明>"}'
```

### 登记资源占用

需要 `teamId`（uuid）、`resourceName`、`startTime`（ISO 8601）。可选 `purpose`、`endTime`（省略 = 占用中）。

```bash
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/resource-usage" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"teamId":"<uuid>","resourceName":"GPU-01","purpose":"训练模型","startTime":"2026-07-22T14:00:00Z"}'
```

## 全平台动作入口（团队 / 资源库 / 审批 / 个人设置）

`POST /api/agent/actions` 用 `{"action":"<动作名>","input":{...}}` 调用全部网页能力；`GET /api/agent/actions` 可列全部动作与说明。常用：

```bash
# 建团队（创建者自动成为 admin）
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/actions" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"team.create","input":{"name":"888"}}'

# 按文件名找资源库文件（不区分大小写）
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/actions" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"library.search","input":{"query":"离散数学"}}'

# 删除资源库文件（历史版本一并删除，不可恢复）
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/actions" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"library.item.delete","input":{"itemId":"<uuid>"}}'

# 待办审批 / 审批决定
curl -sS -X POST "$AGILECAMPUS_URL/api/agent/actions" \
  -H "Authorization: Bearer $AGILECAMPUS_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"approval.pending","input":{}}'
```

其他动作：`team.*`、`project.*`、`task.*`、`library.*`、`message.*`、`approval.*`、`me.*`，完整清单见 `docs/agent-api.md` 第 27 节。删除类动作不可恢复，执行前向用户确认对象。

## 要点

- **已接入 MCP 时优先用 MCP 工具**（工具名是「域名__动作」，如 `task__create`）；REST 端点只在客户端不支持 MCP、或用户明确要求直接写入时使用。
- **幽灵审阅下写工具只返回提案**：`applied = false` 就代表「已提交待审，尚未生效」，汇报时必须这样说。
- **需要 uuid 而用户只给了名字**（如项目名、任务标题）时，**先调读端点自查**：`GET /api/agent/projects` 得项目与团队 id，`GET /api/agent/projects/<id>/tasks` 得任务 id。名字对不上或同名多个才回问用户。**绝不臆造 uuid**。
- **解读响应状态**：`200` 成功；`400` 参数错；`401` 令牌无效/缺失/已撤销（提示重新配置或重新生成）；`403` 越权（该令牌主人对目标项目/团队无权限）；`500` 可重试。
- **绝不回显或落盘令牌明文**。
- 完整契约见项目内 `docs/agent-api.md`。
