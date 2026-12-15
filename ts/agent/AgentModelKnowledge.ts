import { ModelRegistry } from "../ModelRegistry";

// Declarative coverage verified against CircuitXMLDeserializer.readElements,
// native model dump/undump methods, and the named element classes. Reference
// coverage is independent of full model parameter-schema coverage.
export type ModelFamily={
    family:string; definitionTag:string; registryPrefix:string; nameAttribute:string;
    references:readonly {tags:readonly string[];attribute:string}[];
    source:string; missingCode?:string;
};
export const modelFamilies:readonly ModelFamily[]=[
    {family:"diode",definitionTag:"dm",registryPrefix:"diodemodel:",nameAttribute:"nm",references:[{tags:["d","z","LED","Varactor"],attribute:"mo"}],source:"DiodeElm.ts / DiodeModel.ts (LED, Zener, Varactor inherit DiodeElm)",missingCode:"UNKNOWN_DIODE_MODEL"},
    {family:"bjt",definitionTag:"tm",registryPrefix:"transistormodel:",nameAttribute:"nm",references:[{tags:["t"],attribute:"mo"}],source:"TransistorElm.ts / TransistorModel.ts"},
    {family:"fet",definitionTag:"mm",registryPrefix:"mosfetmodel:",nameAttribute:"nm",references:[{tags:["f","j"],attribute:"mo"}],source:"MosfetElm.ts / JfetElm.ts / MosfetModel.ts"},
    {family:"relay",definitionTag:"rlm",registryPrefix:"relaymodel:",nameAttribute:"nm",references:[{tags:["rl"],attribute:"mo"}],source:"RelayElm.ts / RelayModel.ts"},
    {family:"logic",definitionTag:"clm",registryPrefix:"customlogicmodel:",nameAttribute:"nm",references:[{tags:["cl"],attribute:"mo"}],source:"CustomLogicElm.ts / CustomLogicModel.ts"},
    {family:"pinLayout",definitionTag:"plm",registryPrefix:"pinlayout:",nameAttribute:"nm",references:[{tags:["VCVS","VCCS","cl","ADC","DAC","DFlipFlop"],attribute:"pl"}],source:"ChipElm.ts / PinLayoutModel.ts; only source-confirmed tags listed"},
    {family:"subcircuit",definitionTag:"ccm",registryPrefix:"subcircuit:",nameAttribute:"nm",references:[{tags:["cc"],attribute:"mo"}],source:"SubcircuitElm.ts / SubcircuitModel.ts"}
];
export const familyForDefinition=(tag:string)=>modelFamilies.find(f=>f.definitionTag===tag);
export function referencesFor(tag:string){
    return modelFamilies.flatMap(f=>f.references.filter(r=>r.tags.includes(tag)).map(r=>({family:f.family,attribute:r.attribute,definitionTag:f.definitionTag})));
}
export type GlobalModelLookup=(family:ModelFamily,name:string)=>boolean|undefined;
export const lookupGlobalModel:GlobalModelLookup=(family,name)=>ModelRegistry.forStoragePrefix(family.registryPrefix)?.hasGlobal(name);
// Match the native parseStringAttr decoding after DOM parsing, including native
// double-escaped model names. Do not trim or change case of a nonempty name.
export function modelNameFromXml(value:string){
    return value.replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
}
export type ReferenceIssue={severity:"error"|"warning";code:string;message:string;attribute:string;family:string;name:string};
export class ModelReferenceValidator {
    private readonly defined=new Map<string,Set<string>>();
    constructor(private readonly lookup:GlobalModelLookup,private readonly strict:boolean){}
    inspect(el:Element):ReferenceIssue[]{
        const definition=familyForDefinition(el.tagName);
        if(definition){
            const name=modelNameFromXml(el.getAttribute(definition.nameAttribute)??"");
            if(!name.trim()||name.length>8192)return [{severity:"error",code:"INVALID_MODEL_NAME",message:"Model definition requires a nonempty name <=8192 characters",attribute:definition.nameAttribute,family:definition.family,name}];
            let names=this.defined.get(definition.family);
            if(!names){names=new Set();this.defined.set(definition.family,names);}
            names.add(name);
            return [];
        }
        const issues:ReferenceIssue[]=[];
        for(const family of modelFamilies)for(const reference of family.references){
            if(!reference.tags.includes(el.tagName)||!el.hasAttribute(reference.attribute))continue;
            const name=modelNameFromXml(el.getAttribute(reference.attribute)!);
            if(!name.trim()||name.length>8192){issues.push({severity:"error",code:"INVALID_MODEL_NAME",message:"Expected a nonempty model name <=8192 characters",attribute:reference.attribute,family:family.family,name});continue;}
            if(this.defined.get(family.family)?.has(name))continue;
            const found=this.lookup(family,name);
            if(found===true)continue;
            const available=found!==undefined;
            issues.push({severity:available||this.strict?"error":"warning",code:available?(family.missingCode??"UNKNOWN_MODEL_REFERENCE"):"MODEL_REGISTRY_UNAVAILABLE",attribute:reference.attribute,family:family.family,name,
                message:available?"Unknown "+family.family+" model "+name+"; query list_models or define "+family.definitionTag+" before use. Existing local models do not survive replacement.":"Native "+family.family+" registry is not loaded; global reference cannot be verified. Define "+family.definitionTag+" before use or load the native model family first."});
        }
        return issues;
    }
}
export function listModels(family?:string,offset=0,limit=100){
    if(family!==undefined&&!modelFamilies.some(f=>f.family===family))throw Error("Unknown model family: "+family);
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>200)throw Error("Invalid model pagination (offset >=0, limit 1..200)");
    const families=modelFamilies.filter(f=>family===undefined||f.family===family);
    return {scope:"replacement imports use global models plus earlier definitions; current local models must be included in replacement XML",coverage:"source-reviewed explicit top-level references only; definition parameter schemas, omitted/default references, nested models and pin-layout applicability remain partial",
        families:families.map(f=>{
            const registry=ModelRegistry.forStoragePrefix(f.registryPrefix);
            const models=registry?.allModels()??[];
            const rows=models.map(m=>({name:m.name,scope:registry!.isLocal(m)?"local":"global",usableInReplacement:registry!.isGlobal(m)})).sort((a,b)=>a.name.localeCompare(b.name)||a.scope.localeCompare(b.scope));
            return {...f,registryAvailable:registry!==undefined,totalModels:rows.length,offset,models:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
        })};
}
