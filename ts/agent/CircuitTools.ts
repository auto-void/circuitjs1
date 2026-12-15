import { AgentRuntime, type AgentOptions, type ToolDefinition } from "./AgentRuntime";
import {refRule} from "./AgentIdentity";
import type { AgentCircuitAPI } from "./AgentCircuitAPI";
import {metricNames,type Measurement} from "./AgentWaveform";
const str = {type:"string"}, num = {type:"number"}, integer = {type:"integer"};
const params = {type:"object",additionalProperties:{anyOf:[num,str,{type:"boolean"}]}};
const componentList={type:"array",items:{type:"object",properties:{type:str,x:integer,y:integer,x2:integer,y2:integer,parameters:params},required:["type","x","y","x2","y2"],additionalProperties:false}};
const pin = {type:"object",properties:{id:str,pin:integer},required:["id","pin"],additionalProperties:false};
function tool(name:string,description:string,properties:Record<string,unknown>={},required:string[]=[]):ToolDefinition {
    return {type:"function",function:{name,description,parameters:{type:"object",properties,required,additionalProperties:false}}};
}
const signalList={type:"array",items:str,minItems:1,maxItems:16};
const windowSchema={type:"array",items:num,minItems:2,maxItems:2};
const measurements={type:"array",maxItems:32,items:{type:"object",properties:{name:str,signal:str,window:windowSchema,metrics:{type:"array",items:{type:"string",enum:metricNames}},threshold:num,reference:num,tolerance:num},required:["signal","metrics"],additionalProperties:false}};
const signalHelp="Signals: V(label), V(e1.0) for zero-based scalar pin, V(e1.0,e2.1) for differential, I(e1) for native two-terminal/switch/rail branch current, I(e1.0) for reviewed pin current (positive into component), P(e1) for element power (multi-pin: net external terminal power; hidden supplies excluded). IDs from list_components. No arbitrary expressions.";
export const circuitTools = [
    tool("read_history","Retrieve exact archived tool/assistant message by zero-based history index from a compaction marker, paginated as a JSON message string. Historical content only; never replays tools.",{index:integer,offset:integer,limit:{type:"integer",minimum:1,maximum:24000}},["index"]),
    tool("get_circuit","Get complete CircuitJS XML netlist. For large circuits prefer list_components."),
    tool("load_circuit","Replace with native XML or legacy text; invalidates live eN IDs. Top-level agent_uid/agent_ref metadata is retained in full XML saves; legacy imports receive new identities. Default compatible preflight rejects unknown attributes on reviewed XML types and unknown XML tags; other registered schemas produce warnings. strict refuses unreviewed schemas; none explicitly bypasses. Prefer XML; legacy positional types are not validated.",{text:str,validation:{type:"string",enum:["compatible","strict","none"]}},["text"]),
    tool("catalog","List native XML types, reviewed component rules, model families and patch capabilities. Prefer targeted describe_component for semantics."),
    tool("list_models","List native named models by family and scope, paginated per family. Explicit top-level references are checked by reviewed family rules; local models must be defined again before reference in replacement XML. No invented names.",{family:{type:"string",enum:["diode","bjt","fet","relay","logic","pinLayout","subcircuit"]},offset:{type:"integer",minimum:0},limit:{type:"integer",minimum:1,maximum:200}}),
    tool("get_design","Inspect paused live circuit with a conservative revision token, geometry, reviewed parameters and batch-editable fields. Set pause:true to explicitly pause a running circuit. Optional XML. Revision is page-local; uid/ref persist in full XML. Use live IDs for signals.",{pause:{type:"boolean"},includeXml:{type:"boolean"}}),
    tool("patch_circuit","Revision-checked batch, 1..256 operations. Existing target id accepts live eN/uid/ref, one non-connect edit per target. Ref: "+refRule+". Component type accepts reviewed class names or case-sensitive native XML tags. set_parameters uses batchEditable; set_ref renames. add/replace use component {type,x,y,x2,y2,parameters,ref}; add requires ref, replace defaults old ref with new UID. remove deletes reviewed scalar element; move translates dx/dy for r,c,l,v,R,g,w,ln only (wires do not follow). connect uses final target refs/UIDs/retained IDs and named scalar pins. Whole-batch preflight; structural edits require no scopes/sliders/hints/routed wires. Explicit removal of label/wire may leave other connections. Paused required; native XML rollback on unexpected structural commit error may reset live IDs/state.",{expectedRevision:str,operations:{type:"array",minItems:1,maxItems:256,items:{type:"object",properties:{op:{type:"string",enum:["set_parameters","set_ref","add","remove","replace","move","connect"]},id:str,parameters:params,ref:str,dx:integer,dy:integer,component:{type:"object",properties:{type:str,x:integer,y:integer,x2:integer,y2:integer,parameters:params,ref:str},required:["type","x","y","x2","y2"],additionalProperties:false},pins:{type:"array",items:pin,minItems:1,maxItems:256},name:str},required:["op"],additionalProperties:false}}},["expectedRevision","operations"]),
    tool("analyze_circuit","Read-only static reviewed scalar connectivity and electrical-rule hints without running the solver. Reports ideal DC source shorts/conflicts, redundant parallel sources, dangling pin candidates, missing explicit reference hints and omitted coverage. Paused required. Partial results are not proof of validity or electrical isolation. Use query_topology after successful simulation."),
    tool("build_circuit","Build a reviewed scalar top-level circuit from refs, native class names or case-sensitive XML tags, SI parameters and named nets, with optional placements. Ref: "+refRule+". Use nets [{name,pins:[{ref,pin}]}] for ALL intended connections including coincident pins; do not include WireElm/w or LabeledNodeElm/ln components (use add_components for explicit coordinate wiring). Requires empty paused live circuit and current revision. Omitted placements use a spaced grid; native pin geometry is validated before commit; no solver verification or aesthetic routing claimed. Do not overwrite existing work. Use describe_component for supported types/pins.",{expectedRevision:str,components:{type:"array",minItems:1,maxItems:128,items:{type:"object",properties:{ref:str,type:str,parameters:params,placement:{type:"object",properties:{x:integer,y:integer,x2:integer,y2:integer},required:["x","y","x2","y2"],additionalProperties:false}},required:["ref","type"],additionalProperties:false}},nets:{type:"array",maxItems:256,items:{type:"object",properties:{name:str,pins:{type:"array",minItems:1,maxItems:512,items:{type:"object",properties:{ref:str,pin:integer},required:["ref","pin"],additionalProperties:false}}},required:["name","pins"],additionalProperties:false}}},["expectedRevision","components","nets"]),
    tool("save_snapshot","Save paused native XML design to a bounded page-local snapshot store. Includes native saved element state, not a solver checkpoint. Optional XML export; oldest snapshots evicted at 8 entries or 8M characters combined.",{name:str,includeXml:{type:"boolean"}},["name"]),
    tool("list_snapshots","List page-local saved design snapshots and IDs."),
    tool("diff_circuit","Compare by persistent UID against another snapshot or paused live native design. Reports additions/removals, changed native attribute names, geometry/ref/nested content, settings, auxiliary/order changes. Omits dumpXmlState, external scopes and speed/current/power UI controls; not electrical equivalence.",{baseSnapshotId:str,targetSnapshotId:str},["baseSnapshotId"]),
    tool("restore_snapshot","Restore a saved native XML snapshot using current paused revision. Invalidates live IDs and resets simulation time; verifies persistent identities/types. Not a deterministic solver checkpoint. Use only when restoration is intended.",{snapshotId:str,expectedRevision:str},["snapshotId","expectedRevision"]),
    tool("disconnect_labels","Remove 1..256 explicitly selected scalar labeled-node elements by live ID/uid/ref with paused revision check. Does not promise electrical isolation: other connections may remain. Refuses circuits with scopes, sliders, hints or routed wires; no arbitrary component deletion.",{expectedRevision:str,targets:{type:"array",items:str,minItems:1,maxItems:256}},["expectedRevision","targets"]),
    tool("query_topology","Read native analyzed scalar nets, ground, external pins and unconnected seed hints. Paused successful analysis required after last edit; returns unavailable if stale. Bus ports omitted explicitly. Net IDs are analysis-local; not full electrical DRC."),
    tool("describe_component","Source-reviewed XML attribute names, parameter rules, pin roles and behavior. Query one or several class names or XML tags. Unreviewed types explicitly report unknown coverage.",{type:str,types:{type:"array",items:str,minItems:1,maxItems:16}}),
    tool("describe_expression_language","Native expression syntax, prior-step variables, exact select branch semantics, and optional syntax validation. No arbitrary JS evaluation.",{expression:str}),
    tool("validate_circuit","Non-mutating native XML schema preflight. strict default true refuses unreviewed types/auxiliary schemas. Set strict:false for compatible mode. Reports unknown attributes, invalid coordinates/numbers and expression syntax, not electrical validity.",{text:str,strict:{type:"boolean"}},["text"]),
    tool("list_components","Inspect live IDs, persistent uid/ref, actual zero-based pins and reviewed parameters. Filter by live IDs and optional fields; id always returned. Use read_signals for only voltage/current.",{ids:{type:"array",items:str},fields:{type:"array",items:{type:"string",enum:["uid","ref","type","xmlType","parameters","ports","label","current"]}}}),
    tool("preview_components","Read native pin coordinates and parameter values of 1..32 proposed structured components (reviewed class name or case-sensitive XML tag; returns canonical class name) without adding them, changing IDs, or replacing the live circuit. Use before generating complex XML.",{components:componentList},["components"]),
    tool("add_components","Add up to 256 reviewed structured components (class names or case-sensitive native XML tags), including voltage/current sources, switches, comparator, op-amp, behavioral sources and reviewed digital gates. Query describe_component for fields and pins. Coordinates are placement endpoints, not necessarily all electrical pins. Read actual ports afterward. Optional expectedRevision requires paused circuit and checks again after native class loading.",{expectedRevision:str,components:{type:"array",items:{type:"object",properties:{type:str,x:integer,y:integer,x2:integer,y2:integer,parameters:params},required:["type","x","y","x2","y2"],additionalProperties:false}}},["components"]),
    tool("update_component","Update reviewed parameters on a live component in SI units, including expressions and source settings; inputCount is creation-only. Restamps; not a solver-state checkpoint.",{id:str,parameters:params},["id","parameters"]),
    tool("connect","Connect scalar pins by a shared named node; identical labels reused. Same names electrically join globally. Optional expectedRevision requires paused circuit and accepts uid/ref in pin.id; without it use live IDs.",{pins:{type:"array",items:pin},name:str,expectedRevision:str},["pins","name"]),
    tool("simulate","Run the actual solver for at least duration seconds of simulated time, then pause. Check reason/error and read component voltages afterwards.",{duration:num,timeoutMs:integer},["duration"]),
    tool("status","Read solver state, simulation time and error."),
    tool("read_signals","Compact latest solver readings. Unavailable values are null, not zero. "+signalHelp,{signals:signalList},["signals"]),
    tool("reset_simulation","Native simulation reset without deleting or reimporting components. Pauses, retains IDs; optional DC operating point on next run.",{dcOperatingPoint:{type:"boolean"}}),
    tool("simulate_transient","Run real solver and record each accepted step, then measure named windows in one call. "+signalHelp+" duration is relative seconds; measurement windows are absolute simulation seconds. start reset or continue. maxTimeStep persists if specified. timeoutMs 100..300000; maxSamples 2..1000000 (default 250000, 32 MiB/run). Stops on target, error, timeout, cancellation or capacity; check targetReached. mode fast uses cooperative message-driven solver batches instead of the UI interval, bypasses realtime speed throttle and reduces painting while keeping solver equations, scope updates and accepted-step recording; interactive is the default. Browser suspension can still interrupt scheduling. Partial results include remaining duration and live-state continuation advice. Performance counters returned in both modes. Fast may alter adaptive step cadence. No extra circuit instruments. Returns runId retained for last 3 runs in current page. Frequency uses >=2 rising edges; dutyCycle is fraction; overshoot/undershoot and tolerance are absolute signal units; riseTime is 10–90% of positive reference from zero; settlingTime relative to window start, only observed window.",{duration:num,signals:signalList,start:{type:"string",enum:["reset","continue"]},timeoutMs:{type:"integer",minimum:100,maximum:300000},maxTimeStep:num,maxSamples:{type:"integer",minimum:2,maximum:1000000},mode:{type:"string",enum:["interactive","fast"]},measurements},["duration","signals"]),
    tool("measure","Measure additional windows of an existing recorded run without resimulation. Absolute simulated seconds; absent window means entire recorded interval. Null metrics are unavailable, not zero.",{runId:str,measurements},["runId","measurements"]),
    tool("get_waveform","Retrieve selected accepted-step samples from an existing run; default minmax preserves per-bucket extrema. Points [seconds,value]; no resimulation. maxPoints 2..2000 per signal and <=8000 total; none rejects oversized raw data.",{runId:str,signals:signalList,window:windowSchema,maxPoints:{type:"integer",minimum:2,maximum:2000},downsample:{type:"string",enum:["none","minmax","uniform"]}},["runId"]),
];
export function normalizeCircuitOptions(config: AgentOptions): AgentOptions {
    // The model cannot supply an endpoint or call arbitrary JavaScript through a tool.
    const endpoint = new URL(config.endpoint ?? "./api/agent/chat",window.location.href);
    if (endpoint.origin !== window.location.origin || endpoint.username || endpoint.password) throw Error("Agent endpoint must be same-origin");
    return {...config,endpoint:endpoint.href};
}
export function makeCircuitRuntime(api: ReturnType<AgentCircuitAPI["publicAPI"]>, config: AgentOptions) {
    return new AgentRuntime(normalizeCircuitOptions(config),circuitTools,async (name,args,signal)=>{
        signal.throwIfAborted();
        // A finite allowlist: never dispatch arbitrary property names from model output.
        switch(name) {
            case "get_circuit": return api.getCircuit();
            case "load_circuit": return api.loadCircuit(args.text as string,(args.validation??"compatible") as Parameters<typeof api.loadCircuit>[1]);
            case "describe_component": return api.describeComponents((args.types??[args.type]) as string[]);
            case "describe_expression_language": return api.describeExpressionLanguage(args.expression as string|undefined);
            case "validate_circuit": return api.validateCircuit(args.text as string,args.strict as boolean|undefined);
            case "catalog": return api.catalog();
            case "list_models": return api.listModels(args.family as string|undefined,args.offset as number|undefined,args.limit as number|undefined);
            case "get_design": return api.getDesign(args as Parameters<typeof api.getDesign>[0]);
            case "query_topology": return api.queryTopology();
            case "build_circuit": return api.buildCircuit(args as Parameters<typeof api.buildCircuit>[0],signal);
            case "save_snapshot": return api.saveSnapshot(args.name as string,args.includeXml as boolean|undefined);
            case "list_snapshots": return api.listSnapshots();
            case "diff_circuit": return api.diffCircuit(args.baseSnapshotId as string,args.targetSnapshotId as string|undefined);
            case "restore_snapshot": return api.restoreSnapshot(args.snapshotId as string,args.expectedRevision as string,signal);
            case "disconnect_labels": return api.disconnectLabels(args.expectedRevision as string,args.targets as string[]);
            case "patch_circuit": return api.patchCircuitAsync(args.expectedRevision as string,args.operations as Parameters<typeof api.patchCircuitAsync>[1],signal);
            case "analyze_circuit": return api.analyzeCircuit();
            case "list_components": {
                let all=api.listComponents();
                if(args.ids!==undefined){
                    if(!Array.isArray(args.ids)||!args.ids.every(id=>typeof id==="string"))throw Error("ids must be an array of strings");
                    const ids=new Set(args.ids);
                    all=all.filter((e:{id:string})=>ids.has(e.id));
                }
                if(args.fields===undefined)return all;
                const allowed=["uid","ref","type","xmlType","parameters","ports","label","current"];
                if(!Array.isArray(args.fields)||!args.fields.every(f=>typeof f==="string"&&allowed.includes(f)))throw Error("Invalid fields projection");
                const fields=new Set(["id",...args.fields]);
                return all.map((e:Record<string,unknown>)=>Object.fromEntries(Object.entries(e).filter(([key])=>fields.has(key))));
            }
            case "preview_components": return api.previewComponents(args.components as Parameters<typeof api.previewComponents>[0],signal);
            case "add_components": return api.addComponentsAsync(args.components as Parameters<typeof api.addComponentsAsync>[0],signal,args.expectedRevision as string|undefined);
            case "update_component": return api.updateComponent(args.id as string,args.parameters as Parameters<typeof api.updateComponent>[1]);
            case "connect": return api.connect(args.pins as Parameters<typeof api.connect>[0],args.name as string,args.expectedRevision as string|undefined);
            case "simulate": return api.simulate(args.duration as number,args.timeoutMs as number|undefined);
            case "status": return api.status();
            case "read_signals": return api.readSignals(args.signals as string[]);
            case "reset_simulation": return api.resetSimulation(args.dcOperatingPoint as boolean|undefined);
            case "simulate_transient": return api.simulateTransient(args as Parameters<typeof api.simulateTransient>[0]);
            case "measure": return api.measure(args.runId as string,args.measurements as Measurement[]);
            case "get_waveform": return api.getWaveform(args.runId as string,args.signals as string[]|undefined,args.window as [number,number]|undefined,args.maxPoints as number|undefined,args.downsample as "none"|"minmax"|"uniform"|undefined);
            default: throw Error("Unknown tool");
        }
    },fetch,()=>api.pause());
}
