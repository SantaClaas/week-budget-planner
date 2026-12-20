// Pure SVG timeline chart generator for docs/metrics/*.svg.
// Produces self-contained, zero-script SVGs that adapt to light and dark color schemes and use
// distinct colors plus dash patterns so series stay distinguishable without relying on color alone.

import {
  calculateCoveragePercent,
  roundOneDecimal,
  type Snapshot,
  type Summary,
} from "./statistics.ts";

/** One line series plotted across the commit timeline. */
type ChartSeries = {
  label: string;
  color: string;
  darkColor: string;
  dash?: string;
  strokeWidth?: number;
  values: readonly (number | undefined)[];
};

/** Input for rendering one timeline chart SVG. */
export type ChartSpec = {
  title: string;
  subtitle: string;
  unit: string;
  commits: readonly { commit: string; date: string }[];
  series: readonly ChartSeries[];
  fixedMax?: number;
};

const WIDTH = 820;
const PLOT_LEFT = 66;
const PLOT_RIGHT = 794;
const PLOT_HEIGHT = 194;
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT;

const escapeXml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function formatAxisNumber(value: number, unit: string): string {
  const formatted = Number.isInteger(value) ? value.toString() : value.toFixed(1);
  if (unit === "%") return `${formatted}%`;

  if (unit === "KB") return `${formatted} KB`;

  return formatted;
}

function chooseNiceFactor(normalized: number): number {
  if (normalized <= 1) return 1;

  if (normalized <= 2) return 2;

  return normalized <= 5 ? 5 : 10;
}

/** Picks a clean upper bound and tick step for a non-negative chart axis. */
function chooseScale(
  maxDataValue: number,
  fixedMax: number | undefined,
): { max: number; step: number } {
  if (fixedMax !== undefined) return { max: fixedMax, step: fixedMax / 4 };

  if (maxDataValue <= 0) return { max: 4, step: 1 };

  const rawStep = (maxDataValue * 1.15) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = chooseNiceFactor(rawStep / magnitude) * magnitude;
  return { max: step * 4, step };
}

/** X coordinate for commit `index` out of `total` commits. */
function findX(index: number, total: number): number {
  if (total <= 1) return PLOT_LEFT + PLOT_WIDTH / 2;

  return PLOT_LEFT + (index / (total - 1)) * PLOT_WIDTH;
}

/** Y coordinate for a metric `value` on a `[0, maxValue]` axis. */
const findY = (value: number, maxValue: number, plotBottom: number): number =>
  plotBottom - (Math.max(0, Math.min(value, maxValue)) / maxValue) * PLOT_HEIGHT;

const formatPoint = (coordinate: number): string => coordinate.toFixed(1);

/** Picks up to `maxTicks` evenly spaced indices along the commit timeline, always including ends. */
function pickTickIndices(count: number, maxTicks: number): number[] {
  if (count === 0) return [];

  if (count === 1) return [0];

  const tickCount = Math.min(count, maxTicks);
  const indices = new Set<number>();
  for (let step = 0; step < tickCount; step += 1) {
    indices.add(Math.round((step * (count - 1)) / (tickCount - 1)));
  }

  return [...indices].toSorted((first, second) => first - second);
}

function readLatestValue(values: readonly (number | undefined)[]): number | undefined {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index];
    if (value !== undefined) return value;
  }

  return undefined;
}

/** Renders a single multi-series timeline chart as standalone SVG markup. */
export function renderLineChart(spec: ChartSpec): string {
  const columns = Math.min(3, Math.max(1, spec.series.length));
  const legendRows = Math.max(1, Math.ceil(spec.series.length / columns));
  const plotTop = 52 + legendRows * 18;
  const plotBottom = plotTop + PLOT_HEIGHT;
  const height = plotBottom + 58;

  const allValues = spec.series
    .values()
    .flatMap((series) => series.values)
    .filter((value): value is number => value !== undefined)
    .toArray();
  const maxDataValue = allValues.reduce((highest, value) => Math.max(highest, value), 0);
  const scale = chooseScale(maxDataValue, spec.fixedMax);

  const seriesStyleRules = spec.series
    .map(
      (series, index) =>
        `.s${index.toString()} { stroke: ${series.color}; } .d${index.toString()} { fill: ${series.color}; }`,
    )
    .join(" ");
  const darkSeriesStyleRules = spec.series
    .map(
      (series, index) =>
        `.s${index.toString()} { stroke: ${series.darkColor}; } .d${index.toString()} { fill: ${series.darkColor}; }`,
    )
    .join(" ");

  const yTicks: string[] = [];
  for (let tick = 0; tick <= 4; tick += 1) {
    const value = tick * scale.step;
    const y = findY(value, scale.max, plotBottom);
    yTicks.push(
      `  <line class="grid" x1="${PLOT_LEFT.toString()}" y1="${formatPoint(y)}" x2="${PLOT_RIGHT.toString()}" y2="${formatPoint(y)}" />`,
      `  <text class="axis" x="${(PLOT_LEFT - 10).toString()}" y="${formatPoint(y + 4)}" text-anchor="end">${escapeXml(formatAxisNumber(value, spec.unit))}</text>`,
    );
  }

  const xTickIndices = pickTickIndices(spec.commits.length, 6);
  const xTicks = xTickIndices.map((index) => {
    const entry = spec.commits[index];
    const x = findX(index, spec.commits.length);
    const shortDate = entry?.date.slice(5, 10) ?? "";
    const shortHash = entry?.commit.slice(0, 7) ?? "";
    return [
      `  <line class="tick" x1="${formatPoint(x)}" y1="${plotBottom.toString()}" x2="${formatPoint(x)}" y2="${(plotBottom + 5).toString()}" />`,
      `  <text class="axis" x="${formatPoint(x)}" y="${(plotBottom + 20).toString()}" text-anchor="middle">${escapeXml(shortDate)}</text>`,
      `  <text class="subaxis" x="${formatPoint(x)}" y="${(plotBottom + 35).toString()}" text-anchor="middle">${escapeXml(shortHash)}</text>`,
    ].join("\n");
  });

  const columnWidth = Math.floor(PLOT_WIDTH / columns);
  const legendItems = spec.series.map((series, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = PLOT_LEFT + column * columnWidth;
    const y = 48 + row * 18;
    const latest = readLatestValue(series.values);
    const latestText = latest === undefined ? "—" : formatAxisNumber(latest, spec.unit);
    const dashAttribute = series.dash === undefined ? "" : ` stroke-dasharray="${series.dash}"`;
    const width = series.strokeWidth ?? 2;
    return [
      `  <line class="line s${index.toString()}" x1="${x.toString()}" y1="${(y - 4).toString()}" x2="${(x + 22).toString()}" y2="${(y - 4).toString()}" stroke-width="${width.toString()}"${dashAttribute} />`,
      `  <text class="legend-text" x="${(x + 28).toString()}" y="${y.toString()}">${escapeXml(`${series.label} (${latestText})`)}</text>`,
    ].join("\n");
  });

  const paths: string[] = [];
  for (const [seriesIndex, series] of spec.series.entries()) {
    const points: { x: number; y: number }[] = [];
    for (const [commitIndex, value] of series.values.entries()) {
      if (value === undefined) continue;

      points.push({
        x: findX(commitIndex, spec.commits.length),
        y: findY(value, scale.max, plotBottom),
      });
    }

    if (points.length === 0) continue;

    const dashAttribute = series.dash === undefined ? "" : ` stroke-dasharray="${series.dash}"`;
    const width = series.strokeWidth ?? 2;
    if (points.length >= 2) {
      const polyline = points
        .map((point) => `${formatPoint(point.x)},${formatPoint(point.y)}`)
        .join(" ");
      paths.push(
        `  <polyline class="line s${seriesIndex.toString()}" points="${polyline}" stroke-width="${width.toString()}"${dashAttribute} />`,
      );
    }

    // Draw markers when points are sparse, and always mark the newest point.
    const isEveryPointMarked = points.length <= 12;
    const markedPoints = isEveryPointMarked ? points : points.slice(-1);
    for (const point of markedPoints) {
      paths.push(
        `  <circle class="d${seriesIndex.toString()}" cx="${formatPoint(point.x)}" cy="${formatPoint(point.y)}" r="3.2" />`,
      );
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH.toString()} ${height.toString()}" width="${WIDTH.toString()}" height="${height.toString()}" role="img" aria-labelledby="chart-title chart-desc">
  <title id="chart-title">${escapeXml(spec.title)}</title>
  <desc id="chart-desc">${escapeXml(spec.subtitle)}</desc>
  <style>
    .bg { fill: #ffffff; stroke: #d8dee4; }
    .title { font: 600 15px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #1f2328; }
    .subtitle { font: 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #59636e; }
    .legend-text { font: 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #1f2328; }
    .axis { font: 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #59636e; }
    .subaxis { font: 10px ui-monospace, SFMono-Regular, Menlo, monospace; fill: #6e7781; }
    .grid { stroke: #eaeef2; stroke-width: 1; }
    .baseline { stroke: #d0d7de; stroke-width: 1.2; }
    .tick { stroke: #d0d7de; stroke-width: 1; }
    .line { fill: none; stroke-linecap: round; stroke-linejoin: round; }
    ${seriesStyleRules}
    @media (prefers-color-scheme: dark) {
      .bg { fill: #0d1117; stroke: #30363d; }
      .title { fill: #f0f6fc; }
      .subtitle { fill: #9198a1; }
      .legend-text { fill: #e6edf3; }
      .axis { fill: #9198a1; }
      .subaxis { fill: #8b949e; }
      .grid { stroke: #21262d; }
      .baseline { stroke: #30363d; }
      .tick { stroke: #30363d; }
      ${darkSeriesStyleRules}
    }
  </style>
  <rect class="bg" x="0.5" y="0.5" width="${(WIDTH - 1).toString()}" height="${(height - 1).toString()}" rx="8" />
  <text class="title" x="${PLOT_LEFT.toString()}" y="26">${escapeXml(spec.title)}</text>
  <text class="subtitle" x="${PLOT_RIGHT.toString()}" y="26" text-anchor="end">${escapeXml(spec.subtitle)}</text>
${legendItems.join("\n")}
${yTicks.join("\n")}
  <line class="baseline" x1="${PLOT_LEFT.toString()}" y1="${plotBottom.toString()}" x2="${PLOT_RIGHT.toString()}" y2="${plotBottom.toString()}" />
${xTicks.join("\n")}
${paths.join("\n")}
</svg>
`;
}

/** Palette chosen for high contrast in both light and dark modes, paired with distinct dash styles. */
const SERIES_STYLE = {
  all: { color: "#1f2328", darkColor: "#e6edf3", strokeWidth: 2.6 },
  shipped: { color: "#0969da", darkColor: "#58a6ff", strokeWidth: 2.4 },
  app: { color: "#1a7f37", darkColor: "#3fb950", strokeWidth: 1.9 },
  rustCrates: { color: "#bc4c00", darkColor: "#f0883e", dash: "6 3", strokeWidth: 1.9 },
  tooling: { color: "#8250df", darkColor: "#bc8cff", dash: "2 3", strokeWidth: 1.8 },
  typescriptTests: { color: "#bf3989", darkColor: "#f778ba", dash: "6 3 2 3", strokeWidth: 1.6 },
  rustTests: { color: "#9a6700", darkColor: "#d29922", dash: "3 3", strokeWidth: 1.6 },
} as const;

/** All timeline SVG files generated from a metrics history. */
export type RenderedCharts = {
  linesOfCode: string;
  commentLines: string;
  bundleSize: string;
  coverage: string;
  functionLength: string;
  cognitiveComplexity: string;
  cyclomaticComplexity: string;
};

const convertToKilobytes = (bytes: number | undefined): number | undefined =>
  bytes === undefined ? undefined : roundOneDecimal(bytes / 1000);

function createSixSeries(
  snapshots: readonly Snapshot[],
  readMetric: (summary: Summary) => number | undefined,
): ChartSeries[] {
  return [
    {
      label: "Shipped (TS + Rust)",
      ...SERIES_STYLE.shipped,
      values: snapshots.map((snapshot) => readMetric(snapshot.combined.shipped)),
    },
    {
      label: "App (TS)",
      ...SERIES_STYLE.app,
      values: snapshots.map((snapshot) => readMetric(snapshot.segments.app)),
    },
    {
      label: "Rust crates",
      ...SERIES_STYLE.rustCrates,
      values: snapshots.map((snapshot) => readMetric(snapshot.segments["rust-crates"])),
    },
    {
      label: "Tooling",
      ...SERIES_STYLE.tooling,
      values: snapshots.map((snapshot) => readMetric(snapshot.segments.tooling)),
    },
    {
      label: "TS tests",
      ...SERIES_STYLE.typescriptTests,
      values: snapshots.map((snapshot) => readMetric(snapshot.segments["typescript-tests"])),
    },
    {
      label: "Rust tests",
      ...SERIES_STYLE.rustTests,
      values: snapshots.map((snapshot) => readMetric(snapshot.segments["rust-tests"])),
    },
  ];
}

/** Renders all seven timeline SVG charts for the metrics dashboard. */
export function renderAllCharts(snapshots: readonly Snapshot[]): RenderedCharts {
  const commits = snapshots.map(({ commit, date }) => ({ commit, date }));
  const spanLabel =
    snapshots.length === 0
      ? "No commits yet"
      : `${snapshots.length.toString()} commits (${snapshots[0]?.date.slice(0, 10) ?? ""} to ${snapshots.at(-1)?.date.slice(0, 10) ?? ""})`;

  const linesOfCode = renderLineChart({
    title: "Lines of code over commits (non-blank, non-comment)",
    subtitle: spanLabel,
    unit: "lines",
    commits,
    series: [
      {
        label: "All code",
        ...SERIES_STYLE.all,
        values: snapshots.map((snapshot) => snapshot.combined.all.lines),
      },
      ...createSixSeries(snapshots, (summary) => summary.lines),
    ],
  });

  const commentLines = renderLineChart({
    title: "Lines of comments over commits",
    subtitle: spanLabel,
    unit: "lines",
    commits,
    series: [
      {
        label: "All comments",
        ...SERIES_STYLE.all,
        values: snapshots.map((snapshot) => snapshot.combined.all.comments),
      },
      ...createSixSeries(snapshots, (summary) => summary.comments),
    ],
  });

  const bundleSize = renderLineChart({
    title: "App bundle size over commits (KB, excl. WASM)",
    subtitle: spanLabel,
    unit: "KB",
    commits,
    series: [
      {
        label: "App bundle (raw)",
        ...SERIES_STYLE.all,
        values: snapshots.map((snapshot) => convertToKilobytes(snapshot.bundle?.app.raw)),
      },
      {
        label: "App bundle (gzip)",
        color: SERIES_STYLE.all.color,
        darkColor: SERIES_STYLE.all.darkColor,
        dash: "6 3",
        strokeWidth: 2,
        values: snapshots.map((snapshot) => convertToKilobytes(snapshot.bundle?.app.gzip)),
      },
      {
        label: "Initial load (raw)",
        ...SERIES_STYLE.shipped,
        values: snapshots.map((snapshot) => convertToKilobytes(snapshot.bundle?.initial.raw)),
      },
      {
        label: "Initial load (gzip)",
        color: SERIES_STYLE.shipped.color,
        darkColor: SERIES_STYLE.shipped.darkColor,
        dash: "6 3",
        strokeWidth: 2,
        values: snapshots.map((snapshot) => convertToKilobytes(snapshot.bundle?.initial.gzip)),
      },
      {
        label: "JavaScript (gzip)",
        color: SERIES_STYLE.app.color,
        darkColor: SERIES_STYLE.app.darkColor,
        dash: "2 3",
        strokeWidth: 1.8,
        values: snapshots.map((snapshot) => convertToKilobytes(snapshot.bundle?.javascript.gzip)),
      },
      {
        label: "CSS (gzip)",
        ...SERIES_STYLE.tooling,
        values: snapshots.map((snapshot) => convertToKilobytes(snapshot.bundle?.css.gzip)),
      },
    ],
  });

  const coverage = renderLineChart({
    title: "Line coverage over commits",
    subtitle: `${spanLabel} · Observations, not a target`,
    unit: "%",
    commits,
    fixedMax: 100,
    series: [
      {
        label: "Shipped (TS + Rust)",
        ...SERIES_STYLE.shipped,
        values: snapshots.map((snapshot) =>
          calculateCoveragePercent(snapshot.combined.shipped.coverage?.lines),
        ),
      },
      {
        label: "App (TS)",
        ...SERIES_STYLE.app,
        values: snapshots.map((snapshot) =>
          calculateCoveragePercent(snapshot.segments.app.coverage?.lines),
        ),
      },
      {
        label: "Rust crates",
        ...SERIES_STYLE.rustCrates,
        values: snapshots.map((snapshot) =>
          calculateCoveragePercent(snapshot.segments["rust-crates"].coverage?.lines),
        ),
      },
      {
        label: "Tooling",
        ...SERIES_STYLE.tooling,
        values: snapshots.map((snapshot) =>
          calculateCoveragePercent(snapshot.segments.tooling.coverage?.lines),
        ),
      },
    ],
  });

  const functionLength = renderLineChart({
    title: "Function length over commits (p90 code lines)",
    subtitle: spanLabel,
    unit: "lines",
    commits,
    series: createSixSeries(snapshots, (summary) =>
      summary.functions > 0 ? summary.length.p90 : undefined,
    ),
  });

  const cognitiveComplexity = renderLineChart({
    title: "Cognitive complexity over commits (p90)",
    subtitle: spanLabel,
    unit: "",
    commits,
    series: createSixSeries(snapshots, (summary) =>
      summary.functions > 0 ? summary.cognitive.p90 : undefined,
    ),
  });

  const cyclomaticComplexity = renderLineChart({
    title: "Cyclomatic complexity over commits (p90)",
    subtitle: spanLabel,
    unit: "",
    commits,
    series: createSixSeries(snapshots, (summary) =>
      summary.functions > 0 ? summary.cyclomatic.p90 : undefined,
    ),
  });

  return {
    linesOfCode,
    commentLines,
    bundleSize,
    coverage,
    functionLength,
    cognitiveComplexity,
    cyclomaticComplexity,
  };
}
