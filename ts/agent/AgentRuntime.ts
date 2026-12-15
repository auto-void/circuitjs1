// OpenAI-compatible chat-completions transport and bounded, sequential tool loop.
// The browser talks to a same-origin server endpoint; credentials stay on that server.
export type ToolDefinition = {
    type: "function";
    function: {name: string; description: string; parameters: object};
};
export type ToolCall = {id: string; type: "function"; function: {name: string; arguments: string}};
export type Message = {role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string; reasoning_content?: string};
export type TokenUsage = {input:number;output:number;total:number};
type Reply = {message: Message; finish: string; usage?:TokenUsage; firstOutputMs?:number};
export type RuntimeSnapshot = {version:1;history:Message[];pending:ToolCall[];taskOpen:boolean;totalRounds:number;totalCalls:number};
export function validateSnapshot(value:unknown):RuntimeSnapshot {
    check(isObject(value)&&value.version===1&&Array.isArray(value.history)&&value.history.length<=3000&&Array.isArray(value.pending)&&value.pending.length<=128&&typeof value.taskOpen==="boolean","Invalid session history");
    check(Number.isSafeInteger(value.totalRounds)&&Number(value.totalRounds)>=0&&Number.isSafeInteger(value.totalCalls)&&Number(value.totalCalls)>=0,"Invalid session counters");
    const pending:ToolCall[]=[];
    for(const msg of value.history){
        check(isObject(msg)&&["user","assistant","tool"].includes(String(msg.role))&&(msg.content===null||typeof msg.content==="string"),"Invalid session message");
        check(msg.reasoning_content===undefined||typeof msg.reasoning_content==="string","Invalid reasoning field");
        if(msg.role==="tool"){
            check(pending[0]?.id===msg.tool_call_id&&typeof msg.content==="string","Invalid tool result sequence");
            pending.shift();
        }else{
            check(pending.length===0,"Unmatched tool call");
            if(msg.tool_calls!==undefined){
                check(msg.role==="assistant"&&Array.isArray(msg.tool_calls)&&msg.tool_calls.length>0&&msg.tool_calls.length<=128,"Invalid tool batch");
                for(const call of msg.tool_calls){
                    check(isObject(call)&&typeof call.id==="string"&&call.id.length>0&&call.type==="function"&&isObject(call.function)&&typeof call.function.name==="string"&&typeof call.function.arguments==="string"&&!pending.some(p=>p.id===call.id),"Invalid tool call");
                    pending.push(call as ToolCall);
                }
            }
        }
    }
    check(JSON.stringify(pending)===JSON.stringify(value.pending),"Invalid pending tool suffix");
    check(value.taskOpen||pending.length===0,"Invalid completed task");
    return JSON.parse(JSON.stringify(value)) as RuntimeSnapshot;
}
// Exactly identical old read-only results can be deduplicated; the original history is retained.
export function compactMessages(history:Message[],keep=24):Message[] {
    const seen=new Map<string,string>();
    const names=new Map<string,string>();
    for(const m of history)for(const c of m.tool_calls??[])names.set(c.id,c.function.name);
    return history.map((m,i)=>({m,i})).reverse().map(({m,i})=>{
        if(m.role!=="tool"||!m.content||m.content.length<512||!["catalog","get_circuit","list_components","describe_component","describe_expression_language","preview_components"].includes(names.get(m.tool_call_id!)??""))return m;
        const key=names.get(m.tool_call_id!)+"\n"+m.content;
        const later=seen.get(key);
        if(i<history.length-keep&&later)return {...m,content:JSON.stringify({duplicate_of:later,archive_index:i,note:"Exactly identical to the later tool result with this call ID; original archived locally."})};
        seen.set(key,m.tool_call_id!);return m;
    }).reverse();
}
// Preserve message order, roles, tool IDs, reasoning fields and all measurements.
// Compact only old bulky snapshots and old full XML arguments. Exact originals
// remain in the runtime history and session export, addressable by message index.
export function compactCircuitHistory(history:Message[],keep=24):Message[]{
    const out=compactMessages(history,keep),cutoff=Math.max(0,history.length-keep);
    const results=new Map<number,string>(),calls=new Map<string,string>();
    const lastResult=new Map<string,number>(),lastXml=new Map<string,number>();
    for(let i=0;i<history.length;i++){
        const m=history[i];
        for(const c of m.tool_calls??[]){
            calls.set(c.id,c.function.name);
            if(c.function.name==="load_circuit"||c.function.name==="validate_circuit")lastXml.set(c.function.name,i);
        }
        if(m.role==="tool"){
            const name=calls.get(m.tool_call_id??"")??"";
            results.set(i,name);
            try{if(JSON.parse(m.content??"null")?.ok===true)lastResult.set(name,i);}catch{}
        }
    }
    for(let i=0;i<cutoff;i++){
        const m=history[i],name=results.get(i)??"";
        if(m.role==="tool"&&m.content&&m.content.length>4096&&out[i].content===m.content&&["get_circuit","list_components","preview_components","get_waveform","read_history"].includes(name)&&(lastResult.get(name)??-1)>i){
            try{
                const r=JSON.parse(m.content);
                if(r.ok!==true)continue;
                out[i]={...m,content:JSON.stringify({ok:true,archived:true,archive_index:i,tool:name,originalCharacters:m.content.length,note:"Older successful snapshot omitted from transmitted context; not a new reading. Use read_history(index) to retrieve exact original. Measurements and errors are retained."})};
            }catch{}
        }
        if(m.role==="assistant"&&m.tool_calls){
            const changed=m.tool_calls.map(c=>{
                if(!["load_circuit","validate_circuit"].includes(c.function.name)||(lastXml.get(c.function.name)??-1)<=i||c.function.arguments.length<=4096)return c;
                try{
                    const args=JSON.parse(c.function.arguments);
                    if(typeof args.text!=="string")return c;
                    return {...c,function:{...c.function,arguments:JSON.stringify({...args,text:"[Archived historical XML, "+args.text.length+" characters; read_history index "+i+". Do not execute this placeholder.]"})}};
                }catch{return c;}
            });
            if(changed.some((c,j)=>c!==m.tool_calls![j]))out[i]={...m,tool_calls:changed};
        }
    }
    return out;
}
export function readArchivedMessage(history:Message[],args:Record<string,unknown>){
    const index=Number(args.index),offset=args.offset===undefined?0:Number(args.offset),limit=args.limit===undefined?12000:Number(args.limit);
    check(typeof args.index==="number"&&Number.isInteger(index)&&index>=0&&index<history.length,"Invalid history index");
    check((args.offset===undefined||typeof args.offset==="number")&&Number.isInteger(offset)&&offset>=0,"Invalid history offset");
    check((args.limit===undefined||typeof args.limit==="number")&&Number.isInteger(limit)&&limit>=1&&limit<=24000,"History limit must be 1..24000 characters");
    const m=history[index];
    check(m.role==="tool"||m.role==="assistant","Only archived tool results and assistant messages can be read");
    const raw=JSON.stringify(m);
    check(offset<=raw.length,"History offset exceeds message length");
    const end=Math.min(raw.length,offset+limit);
    return {index,role:m.role,encoding:"JSON message string, UTF-16 offsets",offset,totalCharacters:raw.length,nextOffset:end<raw.length?end:null,text:raw.slice(offset,end)};
}
function decodeModelPacket(data:string):any {
    if(data.trim().toLowerCase()==="invalid token")throw Error("飞牛登录令牌已失效。请在另一个标签页重新登录飞牛，再点击继续执行；不要刷新当前页面。");
    try{return JSON.parse(data);}catch{throw Error("模型或网关返回非 JSON 响应，请检查服务状态（"+data.length+" 字符）。");}
}
export type AgentEvent =
    | {type: "round"; round: number}
    | {type:"phase";phase:"reasoning"|"output"}
    | {type:"round_end";round:number;elapsedMs:number;usage?:TokenUsage;firstOutputMs?:number}
    | {type:"checkpoint"}
    | {type: "text"; delta: string}
    | {type: "tool_start"; id: string; name: string; arguments: unknown}
    | {type: "tool_end"; id: string; name: string; result: unknown; elapsedMs?:number}
    | {type: "end"; status: string};
export type AgentOptions = {model: string; endpoint?: string; maxRounds?: number; maxToolCalls?: number; timeoutMs?: number; reasoningEffort?: string; csrfToken?: string; system?: string; requestUsage?:boolean; compactHistory?:boolean};
export type ToolExecutor = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown> | unknown;

const MAX_RESPONSE = 4_000_000;
function check(condition: unknown, msg: string): asserts condition { if (!condition) throw Error(msg); }
function abortIf(signal: AbortSignal) { if (signal.aborted) throw signal.reason ?? new Error("Cancelled"); }
function isObject(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }

async function readReply(response: Response, signal: AbortSignal, emit: (event: AgentEvent) => void): Promise<Reply> {
    if (!response.ok) {const raw=await response.text();if(raw.trim().toLowerCase()==="invalid token")decodeModelPacket(raw);throw Error("Model HTTP "+response.status+": "+raw.slice(0,500));}
    let content = "", reasoning = "", finish = "";
    let usage:TokenUsage|undefined,firstOutputMs:number|undefined,phase="";const started=performance.now();
    function setPhase(p:"reasoning"|"output"){if(p!==phase){phase=p;emit({type:"phase",phase:p});}}
    const calls = new Map<number, ToolCall>();
    function consume(delta: any, reason?: string) {
        if (reason) finish = reason;
        if (!delta) return;
        if (typeof delta.content === "string") { if(delta.content.trim()){firstOutputMs??=performance.now()-started;setPhase("output");} content += delta.content; emit({type:"text", delta:delta.content}); }
        if (typeof delta.reasoning_content === "string") {reasoning += delta.reasoning_content;if(delta.reasoning_content.trim()&&!content.trim())setPhase("reasoning");}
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
        const parsed = decodeModelPacket(data);
        const u=parsed.usage;
        if(u&&Number.isFinite(u.prompt_tokens)&&Number.isFinite(u.completion_tokens))usage={input:u.prompt_tokens,output:u.completion_tokens,total:Number.isFinite(u.total_tokens)?u.total_tokens:u.prompt_tokens+u.completion_tokens};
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
    return {finish,usage,firstOutputMs,message:{role:"assistant",content:content || null,...(tool_calls.length?{tool_calls}:{}),...(reasoning?{reasoning_content:reasoning}:{})}};
}

function validatedConfig(config: AgentOptions): AgentOptions {
    check(config && typeof config.model === "string" && config.model.trim().length > 0, "Model required");
    const rounds=config.maxRounds ?? 50, calls=config.maxToolCalls ?? 150, timeout=config.timeoutMs ?? 1800000;
    check(Number.isInteger(rounds)&&rounds>=1&&rounds<=200,"Invalid round limit");
    check(Number.isInteger(calls)&&calls>=1&&calls<=1000,"Invalid tool limit");
    check(Number.isFinite(timeout)&&timeout>=100&&timeout<=7200000,"Invalid request timeout");
    return {...config,maxRounds:rounds,maxToolCalls:calls,timeoutMs:timeout};
}
export class AgentRuntime {
    private history: Message[] = [];
    private pending: ToolCall[] = [];
    private active: AbortController | null = null;
    private config: AgentOptions;
    private taskOpen = false;
    private totalRounds = 0;
    private totalCalls = 0;
    constructor(config: AgentOptions, private readonly tools: ToolDefinition[], private readonly execute: ToolExecutor, private readonly transport: typeof fetch = fetch, private readonly onCancel?: () => void) {
        this.config=validatedConfig(config);
    }
    updateConfig(config: AgentOptions) {
        check(!this.active,"Agent is running");
        this.config=validatedConfig(config);
    }
    snapshot():RuntimeSnapshot {return JSON.parse(JSON.stringify({version:1,history:this.history,pending:this.pending,taskOpen:this.taskOpen,totalRounds:this.totalRounds,totalCalls:this.totalCalls}));}
    restore(value:unknown) {
        check(!this.active,"Agent is running");const s=validateSnapshot(value);
        this.history=s.history;this.pending=[];this.taskOpen=s.taskOpen;this.totalRounds=s.totalRounds;this.totalCalls=s.totalCalls;
        for(const call of s.pending)this.history.push({role:"tool",tool_call_id:call.id,content:JSON.stringify({ok:false,error:"Not replayed after restoring circuit snapshot; inspect current state"})});
        // XML restoration resets dynamic state and invalidates old component IDs.
        this.restored=true;
        if(this.taskOpen)this.history.push({role:"user",content:"Session restored from an XML circuit snapshot. Old component IDs and instantaneous solver state are invalid. Inspect current circuit and remeasure as needed, then continue the original task; do not replay old mutations automatically."});
    }
    private restored=false;
    updateBudget(maxRounds:number,maxToolCalls:number){this.config=validatedConfig({...this.config,maxRounds,maxToolCalls});}
    progress() { return {canResume:this.taskOpen&&!this.active,totalRounds:this.totalRounds,totalCalls:this.totalCalls,pendingCalls:this.pending.length}; }
    cancel() { if (this.active) { this.active.abort(new Error("Cancelled")); this.onCancel?.(); } }
    clear() {
        check(!this.active,"Agent is running");
        this.history=[];this.pending=[];this.taskOpen=false;this.totalRounds=0;this.totalCalls=0;this.restored=false;
    }
    async run(prompt: string, listener: (e: AgentEvent) => void = () => {}) {
        check(!this.active,"Agent is already running");
        check(typeof prompt==="string"&&prompt.trim().length>0&&prompt.length<=100000,"Invalid prompt");
        // A new instruction supersedes unexecuted calls, not the conversation.
        for(const call of this.pending)
            this.history.push({role:"tool",tool_call_id:call.id,content:JSON.stringify({ok:false,error:"Not executed: user supplied a new instruction"})});
        this.pending=[];
        this.history.push({role:"user",content:prompt});
        this.taskOpen=true;this.totalRounds=0;this.totalCalls=0;
        return this.executeSlice(listener);
    }
    async resume(listener: (e: AgentEvent) => void = () => {}) {
        check(!this.active,"Agent is already running");
        check(this.taskOpen,"No suspended task to resume");
        // Resume at the saved boundary without a synthetic user message.
        return this.executeSlice(listener);
    }
    private async executeSlice(listener: (e: AgentEvent) => void) {
        const timeout=this.config.timeoutMs!;
        const controller=new AbortController(),signal=controller.signal;
        this.active=controller;
        let calls=0,round=0,status="error";
        const emit=(e:AgentEvent)=>{try{listener(e);}catch(err){console.warn("Agent listener failed",err);}};
        try {
            for(;;) {
                abortIf(signal);
                if(this.pending.length) {
                    // Keep batches intact at a budget boundary. Cancellation retains
                    // only the unexecuted suffix for the next slice.
                    if(calls+this.pending.length>this.config.maxToolCalls!){
                        status="limit";
                        return {status,text:"Tool call limit reached; increase budget or continue",rounds:round,toolCalls:calls};
                    }
                    while(this.pending.length){
                        abortIf(signal);
                        const call=this.pending[0],name=call.function.name,id=call.id;
                        calls++;this.totalCalls++;const toolStarted=performance.now();
                        let result:unknown;
                        try{
                            const args:unknown=JSON.parse(call.function.arguments||"{}");
                            check(isObject(args),"Tool arguments must be an object");
                            emit({type:"tool_start",id,name,arguments:args});
                            check(this.tools.some(t=>t.function.name===name),"Unknown tool: "+name);
                            result={ok:true,data:name==="read_history"?readArchivedMessage(this.history,args):await this.execute(name,args,signal)};
                        }catch(e){
                            result={ok:false,error:signal.aborted?"Tool interrupted; inspect current circuit before retrying: "+(e instanceof Error?e.message:String(e)):e instanceof Error?e.message:String(e)};
                        }
                        // Record the outcome even on cancellation; never replay a
                        // potentially mutating tool that has already been invoked.
                        let encoded:string;
                        try{
                            encoded=JSON.stringify(result);
                            if(encoded.length>2_000_000){result={ok:false,error:"Tool result exceeds limit; request a smaller selection"};encoded=JSON.stringify(result);}
                        }catch{result={ok:false,error:"Tool returned an unserializable result; inspect current state"};encoded=JSON.stringify(result);}
                        this.history.push({role:"tool",tool_call_id:id,content:encoded});
                        this.pending.shift();
                        emit({type:"tool_end",id,name,result,elapsedMs:performance.now()-toolStarted});
                        emit({type:"checkpoint"});
                        abortIf(signal);
                    }
                }
                if(round>=this.config.maxRounds!){
                    status="limit";
                    return {status,text:"Round limit reached; task suspended",rounds:round,toolCalls:calls};
                }
                round++;this.totalRounds++;
                emit({type:"checkpoint"});
                emit({type:"round",round:this.totalRounds});
                const request={model:this.config.model,stream:true,messages:[{role:"system",content:(this.config.system??"You are a circuit design agent. Inspect the current circuit, use tools to build or modify it, simulate and verify against the user's requirements. Never claim verification without measurements. Prefer simulate_transient with measurement windows and archived measure/get_waveform for time-domain tests, and read_signals for compact snapshots. For long captures prefer mode fast; it uses cooperative message-driven solver batches instead of the UI interval. Browser suspension may still delay execution; inspect performance and continuation fields. After a timeout continue only from unchanged live state, using remaining duration. Avoid repeating full XML validation before load_circuit when compatible preflight is sufficient. Old bulky history snapshots may be archived; use read_history with archive_index or the index stated in the XML placeholder to retrieve exact original, or inspect live state. Never execute archived placeholders. Use preview_components instead of adding disposable geometry probes. For switch terminal current use I(id.pin); positive into the element. Inspect targetReached and metric validity; a tool call succeeding does not imply simulation or design passed. Use describe_component for unfamiliar elements, list_models for actual named models and describe_expression_language for behavioral expressions; use get_design with pause:true and patch_circuit to batch supported parameter edits with revision checks; prefer reviewed structured edits, validate XML before full imports, inspect actual pin coordinates and loaded parameter values, and use list_components field projection to keep tool results compact. Use zero-based pin indices and SI units. Live eN component IDs are invalid after full imports; full XML retains top-level uid/ref, usable by revision-checked patch_circuit. Reinspect live IDs for signals after import. analyze_circuit checks reviewed scalar topology and ideal DC constraints without solving; treat candidates and incomplete coverage as hints. query_topology reads analyzed native scalar nets; run a successful transient after edits. patch_circuit supports mixed reviewed add/remove/replace/move/connect operations with revision guard; use final refs for connections, do not assume literal moves drag wires, inspect actual topology and measure. Prefer build_circuit with named nets for new reviewed circuits on an empty paused design; never clear existing work without user intent. save_snapshot, diff_circuit and restore_snapshot are page-local design operations, not dynamic solver checkpoints. disconnect_labels removes only explicit labels; verify actual topology after reconnecting or disconnecting. Preserve existing work unless asked to replace it.")+(this.restored?" A saved XML snapshot was restored; old component IDs and instantaneous simulation values may no longer be valid. Inspect the live circuit before editing or measuring.": "")},...(this.config.compactHistory===false?this.history:this.tools.some(t=>t.function.name==="read_history")?compactCircuitHistory(this.history):compactMessages(this.history))],tools:this.tools,tool_choice:"auto",parallel_tool_calls:false,...(this.config.requestUsage?{stream_options:{include_usage:true}}:{}),...(this.config.reasoningEffort?{reasoning_effort:this.config.reasoningEffort}:{})};
                const roundStarted=performance.now();
                const body=JSON.stringify({...request,...(this.config.csrfToken?{csrf_token:this.config.csrfToken}:{})});
                check(new TextEncoder().encode(body).byteLength<=8*1024*1024,"会话请求超过 8 MiB；请导出完整记录，再开启新对话继续当前电路。");
                const timer=setTimeout(()=>controller.abort(new Error("Model request timed out")),timeout);
                let reply:Reply;
                try{
                    const resp=await this.transport.call(globalThis,this.config.endpoint??"./api/agent/chat",{method:"POST",headers:{"Content-Type":"application/json"},body,signal});
                    reply=await readReply(resp,signal,emit);
                }finally{clearTimeout(timer);}
                emit({type:"round_end",round:this.totalRounds,elapsedMs:performance.now()-roundStarted,usage:reply.usage,firstOutputMs:reply.firstOutputMs});
                this.history.push(reply.message);
                if(reply.finish==="stop"){
                    this.taskOpen=false;status="complete";
                    return {status,text:reply.message.content??"",rounds:round,toolCalls:calls};
                }
                this.pending=reply.message.tool_calls!.slice();
                emit({type:"checkpoint"});
            }
        }catch(e){
            status=signal.aborted?"cancelled":"error";
            return {status,text:signal.aborted?String(signal.reason?.message??signal.reason??"Cancelled"):e instanceof Error?e.message:String(e),rounds:round,toolCalls:calls};
        }finally{
            this.active=null;
            emit({type:"end",status});
        }
    }
}
