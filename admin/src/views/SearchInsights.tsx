import { useEffect, useMemo, useState } from "react";

import { api, ApiError } from "../api/client";
import type { BreakdownRow, CityStat, DayStat, SearchStatsOut } from "../api/types";
import {
  DEFAULT_SEARCH_RANGE_DAYS,
  SEARCH_RANGE_PRESETS,
  WEAK_COVERAGE_MIN_SEARCHES,
  WEAK_COVERAGE_ZERO_SHARE,
} from "../api/types";
import { EmptyState, ErrorState, LoadingState } from "../components/states";
import {
  CLIENT_LABELS,
  DEVICE_TYPE_LABELS,
  OS_FAMILY_LABELS,
  SEARCH_CITY_LABELS,
} from "../labels";

const MS_PER_DAY = 86_400_000;

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Inclusive UTC range ending today and spanning `days` days (matches the server's UTC dates). */
function rangeFor(days: number): { from: string; to: string } {
  const now = new Date();
  return { from: isoDay(new Date(now.getTime() - (days - 1) * MS_PER_DAY)), to: isoDay(now) };
}

/** One entry per day in [from, to], zero-filled where the API omitted the day. */
export function padDays(from: string, to: string, days: DayStat[]): DayStat[] {
  const counts = new Map(days.map((d) => [d.day, d.searches]));
  const out: DayStat[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += MS_PER_DAY) {
    const day = isoDay(new Date(t));
    out.push({ day, searches: counts.get(day) ?? 0 });
  }
  return out;
}

function pct(part: number, whole: number): string {
  return whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`;
}

function cityName(slug: string | null): string {
  if (slug === null) return "לא ידוע";
  return SEARCH_CITY_LABELS[slug] ?? slug;
}

function isWeak(city: CityStat): boolean {
  return (
    city.city_slug !== null &&
    city.searches >= WEAK_COVERAGE_MIN_SEARCHES &&
    city.zero_match_searches / city.searches >= WEAK_COVERAGE_ZERO_SHARE
  );
}

export function SearchInsights() {
  const [days, setDays] = useState(DEFAULT_SEARCH_RANGE_DAYS);
  const [data, setData] = useState<SearchStatsOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadCounter, setReloadCounter] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const { from, to } = rangeFor(days);
    api<SearchStatsOut>("/api/admin/stats/searches", { query: { from, to } })
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setData(null);
        setError(err instanceof ApiError ? err.message : "שגיאה בלתי צפויה בטעינת הנתונים");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days, reloadCounter]);

  return (
    <section>
      <h2>תובנות חיפוש</h2>
      <div className="controls">
        <label className="control">
          טווח זמן
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {SEARCH_RANGE_PRESETS.map((d) => (
              <option key={d} value={d}>
                {d} ימים
              </option>
            ))}
          </select>
        </label>
      </div>
      {loading && <LoadingState />}
      {!loading && error && (
        <ErrorState message={error} onRetry={() => setReloadCounter((n) => n + 1)} />
      )}
      {!loading && !error && data && data.total === 0 && (
        <EmptyState message={`אין חיפושים ב־${days} הימים האחרונים.`} />
      )}
      {!loading && !error && data && data.total > 0 && <Insights data={data} />}
    </section>
  );
}

function Insights({ data }: { data: SearchStatsOut }) {
  const topCity = data.cities[0];
  const mobile = data.devices.find((d) => d.value === "mobile")?.searches ?? 0;
  const zero = data.cities.reduce((sum, c) => sum + c.zero_match_searches, 0);

  return (
    <>
      <div className="kpi-row">
        <Kpi label="סה״כ חיפושים" value={String(data.total)} />
        <Kpi label="העיר המובילה" value={topCity ? cityName(topCity.city_slug) : "—"} />
        <Kpi label="חיפושים מנייד" value={pct(mobile, data.total)} />
        <Kpi label="חיפושים ללא התאמות" value={pct(zero, data.total)} />
      </div>
      <CityTable cities={data.cities} total={data.total} />
      <div className="breakdown-grid">
        <Breakdown title="סוג מכשיר" rows={data.devices} labels={DEVICE_TYPE_LABELS} />
        <Breakdown title="מערכת הפעלה" rows={data.os_families} labels={OS_FAMILY_LABELS} />
        <Breakdown title="לקוח" rows={data.clients} labels={CLIENT_LABELS} />
      </div>
      <DayChart days={padDays(data.date_from, data.date_to, data.by_day)} />
    </>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <strong className="kpi-value">{value}</strong>
    </div>
  );
}

function CityTable({ cities, total }: { cities: CityStat[]; total: number }) {
  return (
    <>
      <h3>דירוג ערים</h3>
      <table className="data-table">
        <thead>
          <tr>
            <th>עיר</th>
            <th>חיפושים</th>
            <th>נתח</th>
            <th>ממוצע התאמות</th>
            <th>ממוצע תוצאות</th>
            <th>חיפושים ללא התאמות</th>
          </tr>
        </thead>
        <tbody>
          {cities.map((c) => (
            <tr key={c.city_slug ?? "unknown"} className={isWeak(c) ? "row-weak" : undefined}>
              <td>
                {cityName(c.city_slug)}
                {isWeak(c) && <span className="badge badge-expired">כיסוי חלש</span>}
              </td>
              <td>{c.searches}</td>
              <td>{pct(c.searches, total)}</td>
              <td>{c.avg_match_count.toFixed(1)}</td>
              <td>{c.avg_total_results.toFixed(1)}</td>
              <td>
                {c.zero_match_searches} ({pct(c.zero_match_searches, c.searches)})
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Breakdown({
  title,
  rows,
  labels,
}: {
  title: string;
  rows: BreakdownRow[];
  labels: Record<string, string>;
}) {
  const total = rows.reduce((sum, r) => sum + r.searches, 0);
  return (
    <div className="breakdown">
      <h3>{title}</h3>
      <ul className="bar-list">
        {rows.map((r) => (
          <li key={r.value}>
            <span className="bar-label">{labels[r.value] ?? r.value}</span>
            <span className="bar-track">
              <span className="bar-fill" style={{ width: pct(r.searches, total) }} />
            </span>
            <span className="bar-value">
              {r.searches} · {pct(r.searches, total)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DayChart({ days }: { days: DayStat[] }) {
  const max = useMemo(() => Math.max(1, ...days.map((d) => d.searches)), [days]);
  const barWidth = 100 / Math.max(days.length, 1);
  return (
    <div className="day-chart" dir="ltr">
      <h3>חיפושים לפי יום</h3>
      <svg
        role="img"
        aria-label="חיפושים לפי יום"
        viewBox="0 0 100 40"
        preserveAspectRatio="none"
        className="day-chart-svg"
      >
        {days.map((d, i) => {
          const height = (d.searches / max) * 40;
          return (
            <rect
              key={d.day}
              x={i * barWidth + barWidth * 0.1}
              y={40 - height}
              width={barWidth * 0.8}
              height={height}
              className="day-bar"
            >
              <title>{`${d.day}: ${d.searches}`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="day-chart-axis">
        <span dir="ltr">{days[0]?.day}</span>
        <span dir="ltr">{days[days.length - 1]?.day}</span>
      </div>
    </div>
  );
}
