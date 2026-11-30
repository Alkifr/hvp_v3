import fs from "node:fs";
import path from "node:path";

/**
 * Файл из dist по URL. Нужен, когда сборка сменила хэш уже после старта API:
 * маршрут статики его не знает и иначе отдаёт index.html с типом text/html.
 */
export function distFileRelative(root: string, urlPath: string): string | null {
  let decoded = urlPath;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const pathname = (decoded.split("?")[0] ?? "").split("#")[0] ?? "";
  if (!pathname.startsWith("/") || pathname.includes("\0") || pathname.includes("\\")) return null;
  const relative = pathname.replace(/^\/+/, "");
  const parts = relative.split("/");
  if (!relative || parts.some((part) => part === "" || part === "." || part === "..")) return null;
  const rootResolved = path.resolve(root);
  const full = path.resolve(rootResolved, ...parts);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) return null;
  try {
    if (!fs.statSync(full).isFile()) return null;
  } catch {
    return null;
  }
  return parts.join("/");
}

export function resolveWebDist(cwd = process.cwd(), envDist = process.env.WEB_DIST): string | null {
  const fromEnv = String(envDist ?? "").trim();
  const candidates = [
    fromEnv,
    path.resolve(cwd, "../web/dist"),
    path.resolve(cwd, "apps/web/dist"),
    path.resolve(cwd, "../../apps/web/dist")
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) return dir;
  }
  return null;
}
