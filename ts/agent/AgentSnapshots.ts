import {UID_ATTR,REF_ATTR,validUid,validRef} from "./AgentIdentity";

// Canonical native design representation. Element order, auxiliary model
// definitions and nested children are significant; attribute order is not.
// Native design dump omits dumpXmlState; some components serialize operating
// settings in dumpXml, so this is not a claim of perfect state independence.
export type NativeRecord={tag:string;attrs:Record<string,string>;children:NativeChild[]};
type NativeChild=NativeRecord|string;
export type DesignElement={uid:string;ref:string;record:NativeRecord};
export type DesignIndex={settings:Record<string,string>;components:DesignElement[];auxiliary:NativeRecord[]};
export type DesignDelta={
    equal:boolean;added:{uid:string;ref:string;tag:string}[];removed:{uid:string;ref:string;tag:string}[];
    changed:{uid:string;beforeRef:string;afterRef:string;fields:string[]}[];
    settingsChanged:string[];auxiliaryChanged:boolean;componentOrderChanged:boolean;
    counts:{added:number;removed:number;changed:number};truncated:boolean;
};
const LIMIT=200;
function attrsOf(el:Element):Record<string,string>{
    return Object.fromEntries(Array.from(el.attributes).map(a=>[a.name,a.value]).sort(([a],[b])=>a.localeCompare(b)));
}
function canonical(el:Element,depth=0):NativeRecord{
    if(depth>64)throw Error("Design XML nesting exceeds 64 levels");
    const children:NativeChild[]=[];
    for(const n of Array.from(el.childNodes)){
        if(n.nodeType===1)children.push(canonical(n as Element,depth+1));
        else if((n.nodeType===3||n.nodeType===4)&&n.nodeValue?.trim())children.push(n.nodeValue.trim());
    }
    return {tag:el.tagName,attrs:attrsOf(el),children};
}
export function indexDesign(xml:string):DesignIndex{
    if(typeof xml!=="string"||xml.length>2_000_000||/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error("Invalid native design XML");
    const doc=new DOMParser().parseFromString(xml,"text/xml"),root=doc.documentElement;
    if(root.tagName!=="cir"||doc.getElementsByTagName("parsererror").length)throw Error("Invalid design root");
    const components:DesignElement[]=[],auxiliary:NativeRecord[]=[],uids=new Set<string>(),refs=new Set<string>();
    if(root.children.length>10000)throw Error("Design exceeds 10000 direct children");
    for(const el of Array.from(root.children)){
        const record=canonical(el),uid=el.getAttribute(UID_ATTR),ref=el.getAttribute(REF_ATTR);
        if(uid===null&&ref===null){auxiliary.push(record);continue;}
        if(!validUid(uid)||!validRef(ref)||uids.has(uid)||refs.has(ref))throw Error("Invalid or duplicate native design identity");
        uids.add(uid);refs.add(ref);components.push({uid,ref,record});
    }
    return {settings:attrsOf(root),components,auxiliary};
}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function changedKeys(a:Record<string,string>,b:Record<string,string>):string[]{
    return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>a[k]!==b[k]).sort();
}
export function diffDesign(a:DesignIndex,b:DesignIndex):DesignDelta{
    const old=new Map(a.components.map(e=>[e.uid,e])),next=new Map(b.components.map(e=>[e.uid,e]));
    const added:DesignDelta["added"]=[],removed:DesignDelta["removed"]=[],changed:DesignDelta["changed"]=[];
    for(const e of a.components){
        const n=next.get(e.uid);
        if(!n){removed.push({uid:e.uid,ref:e.ref,tag:e.record.tag});continue;}
        const fields=changedKeys(e.record.attrs,n.record.attrs);
        if(e.record.tag!==n.record.tag)fields.push("$type");
        if(!same(e.record.children,n.record.children))fields.push("$children");
        if(fields.length)changed.push({uid:e.uid,beforeRef:e.ref,afterRef:n.ref,fields});
    }
    for(const e of b.components)if(!old.has(e.uid))added.push({uid:e.uid,ref:e.ref,tag:e.record.tag});
    const settingsChanged=changedKeys(a.settings,b.settings),auxiliaryChanged=!same(a.auxiliary,b.auxiliary);
    const componentOrderChanged=!same(a.components.filter(e=>next.has(e.uid)).map(e=>e.uid),b.components.filter(e=>old.has(e.uid)).map(e=>e.uid));
    const counts={added:added.length,removed:removed.length,changed:changed.length};
    return {equal:!counts.added&&!counts.removed&&!counts.changed&&!settingsChanged.length&&!auxiliaryChanged&&!componentOrderChanged,
        added:added.slice(0,LIMIT),removed:removed.slice(0,LIMIT),changed:changed.slice(0,LIMIT),settingsChanged,auxiliaryChanged,componentOrderChanged,counts,
        truncated:added.length>LIMIT||removed.length>LIMIT||changed.length>LIMIT};
}
export type Snapshot={snapshotId:string;name:string;createdAt:string;revision:string;xml:string;designXml:string;componentCount:number};
export type SnapshotSummary=Omit<Snapshot,"xml"|"designXml">&{characters:number};
export const summarizeSnapshot=(s:Snapshot):SnapshotSummary=>({snapshotId:s.snapshotId,name:s.name,createdAt:s.createdAt,revision:s.revision,componentCount:s.componentCount,characters:s.xml.length+s.designXml.length});
export class SnapshotStore{
    private readonly entries=new Map<string,Snapshot>();
    private next=1;
    save(name:string,revision:string,xml:string,designXml:string):{snapshot:SnapshotSummary;evicted:string[]}{
        if(typeof name!=="string"||!name.trim()||name.length>120)throw Error("Snapshot name must be 1..120 characters");
        if(xml.length>2_000_000||designXml.length>2_000_000)throw Error("Snapshot XML exceeds 2 MB per representation");
        const index=indexDesign(designXml);
        const s:Snapshot={snapshotId:"snapshot_"+this.next++,name,createdAt:new Date().toISOString(),revision,xml,designXml,componentCount:index.components.length};
        const evicted:string[]=[];
        while(this.entries.size>=8||[...this.entries.values()].reduce((n,v)=>n+v.xml.length+v.designXml.length,0)+xml.length+designXml.length>8_000_000){
            const first=this.entries.keys().next().value;
            if(first===undefined)throw Error("Snapshot exceeds storage budget");
            this.entries.delete(first);evicted.push(first);
        }
        this.entries.set(s.snapshotId,s);
        return {snapshot:summarizeSnapshot(s),evicted};
    }
    get(id:string):Snapshot{
        const s=this.entries.get(id);if(!s)throw Error("Unknown or evicted snapshot: "+id);return s;
    }
    list():SnapshotSummary[]{return [...this.entries.values()].map(summarizeSnapshot);}
}
