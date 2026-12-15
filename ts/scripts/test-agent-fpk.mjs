import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import http from "node:http";
import {once} from "node:events";
import {createHash} from "node:crypto";
import {chromium} from "playwright";

const dir=mkdtempSync(path.join(tmpdir(),"cja-"));
const pkg=path.join(dir,"pkg"),app=path.join(dir,"app"),data=path.join(dir,"data");
for(const p of [pkg,app,data])mkdirSync(p);
const packageFile=path.resolve(process.argv[2]);
const prefix="/app/CircuitJSAgent";
const socket=path.join(app,"app.sock");
let seen=0,upstreamError;
const upstream=http.createServer(async(req,res)=>{
    try{
        assert.equal(req.url,"/v1/chat/completions");
        assert.equal(req.headers.authorization,"Bearer test-secret");
        let text="";for await(const chunk of req)text+=chunk;
        const payload=JSON.parse(text);
        assert.equal(payload.model,"mock-fpk");
        assert.ok(!Object.hasOwn(payload,"csrf_token"),"gateway token must not reach CPA");
        seen++;
        res.writeHead(200,{"Content-Type":"application/json"});
        res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"FPK gateway verified"},finish_reason:"stop"}]}));
    }catch(e){upstreamError=e;res.writeHead(500);res.end();}
});
upstream.listen(0,"127.0.0.1");await once(upstream,"listening");
const env={...process.env,TRIM_APPDEST:app,TRIM_PKGVAR:data,wizard_llm_api_url:"http://127.0.0.1:"+upstream.address().port+"/v1",wizard_llm_api_key:"test-secret",wizard_llm_model:"mock-fpk"};
const command=(name,arg)=>execFileSync(path.join(pkg,"cmd",name),arg?[arg]:[],{env,stdio:"pipe",timeout:20000});
function socketRequest(url,headers={},body=null,method="GET"){
    return new Promise((resolve,reject)=>{
        const q=http.request({socketPath:socket,path:url,headers,method},r=>{
            let body="";r.on("data",b=>body+=b);r.on("end",()=>resolve({status:r.statusCode,headers:r.headers,body}));
        });q.on("error",reject);q.end(body);
    });
}
// Simulate fnOS rewriting Host and stripping Fetch Metadata on HTTP, while preserving Origin and identity.
const proxy=http.createServer((req,res)=>{
    const headers={...req.headers,host:"fnos-gateway.internal","x-trim-uid":"1000","x-trim-username":"test"};
    delete headers["sec-fetch-site"];
    const q=http.request({socketPath:socket,path:req.url,method:req.method,headers},r=>{
        res.writeHead(r.statusCode,r.headers);r.pipe(res);
    });
    q.on("error",()=>{if(!res.headersSent)res.writeHead(502);res.end();});
    res.on("close",()=>q.destroy());req.pipe(q);
});
let browser,started=false;
try{
    assert.deepEqual([...readFileSync(packageFile).subarray(0,3)],[0x1f,0x8b,0x08],"FPK outer archive must be gzip");
    execFileSync("gzip",["-t",packageFile]);
    execFileSync("tar",["-xzf",packageFile,"-C",pkg]);
    const manifest=readFileSync(path.join(pkg,"manifest"),"utf8");
    assert.match(manifest,/appname\s*=\s*CircuitJSAgent/);
    const filenameVersion=/^CircuitJSAgent_(\d+\.\d+\.\d+)_x86\.fpk$/.exec(path.basename(packageFile));
    assert.ok(filenameVersion,"FPK filename must carry semver");
    assert.equal(/^version\s*=\s*(\S+)\s*$/m.exec(manifest)?.[1],filenameVersion[1],"FPK manifest version must match filename");
    assert.match(manifest,/install_dep_apps\s*=\s*nodejs_v22/);
    const inner=readFileSync(path.join(pkg,"app.tgz"));
    assert.deepEqual([...inner.subarray(0,3)],[0x1f,0x8b,0x08],"app.tgz must be gzip");
    execFileSync("gzip",["-t",path.join(pkg,"app.tgz")]);
    const hash=createHash("md5").update(inner).digest("hex");
    assert.match(manifest,new RegExp("checksum\\s*=\\s*"+hash));
    execFileSync("tar",["-xzf",path.join(pkg,"app.tgz"),"-C",app]);
    for(const p of ["www/circuitjs.html","server/fnos-gateway.mjs","COPYING.txt"])assert.ok(existsSync(path.join(app,p)),p);
    command("install_callback");
    command("main","start");started=true;command("main","status");command("main","start");
    assert.equal((await socketRequest(prefix)).status,302);
    assert.equal((await socketRequest(prefix+"/api/agent/config")).status,401);
    const cfg=await socketRequest(prefix+"/api/agent/config",{"x-trim-uid":"1000"});
    assert.equal(cfg.status,200);assert.equal(JSON.parse(cfg.body).model,"mock-fpk");assert.ok(!cfg.body.includes("test-secret"));
    const token=JSON.parse(cfg.body).csrfToken;
    assert.match(token,/^[a-f0-9]{64}$/);
    const chat=prefix+"/api/agent/chat";
    const headers={"x-trim-uid":"1000","Content-Type":"application/json",Origin:"http://nas.example:5666",Host:"fnos-gateway.internal"};
    const prompt={model:"mock-fpk",messages:[{role:"user",content:"test"}]};
    assert.equal((await socketRequest(chat,headers,JSON.stringify(prompt),"POST")).status,403,"missing CSRF token");
    assert.equal((await socketRequest(chat,headers,JSON.stringify({...prompt,csrf_token:"0".repeat(64)}),"POST")).status,403,"invalid CSRF token");
    assert.equal((await socketRequest(chat,{...headers,"Sec-Fetch-Site":"cross-site"},JSON.stringify({...prompt,csrf_token:token}),"POST")).status,403,"explicit cross-site request");
    assert.equal((await socketRequest(chat,{"Content-Type":"application/json"},JSON.stringify({...prompt,csrf_token:token}),"POST")).status,401,"missing identity");
    assert.equal((await socketRequest(prefix+"/api/agent/config",{"x-trim-uid":"1000","Sec-Fetch-Site":"cross-site"})).status,403);
    const preflight=await socketRequest(chat,{...headers,"Access-Control-Request-Method":"POST"},null,"OPTIONS");
    assert.equal(preflight.status,404);
    assert.equal(preflight.headers["access-control-allow-origin"],undefined);
    assert.equal(seen,0);
    assert.equal((await socketRequest(prefix+"/server/fnos-gateway.mjs")).status,404);
    proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1280,height:800}});
    await page.goto("http://127.0.0.1:"+proxy.address().port+prefix+"/circuitjs.html");
    await page.locator("#circuit-agent-toggle").click();
    await page.waitForFunction(()=>!document.querySelector("#agent-send").disabled);
    await page.locator("#agent-prompt").fill("Test packaged gateway");
    await page.locator("#agent-send").click();
    await page.getByText("FPK gateway verified",{exact:true}).waitFor({timeout:20000});
    assert.equal(seen,1);
    await browser.close();browser=undefined;
    command("config_callback");command("main","status");
    assert.equal((await socketRequest(prefix+"/api/agent/config",{"x-trim-uid":"1000"})).status,200);
    command("main","stop");started=false;
    assert.ok(!existsSync(socket));
    try{command("main","status");assert.fail("Stopped status unexpectedly succeeded");}catch(e){assert.equal(e.status,3);}
    if(upstreamError)throw upstreamError;
    console.log("FPK smoke PASS: double gzip, checksum, Unix socket, rewritten Host, stripped Fetch Metadata, CSRF token, gateway auth, CPA proxy, restart, stop");
}finally{
    await browser?.close();
    if(started){try{command("main","stop");}catch{}}
    proxy.closeAllConnections();upstream.closeAllConnections();
    await Promise.all([new Promise(r=>proxy.close(r)),new Promise(r=>upstream.close(r))]);
    rmSync(dir,{recursive:true,force:true});
}
