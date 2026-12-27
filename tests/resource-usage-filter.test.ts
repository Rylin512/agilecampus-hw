import { describe, it, expect } from "vitest";
import {
  filterResourceUsages,
  isTimeRangeInverted,
  type ResourceUsageItem,
} from "@/app/(app)/teams/[teamId]/resources/resource-usage-filter";

const TZ = "Asia/Shanghai";

const SAMPLE: ResourceUsageItem[] = [
  {
    id: "u1",
    resourceName: "华为云 ModelArts · GPU-01",
    purpose: "活动推荐模型微调",
    userId: "user-1",
    userName: "体验用户",
    startTime: "2026-12-27T05:17:00.000Z", // 2026-12-27 13:17 +08
    endTime: null,
    active: true,
    durationMinutes: null,
  },
  {
    id: "u2",
    resourceName: "3D 打印机 #2",
    purpose: "打印活动展架配件",
    userId: "user-2",
    userName: "林夏",
    startTime: "2026-12-27T03:47:00.000Z", // 2026-12-27 11:47 +08
    endTime: "2026-12-27T07:22:00.000Z", // 2026-12-27 15:22 +08
    active: false,
    durationMinutes: 215,
  },
  {
    id: "u3",
    resourceName: "示波器 #1",
    purpose: "检查现场音响线路",
    userId: "user-1",
    userName: "体验用户",
    startTime: "2026-12-26T04:47:00.000Z", // 2026-12-26 12:47 +08
    endTime: "2026-12-26T06:47:00.000Z", // 2026-12-26 14:47 +08
    active: false,
    durationMinutes: 120,
  },
];

describe("filterResourceUsages", () => {
  it("支持按资源名称与用途模糊搜索（忽略大小写）", () => {
    const byName = filterResourceUsages(
      SAMPLE,
      { query: "gpu-01", userIds: [], from: "", to: "" },
      TZ,
    );
    expect(byName.map((x) => x.id)).toEqual(["u1"]);

    const byPurpose = filterResourceUsages(
      SAMPLE,
      { query: "音响线路", userIds: [], from: "", to: "" },
      TZ,
    );
    expect(byPurpose.map((x) => x.id)).toEqual(["u3"]);
  });

  it("支持按成员标签单选与多选筛选", () => {
    const single = filterResourceUsages(
      SAMPLE,
      { query: "", userIds: ["user-2"], from: "", to: "" },
      TZ,
    );
    expect(single.map((x) => x.id)).toEqual(["u2"]);

    const multi = filterResourceUsages(
      SAMPLE,
      { query: "", userIds: ["user-1", "user-2"], from: "", to: "" },
      TZ,
    );
    expect(multi.map((x) => x.id)).toEqual(["u1", "u2", "u3"]);
  });

  it("按精确到分钟的时间段区间重叠过滤（含占用中记录与边界校验）", () => {
    // 12/27 14:00 ~ 15:00：u1（13:17 起占用中）和 u2（11:47~15:22）都与该区间重叠；u3（12/26）不重叠
    const overlap = filterResourceUsages(
      SAMPLE,
      { query: "", userIds: [], from: "2026-12-27T14:00", to: "2026-12-27T15:00" },
      TZ,
    );
    expect(overlap.map((x) => x.id)).toEqual(["u1", "u2"]);

    // 12/27 15:30 之后：只有仍在占用中的 u1 命中
    const afterU2 = filterResourceUsages(
      SAMPLE,
      { query: "", userIds: [], from: "2026-12-27T15:30", to: "" },
      TZ,
    );
    expect(afterU2.map((x) => x.id)).toEqual(["u1"]);

    // 12/27 12:00 之前：u2（11:47 开始）和 u3（12/26）命中，u1（13:17 才开始）不命中
    const beforeU1 = filterResourceUsages(
      SAMPLE,
      { query: "", userIds: [], from: "", to: "2026-12-27T12:00" },
      TZ,
    );
    expect(beforeU1.map((x) => x.id)).toEqual(["u2", "u3"]);

    // 开始时间晚于结束时间：判定倒置且返回空数组
    expect(isTimeRangeInverted("2026-12-27T16:00", "2026-12-27T14:00", TZ)).toBe(true);
    const inverted = filterResourceUsages(
      SAMPLE,
      { query: "", userIds: [], from: "2026-12-27T16:00", to: "2026-12-27T14:00" },
      TZ,
    );
    expect(inverted).toEqual([]);
  });
});
