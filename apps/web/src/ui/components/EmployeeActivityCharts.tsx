import { useMemo } from "react";
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  DoughnutController,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type ChartData,
  type ChartOptions
} from "chart.js";
import { Chart } from "react-chartjs-2";
import dayjs from "dayjs";

import { calendarHeatmapFromDays, ChartJsHeatmap, hoursHeatmapFromGrid } from "./ChartJsHeatmap";

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarController,
  BarElement,
  LineController,
  LineElement,
  PointElement,
  DoughnutController,
  ArcElement,
  Tooltip,
  Legend,
  Filler
);

const COLORS = ["#2563eb", "#f97316", "#7c3aed", "#0f766e", "#b45309", "#db2777", "#0891b2", "#65a30d"];

function shortDay(label: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label);
  if (day) return `${day[3]}.${day[2]}`;
  return label;
}

const lineOptions: ChartOptions<"line"> = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: { legend: { display: true, position: "bottom" } },
  scales: {
    x: { ticks: { maxTicksLimit: 10, callback: (_, i, ticks) => shortDay(String(ticks[i]?.label ?? "")) } },
    y: { beginAtZero: true, ticks: { precision: 0 } }
  }
};

const barOptions: ChartOptions<"bar"> = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: { legend: { display: true, position: "bottom" } },
  scales: {
    x: { ticks: { maxRotation: 0, autoSkip: true } },
    y: { beginAtZero: true, ticks: { precision: 0 } }
  }
};

const doughnutOptions: ChartOptions<"doughnut"> = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: { legend: { display: true, position: "bottom" } }
};

export type ActivityChartDay = {
  date: string;
  count: number;
  series?: Record<string, number>;
};

export type ActivityChartPerson = {
  id: string;
  label: string;
  values: Record<string, number>;
};

export function EmployeeActivityCharts(props: {
  days: ActivityChartDay[];
  daySeries?: Array<{ key: string; label: string; color?: string }>;
  mix: Array<{ label: string; value: number; color?: string }>;
  people: ActivityChartPerson[];
  peopleMetrics: Array<{ key: string; label: string; color?: string }>;
  hourTotals?: number[];
  hourGrid?: number[][];
  heatmapDays?: Array<{ date: string; count: number; logins?: number; pages?: number; edits?: number }>;
  compareHint?: string;
  sectionTitle?: string;
}) {
  const dayData = useMemo<ChartData<"line">>(() => {
    const labels = props.days.map((day) => day.date);
    const series = props.daySeries?.length
      ? props.daySeries
      : [{ key: "count", label: "События", color: COLORS[0] }];
    return {
      labels,
      datasets: series.map((item, index) => ({
        label: item.label,
        data: props.days.map((day) => (item.key === "count" ? day.count : day.series?.[item.key] ?? 0)),
        borderColor: item.color ?? COLORS[index % COLORS.length],
        backgroundColor: `${item.color ?? COLORS[index % COLORS.length]}33`,
        fill: series.length === 1,
        tension: 0.25,
        pointRadius: 0
      }))
    };
  }, [props.days, props.daySeries]);

  const mixData = useMemo<ChartData<"doughnut">>(
    () => ({
      labels: props.mix.map((item) => item.label),
      datasets: [
        {
          data: props.mix.map((item) => item.value),
          backgroundColor: props.mix.map((item, index) => item.color ?? COLORS[index % COLORS.length])
        }
      ]
    }),
    [props.mix]
  );

  const peopleData = useMemo<ChartData<"bar">>(() => {
    const rows = props.people.slice(0, 12);
    return {
      labels: rows.map((row) => row.label),
      datasets: props.peopleMetrics.map((metric, index) => ({
        label: metric.label,
        data: rows.map((row) => row.values[metric.key] ?? 0),
        backgroundColor: metric.color ?? COLORS[index % COLORS.length]
      }))
    };
  }, [props.people, props.peopleMetrics]);

  const hoursData = useMemo<ChartData<"bar"> | null>(() => {
    if (!props.hourTotals) return null;
    return {
      labels: Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0")),
      datasets: [{ label: "События", data: props.hourTotals, backgroundColor: "#2563eb" }]
    };
  }, [props.hourTotals]);

  const mixTotal = props.mix.reduce((sum, item) => sum + item.value, 0);
  const peopleTitle =
    props.people.length <= 1 ? "Активность сотрудника" : props.compareHint ?? "Сравнение сотрудников";
  const calendar = useMemo(
    () => (props.heatmapDays ? calendarHeatmapFromDays(props.heatmapDays) : null),
    [props.heatmapDays]
  );
  const hourMap = useMemo(() => (props.hourGrid ? hoursHeatmapFromGrid(props.hourGrid) : null), [props.hourGrid]);

  return (
    <div className="adminActivityCharts">
      {props.sectionTitle ? <h3 className="adminActivityChartsTitle">{props.sectionTitle}</h3> : null}
      <div className="adminActivityChartCard">
        <h4>По дням · 17 недель</h4>
        <div className="adminActivityChartWrap">
          {props.days.some((day) => day.count > 0) ? (
            <Chart type="line" data={dayData} options={lineOptions} />
          ) : (
            <div className="muted">За период активности нет.</div>
          )}
        </div>
      </div>
      <div className="adminActivityChartCard">
        <h4>Состав действий</h4>
        <div className="adminActivityChartWrap adminActivityChartWrapSm">
          {mixTotal > 0 ? <Chart type="doughnut" data={mixData} options={doughnutOptions} /> : <div className="muted">Пока нечего показать.</div>}
        </div>
      </div>
      <div className="adminActivityChartCard adminActivityChartCardWide">
        <h4>{peopleTitle}</h4>
        <div className="adminActivityChartWrap">
          {props.people.length > 0 ? (
            <Chart type="bar" data={peopleData} options={barOptions} />
          ) : (
            <div className="muted">Нет сотрудников для сравнения.</div>
          )}
        </div>
      </div>
      {calendar ? (
        <div className="adminActivityChartCard adminActivityChartCardWide">
          <h4>Тепловая карта по дням</h4>
          <ChartJsHeatmap
            xLabels={calendar.xLabels}
            yLabels={calendar.yLabels}
            cells={calendar.cells}
            ariaLabel="Тепловая карта по дням"
          />
          <div className="adminHeatmapLegend">
            <span className="muted">Меньше</span>
            <span className="adminHeatmapCell lvl0" />
            <span className="adminHeatmapCell lvl1" />
            <span className="adminHeatmapCell lvl2" />
            <span className="adminHeatmapCell lvl3" />
            <span className="adminHeatmapCell lvl4" />
            <span className="muted">Больше</span>
          </div>
        </div>
      ) : null}
      {hourMap ? (
        <div className="adminActivityChartCard adminActivityChartCardWide">
          <h4>Активность по часам</h4>
          <ChartJsHeatmap
            xLabels={hourMap.xLabels}
            yLabels={hourMap.yLabels}
            cells={hourMap.cells}
            ariaLabel="Активность по часам"
          />
          <div className="adminHeatmapLegend">
            <span className="muted">Меньше</span>
            <span className="adminHeatmapCell lvl0" />
            <span className="adminHeatmapCell lvl1" />
            <span className="adminHeatmapCell lvl2" />
            <span className="adminHeatmapCell lvl3" />
            <span className="adminHeatmapCell lvl4" />
            <span className="muted">Больше</span>
          </div>
        </div>
      ) : null}
      {hoursData ? (
        <div className="adminActivityChartCard adminActivityChartCardWide">
          <h4>По часам суток</h4>
          <div className="adminActivityChartWrap">
            <Chart type="bar" data={hoursData} options={barOptions} />
          </div>
        </div>
      ) : null}
      <div className="muted adminActivityChartNote">
        Период с {props.days[0] ? dayjs(props.days[0].date).format("DD.MM.YYYY") : "—"} · можно смотреть одного сотрудника или нескольких сразу.
      </div>
    </div>
  );
}
