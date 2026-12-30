import { matchesSmartSearch } from "./smartSearch";

export type DigestRenderKind = "added" | "moved" | "cancelled";

export type DigestRenderRow = {
  kind: DigestRenderKind;
  operatorCode: string;
  operatorLabel: string;
  aircraftTypeName: string;
  aircraftTypeCode: string;
  aircraftName: string;
  aircraftCode: string;
  title: string;
  detail: string;
  period: string;
  previous: string;
  cells?: Record<string, string>;
  columnLabels?: Record<string, string>;
};

const KIND_STYLE = {
  added: { label: "Добавлено", bg: "#dcfce7", fg: "#166534", border: "#86efac" },
  cancelled: { label: "Отменено", bg: "#fee2e2", fg: "#991b1b", border: "#fca5a5" },
  moved: { label: "Перенос", bg: "#fef9c3", fg: "#854d0e", border: "#fde047" }
} as const;

const KIND_ORDER: DigestRenderKind[] = ["added", "moved", "cancelled"];

const COLUMN_LABEL: Record<string, string> = {
  kind: "Тип изменения",
  operator: "Оператор",
  aircraftType: "Тип ВС",
  aircraftTypeCode: "Код типа ВС",
  aircraft: "Борт",
  aircraftCode: "Код борта",
  title: "Работы",
  detail: "Изменение",
  period: "Период",
  previous: "Ранее",
  "digest.kind": "Тип изменения",
  "digest.detail": "Изменение",
  "digest.previous": "Ранее",
  "digest.period": "Период",
  level: "Уровень",
  lineBase: "L/B",
  layoutId: "Вариант",
  allowOverlap: "Нахлёст",
  comment: "Комментарий"
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cellText(row: DigestRenderRow, key: string): string {
  switch (key) {
    case "kind":
      return KIND_STYLE[row.kind].label;
    case "operator":
      return row.operatorLabel;
    case "aircraftType":
      return row.aircraftTypeName;
    case "aircraftTypeCode":
      return row.aircraftTypeCode;
    case "aircraft":
      return row.aircraftName;
    case "aircraftCode":
      return row.aircraftCode;
    case "title":
      return row.title;
    case "detail":
      return row.detail;
    case "period":
      return row.period;
    case "previous":
    case "digest.previous":
      return row.previous;
    case "digest.kind":
      return KIND_STYLE[row.kind].label;
    case "digest.detail":
      return row.detail;
    case "digest.period":
      return row.period;
    default:
      return row.cells?.[key] ?? "";
  }
}

function groupByOperator(rows: DigestRenderRow[]) {
  const byOp = new Map<string, { label: string; rows: DigestRenderRow[] }>();
  for (const row of rows) {
    const g = byOp.get(row.operatorCode) ?? { label: row.operatorLabel, rows: [] };
    g.rows.push(row);
    byOp.set(row.operatorCode, g);
  }
  return [...byOp.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label, "ru"));
}

export function renderDigestLetter(rows: DigestRenderRow[], columns: string[]): { text: string; html: string } {
  const cols = columns.length ? columns : ["kind", "aircraftType", "aircraft", "title", "detail", "previous"];
  const ordered = groupByOperator(rows);
  const lines: string[] = [];
  for (const [, g] of ordered) {
    lines.push(`Изменения ${g.label}:`);
    for (const kind of KIND_ORDER) {
      const subset = g.rows.filter((r) => r.kind === kind);
      if (!subset.length) continue;
      lines.push(`  ${KIND_STYLE[kind].label}:`);
      for (const r of subset) {
        const parts = cols
          .filter((key) => key !== "kind")
          .map((key) => cellText(r, key).trim())
          .filter(Boolean);
        const prev = r.previous && !cols.includes("previous") ? ` (ранее ${r.previous})` : "";
        lines.push(`  - ${parts.join(" ")}${prev}`);
      }
    }
    lines.push("");
  }

  if (!rows.length) return { text: "", html: "" };

  const sections: string[] = [];
  for (const [, g] of ordered) {
    const sorted = [...g.rows].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
    const bodyRows = sorted
      .map((r) => {
        const st = KIND_STYLE[r.kind];
        const cells = cols
          .map((key) => {
            const extra =
              key === "kind"
                ? `color:${st.fg};font-weight:600;white-space:nowrap;`
                : key === "aircraft"
                  ? "font-weight:600;"
                  : key === "previous"
                    ? "color:#6b7280;"
                    : "";
            return `<td style="padding:8px 10px;border:1px solid ${key === "kind" ? st.border : "#e5e7eb"};background:${st.bg};${extra}">${escapeHtml(cellText(r, key) || "—")}</td>`;
          })
          .join("\n  ");
        return `<tr>\n  ${cells}\n</tr>`;
      })
      .join("\n");
    const headCells = cols
      .map(
        (key) =>
          `<th style="padding:8px 10px;text-align:left;background:#f3f4f6;border:1px solid #e5e7eb;">${escapeHtml(rows[0]?.columnLabels?.[key] ?? COLUMN_LABEL[key] ?? key)}</th>`
      )
      .join("\n      ");
    sections.push(`
<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:900px;margin:0 0 24px;font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.4;">
  <thead>
    <tr>
      <th colspan="${cols.length}" style="padding:10px 12px;text-align:left;background:#1f2937;color:#fff;font-size:15px;border:1px solid #111827;">
        ${escapeHtml(g.label)}
      </th>
    </tr>
    <tr>
      ${headCells}
    </tr>
  </thead>
  <tbody>
${bodyRows}
  </tbody>
</table>`);
  }

  const legend = `
<table class="letterLegend" role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:4px 0;margin:8px 0 8px 12px;font-family:Segoe UI,Arial,sans-serif;font-size:11px;line-height:1.2;width:auto;">
  <tr>
    <td style="width:68px;padding:2px 4px;text-align:center;white-space:nowrap;background:${KIND_STYLE.added.bg};color:${KIND_STYLE.added.fg};border:1px solid ${KIND_STYLE.added.border};">Добавлено</td>
    <td style="width:68px;padding:2px 4px;text-align:center;white-space:nowrap;background:${KIND_STYLE.moved.bg};color:${KIND_STYLE.moved.fg};border:1px solid ${KIND_STYLE.moved.border};">Перенос</td>
    <td style="width:68px;padding:2px 4px;text-align:center;white-space:nowrap;background:${KIND_STYLE.cancelled.bg};color:${KIND_STYLE.cancelled.fg};border:1px solid ${KIND_STYLE.cancelled.border};">Отменено</td>
  </tr>
</table>`;

  return {
    text: lines.join("\n").trim(),
    html: `<!DOCTYPE html>
<html><body style="margin:0;padding:16px;background:#fff;color:#111;">
${legend}
${sections.join("\n")}
</body></html>`
  };
}

export function digestRowMatchesQuery(
  row: {
    aircraftName: string;
    title: string;
    detail: string;
    actors: string[];
    aircraftTypeName: string;
    originLabel?: string;
  },
  query: string
): boolean {
  return matchesSmartSearch(
    [row.aircraftName, row.aircraftTypeName, row.title, row.detail, row.originLabel ?? "", ...row.actors].join(" "),
    query
  );
}
