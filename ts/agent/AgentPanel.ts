import type { AgentEvent, AgentOptions, TokenUsage } from "./AgentRuntime";
import {renderMarkdown,copyText,downloadText} from "./AgentRender";
import {storeSession,readSession,forgetSession,validateSaved,report,type SavedSession,type SessionStatistics,type LogEntry} from "./AgentSession";
import type { makeCircuitRuntime } from "./CircuitTools";
type Session = Pick<ReturnType<typeof makeCircuitRuntime>, "run"|"resume"|"progress"|"cancel"|"clear"|"snapshot"|"restore"|"updateBudget">;
type API = {configure:(options:AgentOptions)=>Session;getCircuit:()=>string;loadCircuit:(text:string)=>Promise<unknown>;dock:(width:number)=>void};
function element<K extends keyof HTMLElementTagNameMap>(tag:K, text?:string, cls?:string):HTMLElementTagNameMap[K]{
    const e=document.createElement(tag);
    if(text!==undefined)e.textContent=text;
    if(cls)e.className=cls;
    return e;
}
function field(label:string,input:HTMLElement){
    const row=element("label",undefined,"agent-field");
    row.append(element("span",label),input);return row;
}
export function mountAgentPanel(api:API){
    if(document.getElementById("circuit-agent-toggle"))return;
    const toggle=element("button","AI Agent","agent-toggle");
    toggle.id="circuit-agent-toggle";toggle.type="button";toggle.setAttribute("aria-expanded","false");
    const panel=element("aside",undefined,"agent-panel");panel.id="circuit-agent-panel";panel.hidden=true;
    panel.setAttribute("aria-label","CircuitJS AI Agent");
    const heading=element("header",undefined,"agent-header");
    const title=element("div");title.append(element("strong","CircuitJS Agent"),element("small","Design · Simulate · Iterate"));
    const close=element("button","×");close.type="button";close.setAttribute("aria-label","关闭侧栏");
    heading.append(title,close);
    const grip=element("div",undefined,"agent-resizer");grip.title="拖动调整侧栏宽度";
    const status=element("div","正在检查服务配置…","agent-status");status.id="agent-status";status.setAttribute("role","status");
    const settings=element("details",undefined,"agent-settings");
    settings.append(element("summary","模型与执行设置"));
    const model=element("input");model.id="agent-model";model.placeholder="服务端默认模型";model.autocomplete="off";
    const effort=element("select");effort.id="agent-effort";
    for(const value of ["","low","medium","high","xhigh","max"]){
        const op=element("option",value||"服务端默认");op.value=value;effort.append(op);
    }
    const rounds=element("input");rounds.type="number";rounds.min="1";rounds.max="200";rounds.value="50";rounds.id="agent-rounds";
    const calls=element("input");calls.type="number";calls.min="1";calls.max="1000";calls.value="150";calls.id="agent-tool-limit";
    const timeout=element("input");timeout.type="number";timeout.min="1";timeout.max="120";timeout.value="30";
    const usage=element("input");usage.type="checkbox";usage.title="仅在 CPA 支持 stream_options 时启用";
    const compact=element("input");compact.type="checkbox";compact.checked=true;
    settings.append(field("请求 Token 用量",usage),field("压缩旧工具上下文",compact));
    settings.append(field("模型",model),field("推理强度",effort),field("本次执行轮数",rounds),field("本次工具调用上限",calls),field("单轮超时（分钟）",timeout));
    const log=element("div",undefined,"agent-log");log.id="agent-log";log.setAttribute("role","log");log.tabIndex=0;log.setAttribute("aria-label","Agent 对话记录");
    log.append(element("div","描述电路目标，或要求检查、修改当前电路。Agent 可以直接操作仿真器。","agent-hint"));
    const composer=element("form",undefined,"agent-composer");
    const prompt=element("textarea");prompt.id="agent-prompt";prompt.rows=3;prompt.placeholder="例如：搭建一个 5 V 分压电路，仿真并验证输出。";prompt.setAttribute("aria-label","电路任务");
    const controls=element("div",undefined,"agent-controls");
    const reset=element("button","新对话");reset.type="button";reset.id="agent-reset";
    const cancel=element("button","停止");cancel.type="button";cancel.id="agent-cancel";cancel.disabled=true;
    const send=element("button","发送","agent-primary");send.type="submit";send.id="agent-send";send.disabled=true;
    const resume=element("button","继续执行");resume.type="button";resume.id="agent-resume";resume.hidden=true;resume.disabled=true;
    controls.append(reset,cancel,resume,send);composer.append(prompt,controls);
    const stats=element("div","耗时 0 s · Token 未返回","agent-stats");stats.id="agent-stats";
    const actions=element("div",undefined,"agent-actions");
    const copyAll=element("button","复制对话"),copyTools=element("button","复制含工具"),exportMd=element("button","导出 MD"),exportSession=element("button","保存会话"),importSession=element("button","导入"),restoreButton=element("button","恢复上次");
    for(const button of [copyAll,copyTools,exportMd,exportSession,importSession,restoreButton])button.type="button";
    restoreButton.hidden=true;actions.append(copyAll,copyTools,exportMd,exportSession,importSession,restoreButton);
    const storageStatus=element("div","会话仅存于本标签页","agent-storage");
    panel.append(grip,heading,status,stats,actions,storageStatus,settings,log,composer);document.body.append(toggle,panel);
    let session:Session|undefined,signature="",busy=false,configured=false,checked=false,defaultModel="",csrfToken:string|undefined;
    let entries:LogEntry[]=[],saved:SavedSession|undefined,saveTimer=0,toolRunning=false;
    let width=440,activeStarted=0,accumulatedMs=0,roundStarted=0,usageRounds=0,modelMs=0;
    let tokens:TokenUsage={input:0,output:0,total:0};
    let totalModelMs=0,completedModelRounds=0,completeHistory=true;
    function layout(open:boolean){
        const max=Math.max(280,Math.min(850,innerWidth-350));
        const w=Math.min(width,max);
        panel.style.width=Math.min(w,innerWidth-16)+"px";
        api.dock(open&&innerWidth>=850?w+12:0);
    }
    grip.addEventListener("pointerdown",e=>{
        e.preventDefault();grip.setPointerCapture(e.pointerId);
        const start=e.clientX,original=width;
        const move=(ev:PointerEvent)=>{width=Math.max(300,Math.min(850,original+start-ev.clientX));layout(true);};
        const stop=()=>{grip.removeEventListener("pointermove",move);grip.removeEventListener("pointerup",stop);grip.removeEventListener("pointercancel",stop);};
        grip.addEventListener("pointermove",move);grip.addEventListener("pointerup",stop);grip.addEventListener("pointercancel",stop);
    });
    window.addEventListener("resize",()=>layout(!panel.hasAttribute("hidden")));
    function show(open:boolean){panel.hidden=!open;toggle.setAttribute("aria-expanded",String(open));layout(open);if(open){if(!checked)void refresh();prompt.focus();}}
    function options():AgentOptions{return {model:model.value.trim()||defaultModel,csrfToken,reasoningEffort:effort.value||undefined,maxRounds:Number(rounds.value),maxToolCalls:Number(calls.value),timeoutMs:Number(timeout.value)*60000,requestUsage:usage.checked,compactHistory:compact.checked};}
    function statistics():SessionStatistics{
        return {elapsedMs:accumulatedMs+(activeStarted?performance.now()-activeStarted:0),modelMs:totalModelMs,reportedModelMs:modelMs,completedModelRounds,reportedUsageRounds:usageRounds,usage:usageRounds?{...tokens}:null,toolMs:entries.reduce((sum,e)=>sum+(e.kind==="tool"&&Number.isFinite(e.elapsedMs)?e.elapsedMs!:0),0),completeHistory};
    }
    function makeSaved():SavedSession{
        if(!session)throw Error("暂无会话");
        return {version:1,runtime:session.snapshot(),circuit:api.getCircuit(),log:entries,settings:{model:model.value,effort:effort.value,rounds:rounds.value,calls:calls.value,timeout:timeout.value,usage:usage.checked,compact:compact.checked},savedAt:Date.now(),statistics:statistics()};
    }
    function saveNow(){
        if(!session||toolRunning)return;
        try{storeSession(makeSaved());storageStatus.textContent="已保存本标签页恢复点";}
        catch{storageStatus.textContent="本地存档失败或容量不足，请手动保存会话";}
    }
    function scheduleSave(){clearTimeout(saveTimer);saveTimer=window.setTimeout(saveNow,350);}
    window.addEventListener("pagehide",saveNow);
    function drawStats(){
        const ms=accumulatedMs+(activeStarted?performance.now()-activeStarted:0);
        const elapsed=(ms/1000).toFixed(1)+" s";
        const current=roundStarted?" · 当前轮 "+((performance.now()-roundStarted)/1000).toFixed(1)+" s":"";
        stats.textContent=(completeHistory?"累计 ":"已记录（旧记录不完整） ")+elapsed+current+(usageRounds?" · 已报告 "+tokens.input.toLocaleString()+"/"+tokens.output.toLocaleString()+" tokens · "+usageRounds+" 轮"+(modelMs>0?" · "+(tokens.output/(modelMs/1000)).toFixed(1)+" tok/s（含推理等待）":""):" · Token 未返回");
    }
    window.setInterval(()=>{if(busy)drawStats();},500);
    async function copy(value:string){try{await copyText(value);storageStatus.textContent="已复制";}catch(e){storageStatus.textContent=String(e);}}
    copyAll.onclick=()=>void copy(report(entries,false));
    copyTools.onclick=()=>void copy(report(entries,true));
    exportMd.onclick=()=>downloadText("CircuitJSAgent-report.md",report(entries,true),"text/markdown");
    exportSession.onclick=()=>{try{if(toolRunning)throw Error("请等待当前工具结束");downloadText("CircuitJSAgent-session.json",JSON.stringify(makeSaved(),null,2),"application/json");}catch(e){storageStatus.textContent=String(e);}};
    const file=element("input");file.type="file";file.accept=".json,application/json";file.hidden=true;panel.append(file);
    importSession.onclick=()=>file.click();
    file.onchange=async()=>{try{const f=file.files?.[0];if(!f)return;if(f.size>32*1024*1024)throw Error("会话文件超过 32 MiB");await restoreSaved(validateSaved(JSON.parse(await f.text())));}catch(e){storageStatus.textContent=String(e);}finally{file.value="";}};
    restoreButton.onclick=()=>{if(saved)void restoreSaved(saved).catch(e=>{storageStatus.textContent=String(e);});};
    try{saved=readSession();restoreButton.hidden=!saved;if(saved)storageStatus.textContent="发现本标签页恢复点，可恢复对话和电路";}catch{storageStatus.textContent="旧存档无法读取";}
    async function restoreSaved(s:SavedSession){
        if(busy||!configured)throw Error("请先连接后端并停止当前任务");
        if(!confirm("恢复会话将用保存的 XML 覆盖当前电路；仿真时间、内部状态和旧元件 ID 不会恢复。继续？"))return;
        busy=true;sync();
        try{
            await api.loadCircuit(s.circuit);
            model.value=s.settings.model;effort.value=s.settings.effort;rounds.value=s.settings.rounds;calls.value=s.settings.calls;timeout.value=s.settings.timeout;usage.checked=!!s.settings.usage;compact.checked=s.settings.compact!==false;
            session=api.configure(options());signature=JSON.stringify(options());session.restore(s.runtime);
            entries=s.log;
            const t=s.statistics;accumulatedMs=t?.elapsedMs??0;totalModelMs=t?.modelMs??0;modelMs=t?.reportedModelMs??0;completedModelRounds=t?.completedModelRounds??0;usageRounds=t?.reportedUsageRounds??0;tokens=t?.usage??{input:0,output:0,total:0};completeHistory=t?.completeHistory??false;drawStats();
            log.replaceChildren();
            for(const e of entries)drawEntry(e);
            message("系统","已恢复历史和 XML 快照；仿真动态状态已重置，模型会重新识别元件。");
            saved=undefined;restoreButton.hidden=true;status.textContent=session.progress().canResume?"已暂停 · 可继续":"会话已恢复";saveNow();
        }finally{busy=false;sync();}
    }
    toggle.addEventListener("click",()=>show(panel.hasAttribute("hidden")));close.addEventListener("click",()=>show(false));
    // Keep editor keyboard shortcuts from consuming keys typed into the sidebar.
    for(const name of ["keydown","keyup","keypress"])panel.addEventListener(name,e=>e.stopPropagation());
    function sync(){
        for(const f of [model,effort,timeout,reset,usage,compact,importSession,restoreButton])f.disabled=busy;
        exportSession.disabled=!session||toolRunning;
        send.disabled=busy||!configured;
        cancel.disabled=!busy;
        resume.hidden=!(session?.progress().canResume);
        resume.disabled=busy||!configured||!(session?.progress().canResume);
    }
    for(const field of [rounds,calls])field.addEventListener("change",()=>{if(busy&&session)try{session.updateBudget(Number(rounds.value),Number(calls.value));}catch(e){storageStatus.textContent=String(e);}});
    async function refresh(){
        checked=true;
        try{
            const r=await fetch(new URL("./api/agent/config",location.href),{cache:"no-store"});
            if(!r.ok)throw Error("Backend unavailable");
            const data=await r.json();configured=data.configured===true;defaultModel=typeof data.model==="string"?data.model:"";
            csrfToken=typeof data.csrfToken==="string"?data.csrfToken:undefined;
            model.placeholder=defaultModel||"填写模型 ID";
            if(typeof data.timeoutMs==="number")timeout.value=String(Math.min(120,Math.max(1,Math.ceil(data.timeoutMs/60000))));
            status.textContent=configured?"CPA 服务已配置（尚未发起模型请求）":"服务端尚未配置 CPA_BASE_URL";
        }catch{configured=false;status.textContent="未连接 Agent 后端，请使用 Node 服务启动。";checked=false;}
        sync();
    }
    function drawEntry(entry:LogEntry):HTMLElement{
        if(entry.kind==="tool"){
            const r=entry.result as {ok?:boolean;data?:{reason?:string;targetReached?:boolean}};
            const outcome=entry.result===undefined?"执行中":!r?.ok?"失败":r.data?.reason&&r.data.reason!=="complete"?({timeout:"仿真超时",sample_limit:"采样上限",stopped:"已停止",solver_error:"求解失败",capture_error:"采集失败",error:"仿真失败"} as Record<string,string>)[r.data.reason]??r.data.reason:"完成";
            const d=element("details",undefined,"agent-tool");d.append(element("summary",entry.name+" · "+outcome+(entry.elapsedMs===undefined?"":" · "+(entry.elapsedMs/1000).toFixed(2)+" s")));
            const button=element("button","复制工具记录");button.type="button";button.onclick=()=>void copy(JSON.stringify(entry,null,2));
            d.append(button,element("pre",pretty(entry.args)));
            if(entry.result!==undefined)d.append(element("pre",pretty(entry.result)));
            log.append(d);return d;
        }
        const item=element("div",undefined,"agent-message "+(entry.cls==="agent-user"||entry.cls==="agent-error"?entry.cls:""));
        const head=element("div",undefined,"agent-message-head");
        head.append(element("strong",entry.label));
        const button=element("button","复制");button.type="button";button.onclick=()=>void copy(entry.text);
        head.append(button);const content=element("div",entry.text,"agent-content");
        if(entry.label==="Agent")renderMarkdown(content,entry.text);
        item.append(head,content);log.append(item);return content;
    }
    function message(label:string,value:string,cls=""){
        const entry:LogEntry={kind:"message",label,text:value,cls};entries.push(entry);
        const content=drawEntry(entry);log.scrollTop=log.scrollHeight;return {content,entry};
    }
    function pretty(value:unknown){
        const text=JSON.stringify(value,null,2)??"";
        return text.length>12000?text.slice(0,12000)+"\n…（界面预览截断）":text;
    }
    reset.addEventListener("click",()=>{if(busy)return;session?.clear();session=undefined;signature="";entries=[];accumulatedMs=0;activeStarted=0;roundStarted=0;modelMs=0;totalModelMs=0;completedModelRounds=0;usageRounds=0;tokens={input:0,output:0,total:0};completeHistory=true;drawStats();saved=undefined;restoreButton.hidden=true;try{forgetSession();}catch{}log.replaceChildren(element("div","已开始新对话，当前电路未清除。","agent-hint"));status.textContent="新对话";sync();});
    cancel.addEventListener("click",()=>{session?.cancel();status.textContent="正在停止…";});
    async function execute(continuing:boolean){
        if(busy||!configured)return;
        const text=prompt.value.trim();
        if(continuing?!session?.progress().canResume:!text)return;
        const config=options();
        if(!config.model){status.textContent="请填写模型 ID";settings.open=true;return;}
        const key=JSON.stringify(config);
        try{
            if(!session||signature!==key){
                if(session)message("系统","执行设置已更新，保留原有对话及工具结果。");
                session=api.configure(config);signature=key;
            }
            busy=true;activeStarted=performance.now();sync();
            if(continuing)message("系统","从原任务断点继续执行。");
            else{prompt.value="";message("你",text,"agent-user");}
            let reply:ReturnType<typeof message>|undefined;
            let renderTimer=0;
            function flush(){clearTimeout(renderTimer);renderTimer=0;if(reply)renderMarkdown(reply.content,reply.entry.text);}
            const tools=new Map<string,{entry:Extract<LogEntry,{kind:"tool"}>;detail:HTMLElement}>();
            const onEvent=(event:AgentEvent)=>{
                switch(event.type){
                    case "round": flush();roundStarted=performance.now();status.textContent="等待模型 · 第 "+event.round+" 轮";reply=undefined;break;
                    case "phase": status.textContent=event.phase==="reasoning"?"模型推理中":"模型输出中";break;
                    case "round_end": roundStarted=0;completedModelRounds++;totalModelMs+=event.elapsedMs;if(event.usage){usageRounds++;tokens.input+=event.usage.input;tokens.output+=event.usage.output;tokens.total+=event.usage.total;modelMs+=event.elapsedMs;}drawStats();break;
                    case "checkpoint": scheduleSave();break;
                    case "text":
                        if(!reply){if(!event.delta.trim())break;reply=message("Agent","");}
                        reply.entry.text+=event.delta;
                        if(!renderTimer)renderTimer=window.setTimeout(flush,100);
                        break;
                    case "tool_start": {
                        flush();reply=undefined;toolRunning=true;sync();status.textContent="执行工具 · "+event.name;
                        const entry:Extract<LogEntry,{kind:"tool"}>={kind:"tool",id:event.id,name:event.name,args:event.arguments};
                        entries.push(entry);tools.set(event.id,{entry,detail:drawEntry(entry)});break;
                    }
                    case "tool_end": {
                        toolRunning=false;sync();
                        const existing=tools.get(event.id);
                        if(existing){
                            existing.entry.result=event.result;existing.entry.elapsedMs=event.elapsedMs;
                            const opened=(existing.detail as HTMLDetailsElement).open;
                            const replacement=drawEntry(existing.entry) as HTMLDetailsElement;replacement.open=opened;existing.detail.replaceWith(replacement);
                        }else{const entry:Extract<LogEntry,{kind:"tool"}>={kind:"tool",id:event.id,name:event.name,args:null,result:event.result,elapsedMs:event.elapsedMs};entries.push(entry);drawEntry(entry);}
                        break;
                    }
                }
                log.scrollTop=log.scrollHeight;
            };
            const result=continuing?await session.resume(onEvent):await session.run(text,onEvent);
            flush();
            if(result.status==="limit")message("系统","已暂停："+result.text+"。点击继续执行即可保留上下文续跑，无需重新输入任务。");
            else if(result.status!=="complete")message("系统",result.text+"。已保留上下文。","agent-error");
            else if(!reply&&result.text.trim())message("Agent",result.text);
            const progress=session.progress();
            status.textContent=({complete:"已完成",cancelled:"已停止",limit:"已暂停 · 可继续",error:"执行失败 · 可重试"} as Record<string,string>)[result.status]+" · "+progress.totalRounds+" 轮 · "+progress.totalCalls+" 次工具";
        }catch(err){message("错误",err instanceof Error?err.message:String(err),"agent-error");status.textContent="执行失败";}
        finally{if(activeStarted)accumulatedMs+=performance.now()-activeStarted;activeStarted=0;roundStarted=0;toolRunning=false;busy=false;drawStats();sync();saveNow();prompt.focus();}
    }
    composer.addEventListener("submit",e=>{e.preventDefault();void execute(false);});
    resume.addEventListener("click",()=>{void execute(true);});
    prompt.addEventListener("keydown",e=>{if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){e.preventDefault();composer.requestSubmit();}});
}
