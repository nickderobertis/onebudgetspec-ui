// Each chart of the library over one budget's story, as a consumer would place them, with the
// shipped stylesheet: `?source=static|live&unit=&file=&id=&since=&until=`; `&view=shifts` draws
// the window's shifts instead. `&page=yes` sets the charts among the other views of the same
// budget, under one provider whose consumer brings its own link mark and commit additions, and
// `&confidence=` is that provider's first choice.
import "@onebudgetspec/ui/styles.css";
import { HistoryChart, RangeStrip, ShiftTimeline, TrendSpark } from "@onebudgetspec/ui/charts";
import {
  BudgetDataProvider,
  type BudgetDataSource,
  createHttpSource,
  createStaticSource,
  type HistoryBudget,
  type HistoryShifts,
} from "@onebudgetspec/ui/data";
import { AnalysisSettings, BudgetList, StepList } from "@onebudgetspec/ui/lists";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { commitExtra } from "./consumer";

const params = new URLSearchParams(window.location.search);
const source: BudgetDataSource =
  params.get("source") === "live"
    ? createHttpSource({ baseUrl: "/api" })
    : createStaticSource({ baseUrl: "./export" });
const since = params.get("since") ?? undefined;
const until = params.get("until") ?? undefined;
const window_ = { ...(since ? { since } : {}), ...(until ? { until } : {}) };
const shown = window as unknown as { charts?: { budget?: HistoryBudget; shifts?: HistoryShifts } };

function Story(): ReactNode {
  const [budget, setBudget] = useState<HistoryBudget | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    source
      .budget({
        unit: params.get("unit") ?? "",
        file: params.get("file") ?? "",
        id: params.get("id") ?? "",
        ...window_,
      })
      .then(
        (found) => {
          shown.charts = { budget: found };
          setBudget(found);
        },
        (failed: Error) => setError(failed.message),
      );
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!budget) return <p>Loading</p>;
  return (
    <main className="obs-root">
      <section aria-label="History" style={{ width: 960, maxWidth: "100%" }}>
        <HistoryChart budget={budget} />
      </section>
      <section aria-label="Range" style={{ padding: 16 }}>
        <RangeStrip row={budget.row} width={320} height={32} />
      </section>
      <section aria-label="Trend" style={{ padding: 16 }}>
        <TrendSpark
          trend={budget.row.trend}
          baseline={budget.row.baseline}
          unit={budget.row.measure_unit}
          width={320}
          height={80}
        />
      </section>
      {params.get("page") === "yes" ? (
        <section aria-label="Page">
          <StepList budget={budget} />
          <BudgetList rows={[budget.row]} label="Rows" />
          <AnalysisSettings analysis={budget.analysis} />
        </section>
      ) : null}
    </main>
  );
}

function Shifts(): ReactNode {
  const [shifts, setShifts] = useState<HistoryShifts | undefined>(undefined);
  useEffect(() => {
    source.shifts(window_).then((found) => {
      shown.charts = { shifts: found };
      setShifts(found);
    });
  }, []);
  if (!shifts) return <p>Loading</p>;
  return (
    <main className="obs-root" style={{ width: 960 }}>
      <ShiftTimeline shifts={shifts} />
    </main>
  );
}

/** Each named budget's row as its document holds it, and with its value moved to either side
 * of its baseline, its position moved with it: `view=strips&ids=<file>|<id>,…`. */
function Strips(): ReactNode {
  const [rows, setRows] = useState<{ name: string; row: HistoryBudget["row"] }[]>([]);
  useEffect(() => {
    const asked = (params.get("ids") ?? "").split(",").filter(Boolean);
    Promise.all(
      asked.map((pair) => {
        const [file = "", id = ""] = pair.split("|");
        return source.budget({ unit: params.get("unit") ?? "", file, id, ...window_ });
      }),
    ).then((stories) => {
      const drawn: { name: string; row: HistoryBudget["row"] }[] = [];
      for (const story of stories) {
        const row = story.row;
        const step = row.baseline;
        drawn.push({ name: `${row.id} as held`, row });
        if (!step) continue;
        for (const [name, by] of [
          ["higher", 2.5],
          ["lower", -2.5],
        ] as const) {
          const current = step.mean + by * step.sd;
          const position = row.direction === "max" ? by : -by;
          drawn.push({
            name: `${row.id} ${name}`,
            row: { ...row, current, position, samples: null },
          });
        }
      }
      setRows(drawn);
    });
  }, []);
  return (
    <main className="obs-root">
      {rows.map(({ name, row }) => (
        <section
          key={name}
          aria-label={name}
          data-current={row.current ?? undefined}
          style={{ padding: 8 }}
        >
          <RangeStrip row={row} width={320} height={32} />
        </section>
      ))}
    </main>
  );
}

/** The story as a consumer embeds it, with what that consumer brings. */
function Page(): ReactNode {
  const confidence = params.get("confidence");
  return (
    <BudgetDataProvider
      source={source}
      autoRefresh={false}
      renderCommitExtra={commitExtra}
      icons={{ external: <i data-icon="external">↗</i> }}
      {...(confidence === null ? {} : { confidence: Number(confidence) })}
    >
      <Story />
    </BudgetDataProvider>
  );
}

const view = params.get("view");
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    view === "shifts" ? (
      <Shifts />
    ) : view === "strips" ? (
      <Strips />
    ) : params.get("page") === "yes" ? (
      <Page />
    ) : (
      <Story />
    ),
  );
