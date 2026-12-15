import {compressToUTF16,decompressFromUTF16} from "lz-string";
import {validateSnapshot,type RuntimeSnapshot} from "./AgentRuntime";
export type LogEntry={kind:"message";label:string;text:string;cls?:string}|{kind:"tool";name:string;id:string;args:unknown;result?:unknown;elapsedMs?:number};
export type SavedSession={version:1;runtime:RuntimeSnapshot;circuit:string;log:LogEntry[];settings:{model:string;effort:string;rounds:string;calls:string;timeout:string;usage:boolean;compact:boolean};savedAt:number};
const KEY="CircuitJSAgent.session.v1";
export function validateSaved(value:unknown):SavedSession{
    if(!value||typeof value!=="object")throw Error("无效会话文件");
    const s=value as SavedSession;
    if(s.version!==1||typeof s.circuit!=="string"||s.circuit.length>2_000_000||!/^\s*(<cir\b|\$)/.test(s.circuit)||!Array.isArray(s.log)||s.log.length>10000||!s.settings)throw Error("无效会话或电路快照");
    validateSnapshot(s.runtime);
    for(const e of s.log)if(!e||!(e.kind==="message"&&typeof e.label==="string"&&typeof e.text==="string"||e.kind==="tool"&&typeof e.name==="string"&&typeof e.id==="string"))throw Error("无效会话日志");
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
