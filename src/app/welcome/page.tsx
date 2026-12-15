import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getWelcomePageData } from "@/lib/welcome";
import { resolveUserTimeZone } from "@/lib/time-pref";
import { WelcomeScreen } from "./welcome-screen";
import "lxgw-wenkai-screen-webfont/style.css";
import "./welcome.css";

export default async function WelcomePage() {
  const session = await auth();
  if (!session?.user) redirect("/login");

  // 统计、活跃度热力图与钟面统一使用用户偏好时区，口径完全一致
  const tz = await resolveUserTimeZone(session.user.id);
  const data = await getWelcomePageData(session.user.id, tz);

  return (
    <WelcomeScreen
      username={session.user.name ?? ""}
      timeZone={tz}
      overdue={data.stats.overdue}
      dueToday={data.stats.dueToday}
      dueThisWeek={data.stats.dueThisWeek}
      doing={data.stats.doing}
      plannedToday={data.stats.plannedToday}
      heatmap={data.heatmap}
      focusTasks={data.focusTasks}
      activeProjects={data.activeProjects}
      pendingProposalsCount={data.pendingProposalsCount}
      pendingApprovalsCount={data.pendingApprovalsCount}
    />
  );
}
