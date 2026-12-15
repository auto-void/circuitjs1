import { describe, it, expect } from "vitest";
import { AgentRuntime, compactMessages, compactCircuitHistory, readArchivedMessage, validateSnapshot, type Message, type AgentEvent, type ToolDefinition } from "./AgentRuntime";

const tools:ToolDefinition[]=[{type:"function",function:{name:"probe",description:"probe",parameters:{type:"object"}}}];
const response=(deltas:unknown[])=>new Response(deltas.map(d=>"data: "+JSON.stringify(d)+"\r\n\r\n").join("")+"data: [DONE]\r\n\r\n",{headers:{"content-type":"text/event-stream"}});
const chunk=(delta:object,finish_reason:string|null=null)=>({choices:[{delta,finish_reason}]});
describe("Agent runtime",()=>{
    it("assembles streamed calls and returns tool results in a multi-round conversation",async()=>{
        const bodies:any[]=[];
        const transport:typeof fetch=async (_url,init)=>{
            const body=JSON.parse(String(init!.body)); bodies.push(body);
            if(bodies.length===1)return response([
                chunk({tool_calls:[{index:0,id:"call_1",type:"function",function:{name:"pro",arguments:'{"pin":'}}]}),
                chunk({tool_calls:[{index:0,function:{name:"be",arguments:"1}"}}]}),
                chunk({},"tool_calls")
            ]);
            return response([chunk({content:"Measured "}),chunk({content:"2.5 V"}),chunk({},"stop")]);
        };
        const events:AgentEvent[]=[];
        const runtime=new AgentRuntime({model:"mock"},tools,async (name,args)=>{
            expect(name).toBe("probe");expect(args.pin).toBe(1);return {voltage:2.5};
        },transport);
        expect(await runtime.run("measure",e=>events.push(e))).toMatchObject({status:"complete",text:"Measured 2.5 V",rounds:2,toolCalls:1});
        expect(bodies[1].messages.at(-1)).toMatchObject({role:"tool",tool_call_id:"call_1"});
        expect(JSON.parse(bodies[1].messages.at(-1).content)).toEqual({ok:true,data:{voltage:2.5}});
        expect(events.filter(e=>e.type==="text").length).toBe(2);
        await runtime.run("again");
        expect(bodies[2].messages.map((m:any)=>m.role)).toEqual(["system","user","assistant","tool","assistant","user"]);
    });
    it("returns rejected tool calls as feedback, not as a crash",async()=>{
        let round=0;
        const transport:typeof fetch=async (_url,init)=>{
            if(++round===1)return response([chunk({tool_calls:[{id:"bad",function:{name:"probe",arguments:"{"}}]}),chunk({},"tool_calls")]);
            const body=JSON.parse(String(init!.body));
            expect(JSON.parse(body.messages.at(-1).content).ok).toBe(false);
            return new Response(JSON.stringify({choices:[{message:{role:"assistant",content:"Recovered"},finish_reason:"stop"}]}),{headers:{"content-type":"application/json"}});
        };
        const runtime=new AgentRuntime({model:"mock"},tools,()=>{throw Error("must not execute");},transport);
        expect(await runtime.run("test")).toMatchObject({status:"complete",text:"Recovered"});
    });
    it("cancels an active model request and permits another turn",async()=>{
        let n=0;
        const transport:typeof fetch=async (_url,init)=>{
            if(++n===1)return new Promise<Response>((_resolve,reject)=>init!.signal!.addEventListener("abort",()=>reject(init!.signal!.reason),{once:true}));
            return response([chunk({content:"ok"}),chunk({},"stop")]);
        };
        const runtime=new AgentRuntime({model:"mock"},tools,()=>null,transport);
        const first=runtime.run("cancel");
        runtime.cancel();
        expect(await first).toMatchObject({status:"cancelled"});
        expect(await runtime.run("retry")).toMatchObject({status:"complete"});
    });
    it("invokes transport with the global receiver required by browser fetch",async()=>{
        const transport:typeof fetch=async function(this: unknown) {
            if(this!==globalThis)throw new TypeError("Illegal invocation");
            return response([chunk({content:"ok"}),chunk({},"stop")]);
        };
        const runtime=new AgentRuntime({model:"mock"},tools,()=>null,transport);
        expect(await runtime.run("test")).toMatchObject({status:"complete",text:"ok"});
    });
    it("does not execute a batch above the tool budget",async()=>{
        const transport:typeof fetch=async()=>response([chunk({tool_calls:[{index:0,id:"a",function:{name:"probe",arguments:"{}"}},{index:1,id:"b",function:{name:"probe",arguments:"{}"}}]}),chunk({},"tool_calls")]);
        let count=0;
        const runtime=new AgentRuntime({model:"mock",maxToolCalls:1},tools,()=>++count,transport);
        expect(await runtime.run("test")).toMatchObject({status:"limit",toolCalls:0});
        expect(count).toBe(0);
        expect(runtime.progress()).toMatchObject({canResume:true,pendingCalls:2});
    });
    it("resumes after round limit with exact history and changed settings",async()=>{
        const requests:any[]=[];
        let executions=0;
        const transport:typeof fetch=async (_url,init)=>{
            const body=JSON.parse(String(init!.body));requests.push(body);
            if(requests.length===1)return response([chunk({tool_calls:[{id:"original",function:{name:"probe",arguments:"{}"}}]}),chunk({},"tool_calls")]);
            return response([chunk({content:"done"}),chunk({},"stop")]);
        };
        const r=new AgentRuntime({model:"mock",maxRounds:1},tools,()=>({value:++executions}),transport);
        expect(await r.run("original task")).toMatchObject({status:"limit",rounds:1,toolCalls:1});
        r.updateConfig({model:"mock",maxRounds:3,reasoningEffort:"high"});
        expect(await r.resume()).toMatchObject({status:"complete",rounds:1,toolCalls:0});
        expect(requests[1].reasoning_effort).toBe("high");
        expect(requests[1].messages.map((m:any)=>m.role)).toEqual(["system","user","assistant","tool"]);
        expect(requests[1].messages[1].content).toBe("original task");
        expect(requests[1].messages[3].tool_call_id).toBe("original");
        expect(executions).toBe(1);
        expect(r.progress()).toEqual({canResume:false,totalRounds:2,totalCalls:1,pendingCalls:0});
    });
    it("retains a whole pending batch at the tool limit, then executes it once",async()=>{
        let requests=0;const executed:string[]=[];
        const transport:typeof fetch=async (_url,init)=>{
            if(++requests===1)return response([chunk({tool_calls:[{index:0,id:"a",function:{name:"probe",arguments:'{"id":"a"}'}},{index:1,id:"b",function:{name:"probe",arguments:'{"id":"b"}'}}]}),chunk({},"tool_calls")]);
            const body=JSON.parse(String(init!.body));
            expect(body.messages.slice(-2).map((m:any)=>m.tool_call_id)).toEqual(["a","b"]);
            return response([chunk({content:"done"}),chunk({},"stop")]);
        };
        const r=new AgentRuntime({model:"mock",maxToolCalls:1},tools,(_n,args)=>executed.push(String(args.id)),transport);
        expect(await r.run("batch")).toMatchObject({status:"limit",toolCalls:0});
        r.updateConfig({model:"mock",maxToolCalls:2});
        expect(await r.resume()).toMatchObject({status:"complete",toolCalls:2});
        expect(executed).toEqual(["a","b"]);
    });
    it("retains completed tool feedback after cancellation and resumes only unexecuted calls",async()=>{
        let requests=0;const executed:string[]=[];
        const transport:typeof fetch=async (_url,init)=>{
            if(++requests===1)return response([chunk({tool_calls:[{index:0,id:"a",function:{name:"probe",arguments:'{"id":"a"}'}},{index:1,id:"b",function:{name:"probe",arguments:'{"id":"b"}'}}]}),chunk({},"tool_calls")]);
            const body=JSON.parse(String(init!.body));
            expect(body.messages.slice(-2).map((m:any)=>m.tool_call_id)).toEqual(["a","b"]);
            expect(JSON.parse(body.messages.at(-2).content)).toEqual({ok:true,data:"a"});
            return response([chunk({content:"done"}),chunk({},"stop")]);
        };
        const r=new AgentRuntime({model:"mock"},tools,(_n,args)=>{
            const id=String(args.id);executed.push(id);if(id==="a")r.cancel();return id;
        },transport);
        expect(await r.run("batch")).toMatchObject({status:"cancelled",toolCalls:1});
        expect(r.progress()).toMatchObject({canResume:true,pendingCalls:1});
        expect(await r.resume()).toMatchObject({status:"complete",toolCalls:1});
        expect(executed).toEqual(["a","b"]);
    });
    it("preserves history after failure and explicitly closes superseded pending calls",async()=>{
        let requests=0;const seen:any[]=[];
        const transport:typeof fetch=async (_url,init)=>{
            const body=JSON.parse(String(init!.body));seen.push(body);
            if(++requests===1)return response([chunk({tool_calls:[{index:0,id:"a",function:{name:"probe",arguments:"{}"}},{index:1,id:"b",function:{name:"probe",arguments:"{}"}}]}),chunk({},"tool_calls")]);
            if(requests===2)return new Response("temporary failure",{status:502});
            return response([chunk({content:"done"}),chunk({},"stop")]);
        };
        let count=0;
        const r=new AgentRuntime({model:"mock",maxToolCalls:1},tools,()=>++count,transport);
        expect(await r.run("first")).toMatchObject({status:"limit"});
        expect(await r.run("new instruction")).toMatchObject({status:"error"});
        expect(seen[1].messages.slice(-3).map((m:any)=>m.role)).toEqual(["tool","tool","user"]);
        expect(JSON.parse(seen[1].messages.at(-2).content).ok).toBe(false);
        expect(await r.resume()).toMatchObject({status:"complete"});
        expect(seen[2].messages).toEqual(seen[1].messages);
        expect(count).toBe(0);
        r.clear();expect(r.progress()).toEqual({canResume:false,totalRounds:0,totalCalls:0,pendingCalls:0});
    });
    it("reports login expiration instead of a JSON parse failure",async()=>{
        const runtime=new AgentRuntime({model:"mock"},tools,()=>null,async()=>new Response("invalid token"));
        const result=await runtime.run("test");
        expect(result.text).toContain("飞牛登录令牌已失效");
        expect(runtime.progress().canResume).toBe(true);
    });
    it("restores a pending session without replaying obsolete tool IDs",async()=>{
        let n=0;
        const r=new AgentRuntime({model:"mock",maxToolCalls:1},tools,()=>++n,async()=>response([chunk({tool_calls:[{index:0,id:"a",function:{name:"probe",arguments:"{}"}},{index:1,id:"b",function:{name:"probe",arguments:"{}"}}]}),chunk({},"tool_calls")]));
        await r.run("task");
        const s=validateSnapshot(r.snapshot());
        const restored=new AgentRuntime({model:"mock"},tools,()=>++n,async(_url,init)=>{
            const body=JSON.parse(String(init!.body));
            expect(body.messages.slice(-3).map((m:any)=>m.role)).toEqual(["tool","tool","user"]);
            expect(body.messages.at(-1).content).toContain("Old component IDs");
            return response([chunk({content:"done"}),chunk({},"stop")]);
        });
        restored.restore(s);
        expect(await restored.resume()).toMatchObject({status:"complete"});
        expect(n).toBe(0);
    });
    it("compacts only identical old read results and retains original history",()=>{
        const value="x".repeat(600);
        const h:Message[]=[{role:"assistant",content:null,tool_calls:[{id:"a",type:"function",function:{name:"get_circuit",arguments:"{}"}}]},{role:"tool",tool_call_id:"a",content:value},{role:"assistant",content:null,tool_calls:[{id:"b",type:"function",function:{name:"get_circuit",arguments:"{}"}}]},{role:"tool",tool_call_id:"b",content:value}];
        expect(JSON.parse(compactMessages(h,2)[1].content!).duplicate_of).toBe("b");
        expect(h[1].content).toBe(value);
        expect(compactMessages(h,2)[3].content).toBe(value);
    });
    it("archives old bulky XML and snapshots without changing original history or measurement feedback",()=>{
        const xml="<cir>"+'<r x="0 0 64 0" r="10"/>'.repeat(400)+"</cir>";
        const call=(id:string,name:string,args:object):Message=>({role:"assistant",content:null,reasoning_content:"keep reasoning",tool_calls:[{id,type:"function",function:{name,arguments:JSON.stringify(args)}}]});
        const result=(id:string,data:unknown,ok=true):Message=>({role:"tool",tool_call_id:id,content:JSON.stringify({ok,data})});
        const h:Message[]=[{role:"user",content:"design"},call("a","load_circuit",{text:xml}),result("a",{count:400}),call("b","get_circuit",{}),result("b",xml),call("m","simulate_transient",{}),result("m",{measurements:[{mean:5}],extra:"x".repeat(5000)}),call("e","get_circuit",{}),result("e","error"+"x".repeat(5000),false),call("c","load_circuit",{text:xml+" "}),result("c",{count:400}),call("d","get_circuit",{}),result("d",xml+" ")];
        const original=JSON.stringify(h),compact=compactCircuitHistory(h,2);
        expect(JSON.stringify(h)).toBe(original);
        expect(compact.map(m=>m.role)).toEqual(h.map(m=>m.role));
        expect(compact[1].reasoning_content).toBe("keep reasoning");
        expect(compact[1].tool_calls![0].id).toBe("a");
        expect(JSON.parse(compact[1].tool_calls![0].function.arguments).text).toContain("read_history index 1");
        expect(JSON.parse(compact[4].content!).archive_index).toBe(4);
        expect(compact[6]).toEqual(h[6]);expect(compact[8]).toEqual(h[8]);expect(compact[9]).toEqual(h[9]);expect(compact[12]).toEqual(h[12]);
        const part=readArchivedMessage(h,{index:4,limit:300});
        expect(part.text).toBe(JSON.stringify(h[4]).slice(0,300));expect(part.nextOffset).toBe(300);
        expect(readArchivedMessage(h,{index:4,offset:300,limit:24000}).text).toBe(JSON.stringify(h[4]).slice(300));
        expect(()=>readArchivedMessage(h,{index:0})).toThrow();
    });
    it("accepts reported usage and updates execution budget while active",async()=>{
        let n=0;const events:AgentEvent[]=[];
        const r=new AgentRuntime({model:"mock",maxRounds:1,requestUsage:true},tools,()=>null,async(_url,init)=>{
            expect(JSON.parse(String(init!.body)).stream_options.include_usage).toBe(true);
            if(++n===1)return response([chunk({tool_calls:[{id:"a",function:{name:"probe",arguments:"{}"}}]}),chunk({},"tool_calls"),{choices:[],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14}}]);
            return response([chunk({content:"done"}),chunk({},"stop")]);
        });
        expect(await r.run("task",e=>{events.push(e);if(e.type==="round")r.updateBudget(2,3);})).toMatchObject({status:"complete",rounds:2});
        expect(events.find(e=>e.type==="round_end")).toMatchObject({usage:{input:10,output:4,total:14}});
    });
});
