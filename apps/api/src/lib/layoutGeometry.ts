export type LayoutRect = {
  id?: string;
  code?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotate?: number | null;
  isActive?: boolean | null;
};

const EPS = 1e-6;

function corners(rect: LayoutRect): Array<[number, number]> {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const rad = ((rect.rotate ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const local: Array<[number, number]> = [
    [-rect.w / 2, -rect.h / 2],
    [rect.w / 2, -rect.h / 2],
    [rect.w / 2, rect.h / 2],
    [-rect.w / 2, rect.h / 2]
  ];
  return local.map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]);
}

function overlaps(a: Array<[number, number]>, b: Array<[number, number]>): boolean {
  const axes: Array<[number, number]> = [];
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      axes.push([-(q[1] - p[1]), q[0] - p[0]]);
    }
  }
  for (const [ax, ay] of axes) {
    let aMin = Infinity;
    let aMax = -Infinity;
    let bMin = Infinity;
    let bMax = -Infinity;
    for (const [x, y] of a) {
      const p = x * ax + y * ay;
      aMin = Math.min(aMin, p);
      aMax = Math.max(aMax, p);
    }
    for (const [x, y] of b) {
      const p = x * ax + y * ay;
      bMin = Math.min(bMin, p);
      bMax = Math.max(bMax, p);
    }
    if (aMax <= bMin + EPS || bMax <= aMin + EPS) return false;
  }
  return true;
}

function outside(points: Array<[number, number]>, width: number, height: number): boolean {
  return points.some(([x, y]) => x < -EPS || y < -EPS || x > width + EPS || y > height + EPS);
}

/** Предупреждения чертежа. Координаты не меняет. Неактивные места не учитывает. */
export function layoutGeometryWarnings(params: {
  widthMeters?: number | null;
  heightMeters?: number | null;
  stands: LayoutRect[];
}): string[] {
  const active = params.stands.filter((stand) => stand.isActive !== false && stand.w > 0 && stand.h > 0);
  const warnings: string[] = [];
  const width = params.widthMeters ?? null;
  const height = params.heightMeters ?? null;
  const shapes = active.map((stand) => ({ stand, points: corners(stand) }));

  if (width != null && height != null) {
    for (const shape of shapes) {
      if (!outside(shape.points, width, height)) continue;
      warnings.push(`Место ${shape.stand.code ?? shape.stand.id ?? ""} выходит за контур схемы`);
    }
  }

  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      if (!overlaps(shapes[i]!.points, shapes[j]!.points)) continue;
      const left = shapes[i]!.stand.code ?? shapes[i]!.stand.id ?? "";
      const right = shapes[j]!.stand.code ?? shapes[j]!.stand.id ?? "";
      warnings.push(`Места ${left} и ${right} пересекаются на схеме`);
    }
  }
  return warnings;
}
