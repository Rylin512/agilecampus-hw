"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";

export type TourVariant = "full" | "quick";

type TourStepDef = {
  /** 主选择器；元素不存在时退回 fallback（页面级容器）。 */
  element: string;
  fallback?: string;
  title: string;
  description: string;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  /** 允许用户在当前高亮区域里实际操作（输入框、按钮等）。 */
  interactive?: boolean;
  /** 快速版教程是否保留这一步（完整版全部展示）。 */
  quick?: boolean;
};

type TourStage = {
  key: string;
  /** 固定路径；不填则不导航。 */
  path?: string;
  /** 动态路径（例如进入第一个项目 / 第一条任务）；返回 null 则跳过本阶段。 */
  resolvePath?: () => string | null;
  /** 页面就绪判定：返回 true 才启动本阶段。 */
  ready?: () => boolean;
  /** 导航前判断：返回 true 则跳过本阶段（例如当前账号没有示例群聊）。 */
  skip?: () => boolean;
  /** 进入阶段前（例如打开消息抽屉 / AI 助手面板）。 */
  onEnter?: () => Promise<void>;
  steps: TourStepDef[];
};

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function firstTeamProjectsHref(): string | null {
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href^="/teams/"]'));
  for (const link of links) {
    const href = link.getAttribute("href") || "";
    if (/^\/teams\/[0-9a-f-]{36}\/projects$/i.test(href)) return href;
  }
  return null;
}

function firstProjectHref(): string | null {
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href^="/projects/"]'));
  for (const link of links) {
    const href = link.getAttribute("href") || "";
    if (/^\/projects\/[0-9a-f-]{36}$/i.test(href)) return href;
  }
  return null;
}

function firstTaskHref(): string | null {
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/tasks/"]'));
  for (const link of links) {
    const href = link.getAttribute("href") || "";
    if (/^\/projects\/[0-9a-f-]{36}\/tasks\/[0-9a-f-]{36}$/i.test(href)) return href;
  }
  return null;
}

function openedPanel(selector: string): Element | null {
  const el = document.querySelector(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return rect.width > 20 && rect.left < window.innerWidth ? el : null;
}

/** 比较路由时带 query（AI 配置按 ?tab= 分模块）；不含 query 的目标只看 pathname */
function routeMatches(target: string): boolean {
  if (target.includes("?")) {
    return `${window.location.pathname}${window.location.search}` === target;
  }
  return window.location.pathname === target;
}

const STAGES: TourStage[] = [
  {
    key: "workbench",
    path: "/dashboard",
    ready: () => Boolean(document.querySelector('[data-tutorial="workbench-dashboard"]')),
    steps: [
      {
        element: '[data-tutorial="app-nav"]',
        fallback: "header.app-topbar",
        title: "功能导航",
        description: "在这里切换工作台、所有项目、我的团队、资源库和 AI 配置。",
        side: "bottom",
        align: "center",
        quick: true,
      },
      {
        element: '[data-tutorial="topbar-actions"]',
        fallback: "header.app-topbar",
        title: "快捷入口",
        description: "右上角可以打开 AI 助手、消息中心与设置菜单。",
        side: "bottom",
        align: "end",
        quick: true,
      },
      {
        element: '[data-tutorial="settings-button"]',
        fallback: '[data-tutorial="topbar-actions"]',
        title: "设置菜单",
        description: "在这里修改个人信息、绑定飞书、设置时区、切换界面风格，也可以随时重新打开新手教程。",
        side: "bottom",
        align: "end",
      },
      {
        element: '[data-tutorial="app-rail"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "常驻栏",
        description: "左侧常驻栏固定常用入口，展开后可快速跳转到常用页面与卡片。",
        side: "right",
        align: "center",
      },
      {
        element: '[data-tutorial="workbench-dashboard"]',
        fallback: "main",
        title: "工作台",
        description: "登录后的总览：任务看板、日程安排、最近动态和常用卡片都在这里。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="dashboard-edit"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "编辑工作台",
        description: "点击这里进入编辑模式：自由拖动、缩放、增删卡片，调整好后点「完成」保存布局。",
        side: "bottom",
        align: "end",
      },
      {
        element: '[data-widget-type="task_board"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "我的任务看板",
        description: "汇总分配给你的任务，可直接拖动卡片改变状态；点击卡片标题进入任务详情，右上角图钉可把任务个人置顶到我自己的工作台。",
        side: "bottom",
        align: "center",
        quick: true,
      },
      {
        element: '[data-widget-type="schedule"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "日程安排",
        description: "查看任务截止日期、个人日程与计划排期；点击月历中的某一天可查看当日任务的官方起止时间与计划安排，点击右下角加号可以添加新事项。",
        side: "top",
        align: "center",
        quick: true,
      },
      {
        element: '[data-widget-type="activity_feed"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "最近动态",
        description: "在这里查看项目伙伴的最新协作动态，未读会有红点，也可以按项目筛选或清除记录。",
        side: "top",
        align: "center",
        quick: true,
      },
      {
        element: '[data-widget-type="library"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "资源库入口",
        description: "任务附件、私信/群文件与助手生成的文件会汇总到资源库；示例账号包含 Markdown、CSV、Word、Excel、PPT、PDF、图片与压缩包等多种类型，点击「进入」即可查看。",
        side: "top",
        align: "center",
        quick: true,
      },
      {
        element: '[data-widget-type="approvals"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "待办审批",
        description: "你是审批人时，这里会汇总任务完成申请、资源占用申请与项目结题申请；示例账号已预置待审批的任务完成与资源占用申请，可直接点击通过或拒绝。",
        side: "top",
        align: "center",
        quick: true,
      },
      {
        element: '[data-widget-type="resource_usage"]',
        fallback: '[data-tutorial="workbench-dashboard"]',
        title: "团队资源占用",
        description: "查看所在团队共享资源（GPU、设备、场地等）的占用中与已结束记录；点击资源名可进入团队资源占用页登记或结束占用。",
        side: "top",
        align: "center",
        quick: true,
      },
    ],
  },
  {
    key: "teams",
    path: "/teams",
    ready: () => Boolean(document.querySelector('[data-tutorial="team-forms"]')),
    steps: [
      {
        element: '[data-tutorial="team-forms"]',
        fallback: '[data-tutorial="teams-page"]',
        title: "创建或加入团队",
        description: "创建一个新团队，或输入邀请码加入同学所在的团队；新账号已预置一个「示例团队」方便直接体验。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="team-list"]',
        fallback: '[data-tutorial="team-forms"]',
        title: "我的团队",
        description: "团队卡片能看到角色和邀请码，上方可按名称、角色和创建时间筛选排序。",
        side: "top",
        align: "center",
      },
      {
        element: '[data-tutorial="team-actions"]',
        fallback: '[data-tutorial="team-list"]',
        title: "团队功能入口",
        description: "从团队卡片进入项目、资源库、资源占用、成员管理、标签与权限管理；权限管理里还能授予「项目看板置顶」等四项权限，管理员可在这里解散团队，成员可退出团队。",
        side: "top",
        align: "center",
      },
    ],
  },
  {
    key: "team-projects",
    resolvePath: firstTeamProjectsHref,
    ready: () => Boolean(document.querySelector('[data-tutorial="team-projects-page"]')),
    steps: [
      {
        element: '[data-tutorial="team-projects-page"]',
        fallback: "main",
        title: "团队项目列表",
        description: "从团队卡片点「项目」进入这里，查看该团队全部项目的状态、周期与描述，点击项目即可进入主页；结题审批中的项目会带角标。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="team-project-create"]',
        fallback: '[data-tutorial="team-projects-page"]',
        title: "创建项目",
        description: "团队管理员在这里填写项目名称、描述与起止日期即可创建新项目，创建后可继续添加里程碑、新建任务并邀请成员加入团队。",
        side: "top",
        align: "center",
        interactive: true,
      },
    ],
  },
  {
    key: "team-resources",
    resolvePath: () => {
      const m = window.location.pathname.match(/^\/teams\/[0-9a-f-]{36}\/projects$/i);
      return m ? `/teams/${m[0].split("/")[2]}/resources` : null;
    },
    ready: () => Boolean(document.querySelector('[data-tutorial="team-resources-page"]')),
    steps: [
      {
        element: '[data-tutorial="team-resources-page"]',
        fallback: "main",
        title: "团队资源占用",
        description: "登记谁在何时占用了哪项共享资源；示例团队已预置占用中与已结束的记录，并有一份待审批的资源占用申请。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="resource-form"]',
        fallback: '[data-tutorial="team-resources-page"]',
        title: "登记资源占用",
        description: "填写资源名称、用途与起止时间；有资源审核权的成员登记后立即生效，其他成员登记会进入待办审批。",
        side: "top",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="resource-list"]',
        fallback: '[data-tutorial="team-resources-page"]',
        title: "占用记录与用时统计",
        description: "左侧记录标出占用中与已结束时长，可在本人或管理员权限下结束占用；上方按成员与资源统计用时。",
        side: "top",
        align: "center",
      },
    ],
  },
  {
    key: "projects",
    path: "/projects",
    ready: () => Boolean(document.querySelector('[data-tutorial="projects-page"]')),
    steps: [
      {
        element: '[data-tutorial="projects-page"]',
        fallback: "main",
        title: "所有项目",
        description: "这里汇总你参与的全部项目；示例账号里已准备好两个可自由修改的示例项目。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="project-filters"]',
        fallback: '[data-tutorial="projects-page"]',
        title: "搜索与筛选",
        description: "可按项目名称搜索，并按状态、团队、创建时间或最早创建排序，筛选条件即时生效。",
        side: "bottom",
        align: "center",
      },
      {
        element: ".project-card",
        fallback: '[data-tutorial="projects-page"]',
        title: "项目卡片",
        description: "卡片展示状态、所属团队、任务数与完成进度；点击进入项目主页。",
        side: "bottom",
        align: "center",
        quick: true,
      },
    ],
  },
  {
    key: "project",
    resolvePath: firstProjectHref,
    ready: () => Boolean(document.querySelector('[data-tutorial="project-header"]')),
    steps: [
      {
        element: '[data-tutorial="project-header"]',
        fallback: '[data-tutorial="project-page"]',
        title: "项目主页",
        description: "项目抬头与视图导航：看板、时间线、流程图、关系图、燃尽图和贡献度都在这里切换。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="project-subnav"]',
        fallback: '[data-tutorial="project-header"]',
        title: "视图导航",
        description: "看板适合日常推进；时间线看排期，流程图与关系图看依赖，燃尽/贡献度用于复盘；右侧「项目 Skill」查看团队沉淀，并支持 AI 归纳精简。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="project-skill-shortcut"]',
        fallback: '[data-tutorial="project-subnav"]',
        title: "项目 Skill",
        description: "点这里查看本项目 SKILL.md 规范与排坑记录；群聊里批准的 Skill 草稿会自动追加进来，也可以点「AI 归纳精简」生成新旧 Diff 后确认写入资源库；外部智能体还能通过 MCP 资源模板 agilecampus://project/<id>/skill.md 读取当前 SKILL.md。",
        side: "bottom",
        align: "end",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="project-overview"]',
        fallback: '[data-tutorial="project-page"]',
        title: "项目概览",
        description: "集中查看项目状态、周期、任务进度、成员、里程碑数量和项目描述。",
        side: "top",
        align: "center",
      },
      {
        element: '[data-tutorial="project-acceptance"]',
        fallback: '[data-tutorial="project-overview"]',
        title: "结题验收",
        description: "任务全部完成后，有权限的成员可直接结题，其他成员可发起结题验收申请；已结题项目也可恢复为进行中。",
        side: "bottom",
        align: "end",
      },
      {
        element: '[data-tutorial="project-milestones"]',
        fallback: '[data-tutorial="project-overview"]',
        title: "里程碑管理",
        description: "查看项目关键节点与目标日期；团队管理员可以在这里直接添加新里程碑。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="project-board-filters"]',
        fallback: '[data-tutorial="project-board"]',
        title: "看板筛选与分组",
        description: "按指派人、优先级、标签、里程碑或「仅看逾期」筛选任务，还可切换按状态、指派人、优先级或里程碑分组。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="project-board"]',
        fallback: '[data-tutorial="project-page"]',
        title: "项目看板",
        description: "拖动任务卡片即可切换待办 / 进行中 / 已完成等状态（待审批任务会归入待审批列）；点击卡片标题进入任务详情。卡片右上角图钉可把任务置顶到项目看板（团队可见），工作台中则是个人置顶。",
        side: "top",
        align: "center",
        quick: true,
      },
      {
        element: '[data-ghost-proposal-id]',
        fallback: '[data-tutorial="project-board"]',
        title: "幽灵卡片与防幻觉护栏",
        description: "盘古守望、外部 MCP 与群聊听诊生成的提案会先以「幽灵卡」停在看板上，不会直接修改真实任务。点卡片上的盾牌分数查看 6 维确定性护栏与盘古复核，再选择采纳落库（30 秒内可一键回滚）或忽略。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="project-task-pin"]',
        fallback: '[data-tutorial="project-board"]',
        title: "项目置顶",
        description: "有「项目看板置顶」权限的成员可点击卡片右上角图钉，把关键任务固定到所在列最前；置顶对团队所有人可见，与工作台的个人置顶互不影响。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="project-task-database"]',
        fallback: '[data-tutorial="project-board"]',
        title: "任务数据库",
        description: "以表格方式只读总览项目全部任务（含子任务）的状态、优先级、负责人、里程碑与标签，可按类型筛选，点任务名进入详情。",
        side: "top",
        align: "center",
      },
      {
        element: '[data-tutorial="new-task-form"]',
        fallback: '[data-tutorial="project-page"]',
        title: "新建任务",
        description: "填写标题、描述、负责人、里程碑、优先级和起止日期，并选择完成后是否需要审批；创建后会立即出现在看板中。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="project-attachments"]',
        fallback: '[data-tutorial="project-page"]',
        title: "附件中心",
        description: "汇总整个项目各任务的附件，可点击预览文件，或点「查看全部」按任务查看项目文件。",
        side: "top",
        align: "center",
      },
      {
        element: '[data-tutorial="project-comments"]',
        fallback: '[data-tutorial="project-page"]',
        title: "项目留言板",
        description: "项目整体的讨论区：可以发布留言、编辑或删除自己的留言，输入 @ 可提醒团队成员。",
        side: "top",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="project-activity"]',
        fallback: '[data-tutorial="project-page"]',
        title: "最新记录与任务分布",
        description: "左侧是本项目的全部协作动态，右侧饼图统计任务状态分布；动态支持标记已读、单条删除与清除记录。",
        side: "top",
        align: "center",
      },
    ],
  },
  {
    key: "task",
    resolvePath: firstTaskHref,
    ready: () => Boolean(document.querySelector('[data-tutorial="task-page"]')),
    steps: [
      {
        element: '[data-tutorial="task-header"]',
        fallback: '[data-tutorial="task-page"]',
        title: "任务详情",
        description: "这里展示任务标题、状态、优先级、负责人、起止日期和创建/更新时间，左上角可返回项目。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="task-overview"]',
        fallback: '[data-tutorial="task-page"]',
        title: "任务信息与编辑",
        description: "查看任务描述、标签、负责人、里程碑、日期与后置任务依赖；点击「编辑」可修改属性，也可以在这里删除任务。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="task-subtasks"]',
        fallback: '[data-tutorial="task-page"]',
        title: "子任务",
        description: "把大任务拆成小步骤：勾选即可完成/重开子任务，也可以继续添加、删除子任务。",
        side: "top",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="task-attachments"]',
        fallback: '[data-tutorial="task-page"]',
        title: "任务附件",
        description: "从本地上传或从资源库选取文件；点击文件可预览，支持在线编辑（文本/Word/表格/演示文稿）、下载和删除。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="task-comments"]',
        fallback: '[data-tutorial="task-page"]',
        title: "任务留言板",
        description: "围绕任务展开讨论，输入 @ 可提醒团队成员；可以编辑或删除自己的留言。",
        side: "top",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="task-activity"]',
        fallback: '[data-tutorial="task-page"]',
        title: "任务动态",
        description: "自动记录任务的创建、字段变更、子任务与附件操作；可标记已读、删除记录或清除自己的记录。",
        side: "top",
        align: "center",
      },
    ],
  },
  {
    key: "library",
    path: "/library",
    ready: () => Boolean(document.querySelector('[data-tutorial="library-browser"]')),
    steps: [
      {
        element: '[data-tutorial="library-browser"]',
        fallback: '[data-tutorial="library-page"]',
        title: "资源库",
        description: "任务附件、私信、群文件与助手生成的文件会汇总到这里；同名文件自动合并为多个版本，团队库还支持按所属项目筛选，示例账号已预置 Markdown、CSV、Word、Excel、PPT、PDF、图片、JSON 与压缩包等多种文件类型。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="library-actions"]',
        fallback: '[data-tutorial="library-browser"]',
        title: "新建、上传与同步",
        description: "顶部面包屑可返回上级文件夹；可新建文件夹、上传本地文件，或点「立即同步」马上汇总最新来源文件。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="library-toolbar"]',
        fallback: '[data-tutorial="library-browser"]',
        title: "搜索与筛选",
        description: "按文件类型筛选、搜索文件名、选择排序方式和升降序；团队资源库还提供「所属项目」筛选（全部项目 / 具体项目 / 团队通用文件），便于快速定位某个项目的沉淀文件。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="library-list"]',
        fallback: '[data-tutorial="library-browser"]',
        title: "文件夹与文件列表",
        description: "默认按来源分文件夹（任务附件/私信/群聊/助手生成/手动上传，团队库另有项目 Skill）；点击文件可预览最新版、恢复历史版本或在线编辑 Word/Excel/PPT/文本；右键文件/文件夹可预览、下载、重命名、移动、复制/粘贴（支持跨资源库）、删除和查看属性（大小、版本、来源、操作者等），项目 Skill 文件还能选「AI 归纳精简」；右键空白处可新建文件夹、上传文件或粘贴；按 Esc 或点空白处可关闭菜单。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="library-ops"], .library-ops',
        fallback: '[data-tutorial="library-browser"]',
        title: "操作日志",
        description: "记录谁在何时上传、同步、重命名、移动、恢复版本或删除了文件，方便团队追溯文件变更。",
        side: "top",
        align: "center",
      },
    ],
  },
  {
    key: "messages",
    ready: () => Boolean(document.querySelector('[data-tutorial="messages-page"]')),
    onEnter: async () => {
      if (window.location.pathname.startsWith("/messages")) return;
      const toggle = document.querySelector<HTMLButtonElement>('[data-tutorial="messages-toggle"]');
      if (toggle) toggle.click();
    },
    steps: [
      {
        element: '[data-tutorial="messages-page"]',
        fallback: "main",
        title: "消息中心",
        description: "顶栏「消息」打开消息中心，支持个人私信、群聊、群文件和审批系统消息；示例账号已预置示例个人聊天与「校园活动策划讨论群」。",
        side: "left",
        align: "center",
      },
      {
        element: '[data-tutorial="messages-sidebar"]',
        fallback: '[data-tutorial="messages-page"]',
        title: "找人开聊与发起群聊",
        description: "输入用户名搜索即可发起私信，也可以点「发起群聊」创建群聊并邀请成员；群邀请会显示在列表上方。",
        side: "right",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="messages-conv-list"]',
        fallback: '[data-tutorial="messages-sidebar"]',
        title: "会话列表与系统消息",
        description: "私信、群聊和系统消息统一列在这里，未读有红点；右键会话可快速打开对话、复制名称或最近一条消息，群聊还能直接打开群管理或群文件；示例账号的「示例成员·林夏」私信和「校园活动策划讨论群」都已准备好，系统消息里可查看并处理任务完成、资源占用与结题审批。",
        side: "right",
        align: "center",
        quick: true,
      },
      {
        element: '[data-tutorial="messages-thread"], [data-tutorial="messages-group-thread"]',
        fallback: '[data-tutorial="messages-page"]',
        title: "消息右键菜单",
        description: "在私信或群聊中右键任意消息气泡，可复制消息内容、转发到其他私信或群聊（原文与附件原样发送）、删除自己发送的消息、复制附件链接或下载附件；右键系统消息可复制通知内容或打开审批详情。",
        side: "top",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="messages-composer"]',
        fallback: '[data-tutorial="messages-page"]',
        title: "发送消息与群文件",
        description: "Enter 发送、Shift+Enter 换行；可上传本地附件或从资源库选取文件；群聊里点上方「群文件」可预览并把群文件同步到团队/个人资源库（实时跟进或仅当前版本）。",
        side: "top",
        align: "center",
        interactive: true,
      },
    ],
  },
  {
    key: "messages-group",
    onEnter: async () => {
      const btn = document.querySelector<HTMLButtonElement>(
        '[data-tutorial="messages-conv-list"] [data-conv-kind="group"]',
      );
      if (btn) btn.click();
      await sleep(500);
    },
    skip: () =>
      !document.querySelector('[data-tutorial="messages-conv-list"] [data-conv-kind="group"]'),
    ready: () => Boolean(document.querySelector('[data-tutorial="messages-group-thread"]')),
    steps: [
      {
        element: '[data-tutorial="messages-group-thread"]',
        fallback: '[data-tutorial="messages-page"]',
        title: "群聊确认卡与气泡听诊",
        description: "群聊里的明确分工或团队共识会被盘点成待确认提案：气泡下方出现「一键上看板 / 批准沉淀」迷你条，或显示完整的交互确认卡；点体检按钮可查看 6 维护栏，批准后落库并支持 30 秒回滚；右键消息气泡可复制内容、转发、删除自己发送的消息、复制附件链接或下载附件。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="messages-group-files"]',
        fallback: '[data-tutorial="messages-page"]',
        title: "群文件同步到资源库",
        description: "打开群文件可预览/下载群内附件，还能选择存入个人或团队资源库、挑选文件夹，并决定「实时跟进同群同名新版本」或「仅同步当前版本」。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
    ],
  },
  {
    key: "settings-assistant",
    path: "/settings?tab=assistant",
    ready: () => Boolean(document.querySelector('[data-tutorial="ai-helper-settings"]')),
    steps: [
      {
        element: '[data-tutorial="settings-page"]',
        fallback: "main",
        title: "AI 配置",
        description: "顶栏「AI配置」进入这里：按模块管理助手记忆、个人技能、MCP 与访问令牌，以及飞书 / 钉钉 / 外部 Bot 消息推送通道。",
        side: "bottom",
        align: "center",
        quick: true,
      },
      {
        element: '[data-tutorial="settings-tabs"]',
        fallback: '[data-tutorial="settings-page"]',
        title: "AI 配置模块",
        description: "助手与记忆、个人技能、MCP 与令牌、消息推送四个模块统一在顶部胶囊 Tab 切换（个人访问令牌与开放控制台同属「MCP 与令牌」）。",
        side: "bottom",
        align: "center",
      },
      {
        element: '[data-tutorial="ai-helper-settings"]',
        fallback: '[data-tutorial="settings-page"]',
        title: "助手记忆与个人背景",
        description: "设置每轮发送给助手的上下文条数，维护它了解你的个人背景（示例账号已预置一条个人背景），还可以导入/导出记忆或清空历史对话。",
        side: "top",
        align: "center",
        interactive: true,
      },
    ],
  },
  {
    key: "settings-skills",
    path: "/settings?tab=skills",
    ready: () => Boolean(document.querySelector('[data-tutorial="ai-skills"]')),
    steps: [
      {
        element: '[data-tutorial="ai-skills"]',
        fallback: '[data-tutorial="settings-page"]',
        title: "技能管理",
        description: "启用内置技能，或导入/手写自定义技能；示例账号已预置「活动策划进度同步」技能。技能是给助手看的工作流说明，只属于你个人。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
    ],
  },
  {
    key: "settings-tokens",
    path: "/settings?tab=mcp",
    ready: () => Boolean(document.querySelector('[data-tutorial="personal-tokens"]')),
    steps: [
      {
        element: '[data-tutorial="personal-tokens"]',
        fallback: '[data-tutorial="settings-page"]',
        title: "个人访问令牌与治理策略",
        description: "个人访问令牌与 MCP 开放控制台同在「MCP 与令牌」Tab；令牌供 Claude Code 等外部程序以你的身份调用 API，可设置「幽灵审阅 / 直写」执行模式和权限域，示例账号已预置一枚幽灵审阅令牌，令牌明文只在生成时显示一次。",
        side: "top",
        align: "center",
      },
    ],
  },
  {
    key: "settings-mcp",
    path: "/settings?tab=mcp",
    ready: () => Boolean(document.querySelector('[data-tutorial="mcp-hub"]')),
    steps: [
      {
        element: '[data-tutorial="mcp-hub"]',
        fallback: '[data-tutorial="settings-page"]',
        title: "MCP 开放控制台",
        description: "把全平台动作以标准 MCP 工具开放给 Claude Code、Cursor、OpenCode 等外部智能体；除读写工具外，还支持读取任务附件、下载资源库文件与读取项目 SKILL.md（资源模板 agilecampus://project/<id>/skill.md）；幽灵审阅令牌下的写操作只生成待你拍板的提案，示例幽灵卡中有一条「Claude Code via MCP」来源的提案。",
        side: "top",
        align: "center",
        quick: true,
      },
      {
        element: '[data-tutorial="mcp-connection"]',
        fallback: '[data-tutorial="mcp-hub"]',
        title: "MCP 客户端接入",
        description: "复制 /api/mcp 地址，并选择 Claude Code、Cursor、OpenCode 等客户端配置模板，把占位符替换为你的个人访问令牌即可连接；令牌执行模式决定写操作转待审提案还是直写，权限域决定可调用工具。REST /api/agent/* 继续可用但不经过幽灵审阅。",
        side: "top",
        align: "center",
      },
      {
        element: '[data-tutorial="mcp-sandbox"]',
        fallback: '[data-tutorial="mcp-hub"]',
        title: "幽灵模式现场试跑",
        description: "选一个工具、目标项目或任务直接试跑：写操作一律只生成幽灵提案，不修改任何真实数据，生成的提案可去项目看板或群聊里拍板。",
        side: "top",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="mcp-tools"]',
        fallback: '[data-tutorial="mcp-hub"]',
        title: "工具目录与权限分级",
        description: "工具目录由全平台动作自动生成，可按「可幽灵审阅 / 全部 / 只读 / 高危」筛选并搜索工具名或参数；READ 直接执行、WRITE → 幽灵生成待审提案、WRITE → 直写仅直写令牌生效、DESTRUCTIVE 仅直写且勾选高危权限域。网关还开放项目快照、SKILL.md 资源与内置工作流 prompts。",
        side: "top",
        align: "center",
        interactive: true,
      },
    ],
  },
  {
    key: "settings-webhooks",
    path: "/settings?tab=webhooks",
    ready: () => Boolean(document.querySelector('[data-tutorial="external-webhook"]')),
    steps: [
      {
        element: '[data-tutorial="external-webhook"]',
        fallback: '[data-tutorial="settings-page"]',
        title: "个人消息推送与多渠道订阅",
        description: "在「消息推送」Tab 自助绑定飞书群机器人、钉钉群机器人与通用外部 Bot：填写订阅名称、Webhook 地址与加签密钥，勾选「新提案提醒 / 审批结果 / 临期任务催办」，还可以启用/停用、一键发送测试卡片、查看最近投递状态或删除订阅；每个账号的订阅互相隔离。",
        side: "top",
        align: "center",
        quick: true,
      },
      {
        element: '[data-tutorial="webhook-integration"]',
        fallback: '[data-tutorial="external-webhook"]',
        title: "入站回调与开发者接入",
        description: "展开底部文档可复制外部 Bot 入站 Endpoint、飞书卡片审批回调、钉钉 HMAC-SHA256 回调与临期任务定时推送接口，查看提案 cURL / 每日临期推送 cURL / JSON Payload 示例，以及未配置个人订阅时的环境变量兜底说明。",
        side: "top",
        align: "center",
        interactive: true,
      },
    ],
  },
  {
    key: "assistant",
    onEnter: async () => {
      const toggle = document.querySelector<HTMLButtonElement>('[data-tutorial="assistant-toggle"]');
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
    },
    ready: () => Boolean(openedPanel("#assistant-panel")),
    steps: [
      {
        element: "#assistant-panel",
        fallback: "main",
        title: "AI 助手",
        description: "右侧 AI 助手采用极简 2 层顶栏：上层是历史对话、新建、生成文件与整页切换，下层一行用于绑定项目上下文；可以跨项目问事、读取任务/消息/资源库，写操作会先生成待确认草案，确认后才会执行。",
        side: "left",
        align: "center",
        quick: true,
      },
      {
        element: '[data-tutorial="assistant-conversations"]',
        fallback: "#assistant-panel",
        title: "新建对话与历史浮层",
        description: "点顶栏「＋」开启新对话，对话只属于你、队友看不到；点左侧当前标题打开历史对话浮层：支持按项目、按分类、消息标签三个视角切换检索（示例账号已预置 3 条按项目归类并带标签的示例对话），右键会话可切换、复制标题、重命名、设为未指定项目/清除分类或删除。浮层悬浮覆盖聊天区，不挤压聊天流。",
        side: "bottom",
        align: "center",
        quick: true,
      },
      {
        element: '[data-tutorial="assistant-project-context"]',
        fallback: "#assistant-panel",
        title: "项目上下文",
        description: "顶部单行项目绑定条可为当前对话选择归属项目，选择后会持久化保存到该对话：对话会自动带上项目的动态、留言与任务，切回历史对话也仍按该项目分组；不手动选择时默认跟随当前页面（在项目页打开会自动带入该项目），项目归档后仍显示名称。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
      {
        element: '[data-tutorial="assistant-history"]',
        fallback: "#assistant-panel",
        title: "历史对话三视角",
        description: "点击顶栏对话标题打开历史对话浮层，可在「按项目 / 按分类 / 消息标签」之间切换：按项目视图会用持久化归属把对话分组（含「未指定项目」兜底组），按分类视图支持自动归类，消息标签视图可直接跳到带标签的助手答复。按 Esc 或点浮层外部关闭。",
        side: "bottom",
        align: "start",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="assistant-files"]',
        fallback: "#assistant-panel",
        title: "生成文件浮层",
        description: "顶栏右侧文件图标会显示助手生成文件数量角标；点开浮层可跨会话查看生成文件（示例账号预置了 AI 活动流程摘要与读书分享会提纲）、跳回对应答复，并直接预览或下载。与历史对话浮层互斥收纳，不会挤压聊天区。",
        side: "bottom",
        align: "end",
        interactive: true,
      },
      {
        element: "#assistant-panel .agent-composer-input",
        fallback: "#assistant-panel",
        title: "向助手提问",
        description: "支持纯回车发送、Shift+Enter 换行与输入法选词保护；可直接粘贴或拖拽截图上传（助手会当文件读取/转存），也能从资源库选附件作为上下文。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="assistant-messages"]',
        fallback: "#assistant-panel",
        title: "助手消息右键菜单",
        description: "右键任意对话气泡可复制消息内容；助手回复还能打开标签编辑（添加/管理标签），打好的标签可在历史对话浮层的「消息标签」视角检索并跳转定位，也可以删除这一轮对话（提问与回复成对删除，已确认落库的改动不会撤销）。",
        side: "top",
        align: "center",
        interactive: true,
        quick: true,
      },
      {
        element: '[data-tutorial="assistant-mode-toggle"]',
        fallback: "#assistant-panel",
        title: "整页 / 浮窗切换",
        description: "点这里可在右侧浮窗与整页 AI 助手之间切换；整页模式适合长对话与多附件整理，切回浮窗会回到进入助手前的页面。",
        side: "bottom",
        align: "center",
        interactive: true,
      },
    ],
  },
];

function stagesFor(variant: TourVariant): TourStage[] {
  if (variant === "full") return STAGES;
  return STAGES.map((stage) => ({
    ...stage,
    steps: stage.steps.filter((step) => step.quick),
  })).filter((stage) => stage.steps.length > 0);
}

const QUICK_STAGES = stagesFor("quick");

export const TOUR_STEP_COUNTS: Record<TourVariant, number> = {
  full: STAGES.reduce((sum, stage) => sum + stage.steps.length, 0),
  quick: QUICK_STAGES.reduce((sum, stage) => sum + stage.steps.length, 0),
};

function elementFor(step: TourStepDef): () => Element {
  return () => {
    return (
      document.querySelector(step.element) ??
      (step.fallback ? document.querySelector(step.fallback) : null) ??
      document.querySelector("main") ??
      document.body
    );
  };
}

function closeAssistantIfOpened(): void {
  const toggle = document.querySelector<HTMLButtonElement>('[data-tutorial="assistant-toggle"]');
  if (toggle && toggle.getAttribute("aria-expanded") === "true") toggle.click();
}

/**
 * 新手教程引导：driver.js 高亮 + 气泡，按页面分阶段自动导航。
 * 首次登录由欢迎页「开始吧！」触发；也可在「设置 → 新手教程」重新打开。
 */
export function TutorialTour({
  open,
  variant = "full",
  onFinish,
}: {
  open: boolean;
  variant?: TourVariant;
  onFinish: () => void;
}) {
  const router = useRouter();
  const runIdRef = useRef(0);
  const driverRef = useRef<Driver | null>(null);
  const stoppedRef = useRef(false);
  const finishedRef = useRef(false);
  const onFinishRef = useRef(onFinish);

  useEffect(() => {
    onFinishRef.current = onFinish;
  }, [onFinish]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const runId = ++runIdRef.current;
    stoppedRef.current = false;
    finishedRef.current = false;
    const stages = stagesFor(variant);
    const totalRef = {
      value: stages.reduce((sum, stage) => sum + stage.steps.length, 0),
    };
    let offset = 0;
    const preSkipped = new Set<string>();
    const dropSteps = (stage: TourStage) => {
      if (preSkipped.has(stage.key)) return;
      totalRef.value -= stage.steps.length;
    };

    const finish = () => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      stoppedRef.current = true;
      runIdRef.current += 1;
      driverRef.current?.destroy();
      driverRef.current = null;
      closeAssistantIfOpened();
      onFinishRef.current();
    };

    const waitUntil = async (check: () => boolean, timeoutMs = 9000): Promise<boolean> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (cancelled || runId !== runIdRef.current) return false;
        if (check()) return true;
        await sleep(120);
      }
      return false;
    };

    const startStage = async (stageIndex: number) => {
      if (cancelled || runId !== runIdRef.current || stoppedRef.current) return;
      if (stageIndex >= stages.length) {
        finish();
        return;
      }
      const stage = stages[stageIndex];

      let path: string | null = null;
      if (stage.resolvePath) path = stage.resolvePath();
      else if (stage.path) path = stage.path;

      if (stage.resolvePath && !path) {
        dropSteps(stage);
        await startStage(stageIndex + 1);
        return;
      }
      if (stage.skip?.()) {
        dropSteps(stage);
        await startStage(stageIndex + 1);
        return;
      }

      if (path && !routeMatches(path)) {
        router.push(path);
      }
      if (path) {
        const ok = await waitUntil(
          () =>
            routeMatches(path) &&
            (stage.ready ? stage.ready() : Boolean(document.querySelector(stage.steps[0].element))),
        );
        if (!ok) {
          dropSteps(stage);
          await startStage(stageIndex + 1);
          return;
        }
      } else {
        await stage.onEnter?.();
        const ok = await waitUntil(() => (stage.ready ? stage.ready() : true));
        if (!ok) {
          dropSteps(stage);
          await startStage(stageIndex + 1);
          return;
        }
      }
      if (cancelled || runId !== runIdRef.current || stoppedRef.current) return;

      // 到达项目列表后，若没有任何项目，说明「项目主页 / 任务详情」两阶段都会跳过；
      // 提前把它们的步数从总进度里扣掉，避免气泡里总步数中途乱跳。
      if (stage.key === "projects" && !firstProjectHref()) {
        for (const skippedStage of stages) {
          if (skippedStage.key !== "project" && skippedStage.key !== "task") continue;
          preSkipped.add(skippedStage.key);
          totalRef.value -= skippedStage.steps.length;
        }
      }

      const stageOffset = offset;
      offset += stage.steps.length;
      const steps = stage.steps.map((step) => ({
        element: elementFor(step),
        disableActiveInteraction: !step.interactive,
        popover: {
          title: step.title,
          description: step.description,
          side: step.side,
          align: step.align,
        },
      }));

      let skipButton: HTMLButtonElement | null = null;
      const driverObj = driver({
        steps,
        animate: true,
        duration: 350,
        showProgress: true,
        progressText: "{{current}} / {{total}}",
        allowClose: false,
        allowKeyboardControl: true,
        stagePadding: 8,
        stageRadius: 14,
        overlayOpacity: 0.55,
        nextBtnText: "下一步",
        prevBtnText: "上一步",
        doneBtnText: "完成",
        showButtons: ["next", "previous"],
        popoverClass: "ac-tutorial-popover",
        onPopoverRender: (popover, opts) => {
          const index =
            typeof opts.index === "number" ? opts.index : (opts.state.activeIndex ?? 0);
          popover.progress.textContent = `${stageOffset + index + 1}/${totalRef.value}`;
          if (!skipButton) {
            skipButton = document.createElement("button");
            skipButton.type = "button";
            skipButton.className = "ac-tutorial-skip";
            skipButton.textContent = "跳过教程";
            skipButton.addEventListener("click", () => {
              finish();
            });
            const nav = popover.footer.querySelector(".driver-popover-navigation-btns");
            if (nav) popover.footer.insertBefore(skipButton, nav);
            else popover.footer.prepend(skipButton);
          }
        },
        onDestroyed: (_element, _step, opts) => {
          if (stoppedRef.current || cancelled || runId !== runIdRef.current) return;
          driverRef.current = null;
          if (opts.reason === "done") {
            // 完成本阶段，自动进入下一阶段页面
            void startStage(stageIndex + 1);
          } else {
            finish();
          }
        },
      });
      driverRef.current = driverObj;
      driverObj.drive();
    };

    void startStage(0);

    return () => {
      cancelled = true;
      stoppedRef.current = true;
      runIdRef.current += 1;
      driverRef.current?.destroy();
      driverRef.current = null;
    };
  }, [open, variant, router]);

  return null;
}
