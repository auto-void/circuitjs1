import {describe,it,expect} from "vitest";
import {resolveComponentType,resolveStructuredType,specFor,pinNames,checkValue,batchParameterNames,isReviewedGate} from "./AgentComponentKnowledge";
describe("expanded native structured component schema",()=>{
    it("resolves native tags through the shared registry without case folding or expanding the allowlist",()=>{
        const registry=new Map([["as","AnalogSwitchElm"],["ln","LabeledNodeElm"],["r","ResistorElm"],["R","RailElm"],["v","VoltageElm"],["d","DiodeElm"],["ADC","ADCElm"]]);
        for(const [tag,type] of [["as","AnalogSwitchElm"],["ln","LabeledNodeElm"],["r","ResistorElm"],["R","RailElm"],["v","VoltageElm"]])expect(resolveStructuredType(tag,registry)).toBe(type);
        expect(resolveStructuredType("DCVoltageElm",registry)).toBe("DCVoltageElm");expect(resolveStructuredType("ACVoltageElm",registry)).toBe("ACVoltageElm");
        expect(resolveComponentType("d",registry)).toBe("DiodeElm");
        for(const tag of ["d","ADC","AS","constructor"])expect(()=>resolveStructuredType(tag,registry)).toThrow("Unsupported structured component type");
    });
    it("shares reviewed gate rules with dynamic pin roles",()=>{
        for(const type of ["And","Nand","Or","Nor","Xor","Xnor"].map(x=>x+"GateElm")){
            expect(isReviewedGate(type)).toBe(true);
            expect(specFor(type)?.structured).toBe(true);
            expect(pinNames(type,3)).toEqual(["input 0","input 1","input 2","output"]);
            expect(checkValue("gateInputs",0)).not.toBeNull();
            expect(checkValue("gateInputs",8)).toBeNull();
            expect(checkValue("gateInputs",9)).not.toBeNull();
            expect(batchParameterNames(type)).not.toContain("inputCount");
            expect(batchParameterNames(type)).not.toContain("propagationDelay");
        }
    });
    it("uses current-source compliance and inverter native units",()=>{
        expect(specFor("CurrentElm")?.parameters.currentValue.xml).toBe("cu");
        expect(specFor("CurrentElm")?.parameters.maxVoltage.xml).toBe("mv");
        expect(batchParameterNames("CurrentElm")).not.toContain("maxVoltage");
        expect(specFor("InverterElm")?.parameters.slewRate.unit).toBe("V/ns");
        expect(pinNames("LogicOutputElm")).toEqual(["input"]);
    });
});
