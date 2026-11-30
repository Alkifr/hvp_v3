import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { distFileRelative, resolveWebDist } from "./webDist.js";

test("resolveWebDist uses WEB_DIST when index.html exists", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hvp-web-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<html></html>");
  assert.equal(resolveWebDist("/tmp", dir), dir);
});

test("resolveWebDist returns null when nothing is built", () => {
  assert.equal(resolveWebDist("/tmp/does-not-exist-hvp", ""), null);
});

test("distFileRelative serves a file added after startup and rejects traversal", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hvp-web-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "assets", "index-new.js"), "export {}");
  assert.equal(distFileRelative(dir, "/assets/index-new.js"), "assets/index-new.js");
  assert.equal(distFileRelative(dir, "/assets/missing.js"), null);
  assert.equal(distFileRelative(dir, "/../secret.txt"), null);
  assert.equal(distFileRelative(dir, "/assets/%2e%2e/secret.txt"), null);
});
