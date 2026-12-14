"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FolderIcon } from "@/components/file-type-icon";
import {
  activeNavKey,
  NAV_ITEMS,
  normalizeSettingsTab,
  SETTINGS_TABS,
} from "./nav-items";

type LibraryTeam = { id: string; name: string };

type OpenMenu = "library" | "settings" | null;

// 「AI配置」下拉的跳转项：单独抽成子组件读 ?tab= 高亮当前模块，并由 Suspense 包住，
// 免得顶栏（布局层）直接用 useSearchParams 把整棵树拖成客户端渲染。
function SettingsMenuLinks({
  isSettingsPage,
  onClose,
}: {
  isSettingsPage: boolean;
  onClose: () => void;
}) {
  const searchParams = useSearchParams();
  const currentTab = normalizeSettingsTab(searchParams.get("tab"));
  return (
    <>
      {SETTINGS_TABS.map((tab) => {
        const isCurrent = isSettingsPage && tab.key === currentTab;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            role="menuitem"
            aria-current={isCurrent ? "page" : undefined}
            onClick={onClose}
            className={`flex min-h-9 items-center rounded-field px-2.5 text-sm transition-colors ${
              isCurrent
                ? "bg-primary-soft font-medium text-primary"
                : "text-ink-soft hover:bg-primary-soft hover:text-primary"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </>
  );
}

export function NavLinks({
  className = "",
  libraryTeams,
}: {
  className?: string;
  libraryTeams: LibraryTeam[];
}) {
  const pathname = usePathname();
  const active = activeNavKey(pathname);
  const navRef = useRef<HTMLElement>(null);
  const itemRefs = useRef<Record<string, HTMLElement | null>>({});
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const libraryOpen = openMenu === "library";
  const settingsOpen = openMenu === "settings";
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(
    null,
  );
  const [lastPath, setLastPath] = useState(pathname);
  const libraryRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // 换页就收起下拉（含浏览器前进/后退）
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setOpenMenu(null);
  }

  // 测量当前激活项的 left/width，驱动胶囊定位；切换时平滑滑过去
  useLayoutEffect(() => {
    const el = itemRefs.current[active];
    const nav = navRef.current;
    if (!el || !nav) return;
    // 用相对 nav 的矩形：资源库按钮包在相对定位的 wrapper 里，offsetLeft 不可靠
    const itemRect = el.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    setPill({ left: itemRect.left - navRect.left, width: itemRect.width });
  }, [active]);

  // 点空白处 / Esc / 滚动 / 缩放窗口时收起下拉（资源库与 AI配置 同一套逻辑）
  useEffect(() => {
    if (!openMenu) return;
    function onPointer(e: PointerEvent) {
      const target = e.target as Node;
      if (
        libraryRef.current?.contains(target) ||
        settingsRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpenMenu(null);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpenMenu(null);
    }
    function onViewportChange() {
      setOpenMenu(null);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [openMenu]);

  // 打开/切换下拉：按触发按钮的矩形定位（与资源库下拉一致，菜单挂 body 才能拿到毛玻璃）
  const toggleMenu = (menu: Exclude<OpenMenu, null>) => {
    if (openMenu === menu) {
      setOpenMenu(null);
      return;
    }
    const el = itemRefs.current[menu === "library" ? "/library" : "/settings"];
    if (el) {
      const rect = el.getBoundingClientRect();
      setMenuPos({
        top: rect.bottom + 4,
        left: rect.left,
        width: Math.max(rect.width, 240),
      });
    }
    setOpenMenu(menu);
  };

  const itemClass = (isActive: boolean) =>
    `relative z-10 rounded-full px-3 py-1.5 text-sm transition-colors duration-300 ${
      isActive
        ? "font-medium text-primary"
        : "text-ink-soft hover:bg-primary-soft hover:text-primary"
    }`;

  return (
    <nav
      ref={navRef}
      className={`app-nav relative flex items-center gap-1 rounded-full ${className}`}
      data-tutorial="app-nav"
    >
      {pill && (
        <span
          aria-hidden
          className="nav-active-pill absolute inset-y-0 rounded-full bg-surface transition-all duration-300 ease-out"
          style={{ left: pill.left, width: pill.width }}
        />
      )}
      {NAV_ITEMS.map((item) => {
        const isActive = active === item.key;

        if (item.key === "/library") {
          return (
            <div
              key={item.key}
              ref={(el) => {
                libraryRef.current = el;
              }}
              className="relative"
            >
              <button
                ref={(el) => {
                  itemRefs.current[item.key] = el;
                }}
                type="button"
                aria-haspopup="menu"
                aria-expanded={libraryOpen}
                onClick={() => toggleMenu("library")}
                className={`${itemClass(isActive)} inline-flex items-center gap-0.5`}
              >
                {item.label}
                <span aria-hidden className="text-[10px]">
                  ▾
                </span>
              </button>

              {/* 挂到 body：顶栏自身有 backdrop-blur，嵌在里面的下拉采样不到页面内容，
                  模糊会失效；portal 出去后才能和顶栏一样看到毛玻璃效果 */}
              {libraryOpen &&
                menuPos &&
                createPortal(
                  <div
                    ref={menuRef}
                    role="menu"
                    aria-label="选择资源库"
                    className="ac-pop-in fixed z-50 rounded-card border border-line bg-surface/85 p-1 shadow-pop backdrop-blur"
                    style={{
                      top: menuPos.top,
                      left: menuPos.left,
                      width: menuPos.width,
                      transformOrigin: "top left",
                    }}
                  >
                    <Link
                      href="/library"
                      role="menuitem"
                      onClick={() => setOpenMenu(null)}
                      className="flex min-h-9 items-center rounded-field px-2.5 text-sm text-ink-soft hover:bg-primary-soft hover:text-primary"
                    >
                      个人资源库
                    </Link>
                    <p className="px-2.5 pb-0.5 pt-1.5 text-[10px] font-medium text-ink-faint">
                      团队资源库
                    </p>
                    {libraryTeams.length === 0 ? (
                      <p className="px-2.5 py-1.5 text-xs text-ink-faint">
                        还没有加入团队
                      </p>
                    ) : (
                      libraryTeams.map((team) => (
                        <Link
                          key={team.id}
                          href={`/teams/${team.id}/library`}
                          role="menuitem"
                          onClick={() => setOpenMenu(null)}
                          className="flex min-h-9 items-center gap-2 rounded-field px-2.5 text-sm text-ink-soft hover:bg-primary-soft hover:text-primary"
                          title={team.name}
                        >
                          <FolderIcon className="h-4 w-4 shrink-0" />
                          <span className="min-w-0 truncate">{team.name}</span>
                        </Link>
                      ))
                    )}
                  </div>,
                  document.body,
                )}
            </div>
          );
        }

        if (item.key === "/settings") {
          return (
            <div
              key={item.key}
              ref={(el) => {
                settingsRef.current = el;
              }}
              className="relative"
            >
              <button
                ref={(el) => {
                  itemRefs.current[item.key] = el;
                }}
                type="button"
                aria-haspopup="menu"
                aria-expanded={settingsOpen}
                onClick={() => toggleMenu("settings")}
                className={`${itemClass(isActive)} inline-flex items-center gap-0.5`}
              >
                {item.label}
                <span aria-hidden className="text-[10px]">
                  ▾
                </span>
              </button>

              {settingsOpen &&
                menuPos &&
                createPortal(
                  <div
                    ref={menuRef}
                    role="menu"
                    aria-label="选择AI配置模块"
                    className="ac-pop-in fixed z-50 rounded-card border border-line bg-surface/85 p-1 shadow-pop backdrop-blur"
                    style={{
                      top: menuPos.top,
                      left: menuPos.left,
                      width: menuPos.width,
                      transformOrigin: "top left",
                    }}
                  >
                    <Suspense fallback={null}>
                      <SettingsMenuLinks
                        isSettingsPage={pathname === "/settings"}
                        onClose={() => setOpenMenu(null)}
                      />
                    </Suspense>
                  </div>,
                  document.body,
                )}
            </div>
          );
        }

        return (
          <Link
            key={item.key}
            href={item.href}
            ref={(el) => {
              itemRefs.current[item.key] = el;
            }}
            className={itemClass(isActive)}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
