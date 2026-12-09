# Choppy2D 图层堆叠 2D 游戏演示 —— 卡顿恢复 / 手动暂停隔离 / 场景生命周期修复

> 对应任务：**掉帧后的图层停摆与恢复：场景切换、暂停与清理的跨状态一致性**（验收 A1–A6）。
>
> 本目录在原始 [Choppy2d-js v2.1](https://github.com/B4uti4github/choppy-js) 单文件引擎
> （`choppy.js`，`ChScene` / `Choppy` 两个全局类）的基础上完成修复，并交付一个可直接运行的
> 三层堆叠 2D 小游戏（背景层 / 玩家层 / 界面层）与零依赖自动化验收套件。
> 所有验证均在本机实际运行通过（Node v24.19.0 + Headless Chrome/Edge 158，Windows 11）。

## 1. 原始引擎的缺陷（已用变异对照复现）

原始帧循环在每帧执行 `layer.step()` 之前，用**同一个 `layer.active` 标志**承载两件事：

```js
if (layer.clampPause && layer.i !== 0) {
    if (dt > 0.1) layer.active = false;   // 卡顿保护
    else          layer.active = true;    // 正常帧又无条件写回
}
layer.step();
```

由此产生题面描述的全部乱象（对照脚本 `temp/mutation-check.cjs` 的实测输出）：

| 现象 | 根因 | 变异复现 |
| --- | --- | --- |
| 手动暂停的图层被卡顿逻辑/正常帧唤醒（A2） | `pause()` 写 `active=false`，下一帧 clamp 分支又用 `active=true` 覆盖；两条状态共用一个标志 | 原始引擎 `pause()` 后跑 3 个正常帧，`active` 回到 `true`，暂停期间 scene 仍执行 |
| 旧场景清理重复/遗漏（A3） | `kill()` 每次调用都执行 `endScript`，无代次/幂等保护；`changeLayer` 调 `kill()` 后再换脚本，`removeLayer` 又会再 kill 一次 | 连续两次 `kill()`，`endScript` 执行 **2 次** |
| 卡顿后图层“再也起不来”、界面停止刷新 | 保护态与手动态互相覆盖形成混乱；更致命的是任一图层脚本抛错会中断 `loop`，末尾的 `requestAnimationFrame(loop)` 不再执行，**整条帧链永久死亡**，所有图层停摆 | 一个图层抛错后，手动 rAF 挂起回调数变为 **0**，同帧的正常图层更新 0 次 |
| 多次卡顿后“该停没停、停了起不来” | 多帧长 dt、连续卡顿、手动暂停叠加时，单一 `active` 被多方写来写去，没有边沿/代次语义 | 10 帧混合序列后，手动暂停的玩家层仍执行了 8 次更新 |
| 恢复时补算卡顿时间导致瞬移穿墙（A1 风险） | 虽然 `lastTime` 每帧推进，但保护/暂停与时间步长没有明确契约，调用方容易把大 dt 喂给物理 | 修复版以“卡顿帧整帧跳过 + 基准时间始终推进”从机制上消除 |

## 2. 修复设计（`choppy.js`，保持原 API 与调用约定）

### 2.1 三条互相独立的状态通道

`ChScene` 不再让帧循环直接写 `active`，而是区分：

- `_manualPaused`：用户手动暂停，只由 `pause()` / `run()` 修改 —— **卡顿逻辑永不触碰**；
- `_clampSuspended`：卡顿临时保护，只由导演的逐帧保护逻辑修改；
- `_destroyed`：`kill()` / `removeLayer()` 后的终态。

`active` 保留为**有效状态缓存**（`_syncActive()` 计算），旧代码/探针直接读 `layer.active` 仍然成立：

```
active = !destroyed && !manualPaused && !clampSuspended
```

因此 A2 的不变量在任意帧序列下都成立：手动暂停 → `active` 恒为 `false`，
无论中间是否插入 >100ms 卡顿、卡顿时长多少、循环多少次；只有显式 `run()` 能恢复。

### 2.2 逐帧、临时、自愈的卡顿保护；绝不补算时间

`Choppy.tick(timestamp)` 是唯一帧逻辑（rAF 回调只调用它并续链，也可被测试用虚拟时间戳直接驱动）：

1. 由相邻时间戳算原始 `dt`，对负/非有限值防御性归零；
2. **无论 `dt` 多大，立刻把 `lastTime` 推进到当前时间戳** —— 卡顿区间的时间被丢弃，
   下一帧从新基准计时，不存在时间债务，恢复后不会出现大 dt 位移；
3. `dt > 0.1`（严格大于 100ms，阈值可配）时，对 `clampPause` 图层置 `_clampSuspended=true`
   （仅记录进入边沿 `suspendEvents++`），该帧 `step()` 跳过 `sceneScript`；
4. 下一帧 `dt ≤ 0.1` 时**立即**清掉保护态（`resumeEvents++`）—— 没有任何粘滞标志、
   不需要外部“唤醒”，所以卡顿结束后所有被临时停下的图层自动恢复；
5. 初始化当帧（`i===0`）不参与保护判定，保证 `initScript` 一定执行（延续 v2.1
   “State-Aware Initialization” 的意图；手动暂停也不会阻止 init）。

A1 的精确等价性由测试锁定：60 个正常帧的对照组，与“30 正常帧 + 1 个 250ms 卡顿帧（跳过）
+ 30 正常帧”的实验组，在相同数量的实际执行帧下玩家终态坐标**逐位相等（x=356.000）**，
卡顿帧位移为 0，全程最大单帧位移 4px，且玩家矩形不与任何墙体相交。

### 2.3 场景切换：代次 + 幂等清理，恰好一次

每个 `ChScene` 维护生命周期代次 `_generation` 与 `_endCalledForGeneration`：

- `endScript` 经 `_runEndOnce()` 调用，**每个代次至多一次**，异常被捕获并记录，不影响帧循环；
- `changeLayer(name, ...)` 走新的 `rebind()`：对旧代次执行一次 `endScript` → 清除该代次的
  受管定时器 → 替换脚本 → `_generation++`、`i=0`，下一帧从 `initScript` 重新开始；
  图层槽位不标记 destroyed，手动暂停意图保留；
- `kill()` 是终态销毁（`removeLayer` 使用），幂等：重复调用/`removeLayer` 后再次 kill
  都不会第二次执行 `end`；
- 真实游戏 `arena → star → arena` 两轮切换后，Background/Player/HUD 三个图层均为
  `initCount = 3`、`endCount = 2`（初始 arena + star + arena 三次初始化；两次切换各清理一次）。

### 2.4 移除即彻底脱钩，无定时器/帧回调残留

- 导演只有**一条常驻 rAF 链**：`play()` 幂等（重复调用不会产生第二条链），
  每帧末尾由绑定的 `_frameBound` 续期；`stop()` 取消挂起回调；
- 帧遍历使用 `layers.slice()` 快照，图层在更新中被移除/切换也不会干扰本轮遍历；
  `step()` 入口检查 `_destroyed`，移除后该对象再也不会被调用；
- 新增 `layer.every(ms, fn)` / `layer.later(ms, fn)` 受管定时器，
  在 `kill()` 与场景 `rebind()` 时统一 `clearInterval/clearTimeout`；
- 帧链与单图层异常双重隔离：单个图层脚本抛错被 `tick` 捕获计数（`engine.layerErrors`），
  其余图层照常更新；`_frameBound` 再包一层 try/catch 并**保证续链**，
  杜绝旧版“一个报错 → 全部图层永久停摆”。

### 2.5 可测试性与双端导出

- `choppy.js` 同时支持浏览器经典脚本全局（`window.Choppy` / `window.ChScene`）
  与 CommonJS（`module.exports = { Choppy, ChScene, LAG_THRESHOLD_SECONDS }`）；
- 构造选项可注入 `raf / cancelRaf / now / lagThreshold`；公开 `engine.tick(timestamp)`
  使确定性测试无需真实计时器/浏览器即可驱动与 rAF 回调完全相同的帧逻辑；
- 每个图层暴露 `snapshot()` 与计数：`updateCount / skipCount / initCount / endCount /
  lagFrames / suspendEvents / resumeEvents / manualPaused / clampSuspended / destroyed /
  timerCount`，导演暴露 `frameCount / totalLagFrames / layerCount / running`。

## 3. 游戏演示（`index.html`）

三个 `<canvas>` 绝对定位堆叠成 Z 序，分别由三个 ChScene 驱动（同一条帧链、同一次 tick）：

- **背景层 Background**：竞技场为滚动网格 + 墙体；星空场景为 46 颗闪烁下移并回绕的星；
- **玩家层 Player**：
  - 竞技场 `Arena`：方向键 / WASD（支持对角归一化）控制青色主角，AABB 分轴碰撞
    （9 堵墙 + 边界，分轴推离 + 硬边界兜底 + 单帧步长防御上限 24px），
    12 个确定性金币候选点、6 枚金币，拾取 +10 分并迁移到空闲点（`taken` 标志保证只计一次）；
  - 星空 `Star`：飞船带倾斜/尾焰，边界约束，收集能量球 +5 分；
- **界面层 HUD**：Canvas 绘制分数、场景名、玩家状态徽章（运行中/手动暂停/卡顿保护中）、
  核心图层状态点、FPS/帧计数/卡顿帧/恢复次数/图层数、操作提示，以及暂停/保护中央遮罩。

页面控件与快捷键：

| 操作 | 控件 | 快捷键 |
| --- | --- | --- |
| 玩家层手动暂停/继续 | 按钮“暂停玩家层” | `P` |
| 界面层手动暂停/继续 | 按钮“暂停界面层” | `H` |
| 真实主线程忙等注入 160ms 卡顿 | 按钮“注入卡顿 160ms” | `L` |
| 竞技场 ↔ 星空场景切换（三层一起 rebind） | 按钮“切换场景” | `S` |
| 添加/移除带计数器与受管定时器的探针图层 | 按钮“添加/移除探针图层” | — |
| 添加/移除 200 个压测图层并实测单帧耗时 | 按钮“200 图层压测” | — |
| 重置当前场景 | 按钮“重新开始” | `R` |

自动化探针 API：页面暴露 `window.__GAME__`
（`injectLag(ms)`、`setLayerPaused(name,bool)`、`togglePause(name)`、`switchScene(kind)`、
`resetGame()`、`addProbeLayer()/removeProbeLayer()`、`addPerfLayers(n)/removePerfLayers()`、
`measureUpdateMs(n,frames)`、`stats()`、`trace` 玩家轨迹、`walls`）。
另有零依赖最小示例 `Example.html`（单画布三层，控制台 `engine` / `__lag(ms)`）。

## 4. 运行验收（本机终端命令）

```bash
# 1) 确定性套件（零依赖，自动以 --expose-gc 重启做内存采样）
npm test                       # 等价于：node test/run-checks.cjs

# 2) 真实浏览器探针：自动拉起本机 Chrome/Edge 无头模式 + CDP，
#    包装 rAF 计数、注入真实忙等卡顿、执行 A1–A6 并写 test/reports/browser-probe.json
node test/browser-probe.cjs
BROWSER_CYCLES=200 node test/browser-probe.cjs   # 浏览器内同样跑 200 循环口径

# 3) 手动启动页面（默认 http://127.0.0.1:8123/index.html）
node test/serve.cjs
```

### 实测结果（本次交付时本机运行）

**`node test/run-checks.cjs`：21/21 通过，退出码 0。** 关键输出：

- A1：对照/实验终态 x 均为 **356.000**，最大单帧位移 **4.00px**；连续 5 个卡顿帧后
  保护边沿仅 1 次、恢复边沿 1 次，更新继续；
- A2：手动暂停后 10 普通帧 + 3 卡顿帧 + 10 恢复帧，`manualPaused` 恒 true、
  位置与 `updateCount` 冻结；`run()` 后 5 帧移动约 20px；HUD 暂停同样冻结；
- A3：引擎级 A→B→C 切换 `init=3 / end=2`，移除后 `end=3`；重复 `kill`/`removeLayer`
  `endScript` 仅 1 次；真实游戏两轮切换三层均 `init+2 / end+2`；
- A4：移除探针层后更新计数冻结、受管 interval 被 clear（间谍统计活跃 interval 1→0）、
  `ManualRaf` 挂起回调恒为 1、调度总数 = 触发数 + 1；
- A5：**200 个卡顿-恢复循环**（真实游戏三图层 + 手动 rAF，每循环 1 正常 + 1×250ms 卡顿
  + 2 恢复帧）后图层数恒 3、挂起帧回调恒 1、定时器数 0、`scheduled=fired+1`；
  GC 后 heapUsed 采样 4.81→4.96MB，前/后半段均值比 **1.019**（门槛 1.5）；
  另有 200 次 add/remove churn 后图层与定时器归零；
- A6：200 轻量图层 × 300 帧，平均 **0.008ms**、p95 0.013ms、max 0.083ms
  （门槛 5ms）；真实三游戏层 + 200 压测层（mock ctx + HUD 快照）平均 0.031ms；
- 游戏一致性：水平 1 秒位移 240px、对角归一化位移 ≈240；撞墙被挡且可沿墙滑过；
  金币只计一次分并迁移；星空滚动/边界/计分正确；30 帧 mock 渲染无异常；
- 故障隔离：每帧抛错的图层不影响正常图层，帧链 10 帧后续期，`layerErrors=10`。

**`BROWSER_CYCLES=200 node test/browser-probe.cjs`（HeadlessChrome 158，真实页面）：18/18 通过，退出码 0。**

- 合成方向键按住 350ms 玩家 x 120→208.01（真实键盘事件链路）；
- 真实 `injectLag(200)` 忙等后 Player `lagFrames/suspend/resume` 计数增长并自动回到
  `active=true`，轨迹最大单帧增量 0（卡顿后未按键的采样段）/ 全程无墙体重叠；
- A2 真实卡顿下手动暂停 `upd 69→69` 冻结、位置不变，手动恢复后移动 **103.99px**；
- A3 两次场景切换三层 `init+2/end+2`；A4 探针层 `18→18` 冻结、`destroyed=true`、
  `end=1`、定时器 1→0、`rafPending=1`；
- A5 页面内确定性 200 循环：`lag+200 suspend+200 resume+200`，图层 3、帧链重启后
  `pending=1`，rAF 计数守恒 `scheduled 313 = fired 311 + pending 1 + cancelled 1`；
  其后 5 次真实 150ms 忙等卡顿帧链存活；
- A6 浏览器内 203 图层（含真实 Canvas 绘制与 HUD）平均 **0.063ms**、p95 0.200ms、max 0.400ms；
- 页面无未捕获错误。完整机器可读报告：`test/reports/browser-probe.json`。

> 说明：无头浏览器中单次忙等卡顿有时会被帧调度合并成 2–3 个 >100ms 的 rAF 帧
> （A1 实测 `lag=3`），这正是连续卡顿场景；修复版按边沿计数且逐帧自愈，不受影响。
> 因此浏览器探针的 200 循环口径通过引擎公开 `tick` 接缝做**确定性**驱动（与 Node 套件
> 同一代码路径、同一时间序列），真实忙等注入则用于验证真机事件/时序路径。

## 5. 文件清单

```
choppy.js                  # 修复版图层引擎（浏览器全局 + CJS；可注入调度器/tick 接缝）
index.html                 # 主交付：三层堆叠游戏页面（960×600 Canvas）
Example.html               # 零依赖最小三层示例（方向键 + HUD + __lag 探针）
favicon.png                # 原 Choppy 资源
game/
  game.js                  # 游戏世界/碰撞/计分/渲染/装配（浏览器与 Node 测试共用，UMD）
  main.js                  # 页面装配、控件、快捷键、window.__GAME__
  style.css                # 页面样式
test/
  run-checks.cjs           # A1–A6 + 游戏一致性确定性套件（node:assert，零依赖，21 项）
  browser-probe.cjs         # CDP 真实浏览器探针（内置静态服务、自动探测 Chrome/Edge）
  serve.cjs                # 零依赖静态服务器（亦可被探针复用）
  reports/
    run-checks.log         # 最近一次 Node 套件完整输出
    browser-probe.json     # 最近一次 200 循环浏览器探针结构化报告
GAME-README.md             # 本文档
```

仓库原有的 RepoRewind（`src/`、`ui/` 等）文件保持不变；其原有测试脚本保留为
`npm run test:repo`（需自行安装依赖）。本次任务的验收入口是 `npm test`。

## 6. 验收矩阵

| 要求 | 落地位置 | 自动化证据 |
| --- | --- | --- |
| 卡顿结束后临时停下的图层自动恢复、不补算时间、不瞬移穿墙（A1） | `choppy.js` `tick` / `_applyLagProtection`；`game/game.js` 步长上限+碰撞 | run-checks A1 两项；browser-probe A1 四项 |
| 手动暂停卡顿前后保持暂停、不被唤醒（A2） | `_manualPaused` 独立通道；`pause()/run()` | run-checks A2 两项；browser-probe A2 三项 |
| 场景切换新逻辑从初始化开始、旧清理恰好一次（A3） | `ChScene.rebind` + 代次守卫 `_runEndOnce` | run-checks A3 三项；browser-probe A3 一项 |
| 移除图层不再更新、无定时器/帧回调残留（A4） | `removeLayer→kill`、快照遍历、受管定时器、单帧链 | run-checks A4 两项；browser-probe A4 三项 |
| 200 次卡顿恢复后图层/帧回调数不增长、内存平稳（A5） | 无状态累积的逐帧保护；单链 rAF；资源随代次释放 | run-checks A5 三项（含内存比值 1.019）；browser-probe A5 三项（200 循环精确边沿） |
| 200 图层单帧更新 ≤5ms（A6） | 热路径零分配快照外的极简状态机、计数器 | run-checks A6 两项（0.008ms / 0.031ms）；browser-probe A6（0.063ms） |
| 游戏状态与交互正确一致 | `game/game.js` 纯逻辑 + 分轴碰撞 + 计分幂等 | run-checks 游戏一致性五项；browser-probe 真实按键/切换/移除 |
