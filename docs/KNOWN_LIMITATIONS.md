# Known limitations

## Automatic mode

- Automatic mode attaches to audible `<audio>`/`<video>` elements without a click. It never attaches to cross-origin media without CORS, DRM/EME media, or an element the page already routes through Web Audio; Chrome would silence those.
- Elements created with `new Audio()` and never inserted into the document are not observed, because LoudEase does not patch page prototypes.
- Pages that generate sound purely with Web Audio (games, some synthesizers, some music services) are not covered; use tab capture.
- If Chrome's autoplay policy keeps the `AudioContext` suspended, LoudEase does not attach until the first click or key press on the page, or the user opens the popup, which falls back to tab capture.
- Automatic mode processes the element's own output, so it follows the element's volume and mute exactly; volume set outside the page (operating system, hardware) is unaffected.
- Media played in a cross-origin iframe is evaluated against that frame's own origin.
- Video-call sites (Google Meet, Zoom, Teams, Webex, Whereby, Discord, Slack) are excluded from automatic mode so live call audio is left untouched.

## Browser authorization (tab capture)

- Tab capture is the fallback for media automatic mode cannot attach to. Every new tab requires a user invocation before it can start `tabCapture`.
- After authorization, the captured tab can remain processed while the user switches tabs; automatic mode steps aside for that tab.
- Chrome internal pages and other protected surfaces cannot be captured.

## Player volume

- Player-volume enforcement depends on fresh, conflict-free media observations.
- Pages with several simultaneous media elements can make the effective player volume ambiguous.
- When state is unsafe to infer, upward lift is disabled or reduced.
- The extension cannot control system, hardware, speaker, or headphone gain.
- LoudEase has no separate master-volume control. Use the website player or operating-system volume for the overall listening level; a fixed master gain would move loud and quiet material together rather than improve balancing.

## DSP

- The limiter is sample-peak based and does not yet estimate oversampled true peak.
- The strict `npm run audit:true-peak` reproduces inter-sample overshoot at cut strength `0` / lift strength `100`. Phase-offset quarter-rate tones exceed estimated full scale by roughly `0.10 dB`; abrupt alternating samples exceed it by more and are sensitive to reconstruction-filter length. These engineering fixtures identify a limiter limitation, not a measured hardware-output defect. See [DSP evaluation](DSP_EVALUATION.md).
- Measurement is K-weighted with gated cumulative programme estimation, but is not a certified BS.1770 implementation.
- There is no speech/music classifier, source separation, denoising, or multiband compression.
- Equal perceived loudness across all content is impossible without sacrificing dynamics and introducing artifacts.
- Full-strength quiet lift can use up to `10 dB` of bounded limiter allowance, so high-crest music may sound intentionally denser and source noise may become more audible.
- Within a loud programme, positive moment-to-moment detail correction is capped at `16 dB` and fades out below the quiet-content floor. This prevents near-silence from becoming a second full-volume programme, but it also means LoudEase will not make every whisper or ambience bed exactly as loud as foreground content.
- The unreleased pause hold recognises pauses by level and timing only. Music whose rests repeatedly fall to the same level can be learned as a pause floor; material near that level is then lifted up to 2 s later than before, not less in the end. Noise in pauses that are shorter than 0.2 s, longer than 1.5 s, or uneven in level is still raised after the first half second. Not yet confirmed by controlled listening.
- A site that changes programmes without changing page or media identity can leave the cumulative reference stale; LoudEase deliberately does not use a rolling target that would chase ordinary programme sections.
- Synthetic fixtures do not prove universal listening preference.

## Compatibility

- Tab-wide capture is more resilient than media-element attachment, but site or Chrome changes can still affect authorization, player-volume hints, or playback.
- The `0.8.2` release adds an adjustable target-loudness baseline while retaining the existing bounded programme-leveler controller. Its current-version automated DSP, 8/8 capture matrix, 6/6 site matrix, 30-minute Bilibili live endurance, persistence, and package checks passed before submission. The project-defined two-hour mixed-content run and broader listening remain stable-release gates rather than claims of universal preference. Anonymous headless YouTube has unloaded its media element after roughly 45–60 seconds in endurance attempts, so such attempts are recorded as source failures rather than extension passes.
- DRM/protected media behavior depends on Chrome and the site; no bypass is attempted.
- Tampermonkey, Violentmonkey, and Greasy Fork are not supported core distribution channels because userscripts cannot access the whole-tab capture/offscreen pipeline or load the extension's AudioWorklet under strict CSP.

## Product status

- Version `0.9.3` remains a public beta, not a hearing-protection or medical product.
- The GitHub build contains optional localhost diagnostics and trusted automatic-capture orchestration; the store build removes both.
- Version `1.0.0` requires the gates documented in `docs/VERSIONING.md`.
