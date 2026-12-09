/*
   ____ _                             ____     _           _ ____    ____    _
  / ___| |__   ___  _ __  _ __  _   _|___ \ __| |         | / ___|  |___ \  / |
 | |   | '_ \ / _ \| '_ \| '_ \| | | | __) / _` |_____ _  | \___ \    __) | | |
 | |___| | | | (_) | |_) | |_) | |_| |/ __/ (_| |_____| |_| |___) |  / __/ _| |
  \____|_| |_|\___/| .__/| .__/ \__, |_____\__,_|      \___/|____/  |_____(_)_|
                   |_|   |_|    |___/
 An Scene and layer manager for games and demos in their 2.1+ :D

 ---------------------------------------------------------------------------
 修复版（v2.2 生命周期一致性）
  1. 手动暂停（pause/run）与卡顿保护暂停（clampPause）使用两条独立状态通道，
     帧循环不再用 dt 判定直接覆写 layer.active，因此手动暂停绝不会被卡顿逻辑唤醒。
  2. 卡顿保护是“逐帧、临时”的：某一帧 dt > 100ms 时仅让开启 clampPause 的图层
     跳过这一帧；下一帧 dt 恢复正常即自动恢复，不存在粘滞的 suspended 状态。
  3. 每帧都会把 lastTime 推进到当前时间戳，卡顿消耗的时间被直接丢弃，绝不累积、
     绝不补算，因此恢复后不会产生大 dt 位移（瞬移/穿墙）。
  4. 初始化（initScript）每个生命周期代次只执行一次，且不会被卡顿/暂停跳过；
     场景切换走 rebind：旧场景 endScript 恰好执行一次，新场景 i 归零重新初始化。
  5. kill()/removeLayer() 幂等清理（end 只跑一次），图层从数组移除后不再被 step；
     图层通过 layer.every/later 注册的定时器会在清理时统一清除，引擎只有一条
     常驻 requestAnimationFrame 链，play() 幂等，stop() 可取消。
  6. 同时提供浏览器全局（window.Choppy / ChScene）与 CommonJS 导出，
     并允许注入 raf/cancelRaf/now 调度器，便于无浏览器的确定性测试。
 ---------------------------------------------------------------------------
*/

'use strict';

/** 单帧超过该秒数即判定为卡顿（题面阈值 100ms，严格大于）。 */
const LAG_THRESHOLD_SECONDS = 0.1;

const noop = function () {};

/**
 * 一个图层 = 一个场景脚本三元组（init / scene / end）+ 生命周期与状态。
 *
 * 兼容原始 API：
 *   new ChScene(name, sceneScript, initScript, endScript)
 *   layer.step() / layer.pause() / layer.run() / layer.reset() / layer.kill()
 *   layer.name / layer.i / layer.active / layer.clampPause / layer.sceneScript ...
 *
 * 新增（不破坏旧用法）：
 *   layer.manualPaused / layer.clampSuspended / layer.destroyed 只读状态
 *   layer.every(ms, fn) / layer.later(ms, fn)  受管定时器（清理时自动清除）
 *   layer.suspendEvents / resumeEvents / lagFrames / updateCount / skipCount 诊断计数
 */
class ChScene {
    constructor(name, scene, init, end, options) {
        options = options || {};

        this.name = name;
        this.sceneScript = scene || noop;
        this.initScript = init || noop;
        this.endScript = end || noop;

        // 生命周期相位：0 = 尚未初始化（下一帧执行 init）；1 = 已初始化。
        this.i = 0;

        // active 是“是否应当执行 sceneScript”的有效状态缓存，
        // 保留为普通数据字段以兼容直接读取 layer.active 的旧代码/探针。
        this.active = true;

        // 卡顿保护开关（默认开启，与 v2.1 行为一致）。
        this.clampPause = options.clampPause !== undefined ? !!options.clampPause : true;
        // 可选的每图层阈值覆盖（秒）。
        this.lagThreshold = Number.isFinite(options.lagThreshold)
            ? options.lagThreshold
            : LAG_THRESHOLD_SECONDS;

        // —— 三条互相独立的状态通道（本修复的核心）——
        this._manualPaused = false;    // 用户手动暂停：只有 pause()/run() 能改
        this._clampSuspended = false; // 卡顿临时保护：只有帧循环的保护逻辑能改
        this._destroyed = false;      // 已被 kill/remove：终态

        // 当前生命周期代次：每次场景重绑 +1，用于保证 end/init 各一次。
        this._generation = 0;
        this._endCalledForGeneration = false;

        // 受管定时器句柄（浏览器/Node 通用的 id 形态）。
        this._timers = new Set();

        // —— 诊断/可观测计数 ——
        this.updateCount = 0;   // sceneScript 实际执行次数
        this.skipCount = 0;     // 因暂停/保护/销毁而跳过的次数
        this.initCount = 0;     // initScript 执行次数
        this.endCount = 0;      // endScript 实际执行次数
        this.lagFrames = 0;     // 命中卡顿阈值的帧次数
        this.suspendEvents = 0; // 进入卡顿保护的次数（0->1 边沿）
        this.resumeEvents = 0;  // 退出卡顿保护的次数（1->0 边沿）
        this.lastDt = 0;        // 最近一次实际传入 sceneScript 的 dt（秒）
    }

    // ---- 只读状态 -------------------------------------------------------
    get manualPaused() { return this._manualPaused; }
    get clampSuspended() { return this._clampSuspended; }
    get destroyed() { return this._destroyed; }
    /** 兼容旧命名：外部若以 paused 读取手动暂停态。 */
    get paused() { return this._manualPaused; }

    /**
     * 根据三条状态通道重算有效 active。
     * @returns {boolean} 当前是否应运行 sceneScript
     */
    _syncActive() {
        const next = !this._destroyed && !this._manualPaused && !this._clampSuspended;
        this.active = next;
        return next;
    }

    // ---- 手动暂停 API（卡顿逻辑永远不会写 _manualPaused）----------------
    /** 手动暂停：卡顿前后都保持暂停，直到显式 run()。 */
    pause() {
        this._manualPaused = true;
        this._syncActive();
        return this;
    }

    /** 手动恢复：只清除手动通道，不触碰卡顿保护通道。 */
    run() {
        this._manualPaused = false;
        this._syncActive();
        return this;
    }

    // ---- 受管定时器 ------------------------------------------------------
    _trackTimer(id, kind) {
        const handle = { id, kind };
        this._timers.add(handle);
        return handle;
    }

    _untrackTimer(handle) {
        if (handle) this._timers.delete(handle);
    }

    /** 注册一个随图层生命周期自动清理的 interval。返回句柄（可 clear）。 */
    every(ms, fn) {
        const g = typeof globalThis !== 'undefined' ? globalThis : this;
        const id = g.setInterval(() => {
            if (this._destroyed) { this._clearHandle(handle); return; }
            fn.call(this, this);
        }, ms);
        const handle = this._trackTimer(id, 'interval');
        handle.clear = () => this._clearHandle(handle);
        return handle;
    }

    /** 注册一个随图层生命周期自动清理的 timeout。返回句柄。 */
    later(ms, fn) {
        const g = typeof globalThis !== 'undefined' ? globalThis : this;
        const id = g.setTimeout(() => {
            this._untrackTimer(handle);
            if (this._destroyed) return;
            fn.call(this, this);
        }, ms);
        const handle = this._trackTimer(id, 'timeout');
        handle.clear = () => this._clearHandle(handle);
        return handle;
    }

    _clearHandle(handle) {
        if (!handle) return;
        const g = typeof globalThis !== 'undefined' ? globalThis : this;
        if (handle.kind === 'interval') g.clearInterval(handle.id);
        else g.clearTimeout(handle.id);
        this._untrackTimer(handle);
    }

    _clearAllTimers() {
        for (const handle of Array.from(this._timers)) this._clearHandle(handle);
        this._timers.clear();
    }

    // ---- 帧循环协作 ------------------------------------------------------
    /**
     * 由 Choppy 每帧在 step 之前调用：依据“本帧原始 dt”做逐帧卡顿保护。
     * 关键：这里只写 _clampSuspended 通道；dt 正常就立即解除保护，
     * 因而卡顿结束后图层自动恢复，且不存在需要外部唤醒的粘滞状态。
     */
    _applyLagProtection(dt) {
        // 初始化当帧（i===0）不参与保护判定，保证 init 一定执行。
        if (!this.clampPause || this._destroyed || this.i === 0) {
            if (this._clampSuspended) {
                this._clampSuspended = false;
                this.resumeEvents++;
            }
            this._syncActive();
            return;
        }

        const isLagFrame = Number.isFinite(dt) && dt > this.lagThreshold;
        if (isLagFrame) {
            this.lagFrames++;
            if (!this._clampSuspended) {
                this._clampSuspended = true;
                this.suspendEvents++;
            }
        } else if (this._clampSuspended) {
            // 恢复帧：自动解除。没有任何“补算”——大 dt 已在 director 处被丢弃。
            this._clampSuspended = false;
            this.resumeEvents++;
        }
        this._syncActive();
    }

    /**
     * 执行一个图层的一帧。调用约定与原版一致：脚本以 window/globalThis 为 this，
     * 第一个参数 self 为图层实例，第二个参数 dt 为秒。
     * @returns {boolean} 本帧 sceneScript 是否真正执行
     */
    step(dt) {
        if (this._destroyed) return false;

        // 生命周期初始化：每个代次恰好一次，且优先于 active 判定
        // （即使图层正被手动暂停或处于保护态，init 仍会运行——与 v2.1
        //  “State-Aware Initialization” 的意图一致）。
        if (this.i === 0) {
            this._clampSuspended = false;
            this.active = true;
            this.initCount++;
            this.initScript.call(this._globalThis(), this, dt);
            this.i = 1;
            // init 之后按真实状态通道刷新 active（手动暂停的图层 init 后仍暂停）。
            this._syncActive();
        }

        if (this.active) {
            this.lastDt = dt;
            this.updateCount++;
            this.sceneScript.call(this._globalThis(), this, dt);
            return true;
        }

        this.skipCount++;
        return false;
    }

    _globalThis() {
        if (typeof window !== 'undefined') return window;
        if (typeof globalThis !== 'undefined') return globalThis;
        return this;
    }

    /**
     * 重置当前生命周期：对当前代次执行一次 endScript，然后 i=0，
     * 下一帧重新 init。手动暂停意图保留。
     */
    reset() {
        if (this._destroyed) return this;
        this._runEndOnce();
        this.i = 0;
        this._clampSuspended = false;
        this._syncActive();
        return this;
    }

    /**
     * 终态销毁：endScript 恰好执行一次，清理受管定时器，之后 step 永远空转。
     * 幂等：重复调用不会重复执行 end。
     */
    kill() {
        if (this._destroyed) return this;
        this._destroyed = true;
        this._clampSuspended = false;
        this.active = false;
        this._runEndOnce();
        this._clearAllTimers();
        return this;
    }

    /**
     * 场景切换专用：在同一个图层槽位上更换脚本并开启新的生命周期代次。
     * 旧代次的 endScript 恰好执行一次（若该代次已初始化/已绑定清理），
     * 新代次 i=0，下一帧从 init 开始。不会把图层标记为 destroyed。
     */
    rebind(newScene, newInit, newEnd) {
        // 关闭旧代次（end 一次）。
        this._runEndOnce();
        this._clearAllTimers();

        this.sceneScript = newScene || noop;
        this.initScript = newInit || noop;
        this.endScript = newEnd || noop;

        this._generation++;
        this._endCalledForGeneration = false;
        this.i = 0;
        this._clampSuspended = false;
        this._destroyed = false; // 槽位复用，保持存活
        // 注意：_manualPaused 保留——手动暂停是用户对该图层的持续意图，
        // 场景切换/卡顿逻辑都不应擅自改变它。
        this._syncActive();
        return this;
    }

    /** 每个生命周期代次的 endScript 至多执行一次。 */
    _runEndOnce() {
        if (this._endCalledForGeneration) return;
        this._endCalledForGeneration = true;
        this.endCount++;
        try {
            this.endScript.call(this._globalThis(), this);
        } catch (err) {
            // 清理异常不应杀死帧循环；记录后继续（错误可由探针/上层观测）。
            this.endError = err;
            if (typeof console !== 'undefined' && console.error) {
                console.error('[Choppy] layer "' + this.name + '" endScript error:', err);
            }
        }
    }

    /** 供探针读取的快照。 */
    snapshot() {
        return {
            name: this.name,
            i: this.i,
            active: this.active,
            clampPause: this.clampPause,
            manualPaused: this._manualPaused,
            clampSuspended: this._clampSuspended,
            destroyed: this._destroyed,
            updateCount: this.updateCount,
            skipCount: this.skipCount,
            initCount: this.initCount,
            endCount: this.endCount,
            lagFrames: this.lagFrames,
            suspendEvents: this.suspendEvents,
            resumeEvents: this.resumeEvents,
            lastDt: this.lastDt,
            timerCount: this._timers.size,
        };
    }
}

/**
 * 图层堆叠导演。
 *
 * 选项（均可选，主要用于确定性测试）：
 *   raf(cb) -> id       帧调度，默认 requestAnimationFrame
 *   cancelRaf(id)       默认 cancelAnimationFrame
 *   now() -> ms         时间源，默认 performance.now() / Date.now()
 *   lagThreshold (秒)   默认 0.1
 */
class Choppy {
    constructor(options) {
        options = options || {};
        this.layers = [];
        this.lastTime = null;

        this._lagThreshold = Number.isFinite(options.lagThreshold)
            ? options.lagThreshold
            : LAG_THRESHOLD_SECONDS;

        const g = typeof globalThis !== 'undefined' ? globalThis : {};
        this._raf = options.raf || (typeof g.requestAnimationFrame === 'function'
            ? g.requestAnimationFrame.bind(g)
            : (cb) => setTimeout(() => cb(this._now()), 16));
        this._cancelRaf = options.cancelRaf || (typeof g.cancelAnimationFrame === 'function'
            ? g.cancelAnimationFrame.bind(g)
            : (id) => clearTimeout(id));
        this._now = options.now || (typeof g.performance !== 'undefined' && g.performance.now
            ? () => g.performance.now()
            : () => Date.now());

        this._running = false;
        this._rafId = null;
        this.layerErrors = 0; // 图层脚本抛错次数（隔离后不影响其它图层与帧链）
        this._frameBound = (timestamp) => {
            // 真实 rAF 回调入口：执行一帧。
            // 任何异常都不得杀死帧链——否则一个图层出错会让所有图层永久停摆
            // （这正是旧版“一次卡顿后全部不再刷新”的放大机制之一）。
            try {
                this.tick(timestamp);
            } catch (err) {
                this.layerErrors++;
                if (typeof console !== 'undefined' && console.error) {
                    console.error('[Choppy] frame error:', err);
                }
            }
            if (this._running) this._schedule();
        };

        // 全局诊断计数（跨 200 次卡顿循环用于核对不增长的项）。
        this.frameCount = 0;     // tick 执行帧数（累计，仅观测用）
        this.totalLagFrames = 0; // 所有图层命中卡顿阈值的帧次累计
    }

    /** 添加图层，返回 ChScene 实例（可直接 pause/run）。 */
    addLayer(scene, name, init, end, options) {
        const layer = new ChScene(name, scene, init, end, Object.assign(
            { lagThreshold: this._lagThreshold }, options || {}));
        this.layers.push(layer);
        return layer;
    }

    /** 按名称移除图层：执行一次清理并从堆叠中摘除。返回被移除的图层（不存在返回 null）。 */
    removeLayer(name) {
        const idx = this.layers.findIndex((l) => l.name === name);
        if (idx === -1) return null;
        const layer = this.layers[idx];
        layer.kill();          // end 恰好一次 + 定时器清理 + 终态
        this.layers.splice(idx, 1);
        return layer;
    }

    get(name) {
        return this.layers.find((l) => l.name === name) || null;
    }

    /**
     * 切换指定名称图层的脚本并重置生命周期（旧清理一次、新初始化一次）。
     * 兼容旧签名 changeLayer(name, newScene, newInit, newEnd)。
     */
    changeLayer(name, newScene, newInit, newEnd, options) {
        const layer = this.get(name);
        if (!layer) return null;
        layer.rebind(newScene, newInit, newEnd);
        if (options && options.clampPause !== undefined) layer.clampPause = !!options.clampPause;
        return layer;
    }

    /** 启动唯一的帧链。幂等：重复调用不会产生第二条 rAF 链。 */
    play() {
        if (this._running) return this;
        this._running = true;
        this.lastTime = null; // 重新校准时间基准，避免 stop/play 间产生巨大 dt
        this._schedule();
        return this;
    }

    /** 停止帧链并取消挂起的帧回调；之后不再有任何帧回调。 */
    stop() {
        this._running = false;
        if (this._rafId != null) {
            try { this._cancelRaf(this._rafId); } catch (_) { /* 调度器差异可忽略 */ }
            this._rafId = null;
        }
        return this;
    }

    get running() { return this._running; }
    /** 当前挂起的帧回调 id（测试/探针核对用）。 */
    get pendingFrameId() { return this._rafId; }

    _schedule() {
        this._rafId = this._raf(this._frameBound);
        return this._rafId;
    }

    /**
     * 执行一帧的全部逻辑（也是 rAF 回调实际调用的方法，可被测试用虚拟时间戳直接驱动）。
     * @param {number} [timestamp] 毫秒时间戳（与 rAF timestamp 同源）
     * @returns {{dt:number, lag:boolean}} 本帧时间步长与是否卡顿帧
     */
    tick(timestamp) {
        if (timestamp === undefined || timestamp === null) timestamp = this._now();

        // 首帧只建立时间基准，dt=0，不产生任何时间跳跃。
        let dt;
        if (this.lastTime === null) {
            this.lastTime = timestamp;
            dt = 0;
        } else {
            dt = (timestamp - this.lastTime) / 1000;
            // 防御异常时钟：负步长/非有限值归零，绝不把脏时间传给逻辑。
            if (!Number.isFinite(dt) || dt < 0) dt = 0;
            // 关键：无论 dt 多大，都把基准推进到当前时间戳。
            // 卡顿区间的时间就此丢弃，下一帧从新基准计时 -> 不补算、不累积。
            this.lastTime = timestamp;
        }

        const lag = dt > this._lagThreshold;
        this.frameCount++;
        if (lag) this.totalLagFrames++;

        // 兼容旧契约：window.deltaTime 为原始帧步长（秒）。
        const g = typeof window !== 'undefined' ? window : globalThis;
        if (g) g.deltaTime = dt;

        // 用快照遍历：图层可能在自身更新中被 remove/change，
        // 快照保证本轮遍历稳定；已销毁图层在 step 内立即返回。
        const layers = this.layers.slice();
        for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            if (!layer || layer._destroyed) continue;
            try {
                layer._applyLagProtection(dt);
                layer.step(dt);
            } catch (err) {
                // 单个图层的脚本错误被隔离：记录并继续更新其余图层，
                // 帧链由 _frameBound 保证续期。
                this.layerErrors++;
                layer.sceneError = err;
                if (typeof console !== 'undefined' && console.error) {
                    console.error('[Choppy] layer "' + layer.name + '" update error:', err);
                }
            }
        }

        return { dt, lag };
    }

    /** 所有图层的状态快照数组。 */
    snapshots() {
        return this.layers.map((l) => l.snapshot());
    }

    /** 图层数量（A5 计数口径之一）。 */
    get layerCount() { return this.layers.length; }
}

// ---- 导出：浏览器全局 + CommonJS ----------------------------------------
const api = { Choppy, ChScene, LAG_THRESHOLD_SECONDS };

if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
}
if (typeof globalThis !== 'undefined') {
    globalThis.Choppy = Choppy;
    globalThis.ChScene = ChScene;
    globalThis.LAG_THRESHOLD_SECONDS = LAG_THRESHOLD_SECONDS;
}
if (typeof window !== 'undefined') {
    window.Choppy = Choppy;
    window.ChScene = ChScene;
}
