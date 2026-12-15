import { AgentRuntime, type AgentOptions, type ToolDefinition } from "./AgentRuntime";
import type { AgentCircuitAPI } from "./AgentCircuitAPI";
import {metricNames,type Measurement} from "./AgentWaveform";
const str = {type:"string"}, num = {type:"number"}, integer = {type:"integer"};
const params = {type:"object",additionalProperties:num};
const pin = {type:"object",properties:{id:str,pin:integer},required:["id","pin"],additionalProperties:false};
function tool(name:string,description:string,properties:Record<string,unknown>={},required:string[]=[]):ToolDefinition {
    return {type:"function",function:{name,description,parameters:{type:"object",properties,required,additionalProperties:false}}};
}
const signalList={type:"array",items:str,minItems:1,maxItems:16};
const windowSchema={type:"array",items:num,minItems:2,maxItems:2};
const measurements={type:"array",maxItems:32,items:{type:"object",properties:{name:str,signal:str,window:windowSchema,metrics:{type:"array",items:{type:"string",enum:metricNames}},threshold:num,reference:num,tolerance:num},required:["signal","metrics"],additionalProperties:false}};
const signalHelp="Signals: V(label), V(e1.0) for zero-based scalar pin, V(e1.0,e2.1) for differential, I(e1) or P(e1) for native scalar two-terminal current/power. IDs from list_components. No arbitrary expressions.";
export const circuitTools = [
    tool("get_circuit","Get complete CircuitJS XML netlist. For large circuits prefer list_components."),
    tool("load_circuit","Replace circuit with complete CircuitJS XML or legacy text. Use only when appropriate; invalidates previous IDs.",{text:str},["text"]),
    tool("catalog","List available XML element types and supported structured parameters."),
    tool("list_components","Inspect current component IDs, real zero-based pins, coordinates, parameters and available voltage/current readings. Optionally filter by IDs.",{ids:{type:"array",items:str}}),
    tool("add_components","Add up to 256 supported basic components with explicit placement endpoints and SI parameters. Query catalog first. DC source pin 0 is negative, 1 positive.",{components:{type:"array",items:{type:"object",properties:{type:str,x:integer,y:integer,x2:integer,y2:integer,parameters:params},required:["type","x","y","x2","y2"],additionalProperties:false}}},["components"]),
    tool("update_component","Update numeric parameters on an existing supported component, in SI units.",{id:str,parameters:params},["id","parameters"]),
    tool("connect","Connect scalar pins by a shared named node; existing identical labels are reused. Same names electrically join globally.",{pins:{type:"array",items:pin},name:str},["pins","name"]),
    tool("simulate","Run the actual solver for at least duration seconds of simulated time, then pause. Check reason/error and read component voltages afterwards.",{duration:num,timeoutMs:integer},["duration"]),
    tool("status","Read solver state, simulation time and error."),
    tool("read_signals","Compact latest solver readings. Unavailable values are null, not zero. "+signalHelp,{signals:signalList},["signals"]),
    tool("reset_simulation","Native simulation reset without deleting or reimporting components. Pauses, retains IDs; optional DC operating point on next run.",{dcOperatingPoint:{type:"boolean"}}),
    tool("simulate_transient","Run real solver and record each accepted step, then measure named windows in one call. "+signalHelp+" duration is relative seconds; measurement windows are absolute simulation seconds. start reset or continue. maxTimeStep persists if specified. timeoutMs 100..300000; maxSamples 2..1000000 (default 250000, 32 MiB/run). Stops on target, error, timeout, cancellation or capacity; check targetReached. No extra circuit instruments. Returns runId retained for last 3 runs in current page. Frequency uses >=2 rising edges; dutyCycle is fraction; overshoot/undershoot and tolerance are absolute signal units; riseTime is 10–90% of positive reference from zero; settlingTime relative to window start, only observed window.",{duration:num,signals:signalList,start:{type:"string",enum:["reset","continue"]},timeoutMs:{type:"integer",minimum:100,maximum:300000},maxTimeStep:num,maxSamples:{type:"integer",minimum:2,maximum:1000000},measurements},["duration","signals"]),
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
            case "load_circuit": return api.loadCircuit(args.text as string);
            case "catalog": return api.catalog();
            case "list_components": {
                const all = api.listComponents();
                if (args.ids === undefined) return all;
                if (!Array.isArray(args.ids) || !args.ids.every(id=>typeof id==="string")) throw Error("ids must be an array of strings");
                const ids = new Set(args.ids);
                return all.filter((e:{id:string})=>ids.has(e.id));
            }
            case "add_components": return api.addComponents(args.components as Parameters<typeof api.addComponents>[0]);
            case "update_component": return api.updateComponent(args.id as string,args.parameters as Record<string,number>);
            case "connect": return api.connect(args.pins as Parameters<typeof api.connect>[0],args.name as string);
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
