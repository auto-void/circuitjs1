import { chromium } from "playwright";
import { startServer } from "./testBrowser";

const server = await startServer(true);
let browser;
try {
    browser = await chromium.launch({headless: true});
    const page = await browser.newPage();
    // Reproduce the startup race: the default example arrives after a delayed fetch.
    let defaultRequested = false;
    await page.route("**/circuits/lrc.txt", async route => {
        defaultRequested = true;
        await new Promise(resolve => setTimeout(resolve, 700));
        await route.continue();
    });
    await page.goto(new URL("circuitjs.html", server.base).href);
    await page.waitForFunction(() => Boolean((window as any).CircuitJS1?.agent), null, {timeout: 20000});
    if (!defaultRequested) throw Error("Default example request not observed");
    const initial = await page.evaluate("window.CircuitJS1.agent.listComponents()");
    if (!Array.isArray(initial) || initial.length === 0) throw Error("Agent exposed before default circuit loaded");
    // Execute plain browser JavaScript. tsx/esbuild may insert Node-side __name helpers
    // into nested functions when a TypeScript callback is serialized by Playwright.
    const result = await page.evaluate(String.raw`(async () => {
        const a = window.CircuitJS1.agent;
        const check = (ok, message) => { if (!ok) throw Error(message); };
        await a.loadCircuit("$ 1 0.000005 10.20027730826997 50 5 50\n");
        check(a.listComponents().length === 0, "empty circuit");
        check(a.catalog().structured.ResistorElm.resistance === "positive", "catalog");
        const [v, r1, r2, g] = a.addComponents([
            {type: "DCVoltageElm", x: 64, y: 128, x2: 64, y2: 64, parameters: {maxVoltage: 5}},
            {type: "ResistorElm", x: 256, y: 64, x2: 320, y2: 64, parameters: {resistance: 1000}},
            {type: "ResistorElm", x: 256, y: 192, x2: 320, y2: 192, parameters: {resistance: 1000}},
            {type: "GroundElm", x: 64, y: 256, x2: 64, y2: 288},
        ]);
        // For DCVoltageElm the first terminal is negative and second positive.
        a.connect([{id:v,pin:1},{id:r1,pin:0}], "VIN");
        a.connect([{id:r1,pin:1},{id:r2,pin:0}], "VOUT");
        a.connect([{id:r2,pin:1},{id:v,pin:0},{id:g,pin:0}], "GND_TEST");
        const run = await a.simulate(0.001, 15000);
        check(run.reason === "complete" && !run.error, JSON.stringify(run));
        const output = () => {
            const components = a.listComponents();
            const resistor = components.find(e => e.id === r2);
            check(resistor, "Expected resistor " + r2 + " missing; live components: " + JSON.stringify(components.map(e => ({id:e.id,type:e.type}))));
            return resistor.ports[0].voltage;
        };
        const first = output();
        check(typeof first === "number" && Math.abs(first - 2.5) < 0.02, "divider output " + first);
        a.updateComponent(r2, {resistance: 3000});
        const run2 = await a.simulate(0.001, 15000);
        check(run2.reason === "complete" && !run2.error, JSON.stringify(run2));
        const second = output();
        check(typeof second === "number" && Math.abs(second - 3.75) < 0.02, "updated divider output " + second);
        const run3=await a.simulateTransient({duration:.002,start:"reset",signals:["V(VOUT)","I("+r2+")","P("+r2+")"],measurements:[{name:"dc",signal:"V(VOUT)",window:[.0005,.0015],metrics:["mean","rms","min","max","peakToPeak"]},{signal:"I("+r2+")",metrics:["mean"]},{signal:"P("+r2+")",metrics:["mean"]}]});
        check(run3.reason==="complete"&&run3.targetReached&&run3.acceptedSteps>100,JSON.stringify(run3));
        check(Math.abs(run3.measurements[0].values.mean-3.75)<.02,JSON.stringify(run3.measurements));
        check(Math.abs(Math.abs(run3.measurements[1].values.mean)-.00125)<.00001,"current average");
        check(Math.abs(run3.measurements[2].values.mean-.0046875)<.0001,"power average");
        const later=a.measure(run3.runId,[{signal:"V(VOUT)",window:[.001,.0018],metrics:["mean"]}]);
        check(later.measurements[0].valid&&Math.abs(later.measurements[0].values.mean-3.75)<.02,"historical measure");
        check(a.getWaveform(run3.runId,["V(VOUT)"],undefined,20).signals[0].points.length<=20,"bounded waveform");
        check(Math.abs(a.readSignals(["V(VOUT)"]).signals[0].value-3.75)<.02,"compact voltage");
        let unknown=false;try{a.readSignals(["V(NOT_A_NODE)"]);}catch{unknown=true;}check(unknown,"missing label rejected");
        const short=await a.simulateTransient({duration:.002,signals:["V(VOUT)"],maxSamples:3});
        check(short.reason==="sample_limit"&&!short.targetReached&&short.acceptedSteps===3,"sample limit");
        const count = a.listComponents().length;
        let rejected = false;
        try { a.addComponents([{type:"ResistorElm",x:0,y:0,x2:64,y2:0,parameters:{resistance:-1}}]); }
        catch { rejected = true; }
        check(rejected && a.listComponents().length === count, "reject invalid batch");
        const saved = a.getCircuit();
        await a.loadCircuit(saved);
        check(a.listComponents().length === count, "XML roundtrip");
        let stale = false;
        try { a.updateComponent(r2, {resistance: 1000}); } catch { stale = true; }
        check(stale, "stale IDs rejected after reload");
        // Independent sine-source/resistor fixture. Actual accepted-step measurement.
        await a.loadCircuit("$ 1 0.000005 10.20027730826997 50 5 50\nv 64 128 64 64 0 1 1000 1 0 0 0.5\nr 64 64 192 64 0 1000\nw 192 64 192 128 0\nw 192 128 64 128 0\ng 64 128 64 160 0\n");
        const res=a.listComponents().find(e=>e.type==="ResistorElm");
        check(res,"sine test resistor");
        const sig="V("+res.id+".0,"+res.id+".1)";
        const ac=await a.simulateTransient({duration:.006,start:"reset",signals:[sig],measurements:[{signal:sig,window:[.001,.005],threshold:0,metrics:["mean","rms","frequency","dutyCycle","peakToPeak"]}]});
        check(ac.targetReached,JSON.stringify(ac));
        const acMetrics=ac.measurements[0].values;
        check(Math.abs(acMetrics.rms-Math.SQRT1_2)<.025&&Math.abs(acMetrics.frequency-1000)<15&&Math.abs(acMetrics.peakToPeak-2)<.05&&Math.abs(acMetrics.dutyCycle-.5)<.025,JSON.stringify(acMetrics));
        return {first,second,count,dc:run3.measurements[0].values,ac:acMetrics};
    })()`);
    console.log("Agent bridge smoke PASS", result);
} finally {
    await browser?.close();
    await server.close();
}
