# Changelog

All notable public changes to LoudEase are recorded here.

## 0.9.6 - 2026-12-20

- DSP (`fusion-closed-loop-v1`):
  - Unified ITU-R BS.1770-5 K-weighting across both input and output meters (reducing input/output metering residual from `±3.99 dB` to `0.009 dB`) and added slow anti-windup closed-loop output calibration (`closedLoopTrimDb`, `±2.5 dB`) so programmes across diverse platforms converge tightly to the calibrated stereo target (`-16 LUFS` default).
  - Replaced infinite histogram accumulation with a constant-memory 45-second leaky BS.1770 histogram plus high-loudness burst isolation so mid-programme loud ads do not poison the established loudness anchor during long playback sessions.
  - Added a zero-NN foreground activity detector (`135–4200 Hz` band ratio + 1.5 s modulation depth) and deep programme noise-floor gate: broadband white noise (`-60 dBFS`: `0.00 dB`, `-48 dBFS`: `≤ 2.0 dB`) and low-frequency ambient intros stay restrained while quiet dialogue locks cleanly within ~1 second via cold-start tracking.
  - Replaced the discontinuous fast-protection threshold cliff with continuous C¹ predicted-output fast protection + `20 ms` `emergencyUnwind` and crest-corrected fast sensing, eliminating 40–300 ms rebound spikes with zero hard clipping across 72 onset conditions.
  - Added four distinct calibrated listening modes (`balanced`, `speech`, `night`, `music`) with dedicated dynamics ratios, boost ceilings, protection margins, and attack/release rates (preserving legacy preset migration).
- Popup & Settings UI (11 languages):
  - Added compact 4-mode switching pills (`Balanced / Speech / Night / Music`) and a transparent player-volume attenuation badge (e.g. `Player 50% (-6.0 dB)`) to the popup when `respectPlayerVolume` is active.
  - Redesigned the Settings page with progressive disclosure, 2×2 visual mode cards, modern switches, auto-balance global toggle, collapsible Advanced customization (`maxLiftDb` ceiling override: `Auto / +12 / +18 / +21 / +24 dB`), enhanced per-site rules (including per-site player-volume handling and max boost override), paused-site resume controls, and live cross-tab settings propagation.

## 0.9.5 - 2026-12-20

- DSP: added a bounded 24-tap-per-phase 4x Kaiser inter-sample peak detector reusing the existing 5 ms look-ahead delay ring with exact L1 block pruning (24/24 strict inter-sample fixtures, 27/27 three-rate stress cases, and 30/30 active-limiter control checks pass with zero full-scale overshoots and zero added latency).
- DSP & audio continuity: hard player mute and reliable zero volume now hold strictly at zero regardless of `respectPlayerVolume`; disabled processing and zero cut/lift strength now pass audio through a same-delay dry/wet bypass without `-3 dBFS` clamping; muted/zero-volume helper iframes no longer mutate cross-frame `programmeKey` or trigger spurious programme resets.
- Reliability: automatic mode now re-checks eligibility right before `createMediaElementSource()`, coordinates bypass before tab capture starts (restoring on capture failure), and offscreen capture recovers cleanly if the leveler worklet errors or stalls.
- Performance: hoisted worklet smoothing constants, cached linear ceilings, replaced per-frame histogram copies with single-bin undo journaling, bounded `content/bridge.js` DOM mutation scans to one shared 1,800-node budget per batch, cached Douyin container programme-ID lookups, made offscreen `status()` read-only, deduplicated identical worklet configuration messages, and deferred fallback audio-node creation.
- CI & tests: fixed the capture-harness auto-engine injection race, fixed `test:slider` and `test:silent` wrappers so both execute real headless Chrome runs, and promoted strict true-peak, control, automatic-mode, and silent-sink checks into CI.

## 0.9.4 - 2026-12-14

- Automatic mode: 5.1 surround media is now explicitly downmixed to stereo (`speakers` interpretation) before entering the leveler worklet, so the centre (dialogue) channel is no longer dropped.
- Automatic mode: paused media elements removed from the DOM and later re-inserted (or played again) now keep their `MediaElementAudioSourceNode` in a `WeakMap` and reconnect cleanly instead of staying silent until page reload.
- Programme leveler (`uniform-shortform-v2`): quiet lift now holds briefly after the last louder moment (`0.5 s` default; `2 s` near a learned recurring pause floor), preventing room noise between sentences from swelling in every pause while keeping loud-jump protection, programme centring, and sustained quiet lift unchanged.

## 0.9.3 - 2026-10-08

- Automatic mode: signal age now tracks the last positive worklet signal, so an attached player that carries no sound (for example a hidden preloaded video on Douyin) no longer keeps the popup on "Connected" or blocks the whole-tab capture fallback. On pages with several players the one that carries signal is the one reported. Found while investigating a Douyin tab that was not being balanced.

## 0.9.2 - 2026-10-02

- Fixed: full-tab capture in 0.9.0 and 0.9.1 could not load the programme-leveler AudioWorklet in the offscreen page (the session-specific web-accessible URL was blocked by the page's own CSP) and silently ran the older meter/limiter fallback graph. Capture now loads the worklet from the extension's own URL, and the capture e2e tests fail unless the leveler worklet is the active graph. Automatic mode was not affected.
- Popup now says when full-tab capture is in use because a site's audio cannot be attached automatically (11 languages).
- Video-call sites are left out of automatic mode, so LoudEase never touches live-call audio.
- Automatic-mode e2e adds DRM (MediaKeys) and page-owned Web Audio graph cases: both are declined, never silenced (14/14). Dailymotion video verified with no click; Vimeo, Twitch and archive.org did not autoplay in the harness and are not claimed.
- Store listing: category Tools, English and 10 translated descriptions, new screenshots, updated permission rationale.

## 0.9.1 - 2026-09-29

- Added a first-run welcome page (11 languages) and made a fresh install follow the browser language instead of always showing English.
- Transition protection now renews only on a real source-level jump. Stable high-crest programmes no longer keep the short -13 dBFS transition ceiling alive, which had held a large share of some YouTube material at a low limiter threshold while it was being lifted.
- Douyin feed swipes reset the programme estimate in automatic mode as well as in tab capture, using ids from the player's own container.
- Same-programme dynamics amount 0.86 to 0.92 (about +0.6 dB on moderately quiet passages after loud ones; bounds, floor, peak headroom and mute boundaries unchanged; no hard clipping in the 30-case three-rate regression). Not yet confirmed by controlled listening.

## 0.9.0 - 2026-09-29

- Automatic mode: see the entry below in Unreleased history; first shipped in 0.9.0-beta.1.

## Unreleased

- **Automatic mode.** LoudEase now balances audible video and audio on its own; a click on each tab is no longer needed. A content script attaches eligible `<audio>`/`<video>` elements to the existing programme-leveler AudioWorklet, loaded from a web-accessible resource so it works under strict page CSP. Cross-origin media without CORS, DRM media, and elements already routed through Web Audio are never attached (Chrome would silence them); those fall back to tab capture. A tab that is captured is bypassed by automatic mode, so audio is never processed twice. Adds a per-site switch in the popup, an `ON` action badge, and `tools/e2e_auto_mode.js`.
- Repositioned the listing as an automatic volume normalizer: new store name, summary, description, keywords, category recommendation, and README.

- Added an optional, checksum-pinned local Chrome corpus audit for Mandarin/English speech and piano WAV/MP3, retaining candidate/production envelope differences separately from safety and exact-PCM checks. No audio files or new runtime behavior are shipped.

- Fused the experimental true-peak detector's three FIR phases without changing coefficients or output PCM; added scalar-reference Chrome comparisons and objective tone diagnostics. The candidate remains unshipped.

- Hardened the offline true-peak meter against short-record false passes; added explicit finite-record edge reconstruction, five EBU tone calibration definitions and 30 active-limiter control regressions. This qualification-only change does not enable the experimental limiter or change the installed DSP.

- Fix two follow-up manual-volume regressions: retain a trusted onset reference and transport the player-volume ceiling with delayed PCM instead of scaling buffered audio again. Add high-crest, first-4-ms, mute and real-onset regressions, plus expanded Chrome coverage.

- Preserve manual player-volume intent in source measurement, reject bounded asynchronous-control contamination, and recover smoothly without resetting established programme history.
- Clear delayed audio and partial measurements at genuine source boundaries; enforce reliable zero volume without a separate mute flag.
- Add baseline-reproducing control regressions and isolated Chrome measurements. The experimental peak detector remains outside runtime builds; see `docs/VOLUME_INTENT.md`.

- Made capture tests wait for the correct extension document and API context before querying tabs or configuring the silent sink, fixing an initialization race without retrying failed capture scenarios.
- Precomputed fixed AudioWorklet smoothing and onset coefficients to reduce sample-loop work; stereo PCM and diagnostic state match the previous runtime exactly in the three-rate comparison audit.
- Restored the original inter-sample peak counterexample, calibrated the detector, and added a strict `audit:true-peak` command that reports unresolved overshoot instead of replacing failing fixtures.
- Added separate, non-identifying Chrome Web Store acquisition tags for the English and Chinese GitHub installation links.
- Added production AudioWorklet regression coverage at 44.1, 48, and 96 kHz for finite output, calibrated quiet lift and loud reduction, sample-safe limiting, hard mute, and estimated inter-sample peak stress.
- Added a reproducible one-click onboarding screenshot for a controlled Chrome Web Store conversion experiment; the extension runtime and permissions are unchanged.

## 0.8.2 - 2026-09-01

- Added a configurable target-loudness baseline from -22 dB to -16 dB so listeners can choose gentler or stronger balancing without turning the control into a conventional master-volume slider.
- Added compact, voluntary Chrome Web Store review and GitHub Star actions to the popup, with localized accessible labels and no large promotional panel in Settings.
- Kept the existing permission set, local-only audio processing, mute/player-volume boundaries, and user-initiated tab-capture model unchanged.

## 0.8.1 - 2026-08-31

- Standardized the product name as **LoudEase** across the extension manifest, localized UI, reviewer instructions, store copy, and promotional artwork. Public-beta status remains disclosed in the listing description instead of being part of the product name.
- Kept the audio-processing runtime and permission model unchanged from 0.8.0.

## 0.8.0-beta.1 - 2026-08-29

- Split real-time control into a stable programme baseline, floor-qualified quiet-detail correction capped at 16 dB, and independent fast loud protection. This prevents a loud live programme's near-silence from producing +20 to +25 dB gain waves while bringing clearly audible quiet detail closer to the programme centre.
- Made the programme estimator reach full upward confidence after about 1.5 seconds of continuous accepted signal instead of about 4.3 seconds, so short quiet videos no longer spend most of their duration far below the loudness centre. A deterministic two-second sweep now requires 32.8 dB of input variation to converge to less than 4 dB of output variation while preserving the existing onset ceiling.
- Stabilized programme identity across transient `blob:` and `srcObject` replacement, retained evidence-gated upward lift, and replaced recent-output-dependent onset limiting with one fixed programme safety crest. This removes repeated live-stream resets and quiet-peak-driven limiter pumping.
- Excluded muted and zero-volume helper media from programme identity, preventing short invisible Bilibili overlay clips from resetting the live-stream loudness reference when they appear and disappear.
- Made the runtime audit compare the live DSP policy revision as well as the manifest version, so same-version development updates can no longer be mistaken for a successfully reloaded extension.
- Serialized offscreen-document creation so concurrently restored or opened protected tabs share one creation attempt instead of racing Chrome's single-offscreen-document limit.
- Made local diagnostics distinguish "sending enabled" from an actually reachable receiver and probe immediately when enabled.
- Retired the unsupported Chrome startup-argument integration and its shortcut setup tool. LoudEase no longer changes browser launch configuration or creates a separate browser profile.
- Standardized GitHub and store builds on Chrome's normal user-invoked tab-capture flow while keeping development-only diagnostics out of the store package.
- Replaced the accumulated fixed-target loud/quiet controller with one programme-centred gain law shared by the primary AudioWorklet and fallback path.
- Added constant-memory gated programme loudness estimation that persists through pause/resume and resets when the active media programme changes.
- Calibrated the new policy against independent-model and legacy-reference experiments, including startup onset, dynamics, player-volume equivalence, programme-boundary, and clipping checks.
- Tightened the first 40 ms after a loud onset in proportion to the loud-cut strength, closing the audible gap before the 20 ms programme controller catches up.
- Removed the fixed all-page status heartbeat and reduced active AudioWorklet diagnostic messages from 50 Hz to about 10 Hz without changing render-thread DSP cadence.
- Made already-stopped capture cleanup return promptly when no offscreen audio document exists.
- Strengthened full-scale quiet leveling so genuinely quiet passages move toward the same bounded target as loud material.
- Replaced the quiet detector's mean-energy window with a robust 100 ms median window so isolated peaks no longer suppress the whole passage.
- Added a strength-scaled, bounded look-ahead limiter allowance for high-crest quiet material, plus convergence and no-hard-clip regressions.
- Added isolated silent-output Chrome E2E for local capture, six real-site smoke scenarios, and configurable endurance runs, with per-run profiles, continuous-signal/source-state guards, native-output rejection, clipping/heap checks, and store-build stripping.
- Added a reproducible Chrome renderer for current-version documentation and Chrome Web Store screenshots, replacing stale versioned assets.
- Relicensed future LoudEase versions from MPL-2.0 to GPL-3.0-only so distributed derivative extensions must keep their corresponding source available. Historical tagged releases retain their original license grants.
- Added founder-led governance, DCO sign-offs, CODEOWNERS, machine-readable license metadata, asset provenance, and third-party icon notices.
- Added a public, Issue-based support route while keeping official maintenance and releases under WSL043.

## 0.7.1-beta.2

- Added a direct, localized route from Settings to the structured listening-feedback form.

## 0.7.1-beta.1

- Added a one-click light/dark theme switch to the popup, synchronized with the options page.
- Reworked voluntary support reports into a versioned, privacy-safe DSP snapshot with signal and limiter evidence.
- Added structured listening feedback fields for consistency, artifacts, content type, and strength settings.
- Replaced the MIT release posture with MPL-2.0 plus separate notice and trademark policies.
- Refined the settings, report, localization, theme-logo, and Chrome Web Store packaging paths.

## 0.7.0-beta.1

- Introduced the LoudEase product name and a rebuilt English-first open-source presentation.
- Consolidated the runtime around one whole-tab capture path and one AudioWorklet loudness processor.
- Added separate loud-cut and quiet-lift controls, K-weighted dual-window analysis, and look-ahead peak limiting.
- Preserved player mute and zero volume as hard output boundaries.
- Added compact light/dark UI, per-site defaults, 11 locales, and truthful live processing state.
- Split contributor and Chrome Web Store builds so local diagnostics are removed from store packages.
- Added deterministic DSP, OfflineAudioContext, popup persistence, packaging, and CI checks.

Earlier private prototypes and patch-by-patch development logs are intentionally excluded from the public source history. The current runtime, canonical documentation, and executable tests are the source of truth.
