# CircuitJS Agent Alpha

Build the TypeScript app and start the same-origin Node 22 server:

    cd ts
    npm ci
    npm run build
    CPA_BASE_URL=http://127.0.0.1:8317/v1 CPA_API_KEY=your-key CPA_MODEL=your-model npm run start:agent

Open http://127.0.0.1:8080/ and click **AI Agent** at the bottom right. Set model/effort and limits as needed. Settings changes retain the current conversation. Execution limits are per run/resume slice (default 50 rounds, 150 tools). At either limit, click Continue to resume without a new prompt; completed tool calls are never replayed. Stop or a model error also retains the session for retry. New conversation clears history, not the circuit. The session is in memory for the current page; refresh or upgrading does not restore it. The default API base should include /v1 when required by the upstream. A complete /chat/completions URL also works.

Environment: CPA_BASE_URL, CPA_API_KEY, CPA_MODEL, CPA_TIMEOUT_MS (default 1800000), HOST (default 127.0.0.1), PORT (default 8080). Credentials are used only by the server, not returned to the browser. Do not commit credentials. For deployment, configure authentication and access control at the gateway; this standalone alpha has no user authentication. Only bind to a trusted interface. The fnOS build uses a separate Unix-socket-only launcher.

The proxy forwards SSE, including tool deltas, and adapts non-stream JSON replies into SSE. It sends an initial comment and waiting heartbeats until upstream streaming starts; cancellation closes the upstream fetch. The browser panel uses a bounded multi-turn tool loop. Cancel does not roll back prior circuit edits. Complex elements can still be loaded via native netlist; structured editing covers a small initial set. UI is an overlay and does not resize the editor.

CI: existing baseline, native bridge, multi-round integration, and a real local HTTP proxy + browser panel test with a mock CPA. No external API key needed.

## fnOS Alpha

Build with `python3 packaging/fnos/build_fpk.py` from the repository root after building `ts/dist`. CI uploads `CircuitJSAgent_0.1.3_x86.fpk` as `CircuitJSAgent-fnOS-alpha`. Requires fnOS >= 1.1.31 and nodejs_v22. Uses `/app/CircuitJSAgent/`, separate from existing apps; enter CPA settings in the fnOS wizard. Gateway-mode API requires fnOS forwarded user identity. The simulated gateway test does not replace real fnOS installation verification. Save circuit files before restarting. The local Unix socket mode matches the original package (0666); do not treat local clients with socket access as untrusted. No external TCP listener in the FPK.

Packaging note: fnOS FPK is a gzip-compressed tar archive containing a second gzip-compressed app.tgz. Alpha 0.1.0 incorrectly used an uncompressed outer tar. The builder now always writes gzip archives and CI checks the exact magic bytes and runs gzip -t before extraction.

Gateway mode uses a process-local CSRF token returned only by the authenticated config endpoint. The panel includes it in each chat request; it is stripped before forwarding to CPA. This accommodates rewritten Host headers and HTTP clients without Fetch Metadata. Explicit cross-site requests, missing/incorrect tokens and unauthenticated API calls are rejected. Refresh the browser after restarting or upgrading the service.
