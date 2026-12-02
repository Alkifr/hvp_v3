import { parseHashPage } from "./eventDeepLink";

export const APP_PAGES = [
  "gantt",
  "hangar",
  "import",
  "mass",
  "itp",
  "tows",
  "personnel",
  "ref",
  "profile",
  "admin",
  "sandboxes",
  "analytics",
  "mail",
  "help"
] as const;

export type AppPage = (typeof APP_PAGES)[number];

const KNOWN_PATHS = new Set(["/", "/index.html"]);

export function isAppPage(value: string): value is AppPage {
  return (APP_PAGES as readonly string[]).includes(value);
}

export function isLostLocation(pathname: string, hash: string): boolean {
  if (!KNOWN_PATHS.has(pathname)) return true;
  const page = parseHashPage(hash).page;
  if (!page) return false;
  return !isAppPage(page);
}
