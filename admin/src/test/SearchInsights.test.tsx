import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "../api/client";
import type { SearchStatsOut } from "../api/types";
import { padDays, SearchInsights } from "../views/SearchInsights";

const stats: SearchStatsOut = {
  date_from: "2026-11-09",
  date_to: "2026-12-08",
  total: 10,
  rows: [],
  cities: [
    { city_slug: "jerusalem", searches: 6, avg_match_count: 4.5, zero_match_searches: 0, avg_total_results: 9 },
    { city_slug: "haifa", searches: 3, avg_match_count: 0.7, zero_match_searches: 2, avg_total_results: 3 },
    { city_slug: null, searches: 1, avg_match_count: 0, zero_match_searches: 1, avg_total_results: 0 },
  ],
  devices: [
    { value: "mobile", searches: 7 },
    { value: "desktop", searches: 3 },
  ],
  os_families: [{ value: "ios", searches: 10 }],
  clients: [{ value: "web", searches: 10 }],
  by_day: [
    { day: "2026-12-07", searches: 4 },
    { day: "2026-12-08", searches: 6 },
  ],
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setToken("test-token");
  fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, stats));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("padDays", () => {
  it("zero-fills missing days across the full range", () => {
    expect(padDays("2026-12-06", "2026-12-08", [{ day: "2026-12-07", searches: 4 }])).toEqual([
      { day: "2026-12-06", searches: 0 },
      { day: "2026-12-07", searches: 4 },
      { day: "2026-12-08", searches: 0 },
    ]);
  });
});

describe("SearchInsights", () => {
  it("requests a 30-day range with the bearer token and renders KPIs", async () => {
    render(<SearchInsights />);
    await screen.findByText("דירוג ערים");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const params = new URL(url, "http://x").searchParams;
    const span =
      (Date.parse(params.get("to")!) - Date.parse(params.get("from")!)) / 86_400_000;
    expect(span).toBe(29);
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer test-token");
    const kpis = within(document.querySelector(".kpi-row") as HTMLElement);
    expect(kpis.getByText("10")).toBeInTheDocument();
    expect(kpis.getByText("ירושלים")).toBeInTheDocument();
    expect(kpis.getByText("70%")).toBeInTheDocument();
    expect(kpis.getByText("30%")).toBeInTheDocument();
  });

  it("highlights weak-coverage cities and labels the null city as unknown", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        ...stats,
        cities: [
          stats.cities[0]!,
          { ...stats.cities[1]!, searches: 12, zero_match_searches: 6 },
          { ...stats.cities[2]!, searches: 20, zero_match_searches: 20 },
        ],
      }),
    );
    render(<SearchInsights />);
    await screen.findByText("דירוג ערים");
    const rows = screen.getAllByRole("row");
    const haifa = rows.find((r) => within(r).queryByText(/חיפה/))!;
    expect(haifa).toHaveClass("row-weak");
    expect(within(haifa).getByText("כיסוי חלש")).toBeInTheDocument();
    const jerusalem = rows.find((r) => within(r).queryByText("ירושלים"))!;
    expect(jerusalem).not.toHaveClass("row-weak");
    const unknown = rows.find((r) => within(r).queryByText("לא ידוע"))!;
    expect(unknown).not.toHaveClass("row-weak");
    expect(screen.getAllByText("כיסוי חלש")).toHaveLength(1);
  });

  it("draws one bar per day of the range and keeps the chart left-to-right", async () => {
    render(<SearchInsights />);
    await screen.findByText("דירוג ערים");
    expect(document.querySelectorAll(".day-bar")).toHaveLength(30);
    expect(document.querySelector(".day-chart")).toHaveAttribute("dir", "ltr");
  });

  it("does not flag small samples or the unknown city", async () => {
    render(<SearchInsights />);
    await screen.findByText("דירוג ערים");
    expect(screen.queryByText("כיסוי חלש")).not.toBeInTheDocument();
  });

  it("refetches when a preset is chosen", async () => {
    render(<SearchInsights />);
    await screen.findByText("דירוג ערים");
    await userEvent.selectOptions(screen.getByLabelText("טווח זמן"), "90");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const params = new URL(fetchMock.mock.calls[1]![0] as string, "http://x").searchParams;
    const span = (Date.parse(params.get("to")!) - Date.parse(params.get("from")!)) / 86_400_000;
    expect(span).toBe(89);
  });

  it("shows the empty state when there are no searches", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ...stats, total: 0, cities: [], by_day: [] }));
    render(<SearchInsights />);
    expect(await screen.findByText(/אין חיפושים/)).toBeInTheDocument();
  });

  it("shows an error state with retry", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { detail: "boom" }));
    render(<SearchInsights />);
    expect(await screen.findByRole("alert")).toHaveTextContent("boom");
    await userEvent.click(screen.getByRole("button", { name: "נסה שוב" }));
    expect(await screen.findByText("דירוג ערים")).toBeInTheDocument();
  });
});
