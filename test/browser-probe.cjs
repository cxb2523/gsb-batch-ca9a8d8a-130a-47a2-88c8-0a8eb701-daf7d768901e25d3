/*
 * 真实浏览器验收探针（零第三方依赖，仅用 Node 内置 http / WebSocket）。
 *
 * 流程：启动本机 Edge/Chrome 无头模式 -> 起静态服务器 -> CDP 连接 ->
 * 在新文档注入 rAF 计数包装 -> 打开 index.html -> 在页面内执行 A1–A6 场景
 * （含真实主线程忙等卡顿注入、合成方向键、暂停/切场景/移除图层/200 循环/200 层计时）。
 *
 * 运行：node test/browser-probe.cjs
 * 环境变量：BROWSER_BIN 指定浏览器可执行文件；BROWSER_CYCLES 调整 A5 循环数（默认 24，
 *           验收 A5 的 200 次口径由 test/run-checks.cjs 确定性覆盖；可设 BROWSER_CYCLES=200）。
 * 退出码非 0 表示有验收项失败。
 */

'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { startServer } = require('./serve.cjs');

const CYCLES = Number(process.env.BROWSER_CYCLES || 24);
const REPO_ROOT = path.join(__dirname, '..');

function findBrowsers() {
    if (process.env.BROWSER_BIN && fs.existsSync(process.env.BROWSER_BIN)) return [process.env.BROWSER_BIN];
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    return candidates.filter((p) => fs.existsSync(p));
}

function killTree(pid) {
    try {
        const taskkill = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe') : 'taskkill';
        spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch (_) { try { process.kill(pid); } catch (_) {} }
}

function httpJson(url) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
        });
        req.on('error', reject);
        req.setTimeout(5000, () => req.destroy(new Error('CDP http timeout')));
    });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

class CDP {
    constructor(wsUrl) {
        this.ws = new WebSocket(wsUrl);
        this.nextId = 1;
        this.pending = new Map();
        this.eventWaiters = [];
        this.exceptions = [];
        this.ready = new Promise((resolve, reject) => {
            this.ws.addEventListener('open', () => resolve());
            this.ws.addEventListener('error', (e) => reject(new Error('WebSocket error: ' + (e.message || ''))));
        });
        this.ws.addEventListener('message', (ev) => {
            let msg;
            try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString()); }
            catch (_) { return; }
            if (msg.id) {
                const p = this.pending.get(msg.id);
                if (!p) return;
                this.pending.delete(msg.id);
                if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                else p.resolve(msg.result);
            } else if (msg.method) {
                if (msg.method === 'Runtime.exceptionThrown') {
                    this.exceptions.push(msg.params.exceptionDetails &&
                        (msg.params.exceptionDetails.text ||
                         msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description));
                }
                for (const w of this.eventWaiters) {
                    if (w.method === msg.method) { this.eventWaiters.splice(this.eventWaiters.indexOf(w), 1); w.resolve(msg.params); }
                }
            }
        });
    }
    send(method, params) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
    }
    waitEvent(method, timeoutMs) {
        return new Promise((resolve, reject) => {
            const w = { method, resolve };
            const timer = setTimeout(() => {
                this.eventWaiters.splice(this.eventWaiters.indexOf(w), 1);
                reject(new Error('等待 CDP 事件超时: ' + method));
            }, timeoutMs);
            w.resolve = (p) => { clearTimeout(timer); resolve(p); };
            this.eventWaiters.push(w);
        });
    }
    async eval(expression) {
        const r = await this.send('Runtime.evaluate', {
            expression, awaitPromise: true, returnByValue: true, userGesture: true
        });
        if (r.exceptionDetails) {
            const d = r.exceptionDetails;
            throw new Error('页面脚本异常: ' + (d.text || '') + ' ' +
                (d.exception && d.exception.description ? d.exception.description : ''));
        }
        return r.result ? r.result.value : undefined;
    }
    close() { try { this.ws.close(); } catch (_) {} }
}

const RAF_INIT_SCRIPT = `
window.__rafStats = { scheduled: 0, fired: 0, cancelled: 0, pending: new Set() };
window.__pageErrors = [];
window.addEventListener('error', function (e) {
    window.__pageErrors.push(String(e.message || e.error || 'error'));
});
window.addEventListener('unhandledrejection', function (e) {
    window.__pageErrors.push('rejection: ' + String(e.reason && (e.reason.stack || e.reason.message || e.reason)));
});
(function () {
    var origRaf = window.requestAnimationFrame.bind(window);
    var origCancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = function (cb) {
        window.__rafStats.scheduled++;
        var id = origRaf(function (ts) {
            window.__rafStats.fired++;
            window.__rafStats.pending.delete(id);
            try { cb(ts); } catch (err) { window.__pageErrors.push('raf: ' + (err && err.stack || err)); throw err; }
        });
        window.__rafStats.pending.add(id);
        return id;
    };
    window.cancelAnimationFrame = function (id) {
        if (window.__rafStats.pending.delete(id)) window.__rafStats.cancelled++;
        return origCancel(id);
    };
})();
`;

// 页面内执行的完整验收场景（返回可序列化报告）。
function pageScenario(cycles) {
    return `(async function () {
        var CYCLES = ${cycles};
        var R = { checks: {}, pageErrors: window.__pageErrors.slice(),
                  raf: { scheduled: window.__rafStats.scheduled, fired: window.__rafStats.fired,
                         pending: window.__rafStats.pending.size },
                  ua: navigator.userAgent };
        var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
        var G = window.__GAME__;
        var byName = function (n) { return G.engine.get(n); };
        var key = function (type, code, k) {
            window.dispatchEvent(new KeyboardEvent(type, { code: code, key: k, bubbles: true, cancelable: true }));
        };
        function wallOverlap(p) {
            if (!G.walls) return false;
            for (var i = 0; i < G.walls.length; i++) {
                var w = G.walls[i];
                if (p.x + p.w/2 > w.x && p.x - p.w/2 < w.x + w.w &&
                    p.y + p.h/2 > w.y && p.y - p.h/2 < w.y + w.h) return w;
            }
            return null;
        }
        try {
            R.checks.ready = { hasGame: !!G, layerCount: G.engine.layerCount, running: G.engine.running };

            // ---- A1：真实按键移动 + 真实主线程卡顿注入 + 轨迹瞬移分析 ----
            key('keydown', 'ArrowRight', 'ArrowRight');
            await sleep(350);
            var xHeld = G.world.player.x;
            key('keyup', 'ArrowRight', 'ArrowRight');
            var traceStart = G.trace.length;
            G.injectLag(200);
            await sleep(750);
            var P = byName('Player');
            var trace = G.trace.slice(traceStart);
            var maxDelta = 0, prev = null;
            trace.forEach(function (s) {
                if (prev !== null) maxDelta = Math.max(maxDelta, Math.abs(s.x - prev));
                prev = s.x;
            });
            R.checks.A1 = {
                movedSinceSpawnPx: Math.round((xHeld - 120) * 100) / 100,
                xAtHold: Math.round(xHeld * 100) / 100,
                xAfter: Math.round(G.world.player.x * 100) / 100,
                traceSamples: trace.length, maxTraceDelta: Math.round(maxDelta * 100) / 100,
                lagFrames: P.lagFrames, suspendEvents: P.suspendEvents, resumeEvents: P.resumeEvents,
                manualPaused: P.manualPaused, active: P.active,
                wallOverlap: wallOverlap(G.world.player)
            };

            // ---- A2：手动暂停隔离 ----
            G.setLayerPaused('Player', true);
            var P2 = byName('Player');
            var upd0 = P2.updateCount, x0 = G.world.player.x;
            key('keydown', 'ArrowRight', 'ArrowRight');
            await sleep(300);
            G.injectLag(180);
            await sleep(600);
            key('keyup', 'ArrowRight', 'ArrowRight');
            var snapPaused = P2.snapshot();
            var upd1 = P2.updateCount, x1 = G.world.player.x;
            G.setLayerPaused('Player', false);
            key('keydown', 'ArrowRight', 'ArrowRight');
            await sleep(420);
            key('keyup', 'ArrowRight', 'ArrowRight');
            R.checks.A2 = {
                manualPausedAfterLag: snapPaused.manualPaused, activeWhilePaused: snapPaused.active,
                updatesFrozen: upd1 === upd0, xFrozen: x1 === x0,
                upd0: upd0, upd1: upd1,
                resumedUpdates: P2.updateCount > upd1,
                resumedMovePx: Math.round((G.world.player.x - x1) * 100) / 100
            };

            // ---- A3：两次场景切换的 init/end 配对 ----
            var cnt = function () {
                return ['Background','Player','HUD'].map(function (n) {
                    var l = byName(n); return { name: n, init: l.initCount, end: l.endCount };
                });
            };
            var c0 = cnt();
            G.switchScene('star'); await sleep(450);
            var c1 = cnt();
            G.switchScene('arena'); await sleep(450);
            var c2 = cnt();
            R.checks.A3 = { c0: c0, c1: c1, c2: c2, scene: G.sceneName, worldKind: G.world.kind };

            // ---- A4：探针图层移除后冻结 + 定时器/回调清理 ----
            G.addProbeLayer();
            var probe = G.probeLayer;
            await sleep(300);
            var uAt = probe.updateCount, timersAt = probe._timers.size;
            var removedSnap = G.removeProbeLayer();
            var destroyed = probe.destroyed, timersAfter = probe._timers.size, endCount = probe.endCount;
            await sleep(350);
            R.checks.A4 = {
                updatesAtRemove: uAt, timersAt: timersAt, removedName: removedSnap.name,
                destroyed: destroyed, timersAfter: timersAfter, endCount: endCount,
                updatesAfterWait: probe.updateCount, frozen: probe.updateCount === uAt,
                layerCount: G.engine.layerCount, rafPending: window.__rafStats.pending.size
            };

            // ---- A5：CYCLES 次卡顿/恢复循环（与 Node 套件同口径的确定性 tick 驱动，
            //      保证每次循环恰好一个 >100ms 卡顿帧；另加少量真实忙等卡顿佐证真机路径）----
            var eng = G.engine;
            var P5 = byName('Player');
            var susp0 = P5.suspendEvents, res0 = P5.resumeEvents, lag0 = eng.totalLagFrames;
            var mem0 = performance.memory ? performance.memory.usedJSHeapSize : 0;
            var wasRunning = eng.running;
            eng.stop();
            eng.lastTime = null;
            var vt = 1000000;
            for (var ci = 0; ci < CYCLES; ci++) {
                vt += 1000 / 60; eng.tick(vt);   // 正常帧
                vt += 250; eng.tick(vt);        // >100ms 卡顿帧（保护跳过）
                vt += 1000 / 60; eng.tick(vt);  // 自动恢复帧
                vt += 1000 / 60; eng.tick(vt);  // 正常帧
            }
            var detSuspendDelta = P5.suspendEvents - susp0;
            var detResumeDelta = P5.resumeEvents - res0;
            var detLagDelta = eng.totalLagFrames - lag0;
            var mem1 = performance.memory ? performance.memory.usedJSHeapSize : 0;
            if (wasRunning) eng.play();
            await sleep(400); // 让真实 rAF 链跑若干帧

            // 少量真实主线程忙等卡顿（真机注入路径，不做精确计数断言）。
            var realStalls = 5;
            for (var rs = 0; rs < realStalls; rs++) { G.injectLag(150); await sleep(60); }
            await sleep(300);

            R.checks.A5 = {
                cycles: CYCLES, deterministic: true, realStalls: realStalls,
                layerCount: eng.layerCount,
                detLagDelta: detLagDelta, detSuspendDelta: detSuspendDelta, detResumeDelta: detResumeDelta,
                rafPending: window.__rafStats.pending.size,
                rafScheduled: window.__rafStats.scheduled,
                rafFired: window.__rafStats.fired,
                rafCancelled: window.__rafStats.cancelled,
                playerManualPaused: P5.manualPaused, playerActive: P5.active,
                engineRunning: eng.running,
                mem0: mem0, mem1: mem1, memRatio: mem0 ? Math.round(mem1 / mem0 * 1000) / 1000 : null
            };

            // ---- A6：浏览器内 200 图层单帧计时 ----
            R.checks.A6 = G.measureUpdateMs(200, 300);

            R.rafFinal = { scheduled: window.__rafStats.scheduled, fired: window.__rafStats.fired,
                           pending: window.__rafStats.pending.size };
            R.pageErrors = window.__pageErrors.slice();
        } catch (e) {
            R.fatal = String(e && e.stack || e);
        }
        return R;
    })();`;
}

function assertCheck(name, cond, detail) {
    if (cond) { console.log('  ✓ ' + name + (detail ? '  ' + detail : '')); return 0; }
    console.log('  ✗ ' + name + (detail ? '  :: ' + detail : ''));
    return 1;
}

async function launchCdp() {
    const browsers = findBrowsers();
    if (browsers.length === 0) {
        const e = new Error('未找到 Edge/Chrome，无法运行真实浏览器探针。Node 确定性套件已覆盖 A1–A6：node test/run-checks.cjs');
        e.code = 'NO_BROWSER';
        throw e;
    }
    const profileRoot = path.join(REPO_ROOT, '..', 'temp');
    for (const bin of browsers) {
        const udd = fs.mkdtempSync(path.join(profileRoot, 'choppy-cdp-'));
        const args = [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-extensions',
            '--remote-allow-origins=*',
            '--remote-debugging-port=0',
            '--user-data-dir=' + udd,
            'about:blank'
        ];
        console.log('尝试浏览器: ' + bin);
        const browser = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let browserLog = '';
        browser.stdout.on('data', (d) => { browserLog += d.toString(); });
        browser.stderr.on('data', (d) => { browserLog += d.toString(); });
        console.log('  PID: ' + browser.pid);

        try {
            const portFile = path.join(udd, 'DevToolsActivePort');
            let cdpPort = 0;
            for (let i = 0; i < 50; i++) {
                if (fs.existsSync(portFile)) {
                    const line = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim();
                    if (line) { cdpPort = Number(line); break; }
                }
                if (browser.exitCode !== null) throw new Error('浏览器进程提前退出');
                await sleep(500);
            }
            if (!cdpPort) throw new Error('DevToolsActivePort 超时');

            let targets = null;
            for (let i = 0; i < 30; i++) {
                try { targets = await httpJson('http://127.0.0.1:' + cdpPort + '/json/list'); break; }
                catch (_) { await sleep(400); }
            }
            if (!targets) throw new Error('无法连接 /json/list');
            const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
            if (!page) throw new Error('未找到 page 目标');

            const cdp = new CDP(page.webSocketDebuggerUrl);
            await cdp.ready;
            await cdp.send('Page.enable');
            await cdp.send('Runtime.enable');
            await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: RAF_INIT_SCRIPT });
            return { browser, udd, cdp, cdpPort, browserLog };
        } catch (err) {
            console.log('  该浏览器 CDP 启动失败: ' + err.message);
            if (browserLog) console.log('  浏览器日志尾部: ' + browserLog.slice(-600).replace(/\s+/g, ' '));
            killTree(browser.pid);
            try { fs.rmSync(udd, { recursive: true, force: true }); } catch (_) {}
            await sleep(800);
        }
    }
    throw new Error('所有可用浏览器均无法建立 CDP 连接');
}

async function main() {
    const server = await startServer(REPO_ROOT, 0);
    console.log('静态服务器: ' + server.url);

    let browser = null, udd = null, cdp = null;
    let failures = 0;
    try {
        const session = await launchCdp();
        browser = session.browser; udd = session.udd; cdp = session.cdp;
        console.log('CDP 端口: ' + session.cdpPort);
        // server.url 已以 /index.html 结尾，不要再拼接。
        await cdp.send('Page.navigate', { url: server.url });

        // 等待 __GAME__
        let ready = false;
        let lastProbe = null;
        for (let i = 0; i < 40; i++) {
            await sleep(500);
            try {
                ready = await cdp.eval('!!(window.__GAME__ && window.__GAME__.engine)');
                if (ready) break;
                lastProbe = await cdp.eval(`JSON.stringify({
                    readyState: document.readyState,
                    choppy: typeof window.Choppy,
                    choppyGame: typeof window.ChoppyGame,
                    game: typeof window.__GAME__,
                    errors: window.__pageErrors || null,
                    raf: !!window.__rafStats,
                    scripts: Array.prototype.map.call(document.scripts, function (s) { return s.src; })
                })`);
            } catch (e) { lastProbe = 'eval-error: ' + e.message; }
        }
        if (!ready) {
            console.error('页面状态诊断: ' + lastProbe);
            console.error('CDP 异常事件: ' + JSON.stringify(cdp.exceptions.slice(-5)));
            throw new Error('页面未在超时内暴露 window.__GAME__');
        }
        console.log('页面就绪，开始执行 A1–A6 浏览器场景（BROWSER_CYCLES=' + CYCLES + '）…\n');

        const report = await cdp.eval(pageScenario(CYCLES));
        if (report.fatal) throw new Error('页面场景致命错误: ' + report.fatal);

        const C = report.checks;
        console.log('--- 浏览器验收结果 ---');
        if (C.ready) failures += assertCheck('ready: 三图层已装配且帧循环运行',
            C.ready.hasGame && C.ready.layerCount === 3 && C.ready.running,
            JSON.stringify(C.ready));

        if (C.A1) {
            const a1 = C.A1;
            failures += assertCheck('A1 方向键真实驱动玩家移动', a1.xAtHold > 150,
                '按住 350ms 后 x=' + a1.xAtHold);
            failures += assertCheck('A1 卡顿帧被保护且随后自动恢复',
                a1.lagFrames >= 1 && a1.suspendEvents >= 1 && a1.resumeEvents >= 1 &&
                !a1.manualPaused && a1.active,
                'lag=' + a1.lagFrames + ' suspend=' + a1.suspendEvents + ' resume=' + a1.resumeEvents);
            failures += assertCheck('A1 恢复后继续移动且无单帧瞬移(<=26px)',
                a1.xAfter > a1.xAtHold - 50 && a1.maxTraceDelta <= 26,
                'xHold=' + a1.xAtHold + ' xAfter=' + a1.xAfter + ' maxDelta=' + a1.maxTraceDelta);
            failures += assertCheck('A1 玩家未与墙体相交', a1.wallOverlap === null,
                wallDesc(a1.wallOverlap));
        }

        if (C.A2) {
            const a2 = C.A2;
            failures += assertCheck('A2 手动暂停在卡顿后保持暂停态',
                a2.manualPausedAfterLag === true && a2.activeWhilePaused === false,
                JSON.stringify({ m: a2.manualPausedAfterLag, active: a2.activeWhilePaused }));
            failures += assertCheck('A2 暂停期间更新计数与位置冻结',
                a2.updatesFrozen && a2.xFrozen, 'upd ' + a2.upd0 + '->' + a2.upd1);
            failures += assertCheck('A2 手动恢复后更新与移动继续',
                a2.resumedUpdates && a2.resumedMovePx > 10, 'move=' + a2.resumedMovePx + 'px');
        }

        if (C.A3) {
            const a3 = C.A3;
            let ok3 = a3.scene === 'arena' && a3.worldKind === 'arena';
            const details = [];
            for (let i = 0; i < 3; i++) {
                const dInit = a3.c2[i].init - a3.c0[i].init;
                const dEnd = a3.c2[i].end - a3.c0[i].end;
                if (dInit !== 2 || dEnd !== 2) ok3 = false;
                details.push(a3.c2[i].name + ' init+' + dInit + ' end+' + dEnd);
            }
            failures += assertCheck('A3 两次切换后每图层 init+2 / end+2（各一次清理）', ok3, details.join('; '));
        }

        if (C.A4) {
            const a4 = C.A4;
            failures += assertCheck('A4 探针图层移除后更新冻结', a4.frozen,
                a4.updatesAtRemove + ' -> ' + a4.updatesAfterWait);
            failures += assertCheck('A4 移除即销毁、end 一次、受管定时器清零',
                a4.destroyed && a4.endCount === 1 && a4.timersAfter === 0 && a4.timersAt === 1,
                JSON.stringify({ destroyed: a4.destroyed, end: a4.endCount, tBefore: a4.timersAt, tAfter: a4.timersAfter }));
            failures += assertCheck('A4 图层数回到 3 且 rAF 挂起回调=1（无残留帧回调）',
                a4.layerCount === 3 && a4.rafPending === 1,
                'layers=' + a4.layerCount + ' rafPending=' + a4.rafPending);
        }

        if (C.A5) {
            const a5 = C.A5;
            failures += assertCheck('A5 ' + CYCLES + ' 个确定性卡顿循环：每个循环恰好 1 卡顿帧/1 保护边沿/1 恢复边沿',
                a5.detLagDelta === CYCLES && a5.detSuspendDelta === CYCLES && a5.detResumeDelta === CYCLES,
                'lag+' + a5.detLagDelta + ' suspend+' + a5.detSuspendDelta + ' resume+' + a5.detResumeDelta);
            failures += assertCheck('A5 循环后图层数=3，真实帧链已重启且挂起回调=1',
                a5.layerCount === 3 && a5.engineRunning === true && a5.rafPending === 1 &&
                a5.playerManualPaused === false && a5.playerActive === true,
                'layers=' + a5.layerCount + ' running=' + a5.engineRunning + ' pending=' + a5.rafPending);
            failures += assertCheck('A5 rAF 计数守恒（scheduled=fired+pending+cancelled），无回调堆积',
                a5.rafScheduled === a5.rafFired + a5.rafPending + a5.rafCancelled,
                JSON.stringify({ s: a5.rafScheduled, f: a5.rafFired, p: a5.rafPending, c: a5.rafCancelled }));
            failures += assertCheck('A5 5 次真实忙等卡顿后页面帧链仍存活',
                a5.realStalls === 5 && a5.engineRunning && a5.rafPending === 1);
            console.log('    浏览器内存 usedJSHeap 比值: ' + a5.memRatio + '（浏览器口径仅观测；严格内存门槛见 Node A5）');
        }

        if (C.A6) {
            const a6 = C.A6;
            failures += assertCheck('A6 浏览器内 200 图层平均单帧更新 <= 5ms',
                a6.avgMs <= 5, 'avg=' + a6.avgMs.toFixed(3) + 'ms p95=' + a6.p95Ms.toFixed(3) +
                'ms max=' + a6.maxMs.toFixed(3) + 'ms layers=' + a6.layers);
        }

        const pageErrors = (report.pageErrors || []).concat(cdp.exceptions || []);
        failures += assertCheck('页面无未捕获错误', pageErrors.length === 0,
            pageErrors.slice(0, 3).join(' | '));

        fs.mkdirSync(path.join(REPO_ROOT, 'test', 'reports'), { recursive: true });
        fs.writeFileSync(path.join(REPO_ROOT, 'test', 'reports', 'browser-probe.json'),
            JSON.stringify({ at: new Date().toISOString(), cycles: CYCLES, report, cdpExceptions: cdp.exceptions }, null, 2));
        console.log('\n报告已写入 test/reports/browser-probe.json');
        console.log('UA: ' + report.ua);
    } catch (e) {
        failures++;
        console.error('\n浏览器探针执行失败:', e.message);
    } finally {
        if (cdp) cdp.close();
        // 仅清理本次自己启动的浏览器进程树（按 PID，不按进程名全局结束）。
        if (browser) killTree(browser.pid);
        if (udd) { try { fs.rmSync(udd, { recursive: true, force: true }); } catch (_) {} }
        await server.close();
    }

    console.log('\n------------------------------------------------------------');
    if (failures === 0) {
        console.log('浏览器探针全部通过 ✅（A1–A6 真实页面口径）');
        process.exit(0);
    }
    console.log('浏览器探针有 ' + failures + ' 项失败 ❌');
    process.exit(1);
}

function wallDesc(w) {
    if (!w) return 'none';
    return JSON.stringify(w);
}

main().catch((e) => { console.error('探针主流程异常:', e); process.exit(1); });
