import { useEffect, useRef } from "react";
import {
  Chart as ChartJS,
  LinearScale,
  PointElement,
  ScatterController,
  Tooltip,
  type ChartConfiguration
} from "chart.js";

ChartJS.register(ScatterController, PointElement, LinearScale, Tooltip);

const HEAT_COLORS = ["#e2e8f0", "#bfdbfe", "#60a5fa", "#2563eb", "#1e3a8a"];

export type HeatmapCell = {
  x: number;
  y: number;
  value: number;
  empty?: boolean;
  title: string;
};

function levelFor(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  const t = count / max;
  if (t > 0.75) return 4;
  if (t > 0.45) return 3;
  if (t > 0.2) return 2;
  return 1;
}

export function ChartJsHeatmap(props: {
  xLabels: string[];
  yLabels: string[];
  cells: HeatmapCell[];
  height?: number;
  ariaLabel: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartRef = useRef<ChartJS | null>(null);
  const cellsRef = useRef(props.cells);
  const xLabelsRef = useRef(props.xLabels);
  const yLabelsRef = useRef(props.yLabels);
  cellsRef.current = props.cells;
  xLabelsRef.current = props.xLabels;
  yLabelsRef.current = props.yLabels;
  const xCount = props.xLabels.length;
  const yCount = props.yLabels.length;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const layoutOf = (chart: ChartJS) => {
      const cols = Math.max(1, xLabelsRef.current.length);
      const rows = Math.max(1, yLabelsRef.current.length);
      const left = 28;
      const right = 8;
      const top = 6;
      const bottom = 22;
      const width = chart.width / (chart.currentDevicePixelRatio || 1);
      const height = chart.height / (chart.currentDevicePixelRatio || 1);
      const gridW = Math.max(1, width - left - right);
      const gridH = Math.max(1, height - top - bottom);
      const cellW = Math.min(18, gridW / cols);
      const cellH = Math.min(18, gridH / rows);
      const size = Math.max(6, Math.min(cellW, cellH) - 3);
      return { cols, rows, left, top, cellW, cellH, size };
    };

    const plugin = {
      id: "matrixHeatmap",
      afterDraw(chart: ChartJS) {
        const { ctx } = chart;
        const cells = cellsRef.current;
        const xLabels = xLabelsRef.current;
        const yLabels = yLabelsRef.current;
        const layout = layoutOf(chart);
        const max = Math.max(1, ...cells.filter((cell) => !cell.empty).map((cell) => cell.value));
        ctx.save();
        ctx.font = "11px sans-serif";
        ctx.fillStyle = "#64748b";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        yLabels.forEach((label, y) => {
          const cy = layout.top + y * layout.cellH + layout.cellH / 2;
          ctx.fillText(label, layout.left - 6, cy);
        });
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        xLabels.forEach((label, x) => {
          if (!label) return;
          const cx = layout.left + x * layout.cellW + layout.cellW / 2;
          ctx.fillText(label, cx, layout.top + layout.rows * layout.cellH + 4);
        });
        for (const cell of cells) {
          if (cell.empty) continue;
          const cx = layout.left + cell.x * layout.cellW + layout.cellW / 2;
          const cy = layout.top + cell.y * layout.cellH + layout.cellH / 2;
          ctx.fillStyle = HEAT_COLORS[levelFor(cell.value, max)] ?? HEAT_COLORS[0]!;
          const radius = 2;
          const size = layout.size;
          const left = cx - size / 2;
          const top = cy - size / 2;
          ctx.beginPath();
          ctx.moveTo(left + radius, top);
          ctx.arcTo(left + size, top, left + size, top + size, radius);
          ctx.arcTo(left + size, top + size, left, top + size, radius);
          ctx.arcTo(left, top + size, left, top, radius);
          ctx.arcTo(left, top, left + size, top, radius);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
    };

    const config: ChartConfiguration = {
      type: "scatter",
      data: { datasets: [{ data: [], pointRadius: 0 }] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        layout: { padding: 0 },
        plugins: {
          legend: { display: false },
          tooltip: { enabled: false }
        },
        scales: {
          x: { display: false, min: 0, max: 1 },
          y: { display: false, min: 0, max: 1 }
        }
      },
      plugins: [plugin]
    };

    const chart = new ChartJS(canvas, config);
    chartRef.current = chart;

    const onMove = (event: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const layout = layoutOf(chart);
      const hit = cellsRef.current.find((cell) => {
        if (cell.empty) return false;
        const cx = layout.left + cell.x * layout.cellW + layout.cellW / 2;
        const cy = layout.top + cell.y * layout.cellH + layout.cellH / 2;
        return Math.abs(cx - x) <= layout.size / 2 + 2 && Math.abs(cy - y) <= layout.size / 2 + 2;
      });
      canvas.title = hit?.title ?? "";
    };
    canvas.addEventListener("mousemove", onMove);

    return () => {
      canvas.removeEventListener("mousemove", onMove);
      chart.destroy();
      chartRef.current = null;
    };
  }, [xCount, yCount]);

  useEffect(() => {
    chartRef.current?.update("none");
  }, [props.cells]);

  return (
    <div className="adminActivityChartWrap adminHeatmapChartWrap" aria-label={props.ariaLabel}>
      <canvas ref={canvasRef} />
    </div>
  );
}

export function calendarHeatmapFromDays(
  days: Array<{ date: string; count: number; logins?: number; pages?: number; edits?: number }>
): { xLabels: string[]; yLabels: string[]; cells: HeatmapCell[] } {
  const yLabels = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  if (days.length === 0) return { xLabels: [], yLabels, cells: [] };
  const weekdayMon0 = (dateStr: string) => {
    const [y, m, d] = dateStr.split("-").map(Number);
    const wd = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1, 12)).getUTCDay();
    return (wd + 6) % 7;
  };
  const lead = weekdayMon0(days[0]!.date);
  const cells: HeatmapCell[] = [];
  const xLabels: string[] = [];
  let lastMonth = "";
  days.forEach((day, index) => {
    const slot = lead + index;
    const x = Math.floor(slot / 7);
    const y = slot % 7;
    while (xLabels.length <= x) xLabels.push("");
    const month = day.date.slice(5, 7);
    if (month !== lastMonth) {
      xLabels[x] = `${day.date.slice(8, 10)}.${month}`;
      lastMonth = month;
    }
    const extra =
      day.pages != null || day.logins != null || day.edits != null
        ? ` (разделы ${day.pages ?? 0}, входы ${day.logins ?? 0}, правки ${day.edits ?? 0})`
        : "";
    cells.push({
      x,
      y,
      value: day.count,
      title: `${day.date.slice(8, 10)}.${day.date.slice(5, 7)}.${day.date.slice(0, 4)}: ${day.count}${extra}`
    });
  });
  return { xLabels, yLabels, cells };
}

export function hoursHeatmapFromGrid(hours: number[][]): { xLabels: string[]; yLabels: string[]; cells: HeatmapCell[] } {
  const yLabels = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const order = [1, 2, 3, 4, 5, 6, 0];
  const xLabels = Array.from({ length: 24 }, (_, hour) => (hour % 6 === 0 || hour === 23 ? String(hour).padStart(2, "0") : ""));
  const cells: HeatmapCell[] = [];
  order.forEach((wd, y) => {
    const row = hours[wd] ?? Array(24).fill(0);
    row.forEach((value, x) => {
      cells.push({
        x,
        y,
        value,
        title: `${yLabels[y]} ${String(x).padStart(2, "0")}:00 — ${value}`
      });
    });
  });
  return { xLabels, yLabels, cells };
}
