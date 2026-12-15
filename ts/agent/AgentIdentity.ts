// Non-electrical, top-level Agent identity metadata. No solver dependency.
// Full XML saves preserve it; retain/paste creates new identities; comparison
// dumps omit it so old saved circuits do not become modified merely on inspection.
export const UID_ATTR="agent_uid", REF_ATTR="agent_ref";
export type ElementIdentity={uid:string;ref:string};
export type IdentityElement=object&{getClassName():string};
const identities=new WeakMap<object,Partial<ElementIdentity>>();
export const validUid=(v:unknown):v is string=>typeof v==="string"&&/^u[0-9a-f]{32}$/.test(v);
// Preserve spelling and case; exclude the two existing target namespaces.
export const refRule="1..64 ASCII characters, start with a letter, then letters/digits/underscore; case-sensitive; reserved: e followed by digits and native UID (u + 32 lowercase hex digits)";
export const validRef=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(v)&&!/^e[0-9]+$/.test(v)&&!validUid(v);
function newUid(){return "u"+Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,"0")).join("");}
export function restoreIdentity(elm:object,uid:unknown,ref:unknown,preserve:boolean){
    if(!preserve){identities.delete(elm);return;}
    identities.set(elm,{...(validUid(uid)?{uid}:{}),...(validRef(ref)?{ref}:{})});
}
export function ensureIdentities(elements:readonly IdentityElement[]){
    const uids=new Set<string>(),refs=new Set<string>();
    // Reserve all valid existing names before allocating missing ones. Native
    // permissive load resolves duplicates first-wins without changing unrelated refs.
    for(const e of elements){
        const old=identities.get(e)??{};
        const uid=validUid(old.uid)&&!uids.has(old.uid)?old.uid:undefined;
        const ref=validRef(old.ref)&&!refs.has(old.ref)?old.ref:undefined;
        if(uid)uids.add(uid);if(ref)refs.add(ref);
        identities.set(e,{uid,ref});
    }
    const next=new Map<string,number>();
    for(const e of elements){
        const old=identities.get(e)!;
        if(!old.uid){
            let uid:string;do{uid=newUid();}while(uids.has(uid));
            old.uid=uid;uids.add(uid);
        }
        if(!old.ref){
            const stem=e.getClassName().replace(/Elm$/,"").toUpperCase().replace(/[^A-Z0-9_]/g,"_").slice(0,45);
            const prefix=/^[A-Z]/.test(stem)?stem:"ELEMENT";
            let n=next.get(prefix)??1;
            while(refs.has(prefix+"_"+n))n++;
            old.ref=prefix+"_"+n;next.set(prefix,n+1);refs.add(old.ref);
        }
    }
}
export function identityOf(elm:object):ElementIdentity{
    const found=identities.get(elm);
    if(!found?.uid||!found.ref)throw Error("Element identity has not been initialized");
    return {uid:found.uid,ref:found.ref};
}
export function setElementRef(elm:object,ref:string){
    if(!validRef(ref))throw Error("Invalid component ref: "+refRule);
    const old=identityOf(elm);identities.set(elm,{...old,ref});
}
