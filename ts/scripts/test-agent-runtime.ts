import { chromium } from "playwright";
import { startServer } from "./testBrowser";
import { strict as assert } from "node:assert";

const server=await startServer(true);
let browser;
try {
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage();
    let round=0;
    let ids:string[]=[];
    let routeError:unknown;
    await page.route("**/api/agent/chat",async route=>{
        try {
            const req=route.request().postDataJSON();
            assert.equal(req.model,"mock-circuit");
            assert.equal(req.stream,true);
            const last=req.messages.at(-1);
            const call=(name:string,args:unknown,index=0)=>({index,id:"call_"+round+"_"+index,type:"function",function:{name,arguments:JSON.stringify(args)}});
            const prev=()=>{const r=JSON.parse(last.content);assert.equal(r.ok,true,last.content);return r.data;};
            let delta:any, finish="tool_calls";
            switch(++round) {
                case 1: delta={tool_calls:[call("add_components", {components:[
                    {type:"DCVoltageElm",x:64,y:128,x2:64,y2:64,parameters:{maxVoltage:5}},
                    {type:"ResistorElm",x:256,y:64,x2:320,y2:64,parameters:{resistance:1000}},
                    {type:"ResistorElm",x:256,y:192,x2:320,y2:192,parameters:{resistance:1000}},
                    {type:"GroundElm",x:64,y:256,x2:64,y2:288}
                ]})]}; break;
                case 2: {
                    ids=prev(); const [v,r1,r2,g]=ids;
                    delta={tool_calls:[
                        call("connect",{pins:[{id:v,pin:1},{id:r1,pin:0}],name:"VIN"},0),
                        call("connect",{pins:[{id:r1,pin:1},{id:r2,pin:0}],name:"VOUT"},1),
                        call("connect",{pins:[{id:r2,pin:1},{id:v,pin:0},{id:g,pin:0}],name:"GND_TEST"},2)
                    ]}; break;
                }
                case 3:
                    for(const m of req.messages.slice(-3))assert.equal(JSON.parse(m.content).ok,true);
                    delta={tool_calls:[call("simulate_transient",{duration:.001,timeoutMs:15000,signals:["V(VOUT)"],measurements:[{signal:"V(VOUT)",metrics:["mean","rms"]}]})]};break;
                case 4:
                    assert.equal(prev().reason,"complete");assert.ok(Math.abs(prev().measurements[0].values.mean-2.5)<.02);
                    delta={tool_calls:[call("list_components",{ids:[ids[2]],fields:["ports"]})]};break;
                case 5:
                    assert.ok(Math.abs(prev()[0].ports[0].voltage-2.5)<0.02);
                    delta={tool_calls:[call("update_component",{id:ids[2],parameters:{resistance:3000}})]};break;
                case 6: prev();delta={tool_calls:[call("simulate",{duration:0.001,timeoutMs:15000})]};break;
                case 7: assert.equal(prev().reason,"complete");delta={tool_calls:[call("list_components",{ids:[ids[2]]})]};break;
                case 8: assert.ok(Math.abs(prev()[0].ports[0].voltage-3.75)<0.02);delta={content:"Verified 2.5 V and 3.75 V"};finish="stop";break;
                default: throw Error("Unexpected model request");
            }
            const body=[{choices:[{delta,finish_reason:null}]},{choices:[{delta:{},finish_reason:finish}]}].map(d=>"data: "+JSON.stringify(d)+"\n\n").join("")+"data: [DONE]\n\n";
            await route.fulfill({status:200,contentType:"text/event-stream",body});
        } catch(e) {routeError=e;await route.fulfill({status:500,body:String(e)});}
    });
    await page.goto(new URL("circuitjs.html",server.base).href);
    await page.waitForFunction(()=>Boolean((window as any).CircuitJS1?.agent?.configure),null,{timeout:20000});
    const result=await page.evaluate(String.raw`(async()=>{
        const a=window.CircuitJS1.agent;
        await a.loadCircuit("$ 1 0.000005 10.20027730826997 50 5 50\n");
        const runtime=a.configure({model:"mock-circuit"});
        return await runtime.run("Build a divider, measure and adjust to 3.75 V");
    })()`);
    if(routeError)throw routeError;
    assert.deepEqual(result,{status:"complete",text:"Verified 2.5 V and 3.75 V",rounds:8,toolCalls:9});
    console.log("Agent runtime browser PASS",result);
} finally {await browser?.close();await server.close();}
