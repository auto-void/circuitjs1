import {describe,it,expect} from "vitest";
import {ensureIdentities,identityOf,restoreIdentity,setElementRef,validUid,validRef} from "./AgentIdentity";
const elm=()=>({getClassName:()=>"ResistorElm"});
describe("persistent component identity",()=>{
    it("preserves full-load identities and gives copied elements new identities",()=>{
        const a=elm(),b=elm(),c=elm();ensureIdentities([a]);
        const i=identityOf(a);expect(validUid(i.uid)).toBe(true);expect(validRef(i.ref)).toBe(true);
        restoreIdentity(b,i.uid,i.ref,true);ensureIdentities([b]);expect(identityOf(b)).toEqual(i);
        restoreIdentity(c,i.uid,i.ref,false);ensureIdentities([b,c]);expect(identityOf(c).uid).not.toBe(i.uid);expect(identityOf(c).ref).not.toBe(i.ref);
    });
    it("preserves mixed-case refs without overlapping native target namespaces",()=>{
        const a=elm(),b=elm();ensureIdentities([a,b]);const old=identityOf(a);
        setElementRef(a,"Cout");setElementRef(b,"COUT");ensureIdentities([a,b]);
        expect(identityOf(a)).toEqual({...old,ref:"Cout"});expect(identityOf(b).ref).toBe("COUT");
        for(const value of ["e1","e0002","u"+"a".repeat(32),"1R","A-B","a b","A".repeat(65),""])expect(validRef(value)).toBe(false);
        expect(validRef("a"+"9".repeat(63))).toBe(true);expect(validRef("E1")).toBe(true);
        const restored=elm();restoreIdentity(restored,old.uid,"Cout",true);ensureIdentities([restored]);expect(identityOf(restored)).toEqual(identityOf(a));
    });
    it("reserves existing names before generating and repairs duplicates",()=>{
        const a=elm(),b=elm(),c=elm();
        const uid="u00000000000000000000000000000001";
        restoreIdentity(b,uid,"RESISTOR_1",true);restoreIdentity(c,uid,"RESISTOR_1",true);
        ensureIdentities([a,b,c]);
        const all=[a,b,c].map(identityOf);
        expect(all[1]).toEqual({uid,ref:"RESISTOR_1"});expect(new Set(all.map(x=>x.uid)).size).toBe(3);expect(new Set(all.map(x=>x.ref)).size).toBe(3);
        setElementRef(b,"R_TOP");ensureIdentities([a,b,c]);expect(identityOf(b)).toEqual({uid,ref:"R_TOP"});
        expect(()=>setElementRef(b,"e1")).toThrow();
    });
});
