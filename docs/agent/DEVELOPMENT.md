# 开发、测试及发布

工作分支 agent-dev；主源码 ts/。当前基线 Node.js 22、npm 锁文件、TypeScript 6.0.3、Vite、Vitest 4、Playwright Chromium（以 ts/package.json 和 lockfile 为准）。Python 3 用于 fnOS 打包。无需真实模型密钥即可执行 CI。

## 本地构建

~~~sh
cd ts
npm ci
npm run build
npm test
npx playwright install --with-deps chromium
~~~

本地开发可用 npm run dev；Agent 同源代理需 build 后启动。参考 ts/agent/README.md：

~~~sh
# 在 ts/ 下运行，以下为占位环境变量
CPA_BASE_URL=http://127.0.0.1:8317/v1 CPA_API_KEY=your-key CPA_MODEL=your-model npm run start:agent
~~~

默认 127.0.0.1:8080（standalone 无用户认证，仅可信环境）；不要公开服务或提交真实 key。CPA 可使用 /v1 base 或完整 chat/completions URL。CPA_TIMEOUT_MS 默认 1800000；fnOS 使用 Unix socket。部署不依赖旧 AIcircuitjs1 应用，Agent 独立路径 /app/CircuitJSAgent/。

## CI 同款测试

在 ts/ 目录：

~~~sh
npm run test:app -- --dist --out=../ci-results/screenshots abs-cccs.txt abs-ccvs.txt abs-vccs.txt abs-vcvs.txt analogmux.txt capac.txt fullrect-sc.txt lrc.txt lrcswitch.txt ota-vca.txt td4.txt
npx tsx scripts/test-agent-bridge.ts
npx tsx scripts/test-agent-runtime.ts
node scripts/test-agent-app.mjs
python3 ../packaging/fnos/build_fpk.py --out ../release
node scripts/test-agent-fpk.mjs ../release/CircuitJSAgent_0.2.0_x86.fpk
~~~

最后文件名按实际版本调整。AgentRuntime.test.ts、AgentWaveform.test.ts 覆盖协议/采样统计等；browser bridge 覆盖原生电路编辑、真实求解、采集、schema、模式一致性、switch、preview、续算；runtime browser 测多轮；test-agent-app 使用真实本地代理和 mock upstream，覆盖 SSE/非流 JSON、CSRF、上下文续跑、取消、导出；test-agent-fpk 验证实际包的结构和模拟 fnOS gateway。常规 UI tests 可用 npm run test:ui，未声明全部在 baseline workflow 执行。CI 文件 .github/workflows/agent-baseline.yml 是准确命令源。

## 开发流程及回归要求

先核对 branch head、当前 tag 和原生接口；以小而独立的逻辑提交推进同一阶段，审查 diff，不重复创建 solver。新元件：检查原生构造/geometry/flags/serialize/restore/stamp/doStep/pin current/registry；验证 add/readback/roundtrip 和正反例，记录 schema 未覆盖部分。新工具：同步 CircuitTools schema、AgentCircuitAPI/Runtime 调度、README、tests；明确 cancellation、timeout、partial failure。新实验：实际电路求解、可复现初始状态、数据 provenance 和统计断言，测试至少覆盖两个不同领域。避免只测 happy path 或固定电路 ID。

已知排错历史：

| 症状 | 已知根因及措施 |
|---|---|
| Playwright evaluate ReferenceError __name | TSX 转译注入 helper 无法在浏览器序列化回调中解析；复杂 evaluate 使用自包含纯 JS 字符串。 |
| TS hidden 属性类型变化 | TS6 HTMLElement.hidden 可不再是简单 boolean；已有代码用 hasAttribute。 |
| 初始 API 读到空/旧电路 | 等待默认 startup circuit 完成后暴露 editor API。 |
| fetch Illegal invocation | 浏览器 fetch 绑定 globalThis receiver。 |
| fnOS 无法识别安装包 | 外层 FPK 与内层 app.tgz 都需 gzip，CI 验 magic/gzip -t/checksum。 |
| 网关 Host 被重写 | 基于可信 identity 与随机 CSRF token，显式跨站拒绝；不得通过关闭认证修复。 |
| invalid token / JSON parse | fnOS 登录过期；保留当前页面，另开页重新登录，再继续。 |
| 默认参数静默生效 | 源码审查 XML 字段，compatible/strict preflight，并读回实际参数。 |
| 开关首个 accepted sample 异常 | 新导通电导配旧节点电压；v0.1.8 native convergence 标志修复，不丢样本。 |
| 后台超时远超设置 | 浏览器节流/冻结可推迟 JS；v0.1.9 MessageChannel 驱动与可见性/调度诊断，冻结仍可能发生。 |
| 比较器不输出高电平 | 原生 open collector，需上拉；这属于电路/元件知识，不是求解器 bug。 |

## 发布

workflow 在 agent-dev push 和手动触发时运行；concurrency 取消同分支旧运行；完整 CI 成功才构建/上传 FPK 并创建 agent-v<version> prerelease。已有 tag/release 不覆盖。真正发布新版本需更新 builder VERSION 与 README 版本示例；workflow 自动选择唯一 FPK 并核对 manifest/文件名版本，读取 docs/agent/releases/v<version>.md 作为发行说明（如存在）。发布后确认 tag 的源码 SHA、CI job、实际 asset URL/名称/大小。用户更新前导出当前电路/会话，安装后刷新。fnOS >=1.1.31、nodejs_v22；内层 app.tgz 校验，Unix socket 生命周期/TERM/KILL；模拟 gateway 不能替代实际 NAS 验证。

只修改文档时不改版本、不声称新发行。当前 workflow 可能重跑整套检查并发现旧 release 已存在。只报告已核实结果。开发环境没有 npm 网络时可使用 GitHub CI 验证；不能把提交成功说成测试成功。
