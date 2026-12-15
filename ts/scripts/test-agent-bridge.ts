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
        const design=a.getDesign({pause:true,includeXml:true});
        const originalXml=a.getCircuit(),originalIds=a.listComponents().map(e=>e.id).join(",");
        check(design.components.find(e=>e.id===r1).batchEditable.includes("resistance"),"batch capability");
        let rejectedPatch=false;
        try{a.patchCircuit(design.revision,[{op:"set_parameters",id:r1,parameters:{resistance:2000}},{op:"set_parameters",id:r2,parameters:{resistance:-1}}]);}catch{rejectedPatch=true;}
        check(rejectedPatch&&a.getCircuit()===originalXml,"invalid second edit leaves first unchanged");
        const patched=a.patchCircuit(design.revision,[{op:"set_parameters",id:r1,parameters:{resistance:2000}},{op:"set_parameters",id:r2,parameters:{resistance:6000}}]);
        check(patched.applied&&patched.revision!==design.revision&&a.listComponents().map(e=>e.id).join(",")===originalIds,"batch preserves live IDs");
        let stalePatch=false;try{a.patchCircuit(design.revision,[{op:"set_parameters",id:r1,parameters:{resistance:1000}}]);}catch(e){stalePatch=String(e).includes("REVISION_CONFLICT");}
        check(stalePatch,"stale revision rejected");
        const patchedRun=await a.simulateTransient({duration:.001,mode:"fast",signals:["V(VOUT)"],measurements:[{signal:"V(VOUT)",metrics:["mean"]}]});
        check(patchedRun.targetReached&&Math.abs(patchedRun.measurements[0].values.mean-3.75)<.02,"batched divider simulation");
        a.updateComponent(r1,{resistance:1000});
        a.updateComponent(r2,{resistance:3000});
        const topo=await a.simulateTransient({duration:.001,mode:"fast",signals:["V(VOUT)"]});
        check(topo.targetReached,"topology fixture simulation");
        const graph=a.queryTopology(),outNet=graph.nets.find(n=>n.terminals.some(p=>p.label==="VOUT"));
        check(graph.available&&outNet&&outNet.terminals.some(p=>p.id===r1&&p.pin===1)&&outNet.terminals.some(p=>p.id===r2&&p.pin===0),"native labeled-node closure");
        check(graph.nets.some(n=>n.ground&&n.terminals.some(p=>p.id===r2&&p.pin===1)),"native ground closure");
        const ident=a.getDesign(),r1Identity=ident.components.find(e=>e.id===r1);
        const renamed=a.patchCircuit(ident.revision,[{op:"set_ref",id:r1Identity.uid,ref:"DividerTop"}]);
        check(a.listComponents().find(e=>e.id===r1).ref==="DividerTop","persistent UID target and ref rename");
        let duplicateRef=false;try{a.patchCircuit(renamed.revision,[{op:"set_ref",id:r2,ref:"DividerTop"}]);}catch{duplicateRef=true;}
        check(duplicateRef,"duplicate resulting ref rejected");
        check(!a.queryTopology().available,"stale topology after patch not exposed");
        let staleAppend=false;try{await a.addComponentsAsync([{type:"ResistorElm",x:512,y:64,x2:576,y2:64,parameters:{resistance:1000}}],undefined,ident.revision);}catch(e){staleAppend=String(e).includes("REVISION_CONFLICT");}
        check(staleAppend,"stale revision append rejected");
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
        // Same fixed-step sine fixture in both execution modes; validate measurements, not a flaky speed threshold.
        const fastAc=await a.simulateTransient({duration:.006,start:"reset",mode:"fast",signals:[sig],measurements:[{signal:sig,window:[.001,.005],threshold:0,metrics:["mean","rms","frequency","dutyCycle","peakToPeak"]}]});
        check(fastAc.targetReached&&fastAc.performance.scheduler==="message_channel"&&fastAc.performance.mode==="fast"&&fastAc.performance.solverBatches>0&&fastAc.performance.solverIterations>=fastAc.acceptedSteps&&fastAc.performance.acceptedStepsPerSecond>0,"fast profile");
        check(fastAc.acceptedSteps===ac.acceptedSteps&&Math.abs(fastAc.measurements[0].values.rms-acMetrics.rms)<1e-9&&Math.abs(fastAc.measurements[0].values.frequency-acMetrics.frequency)<1e-6,"fixed-step fast/interactive equivalence");
        // Timer-free fast driver must keep making progress even if setInterval
        // is disabled after initialization, and yield between bounded batches.
        const savedInterval=window.setInterval;
        window.setInterval=()=>{throw Error("fast driver must not schedule UI interval");};
        let timerFree;
        try{timerFree=await a.simulateTransient({duration:.01,start:"reset",mode:"fast",signals:[sig]});}
        finally{window.setInterval=savedInterval;}
        check(timerFree.targetReached&&timerFree.performance.scheduler==="message_channel","independent fast driver");
        const capped=await a.simulateTransient({duration:.001,start:"reset",mode:"fast",signals:[sig],maxSamples:10});
        check(capped.reason==="sample_limit"&&capped.continuation.canContinueLive&&capped.continuation.remainingSeconds>0,"continuation metadata");
        const resumedFast=await a.simulateTransient({duration:capped.continuation.remainingSeconds,start:"continue",mode:"fast",signals:[sig]});
        check(resumedFast.targetReached&&Math.abs(resumedFast.startTime-capped.endTime)<1e-13,"partial live continuation");
        // Knowledge is source-reviewed, not guessed; validation must not mutate the circuit.
        const descriptions=a.describeComponents(["ComparatorElm","as2","ln","VCVS"]);
        check(descriptions[0].pins[2].name.includes("open collector")&&descriptions[1].pins[3].name==="control"&&descriptions[2].parameters.label.xml==="te","verified knowledge");
        check(a.describeExpressionLanguage("select(a-b,0,5)").validation.syntaxValid,"valid native expression");
        check(!a.describeExpressionLanguage("integ(a)").validation.syntaxValid,"unsupported expression");
        const families=a.listModels();
        check(families.families.length===7&&families.families.find(f=>f.family==="diode").models.some(m=>m.name==="1N4148"&&m.usableInReplacement),"native model catalog");
        for(const [tag,def] of [["t","tm"],["f","mm"],["rl","rlm"],["cl","clm"]]){
            const missing=a.validateCircuit('<cir><'+tag+' x="0 0 64 0" mo="unknown_agent_fixture_198"/></cir>',false);
            check(!missing.valid&&missing.issues.some(i=>i.code==="UNKNOWN_MODEL_REFERENCE"),"unknown model "+tag);
            const defined=a.validateCircuit('<cir><'+def+' nm="agent_model_fixture"/><'+tag+' x="0 0 64 0" mo="agent_model_fixture"/></cir>',false);
            check(defined.valid&&!defined.fullyCovered,"definition reference recognized without claiming full schema "+tag);
        }
        const wrongFamily=a.validateCircuit('<cir><dm nm="family_fixture"/><t x="0 0 64 0" mo="family_fixture"/></cir>',false);
        check(!wrongFamily.valid&&wrongFamily.issues.some(i=>i.code==="UNKNOWN_MODEL_REFERENCE"),"same name in different model family rejected");
        const unknownLayout=a.validateCircuit('<cir><VCVS x="0 0 64 0" pl="agent_missing_layout"/></cir>',false);
        check(!unknownLayout.valid&&unknownLayout.issues.some(i=>i.code==="UNKNOWN_MODEL_REFERENCE"),"missing pin layout");
        const missingDiode=a.validateCircuit('<cir><d x="0 0 64 0" mo="nonexistent_test_model_0981"/></cir>',false);
        check(!missingDiode.valid&&missingDiode.issues.some(i=>i.code==="UNKNOWN_DIODE_MODEL"),"unknown diode model rejected");
        check(a.validateCircuit('<cir><d x="0 0 64 0" mo="1N4148"/></cir>').valid,"built-in model accepted");
        check(a.validateCircuit('<cir><dm nm="test_local_diode" is="1e-9" rs="0.02" n="1.1"/><d x="0 0 64 0" mo="test_local_diode"/></cir>').valid,"preceding local model accepted");
        check(!a.validateCircuit('<cir><d x="0 0 64 0" mo="test_local_diode"/><dm nm="test_local_diode" is="1e-9" rs="0.02" n="1.1"/></cir>').valid,"forward diode model reference rejected");
        const oldCircuit=a.getCircuit();
        const invalid='<cir ts="1e-6"><c x="0 0 64 0" cap="1e-6"/><ln x="64 0 112 0" name="OUT"/><r x="0 0 0 64" r="1oops"/></cir>';
        const pre=a.validateCircuit(invalid);
        check(!pre.valid&&pre.issues.filter(x=>x.severity==="error").length===3,"schema rejects silent defaults");
        let invalidRejected=false;try{await a.loadCircuit(invalid,"compatible");}catch{invalidRejected=true;}
        check(invalidRejected&&a.getCircuit()===oldCircuit,"invalid import leaves circuit unchanged");
        const strictUnknown=a.validateCircuit('<cir><ADC x="0 0 64 0"/></cir>');
        check(!strictUnknown.valid&&strictUnknown.unreviewedElements===1,"strict unreviewed rejection");
        check(a.validateCircuit('<cir><ADC x="0 0 64 0"/></cir>',false).valid,"compatible unreviewed warning");
        const overflow=a.validateCircuit('<cir>'+'<o/>'.repeat(205)+'<r x="0 0 64 0" r="-1"/></cir>',false);
        check(!overflow.valid&&overflow.errorCount===1&&overflow.warningCount===205&&overflow.issuesTruncated&&overflow.issues.some(i=>i.severity==="error"),"error survives warning cap");
        const beforePreview=a.getCircuit(),beforeIds=a.listComponents().map(e=>e.id).join(",");
        const geometry=[{type:"as",x:112,y:64,x2:240,y2:64,parameters:{onResistance:.05,pulldown:false}},{type:"ComparatorElm",x:384,y:64,x2:480,y2:64}];
        const preview=await a.previewComponents(geometry);
        check(preview.circuitModified===false&&preview.components[0].type==="AnalogSwitchElm"&&preview.components[0].ports.length===3&&preview.components[1].ports.length===3,"preview geometry");
        check(a.getCircuit()===beforePreview&&a.listComponents().map(e=>e.id).join(",")===beforeIds,"preview does not mutate circuit or IDs");
        check(a.describeComponents(["dm","o","cir"]).every(x=>x.reviewed),"auxiliary knowledge");
        await a.loadCircuit('<cir ts="5e-6"/>',"strict");
        const [source,sw,op,cmp,behavior,label]=await a.addComponentsAsync([
            {type:"RailElm",x:64,y:64,x2:112,y2:64,parameters:{waveform:1,frequency:1000,maxVoltage:1,bias:2}},
            {type:"as2",x:192,y:64,x2:288,y2:64,parameters:{onResistance:.05,offResistance:1e8,threshold:2.5,inverted:false,pulldown:false}},
            {type:"OpAmpElm",x:384,y:64,x2:480,y2:64,parameters:{maxOut:5,minOut:0,gain:100000}},
            {type:"ComparatorElm",x:560,y:64,x2:656,y2:64},
            {type:"VCVSElm",x:64,y:224,x2:160,y2:224,parameters:{inputCount:1,expression:"2*a"}},
            {type:"ln",x:240,y:224,x2:288,y2:224,parameters:{label:"TEST_NODE"}}
        ]);
        const byId=id=>a.listComponents().find(x=>x.id===id);
        check(byId(source).parameters.frequency===1000&&byId(sw).parameters.onResistance===.05&&byId(sw).ports.length===4,"structured source and switch");
        check(byId(op).parameters.maxOut===5&&byId(cmp).ports[2].name.includes("open collector"),"structured amp and comparator");
        check(byId(behavior).parameters.expression==="2*a"&&byId(behavior).ports.length===3&&byId(label).label==="TEST_NODE","structured expression and label");
        a.updateComponent(behavior,{expression:"3*a"});
        a.updateComponent(sw,{inverted:true});
        check(byId(behavior).parameters.expression==="3*a"&&byId(sw).parameters.inverted===true,"live update");
        let badExpression=false;try{a.updateComponent(behavior,{expression:"integ(a)"});}catch{badExpression=true;}
        check(badExpression&&byId(behavior).parameters.expression==="3*a","invalid expression rejected before edit");
        const priorIdentity=a.listComponents().map(e=>({id:e.id,uid:e.uid,ref:e.ref}));
        const roundtrip=a.getCircuit();
        const validated=a.validateCircuit(roundtrip,false);
        check(validated.valid,JSON.stringify(validated.issues));
        await a.loadCircuit(roundtrip,"compatible");
        const restored=a.listComponents();
        check(restored.length===6&&restored.every(x=>/^u[0-9a-f]{32}$/.test(x.uid))&&new Set(restored.map(x=>x.uid)).size===6,"persistent identity format/uniqueness");
        check(restored.find(x=>x.type==="VCVSElm").parameters.expression==="3*a"&&restored.find(x=>x.type==="AnalogSwitch2Elm").parameters.inverted===true,"native XML roundtrip retains complex parameters");
        check(priorIdentity.every((e,i)=>restored[i].uid===e.uid&&restored[i].ref===e.ref&&restored[i].id!==e.id),"full XML preserves uid/ref but invalidates live IDs");
        const duplicateXml='<cir><r x="0 0 64 0" r="100" agent_uid="u00000000000000000000000000000001" agent_ref="RESISTOR_1"/><r x="0 64 64 64" r="200" agent_uid="u00000000000000000000000000000001" agent_ref="RESISTOR_1"/></cir>';
        check(!a.validateCircuit(duplicateXml,false).valid,"duplicate identity preflight");
        await a.loadCircuit(duplicateXml,"none");
        const repaired=a.listComponents();
        check(repaired.length===2&&repaired[0].uid==="u00000000000000000000000000000001"&&repaired[0].ref==="RESISTOR_1"&&repaired[0].uid!==repaired[1].uid&&repaired[0].ref!==repaired[1].ref,"permissive native import repairs duplicate identities");
        const preAppend=a.getDesign({pause:true});
        const appended=await a.addComponentsAsync([{type:"ResistorElm",x:160,y:64,x2:224,y2:64,parameters:{resistance:300}}],undefined,preAppend.revision);
        check(appended.length===1&&a.listComponents().length===3&&a.listComponents()[0].uid===repaired[0].uid,"revision-checked structural append");
        // Switch current sign, off leakage and power from a real solved circuit.
        await a.loadCircuit('<cir ts="5e-6"><R x="64 64 64 32" f="0" wf="0" maxv="5"/><as x="64 64 192 64" f="0" ron="10" roff="1000000" th="2.5"/><R x="128 80 128 112" f="0" wf="0" maxv="5"/><r x="192 64 192 160" f="0" r="90"/><g x="192 160 192 192" f="0"/></cir>',"strict");
        const switchElm=a.listComponents().find(e=>e.type==="AnalogSwitchElm");
        const switchSource=a.listComponents().find(e=>e.type==="RailElm"&&e.ports[0].x===128);
        const swSig="I("+switchElm.id+".0)",outSig="I("+switchElm.id+".1)",ctrlSig="I("+switchElm.id+".2)",pSig="P("+switchElm.id+")";
        const swRun=await a.simulateTransient({duration:.001,mode:"fast",start:"reset",signals:[swSig,outSig,ctrlSig,pSig],measurements:[{signal:swSig,metrics:["mean","min","max"]},{signal:outSig,metrics:["mean"]},{signal:ctrlSig,metrics:["mean"]},{signal:pSig,metrics:["mean","min","max"]}]});
        check(swRun.targetReached,JSON.stringify(swRun));
        const means=swRun.measurements.map(m=>m.values.mean);
        check(Math.abs(means[0]-.05)<1e-5&&Math.abs(means[1]+.05)<1e-5&&Math.abs(means[2])<1e-10&&Math.abs(means[3]-.025)<1e-5,"switch current/power "+JSON.stringify(means));
        check(Math.abs(swRun.measurements[0].values.min-.05)<1e-5&&Math.abs(swRun.measurements[0].values.max-.05)<1e-5&&Math.abs(swRun.measurements[3].values.max-.025)<1e-5,"no inconsistent accepted cold-start sample");
        a.updateComponent(switchSource.id,{maxVoltage:0});
        const off=await a.simulateTransient({duration:.001,mode:"fast",signals:[swSig],measurements:[{signal:swSig,metrics:["mean","min","max"]}]});
        check(off.targetReached&&["mean","min","max"].every(k=>Math.abs(off.measurements[0].values[k]-5/1000090)<1e-8),"off leakage and transition "+JSON.stringify(off.measurements));
        // Net-centric build, actual solver, snapshots and semantic diff.
        await a.loadCircuit('<cir ts="5e-6"/>',"strict");
        const empty=a.getDesign({pause:true}),emptyXml=a.getCircuit();
        const buildComponents=[
            {ref:"V1",type:"DCVoltageElm",parameters:{maxVoltage:6}},
            {ref:"R1",type:"r",parameters:{resistance:1000}},
            {ref:"R2",type:"ResistorElm",parameters:{resistance:2000}},
            {ref:"G1",type:"g"}
        ];
        const buildNets=[
            {name:"VIN_BUILD",pins:[{ref:"V1",pin:1},{ref:"R1",pin:0}]},
            {name:"OUT_BUILD",pins:[{ref:"R1",pin:1},{ref:"R2",pin:0}]},
            {name:"GND_BUILD",pins:[{ref:"V1",pin:0},{ref:"R2",pin:1},{ref:"G1",pin:0}]}
        ];
        let badBuild=false;try{await a.buildCircuit({expectedRevision:empty.revision,components:buildComponents,nets:[...buildNets,{name:"INVALID",pins:[{ref:"R2",pin:99}]}]});}catch{badBuild=true;}
        check(badBuild&&a.getCircuit()===emptyXml&&a.listComponents().length===0,"invalid build leaves empty design unchanged");
        let rejectedWire=false;try{await a.buildCircuit({expectedRevision:empty.revision,components:[{ref:"W1",type:"w"}],nets:[]});}catch(e){rejectedWire=String(e).includes("declare connections in nets");}
        check(rejectedWire&&a.getCircuit()===emptyXml,"explicit wire alias rejected in net-centric build");
        const built=await a.buildCircuit({expectedRevision:empty.revision,components:buildComponents,nets:buildNets});
        check(built.applied&&built.components.length===4&&built.labels.length===7,"structured net build");
        const builtRun=await a.simulateTransient({duration:.001,start:"reset",mode:"fast",signals:["V(OUT_BUILD)"],measurements:[{signal:"V(OUT_BUILD)",metrics:["mean"]}]});
        check(builtRun.targetReached&&Math.abs(builtRun.measurements[0].values.mean-4)<.02,"real built divider");
        const base=a.saveSnapshot("divider",true),baseId=base.snapshot.snapshotId;
        check(base.xml.includes("agent_uid")&&a.listSnapshots().length===1,"snapshot capture");
        const baseDesign=a.getDesign(),topId=built.components.find(e=>e.ref==="R1").uid;
        const changedDesign=a.patchCircuit(baseDesign.revision,[{op:"set_parameters",id:topId,parameters:{resistance:2000}}]);
        const delta=a.diffCircuit(baseId).delta;
        check(!delta.equal&&delta.counts.changed===1&&delta.changed[0].uid===topId&&delta.changed[0].fields.includes("r")&&delta.counts.added===0&&delta.counts.removed===0,"UID-based parameter diff");
        const other=a.saveSnapshot("changed");
        check(a.diffCircuit(baseId,other.snapshot.snapshotId).delta.counts.changed===1,"snapshot to snapshot diff");
        let restoreConflict=false;try{await a.restoreSnapshot(baseId,baseDesign.revision);}catch(e){restoreConflict=String(e).includes("REVISION_CONFLICT");}
        check(restoreConflict,"stale restore rejected");
        const restoredBuild=await a.restoreSnapshot(baseId,changedDesign.revision);
        check(restoredBuild.restored&&restoredBuild.matchesSavedDesign&&a.diffCircuit(baseId).delta.equal,"native restore and design equality "+JSON.stringify(restoredBuild.delta));
        const rebuiltRun=await a.simulateTransient({duration:.001,start:"reset",mode:"fast",signals:["V(OUT_BUILD)"],measurements:[{signal:"V(OUT_BUILD)",metrics:["mean"]}]});
        check(rebuiltRun.targetReached&&Math.abs(rebuiltRun.measurements[0].values.mean-4)<.02,"restored circuit solves");
        const liveBuild=a.getDesign(),outLabel=built.labels.find(e=>e.name==="OUT_BUILD");
        const outLabels=a.listComponents().filter(e=>e.label==="OUT_BUILD");
        let mixedDelete=false;try{a.disconnectLabels(liveBuild.revision,[outLabel.uid,topId]);}catch{mixedDelete=true;}
        check(mixedDelete&&a.getDesign().revision===liveBuild.revision,"invalid label removal is nonmutating");
        const disconnected=a.disconnectLabels(liveBuild.revision,[outLabels[0].uid]);
        check(disconnected.applied&&a.diffCircuit(baseId).delta.counts.removed===1,"explicit label removal diff");
        const r1Port=a.listComponents().find(e=>e.uid===topId);
        const remainingOut=a.listComponents().find(e=>e.label==="OUT_BUILD");
        const missingPort=r1Port.ports[1].x===remainingOut.ports[0].x&&r1Port.ports[1].y===remainingOut.ports[0].y?{id:"R2",pin:0}:{id:"R1",pin:1};
        const recon=a.connect([missingPort],"OUT_BUILD",disconnected.revision);
        check(recon.added.length===1,"revision-checked reconnect by ref");
        const reconnected=await a.simulateTransient({duration:.001,mode:"fast",start:"reset",signals:["V(OUT_BUILD)"],measurements:[{signal:"V(OUT_BUILD)",metrics:["mean"]}]});
        check(reconnected.targetReached&&Math.abs(reconnected.measurements[0].values.mean-4)<.02,"reconnected circuit solves");
        // Native saved capacitor voltages change during simulation, but not
        // the design-only comparison. Explicitly test with a dynamic RC fixture.
        await a.loadCircuit('<cir ts="5e-6"><R x="64 64 64 32" f="0" wf="0" maxv="5"/><r x="64 64 160 64" f="0" r="1000"/><c x="160 64 160 160" f="2" c="0.000001" iv="0" sr="0"/><g x="160 160 160 192" f="0"/><ln x="160 64 208 64" f="0" te="RC_OUT"/></cir>',"strict");
        const rcBase=a.saveSnapshot("RC design");
        const rcRun=await a.simulateTransient({duration:.005,mode:"fast",start:"reset",signals:["V(RC_OUT)"],measurements:[{signal:"V(RC_OUT)",metrics:["max"]}]});
        check(rcRun.targetReached&&rcRun.measurements[0].values.max>4.9&&a.diffCircuit(rcBase.snapshot.snapshotId).delta.equal,"dynamic capacitor state excluded from design diff");
        // Mixed topology transaction using the real native simulator.
        await a.loadCircuit('<cir ts="5e-6"/>',"strict");
        const mixedBase=await a.buildCircuit({expectedRevision:a.getDesign({pause:true}).revision,components:buildComponents,nets:buildNets});
        const initialMixed=a.getDesign({includeXml:true}),oldTop=mixedBase.components.find(e=>e.ref==="R1"),oldBottom=mixedBase.components.find(e=>e.ref==="R2"),oldV=mixedBase.components.find(e=>e.ref==="V1");
        const beforeStatic=a.analyzeCircuit();
        check(beforeStatic.coverage==="reviewed_scalar"&&beforeStatic.counts.errors===0&&a.getCircuit()===initialMixed.xml,"read-only static graph before solving");
        const outTopLabel=a.listComponents().find(e=>e.label==="OUT_BUILD"&&e.ports[0].x===a.listComponents().find(c=>c.uid===oldTop.uid).ports[1].x&&e.ports[0].y===a.listComponents().find(c=>c.uid===oldTop.uid).ports[1].y);
        const r2Before=a.listComponents().find(e=>e.uid===oldBottom.uid);
        const r2Labels=a.listComponents().filter(e=>e.label&&e.ports.some(p=>r2Before.ports.some(q=>p.x===q.x&&p.y===q.y)));
        check(outTopLabel&&r2Labels.length===2,"transaction fixture labels");
        let invalidMixed=false;
        try{await a.patchCircuitAsync(initialMixed.revision,[{op:"remove",id:oldTop.uid},{op:"add",component:{ref:"R3",type:"ResistorElm",x:160,y:600,x2:256,y2:600,parameters:{resistance:1000}}},{op:"connect",name:"INVALID",pins:[{id:"R3",pin:99}]}]);}catch{invalidMixed=true;}
        check(invalidMixed&&a.getCircuit()===initialMixed.xml&&a.listComponents().some(e=>e.id===oldTop.id),"invalid mixed plan no partial commit");
        const mixed=await a.patchCircuitAsync(initialMixed.revision,[
            {op:"set_parameters",id:oldTop.uid,parameters:{resistance:2000}},
            {op:"replace",id:oldBottom.uid,component:{type:"r",x:64,y:800,x2:160,y2:800,parameters:{resistance:2000}}},
            ...r2Labels.map(e=>({op:"remove",id:e.uid})),
            {op:"move",id:outTopLabel.uid,dx:0,dy:512},
            {op:"connect",name:"OUT_BUILD",pins:[{id:"R1",pin:1},{id:"R2",pin:0}]},
            {op:"connect",name:"GND_BUILD",pins:[{id:"R2",pin:1}]},
            {op:"add",component:{ref:"R_EXTRA",type:"r",x:800,y:800,x2:896,y2:800,parameters:{resistance:4000}}},
            {op:"connect",name:"OUT_BUILD",pins:[{id:"R_EXTRA",pin:0}]},
            {op:"connect",name:"GND_BUILD",pins:[{id:"R_EXTRA",pin:1}]}
        ]);
        check(mixed.applied&&mixed.topologyChanged&&mixed.removed.some(e=>e.uid===oldBottom.uid)&&mixed.added.some(e=>e.ref==="R2"&&e.uid!==oldBottom.uid),"mixed replace identity contract");
        const afterMixed=a.listComponents();
        check(afterMixed.some(e=>e.id===oldV.id&&e.uid===oldV.uid)&&afterMixed.some(e=>e.id===oldTop.id&&e.uid===oldTop.uid&&e.parameters.resistance===2000),"retained live identities");
        const mixedRun=await a.simulateTransient({duration:.001,start:"reset",mode:"fast",signals:["V(OUT_BUILD)"],measurements:[{signal:"V(OUT_BUILD)",metrics:["mean"]}]});
        check(mixedRun.targetReached&&Math.abs(mixedRun.measurements[0].values.mean-2.4)<.02,"mixed topology divider 2.4 V "+JSON.stringify(mixedRun.measurements));
        const mixedGraph=a.queryTopology();
        check(mixedGraph.available&&mixedGraph.nets.some(n=>n.terminals.some(t=>t.ref==="R_EXTRA"&&t.pin===0)&&n.terminals.some(t=>t.ref==="R1"&&t.pin===1)),"native topology after mixed edit");
        await a.loadCircuit('<cir><R x="64 64 64 32" f="0" wf="0" maxv="5"/><R x="64 64 96 64" f="0" wf="0" maxv="3"/><r x="64 64 160 64" f="0" r="1000"/><R x="256 64 256 32" f="0" wf="0" maxv="2"/><g x="256 64 256 96" f="0"/></cir>',"strict");
        const faultXml=a.getCircuit(),fault=a.analyzeCircuit();
        check(fault.issues.some(i=>i.code==="CONFLICTING_IDEAL_DC_SOURCES")&&fault.issues.some(i=>i.code==="IDEAL_DC_SOURCE_SHORT")&&fault.issues.some(i=>i.code==="DANGLING_PIN_CANDIDATE")&&a.getCircuit()===faultXml,"static fault detection without solving");
        // Native mixed-signal truth table through the shared structured registry.
        await a.loadCircuit('<cir ts="5e-6"/>',"strict");
        const gateNames=["And","Nand","Or","Nor","Xor","Xnor"];
        const digitalComponents=[
            {ref:"A",type:"RailElm",parameters:{waveform:0,maxVoltage:5}},
            {ref:"B",type:"RailElm",parameters:{waveform:0,maxVoltage:0}},
            ...gateNames.map((name,i)=>({ref:"GATE_"+i,type:name+"GateElm",parameters:{inputCount:2,highVoltage:5,propagationDelay:0}})),
            {ref:"NOT_A",type:"InverterElm",parameters:{highVoltage:5,slewRate:0.5}},
            {ref:"INDICATOR",type:"LogicOutputElm",parameters:{threshold:2.5}},
            {ref:"THREE_INPUT",type:"AndGateElm",parameters:{inputCount:3,highVoltage:5}}
        ];
        const digitalNets=[
            {name:"INPUT_A",pins:[{ref:"A",pin:0},...gateNames.map((_,i)=>({ref:"GATE_"+i,pin:0})),{ref:"NOT_A",pin:0},{ref:"THREE_INPUT",pin:0},{ref:"THREE_INPUT",pin:2}]},
            {name:"INPUT_B",pins:[{ref:"B",pin:0},...gateNames.map((_,i)=>({ref:"GATE_"+i,pin:1})),{ref:"THREE_INPUT",pin:1}]},
            ...gateNames.map((_,i)=>({name:"OUT_"+i,pins:[{ref:"GATE_"+i,pin:2},...(i===0?[{ref:"INDICATOR",pin:0}]:[])]})),
            {name:"OUT_NOT",pins:[{ref:"NOT_A",pin:1}]},
            {name:"OUT_THREE",pins:[{ref:"THREE_INPUT",pin:3}]}
        ];
        const digital=await a.buildCircuit({expectedRevision:a.getDesign({pause:true}).revision,components:digitalComponents,nets:digitalNets});
        check(digital.applied&&a.listComponents().find(e=>e.ref==="THREE_INPUT").ports.length===4,"native dynamic gate pin count");
        check(a.validateCircuit(a.getCircuit(),true).valid,"reviewed digital XML roundtrip "+JSON.stringify(a.validateCircuit(a.getCircuit(),true).issues));
        const sigs=[...gateNames.map((_,i)=>"V(OUT_"+i+")"),"V(OUT_NOT)","V(OUT_THREE)"];
        const measureDigital=async(expected)=>{
            const run=await a.simulateTransient({duration:.001,mode:"fast",start:"reset",signals:sigs,measurements:sigs.map(signal=>({signal,metrics:["mean"]}))});
            check(run.targetReached&&run.measurements.every((m,i)=>Math.abs(m.values.mean-expected[i])<.1),"digital truth values "+JSON.stringify(run.measurements));
        };
        await measureDigital([0,5,5,0,5,0,0,0]);
        const inputB=digital.components.find(e=>e.ref==="B");
        a.patchCircuit(a.getDesign().revision,[{op:"set_parameters",id:inputB.uid,parameters:{maxVoltage:5}}]);
        await measureDigital([5,0,5,0,0,5,0,5]);
        await a.loadCircuit('<cir ts="5e-6"/>',"strict");
        const currentBuilt=await a.buildCircuit({expectedRevision:a.getDesign({pause:true}).revision,components:[
            {ref:"ISRC",type:"CurrentElm",parameters:{currentValue:.001,maxVoltage:0}},
            {ref:"LOAD",type:"ResistorElm",parameters:{resistance:2000}},
            {ref:"GND1",type:"GroundElm"}
        ],nets:[
            {name:"CURRENT_OUT",pins:[{ref:"ISRC",pin:1},{ref:"LOAD",pin:0}]},
            {name:"CURRENT_GND",pins:[{ref:"ISRC",pin:0},{ref:"LOAD",pin:1},{ref:"GND1",pin:0}]}
        ]});
        const currentSig="I("+currentBuilt.components.find(e=>e.ref==="ISRC").id+")";
        const currentRun=await a.simulateTransient({duration:.001,mode:"fast",start:"reset",signals:["V(CURRENT_OUT)",currentSig],measurements:[{signal:"V(CURRENT_OUT)",metrics:["mean"]},{signal:currentSig,metrics:["mean"]}]});
        check(currentRun.targetReached&&Math.abs(currentRun.measurements[0].values.mean-2)<.01&&Math.abs(currentRun.measurements[1].values.mean-.001)<1e-7,"native current source "+JSON.stringify(currentRun.measurements));
        const cancelledBase=a.getDesign({includeXml:true}),controller=new AbortController();
        controller.abort();
        let cancelled=false;try{await a.patchCircuitAsync(cancelledBase.revision,[{op:"remove",id:"LOAD"}],controller.signal);}catch{cancelled=true;}
        check(cancelled&&a.getCircuit()===cancelledBase.xml,"cancel before structural commit");
        return {first,second,count,dc:run3.measurements[0].values,ac:acMetrics,knowledge:"PASS",validation:"PASS",complexEdit:"PASS",preview:"PASS",switchPower:"PASS",timerFree:"PASS",continuation:"PASS",diodeModels:"PASS",modelFamilies:"PASS",parameterPatch:"PASS",identity:"PASS",nativeTopology:"PASS",revisionAppend:"PASS",structuredBuild:"PASS",designSnapshot:"PASS",designDiff:"PASS",labelEdit:"PASS",mixedPatch:"PASS",staticAnalysis:"PASS",digitalGates:"PASS",currentSource:"PASS",cancelledPatch:"PASS",interactive:ac.performance,fast:fastAc.performance};
    })()`);
    // Real editor keyboard handlers, rather than simulating undo by reimport.
    type EditorIdentity={uid:string;ref:string};
    function readIdentity(value:unknown):EditorIdentity {
        if(!value||typeof value!=="object"||!("uid" in value)||!("ref" in value)||
            typeof value.uid!=="string"||typeof value.ref!=="string"||
            !/^u[0-9a-f]{32}$/.test(value.uid)||!/^[A-Z][A-Z0-9_]{0,63}$/.test(value.ref))
            throw Error("Invalid editor identity: "+JSON.stringify(value));
        return {uid:value.uid,ref:value.ref};
    }
    function readIdentities(value:unknown):EditorIdentity[] {
        if(!Array.isArray(value))throw Error("Expected editor identity array");
        return value.map(readIdentity);
    }
    const originalIdentity=readIdentity(await page.evaluate(String.raw`(async()=>{
        const a=window.CircuitJS1.agent;
        await a.loadCircuit('<cir><r x="64 64 160 64" f="0" r="1000"/></cir>',"strict");
        a.pause();
        document.activeElement?.blur();
        window.getSelection()?.removeAllRanges();
        return a.listComponents()[0];
    })()`));
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Control+v");
    await page.waitForFunction("window.CircuitJS1.agent.listComponents().length===2");
    const pasted=readIdentities(await page.evaluate("window.CircuitJS1.agent.listComponents()"));
    const copy=pasted.find((e:{uid:string})=>e.uid!==originalIdentity.uid);
    if(!copy||copy.ref===originalIdentity.ref||!pasted.some((e:{uid:string;ref:string})=>e.uid===originalIdentity.uid&&e.ref===originalIdentity.ref))throw Error("Native copy/paste identity collision");
    await page.keyboard.press("Control+z");
    await page.waitForFunction("window.CircuitJS1.agent.listComponents().length===1");
    const undone=readIdentity(await page.evaluate("window.CircuitJS1.agent.listComponents()[0]"));
    if(undone.uid!==originalIdentity.uid||undone.ref!==originalIdentity.ref)throw Error("Native undo lost identity");
    await page.keyboard.press("Control+y");
    await page.waitForFunction("window.CircuitJS1.agent.listComponents().length===2");
    const redone=readIdentities(await page.evaluate("window.CircuitJS1.agent.listComponents()"));
    if(!redone.some((e:{uid:string;ref:string})=>e.uid===copy.uid&&e.ref===copy.ref)||!redone.some((e:{uid:string;ref:string})=>e.uid===originalIdentity.uid&&e.ref===originalIdentity.ref))throw Error("Native redo lost copied identity");
    console.log("Agent bridge smoke PASS", result, {editorCopyUndoRedo:"PASS"});
} finally {
    await browser?.close();
    await server.close();
}
