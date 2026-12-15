"use client";

import { useState } from "react";
import { ProjectSkillDistillModal } from "@/components/library/project-skill-distill-modal";

export function ProjectSkillShortcut({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="ac-btn-ghost proj-nav-link whitespace-nowrap"
        data-tutorial="project-skill-shortcut"
        title="查看本项目 SKILL.md 或一键 AI 归纳精简"
      >
        <svg
          viewBox="0 0 16 16"
          className="h-4 w-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8 2.2 13.8 5.2 8 8.2 2.2 5.2 8 2.2Z" />
          <path d="M2.2 8.2 8 11.2 13.8 8.2" />
          <path d="M2.2 11 8 14 13.8 11" />
        </svg>
        项目 Skill
      </button>

      {open && (
        <ProjectSkillDistillModal
          projectId={projectId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
