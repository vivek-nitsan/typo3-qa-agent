import test from "node:test";
import assert from "node:assert/strict";
import { checkGridMigration, compareSnapshots, gridDiffs, type BackendSnapshot } from "../runner/compare/backend.js";

function snap(over: Partial<BackendSnapshot> = {}): BackendSnapshot {
  return {
    ok: true,
    typo3Version: "12.4.0",
    extensions: { core: "12.4.0", gridelements: "11.0.0" },
    sites: { main: { rootPageId: 1, base: "/", languages: [{ id: 0, title: "EN", locale: "en_US" }], routes: [] } },
    ctypes: { text: "Text", gridelements_pi1: "Grid" },
    plugins: {},
    tables: { pages: 3, tt_content: 10 },
    pages: { total: 3, hidden: 0, doktypes: {} },
    groups: { Editors: { tables_modify: ["pages", "tt_content"], tables_select: ["pages"] } },
    pageTsconfig: {},
    userTsconfig: {},
    typoscript: {},
    grid: { installed: true, grids: 2, children: [{ uid: 10, pid: 1, parent: 5, col: 0 }, { uid: 11, pid: 1, parent: 5, col: 1 }], pages: [1] },
    container: { installed: false, containers: 0, children: [], pages: [], parents: [] },
    ...over,
  };
}

test("backend comparison reports extension, table and group differences", () => {
  const oldS = snap();
  const newS = snap({
    typo3Version: "14.3.0",
    extensions: { core: "14.3.0", container: "3.1.0" },
    tables: { pages: 3, tt_content: 8 },
    groups: { Editors: { tables_modify: ["pages"], tables_select: ["pages"] } },
  });
  const d = compareSnapshots(oldS, newS);
  assert.ok(d.some((x) => x.message.includes("gridelements") && x.message.includes("only on old")));
  assert.ok(d.some((x) => x.message.includes("container") && x.message.includes("only on new")));
  assert.ok(d.some((x) => x.message === "tt_content: 10 -> 8 record(s)"));
  assert.ok(d.some((x) => x.severity === "high" && x.message.includes("lost tt_content")));
});

test("grid-to-container check finds missing children and orphans", () => {
  const oldS = snap();
  const good = checkGridMigration(oldS, { container: { installed: true, containers: 2, parents: [5], children: [{ uid: 10, pid: 1, parent: 5, col: 101 }, { uid: 11, pid: 1, parent: 5, col: 102 }], pages: [1] } });
  assert.equal(good.applicable, true);
  assert.deepEqual(good.missingChildren, []);
  assert.deepEqual(good.orphans, []);
  assert.ok(gridDiffs(good).every((x) => x.severity === "info"));

  const bad = checkGridMigration(oldS, { container: { installed: true, containers: 1, parents: [5], children: [{ uid: 10, pid: 1, parent: 5, col: 101 }, { uid: 12, pid: 1, parent: 99, col: 101 }], pages: [1] } });
  assert.deepEqual(bad.missingChildren, [11]);
  assert.equal(bad.orphans?.length, 1);
  const diffs = gridDiffs(bad);
  assert.ok(diffs.some((x) => x.severity === "high" && x.message.includes("containers on new: 1")));
  assert.ok(diffs.some((x) => x.severity === "high" && x.message.includes("orphan")));

  const none = checkGridMigration({ grid: { installed: false, children: [], pages: [] } }, { container: { installed: true, children: [], pages: [] } });
  assert.equal(none.applicable, false);
});
