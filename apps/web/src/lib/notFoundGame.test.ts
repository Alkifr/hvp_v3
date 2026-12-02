import assert from "node:assert/strict";
import test from "node:test";

import { createLostGame, lostGameInput, resetLostGame, stepLostGame } from "./notFoundGame.ts";

test("404 is empty space inside a field of small balls", () => {
  const game = createLostGame();
  assert.ok(game.total >= 480 && game.total <= 1500, `motes ${game.total}`);
  assert.equal(game.motes.length, game.total);
  assert.ok(game.ball.r <= 10);
  assert.ok(game.motes.every((mote) => mote.r < game.ball.r));
  assert.equal(game.waiting, true);
  assert.equal(game.voids.length, 3);
  for (const mote of game.motes) {
    assert.ok(mote.x - mote.r >= game.bay.x - 1);
    assert.ok(mote.x + mote.r <= game.bay.x + game.bay.w + 1);
    assert.ok(mote.y + mote.r < game.paddle.y);
  }
  for (const hole of game.voids) {
    assert.ok(
      game.motes.every((mote) => {
        const dx = mote.x - hole.x;
        const dy = mote.y - hole.y;
        return dx * dx + dy * dy > (mote.r + 1) ** 2;
      })
    );
  }
  const lowest = Math.max(...game.motes.map((mote) => mote.y + mote.r));
  assert.ok(game.ball.y - game.ball.r > lowest + 8);
});

test("launch leaves the platform and a side wall sends the ball back", () => {
  const game = createLostGame();
  stepLostGame(game, 1 / 60, lostGameInput({ launch: true }));
  assert.equal(game.waiting, false);
  assert.ok(game.ball.vy < 0);

  game.ball.x = game.bay.x + game.ball.r - 4;
  game.ball.vx = -240;
  game.ball.vy = -80;
  stepLostGame(game, 1 / 60, lostGameInput());
  assert.ok(game.ball.vx > 0);
  assert.ok(game.ball.x >= game.bay.x + game.ball.r - 0.01);
});

test("the platform sends the ball up and a small ball clears", () => {
  const game = createLostGame();
  game.waiting = false;
  game.ball.x = game.paddle.x;
  game.ball.y = game.paddle.y - game.ball.r - 1;
  game.ball.vx = 0;
  game.ball.vy = 460;
  const bounce = stepLostGame(game, 1 / 60, lostGameInput());
  assert.ok(bounce.some((event) => event.type === "bounce"));
  assert.ok(game.ball.vy < 0);

  const game2 = createLostGame();
  for (const mote of game2.motes) mote.alive = false;
  game2.motes.push({ x: 320, y: 200, r: 5, alive: true, bonus: null });
  game2.waiting = false;
  game2.ball.x = 320;
  game2.ball.y = 220;
  game2.ball.vx = 0;
  game2.ball.vy = -400;
  const cleared = stepLostGame(game2, 1 / 30, lostGameInput());
  assert.equal(game2.motes.at(-1)?.alive, false);
  assert.ok(cleared.some((event) => event.type === "clear"));
  assert.ok(game2.ball.vy > 0);
});

test("a miss puts the ball back on the platform without restoring the field", () => {
  const game = createLostGame();
  game.motes[0].alive = false;
  game.cleared = 1;
  game.waiting = false;
  game.ball.y = game.height + game.ball.r + 8;
  game.ball.vy = 200;
  const events = stepLostGame(game, 1 / 60, lostGameInput());
  assert.ok(events.some((event) => event.type === "miss"));
  assert.equal(game.waiting, true);
  assert.equal(game.motes[0].alive, false);

  resetLostGame(game);
  assert.equal(game.cleared, 0);
  assert.equal(game.won, false);
  assert.ok(game.motes.every((mote) => mote.alive));
});

function park(game: ReturnType<typeof createLostGame>) {
  game.waiting = false;
  game.ball.x = game.width / 2;
  game.ball.y = 310;
  game.ball.vx = 0;
  game.ball.vy = -10;
}

function breakMote(game: ReturnType<typeof createLostGame>, mote: (typeof game.motes)[number]) {
  const hidden = game.motes.filter((other) => other !== mote && other.alive);
  for (const other of hidden) other.alive = false;
  game.waiting = false;
  game.ball.x = mote.x;
  game.ball.y = mote.y + mote.r + game.ball.r + 2;
  game.ball.vx = 0;
  game.ball.vy = -500;
  const events = stepLostGame(game, 1 / 30, lostGameInput());
  for (const other of hidden) other.alive = true;
  return events;
}

test("breaking a marked ball drops a pulsing bonus, and the paddle catches it", () => {
  const game = createLostGame();
  assert.ok(game.motes.every((mote) => mote.bonus == null));
  const aog = game.motes[30];
  assert.ok(aog);
  aog.bonus = "aog";
  const broken = breakMote(game, aog);
  assert.ok(broken.some((event) => event.type === "clear"));
  assert.equal(game.drops.length, 1);
  assert.equal(game.drops[0]?.kind, "aog");
  assert.ok(game.drops[0] && game.drops[0].y > aog.y);

  park(game);
  const drop = game.drops[0];
  assert.ok(drop);
  drop.x = game.paddle.x;
  drop.y = game.paddle.y - 4;
  const caught = stepLostGame(game, 1 / 60, lostGameInput());
  const bonus = caught.find((event) => event.type === "bonus");
  assert.equal(bonus?.type, "bonus");
  if (bonus?.type === "bonus") assert.equal(bonus.added, 3);
  assert.equal(game.balls.length, 4);
  assert.equal(game.drops.length, 0);
  assert.ok(game.balls.slice(1).every((ball) => ball.vy < 0));
});

test("the plane adds one ball and each hangar widens the platform", () => {
  const game = createLostGame();
  park(game);
  const homeWidth = game.paddle.w;
  game.ball.y = 330;
  game.balls.push({ x: 220, y: 300, vx: 0, vy: -10, r: 8 });
  game.balls.push({ x: 460, y: 290, vx: 0, vy: -10, r: 8 });
  game.drops.push({ kind: "plane", x: game.paddle.x, y: game.paddle.y - 4, age: 0, r: 15 });
  const plane = stepLostGame(game, 1 / 60, lostGameInput());
  assert.equal(plane.find((event) => event.type === "bonus")?.type, "bonus");
  assert.equal(game.balls.length, 4);

  game.drops.push({ kind: "hangar", x: game.paddle.x, y: game.paddle.y - 4, age: 0, r: 15 });
  const hangar = stepLostGame(game, 1 / 60, lostGameInput());
  const effect = hangar.find((event) => event.type === "bonus");
  assert.equal(effect?.type === "bonus" ? effect.kind : "", "hangar");
  assert.equal(effect?.type === "bonus" ? effect.added : 0, 8);
  assert.equal(game.paddle.w, homeWidth + 8);
  assert.equal(game.balls.length, 4);

  game.drops.push({ kind: "hangar", x: game.paddle.x, y: game.paddle.y - 4, age: 0, r: 15 });
  stepLostGame(game, 1 / 60, lostGameInput());
  assert.equal(game.paddle.w, homeWidth + 16);

  resetLostGame(game);
  assert.equal(game.balls.length, 1);
  assert.equal(game.drops.length, 0);
  assert.equal(game.waiting, true);
  assert.equal(game.paddle.w, homeWidth);
});

test("a missed bonus disappears and the same bonus does not drop twice in a row", () => {
  const game = createLostGame();
  park(game);
  game.drops.push({ kind: "plane", x: 40, y: game.height + 40, age: 0, r: 15 });
  stepLostGame(game, 1 / 60, lostGameInput());
  assert.equal(game.drops.length, 0);
  assert.equal(game.balls.length, 1);

  const first = game.motes[12];
  const second = game.motes[80];
  assert.ok(first && second);
  first.bonus = "aog";
  second.bonus = "aog";
  breakMote(game, first);
  assert.equal(game.drops[0]?.kind, "aog");
  const falling = game.drops[0];
  assert.ok(falling);
  falling.y = game.height + 30;
  breakMote(game, second);
  assert.equal(game.drops.length, 1);
  assert.equal(game.drops[0]?.kind, "plane");
});

test("an unmarked ball drops a bonus only by chance", () => {
  const game = createLostGame();
  const quiet = game.motes[15];
  const lucky = game.motes[90];
  assert.ok(quiet && lucky);
  const random = Math.random;
  Math.random = () => 0.99;
  try {
    breakMote(game, quiet);
    assert.equal(game.drops.length, 0);
  } finally {
    Math.random = random;
  }
  Math.random = () => 0;
  try {
    breakMote(game, lucky);
    assert.equal(game.drops.length, 1);
    assert.equal(game.drops[0]?.kind, "aog");
  } finally {
    Math.random = random;
  }
});

test("score adds a point per ball, two per bonus, and subtracts three on a relaunch", () => {
  const game = createLostGame();
  const mote = game.motes[20];
  assert.ok(mote);
  const random = Math.random;
  Math.random = () => 0.99;
  try {
    breakMote(game, mote);
  } finally {
    Math.random = random;
  }
  assert.equal(mote.alive, false);
  assert.equal(game.score, 1);

  park(game);
  game.drops.push({ kind: "hangar", x: game.paddle.x, y: game.paddle.y - 4, age: 0, r: 15 });
  const caught = stepLostGame(game, 1 / 60, lostGameInput());
  assert.ok(caught.some((event) => event.type === "bonus"));
  assert.equal(game.score, 3);

  game.ball.y = game.height + game.ball.r + 8;
  game.ball.vy = 200;
  const missed = stepLostGame(game, 1 / 60, lostGameInput());
  assert.ok(missed.some((event) => event.type === "miss"));
  assert.equal(game.score, 0);

  game.score = 11;
  resetLostGame(game);
  assert.equal(game.score, 0);
});

test("pointer and arrows drive the platform", () => {
  const game = createLostGame();
  const home = game.paddle.x;
  stepLostGame(game, 1 / 60, lostGameInput({ pointerX: 220 }));
  assert.equal(game.paddle.x, 220);
  assert.equal(game.ball.x, 220);
  stepLostGame(game, 0.05, lostGameInput({ right: true, pointerX: 220 }));
  assert.ok(game.paddle.x > home - 200);
  assert.ok(game.paddle.x > 220);
});
