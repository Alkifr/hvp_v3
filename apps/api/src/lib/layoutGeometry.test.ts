import assert from "node:assert/strict";
import test from "node:test";

import { layoutGeometryWarnings } from "./layoutGeometry.js";

test("separated stands inside the contour stay quiet", () => {
  assert.deepEqual(
    layoutGeometryWarnings({
      widthMeters: 40,
      heightMeters: 20,
      stands: [
        { code: "A", x: 1, y: 1, w: 8, h: 6, isActive: true },
        { code: "B", x: 20, y: 1, w: 8, h: 6, isActive: true }
      ]
    }),
    []
  );
});

test("touching edges are not an overlap", () => {
  assert.deepEqual(
    layoutGeometryWarnings({
      widthMeters: 40,
      heightMeters: 20,
      stands: [
        { code: "A", x: 0, y: 0, w: 10, h: 10 },
        { code: "B", x: 10, y: 0, w: 10, h: 10 }
      ]
    }),
    []
  );
});

test("partial overlap and a stand outside the contour are warnings", () => {
  const warnings = layoutGeometryWarnings({
    widthMeters: 20,
    heightMeters: 10,
    stands: [
      { code: "A", x: 0, y: 0, w: 10, h: 8 },
      { code: "B", x: 6, y: 2, w: 8, h: 6 },
      { code: "C", x: 18, y: 0, w: 6, h: 4 }
    ]
  });
  assert.ok(warnings.some((line) => line.includes("A") && line.includes("B")));
  assert.ok(warnings.some((line) => line.includes("C") && line.includes("контур")));
});

test("inactive stands are ignored", () => {
  assert.deepEqual(
    layoutGeometryWarnings({
      widthMeters: 10,
      heightMeters: 10,
      stands: [
        { code: "A", x: 0, y: 0, w: 8, h: 8, isActive: true },
        { code: "B", x: 2, y: 2, w: 8, h: 8, isActive: false }
      ]
    }),
    []
  );
});
