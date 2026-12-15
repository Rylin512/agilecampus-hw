import React from "react";
import "./brand-logo.css";

export type BrandLogoSize = "sm" | "md" | "lg";
export type BrandLogoTheme = "soft" | "glass";

export interface BrandLogoProps {
  /** 图标与品牌字尺寸档位：sm(28px) / md(32px) / lg(40px) */
  size?: BrandLogoSize;
  /** 是否显示右侧 AgileCampus 品牌字，默认 true */
  showWordmark?: boolean;
  /** 强制锁定配色（如登录门面页传入 "soft" 以免疫暗夜玻璃模式） */
  forceTheme?: BrandLogoTheme;
  /** 容器附加类名 */
  className?: string;
  /** 品牌字附加类名（如移动端隐藏 hidden sm:inline） */
  wordmarkClassName?: string;
}

const SIZE_STYLES: Record<
  BrandLogoSize,
  { px: number; gap: string; icon: string; word: string }
> = {
  sm: {
    px: 28,
    gap: "gap-2",
    icon: "h-7 w-7",
    word: "text-[16px]",
  },
  md: {
    px: 32,
    gap: "gap-2.5",
    icon: "h-8 w-8",
    word: "text-[19px]",
  },
  lg: {
    px: 40,
    gap: "gap-3",
    icon: "h-10 w-10",
    word: "text-[24px]",
  },
};

/**
 * AgileCampus 全站统一纯矢量透明底品牌 Logo。
 *
 * - 无外框独立几何字母 "A" + 轨迹弧线 + 居中实心节点 + 右笔划负空间镂空断口
 * - 通过同目录 brand-logo.css 响应 html[data-ui="glass"]，零 JS 状态切换、零首屏闪烁
 */
export function BrandLogo({
  size = "md",
  showWordmark = true,
  forceTheme,
  className = "",
  wordmarkClassName = "",
}: BrandLogoProps) {
  const s = SIZE_STYLES[size];

  return (
    <span
      data-brand-theme={forceTheme}
      className={`ac-brand-logo inline-flex shrink-0 items-center select-none ${showWordmark ? s.gap : ""} ${className}`.trim()}
    >
      <svg
        width={s.px}
        height={s.px}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        style={{ width: s.px, height: s.px, display: "block", flexShrink: 0 }}
        className={`${s.icon} shrink-0 overflow-visible`}
      >
        {/* 轨迹弧线：从左笔划左下内侧平滑向上延伸，穿过居中节点并穿出右笔划 */}
        <path
          d="M 15.8 57.6 C 24.0 46.5 38.2 37.8 57.8 41.6"
          fill="none"
          strokeWidth="2.9"
          strokeLinecap="butt"
          className="ac-brand-arc"
        />
        {/* 字母 A 左笔划（顶部尖角收敛，覆盖弧线起点形成利落衔接） */}
        <path
          d="M 32 6 L 32.2 6.5 L 32.2 23.6 L 32 24.1 L 17 58 L 9 58 Z"
          className="ac-brand-left"
        />
        {/* 字母 A 右笔划（上段：在弧线穿过处留出清晰负空间镂空断口） */}
        <path
          d="M 32 6 L 45.62 36.8 Q 41.8 37.1 38.07 37.8 L 32 24.1 Z"
          className="ac-brand-right"
        />
        {/* 字母 A 右笔划（下段：与弧线保持对称负空间断口） */}
        <path
          d="M 41.43 45.4 Q 45.2 44.8 49.03 44.5 L 55 58 L 47 58 Z"
          className="ac-brand-right"
        />
        {/* 居中实心节点 */}
        <circle cx="33.2" cy="43.7" r="3.7" className="ac-brand-node" />
      </svg>

      {showWordmark && (
        <span
          className={`ac-brand-wordmark font-sans font-semibold leading-none tracking-[-0.025em] ${s.word} ${wordmarkClassName}`.trim()}
        >
          AgileCampus
        </span>
      )}
    </span>
  );
}
