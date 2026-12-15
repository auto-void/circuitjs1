import {describe,it,expect} from "vitest";
import {planPlacements,planNetLabels,type BuildPort} from "./AgentBuild";
const port=(ref:string,pin:number,x:number,y:number,isGround=false):BuildPort=>({ref,pin,x,y,z:0,width:1,isGround});
describe("structured scalar net compiler",()=>{
    it("allocates a deterministic spaced grid and preserves explicit placement",()=>{
        const p=planPlacements([{ref:"R1",type:"ResistorElm"},{ref:"R2",type:"ResistorElm",placement:{x:0,y:0,x2:64,y2:0}}]);
        expect(p[0].placement).toEqual({x:64,y:96,x2:160,y2:96});
        expect(p[1].placement.x).toBe(0);
        expect(()=>planPlacements([{ref:"R1",type:"ResistorElm"},{ref:"R1",type:"ResistorElm"}])).toThrow("Duplicate component ref at index 1: R1");
    });
    it("accepts case-sensitive refs and reports invalid and duplicate refs separately",()=>{
        const comps=planPlacements([{ref:"Cout",type:"c"},{ref:"COUT",type:"CapacitorElm"}]);
        expect(comps.map(c=>c.ref)).toEqual(["Cout","COUT"]);
        expect(()=>planPlacements([{ref:"e12",type:"r"}])).toThrow("Invalid component ref at index 0");
        expect(()=>planPlacements([{ref:"Cout",type:"c"},{ref:"Cout",type:"c"}])).toThrow("Duplicate component ref at index 1: Cout");
        expect(planNetLabels([port("Cout",0,0,0),port("COUT",0,32,0)],[{name:"OUT",pins:[{ref:"Cout",pin:0},{ref:"COUT",pin:0}]}])).toHaveLength(2);
    });
    it("rejects ambiguous coincident connections, unknown pins and multiple assignments",()=>{
        const ports=[port("R1",0,64,64),port("R2",0,64,64)];
        const n={name:"OUT",pins:[{ref:"R1",pin:0},{ref:"R2",pin:0}]};
        expect(planNetLabels(ports,[n])).toHaveLength(1);
        expect(()=>planNetLabels(ports,[{name:"OUT",pins:[{ref:"R1",pin:0}]}])).toThrow("Coincident");
        expect(()=>planNetLabels(ports,[n,{name:"OTHER",pins:[{ref:"R1",pin:0}]}])).toThrow("more than once");
        expect(()=>planNetLabels(ports,[{name:"OUT",pins:[{ref:"R2",pin:99}]}])).toThrow("Unknown pin");
    });
    it("refuses incompatible ground nets and bus pins",()=>{
        const p=[port("G1",0,0,0,true),port("G2",0,32,0,true)];
        expect(()=>planNetLabels(p,[{name:"GND1",pins:[{ref:"G1",pin:0}]},{name:"GND2",pins:[{ref:"G2",pin:0}]}])).toThrow("globally connected");
        expect(()=>planNetLabels([{...p[0],width:2}],[])).toThrow("scalar");
    });
});
