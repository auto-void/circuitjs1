import {describe,it,expect} from "vitest";
import {diffDesign,type DesignIndex,type DesignElement} from "./AgentSnapshots";
const e=(uid:string,ref:string,r:string):DesignElement=>({uid,ref,record:{tag:"r",attrs:{agent_uid:uid,agent_ref:ref,r},children:[]}});
const design=(components:DesignElement[]):DesignIndex=>({components,settings:{ts:"1e-6"},auxiliary:[]});
describe("design UID diff",()=>{
    it("distinguishes rename, parameter edit, replacement and order",()=>{
        const a=design([e("A","R1","100"),e("B","R2","200"),e("C","R3","300")]);
        const b=design([e("B","R2","200"),e("A","TOP","150"),e("D","R3","300")]);
        const d=diffDesign(a,b);
        expect(d.counts).toEqual({added:1,removed:1,changed:1});
        expect(d.changed[0].fields).toEqual(["agent_ref","r"]);
        expect(d.componentOrderChanged).toBe(true);
        expect(diffDesign(a,a).equal).toBe(true);
    });
    it("compares native root settings and auxiliary definitions",()=>{
        const a=design([]),b=design([]);
        b.settings.ts="5e-6";b.auxiliary=[{tag:"dm",attrs:{nm:"local"},children:[]}];
        const d=diffDesign(a,b);
        expect(d.settingsChanged).toEqual(["ts"]);expect(d.auxiliaryChanged).toBe(true);expect(d.equal).toBe(false);
    });
});
