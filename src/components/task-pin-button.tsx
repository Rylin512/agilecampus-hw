"use client";

/**
 * 极简细线单色 inline SVG 钉子图标（禁止使用原生彩色 Emoji），
 * 自动通过 currentColor 适配 Soft UI（靛蓝）与暗夜玻璃（香槟金）。
 */
export function PinIcon({
  pinned = false,
  className = "h-3.5 w-3.5",
}: {
  pinned?: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M2.5 13.5L6 10" />
      <path
        d="M9.7 2.8l3.5 3.5-1.1 1.1a1.5 1.5 0 0 1-1.3.4l-2 2a2.5 2.5 0 0 1 .2 2.4l-.8.8-5.2-5.2.8-.8a2.5 2.5 0 0 1 2.4.2l2-2a1.5 1.5 0 0 1 .4-1.3z"
        fill={pinned ? "currentColor" : "none"}
        fillOpacity={pinned ? 0.22 : 0}
      />
    </svg>
  );
}

/** 可交互置顶按钮：置于卡片右上角优先级标签左侧，阻止事件冒泡与拖拽触发 */
export function TaskPinButton({
  pinned,
  scope,
  disabled = false,
  onToggle,
}: {
  pinned: boolean;
  scope: "personal" | "project";
  disabled?: boolean;
  onToggle: () => void;
}) {
  const label =
    scope === "personal"
      ? pinned
        ? "取消个人置顶"
        : "置顶到我的工作台"
      : pinned
        ? "取消项目置顶"
        : "置顶到项目看板";

  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={pinned}
      aria-label={label}
      data-tutorial={scope === "project" ? "project-task-pin" : "personal-task-pin"}
      title={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      className={`task-pin-btn relative z-10 shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
        pinned ? "is-pinned" : ""
      }`}
    >
      <PinIcon pinned={pinned} />
    </button>
  );
}

/** 项目页无权限成员看到的低调只读钉子标 */
export function TaskPinReadonlyBadge({ title = "项目已置顶" }: { title?: string }) {
  return (
    <span
      className="task-pin-readonly relative z-10 shrink-0"
      title={title}
      aria-label={title}
    >
      <PinIcon pinned className="h-3.5 w-3.5" />
    </span>
  );
}
