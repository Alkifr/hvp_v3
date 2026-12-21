/** Следующий свободный код ангара вида H1, H2, … */
export function nextHangarCode(codes: Iterable<string>): string {
  const used = new Set<string>();
  for (const code of codes) {
    const normalized = code.trim().toUpperCase();
    if (normalized) used.add(normalized);
  }
  for (let n = 1; n < 10000; n += 1) {
    const code = `H${n}`;
    if (!used.has(code)) return code;
  }
  return `H${Date.now().toString(36).toUpperCase()}`.slice(0, 32);
}
