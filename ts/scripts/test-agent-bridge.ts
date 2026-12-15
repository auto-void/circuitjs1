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
        return {first,second,count};
    })()`);
    console.log("Agent bridge smoke PASS", result);
} finally {
    await browser?.close();
    await server.close();
}
