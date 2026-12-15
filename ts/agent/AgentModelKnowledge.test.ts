import {describe,it,expect} from "vitest";
import {ModelReferenceValidator,modelFamilies,modelNameFromXml,referencesFor} from "./AgentModelKnowledge";

function element(tagName:string,attrs:Record<string,string>):Element{
    return {tagName,getAttribute:(n:string)=>Object.hasOwn(attrs,n)?attrs[n]:null,hasAttribute:(n:string)=>Object.hasOwn(attrs,n)} as unknown as Element;
}
describe("model family reference rules",()=>{
    it("uses family-specific registries, definition order and exact names",()=>{
        const v=new ModelReferenceValidator((f,name)=>f.family==="bjt"&&name==="global",false);
        expect(v.inspect(element("t",{mo:"global"}))).toEqual([]);
        expect(v.inspect(element("d",{mo:"global"}))[0].code).toBe("UNKNOWN_DIODE_MODEL");
        expect(v.inspect(element("f",{mo:"local"}))[0].code).toBe("UNKNOWN_MODEL_REFERENCE");
        expect(v.inspect(element("mm",{nm:"local"}))).toEqual([]);
        expect(v.inspect(element("f",{mo:"local"}))).toEqual([]);
        expect(v.inspect(element("t",{mo:"local"}))[0].code).toBe("UNKNOWN_MODEL_REFERENCE");
        expect(v.inspect(element("f",{mo:"Local"}))[0].code).toBe("UNKNOWN_MODEL_REFERENCE");
    });
    it("reports unavailable lazy registries without inventing availability",()=>{
        const loose=new ModelReferenceValidator(()=>undefined,false),strict=new ModelReferenceValidator(()=>undefined,true);
        expect(loose.inspect(element("cc",{mo:"missing"}))[0]).toMatchObject({code:"MODEL_REGISTRY_UNAVAILABLE",severity:"warning"});
        expect(strict.inspect(element("cc",{mo:"missing"}))[0].severity).toBe("error");
        loose.inspect(element("ccm",{nm:"local"}));
        expect(loose.inspect(element("cc",{mo:"local"}))).toEqual([]);
    });
    it("supports inherited diode and reviewed chip pin-layout references",()=>{
        expect(modelFamilies.length).toBe(7);
        expect(referencesFor("Varactor")).toEqual([{family:"diode",attribute:"mo",definitionTag:"dm"}]);
        expect(referencesFor("cl").map(r=>r.family)).toEqual(["logic","pinLayout"]);
        const v=new ModelReferenceValidator(()=>false,false);
        expect(v.inspect(element("dm",{nm:"  "}))[0].code).toBe("INVALID_MODEL_NAME");
        expect(v.inspect(element("cl",{mo:"",pl:"missing"})).map(x=>x.code)).toEqual(["INVALID_MODEL_NAME","UNKNOWN_MODEL_REFERENCE"]);
        expect(modelNameFromXml("A&amp;B")).toBe("A&B");
        expect(v.inspect(element("r",{mo:"unknown"}))).toEqual([]);
    });
});
