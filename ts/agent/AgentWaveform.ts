// Native accepted-step recording; no simulator or DOM dependency.
export const metricNames=["mean","rms","stddev","min","max","peakToPeak","frequency","period","dutyCycle","risingEdges","fallingEdges","riseTime","overshoot","undershoot","settlingTime"] as const;
export type Metric=typeof metricNames[number];
export type Measurement={name?:string;signal:string;window?:[number,number];metrics:Metric[];threshold?:number;reference?:number;tolerance?:number};
export type SignalMeta={signal:string;unit:string;direction?:string};
export function ensure(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}
export function validateMeasurements(input:unknown,signals:string[]):Measurement[]{
    ensure(Array.isArray(input)&&input.length<=32,"Expected at most 32 measurements");
    for(const m of input){
        ensure(m&&typeof m==="object"&&signals.includes(m.signal),"Measurement signal must be recorded");
        ensure(m.name===undefined||typeof m.name==="string"&&m.name.length<=120,"Invalid measurement name");
        ensure(Array.isArray(m.metrics)&&m.metrics.length>0&&m.metrics.length<=metricNames.length&&m.metrics.every((x:Metric)=>metricNames.includes(x)),"Unsupported measurement metric");
        ensure(m.window===undefined||Array.isArray(m.window)&&m.window.length===2&&m.window.every(Number.isFinite)&&m.window[0]>=0&&m.window[1]>m.window[0],"Window must be [start,end] in absolute simulated seconds");
        ensure(m.threshold===undefined||Number.isFinite(m.threshold),"Invalid threshold");
        ensure(m.reference===undefined||Number.isFinite(m.reference),"Invalid reference");
        ensure(m.tolerance===undefined||Number.isFinite(m.tolerance)&&m.tolerance>0,"Tolerance is an absolute positive value in signal units");
        if(m.metrics.some((x:Metric)=>["riseTime","overshoot","undershoot","settlingTime"].includes(x)))ensure(Number.isFinite(m.reference),"Reference required for transient metrics");
        if(m.metrics.includes("settlingTime"))ensure(Number.isFinite(m.tolerance)&&m.tolerance>0,"Absolute tolerance required for settlingTime");
        if(m.metrics.includes("riseTime"))ensure(m.reference>0,"riseTime currently requires a positive final reference and a zero baseline");
    }
    return input as Measurement[];
}
export class WaveRun {
    readonly times:Float64Array;
    readonly channels:Float64Array[];
    count=0;
    constructor(readonly id:string,readonly start:number,readonly target:number,readonly signals:SignalMeta[],readonly capacity:number){
        ensure(Number.isFinite(start)&&start>=0&&Number.isFinite(target)&&target>start,"Invalid run time");
        ensure(signals.length>0&&signals.length<=16&&Number.isInteger(capacity)&&capacity>=2&&capacity<=1_000_000&&(signals.length+1)*capacity*8<=32*1024*1024,"Waveform capacity exceeds 32 MiB/run or 1000000 steps");
        this.times=new Float64Array(capacity);this.channels=signals.map(()=>new Float64Array(capacity));
    }
    append(t:number,values:number[]){
        ensure(this.count<this.capacity,"Waveform storage limit reached");
        ensure(Number.isFinite(t)&&t>this.end&&values.length===this.channels.length&&values.every(Number.isFinite),"Invalid or non-monotonic solver sample");
        this.times[this.count]=t;
        for(let j=0;j<values.length;j++)this.channels[j][this.count]=values[j];
        this.count++;
    }
    get end(){return this.count?this.times[this.count-1]:this.start;}
    index(signal:string){const i=this.signals.findIndex(s=>s.signal===signal);ensure(i>=0,"Signal not recorded: "+signal);return i;}
    private lower(t:number){let a=0,b=this.count;while(a<b){const mid=(a+b)>>>1;if(this.times[mid]<t)a=mid+1;else b=mid;}return a;}
    private upper(t:number){let a=0,b=this.count;while(a<b){const mid=(a+b)>>>1;if(this.times[mid]<=t)a=mid+1;else b=mid;}return a;}
    private bounds(window?:[number,number]){
        const [from,to]=window??[this.start,this.end];
        const eps=Math.max(1e-15,Math.abs(this.end)*1e-12);
        if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||from<this.start-eps||to>this.end+eps||!this.count)return null;
        return [Math.max(from,this.start),Math.min(to,this.end)] as const;
    }
    measure(m:Measurement){
        const j=this.index(m.signal),v=this.channels[j],w=this.bounds(m.window);
        const result={name:m.name??m.signal,signal:m.signal,unit:this.signals[j].unit,window:m.window??[this.start,this.end],source:"accepted_solver_steps",integration:"right_endpoint_hold",edgeTiming:"accepted_sample_transition",valid:false,samples:0,values:{} as Record<string,number|null>,warnings:[] as string[]};
        if(!w){result.warnings.push("Requested window not fully recorded");return result;}
        const [from,to]=w,first=this.lower(from),last=this.upper(to),n=last-first;
        if(n<1){result.warnings.push("No accepted samples inside window");return result;}
        let min=Infinity,max=-Infinity;
        for(let i=first;i<last;i++){min=Math.min(min,v[i]);max=Math.max(max,v[i]);}
        const th=m.threshold??(min+max)/2;
        let weight=0,sum=0,sq=0,high=0,maxDt=0;
        // A solved endpoint value represents its accepted step. Clip interval weights at window boundaries.
        for(let i=this.upper(from);i<this.count;i++){
            const prev=i?this.times[i-1]:this.start;
            if(prev>=to)break;
            const dt=Math.min(to,this.times[i])-Math.max(from,prev);
            if(dt>0){weight+=dt;sum+=v[i]*dt;sq+=v[i]*v[i]*dt;high+=(v[i]>=th?dt:0);maxDt=Math.max(maxDt,dt);}
            if(this.times[i]>=to)break;
        }
        const avg=weight>0?sum/weight:null,meanSquare=weight>0?sq/weight:null;
        let rising=0,falling=0,firstRise=0,lastRise=0,t10:number|null=null,t90:number|null=null,lastOutside=-1;
        for(let i=first;i<last;i++){
            if(m.reference!==undefined&&m.tolerance!==undefined&&Math.abs(v[i]-m.reference)>m.tolerance)lastOutside=i;
            if(i===first)continue;
            const a=v[i-1],z=v[i],t=this.times[i];
            if(a<th&&z>=th){if(rising++===0)firstRise=t;lastRise=t;}
            if(a>=th&&z<th)falling++;
            if(m.reference!==undefined&&m.reference>0){
                if(t10===null&&a<.1*m.reference&&z>=.1*m.reference)t10=t;
                if(t10!==null&&t90===null&&a<.9*m.reference&&z>=.9*m.reference)t90=t;
            }
        }
        const period=rising>=2?(lastRise-firstRise)/(rising-1):null;
        const settled=m.tolerance!==undefined&&m.reference!==undefined&&lastOutside<last-1?(lastOutside<0?0:this.times[lastOutside+1]-from):null;
        const vals:Record<Metric,number|null>={
            mean:avg,rms:meanSquare===null?null:Math.sqrt(meanSquare),stddev:avg===null||meanSquare===null?null:Math.sqrt(Math.max(0,meanSquare-avg*avg)),
            min,max,peakToPeak:max-min,frequency:period&&period>0?1/period:null,period,
            dutyCycle:weight>0?high/weight:null,risingEdges:rising,fallingEdges:falling,
            riseTime:t10===null||t90===null?null:t90-t10,
            overshoot:m.reference===undefined?null:Math.max(0,max-m.reference),undershoot:m.reference===undefined?null:Math.max(0,m.reference-min),settlingTime:settled
        };
        for(const metric of m.metrics){const x=vals[metric];result.values[metric]=x!==null&&Number.isFinite(x)?x:null;}
        result.samples=n;result.valid=true;
        if(m.metrics.some(x=>result.values[x]===null))result.warnings.push("One or more metrics unavailable (insufficient edges, missing crossing, or not settled in observed window)");
        if(m.metrics.includes("settlingTime"))result.warnings.push("Settling time is relative to window start and only verified through the last accepted sample in this window");
        if(m.metrics.includes("frequency")&&period!==null&&maxDt>period/10)result.warnings.push("Coarse timestep relative to measured period; frequency may be inaccurate");
        return {...result,window:[from,to],integratedDuration:weight,maxIntegratedStep:maxDt,threshold:th};
    }
    waveform(signals:string[],window:[number,number]|undefined,maxPoints:number,mode:"none"|"minmax"|"uniform"){
        ensure(Number.isInteger(maxPoints)&&maxPoints>=2&&maxPoints<=2000&&maxPoints*signals.length<=8000,"maxPoints 2..2000 and total <=8000");
        ensure(["none","minmax","uniform"].includes(mode),"Invalid downsampling mode");
        const w=this.bounds(window);ensure(w,"Requested window not fully recorded");
        const first=this.lower(w[0]),last=this.upper(w[1]),n=last-first;
        ensure(n>0,"No accepted samples in window");
        ensure(mode!=="none"||n<=maxPoints,"Raw waveform exceeds maxPoints; narrow window or downsample");
        return {runId:this.id,timeUnit:"s",window:w,rawSamples:n,downsample:mode,signals:signals.map(signal=>{
            const j=this.index(signal),v=this.channels[j];let indices:number[]=[];
            if(n<=maxPoints){indices=Array.from({length:n},(_,i)=>first+i);}
            else if(mode==="uniform"){indices=Array.from({length:maxPoints},(_,i)=>first+Math.round(i*(n-1)/(maxPoints-1)));}
            else {
                const buckets=Math.floor(maxPoints/2);
                for(let b=0;b<buckets;b++){
                    const a=first+Math.floor(b*n/buckets),z=first+Math.floor((b+1)*n/buckets);
                    let lo=a,hi=a;
                    for(let i=a+1;i<z;i++){if(v[i]<v[lo])lo=i;if(v[i]>v[hi])hi=i;}
                    indices.push(Math.min(lo,hi));if(lo!==hi)indices.push(Math.max(lo,hi));
                }
            }
            return {...this.signals[j],points:indices.map(i=>[this.times[i],v[i]])};
        })};
    }
}
