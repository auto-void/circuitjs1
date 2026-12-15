import {chromium} from "playwright";
import {createServer} from "node:http";
import {once} from "node:events";
import {readFile} from "node:fs/promises";
import {strict as assert} from "node:assert";
import {createAgentServer} from "../server/agent-server.mjs";
let calls=0, failure, abortObserved=false, slowStarted=false;
const upstream=createServer(async(req,res)=>{
    try{
        assert.equal(req.url,"/v1/chat/completions");
        assert.equal(req.headers.authorization,"Bearer mock-secret");
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const body=JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(body.model,"mock-cpa");assert.equal(body.stream,true);
        assert.equal(body.reasoning_effort,"high");
        const user=body.messages.filter(m=>m.role==="user").at(-1).content;
        if(user==="cancel test"){
            slowStarted=true;
            res.on("close",()=>{abortObserved=true;});
            return;
        }
        const last=body.messages.at(-1);
        if(++calls===1){
            assert.equal(last.role,"user");
            res.writeHead(200,{"Content-Type":"text/event-stream"});
            const pieces=[
                {choices:[{delta:{tool_calls:[{index:0,id:"call_status",type:"function",function:{name:"sta",arguments:"{"}}]},finish_reason:null}]},
                {choices:[{delta:{tool_calls:[{index:0,function:{name:"tus",arguments:"}"}}]},finish_reason:null}]},
                {choices:[{delta:{},finish_reason:"tool_calls"}]}
            ];
            for(const p of pieces)res.write("data: "+JSON.stringify(p)+"\n\n");
            res.end("data: [DONE]\n\n");
        }else{
            assert.equal(last.role,"tool");assert.equal(last.tool_call_id,"call_status");
            assert.equal(body.messages.filter(m=>m.role==="user").length,1);
            assert.equal(body.messages.find(m=>m.role==="user").content,"Inspect current circuit");
            assert.equal(JSON.parse(last.content).ok,true);
            res.writeHead(200,{"Content-Type":"application/json"});
            res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Proxy and tool verified\n\n## Measurement\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n**Result** \\(V=IR\\)\n\n<script>window.agentInjected=true</script>"},finish_reason:"stop"}]}));
        }
    }catch(e){failure=e;res.writeHead(500);res.end("mock assertion failed");}
});
upstream.listen(0,"127.0.0.1");await once(upstream,"listening");
const app=createAgentServer({baseURL:"http://127.0.0.1:"+upstream.address().port+"/v1",apiKey:"mock-secret",model:"mock-cpa",timeoutMs:15000});
app.listen(0,"127.0.0.1");await once(app,"listening");
const base="http://127.0.0.1:"+app.address().port;
let browser;
try{
    const config=await (await fetch(base+"/api/agent/config")).text();
    assert.equal(JSON.parse(config).model,"mock-cpa");assert.ok(!config.includes("mock-secret"));
    assert.equal((await fetch(base+"/api/agent/chat",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://other.example"},body:"{}"})).status,403);
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    await page.goto(base+"/circuitjs.html");
    await page.locator("#circuit-agent-toggle").click();
    await page.locator("#agent-send").waitFor({state:"visible"});
    await page.waitForFunction(()=>!document.querySelector("#agent-send").disabled);
    await page.locator(".agent-settings summary").click();
    await page.locator("#agent-effort").selectOption("high");
    await page.locator("#agent-rounds").fill("1");
    await page.locator("#agent-prompt").fill("Inspect current circuit");
    await page.locator("#agent-send").click();
    await page.waitForFunction(()=>document.querySelector("#agent-status").textContent.includes("已暂停"));
    assert.equal(calls,1);
    await page.locator("#agent-rounds").fill("5");
    await page.locator("#agent-resume").click();
    await page.getByText("Proxy and tool verified",{exact:true}).waitFor({timeout:20000});
    await page.locator(".agent-markdown table").waitFor();
    await page.locator(".agent-markdown .katex").waitFor();
    assert.equal(await page.evaluate(()=>Boolean(window.agentInjected)),false);
    assert.equal(await page.locator(".agent-markdown script").count(),0);
    assert.ok(await page.locator(".agent-message-head button").count()>0);
    assert.ok(await page.evaluate(()=>document.querySelector(".layoutPanel").getBoundingClientRect().width<innerWidth-200));
    await page.waitForFunction(()=>document.querySelector("#agent-status").textContent.includes("已完成"));
    assert.equal(calls,2);
    assert.match(await page.locator("#agent-status").textContent(),/2 轮 · 1 次工具/);
    // Ctrl+C on selected non-editable response text, including BODY focus,
    // must use the real browser clipboard rather than the editor clipboard.
    await page.evaluate(()=>{
        if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
        const p=document.querySelector(".agent-markdown p");
        const range=document.createRange();range.selectNodeContents(p);
        const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    assert.equal(await page.evaluate(()=>window.getSelection().toString()),"Proxy and tool verified");
    await page.keyboard.press("Control+c");
    await page.locator("#agent-prompt").focus();
    await page.locator("#agent-prompt").fill("");
    await page.keyboard.press("Control+v");
    assert.equal(await page.locator("#agent-prompt").inputValue(),"Proxy and tool verified","native Ctrl+C copies selected Agent response");
    await page.locator("#agent-prompt").fill("");
    await page.evaluate(()=>window.getSelection().removeAllRanges());
    // Verify the editor's Ctrl+C remains intact outside the Agent panel.
    const canvasCopy=await page.evaluate(()=>{
        const e=new KeyboardEvent("keydown",{key:"c",keyCode:67,ctrlKey:true,bubbles:true,cancelable:true});
        document.body.dispatchEvent(e);return e.defaultPrevented;
    });
    assert.equal(canvasCopy,true,"editor copy shortcut still handled without Agent selection");
    const downloadPromise=page.waitForEvent("download");
    await page.getByRole("button",{name:"保存会话",exact:true}).click();
    const downloaded=await downloadPromise;
    const exported=JSON.parse(await readFile(await downloaded.path(),"utf8"));
    assert.equal(exported.statistics.completedModelRounds,2);
    assert.equal(exported.statistics.reportedUsageRounds,0);
    assert.equal(exported.statistics.usage,null);
    assert.ok(exported.statistics.elapsedMs>0&&exported.statistics.modelMs>0&&exported.statistics.toolMs>=0);
    await page.screenshot({path:"../ci-results/agent-panel.png"});
    await page.locator("#agent-prompt").fill("cancel test");
    await page.locator("#agent-send").click();
    for(let i=0;i<100&&!slowStarted;i++)await new Promise(r=>setTimeout(r,50));
    assert.ok(slowStarted,"upstream request started");
    await page.locator("#agent-cancel").click();
    await page.waitForFunction(()=>document.querySelector("#agent-status").textContent.includes("已停止"));
    for(let i=0;i<100&&!abortObserved;i++)await new Promise(r=>setTimeout(r,50));
    assert.ok(abortObserved,"cancellation reached upstream");
    assert.ok(await page.evaluate(()=>sessionStorage.getItem("CircuitJSAgent.session.v1")?.length>0));
    if(failure)throw failure;
    console.log("Agent app proxy + UI PASS: SSE, tool roundtrip, preserved context after changing limits, JSON fallback, server-only key, cancellation");
}finally{
    await browser?.close();
    app.closeAllConnections();upstream.closeAllConnections();
    await Promise.all([new Promise(r=>app.close(r)),new Promise(r=>upstream.close(r))]);
}
