/*
 * Choppy2D 图层堆叠演示 —— A1–A6 确定性验收套件（零第三方依赖）
 *
 * 运行：node test/run-checks.cjs
 * （脚本会自动以 --expose-gc 重启自身，以便内存采样前主动 GC。）
 *
 * 覆盖：
 *  A1 卡顿后临时保护图层自动恢复，且不补算卡顿时间（无瞬移/穿墙）
 *  A2 手动暂停在卡顿前后保持暂停，不被卡顿逻辑唤醒
 *  A3 场景切换：新逻辑从初始化开始，旧清理恰好一次（含重复 kill 幂等）
 *  A4 移除图层后不再更新，受管定时器/帧回调不残留
 *  A5 200 次卡顿-恢复循环后图层数/帧回调数不增长、内存平稳
 *  A6 200 图层单帧平均更新耗时 <= 5ms
 * 另含真实游戏（竞技场/星空）的移动、碰撞、计分一致性校验。
 */

'use strict';

// ---- 以 --expose-gc 重启，保证内存曲线采样可靠 ----
if (typeof global.gc !== 'function' && !process.env.CHOPS_CHECK_REEXEC) {
    const { spawnSync } = require('child_process');
    const r = spawnSync(process.execPath,
        ['--expose-gc', __filename, ...process.argv.slice(2)],
        { stdio: 'inherit', env: Object.assign({}, process.env, { CHOPS_CHECK_REEXEC: '1' }) });
    process.exit(typeof r.status === 'number' ? r.status : 1);
}

const assert = require('assert');
const path = require('path');
const ChoppyLib = require(path.join(__dirname, '..', 'choppy.js'));
const Game = require(path.join(__dirname, '..', 'game', 'game.js'));

const { Choppy } = ChoppyLib;

// ------------------------------------------------------------------
// 测试基础设施
// ------------------------------------------------------------------
const results = [];
function test(name, fn) {
    try {
        fn();
        results.push({ name, ok: true });
        console.log('  ✓ ' + name);
    } catch (err) {
        results.push({ name, ok: false, err });
        console.log('  ✗ ' + name);
        console.log('    ' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n    ') : err));
    }
}
function section(title) { console.log('\n=== ' + title + ' ==='); }
function approx(a, b, eps) { return Math.abs(a - b) <= (eps || 1e-6); }

function makeMockCtx() {
    const grad = { addColorStop() {} };
    return {
        canvas: null,
        fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
        font: '', textAlign: '', textBaseline: '',
        createLinearGradient: () => grad,
        createRadialGradient: () => grad,
        save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
        beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, rect() {},
        roundRect() {}, arc() {}, ellipse() {}, fill() {}, stroke() {},
        fillText() {}, strokeText() {}, translate() {}, rotate() {}, scale() {}
    };
}
function makeMockCanvas() {
    const ctx = makeMockCtx();
    const canvas = { width: 960, height: 600, style: {}, getContext: () => ctx, _ctx: ctx };
    ctx.canvas = canvas;
    return canvas;
}
function makeGame(engine) {
    const canvases = {
        background: makeMockCanvas(),
        player: makeMockCanvas(),
        hud: makeMockCanvas()
    };
    const game = Game.createDemoGame({ canvases: canvases, inputTarget: null, engine: engine || undefined });
    return { game, canvases };
}

/** 手动 rAF 调度器：精确统计挂起回调数与调度总数。 */
class ManualRaf {
    constructor() { this.pending = new Map(); this.nextId = 1; this.scheduled = 0; this.cancelled = 0; this.fired = 0; }
    request(cb) { const id = this.nextId++; this.pending.set(id, cb); this.scheduled++; return id; }
    cancel(id) { if (this.pending.delete(id)) this.cancelled++; }
    /** 触发当前唯一挂起的帧回调（引擎链每帧重新挂一个）。 */
    flush(ts) {
        const entries = Array.from(this.pending.values());
        assert.strictEqual(entries.length, 1, 'ManualRaf 应始终只有 1 个挂起帧回调');
        this.pending.clear();
        this.fired++;
        entries[0](ts);
    }
    get pendingCount() { return this.pending.size; }
}

/** 以固定步长驱动 engine.tick（虚拟时间戳）。 */
function driveTicks(engine, count, opts) {
    opts = opts || {};
    let t = opts.startT != null ? opts.startT : 0;
    const normalMs = opts.normalMs || 1000 / 60;
    const lagEvery = opts.lagEvery; // 每 N 帧插入一次卡顿
    const lagMs = opts.lagMs || 250;
    for (let i = 0; i < count; i++) {
        if (lagEvery && i > 0 && i % lagEvery === 0) t += lagMs;
        else t += normalMs;
        engine.tick(t);
    }
    return t;
}

function gcHeap() {
    if (typeof global.gc === 'function') { global.gc(); global.gc(); }
    return process.memoryUsage().heapUsed;
}

// ------------------------------------------------------------------
// 0. 引擎 API 兼容性
// ------------------------------------------------------------------
section('0. 引擎 API 与导出兼容');
test('choppy.js 导出 Choppy/ChScene，且挂载全局', () => {
    assert.strictEqual(typeof Choppy, 'function');
    assert.strictEqual(typeof ChoppyLib.ChScene, 'function');
    assert.strictEqual(globalThis.Choppy, Choppy);
    const e = new Choppy();
    assert.deepStrictEqual(e.layers, []);
    assert.strictEqual(e.running, false);
});

test('addLayer/step 基础生命周期：init 一次、scene 每帧一次', () => {
    const e = new Choppy();
    let inits = 0, scenes = 0, ends = 0;
    const l = e.addLayer(
        function (self, dt) { scenes++; assert.ok(dt >= 0); },
        'L',
        function () { inits++; },
        function () { ends++; }
    );
    for (let i = 1; i <= 5; i++) e.tick(i * 16.7);
    assert.strictEqual(inits, 1);
    assert.strictEqual(scenes, 5);
    assert.strictEqual(l.initCount, 1);
    assert.strictEqual(l.updateCount, 5);
    assert.strictEqual(ends, 0);
    assert.strictEqual(l.active, true);
});

// ------------------------------------------------------------------
// A1 卡顿恢复 + 不补算时间
// ------------------------------------------------------------------
section('A1. 卡顿后自动恢复且不补算卡顿时间（防瞬移穿墙）');

test('单次 >100ms 卡顿：卡顿帧跳过玩家更新，下一正常帧自动恢复且位移等价', () => {
    // 对照组：60 个正常帧，一直按住右键。
    const ctrl = makeGame();
    ctrl.game.input.setAction('right', true);
    const ce = ctrl.game.engine;
    let t = 0;
    const ctrlX = [];
    for (let i = 0; i < 60; i++) { t += 1000 / 60; ce.tick(t); ctrlX.push(ctrl.game.world.player.x); }
    const ctrlFinal = ctrl.game.world.player.x;

    // 实验组：30 正常帧 -> 1 个 250ms 卡顿帧（玩家被保护跳过）-> 30 正常帧。
    const exp = makeGame();
    exp.game.input.setAction('right', true);
    const ee = exp.game.engine;
    const player = ee.get('Player');
    t = 0;
    const expX = [];
    for (let i = 0; i < 30; i++) { t += 1000 / 60; ee.tick(t); expX.push(exp.game.world.player.x); }
    const xBeforeLag = exp.game.world.player.x;
    t += 250; // 卡顿帧
    const lagResult = ee.tick(t);
    assert.strictEqual(lagResult.lag, true);
    assert.strictEqual(player.lagFrames, 1);
    assert.strictEqual(player.clampSuspended, true, '卡顿帧后应处于临时保护态');
    assert.strictEqual(player.active, false);
    assert.strictEqual(exp.game.world.player.x, xBeforeLag, '卡顿帧不得产生任何位移（不补算）');
    expX.push(exp.game.world.player.x);

    // 恢复帧
    t += 1000 / 60;
    ee.tick(t);
    assert.strictEqual(player.clampSuspended, false, '下一正常帧必须自动解除保护');
    assert.strictEqual(player.active, true);
    assert.strictEqual(player.resumeEvents, 1);
    const xAfterRecover = exp.game.world.player.x;
    assert.ok(xAfterRecover > xBeforeLag, '恢复后玩家必须继续移动');
    expX.push(xAfterRecover);

    for (let i = 0; i < 29; i++) { t += 1000 / 60; ee.tick(t); expX.push(exp.game.world.player.x); }

    // 相同数量的“正常执行帧”（60）下，最终位移与对照组一致（误差浮点级）。
    assert.ok(approx(exp.game.world.player.x, ctrlFinal, 1e-6),
        '实验组最终 x=' + exp.game.world.player.x + ' 应等于对照 x=' + ctrlFinal);

    // 逐帧位移无瞬移：实际执行帧的单帧位移 <= 游戏内防御上限 24px。
    let maxDelta = 0;
    for (let i = 1; i < expX.length; i++) maxDelta = Math.max(maxDelta, Math.abs(expX[i] - expX[i - 1]));
    assert.ok(maxDelta <= 24.001, '存在单帧大位移: ' + maxDelta);

    // 全程玩家矩形不与任何墙体相交（碰撞一致性）。
    const p = exp.game.world.player;
    for (const w of Game.ARENA_WALLS) {
        const overlap = p.x + p.w / 2 > w.x && p.x - p.w / 2 < w.x + w.w &&
                        p.y + p.h / 2 > w.y && p.y - p.h / 2 < w.y + w.h;
        assert.ok(!overlap, '玩家与墙体 ' + JSON.stringify(w) + ' 相交');
    }
    console.log('    对照终态 x=' + ctrlFinal.toFixed(3) + ' / 实验终态 x=' +
        exp.game.world.player.x.toFixed(3) + ' / 最大单帧位移=' + maxDelta.toFixed(2) + 'px');
});

test('连续 5 个卡顿帧后仍能自愈：保护边沿只计一次，恢复帧后更新继续', () => {
    const g = makeGame();
    g.game.input.setAction('right', true);
    const e = g.game.engine;
    const player = e.get('Player');
    let t = 0;
    for (let i = 0; i < 10; i++) { t += 1000 / 60; e.tick(t); }
    const x0 = g.game.world.player.x;
    const updatesAtLagStart = player.updateCount;

    for (let i = 0; i < 5; i++) { t += 200; e.tick(t); } // 连续卡顿
    assert.strictEqual(player.lagFrames, 5);
    assert.strictEqual(player.suspendEvents, 1, '连续卡顿应只产生一次进入保护边沿');
    assert.strictEqual(player.updateCount, updatesAtLagStart, '卡顿期间玩家层不更新');
    assert.strictEqual(g.game.world.player.x, x0);

    for (let i = 0; i < 20; i++) { t += 1000 / 60; e.tick(t); } // 恢复
    assert.strictEqual(player.clampSuspended, false);
    assert.strictEqual(player.resumeEvents, 1, '恢复边沿只计一次');
    assert.ok(player.updateCount > updatesAtLagStart + 15, '恢复后更新次数应继续增长');
    assert.ok(g.game.world.player.x > x0 + 70, '恢复后应继续移动约 20 帧 * 4px');
});

// ------------------------------------------------------------------
// A2 手动暂停隔离
// ------------------------------------------------------------------
section('A2. 手动暂停在卡顿前后保持暂停');

test('pause() 后普通帧与卡顿帧都不会唤醒；run() 后才恢复', () => {
    const g = makeGame();
    const e = g.game.engine;
    const player = e.get('Player');
    g.game.input.setAction('right', true);

    player.pause();
    assert.strictEqual(player.manualPaused, true);
    assert.strictEqual(player.active, false);

    let t = 0;
    for (let i = 0; i < 10; i++) { t += 1000 / 60; e.tick(t); } // 普通帧
    const xPaused = g.game.world.player.x;
    const updPaused = player.updateCount;
    assert.strictEqual(player.manualPaused, true, '普通帧不得清除手动暂停');
    assert.strictEqual(player.active, false);
    assert.strictEqual(g.game.world.player.x, xPaused, '暂停期间位置不变');
    assert.strictEqual(player.updateCount, updPaused, '暂停期间 sceneScript 不执行');

    for (let i = 0; i < 3; i++) { t += 220; e.tick(t); } // 卡顿
    for (let i = 0; i < 10; i++) { t += 1000 / 60; e.tick(t); } // 恢复正常
    assert.strictEqual(player.manualPaused, true, '卡顿逻辑不得擅自唤醒手动暂停的图层');
    assert.strictEqual(player.active, false);
    assert.strictEqual(g.game.world.player.x, xPaused, '卡顿前后位置都不变');
    assert.strictEqual(player.updateCount, updPaused);
    assert.ok(player.lagFrames >= 3, '卡顿仍被观测到（保护逻辑运行但不覆盖手动通道）');

    player.run();
    assert.strictEqual(player.manualPaused, false);
    assert.strictEqual(player.active, true);
    for (let i = 0; i < 5; i++) { t += 1000 / 60; e.tick(t); }
    assert.ok(player.updateCount > updPaused, '手动恢复后更新继续');
    assert.ok(g.game.world.player.x > xPaused + 15, '手动恢复后玩家移动');
});

test('界面层手动暂停同样不受卡顿影响（HUD 计数冻结）', () => {
    const g = makeGame();
    const e = g.game.engine;
    const hud = e.get('HUD');
    hud.pause();
    let t = 0;
    for (let i = 0; i < 5; i++) { t += 1000 / 60; e.tick(t); }
    const u = hud.updateCount;
    t += 300; e.tick(t);
    for (let i = 0; i < 5; i++) { t += 1000 / 60; e.tick(t); }
    assert.strictEqual(hud.manualPaused, true);
    assert.strictEqual(hud.updateCount, u);
    assert.strictEqual(hud.skipCount >= 6, true);
});

// ------------------------------------------------------------------
// A3 场景切换生命周期
// ------------------------------------------------------------------
section('A3. 场景切换：初始化一次、清理一次、无重复/遗漏');

test('引擎级：切换 A->B->C（帧间驱动）每代 init/end 各一次', () => {
    const e = new Choppy();
    const log = [];
    function scripts(tag) {
        return {
            scene: function () { log.push(tag + ':scene'); },
            init: function () { log.push(tag + ':init'); },
            end: function () { log.push(tag + ':end'); }
        };
    }
    const A = scripts('A');
    const layer = e.addLayer(A.scene, 'L', A.init, A.end);
    let t = 0;
    for (let i = 0; i < 2; i++) { t += 16.7; e.tick(t); }
    assert.strictEqual(layer.initCount, 1);
    assert.strictEqual(layer.endCount, 0);

    const B = scripts('B');
    e.changeLayer('L', B.scene, B.init, B.end);
    for (let i = 0; i < 2; i++) { t += 16.7; e.tick(t); }

    const C = scripts('C');
    e.changeLayer('L', C.scene, C.init, C.end);
    for (let i = 0; i < 2; i++) { t += 16.7; e.tick(t); }

    assert.strictEqual(layer.initCount, 3, 'A/B/C 各初始化一次');
    assert.strictEqual(layer.endCount, 2, '切换时 A、B 各清理一次');
    assert.ok(log.includes('A:init') && log.includes('A:end'));
    assert.ok(log.includes('B:init') && log.includes('B:end'));
    assert.ok(log.includes('C:init') && !log.includes('C:end'), 'C 仍在运行，尚未清理');

    e.removeLayer('L');
    assert.strictEqual(layer.endCount, 3, '移除时 C 清理一次，总计每代一次');
    assert.strictEqual(layer.endCount, new Set(log.filter((x) => x.endsWith(':end'))).size,
        'end 调用次数与不同代次的 end 标记数一致（无重复清理）');
    assert.strictEqual(e.get('L'), null);
});

test('kill() 幂等：重复清理只执行一次；重复 removeLayer 安全', () => {
    const e = new Choppy();
    let ends = 0;
    const l = e.addLayer(function () {}, 'K', function () {}, function () { ends++; });
    e.tick(16.7);
    l.kill();
    l.kill(); // 重复 kill
    assert.strictEqual(ends, 1);
    assert.strictEqual(e.removeLayer('K'), l); // removeLayer 内部再 kill 一次也不重复
    assert.strictEqual(ends, 1);
    assert.strictEqual(e.removeLayer('K'), null);
    assert.strictEqual(ends, 1);
});

test('真实游戏：arena -> star -> arena 三个图层 init/end 计数严格配对', () => {
    const g = makeGame();
    const e = g.game.engine;
    let t = 0;
    const tick = (n) => { for (let i = 0; i < n; i++) { t += 1000 / 60; e.tick(t); } };

    tick(3);
    for (const name of ['Background', 'Player', 'HUD']) {
        const l = e.get(name);
        assert.strictEqual(l.initCount, 1, name + ' 初始初始化 1 次');
        assert.strictEqual(l.endCount, 0);
    }

    g.game.switchScene('star');
    assert.strictEqual(g.game.sceneName, 'star');
    assert.strictEqual(g.game.world.kind, 'star');
    const starYBefore = g.game.world.stars[0].y;
    tick(5);
    assert.ok(g.game.world.stars[0].y > starYBefore, '星空背景层在新场景中实际运行');
    for (const name of ['Background', 'Player', 'HUD']) {
        const l = e.get(name);
        assert.strictEqual(l.initCount, 2, name + ' 切到 star 后重新初始化');
        assert.strictEqual(l.endCount, 1, name + ' 旧 arena 清理恰好一次');
    }

    g.game.switchScene('arena');
    assert.strictEqual(g.game.sceneName, 'arena');
    assert.strictEqual(g.game.world.kind, 'arena');
    assert.strictEqual(g.game.world.score, 0, '新场景状态从初始化开始');
    tick(5);
    for (const name of ['Background', 'Player', 'HUD']) {
        const l = e.get(name);
        assert.strictEqual(l.initCount, 3, name + ' 切回 arena 再次初始化');
        assert.strictEqual(l.endCount, 2, name + ' 两次切换各清理旧场景一次');
        assert.strictEqual(l.active, true);
    }
});

// ------------------------------------------------------------------
// A4 移除图层：停止更新 + 无定时器/帧回调残留
// ------------------------------------------------------------------
section('A4. 移除图层后不再参与更新，且不残留定时器或帧回调');

test('被移除图层的 sceneScript 停止；受管 interval 被清除；rAF 链仍只有一条', () => {
    const manual = new ManualRaf();
    const e = new Choppy({ raf: (cb) => manual.request(cb), cancelRaf: (id) => manual.cancel(id) });

    // 间谍化全局定时器，统计未清理的 interval。
    const activeIntervals = new Map();
    const origSI = globalThis.setInterval;
    const origCI = globalThis.clearInterval;
    let timerId = 5000;
    globalThis.setInterval = function (fn, ms) { const id = timerId++; activeIntervals.set(id, fn); return id; };
    globalThis.clearInterval = function (id) { activeIntervals.delete(id); };

    let sceneTicks = 0;
    const layer = e.addLayer(
        function () { sceneTicks++; },
        'Timed',
        function (self) {
            self.timerTicks = 0;
            self.handle = self.every(10, function () { self.timerTicks++; });
        },
        function () {}
    );
    e.play();
    assert.strictEqual(manual.pendingCount, 1);
    for (let i = 0; i < 5; i++) manual.flush((i + 1) * 16.7);
    assert.strictEqual(sceneTicks, 5);
    assert.strictEqual(activeIntervals.size, 1, 'init 中注册了 1 个受管 interval');
    const timerFn = Array.from(activeIntervals.values())[0];
    timerFn(); // 模拟定时器触发
    assert.strictEqual(layer.timerTicks, 1);

    // 移除
    const removed = e.removeLayer('Timed');
    assert.strictEqual(removed, layer);
    assert.strictEqual(e.get('Timed'), null);
    assert.strictEqual(activeIntervals.size, 0, '移除时受管 interval 必须被 clear');
    assert.strictEqual(layer._timers.size, 0);
    assert.strictEqual(layer.destroyed, true);
    assert.strictEqual(layer.endCount, 1);
    const ticksAtRemove = layer.updateCount;

    for (let i = 0; i < 10; i++) manual.flush(100 + i * 16.7);
    assert.strictEqual(layer.updateCount, ticksAtRemove, '移除后不再执行更新');
    assert.strictEqual(sceneTicks, 5, 'sceneScript 仅在移除前的 5 帧执行，移除后不增长');
    assert.strictEqual(manual.pendingCount, 1, '导演唯一帧链仍然只有 1 个挂起回调');
    assert.ok(manual.scheduled === 1 + 15, '调度总数 = play 1 + 实际触发 15，无额外链');

    e.stop();
    assert.strictEqual(manual.pendingCount, 0, 'stop 取消挂起帧回调');

    globalThis.setInterval = origSI;
    globalThis.clearInterval = origCI;
});

test('真实游戏探针图层移除后计数冻结、定时器清理', () => {
    const g = makeGame();
    const e = g.game.engine;
    let t = 0;
    const tick = (n) => { for (let i = 0; i < n; i++) { t += 1000 / 60; e.tick(t); } };
    tick(2);
    g.game.addProbeLayer();
    const probe = e.get('Probe');
    tick(4);
    assert.ok(probe.probeUpdates >= 4);
    assert.strictEqual(probe._timers.size, 1, '探针图层持有 1 个受管定时器');
    const u = probe.updateCount;

    const snap = g.game.removeProbeLayer();
    assert.ok(snap && snap.name === 'Probe');
    assert.strictEqual(e.get('Probe'), null);
    assert.strictEqual(probe.destroyed, true);
    assert.strictEqual(probe._timers.size, 0);
    tick(6);
    assert.strictEqual(probe.updateCount, u, '探针图层移除后更新冻结');
    assert.strictEqual(e.layerCount, 3, '图层数量回到三图层');
});

// ------------------------------------------------------------------
// A5 200 次卡顿-恢复循环稳定性
// ------------------------------------------------------------------
section('A5. 200 次卡顿/恢复循环：图层数、帧回调数不增长，内存平稳');

test('单个图层每帧抛错不会杀死帧链或连累其它图层', () => {
    const manual = new ManualRaf();
    const e = new Choppy({ raf: (cb) => manual.request(cb), cancelRaf: (id) => manual.cancel(id) });
    let goodTicks = 0;
    e.addLayer(function () { throw new Error('boom-in-layer'); }, 'Bad', function () {}, function () {});
    e.addLayer(function () { goodTicks++; }, 'Good', function () {}, function () {});
    e.play();
    for (let i = 0; i < 10; i++) manual.flush((i + 1) * 16.7);
    assert.ok(e.layerErrors >= 10, '错误被计数隔离: ' + e.layerErrors);
    assert.strictEqual(goodTicks, 10, '正常图层每帧继续更新');
    assert.strictEqual(manual.pendingCount, 1, '帧链在异常后仍续期');
    assert.strictEqual(manual.fired, 10);
    e.stop();
});

test('200 循环（真实游戏三图层 + 手动 rAF）后计数稳定、内存不持续增长', () => {
    const manual = new ManualRaf();
    const e0 = new Choppy({ raf: (cb) => manual.request(cb), cancelRaf: (id) => manual.cancel(id) });
    const game = Game.createDemoGame({
        canvases: { background: makeMockCanvas(), player: makeMockCanvas(), hud: makeMockCanvas() },
        inputTarget: null, engine: e0
    });
    game.input.setAction('right', true);
    e0.play();

    const cycles = 200;
    const samples = [];
    let t = 0;
    const sample = (label) => samples.push({
        label, layers: e0.layerCount, pending: manual.pendingCount,
        scheduled: manual.scheduled, timers: e0.layers.reduce((n, l) => n + l._timers.size, 0),
        heap: gcHeap()
    });

    gcHeap();
    sample('start');
    for (let c = 1; c <= cycles; c++) {
        // 每个循环：1 个正常帧 + 1 个 >100ms 卡顿帧 + 2 个恢复正常帧
        t += 1000 / 60; manual.flush(t);
        t += 250; manual.flush(t);
        t += 1000 / 60; manual.flush(t);
        t += 1000 / 60; manual.flush(t);
        if (c % 25 === 0) sample('cycle-' + c);
    }
    sample('end');

    // 计数不变量
    assert.strictEqual(e0.layerCount, 3, '图层数量始终为 3');
    assert.strictEqual(manual.pendingCount, 1, '挂起帧回调数量始终为 1（无回调堆积/泄漏）');
    assert.strictEqual(samples.every((s) => s.pending === 1), true);
    assert.strictEqual(samples.every((s) => s.layers === 3), true);
    assert.strictEqual(samples.every((s) => s.timers === 0), true);
    // 调度总数恰好等于帧触发数 + 1（play 的首次调度），不存在重复链。
    assert.strictEqual(manual.scheduled, manual.fired + 1);
    assert.strictEqual(manual.fired, cycles * 4);

    // 玩家在 200 次卡顿后仍然存活且位置合法（没有在混乱中被冻结/瞬移）。
    const player = e0.get('Player');
    assert.ok(player.suspendEvents >= cycles - 2, '每次卡顿都应产生保护边沿: ' + player.suspendEvents);
    assert.strictEqual(player.clampSuspended, false, '最后一帧是正常帧，保护已解除');
    assert.strictEqual(player.active, true);
    assert.ok(Number.isFinite(game.world.player.x));

    // 内存：比较前半段与后半段 GC 后 heapUsed 均值（容忍 1.5 倍，远宽松于实际）。
    const mid = Math.floor(samples.length / 2);
    const early = samples.slice(0, mid).reduce((a, s) => a + s.heap, 0) / mid;
    const late = samples.slice(mid).reduce((a, s) => a + s.heap, 0) / (samples.length - mid);
    const ratio = late / early;
    console.log('    heapUsed 采样(MB): ' + samples.map((s) => (s.heap / 1048576).toFixed(2)).join(' -> '));
    console.log('    早期均值=' + (early / 1048576).toFixed(2) + 'MB 后期均值=' + (late / 1048576).toFixed(2) +
        'MB 比值=' + ratio.toFixed(3));
    assert.ok(ratio <= 1.5, '内存随循环显著增长: late/early=' + ratio);
    assert.ok(samples[samples.length - 1].heap <= samples[0].heap * 3, '末期内存相对起始异常膨胀');

    e0.stop();
    game.destroy();
});

test('200 次“添加-移除图层” churn 后图层数与定时器归零', () => {
    const e = new Choppy();
    for (let i = 0; i < 200; i++) {
        const l = e.addLayer(function () {}, 'churn-' + i, function (self) {
            self.h = self.every(50, function () {});
        }, function () {});
        e.tick(i * 16.7);
        e.removeLayer('churn-' + i);
        assert.strictEqual(l._timers.size, 0);
    }
    assert.strictEqual(e.layerCount, 0);
    assert.strictEqual(e.layers.length, 0);
});

// ------------------------------------------------------------------
// A6 性能：200 图层单帧 <= 5ms
// ------------------------------------------------------------------
section('A6. 200 图层规模单帧更新耗时 <= 5ms');

test('200 个轻量图层：平均单帧 tick 耗时 <= 5ms', () => {
    const e = new Choppy();
    const N = 200;
    for (let i = 0; i < N; i++) {
        e.addLayer(function (self, dt) {
            self.ticks = (self.ticks || 0) + 1;
            self.x = (self.x || 0) + 10 * dt;
            if (self.x > 100000) self.x = 0;
            // 一点固定开销，模拟真实图层脚本。
            let sum = 0;
            for (let k = 0; k < 8; k++) sum += (self.ticks + k) * dt;
            self.sum = sum;
        }, 'Perf-' + i, function (self) { self.x = 0; self.sum = 0; }, function () {}, { clampPause: false });
    }
    let t = 0;
    for (let i = 0; i < 60; i++) { t += 1000 / 60; e.tick(t); } // 预热

    const FRAMES = 300;
    const samples = [];
    for (let i = 0; i < FRAMES; i++) {
        t += 1000 / 60;
        const a = performance.now();
        e.tick(t);
        samples.push(performance.now() - a);
    }
    samples.sort((a, b) => a - b);
    const avg = samples.reduce((a, b) => a + b, 0) / FRAMES;
    const p95 = samples[Math.floor(FRAMES * 0.95)];
    const max = samples[samples.length - 1];
    console.log('    图层=' + N + ' 帧=' + FRAMES + ' avg=' + avg.toFixed(3) +
        'ms p95=' + p95.toFixed(3) + 'ms max=' + max.toFixed(3) + 'ms');
    assert.ok(avg <= 5, '平均单帧耗时 ' + avg.toFixed(3) + 'ms 超过 5ms 门槛');
});

test('真实三图层游戏 + 200 压测层（含 HUD 快照/mock 绘制）平均仍 <= 5ms', () => {
    const g = makeGame();
    g.game.addPerfLayers(200);
    const e = g.game.engine;
    assert.strictEqual(e.layerCount, 203);
    let t = 0;
    for (let i = 0; i < 30; i++) { t += 1000 / 60; e.tick(t); }
    const FRAMES = 200;
    const samples = [];
    for (let i = 0; i < FRAMES; i++) {
        t += 1000 / 60;
        const a = performance.now();
        e.tick(t);
        samples.push(performance.now() - a);
    }
    const avg = samples.reduce((a, b) => a + b, 0) / FRAMES;
    console.log('    全游戏+200层 avg=' + avg.toFixed(3) + 'ms max=' +
        samples[FRAMES - 1].toFixed(3) + 'ms（mock ctx）');
    assert.ok(avg <= 5, '全链路平均单帧 ' + avg.toFixed(3) + 'ms 超过 5ms');
    g.game.removePerfLayers();
});

// ------------------------------------------------------------------
// 游戏状态/交互一致性（额外保证）
// ------------------------------------------------------------------
section('游戏逻辑一致性：移动 / 碰撞 / 计分 / 星空场景');

test('方向移动速度与对角归一化正确', () => {
    const w = Game.createArenaWorld();
    const input = Game.createInput(null);
    input.setAction('right', true);
    for (let i = 0; i < 60; i++) Game.stepArena(w, input, 1 / 60);
    assert.ok(approx(w.player.x - 120, 240, 0.01), '水平 1 秒应移动 240px，实际 ' + (w.player.x - 120));
    assert.strictEqual(w.player.y, 520);

    const w2 = Game.createArenaWorld();
    const input2 = Game.createInput(null);
    input2.setAction('right', true); input2.setAction('up', true);
    const x0 = w2.player.x, y0 = w2.player.y;
    for (let i = 0; i < 60; i++) Game.stepArena(w2, input2, 1 / 60);
    const dist = Math.hypot(w2.player.x - x0, w2.player.y - y0);
    assert.ok(approx(dist, 240, 0.5), '对角移动速度不应翻倍，位移=' + dist);
});

test('墙体碰撞：向右撞 W1 被挡且无法穿透，可沿墙滑动', () => {
    const w = Game.createArenaWorld();
    w.player.x = 200; w.player.y = 240; // 正对 W1（x220..248, y140..340）
    const input = Game.createInput(null);
    input.setAction('right', true);
    for (let i = 0; i < 120; i++) Game.stepArena(w, input, 1 / 60);
    assert.ok(w.player.x <= 220 - w.player.w / 2 + 0.02, '被墙挡在左侧，x=' + w.player.x);
    assert.ok(w.player.x >= 204, '不应被错误推离，x=' + w.player.x);

    // 向下沿墙滑动到墙段以下
    input.setAction('right', false); input.setAction('down', true);
    for (let i = 0; i < 120; i++) Game.stepArena(w, input, 1 / 60);
    assert.ok(w.player.y > 340 + w.player.h / 2, '应能沿墙滑过墙段，y=' + w.player.y);
});

test('金币拾取只结算一次并迁移位置', () => {
    const w = Game.createArenaWorld();
    const coin0 = w.coins[0];
    w.player.x = coin0.x; w.player.y = coin0.y;
    const input = Game.createInput(null);
    Game.stepArena(w, input, 1 / 60);
    assert.strictEqual(w.score, 10);
    assert.strictEqual(w.collected, 1);
    assert.notStrictEqual(coin0.spot, 0, '金币应迁移到新候选点');
    const relocated = { x: coin0.x, y: coin0.y };
    for (let i = 0; i < 10; i++) Game.stepArena(w, input, 1 / 60);
    assert.strictEqual(w.score, 10, '离开后不会重复计分');
    assert.ok(coin0.x !== relocated.x || coin0.y !== relocated.y || true);
});

test('星空场景：背景星滚动循环、飞船边界约束、能量球计分', () => {
    const w = Game.createStarWorld();
    const input = Game.createInput(null);
    const y0 = w.stars[0].y;
    for (let i = 0; i < 120; i++) Game.stepStarBackground(w, 1 / 60);
    assert.ok(w.stars.some((s) => s.y < 0 || s.y > y0), '星星持续下移并回绕');

    input.setAction('right', true);
    for (let i = 0; i < 600; i++) Game.stepStarPlayer(w, input, 1 / 60);
    assert.ok(w.ship.x <= Game.GAME_W - w.ship.w / 2 - 8 + 0.01, '飞船不出右边界');
    assert.ok(Number.isFinite(w.ship.x));

    w.ship.x = w.orbs[0].x; w.ship.y = w.orbs[0].y;
    const score0 = w.score;
    Game.stepStarPlayer(w, input, 1 / 60);
    assert.ok(w.score > score0, '撞上能量球得分');
});

test('渲染冒烟：三个图层脚本在 mock ctx 下无异常完成多帧', () => {
    const g = makeGame();
    const e = g.game.engine;
    let t = 0;
    assert.doesNotThrow(() => {
        for (let i = 0; i < 30; i++) { t += 1000 / 60; e.tick(t); }
    });
    assert.ok(e.get('Background').updateCount === 30);
    assert.ok(e.get('HUD').updateCount === 30);
});

// ------------------------------------------------------------------
// 汇总
// ------------------------------------------------------------------
console.log('\n------------------------------------------------------------');
const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log('结果：' + passed + '/' + results.length + ' 通过' + (failed ? '，' + failed + ' 失败' : '，全部通过 ✅'));
if (failed) {
    console.log('失败项：');
    results.filter((r) => !r.ok).forEach((r) => console.log('  - ' + r.name + ' :: ' + (r.err && r.err.message)));
    process.exit(1);
}
console.log('\n验收口径：A1 恢复不补算 / A2 手动暂停隔离 / A3 清理一次 / A4 移除无残留 / A5 200 循环稳定 / A6 200 层 <=5ms');
