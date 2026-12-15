# Agent 架构与技术契约

基线：agent-v0.1.9 / 047cb1f36f8ee06ca227b9ead762967d0d909488（CI #21）。以下「现状」为已实现，「目标」为待开发设计，不混称。源码优先于历史文档。

## 现状：执行路径

用户 → AgentPanel → AgentRuntime（SSE、工具回合、会话）→ CircuitTools（JSON schema、分发）→ AgentCircuitAPI（原生对象桥）→ CirSim / UIManager / SimulationManager → accepted-step hook → AgentWaveform → 测量结果 → 模型。模型请求经同源 Node 22 agent-server 代理 CPA，API Key 不进入浏览器。浏览器中 JSInterface 暴露 CircuitJS1.agent。

| 源码入口（仓库根目录相对路径） | 责任 |
|---|---|
| ts/agent/AgentPanel.ts | UI、预算、取消、统计、恢复、导入导出 |
| ts/agent/AgentRuntime.ts | OpenAI-compatible SSE/JSON、串行调用、历史、压缩、read_history |
| ts/agent/CircuitTools.ts | 工具名称、参数 schema、执行分派 |
| ts/agent/AgentCircuitAPI.ts | catalog/describe/preview/add/update/connect/import/status/仿真/测量 |
| ts/agent/AgentComponentKnowledge.ts | 经源代码复核的参数规则、引脚、表达式文档、XML preflight |
| ts/agent/AgentWaveform.ts | Float64Array 样本、窗口统计、边沿、降采样 |
| ts/agent/AgentRunProfile.ts | 求解、UI、调度及可见性诊断 |
| ts/agent/AgentSession.ts / AgentRender.ts | sessionStorage 压缩恢复、导出校验、Markdown/KaTeX 安全渲染 |
| ts/CirSim.ts / ts/UIManager.ts | 编辑器状态、仿真调度、绘制及采样钩子 |
| ts/SimulationManager.ts | 原生 MNA、矩阵求解、非线性迭代、可变步长、wire current |
| ts/CircuitElm.ts / ts/ModelRegistry.ts | 原生元件、局部/全局模型注册 |
| ts/CircuitLoader.ts / ts/CircuitXMLDeserializer.ts | 原生读入/序列化兼容性 |
| ts/AnalogSwitchElm.ts / ts/AnalogSwitch2Elm.ts | SPST/SPDT，v0.1.8 收敛修复 |
| ts/server/agent-server.mjs | 同源代理、SSE、认证、取消、请求限额 |
| packaging/fnos/build_fpk.py | 双层 gzip FPK；Node 22 运行时和生命周期脚本 |

## 数据、接口与状态

现有工具（具体参数以 CircuitTools.ts 为准）：get_circuit、load_circuit、catalog、describe_component、describe_expression_language、validate_circuit、list_components、preview_components、add_components、update_component、connect、simulate、status、read_signals、reset_simulation、simulate_transient、measure、get_waveform、read_history。

- 原生 XML 是当前交换格式。结构化能力覆盖经审查的 17 类（含 XML-only 的 diode/text；DC/AC source 别名同 native v）。未审查元件仍可由原生 XML 导入，compatible 预检告警，strict 拒绝未覆盖模式，none 显式绕过。不能声称校验了全部电气规则。
- 现有 ID 为 live WeakMap 身份，完整导入/会话恢复后失效。字段投影、detached preview 不修改 live circuit 或分配 live ID。参数修改重 stamp，不等同于全量恢复动态状态。
- 状态至少区分：设计拓扑/参数与 revision（目标）；求解器内部状态（电荷、磁链、时间、表达式状态、积分历史等）；会话及工具执行边界；波形/测量证据。当前 XML 保存部分动态数值，非完整 solver checkpoint；原始 waveform 仅当前页面最近三次 run，未持久化。
- native label 使用 te，电线仅按真实连接点/原生网络关系连接，不假设几何交叉即连接。多端口引脚从原生几何读取，不按元件图标猜测。
- 现有模型引用检查为 d/z/LED 的 mo 对 global registry 及此前 dm 定义；替换导入会清理 local 模型。其他模型家族、嵌套子电路、完整 scope 配置仍缺覆盖。未来以元件/模型 schema 声明 reference family、字段、作用域、定义顺序与依赖，统一查询及校验。

## 数值求解与采样

SimulationManager.runCircuit 负责 MNA 与非线性迭代，原生 adaptive 步长和失败处理。CirSim.onTimeStep 在 accepted step 后（stepFinished、wire current 后）调用 agentAcceptedStep，按真实时间记录信号，而非 UI 帧轮询。不得把采样率等同于 UI FPS。

simulate_transient：duration 为相对秒；start reset/continue；maxTimeStep 显式指定后持续有效；测量 window 是绝对仿真时间。1–16 信号、每次最多 100 万样本且 32 MiB、默认 25 万，最多最近 3 run。每次最多 32 measurements。结束时返回 reason、targetReached、有效步、真实末时刻及部分结果；目标可能多一个 accepted step。频率至少两个上升沿，dutyCycle 为分数；mean/RMS 以真实 dt 右端点保持积分，极值只对应已采样点，riseTime 10–90% 从零基准，settlingTime 只验证观察窗口；无效/null 不是零。minmax 降采样不能证明未采样的峰值。后续 FFT 需处理非均匀采样和混叠。

信号：V(label)、V(id.pin)、V(pin,pin)；I(id) 为 reviewed 标量/native branch；I(id.pin) 正方向流入端口；P(id) 为元件功率，多端口为外部端口功率总和，不含隐含理想电源。开关端口电流按已 stamp 的通断支路及漏电、下拉计算，拒绝未审查的符号语义。

### 调度

interactive 由 UI interval 驱动；fast（v0.1.9）停止普通 interval，独占 updateCircuit(true) 执行，每批约 30 ms，再通过 MessageChannel 主动让权；普通重绘不能同时进入求解。仍在主线程，后台冻结、休眠、不可中断的非线性求解步可能延迟 deadline 检查。固定步长回归一致；adaptive 批次 cadence 可能影响步长序列。不要把批次计时上限说成每次求解必定 30 ms。scope 与 accepted hooks 保留，部分画布刷新节流。
Profile 的 solverBatchMs 包含 wireMs/captureMs/scopeAndStepHookMs，不能重复加总；otherWallMs 是未计量及调度时间，不等于 CPU idle。interactive schedulerWaitMs 可与 UI 计算重叠；fast yield wait 近似显式调度开销。hiddenMs 为观测可见性区间，不代表全部停顿。deadline 采用 performance.now / Date.now 双时钟，冻结时无法抢占。
v0.1.8 开关修复：open 状态改变时标记 converged=false，使新电导对应新解；SPST 冷启动和关断极值测试已通过，SPDT 更全面动态回归仍待补。

## Runtime 与上下文

串行工具调用、回合/工具预算按 slice 限制；取消记录已调用结果，不重放可能已执行的修改；pending suffix 可继续。restore 从 XML 恢复需重新识别 ID、测量；待执行旧调用不重放。原始 history 保留。默认 compaction 保留最近 24 消息，去重经允许工具的旧相同结果；旧 >4096 字符的大型读结果在后续成功同类查询存在时归档，旧 load/validate XML 参数可用索引替代。read_history 通过 index、offset、limit 分页取回原始 JSON message；不执行历史调用。现有压缩按类型和长度，不保证较新查询覆盖旧信息，是技术债。保留 reasoning_content 以兼容后端。禁用 compaction 可发送原历史；仍有 8 MiB 请求上限、2M 字符工具结果、4M 模型响应边界。

## 目标架构（未实现的部分）

六域：元件知识/电路模型/工程状态/仿真执行/数据分析/工程优化；上层 execute_experiment 组合，底层接口仍可单独访问。

1. 统一 ComponentSpec/ModelSpec（设计名待定）：声明原生类型、别名、参数/单位/约束、pin/geometry 适配、模型引用、能力覆盖。以 registry 驱动 build/patch/validate/describe/preview，禁止各工具重复维护不一致 schema。
2. Circuit IR：稳定 uid、可读 ref、nets、layout、settings、模型及 native passthrough；原生 XML 往返和未知属性保留；revision 乐观并发。patch 先计划/校验，再一次 commit，明确失败、undo 与 reset/preserve 状态策略。不要用重导入冒充无损局部编辑。
3. 工程对象存储：design/revision/testbench/run/waveform/report；快照声明 scope=design 或 fullSolver，后者要覆盖原生状态并可重放验证。拓扑分析应以原生连接关系为依据。
4. 实验引擎：可验证的声明式参数/事件/仿真/记录/窗口/断言；明确事件时刻量化及连续性，自动分段、资源上限、取消、失败策略及恢复；共享 capture 和 measurement；sweep/optimization 为实验执行的组合而非新物理引擎。
5. 任务状态化：任务约束、revision、证据索引、验证指标、待解问题；按 provenance、查询覆盖/依赖、重要性进行可逆归档，保留协议兼容及精确回查。不要依赖工具名称与字符数作为长期唯一标准。
6. 独立执行环境：先分离 UI 依赖和 solver I/O，再评估 Worker/headless，仍需浏览器冻结及取消语义验证；独立环境不等于新的求解算法。
7. 高频/小信号分析区分真实 AC、线性化、瞬态注入/扫频、平均模型和周期稳态；清楚披露近似。优化、Monte Carlo 和 corner 记录随机种子、模型/容差、预算与结果，候选设计经显式应用。

## 安全与兼容性

代理仅服务端保存 CPA key；fnOS gateway 依赖可信 forwarded identity、CSRF token、拒绝显式跨站。Unix socket 0666 与原包兼容，不是本地不可信客户端隔离。SSE heartbeat/cancel，日志和导出不得暴露 key。渲染禁用原始不可信 HTML、主动链接及外部图片。mock CPA 不证明所有真实后端兼容，模拟 gateway 不证明所有 NAS 环境可用。


## Engineering foundation slice 1 (development, pending CI)

AgentModelKnowledge.ts declares seven model families from native serializers and uses ModelRegistry.forStoragePrefix to discover loaded registries without eager importing lazy classes. Shared ModelReferenceValidator handles definition order and scope; list_models exposes paged names/scopes/coverage. Component descriptions expose referenced families and batch-editable parameter fields. No new physical model is introduced. Nested references, full model schema and pin layout applicability still require expansion.

Initial get_design / patch_circuit vertical slice: exact serialized XML plus live identity sequence as an optimistic page-local revision; explicit pause required. One batch preflight covers all distinct live targets and direct numeric property edits before commit, one native undo/reanalysis sequence. Complex setters, geometry/node-layout and source-phase mutations are deliberately not admitted; unexpected commit failure attempts value rollback but not full dynamic checkpoint. Stable UID/ref serialization and full structural IR, patch, topology and snapshot remain next milestones. No new release yet.


## Engineering foundation slice 2 (pending CI)

AgentIdentity.ts owns non-electrical top-level metadata in a WeakMap. Native XML serializer attaches valid stable agent_uid/ref only in normal top-level dumps, deserializer preserves on full load (not RC_RETAIN/paste or subcircuit editing). Old native XML requires no new fields. Two-pass uniqueness allocates missing/colliding names without stealing existing refs; Agent preflight rejects explicit duplicates/invalid values. Comparison dump ignores identity metadata; native physical unsaved detection does not include ref-only edits. Page-local revision still binds XML/live identity sequence and is not a durable revision. Existing signal and eN live ID behavior unchanged; revision-checked patch accepts uid/ref and metadata rename, append rechecks revision after asynchronous class loading. query_topology reads native current CircuitNode objects after successful analysis/run, not geometry; partial coverage for scalar external pins, bus/unassigned omitted, node indices local. Full IR compile, topology transaction, persistent project snapshot/diff still future work.


## Engineering foundation slice 3 (pending CI)

AgentBuild compiles reviewed scalar component refs + declared nets to detached native elements and label connections, default spaced grid or explicit placements. Initial empty-circuit restriction prevents accidental replacement. Validation uses actual native pin geometry and rejects unintended pin collisions; no physical/layout or DRC equivalence claim. Revision-checked connect and explicit scalar-label disconnect reuse native element creation/deletion; label deletion restricts scopes/sliders/hints/routed wires. Arbitrary mixed topology edit remains future work.

AgentSnapshots stores bounded in-memory native full XML and design-only XML; CirSim.dumpCircuitDesign uses original serializer without dumpXmlState, external scope drift or sidebar speed/current/power controls, while preserving real parameters (not using native dirty-check's slider exclusion). Canonical XML attribute ordering, UID alignment, native configuration changes and auxiliary/order summary; not circuit-net equivalence. Restore synchronous native loader after class preload and revision recheck; verify identity/type order and report native normalization; XML rollback is not dynamic checkpoint. Snapshot eviction, explicit XML export, page-local lifetime documented. No change to solver equations.


## Engineering foundation slice 4 (pending CI)

Mixed patch preflight plans explicit edits, removals/replacements, detached additions and final-ref connection labels against one paused native revision. No await during commit. Parameter/ref path keeps direct rollback; structural path maintains existing list object and retained element instances, performs native cleanup for removed elements, and uses previous XML on unexpected failure. Replacement creates fresh UID/live identity, default preserves ref; move is literal translation only (source-reviewed scalar subset), no automatic route following. All structural operations deliberately refuse scope/slider/hint/routed-wire dependencies. Full model graph, arbitrary rotation/deletion, semantic disconnect, undo/copy UI regression and dynamic checkpoint remain gaps.

Static analyzer is isolated from native mutable wire closure/solver. Union-find merges actual scalar endpoint coordinate keys, reviewed wire endpoints, same native labelKey and explicit ground. Reviewed constant zero-internal-resistance voltage sources produce pairwise voltage constraints; short and disagreeing parallel constraints are errors, redundant constraints warnings. Dangling/reference hints are advisory, omitted elements mark partial coverage. No claims about nonlinear, bus propagation, hidden composite connections, all floating paths or circuit validity. Native analyzed query_topology remains authoritative after solving.


## Engineering foundation slice 5

Engineering foundation slice 5 — acceptance candidate, pending CI. Shared source-reviewed schema adds CurrentElm (cu A, mv compliance V; 0 unlimited), InverterElm (sl native V/ns), LogicOutputElm (th, optional pulldown) and six gate families And/Nand/Or/Nor/Xor/Xnor (in 1..8 creation-only, hi V, pd s, Schmitt flag). Dynamic gate pin allocation uses native allocNodes/setupVolts rather than ChipElm.setupPins. Creation uses 5 V/plain inputs unless specified. Current compliance and gate timing/high-voltage are excluded from direct batch numeric writes pending state adapters. Gate multipin current/power not reviewed; static coverage is external scalar connectivity, not full ERC. Added real digital truth values for two input combinations, three-input gate, current-source solve, cancellation and native editor Ctrl+A/C/V/Z/Y identity regression. Complex transistor/model families, sequential chips, ADC/DAC, nested/bus and full solver checkpoint remain deferred. Version remains 0.1.9 until candidate CI passes and separate release commit is made.
