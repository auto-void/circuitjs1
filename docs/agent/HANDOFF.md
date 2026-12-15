# 当前开发交接

更新：2026-12-16（北京时间）。上一已核实发行基线是 agent-v0.1.9 / 047cb1f36f8ee06ca227b9ead762967d0d909488，[CI #21](https://github.com/auto-void/circuitjs1/actions/runs/49593800708) 完整通过并发布 [FPK](https://github.com/auto-void/circuitjs1/releases/download/agent-v0.1.9/CircuitJSAgent_0.1.9_x86.fpk)（2021564 bytes）。本文件随文档提交，软件基线 SHA 不等同于分支最新文档 SHA。后续接手前检查实际 head、CI 与 Releases。

## 已完成、可信证据

- 已有可在 fnOS 运行的同源 CPA 代理与 Agent 工作台、SSE/JSON、多轮调用、限额/继续/取消、会话导入导出及 usage/time 统计。
- 原生采样、测量、compact signals、部分多端电流/功率、元件知识、结构化编辑、XML preflight、detached preview。
- 0.1.8 SPST/SPDT convergence 修复；0.1.9 cooperative fast、可见性/调度诊断、partial continuation metadata、旧上下文归档及 diode refs。
- 用户真实 0.1.9 前台为主 Buck：7/7 run complete、1,740,001 accepted steps、28.086 s 求解墙钟、35 模型轮/34 调用、总 730.569 s、706908/31386 input/output tokens。原始会话导出由用户保留，脱敏摘要见 BENCHMARKS。0.1.8 后台结果不同，不可直接归因版本。

## v0.2.0 工程基础验收与发行（5/5 切片通过，发行 CI 待核实）

首个切片：AgentModelKnowledge.ts 七类模型注册描述及共享引用校验、list_models、get_design 与 revision-checked patch_circuit 的直接数值参数批量操作；新增跨模型族及批量编辑回归，[CI #24](https://github.com/auto-void/circuitjs1/actions/runs/49606227926) 已通过（621a2cf，251 unit passed/2 skipped，11 native smoke passed，modelFamilies/parameterPatch PASS）。切片 2 提交顶层 XML 持久 uid/ref、set_ref、基于原生节点的 query_topology、revision-guarded append 已通过 [CI #26](https://github.com/auto-void/circuitjs1/actions/runs/49609046633)（a945e7a，253 unit passed/2 skipped、11 native smoke、identity/nativeTopology/revisionAppend PASS）。切片 3 增加空白电路 net-centric build、revision connect、显式标量标签删除、页内快照/restore 与 native design diff 已通过 [CI #27](https://github.com/auto-void/circuitjs1/actions/runs/49612591912)（962c49b，258 unit passed/2 skipped，11 smoke，structuredBuild/designSnapshot/designDiff/labelEdit PASS）。切片 4 混合 revision patch 与静态诊断通过 [CI #28](https://github.com/auto-void/circuitjs1/actions/runs/49615157979)（9d4e6ac，261 unit passed/2 skipped，11 smoke，mixedPatch/staticAnalysis PASS）。切片 5 扩展共享 schema 和数字/电流源、真实 UI copy/undo/redo 与取消回归，已通过 [CI #30](https://github.com/auto-void/circuitjs1/actions/runs/49617072500)（d53e40f，263 unit passed/2 skipped，11 native smoke，digitalGates/currentSource/cancelledPatch/editorCopyUndoRedo PASS，全部集成及 FPK 成功）。当前发行提交升级 builder 至 0.2.0，发布由完整 CI 成功后触发；实际 release/tag/asset 尚待核实，不覆盖 v0.1.9。用户真实综合测试后进入 v0.3.x 实验平台，保留复杂模型、总线、事务与工程持久化债务。优先处理共享基础，避免零散地添加 Buck 专用功能。按照 ROADMAP P0-03/04/05/06/10、P1-11/14/18，先设计并审查原生数据映射、revision、身份持久化方案，再实现通用 registry/IR、build/patch、拓扑与模型校验、design snapshot/diff。完成一个一致的最小 vertical slice 后扩展元件/模型族。不要强制逐小版本人工实测；使用 CI 和多领域夹具批量验收。

具体入口：
1. AgentComponentKnowledge.ts 与 ModelRegistry.ts、原生 loader/serializers：把分散规则变为通用能力 schema，研究每类 model family 的定义及作用域。
2. AgentCircuitAPI.ts、CirSim.ts 原生 undo/load/edit/geometry：身份、revision、原子 patch、布局/连接及明确动态状态影响；验证 UI 修改与 Agent 修改同步。
3. CircuitTools.ts：统一工具协议（参数/错误/能力覆盖），保持旧 API 兼容及弃用说明。
4. tests：原生真实求解，RLC/模拟/数字/行为/混合信号，多模型家族、非法操作、撤销、往返、并发 revision、取消、未改变 uid；不得只用 Buck 作为验收。
5. 然后进入 v0.3.x 声明式实验与任务状态化上下文；复用基础设施，减少 34 次工具调用及模型耗时；v0.4.x+ 高级分析见 ROADMAP。

## 技术债、风险及未验证事项

| 事项 | 状态及处理 |
|---|---|
| 模型校验特例 | 统一七类 top-level 显式引用校验通过 CI #24；嵌套、模型参数、pin layout 适用性、未加载 registry 仍需补。 |
| 历史压缩语义 | 最新同类工具结果可能仅查询子集，不能等价替代完整旧结果；可逆索引保留，未来按数据覆盖与任务依赖归档。 |
| 稳定 ID/版本 | WeakMap id 完整导入即失效；已有页内 revision（CI #24）及顶层 XML 持久 uid/ref（CI #26）；旧 live ID 仍失效，嵌套身份和工程 revision 尚缺；切片 5 UI copy/undo/redo 回归通过 CI #30。 |
| 事务和状态 | 切片 3 build/label edit 与 XML restore 通过 CI #27；切片 4 混合 reviewed scalar 结构事务通过 CI #28，限制 scopes/sliders/hints/routed wires、literal move；异常 rollback 重载 XML。XML 不是 solver state，页内 snapshot 不跨刷新，取消不回滚已执行操作。 |
| 波形存储 | 最近 3 run、当前页、32 MiB/run；无持久化与自动跨 run 拼接。 |
| 快速调度 | MessageChannel 不保证后台冻结可运行，需同电路同版本前后台对照；单非线性步可能超过批次预算。 |
| SPDT | 修复两类开关；SPST 动态电流/power 回归通过，更全面 SPDT 切换及下拉测试待补。 |
| 组件知识 | 仅 curated coverage，未知元件、辅助 schema、模型族及复杂 pin/内部功率仍需补。 |
| 工程测量 | 无自动 testbench/sweep/优化/FFT/AC/loop/PSS；不能把普通瞬态稳态判断冒充控制环路裕度。 |
| 代理兼容 | mock CPA 和模拟 fnOS gateway 通过，真实后端模型名称解析、usage、网络错误及实际 NAS 仍可能有差异。 |
| 性能统计 | modelMs 是含请求/推理等待时间；没有精确 per-round cached token 成本，actual default model 未导出。 |

## 已决定不做的捷径

不写型号黑名单或 Buck 专用测试逻辑；不忽略错误样本、不篡改容差、不编造模型语义；不在现阶段仓促迁移 Web Worker 或重复实现内核；不把文本压缩误称语义任务状态；不把示例阈值当用户要求；不覆盖旧 release；不把源文档中的建议误写为已实现。所有新技术决策留在 CHANGELOG/ARCHITECTURE，进度维护 ROADMAP。

## 接手检查表

阅读 AGENTS.md、ROADMAP、ARCHITECTURE、DEVELOPMENT；核实当前 SHA 和真实测试状态；选择一个相互依赖的阶段目标；按验收标准实现、测试并记录。仓库文档是持久开发记忆，不依赖任何特定聊天历史。保留用户私有会话在本地，公开材料用脱敏夹具与测量摘要。没有完成的工作不做异步交付承诺。

## 下一阶段入口：v0.3.x

先核实 v0.2.0 发行与用户真机综合测试。优先统一声明式 experiment/testbench 执行协议与状态策略、全局预算/自动连续分段、实际采样/测量/断言；随后 parameter_sweep、诊断及收敛性、DC 与任务证据管理。不得把原生 XML 恢复当作动态 checkpoint，不重复实现求解器；继续维护 v0.2.x 覆盖限制。

## v0.2.x follow-up (CI pending)
CI #31 passed release workflow. User real v0.2.0 Buck session exposed alias inconsistency and uppercase-only ref rejection; repair: shared native tag resolver for all structured creation paths, mixed-case refs with reserved live-ID/UID namespaces, explicit net-centric build contract and error messages. New tests pending CI; old release unchanged. Continue with general context-budget/coverage work after validation; no Buck-specific behavior.
