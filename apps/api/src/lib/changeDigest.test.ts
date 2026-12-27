import assert from "node:assert/strict";
import test from "node:test";

import {
  auditMatchesDigestOrigins,
  classifyDigestOrigin,
  digestStatsFromRows,
  eventTouchedByActors,
  filterDigestRowsByEventIds,
  normalizeDigestActors,
  normalizeDigestEventIds,
  normalizeDigestOrigins,
  renderChangeDigest,
  uniqueDigestActors,
  type DigestRow
} from "./changeDigest.js";

function row(partial: Partial<DigestRow> & Pick<DigestRow, "eventId" | "kind">): DigestRow {
  return {
    operatorCode: "AFL",
    operatorLabel: "АФЛ",
    aircraftTypeName: "Боинг 737-800",
    aircraftTypeCode: "B738",
    aircraftName: "RA-73100",
    aircraftCode: "41234",
    title: "C-check",
    detail: "на 01-10.08.26",
    period: "01-10.08.26",
    previous: "",
    actors: ["planner@example.com"],
    changedAt: "2026-08-17T07:00:00.000Z",
    prolonged: false,
    origin: "manual",
    ...partial
  };
}

test("normalizeDigestActors lowercases and drops blanks", () => {
  assert.equal(normalizeDigestActors(undefined), undefined);
  assert.deepEqual(normalizeDigestActors([" Planner@Example.COM ", "", "planner@example.com"]), [
    "planner@example.com"
  ]);
});

test("eventTouchedByActors keeps event if any selected author edited it", () => {
  assert.equal(eventTouchedByActors(["a@x.ru", "b@x.ru"], undefined), true);
  assert.equal(eventTouchedByActors(["a@x.ru"], ["A@x.ru"]), true);
  assert.equal(eventTouchedByActors(["a@x.ru"], ["b@x.ru"]), false);
  assert.equal(eventTouchedByActors(["a@x.ru"], []), false);
});

test("filterDigestRowsByEventIds keeps catalog order of selected events", () => {
  const rows = [row({ eventId: "e1", kind: "added" }), row({ eventId: "e2", kind: "moved" }), row({ eventId: "e3", kind: "cancelled" })];
  assert.deepEqual(
    filterDigestRowsByEventIds(rows, ["e3", "e1"]).map((r) => r.eventId),
    ["e1", "e3"]
  );
  assert.equal(filterDigestRowsByEventIds(rows, []).length, 0);
  assert.equal(filterDigestRowsByEventIds(rows).length, 3);
});

test("digestStatsFromRows counts selected kinds", () => {
  const stats = digestStatsFromRows(
    [
      row({ eventId: "e1", kind: "added" }),
      row({ eventId: "e2", kind: "moved", prolonged: true, detail: "продлен до 12.08.26" }),
      row({ eventId: "e3", kind: "moved" }),
      row({ eventId: "e4", kind: "cancelled" })
    ],
    9
  );
  assert.deepEqual(stats, {
    operators: 1,
    prolonged: 1,
    cancelled: 1,
    added: 1,
    otherChanges: 1,
    audits: 9
  });
});

test("renderChangeDigest builds letter only from remaining rows", () => {
  const rendered = renderChangeDigest(
    [row({ eventId: "e1", kind: "added", aircraftName: "RA-73100", title: "C-check" })],
    ["kind", "aircraft", "title"]
  );
  assert.match(rendered.text, /RA-73100/);
  assert.match(rendered.html, /RA-73100/);
  assert.doesNotMatch(rendered.text, /RA-99999/);
});

test("uniqueDigestActors lists authors of catalog rows", () => {
  assert.deepEqual(
    uniqueDigestActors([
      row({ eventId: "e1", kind: "added", actors: ["b@x.ru", "a@x.ru"] }),
      row({ eventId: "e2", kind: "moved", actors: ["a@x.ru"] })
    ]),
    ["a@x.ru", "b@x.ru"]
  );
});

test("normalizeDigestEventIds keeps first occurrence", () => {
  assert.deepEqual(normalizeDigestEventIds([" e1 ", "e1", "e2"]), ["e1", "e2"]);
});

test("classifyDigestOrigin separates manual, import, mass, system and sandbox", () => {
  assert.equal(
    classifyDigestOrigin({ actor: "planner@example.com", reason: "перенос", changes: { startAt: { from: 1, to: 2 } } }),
    "manual"
  );
  assert.equal(
    classifyDigestOrigin({
      actor: "planner@example.com",
      reason: "Импорт из Excel",
      changes: { imported: { startAt: "2026-08-01" } }
    }),
    "import"
  );
  assert.equal(
    classifyDigestOrigin({
      actor: "planner@example.com",
      reason: "Массовое планирование",
      changes: { massPlan: { placed: true } }
    }),
    "mass"
  );
  assert.equal(classifyDigestOrigin({ actor: "system", reason: "Автостатус", changes: { status: { to: "IN_PROGRESS" } } }), "system");
  assert.equal(
    classifyDigestOrigin({
      actor: "planner@example.com",
      reason: "Перенос из песочницы",
      changes: { promotedFrom: { sourceEventId: "e1" } }
    }),
    "sandbox"
  );
});

test("auditMatchesDigestOrigins defaults to everything except system", () => {
  const system = { actor: "system", reason: "Автостатус", changes: { status: { from: "PLANNED", to: "DONE" } } };
  const imported = { actor: "planner@example.com", reason: "Импорт из Excel", changes: { imported: {} } };
  const manual = { actor: "planner@example.com", reason: "перенос", changes: { startAt: { from: 1, to: 2 } } };
  assert.equal(auditMatchesDigestOrigins(system), false);
  assert.equal(auditMatchesDigestOrigins(imported), true);
  assert.equal(auditMatchesDigestOrigins(manual), true);
  assert.equal(auditMatchesDigestOrigins(imported, ["manual"]), false);
  assert.equal(auditMatchesDigestOrigins(manual, ["manual"]), true);
  assert.deepEqual(normalizeDigestOrigins(["manual", "manual", "nope", "system"]), ["manual", "system"]);
});
