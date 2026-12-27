import assert from "node:assert/strict";
import test from "node:test";

import { digestRowMatchesQuery, renderDigestLetter } from "./mailDigestRender.ts";

const row = {
  kind: "added" as const,
  operatorCode: "AFL",
  operatorLabel: "АФЛ",
  aircraftTypeName: "Боинг 737-800",
  aircraftTypeCode: "B738",
  aircraftName: "RA-73100",
  aircraftCode: "41234",
  title: "C-check",
  detail: "на 01-10.08.26",
  period: "01-10.08.26",
  previous: ""
};

test("renderDigestLetter includes selected aircraft and skips empty list", () => {
  const rendered = renderDigestLetter([row], ["kind", "aircraft", "title"]);
  assert.match(rendered.text, /RA-73100/);
  assert.match(rendered.html, /RA-73100/);
  assert.deepEqual(renderDigestLetter([], ["aircraft"]), { text: "", html: "" });
});

test("digestRowMatchesQuery finds tail and work title", () => {
  const item = { ...row, actors: ["planner@example.com"] };
  assert.equal(digestRowMatchesQuery(item, "73100"), true);
  assert.equal(digestRowMatchesQuery(item, "c-check"), true);
  assert.equal(digestRowMatchesQuery(item, "RA-99999"), false);
});
