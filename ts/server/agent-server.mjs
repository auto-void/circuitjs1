import http from "node:http";
import {randomBytes,timingSafeEqual} from "node:crypto";
import {createReadStream} from "node:fs";
import {stat,realpath} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {once} from "node:events";

const DEFAULT_ROOT=fileURLToPath(new URL("../dist/",import.meta.url));
const MAX_REQUEST=8*1024*1024;
const MAX_JSON=4*1024*1024;
const mime={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".json":"application/json",".txt":"text/plain; charset=utf-8",".svg":"image/svg+xml",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".gif":"image/gif",".ico":"image/x-icon",".woff":"font/woff",".woff2":"font/woff2",".ttf":"font/ttf",".wasm":"application/wasm"};
function json(res,status,data){
    if(res.destroyed)return;
    res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
    res.end(JSON.stringify(data));
}
function validOrigin(req,gateway=false){
    if(req.headers["sec-fetch-site"]==="cross-site")return false;
    if(!req.headers.origin)return true;
    try {
        const u=new URL(req.headers.origin);
        // fnOS may rewrite Host and strip Fetch Metadata, especially over HTTP.
        // In gateway mode the authenticated bootstrap token below is mandatory.
        return ["http:","https:"].includes(u.protocol)&&u.origin===req.headers.origin&&(gateway||u.host===req.headers.host);
    }catch{return false;}
}
function validToken(value,expected){
    if(typeof value!=="string"||! /^[a-f0-9]{64}$/.test(value))return false;
    return timingSafeEqual(Buffer.from(value,"hex"),Buffer.from(expected,"hex"));
}
async function body(req,limit){
    let total=0;const chunks=[];
    for await(const chunk of req){
        total+=chunk.length;
        if(total>limit)throw Object.assign(Error("Request too large"),{status:413});
        chunks.push(chunk);
    }
    try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}
    catch{throw Object.assign(Error("Invalid JSON"),{status:400});}
}
function upstreamURL(base){
    if(!base)return null;
    const u=new URL(base);
    if(!["http:","https:"].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error("CPA_BASE_URL must be an HTTP(S) API base URL without credentials, query or fragment");
    u.pathname=u.pathname.replace(/\/+$/,"");
    if(!u.pathname.endsWith("/chat/completions"))u.pathname+="/chat/completions";
    return u.href;
}
function requestPayload(input,defaultModel){
    if(!input||typeof input!=="object"||Array.isArray(input)||!Array.isArray(input.messages)||!input.messages.length||input.messages.length>3000)throw Object.assign(Error("Invalid messages"),{status:400});
    const model=input.model||defaultModel;
    if(typeof model!=="string"||!model.trim()||model.length>200)throw Object.assign(Error("Model required"),{status:400});
    if(input.tools!==undefined&&(!Array.isArray(input.tools)||input.tools.length>100))throw Object.assign(Error("Invalid tools"),{status:400});
    const payload={model,messages:input.messages,stream:true};
    for(const k of ["tools","tool_choice","parallel_tool_calls","reasoning_effort","stream_options"])if(input[k]!==undefined)payload[k]=input[k];
    return payload;
}
async function writeChunk(res,chunk,signal){
    if(signal.aborted||res.destroyed)throw Error("Client disconnected");
    if(!res.write(chunk))await once(res,"drain",{signal});
}
async function readSmall(response){
    if(!response.body)return "";
    const reader=response.body.getReader(),chunks=[];let total=0;
    try{
        for(;;){
            const {value,done}=await reader.read();
            if(done)break;
            total+=value.byteLength;
            if(total>MAX_JSON)throw Error("Upstream JSON exceeds limit");
            chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks).toString("utf8");
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createAgentServer(options={}){
    const root=path.resolve(options.root??DEFAULT_ROOT);
    const url=upstreamURL(options.baseURL??process.env.CPA_BASE_URL);
    const key=options.apiKey??process.env.CPA_API_KEY??"";
    const model=options.model??process.env.CPA_MODEL??"";
    const timeout=Number(options.timeoutMs??process.env.CPA_TIMEOUT_MS??1800000);
    if(!Number.isFinite(timeout)||timeout<100||timeout>7200000)throw Error("Invalid CPA_TIMEOUT_MS");
    const prefix=options.gatewayPrefix??"";
    const gateway=!!prefix;
    // The same-origin authenticated config endpoint issues a process-local CSRF token.
    // Never forward it to the model provider or persist it in browser storage.
    const csrfToken=gateway?randomBytes(32).toString("hex"):null;
    let active=0;
    async function chat(req,res){
        if(!validOrigin(req,gateway))return json(res,403,{error:{message:"Cross-origin request rejected"}});
        if(!url)return json(res,503,{error:{message:"CPA_BASE_URL is not configured on the server"}});
        if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]??""))return json(res,415,{error:{message:"Expected application/json"}});
        if(Number(req.headers["content-length"]??0)>MAX_REQUEST)return json(res,413,{error:{message:"Request too large"}});
        if(active>=4)return json(res,429,{error:{message:"Too many active requests"}});
        active++;
        const controller=new AbortController(),signal=controller.signal;
        const close=()=>controller.abort(Error("Client disconnected"));
        res.on("close",close);
        let timer,heartbeat;
        try{
            const input=await body(req,MAX_REQUEST);
            if(gateway&&!validToken(input?.csrf_token,csrfToken))return json(res,403,{error:{message:"Invalid gateway session token; refresh the application page"}});
            const payload=requestPayload(input,model);
            if(signal.aborted)return;
            // Open SSE before waiting on CPA. Heartbeats are sent only before upstream
            // bytes are forwarded, so we never insert a comment inside a partial SSE line.
            res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-cache, no-transform","X-Accel-Buffering":"no","Connection":"keep-alive"});
            res.flushHeaders();res.write(": connected\n\n");
            heartbeat=setInterval(()=>{if(!res.destroyed&&!res.writableNeedDrain)res.write(": waiting for model\n\n");},15000);
            timer=setTimeout(()=>controller.abort(Error("Upstream request timed out")),timeout);
            const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","Accept":"text/event-stream, application/json",...(key?{Authorization:"Bearer "+key}:{})},body:JSON.stringify(payload),signal,redirect:"error"});
            if(!response.ok){await response.body?.cancel();throw Error("CPA HTTP "+response.status);}
            if((response.headers.get("content-type")??"").includes("text/event-stream")){
                if(!response.body)throw Error("Empty upstream response");
                clearInterval(heartbeat);
                const reader=response.body.getReader();
                try{
                    for(;;){const {value,done}=await reader.read();if(done)break;await writeChunk(res,value,signal);}
                }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
            }else{
                const raw=await readSmall(response);
                let parsed;try{parsed=JSON.parse(raw);}catch{throw Error("CPA returned a non-JSON response");}
                clearInterval(heartbeat);
                await writeChunk(res,"data: "+JSON.stringify(parsed)+"\n\ndata: [DONE]\n\n",signal);
            }
            if(!res.destroyed)res.end();
        }catch(e){
            if(res.destroyed||res.writableEnded)return;
            const message=e?.status?e.message:signal.aborted?"Upstream request cancelled or timed out":(e?.message?.startsWith("CPA HTTP ")||e?.message==="CPA returned a non-JSON response")?e.message:"CPA request failed";
            if(res.headersSent)res.end("\n\ndata: "+JSON.stringify({error:{message}})+"\n\n");
            else json(res,e?.status??502,{error:{message}});
        }finally{
            clearInterval(heartbeat);clearTimeout(timer);
            res.off("close",close);active--;
        }
    }
    const app=http.createServer(async(req,res)=>{
        try{
            const parsed=new URL(req.url,"http://localhost");
            let pathname=decodeURIComponent(parsed.pathname);
            if(gateway){
                if(pathname===prefix){res.writeHead(302,{Location:prefix+"/"+parsed.search});return res.end();}
                if(pathname.startsWith(prefix+"/"))pathname=pathname.slice(prefix.length);
                // fnOS forwards identity on its private Unix socket. Never enable this
                // mode on a TCP listener; do not accept cross-site model requests.
                if(pathname.startsWith("/api/")&&!req.headers["x-trim-uid"]&&!req.headers["x-trim-username"])
                    return json(res,401,{error:{message:"请先登录 fnOS"}});
            }
            if(pathname==="/api/agent/config"&&req.method==="GET"){
                if(gateway&&!validOrigin(req,true))return json(res,403,{error:{message:"Cross-origin request rejected"}});
                return json(res,200,{configured:!!url,model,timeoutMs:timeout,...(gateway?{csrfToken}:{})});
            }
            if(pathname==="/api/agent/chat"&&req.method==="POST")return await chat(req,res);
            if(pathname.startsWith("/api/"))return json(res,404,{error:{message:"Unknown API route"}});
            if(!["GET","HEAD"].includes(req.method))return json(res,405,{error:{message:"Method not allowed"}});
            const target=path.resolve(root,"."+(pathname==="/"?"/circuitjs.html":pathname));
            if(!target.startsWith(root+path.sep))return json(res,404,{error:{message:"Not found"}});
            const [actual,actualRoot]=await Promise.all([realpath(target),realpath(root)]);
            if(!actual.startsWith(actualRoot+path.sep))return json(res,404,{error:{message:"Not found"}});
            const info=await stat(actual);
            if(!info.isFile())return json(res,404,{error:{message:"Not found"}});
            res.writeHead(200,{"Content-Type":mime[path.extname(actual).toLowerCase()]??"application/octet-stream","Content-Length":info.size,"Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"});
            if(req.method==="HEAD")return res.end();
            const stream=createReadStream(actual);stream.on("error",()=>res.destroy());res.on("close",()=>stream.destroy());stream.pipe(res);
        }catch(e){if(!res.headersSent)json(res,e?.code==="ENOENT"||e?.code==="ENOTDIR"?404:400,{error:{message:"Request unavailable"}});else res.destroy();}
    });
    // Long SSE responses are bounded by the explicit CPA timeout rather than socket inactivity.
    app.timeout=0;
    return app;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
    const port=Number(process.env.PORT??8080),host=process.env.HOST??"127.0.0.1";
    createAgentServer().listen(port,host,()=>console.log("CircuitJS Agent listening on "+host+":"+port));
}
