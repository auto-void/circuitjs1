import { ExprParser } from "../Expr";
import {UID_ATTR,REF_ATTR,validUid,validRef} from "./AgentIdentity";
import { ModelReferenceValidator,lookupGlobalModel,referencesFor,type GlobalModelLookup } from "./AgentModelKnowledge";

// Curated from the native serializers, pin geometry and stamp/doStep methods.
// No guessing about unreviewed element classes. Structured editing is a separate,
// explicit allowlist; knowing an XML attribute does not imply it is safe to edit.
export type ParameterValue=number|string|boolean;
type Rule="finite"|"positive"|"nonnegative"|"integer"|"waveform"|"fraction"|"inputs"|"gateInputs"|"label"|"expression"|"boolean"|"string";
type Field={xml:string;rule:Rule;unit?:string;property?:string;flag?:number;createOnly?:boolean;note?:string};
type Spec={xml:string;pins:string[];parameters:Record<string,Field>;extra?:Record<string,Rule>;behavior:string;structured:boolean;source:string};
const f=(xml:string,rule:Rule,unit?:string,property?:string,note?:string):Field=>({xml,rule,unit,property,note});
const passivePins=["terminal 0","terminal 1"];
const voltageFields={maxVoltage:f("maxv","finite","V",undefined,"Peak amplitude (DC: value before bias)"),frequency:f("fr","positive","Hz"),bias:f("bias","finite","V"),phaseShift:f("phaseShift","finite","rad"),dutyCycle:f("dutyCycle","fraction","fraction"),riseTime:f("riseTime","nonnegative","s"),internalResistance:f("ir","nonnegative","ohm"),waveform:f("wf","waveform",undefined,undefined,"0 DC, 1 sine, 2 square, 3 triangle, 4 sawtooth, 5 pulse, 6 noise")};
const switchFields={onResistance:f("ron","positive","ohm","r_on"),offResistance:f("roff","positive","ohm","r_off"),threshold:f("th","finite","V"),inverted:{xml:"f",rule:"boolean",flag:1,note:"Flag bit 1; reverses control polarity"} as Field,pulldown:{xml:"f",rule:"boolean",flag:2,note:"Flag bit 2; native pulldown behavior instead of finite off resistance"} as Field};
const expressionFields={inputCount:{...f("ic","inputs",undefined,undefined,"0..8 input pins; creation only, changing count changes geometry"),createOnly:true},expression:f("ex","expression",undefined,"exprString","Native expression parser; use describe_expression_language")};
const gateTypes=["AndGateElm","NandGateElm","OrGateElm","NorGateElm","XorGateElm","XnorGateElm"];
export const isReviewedGate=(type:string)=>gateTypes.includes(type);
const gateFields:Record<string,Field>={
    inputCount:{...f("in","gateInputs",undefined,undefined,"1..8; creation only"),createOnly:true},
    highVoltage:f("hi","positive","V"),propagationDelay:f("pd","nonnegative","s"),
    schmitt:{xml:"f",rule:"boolean",flag:2,note:"Native Schmitt input thresholds"}
};
const gateSpecs:Record<string,Spec>=Object.fromEntries(gateTypes.map((type):[string,Spec]=>[type,{
    xml:type.replace("GateElm",""),pins:[],parameters:gateFields,extra:{o:"finite"},
    behavior:"Inputs 0..inputCount-1, output pin inputCount. Native ground-referenced output, high voltage in V, propagation delay in seconds; zero delay is native instant mode. XOR is parity. Read native pin geometry. Imported flags may invert inputs.",
    structured:true,source:"GateElm.ts"
}]));
const chipExtras:Record<string,Rule>={bi:"integer",hv:"finite",bo:"integer",pl:"string"};
export const specs:Record<string,Spec>={
    ...gateSpecs,
    CurrentElm:{xml:"i",pins:passivePins,parameters:{currentValue:f("cu","finite","A"),maxVoltage:f("mv","nonnegative","V",undefined,"0 unlimited; positive enables native smooth compliance")},behavior:"Current direction pin 0 to pin 1. Source may be broken if no current path. Compliance uses nonlinear solver.",structured:true,source:"CurrentElm.ts"},
    InverterElm:{xml:"I",pins:["input","output"],parameters:{highVoltage:f("hi","positive","V"),slewRate:f("sl","positive","V/ns",undefined,"Native V/ns, not V/s")},behavior:"Input above half highVoltage yields low output; otherwise high. Ground-referenced output.",structured:true,source:"InverterElm.ts"},
    LogicOutputElm:{xml:"M",pins:["input"],parameters:{threshold:f("th","finite","V"),pulldown:{xml:"f",rule:"boolean",flag:4}},behavior:"Logic indicator, not a voltage driver. Optional native pulldown. Threshold selects binary displayed state.",structured:true,source:"LogicOutputElm.ts"},
    ResistorElm:{xml:"r",pins:passivePins,parameters:{resistance:f("r","positive","ohm")},behavior:"Current positive from pin 0 to 1.",structured:true,source:"ResistorElm.ts"},
    CapacitorElm:{xml:"c",pins:passivePins,parameters:{capacitance:f("c","positive","F"),seriesResistance:f("sr","nonnegative","ohm"),initialVoltage:f("iv","finite","V")},extra:{vd:"finite"},behavior:"iv is reset voltage, vd is saved dynamic voltage; f bit 2 selects backward Euler. Changing iv does not reset present state.",structured:true,source:"CapacitorElm.ts"},
    InductorElm:{xml:"l",pins:passivePins,parameters:{inductance:f("l","positive","H"),seriesResistance:f("sr","nonnegative","ohm"),initialCurrent:f("ic","finite","A")},extra:{i:"finite",isat:"nonnegative"},behavior:"ic is reset current, i is saved state; isat is saturation current (0 disables). Changing ic does not reset present state.",structured:true,source:"InductorElm.ts"},
    VoltageElm:{xml:"v",pins:["negative","positive"],parameters:voltageFields,behavior:"V(1)-V(0)=waveform+bias for ideal source; maxVoltage is peak, not peak-to-peak. Explicit frequency changes reset phase origin. XML wf=7 is native variable source, not enabled for structured editing.",structured:true,source:"VoltageElm.ts"},
    DCVoltageElm:{xml:"v",pins:["negative","positive"],parameters:{maxVoltage:voltageFields.maxVoltage,bias:voltageFields.bias,internalResistance:voltageFields.internalResistance},behavior:"DC source, positive pin 1. XML roundtrip may report VoltageElm.",structured:true,source:"DCVoltageElm.ts / VoltageElm.ts"},
    ACVoltageElm:{xml:"v",pins:["negative","positive"],parameters:voltageFields,behavior:"Sine by default; amplitude is peak. Specify frequency and amplitude explicitly.",structured:true,source:"ACVoltageElm.ts / VoltageElm.ts"},
    RailElm:{xml:"R",pins:["output relative to ground"],parameters:voltageFields,behavior:"Only one electrical terminal at x,y, other endpoint is symbol position. Internal reference is solver ground.",structured:true,source:"RailElm.ts / VoltageElm.ts"},
    AnalogSwitchElm:{xml:"as",pins:["switch terminal 0","switch terminal 1","control"],parameters:switchFields,behavior:"Normally on when control >= threshold (unless inverted). Control pin is offset from midpoint; read actual coordinates, not guessed endpoints. f bits 1 invert, 2 pulldown, 4/8/16 geometry flips.",structured:true,source:"AnalogSwitchElm.ts"},
    AnalogSwitch2Elm:{xml:"as2",pins:["COM","HIGH throw","LOW throw","control"],parameters:switchFields,behavior:"Without invert: control >= threshold connects 0 to 1; lower connects 0 to 2. Invert swaps throws. f bit 2 enables native pulldown behavior.",structured:true,source:"AnalogSwitch2Elm.ts / AnalogSwitchElm.ts"},
    OpAmpElm:{xml:"a",pins:["inverting (-)","non-inverting (+)","output"],parameters:{maxOut:f("ma","finite","V"),minOut:f("mi","finite","V"),gain:f("ga","positive","V/V")},extra:{vd:"finite"},behavior:"Output limited between minOut and maxOut; gain positive. Pin 0 is minus and pin 1 plus, regardless of symbol orientation.",structured:true,source:"OpAmpElm.ts"},
    ComparatorElm:{xml:"Comparator",pins:["inverting (-)","non-inverting (+)","open collector output"],parameters:{},behavior:"Open-collector model: pulls output low when V+ < V-; otherwise releases output. Provide external pull-up resistor to desired logic rail; does NOT source a high voltage. f bit 2 small, 4 swaps drawing of input pins.",structured:true,source:"ComparatorElm.ts / CompositeElm.ts"},
    VCVSElm:{xml:"VCVS",pins:[],parameters:expressionFields,extra:chipExtras,behavior:"Inputs 0..ic-1 correspond to a,b,...; pin ic=V+, pin ic+1=V-. V(positive)-V(negative)=expression. Native chip geometry; inspect actual ports after construction. inputCount creation only.",structured:true,source:"VCVSElm.ts / VCCSElm.ts / ChipElm.ts"},
    VCCSElm:{xml:"VCCS",pins:[],parameters:expressionFields,extra:chipExtras,behavior:"Inputs 0..ic-1 correspond to a,b,...; final two pins are current output pair. Read actual ports; do not infer current polarity from drawing. inputCount creation only.",structured:true,source:"VCCSElm.ts / ChipElm.ts"},
    LabeledNodeElm:{xml:"ln",pins:["scalar net terminal"],parameters:{label:f("te","label",undefined,"text")},behavior:"te is the label, not t/name/la. Equal scalar label names electrically join across top-level circuit. x2,y2 is label drawing endpoint.",structured:true,source:"LabeledNodeElm.ts"},
    GroundElm:{xml:"g",pins:["ground"],parameters:{},behavior:"One electrical terminal at first endpoint, tied to solver ground.",structured:true,source:"GroundElm.ts"},
    WireElm:{xml:"w",pins:passivePins,parameters:{},behavior:"Connects endpoints electrically. Do not assume a crossing is a junction.",structured:true,source:"WireElm.ts"},
    DiodeElm:{xml:"d",pins:["anode","cathode"],parameters:{modelName:f("mo","string",undefined,"modelName")},behavior:"Model name must exist in simulator or preceding dm definition. f=2 is the legacy model flag; XML mo selects model. Model editing is not exposed as structured mutation.",structured:false,source:"DiodeElm.ts / DiodeModel.ts"},
    TextElm:{xml:"x",pins:[],parameters:{text:f("te","string"),size:f("si","positive"),color:f("co","string")},behavior:"Annotation only. XML si font size, te text; no electrical pins.",structured:false,source:"TextElm.ts"}
};
export const structuredRules=Object.fromEntries(Object.entries(specs).filter(([,s])=>s.structured).map(([k,s])=>[k,Object.fromEntries(Object.entries(s.parameters).map(([n,p])=>[n,p.rule]))]));
export function specFor(type:string):Spec|undefined{return Object.hasOwn(specs,type)?specs[type]:undefined;}
// Case-sensitive native registry lookup, not a separate list of aliases. Explicit
// reviewed class names win (e.g. ACVoltageElm and DCVoltageElm share XML v).
export function resolveComponentType(type:string,registry:ReadonlyMap<string,string>):string{
    return specFor(type)?type:registry.get(type)??type;
}
export function resolveStructuredType(type:string,registry:ReadonlyMap<string,string>):string{
    const canonical=resolveComponentType(type,registry);
    if(!specFor(canonical)?.structured)throw Error("Unsupported structured component type: "+type+"; use describe_component (structured:true)");
    return canonical;
}
export function pinNames(type:string,inputCount?:number):string[]{
    if(type==="VCVSElm"||type==="VCCSElm"){
        const n=inputCount??2;
        if(!Number.isInteger(n)||n<0||n>8)return [];
        return [...Array.from({length:n},(_,i)=>String.fromCharCode(97+i)),...(type==="VCVSElm"?["V+","V-"]:["current output 0","current output 1"])];
    }
    if(isReviewedGate(type)){
        const n=inputCount??2;
        if(!Number.isInteger(n)||n<1||n>8)return [];
        return [...Array.from({length:n},(_,i)=>"input "+i),"output"];
    }
    return specFor(type)?.pins??[];
}
// Shared parameter mutation classification: only direct, non-geometric numeric
// property writes are admitted to the first transactional batch slice. Custom
// setter, source-phase, flags, string, and node-allocation changes remain on
// the existing single-component path until their rollback contract is reviewed.
export function batchParameterNames(type:string):string[]{
    const spec=specFor(type);
    if(!spec?.structured)return [];
    const special=new Set(["inputCount","inductance","expression","frequency","phaseShift","waveform","internalResistance","seriesResistance"]);
    if(type==="CurrentElm")special.add("maxVoltage");
    if(isReviewedGate(type)){special.add("propagationDelay");special.add("highVoltage");}
    return Object.entries(spec.parameters).filter(([name,field])=>field.flag===undefined&&!field.createOnly&&!special.has(name)&&["finite","positive","nonnegative","fraction","integer"].includes(field.rule)).map(([name])=>name);
}
export function componentModelReferences(type:string){
    const spec=specFor(type);
    return referencesFor(spec?.xml??type);
}
export function parameterValue(elm:any,name:string,field:Field):ParameterValue|null{
    if(field.flag!==undefined)return Boolean(elm.flags&field.flag);
    const value=elm[field.property??name];
    return typeof value==="number"?(Number.isFinite(value)?value:null):typeof value==="string"||typeof value==="boolean"?value:null;
}
export function expressionError(text:unknown):string|null{
    if(typeof text!=="string"||text.trim().length===0||text.length>8192)return "Expected nonempty expression up to 8192 characters";
    try{const p=new ExprParser(text);p.parseExpression();return p.gotError();}catch(e){return e instanceof Error?e.message:String(e);}
}
export function checkValue(rule:Rule,value:unknown):string|null{
    if(rule==="expression")return expressionError(value);
    if(rule==="boolean")return typeof value==="boolean"?null:"Expected boolean";
    if(rule==="label")return typeof value==="string"&&/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value)?null:"Expected scalar identifier (letters, digits, underscore)";
    if(rule==="string")return typeof value==="string"&&value.length<=8192?null:"Expected string <=8192 characters";
    if(typeof value!=="number"||!Number.isFinite(value))return "Expected finite number in SI units";
    if(rule==="positive"&&value<=0)return "Must be positive";
    if(rule==="nonnegative"&&value<0)return "Must be nonnegative";
    if(rule==="integer"&&!Number.isSafeInteger(value))return "Expected integer";
    if(rule==="waveform"&&(!Number.isInteger(value)||value<0||value>6))return "Waveform must be integer 0..6";
    if(rule==="fraction"&&(value<0||value>1))return "Expected fraction 0..1";
    if(rule==="gateInputs"&&(!Number.isInteger(value)||value<1||value>8))return "Gate input count must be integer 1..8";
    if(rule==="inputs"&&(!Number.isInteger(value)||value<0||value>8))return "Input count must be integer 0..8";
    return null;
}
export function describeExpressionLanguage(expression?:string){
    return {source:"Expr.ts / ExprEngine.ts / VCVSElm.ts",variables:{"a..i":"input pin values; actual input count depends on element","lasta..lasti":"previous accepted timestep inputs","dadt..didt":"pin derivatives per second",t:"simulated time in seconds",timestep:"current solver step in seconds",lastoutput:"previous accepted timestep output",pi:"constant"},
        operators:["+","-","*","/","^","!","==","!=","<",">","<=",">=","&&","||","&","|",">>","?:"],
        functions:{unary:["sin","cos","asin","acos","atan","sinh","cosh","tanh","abs","exp","log","sqrt","tan","tri","saw","floor","ceil"],multi:{min:"2+ arguments",max:"2+ arguments",pwl:"x followed by coordinate pairs",mod:"2 arguments",step:"step(x) or step(x,upper)",select:"select(x,a,b): returns b when x>0, otherwise a",clamp:"clamp(x,min,max)",pwr:"abs(x)^y",pwrs:"signed power"},references:["v(label)","v(label1,label2)","i(meterName)","dvdt(label)","didt(meterName)"]},
        notes:["Angles in radians; log is natural logarithm.","No integ() function in this parser. Use a physical integrator or carefully validated discrete state expression; do not assume integration is exact.","State updates once per accepted timestep; nonlinear iterations may evaluate an expression repeatedly. Parse success does not prove convergence, valid references, or correct input count."],
        examples:["clamp(a,0,5)","select(a-b,0,5)","2.5+2.5*saw(2*pi*20000*t)"],
        ...(expression===undefined?{}:{validation:{expression,syntaxValid:expressionError(expression)===null,error:expressionError(expression)}})};
}
type Issue={severity:"error"|"warning";code:string;element?:number;tag:string;attribute?:string;message:string};
const byXml=Object.fromEntries(Object.entries(specs).filter(([k])=>k!=="DCVoltageElm"&&k!=="ACVoltageElm").map(([,s])=>[s.xml,s]));
const commonRoot:Record<string,Rule>={f:"integer",ts:"positive",ic:"positive",cb:"integer",pb:"integer",vr:"positive",mts:"positive",st:"integer"};
const modelDm:Record<string,Rule>={nm:"string",f:"integer",is:"positive",rs:"nonnegative",n:"positive",bv:"nonnegative",fi:"positive"};
const auxTags=new Set(["o","adj","h","rlm","tm","mm","clm","plm","ccm","test","switchevent","scopedata"]);
function xmlValue(rule:Rule,s:string):unknown{
    if(["expression","label","string"].includes(rule))return s;
    if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s.trim()))return NaN;
    return Number(s);
}
export function validateCircuit(text:unknown,registered:ReadonlyMap<string,string>,strict=true,lookup:GlobalModelLookup=lookupGlobalModel){
    const issues:Issue[]=[];let checkedElements=0,unreviewedElements=0,totalElements=0,errorCount=0,warningCount=0;
    const push=(severity:Issue["severity"],code:string,tag:string,message:string,element?:number,attribute?:string)=>{if(severity==="error")errorCount++;else warningCount++;const issue={severity,code,tag,message,element,attribute};if(issues.length<200)issues.push(issue);else if(severity==="error"){const index=issues.findIndex(i=>i.severity==="warning");if(index>=0)issues[index]=issue;}};
    // Keep coverage and validity separate; strict mode refuses unsupported schemas.
    const report=(format:string)=>({format,valid:errorCount===0,fullyCovered:format==="xml"&&unreviewedElements===0&&errorCount===0,errorCount,warningCount,issuesTruncated:errorCount+warningCount>issues.length,strict,checkedElements,unreviewedElements,totalElements,circuitModified:false,issues,limitations:"Schema preflight only; not a solver, electrical-rule check, or complete model-reference validation. Explicit top-level model references are checked by source-reviewed family rules against native global registries and earlier local definitions. Unloaded registries and unreviewed/nested schemas are reported separately. Element indexes are 1-based direct XML children."});
    if(typeof text!=="string"||text.length>2_000_000||!text.trim()){push("error","INVALID_INPUT","cir","Expected nonempty circuit text <=2 MB");return report("unknown");}
    if(/^\s*\$/.test(text)){unreviewedElements++;push(strict?"error":"warning","LEGACY_UNVALIDATED","legacy","Legacy numeric dump types and positional tokens cannot be strictly checked; prefer XML.");return report("legacy");}
    if(/<!DOCTYPE|<!ENTITY/i.test(text)){push("error","UNSUPPORTED_DECLARATION","cir","DOCTYPE and ENTITY are not allowed");return report("xml");}
    const doc=new DOMParser().parseFromString(text,"text/xml"),root=doc.documentElement;
    if(root.tagName!=="cir"||doc.getElementsByTagName("parsererror").length){push("error","INVALID_XML",root.tagName,"Expected well-formed <cir> XML");return report("xml");}
    const checkAttrs=(el:Element,rules:Record<string,Rule>,idx?:number,geometry=false)=>{
        for(const a of Array.from(el.attributes)){
            if(geometry&&["x",UID_ATTR,REF_ATTR].includes(a.name))continue;
            if(!Object.hasOwn(rules,a.name)){push("error","UNKNOWN_ATTRIBUTE",el.tagName,"Unknown attribute "+a.name+"; allowed: "+Object.keys(rules).join(", ")+(geometry?", x":""),idx,a.name);continue;}
            const rule=rules[a.name];let err=checkValue(rule,xmlValue(rule,a.value));
            // Native XML accepts waveform 7; this is not an editable structured waveform.
            if((el.tagName==="v"||el.tagName==="R")&&a.name==="wf"&&a.value==="7")err=null;
            // Native labels may contain spaces or bus syntax. Structured edits require scalar identifiers.
            if(el.tagName==="ln"&&a.name==="te")err=a.value.trim()?null:"Empty label";
            if(err)push("error","INVALID_ATTRIBUTE",el.tagName,err,idx,a.name);
        }
    };
    checkAttrs(root,commonRoot);
    const ts=root.getAttribute("ts"),mts=root.getAttribute("mts");
    if(ts&&mts&&Number(mts)>Number(ts))push("error","INVALID_TIMESTEP","cir","mts must not exceed ts",undefined,"mts");
    const children=Array.from(root.children);totalElements=children.length;
    if(children.length>10000){push("error","TOO_MANY_ELEMENTS","cir","Maximum 10000 direct XML children");return report("xml");}
    const modelReferences=new ModelReferenceValidator(lookup,strict);
    const uids=new Set<string>(),refs=new Set<string>();
    for(let i=0;i<children.length;i++){
        const el=children[i],tag=el.tagName,idx=i+1,s=Object.hasOwn(byXml,tag)?byXml[tag]:undefined;
        for(const issue of modelReferences.inspect(el))push(issue.severity,issue.code,tag,issue.message,idx,issue.attribute);
        if(tag==="dm"){checkedElements++;checkAttrs(el,modelDm,idx);continue;}
        if(auxTags.has(tag)){unreviewedElements++;push(strict?"error":"warning","UNREVIEWED_AUXILIARY",tag,"Native auxiliary/model element not covered by schema",idx);continue;}
        if(!registered.has(tag)){push("error","UNKNOWN_ELEMENT",tag,"Unknown native XML element type",idx);continue;}
        for(const [attribute,valid,seen] of [[UID_ATTR,validUid,uids],[REF_ATTR,validRef,refs]] as const){
            const value=el.getAttribute(attribute);
            if(value===null)continue;
            if(!valid(value))push("error","INVALID_COMPONENT_IDENTITY",tag,"Invalid "+attribute,idx,attribute);
            else if(seen.has(value))push("error","DUPLICATE_COMPONENT_IDENTITY",tag,"Duplicate "+attribute+": "+value,idx,attribute);
            else seen.add(value);
        }
        const coords=el.getAttribute("x")?.split(" ");
        if(!coords||coords.length!==4||coords.some(v=>!/^[-+]?\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Math.abs(Number(v))>1e6))push("error","INVALID_COORDINATES",tag,"x must contain four space-separated integer coordinates",idx,"x");
        else if(tag!=="x"&&Number(coords[0])===Number(coords[2])&&Number(coords[1])===Number(coords[3]))push("error","ZERO_LENGTH",tag,"Identical component endpoints",idx,"x");
        if(!s){unreviewedElements++;push(strict?"error":"warning","UNREVIEWED_ELEMENT",tag,"Known native element; parameter schema not reviewed",idx);continue;}
        checkedElements++;
        const rules:Record<string,Rule>={f:"integer",...s.extra};
        for(const p of Object.values(s.parameters))if(p.flag===undefined)rules[p.xml]=p.rule;
        if(tag==="VCVS"||tag==="VCCS"){const n=Number(el.getAttribute("ic")??2);if(Number.isInteger(n)&&n>=0&&n<=8)for(let j=0;j<n+2;j++)rules["v"+j]="finite";}
        checkAttrs(el,rules,idx,true);
        if(tag==="a"&&el.hasAttribute("ma")&&el.hasAttribute("mi")&&Number(el.getAttribute("ma"))<=Number(el.getAttribute("mi")))push("error","INVALID_LIMITS",tag,"ma must exceed mi",idx);
        if(el.children.length){unreviewedElements++;push(strict?"error":"warning","UNREVIEWED_CHILD_STATE",tag,"Nested native state not schema-checked",idx);}
    }
    return report("xml");
}
