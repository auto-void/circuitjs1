import {describe,it,expect} from "vitest";
import {analyzeStatic,type StaticElement,type StaticTerminal} from "./AgentStaticAnalysis";
const p=(pin:number,x:number,y:number):StaticTerminal=>({pin,x,y,z:0,width:1});
const e=(ref:string,kind:StaticElement["kind"],ports:StaticTerminal[],extra:Partial<StaticElement>={}):StaticElement=>({id:ref,uid:ref,ref,type:kind,kind,ports,...extra});
describe("reviewed scalar static diagnostics",()=>{
    it("joins wire endpoints, equal labels and grounds, not crossings",()=>{
        const r1=e("R1","device",[p(0,0,0),p(1,64,0)]),r2=e("R2","device",[p(0,32,-32),p(1,32,32)]);
        const rows=[r1,r2,e("W1","wire",[p(0,0,0),p(1,64,0)]),e("W2","wire",[p(0,32,-32),p(1,32,32)])];
        const a=analyzeStatic(rows);
        expect(a.nets.filter(n=>!n.ground)).toHaveLength(2);
        expect(a.nets.some(n=>n.terminals.some(t=>t.ref==="R1")&&n.terminals.some(t=>t.ref==="R2"))).toBe(false);
        const b=analyzeStatic([...rows,e("L1","label",[p(0,64,0)],{label:"JOIN"}),e("L2","label",[p(0,32,32)],{label:"JOIN"}),e("G1","ground",[p(0,64,0)])]);
        expect(b.nets.find(n=>n.ground)?.terminals.some(t=>t.ref==="R2")).toBe(true);
    });
    it("detects reversed or inconsistent DC constraints and grounded sources",()=>{
        const a=e("V1","device",[p(0,0,0),p(1,64,0)],{dcSource:{negativePin:0,positivePin:1,voltage:5}});
        const b=e("V2","device",[p(0,64,0),p(1,0,0)],{dcSource:{negativePin:0,positivePin:1,voltage:5}});
        expect(analyzeStatic([a,b]).issues.some(i=>i.code==="CONFLICTING_IDEAL_DC_SOURCES")).toBe(true);
        const short=analyzeStatic([a,e("W1","wire",[p(0,0,0),p(1,64,0)])]);
        expect(short.issues.some(i=>i.code==="IDEAL_DC_SOURCE_SHORT"&&i.severity==="error")).toBe(true);
        expect(analyzeStatic([{...a,dcSource:undefined},b]).counts.errors).toBe(0);
    });
    it("marks partial coverage and keeps dangling pins as candidates",()=>{
        const r=e("R1","device",[p(0,0,0),p(1,64,0)]);
        const u=e("U1","unsupported",[p(0,0,0)]);
        const a=analyzeStatic([r,u]);
        expect(a.coverage).toBe("partial");expect(a.omitted[0].ref).toBe("U1");
        expect(a.issues.some(i=>i.code==="DANGLING_PIN_CANDIDATE"&&i.severity==="warning")).toBe(true);
        expect(a.issues.some(i=>i.code==="NO_EXPLICIT_REFERENCE")).toBe(false);
    });
});
