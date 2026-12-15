import {describe,it,expect} from "vitest";
import {specFor,pinNames,checkValue,batchParameterNames,isReviewedGate} from "./AgentComponentKnowledge";
describe("expanded native structured component schema",()=>{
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
