import { describe,it,expect } from "vitest";
import {WaveRun,validateMeasurements} from "./AgentWaveform";
const signal="V(OUT)";
describe("accepted-step waveform",()=>{
    it("time weights adaptive steps, not sample count",()=>{
        const r=new WaveRun("r",0,4,[{signal,unit:"V"}],8);
        r.append(1,[2]);r.append(4,[6]);
        const m=r.measure({signal,metrics:["mean","rms","peakToPeak"]});
        expect(m.values.mean).toBe(5);
        expect(m.values.rms).toBeCloseTo(Math.sqrt(28));
        expect(m.values.peakToPeak).toBe(4);
        expect(r.measure({signal,window:[1.5,3],metrics:["mean"]}).valid).toBe(false);
        expect(r.measure({signal,window:[0,5],metrics:["mean"]}).valid).toBe(false);
    });
    it("measures edges, duty cycle, and settling without invented crossings",()=>{
        const r=new WaveRun("r",0,8,[{signal,unit:"V"}],20);
        [0,5,5,0,0,5,5,0].forEach((v,i)=>r.append(i+1,[v]));
        const m=r.measure({signal,threshold:2.5,metrics:["frequency","dutyCycle","risingEdges","fallingEdges","settlingTime"],reference:5,tolerance:.1});
        expect(m.values).toEqual({frequency:.25,dutyCycle:.5,risingEdges:2,fallingEdges:2,settlingTime:null});
        expect(r.measure({signal,window:[2,3],metrics:["frequency"]}).values.frequency).toBeNull();
    });
    it("preserves spikes with minmax and rejects invalid samples",()=>{
        const r=new WaveRun("r",0,100,[{signal,unit:"V"}],100);
        for(let i=1;i<=100;i++)r.append(i,[i===47?100:0]);
        const w=r.waveform([signal],undefined,10,"minmax");
        expect(w.signals[0].points.some(p=>p[1]===100)).toBe(true);
        expect(w.signals[0].points.length).toBeLessThanOrEqual(10);
        expect(()=>r.waveform([signal],undefined,10,"none")).toThrow();
        expect(()=>r.append(101,[0])).toThrow();
        expect(()=>validateMeasurements([{signal,metrics:["settlingTime"],reference:5}], [signal])).toThrow();
    });
});
