require('../shared/core.js');
const {
  DEFAULT_SETTINGS,
  K_WEIGHTING_PARAMS,
  computePlayerVolumeLimiterCeilingDb,
  computeSignalGateActive,
  normalizeSettings
} = globalThis.WebVolumeBalancerCore;
const {
  POLICY_REVISION,
  DEFAULT_PARAMS,
  createProgrammeParams,
  ProgrammeLoudnessEstimator,
  computeTargetGainDb,
  computeTransitionCeilingDb,
  dbToEnergy
} = require('../shared/programme-leveler-policy.js');

function assert(name, condition, details = '') {
  if (condition) console.log(`OK   ${name}`);
  else {
    console.error(`FAIL ${name}${details ? `: ${details}` : ''}`);
    process.exitCode = 1;
  }
}

function close(actual, expected, tolerance = 0.01) {
  return Math.abs(actual - expected) <= tolerance;
}

assert('settings preserve known preset', normalizeSettings({ preset: 'night' }).preset === 'night');
assert('settings classify unknown preset as custom', normalizeSettings({ preset: 'mystery' }).preset === 'custom');
assert('default settings retain independent full-strength controls', DEFAULT_SETTINGS.cutStrength === 100 && DEFAULT_SETTINGS.liftStrength === 100);
assert('default settings use the balanced loudness target', DEFAULT_SETTINGS.targetLoudnessDb === -19);
assert('target loudness is clamped to the supported safe range', normalizeSettings({ targetLoudnessDb: -30 }).targetLoudnessDb === -22 && normalizeSettings({ targetLoudnessDb: -10 }).targetLoudnessDb === -16);
assert('K-weighting constants remain the BS.1770 biquad approximation', K_WEIGHTING_PARAMS.shelfGainDb > 3.9 && K_WEIGHTING_PARAMS.highpassFrequencyHz > 38);
assert('programme controller exposes its runtime policy revision', POLICY_REVISION === 'fusion-closed-loop-v1');

const gateOpen = computeSignalGateActive({ wasActive: false, energyDb: -60, peak: 0.001 });
const gateCloseHeld = computeSignalGateActive({ wasActive: true, energyDb: -65, peak: 0.0003 });
const gateClosed = computeSignalGateActive({ wasActive: true, energyDb: -72, peak: 0.0001 });
assert('signal gate uses hysteresis around the noise floor', gateOpen && gateCloseHeld && !gateClosed);

const estimator = new ProgrammeLoudnessEstimator();
estimator.addBlock(dbToEnergy(-80));
assert('absolute gate rejects sub-floor blocks', estimator.snapshot().acceptedBlocks === 0);
for (let index = 0; index < 12; index += 1) estimator.addBlock(dbToEnergy(-24));
assert(
  'programme confidence reaches one after short-form representative evidence',
  estimator.snapshot().acceptedBlocks === 12 && estimator.snapshot().confidence === 1,
  JSON.stringify(estimator.snapshot())
);
assert('steady programme estimate is accurate', close(estimator.snapshot().programmeDb, -24, 0.05), JSON.stringify(estimator.snapshot()));

const gated = new ProgrammeLoudnessEstimator();
for (let index = 0; index < 20; index += 1) gated.addBlock(dbToEnergy(-20));
for (let index = 0; index < 5; index += 1) gated.addBlock(dbToEnergy(-40));
assert(
  'relative gate keeps very quiet tails from redefining the programme centre',
  gated.snapshot().programmeDb > -20.5,
  JSON.stringify(gated.snapshot())
);
for (let index = 0; index < 20; index += 1) gated.addBlock(dbToEnergy(-30));
assert(
  'cumulative programme state does not chase the latest window',
  gated.snapshot().programmeDb > -25 && gated.snapshot().programmeDb < -19,
  JSON.stringify(gated.snapshot())
);
gated.reset();
assert('explicit boundary reset clears accumulated programme state', gated.snapshot().acceptedBlocks === 0 && gated.snapshot().programmeDb === null);

function gain(input) {
  return computeTargetGainDb({
    enabled: true,
    signalActive: true,
    cutStrength: 100,
    liftStrength: 100,
    programmeDb: DEFAULT_PARAMS.programmeTargetDb,
    confidence: 1,
    momentaryDb: DEFAULT_PARAMS.programmeTargetDb,
    fastDb: DEFAULT_PARAMS.programmeTargetDb,
    peakDb: -12,
    limiterCeilingDb: -3,
    canLift: true,
    ...input
  });
}

assert('disabled policy returns unity', gain({ enabled: false }).targetGainDb === 0);
assert('zero strength returns unity', gain({ cutStrength: 0, liftStrength: 0 }).targetGainDb === 0);
assert('programme at target stays at unity', close(gain({}).targetGainDb, 0));
const loud = gain({ programmeDb: -12, momentaryDb: -12, fastDb: -12, peakDb: -6 });
assert('loud programme receives downward correction', loud.targetGainDb < -6.0 && loud.targetGainDb > -7.2, JSON.stringify(loud));
const quiet = gain({ programmeDb: -35, momentaryDb: -35, fastDb: -35, peakDb: -24 });
assert('quiet programme receives soft-knee upward correction', quiet.targetGainDb > 13.5 && quiet.targetGainDb < 15.5, JSON.stringify(quiet));
const dip = { momentaryDb: -34, fastDb: -34, peakDb: -30 };
const dipFree = gain(dip);
const dipHeld = gain({ ...dip, liftHoldDb: -19 });
const dipLearned = gain({ ...dip, liftHoldDb: -19, liftHoldMarginDb: 2 });
assert('a dip without a hold level receives bounded monotonic upward detail', close(dipFree.dynamicsCorrectionDb, 0.38 * 13), JSON.stringify(dipFree));
assert('a held dip is lifted only as far as the hold margin', close(dipHeld.dynamicsCorrectionDb, 0.38 * 4), JSON.stringify(dipHeld));
assert('a learned pause level is lifted least', close(dipLearned.dynamicsCorrectionDb, 0), JSON.stringify(dipLearned));
assert('a hold level below the momentary level changes nothing', close(gain({ ...dip, liftHoldDb: -50 }).dynamicsCorrectionDb, dipFree.dynamicsCorrectionDb));
const loudWithHold = gain({ momentaryDb: -9, fastDb: -9, peakDb: -4, liftHoldDb: -9 });
const loudNoHold = gain({ momentaryDb: -9, fastDb: -9, peakDb: -4 });
assert('the hold level never changes downward correction', close(loudWithHold.targetGainDb, loudNoHold.targetGainDb), JSON.stringify(loudWithHold));
const strongParams = createProgrammeParams(-16, 'speech');
const strongQuiet = computeTargetGainDb({
  enabled: true,
  signalActive: true,
  cutStrength: 100,
  liftStrength: 100,
  programmeDb: -37.25,
  confidence: 1,
  momentaryDb: -37.25,
  fastDb: -37.25,
  peakDb: -40,
  limiterCeilingDb: -3,
  canLift: true
}, strongParams);
assert('speech mode with strong target lifts a quiet voice cleanly within its cap', strongQuiet.targetGainDb > 16 && strongQuiet.targetGainDb <= strongParams.maxLiftDb + 0.01, JSON.stringify(strongQuiet));
assert('listening modes produce distinct calibrated policy bounds', strongParams.programmeTargetDb === -16 && strongParams.maxLiftDb === 22 && createProgrammeParams(-19, 'music').maxDynamicsLiftDb === 2 && createProgrammeParams(-21, 'night').maxDynamicsCutDb === 12);
const loudMoment = gain({ programmeDb: -20, momentaryDb: -12, fastDb: -12, peakDb: -6 });
const quietMoment = gain({ programmeDb: -20, momentaryDb: -28, fastDb: -28, peakDb: -18 });
assert('within-programme loud moments are compressed moderately around the centre', loudMoment.dynamicsCorrectionDb < -2 && loudMoment.dynamicsCorrectionDb > -4, JSON.stringify(loudMoment));
assert('within-programme quiet moments receive moderate detail lift without flattening contrast', quietMoment.dynamicsCorrectionDb > 1.5 && quietMoment.dynamicsCorrectionDb < 4, JSON.stringify(quietMoment));
const liveBed = gain({ programmeDb: -14, momentaryDb: -60, fastDb: -60, peakDb: -52 });
assert(
  'a loud programme quiet bed cannot become a second full-volume programme',
  liveBed.dynamicsCorrectionDb === 0 && liveBed.targetGainDb < 0,
  JSON.stringify(liveBed)
);
const noiseFloorProgramme = gain({ programmeDb: -60, momentaryDb: -60, fastDb: -60, peakDb: -52, foregroundConfidence: 0 });
assert('deep noise floor programme receives zero baseline lift', noiseFloorProgramme.targetGainDb === 0, JSON.stringify(noiseFloorProgramme));
const cliffBelow = gain({ programmeDb: -32, momentaryDb: -28, fastDb: -16.01, peakDb: -10 });
const cliffAbove = gain({ programmeDb: -32, momentaryDb: -28, fastDb: -15.99, peakDb: -10 });
assert('predicted-output fast protection is continuous with zero cliff jump', Math.abs(cliffBelow.targetGainDb - cliffAbove.targetGainDb) < 0.05, JSON.stringify({ cliffBelow, cliffAbove }));
const coldLoud = gain({ programmeDb: null, confidence: 0, momentaryDb: -10, fastDb: -10, peakDb: -5 });
const coldQuiet = gain({ programmeDb: null, confidence: 0, momentaryDb: -35, fastDb: -35, peakDb: -24 });
assert('cold-start fast cut acts before programme confidence', coldLoud.targetGainDb <= -4.5, JSON.stringify(coldLoud));
assert('cold-start upward gain waits for programme confidence', coldQuiet.targetGainDb === 0, JSON.stringify(coldQuiet));
const peakBound = gain({ programmeDb: -45, momentaryDb: -45, fastDb: -45, peakDb: -4 });
assert('upward gain is bounded by captured peak budget', peakBound.targetGainDb <= 2.51 && peakBound.liftBudgetDb <= 2.51, JSON.stringify(peakBound));
assert('lift slider zero leaves only downward policy', gain({ programmeDb: -35, momentaryDb: -35, fastDb: -35, liftStrength: 0 }).targetGainDb === 0);
assert('cut slider zero leaves loud programme unattenuated', gain({ programmeDb: -12, momentaryDb: -12, fastDb: -12, peakDb: -6, cutStrength: 0 }).targetGainDb === 0);

assert('adaptive transition defaults to target plus six dB crest', close(computeTransitionCeilingDb({ baseCeilingDb: -3, cutStrength: 100 }), -13));
assert('recent quiet output cannot tighten the next onset below the programme safety crest', close(computeTransitionCeilingDb({ baseCeilingDb: -3, recentOutputPeakDb: -20, cutStrength: 100 }), -13));
assert('transition protection follows cut strength', close(computeTransitionCeilingDb({ baseCeilingDb: -3, recentOutputPeakDb: -20, cutStrength: 50 }), -8));
assert('zero cut keeps the ordinary limiter ceiling', close(computeTransitionCeilingDb({ baseCeilingDb: -3, recentOutputPeakDb: -20, cutStrength: 0 }), -3));

assert('player volume scales the sample limiter ceiling', close(computePlayerVolumeLimiterCeilingDb({ playerVolumeCap: 0.25, respectPlayerVolume: true }, { limiterCeilingDb: -3 }), -15.041, 0.01));
assert('disabling player-volume safety keeps the base ceiling', computePlayerVolumeLimiterCeilingDb({ playerVolumeCap: 0.25, respectPlayerVolume: false }, { limiterCeilingDb: -3 }) === -3);
assert('policy bounds enforce controlled lift, peak budget, and monotonic dynamics', DEFAULT_PARAMS.maxLiftDb === 18 && DEFAULT_PARAMS.maxCutDb === 24 && DEFAULT_PARAMS.liftLimiterBudgetDb === 2.0 && DEFAULT_PARAMS.maxDynamicsLiftDb === 6);

if (process.exitCode) process.exit(process.exitCode);
