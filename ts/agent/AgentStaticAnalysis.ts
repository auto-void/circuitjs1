// Read-only scalar connectivity approximation from actual native external
// terminal positions, ordinary WireElm, labelKey and explicit GroundElm.
// Never call native wire closure here: it mutates global lists and solver state.
export type StaticTerminal={pin:number;x:number;y:number;z:number;width:number};
export type StaticElement={id:string;uid:string;ref:string;type:string;kind:"device"|"wire"|"label"|"ground"|"unsupported";ports:StaticTerminal[];label?:string;implicitReference?:boolean;dcSource?:{negativePin:number|null;positivePin:number;voltage:number}};
type Endpoint={id:string;uid:string;ref:string;pin:number;kind:StaticElement["kind"]};
export type StaticNet={id:string;ground:boolean;labels:string[];terminals:Endpoint[]};
export type StaticIssue={severity:"error"|"warning"|"info";code:string;message:string;refs:string[];nets:string[]};
export type StaticAnalysis={coverage:"reviewed_scalar"|"partial";nets:StaticNet[];issues:StaticIssue[];omitted:{ref:string;reason:string}[];counts:{errors:number;warnings:number;info:number};issuesTruncated:boolean};
class Union {
    private parent=new Map<string,string>();
    root(k:string):string{
        let p=this.parent.get(k);
        if(p===undefined){this.parent.set(k,k);return k;}
        let r=p;
        while(this.parent.get(r)!==r)r=this.parent.get(r)!;
        while(p!==r){this.parent.set(k,r);k=p;p=this.parent.get(k)!;}
        return r;
    }
    join(a:string,b:string){const x=this.root(a),y=this.root(b);if(x!==y)this.parent.set(y,x);}
}
const coord=(p:StaticTerminal)=>p.x+","+p.y+","+p.z;
const GROUND="$ground";
export function analyzeStatic(elements:StaticElement[]):StaticAnalysis{
    const union=new Union(),omitted:StaticAnalysis["omitted"]=[],issues:StaticIssue[]=[];
    const counts={errors:0,warnings:0,info:0};
    const emit=(severity:StaticIssue["severity"],code:string,message:string,refs:string[],nets:string[])=>{
        if(severity==="error")counts.errors++;else if(severity==="warning")counts.warnings++;else counts.info++;
        const row={severity,code,message,refs:refs.slice(0,100),nets:nets.slice(0,100)};
        if(issues.length<200)issues.push(row);
        else if(severity==="error"){const i=issues.findIndex(x=>x.severity!=="error");if(i>=0)issues[i]=row;}
    };
    const supported:StaticElement[]=[];
    let portCount=0;
    union.root(GROUND);
    for(const e of elements){
        portCount+=e.ports.length;if(portCount>20000)throw Error("Static analysis exceeds 20000 port budget");
        if(e.kind==="unsupported"||e.ports.some(p=>p.width!==1||p.z!==0||!Number.isSafeInteger(p.x)||!Number.isSafeInteger(p.y))||
           (e.kind==="wire"&&e.ports.length!==2)||((e.kind==="ground"||e.kind==="label")&&e.ports.length!==1)){
            omitted.push({ref:e.ref,reason:"Unreviewed connectivity or non-planar/bus/invalid native ports"});continue;
        }
        supported.push(e);
        for(const p of e.ports)union.root(coord(p));
        if(e.kind==="wire")union.join(coord(e.ports[0]),coord(e.ports[1]));
        if(e.kind==="ground")union.join(GROUND,coord(e.ports[0]));
        if(e.kind==="label")union.join("$label:"+e.label,coord(e.ports[0]));
    }
    const byRoot=new Map<string,StaticNet>();
    const groundRoot=union.root(GROUND);
    const getNet=(root:string):StaticNet=>{
        let n=byRoot.get(root);
        if(!n){n={id:root===groundRoot?"gnd":"n"+(byRoot.size+1),ground:root===groundRoot,labels:[],terminals:[]};byRoot.set(root,n);}
        return n;
    };
    const ground=getNet(groundRoot);
    const pinNets=new Map<string,StaticNet>();
    for(const e of supported)for(const p of e.ports){
        const n=getNet(union.root(coord(p)));
        pinNets.set(e.uid+"."+p.pin,n);
        n.terminals.push({id:e.id,uid:e.uid,ref:e.ref,pin:p.pin,kind:e.kind});
        if(e.kind==="label"&&e.label!==undefined&&!n.labels.includes(e.label))n.labels.push(e.label);
    }
    // A source is reviewed only for constant waveform, zero internal
    // resistance and finite amplitude+bias. A reference to solver ground is
    // different from a physical ground symbol on the canvas.
    const constraints=new Map<string,{voltage:number;ref:string}>();
    const implicitRefs=new Set<string>();
    for(const e of supported){
        if(e.implicitReference)for(const p of e.ports){const n=pinNets.get(e.uid+"."+p.pin);if(n)implicitRefs.add(n.id);}
        if(!e.dcSource)continue;
        const c=e.dcSource,a=c.negativePin===null?ground:pinNets.get(e.uid+"."+c.negativePin),b=pinNets.get(e.uid+"."+c.positivePin);
        if(!a||!b||!Number.isFinite(c.voltage))continue;
        const tol=(x:number,y:number)=>1e-9*Math.max(1,Math.abs(x),Math.abs(y));
        if(a===b){
            emit(Math.abs(c.voltage)>tol(c.voltage,0)?"error":"warning","IDEAL_DC_SOURCE_SHORT","Ideal DC source constrains both ends of one net to "+c.voltage+" V difference.",[e.ref],[a.id]);
            continue;
        }
        const forward=a.id<b.id,k=forward?a.id+":"+b.id:b.id+":"+a.id,v=forward?c.voltage:-c.voltage;
        const prev=constraints.get(k);
        if(prev){
            const conflict=Math.abs(prev.voltage-v)>tol(prev.voltage,v);
            emit(conflict?"error":"warning",conflict?"CONFLICTING_IDEAL_DC_SOURCES":"PARALLEL_IDEAL_DC_SOURCES",conflict?"Parallel ideal DC constraints disagree (or have reversed polarity).":"Equal ideal DC constraints may be redundant and cause singular equations.",[prev.ref,e.ref],[a.id,b.id]);
        }else constraints.set(k,{voltage:v,ref:e.ref});
    }
    const hasExplicitGround=ground.terminals.some(t=>t.kind==="ground");
    if(!omitted.length&&supported.some(e=>e.kind==="device")&&!hasExplicitGround&&!implicitRefs.size)
        emit("info","NO_EXPLICIT_REFERENCE","No explicit ground or reviewed implicit-reference source; native analysis may choose a reference. Verify reference paths.",[],[]);
    for(const n of byRoot.values()){
        if(n.ground||implicitRefs.has(n.id))continue;
        const device=n.terminals.filter(t=>t.kind==="device");
        if(device.length===1)emit("warning","DANGLING_PIN_CANDIDATE","Only one reviewed device terminal on this static net; intentional open pins, omitted devices and high-impedance behavior require review.",[device[0].ref],[n.id]);
        else if(device.length===0&&n.terminals.length)emit("info","NO_DEVICE_TERMINAL","Wire/label net has no reviewed device terminals.",[...new Set(n.terminals.map(t=>t.ref))],[n.id]);
    }
    if(omitted.length)emit("info","PARTIAL_CONNECTIVITY","Some native elements or bus ports were omitted; do not infer circuit validity or electrical isolation from this graph.",omitted.map(e=>e.ref),[]);
    return {coverage:omitted.length?"partial":"reviewed_scalar",nets:[...byRoot.values()].filter(n=>n.terminals.length||n.id==="gnd"),issues,omitted,counts,issuesTruncated:issues.length<counts.errors+counts.warnings+counts.info};
}
