/*
 * Choppy2D 图层堆叠演示 —— 游戏逻辑与渲染（浏览器 / Node 双端共用）
 *
 * 浏览器：<script src="../choppy.js"></script><script src="game.js"></script>
 *         调用 ChoppyGame.createDemoGame({ canvases, inputTarget })
 * Node ：const { createDemoGame, ... } = require('./game/game.js')
 *         配合 mock canvas/ctx 与注入式 Choppy 做确定性验收。
 *
 * 本文件不直接依赖 DOM：所有绘制通过传入的 CanvasRenderingContext2D 完成，
 * 键盘输入通过可注入的 EventTarget 绑定，因此同一套游戏代码可被自动化测试驱动。
 */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('../choppy.js'));
    } else {
        // 浏览器经典脚本：choppy.js 把 Choppy/ChScene 类直接挂到全局，
        // 这里组装成与 CommonJS 导出同构的命名空间再传入工厂。
        root.ChoppyGame = factory({
            Choppy: root.Choppy,
            ChScene: root.ChScene,
            LAG_THRESHOLD_SECONDS: root.LAG_THRESHOLD_SECONDS
        });
    }
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this),
function (ChoppyLib) {
    'use strict';

    var Choppy = ChoppyLib && ChoppyLib.Choppy;

    var GAME_W = 960;
    var GAME_H = 600;

    // ------------------------------------------------------------------
    // 确定性随机（星空场景用，保证测试可复现）
    // ------------------------------------------------------------------
    function mulberry32(seed) {
        var a = seed >>> 0;
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            var t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // ------------------------------------------------------------------
    // 输入：方向键 / WASD -> 动作集合；可绑定任意 EventTarget（window 或 mock）
    // ------------------------------------------------------------------
    var CODE_MAP = {
        ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
        KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right'
    };
    var KEY_MAP = {
        arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
        w: 'up', s: 'down', a: 'left', d: 'right'
    };

    function actionForEvent(e) {
        if (e && e.code && CODE_MAP[e.code]) return CODE_MAP[e.code];
        var k = e && e.key ? String(e.key).toLowerCase() : '';
        return KEY_MAP[k] || null;
    }

    function createInput(target) {
        var held = { up: false, down: false, left: false, right: false };
        var attached = false;

        function onKeyDown(e) {
            var a = actionForEvent(e);
            if (a) {
                held[a] = true;
                if (e && typeof e.preventDefault === 'function' &&
                    (e.code === 'ArrowUp' || e.code === 'ArrowDown' ||
                     e.code === 'ArrowLeft' || e.code === 'ArrowRight' ||
                     (e.key && String(e.key).indexOf('Arrow') === 0))) {
                    e.preventDefault();
                }
            }
        }
        function onKeyUp(e) {
            var a = actionForEvent(e);
            if (a) held[a] = false;
        }
        function onBlur() {
            held.up = held.down = held.left = held.right = false;
        }

        return {
            held: held,
            isDown: function (a) { return !!held[a]; },
            /** 测试用：直接设置动作状态（等价于按住）。 */
            setAction: function (a, v) { if (a in held) held[a] = !!v; },
            releaseAll: onBlur,
            attach: function () {
                if (attached || !target || typeof target.addEventListener !== 'function') return;
                target.addEventListener('keydown', onKeyDown);
                target.addEventListener('keyup', onKeyUp);
                if (typeof target.addEventListener === 'function') {
                    target.addEventListener('blur', onBlur);
                }
                attached = true;
            },
            detach: function () {
                if (!attached || !target || typeof target.removeEventListener !== 'function') return;
                target.removeEventListener('keydown', onKeyDown);
                target.removeEventListener('keyup', onKeyUp);
                target.removeEventListener('blur', onBlur);
                attached = false;
            },
            _handlers: { keydown: onKeyDown, keyup: onKeyUp, blur: onBlur }
        };
    }

    // ------------------------------------------------------------------
    // 竞技场（场景 A）：墙体 + 金币 + 带碰撞的玩家
    // 坐标约定：player.x / player.y 为中心点；墙为 {x,y,w,h} 左上角矩形。
    // ------------------------------------------------------------------
    var ARENA_WALLS = [
        { x: 0, y: 0, w: GAME_W, h: 20, kind: 'border' },            // 上
        { x: 0, y: GAME_H - 20, w: GAME_W, h: 20, kind: 'border' }, // 下
        { x: 0, y: 0, w: 20, h: GAME_H, kind: 'border' },           // 左
        { x: GAME_W - 20, y: 0, w: 20, h: GAME_H, kind: 'border' }, // 右
        { x: 220, y: 140, w: 28, h: 200 },
        { x: 470, y: 90, w: 28, h: 220 },
        { x: 700, y: 300, w: 200, h: 28 },
        { x: 330, y: 420, w: 180, h: 28 },
        { x: 640, y: 120, w: 28, h: 150 }
    ];

    // 金币候选点（中心点，均位于墙体之外的开放区域）。
    var COIN_SPOTS = [
        { x: 90, y: 90 }, { x: 140, y: 300 }, { x: 200, y: 540 }, { x: 300, y: 250 },
        { x: 400, y: 120 }, { x: 560, y: 420 }, { x: 760, y: 220 }, { x: 880, y: 480 },
        { x: 600, y: 540 }, { x: 880, y: 90 }, { x: 250, y: 60 }, { x: 560, y: 60 }
    ];

    function createArenaWorld() {
        return {
            kind: 'arena',
            time: 0,
            score: 0,
            collected: 0,
            status: 'running', // running | complete
            player: { x: 120, y: 520, w: 30, h: 30, speed: 240, face: 1, moving: false },
            walls: ARENA_WALLS,
            coins: [0, 1, 2, 3, 4, 5].map(function (spotIndex, i) {
                var s = COIN_SPOTS[spotIndex];
                return { id: i, spot: spotIndex, x: s.x, y: s.y, r: 11, taken: false, flash: 0 };
            }),
            pickups: 0
        };
    }

    function overlapRect(cx, cy, w, h, r) {
        var hx = w / 2, hy = h / 2;
        return cx + hx > r.x && cx - hx < r.x + r.w &&
               cy + hy > r.y && cy - hy < r.y + r.h;
    }

    /** 单轴移动 + AABB 碰撞推离（分轴解算，杜绝穿透）。 */
    function moveAxis(p, dx, dy, walls) {
        p.x += dx;
        p.y += dy;
        var EPS = 0.01;
        for (var i = 0; i < walls.length; i++) {
            var w = walls[i];
            if (overlapRect(p.x, p.y, p.w, p.h, w)) {
                if (dx > 0) p.x = w.x - p.w / 2 - EPS;
                else if (dx < 0) p.x = w.x + w.w + p.w / 2 + EPS;
                if (dy > 0) p.y = w.y - p.h / 2 - EPS;
                else if (dy < 0) p.y = w.y + w.h + p.h / 2 + EPS;
            }
        }
        // 硬边界兜底（与边框墙等价，确保任何数值情况下都不出场）。
        p.x = Math.max(p.w / 2, Math.min(GAME_W - p.w / 2, p.x));
        p.y = Math.max(p.h / 2, Math.min(GAME_H - p.h / 2, p.y));
    }

    function spotOccupied(world, spotIndex, exceptCoin) {
        var s = COIN_SPOTS[spotIndex];
        return world.coins.some(function (c) {
            return c !== exceptCoin && !c.taken && c.spot === spotIndex;
        }) || ARENA_WALLS.some(function (w) {
            return overlapRect(s.x, s.y, 24, 24, w);
        });
    }

    /** 推进竞技场世界。dt 为本次实际执行帧的秒数（卡顿帧在引擎层被跳过，不会进入）。 */
    function stepArena(world, input, dt) {
        world.time += dt;
        if (world.status === 'complete') return;

        var p = world.player;
        var dx = (input.isDown('right') ? 1 : 0) - (input.isDown('left') ? 1 : 0);
        var dy = (input.isDown('down') ? 1 : 0) - (input.isDown('up') ? 1 : 0);
        p.moving = !!(dx || dy);
        if (dx !== 0) p.face = dx > 0 ? 1 : -1;

        if (dx !== 0 && dy !== 0) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
        // 防御性步长上限：即便调用方传入异常大 dt，单帧位移也不会越过最薄墙体。
        var maxStep = 24; // 像素
        var sx = dx * p.speed * dt;
        var sy = dy * p.speed * dt;
        if (Math.abs(sx) > maxStep) sx = Math.sign(sx) * maxStep;
        if (Math.abs(sy) > maxStep) sy = Math.sign(sy) * maxStep;

        moveAxis(p, sx, 0, world.walls);
        moveAxis(p, 0, sy, world.walls);

        // 金币拾取（圆形近似用 AABB；taken 标志保证每枚只计一次）。
        for (var i = 0; i < world.coins.length; i++) {
            var c = world.coins[i];
            if (c.taken) continue;
            if (overlapRect(p.x, p.y, p.w, p.h, { x: c.x - c.r, y: c.y - c.r, w: c.r * 2, h: c.r * 2 })) {
                c.taken = true;
                c.flash = 0.25;
                world.score += 10;
                world.collected += 1;
                world.pickups += 1;

                // 循环迁移到下一个未被占用的候选点，演示可持续进行（确定性）。
                var next = c.spot;
                for (var k = 1; k <= COIN_SPOTS.length; k++) {
                    var candidate = (c.spot + k) % COIN_SPOTS.length;
                    if (!spotOccupied(world, candidate, c)) { next = candidate; break; }
                }
                c.spot = next;
                c.x = COIN_SPOTS[next].x;
                c.y = COIN_SPOTS[next].y;
                c.taken = false; // 迁移后立即重新可用（位置已变，本次拾取已结算）
            }
            if (c.flash > 0) c.flash -= dt;
        }
    }

    // ------------------------------------------------------------------
    // 星空场景（场景 B）：背景星层 + 飞船收集能量球 + HUD
    // ------------------------------------------------------------------
    function createStarWorld() {
        var rnd = mulberry32(20261209);
        var stars = [];
        for (var i = 0; i < 46; i++) {
            stars.push({
                x: rnd() * GAME_W, y: rnd() * GAME_H,
                r: 0.6 + rnd() * 1.8, speed: 30 + rnd() * 130, tw: rnd() * Math.PI * 2
            });
        }
        var orbs = [];
        for (var j = 0; j < 5; j++) {
            orbs.push({ x: 80 + rnd() * (GAME_W - 160), y: 80 + rnd() * (GAME_H - 200), r: 10, phase: rnd() * 6 });
        }
        return {
            kind: 'star', time: 0, score: 0, collected: 0, status: 'running',
            stars: stars, orbs: orbs,
            ship: { x: GAME_W / 2, y: GAME_H - 90, w: 30, h: 34, speed: 300, moving: false, tilt: 0 }
        };
    }

    function stepStarBackground(world, dt) {
        world.time += dt;
        for (var i = 0; i < world.stars.length; i++) {
            var s = world.stars[i];
            s.y += s.speed * dt;
            s.tw += dt * 4;
            if (s.y > GAME_H + 2) { s.y = -2; s.x = (s.x + 137) % GAME_W; }
        }
    }

    function stepStarPlayer(world, input, dt) {
        var ship = world.ship;
        var dx = (input.isDown('right') ? 1 : 0) - (input.isDown('left') ? 1 : 0);
        var dy = (input.isDown('down') ? 1 : 0) - (input.isDown('up') ? 1 : 0);
        ship.moving = !!(dx || dy);
        if (dx !== 0 && dy !== 0) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
        var maxStep = 26;
        var sx = dx * ship.speed * dt, sy = dy * ship.speed * dt;
        if (Math.abs(sx) > maxStep) sx = Math.sign(sx) * maxStep;
        if (Math.abs(sy) > maxStep) sy = Math.sign(sy) * maxStep;
        ship.x = Math.max(ship.w / 2 + 8, Math.min(GAME_W - ship.w / 2 - 8, ship.x + sx));
        ship.y = Math.max(ship.h / 2 + 8, Math.min(GAME_H - ship.h / 2 - 8, ship.y + sy));
        ship.tilt += ((dx * 0.35) - ship.tilt) * Math.min(1, dt * 10);

        for (var i = 0; i < world.orbs.length; i++) {
            var o = world.orbs[i];
            o.phase += dt * 3;
            if (overlapRect(ship.x, ship.y, ship.w, ship.h, { x: o.x - o.r, y: o.y - o.r, w: o.r * 2, h: o.r * 2 })) {
                world.score += 5;
                world.collected += 1;
                o.x = 60 + Math.random() * (GAME_W - 120);
                o.y = 70 + Math.random() * (GAME_H - 220);
            }
        }
    }

    // ------------------------------------------------------------------
    // 渲染（纯函数；mock ctx 下所有调用均为 no-op，不影响逻辑测试）
    // ------------------------------------------------------------------
    function clear(ctx) {
        ctx.clearRect(0, 0, GAME_W, GAME_H);
    }

    function drawArenaBackground(ctx, time, world) {
        clear(ctx);
        var g = ctx.createLinearGradient ? ctx.createLinearGradient(0, 0, 0, GAME_H) : null;
        if (g) {
            g.addColorStop(0, '#10182b');
            g.addColorStop(1, '#1b2a4a');
            ctx.fillStyle = g;
        } else { ctx.fillStyle = '#142038'; }
        ctx.fillRect(0, 0, GAME_W, GAME_H);

        // 滚动网格（随时间缓慢平移，体现背景层在持续运行）。
        var grid = 40;
        var off = (time * 18) % grid;
        ctx.strokeStyle = 'rgba(120,170,255,0.10)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (var x = -off; x <= GAME_W; x += grid) { ctx.moveTo(x, 0); ctx.lineTo(x, GAME_H); }
        for (var y = -off; y <= GAME_H; y += grid) { ctx.moveTo(0, y); ctx.lineTo(GAME_W, y); }
        ctx.stroke();

        // 墙体
        for (var i = 0; i < world.walls.length; i++) {
            var w = world.walls[i];
            ctx.fillStyle = w.kind === 'border' ? '#2c3e66' : '#3d5a8f';
            ctx.fillRect(w.x, w.y, w.w, w.h);
            ctx.strokeStyle = 'rgba(150,200,255,0.55)';
            ctx.lineWidth = 2;
            ctx.strokeRect(w.x + 1, w.y + 1, w.w - 2, w.h - 2);
        }
    }

    function drawCoin(ctx, c, time) {
        var pulse = 1 + Math.sin(time * 5 + c.id) * 0.08;
        var r = c.r * pulse;
        ctx.save && ctx.save();
        ctx.beginPath();
        ctx.arc(c.x, c.y, r + 4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,209,74,0.18)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        var grad = ctx.createRadialGradient ? ctx.createRadialGradient(c.x - 3, c.y - 3, 1, c.x, c.y, r) : null;
        if (grad) { grad.addColorStop(0, '#ffe98a'); grad.addColorStop(1, '#f5a623'); ctx.fillStyle = grad; }
        else ctx.fillStyle = '#ffd14a';
        ctx.fill();
        ctx.strokeStyle = '#fff3c4'; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore && ctx.restore();
    }

    function drawPlayer(ctx, p, time) {
        ctx.save && ctx.save();
        ctx.translate(p.x, p.y);
        // 阴影
        ctx.beginPath();
        ctx.ellipse ? ctx.ellipse(0, p.h / 2 + 6, p.w * 0.55, 5, 0, 0, Math.PI * 2) : ctx.arc(0, p.h / 2 + 6, 8, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();

        var bob = p.moving ? Math.sin(time * 14) * 1.5 : 0;
        ctx.translate(0, bob);
        ctx.fillStyle = '#38e1c6';
        ctx.strokeStyle = '#d7fff7'; ctx.lineWidth = 2;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(-p.w / 2, -p.h / 2, p.w, p.h, 7);
        else ctx.rect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.fill(); ctx.stroke();
        // 眼睛（朝向）
        ctx.fillStyle = '#0b2233';
        var ex = p.face * 5;
        ctx.beginPath(); ctx.arc(ex - 4, -3, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(ex + 6, -3, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.restore && ctx.restore();
    }

    function drawArenaPlayer(ctx, world, time) {
        clear(ctx); // 玩家层是独立画布，每帧自清
        for (var i = 0; i < world.coins.length; i++) drawCoin(ctx, world.coins[i], time);
        drawPlayer(ctx, world.player, time);
    }

    function drawStarBackground(ctx, world) {
        clear(ctx);
        ctx.fillStyle = '#070b18';
        ctx.fillRect(0, 0, GAME_W, GAME_H);
        for (var i = 0; i < world.stars.length; i++) {
            var s = world.stars[i];
            var a = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(s.tw));
            ctx.globalAlpha = a;
            ctx.fillStyle = '#cfe6ff';
            ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    function drawStarPlayer(ctx, world, time) {
        clear(ctx);
        for (var i = 0; i < world.orbs.length; i++) {
            var o = world.orbs[i];
            var r = o.r * (1 + Math.sin(o.phase) * 0.15);
            ctx.beginPath(); ctx.arc(o.x, o.y, r + 5, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(170,120,255,0.20)'; ctx.fill();
            ctx.beginPath(); ctx.arc(o.x, o.y, r, 0, Math.PI * 2);
            ctx.fillStyle = '#b78bff'; ctx.fill();
            ctx.strokeStyle = '#ecdfff'; ctx.lineWidth = 2; ctx.stroke();
        }
        // 飞船
        var ship = world.ship;
        ctx.save && ctx.save();
        ctx.translate(ship.x, ship.y);
        ctx.rotate(ship.tilt);
        ctx.beginPath();
        ctx.moveTo(0, -ship.h / 2);
        ctx.lineTo(ship.w / 2, ship.h / 2);
        ctx.lineTo(0, ship.h / 3);
        ctx.lineTo(-ship.w / 2, ship.h / 2);
        ctx.closePath();
        ctx.fillStyle = '#7db4ff'; ctx.fill();
        ctx.strokeStyle = '#eaf3ff'; ctx.lineWidth = 2; ctx.stroke();
        // 尾焰
        var flame = 8 + Math.sin(time * 30) * 3 + (ship.moving ? 6 : 0);
        ctx.beginPath();
        ctx.moveTo(-6, ship.h / 3); ctx.lineTo(0, ship.h / 2 + flame); ctx.lineTo(6, ship.h / 3);
        ctx.closePath();
        ctx.fillStyle = '#ffb347'; ctx.fill();
        ctx.restore && ctx.restore();
    }

    function drawHud(ctx, api) {
        clear(ctx);
        var engine = api.engine;
        var world = api.world;
        var snaps = engine.snapshots();
        var byName = {};
        snaps.forEach(function (s) { byName[s.name] = s; });

        // 顶部信息条
        ctx.fillStyle = 'rgba(8,14,28,0.72)';
        ctx.fillRect(0, 0, GAME_W, 58);
        ctx.strokeStyle = 'rgba(120,170,255,0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, 58); ctx.lineTo(GAME_W, 58); ctx.stroke();

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = '#ffd14a';
        ctx.fillText('分数 ' + world.score, 22, 30);
        ctx.font = '15px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = '#9fd0ff';
        var sceneLabel = api.sceneName === 'arena' ? '场景 A · 金币竞技场' : '场景 B · 星空巡航';
        ctx.fillText(sceneLabel + '   收集 ' + world.collected, 150, 30);

        // 状态徽章（玩家层为口径）
        var p = byName['Player'];
        var statusText, statusColor;
        if (p && p.manualPaused) { statusText = '● 手动暂停'; statusColor = '#ff9f43'; }
        else if (p && p.clampSuspended) { statusText = '● 卡顿保护中'; statusColor = '#ff6b6b'; }
        else if (!engine.running) { statusText = '● 帧循环已停止'; statusColor = '#9aa5b1'; }
        else { statusText = '● 运行中'; statusColor = '#3ddc97'; }
        ctx.font = 'bold 17px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = statusColor;
        ctx.fillText(statusText, 360, 30);

        // 右侧：核心图层状态点（Perf-* 压测图层只计入底部计数，不挤占 HUD）
        ctx.textAlign = 'right';
        ctx.font = '13px "Segoe UI", system-ui, sans-serif';
        var coreSnaps = snaps.filter(function (s) {
            return s.name === 'Background' || s.name === 'Player' ||
                   s.name === 'HUD' || s.name === 'Probe';
        });
        var rx = GAME_W - 20;
        for (var ci = 0; ci < coreSnaps.length; ci++) {
            var cs = coreSnaps[ci];
            var ccolor = cs.destroyed ? '#6b7280' : (cs.manualPaused ? '#ff9f43' : (cs.clampSuspended ? '#ff6b6b' : '#3ddc97'));
            ctx.fillStyle = ccolor;
            ctx.beginPath(); ctx.arc(rx - 8, 22, 5, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#dce8ff';
            var clabel = cs.name + (cs.manualPaused ? '·暂停' : (cs.clampSuspended ? '·保护' : ''));
            ctx.fillText(clabel, rx - 18, 22);
            rx -= 128;
        }

        // 底部提示条
        ctx.fillStyle = 'rgba(8,14,28,0.66)';
        ctx.fillRect(0, GAME_H - 34, GAME_W, 34);
        ctx.textAlign = 'left';
        ctx.font = '14px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = '#bcd3f5';
        ctx.fillText('方向键 / WASD 移动   P 暂停玩家层   L 注入卡顿   S 切换场景   R 重新开始', 18, GAME_H - 17);
        ctx.textAlign = 'right';
        var lagTotal = engine.totalLagFrames;
        ctx.fillStyle = lagTotal > 0 ? '#ff8787' : '#8fb4e8';
        ctx.fillText('帧 ' + engine.frameCount + ' · 卡顿帧 ' + lagTotal +
            ' · 恢复 ' + (p ? p.resumeEvents : 0) + ' 次 · 图层 ' + engine.layerCount,
            GAME_W - 18, GAME_H - 17);

        // 中央遮罩提示
        if (p && p.manualPaused) {
            ctx.fillStyle = 'rgba(5,10,20,0.45)';
            ctx.fillRect(0, 58, GAME_W, GAME_H - 92);
            ctx.textAlign = 'center';
            ctx.font = 'bold 40px "Segoe UI", system-ui, sans-serif';
            ctx.fillStyle = '#ffd9a8';
            ctx.fillText('玩家层已手动暂停', GAME_W / 2, GAME_H / 2 - 10);
            ctx.font = '18px "Segoe UI", system-ui, sans-serif';
            ctx.fillStyle = '#cfe0ff';
            ctx.fillText('卡顿不会唤醒它 —— 按 P 或点击“继续玩家层”恢复', GAME_W / 2, GAME_H / 2 + 30);
        } else if (p && p.clampSuspended) {
            ctx.textAlign = 'center';
            ctx.font = 'bold 30px "Segoe UI", system-ui, sans-serif';
            ctx.fillStyle = '#ffb3b3';
            ctx.fillText('检测到 >100ms 卡顿，临时保护中（不补算时间）…', GAME_W / 2, 110);
        }
    }

    // ------------------------------------------------------------------
    // 演示装配：把三套图层脚本挂到 Choppy 导演上
    // ------------------------------------------------------------------
    function getCtx(canvas) {
        if (!canvas || typeof canvas.getContext !== 'function') return null;
        return canvas.getContext('2d');
    }

    function createDemoGame(opts) {
        opts = opts || {};
        var EngineCtor = opts.Choppy || Choppy;
        if (!EngineCtor) throw new Error('Choppy engine not provided (load choppy.js first)');

        var canvases = opts.canvases || {};
        var engine = opts.engine || new EngineCtor(opts.engineOptions || {});
        var input = createInput(opts.inputTarget || (typeof window !== 'undefined' ? window : null));
        input.attach();

        // 首次装配用 addLayer（保持 Background→Player→HUD 的堆叠顺序）；
        // 之后场景切换用 changeLayer 在同一槽位重绑（旧清理一次、新初始化一次）。
        function bindLayer(name, scene, init, end) {
            if (engine.get(name)) engine.changeLayer(name, scene, init, end);
            else engine.addLayer(scene, name, init, end);
        }

        var api = {
            engine: engine,
            input: input,
            canvases: canvases,
            walls: ARENA_WALLS,
            sceneName: 'arena',
            world: createArenaWorld(),
            trace: [],          // 玩家位置轨迹（浏览器探针分析瞬移用）
            probeLayer: null,
            perfLayerNames: [],
            destroyed: false,

            /** 真实主线程忙等注入一次卡顿（>100ms 单帧）。 */
            injectLag: function (ms) {
                ms = ms || 160;
                var start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                var nowFn = (typeof performance !== 'undefined' && performance.now) ? function () { return performance.now(); } : Date.now;
                while (nowFn() - start < ms) { /* 同步阻塞，制造真实长帧 */ }
                return { injectedMs: ms, at: start };
            },

            togglePause: function (layerName) {
                var layer = engine.get(layerName || 'Player');
                if (!layer) return null;
                if (layer.manualPaused) layer.run(); else layer.pause();
                return layer.snapshot();
            },

            setLayerPaused: function (layerName, paused) {
                var layer = engine.get(layerName);
                if (!layer) return null;
                if (paused) layer.pause(); else layer.run();
                return layer.snapshot();
            },

            resetGame: function () {
                api.world = api.sceneName === 'arena' ? createArenaWorld() : createStarWorld();
                api.trace.length = 0;
                return api.world;
            },

            /** 切换场景：三个图层全部重绑，旧清理各一次、新初始化各一次。 */
            switchScene: function (kind) {
                if (kind !== 'arena' && kind !== 'star') throw new Error('unknown scene: ' + kind);
                api.sceneName = kind;
                api.world = kind === 'arena' ? createArenaWorld() : createStarWorld();
                api.trace.length = 0;

                var bgCanvas = canvases.background, playerCanvas = canvases.player, hudCanvas = canvases.hud;
                var bgCtx = getCtx(bgCanvas), playerCtx = getCtx(playerCanvas), hudCtx = getCtx(hudCanvas);

                // 统一设置画布内部分辨率（CSS 负责显示尺寸）。
                [bgCanvas, playerCanvas, hudCanvas].forEach(function (c) {
                    if (c) { c.width = GAME_W; c.height = GAME_H; }
                });

                if (kind === 'arena') {
                    bindLayer('Background',
                        function (self, dt) {
                            self.clock = (self.clock || 0) + dt;
                            if (bgCtx) drawArenaBackground(bgCtx, self.clock, api.world);
                        },
                        function (self) { self.clock = 0; },
                        function () { /* 画布为持久 DOM，无需销毁 */ });
                    bindLayer('Player',
                        function (self, dt) {
                            self.clock = (self.clock || 0) + dt;
                            stepArena(api.world, input, dt);
                            if (playerCtx) drawArenaPlayer(playerCtx, api.world, self.clock);
                            api._tracePush(dt);
                        },
                        function (self) { self.clock = 0; },
                        function () { });
                    bindLayer('HUD',
                        function (self, dt) { if (hudCtx) drawHud(hudCtx, api); },
                        function () { },
                        function () { });
                } else {
                    bindLayer('Background',
                        function (self, dt) {
                            stepStarBackground(api.world, dt);
                            if (bgCtx) drawStarBackground(bgCtx, api.world);
                        },
                        function () { },
                        function () { });
                    bindLayer('Player',
                        function (self, dt) {
                            self.clock = (self.clock || 0) + dt;
                            stepStarPlayer(api.world, input, dt);
                            if (playerCtx) drawStarPlayer(playerCtx, api.world, self.clock);
                            api._tracePush(dt);
                        },
                        function (self) { self.clock = 0; },
                        function () { });
                    bindLayer('HUD',
                        function (self, dt) { if (hudCtx) drawHud(hudCtx, api); },
                        function () { },
                        function () { });
                }
                return api.stats();
            },

            _tracePush: function (dt) {
                var w = api.world;
                var p = w.player || w.ship;
                api.trace.push({ f: engine.frameCount, x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, dt: dt });
                if (api.trace.length > 1200) api.trace.splice(0, api.trace.length - 1200);
            },

            /** 添加带计数与受管定时器的探针图层（A4 用）。 */
            addProbeLayer: function () {
                var layer = engine.addLayer(
                    function (self) {
                        self.probeUpdates = (self.probeUpdates || 0) + 1;
                    },
                    'Probe',
                    function (self) {
                        self.probeInits = (self.probeInits || 0) + 1;
                        self.timer = self.every(40, function () {
                            self.probeTimers = (self.probeTimers || 0) + 1;
                        });
                    },
                    function (self) {
                        self.probeEnds = (self.probeEnds || 0) + 1;
                    });
                api.probeLayer = layer;
                return layer.snapshot();
            },

            removeProbeLayer: function () {
                if (!api.probeLayer) return null;
                var snap = api.probeLayer.snapshot();
                engine.removeLayer('Probe');
                api.probeLayer = null;
                return snap;
            },

            /** 添加 n 个轻量图层（A6 性能规模用）。 */
            addPerfLayers: function (n) {
                n = n || 200;
                for (var i = 0; i < n; i++) {
                    (function (idx) {
                        var name = 'Perf-' + idx;
                        api.perfLayerNames.push(name);
                        engine.addLayer(function (self, dt) {
                            self.ticks = (self.ticks || 0) + 1;
                            self.x = (self.x || 0) + 10 * dt;
                        }, name, function (self) { self.x = 0; }, function () { }, { clampPause: false });
                    })(i);
                }
                return engine.layerCount;
            },

            removePerfLayers: function () {
                api.perfLayerNames.forEach(function (name) { engine.removeLayer(name); });
                api.perfLayerNames = [];
                return engine.layerCount;
            },

            /**
             * 单帧更新耗时测量（A6 的浏览器口径）：
             * 临时停掉真实 rAF 链，保证计时期间时间基准不被并发帧干扰；
             * 若 n>0 且尚无数压测层则临时添加 n 个轻量图层；
             * 预热后测量 frames 次 tick（固定 16.7ms 虚拟步长），结束后恢复帧链。
             * 返回 avg/p95/max（毫秒）。
             */
            measureUpdateMs: function (n, frames) {
                n = n || 200;
                frames = frames || 300;
                var added = 0;
                if (api.perfLayerNames.length === 0) { api.addPerfLayers(n); added = n; }
                var wasRunning = engine.running;
                if (wasRunning) engine.stop();

                var t = 1000000;
                var stepMs = 1000 / 60;
                for (var w = 0; w < 30; w++) { t += stepMs; engine.tick(t); }

                var samples = [];
                var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                for (var i = 0; i < frames; i++) {
                    t += stepMs;
                    var a = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                    engine.tick(t);
                    var b = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                    samples.push(b - a);
                }
                var total = (typeof performance !== 'undefined' && performance.now) ? performance.now() - t0 : 0;

                samples.sort(function (x, y) { return x - y; });
                var sum = samples.reduce(function (a, b) { return a + b; }, 0);
                var result = {
                    layers: engine.layerCount,
                    frames: frames,
                    avgMs: sum / frames,
                    p95Ms: samples[Math.floor(frames * 0.95)] || samples[frames - 1],
                    maxMs: samples[samples.length - 1],
                    totalMs: total
                };

                if (added) api.removePerfLayers();
                if (wasRunning) engine.play();
                return result;
            },

            stats: function () {
                return {
                    scene: api.sceneName,
                    running: engine.running,
                    layerCount: engine.layerCount,
                    frameCount: engine.frameCount,
                    totalLagFrames: engine.totalLagFrames,
                    layers: engine.snapshots(),
                    world: {
                        score: api.world.score,
                        collected: api.world.collected,
                        status: api.world.status,
                        player: api.world.player || api.world.ship
                    },
                    traceLen: api.trace.length
                };
            },

            destroy: function () {
                if (api.destroyed) return;
                api.destroyed = true;
                input.detach();
                engine.stop();
            }
        };

        // 初始装配场景 A 的三个图层。
        api.switchScene('arena');
        return api;
    }

    return {
        GAME_W: GAME_W,
        GAME_H: GAME_H,
        LAG_THRESHOLD_SECONDS: ChoppyLib.LAG_THRESHOLD_SECONDS || 0.1,
        createInput: createInput,
        createDemoGame: createDemoGame,
        createArenaWorld: createArenaWorld,
        createStarWorld: createStarWorld,
        stepArena: stepArena,
        stepStarBackground: stepStarBackground,
        stepStarPlayer: stepStarPlayer,
        moveAxis: moveAxis,
        ARENA_WALLS: ARENA_WALLS,
        COIN_SPOTS: COIN_SPOTS,
        drawArenaBackground: drawArenaBackground,
        drawArenaPlayer: drawArenaPlayer,
        drawHud: drawHud
    };
});
