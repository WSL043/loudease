// Pause-hold evaluation: the working-tree leveler against the pinned previous
// one, in the production worklet, on generated signals and (when present) on a
// local corpus of real recordings. Nothing is downloaded and no audio is shipped.
//
//   node tools/pause_hold_evaluation.js
//
// Real recordings are optional: put 48 kHz stereo float32 little-endian files in
// tmp/pause-hold-corpus/ (sources and the ffmpeg command are in
// tools/pause-hold-corpus.json). The report goes to tmp/pause-hold-evaluation.json.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
// Last release without pause hold; pinned so the comparison keeps its meaning
// after this change lands.
const BASELINE = 'a89cee31f3b1a30875254fb8170a135c7fb89a45';
const corpusDir = path.join(root, 'tmp', 'pause-hold-corpus');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'pause-hold-corpus.json'), 'utf8')).entries;
const SR = 48000;

const show = (file) => {
  try {
    return execFileSync('git', ['show', `${BASELINE}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    throw new Error(`Baseline commit ${BASELINE} is not in this clone (shallow clone?); fetch it and run again.`);
  }
};
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const sources = {
  base: { policy: show('shared/programme-leveler-policy.js'), worklet: show('offscreen/leveler-worklet.js') },
  cand: { policy: read('shared/programme-leveler-policy.js'), worklet: read('offscreen/leveler-worklet.js') }
};

// Runs one source pair over stereo PCM and returns the output and one state per 20 ms frame.
function run(variant, channels, options = {}) {
  const sampleRate = options.sampleRate || SR;
  const anchor = 'const STATE_REPORT_INTERVAL_FRAMES = 5;';
  const worklet = sources[variant].worklet;
  if (!worklet.includes(anchor)) throw new Error('state interval anchor missing');
  let Processor;
  const scope = {};
  const Base = class { constructor() { this.messages = []; this.port = { onmessage: null, postMessage: (message) => this.messages.push(message) }; } };
  const load = (code) => new Function('sampleRate', 'AudioWorkletProcessor', 'registerProcessor', 'globalThis', 'module', code)(
    sampleRate, Base, (name, implementation) => { Processor = implementation; }, scope, undefined
  );
  load(sources[variant].policy);
  // Diagnostic cadence only: a state for every control frame instead of every fifth.
  load(worklet.replace(anchor, 'const STATE_REPORT_INTERVAL_FRAMES = 1;'));
  const processor = new Processor();
  const strength = options.strength ?? 100;
  const cap = options.volumeCap ?? 1;
  processor.port.onmessage({ data: {
    type: 'configure',
    configSequence: 1,
    settings: { enabled: true, respectPlayerVolume: true, cutStrength: options.cut ?? strength, liftStrength: options.lift ?? strength, targetLoudnessDb: -19 },
    playerVolumeCap: cap,
    playerVolumeReliable: true,
    playerMuted: false,
    allowUnknownVolumeLift: false,
    programmeKey: 'evaluation'
  } });
  const length = Math.floor(channels[0].length / 128) * 128;
  const out = [new Float32Array(length), new Float32Array(length)];
  for (let offset = 0; offset < length; offset += 128) {
    processor.process(
      [[channels[0].subarray(offset, offset + 128), channels[1].subarray(offset, offset + 128)]],
      [[out[0].subarray(offset, offset + 128), out[1].subarray(offset, offset + 128)]]
    );
  }
  return { out, states: processor.messages.filter((message) => message.type === 'state'), sampleRate };
}

const db10 = (energy) => 10 * Math.log10(Math.max(1e-12, energy));
const lin = (db) => Math.pow(10, db / 20);
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const quantile = (values, q) => {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const fixed = (value) => (Number.isFinite(value) ? value.toFixed(1) : '-');

// Plain (unweighted) mean-square energy of the mono mix per 20 ms frame.
function frameEnergy(channels, sampleRate = SR) {
  const size = Math.round(sampleRate * 0.02);
  const frames = Math.floor(channels[0].length / size);
  const energy = new Float64Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (let index = frame * size; index < (frame + 1) * size; index += 1) {
      sum += (channels[0][index] * channels[0][index] + channels[1][index] * channels[1][index]) / 2;
    }
    energy[frame] = sum / size;
  }
  return energy;
}

function peakDb(channels) {
  let peak = 0;
  for (const channel of channels) for (let index = 0; index < channel.length; index += 1) peak = Math.max(peak, Math.abs(channel[index]));
  return 20 * Math.log10(Math.max(1e-9, peak));
}

function generator(seed) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296 * 2 - 1; };
}

// Unit-RMS noise: 'white', 'pink', or 'hum' (100 Hz with two harmonics and a little hiss).
function noise(kind, length, seed, sampleRate = SR) {
  const random = generator(seed);
  const samples = new Float32Array(length);
  let b0 = 0; let b1 = 0; let b2 = 0; let energy = 0;
  for (let index = 0; index < length; index += 1) {
    const white = random();
    let value = white;
    if (kind === 'pink') {
      b0 = 0.99765 * b0 + white * 0.0990460;
      b1 = 0.96300 * b1 + white * 0.2965164;
      b2 = 0.57000 * b2 + white * 1.0526913;
      value = b0 + b1 + b2 + white * 0.1848;
    } else if (kind === 'hum') {
      const t = index / sampleRate;
      value = Math.sin(2 * Math.PI * 100 * t) + 0.5 * Math.sin(2 * Math.PI * 200 * t) + 0.3 * Math.sin(2 * Math.PI * 300 * t) + 0.25 * white;
    }
    samples[index] = value;
    energy += value * value;
  }
  const scale = 1 / Math.sqrt(energy / length);
  for (let index = 0; index < length; index += 1) samples[index] *= scale;
  return samples;
}

// Pink noise whose level follows levelAt(seconds), as stereo.
function shaped(seconds, levelAt, seed = 7) {
  const samples = noise('pink', Math.round(seconds * SR), seed);
  for (let index = 0; index < samples.length; index += 1) samples[index] *= lin(levelAt(index / SR));
  return [samples, samples];
}

const gainOf = (result) => result.states.map((state) => state.currentGainDb - state.currentLimiterReductionDb);
const windowMean = (values, from, to) => mean(values.slice(Math.round(from * 50), Math.round(to * 50)));
const outputDb = (result, from, to) => db10(mean(Array.from(
  frameEnergy(result.out, result.sampleRate).subarray(Math.round(from * 50), Math.round(to * 50))
)));
const hardClips = (result) => result.states.reduce((total, state) => total + (state.hardClippedSamples || 0), 0);
const both = (channels, options) => ({ base: run('base', channels, options), cand: run('cand', channels, options) });

const results = [];
function check(group, name, ok, detail = '') {
  results.push({ group, name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${group}] ${name}  ${detail}`);
}

// ---------- A. what the product is for, on generated signals ----------
function generatedChecks() {
  let { base, cand } = both(shaped(40, (t) => (t < 30 ? -24 : -9)));
  check('generated', 'a loud jump (+15 dB) is caught as fast as before',
    Math.abs(outputDb(cand, 30.005, 30.055) - outputDb(base, 30.005, 30.055)) < 0.5
      && Math.abs(outputDb(cand, 30.5, 31) - outputDb(base, 30.5, 31)) < 0.5,
    `first 50 ms ${fixed(outputDb(base, 30.005, 30.055))} -> ${fixed(outputDb(cand, 30.005, 30.055))} dB`);
  ({ base, cand } = both(shaped(30, () => -42)));
  check('generated', 'a quiet programme is lifted exactly as before', Math.abs(outputDb(cand, 20, 30) - outputDb(base, 20, 30)) < 0.1,
    `${fixed(outputDb(base, 20, 30))} -> ${fixed(outputDb(cand, 20, 30))} dB`);
  ({ base, cand } = both(shaped(30, () => -8)));
  check('generated', 'a loud programme is reduced exactly as before', Math.abs(outputDb(cand, 20, 30) - outputDb(base, 20, 30)) < 0.1,
    `${fixed(outputDb(base, 20, 30))} -> ${fixed(outputDb(cand, 20, 30))} dB`);

  for (const [sampleRate, cap] of [[48000, 1], [44100, 1], [96000, 1], [48000, 0.44]]) {
    const tone = new Float32Array(10 * sampleRate);
    for (let index = 0; index < tone.length; index += 1) {
      tone[index] = cap * (index < 7 * sampleRate ? 0.2 : 0.02) * Math.sin(2 * Math.PI * 997 * index / sampleRate);
    }
    const options = { sampleRate, volumeCap: cap };
    const before = run('base', [tone, tone], options);
    const after = run('cand', [tone, tone], options);
    const gainBefore = windowMean(gainOf(before), 8.5, 9);
    const gainAfter = windowMean(gainOf(after), 8.5, 9);
    check('generated', `a first quiet passage after loud is lifted within 2 s (${sampleRate} Hz, volume ${cap * 100}%)`,
      gainAfter > 12 && gainAfter > gainBefore - 1.5 && hardClips(after) === 0,
      `gain 1.5-2 s after the drop ${fixed(gainBefore)} -> ${fixed(gainAfter)} dB`);
  }

  const pauseRise = (result, firstCycle) => {
    const gain = gainOf(result);
    const rises = [];
    for (let cycle = firstCycle; cycle < firstCycle + 9; cycle += 1) {
      rises.push(windowMean(gain, 2 * cycle + 1.9, 2 * cycle + 2.0) - windowMean(gain, 2 * cycle + 0.6, 2 * cycle + 1.1));
    }
    return quantile(rises, 0.5);
  };
  for (const floor of [-45, -40, -35]) {
    const bursts = (t) => ((t % 2) < 1.2 ? -20 : floor);
    ({ base, cand } = both(shaped(60, bursts, 11)));
    check('generated', `noise in recurring pauses no longer swells (pause level ${floor} dB)`,
      pauseRise(cand, 20) <= 3 && pauseRise(cand, 20) < pauseRise(base, 20) - 3,
      `rise in a 0.8 s pause ${fixed(pauseRise(base, 20))} -> ${fixed(pauseRise(cand, 20))} dB`);
    ({ base, cand } = both(shaped(50, (t) => (t < 40 ? bursts(t) : floor), 11)));
    check('generated', `a long passage at the pause level is still lifted in the end (${floor} dB)`,
      windowMean(gainOf(cand), 44, 50) > windowMean(gainOf(base), 44, 50) - 1,
      `gain 4-10 s in ${fixed(windowMean(gainOf(base), 44, 50))} -> ${fixed(windowMean(gainOf(cand), 44, 50))} dB`);
    ({ base, cand } = both(shaped(50, (t) => (t < 40 ? bursts(t) : floor + 12), 11)));
    check('generated', `quiet content 12 dB above the pause level is lifted promptly (${floor + 12} dB)`,
      windowMean(gainOf(cand), 41.5, 42) > windowMean(gainOf(base), 41.5, 42) - 1.5,
      `gain 1.5-2 s in ${fixed(windowMean(gainOf(base), 41.5, 42))} -> ${fixed(windowMean(gainOf(cand), 41.5, 42))} dB`);
  }

  const signal = shaped(40, (t) => ((t % 2) < 1.2 ? -20 : -40), 5);
  const before = run('base', signal, { lift: 0 });
  const after = run('cand', signal, { lift: 0 });
  let identical = true;
  for (let index = 0; index < before.out[0].length; index += 1) {
    if (before.out[0][index] !== after.out[0][index]) { identical = false; break; }
  }
  check('generated', 'with lift strength 0 the output is bit-identical to before', identical);
  const halfBefore = run('base', signal, { strength: 50 });
  const halfAfter = run('cand', signal, { strength: 50 });
  check('generated', 'same direction at strength 50%', pauseRise(halfAfter, 10) < pauseRise(halfBefore, 10),
    `pause rise ${fixed(pauseRise(halfBefore, 10))} -> ${fixed(pauseRise(halfAfter, 10))} dB`);
}

// ---------- shared measurements for recordings ----------
// A pause is a 0.3-1.2 s run at least 10 dB under the loudest 400 ms level of
// the previous 2 s. This is an energy rule, not a speech detector.
function measure(channels, result) {
  const energy = frameEnergy(channels);
  const count = Math.min(energy.length, result.states.length);
  const level = Array.from(energy.subarray(0, count), db10);
  const smooth = new Float64Array(count);
  const reference = new Float64Array(count);
  for (let frame = 0; frame < count; frame += 1) {
    let sum = 0; let frames = 0;
    for (let k = Math.max(0, frame - 19); k <= frame; k += 1) { sum += energy[k]; frames += 1; }
    smooth[frame] = db10(sum / frames);
  }
  for (let frame = 0; frame < count; frame += 1) {
    let loudest = -200;
    for (let k = Math.max(0, frame - 100); k <= frame; k += 1) if (smooth[k] > loudest) loudest = smooth[k];
    reference[frame] = loudest;
  }
  const gain = gainOf(result).slice(0, count);
  const out = frameEnergy(result.out);
  const first = count > 1500 ? 250 : 50;
  const pauses = [];
  let start = -1;
  for (let frame = first; frame <= count; frame += 1) {
    const quiet = frame < count && level[frame] < reference[frame] - 10 && reference[frame] > -45;
    if (quiet && start < 0) start = frame;
    if (!quiet && start >= 0) {
      const length = frame - start;
      if (length >= 15 && length <= 60) pauses.push([start, frame]);
      start = -1;
    }
  }
  const rises = pauses.map(([from, to]) => mean(gain.slice(to - 5, to)) - mean(gain.slice(Math.max(0, from - 10), from)));
  const inPause = []; const foreground = []; const afterPause = []; const settled = []; const outputLevels = [];
  for (const [from, to] of pauses) {
    for (let frame = from + 5; frame < to; frame += 1) inPause.push(out[frame]);
    for (let frame = to; frame < Math.min(count, to + 10); frame += 1) if (level[frame] > reference[frame] - 6) afterPause.push(out[frame]);
    for (let frame = to + 25; frame < Math.min(count, to + 75); frame += 1) if (level[frame] > reference[frame] - 6) settled.push(out[frame]);
  }
  for (let frame = first; frame < count; frame += 1) if (level[frame] > reference[frame] - 6) foreground.push(out[frame]);
  for (let frame = first + 20; frame < count; frame += 5) {
    let sum = 0;
    for (let k = frame - 19; k <= frame; k += 1) sum += out[k];
    if (smooth[frame] > -60) outputLevels.push(db10(sum / 20));
  }
  return {
    pauses: pauses.length,
    riseMedianDb: quantile(rises, 0.5),
    riseWorstTenthDb: quantile(rises, 0.9),
    pauseOutputDb: db10(mean(inPause)),
    foregroundDb: db10(mean(foreground)),
    afterPauseDb: db10(mean(afterPause)),
    settledDb: db10(mean(settled)),
    outputP10Db: quantile(outputLevels, 0.1),
    outputP25Db: quantile(outputLevels, 0.25),
    peakDb: peakDb(result.out),
    hardClips: hardClips(result),
    finite: result.out.every((channel) => channel.every(Number.isFinite))
  };
}

function loadCorpus(file) {
  const bytes = fs.readFileSync(path.join(corpusDir, file));
  const interleaved = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
  const length = interleaved.length >> 1;
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let index = 0; index < length; index += 1) { left[index] = interleaved[2 * index]; right[index] = interleaved[2 * index + 1]; }
  return [left, right];
}

// ---------- B. real recordings, C. real speech with added noise ----------
function corpusChecks(table) {
  const present = manifest.filter((entry) => fs.existsSync(path.join(corpusDir, entry.file)));
  if (!present.length) {
    console.log(`SKIP  [recordings] no files in ${path.relative(root, corpusDir)}; see tools/pause-hold-corpus.json`);
    return;
  }
  for (const entry of present) {
    const channels = loadCorpus(entry.file);
    const { base, cand } = both(channels);
    const before = measure(channels, base);
    const after = measure(channels, cand);
    const name = path.basename(entry.file, '.f32');
    table.push({ name, before, after });
    check('recordings', `${name}: safe output (peak <= -3 dBFS, no hard clipping)`, after.peakDb <= -2.99 && after.hardClips === 0 && after.finite,
      `peak ${fixed(after.peakDb)} dBFS`);
    check('recordings', `${name}: foreground level kept within 1 dB`, Math.abs(after.foregroundDb - before.foregroundDb) <= 1,
      `${fixed(before.foregroundDb)} -> ${fixed(after.foregroundDb)} dB`);
    if (before.pauses >= 3) {
      check('recordings', `${name}: sound right after a pause does not jump louder`, after.afterPauseDb <= before.afterPauseDb + 0.5,
        `${fixed(before.afterPauseDb)} -> ${fixed(after.afterPauseDb)} dB (settled ${fixed(before.settledDb)} -> ${fixed(after.settledDb)})`);
      check('recordings', `${name}: noise swell in pauses not worse`,
        after.riseMedianDb <= before.riseMedianDb + 0.3 && after.riseWorstTenthDb <= before.riseWorstTenthDb + 0.5,
        `median ${fixed(before.riseMedianDb)} -> ${fixed(after.riseMedianDb)}, worst tenth ${fixed(before.riseWorstTenthDb)} -> ${fixed(after.riseWorstTenthDb)} dB (${before.pauses} pauses)`);
    }
    if (entry.kind === 'music') {
      check('recordings', `${name}: quiet parts of music still lifted (quietest quarter within 1.5 dB)`,
        after.outputP25Db >= before.outputP25Db - 1.5 && after.outputP10Db >= before.outputP10Db - 1.5,
        `p10 ${fixed(before.outputP10Db)} -> ${fixed(after.outputP10Db)}, p25 ${fixed(before.outputP25Db)} -> ${fixed(after.outputP25Db)} dB`);
    }
  }
  for (const entry of present.filter((item) => item.noiseMix === true)) {
    const clean = loadCorpus(entry.file).map((channel) => channel.subarray(0, SR * 100));
    const name = path.basename(entry.file, '.f32');
    for (const kind of ['pink', 'white', 'hum']) for (const level of [-52, -46, -40, -34]) {
      const added = noise(kind, SR * 10, 99);
      for (let index = 0; index < added.length; index += 1) added[index] *= lin(level);
      const channels = clean.map((channel) => {
        const mixed = new Float32Array(channel.length);
        for (let index = 0; index < channel.length; index += 1) mixed[index] = channel[index] + added[index % added.length];
        return mixed;
      });
      const { base, cand } = both(channels);
      const before = measure(channels, base);
      const after = measure(channels, cand);
      const label = `${name} + ${kind} noise at ${level} dB`;
      table.push({ name: label, before, after });
      check('speech+noise', `${label}: safe output, noise swell not worse`,
        after.peakDb <= -2.99 && after.hardClips === 0 && after.riseMedianDb <= before.riseMedianDb + 0.3 && after.riseWorstTenthDb <= before.riseWorstTenthDb + 0.5,
        `swell median ${fixed(before.riseMedianDb)} -> ${fixed(after.riseMedianDb)}, worst tenth ${fixed(before.riseWorstTenthDb)} -> ${fixed(after.riseWorstTenthDb)} dB; level in pauses ${fixed(before.pauseOutputDb)} -> ${fixed(after.pauseOutputDb)} dB`);
      check('speech+noise', `${label}: settled speech level kept within 1 dB`, Math.abs(after.settledDb - before.settledDb) <= 1,
        `${fixed(before.settledDb)} -> ${fixed(after.settledDb)} dB`);
      check('speech+noise', `${label}: speech right after a pause does not jump louder`, after.afterPauseDb <= before.afterPauseDb + 0.5,
        `${fixed(before.afterPauseDb)} -> ${fixed(after.afterPauseDb)} dB`);
    }
  }
}

// Control-rate cost in this Node process; not a browser render-thread measurement.
function costCheck() {
  const signal = shaped(60, (t) => ((t % 2) < 1.2 ? -20 : -40), 3);
  const best = { base: Infinity, cand: Infinity };
  for (let round = 0; round < 4; round += 1) {
    for (const variant of ['base', 'cand']) {
      const started = process.hrtime.bigint();
      run(variant, signal);
      best[variant] = Math.min(best[variant], Number(process.hrtime.bigint() - started) / 1e6);
    }
  }
  const before = best.base;
  const after = best.cand;
  // Wide bound: single-process timing varies by tens of percent between runs.
  check('cost', 'processing time for 60 s of stereo stays within 1.5x of before', after <= before * 1.5,
    `${before.toFixed(0)} -> ${after.toFixed(0)} ms (${(after / 600).toFixed(2)}% of real time)`);
}

const table = [];
generatedChecks();
costCheck();
corpusChecks(table);
const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
const destination = path.join(root, 'tmp', 'pause-hold-evaluation.json');
fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.writeFileSync(destination, JSON.stringify({
  at: new Date().toISOString(),
  baseline: BASELINE,
  note: 'Objective comparison only; no listening acceptance. Recordings are local and not redistributed.',
  results,
  table
}, null, 1));
process.exitCode = failed.length ? 1 : 0;
