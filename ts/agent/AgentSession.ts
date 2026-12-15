import {compressToUTF16,decompressFromUTF16} from "lz-string";
import {validateSnapshot,type RuntimeSnapshot} from "./AgentRuntime";
export type LogEntry={kind:"message";label:string;text:string;cls?:string}|{kind:"tool";name:string;id:string;args:unknown;result?:unknown;elapsedMs?:number};
export type SessionStatistics={elapsedMs:number;modelMs:number;reportedModelMs:number;completedModelRounds:number;reportedUsageRounds:number;usage:{input:number;output:number;total:number}|null;toolMs:number;completeHistory:boolean};
export type SavedSession={version:1;runtime:RuntimeSnapshot;circuit:string;log:LogEntry[];settings:{model:string;effort:string;rounds:string;calls:string;timeout:string;usage:boolean;compact:boolean};savedAt:number;statistics?:SessionStatistics};
const KEY="CircuitJSAgent.session.v1";
export function validateSaved(value:unknown):SavedSession{
    if(!value||typeof value!=="object")throw Error("无效会话文件");
    const s=value as SavedSession;
    if(s.version!==1||typeof s.circuit!=="string"||s.circuit.length>2_000_000||!/^\s*(<cir\b|\$)/.test(s.circuit)||!Array.isArray(s.log)||s.log.length>10000||!s.settings)throw Error("无效会话或电路快照");
    validateSnapshot(s.runtime);
    for(const e of s.log)if(!e||!(e.kind==="message"&&typeof e.label==="string"&&typeof e.text==="string"||e.kind==="tool"&&typeof e.name==="string"&&typeof e.id==="string"))throw Error("无效会话日志");
    if(s.statistics!==undefined){
        const t=s.statistics;
        if(!t||typeof t!=="object"||typeof t.completeHistory!=="boolean"||![t.elapsedMs,t.modelMs,t.reportedModelMs,t.completedModelRounds,t.reportedUsageRounds,t.toolMs].every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=0)||!Number.isSafeInteger(t.completedModelRounds)||!Number.isSafeInteger(t.reportedUsageRounds)||t.reportedUsageRounds>t.completedModelRounds||t.reportedModelMs>t.modelMs||!(t.usage===null||t.usage&&[t.usage.input,t.usage.output,t.usage.total].every(n=>Number.isFinite(n)&&n>=0)))throw Error("无效会话统计");
    }
    return s;
}
export function storeSession(s:SavedSession){sessionStorage.setItem(KEY,compressToUTF16(JSON.stringify(s)));}
export function readSession():SavedSession|undefined{
    const data=sessionStorage.getItem(KEY);
    return data?validateSaved(JSON.parse(decompressFromUTF16(data))):undefined;
}
export function forgetSession(){sessionStorage.removeItem(KEY);}
export function report(log:LogEntry[],includeTools=true){
    return log.map(e=>e.kind==="message"?"## "+e.label+"\n\n"+e.text:includeTools?"### 工具："+e.name+"\n\n    "+JSON.stringify({arguments:e.args,result:e.result,elapsedMs:e.elapsedMs},null,2).replace(/\n/g,"\n    "):"").filter(Boolean).join("\n\n");
}
