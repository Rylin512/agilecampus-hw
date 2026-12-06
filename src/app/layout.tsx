import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

// 柔和界面风：全站唯一字体 Inter（中文回落到系统黑体）
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "AgileCampus · 敏捷校园",
  description: "面向高校团队的 Agent 驱动轻量项目管理平台",
};

const UI_THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("ui-theme");document.documentElement.dataset.ui=(t==="glass"||t==="soft")?t:"soft";}catch(e){document.documentElement.dataset.ui="soft";}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      data-ui="soft"
      suppressHydrationWarning
      className={`${inter.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: UI_THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
