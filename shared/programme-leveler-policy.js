(function initLoudEaseProgrammePolicy(global) {
  if (global.LoudEaseProgrammePolicy) {
    return;
  }

  const DB_FLOOR_ENERGY = 1e-12;
  const POLICY_REVISION = 'fusion-closed-loop-v1';
  const DEFAULT_PARAMS = Object.freeze({
    mode: 'balanced',
    programmeTargetDb: -19,
    absoluteGateDb: -70,
    relativeGateDb: 10,
    histogramMinDb: -70,
    histogramMaxDb: 0,
    histogramBinDb: 0.5,
    leakyTauSeconds: 45,
    burstJumpDb: 12,
    burstAbsoluteFloorDb: -14,
    burstReturnMarginDb: 4,
    burstMergeBlocks: 200,
    programmeDeadbandDb: 0.25,
    dynamicsDeadbandDb: 2.0,
    dynamicsAmount: 0.38,
    dynamicsUpAmount: 0.38,
    dynamicsDownAmount: 0.45,
    maxDynamicsLiftDb: 6,
    maxDynamicsCutDb: 8,
    programmeFloorMinDb: -56,
    programmeFloorSpanDb: 6,
    dynamicsLiftFloorDb: -48,
    dynamicsLiftFloorKneeDb: 8,
    liftHoldMarginDb: 6,
    fastCutMarginDb: 4.0,
    fastKneeWidthDb: 2,
    maxCutDb: 24,
    maxLiftDb: 18,
    coldLiftCapDb: 7,
    noiseLiftCapDb: 2,
    liftKneeDb: 12,
    liftHighSlope: 0.65,
    liftLimiterBudgetDb: 2.0,
    closedLoopMaxTrimDb: 2.5,
    closedLoopTauSeconds: 4,
    liftAttackSeconds: 0.55,
    liftReleaseSeconds: 0.18,
    maxSlewDbPerSec: 10,
    coldSlewDbPerSec: 18,
    confidenceStartBlocks: 1,
    confidenceFullBlocks: 12,
    transitionDefaultCrestDb: 6
  });

  const MODE_OVERRIDES = Object.freeze({
    balanced: Object.freeze({
      mode: 'balanced',
      programmeTargetDb: -19,
      dynamicsAmount: 0.38,
      dynamicsUpAmount: 0.38,
      dynamicsDownAmount: 0.45,
      dynamicsDeadbandDb: 2.0,
      maxDynamicsLiftDb: 6,
      maxDynamicsCutDb: 8,
      maxLiftDb: 18,
      coldLiftCapDb: 7,
      noiseLiftCapDb: 2,
      liftLimiterBudgetDb: 2.0,
      closedLoopMaxTrimDb: 2.5,
      closedLoopTauSeconds: 4,
      liftAttackSeconds: 0.55,
      liftReleaseSeconds: 0.18,
      maxSlewDbPerSec: 10,
      coldSlewDbPerSec: 18
    }),
    speech: Object.freeze({
      mode: 'speech',
      programmeTargetDb: -18,
      dynamicsAmount: 0.55,
      dynamicsUpAmount: 0.55,
      dynamicsDownAmount: 0.55,
      dynamicsDeadbandDb: 1.5,
      maxDynamicsLiftDb: 9,
      maxDynamicsCutDb: 8,
      maxLiftDb: 21,
      coldLiftCapDb: 10,
      noiseLiftCapDb: 2,
      fastCutMarginDb: 3.0,
      liftLimiterBudgetDb: 2.5,
      closedLoopMaxTrimDb: 2.5,
      closedLoopTauSeconds: 5,
      liftAttackSeconds: 0.32,
      liftReleaseSeconds: 0.15,
      maxSlewDbPerSec: 16,
      coldSlewDbPerSec: 24
    }),
    night: Object.freeze({
      mode: 'night',
      programmeTargetDb: -21,
      dynamicsAmount: 0.62,
      dynamicsUpAmount: 0.62,
      dynamicsDownAmount: 0.72,
      dynamicsDeadbandDb: 1.2,
      maxDynamicsLiftDb: 10,
      maxDynamicsCutDb: 12,
      maxLiftDb: 18,
      coldLiftCapDb: 8,
      noiseLiftCapDb: 2,
      fastCutMarginDb: 2.0,
      transitionDefaultCrestDb: 5,
      liftLimiterBudgetDb: 2.5,
      closedLoopMaxTrimDb: 2.5,
      closedLoopTauSeconds: 5,
      liftAttackSeconds: 0.36,
      liftReleaseSeconds: 0.15,
      maxSlewDbPerSec: 14,
      coldSlewDbPerSec: 20
    }),
    music: Object.freeze({
      mode: 'music',
      programmeTargetDb: -19,
      dynamicsAmount: 0.10,
      dynamicsUpAmount: 0.10,
      dynamicsDownAmount: 0.18,
      dynamicsDeadbandDb: 3.0,
      maxDynamicsLiftDb: 2,
      maxDynamicsCutDb: 3,
      maxLiftDb: 12,
      coldLiftCapDb: 6,
      noiseLiftCapDb: 1,
      fastCutMarginDb: 6.0,
      liftLimiterBudgetDb: 1.0,
      closedLoopMaxTrimDb: 2.0,
      closedLoopTauSeconds: 8,
      liftAttackSeconds: 0.90,
      liftReleaseSeconds: 0.25,
      maxSlewDbPerSec: 6,
      coldSlewDbPerSec: 12
    })
  });

  const LEGACY_MODE_MAP = Object.freeze({
    standard: 'balanced',
    live: 'balanced',
    voice: 'speech',
    strong: 'speech',
    custom: 'balanced'
  });

  function resolvePolicyMode(preset) {
    const key = String(preset || '').trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(MODE_OVERRIDES, key)) {
      return key;
    }
    return LEGACY_MODE_MAP[key] || 'balanced';
  }

  function finite(value, fallback) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function percent(value, fallback = 100) {
    return clamp(finite(value, fallback), 0, 100);
  }

  function createProgrammeParams(targetLoudnessDb, preset = 'balanced', maxLiftOverrideDb = null) {
    const mode = resolvePolicyMode(preset);
    const modeParams = MODE_OVERRIDES[mode] || MODE_OVERRIDES.balanced;
    const baseTargetDb = modeParams.programmeTargetDb;
    const programmeTargetDb = targetLoudnessDb == null
      ? baseTargetDb
      : clamp(finite(targetLoudnessDb, baseTargetDb), -22, -16);
    const targetShift = programmeTargetDb - baseTargetDb;
    const hasCustomMaxLift = maxLiftOverrideDb != null && maxLiftOverrideDb !== '' && Number.isFinite(Number(maxLiftOverrideDb));
    const maxLiftDb = hasCustomMaxLift
      ? clamp(Number(maxLiftOverrideDb), 10, 24)
      : clamp(modeParams.maxLiftDb + (targetShift * 0.5), 10, 24);
    return Object.freeze({
      ...DEFAULT_PARAMS,
      ...modeParams,
      programmeTargetDb,
      maxLiftDb
    });
  }

  function dbToEnergy(value) {
    return Math.pow(10, (finite(value, -120) + 0.691) / 10);
  }

  function energyToDb(value) {
    return -0.691 + 10 * Math.log10(Math.max(DB_FLOOR_ENERGY, finite(value, 0)));
  }

  function applyDeadband(value, deadbandDb) {
    const magnitude = Math.max(0, Math.abs(finite(value, 0)) - Math.max(0, finite(deadbandDb, 0)));
    return Math.sign(value) * magnitude;
  }

  function scaleByDirection(value, cutScale, liftScale) {
    return value < 0 ? value * cutScale : value * liftScale;
  }

  function softKneeExcess(excessDb, kneeWidthDb = 2) {
    const halfKnee = Math.max(0.05, finite(kneeWidthDb, 2) * 0.5);
    if (excessDb <= -halfKnee) {
      return 0;
    }
    if (excessDb < halfKnee) {
      const shifted = excessDb + halfKnee;
      return (shifted * shifted) / (4 * halfKnee);
    }
    return excessDb;
  }

  class ProgrammeLoudnessEstimator {
    constructor(params = DEFAULT_PARAMS) {
      this.params = { ...DEFAULT_PARAMS, ...params };
      const span = this.params.histogramMaxDb - this.params.histogramMinDb;
      this.binCount = Math.max(1, Math.ceil(span / this.params.histogramBinDb) + 1);
      this.counts = new Float64Array(this.binCount);
      this.energySums = new Float64Array(this.binCount);
      this.state = {};
      this.reset();
    }

    reset() {
      this.counts.fill(0);
      this.energySums.fill(0);
      this.acceptedBlocks = 0;
      this.blockWeight = 1;
      this.programmeDb = null;
      this.ungatedDb = null;
      this.relativeThresholdDb = null;
      this.burstBlocks = 0;
      this.burstReturnBlocks = 0;
      this.burstEnergySum = 0;
      this.burstWeightSum = 0;
      this.burstActive = false;
    }

    renormalizeIfNeeded() {
      if (this.blockWeight <= 8) {
        return;
      }
      const inv = 1 / this.blockWeight;
      for (let index = 0; index < this.binCount; index += 1) {
        this.counts[index] *= inv;
        this.energySums[index] *= inv;
      }
      this.burstEnergySum *= inv;
      this.burstWeightSum *= inv;
      this.blockWeight = 1;
    }

    addWeightedBlock(safeEnergy, blockDb, weight, undo = null) {
      const rawIndex = Math.floor((blockDb - this.params.histogramMinDb) / this.params.histogramBinDb);
      const index = clamp(rawIndex, 0, this.binCount - 1);
      if (undo) {
        undo.bin = index;
        undo.count = this.counts[index];
        undo.sum = this.energySums[index];
        undo.blockWeight = this.blockWeight;
        undo.burstBlocks = this.burstBlocks;
        undo.burstReturnBlocks = this.burstReturnBlocks;
        undo.burstEnergySum = this.burstEnergySum;
        undo.burstWeightSum = this.burstWeightSum;
        undo.burstActive = this.burstActive;
      }
      this.counts[index] += weight;
      this.energySums[index] += safeEnergy * weight;
      this.acceptedBlocks += 1;
    }

    addBlock(energy, undo = null) {
      const safeEnergy = Math.max(0, finite(energy, 0));
      const blockDb = energyToDb(safeEnergy);
      if (blockDb < this.params.absoluteGateDb) {
        return this.snapshot();
      }
      const tau = Math.max(5, finite(this.params.leakyTauSeconds, 45));
      const established = this.acceptedBlocks >= this.params.confidenceFullBlocks
        && Number.isFinite(this.programmeDb);
      const jumpThreshold = this.params.burstJumpDb ?? 12;
      const burstFloorDb = this.params.burstAbsoluteFloorDb ?? (this.params.programmeTargetDb + 5);
      const returnMargin = this.params.burstReturnMarginDb ?? 4;
      const mergeBlocks = Math.max(20, Math.floor(this.params.burstMergeBlocks ?? 200));

      // High-loudness burst isolation: sudden loud ads or explosions that jump
      // well above both the established anchor AND nominal programme loudness
      // do not immediately poison the anchor, while normal quiet-intro -> main
      // chorus transitions still update the anchor properly.
      const isAbnormalBurst = blockDb > this.programmeDb + jumpThreshold
        && blockDb > burstFloorDb;
      if (established && (this.burstActive || isAbnormalBurst)) {
        if (undo) {
          undo.bin = -1;
          undo.blockWeight = this.blockWeight;
          undo.burstBlocks = this.burstBlocks;
          undo.burstReturnBlocks = this.burstReturnBlocks;
          undo.burstEnergySum = this.burstEnergySum;
          undo.burstWeightSum = this.burstWeightSum;
          undo.burstActive = this.burstActive;
        }
        if (blockDb <= this.programmeDb + returnMargin) {
          this.burstReturnBlocks += 1;
          if (this.burstReturnBlocks >= 4) {
            this.burstActive = false;
            this.burstBlocks = 0;
            this.burstReturnBlocks = 0;
            this.burstEnergySum = 0;
            this.burstWeightSum = 0;
            this.addWeightedBlock(safeEnergy, blockDb, this.blockWeight, undo);
            this.blockWeight *= Math.exp(0.1 / tau);
            this.renormalizeIfNeeded();
            this.recompute();
          }
          return this.snapshot();
        }
        this.burstActive = true;
        this.burstReturnBlocks = 0;
        this.burstBlocks += 1;
        this.burstEnergySum += safeEnergy * this.blockWeight;
        this.burstWeightSum += this.blockWeight;
        if (this.burstBlocks >= mergeBlocks) {
          const avgEnergy = this.burstEnergySum / Math.max(1e-12, this.burstWeightSum);
          const avgDb = energyToDb(avgEnergy);
          const mergedIndex = clamp(
            Math.floor((avgDb - this.params.histogramMinDb) / this.params.histogramBinDb),
            0,
            this.binCount - 1
          );
          this.counts[mergedIndex] += this.burstWeightSum;
          this.energySums[mergedIndex] += this.burstEnergySum;
          this.acceptedBlocks += this.burstBlocks;
          this.burstActive = false;
          this.burstBlocks = 0;
          this.burstReturnBlocks = 0;
          this.burstEnergySum = 0;
          this.burstWeightSum = 0;
          this.recompute();
        }
        return this.snapshot();
      }

      if (this.acceptedBlocks >= this.params.confidenceFullBlocks) {
        this.blockWeight *= Math.exp(0.1 / tau);
        this.renormalizeIfNeeded();
      }
      this.addWeightedBlock(safeEnergy, blockDb, this.blockWeight, undo);
      this.recompute();
      return this.snapshot();
    }

    recompute() {
      let totalCount = 0;
      let totalEnergy = 0;
      for (let index = 0; index < this.binCount; index += 1) {
        totalCount += this.counts[index];
        totalEnergy += this.energySums[index];
      }
      if (totalCount <= 0) {
        this.programmeDb = null;
        this.ungatedDb = null;
        this.relativeThresholdDb = null;
        return;
      }

      this.ungatedDb = energyToDb(totalEnergy / totalCount);
      this.relativeThresholdDb = Math.max(
        this.params.absoluteGateDb,
        this.ungatedDb - this.params.relativeGateDb
      );
      let gatedCount = 0;
      let gatedEnergy = 0;
      for (let index = 0; index < this.binCount; index += 1) {
        const binUpperDb = this.params.histogramMinDb + ((index + 1) * this.params.histogramBinDb);
        if (binUpperDb < this.relativeThresholdDb) {
          continue;
        }
        gatedCount += this.counts[index];
        gatedEnergy += this.energySums[index];
      }
      this.programmeDb = gatedCount > 0 ? energyToDb(gatedEnergy / gatedCount) : this.ungatedDb;
    }

    snapshot() {
      const start = Math.max(0, Math.floor(this.params.confidenceStartBlocks));
      const full = Math.max(start + 1, Math.floor(this.params.confidenceFullBlocks));
      this.state.programmeDb = this.programmeDb;
      this.state.ungatedDb = this.ungatedDb;
      this.state.relativeThresholdDb = this.relativeThresholdDb;
      this.state.acceptedBlocks = this.acceptedBlocks;
      this.state.burstActive = this.burstActive;
      this.state.confidence = clamp((this.acceptedBlocks - start) / (full - start), 0, 1);
      return this.state;
    }
  }

  function computeTargetGainDb(input = {}, params = DEFAULT_PARAMS, output = {}) {
    const options = params === DEFAULT_PARAMS ? DEFAULT_PARAMS : { ...DEFAULT_PARAMS, ...params };
    const enabled = input.enabled !== false;
    const cutScale = percent(input.cutStrength, 100) / 100;
    const liftScale = percent(input.liftStrength, 100) / 100;
    const signalActive = input.signalActive === true;
    if (!enabled || !signalActive || Math.max(cutScale, liftScale) <= 0) {
      output.targetGainDb = 0;
      output.programmeCorrectionDb = 0;
      output.dynamicsCorrectionDb = 0;
      output.closedLoopTrimDb = 0;
      output.fastProtectionDb = 0;
      output.confidence = 0;
      output.liftBudgetDb = 0;
      output.effectiveMaxLiftDb = 0;
      output.programmeBaselineGainDb = 0;
      output.programmeDb = options.programmeTargetDb;
      output.momentaryDb = options.programmeTargetDb;
      output.fastDb = options.programmeTargetDb;
      return output;
    }

    const programmeDb = finite(input.programmeDb, options.programmeTargetDb);
    const momentaryDb = finite(input.momentaryDb, programmeDb);
    const fastDb = finite(input.fastDb, momentaryDb);
    const peakDb = finite(input.peakDb, fastDb);
    const limiterCeilingDb = finite(input.limiterCeilingDb, -3);
    const confidence = clamp(finite(input.confidence, 0), 0, 1);
    const foregroundConfidence = clamp(finite(input.foregroundConfidence, 1), 0, 1);
    const acceptedBlocks = Math.max(0, finite(input.acceptedBlocks, options.confidenceFullBlocks + 20));

    // Programme-level noise-floor gate prevents deep room tone or white noise
    // from receiving large baseline lift during quiet starts.
    const programmeFloorGate = clamp(
      (programmeDb - options.programmeFloorMinDb) / Math.max(0.1, options.programmeFloorSpanDb),
      0,
      1
    );

    const programmeErrorDb = applyDeadband(
      options.programmeTargetDb - programmeDb,
      options.programmeDeadbandDb
    );
    let programmeCorrectionDb;
    if (programmeErrorDb > 0) {
      const knee = Math.max(0, finite(options.liftKneeDb, 12));
      const highSlope = clamp(finite(options.liftHighSlope, 0.65), 0.1, 1);
      const shapedLift = Math.min(knee, programmeErrorDb)
        + (highSlope * Math.max(0, programmeErrorDb - knee));
      programmeCorrectionDb = shapedLift * liftScale * confidence * programmeFloorGate;
    } else {
      programmeCorrectionDb = programmeErrorDb * cutScale * confidence;
    }

    // Upward dynamics follow the loudest recent moment minus a margin, so a
    // short dip such as a pause between sentences is not lifted like a
    // sustained quiet passage. Asymmetric monotonic slopes preserve natural
    // contrast and prevent loudness inversion.
    const liftLevelDb = Math.max(
      momentaryDb,
      finite(input.liftHoldDb, momentaryDb)
        - Math.max(0, finite(input.liftHoldMarginDb, options.liftHoldMarginDb))
    );
    const dynamicsLevelDb = momentaryDb > programmeDb
      ? momentaryDb
      : Math.min(programmeDb, liftLevelDb);
    const dynamicsErrorDb = applyDeadband(
      -(dynamicsLevelDb - programmeDb),
      options.dynamicsDeadbandDb
    );
    const upSlope = finite(options.dynamicsUpAmount, options.dynamicsAmount);
    const downSlope = finite(options.dynamicsDownAmount, options.dynamicsAmount);
    let dynamicsCorrectionDb = 0;
    if (dynamicsErrorDb > 0) {
      const liftFloorConfidence = clamp(
        (momentaryDb - options.dynamicsLiftFloorDb) / Math.max(0.1, options.dynamicsLiftFloorKneeDb),
        0,
        1
      );
      dynamicsCorrectionDb = Math.min(
        dynamicsErrorDb * upSlope * liftScale * confidence,
        options.maxDynamicsLiftDb * liftScale * liftFloorConfidence * programmeFloorGate
      );
    } else if (dynamicsErrorDb < 0) {
      dynamicsCorrectionDb = Math.max(
        dynamicsErrorDb * downSlope * cutScale * confidence,
        -options.maxDynamicsCutDb * cutScale
      );
    }

    const maxTrim = Math.max(0, finite(options.closedLoopMaxTrimDb, 2.5));
    let closedLoopTrimDb = clamp(
      finite(input.closedLoopTrimDb, 0),
      -maxTrim * cutScale,
      maxTrim * liftScale
    );
    if (closedLoopTrimDb > 0 && (input.canLift === false || programmeFloorGate < 0.5)) {
      closedLoopTrimDb = 0;
    }

    const requestedGainDb = programmeCorrectionDb + dynamicsCorrectionDb + closedLoopTrimDb;

    // Continuous predicted-output fast protection: evaluates fastDb PLUS the
    // requested gain against (T + fastCutMarginDb) through a 2 dB soft knee,
    // eliminating the threshold cliff and post-transition rebound.
    const protectionThresholdDb = options.programmeTargetDb + options.fastCutMarginDb;
    const predictedExcessDb = (fastDb + requestedGainDb) - protectionThresholdDb;
    const fastProtectionDb = softKneeExcess(predictedExcessDb, options.fastKneeWidthDb) * cutScale;
    let targetGainDb = requestedGainDb - fastProtectionDb;

    const maximumCutDb = options.maxCutDb * cutScale;
    let effectiveMaxLiftDb = 0;
    if (input.canLift !== false && liftScale > 0) {
      const noiseCap = finite(options.noiseLiftCapDb, 2);
      const coldCap = finite(options.coldLiftCapDb, 7);
      const fullCap = finite(options.maxLiftDb, 18);
      const coldRamp = clamp((acceptedBlocks - options.confidenceFullBlocks) / 15, 0, 1);
      // Clear foreground (speech/tonal content) unlocks full mode lift promptly;
      // ambiguous quiet intros stay near coldCap and steady noise near noiseCap.
      const foregroundAllowance = foregroundConfidence >= 0.65
        ? fullCap
        : (noiseCap + ((coldCap - noiseCap) * clamp(foregroundConfidence / 0.65, 0, 1))
          + ((fullCap - coldCap) * foregroundConfidence * coldRamp));
      effectiveMaxLiftDb = Math.min(fullCap, foregroundAllowance) * liftScale * programmeFloorGate;
    }

    const rawHeadroomDb = limiterCeilingDb - peakDb - 0.5;
    const liftBudgetDb = Math.max(0, rawHeadroomDb + (options.liftLimiterBudgetDb * liftScale));
    const upperLiftBound = Math.min(effectiveMaxLiftDb, liftBudgetDb);
    const programmeBaselineGainDb = clamp(
      programmeCorrectionDb + closedLoopTrimDb,
      -maximumCutDb,
      upperLiftBound
    );
    targetGainDb = clamp(targetGainDb, -maximumCutDb, upperLiftBound);

    output.targetGainDb = targetGainDb;
    output.programmeCorrectionDb = programmeCorrectionDb;
    output.dynamicsCorrectionDb = dynamicsCorrectionDb;
    output.closedLoopTrimDb = closedLoopTrimDb;
    output.fastProtectionDb = fastProtectionDb;
    output.confidence = confidence;
    output.liftBudgetDb = liftBudgetDb;
    output.effectiveMaxLiftDb = effectiveMaxLiftDb;
    output.programmeBaselineGainDb = programmeBaselineGainDb;
    output.programmeDb = programmeDb;
    output.momentaryDb = momentaryDb;
    output.fastDb = fastDb;
    return output;
  }

  function computeTransitionCeilingDb(input = {}, params = DEFAULT_PARAMS) {
    const options = params === DEFAULT_PARAMS ? DEFAULT_PARAMS : { ...DEFAULT_PARAMS, ...params };
    const baseCeilingDb = finite(input.baseCeilingDb, -3);
    const cutScale = percent(input.cutStrength, 100) / 100;
    if (cutScale <= 0) {
      return baseCeilingDb;
    }
    const programmeTargetDb = finite(input.programmeTargetDb, options.programmeTargetDb);
    const programmePeakDb = programmeTargetDb + options.transitionDefaultCrestDb;
    const protectedCeilingDb = Math.min(baseCeilingDb, programmePeakDb);
    return baseCeilingDb + ((protectedCeilingDb - baseCeilingDb) * cutScale);
  }

  const api = Object.freeze({
    POLICY_REVISION,
    DEFAULT_PARAMS,
    MODE_OVERRIDES,
    resolvePolicyMode,
    ProgrammeLoudnessEstimator,
    applyDeadband,
    softKneeExcess,
    createProgrammeParams,
    computeTargetGainDb,
    computeTransitionCeilingDb,
    dbToEnergy,
    energyToDb
  });
  global.LoudEaseProgrammePolicy = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(globalThis);
