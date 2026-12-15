import path from "node:path";
import {fileURLToPath} from "node:url";
import {chmodSync,lstatSync,unlinkSync} from "node:fs";
import {createAgentServer} from "./agent-server.mjs";
const root=process.env.TRIM_APPDEST||fileURLToPath(new URL("../",import.meta.url));
const socket=path.join(root,"app.sock");
const app=createAgentServer({
    root:path.join(root,"www"),
    gatewayPrefix:"/app/CircuitJSAgent",
    baseURL:process.env.wizard_llm_api_url??process.env.CPA_BASE_URL??"",
    apiKey:process.env.wizard_llm_api_key??process.env.CPA_API_KEY??"",
    model:process.env.wizard_llm_model??process.env.CPA_MODEL??"",
    timeoutMs:process.env.wizard_llm_timeout_ms||process.env.CPA_TIMEOUT_MS||1800000
});
try{
    if(lstatSync(socket).isSocket())throw Error("Socket already exists; use cmd/main start");
    throw Error("Refusing to overwrite non-socket");
}catch(e){if(e.code!=="ENOENT")throw e;}
app.on("error",e=>{console.error("Gateway startup failed:",e.code??e.message);process.exit(1);});
app.listen(socket,()=>{
    // Match the existing fnOS package's socket access; gateway provides user identity.
    chmodSync(socket,0o666);
    console.log("CircuitJSAgent gateway ready");
});
let stopping=false;
function shutdown(){
    if(stopping)return;stopping=true;
    app.close(()=>{try{unlinkSync(socket);}catch{}process.exit(0);});
    app.closeAllConnections();
    setTimeout(()=>process.exit(1),5000).unref();
}
process.on("SIGTERM",shutdown);process.on("SIGINT",shutdown);
