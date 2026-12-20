const FRAME_MS = 20;
const FRAME_SAMPLES = Math.max(1, Math.round(sampleRate * FRAME_MS / 1000));
const STATE_REPORT_INTERVAL_FRAMES = 5;
const HISTORY_SIZE = 150;
const MOMENTARY_FRAMES = 20;
const SHORT_TERM_FRAMES = 150;
// Quiet lift waits after the last louder moment: briefly for a level this
// programme has not paused at before, longer for a level learned from pauses.
const LIFT_HOLD_FRAMES = 25;
const LIFT_HOLD_LEARNED_FRAMES = 100;
const LIFT_HOLD_LEARNED_MARGIN_DB = 2;
// A pause is a dip this far under the recent level that ends, by the sound
// coming back, within the frame limits. Its lowest level is the pause floor.
const PAUSE_DIP_DB = 10;
const PAUSE_MIN_FRAMES = 10;
const PAUSE_MAX_FRAMES = 75;
const PAUSE_FLOOR_MIN_DB = -60;
// Room noise is steady, so real pauses bottom out at nearly the same level.
const PAUSE_FLOOR_MATCH_DB = 4;
const PAUSE_FLOOR_BAND_DB = 6;
const PAUSE_FLOOR_KNEE_DB = 6;
const PROGRAMME_BLOCK_STRIDE_FRAMES = 5;
// Bounded rollback for player-state messages that trail captured PCM. This is
// measurement history, not added audio latency (the audio delay stays 5 ms).
const VOLUME_CHECKPOINT_FRAMES = 8;
const SILENCE_HOLD_FRAMES = 50;
const LOOKAHEAD_SAMPLES = Math.max(1, Math.round(sampleRate * 0.005));
const DELAY_LENGTH = LOOKAHEAD_SAMPLES + 1;
const BASE_LIMITER_CEILING_DB = -3;
const ONSET_PROTECTION_TRIGGER_DB = -18;
const PROGRAMME_JUMP_TRIGGER_DB = 6;
const TRANSITION_PROTECTION_SECONDS = 0.04;
const CUT_ATTACK_SECONDS = 0.02;
const CUT_RELEASE_SECONDS = 0.25;
const LIFT_ATTACK_SECONDS = 0.55;
const LIFT_RELEASE_SECONDS = 0.18;
const MAX_SLEW_DB_PER_SEC = 10;
const COLD_SLEW_DB_PER_SEC = 18;
const MODULATION_WINDOW_BLOCKS = 15;
// The worklet sample rate is fixed for its lifetime. Compute invariant
// coefficients once, leaving only the gain-state decision in the sample loop.
const TP_TAPS = 24;
function i0(x) {
  let s = 1, v = 1;
  for (let k = 1; k <= 16; ++k) {
    v *= (x / (2 * k)) ** 2;
    s += v;
  }
  return s;
}
const TP_PHASES = [0.25, 0.5, 0.75].map(phase => {
  const w = new Float64Array(TP_TAPS);
  const r = TP_TAPS / 2;
  let sum = 0;
  for (let i = 0; i < TP_TAPS; ++i) {
    const d = phase + r - 1 - i;
    w[i] = Math.sin(Math.PI * d) / (Math.PI * d) * i0(2 * Math.sqrt(1 - (d / r) ** 2));
    sum += w[i];
  }
  for (let i = 0; i < TP_TAPS; ++i) w[i] /= sum;
  return w;
});
const TP_BOUND = (1 + 1e-12) * Math.max(...TP_PHASES.map(w =>
  w.reduce((sum, v) => sum + Math.abs(v), 0)));

class Peak4x {
  constructor() {
    this.length = TP_TAPS;
    this.reset();
  }

  reset() {
    this.current = this.previous = this.size = 0;
  }

  push(delay, index, channels, ceiling) {
    let peak = Math.abs(delay[0][index]);
    if (channels === 2) peak = Math.max(peak, Math.abs(delay[1][index]));
    this.current = Math.max(this.current, peak);
    const bound = Math.max(this.previous, this.current) * TP_BOUND;
    if (++this.size === TP_TAPS) {
      this.previous = this.current;
      this.size = this.current = 0;
    }
    if (bound <= ceiling) return peak;
    const a = TP_PHASES[0], b = TP_PHASES[1], c = TP_PHASES[2];
    for (let ch = 0; ch < channels; ++ch) {
      const pcm = delay[ch];
      let j = index + 1 - TP_TAPS;
      if (j < 0) j += DELAY_LENGTH;
      let x = 0, y = 0, z = 0;
      for (let i = 0; i < TP_TAPS; ++i) {
        const v = pcm[j];
        if (++j === DELAY_LENGTH) j = 0;
        x += v * a[i];
        y += v * b[i];
        z += v * c[i];
      }
      peak = Math.max(peak, Math.abs(x), Math.abs(y), Math.abs(z));
    }
    return peak;
  }
}

const settingAlpha = 1 - Math.exp(-1 / (sampleRate * 0.03));
const muteAlpha = 1 - Math.exp(-1 / (sampleRate * 0.008));
const limiterRelease = 1 - Math.exp(-1 / (sampleRate * 0.08));
const CUT_ATTACK_ALPHA = 1 - Math.exp(-1 / (sampleRate * CUT_ATTACK_SECONDS));
const CUT_RELEASE_ALPHA = 1 - Math.exp(-1 / (sampleRate * CUT_RELEASE_SECONDS));
const VOLUME_RECOVERY_ALPHA = 1 - Math.exp(-1 / (sampleRate * 0.10));
const COLD_LIFT_ATTACK_ALPHA = 1 - Math.exp(-1 / (sampleRate * 0.16));
const DEFAULT_LIFT_ATTACK_ALPHA = 1 - Math.exp(-1 / (sampleRate * LIFT_ATTACK_SECONDS));
const DEFAULT_LIFT_RELEASE_ALPHA = 1 - Math.exp(-1 / (sampleRate * LIFT_RELEASE_SECONDS));
const ONSET_PROTECTION_THRESHOLD = dbToLinear(ONSET_PROTECTION_TRIGGER_DB);
const PROGRAMME_JUMP_RATIO = dbToLinear(PROGRAMME_JUMP_TRIGGER_DB);
const TRANSITION_PROTECTION_SAMPLES = Math.round(sampleRate * TRANSITION_PROTECTION_SECONDS);
const DEFAULT_MAX_STEP_DB = MAX_SLEW_DB_PER_SEC / sampleRate;
const DEFAULT_COLD_STEP_DB = COLD_SLEW_DB_PER_SEC / sampleRate;

const ProgrammePolicy = globalThis.LoudEaseProgrammePolicy;
if (!ProgrammePolicy) {
  throw new Error('LoudEase programme policy was not loaded before the leveler worklet');
}
const {
  DEFAULT_PARAMS: PROGRAMME_PARAMS,
  ProgrammeLoudnessEstimator,
  createProgrammeParams,
  computeTargetGainDb,
  computeTransitionCeilingDb,
  energyToDb
} = ProgrammePolicy;

function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
function dbToLinear(value) { return Math.pow(10, value / 20); }
function linearToDb(value) { return 20 * Math.log10(Math.max(0.0001, value)); }

class WebVolumeBalancerLevelerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.energyHistory = new Float64Array(HISTORY_SIZE);
    this.inputPeakHistory = new Float32Array(HISTORY_SIZE);
    this.outputEnergyHistory = new Float64Array(HISTORY_SIZE);
    this.historyIndex = 0;
    this.historyCount = 0;
    this.liftHoldHistory = new Float64Array(LIFT_HOLD_LEARNED_FRAMES);
    this.liftHoldIndex = 0;
    this.liftHoldCount = 0;
    this.liftHoldDb = -120;
    this.liftHoldMarginDb = PROGRAMME_PARAMS.liftHoldMarginDb;
    this.pauseFloorDb = null;
    this.pauseCount = 0;
    this.dipFrames = 0;
    this.dipMinDb = Infinity;
    this.programmeEstimator = new ProgrammeLoudnessEstimator();
    this.programmeParams = PROGRAMME_PARAMS;
    this.programmeState = this.programmeEstimator.snapshot();
    this.volumeCheckpoints = Array.from({ length: VOLUME_CHECKPOINT_FRAMES }, () => ({
      bin: -1, count: 0, sum: 0,
      blockWeight: 1,
      burstBlocks: 0,
      burstReturnBlocks: 0,
      burstEnergySum: 0,
      burstWeightSum: 0,
      burstActive: false,
      acceptedBlocks: 0,
      sourcePeak: 0
    }));
    this.volumeCheckpointIndex = 0;
    this.volumeCheckpointCount = 0;
    this.volumeRecoverySamples = 0;
    this.programmeStrideFrames = 0;
    this.programmeKey = '';
    this.delay = [new Float32Array(DELAY_LENGTH), new Float32Array(DELAY_LENGTH)];
    this.dryDelay = [new Float32Array(DELAY_LENGTH), new Float32Array(DELAY_LENGTH)];
    // Carry the player-volume safety boundary with its delayed PCM. A later
    // DOM notification must not attenuate samples that may already reflect it.
    this.delayBaseCeiling = new Float64Array(DELAY_LENGTH);
    this.delayBaseCeiling.fill(dbToLinear(BASE_LIMITER_CEILING_DB));
    this.delayIndex = 0;
    this.tp = new Peak4x();
    this.tpHold = this.tpBoundary = this.tpRemaining = 0;
    this.frameSamples = 0;
    this.inputEnergySum = 0;
    this.rawSourceEnergySum = 0;
    this.speechBandEnergySum = 0;
    this.inputPeak = 0;
    this.sourceInputPeak = 0;
    this.sourceVolumeGain = 1;
    this.previousInputFramePeak = 0;
    this.outputEnergySum = 0;
    this.outputPeak = 0;
    this.sequence = 0;
    this.controlFrameSequence = 0;
    this.currentGainDb = 0;
    this.targetGainDb = 0;
    this.closedLoopTrimDb = 0;
    this.emergencyUnwind = false;
    this.foregroundConfidence = 0.5;
    this.speechRatio = 0.5;
    this.modulationDb = 0;
    this.modulationRing = new Float64Array(MODULATION_WINDOW_BLOCKS);
    this.modulationIndex = 0;
    this.modulationCount = 0;
    this.liftAttackAlpha = DEFAULT_LIFT_ATTACK_ALPHA;
    this.liftReleaseAlpha = DEFAULT_LIFT_RELEASE_ALPHA;
    this.maxGainStepPerSampleDb = DEFAULT_MAX_STEP_DB;
    this.coldGainStepPerSampleDb = DEFAULT_COLD_STEP_DB;
    this.activeChannels = 2;
    this.signalActive = false;
    this.silenceFrames = 0;
    this.cutStrength = this.targetCutStrength = 0;
    this.liftStrength = this.targetLiftStrength = 0;
    this.enabled = this.targetEnabled = 0;
    this.wetMix = this.targetWetMix = 0;
    this.respectPlayerVolume = true;
    this.playerVolumeCap = this.targetPlayerVolumeCap = 1;
    this.playerVolumeReliable = false;
    this.allowUnknownVolumeLift = false;
    this.muteGain = this.targetMuteGain = 0;
    this.limiterGain = 1;
    this.adaptiveTransitionCeilingDb = PROGRAMME_PARAMS.programmeTargetDb
      + PROGRAMME_PARAMS.transitionDefaultCrestDb;
    this.transitionCeilingDb = this.adaptiveTransitionCeilingDb;
    this.baseLinear = dbToLinear(BASE_LIMITER_CEILING_DB);
    this.transitionLinear = this.adaptiveLinear = dbToLinear(this.transitionCeilingDb);
    this.transitionProtectionSamples = 0;
    this.lastControl = null;
    this.controlInput = {};
    this.controlResult = {};
    this.transitionInput = {};
    this.limitedSamples = 0;
    this.hardClippedSamples = 0;
    this.maxHardClipOvershoot = 0;
    this.reportInputPeak = 0;
    this.reportOutputPeak = 0;
    this.reportLimitedSamples = 0;
    this.reportHardClippedSamples = 0;
    this.reportMaxHardClipOvershoot = 0;
    this.signalTickCount = 0;
    this.silentTickCount = 0;
    this.limiterTickCount = 0;
    this.loudnessResetCount = 0;
    this.configured = false;
    this.shelf = this.makeShelf(1681.974450955533, 3.999843853973347);
    this.highpass = this.makeHighpass(38.13547087602444, 0.5003270373238773);
    this.speechHighpass = this.makeHighpass(135, Math.SQRT1_2);
    this.speechLowpass = this.makeLowpass(4200, Math.SQRT1_2);
    this.filterState = new Float64Array(16);
    this.outputFilterState = new Float64Array(16);
    this.speechFilterState = new Float64Array(8);
    this.port.onmessage = (event) => this.configure(event.data || {});
  }

  makeHighpass(frequency, q) {
    const omega = 2 * Math.PI * frequency / sampleRate;
    const cosine = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * q);
    const a0 = 1 + alpha;
    return [((1 + cosine) / 2) / a0, (-(1 + cosine)) / a0, ((1 + cosine) / 2) / a0, (-2 * cosine) / a0, (1 - alpha) / a0];
  }

  makeLowpass(frequency, q) {
    const omega = 2 * Math.PI * Math.min(frequency, sampleRate * 0.45) / sampleRate;
    const cosine = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * q);
    const a0 = 1 + alpha;
    return [((1 - cosine) / 2) / a0, (1 - cosine) / a0, ((1 - cosine) / 2) / a0, (-2 * cosine) / a0, (1 - alpha) / a0];
  }

  makeShelf(frequency, gainDb) {
    const amplitude = Math.pow(10, gainDb / 40);
    const omega = 2 * Math.PI * frequency / sampleRate;
    const cosine = Math.cos(omega);
    const alpha = Math.sin(omega) * Math.SQRT2 / 2;
    const root = 2 * Math.sqrt(amplitude) * alpha;
    const a0 = (amplitude + 1) - (amplitude - 1) * cosine + root;
    return [amplitude * ((amplitude + 1) + (amplitude - 1) * cosine + root) / a0, -2 * amplitude * ((amplitude - 1) + (amplitude + 1) * cosine) / a0, amplitude * ((amplitude + 1) + (amplitude - 1) * cosine - root) / a0, 2 * ((amplitude - 1) - (amplitude + 1) * cosine) / a0, ((amplitude + 1) - (amplitude - 1) * cosine - root) / a0];
  }

  configure(message) {
    if (message.type !== 'configure') return;
    const previousSourceVolumeGain = this.sourceVolumeGain;
    const previousVolumeReliable = this.respectPlayerVolume && this.playerVolumeReliable
      && this.playerVolumeCap > 0.001;
    const settings = message.settings || {};
    const nextProgrammeKey = String(message.programmeKey || '');
    const programmeChanged = this.configured
      && nextProgrammeKey
      && this.programmeKey
      && nextProgrammeKey !== this.programmeKey;
    this.targetEnabled = settings.enabled === false ? 0 : 1;
    this.targetCutStrength = clamp(Number(settings.cutStrength) || 0, 0, 100);
    this.targetLiftStrength = clamp(Number(settings.liftStrength) || 0, 0, 100);
    this.programmeParams = createProgrammeParams(settings.targetLoudnessDb, settings.preset, settings.maxLiftDb);
    this.programmeEstimator.params = { ...this.programmeParams };
    this.liftAttackAlpha = 1 - Math.exp(-1 / (sampleRate * Math.max(0.05, this.programmeParams.liftAttackSeconds || LIFT_ATTACK_SECONDS)));
    this.liftReleaseAlpha = 1 - Math.exp(-1 / (sampleRate * Math.max(0.05, this.programmeParams.liftReleaseSeconds || LIFT_RELEASE_SECONDS)));
    this.maxGainStepPerSampleDb = Math.max(1, this.programmeParams.maxSlewDbPerSec || MAX_SLEW_DB_PER_SEC) / sampleRate;
    this.coldGainStepPerSampleDb = Math.max(1, this.programmeParams.coldSlewDbPerSec || COLD_SLEW_DB_PER_SEC) / sampleRate;
    this.respectPlayerVolume = settings.respectPlayerVolume !== false;
    this.targetPlayerVolumeCap = clamp(Number(message.playerVolumeCap), 0, 1);
    if (!Number.isFinite(this.targetPlayerVolumeCap)) this.targetPlayerVolumeCap = 1;
    this.playerVolumeReliable = message.playerVolumeReliable === true;
    // Player attenuation is already present in captured PCM. Align measurement
    // and ceilings with that attenuation; smoothing the metadata creates a
    // false source-level jump when the user turns the player back up.
    this.playerVolumeCap = this.targetPlayerVolumeCap;
    this.sourceVolumeGain = this.respectPlayerVolume && this.playerVolumeReliable
      && this.playerVolumeCap > 0.001 ? 1 / this.playerVolumeCap : 1;
    if (this.configured && !programmeChanged && previousVolumeReliable
      && this.respectPlayerVolume && this.playerVolumeReliable && this.playerVolumeCap > 0.001) {
      const ratio = previousSourceVolumeGain / this.sourceVolumeGain;
      if (ratio !== 1) {
        this.tpBoundary = Math.max(this.tpRemaining ? this.tpBoundary : 0, this.baseLinear);
        this.tpRemaining = LOOKAHEAD_SAMPLES + this.tp.length;
        this.invalidateRecentVolumeMeasurement();
      }
    }
    this.allowUnknownVolumeLift = message.allowUnknownVolumeLift === true;
    // Player mute and zero volume are always hard output boundaries,
    // independent of whether non-zero player-volume compensation is enabled.
    this.targetMuteGain = (message.playerMuted === true
      || (this.playerVolumeReliable && this.playerVolumeCap <= 0.001)) ? 0 : 1;
    this.targetWetMix = (this.targetEnabled > 0 && (this.targetCutStrength > 0.001 || this.targetLiftStrength > 0.001)) ? 1 : 0;
    if (nextProgrammeKey) this.programmeKey = nextProgrammeKey;
    if (programmeChanged || message.resetProgramme === true) this.resetProgramme();
    if (!this.configured) {
      this.enabled = this.targetEnabled;
      this.cutStrength = this.targetCutStrength;
      this.liftStrength = this.targetLiftStrength;
      this.wetMix = this.targetWetMix;
      this.playerVolumeCap = this.targetPlayerVolumeCap;
      this.muteGain = this.targetMuteGain;
      this.configured = true;
    } else if (this.targetMuteGain === 0) {
      this.muteGain = 0;
    }
    this.transitionInput.baseCeilingDb = this.baseCeilingDb();
    this.transitionInput.cutStrength = this.cutStrength;
    this.transitionInput.programmeTargetDb = this.programmeParams.programmeTargetDb + this.volumeDb();
    this.adaptiveTransitionCeilingDb = computeTransitionCeilingDb(this.transitionInput, this.programmeParams);
    this.transitionCeilingDb = this.adaptiveTransitionCeilingDb;
    this.baseLinear = dbToLinear(this.baseCeilingDb());
    this.transitionLinear = this.adaptiveLinear = dbToLinear(this.transitionCeilingDb);
    this.port.postMessage({
      type: 'configured',
      configSequence: Math.max(0, Math.floor(Number(message.configSequence) || 0))
    });
  }

  saveVolumeCheckpoint() {
    const checkpoint = this.volumeCheckpoints[this.volumeCheckpointIndex];
    checkpoint.acceptedBlocks = this.programmeEstimator.acceptedBlocks;
    checkpoint.blockWeight = this.programmeEstimator.blockWeight;
    checkpoint.burstBlocks = this.programmeEstimator.burstBlocks;
    checkpoint.burstReturnBlocks = this.programmeEstimator.burstReturnBlocks;
    checkpoint.burstEnergySum = this.programmeEstimator.burstEnergySum;
    checkpoint.burstWeightSum = this.programmeEstimator.burstWeightSum;
    checkpoint.burstActive = this.programmeEstimator.burstActive;
    checkpoint.sourcePeak = this.sourceInputPeak;
    this.volumeCheckpointIndex = (this.volumeCheckpointIndex + 1) % VOLUME_CHECKPOINT_FRAMES;
    this.volumeCheckpointCount = Math.min(VOLUME_CHECKPOINT_FRAMES, this.volumeCheckpointCount + 1);
  }

  invalidateRecentVolumeMeasurement() {
    // PCM and DOM volume notifications do not have a shared sample clock.
    // Discard the uncertain recent measurements, not the established programme
    // or the audible gain. Never reinterpret them as a new source or boost PCM.
    if (this.volumeCheckpointCount) {
      const index = (this.volumeCheckpointIndex - this.volumeCheckpointCount
        + VOLUME_CHECKPOINT_FRAMES) % VOLUME_CHECKPOINT_FRAMES;
      const checkpoint = this.volumeCheckpoints[index];
      // Checkpoints are post-frame. Undo only frames newer than the oldest.
      for (let n = this.volumeCheckpointCount - 1; n > 0; --n) {
        const u = this.volumeCheckpoints[(index + n) % VOLUME_CHECKPOINT_FRAMES];
        if (u.bin < 0) continue;
        this.programmeEstimator.counts[u.bin] = u.count;
        this.programmeEstimator.energySums[u.bin] = u.sum;
      }
      this.programmeEstimator.acceptedBlocks = checkpoint.acceptedBlocks;
      this.programmeEstimator.blockWeight = checkpoint.blockWeight;
      this.programmeEstimator.burstBlocks = checkpoint.burstBlocks;
      this.programmeEstimator.burstReturnBlocks = checkpoint.burstReturnBlocks;
      this.programmeEstimator.burstEnergySum = checkpoint.burstEnergySum;
      this.programmeEstimator.burstWeightSum = checkpoint.burstWeightSum;
      this.programmeEstimator.burstActive = checkpoint.burstActive;
      this.programmeEstimator.recompute();
      this.programmeState = this.programmeEstimator.snapshot();
      this.previousInputFramePeak = checkpoint.sourcePeak;
    }
    this.volumeCheckpointCount = 0;
    this.programmeStrideFrames = 0;
    // Recover a metadata-induced cut smoothly, without waiting for the normal
    // programme release. Downward attack and both peak protections still win.
    this.volumeRecoverySamples = Math.round(sampleRate * 0.5);
    this.historyCount = 0;
    this.liftHoldCount = 0;
    this.dipFrames = 0;
    this.dipMinDb = Infinity;
    this.frameSamples = 0;
    this.inputEnergySum = this.rawSourceEnergySum = this.speechBandEnergySum = 0;
    this.inputPeak = this.sourceInputPeak = 0;
    this.outputEnergySum = this.outputPeak = 0;
    // Keep a trusted source-domain onset reference. Recent peaks can themselves
    // be contaminated by late metadata; the checkpoint predates that interval.
    // A genuine source boundary still resets the reference.
    // Only the measurement filters are reset; the audio path is untouched.
    this.filterState.fill(0, 0, this.filterState.length);
    this.outputFilterState.fill(0, 0, this.outputFilterState.length);
    this.speechFilterState.fill(0, 0, this.speechFilterState.length);
  }

  resetProgramme() {
    // A real source boundary must not replay old gained PCM at the new source's
    // reset gain, or mix a partial old measurement frame into the new programme.
    for (const channel of this.delay) channel.fill(0);
    for (const channel of this.dryDelay) channel.fill(0);
    this.tp.reset();
    this.tpHold = this.tpBoundary = this.tpRemaining = 0;
    this.filterState.fill(0);
    this.outputFilterState.fill(0);
    this.speechFilterState.fill(0);
    this.frameSamples = 0;
    this.inputEnergySum = 0;
    this.rawSourceEnergySum = 0;
    this.speechBandEnergySum = 0;
    this.inputPeak = 0;
    this.sourceInputPeak = 0;
    this.outputEnergySum = 0;
    this.outputPeak = 0;
    this.energyHistory.fill(0);
    this.inputPeakHistory.fill(0);
    this.outputEnergyHistory.fill(0);
    this.historyIndex = 0;
    this.historyCount = 0;
    this.liftHoldCount = 0;
    this.pauseFloorDb = null;
    this.pauseCount = 0;
    this.dipFrames = 0;
    this.dipMinDb = Infinity;
    this.programmeEstimator.reset();
    this.volumeCheckpointCount = 0;
    this.volumeRecoverySamples = 0;
    this.programmeState = this.programmeEstimator.snapshot();
    this.programmeStrideFrames = 0;
    this.targetGainDb = 0;
    this.currentGainDb = 0;
    this.closedLoopTrimDb = 0;
    this.emergencyUnwind = false;
    this.foregroundConfidence = 0.5;
    this.speechRatio = 0.5;
    this.modulationDb = 0;
    this.modulationRing.fill(0);
    this.modulationIndex = 0;
    this.modulationCount = 0;
    this.limiterGain = 1;
    this.signalActive = false;
    this.silenceFrames = 0;
    this.previousInputFramePeak = 0;
    this.transitionProtectionSamples = 0;
    this.lastControl = null;
    this.loudnessResetCount += 1;
  }

  weightedSample(sample, channel) {
    const offset = channel * 8;
    let x1 = this.filterState[offset];
    let x2 = this.filterState[offset + 1];
    let y1 = this.filterState[offset + 2];
    let y2 = this.filterState[offset + 3];
    const y = this.shelf[0] * sample + this.shelf[1] * x1 + this.shelf[2] * x2 - this.shelf[3] * y1 - this.shelf[4] * y2;
    x2 = x1; x1 = sample; y2 = y1; y1 = y;
    const highOffset = offset + 4;
    const z = this.highpass[0] * y + this.highpass[1] * this.filterState[highOffset] + this.highpass[2] * this.filterState[highOffset + 1] - this.highpass[3] * this.filterState[highOffset + 2] - this.highpass[4] * this.filterState[highOffset + 3];
    this.filterState[offset] = x1; this.filterState[offset + 1] = x2; this.filterState[offset + 2] = y1; this.filterState[offset + 3] = y2;
    this.filterState[highOffset + 1] = this.filterState[highOffset]; this.filterState[highOffset] = y;
    this.filterState[highOffset + 3] = this.filterState[highOffset + 2]; this.filterState[highOffset + 2] = z;
    return z;
  }

  weightedOutputSample(sample, channel) {
    const offset = channel * 8;
    const state = this.outputFilterState;
    let x1 = state[offset];
    let x2 = state[offset + 1];
    let y1 = state[offset + 2];
    let y2 = state[offset + 3];
    const y = this.shelf[0] * sample + this.shelf[1] * x1 + this.shelf[2] * x2 - this.shelf[3] * y1 - this.shelf[4] * y2;
    x2 = x1; x1 = sample; y2 = y1; y1 = y;
    const highOffset = offset + 4;
    const z = this.highpass[0] * y + this.highpass[1] * state[highOffset] + this.highpass[2] * state[highOffset + 1] - this.highpass[3] * state[highOffset + 2] - this.highpass[4] * state[highOffset + 3];
    state[offset] = x1; state[offset + 1] = x2; state[offset + 2] = y1; state[offset + 3] = y2;
    state[highOffset + 1] = state[highOffset]; state[highOffset] = y;
    state[highOffset + 3] = state[highOffset + 2]; state[highOffset + 2] = z;
    return z;
  }

  speechBandSample(sample) {
    const st = this.speechFilterState;
    const y = this.speechHighpass[0] * sample + this.speechHighpass[1] * st[0] + this.speechHighpass[2] * st[1] - this.speechHighpass[3] * st[2] - this.speechHighpass[4] * st[3];
    st[1] = st[0]; st[0] = sample; st[3] = st[2]; st[2] = y;
    const z = this.speechLowpass[0] * y + this.speechLowpass[1] * st[4] + this.speechLowpass[2] * st[5] - this.speechLowpass[3] * st[6] - this.speechLowpass[4] * st[7];
    st[5] = st[4]; st[4] = y; st[7] = st[6]; st[6] = z;
    return z;
  }

  meanLast(history, count) {
    const available = Math.min(this.historyCount, count);
    if (!available) return 0;
    let sum = 0;
    for (let index = 0; index < available; index += 1) {
      sum += history[(this.historyIndex - 1 - index + HISTORY_SIZE) % HISTORY_SIZE];
    }
    return sum / available;
  }

  maxLast(history, count) {
    const available = Math.min(this.historyCount, count);
    let maximum = 0;
    for (let index = 0; index < available; index += 1) {
      maximum = Math.max(maximum, history[(this.historyIndex - 1 - index + HISTORY_SIZE) % HISTORY_SIZE]);
    }
    return maximum;
  }

  // Sets liftHoldDb and liftHoldMarginDb for this frame and learns the pause
  // floor. Measurement only: the audio path and downward control are untouched.
  updateLiftHold(momentaryEnergy, momentaryDb, fastDb) {
    this.liftHoldHistory[this.liftHoldIndex] = momentaryEnergy;
    this.liftHoldIndex = (this.liftHoldIndex + 1) % LIFT_HOLD_LEARNED_FRAMES;
    this.liftHoldCount = Math.min(LIFT_HOLD_LEARNED_FRAMES, this.liftHoldCount + 1);
    let shortMaximum = 0;
    let longMaximum = 0;
    for (let index = 0; index < this.liftHoldCount; index += 1) {
      const value = this.liftHoldHistory[
        (this.liftHoldIndex - 1 - index + LIFT_HOLD_LEARNED_FRAMES) % LIFT_HOLD_LEARNED_FRAMES
      ];
      if (value > longMaximum) longMaximum = value;
      if (index < LIFT_HOLD_FRAMES && value > shortMaximum) shortMaximum = value;
    }
    const shortDb = energyToDb(shortMaximum);
    const longDb = energyToDb(longMaximum);

    if (momentaryDb < longDb - PAUSE_DIP_DB) {
      this.dipFrames += 1;
      if (fastDb < this.dipMinDb) this.dipMinDb = fastDb;
    } else {
      if (this.dipFrames >= PAUSE_MIN_FRAMES && this.dipFrames <= PAUSE_MAX_FRAMES
        && this.dipMinDb >= PAUSE_FLOOR_MIN_DB) {
        if (this.pauseFloorDb === null || this.dipMinDb < this.pauseFloorDb - PAUSE_FLOOR_MATCH_DB) {
          // First dip, or a clearly deeper one: start again from it.
          this.pauseFloorDb = this.dipMinDb;
          this.pauseCount = 1;
        } else if (this.dipMinDb <= this.pauseFloorDb + PAUSE_FLOOR_MATCH_DB) {
          this.pauseFloorDb += (this.dipMinDb - this.pauseFloorDb) * 0.25;
          this.pauseCount += 1;
        }
        // A shallower dip did not reach the floor and says nothing about it.
      }
      this.dipFrames = 0;
      this.dipMinDb = Infinity;
    }

    // One short dip may be a soft note; trust the floor from the second on.
    let learned = 0;
    if (this.pauseFloorDb !== null) {
      learned = clamp((this.pauseCount - 1) / 2, 0, 1) * clamp(
        (this.pauseFloorDb + PAUSE_FLOOR_BAND_DB + PAUSE_FLOOR_KNEE_DB - momentaryDb) / PAUSE_FLOOR_KNEE_DB,
        0,
        1
      );
    }
    this.liftHoldDb = shortDb + ((longDb - shortDb) * learned);
    this.liftHoldMarginDb = this.programmeParams.liftHoldMarginDb
      + ((LIFT_HOLD_LEARNED_MARGIN_DB - this.programmeParams.liftHoldMarginDb) * learned);
  }

  volumeDb() {
    if (!this.respectPlayerVolume || !this.playerVolumeReliable || this.playerVolumeCap <= 0.001) return 0;
    return Math.min(0, linearToDb(this.playerVolumeCap));
  }

  baseCeilingDb() {
    return BASE_LIMITER_CEILING_DB + this.volumeDb();
  }

  finishFrame() {
    const sampleCount = Math.max(1, this.frameSamples);
    const sourceEnergy = this.inputEnergySum / sampleCount;
    const rawSourceEnergy = this.rawSourceEnergySum / sampleCount;
    const speechBandEnergy = this.speechBandEnergySum / sampleCount;
    const outputEnergy = this.outputEnergySum / sampleCount;
    const volumeDb = this.volumeDb();
    const sourcePeak = this.sourceInputPeak;
    this.energyHistory[this.historyIndex] = sourceEnergy;
    this.inputPeakHistory[this.historyIndex] = this.inputPeak;
    this.outputEnergyHistory[this.historyIndex] = outputEnergy;
    this.historyIndex = (this.historyIndex + 1) % HISTORY_SIZE;
    this.historyCount = Math.min(HISTORY_SIZE, this.historyCount + 1);

    const instantSourceDb = energyToDb(sourceEnergy);
    const momentarySourceEnergy = this.meanLast(this.energyHistory, MOMENTARY_FRAMES);
    const momentarySourceDb = energyToDb(momentarySourceEnergy);
    const fastMeanDb = energyToDb(this.meanLast(this.energyHistory, 5));
    this.updateLiftHold(momentarySourceEnergy, momentarySourceDb, fastMeanDb);
    // Crest-factor correction keeps isolated micro-spikes on the limiter path
    // instead of letting a 20 ms impulse drag down the main programme envelope.
    const crestAllowanceDb = clamp(linearToDb(sourcePeak) - instantSourceDb - 12, 0, 12);
    const fastSourceDb = Math.max(fastMeanDb, instantSourceDb - crestAllowanceDb);
    const undo = this.volumeCheckpoints[this.volumeCheckpointIndex];
    undo.bin = -1;
    this.signalActive = instantSourceDb > (this.signalActive ? -68 : -62)
      && sourcePeak > (this.signalActive ? 0.000175 : 0.00035);

    if (this.signalActive) {
      this.silenceFrames = 0;
      this.programmeStrideFrames += 1;

      // Zero-NN foreground activity detector: separates real speech/music/dialogue
      // from steady broadband noise or sub-bass rumble using 135-4200 Hz band
      // energy ratio (updated on active foreground frames) + 1.5 s modulation depth.
      if (!Number.isFinite(this.programmeState.programmeDb)
        || instantSourceDb >= this.programmeState.programmeDb - 10) {
        const frameSpeechRatio = clamp(speechBandEnergy / Math.max(1e-12, rawSourceEnergy), 0, 1);
        this.speechRatio += (frameSpeechRatio - this.speechRatio) * 0.2;
      }
      if (this.programmeStrideFrames >= PROGRAMME_BLOCK_STRIDE_FRAMES) {
        this.modulationRing[this.modulationIndex] = fastMeanDb;
        this.modulationIndex = (this.modulationIndex + 1) % MODULATION_WINDOW_BLOCKS;
        this.modulationCount = Math.min(MODULATION_WINDOW_BLOCKS, this.modulationCount + 1);
        let minDb = Infinity;
        let maxDb = -Infinity;
        for (let i = 0; i < this.modulationCount; i += 1) {
          const v = this.modulationRing[i];
          if (v < minDb) minDb = v;
          if (v > maxDb) maxDb = v;
        }
        this.modulationDb = this.modulationCount >= 3 ? Math.max(0, maxDb - minDb) : 0;
      }
      // Real speech/music has either strong syllabic/musical modulation (>= 3-5 dB)
      // OR sustained energy concentrated in the 135-4200 Hz vocal/tonal band.
      // Steady broadband white noise (ratio ~0.17, mod <1.5 dB) and sub-bass
      // rumble (<120 Hz, ratio <0.15, mod <2 dB) both stay near 0.
      const modFg = clamp((this.modulationDb - 2.2) / 3.0, 0, 1);
      const bandFg = clamp((this.speechRatio - 0.34) / 0.22, 0, 1);
      const targetFg = Math.max(modFg, bandFg);
      this.foregroundConfidence += (targetFg - this.foregroundConfidence) * 0.22;

      if (this.historyCount >= MOMENTARY_FRAMES && this.programmeStrideFrames >= PROGRAMME_BLOCK_STRIDE_FRAMES) {
        this.programmeState = this.programmeEstimator.addBlock(momentarySourceEnergy, undo);
        this.programmeStrideFrames = 0;
      }

      // Slow closed-loop output calibration: aligns long-term K-weighted output
      // to targetLoudnessDb (in source-normalized space) without fighting the
      // limiter, noise gate, or user player volume.
      const rawHeadroomDb = this.baseCeilingDb() - linearToDb(this.inputPeak) - 0.5;
      const programmeDb = this.programmeState.programmeDb;
      if (this.enabled > 0.99 && this.wetMix > 0.99 && this.programmeState.acceptedBlocks >= 20
        && this.historyCount >= MOMENTARY_FRAMES && this.volumeRecoverySamples === 0
        && Math.abs(this.targetGainDb - this.currentGainDb) < 1.2
        && Number.isFinite(programmeDb) && !this.programmeState.burstActive) {
        const maxTrim = Math.max(0, this.programmeParams.closedLoopMaxTrimDb || 2.5);
        const tau = Math.max(2, this.programmeParams.closedLoopTauSeconds || 6);
        const trimAlpha = (FRAME_MS / 1000) / tau;
        if (this.limitedSamples > 0 && this.closedLoopTrimDb > 0) {
          this.closedLoopTrimDb *= 0.94;
        } else if (this.limitedSamples === 0
          && this.foregroundConfidence >= 0.5
          && momentarySourceDb > programmeDb - 6
          && (rawHeadroomDb > 2 || this.closedLoopTrimDb > 0)) {
          const outMomDb = energyToDb(this.meanLast(this.outputEnergyHistory, MOMENTARY_FRAMES)) - volumeDb;
          const trimError = clamp(this.programmeParams.programmeTargetDb - outMomDb, -6, 6);
          if (!(trimError > 0 && rawHeadroomDb <= 2)) {
            const nextTrim = this.closedLoopTrimDb + (trimError * trimAlpha);
            this.closedLoopTrimDb = clamp(
              nextTrim,
              -maxTrim * (this.cutStrength / 100),
              maxTrim * (this.liftStrength / 100)
            );
          }
        }
      } else if (this.enabled <= 0.001 || this.wetMix <= 0.001) {
        this.closedLoopTrimDb = 0;
      }

      const canLift = this.playerVolumeReliable || this.allowUnknownVolumeLift || !this.respectPlayerVolume;
      this.controlInput.enabled = this.enabled > 0.001;
      this.controlInput.signalActive = true;
      this.controlInput.cutStrength = this.cutStrength;
      this.controlInput.liftStrength = this.liftStrength;
      this.controlInput.programmeDb = programmeDb;
      this.controlInput.confidence = this.programmeState.confidence;
      this.controlInput.acceptedBlocks = this.programmeState.acceptedBlocks;
      this.controlInput.foregroundConfidence = this.foregroundConfidence;
      this.controlInput.closedLoopTrimDb = this.closedLoopTrimDb;
      this.controlInput.momentaryDb = momentarySourceDb;
      this.controlInput.liftHoldDb = this.liftHoldDb;
      this.controlInput.liftHoldMarginDb = this.liftHoldMarginDb;
      this.controlInput.fastDb = fastSourceDb;
      this.controlInput.peakDb = linearToDb(this.inputPeak);
      this.controlInput.limiterCeilingDb = this.baseCeilingDb();
      this.controlInput.canLift = canLift;
      this.lastControl = computeTargetGainDb(this.controlInput, this.programmeParams, this.controlResult);
      this.targetGainDb = this.lastControl.targetGainDb;
      const protectionThresholdDb = this.programmeParams.programmeTargetDb + this.programmeParams.fastCutMarginDb;
      this.emergencyUnwind = this.cutStrength > 0.01
        && (fastSourceDb + this.currentGainDb) > protectionThresholdDb;
      this.signalTickCount += 1;
    } else {
      this.emergencyUnwind = false;
      this.silenceFrames += 1;
      this.silentTickCount += 1;
      if (this.silenceFrames > SILENCE_HOLD_FRAMES) {
        this.targetGainDb = this.lastControl?.programmeBaselineGainDb || 0;
      }
    }

    this.saveVolumeCheckpoint();

    this.transitionInput.baseCeilingDb = this.baseCeilingDb();
    this.transitionInput.cutStrength = this.cutStrength;
    this.transitionInput.programmeTargetDb = this.programmeParams.programmeTargetDb + volumeDb;
    this.adaptiveTransitionCeilingDb = computeTransitionCeilingDb(this.transitionInput, this.programmeParams);
    this.adaptiveLinear = dbToLinear(this.adaptiveTransitionCeilingDb);

    this.reportInputPeak = Math.max(this.reportInputPeak, this.inputPeak);
    this.reportOutputPeak = Math.max(this.reportOutputPeak, this.outputPeak);
    this.reportLimitedSamples += this.limitedSamples;
    this.reportHardClippedSamples += this.hardClippedSamples;
    this.reportMaxHardClipOvershoot = Math.max(this.reportMaxHardClipOvershoot, this.maxHardClipOvershoot);
    this.controlFrameSequence += 1;
    const shouldReport = this.controlFrameSequence === 1
      || (this.controlFrameSequence - 1) % STATE_REPORT_INTERVAL_FRAMES === 0;
    if (shouldReport) {
      const shortTermSourceDb = energyToDb(this.meanLast(this.energyHistory, SHORT_TERM_FRAMES));
      const outputMomentaryDb = energyToDb(this.meanLast(this.outputEnergyHistory, MOMENTARY_FRAMES));
      const outputShortTermDb = energyToDb(this.meanLast(this.outputEnergyHistory, SHORT_TERM_FRAMES));
      const programmeDb = Number.isFinite(this.programmeState.programmeDb)
        ? this.programmeState.programmeDb
        : null;
      const peakHeadroomDb = this.baseCeilingDb() - linearToDb(this.inputPeak) - 0.5;
      const requestedLiftDb = Math.max(0,
        (this.lastControl?.programmeCorrectionDb || 0) + (this.lastControl?.dynamicsCorrectionDb || 0)
      );
      this.port.postMessage({
        type: 'state',
        sequence: this.sequence++,
        lastInputDb: instantSourceDb + volumeDb,
        momentaryInputDb: momentarySourceDb + volumeDb,
        shortTermInputDb: shortTermSourceDb + volumeDb,
        controlInputDb: fastSourceDb + volumeDb,
        liftControlInputDb: momentarySourceDb + volumeDb,
        sourceMomentaryInputDb: momentarySourceDb,
        programmeInputDb: programmeDb,
        programmeConfidence: this.programmeState.confidence,
        acceptedProgrammeBlocks: this.programmeState.acceptedBlocks,
        programmeCorrectionDb: this.lastControl?.programmeCorrectionDb || 0,
        dynamicsCorrectionDb: this.lastControl?.dynamicsCorrectionDb || 0,
        closedLoopTrimDb: this.closedLoopTrimDb,
        fastProtectionDb: this.lastControl?.fastProtectionDb || 0,
        foregroundConfidence: this.foregroundConfidence,
        speechRatio: this.speechRatio,
        modulationDb: this.modulationDb,
        activeMode: this.programmeParams.mode || 'balanced',
        stereoLoudnessOffsetDb: this.activeChannels >= 2 ? 3.0103 : 0,
        lastPeak: this.inputPeak,
        liftPeak: this.maxLast(this.inputPeakHistory, MOMENTARY_FRAMES),
        lastOutputDb: energyToDb(outputEnergy),
        outputMomentaryDb,
        outputShortTermDb,
        outputControlDb: outputMomentaryDb,
        lastOutputPeak: this.outputPeak,
        currentGainDb: this.currentGainDb,
        currentLiftDb: Math.max(0, this.currentGainDb),
        currentReductionDb: Math.max(0, -this.currentGainDb),
        currentLimiterReductionDb: Math.max(0, -linearToDb(this.limiterGain)),
        targetGainDb: this.targetGainDb,
        targetLiftDb: Math.max(0, this.targetGainDb),
        targetReductionDb: Math.max(0, -this.targetGainDb),
        effectiveMaxLiftDb: this.lastControl?.effectiveMaxLiftDb ?? (this.programmeParams.maxLiftDb * (this.liftStrength / 100)),
        playerVolumeLiftCeilingDb: this.programmeParams.programmeTargetDb + volumeDb,
        effectiveLimiterCeilingDb: this.ceilingDb(),
        adaptiveTransitionCeilingDb: this.adaptiveTransitionCeilingDb,
        peakHeadroomDb,
        rawPeakHeadroomDb: peakHeadroomDb,
        liftLimiterBudgetDb: this.programmeParams.liftLimiterBudgetDb * (this.liftStrength / 100),
        effectiveLiftBudgetDb: this.lastControl?.liftBudgetDb || 0,
        quietDeficitDb: programmeDb == null ? 0 : Math.max(0, this.programmeParams.programmeTargetDb - programmeDb),
        targetLoudnessDb: this.programmeParams.programmeTargetDb,
        requestedLiftDb,
        liftHoldInputDb: this.liftHoldDb + volumeDb,
        pauseFloorInputDb: this.pauseFloorDb === null ? null : this.pauseFloorDb + volumeDb,
        pauseCount: this.pauseCount,
        signalActive: this.signalActive,
        signalTickCount: this.signalTickCount,
        silentTickCount: this.silentTickCount,
        limiterTickCount: this.limiterTickCount,
        loudnessResetCount: this.loudnessResetCount,
        workletInputPeak: this.reportInputPeak,
        workletOutputPeak: this.reportOutputPeak,
        limitedSamples: this.reportLimitedSamples,
        hardClippedSamples: this.reportHardClippedSamples,
        maxHardClipOvershoot: this.reportMaxHardClipOvershoot
      });
      this.reportInputPeak = 0;
      this.reportOutputPeak = 0;
      this.reportLimitedSamples = 0;
      this.reportHardClippedSamples = 0;
      this.reportMaxHardClipOvershoot = 0;
    }
    this.previousInputFramePeak = this.sourceInputPeak;
    this.frameSamples = 0;
    this.inputEnergySum = 0;
    this.rawSourceEnergySum = 0;
    this.speechBandEnergySum = 0;
    this.inputPeak = 0;
    this.sourceInputPeak = 0;
    this.outputEnergySum = 0;
    this.outputPeak = 0;
    this.limitedSamples = 0;
    this.hardClippedSamples = 0;
    this.maxHardClipOvershoot = 0;
  }

  ceilingDb() {
    return this.transitionProtectionSamples > 0
      ? Math.min(this.baseCeilingDb(), this.transitionCeilingDb)
      : this.baseCeilingDb();
  }

  process(inputs, outputs) {
    const input = inputs[0] || [];
    const output = outputs[0] || [];
    if (!output.length) return true;
    const frames = output[0].length;
    this.activeChannels = output.length;
    const baseCeiling = this.baseLinear;
    const invChannels = 1 / output.length;
    const coldLockActive = this.programmeState.acceptedBlocks < 28 && this.foregroundConfidence >= 0.65;
    const maxStepDb = coldLockActive ? this.coldGainStepPerSampleDb : this.maxGainStepPerSampleDb;
    for (let frame = 0; frame < frames; frame += 1) {
      this.cutStrength += (this.targetCutStrength - this.cutStrength) * settingAlpha;
      this.liftStrength += (this.targetLiftStrength - this.liftStrength) * settingAlpha;
      this.enabled += (this.targetEnabled - this.enabled) * settingAlpha;
      this.wetMix += (this.targetWetMix - this.wetMix) * settingAlpha;
      this.muteGain += (this.targetMuteGain - this.muteGain) * muteAlpha;
      let gainAlpha;
      if (this.targetGainDb < this.currentGainDb
        && (this.targetGainDb < 0 || this.emergencyUnwind || this.transitionProtectionSamples > 0)) {
        gainAlpha = CUT_ATTACK_ALPHA;
      } else if (this.targetGainDb > this.currentGainDb && this.currentGainDb < 0) {
        gainAlpha = CUT_RELEASE_ALPHA;
      } else if (this.targetGainDb > this.currentGainDb) {
        gainAlpha = coldLockActive
          ? Math.max(this.liftAttackAlpha, COLD_LIFT_ATTACK_ALPHA)
          : this.liftAttackAlpha;
      } else {
        gainAlpha = this.liftReleaseAlpha;
      }
      let frameMaxStepDb = maxStepDb;
      if (this.volumeRecoverySamples > 0) {
        const baselineDb = this.lastControl?.programmeBaselineGainDb ?? 0;
        if (this.targetGainDb > this.currentGainDb && this.currentGainDb < baselineDb - 0.5) {
          gainAlpha = VOLUME_RECOVERY_ALPHA;
          frameMaxStepDb = Math.max(maxStepDb, 80 / sampleRate);
        }
        this.volumeRecoverySamples -= 1;
      }
      const gainDelta = (this.targetGainDb - this.currentGainDb) * gainAlpha;
      this.currentGainDb += Math.min(gainDelta, frameMaxStepDb);
      const levelGain = dbToLinear(this.currentGainDb) * this.enabled + (1 - this.enabled);
      let futurePeak = 0;
      let rawInputPeak = 0;
      let monoSource = 0;
      for (let channel = 0; channel < output.length; channel += 1) {
        const source = input[channel] || input[0];
        const sample = source ? source[frame] || 0 : 0;
        this.dryDelay[channel][this.delayIndex] = sample;
        this.delay[channel][this.delayIndex] = sample * levelGain;
        futurePeak = Math.max(futurePeak, Math.abs(sample * levelGain));
        const sourceSample = sample * this.sourceVolumeGain;
        monoSource += sourceSample * invChannels;
        rawInputPeak = Math.max(rawInputPeak, Math.abs(sourceSample));
        const weighted = this.weightedSample(sourceSample, Math.min(channel, 1));
        this.inputEnergySum += weighted * weighted * invChannels;
        this.inputPeak = Math.max(this.inputPeak, Math.abs(sample));
        this.sourceInputPeak = Math.max(this.sourceInputPeak, Math.abs(sourceSample));
      }
      this.rawSourceEnergySum += monoSource * monoSource;
      const speechSample = this.speechBandSample(monoSource);
      this.speechBandEnergySum += speechSample * speechSample;
      // Sustained lifted crests are handled by the ordinary limiter. Only a
      // source-level jump may renew the temporary transition ceiling; otherwise
      // normal high-crest programmes keep the short protection alive forever.
      const liftedJump = this.currentGainDb > 0.01 && futurePeak > this.adaptiveLinear
        && rawInputPeak > this.previousInputFramePeak * PROGRAMME_JUMP_RATIO;
      const newSignalOnset = !this.signalActive && futurePeak * this.sourceVolumeGain > ONSET_PROTECTION_THRESHOLD;
      const activeProgrammeJump = this.signalActive
        && this.cutStrength > 0.01
        && rawInputPeak > ONSET_PROTECTION_THRESHOLD
        && rawInputPeak > this.previousInputFramePeak * PROGRAMME_JUMP_RATIO;
      if (liftedJump || newSignalOnset || activeProgrammeJump) {
        this.transitionProtectionSamples = Math.max(
          this.transitionProtectionSamples,
          TRANSITION_PROTECTION_SAMPLES
        );
        this.transitionCeilingDb = this.adaptiveTransitionCeilingDb;
        this.transitionLinear = this.adaptiveLinear;
      }
      const ceiling = this.transitionProtectionSamples > 0
        ? Math.min(baseCeiling, this.transitionLinear) : baseCeiling;
      this.delayBaseCeiling[this.delayIndex] = baseCeiling;
      let tpCeiling = baseCeiling;
      if (this.tpRemaining > 0) {
        --this.tpRemaining;
        tpCeiling = Math.max(baseCeiling, this.tpBoundary);
      }
      const isp = this.tp.push(this.delay, this.delayIndex, output.length, tpCeiling);
      const ispGain = isp > tpCeiling ? tpCeiling / isp : 1;
      const required = Math.min(futurePeak > ceiling ? ceiling / futurePeak : 1, ispGain);
      if (required < this.limiterGain) {
        this.limiterGain = required;
        if (required === ispGain) this.tpHold = LOOKAHEAD_SAMPLES + this.tp.length;
        this.limitedSamples += 1;
        this.limiterTickCount += 1;
      } else {
        if (this.tpHold > 0) --this.tpHold;
        else this.limiterGain += (1 - this.limiterGain) * limiterRelease;
      }
      const readIndex = (this.delayIndex + 1) % DELAY_LENGTH;
      // Transport only player attenuation. Real onset protection must still
      // constrain pending samples, and absolute peak safety never relaxes.
      const outputCeiling = this.delayBaseCeiling[readIndex]
        * (ceiling / baseCeiling);
      let delayedPeak = 0;
      for (let channel = 0; channel < output.length; channel += 1) {
        delayedPeak = Math.max(delayedPeak, Math.abs(this.delay[channel][readIndex]));
      }
      if (delayedPeak * this.limiterGain > outputCeiling) {
        this.limiterGain = outputCeiling / Math.max(delayedPeak, 1e-12);
        this.limitedSamples += 1;
        this.limiterTickCount += 1;
      }
      const bypassActive = this.wetMix <= 0.0001;
      for (let channel = 0; channel < output.length; channel += 1) {
        const dry = this.dryDelay[channel][readIndex];
        let sample;
        if (bypassActive) {
          sample = dry * this.muteGain;
        } else {
          let wet = this.delay[channel][readIndex] * this.limiterGain * this.muteGain;
          if (wet > outputCeiling) {
            const overshoot = wet - outputCeiling;
            this.maxHardClipOvershoot = Math.max(this.maxHardClipOvershoot, overshoot);
            wet = outputCeiling;
            if (overshoot > 1e-7) this.hardClippedSamples += 1;
          } else if (wet < -outputCeiling) {
            const overshoot = -wet - outputCeiling;
            this.maxHardClipOvershoot = Math.max(this.maxHardClipOvershoot, overshoot);
            wet = -outputCeiling;
            if (overshoot > 1e-7) this.hardClippedSamples += 1;
          }
          sample = this.wetMix >= 0.9999
            ? wet
            : wet * this.wetMix + (dry * this.muteGain) * (1 - this.wetMix);
        }
        output[channel][frame] = sample;
        const weightedOut = this.weightedOutputSample(sample, Math.min(channel, 1));
        this.outputEnergySum += weightedOut * weightedOut * invChannels;
        this.outputPeak = Math.max(this.outputPeak, Math.abs(sample));
      }
      this.delayIndex = readIndex;
      this.transitionProtectionSamples = Math.max(0, this.transitionProtectionSamples - 1);
      this.frameSamples += 1;
      if (this.frameSamples >= FRAME_SAMPLES) this.finishFrame();
    }
    return true;
  }
}

registerProcessor('wvb-leveler-processor', WebVolumeBalancerLevelerProcessor);
