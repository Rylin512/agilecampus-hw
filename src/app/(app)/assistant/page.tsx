import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { AssistantPageClient } from "./assistant-page-client";

export default async function AssistantPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return <AssistantPageClient />;
}
