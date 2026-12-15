export type DiffLine = {
  type: "same" | "add" | "del";
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
};

export type DiffSummary = {
  lines: DiffLine[];
  added: number;
  removed: number;
  unchanged: number;
};

/**
 * 零依赖行级 LCS Diff（适用于 SKILL.md 等数百行以内的 Markdown 文档）。
 * 若行数极大（乘积 > 400_000）则退化为前后公共前缀/后缀比对，避免 O(n*m) 内存膨胀。
 */
export function computeLineDiff(beforeText: string, afterText: string): DiffSummary {
  const a = beforeText.replace(/\r\n?/g, "\n").split("\n");
  const b = afterText.replace(/\r\n?/g, "\n").split("\n");

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const lines: DiffLine[] = [];

  for (let i = 0; i < prefix; i++) {
    lines.push({ type: "same", text: a[i], oldLineNo: i + 1, newLineNo: i + 1 });
  }

  const m = midA.length;
  const n = midB.length;
  if (m === 0 && n === 0) {
    // identical
  } else if (m * n > 400_000) {
    for (let i = 0; i < m; i++) {
      lines.push({ type: "del", text: midA[i], oldLineNo: prefix + i + 1, newLineNo: null });
    }
    for (let j = 0; j < n; j++) {
      lines.push({ type: "add", text: midB[j], oldLineNo: null, newLineNo: prefix + j + 1 });
    }
  } else {
    const dp = new Uint32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({
          type: "same",
          text: midA[i],
          oldLineNo: prefix + i + 1,
          newLineNo: prefix + j + 1,
        });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        lines.push({ type: "del", text: midA[i], oldLineNo: prefix + i + 1, newLineNo: null });
        i++;
      } else {
        lines.push({ type: "add", text: midB[j], oldLineNo: null, newLineNo: prefix + j + 1 });
        j++;
      }
    }
    while (i < m) {
      lines.push({ type: "del", text: midA[i], oldLineNo: prefix + i + 1, newLineNo: null });
      i++;
    }
    while (j < n) {
      lines.push({ type: "add", text: midB[j], oldLineNo: null, newLineNo: prefix + j + 1 });
      j++;
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    lines.push({
      type: "same",
      text: a[oldIdx],
      oldLineNo: oldIdx + 1,
      newLineNo: newIdx + 1,
    });
  }

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.type === "add") added++;
    else if (line.type === "del") removed++;
    else unchanged++;
  }

  return { lines, added, removed, unchanged };
}
