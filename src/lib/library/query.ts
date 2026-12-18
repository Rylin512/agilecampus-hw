import { isLibraryFileType, type LibraryFileType } from "./file-kind";
import {
  LIBRARY_PROJECT_FILTER_SHARED,
  type LibraryQuery,
  type LibrarySortDir,
  type LibrarySortField,
} from "./types";

const SORT_FIELDS: LibrarySortField[] = ["name", "modified", "size", "type"];
const SORT_DIRS: LibrarySortDir[] = ["asc", "desc"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(value: string | string[] | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** 从页面 searchParams 解析资源库搜索/排序/项目筛选参数，非法值静默回落 */
export function parseLibraryQuery(
  sp: Record<string, string | string[] | undefined>,
): LibraryQuery {
  const q = one(sp.q)?.trim().slice(0, 100) ?? "";
  const typeRaw = one(sp.type);
  const projectRaw = one(sp.project);
  const sortRaw = one(sp.sort);
  const dirRaw = one(sp.dir);
  const project =
    projectRaw === LIBRARY_PROJECT_FILTER_SHARED || (projectRaw && UUID_RE.test(projectRaw))
      ? projectRaw
      : "all";
  return {
    q,
    type: typeRaw && isLibraryFileType(typeRaw) ? typeRaw : "all",
    project,
    sort:
      sortRaw && (SORT_FIELDS as string[]).includes(sortRaw)
        ? (sortRaw as LibrarySortField)
        : "modified",
    dir:
      dirRaw && (SORT_DIRS as string[]).includes(dirRaw)
        ? (dirRaw as LibrarySortDir)
        : "desc",
  };
}

export type { LibraryFileType };
