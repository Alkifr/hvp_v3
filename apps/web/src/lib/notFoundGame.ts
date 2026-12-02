export const LOST_FIELD = { width: 720, height: 400 };

const BALL_SPEED = 430;
const BALL_R = 4.5;
const PADDLE_W = 76;
const PADDLE_GROW = 8;
const PADDLE_MAX = 156;
const DROP_SPEED = 126;
const MAX_BALLS = 12;
const BONUS_KINDS = ["aog", "plane", "hangar"] as const;
export const LOST_DOOR = 52;

export type LostBonusKind = (typeof BONUS_KINDS)[number];

export type LostBall = { x: number; y: number; vx: number; vy: number; r: number };

export type LostDrop = {
  kind: LostBonusKind;
  x: number;
  y: number;
  age: number;
  r: number;
};

const FOUR = [
  ".........#..",
  "........##..",
  ".......#.#..",
  "......#..#..",
  ".....#...#..",
  "....#....#..",
  "...#.....#..",
  "..#......#..",
  ".#.......#..",
  "#........#..",
  "############",
  ".........#..",
  ".........#..",
  ".........#..",
  ".........#.."
];
const ZERO = [
  "..########..",
  ".#........#.",
  "#..........#",
  "#..........#",
  "#..........#",
  "#..........#",
  "#....##....#",
  "#....##....#",
  "#....##....#",
  "#..........#",
  "#..........#",
  "#..........#",
  "#..........#",
  ".#........#.",
  "..########.."
];
const GLYPHS = [FOUR, ZERO, FOUR];
const GLYPH_SAMPLES = [
  { col: 9, row: 12 },
  { col: 5, row: 7 },
  { col: 9, row: 12 }
];
const GLYPH_GAP = 2;
const BONUS_CHANCE = 1 / 12;

export type LostMote = {
  x: number;
  y: number;
  r: number;
  alive: boolean;
  bonus: LostBonusKind | null;
};

export type LostBay = { x: number; y: number; w: number; h: number };

export type LostGame = {
  width: number;
  height: number;
  ball: LostBall;
  balls: LostBall[];
  paddle: { x: number; y: number; w: number; h: number };
  bay: LostBay;
  motes: LostMote[];
  drops: LostDrop[];
  lastBonus: LostBonusKind | null;
  voids: { x: number; y: number }[];
  waiting: boolean;
  cleared: number;
  total: number;
  score: number;
  won: boolean;
};

export type LostGameInput = {
  pointerX: number | null;
  left: boolean;
  right: boolean;
  launch: boolean;
  reducedMotion: boolean;
};

export type LostGameEvent =
  | { type: "bounce" }
  | { type: "clear"; x: number; y: number }
  | { type: "bonus"; kind: LostBonusKind; x: number; y: number; added: number }
  | { type: "miss" }
  | { type: "win" };

export function lostGameInput(partial: Partial<LostGameInput> = {}): LostGameInput {
  return {
    pointerX: null,
    left: false,
    right: false,
    launch: false,
    reducedMotion: false,
    ...partial
  };
}

function stick(game: LostGame) {
  const ball = game.ball;
  ball.x = game.paddle.x;
  ball.y = game.paddle.y - ball.r - 3;
  ball.vx = 0;
  ball.vy = 0;
}

function buildMask(): boolean[][] {
  const widths = GLYPHS.map((glyph) => glyph[0]?.length ?? 0);
  const rows = Math.max(...GLYPHS.map((glyph) => glyph.length));
  const cols = widths.reduce((sum, width) => sum + width, 0) + GLYPH_GAP * (GLYPHS.length - 1);
  const matrix = Array.from({ length: rows }, () => Array(cols).fill(false));
  let origin = 0;
  GLYPHS.forEach((glyph, index) => {
    glyph.forEach((line, row) => {
      for (let col = 0; col < line.length; col++) {
        if (line[col] === "#") matrix[row][origin + col] = true;
      }
    });
    origin += (widths[index] ?? 0) + GLYPH_GAP;
  });
  return matrix;
}

export function createLostGame(width = LOST_FIELD.width, height = LOST_FIELD.height): LostGame {
  const bay: LostBay = {
    x: 18 + LOST_DOOR,
    y: 58,
    w: width - (18 + LOST_DOOR) * 2,
    h: 206
  };
  const mask = buildMask();
  const maskRows = mask.length;
  const maskCols = mask[0]?.length ?? 0;
  const pitch = 9;
  const moteR = 3.1;
  const inset = 6;
  const cols = Math.floor((bay.w - inset * 2) / pitch);
  const rows = Math.floor((bay.h - inset * 2) / pitch);
  const originX = bay.x + (bay.w - cols * pitch) / 2 + pitch / 2;
  const originY = bay.y + (bay.h - rows * pitch) / 2 + pitch / 2;
  const ox = Math.floor((cols - maskCols) / 2);
  const oy = Math.floor((rows - maskRows) / 2);
  const motes: LostMote[] = [];
  const voids: { x: number; y: number }[] = [];
  let glyphCursor = 0;
  const glyphOrigins = GLYPHS.map((glyph) => {
    const origin = glyphCursor;
    glyphCursor += (glyph[0]?.length ?? 0) + GLYPH_GAP;
    return origin;
  });

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = originX + col * pitch;
      const y = originY + row * pitch;
      const localCol = col - ox;
      const localRow = row - oy;
      const hole = localCol >= 0 && localRow >= 0 && localCol < maskCols && localRow < maskRows && Boolean(mask[localRow]?.[localCol]);
      if (hole) {
        const digit = GLYPH_SAMPLES.findIndex((sample, index) => {
          const origin = glyphOrigins[index] ?? 0;
          return localCol === origin + sample.col && localRow === sample.row;
        });
        if (digit >= 0 && !voids[digit]) voids[digit] = { x, y };
        continue;
      }
      motes.push({ x, y, r: moteR, alive: true, bonus: null });
    }
  }
  const ball: LostBall = { x: width / 2, y: 0, vx: 0, vy: 0, r: BALL_R };
  const game: LostGame = {
    width,
    height,
    ball,
    balls: [ball],
    paddle: { x: width / 2, y: height - 36, w: PADDLE_W, h: 12 },
    bay,
    motes,
    drops: [],
    lastBonus: null,
    voids: voids.filter(Boolean),
    waiting: true,
    cleared: 0,
    total: motes.length,
    score: 0,
    won: false
  };
  stick(game);
  return game;
}

export function resetLostGame(game: LostGame) {
  for (const mote of game.motes) mote.alive = true;
  game.cleared = 0;
  game.score = 0;
  game.won = false;
  game.waiting = true;
  game.drops = [];
  game.lastBonus = null;
  game.ball.vx = 0;
  game.ball.vy = 0;
  game.ball.r = BALL_R;
  game.balls = [game.ball];
  game.paddle.w = PADDLE_W;
  stick(game);
}

function pickKind(last: LostBonusKind | null): LostBonusKind {
  const pool = BONUS_KINDS.filter((kind) => kind !== last);
  return pool[Math.floor(Math.random() * pool.length)] ?? "aog";
}

function nextKind(kind: LostBonusKind): LostBonusKind {
  const index = BONUS_KINDS.indexOf(kind);
  return BONUS_KINDS[(index + 1) % BONUS_KINDS.length] ?? "aog";
}

function releaseBonus(game: LostGame, mote: LostMote) {
  const rolled = mote.bonus ?? (Math.random() < BONUS_CHANCE ? pickKind(game.lastBonus) : null);
  if (!rolled) return;
  const limit = Math.max(1, Math.floor(game.balls.length / 2));
  if (game.drops.length >= limit) return;
  let kind = rolled;
  if (kind === game.lastBonus) kind = nextKind(kind);
  game.lastBonus = kind;
  game.drops.push({ kind, x: mote.x, y: mote.y, age: 0, r: kind === "aog" ? 16 : 15 });
}

function addBalls(game: LostGame, count: number, x: number, y: number) {
  const adding = Math.max(0, Math.min(count, MAX_BALLS - game.balls.length));
  for (let i = 0; i < adding; i++) {
    const angle = count === 1 ? 0.42 : adding === 1 ? 0 : -0.7 + (1.4 * i) / (adding - 1);
    game.balls.push({
      x: x + Math.sin(angle) * 12,
      y,
      vx: Math.sin(angle) * BALL_SPEED,
      vy: -Math.abs(Math.cos(angle) * BALL_SPEED),
      r: BALL_R
    });
  }
  return adding;
}

function widenPaddle(game: LostGame) {
  const paddle = game.paddle;
  const next = Math.min(PADDLE_MAX, paddle.w + PADDLE_GROW);
  const grown = next - paddle.w;
  paddle.w = next;
  const min = game.bay.x + paddle.w / 2 + 8;
  const max = game.bay.x + game.bay.w - paddle.w / 2 - 8;
  paddle.x = Math.max(min, Math.min(max, paddle.x));
  return grown;
}

function applyBonus(game: LostGame, drop: LostDrop) {
  if (drop.kind === "hangar") return widenPaddle(game);
  const y = Math.min(game.ball.y, game.paddle.y - 56);
  return addBalls(game, drop.kind === "aog" ? 3 : 1, game.ball.x, y);
}

function movePaddle(game: LostGame, dt: number, input: LostGameInput) {
  const paddle = game.paddle;
  const min = game.bay.x + paddle.w / 2 + 8;
  const max = game.bay.x + game.bay.w - paddle.w / 2 - 8;
  if (input.left || input.right) {
    const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    paddle.x += dir * 640 * dt;
  } else if (input.pointerX != null) {
    paddle.x = input.pointerX;
  }
  paddle.x = Math.max(min, Math.min(max, paddle.x));
}

function bounceWalls(game: LostGame, ball: LostBall) {
  const left = game.bay.x + ball.r;
  const right = game.bay.x + game.bay.w - ball.r;
  const top = game.bay.y + ball.r;
  if (ball.x < left) {
    ball.x = left;
    ball.vx = Math.abs(ball.vx);
  } else if (ball.x > right) {
    ball.x = right;
    ball.vx = -Math.abs(ball.vx);
  }
  if (ball.y < top) {
    ball.y = top;
    ball.vy = Math.abs(ball.vy);
  }
}

function bouncePaddle(game: LostGame, ball: LostBall, events: LostGameEvent[]) {
  const paddle = game.paddle;
  const left = paddle.x - paddle.w / 2;
  const right = paddle.x + paddle.w / 2;
  if (
    ball.vy > 0 &&
    ball.y + ball.r >= paddle.y &&
    ball.y < paddle.y + paddle.h &&
    ball.x >= left - ball.r &&
    ball.x <= right + ball.r
  ) {
    const hit = Math.max(-1, Math.min(1, (ball.x - paddle.x) / (paddle.w / 2)));
    const angle = hit * 1.05;
    ball.vx = Math.sin(angle) * BALL_SPEED;
    ball.vy = -Math.cos(angle) * BALL_SPEED;
    ball.y = paddle.y - ball.r - 0.5;
    events.push({ type: "bounce" });
  }
}

function clearMote(game: LostGame, ball: LostBall, events: LostGameEvent[], pending: LostMote[]): boolean {
  let best: { mote: LostMote; d: number } | null = null;
  for (const mote of game.motes) {
    if (!mote.alive) continue;
    const dx = ball.x - mote.x;
    const dy = ball.y - mote.y;
    const reach = ball.r + mote.r;
    const d = dx * dx + dy * dy;
    if (d > reach * reach) continue;
    if (!best || d < best.d) best = { mote, d };
  }
  if (!best) return false;
  const mote = best.mote;
  const dx = ball.x - mote.x;
  const dy = ball.y - mote.y;
  const dist = Math.hypot(dx, dy) || 0.001;
  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = ball.r + mote.r - dist;
  ball.x += nx * overlap;
  ball.y += ny * overlap;
  const into = ball.vx * nx + ball.vy * ny;
  if (into < 0) {
    ball.vx -= 2 * into * nx;
    ball.vy -= 2 * into * ny;
  }
  if (Math.abs(ball.vx) < 70) ball.vx = 70 * Math.sign(ball.vx || 1);
  const speed = Math.hypot(ball.vx, ball.vy) || 1;
  ball.vx = (ball.vx / speed) * BALL_SPEED;
  ball.vy = (ball.vy / speed) * BALL_SPEED;
  mote.alive = false;
  game.cleared += 1;
  game.score += 1;
  pending.push(mote);
  events.push({ type: "clear", x: mote.x, y: mote.y });
  if (!game.won && game.cleared >= game.total) {
    game.won = true;
    events.push({ type: "win" });
  }
  return true;
}

function catchDrops(game: LostGame, dt: number, events: LostGameEvent[]) {
  const paddle = game.paddle;
  const left = paddle.x - paddle.w / 2;
  const right = paddle.x + paddle.w / 2;
  const kept: LostDrop[] = [];
  for (const drop of game.drops) {
    drop.age += dt;
    drop.y += DROP_SPEED * dt;
    const caught =
      drop.y + drop.r >= paddle.y &&
      drop.y <= paddle.y + paddle.h &&
      drop.x >= left - drop.r &&
      drop.x <= right + drop.r;
    if (caught) {
      const added = applyBonus(game, drop);
      game.score += 2;
      events.push({ type: "bonus", kind: drop.kind, x: drop.x, y: paddle.y, added });
      continue;
    }
    if (drop.y - drop.r <= game.height) kept.push(drop);
  }
  game.drops = kept;
}

export function stepLostGame(game: LostGame, dt: number, input: LostGameInput): LostGameEvent[] {
  const events: LostGameEvent[] = [];
  const stepDt = Math.min(0.032, Math.max(0, dt));
  movePaddle(game, stepDt, input);

  if (game.waiting && input.launch) {
    game.waiting = false;
    const vx = 80;
    game.ball.vx = vx;
    game.ball.vy = -Math.sqrt(BALL_SPEED * BALL_SPEED - vx * vx);
  } else if (game.waiting) {
    stick(game);
  }

  const pending: LostMote[] = [];
  for (const ball of game.balls) {
    if (game.waiting && ball === game.ball) continue;
    const travel = Math.hypot(ball.vx, ball.vy) * stepDt;
    const steps = Math.max(1, Math.ceil(travel / 4));
    const sub = stepDt / steps;
    for (let i = 0; i < steps; i++) {
      ball.x += ball.vx * sub;
      ball.y += ball.vy * sub;
      bounceWalls(game, ball);
      bouncePaddle(game, ball, events);
      if (clearMote(game, ball, events, pending)) break;
    }
  }

  game.drops = game.drops.filter((drop) => drop.y - drop.r <= game.height);
  for (const mote of pending) releaseBonus(game, mote);
  catchDrops(game, stepDt, events);

  const flying = game.balls.filter((ball) => ball.y - ball.r <= game.height);
  if (flying.length === 0) {
    const ball: LostBall = { x: game.width / 2, y: 0, vx: 0, vy: 0, r: BALL_R };
    game.ball = ball;
    game.balls = [ball];
    game.waiting = true;
    stick(game);
    game.score -= 3;
    events.push({ type: "miss" });
  } else if (flying.length !== game.balls.length) {
    game.balls = flying;
    game.ball = flying[0] ?? game.ball;
  }
  return events;
}
