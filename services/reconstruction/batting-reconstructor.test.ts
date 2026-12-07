import test from "node:test";
import assert from "node:assert/strict";
import {
  getPolygonCenter,
  normalizePoint,
  normalizeItems,
  groupRows,
  reconstructBattingScorecard,
} from "./batting-reconstructor.ts";

function poly(x: number, y: number, w: number, h: number): [number, number][] {
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}

test("polygon center calculation", () => {
  const c = getPolygonCenter([[0, 0], [10, 0], [10, 10], [0, 10]]);
  assert.equal(c.x, 5);
  assert.equal(c.y, 5);
});

test("coordinate normalization", () => {
  const n = normalizePoint(50, 25, 200, 100);
  assert.equal(n.x, 0.25);
  assert.equal(n.y, 0.25);
});

test("horizontal row grouping groups same-line items", () => {
  const items = normalizeItems([
    { text: "P.SALT", poly: poly(50, 100, 80, 20) },
    { text: "54", poly: poly(700, 102, 30, 20) },
    { text: "J.BUTTLER", poly: poly(52, 150, 100, 20) },
    { text: "39", poly: poly(700, 151, 30, 20) },
  ], 1000, 1000);
  const rows = groupRows(items);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].items.map((i) => i.text), ["P.SALT", "54"]);
  assert.deepEqual(rows[1].items.map((i) => i.text), ["J.BUTTLER", "39"]);
});

test("column identification and batting row reconstruction (England example)", () => {
  const W = 1000, H = 1200;
  const items = [
    { text: "ENGLAND", poly: poly(60, 40, 120, 24) },
    { text: "BATSMAN", poly: poly(60, 100, 90, 20) },
    { text: "DISMISSAL", poly: poly(260, 100, 100, 20) },
    { text: "RUNS", poly: poly(760, 100, 50, 20) },
    { text: "BALLS", poly: poly(860, 100, 50, 20) },

    { text: "P.SALT", poly: poly(60, 160, 90, 20) },
    { text: "C A.MARKRAM", poly: poly(260, 160, 120, 20) },
    { text: "B D.PRETO....", poly: poly(390, 160, 130, 20) },
    { text: "54", poly: poly(770, 160, 30, 20) },
    { text: "21", poly: poly(870, 160, 30, 20) },

    { text: "J.BUTTLER", poly: poly(60, 210, 100, 20) },
    { text: "C K.RABADA B A.MARKRAM", poly: poly(260, 210, 260, 20) },
    { text: "39", poly: poly(770, 210, 30, 20) },
    { text: "25", poly: poly(870, 210, 30, 20) },

    { text: "J.ROOT", poly: poly(60, 260, 80, 20) },
    { text: "C M.JANSEN B A.MARKRAM", poly: poly(260, 260, 260, 20) },
    { text: "51", poly: poly(770, 260, 30, 20) },
    { text: "31", poly: poly(870, 260, 30, 20) },

    { text: "H.BROOK", poly: poly(60, 310, 90, 20) },
    { text: "NOT OUT", poly: poly(260, 310, 90, 20) },
    { text: "24", poly: poly(770, 310, 30, 20) },
    { text: "17", poly: poly(870, 310, 30, 20) },

    { text: "DID NOT BAT", poly: poly(60, 380, 120, 20) },
    { text: "M.ALI", poly: poly(60, 420, 60, 20) },
    { text: "S.CURRAN", poly: poly(140, 420, 90, 20) },
    { text: "C.WOAKES", poly: poly(250, 420, 90, 20) },
    { text: "J.ARCHER", poly: poly(360, 420, 90, 20) },
    { text: "M.WOOD", poly: poly(470, 420, 80, 20) },

    { text: "EXTRAS: 8", poly: poly(60, 500, 100, 20) },
    { text: "OVERS: 16.2", poly: poly(300, 500, 110, 20) },
    { text: "TOTAL: 186-4", poly: poly(560, 500, 130, 20) },
  ];

  const r = reconstructBattingScorecard(items, W, H);
  assert.equal(r.team, "ENGLAND");
  assert.equal(r.rows.length, 4);
  assert.equal(r.rows[0].batsman, "P.SALT");
  assert.equal(r.rows[0].dismissal, "C A.MARKRAM B D.PRETO....");
  assert.equal(r.rows[0].runs, "54");
  assert.equal(r.rows[0].balls, "21");
  assert.equal(r.rows[3].dismissal, "NOT OUT");
  assert.deepEqual(r.didNotBat, ["M.ALI", "S.CURRAN", "C.WOAKES", "J.ARCHER", "M.WOOD"]);
  assert.equal(r.totals.extras, "8");
  assert.equal(r.totals.overs, "16.2");
  assert.equal(r.totals.total, "186-4");
});

test("South Africa style fixture, preserves zeros and does not confuse numbers", () => {
  const W = 900, H = 1100;
  const items = [
    { text: "SOUTH AFRICA", poly: poly(40, 30, 170, 24) },
    { text: "BATSMAN", poly: poly(40, 90, 90, 20) },
    { text: "DISMISSAL", poly: poly(230, 90, 100, 20) },
    { text: "RUNS", poly: poly(650, 90, 50, 20) },
    { text: "BALLS", poly: poly(760, 90, 50, 20) },

    { text: "Q.DE KOCK", poly: poly(40, 140, 110, 20) },
    { text: "C J.BUTTLER B J.ARCHER", poly: poly(230, 140, 260, 20) },
    { text: "0", poly: poly(660, 140, 20, 20) },
    { text: "2", poly: poly(770, 140, 20, 20) },

    { text: "A.MARKRAM", poly: poly(40, 190, 110, 20) },
    { text: "NOT OUT", poly: poly(230, 190, 90, 20) },
    { text: "52", poly: poly(660, 190, 30, 20) },
    { text: "30", poly: poly(770, 190, 30, 20) },

    { text: "EXTRAS: 5", poly: poly(40, 320, 100, 20) },
    { text: "OVERS: 9.4", poly: poly(240, 320, 110, 20) },
    { text: "TOTAL: 120-1", poly: poly(450, 320, 130, 20) },
  ];
  const r = reconstructBattingScorecard(items, W, H);
  assert.equal(r.team, "SOUTH AFRICA");
  assert.equal(r.rows[0].runs, "0");
  assert.equal(r.rows[0].balls, "2");
  assert.equal(r.rows[1].dismissal, "NOT OUT");
  assert.equal(r.totals.overs, "9.4");
});

test("missing values become [UNREADABLE] and warnings emitted", () => {
  const W = 1000, H = 800;
  const items = [
    { text: "BATSMAN", poly: poly(60, 100, 90, 20) },
    { text: "DISMISSAL", poly: poly(260, 100, 100, 20) },
    { text: "RUNS", poly: poly(760, 100, 50, 20) },
    { text: "BALLS", poly: poly(860, 100, 50, 20) },
    { text: "P.SALT", poly: poly(60, 160, 90, 20) },
    { text: "C A.MARKRAM B D.PRETO....", poly: poly(260, 160, 220, 20) },
    { text: "54", poly: poly(770, 160, 30, 20) },
    // balls missing
    { text: "EXTRAS: 8", poly: poly(60, 300, 100, 20) },
    { text: "OVERS: 16.2", poly: poly(260, 300, 100, 20) },
    { text: "TOTAL: 186-4", poly: poly(460, 300, 120, 20) },
  ];
  const r = reconstructBattingScorecard(items, W, H);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].runs, "54");
  assert.equal(r.rows[0].balls, "[UNREADABLE]");
  assert.ok(r.warnings.length >= 1);
});

test("different image resolution (scaled coordinates) still reconstructs", () => {
  const base = [
    { text: "BATSMAN", poly: poly(60, 100, 90, 20) },
    { text: "DISMISSAL", poly: poly(260, 100, 100, 20) },
    { text: "RUNS", poly: poly(760, 100, 50, 20) },
    { text: "BALLS", poly: poly(860, 100, 50, 20) },
    { text: "J.ROOT", poly: poly(60, 160, 80, 20) },
    { text: "NOT OUT", poly: poly(260, 160, 90, 20) },
    { text: "51", poly: poly(770, 160, 30, 20) },
    { text: "31", poly: poly(870, 160, 30, 20) },
    { text: "EXTRAS: 2", poly: poly(60, 260, 100, 20) },
    { text: "OVERS: 10.0", poly: poly(260, 260, 110, 20) },
    { text: "TOTAL: 90-1", poly: poly(460, 260, 120, 20) },
  ];
  const scale = 1.7;
  const scaled = base.map((it) => ({ ...it, poly: it.poly.map(([x, y]) => [x * scale, y * scale] as [number, number]) }));
  const r = reconstructBattingScorecard(scaled, 1000 * scale, 800 * scale);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].batsman, "J.ROOT");
  assert.equal(r.rows[0].balls, "31");
  assert.equal(r.totals.overs, "10.0");
});
