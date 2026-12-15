# CircuitJS Agent Alpha

Build the TypeScript app and start the same-origin Node 22 server:

    cd ts
    npm ci
    npm run build
    CPA_BASE_URL=http://127.0.0.1:8317/v1 CPA_API_KEY=your-key CPA_MODEL=your-model npm run start:agent

Open http://127.0.0.1:8080/ and click **AI Agent** at the bottom right. Set model/effort and limits as needed. Settings changes retain the current conversation. Execution limits are per run/resume slice (default 50 rounds, 150 tools). At either limit, click Continue to resume without a new prompt; completed tool calls are never replayed. Stop or a model error also retains the session for retry. New conversation clears history, not the circuit. Session recovery uses a compressed per-tab sessionStorage checkpoint, plus explicit JSON export/import. After refresh click Restore last session; XML reload resets simulation state and old IDs, and pending mutations are not replayed. Browser storage quotas apply; use manual exports for durable backups. The default API base should include /v1 when required by the upstream. A complete /chat/completions URL also works.

Environment: CPA_BASE_URL, CPA_API_KEY, CPA_MODEL, CPA_TIMEOUT_MS (default 1800000), HOST (default 127.0.0.1), PORT (default 8080). Credentials are used only by the server, not returned to the browser. Do not commit credentials. For deployment, configure authentication and access control at the gateway; this standalone alpha has no user authentication. Only bind to a trusted interface. The fnOS build uses a separate Unix-socket-only launcher.

The proxy forwards SSE, including tool deltas, and adapts non-stream JSON replies into SSE. It sends an initial comment and waiting heartbeats until upstream streaming starts; cancellation closes the upstream fetch. The browser panel uses a bounded multi-turn tool loop. Cancel does not roll back prior circuit edits. Complex elements can still be loaded via native netlist; structured editing covers a small initial set. The Agent panel docks on desktop and remains an overlay on narrow screens. Markdown and KaTeX are bundled locally; untrusted HTML, active links and external images are not rendered. Usage statistics are reported only when CPA supplies them; enable the optional stream_options request if supported. Duplicate older read-only results are compacted in transmitted context; the archive is unchanged. Execution budget can be edited during a run and applies at the next boundary.

CI: existing baseline, native bridge, multi-round integration, and a real local HTTP proxy + browser panel test with a mock CPA. No external API key needed.

## fnOS Alpha

Build with `python3 packaging/fnos/build_fpk.py` from the repository root after building `ts/dist`. CI uploads `CircuitJSAgent_0.2.0_x86.fpk` as `CircuitJSAgent-fnOS-alpha`. Requires fnOS >= 1.1.31 and nodejs_v22. Uses `/app/CircuitJSAgent/`, separate from existing apps; enter CPA settings in the fnOS wizard. Gateway-mode API requires fnOS forwarded user identity. The simulated gateway test does not replace real fnOS installation verification. Save circuit files before restarting. The local Unix socket mode matches the original package (0666); do not treat local clients with socket access as untrusted. No external TCP listener in the FPK.

Packaging note: fnOS FPK is a gzip-compressed tar archive containing a second gzip-compressed app.tgz. Alpha 0.1.0 incorrectly used an uncompressed outer tar. The builder now always writes gzip archives and CI checks the exact magic bytes and runs gzip -t before extraction.

Gateway mode uses a process-local CSRF token returned only by the authenticated config endpoint. The panel includes it in each chat request; it is stripped before forwarding to CPA. This accommodates rewritten Host headers and HTTP clients without Fetch Metadata. Explicit cross-site requests, missing/incorrect tokens and unauthenticated API calls are rejected. Refresh the browser after restarting or upgrading the service.

CI publishes a prerelease with the raw FPK after successful tests. Existing releases are not overwritten. Download from GitHub Releases, or use the CI artifact fallback.

Native Ctrl+C / Cmd+C on selected Agent conversation text is reserved for the browser, even when the keyboard event targets BODY; editor copy is unchanged without a selection in the panel.


## Native transient acquisition (0.1.6)

- `simulate_transient`: relative duration; reset or continue; capture 1–16 named scalar voltage, differential pin voltage, native two-terminal current/power signals; optional absolute-time measurement windows. Accepted solver steps, not frame polls. Stops at first accepted step at/after target, timeout, cancellation, error or sample capacity. Explicit maxTimeStep persists. No extra measurement elements.
- `read_signals`: compact latest valid solver values. `reset_simulation`: native reset, no import or ID change.
- `measure` and `get_waveform`: query last three run IDs in current page, even after circuit edits; not persisted in session exports. Default 250000 samples; maximum 1000000 and 32 MiB per run, last three kept. Min/max downsampling preserves extrema per index bucket, not continuous-time peaks.
- SI units. Mean/RMS use actual accepted-step durations (right-endpoint hold). Extrema and edges are based on accepted samples; no claim about unsampled extrema. Frequency uses rising-edge intervals; dutyCycle is fraction. Settling time is relative to window start and verified only within recorded window; tolerance and overshoot/undershoot in absolute signal units. Partial run windows outside captured range are invalid. Metrics without enough samples/crossings return null. Multi-terminal current, FFT, true AC analysis, testbench event scheduling and batch sweeps are not implemented here.


## Component knowledge and schema preflight (0.1.7)

`describe_component` accepts type or types (up to 16 class names/XML tags). The curated source-reviewed schemas cover basic RLC, voltage/rail sources, analog switches, op-amp, open-collector comparator, VCVS/VCCS, scalar labels, diode and text. Other native classes remain available via XML; no unreviewed pin semantics are invented. Structured add supports reviewed editable types, loads native lazy modules, and accepts finite SI numbers, bounded strings and booleans. Behavioral inputCount is creation-only. Diode model and text annotation editing remain XML-only. Read actual pins after creation. Native reset is separate; local edits restamp and are not full solver-state checkpoints.

`validate_circuit` is non-mutating XML schema preflight, strict by default. It rejects malformed XML, unknown XML tags/attributes on reviewed types, invalid numeric tokens, coordinate errors and expression syntax errors; strict refuses unreviewed native schemas and auxiliary/nested state. It does not validate full electrical behavior or model/reference existence. Agent load_circuit defaults to compatible preflight, rejecting known errors and returning explicit coverage warnings; strict and none are selectable. Legacy text has no strict schema coverage. Native import and session restore retain existing compatibility. `describe_expression_language` documents native syntax and can parse-check an expression. list_components supports fields projection, retains id, and exposes reviewed parameters and pin names.


## Run performance and pin preview (0.1.8)

Transient mode defaults to interactive. Explicit `mode:"fast"` bypasses the realtime speed throttle, uses approximately 30 ms solver batches and limits intermediate canvas draws to about 5 Hz. Accepted-step hooks, native scope sampling, wire current updates and solver equations are retained. Single nonlinear steps may exceed the batch budget. Fixed-step equivalence is regression-tested; adaptive cadence can change step selection. Performance counters in both modes distinguish analysis/stamping, scope setup, inclusive solver batches, nested wire/capture/scope timing, painting and measurement computation. No guarantee of a particular speedup on different circuits or browsers.

`I(id.pin)` reports positive current into a reviewed scalar terminal. Analog switches reconstruct terminal current from stamped branches and account for off leakage and pulldowns; legacy I(id) reports the native branch current. P(id) retains native two-terminal power; for reviewed multi-terminal/rail elements it reports net external terminal power, excluding hidden ideal supplies. Unreviewed current semantics are rejected.

`preview_components` constructs detached reviewed components using native placement geometry and returns parameters/pins without assigning live IDs or committing circuit changes. Lazy modules may be loaded. `describe_component` also explains cir/dm/o and lists existing diode models. Scope auxiliary XML remains partially validated. Preflight errors cannot be hidden by the warning cap.

Saved session JSON includes elapsed, completed model-round and tool timings, reported-token coverage and totals (null when unavailable). Old session imports keep compatibility and explicitly mark incomplete historical statistics. New conversation resets counters. Batch edits, deletion, topology query and persistent component IDs remain deferred.

### Analog switch convergence correction

A switch changing its open state during nonlinear iteration must invalidate the previous solution. Both SPST and SPDT switches now mark the solver unconverged on state changes, preventing acceptance of voltages from the previous conductance. The SPST cold-start and off-transition regression checks mean and extrema without discarding the first sample. This is a native solver correctness fix, applied in both run modes; it may change switching-edge behavior compared with older versions.


## Cooperative driver and historical context (0.1.9)

Fast transient runs own their solver batches and cooperatively yield through MessageChannel instead of the UI setInterval and polling timers. The normal UI timer is stopped during fast captures and ordinary repaint callbacks cannot enter the solver while the driver owns it. Native analysis/stamping, scope data, accepted-step hooks, 30 ms batch budget and final drawing are retained. Browser freezing/suspension can still delay or stop any main-thread JavaScript; wall-clock deadline checks run at batch boundaries and accepted steps, not while suspended or inside an uninterruptible solver step. Profiles report observed page visibility changes, hidden elapsed time, scheduler yield count/wait/max/long waits. Interactive yield wait overlaps UI work and is not CPU idle. Partial results expose remaining duration and advisory live continuation eligibility, not persistent checkpoints; new capture windows do not merge raw samples.

The existing context compaction checkbox now also archives selected old large circuit snapshots, lists, previews, waveforms and superseded XML arguments in transmitted context, retaining exact originals in the runtime/session. Tool ordering, IDs, assistant reasoning, user instructions, measurement results and errors are retained. Recent messages and latest per-tool successful snapshot stay available. read_history retrieves paginated original message JSON by zero-based archive index, without replay. Disable compaction for exact original context. No claim of a fixed token reduction.

Explicit top-level diode model references (d/z/LED) are checked against global model names and preceding dm definitions during preflight, including compatible mode. Current local registry entries cannot satisfy a replacement import unless defined in the new XML. Other model families/nested references remain outside this check. Batch editing and testbench automation remain deferred.


## Developer continuity

For architecture, roadmap, benchmark evidence, development/testing and handoff, start at [AGENTS.md](../../AGENTS.md) and [HANDOFF.md](../../docs/agent/HANDOFF.md). Historical sections above describe their original version; the current limitations are tracked in the roadmap and handoff.


## Engineering foundation — in development (not a new release)

Source-reviewed model family descriptors now drive explicit top-level model reference validation and list_models. The seven native registry families are diode, bjt, fet, relay, logic, pinLayout (reviewed chip tags), subcircuit. Registry discovery is lazy-safe: unavailable global registries report warning (compatible) or error (strict), not guessed absence. Earlier definitions count only in the same family. Existing local registry models do not satisfy replacement imports. Unreviewed model parameters, nested references, pin-layout applicability and omitted/default model resolution remain incomplete. UNKNOWN_DIODE_MODEL is retained as a compatibility code from the same generic validator.

get_design captures a paused circuit and exact native XML/live-ID revision token; optional pause and XML. Tokens are page-local and conservative (saved dynamic state can change them), not persistent IDs or full solver checkpoints. patch_circuit initially supports 1..256 distinct live set_parameters operations for the batchEditable numeric fields. All planned writes are preflight-validated before any live mutation, stale revision and duplicate IDs are rejected, no reimport, existing IDs retained. Nontrivial setter, topology/node-layout and source phase changes are deferred. Unexpected commit errors restore direct parameter values, attempt geometry/restamp recovery and explicitly report incomplete dynamic-state rollback. Native undo/recovery persistence is attempted; postcommit persistence failure is a warning. No claim of full structural transactions or cross-import identity. See ROADMAP/HANDOFF; CI must verify this development slice.


## Engineering foundation slice 2 — development

Top-level XML persists agent_uid (u + 32 lowercase hexadecimal characters) and agent_ref (case-sensitive ASCII letter followed by letters/digits/underscore, 1..64 characters; reserved live eN and native UID namespaces). Live eN IDs and page revision remain separate. Native full saves/loads (including undo snapshots) carry metadata; retain/paste and subcircuit definitions do not inherit top-level identity. Native permissive load repairs malformed/duplicate metadata (first valid occurrence wins); Agent preflight rejects invalid/duplicate explicit values. Comparison dumps omit metadata, so generating IDs alone is not a physical design edit; ref-only edits are tracked by Agent revisions/undo dumps, not native physical modified comparison. Legacy text/other tools that discard attributes lose persistent metadata; refs are circuit-local and may be reused after deletion. Nested identities are not supported. patch_circuit accepts live ID, uid or ref, and set_ref with whole-batch final uniqueness validation; signal syntax still uses live eN IDs.

query_topology uses current native analyzed node object identity, not geometric intersection. Requires paused successful run since last edit; refuses stale/failed analysis, lists scalar external pins, labels and ground, omits bus/mixed-width or unassigned ports. Native unconnected seed indices are hints only; not full electrical DRC. Net IDs are analysis-local. get_design now includes uid/ref; add_components supports optional expectedRevision checked again after lazy loading, allowing a revision-guarded append without reimport. General atomic structural patch, layout moves/deletes/disconnect, snapshot/diff and nested topology remain unfinished. CI pending for this slice.


## Engineering foundation slice 3 (development)

- build_circuit: empty paused circuit, exact expectedRevision, 1..128 reviewed components, named scalar nets (<=256, <=512 external pins), explicit placement or simple spaced grid. Detached native component/pin construction and all net checks precede append. Reject duplicate names/pins, unknown ports, unintended coordinate coincidence and multiple declared ground nets. Explicit wires/labels are generated by the compiler rather than requested as IR components. Does not guarantee no visual overlaps, aesthetic routing, electrical validity, or unsupported component coverage.
- connect accepts optional expectedRevision (uid/ref in pin.id in that mode). disconnect_labels removes explicit scalar label objects, not arbitrary electrical connections; scopes/sliders/hints/routed wires deliberately excluded in removal slice. Reanalyze and measure before claiming isolation. Full arbitrary move/delete/replace/route/atomic mixed patch still pending.
- save_snapshot/list_snapshots/diff_circuit/restore_snapshot: page-local store (8 entries, 8M combined UTF-16 characters, <=2M per XML), oldest eviction reported; optional XML export on save. Native saved XML plus a native design-only serialization; not deterministic full solver state. Design-only serialization omits dumpXmlState, external scopes and sidebar speed/current/power controls, retains actual slider-controlled parameter values, identity and native settings/auxiliary. Some native dumpXml fields may represent operating settings; not exact electrical equivalence. Diff keyed by UID, sorted changed attrs, added/removed/ref/geometry/type/nested changes, settings/auxiliary and relative order; each item list capped at 200 with full counts. Restore preloads classes then revision-checks and synchronously uses native loader; verifies identity/type order and returns design delta/warnings. XML rollback on unexpected error can invalidate live IDs/dynamic state. Page-local snapshots do not survive reload; explicit exported XML does. CI pending.


## Engineering foundation slice 4 (development, pending CI)

patch_circuit now supports a mixed preflight transaction: set_parameters, set_ref, add, remove, replace, move (literal dx/dy translation of reviewed r/c/l/v/R/g/w/ln), connect (named scalar labels, final refs or surviving uid/live IDs). 1..256 operations, <=256 requested connect pins, one non-connect edit per existing target. Add requires explicit ref, replace defaults to original ref but creates new UID/live ID. Structural scope: no scopes/sliders/hints/routed wires; removed/replaced/new elements must be reviewed scalar. No arbitrary rotation, drag-wire following or automatic electrical isolation. All validation, detached construction, final ref uniqueness, projected pin checks and connection planning precede native writes; no reimport on successful commit, untouched instances retained. Unexpected structural commit failure reloads original native XML, which may reset dynamic state and IDs; rollback failure explicitly reported. Asynchronous tool wrapper preloads classes and rechecks revision/cancellation before commit; existing direct synchronous JS API requires loaded classes.

analyze_circuit is read-only, paused, no solver required. AgentStaticAnalysis uses actual external positions, ordinary scalar wire endpoints, native label keys and grounds (not crossing detection), checks shorted/conflicting/redundant ideal DC voltage constraints, dangling candidates, empty wire/label nets and reference hints. Unknown/bus connectivity omitted, partial coverage explicit. These are conservative rules, not full native analysis, floating-path proof, or safety certification; query_topology still requires successful native analysis. Output issues capped at 200, 20k port budget. New tests cover mixed invalid-plan nonmutation, real divider after replacement/translation/reconnect, identity retention, static conflict and crossing semantics. CI pending.


## Engineering foundation slice 5

Engineering foundation slice 5 — accepted in CI #30. Shared source-reviewed schema adds CurrentElm (cu A, mv compliance V; 0 unlimited), InverterElm (sl native V/ns), LogicOutputElm (th, optional pulldown) and six gate families And/Nand/Or/Nor/Xor/Xnor (in 1..8 creation-only, hi V, pd s, Schmitt flag). Dynamic gate pin allocation uses native allocNodes/setupVolts rather than ChipElm.setupPins. Creation uses 5 V/plain inputs unless specified. Current compliance and gate timing/high-voltage are excluded from direct batch numeric writes pending state adapters. Gate multipin current/power not reviewed; static coverage is external scalar connectivity, not full ERC. Added real digital truth values for two input combinations, three-input gate, current-source solve, cancellation and native editor Ctrl+A/C/V/Z/Y identity regression. Complex transistor/model families, sequential chips, ADC/DAC, nested/bus and full solver checkpoint remain deferred. All five engineering foundation slices passed their acceptance CI. The v0.2.0 release commit changes packaging/version documentation only, with a package-version assertion and release notes; publication requires its own successful CI.


## v0.2.0

See [release notes](../../docs/agent/releases/v0.2.0.md). This is a bounded engineering-foundation alpha, not full roadmap coverage. Save your circuit and export your session before upgrading; refresh the page afterwards. Page-local design snapshots do not survive refresh.

### Structured type and ref compatibility (unreleased)
`describe_component`, `preview_components`, `add_components`, `build_circuit` and patch add/replace resolve case-sensitive native XML tags via the existing native registry. Reviewed class names remain valid, with their own defaults; unknown/unreviewed types remain rejected. `build_circuit` is net-centric, not a coordinate-wiring importer: declare all intended joins in `nets`, including coincident ports; explicit wire/label types are excluded regardless of spelling. Use `add_components` for explicit geometry. Mixed-case refs are preserved exactly, remain unique by exact spelling, and may not collide with live IDs or UIDs. Old uppercase refs stay valid; older Agent versions may reject new mixed-case refs in strict XML preflight. CI pending.
