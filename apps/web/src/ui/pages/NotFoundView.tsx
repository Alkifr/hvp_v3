import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

import {
  LOST_DOOR,
  LOST_FIELD,
  createLostGame,
  resetLostGame,
  stepLostGame,
  type LostBall,
  type LostBonusKind,
  type LostDrop,
  type LostGame,
  type LostGameEvent,
  type LostGameInput
} from "../../lib/notFoundGame";

type Bit = { x: number; y: number; vx: number; vy: number; life: number; size: number; color: string };

function traceRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawDoor(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  traceRoundRect(ctx, x, y, w, h, 4);
  ctx.fillStyle = "#cbd5e1";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(15, 23, 42, 0.28)";
  ctx.stroke();

  const panels = 5;
  const gap = 6;
  const panelH = (h - gap * (panels + 1)) / panels;
  for (let i = 0; i < panels; i++) {
    const py = y + gap + i * (panelH + gap);
    traceRoundRect(ctx, x + 5, py, w - 12, panelH, 3);
    ctx.fillStyle = i % 2 === 0 ? "#f8fafc" : "#94a3b8";
    ctx.fill();
    ctx.strokeStyle = "rgba(15, 23, 42, 0.14)";
    ctx.stroke();
  }

  ctx.fillStyle = "#334155";
  ctx.fillRect(x + w - 6, y + 4, 5, h - 8);
}

function drawHangar(ctx: CanvasRenderingContext2D, game: LostGame) {
  const { x, y, w } = game.bay;
  const doorW = LOST_DOOR;
  const doorH = game.paddle.y - y;
  drawDoor(ctx, x - doorW, y, doorW, doorH);
  ctx.save();
  ctx.translate(x + w + doorW, y);
  ctx.scale(-1, 1);
  drawDoor(ctx, 0, 0, doorW, doorH);
  ctx.restore();

  const peak = y - 48;
  const roof = ctx.createLinearGradient(0, peak, 0, y + 6);
  roof.addColorStop(0, "#1e3a8a");
  roof.addColorStop(1, "#2563eb");
  ctx.beginPath();
  ctx.moveTo(x - doorW + 6, y + 4);
  ctx.quadraticCurveTo(x + w / 2, peak, x + w + doorW - 6, y + 4);
  ctx.lineTo(x + w + doorW - 6, y + 16);
  ctx.quadraticCurveTo(x + w / 2, peak + 22, x - doorW + 6, y + 16);
  ctx.closePath();
  ctx.fillStyle = roof;
  ctx.fill();
  ctx.beginPath();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
  ctx.lineWidth = 1.5;
  ctx.moveTo(x + 10, y - 2);
  ctx.quadraticCurveTo(x + w / 2, peak + 18, x + w - 10, y - 2);
  ctx.stroke();
  ctx.fillStyle = "#fbbf24";
  ctx.beginPath();
  ctx.arc(x + w / 2, peak + 28, 3.2, 0, Math.PI * 2);
  ctx.fill();
}

function drawMotes(ctx: CanvasRenderingContext2D, game: LostGame) {
  ctx.beginPath();
  for (const mote of game.motes) {
    if (!mote.alive) continue;
    ctx.moveTo(mote.x + mote.r, mote.y);
    ctx.arc(mote.x, mote.y, mote.r, 0, Math.PI * 2);
  }
  ctx.fillStyle = "#2563eb";
  ctx.fill();

  ctx.beginPath();
  for (const mote of game.motes) {
    if (!mote.alive) continue;
    const hx = mote.x - mote.r * 0.32;
    const hy = mote.y - mote.r * 0.34;
    ctx.moveTo(hx + mote.r * 0.34, hy);
    ctx.arc(hx, hy, mote.r * 0.34, 0, Math.PI * 2);
  }
  ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
  ctx.fill();
}

function drawBonus(ctx: CanvasRenderingContext2D, drop: LostDrop, reduced: boolean) {
  const wave = Math.sin(drop.age * 5);
  const pulse = reduced ? 1 : 1 + wave * 0.04;
  const glow = reduced ? 0.22 : 0.18 + (wave * 0.5 + 0.5) * 0.08;
  ctx.save();
  ctx.translate(drop.x, drop.y);
  ctx.scale(pulse, pulse);
  if (drop.kind === "aog") drawAog(ctx, glow);
  else if (drop.kind === "plane") drawPlaneBadge(ctx, glow);
  else drawHangarBadge(ctx, glow);
  ctx.restore();
}

function drawAog(ctx: CanvasRenderingContext2D, glow: number) {
  ctx.beginPath();
  ctx.ellipse(0, 0, 25, 14, 0, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(220, 38, 38, ${glow})`;
  ctx.fill();
  traceRoundRect(ctx, -22, -11, 44, 22, 11);
  ctx.fillStyle = "#dc2626";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 12px Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("AOG", 0, 0.5);
}

function drawBadgeDisc(ctx: CanvasRenderingContext2D, glow: number, rgb: string) {
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${rgb}, ${glow})`;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, 14, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = `rgba(${rgb}, 0.9)`;
  ctx.stroke();
}

function drawPlaneBadge(ctx: CanvasRenderingContext2D, glow: number) {
  drawBadgeDisc(ctx, glow, "37, 99, 235");
  ctx.fillStyle = "#1d4ed8";
  traceRoundRect(ctx, -8, -2.2, 16, 4.4, 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(8, 0);
  ctx.lineTo(12, 0);
  ctx.lineTo(8, 2.4);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-1, 1);
  ctx.lineTo(3, 1);
  ctx.lineTo(-3, 8);
  ctx.lineTo(-6, 8);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-7, -1);
  ctx.lineTo(-4, -1);
  ctx.lineTo(-8, -7);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(3, -1.2, 2.2, 1.6);
}

function drawHangarBadge(ctx: CanvasRenderingContext2D, glow: number) {
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(37, 99, 235, ${glow})`;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, 14, 0, Math.PI * 2);
  ctx.fillStyle = "#dbe4ee";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(29, 78, 216, 0.95)";
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 1;
  traceRoundRect(ctx, -8, -1, 7, 11, 1);
  ctx.fill();
  ctx.stroke();
  traceRoundRect(ctx, 1, -1, 7, 11, 1);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#94a3b8";
  ctx.fillRect(-6.5, 2, 4.5, 1.2);
  ctx.fillRect(-6.5, 5.4, 4.5, 1.2);
  ctx.fillRect(2.5, 2, 4.5, 1.2);
  ctx.fillRect(2.5, 5.4, 4.5, 1.2);

  ctx.beginPath();
  ctx.moveTo(-10, 0);
  ctx.quadraticCurveTo(0, -11, 10, 0);
  ctx.lineTo(8, 3);
  ctx.quadraticCurveTo(0, -6, -8, 3);
  ctx.closePath();
  ctx.fillStyle = "#1d4ed8";
  ctx.fill();
  ctx.fillStyle = "#f59e0b";
  ctx.beginPath();
  ctx.arc(0, -2.4, 1.5, 0, Math.PI * 2);
  ctx.fill();
}

function drawPlayBall(ctx: CanvasRenderingContext2D, ball: LostBall) {
  const { x, y, r } = ball;
  ctx.fillStyle = "rgba(15, 23, 42, 0.16)";
  ctx.beginPath();
  ctx.ellipse(x, y + r + 4, r * 0.8, 2.2, 0, 0, Math.PI * 2);
  ctx.fill();
  const shade = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r);
  shade.addColorStop(0, "#fff7ed");
  shade.addColorStop(0.42, "#fb923c");
  shade.addColorStop(1, "#c2410c");
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = shade;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(154, 52, 18, 0.45)";
  ctx.stroke();
}

function paint(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, game: LostGame, bits: Bit[], reduced: boolean) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const bitmapW = Math.round(LOST_FIELD.width * dpr);
  const bitmapH = Math.round(LOST_FIELD.height * dpr);
  if (canvas.width !== bitmapW || canvas.height !== bitmapH) {
    canvas.width = bitmapW;
    canvas.height = bitmapH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const railY = game.paddle.y;
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, game.width, game.height);
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(0, railY, game.width, game.height - railY);

  ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 24; x < game.width; x += 36) {
    ctx.moveTo(x, 16);
    ctx.lineTo(x, railY);
  }
  for (let y = 16; y < railY; y += 36) {
    ctx.moveTo(16, y);
    ctx.lineTo(game.width - 16, y);
  }
  ctx.stroke();

  drawMotes(ctx, game);
  drawHangar(ctx, game);
  for (const drop of game.drops) drawBonus(ctx, drop, reduced);

  for (const bit of bits) {
    ctx.globalAlpha = Math.max(0, bit.life / 0.45);
    ctx.fillStyle = bit.color;
    ctx.fillRect(bit.x, bit.y, bit.size, bit.size);
  }
  ctx.globalAlpha = 1;

  ctx.beginPath();
  ctx.strokeStyle = "rgba(100, 116, 139, 0.55)";
  ctx.moveTo(18, railY);
  ctx.lineTo(game.width - 18, railY);
  ctx.stroke();

  const paddle = game.paddle;
  const px = paddle.x - paddle.w / 2;
  traceRoundRect(ctx, px, paddle.y, paddle.w, paddle.h, 7);
  ctx.fillStyle = "#0f172a";
  ctx.fill();
  traceRoundRect(ctx, px + 10, paddle.y + 3, paddle.w - 20, 3, 1.5);
  ctx.fillStyle = "#fbbf24";
  ctx.fill();

  for (const ball of game.balls) drawPlayBall(ctx, ball);
}

function ballWord(count: number) {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return "шарик";
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "шарика";
  return "шариков";
}

function bonusStatus(kind: LostBonusKind, added: number) {
  if (kind === "hangar") return added > 0 ? "Ангар: платформа шире" : "Ангар: платформа уже на максимуме";
  const name = kind === "aog" ? "AOG" : "Самолёт";
  if (added <= 0) return `${name}: шариков уже максимум`;
  return `${name}: +${added} ${ballWord(added)}`;
}

function bonusColor(kind: LostBonusKind) {
  if (kind === "aog") return "#dc2626";
  if (kind === "plane") return "#2563eb";
  return "#fbbf24";
}

function statusText(game: LostGame): string {
  if (game.won) return "Все шарики сбиты";
  if (game.waiting && game.cleared > 0) return "Шарик снова на платформе";
  if (game.waiting) return "Шарик на платформе";
  if (game.balls.length > 1) return `Шарики ${game.cleared} из ${game.total}, в игре ${game.balls.length}`;
  return `Шарики ${game.cleared} из ${game.total}`;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

function pointerX(event: ReactPointerEvent<HTMLCanvasElement>): number | null {
  const rect = event.currentTarget.getBoundingClientRect();
  if (rect.width <= 0) return null;
  return ((event.clientX - rect.left) / rect.width) * LOST_FIELD.width;
}

export function NotFoundView(props: { onHome: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<LostGame | null>(null);
  const inputRef = useRef<LostGameInput>({
    pointerX: null,
    left: false,
    right: false,
    launch: false,
    reducedMotion: false
  });
  const [status, setStatus] = useState("Шарик на платформе");
  const [won, setWon] = useState(false);
  const [score, setScore] = useState(0);
  const [scoreTone, setScoreTone] = useState<"up" | "down" | null>(null);
  const [scoreDelta, setScoreDelta] = useState(0);
  const [scoreTick, setScoreTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const game = createLostGame();
    gameRef.current = game;
    const input = inputRef.current;
    const bits: Bit[] = [];
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    input.reducedMotion = motion.matches;
    const onMotion = () => {
      input.reducedMotion = motion.matches;
    };
    motion.addEventListener("change", onMotion);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        input.left = true;
        event.preventDefault();
      } else if (event.key === "ArrowRight") {
        input.right = true;
        event.preventDefault();
      } else if ((event.key === " " || event.code === "Space") && !event.repeat && !isTypingTarget(event.target)) {
        input.launch = true;
        event.preventDefault();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") input.left = false;
      if (event.key === "ArrowRight") input.right = false;
    };
    const onBlur = () => {
      input.left = false;
      input.right = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    let raf = 0;
    let last = performance.now();
    let shown = statusText(game);
    let shownWon = false;
    let shownCleared = 0;
    let shownBalls = game.balls.length;
    let shownScore = game.score;
    let bonusText = "";
    let bonusUntil = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      const events: LostGameEvent[] = stepLostGame(game, dt, input);
      input.launch = false;
      for (const event of events) {
        if (event.type === "bonus") {
          bonusText = bonusStatus(event.kind, event.added);
          bonusUntil = now + 1700;
        }
        if (input.reducedMotion) continue;
        if (event.type === "clear") {
          for (let i = 0; i < 5; i++) {
            bits.push({
              x: event.x,
              y: event.y,
              vx: (Math.random() - 0.5) * 180,
              vy: -40 - Math.random() * 140,
              life: 0.45,
              size: 3 + Math.random() * 3,
              color: "#93c5fd"
            });
          }
        } else if (event.type === "bonus") {
          for (let i = 0; i < 8; i++) {
            bits.push({
              x: event.x,
              y: event.y,
              vx: (Math.random() - 0.5) * 220,
              vy: -80 - Math.random() * 160,
              life: 0.45,
              size: 3 + Math.random() * 3,
              color: bonusColor(event.kind)
            });
          }
        }
      }
      for (let i = bits.length - 1; i >= 0; i--) {
        const bit = bits[i];
        bit.life -= dt;
        if (bit.life <= 0) {
          bits.splice(i, 1);
          continue;
        }
        bit.vy += 780 * dt;
        bit.x += bit.vx * dt;
        bit.y += bit.vy * dt;
      }
      paint(ctx, canvas, game, bits, input.reducedMotion);
      const announced = now < bonusUntil ? bonusText : statusText(game);
      const clearedStep = game.cleared === game.total || game.cleared - shownCleared >= 24;
      const ballsChanged = game.balls.length !== shownBalls;
      if (announced !== shown && (game.waiting || game.won || clearedStep || ballsChanged || now < bonusUntil)) {
        shown = announced;
        shownCleared = game.cleared;
        shownBalls = game.balls.length;
        setStatus(announced);
      }
      if (game.score !== shownScore) {
        const delta = game.score - shownScore;
        const freshRound = game.score === 0 && game.cleared === 0 && game.waiting;
        shownScore = game.score;
        setScore(game.score);
        if (!freshRound && delta !== 0) {
          setScoreDelta(delta);
          setScoreTone(delta > 0 ? "up" : "down");
          setScoreTick((tick) => tick + 1);
        } else {
          setScoreDelta(0);
          setScoreTone(null);
        }
      }
      if (game.won !== shownWon) {
        shownWon = game.won;
        setWon(game.won);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      motion.removeEventListener("change", onMotion);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      gameRef.current = null;
    };
  }, []);

  return (
    <div className="lostPage">
      <div className="lostFrame">
        <header className="lostBrand">
          <span className="lostMark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 11c3-4 6-6 9-6s6 2 9 6" />
              <path d="M3 11v9h18v-9" />
              <path d="M8 20v-5h8v5" />
            </svg>
          </span>
          <div className="lostBrandText">
            <h1>Страница не найдена</h1>
          </div>
        </header>

        <div className="lostStage">
          <canvas
            ref={canvasRef}
            className="lostCanvas"
            aria-hidden="true"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              inputRef.current.pointerX = pointerX(event);
              inputRef.current.launch = true;
            }}
            onPointerMove={(event) => {
              inputRef.current.pointerX = pointerX(event);
            }}
            onPointerUp={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }}
            onPointerLeave={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) return;
              inputRef.current.pointerX = null;
            }}
          />
        </div>

        <div className="lostBar">
          <div className="lostKeys">
            <p className="lostStatus" aria-live="polite">
              {status}
            </p>
            <p className="lostHint">
              <kbd className="lostSpace">пробел</kbd>
              <span>пуск</span>
            </p>
          </div>
          <div className="lostScore" aria-live="polite">
            <span className="lostScoreLabel">Счёт</span>
            <span className="lostScoreFigure">
              <span
                key={scoreTick}
                className={scoreTone === "up" ? "lostScoreValue lostScoreUp" : scoreTone === "down" ? "lostScoreValue lostScoreDown" : "lostScoreValue"}
              >
                {score}
              </span>
              {scoreDelta !== 0 ? (
                <span key={`delta-${scoreTick}`} className={scoreTone === "down" ? "lostScoreDelta lostScoreDown" : "lostScoreDelta lostScoreUp"}>
                  {scoreDelta > 0 ? `+${scoreDelta}` : scoreDelta}
                </span>
              ) : null}
            </span>
          </div>
          <div className="lostActions">
            {won ? (
              <button
                type="button"
                className="btn btnGhost lostAgain"
                onClick={() => {
                  const game = gameRef.current;
                  if (!game) return;
                  resetLostGame(game);
                  setWon(false);
                  setStatus(statusText(game));
                  setScore(0);
                  setScoreDelta(0);
                  setScoreTone(null);
                }}
              >
                Заново
              </button>
            ) : null}
            <button type="button" className="btn btnPrimary lostHome" onClick={props.onHome}>
              На план
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
