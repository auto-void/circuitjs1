import { ElementFactory } from "../ElementFactory";
import { DiodeModel } from "../DiodeModel";
import {listModels,referencesFor} from "./AgentModelKnowledge";
import {ensureIdentities,identityOf,setElementRef,validUid,validRef,refRule,restoreIdentity} from "./AgentIdentity";
import {SnapshotStore,indexDesign,diffDesign,type DesignDelta,type SnapshotSummary} from "./AgentSnapshots";
import {planPlacements,planNetLabels,validNetName,type BuildRequest,type BuildPort,type LabelPlacement} from "./AgentBuild";
import {CircuitNode} from "../CircuitNode";
import {analyzeStatic,type StaticElement,type StaticAnalysis} from "./AgentStaticAnalysis";
import { Scope } from "../Scope";
import {makeRunProfile,summarizeProfile,type RunMode} from "./AgentRunProfile";
import { CirSim } from "../CirSim";
import { WaveRun, validateMeasurements, type Measurement, type SignalMeta } from "./AgentWaveform";
import {specs,specFor,resolveComponentType,resolveStructuredType,structuredRules,parameterValue,pinNames,checkValue,describeExpressionLanguage,validateCircuit,batchParameterNames,isReviewedGate,type ParameterValue} from "./AgentComponentKnowledge";

// A deliberately small, data-only bridge. Never expose raw simulator objects to a model.
// IDs are valid only for the current live instance, not across imports/undo.
type ComponentSpec = {
    type: string;
    x: number; y: number; x2: number; y2: number;
    parameters?: Record<string, ParameterValue>;
};
type Pin = { id: string; pin: number };
type PortRecord = {
    pin:number; name?:string; x:number|null; y:number|null; z:number; width:number; voltage:number|null;
};
type ComponentRecord = {
    id:string; uid:string; ref:string; type:string; xmlType:string; parameters:Record<string,ParameterValue|null>;
    ports:PortRecord[]; label:string|null; current:number|null;
};
type TopologyTerminal={id:string;uid:string;ref:string;pin:number;label:string|null};
type TopologyNet={netId:string;nativeIndex:number;ground:boolean;terminals:TopologyTerminal[]};
type TopologyOmission={uid:string;ref:string;reason:string};
type TopologyResult=
    |{available:false;reason:string;nets:TopologyNet[];omitted:TopologyOmission[]}
    |{available:true;revision:string;source:string;netIdScope:string;fullyCovered:boolean;nets:TopologyNet[];omitted:TopologyOmission[];unconnectedSeedIndices:number[];limitations:string};
type PatchComponent=ComponentSpec&{ref?:string};
type PatchOperation=
    |{op:"set_parameters";id:string;parameters:Record<string,ParameterValue>}
    |{op:"set_ref";id:string;ref:string}
    |{op:"add";component:PatchComponent}
    |{op:"remove";id:string}
    |{op:"replace";id:string;component:PatchComponent}
    |{op:"move";id:string;dx:number;dy:number}
    |{op:"connect";pins:Pin[];name:string};
type PatchIdentity={id:string;uid:string;ref:string};
type PatchResult={applied:true;revision:string|null;updatedIds:string[];added:PatchIdentity[];removed:PatchIdentity[];topologyChanged:boolean;warnings:string[];statePolicy:string};
type DirectWrite={property:string;old:number;value:number};
type Position={x:number;y:number;x2:number;y2:number};
type LiveEdit={elm:any;id:string;oldRef:string;newRef:string;writes:DirectWrite[];move?:{dx:number;dy:number;before:Position;ports:{x:number;y:number;z:number;width:number}[]}};
type AnalyzeResult=StaticAnalysis&{revision:string;source:string;limitations:string};
type BuildResult={applied:true;revision:string|null;components:{id:string;uid:string;ref:string}[];labels:{id:string;uid:string;ref:string;name:string}[];warnings:string[];layout:string;statePolicy:string};
type SnapshotSaveResult={snapshot:SnapshotSummary;evicted:string[];xml?:string;scope:string};
type SnapshotDiffResult={baseSnapshotId:string;target:string;delta:DesignDelta;scope:string};
type SnapshotRestoreResult={restored:true;snapshotId:string;revision:string|null;matchesSavedDesign:boolean;delta:DesignDelta|null;warnings:string[];statePolicy:string};
type DisconnectResult={applied:true;removed:{id:string;uid:string;ref:string;name:string}[];revision:string|null;warnings:string[];statePolicy:string};
type ValidationMode="none"|"compatible"|"strict";
function requireCondition(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
function numberOrNull(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function coordinate(value: unknown): asserts value is number {
    requireCondition(typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 1000000, "Invalid coordinate");
}
function structuredType(type:string):string{return resolveStructuredType(type,CirSim.xmlDumpTypeMap);}
function validateParameters(type:string,params:Record<string,ParameterValue>,existing?:any):void{
    const spec=specFor(type);
    requireCondition(spec?.structured,"Unsupported structured component type: "+type+"; use describe_component");
    requireCondition(params&&typeof params==="object"&&!Array.isArray(params),"Invalid parameters");
    for(const [name,value] of Object.entries(params)){
        requireCondition(Object.hasOwn(spec.parameters,name),"Unsupported parameter: "+name+" for "+type);
        const field=spec.parameters[name];
        requireCondition(!existing||!field.createOnly,name+" is creation-only; changing it changes the pin layout");
        const error=checkValue(field.rule,value);
        requireCondition(!error,name+": "+error);
    }
    if(type==="OpAmpElm"){
        const low=params.minOut??existing?.minOut??-15,high=params.maxOut??existing?.maxOut??15;
        requireCondition(Number(high)>Number(low),"maxOut must exceed minOut");
    }
}
function applyParameters(elm:any,type:string,params:Record<string,ParameterValue>):void{
    const spec=specFor(type)!;
    // Configure pin count before parsing the expression on newly created behavioral sources.
    if(params.inputCount!==undefined){
        elm.inputCount=params.inputCount;
        if(isReviewedGate(type)){elm.allocNodes();elm.setupVolts();}
        else elm.setupPins();
    }
    for(const [name,value] of Object.entries(params)){
        const field=spec.parameters[name];
        if(name==="inputCount")continue;
        if(field.flag!==undefined){elm.flags=value?(elm.flags|field.flag):(elm.flags&~field.flag);continue;}
        if(name==="inductance")elm.setInductance(value);
        else if(name==="expression")elm.setExpr(value);
        else {elm[field.property??name]=value;if(name==="frequency"||name==="phaseShift"||name==="waveform")elm.freqTimeZero=0;}
    }
    // A voltage source can change its internal resistance / node allocation, and
    // controlled sources may change their reference nodes. Native restamp follows.
}
export class AgentCircuitAPI {
    private ids = new WeakMap<object, string>();
    private nextId = 1;
    private revisionEpoch=Array.from(crypto.getRandomValues(new Uint32Array(4)),x=>x.toString(16).padStart(8,"0")).join("");
    private revisionNumber=0;
    private observedDesign:{xml:string;ids:string[];revision:string}|null=null;
    private busy = false;
    private runs=new Map<string,WaveRun>();
    private nextRun=1;
    private readonly snapshots=new SnapshotStore();
    constructor(private readonly app: any) {}

    private id(elm: object): string {
        let id = this.ids.get(elm);
        if (id === undefined) {
            id = "e" + this.nextId++;
            this.ids.set(elm, id);
        }
        return id;
    }
    private find(id: string): any {
        const elm = this.app.elmList.find((e: any) => this.ids.get(e) === id);
        requireCondition(elm, "Unknown or stale component ID: " + id);
        return elm;
    }
    private findTarget(target:string):any{
        // The old eN namespace remains live-only. Persistent UIDs and refs are
        // explicit alternatives for revision-guarded edits, not implicit signal aliases.
        if(!validUid(target)&&!validRef(target))return this.find(target);
        const elm=this.app.elmList.find((e:any)=>{const i=identityOf(e);return i.uid===target||i.ref===target;});
        requireCondition(elm,"Unknown component uid/ref: "+target);
        return elm;
    }
    private editable(): void {
        requireCondition(!this.busy, "An agent operation is already running");
        requireCondition(this.app.ui.subcircuitStack.length === 0 && !this.app.isEditingContext(), "Return to the top-level circuit before editing");
    }
    private pin(ref: Pin): any {
        const elm = this.find(ref.id);
        requireCondition(Number.isInteger(ref.pin) && ref.pin >= 0 && ref.pin < elm.getPostCount(), "Invalid pin index");
        requireCondition(elm.getPostWidth(ref.pin) === 1, "Bus connections require a separate bus operation");
        const p = elm.getPost(ref.pin);
        requireCondition(p && (p.z ?? 0) === 0, "Unsupported pin");
        return p;
    }
    status() {
        return {
            time: numberOrNull(this.app.sim.t),
            timeStep: numberOrNull(this.app.sim.timeStep),
            running: this.app.simIsRunning(),
            analysisPending: this.app.analyzeFlag || this.app.dcAnalysisFlag,
            error: this.app.stopMessage ?? null,
            errorComponent: this.app.stopElm && this.app.elmList.includes(this.app.stopElm) ? this.id(this.app.stopElm) : null,
            componentCount: this.app.elmList.length,
        };
    }
    listComponents(): ComponentRecord[] {
        ensureIdentities(this.app.elmList);
        const s = this.status();
        const measured = !s.analysisPending && !s.error && !this.app.sim.needsStamp && (s.time ?? 0) > 0;
        return this.app.elmList.map((e: any) => {
            const type = e.getClassName();
            const parameters: Record<string,ParameterValue|null> = {};
            for (const [k,field] of Object.entries(specFor(type)?.parameters??{})) parameters[k]=parameterValue(e,k,field);
            const names=pinNames(type,e.inputCount);
            const ports = Array.from({length: e.getPostCount()}, (_, pin) => {
                const p = e.getPost(pin);
                return {pin, ...(names[pin]?{name:names[pin]}:{}), x: p?.x ?? null, y: p?.y ?? null, z: p?.z ?? 0,
                    width: e.getPostWidth(pin), voltage: measured ? numberOrNull(e.getPostVoltage(pin)) : null};
            });
            return {id: this.id(e), ...identityOf(e), type, xmlType: e.getXmlDumpType(), parameters, ports,
                label: e.isLabeledNodeElm() ? e.getName() : null,
                current: measured ? numberOrNull(e.getCurrent()) : null};
        });
    }
    private observeDesign(){
        // Exact native serialization plus live object identity sequence. This is
        // intentionally conservative: saved dynamic values can change the token.
        // It is not a full solver-state hash or a persistent design revision.
        ensureIdentities(this.app.elmList);
        const xml:string=this.app.dumpCircuit();
        requireCondition(xml.length<=2_000_000,"Design XML exceeds 2 MB revision budget");
        const ids:string[]=this.app.elmList.map((e:any)=>this.id(e));
        const prev=this.observedDesign;
        if(prev&&prev.xml===xml&&prev.ids.length===ids.length&&ids.every((id,i)=>id===prev.ids[i]))return prev;
        return this.observedDesign={xml,ids,revision:this.revisionEpoch+":"+ ++this.revisionNumber};
    }
    getDesign(options:{pause?:boolean;includeXml?:boolean}={}){
        this.editable();
        requireCondition(options&&typeof options==="object"&&!Array.isArray(options),"Invalid design options");
        requireCondition(options.pause===undefined||typeof options.pause==="boolean","pause must be boolean");
        requireCondition(options.includeXml===undefined||typeof options.includeXml==="boolean","includeXml must be boolean");
        if(options.pause)this.app.setSimRunning(false);
        requireCondition(!this.app.simIsRunning(),"Pause the simulator first or request pause:true");
        const snapshot=this.observeDesign();
        return {revision:snapshot.revision,revisionScope:"current page, exact native XML and live IDs; saved state changes may invalidate token",componentCount:snapshot.ids.length,
            components:this.listComponents().map(({id,uid,ref,type,xmlType,parameters,ports,label})=>({id,uid,ref,type,xmlType,parameters,ports:ports.map(({voltage,...p})=>p),label,batchEditable:batchParameterNames(type)})),
            ...(options.includeXml?{xml:snapshot.xml}:{}),state:"paused"};
    }
    async patchCircuitAsync(expectedRevision:string,operations:PatchOperation[],signal?:AbortSignal):Promise<PatchResult>{
        this.requireRevision(expectedRevision);
        requireCondition(Array.isArray(operations)&&operations.length>=1&&operations.length<=256,"Expected 1..256 patch operations");
        const classes:string[]=[];
        for(const op of operations){
            requireCondition(op&&typeof op==="object","Invalid patch operation");
            if(op.op==="add"||op.op==="replace"){
                const c=op.component;
                requireCondition(c&&typeof c.type==="string","Missing component specification");
                const type=structuredType(c.type);
                validateParameters(type,c.parameters??{});
                classes.push(type==="VoltageElm"?"DCVoltageElm":type);
            }else if(op.op==="connect")classes.push("LabeledNodeElm");
        }
        this.busy=true;
        try{await ElementFactory.ensureLoaded(classes);signal?.throwIfAborted();}
        finally{this.busy=false;}
        this.requireRevision(expectedRevision);signal?.throwIfAborted();
        return this.patchCircuit(expectedRevision,operations);
    }
    private parameterWrites(elm:any,parameters:Record<string,ParameterValue>):DirectWrite[]{
        const type=elm.getClassName();
        validateParameters(type,parameters,elm);
        const names=Object.keys(parameters);
        requireCondition(names.length>0,"Empty parameter patch");
        const allowed=batchParameterNames(type),spec=specFor(type)!;
        return names.map(name=>{
            requireCondition(allowed.includes(name),"Parameter requires a non-transactional or geometry/state adapter: "+type+"."+name);
            const property=spec.parameters[name].property??name;
            const old=elm[property],value=parameters[name];
            requireCondition(typeof old==="number"&&Number.isFinite(old)&&typeof value==="number","Unexpected native parameter representation: "+name);
            return {property,old,value};
        });
    }
    private scalarStructuralElement(elm:any):boolean{
        const type=elm.getClassName();
        return Boolean(specFor(type)?.structured)&&!elm.isScopeElm()&&!elm.isRoutedWireElm()&&
            Array.from({length:elm.getPostCount()},(_,i)=>elm.getPostWidth(i)===1&&(elm.getPost(i)?.z??0)===0).every(Boolean);
    }
    patchCircuit(expectedRevision:string,operations:PatchOperation[]):PatchResult{
        this.requireRevision(expectedRevision);
        requireCondition(Array.isArray(operations)&&operations.length>=1&&operations.length<=256,"Expected 1..256 patch operations");
        const original=this.observeDesign().xml,oldList:any[]=[...this.app.elmList];
        const topologyChanged=operations.some(op=>op&&op.op!=="set_parameters"&&op.op!=="set_ref");
        if(topologyChanged)requireCondition(this.app.scopeManager.scopeCount===0&&this.app.adjustables.length===0&&this.app.hintType===-1&&!oldList.some(e=>e.isScopeElm()||e.isRoutedWireElm()),"Structural patch currently requires no scopes, sliders, hints or routed wires");
        const seen=new Set<object>(),edits:LiveEdit[]=[],removed=new Set<any>(),replacements=new Map<any,any>();
        const detached:any[]=[],appended:any[]=[],connections:Extract<PatchOperation,{op:"connect"}>[]=[];
        const explicitRefs=new Map<object,string>();
        const warnings:string[]=[];
        let installed=false,started=false,success=false;
        try{
            const make=(c:PatchComponent,fallbackRef?:string):any=>{
                requireCondition(c&&typeof c.type==="string","Missing component specification");
                const ref=c.ref??fallbackRef;
                requireCondition(validRef(ref),"New component requires a valid ref: "+refRule);
                const e=this.buildDetached([c])[0];
                detached.push(e);
                requireCondition(this.scalarStructuralElement(e),"Only reviewed planar scalar native elements supported");
                restoreIdentity(e,undefined,ref,true);explicitRefs.set(e,ref);
                return e;
            };
            for(let i=0;i<operations.length;i++){
                const op=operations[i];
                requireCondition(op&&typeof op==="object","Invalid patch operation at "+i);
                if(op.op==="add"){appended.push(make(op.component));continue;}
                if(op.op==="connect"){connections.push(op);continue;}
                requireCondition(["set_parameters","set_ref","remove","replace","move"].includes(op.op)&&"id" in op&&typeof op.id==="string","Unsupported patch operation at "+i);
                const elm=this.findTarget(op.id),identity=identityOf(elm);
                requireCondition(!seen.has(elm),"Duplicate edit target: "+op.id+"; use one non-connect operation per existing component");
                seen.add(elm);
                if(op.op==="remove"||op.op==="replace"){
                    requireCondition(this.scalarStructuralElement(elm),"Removal/replacement requires a reviewed scalar element: "+identity.ref);
                    removed.add(elm);
                    if(op.op==="replace")replacements.set(elm,make(op.component,identity.ref));
                    continue;
                }
                const item:LiveEdit={elm,id:this.id(elm),oldRef:identity.ref,newRef:identity.ref,writes:[]};
                if(op.op==="set_ref"){
                    requireCondition(validRef(op.ref),"Invalid component ref: "+refRule);item.newRef=op.ref;
                }else if(op.op==="set_parameters")item.writes=this.parameterWrites(elm,op.parameters);
                else if(op.op==="move"){
                    // Translation only, using a narrow source-reviewed geometry
                    // adapter. Do not promise that wires follow moving endpoints.
                    requireCondition(this.scalarStructuralElement(elm)&&["r","c","l","v","R","g","w","ln"].includes(elm.getXmlDumpType()),"Translation not reviewed for "+identity.ref);
                    coordinate(op.dx);coordinate(op.dy);
                    requireCondition(op.dx!==0||op.dy!==0,"Empty translation");
                    const before:Position={x:elm.x,y:elm.y,x2:elm.x2,y2:elm.y2};
                    for(const v of [before.x+op.dx,before.y+op.dy,before.x2+op.dx,before.y2+op.dy])coordinate(v);
                    const ports=Array.from({length:elm.getPostCount()},(_,pin)=>{
                        const p=elm.getPost(pin);requireCondition(p,"Missing native port");
                        coordinate(p.x+op.dx);coordinate(p.y+op.dy);
                        return {x:p.x+op.dx,y:p.y+op.dy,z:p.z??0,width:elm.getPostWidth(pin)};
                    });
                    item.move={dx:op.dx,dy:op.dy,before,ports};
                }
                edits.push(item);
            }
            const finalList:any[]=oldList.flatMap(e=>removed.has(e)?(replacements.has(e)?[replacements.get(e)]:[]):[e]).concat(appended);
            const editByElm=new Map(edits.map(e=>[e.elm,e]));
            const targetByRef=new Map<string,any>(),targetByUid=new Map<string,any>(),targetById=new Map<string,any>();
            ensureIdentities(detached);
            for(const e of finalList){
                const identity=identityOf(e),ref=editByElm.get(e)?.newRef??explicitRefs.get(e)??identity.ref;
                requireCondition(!targetByRef.has(ref),"Duplicate resulting component ref: "+ref);
                requireCondition(!targetByUid.has(identity.uid),"Duplicate resulting component UID");
                targetByRef.set(ref,e);targetByUid.set(identity.uid,e);
                if(oldList.includes(e))targetById.set(this.id(e),e);
            }
            const portAt=(e:any,pin:number)=>{
                requireCondition(Number.isInteger(pin)&&pin>=0&&pin<e.getPostCount()&&e.getPostWidth(pin)===1,"Invalid or non-scalar pin");
                const p=editByElm.get(e)?.move?.ports[pin]??e.getPost(pin);
                requireCondition(p&&(p.z??0)===0,"Unsupported native pin");
                coordinate(p.x);coordinate(p.y);return {x:p.x as number,y:p.y as number};
            };
            const existingLabels=new Set<string>();
            for(const e of finalList)if(e.isLabeledNodeElm()&&e.getPostCount()===1&&e.getPostWidth(0)===1){
                const p=portAt(e,0);existingLabels.add(JSON.stringify([e.getName(),p.x,p.y]));
            }
            let requestedPins=0;
            for(const op of connections){
                requireCondition(validNetName(op.name)&&Array.isArray(op.pins)&&op.pins.length>=1,"Invalid connect operation");
                requestedPins+=op.pins.length;requireCondition(requestedPins<=256,"Maximum 256 connect pins per patch");
                for(const ref of op.pins){
                    requireCondition(ref&&typeof ref.id==="string","Invalid connect target");
                    const e=targetByRef.get(ref.id)??targetByUid.get(ref.id)??targetById.get(ref.id);
                    requireCondition(e,"Unknown final connect target: "+ref.id);
                    requireCondition(this.scalarStructuralElement(e),"Connect target requires reviewed scalar element");
                    const p=portAt(e,ref.pin),key=JSON.stringify([op.name,p.x,p.y]);
                    if(existingLabels.has(key))continue;
                    coordinate(p.x+48);
                    const label=this.makeLabel({name:op.name,x:p.x,y:p.y,x2:p.x+48,y2:p.y});
                    detached.push(label);finalList.push(label);existingLabels.add(key);
                }
            }
            requireCondition(finalList.length<=10000,"Patch exceeds 10000 elements");
            // Complete deterministic preflight precedes any live mutation.
            this.requireRevision(expectedRevision);
            const removedRecords:PatchIdentity[]=[...removed].map(e=>({id:this.id(e),...identityOf(e)}));
            this.app.undoManager?.pushUndo();
            started=true;
            for(const item of edits){
                for(const w of item.writes)item.elm[w.property]=w.value;
                if(item.newRef!==item.oldRef)setElementRef(item.elm,item.newRef);
                if(item.move){
                    const m=item.move,p=m.before;
                    item.elm.setPosition(p.x+m.dx,p.y+m.dy,p.x2+m.dx,p.y2+m.dy);
                    requireCondition(item.elm.getPostCount()===m.ports.length&&m.ports.every((expected,pin)=>{
                        const actual=item.elm.getPost(pin);
                        return actual&&actual.x===expected.x&&actual.y===expected.y&&(actual.z??0)===expected.z&&item.elm.getPostWidth(pin)===expected.width;
                    }),"Native translation did not reproduce planned pin geometry");
                }else if(item.writes.length)item.elm.setPoints();
            }
            if(topologyChanged){
                this.app.mouse?.clearPostSelection();
                // Replace in place to preserve the UI's elmList reference.
                this.app.elmList.splice(0,this.app.elmList.length,...finalList);installed=true;
                for(const e of removed){
                    if(e.isMouseElm())this.app.mouse.setMouseElm(null);
                    if(this.app.mouse.menuElm===e)this.app.mouse.menuElm=null;
                    e.delete();
                }
                ensureIdentities(this.app.elmList);
            }
            this.app.setStopElm(null,null);this.app.needAnalyze();
            success=true;
            const revision=this.recordCommit(warnings);
            return {applied:true,revision,updatedIds:edits.map(e=>e.id),added:detached.map(e=>({id:this.id(e),...identityOf(e)})),removed:removedRecords,topologyChanged,warnings,
                statePolicy:topologyChanged?"Native in-place transaction; untouched instances/UIDs retained, replaced elements get new UID/live ID, literal translations do not drag connected wires, reanalysis required":"Native parameter/ref writes; paused, reanalysis required; not a solver checkpoint"};
        }catch(e){
            if(!started)throw e;
            this.observedDesign=null;
            if(topologyChanged){
                try{this.app.loader.readCircuitNow(original,0);this.app.setSimRunning(false);}
                catch(rollback){throw Error("PATCH_COMMIT_ERROR: native XML rollback failed: "+String(rollback)+"; original error "+String(e));}
                throw Error("PATCH_COMMIT_ERROR: previous native XML reloaded; live IDs/dynamic state may have changed: "+String(e));
            }
            let rollbackError:string|null=null;
            try{
                for(const item of edits){for(const w of item.writes)item.elm[w.property]=w.old;if(item.newRef!==item.oldRef)setElementRef(item.elm,item.oldRef);}
                for(const item of edits)if(item.writes.length)item.elm.setPoints();
                this.app.needAnalyze();
            }catch(err){rollbackError=String(err);}
            throw Error("PATCH_COMMIT_ERROR: direct rollback attempted; not a solver checkpoint. "+String(e)+(rollbackError?"; recovery failed: "+rollbackError:""));
        }finally{
            if(!success&&!installed)for(const e of detached)e.delete();
        }
    }
    analyzeCircuit():AnalyzeResult{
        this.editable();
        requireCondition(!this.app.simIsRunning(),"Pause before static analysis");
        const design=this.observeDesign(),rows:StaticElement[]=[];
        let count=0;
        for(const e of this.app.elmList){
            const identity=identityOf(e),type=e.getClassName(),tag=e.getXmlDumpType(),n=e.getPostCount();
            count+=n;requireCondition(count<=20000,"Static analysis exceeds 20000 port budget");
            // Explicit source-reviewed types, not generic isWireEquivalent:
            // e.g. closed switches and composite internal wires need adapters.
            let kind:StaticElement["kind"]="unsupported";
            if(tag==="g"&&e.isGroundElm())kind="ground";
            else if(tag==="ln"&&e.isLabeledNodeElm())kind="label";
            else if(tag==="w"&&e.isWireElm()&&!e.isRoutedWireElm())kind="wire";
            else if((["r","c","l","v","R","d","z","LED","as","as2","a","Comparator","VCVS","VCCS","x","i","I","M"].includes(tag)||isReviewedGate(type))&&!e.isRemovableWire())kind="device";
            const ports=Array.from({length:n},(_,pin)=>{
                const p=e.getPost(pin);return {pin,x:p?.x??NaN,y:p?.y??NaN,z:p?.z??0,width:e.getPostWidth(pin)};
            });
            const row:StaticElement={id:this.id(e),...identity,type,kind,ports};
            if(kind==="label"&&n===1)row.label=e.labelKey(0);
            if(tag==="R"&&kind==="device"&&n===1)row.implicitReference=true;
            if(kind==="device"&&(tag==="v"||tag==="R")&&e.waveform===0&&e.internalResistance===0&&Number.isFinite(e.maxVoltage)&&Number.isFinite(e.bias)&&n===(tag==="R"?1:2))
                row.dcSource={negativePin:tag==="R"?null:0,positivePin:tag==="R"?0:1,voltage:e.maxVoltage+e.bias};
            rows.push(row);
        }
        return {...analyzeStatic(rows),revision:design.revision,source:"read-only native external pin coordinates, plain scalar wire endpoints, label keys and explicit grounds",
            limitations:"No solver execution or state mutation. Coverage is limited to the listed scalar connectivity rules; no wire crossings, internal composite closure, bus propagation, AC/source loops, nonlinear or full floating-path analysis. Candidate dangling pins and reference hints are not proof of faults; use query_topology after solving for native node assignments."};
    }
    queryTopology():TopologyResult{
        this.editable();
        requireCondition(!this.app.simIsRunning(),"Pause before querying topology");
        const s=this.status(),sim=this.app.sim;
        if(s.analysisPending||s.error||sim.needsStamp||this.app.consoleExceptionOccurred||!(s.time!==null&&s.time>0))
            return {available:false,reason:"Run a successful transient after the last circuit edit; native node analysis is not current",nets:[],omitted:[]};
        const design=this.observeDesign();
        const nets=new Map<object,TopologyNet>(),nativeNodes=new Set(sim.nodeList),omitted:TopologyOmission[]=[];
        let totalPins=0;
        for(const elm of this.app.elmList){
            const identity=identityOf(elm),count=elm.getPostCount();
            totalPins+=count;
            requireCondition(totalPins<=20000,"Topology exceeds 20000 external port budget");
            if(Array.from({length:count},(_,i)=>elm.getPostWidth(i)).some(w=>w!==1)){omitted.push({...identity,reason:"Bus/mixed-width element not covered by scalar topology"});continue;}
            for(let pin=0;pin<count;pin++){
                const node=elm.getNode(pin);
                if(!node||(!nativeNodes.has(node)&&node!==CircuitNode.ground)){omitted.push({...identity,reason:"Pin "+pin+" has no current native solver node"});continue;}
                let net=nets.get(node);
                if(!net){net={netId:"n"+node.index,nativeIndex:node.index,ground:node===CircuitNode.ground,terminals:[]};nets.set(node,net);}
                net.terminals.push({id:this.id(elm),...identity,pin,label:elm.isLabeledNodeElm()?elm.getName():null});
            }
        }
        return {available:true,revision:design.revision,source:"native analyzed scalar node objects",netIdScope:"current native analysis only",fullyCovered:omitted.length===0,
            nets:Array.from(nets.values()).sort((a,b)=>a.nativeIndex-b.nativeIndex),omitted,
            unconnectedSeedIndices:Array.isArray(sim.unconnectedNodes)?[...sim.unconnectedNodes]:[],
            limitations:"External scalar pins only. Native unconnected seeds are diagnostic hints, not an exhaustive DRC or proof of floating. Bus and unassigned ports omitted; no coordinate-based guesses."};
    }
    private requireRevision(expected:string){
        this.editable();
        requireCondition(!this.app.simIsRunning(),"Pause the simulator first");
        requireCondition(typeof expected==="string"&&expected===this.observeDesign().revision,"REVISION_CONFLICT: inspect get_design again");
    }
    private recordCommit(warnings:string[]):string|null{
        this.observedDesign=null;
        try{this.app.undoManager?.pushUndo();this.app.undoManager?.writeRecoveryToStorage();}
        catch(e){warnings.push("Edit applied; undo/recovery persistence failed: "+String(e));}
        try{return this.observeDesign().revision;}
        catch(e){warnings.push("Edit applied; revision capture failed: "+String(e));return null;}
    }
    private makeLabel(p:LabelPlacement):any{
        const label=this.app.constructElement("LabeledNodeElm",p.x,p.y);
        requireCondition(label,"Cannot construct native net label");
        try{label.text=p.name;label.allocNodes();label.setPosition(p.x,p.y,p.x2,p.y2);requireCondition(!label.creationFailed(),"Net label placement failed");return label;}
        catch(e){label.delete();throw e;}
    }
    async buildCircuit(request:BuildRequest,signal?:AbortSignal):Promise<BuildResult>{
        requireCondition(request&&typeof request==="object","Missing build request");
        this.requireRevision(request.expectedRevision);
        requireCondition(this.app.elmList.length===0,"Initial build_circuit requires an empty live circuit. Save/clear explicitly before replacing existing work.");
        const components=planPlacements(request.components);
        const specs:ComponentSpec[]=components.map(c=>{
            const type=structuredType(c.type);
            requireCondition(type!=="WireElm"&&type!=="LabeledNodeElm","build_circuit does not accept explicit wires/labels ("+c.ref+"); declare connections in nets or use add_components for coordinate wiring");
            validateParameters(type,c.parameters??{});
            return {type,...c.placement,parameters:c.parameters};
        });
        this.busy=true;
        try{await ElementFactory.ensureLoaded([...specs.map(s=>s.type==="VoltageElm"?"DCVoltageElm":s.type),"LabeledNodeElm"]);signal?.throwIfAborted();}
        finally{this.busy=false;}
        this.requireRevision(request.expectedRevision);
        requireCondition(this.app.elmList.length===0,"Circuit changed during build preparation");
        let detached:any[]=[],labels:any[]=[],committed=false;
        const warnings:string[]=[];
        try{
            detached=this.buildDetached(specs);
            const ports:BuildPort[]=[];
            for(let i=0;i<detached.length;i++){
                const e=detached[i],c=components[i];
                restoreIdentity(e,undefined,c.ref,true);
                for(let pin=0;pin<e.getPostCount();pin++){
                    const p=e.getPost(pin);requireCondition(p,"Missing native port "+c.ref+"."+pin);
                    ports.push({ref:c.ref,pin,x:p.x,y:p.y,z:p.z??0,width:e.getPostWidth(pin),isGround:e.getClassName()==="GroundElm"});
                }
            }
            const planned=planNetLabels(ports,request.nets);
            requireCondition(planned.length<=512,"Too many net labels");
            for(const p of planned)labels.push(this.makeLabel(p));
            ensureIdentities([...detached,...labels]);
            signal?.throwIfAborted();
            // No await after final check. All construction and net validation
            // is detached; the single append does not reimport or alter existing objects.
            this.requireRevision(request.expectedRevision);
            this.app.undoManager?.pushUndo();
            this.app.elmList.push(...detached,...labels);
            try{this.app.setStopElm(null,null);this.app.needAnalyze();}
            catch(e){this.app.elmList.splice(this.app.elmList.length-detached.length-labels.length,detached.length+labels.length);this.app.needAnalyze();throw e;}
            committed=true;
            const revision=this.recordCommit(warnings);
            return {applied:true,revision,components:detached.map(e=>({id:this.id(e),...identityOf(e)})),labels:labels.map(e=>({id:this.id(e),...identityOf(e),name:e.getName()})),
                warnings,layout:"explicit placement or spaced grid with native scalar net labels; not an aesthetic auto-router",statePolicy:"new native circuit appended to empty design; paused, reanalysis required"};
        }finally{if(!committed)for(const e of [...labels,...detached])e.delete();}
    }
    saveSnapshot(name:string,includeXml=false):SnapshotSaveResult{
        this.editable();
        requireCondition(!this.app.simIsRunning(),"Pause before saving a design snapshot");
        requireCondition(typeof includeXml==="boolean","includeXml must be boolean");
        const current=this.observeDesign();
        const result=this.snapshots.save(name,current.revision,current.xml,this.app.dumpCircuitDesign());
        return {...result,...(includeXml?{xml:current.xml}:{}),scope:"page-local native XML design snapshot; includes native saved element state, not a deterministic solver checkpoint"};
    }
    listSnapshots():SnapshotSummary[]{return this.snapshots.list();}
    diffCircuit(baseSnapshotId:string,targetSnapshotId?:string):SnapshotDiffResult{
        this.editable();
        const base=this.snapshots.get(baseSnapshotId);
        let targetXml:string,target:string;
        if(targetSnapshotId!==undefined){const s=this.snapshots.get(targetSnapshotId);targetXml=s.designXml;target=s.snapshotId;}
        else{requireCondition(!this.app.simIsRunning(),"Pause before comparing live design");targetXml=this.app.dumpCircuitDesign();target="live:"+this.observeDesign().revision;}
        return {baseSnapshotId,target,delta:diffDesign(indexDesign(base.designXml),indexDesign(targetXml)),scope:"UID-based native design diff: serialized attributes/geometry/refs/nested children, settings, auxiliary definitions and relative component order; excludes dumpXmlState, external scopes and sidebar speed/current/power controls; not netlist equivalence"};
    }
    async restoreSnapshot(snapshotId:string,expectedRevision:string,signal?:AbortSignal):Promise<SnapshotRestoreResult>{
        this.requireRevision(expectedRevision);
        const snapshot=this.snapshots.get(snapshotId);
        // Preload lazy classes before mutating. Use the native synchronous reader
        // once loaded, like undo, so a checked revision is not held across an await.
        this.busy=true;
        try{await CirSim.loadClassesFor(snapshot.xml);signal?.throwIfAborted();}
        finally{this.busy=false;}
        this.requireRevision(expectedRevision);signal?.throwIfAborted();
        const before=this.observeDesign().xml,expected=indexDesign(snapshot.designXml),warnings:string[]=[];
        this.app.undoManager?.pushUndo();
        let delta:DesignDelta|null=null;
        try{
            this.app.mouse?.clearPostSelection();
            this.app.loader.readCircuitNow(snapshot.xml,0);
            this.app.setSimRunning(false);
            const actual=indexDesign(this.app.dumpCircuitDesign());
            const expectedKeys=expected.components.map(e=>e.uid+":"+e.ref+":"+e.record.tag);
            const actualKeys=actual.components.map(e=>e.uid+":"+e.ref+":"+e.record.tag);
            requireCondition(JSON.stringify(expectedKeys)===JSON.stringify(actualKeys),"Native restore did not reproduce all component identities/types in order");
            delta=diffDesign(expected,actual);
            if(!delta.equal)warnings.push("Native restore changed serialized design fields; inspect delta (normalization may occur).");
        }catch(e){
            this.observedDesign=null;
            try{this.app.loader.readCircuitNow(before,0);this.app.setSimRunning(false);}
            catch(rollback){throw Error("SNAPSHOT_RESTORE_FAILED: native XML rollback also failed: "+String(rollback)+"; original error "+String(e));}
            throw Error("SNAPSHOT_RESTORE_FAILED: previous native XML reloaded; live IDs and dynamic state may have changed: "+String(e));
        }
        const revision=this.recordCommit(warnings);
        return {restored:true,snapshotId,revision,matchesSavedDesign:delta?.equal===true,delta,warnings,statePolicy:"native XML reimport resets simulation time and invalidates live eN IDs; persistent uid/ref retained; not a full solver checkpoint"};
    }
    disconnectLabels(expectedRevision:string,targets:string[]):DisconnectResult{
        this.requireRevision(expectedRevision);
        requireCondition(Array.isArray(targets)&&targets.length>=1&&targets.length<=256&&targets.every(t=>typeof t==="string"),"Expected 1..256 explicit label identities");
        // Avoid silently changing scopes, sliders, hint indices or routed-wire
        // geometry in this narrow removal slice. Full deletion needs adapters.
        requireCondition(this.app.scopeManager.scopeCount===0&&this.app.adjustables.length===0&&this.app.hintType===-1&&!this.app.elmList.some((e:any)=>e.isScopeElm()||e.isRoutedWireElm()),"Label removal currently requires no scopes, sliders, hints or routed wires");
        const selected=targets.map(t=>this.findTarget(t));
        requireCondition(new Set(selected).size===selected.length,"Duplicate label target");
        requireCondition(selected.every(e=>e.isLabeledNodeElm()&&e.getPostCount()===1&&e.getPostWidth(0)===1),"Only explicit scalar label elements can be removed");
        const removed=selected.map(e=>({id:this.id(e),...identityOf(e),name:e.getName()})),before=this.observeDesign().xml,warnings:string[]=[];
        this.app.undoManager?.pushUndo();
        try{
            this.app.mouse?.clearPostSelection();
            for(const e of selected){
                if(e.isMouseElm())this.app.mouse.setMouseElm(null);
                if(this.app.mouse.menuElm===e)this.app.mouse.menuElm=null;
                e.delete();this.app.elmList.splice(this.app.elmList.indexOf(e),1);
            }
            this.app.setStopElm(null,null);this.app.needAnalyze();
        }catch(e){
            this.observedDesign=null;
            try{this.app.loader.readCircuitNow(before,0);this.app.setSimRunning(false);}
            catch(rollback){throw Error("LABEL_REMOVE_FAILED: rollback failed: "+String(rollback)+"; original error "+String(e));}
            throw Error("LABEL_REMOVE_FAILED: previous native XML reloaded; live IDs/dynamic state may have changed: "+String(e));
        }
        return {applied:true,removed,revision:this.recordCommit(warnings),warnings,statePolicy:"explicit label removal only; other physical/label connections may remain; native reanalysis required"};
    }
    catalog() {
        return { structured: structuredRules, reviewedTypes:Object.keys(specs), xmlTypes: Array.from(CirSim.xmlDumpTypeMap, ([xmlType, type]) => ({xmlType, type})),
            lazyTypes: ElementFactory.lazyClassNames(), modelFamilies:listModels(undefined,0,1).families.map(({models,...f})=>f), patchCapabilities:{operations:["set_parameters","set_ref","add","remove","replace","move","connect"],maxOperations:256,requiresPaused:true,requiresRevision:true,structuralScope:"reviewed scalar; no scopes/sliders/hints/routed wires; literal move; replace creates new UID"} };
    }
    describeComponents(types:string[]){
        requireCondition(Array.isArray(types)&&types.length>=1&&types.length<=16&&types.every(t=>typeof t==="string"),"Expected 1..16 component types or XML tags");
        return types.map(requested=>{
            if(requested==="cir")return {requested,type:"circuit XML root",reviewed:true,structured:false,source:"CircuitXMLDeserializer.ts / CircuitXMLSerializer.ts",behavior:"Full circuit XML; ts max timestep seconds, mts minimum timestep seconds, ic simulation speed, f flags (64 adaptive steps, 128 auto DC on reset), vr display voltage range. cb/pb display settings; st solver type."};
            if(requested==="dm"||requested==="DiodeModel")return {requested,type:"DiodeModel",reviewed:true,structured:false,source:"DiodeModel.ts",xmlType:"dm",parameters:{nm:"model name",is:"saturation current A",rs:"series resistance ohm",n:"emission coefficient",bv:"breakdown voltage V (0 disables)",fi:"forward current",f:"flags"},behavior:"Define model before diode referencing its mo. Missing names may fall back to default; use actual registered names.",models:DiodeModel.getModelList(false).slice(0,100).map(m=>({name:m.name,builtIn:m.builtIn,saturationCurrent:m.saturationCurrent,seriesResistance:m.seriesResistance,emissionCoefficient:m.emissionCoefficient,breakdownVoltage:m.breakdownVoltage}))};
            if(requested==="o"||requested==="Scope")return {requested,type:"Scope XML",reviewed:true,structured:false,source:"ScopeSerializer.ts / ScopeTrigger.ts",xmlType:"o",behavior:"Place after circuit elements. en is zero-based element index in serialized circuit, not Agent ID. sp scope speed; p position; f native display flags (x-prefixed hex supported). Child p has v plot value, sc scale, optional e element index, f hexadecimal plot flags, ms manual scale and mp position. Preserve native exported flags instead of guessing. Trigger settings are optional. Embedded ScopeElm is a different native component; this describes external scopes only.",plotValues:{voltage:Scope.VAL_VOLTAGE,current:Scope.VAL_CURRENT,power:Scope.VAL_POWER},validation:"Auxiliary XML still has partial schema coverage."};
            const type=resolveComponentType(requested,CirSim.xmlDumpTypeMap);
            const s=specFor(type);
            if(!s)return {requested,type,reviewed:false,registered:ElementFactory.hasClass(type)||Boolean(ElementFactory.getLazyClass(type))||Array.from(CirSim.xmlDumpTypeMap.values()).includes(type),xmlTypes:Array.from(CirSim.xmlDumpTypeMap).filter(([,v])=>v===type).map(([k])=>k),modelReferences:referencesFor(CirSim.xmlDumpTypeMap.has(requested)?requested:Array.from(CirSim.xmlDumpTypeMap).find(([,v])=>v===type)?.[0]??requested),note:"No reviewed semantic schema for this type. Do not invent parameters or pin semantics."};
            return {requested,type,reviewed:true,xmlType:s.xml,structured:s.structured,parameters:s.parameters,batchEditable:batchParameterNames(type),modelReferences:referencesFor(s.xml),pins:pinNames(type).map((name,index)=>({index,name})),dynamicPins:type==="VCVSElm"||type==="VCCSElm"||isReviewedGate(type),behavior:s.behavior,additionalXmlAttributes:s.extra??{},commonXmlAttributes:{x:"four integer coordinates x1 y1 x2 y2",f:"native flag bitmask"},source:s.source};
        });
    }
    validateCircuit(text:string,strict=true){requireCondition(typeof strict==="boolean","strict must be boolean");return validateCircuit(text,CirSim.xmlDumpTypeMap,strict);}
    async addComponentsAsync(specs:ComponentSpec[],signal?:AbortSignal,expectedRevision?:string){
        this.editable();
        const checkRevision=()=>{if(expectedRevision!==undefined){requireCondition(!this.app.simIsRunning(),"Pause before revision-checked add");requireCondition(expectedRevision===this.observeDesign().revision,"REVISION_CONFLICT: inspect get_design again before adding");}};
        checkRevision();
        requireCondition(Array.isArray(specs)&&specs.length>0&&specs.length<=256,"Expected 1..256 components");
        specs=specs.map(s=>{requireCondition(s&&typeof s.type==="string","Invalid component");const type=structuredType(s.type);validateParameters(type,s.parameters??{});return {...s,type};});
        // Load native lazy classes without changing the live circuit. The runtime's
        // cancellation signal is checked before committing after the asynchronous load.
        this.busy=true;
        try{await ElementFactory.ensureLoaded(specs.map(s=>s.type==="VoltageElm"?"DCVoltageElm":s.type));signal?.throwIfAborted();}
        finally{this.busy=false;}
        this.editable();checkRevision();signal?.throwIfAborted();
        return this.addComponents(specs);
    }
    private commit(additions: any[]): void {
        this.app.setSimRunning(false);
        this.app.undoManager?.pushUndo();
        this.app.elmList.push(...additions);
        this.app.setStopElm(null, null);
        this.app.needAnalyze();
        this.app.undoManager?.pushUndo();
        this.app.undoManager?.writeRecoveryToStorage();
    }
    private buildDetached(specs:ComponentSpec[]){
        requireCondition(Array.isArray(specs)&&specs.length>0&&specs.length<=256,"Expected 1..256 components");
        specs=specs.map(s=>{requireCondition(s&&typeof s.type==="string","Invalid component");return {...s,type:structuredType(s.type)};});
        for(const s of specs){
            for(const p of [s.x,s.y,s.x2,s.y2])coordinate(p);
            requireCondition(s.x!==s.x2||s.y!==s.y2,"Zero-length component");
            validateParameters(s.type,s.parameters??{});
        }
        const additions:any[]=[];
        try{
            for(const s of specs){
                const elm=this.app.constructElement(s.type==="VoltageElm"?"DCVoltageElm":s.type,s.x,s.y);
                requireCondition(elm,"Could not construct "+s.type);
                additions.push(elm);
                const parameters=isReviewedGate(s.type)?{highVoltage:5,schmitt:false,...s.parameters}:s.parameters??{};
                applyParameters(elm,s.type,parameters);
                elm.allocNodes();elm.setPosition(s.x,s.y,s.x2,s.y2);
                requireCondition(!elm.creationFailed(),"Component placement failed");
            }
            return additions;
        }catch(e){for(const elm of additions)elm.delete();throw e;}
    }
    async previewComponents(specs:ComponentSpec[],signal?:AbortSignal){
        this.editable();
        requireCondition(Array.isArray(specs)&&specs.length>0&&specs.length<=32,"Expected 1..32 preview components");
        specs=specs.map(s=>{requireCondition(s&&typeof s.type==="string","Invalid component");const type=structuredType(s.type);validateParameters(type,s.parameters??{});return {...s,type};});
        this.busy=true;
        let detached:any[]=[];
        try{
            await ElementFactory.ensureLoaded(specs.map(s=>s.type==="VoltageElm"?"DCVoltageElm":s.type));signal?.throwIfAborted();
            detached=this.buildDetached(specs);
            return {circuitModified:false,components:detached.map((elm,i)=>{
                const spec=specs[i],names=pinNames(spec.type,elm.inputCount);
                return {index:i,type:spec.type,xmlType:elm.getXmlDumpType(),parameters:Object.fromEntries(Object.entries(specFor(spec.type)!.parameters).map(([name,field])=>[name,parameterValue(elm,name,field)])),ports:Array.from({length:elm.getPostCount()},(_,pin)=>{const p=elm.getPost(pin);return {pin,name:names[pin]??null,x:p?.x??null,y:p?.y??null,z:p?.z??0,width:elm.getPostWidth(pin)};})};
            })};
        }finally{for(const elm of detached)elm.delete();this.busy=false;}
    }
    addComponents(specs: ComponentSpec[]) {
        this.editable();
        const additions=this.buildDetached(specs);
        this.commit(additions);
        return additions.map(e=>this.id(e));
    }
    updateComponent(id: string, parameters: Record<string,ParameterValue>) {
        this.editable();
        const e = this.find(id);
        validateParameters(e.getClassName(),parameters,e);
        this.app.setSimRunning(false);
        this.app.undoManager?.pushUndo();
        applyParameters(e,e.getClassName(),parameters);
        e.setPoints();
        this.app.setStopElm(null, null);
        this.app.needAnalyze();
        this.app.undoManager?.pushUndo();
        this.app.undoManager?.writeRecoveryToStorage();
        return {id};
    }
    connect(pins: Pin[], name: string,expectedRevision?:string) {
        this.editable();
        if(expectedRevision!==undefined)this.requireRevision(expectedRevision);
        requireCondition(Array.isArray(pins) && pins.length >= 1 && pins.length <= 256, "Expected 1 to 256 pins");
        requireCondition(validNetName(name), "Invalid scalar net name");
        const points = pins.map(p => this.pin(expectedRevision===undefined?p:{id:this.id(this.findTarget(p.id)),pin:p.pin}));
        const seen = new Set<string>();
        const labels: any[] = [];
        try{for (const p of points) {
            coordinate(p.x);coordinate(p.y);coordinate(p.x+48);
            const key = p.x + "," + p.y;
            if (seen.has(key)) continue;
            seen.add(key);
            const existing = this.app.elmList.some((e: any) =>
                e.isLabeledNodeElm() && e.getPostCount() === 1 && e.getName() === name &&
                e.getPost(0).x === p.x && e.getPost(0).y === p.y);
            if (existing) continue;
            labels.push(this.makeLabel({name,x:p.x,y:p.y,x2:p.x+48,y2:p.y}));
        }}catch(e){for(const label of labels)label.delete();throw e;}
        if(!labels.length)return {name,added:[] as string[],revision:expectedRevision===undefined?undefined:this.observeDesign().revision};
        if(expectedRevision===undefined){this.commit(labels);return {name,added:labels.map(e=>this.id(e))};}
        const warnings:string[]=[];
        try{this.requireRevision(expectedRevision);this.app.undoManager?.pushUndo();}
        catch(e){for(const label of labels)label.delete();throw e;}
        this.app.elmList.push(...labels);
        try{this.app.setStopElm(null,null);this.app.needAnalyze();}
        catch(e){this.app.elmList.splice(this.app.elmList.length-labels.length,labels.length);for(const label of labels)label.delete();this.app.needAnalyze();throw e;}
        return {name,added:labels.map(e=>this.id(e)),revision:this.recordCommit(warnings),warnings};
    }
    async loadCircuit(text: string,validation:ValidationMode="none") {
        this.editable();
        requireCondition(typeof text === "string" && text.length <= 2_000_000 && /^(\s*\$|\s*<)/.test(text), "Expected CircuitJS text or XML");
        requireCondition(["none","compatible","strict"].includes(validation),"Unknown validation mode");
        const preflight=validation==="none"?undefined:this.validateCircuit(text,validation==="strict");
        if(preflight&&!preflight.valid)throw Error("Circuit preflight rejected (live circuit unchanged): "+JSON.stringify(preflight.issues.filter(i=>i.severity==="error").slice(0,12)));
        this.busy = true;
        this.app.setSimRunning(false);
        const before = this.app.dumpCircuit();
        try {
            await this.app.importCircuitFromText(text, false);
            return {...this.status(),...(preflight?{validation:{fullyCovered:preflight.fullyCovered,checkedElements:preflight.checkedElements,unreviewedElements:preflight.unreviewedElements,issues:preflight.issues.slice(0,12)}}:{})};
        } catch (e) {
            await this.app.importCircuitFromText(before, false);
            throw e;
        } finally {
            this.busy = false;
        }
    }
    // Resolve labels and live IDs before running. Do not use getLabeledNodeVoltage:
    // the upstream helper returns zero for a missing label.
    private signalReader(signal:string):{meta:SignalMeta;read:()=>number}{
        requireCondition(typeof signal==="string"&&signal.length<=200,"Invalid signal");
        const m=/^(V|I|P)\(([^()]+)\)$/.exec(signal.trim());
        requireCondition(m,"Use V(label), V(e1.0), V(e1.0,e2.1), I(e1), I(e1.0), or P(e1)");
        const resolve=(token:string)=>{
            const p=/^(e\d+)\.(\d+)$/.exec(token.trim());
            if(p){const elm=this.find(p[1]),pin=Number(p[2]);this.pin({id:p[1],pin});return {elm,pin};}
            const elm=this.app.elmList.find((e:any)=>e.isLabeledNodeElm()&&e.getName()===token.trim()&&e.getPostCount()===1&&e.getPostWidth(0)===1);
            requireCondition(elm,"Unknown scalar node label: "+token);return {elm,pin:0};
        };
        const voltage=(p:{elm:any;pin:number})=>{
            const node=p.elm.getNode(p.pin);
            requireCondition(node,"Signal has no solver node");
            return node.v as number;
        };
        if(m[1]==="V"){
            const parts=m[2].split(",");requireCondition(parts.length<=2,"Voltage accepts one or two nodes");
            const p=resolve(parts[0]),q=parts.length===2?resolve(parts[1]):undefined;
            return {meta:{signal,unit:"V",direction:"first node minus second node (or solver ground)"},read:()=>voltage(p)-(q?voltage(q):0)};
        }
        const token=m[2].trim(),pinRef=/^(e\d+)\.(\d+)$/.exec(token);
        requireCondition(!pinRef||m[1]==="I","Only I accepts a pin-qualified element ID");
        const e=this.find(pinRef?pinRef[1]:token),type=e.getClassName(),n=e.getPostCount();
        const isSwitch=type==="AnalogSwitchElm"||type==="AnalogSwitch2Elm";
        const reviewedPinTypes=["ResistorElm","CapacitorElm","InductorElm","VoltageElm","DCVoltageElm","ACVoltageElm","RailElm","DiodeElm","AnalogSwitchElm","AnalogSwitch2Elm","OpAmpElm","ComparatorElm","VCVSElm","VCCSElm","CurrentElm"];
        const scalar=Array.from({length:n},(_,i)=>e.getPostWidth(i)===1).every(Boolean);
        const pinCurrent=(pin:number)=>{
            const vol=(i:number)=>voltage({elm:e,pin:i});
            // Native switch getCurrentIntoNode omits off-branch leakage/pulldowns.
            // Reconstruct external pin currents directly from the actual stamped branch
            // resistances and solved voltages. Positive means INTO the component.
            if(type==="AnalogSwitchElm"){
                if(pin===2)return 0;
                const branch=e.needsPulldown()&&e.open?0:(vol(0)-vol(1))/(e.open?e.r_off:e.r_on);
                return (pin===0?branch:-branch)+(e.needsPulldown()?vol(pin)/e.r_off:0);
            }
            if(type==="AnalogSwitch2Elm"){
                if(pin===3)return 0;
                const selected=e.open?2:1,other=e.open?1:2;
                const active=(vol(0)-vol(selected))/e.r_on;
                const inactive=e.needsPulldown()?0:(vol(0)-vol(other))/e.r_off;
                if(pin===0)return active+inactive;
                return (pin===selected?-active:-inactive)+(e.needsPulldown()?vol(pin)/e.r_off:0);
            }
            return -e.getCurrentIntoNode(pin);
        };
        if(pinRef){
            const pin=Number(pinRef[2]);this.pin({id:pinRef[1],pin});
            requireCondition(reviewedPinTypes.includes(type)&&scalar,"Pin-current semantics not reviewed for "+type);
            return {meta:{signal,unit:"A",direction:"positive into component at specified pin; native model terminal current"+(isSwitch?", includes modeled off leakage/pulldown":"")},read:()=>pinCurrent(pin)};
        }
        if(m[1]==="I"){
            requireCondition(scalar&&(n===2||isSwitch||type==="RailElm"),"Ambiguous multi-terminal current; use I(elementId.pin)");
            return {meta:{signal,unit:"A",direction:isSwitch?"native switch branch current, not total terminal current; use I(id.pin) for leakage-aware pin current":"native element reference direction; consult element convention"},read:()=>e.getCurrent()};
        }
        requireCondition(!e.isRemovableWire(),"Power is not supported for wires");
        if(scalar&&n===2)return {meta:{signal,unit:"W",direction:"native element power convention"},read:()=>e.getPower()};
        requireCondition(scalar&&reviewedPinTypes.includes(type)&&n>0,"External terminal power not reviewed for "+type);
        return {meta:{signal,unit:"W",direction:"net power entering modeled external terminals, sum V(pin)*I_into(pin); ideal/internal supplies are not included"},read:()=>{
            let power=0;for(let pin=0;pin<n;pin++)power+=voltage({elm:e,pin})*pinCurrent(pin);return power;
        }};
    }
    private readers(signals:string[]){
        requireCondition(Array.isArray(signals)&&signals.length>=1&&signals.length<=16&&new Set(signals).size===signals.length,"Expected 1..16 distinct signals");
        return signals.map(s=>this.signalReader(s));
    }
    readSignals(signals:string[]){
        const readers=this.readers(signals),s=this.status();
        const valid=!s.analysisPending&&!s.error&&!this.app.sim.needsStamp&&!this.app.consoleExceptionOccurred&&(s.time??0)>0;
        return {time:s.time,valid,source:"latest_accepted_state",signals:readers.map(r=>{let value:number|null=null;if(valid)try{value=numberOrNull(r.read());}catch{}return {...r.meta,value,valid:value!==null};}),error:s.error};
    }
    resetSimulation(dcOperatingPoint=false){
        this.editable();
        requireCondition(typeof dcOperatingPoint==="boolean","Invalid dcOperatingPoint");
        this.app.setSimRunning(false);this.app.setStopElm(null,null);
        const old=this.app.autoDCOnReset;this.app.autoDCOnReset=dcOperatingPoint;
        try{this.app.dcAnalysisFlag=false;this.app.resetAction();}
        finally{this.app.autoDCOnReset=old;this.app.setSimRunning(false);}
        return {...this.status(),state:"native_reset",dcOperatingPoint};
    }
    async simulateTransient(options:{duration:number;signals:string[];start?:"reset"|"continue";timeoutMs?:number;maxTimeStep?:number;maxSamples?:number;measurements?:Measurement[];mode?:RunMode}){
        this.editable();
        requireCondition(options&&typeof options==="object","Missing transient options");
        const {duration,signals,start="continue",timeoutMs=60000,maxTimeStep,maxSamples=250000,measurements=[],mode="interactive"}=options;
        requireCondition(mode==="interactive"||mode==="fast","mode must be interactive or fast");
        requireCondition(start==="continue"||start==="reset","start must be reset or continue");
        requireCondition(Number.isFinite(duration)&&duration>0&&duration<=60,"duration must be >0 and <=60 simulated seconds");
        requireCondition(Number.isFinite(timeoutMs)&&timeoutMs>=100&&timeoutMs<=300000,"timeoutMs must be 100..300000");
        requireCondition(maxTimeStep===undefined||Number.isFinite(maxTimeStep)&&maxTimeStep>=1e-12&&maxTimeStep<=1&&(!this.app.sim.adjustTimeStep||maxTimeStep>=this.app.sim.minTimeStep),"Invalid maxTimeStep (1 ps..1 s and >= adaptive minimum)");
        requireCondition(Number.isInteger(maxSamples)&&maxSamples>=2&&maxSamples<=1_000_000,"maxSamples must be 2..1000000");
        const readers=this.readers(signals);
        const queries=validateMeasurements(measurements,signals);
        requireCondition((signals.length+1)*maxSamples*8<=32*1024*1024,"Waveform capacity exceeds 32 MiB; lower maxSamples or signal count");
        requireCondition(this.app.elmList.length>0,"Empty circuit");
        if(start==="reset")this.resetSimulation(false);
        this.app.setSimRunning(false);
        if(maxTimeStep!==undefined&&maxTimeStep!==this.app.sim.maxTimeStep){
            // Explicit requested solver setting persists, so later runs use the same resolution.
            this.app.sim.maxTimeStep=maxTimeStep;this.app.sim.timeStep=maxTimeStep;this.app.needAnalyze();
        }
        const t0=this.app.sim.t,target=t0+duration;
        requireCondition(Number.isFinite(t0)&&target>t0,"Invalid simulation start/target");
        const run=new WaveRun("run_"+this.nextRun++,t0,target,readers.map(r=>r.meta),maxSamples);
        const began=performance.now(),wallBegan=Date.now(),profile=makeRunProfile(mode);
        const elapsedWall=()=>Math.max(performance.now()-began,Date.now()-wallBegan);
        const deadlineExceeded=()=>elapsedWall()>=timeoutMs;
        const channel=mode==="fast"?new MessageChannel():null;
        let wake:(()=>void)|null=null;
        if(channel)channel.port1.onmessage=()=>{const w=wake;wake=null;w?.();};
        let hiddenSince=document.hidden?elapsedWall():null;
        profile.visibilityAtStart=document.visibilityState;
        const visibilityChanged=()=>{
            const now=elapsedWall();profile.visibilityChanges++;
            if(hiddenSince!==null){profile.hiddenMs+=Math.max(0,now-hiddenSince);hiddenSince=null;}
            if(document.hidden)hiddenSince=now;
        };
        const yieldBatch=async()=>{
            const at=elapsedWall();
            await new Promise<void>(resolve=>{
                if(channel){wake=resolve;channel.port2.postMessage(0);}
                else setTimeout(resolve,10);
            });
            const wait=Math.max(0,elapsedWall()-at);
            profile.schedulerYields++;profile.schedulerWaitMs+=wait;
            profile.maxSchedulerWaitMs=Math.max(profile.maxSchedulerWaitMs,wait);
            if(wait>=1000)profile.longSchedulerWaits++;
        };
        document.addEventListener("visibilitychange",visibilityChanged);
        let reason="stopped",detail:string|null=null,done=false,nodes:unknown;
        const list=this.app.elmList,componentCount=list.length;
        this.busy=true;
        const stop=(why:string,message:string|null=null)=>{reason=why;detail=message;done=true;this.app.setSimRunning(false);};
        try{
            this.app.agentRunProfile=profile;
            // Hook runs after convergence and stepFinished, not once per UI frame.
            this.app.agentAcceptedStep=()=>{
                try{
                    if(this.app.elmList!==list||list.length!==componentCount||this.app.isEditingContext()||this.app.analyzeFlag||this.app.sim.needsStamp)throw Error("Circuit changed during capture");
                    if(run.count===0)nodes=this.app.sim.nodeList;
                    else if(nodes!==this.app.sim.nodeList)throw Error("Solver topology changed during capture");
                    const t=this.app.sim.t,dt=this.app.sim.timeStep;
                    requireCondition(Number.isFinite(dt)&&dt>0&&Math.abs((t-dt)-run.end)<=Math.max(1e-13,Math.abs(t)*1e-10),"Simulation time reset or discontinuity");
                    run.append(t,readers.map(r=>r.read()));
                    profile.minAcceptedStep=Math.min(profile.minAcceptedStep,dt);profile.maxAcceptedStep=Math.max(profile.maxAcceptedStep,dt);
                    if(t>=target)stop("complete");
                    else if(run.count>=run.capacity)stop("sample_limit","Recorded sample capacity reached");
                    else if(deadlineExceeded())stop("timeout","Wall-time limit reached");
                }catch(e){stop("capture_error",e instanceof Error?e.message:String(e));}
            };
            if(this.app.analyzeFlag)this.app.setStopElm(null,null);
            this.app.setSimRunning(true);
            while(!done){
                if(this.app.stopMessage){reason="solver_error";detail=this.app.stopMessage;break;}
                if(this.app.consoleExceptionOccurred){reason="solver_error";detail="Simulator reported an internal exception";break;}
                if(!this.app.simIsRunning()){reason="stopped";break;}
                if(deadlineExceeded()){reason="timeout";detail="Wall-time limit reached";break;}
                if(mode==="fast"){
                    // Sole owner of fast-run batches. UI interval and scheduled repaints
                    // are prevented from entering the solver while this driver is active.
                    try{this.app.ui.updateCircuit(true);}
                    catch(e){reason="solver_error";detail=e instanceof Error?e.message:String(e);break;}
                    if(done)break;
                    if(this.app.stopMessage||this.app.consoleExceptionOccurred||!this.app.simIsRunning())continue;
                    if(deadlineExceeded()){reason="timeout";detail="Wall-time limit reached";break;}
                }
                await yieldBatch();
            }
            if(this.app.stopMessage){reason="solver_error";detail=this.app.stopMessage;}
            if(this.app.consoleExceptionOccurred){reason="solver_error";detail=detail??"Simulator reported an internal exception";}
        }finally{
            document.removeEventListener("visibilitychange",visibilityChanged);
            if(hiddenSince!==null)profile.hiddenMs+=Math.max(0,elapsedWall()-hiddenSince);
            profile.visibilityAtEnd=document.visibilityState;
            if(channel){channel.port1.onmessage=null;channel.port1.close();channel.port2.close();}
            wake=null;
            this.app.agentAcceptedStep=null;this.app.agentRunProfile=null;
            this.app.setSimRunning(false);this.busy=false;
        }
        this.runs.set(run.id,run);
        while(this.runs.size>3)this.runs.delete(this.runs.keys().next().value!);
        const wallTimeMs=elapsedWall(),measurementStarted=performance.now(),measured=queries.map(q=>run.measure(q));
        const performanceStats=summarizeProfile(profile,run.count,wallTimeMs,performance.now()-measurementStarted);
        return {runId:run.id,reason,targetReached:reason==="complete",detail,startTime:run.start,targetTime:run.target,endTime:run.end,elapsed:run.end-run.start,acceptedSteps:run.count,wallTimeMs,continuation:{remainingSeconds:Math.max(0,target-this.app.sim.t),canContinueLive:["timeout","sample_limit","stopped"].includes(reason)&&!this.app.stopMessage&&!this.app.consoleExceptionOccurred&&!this.app.analyzeFlag&&!this.app.sim.needsStamp&&Math.abs(this.app.sim.t-run.end)<=Math.max(1e-13,Math.abs(run.end)*1e-10),note:"Continue with start:continue and remaining duration only if the same live circuit and solver state are unchanged. New run has its own measurement windows; raw archives are not merged. Not a persistent checkpoint."},performance:performanceStats,signals:run.signals,measurements:measured,rawDataAvailable:run.count>0,retention:"last 3 runs in current browser page",...this.status()};
    }
    private getRun(id:string){
        const r=this.runs.get(id);requireCondition(r,"Unknown or evicted waveform run: "+id);return r;
    }
    measure(runId:string,measurements:Measurement[]){
        const run=this.getRun(runId);
        return {runId,measurements:validateMeasurements(measurements,run.signals.map(s=>s.signal)).map(q=>run.measure(q))};
    }
    getWaveform(runId:string,signals?:string[],window?:[number,number],maxPoints=200,downsample:"none"|"minmax"|"uniform"="minmax"){
        const run=this.getRun(runId),selected=signals??run.signals.map(s=>s.signal);
        requireCondition(Array.isArray(selected)&&selected.length>0&&selected.length<=16&&new Set(selected).size===selected.length,"Invalid waveform signal selection");
        return run.waveform(selected,window,maxPoints,downsample);
    }
    // Wall-clock bounded run of at least duration simulated seconds. Frame batching may overshoot.
    async simulate(duration: number, timeoutMs = 10000) {
        this.editable();
        requireCondition(Number.isFinite(duration) && duration > 0 && duration <= 60, "Invalid simulation duration");
        requireCondition(Number.isFinite(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 60000, "Invalid timeout");
        this.busy = true;
        const start = this.app.sim.t;
        const deadline = performance.now() + timeoutMs;
        let reason = "complete";
        try {
            if (this.app.analyzeFlag) this.app.setStopElm(null, null);
            this.app.setSimRunning(true);
            while (this.app.sim.t - start < duration) {
                if (this.app.stopMessage) { reason = "error"; break; }
                if (!this.app.simIsRunning()) { reason = "stopped"; break; }
                if (performance.now() >= deadline) { reason = "timeout"; break; }
                await new Promise<void>(resolve => setTimeout(resolve, 10));
            }
            if (this.app.stopMessage) reason = "error";
        } finally {
            this.app.setSimRunning(false);
            this.busy = false;
        }
        return {reason, elapsed: this.app.sim.t - start, ...this.status()};
    }
    publicAPI() {
        return {
            version: 10,
            analyzeCircuit:()=>this.analyzeCircuit(),
            patchCircuitAsync:(expectedRevision:string,operations:PatchOperation[],signal?:AbortSignal)=>this.patchCircuitAsync(expectedRevision,operations,signal),
            buildCircuit:(request:BuildRequest,signal?:AbortSignal)=>this.buildCircuit(request,signal),
            saveSnapshot:(name:string,includeXml?:boolean)=>this.saveSnapshot(name,includeXml),
            listSnapshots:()=>this.listSnapshots(),
            diffCircuit:(baseSnapshotId:string,targetSnapshotId?:string)=>this.diffCircuit(baseSnapshotId,targetSnapshotId),
            restoreSnapshot:(snapshotId:string,expectedRevision:string,signal?:AbortSignal)=>this.restoreSnapshot(snapshotId,expectedRevision,signal),
            disconnectLabels:(expectedRevision:string,targets:string[])=>this.disconnectLabels(expectedRevision,targets),
            queryTopology:()=>this.queryTopology(),
            listModels:(family?:string,offset?:number,limit?:number)=>listModels(family,offset,limit),
            getDesign:(options?:Parameters<AgentCircuitAPI["getDesign"]>[0])=>this.getDesign(options),
            patchCircuit:(expectedRevision:string,operations:PatchOperation[])=>this.patchCircuit(expectedRevision,operations),
            status: () => this.status(),
            getCircuit: () => this.app.dumpCircuit(),
            loadCircuit: (text: string,validation?:ValidationMode) => this.loadCircuit(text,validation),
            describeComponents:(types:string[])=>this.describeComponents(types),
            describeExpressionLanguage:(expression?:string)=>describeExpressionLanguage(expression),
            validateCircuit:(text:string,strict?:boolean)=>this.validateCircuit(text,strict),
            addComponentsAsync:(specs:ComponentSpec[],signal?:AbortSignal,expectedRevision?:string)=>this.addComponentsAsync(specs,signal,expectedRevision),
            previewComponents:(specs:ComponentSpec[],signal?:AbortSignal)=>this.previewComponents(specs,signal),
            catalog: () => this.catalog(),
            listComponents: () => this.listComponents(),
            addComponents: (specs: ComponentSpec[]) => this.addComponents(specs),
            updateComponent: (id: string, p: Record<string,ParameterValue>) => this.updateComponent(id, p),
            connect: (pins: Pin[], name: string,expectedRevision?:string) => this.connect(pins, name,expectedRevision),
            simulate: (duration: number, timeoutMs?: number) => this.simulate(duration, timeoutMs),
            pause: () => this.app.setSimRunning(false),
            readSignals:(signals:string[])=>this.readSignals(signals),
            resetSimulation:(dcOperatingPoint?:boolean)=>this.resetSimulation(dcOperatingPoint),
            simulateTransient:(options:Parameters<AgentCircuitAPI["simulateTransient"]>[0])=>this.simulateTransient(options),
            measure:(runId:string,measurements:Measurement[])=>this.measure(runId,measurements),
            getWaveform:(runId:string,signals?:string[],window?:[number,number],maxPoints?:number,downsample?:"none"|"minmax"|"uniform")=>this.getWaveform(runId,signals,window,maxPoints,downsample),
        };
    }
}
