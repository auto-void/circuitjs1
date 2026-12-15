import type { AgentEvent, AgentOptions } from "./AgentRuntime";
import type { makeCircuitRuntime } from "./CircuitTools";
type Session = Pick<ReturnType<typeof makeCircuitRuntime>, "run"|"cancel"|"clear">;
type API = {configure:(options:AgentOptions)=>Session};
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
    const status=element("div","正在检查服务配置…","agent-status");status.id="agent-status";status.setAttribute("role","status");
    const settings=element("details",undefined,"agent-settings");
    settings.append(element("summary","模型与执行设置"));
    const model=element("input");model.id="agent-model";model.placeholder="服务端默认模型";model.autocomplete="off";
    const effort=element("select");effort.id="agent-effort";
    for(const value of ["","low","medium","high","xhigh","max"]){
        const op=element("option",value||"服务端默认");op.value=value;effort.append(op);
    }
    const rounds=element("input");rounds.type="number";rounds.min="1";rounds.max="200";rounds.value="20";
    const calls=element("input");calls.type="number";calls.min="1";calls.max="1000";calls.value="100";
    const timeout=element("input");timeout.type="number";timeout.min="1";timeout.max="120";timeout.value="30";
    settings.append(field("模型",model),field("推理强度",effort),field("最大轮数",rounds),field("工具调用上限",calls),field("单轮超时（分钟）",timeout));
    const log=element("div",undefined,"agent-log");log.id="agent-log";log.setAttribute("role","log");
    log.append(element("div","描述电路目标，或要求检查、修改当前电路。Agent 可以直接操作仿真器。","agent-hint"));
    const composer=element("form",undefined,"agent-composer");
    const prompt=element("textarea");prompt.id="agent-prompt";prompt.rows=3;prompt.placeholder="例如：搭建一个 5 V 分压电路，仿真并验证输出。";prompt.setAttribute("aria-label","电路任务");
    const controls=element("div",undefined,"agent-controls");
    const reset=element("button","新对话");reset.type="button";reset.id="agent-reset";
    const cancel=element("button","停止");cancel.type="button";cancel.id="agent-cancel";cancel.disabled=true;
    const send=element("button","发送","agent-primary");send.type="submit";send.id="agent-send";send.disabled=true;
    controls.append(reset,cancel,send);composer.append(prompt,controls);
    panel.append(heading,status,settings,log,composer);document.body.append(toggle,panel);
    let session:Session|undefined,signature="",busy=false,configured=false,checked=false,defaultModel="",csrfToken:string|undefined;
    function show(open:boolean){panel.hidden=!open;toggle.setAttribute("aria-expanded",String(open));if(open){if(!checked)void refresh();prompt.focus();}}
    toggle.addEventListener("click",()=>show(panel.hasAttribute("hidden")));close.addEventListener("click",()=>show(false));
    // Keep editor keyboard shortcuts from consuming keys typed into the sidebar.
    for(const name of ["keydown","keyup","keypress"])panel.addEventListener(name,e=>e.stopPropagation());
    function sync(){
        for(const f of [model,effort,rounds,calls,timeout,reset])f.disabled=busy;
        send.disabled=busy||!configured;
        cancel.disabled=!busy;
    }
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
    function message(label:string,value:string,cls=""){
        const item=element("div",undefined,"agent-message "+cls);
        item.append(element("strong",label));
        const content=element("div",value,"agent-content");item.append(content);log.append(item);log.scrollTop=log.scrollHeight;return content;
    }
    function pretty(value:unknown){
        const text=JSON.stringify(value,null,2)??"";
        return text.length>12000?text.slice(0,12000)+"\n…（界面预览截断）":text;
    }
    reset.addEventListener("click",()=>{if(busy)return;session?.clear();session=undefined;signature="";log.replaceChildren(element("div","已开始新对话，当前电路未清除。","agent-hint"));});
    cancel.addEventListener("click",()=>{session?.cancel();status.textContent="正在停止…";});
    composer.addEventListener("submit",async e=>{
        e.preventDefault();if(busy||!configured)return;
        const text=prompt.value.trim();if(!text)return;
        const options:AgentOptions={model:model.value.trim()||defaultModel,csrfToken,reasoningEffort:effort.value||undefined,maxRounds:Number(rounds.value),maxToolCalls:Number(calls.value),timeoutMs:Number(timeout.value)*60000};
        if(!options.model){status.textContent="请填写模型 ID";settings.open=true;return;}
        const key=JSON.stringify(options);
        try{
            if(!session||signature!==key){
                if(session)message("系统","模型或执行设置已变化，开始新的上下文。");
                session=api.configure(options);signature=key;
            }
            busy=true;sync();prompt.value="";message("你",text,"agent-user");
            let reply:HTMLElement|undefined;
            const tools=new Map<string,HTMLDetailsElement>();
            const onEvent=(event:AgentEvent)=>{
                switch(event.type){
                    case "round": status.textContent="模型调用 · 第 "+event.round+" 轮";reply=undefined;break;
                    case "text": if(!reply)reply=message("Agent","");reply.append(document.createTextNode(event.delta));break;
                    case "tool_start": {
                        reply=undefined;status.textContent="执行工具 · "+event.name;
                        const detail=element("details",undefined,"agent-tool");
                        detail.append(element("summary",event.name+" · 执行中"),element("pre",pretty(event.arguments)));
                        log.append(detail);tools.set(event.id,detail);break;
                    }
                    case "tool_end": {
                        let detail=tools.get(event.id);
                        if(!detail){detail=element("details",undefined,"agent-tool");detail.append(element("summary",event.name));log.append(detail);}
                        const result=event.result as {ok?:boolean};
                        detail.querySelector("summary")!.textContent=event.name+" · "+(result?.ok?"完成":"失败");
                        detail.append(element("pre",pretty(event.result)));break;
                    }
                }
                log.scrollTop=log.scrollHeight;
            };
            const result=await session.run(text,onEvent);
            if(result.status!=="complete")message("系统",result.text,"agent-error");
            else if(!reply&&result.text)message("Agent",result.text);
            status.textContent=({complete:"已完成",cancelled:"已停止",limit:"达到轮数上限",error:"执行失败"} as Record<string,string>)[result.status]+" · "+result.rounds+" 轮 · "+result.toolCalls+" 次工具";
        }catch(err){message("错误",err instanceof Error?err.message:String(err),"agent-error");status.textContent="执行失败";}
        finally{busy=false;sync();prompt.focus();}
    });
    prompt.addEventListener("keydown",e=>{if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){e.preventDefault();composer.requestSubmit();}});
}
