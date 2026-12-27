import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Inter } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";

// 柔和界面风：全站唯一字体 Inter（中文回落到系统黑体）
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

// Glassmorphism 暗夜玻璃展示衬线：仅在 html[data-ui="glass"] 下用于品牌字、徽标与 KPI 数字
const fraunces = localFont({
  src: "./fonts/FrauncesVariable-latin.woff2",
  variable: "--font-nocturne",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: "AgileCampus · 敏捷校园",
  description: "面向高校团队的 Agent 驱动轻量项目管理平台",
};

const UI_THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("ui-theme");if(t==="glass"||t==="soft"){document.documentElement.dataset.ui=t;document.cookie="ac_ui_theme="+t+"; path=/; max-age=31536000; samesite=lax";}}catch(e){}})();`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const cookieStore = await cookies();
  const cookieTheme = cookieStore.get("ac_ui_theme")?.value;
  const initialTheme = cookieTheme === "glass" ? "glass" : "soft";

  return (
    <html
      lang="zh-CN"
      data-ui={initialTheme}
      suppressHydrationWarning
      className={`${inter.variable} ${fraunces.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: UI_THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
