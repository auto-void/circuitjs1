// OpenAI-compatible chat-completions transport and bounded, sequential tool loop.
// The browser talks to a same-origin server endpoint; credentials stay on that server.
export type ToolDefinition = {
    type: "function";
    function: {name: string; description: string; parameters: object};
};
export type ToolCall = {id: string; type: "function"; function: {name: string; arguments: string}};
type Message = {role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string; reasoning_content?: string};
type Reply = {message: Message; finish: string};
export type AgentEvent =
    | {type: "round"; round: number}
    | {type: "text"; delta: string}
    | {type: "tool_start"; id: string; name: string; arguments: unknown}
    | {type: "tool_end"; id: string; name: string; result: unknown}
    | {type: "end"; status: string};
export type AgentOptions = {model: string; endpoint?: string; maxRounds?: number; maxToolCalls?: number; timeoutMs?: number; reasoningEffort?: string; csrfToken?: string; system?: string};
export type ToolExecutor = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown> | unknown;

const MAX_RESPONSE = 4_000_000;
function check(condition: unknown, msg: string): asserts condition { if (!condition) throw Error(msg); }
function abortIf(signal: AbortSignal) { if (signal.aborted) throw signal.reason ?? new Error("Cancelled"); }
function isObject(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }

async function readReply(response: Response, signal: AbortSignal, emit: (event: AgentEvent) => void): Promise<Reply> {
    if (!response.ok) throw Error("Model HTTP " + response.status + ": " + (await response.text()).slice(0, 2000));
    let content = "", reasoning = "", finish = "";
    const calls = new Map<number, ToolCall>();
    function consume(delta: any, reason?: string) {
        if (reason) finish = reason;
        if (!delta) return;
        if (typeof delta.content === "string") { content += delta.content; emit({type:"text", delta:delta.content}); }
        if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
        for (const [i, part] of (delta.tool_calls ?? []).entries()) {
            const index = part.index ?? i;
            check(Number.isInteger(index) && index >= 0 && index < 128, "Invalid tool call index");
            const call = calls.get(index) ?? {id:"", type:"function", function:{name:"", arguments:""}};
            if (part.type && part.type !== "function") throw Error("Unsupported tool call type");
            if (part.id) {
                check(!call.id || call.id === part.id, "Inconsistent tool call ID");
                call.id = part.id;
            }
            if (part.function?.name) call.function.name += part.function.name;
            if (typeof part.function?.arguments === "string") call.function.arguments += part.function.arguments;
            calls.set(index,call);
        }
    }
    function packet(data: string) {
        if (!data || data === "[DONE]") return;
        const parsed = JSON.parse(data);
        if (parsed.error) throw Error(String(parsed.error.message ?? "Model error"));
        const choice = parsed.choices?.[0];
        if (choice) consume(choice.delta ?? choice.message, choice.finish_reason);
    }
    if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
        check(response.body, "Missing response body");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "", eventData: string[] = [], size = 0;
        const line = (raw: string) => {
            const s = raw.replace(/\r$/, "");
            if (!s) { packet(eventData.join("\n")); eventData = []; }
            else if (s.startsWith("data:")) eventData.push(s.slice(5).replace(/^ /,""));
        };
        try {
            for (;;) {
                abortIf(signal);
                const {value,done} = await reader.read();
                if (done) break;
                size += value.byteLength;
                check(size <= MAX_RESPONSE, "Model response exceeds size limit");
                buffer += decoder.decode(value,{stream:true});
                let n;
                while ((n = buffer.indexOf("\n")) >= 0) { line(buffer.slice(0,n)); buffer = buffer.slice(n+1); }
            }
            buffer += decoder.decode();
            if (buffer) line(buffer);
            if (eventData.length) packet(eventData.join("\n"));
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } else {
        const body = await response.text();
        check(body.length <= MAX_RESPONSE, "Model response exceeds size limit");
        packet(body);
    }
    abortIf(signal);
    check(finish === "stop" || finish === "tool_calls", "Incomplete or unsupported model response: " + (finish || "missing finish_reason"));
    const tool_calls = [...calls.entries()].sort((a,b)=>a[0]-b[0]).map(([,v])=>v);
    check(finish !== "tool_calls" || tool_calls.length > 0, "Model ended with no tool calls");
    check(finish !== "stop" || tool_calls.length === 0, "Unexpected tool calls in final response");
    check(tool_calls.every(c=>c.id && c.function.name) && new Set(tool_calls.map(c=>c.id)).size === tool_calls.length, "Missing or duplicate tool call IDs");
    return {finish,message:{role:"assistant",content:content || null,...(tool_calls.length?{tool_calls}:{}),...(reasoning?{reasoning_content:reasoning}:{})}};
}

export class AgentRuntime {
    private history: Message[] = [];
    private active: AbortController | null = null;
    constructor(private readonly config: AgentOptions, private readonly tools: ToolDefinition[], private readonly execute: ToolExecutor, private readonly transport: typeof fetch = fetch, private readonly onCancel?: () => void) {
        check(config && typeof config.model === "string" && config.model.trim().length > 0, "Model required");
    }
    cancel() { if (this.active) { this.active.abort(new Error("Cancelled")); this.onCancel?.(); } }
    clear() { check(!this.active, "Agent is running"); this.history = []; }
    async run(prompt: string, listener: (e: AgentEvent) => void = () => {}) {
        check(!this.active, "Agent is already running");
        check(typeof prompt === "string" && prompt.trim().length > 0 && prompt.length <= 100000, "Invalid prompt");
        const rounds = this.config.maxRounds ?? 20, maxCalls = this.config.maxToolCalls ?? 100, timeout = this.config.timeoutMs ?? 1800000;
        check(Number.isInteger(rounds) && rounds >= 1 && rounds <= 200, "Invalid round limit");
        check(Number.isInteger(maxCalls) && maxCalls >= 1 && maxCalls <= 1000, "Invalid tool limit");
        check(Number.isFinite(timeout) && timeout >= 100 && timeout <= 7200000, "Invalid request timeout");
        const controller = new AbortController(), signal = controller.signal;
        this.active = controller;
        const messages: Message[] = [...this.history,{role:"user",content:prompt}];
        let calls = 0, round = 0;
        const emit = (e: AgentEvent) => { try { listener(e); } catch (err) { console.warn("Agent listener failed",err); } };
        let status = "error";
        try {
            for (round=1; round<=rounds; round++) {
                abortIf(signal);
                emit({type:"round",round});
                const request = {model:this.config.model,stream:true, messages:[{role:"system",content:this.config.system ?? "You are a circuit design agent. Inspect the current circuit, use tools to build or modify it, simulate and verify against the user's requirements. Never claim verification without measurements. Use zero-based pin indices and SI units. Component IDs are invalid after full imports. Preserve existing work unless asked to replace it."}, ...messages],tools:this.tools,tool_choice:"auto",parallel_tool_calls:false,...(this.config.reasoningEffort?{reasoning_effort:this.config.reasoningEffort}:{})};
                const timer = setTimeout(()=>controller.abort(new Error("Model request timed out")),timeout);
                let reply: Reply;
                try {
                    // Web IDL fetch requires the global receiver in browsers, including when injected.
                    const resp = await this.transport.call(globalThis,this.config.endpoint ?? "./api/agent/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...request,...(this.config.csrfToken?{csrf_token:this.config.csrfToken}:{})}),signal});
                    reply = await readReply(resp,signal,emit);
                } finally { clearTimeout(timer); }
                messages.push(reply.message);
                if (reply.finish === "stop") {
                    this.history = messages;
                    status = "complete";
                    return {status,text:reply.message.content ?? "",rounds:round,toolCalls:calls};
                }
                const batch = reply.message.tool_calls!;
                check(calls + batch.length <= maxCalls, "Tool call limit reached");
                for (const call of batch) {
                    abortIf(signal);
                    calls++;
                    const name = call.function.name, id = call.id;
                    let result: unknown;
                    try {
                        const args: unknown = JSON.parse(call.function.arguments || "{}");
                        check(isObject(args), "Tool arguments must be an object");
                        emit({type:"tool_start",id,name,arguments:args});
                        check(this.tools.some(t=>t.function.name===name), "Unknown tool: "+name);
                        result = {ok:true,data:await this.execute(name,args,signal)};
                        abortIf(signal);
                    } catch (e) {
                        abortIf(signal);
                        result = {ok:false,error:e instanceof Error?e.message:String(e)};
                    }
                    let encoded = JSON.stringify(result);
                    if (encoded.length > 2_000_000) { result = {ok:false,error:"Tool result exceeds limit; request a smaller selection"}; encoded = JSON.stringify(result); }
                    emit({type:"tool_end",id,name,result});
                    messages.push({role:"tool",tool_call_id:id,content:encoded});
                }
            }
            status = "limit";
            this.history = messages; // all tool calls have matching responses
            return {status,text:"Round limit reached",rounds:rounds,toolCalls:calls};
        } catch(e) {
            status = signal.aborted ? "cancelled" : "error";
            return {status,text:signal.aborted?String(signal.reason?.message ?? signal.reason ?? "Cancelled"):e instanceof Error?e.message:String(e),rounds:Math.min(round,rounds),toolCalls:calls};
        } finally {
            this.active = null;
            emit({type:"end",status});
        }
    }
}
