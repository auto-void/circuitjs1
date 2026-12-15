// Per-run counters and wall-clock instrumentation; no changes to solver equations.
export type RunMode="interactive"|"fast";
export function makeRunProfile(mode:RunMode){
    return {mode,lastPaintAt:0,frames:0,paintedFrames:0,skippedPaints:0,solverBatches:0,attemptedSteps:0,rejectedSteps:0,solverIterations:0,
        analysisMs:0,scopeSetupMs:0,solverBatchMs:0,wireMs:0,captureMs:0,scopeAndStepHookMs:0,paintMs:0,minAcceptedStep:Infinity,maxAcceptedStep:0};
}
export type RunProfile=ReturnType<typeof makeRunProfile>;
export function summarizeProfile(p:RunProfile,acceptedSteps:number,wallTimeMs:number,measurementMs:number){
    return {mode:p.mode,wallTimeMs,acceptedStepsPerSecond:wallTimeMs>0?acceptedSteps*1000/wallTimeMs:null,solverBatches:p.solverBatches,frames:p.frames,paintedFrames:p.paintedFrames,skippedPaints:p.skippedPaints,
        attemptedSteps:p.attemptedSteps,rejectedSteps:p.rejectedSteps,solverIterations:p.solverIterations,iterationsPerAcceptedStep:acceptedSteps?p.solverIterations/acceptedSteps:null,
        minAcceptedStep:Number.isFinite(p.minAcceptedStep)?p.minAcceptedStep:null,maxAcceptedStep:p.maxAcceptedStep||null,
        analysisMs:p.analysisMs,scopeSetupMs:p.scopeSetupMs,solverBatchMs:p.solverBatchMs,wireMs:p.wireMs,captureMs:p.captureMs,scopeAndStepHookMs:p.scopeAndStepHookMs,paintMs:p.paintMs,measurementMs,
        otherWallMs:Math.max(0,wallTimeMs-p.analysisMs-p.scopeSetupMs-p.solverBatchMs-p.paintMs),
        timingNote:"solverBatchMs includes wireMs, captureMs and scopeAndStepHookMs; do not add nested timings twice. otherWallMs includes scheduling and uninstrumented work, not CPU idle time. Fast mode changes batch cadence; adaptive stepping may choose different accepted step sequences."};
}
