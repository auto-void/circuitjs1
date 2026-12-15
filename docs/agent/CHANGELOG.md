# Agent 版本历史

历史以 Git commit 和 Release 记录为依据。基线截至 2026-12-16（北京时间）。[Releases](https://github.com/auto-void/circuitjs1/releases)；[Actions](https://github.com/auto-void/circuitjs1/actions)。早期阶段未查到独立 Release 的版本不伪造 tag 或 CI 编号。

| 已核实版本 | 源码提交 | 关键变化、原因与限制 |
|---|---|---|
| 早期 0.1.0–0.1.3 开发阶段 | cdc3d11 → f3039f7（下列提交索引） | 独立 TS 基线、原生 bridge、SSE 多轮、同源代理/UI、fnOS 包与登录、设置变更后继续。早期版本与具体提交的逐版映射未确认。 |
| [0.1.4](https://github.com/auto-void/circuitjs1/releases/tag/agent-v0.1.4) | 099489166f67879c2938439b9336dcbf1e2caa92 | docked Markdown 工作台、会话恢复、统计与 raw FPK 发布；XML 恢复不是动态 solver checkpoint。 |
| [0.1.5](https://github.com/auto-void/circuitjs1/releases/tag/agent-v0.1.5) | f9d47a34b7b7deb9fe6c1609840a31cf075623c4 | 对话选中文本 Ctrl+C 恢复原生复制，避免编辑器拦截。 |
| [0.1.6](https://github.com/auto-void/circuitjs1/releases/tag/agent-v0.1.6) | 2425a9d8807bf5072975b874fdc4a465988a55ee | 9bd19a9 引入 accepted-step capture、measure/get_waveform、read_signals、reset；修复浏览器测试重名。CI [#16](https://github.com/auto-void/circuitjs1/actions/runs/49564357689)。 |
| [0.1.7](https://github.com/auto-void/circuitjs1/releases/tag/agent-v0.1.7) | b2a76ed7278daa28730abdfe2eafa88a4be48d06 | 707932e 增加源审查元件知识、XML schema preflight、复杂结构化编辑及表达式文档；修复 projected record 类型。CI [#18](https://github.com/auto-void/circuitjs1/actions/runs/49572757289)。仍非通用电气校验。 |
| [0.1.8](https://github.com/auto-void/circuitjs1/releases/tag/agent-v0.1.8) | 244fa1d3fc9af391755d6ad045d89881ebc789c3 | a2e014e 增加 fast、performance、pin current/power、detached preview、会话统计和 warning cap 修复；CI #19 暴露开关首样本不一致；244fa1d 修复 SPST/SPDT nonlinear convergence，CI [#20](https://github.com/auto-void/circuitjs1/actions/runs/49582106298) 通过。可能影响旧开关边沿结果，未改测量容差。 |
| [0.1.9](https://github.com/auto-void/circuitjs1/releases/tag/agent-v0.1.9) | 047cb1f36f8ee06ca227b9ead762967d0d909488 | fast 使用 MessageChannel，visibility/deadline/续算诊断；可逆旧上下文归档和 read_history；显式二极管 model reference preflight。CI [#21](https://github.com/auto-void/circuitjs1/actions/runs/49593800708) 全部通过；真实长期后台稳定性未验证。 |

## 早期提交索引（按时间由早到晚）

| 提交 | 意义 |
|---|---|
| cdc3d119 | 隔离 TS simulator baseline |
| 42c4ec02 / 7f7404d9 | native bridge、分压器 smoke、纯 JS browser evaluate |
| 8a56a405 / 49909d4f | streaming 多轮、工具集成、global fetch receiver |
| dc4c8edc / 4c6d94c6 | CPA 同源代理、交互 panel、hidden 属性 |
| bbfdf347 / 32203878 | 独立 fnOS 包及 Unix gateway、double gzip |
| 2efa9f7a / 90d2acae | startup circuit readiness、Host 重写兼容 CSRF |
| f3039f78 | 配置更新保留对话、预算边界 resume |

## 重要技术决策

- 2026-12-15/16：原生 accepted-step measurement 替代模型自制峰值保持和频率计数器；工具验证必须基于真实数据。
- 模拟开关错误通过 200 个样本中一次 0.499955 A 错误首样本反推：平均 0.052249775 A，功耗 0.03737275 W，与 CI 失败一致（正常 0.05 A、0.025 W）。修复 convergence 而非丢弃样本。SPDT 动态测试继续补足。
- UI fast 从 speed throttle bypass 演进为 MessageChannel 批次；不等于 Worker 或完全 headless。真实暂停不可在 JS 停止时强制结束。
- 历史归档可逆且保留完整 session；现有按工具类型/字符长度启发式是阶段性方案，长期采用状态化上下文与语义覆盖。
- 二极管 model preflight 非单独禁止 1N5817，但仍是家族特例。后续统一 ModelRegistry 声明式引用校验。
- 按工程基础/实验平台/高级设计三个阶段连续开发，不再为每个小功能反复让用户运行长 Buck 实测。详细阶段和验收见 ROADMAP。

本次开发文档整理不修改程序版本。


## Unreleased engineering foundation (development slice 1)

- Unified explicit top-level native model-family reference rules and paginated list_models (seven families; nested/parameter coverage still partial).
- Paused get_design / optimistic revision and direct numeric parameter batch patch with whole-batch validation, live ID retention, native undo/recovery, explicit limited rollback contract.
- Tests added for family/order/scope, lazy registry, native divider batch and stale revision. Pending CI; software release remains 0.1.9.

- CI [#23](https://github.com/auto-void/circuitjs1/actions/runs/49605506116) stopped at TypeScript TS7031: get_design destructured an implicitly any component list. Declare typed ComponentRecord/PortRecord at the bridge boundary, retaining strict checking and unchanged tool payload. Feature tests had not run in #23; fix requires a new CI pass.


- CI [#24](https://github.com/auto-void/circuitjs1/actions/runs/49606227926) at 621a2cf: build, 251 unit tests passed (2 skipped), 11 simulator smoke tests, modelFamilies and parameterPatch bridge, runtime/proxy/FPK all passed. Existing 0.1.9 release unchanged.

## Unreleased engineering foundation — slice 2

- Top-level persistent UID/ref metadata in full native XML with duplicate/format validation and permissive repair; retain/paste identity reset and comparison-dump exclusion. Old live IDs and current revision contract preserved.
- Revision-checked ref rename and append, native analyzed scalar topology query (unavailable if stale, bus omitted).
- Added identity unit tests and native roundtrip, duplicate import, labeled/ground topology, stale revision/append browser tests. Full UI copy/undo verification, nested identity, full structural transaction and semantic diff still deferred. Pending CI.

- CI [#25](https://github.com/auto-void/circuitjs1/actions/runs/49608618355) failed at tsc TS7018 (untyped empty nets/omitted arrays in queryTopology unavailable branch). Added explicit discriminated TopologyResult and shared terminal/net/omission types. Strict checking retained; functional tests not executed in #25. Fix pending new CI.


- CI [#26](https://github.com/auto-void/circuitjs1/actions/runs/49609046633) at a945e7a: 253 unit passed (2 skipped), 11 simulator smoke, identity/nativeTopology/revisionAppend, existing bridge/runtime/proxy/FPK all passed. No release overwrite.

## Unreleased engineering foundation — slice 3

- Net-centric build on empty paused circuit, reviewed scalar components, native pin geometry, deterministic spaced default placement, whole-plan validation and one append.
- Revision-guarded connect, explicit scalar label removal with narrow native cleanup constraints.
- Bounded page-local design snapshots/restore and UID-based native design diff; new design-only serializer omits dynamic dumpXmlState and drifting external scopes. Full native restore, not a solver checkpoint.
- Added unit tests and browser regressions for invalid build, actual divider solve, restore/diff/reconnect, and dynamic RC comparison. Pending CI; full mixed structural patch, copy/undo UI and electrical DRC still deferred.


- CI [#27](https://github.com/auto-void/circuitjs1/actions/runs/49612591912) at 962c49b succeeded on first build: 258 unit passed (2 skipped), 11 native smoke, structuredBuild/designSnapshot/designDiff/labelEdit PASS and existing integration/FPK; old release unchanged.

## Unreleased engineering foundation — slice 4

- Unified mixed revision-checked patch (reviewed add/remove/replace, literal move, named-net connect, existing parameter/ref edits), detached preflight and in-place native commit, limited XML rollback semantics. Native async class preparation and cancellation boundary.
- Read-only scalar static connectivity/ideal DC source diagnostics before simulation, advisory dangling/reference checks and explicit coverage.
- Added pure analysis tests plus real mixed native circuit and nonmutating failure tests. Pending CI, no new release.


- CI [#28](https://github.com/auto-void/circuitjs1/actions/runs/49615157979) at 9d4e6ac: 261 unit passed (2 skipped), 11 native smoke, mixedPatch/staticAnalysis PASS, all integration/FPK passed.

## Unreleased slice 5

Engineering foundation slice 5 — acceptance candidate, pending CI. Shared source-reviewed schema adds CurrentElm (cu A, mv compliance V; 0 unlimited), InverterElm (sl native V/ns), LogicOutputElm (th, optional pulldown) and six gate families And/Nand/Or/Nor/Xor/Xnor (in 1..8 creation-only, hi V, pd s, Schmitt flag). Dynamic gate pin allocation uses native allocNodes/setupVolts rather than ChipElm.setupPins. Creation uses 5 V/plain inputs unless specified. Current compliance and gate timing/high-voltage are excluded from direct batch numeric writes pending state adapters. Gate multipin current/power not reviewed; static coverage is external scalar connectivity, not full ERC. Added real digital truth values for two input combinations, three-input gate, current-source solve, cancellation and native editor Ctrl+A/C/V/Z/Y identity regression. Complex transistor/model families, sequential chips, ADC/DAC, nested/bus and full solver checkpoint remain deferred. Version remains 0.1.9 until candidate CI passes and separate release commit is made.

- CI [#29](https://github.com/auto-void/circuitjs1/actions/runs/49616669790) failed at TypeScript build: TS7018 on the gate descriptor pins array; TS2339/TS2698 on untyped Playwright string evaluation results. Explicit [string, Spec] callback return and runtime-validated EditorIdentity/EditorIdentity[] decode at browser boundary; keep all assertions and strict compiler settings. Functional tests were skipped in #29. New CI required.


- [CI #30](https://github.com/auto-void/circuitjs1/actions/runs/49617072500) at d53e40f: all acceptance tests passed, 263 unit passed / 2 skipped, 11 native smoke, digitalGates/currentSource/cancelledPatch/editorCopyUndoRedo PASS, runtime/proxy/FPK all passed.

## v0.2.0 release commit (publication pending)

- Bump fnOS package VERSION to 0.2.0; CI selects exactly one package and checks manifest/filename version equality. Release notes file used by the existing CI-gated immutable prerelease mechanism. No solver or agent functional change from d53e40f. Prior v0.1.9 release unchanged. Verify new run and release asset before reporting publication.

## Unreleased — structured interface consistency
- User Buck session exposed native XML tags accepted by describe but rejected in preview/create, and a mixed-case ref rejected by build. Resolve through the native registry across structured entrypoints; retain reviewed schema gate and net-centric constraints. Expand ref syntax case-sensitively with live-ID/UID exclusions, separate format/duplicate errors, explicit tool descriptions; add unit and browser regression. No solver or release-version changes. CI pending.
