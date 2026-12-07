export type OcrPoint = [number, number];

export type OcrItemInput = {
  text?: string | null;
  score?: number | null;
  poly?: OcrPoint[] | null;
};

export type ReconstructedRow = {
  batsman: string;
  dismissal: string;
  runs: string;
  balls: string;
  unreadable: string[];
};

export type ReconstructedTotals = {
  extras: string;
  overs: string;
  total: string;
};

export type NormalizedItem = {
  index: number;
  text: string;
  score: number | null;
  poly: OcrPoint[];
  centerX: number;
  centerY: number;
  normX: number;
  normY: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
};

export type ReconstructionResult = {
  type: "BATTING";
  team: string;
  rows: ReconstructedRow[];
  didNotBat: string[];
  totals: ReconstructedTotals;
  plainText: string;
  warnings: string[];
  unassigned: NormalizedItem[];
  debug: {
    rowCount: number;
    medianItemHeightNorm: number;
    rowGapNorm: number;
    columns: { batsman: number; dismissal: number; runs: number; balls: number } | null;
  };
};

type RowCluster = {
  items: NormalizedItem[];
  y: number;
};


function clamp01(n: number) {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function cleanText(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function isIntToken(text: string): boolean {
  return /^\d+$/.test(text.trim());
}

function isOversToken(text: string): boolean {
  return /^\d{1,3}(?:\.\d)?$/.test(text.trim());
}

function isScoreToken(text: string): boolean {
  return /^\d+\s*[-/]\s*\d+$/.test(text.trim());
}

function isDismissalStart(text: string): boolean {
  const t = text.trim().toUpperCase();
  return /^(C|B|LBW|RUN OUT|ST|HIT WICKET|NOT OUT|RETIRED|CAUGHT|BOWLED)\b/.test(t) || t === "NOT" || t === "RUN";
}

function isSectionNoise(text: string): boolean {
  const t = text.trim().toUpperCase();
  if (!t) return true;
  if (/^(EXPERT|RC|LIVE|HIGHLIGHTS|SCORECARD|SUMMARY|INFO|BAT|BOWL|CRICINFO|REAL CRICKET).*$/.test(t)) return true;
  if (/^(BATSMAN|DISMISSAL|RUNS|BALLS|R|B)$/.test(t)) return true;
  return false;
}

function normalizeForMatch(text: string): string {
  return cleanText(text).toUpperCase().replace(/[^A-Z0-9.\-\/ ]+/g, " ").replace(/\s+/g, " ").trim();
}

function getPolyBounds(poly: OcrPoint[]) {
  const xs = poly.map((p) => p[0]).filter((n) => Number.isFinite(n));
  const ys = poly.map((p) => p[1]).filter((n) => Number.isFinite(n));
  const minX = xs.length ? Math.min(...xs) : 0;
  const maxX = xs.length ? Math.max(...xs) : 0;
  const minY = ys.length ? Math.min(...ys) : 0;
  const maxY = ys.length ? Math.max(...ys) : 0;
  return { minX, maxX, minY, maxY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

export function getPolygonCenter(poly: OcrPoint[] | null | undefined): { x: number; y: number } {
  if (!poly || poly.length === 0) return { x: 0, y: 0 };
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const pt of poly) {
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    sumX += pt[0];
    sumY += pt[1];
    count++;
  }
  if (count === 0) return { x: 0, y: 0 };
  return { x: sumX / count, y: sumY / count };
}

export function normalizePoint(x: number, y: number, imageWidth: number, imageHeight: number): { x: number; y: number } {
  const w = imageWidth > 0 ? imageWidth : 1;
  const h = imageHeight > 0 ? imageHeight : 1;
  return { x: clamp01(x / w), y: clamp01(y / h) };
}

export function normalizeItems(items: OcrItemInput[], imageWidth: number, imageHeight: number): NormalizedItem[] {
  const out: NormalizedItem[] = [];
  items.forEach((item, index) => {
    const text = cleanText(item.text);
    const poly = Array.isArray(item.poly)
      ? item.poly
          .filter((p): p is OcrPoint => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
          .map((p) => [p[0], p[1]] as OcrPoint)
      : [];
    if (!text || poly.length === 0) return;
    const center = getPolygonCenter(poly);
    const norm = normalizePoint(center.x, center.y, imageWidth, imageHeight);
    const bounds = getPolyBounds(poly);
    const w = imageWidth > 0 ? imageWidth : 1;
    const h = imageHeight > 0 ? imageHeight : 1;
    out.push({
      index,
      text,
      score: typeof item.score === "number" && Number.isFinite(item.score) ? item.score : null,
      poly,
      centerX: center.x,
      centerY: center.y,
      normX: norm.x,
      normY: norm.y,
      minX: clamp01(bounds.minX / w),
      maxX: clamp01(bounds.maxX / w),
      minY: clamp01(bounds.minY / h),
      maxY: clamp01(bounds.maxY / h),
      width: bounds.width / w,
      height: bounds.height / h,
    });
  });
  return out;
}

export function groupRows(items: NormalizedItem[], tolerance?: number): RowCluster[] {
  if (items.length === 0) return [];
  const heights = items.map((i) => i.height).filter((h) => h > 0);
  const medHeight = median(heights) || 0.02;
  const tol = tolerance ?? Math.max(0.008, medHeight * 0.6);
  const sorted = [...items].sort((a, b) => a.normY - b.normY || a.normX - b.normX);
  const rows: RowCluster[] = [];
  for (const item of sorted) {
    const row = rows.find((r) => Math.abs(r.y - item.normY) <= tol);
    if (row) {
      row.items.push(item);
      row.y = (row.y * (row.items.length - 1) + item.normY) / row.items.length;
    } else {
      rows.push({ items: [item], y: item.normY });
    }
  }
  for (const row of rows) row.items.sort((a, b) => a.normX - b.normX);
  rows.sort((a, b) => a.y - b.y);
  return rows;
}

function rowText(row: RowCluster): string {
  return row.items.map((i) => i.text).join(" ").trim();
}

function rowNormText(row: RowCluster): string {
  return normalizeForMatch(rowText(row));
}

function findRowIndex(rows: RowCluster[], predicate: (row: RowCluster) => boolean): number {
  return rows.findIndex(predicate);
}

function detectTeamName(rows: RowCluster[]): string {
  // Prefer a short ALL-CAPS line near top that is not a known label/noise.
  const top = rows.slice(0, Math.min(rows.length, 8));
  for (const row of top) {
    const text = cleanText(rowText(row));
    const norm = normalizeForMatch(text);
    if (!text) continue;
    if (isSectionNoise(text)) continue;
    if (/(DID NOT BAT|EXTRAS|OVERS|TOTAL|BATSMAN|DISMISSAL|RUNS|BALLS)/.test(norm)) continue;
    if (row.items.length <= 3 && /^[A-Z][A-Z .'-]{2,30}$/.test(text.toUpperCase()) && /[A-Z]{3}/.test(text.toUpperCase())) {
      // avoid obvious single role words
      if (!/^(RUNS|BALLS|OVERS|TOTAL|EXTRAS)$/.test(norm)) return text.toUpperCase();
    }
  }
  return "";
}

function detectColumns(rows: RowCluster[]): { batsman: number; dismissal: number; runs: number; balls: number } | null {
  for (const row of rows) {
    const labels = row.items.map((i) => ({ x: i.normX, t: normalizeForMatch(i.text) }));
    const batsman = labels.find((l) => l.t === "BATSMAN" || l.t.includes("BATSMAN"));
    const dismissal = labels.find((l) => l.t === "DISMISSAL" || l.t.includes("DISMISSAL"));
    const runs = labels.find((l) => l.t === "RUNS" || l.t === "R");
    const balls = labels.find((l) => l.t === "BALLS" || l.t === "B");
    if (batsman && dismissal && runs && balls) {
      return { batsman: batsman.x, dismissal: dismissal.x, runs: runs.x, balls: balls.x };
    }
  }
  // fallback from numeric clustering in candidate batting rows later
  return null;
}

type TotalsFound = { extras?: string; overs?: string; total?: string; rowIndexes: Set<number> };

function extractTotals(rows: RowCluster[]): TotalsFound {
  const found: TotalsFound = { rowIndexes: new Set<number>() };
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const norm = rowNormText(row);
    if (/\bEXTRAS?\b/.test(norm)) {
      const m = norm.match(/\bEXTRAS?\b\s*[:\-]?\s*(\d+)/);
      const num = m?.[1] ?? row.items.map((it) => it.text).find((t) => isIntToken(t));
      if (num) found.extras = num;
      found.rowIndexes.add(i);
    }
    if (/\bOVERS?\b/.test(norm)) {
      const m = norm.match(/\bOVERS?\b\s*[:\-]?\s*(\d{1,3}(?:\.\d)?)/);
      const num = m?.[1] ?? row.items.map((it) => it.text).find((t) => isOversToken(t));
      if (num) found.overs = num;
      found.rowIndexes.add(i);
    }
    if (/\bTOTAL\b/.test(norm)) {
      const m = norm.match(/\bTOTAL\b\s*[:\-]?\s*(\d+\s*[-\/]\s*\d+)/);
      const score = m?.[1]?.replace(/\s+/g, "") ?? row.items.map((it) => it.text).find((t) => isScoreToken(t))?.replace(/\s+/g, "");
      if (score) found.total = score;
      found.rowIndexes.add(i);
    }
  }
  return found;
}

function assignRowToColumns(
  row: RowCluster,
  cols: { batsman: number; dismissal: number; runs: number; balls: number } | null,
): { batsman: NormalizedItem[]; dismissal: NormalizedItem[]; runs: NormalizedItem[]; balls: NormalizedItem[]; used: NormalizedItem[] } {
  const batsman: NormalizedItem[] = [];
  const dismissal: NormalizedItem[] = [];
  const runs: NormalizedItem[] = [];
  const balls: NormalizedItem[] = [];
  const used: NormalizedItem[] = [];

  if (!cols) return { batsman, dismissal, runs, balls, used };

  // Determine numeric columns by nearest anchor among runs/balls; use ordering for batsman/dismissal.
  const items = [...row.items].sort((a, b) => a.normX - b.normX);
  const runAnchor = cols.runs;
  const ballAnchor = cols.balls;
  const splitRunsBalls = (runAnchor + ballAnchor) / 2;
  const batsmanDismissalSplit = (cols.batsman + cols.dismissal) / 2;
  const dismissalRunsSplit = (cols.dismissal + cols.runs) / 2;

  for (const item of items) {
    const t = item.text.trim();
    const x = item.normX;
    const isNum = isIntToken(t);
    const isScoreLike = isScoreToken(t) || isOversToken(t);

    if (isNum && x >= dismissalRunsSplit - 0.03) {
      // numeric stat: decide runs vs balls
      const distRuns = Math.abs(x - runAnchor);
      const distBalls = Math.abs(x - ballAnchor);
      if (x >= splitRunsBalls || distBalls < distRuns) balls.push(item);
      else runs.push(item);
      used.push(item);
      continue;
    }
    if (isScoreLike && x >= dismissalRunsSplit) {
      // could be misread, but keep in balls/runs by position
      if (x >= splitRunsBalls) balls.push(item); else runs.push(item);
      used.push(item);
      continue;
    }

    if (x < batsmanDismissalSplit) {
      batsman.push(item);
      used.push(item);
    } else if (x < dismissalRunsSplit) {
      dismissal.push(item);
      used.push(item);
    } else {
      // text in stat zone: treat as dismissal spillover unless obviously numeric
      dismissal.push(item);
      used.push(item);
    }
  }

  return { batsman, dismissal, runs, balls, used };
}

function inferColumnsFromRows(rows: RowCluster[]): { batsman: number; dismissal: number; runs: number; balls: number } | null {
  // Collect numeric token x positions from rows that look like batting rows (have 2 ints near right side)
  const rightNums: number[] = [];
  for (const row of rows) {
    const nums = row.items.filter((i) => isIntToken(i.text) && i.normX > 0.55).map((i) => i.normX).sort((a, b) => a - b);
    if (nums.length >= 2) {
      rightNums.push(nums[nums.length - 2], nums[nums.length - 1]);
    }
  }
  if (rightNums.length < 4) return null;
  // cluster into two columns by split around median
  const sorted = [...rightNums].sort((a, b) => a - b);
  const mid = median(sorted);
  const left = sorted.filter((x) => x <= mid);
  const right = sorted.filter((x) => x > mid);
  if (left.length === 0 || right.length === 0) return null;
  const runsX = median(left);
  const ballsX = median(right);
  // batsman/dismissal anchors relative to numeric columns
  const batsmanX = 0.12;
  const dismissalX = Math.max(0.30, Math.min(0.60, runsX - 0.25));
  return { batsman: batsmanX, dismissal: dismissalX, runs: runsX, balls: ballsX };
}

function parseBattingRow(row: RowCluster, cols: { batsman: number; dismissal: number; runs: number; balls: number } | null): { parsed: ReconstructedRow | null; usedIndexes: Set<number>; warning?: string } {
  const usedIndexes = new Set<number>();
  const norm = rowNormText(row);
  if (!norm) return { parsed: null, usedIndexes };
  if (/\b(DID NOT BAT|EXTRAS?|OVERS?|TOTAL|BATSMAN|DISMISSAL)\b/.test(norm)) return { parsed: null, usedIndexes };

  let batsmanItems: NormalizedItem[] = [];
  let dismissalItems: NormalizedItem[] = [];
  let runsItems: NormalizedItem[] = [];
  let ballsItems: NormalizedItem[] = [];

  if (cols) {
    const assigned = assignRowToColumns(row, cols);
    batsmanItems = assigned.batsman;
    dismissalItems = assigned.dismissal;
    runsItems = assigned.runs;
    ballsItems = assigned.balls;
    for (const it of assigned.used) usedIndexes.add(it.index);
  } else {
    // fallback: use rightmost two ints as runs/balls, leftmost as batsman, middle as dismissal
    const items = [...row.items].sort((a, b) => a.normX - b.normX);
    const numeric = items.filter((i) => isIntToken(i.text));
    const rightTwo = numeric.slice(-2);
    runsItems = rightTwo.length >= 2 ? [rightTwo[0]] : (rightTwo.length === 1 ? [rightTwo[0]] : []);
    ballsItems = rightTwo.length >= 2 ? [rightTwo[1]] : [];
    const statSet = new Set([...runsItems, ...ballsItems].map((i) => i.index));
    const nonStat = items.filter((i) => !statSet.has(i.index));
    if (nonStat.length > 0) {
      batsmanItems = [nonStat[0]];
      dismissalItems = nonStat.slice(1);
    }
    for (const it of items) usedIndexes.add(it.index);
  }

  // Heuristic cleanup: sometimes batsman fragments land in dismissal bucket before dismissal starts
  if (batsmanItems.length === 0 && dismissalItems.length > 0) {
    batsmanItems = [dismissalItems[0]];
    dismissalItems = dismissalItems.slice(1);
  }
  if (dismissalItems.length > 0) {
    const firstDismissalIdx = dismissalItems.findIndex((i) => isDismissalStart(i.text) || normalizeForMatch(i.text) === "NOT" || normalizeForMatch(i.text) === "RUN");
    if (firstDismissalIdx > 0) {
      batsmanItems = [...batsmanItems, ...dismissalItems.slice(0, firstDismissalIdx)];
      dismissalItems = dismissalItems.slice(firstDismissalIdx);
    }
  }

  const batsman = cleanText(batsmanItems.map((i) => i.text).join(" "));
  const dismissalRaw = cleanText(dismissalItems.map((i) => i.text).join(" "));
  const runs = cleanText(runsItems.map((i) => i.text).join(" "));
  const balls = cleanText(ballsItems.map((i) => i.text).join(" "));

  const looksLikeBatting = !!batsman && (isDismissalStart(dismissalRaw) || isIntToken(runs) || isIntToken(balls) || normalizeForMatch(dismissalRaw).includes("NOT OUT"));
  if (!looksLikeBatting) return { parsed: null, usedIndexes: new Set<number>() };

  const unreadable: string[] = [];
  let dismissal = dismissalRaw;
  const normDismissal = normalizeForMatch(dismissalRaw);
  if (!dismissal) {
    dismissal = "[UNREADABLE]";
    unreadable.push("dismissal");
  } else if (normDismissal === "NOT" || normDismissal === "RUN" || /\bNOT\s+OUT\b/.test(normDismissal)) {
    if (/\bNOT\s+OUT\b/.test(normDismissal)) dismissal = "NOT OUT";
    else if (normDismissal === "NOT") dismissal = "NOT OUT";
  }

  const runsOut = isIntToken(runs) ? runs : (runs ? runs : "[UNREADABLE]");
  const ballsOut = isIntToken(balls) ? balls : (balls ? balls : "[UNREADABLE]");
  if (!isIntToken(runs)) unreadable.push("runs");
  if (!isIntToken(balls)) unreadable.push("balls");

  let warning: string | undefined;
  if (runsItems.length > 1 || ballsItems.length > 1) warning = `Row "${batsman}": multiple numeric tokens detected in stat columns; verify runs/balls.`;

  return {
    parsed: { batsman, dismissal, runs: runsOut, balls: ballsOut, unreadable },
    usedIndexes,
    warning,
  };
}

function collectDidNotBat(rows: RowCluster[], dnbStart: number, totals: TotalsFound): { names: string[]; rowIndexes: Set<number> } {
  const names: string[] = [];
  const rowIndexes = new Set<number>();
  if (dnbStart < 0) return { names, rowIndexes };
  for (let i = dnbStart; i < rows.length; i++) {
    if (totals.rowIndexes.has(i)) continue;
    const norm = rowNormText(rows[i]);
    if (!norm) continue;
    if (/\bDID NOT BAT\b|\bDNB\b/.test(norm)) { rowIndexes.add(i); continue; }
    if (/\b(EXTRAS?|OVERS?|TOTAL)\b/.test(norm)) { rowIndexes.add(i); continue; }
    // skip likely header noise
    if (isSectionNoise(rowText(rows[i]))) { rowIndexes.add(i); continue; }
    // split row into name-like chunks if multiple names appear on one line
    const parts = rows[i].items.map((it) => cleanText(it.text)).filter(Boolean);
    // If row contains obvious stat numbers, don't treat as DNB
    if (parts.some((p) => isIntToken(p)) && parts.filter((p) => isIntToken(p)).length >= 1 && /\b(C|B|LBW|RUN OUT|ST)\b/i.test(parts.join(" "))) {
      continue;
    }
    for (const part of parts) {
      const n = normalizeForMatch(part);
      if (!n) continue;
      if (/^(DID NOT BAT|DNB|EXTRAS|OVERS|TOTAL)$/.test(n)) continue;
      // keep name-like tokens
      if (/^[A-Z][A-Z .'-]{1,40}$/.test(n) && /[A-Z]/.test(n) && !isSectionNoise(part)) {
        names.push(part.trim());
      }
    }
    rowIndexes.add(i);
  }
  // de-dup while preserving order
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const n of names) {
    const k = normalizeForMatch(n);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    deduped.push(n);
  }
  return { names: deduped, rowIndexes };
}

export function reconstructBattingScorecard(
  items: OcrItemInput[],
  imageWidth: number,
  imageHeight: number,
  screenshotNumber?: number,
): ReconstructionResult {
  const warnings: string[] = [];
  const normalized = normalizeItems(items, imageWidth, imageHeight);
  if (normalized.length === 0) {
    return {
      type: "BATTING",
      team: "",
      rows: [],
      didNotBat: [],
      totals: { extras: "", overs: "", total: "" },
      plainText: "SCREENSHOT: ?\nSCORECARD TYPE: BATTING\nTEAM: [UNREADABLE]\n\nSECTION: BATTING SCORECARD\n\n(No OCR items)",
      warnings: ["No valid OCR items with text and polygon coordinates."],
      unassigned: [],
      debug: { rowCount: 0, medianItemHeightNorm: 0, rowGapNorm: 0, columns: null },
    };
  }

  const rows = groupRows(normalized);
  const heights = normalized.map((i) => i.height).filter((h) => h > 0);
  const medHeight = median(heights) || 0.02;
  const rowGaps: number[] = [];
  for (let i = 1; i < rows.length; i++) rowGaps.push(rows[i].y - rows[i - 1].y);
  const rowGapNorm = median(rowGaps) || medHeight * 1.4;

  const team = detectTeamName(rows);
  const totals = extractTotals(rows);
  const dnbRowIndex = findRowIndex(rows, (r) => /\b(DID NOT BAT|DNB)\b/.test(rowNormText(r)));
  const headerIdx = findRowIndex(rows, (r) => {
    const n = rowNormText(r);
    return n.includes("BATSMAN") && (n.includes("RUN") || n.includes("BALL") || n.includes("DISMISSAL"));
  });

  let cols = detectColumns(rows);
  if (!cols) cols = inferColumnsFromRows(rows);
  if (!cols) warnings.push("Could not confidently detect column anchors; used fallback row parsing.");

  const candidateStart = headerIdx >= 0 ? headerIdx + 1 : 0;
  const candidateEnd = dnbRowIndex >= 0 ? dnbRowIndex : rows.length;
  const battingRows: ReconstructedRow[] = [];
  const used = new Set<number>();

  for (let i = candidateStart; i < candidateEnd; i++) {
    if (totals.rowIndexes.has(i)) { rows[i].items.forEach((it) => used.add(it.index)); continue; }
    const row = rows[i];
    const norm = rowNormText(row);
    if (!norm) continue;
    if (isSectionNoise(rowText(row)) && !/\bNOT OUT\b/.test(norm)) { row.items.forEach((it) => used.add(it.index)); continue; }
    if (/\b(DID NOT BAT|EXTRAS?|OVERS?|TOTAL)\b/.test(norm)) { row.items.forEach((it) => used.add(it.index)); continue; }

    const { parsed, usedIndexes, warning } = parseBattingRow(row, cols);
    if (parsed) {
      battingRows.push(parsed);
      usedIndexes.forEach((id) => used.add(id));
      if (warning) warnings.push(warning);
    }
  }

  // Mark totals and DNB rows as used (for unassigned reporting) but keep DNB names extracted separately
  totals.rowIndexes.forEach((i) => rows[i].items.forEach((it) => used.add(it.index)));
  const dnb = collectDidNotBat(rows, dnbRowIndex, totals);
  dnb.rowIndexes.forEach((i) => rows[i].items.forEach((it) => used.add(it.index)));
  if (headerIdx >= 0) rows[headerIdx].items.forEach((it) => used.add(it.index));

  // Keep decorative/noise/unclassified items unassigned so they remain available for inspection.
  const unassigned = normalized.filter((it) => !used.has(it.index));
  if (battingRows.length === 0) warnings.push("No batting rows were confidently reconstructed.");
  const unreadableFields = battingRows.flatMap((r, idx) => r.unreadable.map((f) => `row ${idx + 1} ${r.batsman || "?"}: ${f}`));
  if (unreadableFields.length > 0) warnings.push(`Unreadable/missing batting fields: ${unreadableFields.join(", ")}.`);
  if (dnbRowIndex >= 0 && dnb.names.length === 0) warnings.push("DID NOT BAT section detected but no names were confidently extracted.");
  if (!totals.overs) warnings.push("Overs not found.");
  if (!totals.total) warnings.push("Total not found.");
  if (!totals.extras) warnings.push("Extras not found.");

  const lines: string[] = [];
  lines.push(`SCREENSHOT: ${typeof screenshotNumber === "number" ? screenshotNumber : "?"}`);
  lines.push("SCORECARD TYPE: BATTING");
  lines.push(`TEAM: ${team || "[UNREADABLE]"}`);
  lines.push("");
  lines.push("SECTION: BATTING SCORECARD");
  lines.push("");
  lines.push("COLUMNS: BATSMAN | DISMISSAL | RUNS | BALLS");
  lines.push("");
  if (battingRows.length === 0) {
    lines.push("(No batting rows reconstructed)");
    lines.push("");
  } else {
    battingRows.forEach((row, idx) => {
      lines.push(`ROW ${idx + 1}:`);
      lines.push(`BATSMAN: ${row.batsman || "[UNREADABLE]"}`);
      lines.push(`DISMISSAL: ${row.dismissal || "[UNREADABLE]"}`);
      lines.push(`RUNS: ${row.runs || "[UNREADABLE]"}`);
      lines.push(`BALLS: ${row.balls || "[UNREADABLE]"}`);
      lines.push("");
    });
  }
  lines.push("SECTION: DID NOT BAT");
  lines.push("");
  if (dnb.names.length > 0) {
    for (const name of dnb.names) lines.push(name);
  } else {
    lines.push("(none detected)");
  }
  lines.push("");
  lines.push("SECTION: MATCH TOTALS");
  lines.push("");
  lines.push(`EXTRAS: ${totals.extras || "[UNREADABLE]"}`);
  lines.push(`OVERS: ${totals.overs || "[UNREADABLE]"}`);
  lines.push(`TOTAL: ${totals.total || "[UNREADABLE]"}`);

  return {
    type: "BATTING",
    team,
    rows: battingRows,
    didNotBat: dnb.names,
    totals: { extras: totals.extras || "", overs: totals.overs || "", total: totals.total || "" },
    plainText: lines.join("\n"),
    warnings,
    unassigned,
    debug: {
      rowCount: rows.length,
      medianItemHeightNorm: medHeight,
      rowGapNorm,
      columns: cols,
    },
  };
}






