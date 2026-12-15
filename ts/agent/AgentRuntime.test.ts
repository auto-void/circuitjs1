import { describe, it, expect } from "vitest";
import { AgentRuntime, type AgentEvent, type ToolDefinition } from "./AgentRuntime";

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
        expect(await runtime.run("test")).toMatchObject({status:"error",toolCalls:0});
        expect(count).toBe(0);
    });
});
