import { AgentRuntime, type AgentOptions, type ToolDefinition } from "./AgentRuntime";
import type { AgentCircuitAPI } from "./AgentCircuitAPI";
const str = {type:"string"}, num = {type:"number"}, integer = {type:"integer"};
const params = {type:"object",additionalProperties:num};
const pin = {type:"object",properties:{id:str,pin:integer},required:["id","pin"],additionalProperties:false};
function tool(name:string,description:string,properties:Record<string,unknown>={},required:string[]=[]):ToolDefinition {
    return {type:"function",function:{name,description,parameters:{type:"object",properties,required,additionalProperties:false}}};
}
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
            default: throw Error("Unknown tool");
        }
    },fetch,()=>api.pause());
}
