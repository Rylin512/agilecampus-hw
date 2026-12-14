"use client";

import { useEffect, useRef } from "react";
import { useAssistantUi } from "@/components/assistant-shell";

export function AssistantPageClient() {
  const ui = useAssistantUi();
  const slotRef = useRef<HTMLDivElement | null>(null);
  const registerPageSlot = ui?.registerPageSlot;

  useEffect(() => {
    if (!registerPageSlot) return;
    registerPageSlot(slotRef.current);
    return () => registerPageSlot(null);
  }, [registerPageSlot]);

  return (
    <div className="proj-page-enter flex h-[calc(100dvh-5.5rem)] w-full flex-col pt-1">
      <div
        ref={slotRef}
        className="glass-panel ac-card flex min-h-0 flex-1 flex-col overflow-hidden"
      />
    </div>
  );
}
