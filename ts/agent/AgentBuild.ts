import {validRef,refRule} from "./AgentIdentity";
import type {ParameterValue} from "./AgentComponentKnowledge";
export type Placement={x:number;y:number;x2:number;y2:number};
export type BuildComponent={ref:string;type:string;parameters?:Record<string,ParameterValue>;placement?:Placement};
export type BuildNet={name:string;pins:{ref:string;pin:number}[]};
export type BuildRequest={expectedRevision:string;components:BuildComponent[];nets:BuildNet[]};
export type BuildPort={ref:string;pin:number;x:number;y:number;z:number;width:number;isGround:boolean};
export type LabelPlacement=Placement&{name:string};
function check(ok:unknown,message:string):asserts ok{if(!ok)throw Error(message);}
export function validNetName(v:unknown):v is string{return typeof v==="string"&&/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(v);}
export function planPlacements(components:BuildComponent[]):(BuildComponent&{placement:Placement})[]{
    check(Array.isArray(components)&&components.length>=1&&components.length<=128,"Expected 1..128 components");
    const refs=new Set<string>();
    return components.map((c,i)=>{
        check(c&&typeof c==="object","Invalid component at index "+i);
        check(validRef(c.ref),"Invalid component ref at index "+i+": "+JSON.stringify(c.ref)+"; "+refRule);
        check(!refs.has(c.ref),"Duplicate component ref at index "+i+": "+c.ref);
        check(typeof c.type==="string"&&c.type.length>0,"Invalid component type for "+c.ref);
        refs.add(c.ref);
        // Explicit placements override the simple spaced grid; no auto-routing
        // or visual quality guarantee. Native pin geometry is checked separately.
        const x=64+(i%4)*320,y=96+Math.floor(i/4)*256;
        const p=c.placement??{x,y,x2:x+96,y2:y};
        check(p&&[p.x,p.y,p.x2,p.y2].every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=1_000_000),"Invalid placement "+c.ref);
        check(p.x!==p.x2||p.y!==p.y2,"Zero-length placement "+c.ref);
        return {...c,placement:p};
    });
}
export function planNetLabels(ports:BuildPort[],nets:BuildNet[]):LabelPlacement[]{
    check(Array.isArray(nets)&&nets.length<=256,"Expected at most 256 named nets");
    check(ports.length<=512,"Maximum 512 external scalar pins");
    const key=(ref:string,pin:number)=>ref+"."+pin;
    const byPin=new Map<string,BuildPort>(),byPoint=new Map<string,BuildPort[]>();
    const point=(p:BuildPort)=>p.x+","+p.y+","+p.z;
    for(const p of ports){
        check(p.width===1&&p.z===0&&Number.isSafeInteger(p.x)&&Number.isSafeInteger(p.y),"Only scalar planar native pins supported: "+key(p.ref,p.pin));
        const k=key(p.ref,p.pin);check(!byPin.has(k),"Duplicate native pin "+k);byPin.set(k,p);
        const pk=point(p),others=byPoint.get(pk)??[];others.push(p);byPoint.set(pk,others);
    }
    const assigned=new Map<string,string>(),names=new Set<string>();
    let groundName:string|undefined;
    for(const net of nets){
        check(net&&validNetName(net.name)&&!names.has(net.name),"Invalid or duplicate net name");names.add(net.name);
        check(Array.isArray(net.pins)&&net.pins.length>=1&&net.pins.length<=512,"Expected 1..512 pins in net "+net.name);
        for(const p of net.pins){
            check(p&&typeof p.ref==="string"&&Number.isInteger(p.pin),"Invalid pin reference");
            const k=key(p.ref,p.pin),port=byPin.get(k);
            check(port,"Unknown pin "+k);
            check(!assigned.has(k),"Pin assigned more than once: "+k);
            assigned.set(k,net.name);
            if(port.isGround){check(groundName===undefined||groundName===net.name,"Ground terminals are globally connected; use one declared ground net");groundName=net.name;}
        }
    }
    const labels:LabelPlacement[]=[];
    for(const group of byPoint.values()){
        const first=group[0],name=assigned.get(key(first.ref,first.pin));
        // Physically coincident terminals are already connected. Reject even
        // assigned/unassigned overlap; never silently short distinct IR nets.
        check(group.every(p=>assigned.get(key(p.ref,p.pin))===name),"Coincident pins have different or missing net assignments at "+point(first));
        if(!name){
            check(group.length===1,"Undeclared coincident pin connection at "+point(first));
            continue;
        }
        check(Math.abs(first.x+48)<=1_000_000,"Net label placement exceeds coordinate limit");
        labels.push({name,x:first.x,y:first.y,x2:first.x+48,y2:first.y});
    }
    return labels;
}
