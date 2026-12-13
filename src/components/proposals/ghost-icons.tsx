"use client";

import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

const BASE: IconProps = {
  width: 13,
  height: 13,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
};

/** 盘古守望 / 守护节点 */
export function IconRadar(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="2" />
      <path d="M8 2.5V4M13.5 8H12" />
    </svg>
  );
}

/** 外部 MCP 协议连接 */
export function IconTerminal(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M5 6.5 7 8l-2 1.5M8.5 9.5H11" />
    </svg>
  );
}

/** 群聊听诊 / 对话 */
export function IconChat(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <path d="M3 4.5A2 2 0 0 1 5 2.5h6a2 2 0 0 1 2 2v4.5a2 2 0 0 1-2 2H7l-2.75 2v-2H5a2 2 0 0 1-2-2V4.5Z" />
    </svg>
  );
}

/** 防幻觉护栏盾牌 */
export function IconShield(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <path d="M8 2 3 4v3.8c0 3.1 2.1 5.3 5 6.2 2.9-.9 5-3.1 5-6.2V4L8 2Z" />
      <path d="m6 8.2 1.4 1.4 2.8-2.8" />
    </svg>
  );
}

/** 轻量捕捉 / AI 提炼 */
export function IconSpark(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6 8 2.2Z" />
    </svg>
  );
}

/** 通过 / 勾 */
export function IconCheck(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <path d="m3.5 8.2 3 3 6-6.2" />
    </svg>
  );
}

/** 预警 / 拦截 */
export function IconAlert(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5.2v3.3M8 10.8h.01" />
    </svg>
  );
}

/** 关闭 / 驳回 */
export function IconX(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />
    </svg>
  );
}

/** 一键时空回滚 */
export function IconUndo(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <path d="M4 6.5h5.5a3.25 3.25 0 1 1 0 6.5H7" />
      <path d="M6.2 4.2 3.8 6.5l2.4 2.3" />
    </svg>
  );
}

/** 一键上看板 */
export function IconBoardPush(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <rect x="2.5" y="3" width="11" height="10" rx="2" />
      <path d="M6 3v10M9.5 9.5 11 8l-1.5-1.5" />
    </svg>
  );
}

/** Skill 沉淀标记 */
export function IconLayers(props: IconProps) {
  return (
    <svg {...BASE} {...props}>
      <path d="M8 2.5 2.5 5.5 8 8.5l5.5-3L8 2.5Z" />
      <path d="M2.5 8.5 8 11.5l5.5-3" />
    </svg>
  );
}
