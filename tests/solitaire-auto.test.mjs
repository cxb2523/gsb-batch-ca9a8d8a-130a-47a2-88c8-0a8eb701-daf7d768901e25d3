import test from 'node:test';
import assert from 'node:assert/strict';
import { PatienceModel } from '../packages/games/index.js';

// Deterministic canFinish-style position used by the UI verification harness
// as well: empty stock/waste, every card face up, with a long deterministic
// foundation collection prefix.
const SUITS = ['C', 'D', 'S', 'H'];
const C = (suit, rank) => ({ id: `${suit}${rank}`, suit, rank, up: true });
function scenarioSnapshot() {
  const columns = Array.from({ length: 7 }, () => []);
  const foundations = [[], [], [], []];
  foundations[0].push(C('C', 1));
  foundations[1].push(C('D', 1));
  foundations[2].push(C('S', 1));
  foundations[3].push(C('H', 1));
  columns[0].push(C('C', 2));
  columns[1].push(C('D', 2));
  columns[2].push(C('S', 2));
  columns[3].push(C('H', 2));
  columns[4].push(C('C', 3));
  columns[5].push(C('D', 3));
  columns[6].push(C('S', 3));
  const used = new Set(['C1', 'D1', 'S1', 'H1', 'C2', 'D2', 'S2', 'H2', 'C3', 'D3', 'S3']);
  const rest = [];
  for (const suit of SUITS) for (let rank = 1; rank <= 13; rank++) {
    if (!used.has(`${suit}${rank}`)) rest.push(C(suit, rank));
  }
  rest.forEach((card, i) => columns[i % 7].unshift(card));
  return {
    columns,
    free: [null, null, null, null],
    foundations,
    stock: [],
    waste: [],
    score: 150,
    moves: 42,
    won: false,
    lastDraw: 0
  };
}
function installScenario() {
  const m = new PatienceModel('solitaire', { seed: 1, drawCount: 3, autoMove: false });
  m.restore(scenarioSnapshot());
  m.history = [];
  return m;
}
const foundTotal = m => m.foundations.reduce((n, p) => n + p.length, 0);
const remOf = snap => 52 - snap.foundations.reduce((n, p) => n + p.length, 0);
const cardTotal = m => m.columns.flat().length + m.stock.length + m.waste.length + foundTotal(m) + m.free.filter(Boolean).length;

test('autoCollectStep performs exactly one legal foundation move and one history entry', () => {
  const m = installScenario();
  const before = m.snapshot();
  const first = m.autoCollectStep();
  assert.ok(first, 'first auto step must exist');
  assert.equal(first.cardId, 'C2');
  assert.equal(foundTotal(m), 5);
  assert.equal(m.score, 160, 'foundation move scores +10');
  assert.equal(m.moves, 43);
  assert.equal(m.history.length, 1, 'one snapshot per auto card');
  // One undo rolls back exactly that single auto step.
  assert.equal(m.undo(), true);
  assert.deepEqual(m.snapshot(), before);
  assert.equal(m.history.length, 0);
  assert.equal(m.remaining, 48);
  assert.equal(m.score, 150);
});

test('repeated auto steps follow the deterministic collectible order and undo is one card per press', () => {
  const m = installScenario();
  const expected = [];
  const probe = installScenario();
  for (;;) {
    const step = probe.autoCollectStep();
    if (!step) break;
    expected.push(step.cardId);
    if (probe.won) break;
  }
  assert.ok(expected.length >= 10, `expected a long auto sequence, got ${expected.length}: ${expected.join(',')}`);

  const frames = [m.snapshot()];
  for (let i = 0; i < 5; i++) {
    const step = m.autoCollectStep();
    assert.ok(step);
    assert.equal(step.cardId, expected[i]);
    frames.push(m.snapshot());
  }
  assert.equal(m.history.length, 5);
  // Undo five times: each press restores the previous single-step frame.
  for (let i = 5; i >= 1; i--) {
    m.undo();
    assert.deepEqual(m.snapshot(), frames[i - 1], `undo #${6 - i} did not restore frame ${i - 1}`);
    assert.equal(m.remaining, remOf(frames[i - 1]));
  }
  assert.equal(m.history.length, 0);
  assert.equal(m.remaining, 48);
  assert.equal(m.score, 150);
  assert.equal(m.canFinish, true);
});

test('20 start/interrupt/undo rounds keep count, score, hints and cards self-consistent', () => {
  const m = installScenario();
  const base = m.snapshot();
  const baseHint = m.hint();
  for (let round = 0; round < 20; round++) {
    // Each round starts from the exact pre-auto position.
    m.restore(base);
    m.history = [];
    const k = 1 + (round % 5);
    for (let i = 0; i < k; i++) {
      const step = m.autoCollectStep();
      assert.ok(step, `round ${round} step ${i} missing`);
    }
    const interrupted = m.snapshot();
    assert.equal(cardTotal(m), 52, 'card conservation during auto');
    assert.equal(foundTotal(m), 4 + k);
    // "Interrupt" simply stops scheduling; undo exactly the k collected cards.
    for (let i = 0; i < k; i++) assert.equal(m.undo(), true);
    assert.deepEqual(m.snapshot(), base, `round ${round} did not return to the pre-auto state`);
    assert.equal(m.remaining, remOf(base));
    assert.equal(m.score, base.score);
    assert.equal(m.moves, base.moves);
    assert.equal(m.canFinish, true);
    assert.deepEqual(m.hint(), baseHint, `round ${round} collectible hint changed`);
    assert.equal(cardTotal(m), 52);
    void interrupted;
  }
});

test('auto collection on random seeded deals conserves cards and fully undoes', () => {
  for (const seed of [1, 2, 42, 777, 12345]) {
    const m = new PatienceModel('solitaire', { seed, drawCount: 1 });
    const start = m.snapshot();
    const moved = [];
    for (let i = 0; i < 52; i++) {
      const step = m.autoCollectStep();
      if (!step) break;
      moved.push(step.cardId);
      assert.equal(cardTotal(m), 52, `seed ${seed} card conservation after step ${i}`);
    }
    // Every recorded step is individually undoable all the way back, even when
    // the fresh deal offered zero immediate home moves.
    while (m.history.length) assert.equal(m.undo(), true);
    assert.deepEqual(m.snapshot(), start, `seed ${seed} full undo mismatch`);
    assert.equal(m.remaining, 52);
    assert.equal(m.score, 0);
    assert.ok(moved.length >= 0);
  }
});
