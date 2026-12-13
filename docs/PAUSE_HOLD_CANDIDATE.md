# Pause-hold candidate

Status: unreleased candidate. Offline evidence only. **No listening acceptance
and no real-site run yet**; both are required before this is called an
improvement. Nothing was published, tagged or version-bumped.

## Hypothesis

At full lift strength the positive dynamic term follows the 400 ms level with
no memory. Lift attack is 180 ms, so inside an ordinary pause between sentences
the gain rises toward the full bounded correction and the room noise in the
pause is raised with it; when speech returns the gain has to fall again. On
material whose pauses sit between about `-45` and `-35 dB` this is heard as the
background swelling in every pause (breathing or pumping), and the first
syllable after the pause arrives louder than settled speech.

If positive dynamic correction is referenced to the loudest recent level
instead of the instantaneous one, and held longer only at levels the programme
has shown to be its pause level, the swell should largely disappear while
sustained quiet passages, loud-jump protection and programme centring stay as
they are.

This stays inside the product purpose: louder moments come down as before,
quiet content is still lifted, and the change removes a gain movement that is
an artifact rather than a wanted correction.

## What changed

`shared/programme-leveler-policy.js` (`POLICY_REVISION` `uniform-shortform-v2`):

- new optional inputs `liftHoldDb` and `liftHoldMarginDb` (default margin
  `6 dB`). When the 400 ms level is below the programme level, the positive
  dynamic term uses `max(momentary, liftHoldDb - margin)` instead of
  `momentary`, never above the programme level.
- Without `liftHoldDb` the result is identical to the previous policy. The
  negative dynamic term, the programme term, the fast protector and every bound
  read the same values as before.

`offscreen/leveler-worklet.js`:

- a 2 s ring of 400 ms energies gives a short maximum (`0.5 s`) and a long
  maximum (`2 s`);
- pause learning: a dip at least `10 dB` under the long maximum that ends, by
  the level coming back, after `0.2`–`1.5 s`, with its lowest 100 ms level
  above `-60 dB`. The first dip sets the pause floor; a later dip within
  `4 dB` refines it and counts; a dip more than `4 dB` deeper restarts it; a
  shallower dip is ignored;
- trust is 0 after one dip, half after two and full after three consistent
  dips. With trust, levels up to `6 dB` above the floor use the long maximum
  and a `2 dB` margin, fading to the short maximum and `6 dB` at `12 dB` above
  the floor;
- a programme change clears the floor; a rewound volume measurement clears the
  ring and any open dip;
- state messages gain `liftHoldInputDb`, `pauseFloorInputDb` and `pauseCount`.

The capture fallback graph in `offscreen/index.js` does not pass the new inputs
and is unchanged. No audio-path code, latency, limiter, permission or message
type changed. Added state per processor: one 100-element `Float64Array` and a
few numbers.

## Reproduce

```
node tools/pause_hold_evaluation.js
```

The tool renders the same PCM through the production worklet twice: sources
from the pinned previous commit `a89cee31f3b1a30875254fb8170a135c7fb89a45` and
the working tree. Generated signals always run. Real recordings run only when
present in `tmp/pause-hold-corpus/` (ignored by git); sources, offsets and the
`ffmpeg` command are in `tools/pause-hold-corpus.json`. Nothing is downloaded
by the tool and no audio is committed. The report is written to
`tmp/pause-hold-evaluation.json`.

Levels in the tables are plain mean-square levels of the mono mix in 20 ms
frames, not LUFS. A "pause" in the recordings is a 0.3–1.2 s run at least
10 dB under the loudest 400 ms level of the previous 2 s; this is an energy
rule, not a speech detector.

## Results (145/145 checks; Node 22, Linux)

### Generated signals

| Check | Before | Candidate |
|---|---:|---:|
| +15 dB jump, output in the first 50 ms | -21.4 dB | -21.4 dB |
| Quiet programme (-42 dB), settled output | -19.8 dB | -19.8 dB |
| Loud programme (-8 dB), settled output | -17.8 dB | -17.8 dB |
| First quiet passage after loud, gain 1.5–2 s after the drop (44.1/48/96 kHz, volume 100% and 44%) | 15.3 dB | 15.3 dB |
| Gain rise inside a 0.8 s pause, pause level -45 dB | 5.3 dB | 0.1 dB |
| Same, pause level -40 dB | 13.8 dB | 0.1 dB |
| Same, pause level -35 dB | 10.7 dB | 0.0 dB |
| Passage that stays at the pause level, gain 4–10 s in (-45/-40/-35 dB) | 6.7 / 16.7 / 13.2 dB | 6.7 / 16.7 / 13.2 dB |
| Quiet content 12 dB above the pause level, gain 1.5–2 s in | 11.4 / 6.8 / 2.2 dB | 11.4 / 6.8 / 2.2 dB |
| Lift strength 0 | – | bit-identical output |
| Strength 50%, gain rise in a pause | 7.0 dB | 0.0 dB |

### Recordings

Gain rise from just before a pause to its last 100 ms, median / worst tenth:

| Recording | Pauses | Before | Candidate | Foreground level |
|---|---:|---:|---:|---:|
| Open-air speech with crowd (1962) | 48 | 5.9 / 9.8 dB | 0.7 / 2.5 dB | -18.2 → -18.7 dB |
| Radio address (1933) | 56 | 3.3 / 9.8 dB | 3.1 / 6.2 dB | -18.6 → -18.7 dB |
| Narrated film with music (1951) | 55 | 3.6 / 7.2 dB | 2.9 / 4.8 dB | -18.2 → -18.4 dB |
| Audiobook, English | 21 | 2.6 / 5.1 dB | 1.8 / 3.7 dB | -18.3 → -18.4 dB |
| Audiobook, Japanese (clean studio) | 69 | 1.7 / 4.5 dB | 1.7 / 3.7 dB | -16.7 → -16.9 dB |
| Poem reading | 51 | 3.1 / 6.0 dB | 2.7 / 5.2 dB | -19.2 → -19.4 dB |
| Film soundtrack, excerpt A | 8 | 0.0 / 6.6 dB | 0.0 / 4.5 dB | -19.5 → -19.5 dB |
| Film soundtrack, excerpt B | 32 | 1.8 / 4.6 dB | 1.8 / 4.5 dB | -19.2 → -19.3 dB |
| Orchestra (Beethoven 5, first movement) | 14 | 4.8 / 9.3 dB | 3.3 / 6.1 dB | -19.2 → -19.3 dB |
| Jazz, 78 rpm transfer (1922) | 9 | 4.7 / 9.8 dB | 1.5 / 7.0 dB | -18.1 → -18.3 dB |
| Dense electronic track | 0 | – | – | -18.2 → -18.2 dB |

The two film excerpts are cut by seeking in a long stream; another `ffmpeg`
build can land slightly differently and move those two rows. An earlier cut of
the same scenes gave `3.2 / 5.8 → 3.2 / 4.2 dB` and `1.8 / 4.5 → 1.6 / 3.9 dB`.

Every recording: output sample peak at or below `-3.0 dBFS`, hard-clipped
samples `0`, all values finite. Music keeps its quiet parts: the quietest
tenth / quarter of 400 ms output levels moved by at most `0.3 dB` for the
orchestra, `0.0 dB` for the electronic track, `1.2 / 0.4 dB` for the 78 rpm
transfer (surface noise between phrases) and `0.4 / 1.4 dB` for the 6 s piano
clip. The open-air speech is the one recording whose quietest quarter fell
noticeably, by about `2.5 dB`: that quarter is the crowd and wind in the
pauses, which is the intended effect.

### Clean speech with added noise

Japanese audiobook plus steady noise (first 100 s). Median / worst-tenth gain
rise in pauses, and the output level inside pauses:

| Added noise | Rise before | Rise candidate | Pause level before → candidate |
|---|---:|---:|---:|
| Pink, -52 dB | 2.1 / 4.2 dB | 1.5 / 2.9 dB | -42.9 → -44.0 dB |
| Pink, -46 dB | 4.9 / 6.2 dB | 1.5 / 2.8 dB | -37.1 → -39.7 dB |
| Pink, -40 dB | 10.1 / 14.1 dB | 1.4 / 2.6 dB | -27.1 → -34.5 dB |
| Pink, -34 dB | 6.3 / 8.5 dB | 1.2 / 2.6 dB | -24.9 → -28.8 dB |
| White, -46 dB | 8.9 / 11.1 dB | 1.5 / 2.6 dB | -34.3 → -39.9 dB |
| White, -40 dB | 8.4 / 11.3 dB | 1.2 / 2.6 dB | -29.3 → -34.9 dB |
| Mains hum, -40 dB | 10.7 / 13.7 dB | 1.4 / 2.7 dB | -27.1 → -34.4 dB |
| Mains hum, -34 dB | 7.4 / 9.6 dB | 1.7 / 3.1 dB | -24.1 → -28.6 dB |

All 24 mixes (two voices, three noise types, four levels) are in the report.

### Artifact checks

- **Pumping:** this is the artifact the candidate targets; see the tables.
- **Speech after a pause:** before, the first 200 ms after a pause were up to
  about 4 dB louder than settled speech (for example `-13.2` against `-17.3 dB`
  with pink noise at -40 dB). With the candidate the same onsets are `-16.4`
  against `-17.8 dB`. Settled speech level moved by at most `0.7 dB` in all
  mixes.
- **Clipping and distortion:** peak ceiling and zero hard clipping hold in every
  case. The limiter and gain smoothing are unchanged; less gain movement in
  pauses means the limiter is asked for less at the following onset, not more.
- **Transients and loud jumps:** unchanged values; downward control does not
  read the hold.
- **Settling and recovery:** a first quiet passage is lifted on the previous
  schedule; a passage at a learned pause level is lifted after the 2 s
  look-back and reaches the same gain as before.
- **Cost:** 60 s of stereo through the worklet in Node, best of several
  rounds, in three runs of the tool: `771 → 756 ms`, `625 → 730 ms` and
  `671 → 697 ms`, about 1.2–1.3% of real time. The sign of the difference
  changes between runs, so no cost is resolved at this precision. Not measured
  on a browser render thread.

### Project checks

`node tools/run_all_checks.js` exits 0. `npm run test:dsp`: 95 OK, 0 FAIL.
`node tools/e2e_auto_mode.js` in headless Chromium with the candidate build:
18/18. Existing assertions were not edited, except the revision pin in
`tools/dsp_unit_tests.js` (`v1` → `v2`). New regression cases: five in
`tools/dsp_unit_tests.js` and three in `tools/leveler_worklet_tests.js`; the
new worklet cases fail on the previous worklet (gain at the end of a pause
`12.6 dB` against `4.2 dB` in the burst) and pass with the candidate.

## Rejected variants

- **Plain hold, 1 s look-back and 6 dB margin, no pause learning.** Larger
  effect on unseen material, but it failed two existing project checks without
  any change to them: "audible quiet detail inside a loud programme" in
  `tools/leveler_worklet_tests.js` and the moderate-output case in
  `tools/dynamics_policy_tests.js`. A grid over look-back and margin found only
  `0.5 s / 6 dB` passing both; that setting alone removes little of the swell,
  which is why the learned floor was added on top of it. The checks were kept
  as they are.
- **Learned floor without the consistency rule.** A decaying orchestral phrase
  was taken for a pause and the lift of a later long quiet passage fell from
  about 13 dB to about 2 dB. The `4 dB` agreement rule (deeper dip restarts,
  shallower dip ignored) brought it back to within 1 dB of before. These two
  figures came from a development script, not from the committed tool; the
  committed music checks cover the same risk.

## Evaluation criterion that was changed during development

The first form of the speech-plus-noise check required the level of all
foreground frames to stay within 1 dB. Five noisy mixes failed it by a few
tenths of a decibel. The cause was the louder post-pause onsets of the previous
controller, which that average included. The check was split into "settled
speech level within 1 dB" and "speech right after a pause does not get louder";
both are in the tool. This is recorded here because a criterion was changed
after seeing a failure.

## Gaps

- No listening test. Whether the remaining 1–3 dB of movement, or the 2 s wait
  at a learned pause level, is audible or preferable is unknown.
- Headless Linux Chromium and Node only. No real-site run, no Windows or macOS.
- Fourteen recordings, chosen for variety, not a representative sample. No
  live-stream, game or sports material.
- Pauses are recognised by level and timing only. Music with rests that fall to
  the same level again and again can be learned as a pause floor; lift near
  that level then starts up to 2 s later. Pauses shorter than 0.2 s, longer
  than 1.5 s or uneven by more than 4 dB are not learned.
- The fallback capture graph does not have the hold.
- The 0.92 same-programme coefficient and the amount of within-programme
  contrast are untouched and remain separate open questions.

## Suggested listening check

Load `dist/github-dev`, lift and cut at 100%. Compare with the store build on:
a talk recorded in a room with audible air conditioning; a podcast with long
pauses; a film scene with quiet dialogue after an action scene; a quiet solo
piano piece. Listen for the background rising in pauses (should be reduced),
for quiet dialogue after loud scenes (should come up as before), and for any
passage that now stays too quiet for a couple of seconds.
