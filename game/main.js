/* 页面装配：创建三层堆叠游戏、绑定控件与快捷键、暴露自动化探针 API。 */
(function () {
    'use strict';

    function $(id) { return document.getElementById(id); }

    var canvases = {
        background: $('bg-canvas'),
        player: $('player-canvas'),
        hud: $('hud-canvas')
    };

    var game = window.ChoppyGame.createDemoGame({
        canvases: canvases,
        inputTarget: window
    });
    window.__GAME__ = game;
    // 兼容直接访问引擎实例的探针/控制台用法。
    window.engine = game.engine;

    // 启动唯一的帧循环（幂等）。
    game.engine.play();

    // ---- 控件 ----
    var btnPlayerPause = $('btn-pause-player');
    var btnHudPause = $('btn-pause-hud');
    var btnLag = $('btn-lag');
    var btnScene = $('btn-scene');
    var btnProbe = $('btn-probe');
    var btnPerf = $('btn-perf');
    var btnReset = $('btn-reset');
    var readout = $('readout');

    function refreshButtons() {
        var p = game.engine.get('Player');
        var h = game.engine.get('HUD');
        btnPlayerPause.textContent = p && p.manualPaused ? '▶ 继续玩家层' : '⏸ 暂停玩家层';
        btnPlayerPause.classList.toggle('is-paused', !!(p && p.manualPaused));
        btnHudPause.textContent = h && h.manualPaused ? '▶ 继续界面层' : '⏸ 暂停界面层';
        btnHudPause.classList.toggle('is-paused', !!(h && h.manualPaused));
        btnScene.textContent = game.sceneName === 'arena' ? '🔄 切换到星空场景' : '🔄 切换到竞技场';
        btnProbe.textContent = game.probeLayer ? '➖ 移除探针图层' : '➕ 添加探针图层';
        btnProbe.classList.toggle('is-active', !!game.probeLayer);
        btnPerf.textContent = game.perfLayerNames.length ? '➖ 移除 200 压测层' : '⚡ 200 图层压测';
        btnPerf.classList.toggle('is-active', game.perfLayerNames.length > 0);
    }

    btnPlayerPause.addEventListener('click', function () {
        game.togglePause('Player');
        refreshButtons();
    });
    btnHudPause.addEventListener('click', function () {
        game.togglePause('HUD');
        refreshButtons();
    });
    btnLag.addEventListener('click', function () {
        btnLag.disabled = true;
        btnLag.textContent = '卡顿注入中…';
        // 让按钮状态先绘制，再做同步阻塞注入。
        requestAnimationFrame(function () {
            setTimeout(function () {
                game.injectLag(160);
                btnLag.disabled = false;
                btnLag.textContent = '💥 注入卡顿 160ms';
                refreshButtons();
            }, 30);
        });
    });
    btnScene.addEventListener('click', function () {
        game.switchScene(game.sceneName === 'arena' ? 'star' : 'arena');
        refreshButtons();
    });
    btnProbe.addEventListener('click', function () {
        if (game.probeLayer) game.removeProbeLayer();
        else game.addProbeLayer();
        refreshButtons();
    });
    btnPerf.addEventListener('click', function () {
        if (game.perfLayerNames.length) game.removePerfLayers();
        else {
            game.addPerfLayers(200);
            var m = game.measureUpdateMs ? game.measureUpdateMs(200, 300) : null;
            if (m) btnPerf.dataset.lastMs = m.avgMs.toFixed(3);
        }
        refreshButtons();
    });
    btnReset.addEventListener('click', function () {
        game.resetGame();
        game.input.releaseAll();
    });

    // ---- 快捷键：P 玩家暂停 / H 界面暂停 / L 卡顿 / S 场景 / R 重置 ----
    window.addEventListener('keydown', function (e) {
        if (e.repeat) return;
        var k = (e.key || '').toLowerCase();
        if (k === 'p') { game.togglePause('Player'); refreshButtons(); }
        else if (k === 'h') { game.togglePause('HUD'); refreshButtons(); }
        else if (k === 'l') { game.injectLag(160); refreshButtons(); }
        else if (k === 's') { game.switchScene(game.sceneName === 'arena' ? 'star' : 'arena'); refreshButtons(); }
        else if (k === 'r') { game.resetGame(); game.input.releaseAll(); }
    });

    // ---- 只读读数面板（独立 interval，不属于任何图层/帧回调）----
    var lastFrames = game.engine.frameCount;
    var lastTs = performance.now();
    setInterval(function () {
        var s = game.stats();
        var now = performance.now();
        var fps = Math.round((s.frameCount - lastFrames) * 1000 / Math.max(1, now - lastTs));
        lastFrames = s.frameCount; lastTs = now;

        var p = s.layers.filter(function (l) { return l.name === 'Player'; })[0];
        readout.innerHTML =
            '<b>' + (s.scene === 'arena' ? '竞技场' : '星空') + '</b> · ' +
            'FPS <b>' + fps + '</b> · 图层 <b>' + s.layerCount + '</b> · ' +
            '帧 <b>' + s.frameCount + '</b> · 卡顿帧 <b>' + s.totalLagFrames + '</b><br>' +
            '玩家: x=' + (s.world.player ? s.world.player.x.toFixed(0) : '-') +
            ', y=' + (s.world.player ? s.world.player.y.toFixed(0) : '-') +
            ' · 分数 <b>' + s.world.score + '</b> · ' +
            'Player[' + (p ? (p.manualPaused ? '手动暂停' : p.clampSuspended ? '保护中' : '运行') : '缺失') +
            ' 更新' + (p ? p.updateCount : 0) + ' 恢复' + (p ? p.resumeEvents : 0) + ']';
    }, 250);

    refreshButtons();

    // 页面卸载时清理（浏览器正常关闭场景；探针也可调用 __GAME__.destroy()）。
    window.addEventListener('beforeunload', function () { game.destroy(); });
})();
