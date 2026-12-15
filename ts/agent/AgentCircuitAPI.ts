import { ElementFactory } from "../ElementFactory";
import { CirSim } from "../CirSim";

// A deliberately small, data-only bridge. Never expose raw simulator objects to a model.
// IDs are valid only for the current live instance, not across imports/undo.
const supported = {
    ResistorElm: { resistance: "positive" },
    CapacitorElm: { capacitance: "positive", seriesResistance: "nonnegative" },
    InductorElm: { inductance: "positive", seriesResistance: "nonnegative" },
    DCVoltageElm: { maxVoltage: "finite" },
    GroundElm: {},
    WireElm: {},
} as const;
type ComponentSpec = {
    type: string;
    x: number; y: number; x2: number; y2: number;
    parameters?: Record<string, number>;
};
type Pin = { id: string; pin: number };

function requireCondition(ok: unknown, message: string): asserts ok {
    if (!ok) throw new Error(message);
}
function numberOrNull(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function coordinate(value: unknown): asserts value is number {
    requireCondition(typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 1000000, "Invalid coordinate");
}
function parameterRules(type: string): Record<string, string> | undefined {
    return Object.hasOwn(supported, type) ? supported[type as keyof typeof supported] : undefined;
}
function validateParameters(type: string, params: Record<string, number>): void {
    const rules = parameterRules(type);
    requireCondition(rules, "Unsupported structured component type: " + type);
    requireCondition(params && typeof params === "object" && !Array.isArray(params), "Invalid parameters");
    for (const [name, value] of Object.entries(params)) {
        requireCondition(Object.hasOwn(rules, name), "Unsupported parameter: " + name);
        requireCondition(typeof value === "number" && Number.isFinite(value), "Invalid parameter: " + name);
        const rule = rules[name];
        requireCondition(rule !== "positive" || value > 0, name + " must be positive");
        requireCondition(rule !== "nonnegative" || value >= 0, name + " must be nonnegative");
    }
}
function applyParameters(elm: any, params: Record<string, number>): void {
    for (const [name, value] of Object.entries(params)) {
        if (name === "inductance") elm.setInductance(value);
        else elm[name] = value;
    }
}

export class AgentCircuitAPI {
    private ids = new WeakMap<object, string>();
    private nextId = 1;
    private busy = false;
    constructor(private readonly app: any) {}

    private id(elm: object): string {
        let id = this.ids.get(elm);
        if (id === undefined) {
            id = "e" + this.nextId++;
            this.ids.set(elm, id);
        }
        return id;
    }
    private find(id: string): any {
        const elm = this.app.elmList.find((e: any) => this.ids.get(e) === id);
        requireCondition(elm, "Unknown or stale component ID: " + id);
        return elm;
    }
    private editable(): void {
        requireCondition(!this.busy, "An agent operation is already running");
        requireCondition(this.app.ui.subcircuitStack.length === 0 && !this.app.isEditingContext(), "Return to the top-level circuit before editing");
    }
    private pin(ref: Pin): any {
        const elm = this.find(ref.id);
        requireCondition(Number.isInteger(ref.pin) && ref.pin >= 0 && ref.pin < elm.getPostCount(), "Invalid pin index");
        requireCondition(elm.getPostWidth(ref.pin) === 1, "Bus connections require a separate bus operation");
        const p = elm.getPost(ref.pin);
        requireCondition(p && (p.z ?? 0) === 0, "Unsupported pin");
        return p;
    }
    status() {
        return {
            time: numberOrNull(this.app.sim.t),
            timeStep: numberOrNull(this.app.sim.timeStep),
            running: this.app.simIsRunning(),
            analysisPending: this.app.analyzeFlag || this.app.dcAnalysisFlag,
            error: this.app.stopMessage ?? null,
            errorComponent: this.app.stopElm && this.app.elmList.includes(this.app.stopElm) ? this.id(this.app.stopElm) : null,
            componentCount: this.app.elmList.length,
        };
    }
    listComponents() {
        const s = this.status();
        const measured = !s.analysisPending && !s.error && !this.app.sim.needsStamp && (s.time ?? 0) > 0;
        return this.app.elmList.map((e: any) => {
            const type = e.getClassName();
            const parameters: Record<string, number | null> = {};
            for (const k of Object.keys(parameterRules(type) ?? {})) parameters[k] = numberOrNull(e[k]);
            const ports = Array.from({length: e.getPostCount()}, (_, pin) => {
                const p = e.getPost(pin);
                return {pin, x: p?.x ?? null, y: p?.y ?? null, z: p?.z ?? 0,
                    width: e.getPostWidth(pin), voltage: measured ? numberOrNull(e.getPostVoltage(pin)) : null};
            });
            return {id: this.id(e), type, xmlType: e.getXmlDumpType(), parameters, ports,
                label: e.isLabeledNodeElm() ? e.getName() : null,
                current: measured ? numberOrNull(e.getCurrent()) : null};
        });
    }
    catalog() {
        return { structured: supported, xmlTypes: Array.from(CirSim.xmlDumpTypeMap, ([xmlType, type]) => ({xmlType, type})),
            lazyTypes: ElementFactory.lazyClassNames() };
    }
    private commit(additions: any[]): void {
        this.app.setSimRunning(false);
        this.app.undoManager?.pushUndo();
        this.app.elmList.push(...additions);
        this.app.setStopElm(null, null);
        this.app.needAnalyze();
        this.app.undoManager?.pushUndo();
        this.app.undoManager?.writeRecoveryToStorage();
    }
    addComponents(specs: ComponentSpec[]) {
        this.editable();
        requireCondition(Array.isArray(specs) && specs.length > 0 && specs.length <= 256, "Expected 1 to 256 components");
        // Validate the entire batch before altering the live circuit.
        for (const s of specs) {
            requireCondition(s && typeof s.type === "string", "Invalid component");
            for (const v of [s.x, s.y, s.x2, s.y2]) coordinate(v);
            requireCondition(s.x !== s.x2 || s.y !== s.y2, "Zero-length component");
            validateParameters(s.type, s.parameters ?? {});
        }
        const additions = specs.map(s => {
            const elm = this.app.constructElement(s.type, s.x, s.y);
            requireCondition(elm, "Could not construct " + s.type);
            applyParameters(elm, s.parameters ?? {});
            elm.setPosition(s.x, s.y, s.x2, s.y2);
            requireCondition(!elm.creationFailed(), "Component placement failed");
            return elm;
        });
        this.commit(additions);
        return additions.map(e => this.id(e));
    }
    updateComponent(id: string, parameters: Record<string, number>) {
        this.editable();
        const e = this.find(id);
        validateParameters(e.getClassName(), parameters);
        this.app.setSimRunning(false);
        this.app.undoManager?.pushUndo();
        applyParameters(e, parameters);
        this.app.setStopElm(null, null);
        this.app.needAnalyze();
        this.app.undoManager?.pushUndo();
        this.app.undoManager?.writeRecoveryToStorage();
        return {id};
    }
    connect(pins: Pin[], name: string) {
        this.editable();
        requireCondition(Array.isArray(pins) && pins.length >= 1 && pins.length <= 256, "Expected 1 to 256 pins");
        requireCondition(typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name), "Invalid scalar net name");
        const points = pins.map(p => this.pin(p));
        const seen = new Set<string>();
        const labels: any[] = [];
        for (const p of points) {
            const key = p.x + "," + p.y;
            if (seen.has(key)) continue;
            seen.add(key);
            const existing = this.app.elmList.some((e: any) =>
                e.isLabeledNodeElm() && e.getPostCount() === 1 && e.getName() === name &&
                e.getPost(0).x === p.x && e.getPost(0).y === p.y);
            if (existing) continue;
            const label = this.app.constructElement("LabeledNodeElm", p.x, p.y);
            requireCondition(label, "Cannot construct named node");
            label.text = name;
            label.setPosition(p.x, p.y, p.x + 48, p.y);
            labels.push(label);
        }
        if (labels.length) this.commit(labels);
        return {name, added: labels.map(e => this.id(e))};
    }
    async loadCircuit(text: string) {
        this.editable();
        requireCondition(typeof text === "string" && text.length <= 2_000_000 && /^(\s*\$|\s*<)/.test(text), "Expected CircuitJS text or XML");
        this.busy = true;
        this.app.setSimRunning(false);
        const before = this.app.dumpCircuit();
        try {
            await this.app.importCircuitFromText(text, false);
            return this.status();
        } catch (e) {
            await this.app.importCircuitFromText(before, false);
            throw e;
        } finally {
            this.busy = false;
        }
    }
    // Wall-clock bounded run of at least duration simulated seconds. Frame batching may overshoot.
    async simulate(duration: number, timeoutMs = 10000) {
        this.editable();
        requireCondition(Number.isFinite(duration) && duration > 0 && duration <= 60, "Invalid simulation duration");
        requireCondition(Number.isFinite(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 60000, "Invalid timeout");
        this.busy = true;
        const start = this.app.sim.t;
        const deadline = performance.now() + timeoutMs;
        let reason = "complete";
        try {
            if (this.app.analyzeFlag) this.app.setStopElm(null, null);
            this.app.setSimRunning(true);
            while (this.app.sim.t - start < duration) {
                if (this.app.stopMessage) { reason = "error"; break; }
                if (!this.app.simIsRunning()) { reason = "stopped"; break; }
                if (performance.now() >= deadline) { reason = "timeout"; break; }
                await new Promise<void>(resolve => setTimeout(resolve, 10));
            }
            if (this.app.stopMessage) reason = "error";
        } finally {
            this.app.setSimRunning(false);
            this.busy = false;
        }
        return {reason, elapsed: this.app.sim.t - start, ...this.status()};
    }
    publicAPI() {
        return {
            version: 1,
            status: () => this.status(),
            getCircuit: () => this.app.dumpCircuit(),
            loadCircuit: (text: string) => this.loadCircuit(text),
            catalog: () => this.catalog(),
            listComponents: () => this.listComponents(),
            addComponents: (specs: ComponentSpec[]) => this.addComponents(specs),
            updateComponent: (id: string, p: Record<string, number>) => this.updateComponent(id, p),
            connect: (pins: Pin[], name: string) => this.connect(pins, name),
            simulate: (duration: number, timeoutMs?: number) => this.simulate(duration, timeoutMs),
            pause: () => this.app.setSimRunning(false),
        };
    }
}
