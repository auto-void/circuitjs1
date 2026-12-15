# 开发路线图与验收清单

原始需求：《CircuitJS Agent 工具与执行环境技术复盘》[历史原文](reference/technical-review-original.md) 第十九节。保留原始 30 项及顺序，下面的阶段、依赖和验收要求是后续开发安排，不是原文已经实现的功能。当前基线 v0.1.9（047cb1f，CI #21）；发布基线完成 3 项、部分 6 项、未完成 21 项（按条目计，不代表工作量百分比）；开发切片 1–3 已通过 CI #24/#26/#27，切片 4 已通过 CI #28，切片 5 已通过 CI #30；v0.2.0 发行提交待完整 CI 与资产核实，原发行基线统计仍为历史记录。任何状态提升必须附代码/测试/证据。详细历史见 CHANGELOG。

## 阶段计划

- v0.2.x 工程基础：统一 schema/模型引用、IR 与 uid/ref/revision、build/patch、拓扑、静态校验、设计快照、diff；优先完成基础不变量。
- v0.3.x 实验平台：testbench/execute_experiment、自动分段/断言、sweep、诊断/收敛性/DC、工程证据与任务状态化。完整动态快照若需较大内核改造，单列覆盖，不以设计快照冒充。
- v0.4.x 及后续：独立求解环境、FFT/频率/环路、优化与容差、周期稳态、子电路、模型库、布局、SPICE 及工程回归。
- 阶段内连续开发和 CI；整组验收后才要求长时间真实模型测试。不将版本安排理解为发布日期承诺。

| ID | 原定能力 | 状态 | 版本/阶段 | 验收条件与当前覆盖 | 依赖 |
|---|---|---|---|---|---|
| P0-01 | simulate_transient | 完成（当前基础范围） | 0.1.6/0.1.8/0.1.9 | 原生 accepted-step 采集；同一电路 fixed-step 普通/快速模式数值一致；超时/容量/取消返回原因；无额外测量元件。扩展指标见 P1/P2。 | 实验引擎基础 |
| P0-02 | measure、get_waveform | 完成（基础） | 0.1.6 | 无重新仿真查询原始窗口，返回采样数/单位/有效性；minmax 保存桶极值，超范围显式拒绝；长期存储另见 P2。 | P0-01 |
| P0-03 | describe_component | 部分 | 0.2 工程基础 | 统一 schema、参数/引脚/单位/几何/模型引用、native 源证据；未覆盖类型明确标记；典型模拟、数字、混合信号及动态 pin 测试。已有基础审查与 preview；七类声明式模型引用与 list_models 已通过 CI #24；九类新增结构化元件（电流源、反相器、逻辑输出、六类门）通过 CI #30。 | 原生 registry |
| P0-04 | patch_circuit | 部分（开发中） | 0.2 | 原子化 add/remove/replace/move/rotate/connect/disconnect/rename/set 与仿真设置；revision 冲突拒绝，失败无部分变更，未涉及 uid 保留、undo 和 statePolicy 可验证。首切片通过 CI #24；第二切片 UID/ref、set_ref 与 revision-guarded append 已通过 CI #26；第三切片 connect/disconnect_labels 通过 CI #27；第四切片混合 add/remove/replace/move/connect 已通过 CI #28，限 reviewed scalar 无 scopes/sliders/hints/routed wires；旋转/复杂拓扑与完整动态回滚仍缺。 | P0-03,06 |
| P0-05 | validate_circuit | 部分 | 0.2 | 统一语法、参数、模型引用、表达式、拓扑及 solver compatibility；非修改校验、位置明确、错误与告警分级、无 silent defaults；保留兼容 XML。现有 XML schema；七类声明式顶层模型引用已通过 CI #24；身份元数据校验已通过 CI #26；嵌套/定义参数/完整电气校验仍缺。 | P0-03,06,P1-14 |
| P0-06 | 持久化 ref 和 uid | 部分（顶层已通过 CI #26） | 0.2 | 跨 patch、序列化与设计快照身份可追溯；复制/替换无冲突；ref 与 uid 区分，导入旧 XML 明确迁移策略。第二切片顶层 XML 元数据与 live ID 分离，跨保存/加载及重复修复通过 CI #26；单电阻原生 UI 复制/粘贴/撤销/重做身份测试通过 CI #30；嵌套及更复杂 UI 场景仍缺。 | Circuit IR |
| P0-07 | read_signals | 完成（审查范围内） | 0.1.6–0.1.8 | 紧凑查询 V/I/P；标明方向、单位、无效值；非审查语义拒绝，不能假定全器件覆盖。 | P0-03 |
| P0-08 | run_testbench | 未完成 | 0.3 实验平台 | 声明式激励、连续时间分段、采集/窗口/断言，正确处理参数恢复及失败/取消；在非 Buck 夹具上复用。 | P0-01,04,06,09,10 |
| P0-09 | 自动分段续跑及明确超时状态 | 部分 | 0.3 | 自动延续已捕获的 live state、全局预算、取消、聚合时间窗/证据，不自动重放不安全操作；现仅 remainingSeconds/资格建议。 | P0-01,02,08 |
| P0-10 | save_snapshot、restore_snapshot | 部分（CI #27） | 0.2 design；0.3+ fullSolver | 声明快照覆盖；设计/设置/身份往返，若声称 fullSolver 则恢复时间/积分/表达式等动态状态并证明续算一致。会话 XML 不是完整快照。切片 3 增加页内有界原生 XML 设计快照、导出、revision restore 与回读；完整 solver 状态及工程对象持久化仍缺。 | P0-06 |
| P1-11 | build_circuit | 部分（CI #27） | 0.2 | 元件+网络+layout 的 IR 编译，不要求模型算全部坐标；参数/pin/model 验证、导入后核对、未知 schema passthrough；结构化 add/connect 为基础。切片 3 支持空白电路、已审查标量元件及命名网络编译，简单布局；复杂模型/总线/任意原生 passthrough 待补。 | P0-03,05,06 |
| P1-12 | execute_experiment | 未完成 | 0.3 | 统一编译设计/激励/采样/测试/断言计划，结构化返回证据与失败、恢复策略，不以任意代码 eval 代替声明。 | P0-08,09,10 |
| P1-13 | parameter_sweep | 未完成 | 0.3 | 多参数扫描独立工况与可复现 reset/restore，资源预算、失败点、结果索引；不永久污染设计。 | P1-12 |
| P1-14 | analyze_circuit | 部分（CI #28） | 0.2 | 真实连通性、浮空/悬空、短路/冲突、地与参考、器件约束；区分允许的高阻与错误，不以坐标交叉猜网络；诊断定位元件。query_topology 原生标量节点关系查询与过期保护通过 CI #26；切片 4 无求解静态标量连通、理想 DC 冲突、悬空候选通过 CI #28；完整 ERC、总线、复杂内部网络及浮空路径仍缺。 | P0-03,06 |
| P1-15 | diagnose_simulation | 未完成 | 0.3 | 区分解析、矩阵、非线性收敛、采集、超时、浏览器调度；返回证据、可能原因和可验证修复建议；当前仅 error/status/profile。 | P1-14,P0-01 |
| P1-16 | check_convergence | 未完成 | 0.3 | 受控步长与容差比较，重复实验，报告误差/失败，不将 solver 无报错等同于数值收敛验证。 | P1-12,13 |
| P1-17 | render_circuit、render_waveform | 未完成 | 0.4 | Agent 可调用的可视证据，原生渲染和波形时间轴、信号/单位/窗口、布局问题标识。UI 已有渲染不算工具完成。 | P0-02,P1-14 |
| P1-18 | diff_circuit | 部分（CI #27） | 0.2 | 稳定身份上的元件/参数/nets/layout/settings 语义差异，避免只比较 XML 字符串；可追踪 revision。切片 3 UID-based native design diff，排除 dumpXmlState；未实现完整网络等价、模型参数语义差异或持久历史。 | P0-06,10 |
| P1-19 | 批处理求解环境 | 部分 | 0.4 | fast 已脱离 UI interval，仍主线程/UIManager；真正批处理需明确独立执行、复用原生内核、隔离/取消/资源上限、数值交叉验证。 | P0-01,P1-12 |
| P1-20 | AC、DC、环路响应分析 | 未完成 | 0.3 DC；0.4 AC/loop | DC operating point 已有 reset 选项，不是完整分析工具；DC sweep、真实/近似 AC 与 loop gain 明确方法、适用范围、基准测试；不能把任意开关瞬时线性化当环路响应。 | P1-12,13,16 |
| P2-21 | optimize_circuit | 未完成 | 0.4+ | 目标/约束/标准值、多候选、预算/种子、测量证据及 Pareto；显式应用候选。 | P1-12,13 |
| P2-22 | Monte Carlo 分析 | 未完成 | 0.4+ | 定义分布/相关性/容差、可复现 seed、失败统计与良率、置信区间及原始结果索引。 | P1-13 |
| P2-23 | Corner Analysis | 未完成 | 0.4+ | 明确 corner 组合、模型与边界，报告最坏点和遗漏，恢复原设计。 | P1-13 |
| P2-24 | 周期稳态求解 | 未完成 | 0.4+ | 基于周期状态残差和稳定性，证明误差界；非简单延长瞬态后宣称 PSS。 | P0-10,P1-16,20 |
| P2-25 | 层次化子电路 | 未完成 | 0.4+ | 模型/实例独立身份、端口/作用域/嵌套引用、原生兼容、递归与冲突诊断。 | P0-03,05,06,P1-11 |
| P2-26 | 真实器件模型库 | 未完成 | 0.4+ | 来源、授权、版本、适用范围、模型映射、参数/温度适用性；等效模型不冒充真实器件。 | P0-03,05 |
| P2-27 | 自动布局与布线 | 未完成 | 0.4+ | 基于 nets 生成可读图，避免遮挡、错误交叉连接、重叠和越界；电气等价验证。 | P1-11,14,17 |
| P2-28 | SPICE 网表导入导出 | 未完成 | 0.4+ | 明确支持子集、模型/表达式/单位映射、拒绝不支持语义、往返及交叉仿真；不声称完全兼容。 | P0-03,05,P1-11 |
| P2-29 | 测试报告及数据导出 | 部分 | 0.3/0.4+ | 有会话 JSON 及统计；需工程报告与原始 waveform/run/revision 持久索引、机器可读测量/断言/版本/方法。 | P0-02,P1-12 |
| P2-30 | 回归测试系统 | 部分 | 全阶段 | 现有 unit/native smoke/bridge/runtime/proxy/FPK CI；扩展模拟/数字/混合信号/行为源/故障/大电路可复现工程夹具及能力覆盖矩阵。 | 各阶段 |

## 横切需求（来自原复盘其他章节，不因 30 项表格而丢失）

- describe_expression_language：已实现基础语法、select、lastoutput/timestep、引用等；持续源证据回归；integ 不支持。行为状态更新需 accepted step 语义。几何 preview 已实现；layout check 仍缺。
- 工程单位解析与 SI 规范化、统一错误协议（code/details/recoverable/suggestion）、设置/瞬时/统计/derived 来源区别。当前 SI 为主；部分结构化错误、窗口和单位已有，尚未统一所有工具。
- 增量查询 sinceRevision、query_circuit、get_design_summary、工程对象 Design/revision/testbench/run/waveform/report 持久化；已支持字段投影与可逆归档，不代表任务状态管理完成。
- FFT、noise、sensitivity、DC operating point/DC sweep、AC/loop gain、PSS：保留原第十三节需求；FFT/噪声/灵敏度需单独方法与有效域，非原生能力必须明确近似。
- render_circuit、render_waveform、check_layout；波形视图与原始证据分开。
- 资源管理：每个工具的墙钟/样本/内存/调用预算、可取消及部分结果；明确浏览器冻结限制，不宣称后台可靠性已解决。
- 回归验收矩阵：线性 RLC 与 RC、运放/比较器、二极管及 SPST/SPDT、数字计数/触发器、行为模型、混合信号、Buck、非法模型/浮空/冲突、导入兼容、撤销/取消/恢复、真机与 mock CPA 网关。覆盖不足明确列未验证。
- 原复盘提出 6–12 次调用目标（原基线 48 次，不计最终答复；工程估计，不是 SLA）。以复杂度、功能覆盖、正确性及用量综合衡量，禁止为达次数目标减少必要验证。最新同提示词 34 次。

## 更新规范

每个条目完成时更新状态、提交/测试链接、限制与剩余验收项。新的横切需求可追加，不删改历史 30 项。历史原文不做追溯性改写；实际源码与 CI 优先于设计提案。

## v0.2.0 验收候选

CI #28 已确认前四切片基础。切片 5 扩展电流源、反相器、逻辑输出及六类门电路，原生数字真值、三输入门、电流源、取消和编辑器复制/撤销/重做验证通过 CI #30。五个切片已验收；发行 0.2.0 待 CI 与 release asset 核实。阶段发行不等于 30 项完整愿景完成；复杂模型、总线/嵌套身份、任意事务、完整 ERC、solver checkpoint、工程对象持久化仍需推进。

### v0.2.x follow-up (pending CI)
P0-03/04/06, P1-11: unify native tag/class resolution for describe and structured creation; accept mixed-case refs excluding live IDs and UIDs; clarify named-net build vs coordinate wiring. New unit/browser regression added; existing status unchanged until CI evidence.
