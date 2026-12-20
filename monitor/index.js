const els = {
  version: document.getElementById('version'),
  tabCount: document.getElementById('tabCount'),
  sourceCount: document.getElementById('sourceCount'),
  updatedAt: document.getElementById('updatedAt'),
  health: document.getElementById('health'),
  settingsHealth: document.getElementById('settingsHealth'),
  tabs: document.getElementById('tabs'),
  events: document.getElementById('events'),
  refreshNow: document.getElementById('refreshNow'),
  shareFeedback: document.getElementById('shareFeedback'),
  shareReport: document.getElementById('shareReport'),
  copyJson: document.getElementById('copyJson'),
  downloadJson: document.getElementById('downloadJson'),
  reportJson: document.getElementById('reportJson'),
  reloadExtension: document.getElementById('reloadExtension'),
  languageSelect: document.getElementById('languageSelect'),
  themeSelect: document.getElementById('themeSelect'),
  globalEnabled: document.getElementById('globalEnabled'),
  globalAutoMode: document.getElementById('globalAutoMode'),
  globalRespect: document.getElementById('globalRespect'),
  globalMode: document.getElementById('globalMode'),
  globalModeGrid: document.getElementById('globalModeGrid'),
  globalModeCustomBadge: document.getElementById('globalModeCustomBadge'),
  globalMaxLift: document.getElementById('globalMaxLift'),
  globalCut: document.getElementById('globalCut'),
  globalLift: document.getElementById('globalLift'),
  globalCutValue: document.getElementById('globalCutValue'),
  globalLiftValue: document.getElementById('globalLiftValue'),
  globalTarget: document.getElementById('globalTarget'),
  globalTargetValue: document.getElementById('globalTargetValue'),
  /* WVB_DEV_DIAGNOSTICS_START */
  localDiagnostics: document.getElementById('localDiagnostics'),
  localDiagnosticsState: document.getElementById('localDiagnosticsState'),
  /* WVB_DEV_DIAGNOSTICS_END */
  resetSettings: document.getElementById('resetSettings'),
  siteForm: document.getElementById('siteForm'),
  siteKey: document.getElementById('siteKey'),
  siteMode: document.getElementById('siteMode'),
  siteRespect: document.getElementById('siteRespect'),
  siteMaxLift: document.getElementById('siteMaxLift'),
  siteCut: document.getElementById('siteCut'),
  siteLift: document.getElementById('siteLift'),
  siteCutValue: document.getElementById('siteCutValue'),
  siteLiftValue: document.getElementById('siteLiftValue'),
  siteTarget: document.getElementById('siteTarget'),
  siteTargetValue: document.getElementById('siteTargetValue'),
  deleteSite: document.getElementById('deleteSite'),
  siteList: document.getElementById('siteList'),
  pausedSitesCard: document.getElementById('pausedSitesCard'),
  pausedSitesList: document.getElementById('pausedSitesList')
};

const previewVersion = new URLSearchParams(location.search).get('previewVersion')
  || globalThis.chrome?.runtime?.getManifest?.().version
  || 'preview';

const { get: t, apply: applyI18n, initialize: initializeI18n } = globalThis.WebVolumeBalancerI18n;
const uiPreferences = globalThis.WebVolumeBalancerUiPreferences;
const coreApi = globalThis.WebVolumeBalancerCore || {};
const LISTENING_MODES = coreApi.LISTENING_MODES || {
  balanced: { id: 'balanced', targetLoudnessDb: -19, cutStrength: 100, liftStrength: 100 },
  speech: { id: 'speech', targetLoudnessDb: -18, cutStrength: 100, liftStrength: 100 },
  night: { id: 'night', targetLoudnessDb: -21, cutStrength: 100, liftStrength: 100 },
  music: { id: 'music', targetLoudnessDb: -19, cutStrength: 100, liftStrength: 100 }
};
const resolveMode = coreApi.resolveMode || ((preset) => (LISTENING_MODES[preset] ? preset : 'balanced'));
const LANGUAGE_OPTIONS = [
  ['en', 'English'], ['zh_CN', '简体中文'], ['zh_TW', '繁體中文'], ['ja', '日本語'], ['ko', '한국어'],
  ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['pt_BR', 'Português (Brasil)'], ['ru', 'Русский'], ['ar', 'العربية']
];

let lastSnapshot = null;
let lastOptionsState = null;
let currentUiPreferences = { ...uiPreferences.DEFAULTS };
let activeView = 'general';
let globalSaveTimer = null;
let globalSaveRevision = 0;
let diagnosticsRequestRevision = 0;
let previewState = {
  version: previewVersion,
  settings: { enabled: true, respectPlayerVolume: true, preset: 'balanced', cutStrength: 100, liftStrength: 100, targetLoudnessDb: -19, maxLiftDb: null },
  siteSettings: {},
  autoMode: { enabled: true, disabledSites: [] },
  /* WVB_DEV_DIAGNOSTICS_START */
  localDiagnosticsEnabled: false,
  localDiagnosticsAvailable: false
  /* WVB_DEV_DIAGNOSTICS_END */
};

function extensionMessage(payload) {
  if (globalThis.chrome?.runtime?.sendMessage) {
    return chrome.runtime.sendMessage(payload);
  }
  if (payload?.type === 'WVB_GET_DIAGNOSTICS') {
    return Promise.resolve({ version: previewVersion, now: Date.now(), tabs: [], events: [] });
  }
  if (payload?.type === 'WVB_GET_OPTIONS_STATE') {
    return Promise.resolve(structuredClone(previewState));
  }
  if (payload?.type === 'WVB_SAVE_SETTINGS') {
    previewState.settings = { ...previewState.settings, ...(payload.settings || {}) };
    return Promise.resolve({ ...previewState.settings });
  }
  if (payload?.type === 'WVB_SAVE_SITE_SETTINGS') {
    const key = normalizeSiteKey(payload.siteKey);
    if (!key) return Promise.resolve({ ok: false, error: 'invalid site key' });
    previewState.siteSettings[key] = { ...(payload.settings || {}) };
    return Promise.resolve({ ok: true, state: structuredClone(previewState) });
  }
  if (payload?.type === 'WVB_DELETE_SITE_SETTINGS') {
    delete previewState.siteSettings[normalizeSiteKey(payload.siteKey)];
    return Promise.resolve({ ok: true, state: structuredClone(previewState) });
  }
  if (payload?.type === 'WVB_SET_AUTO_MODE') {
    if (typeof payload.globalEnabled === 'boolean') previewState.autoMode.enabled = payload.globalEnabled;
    const key = normalizeSiteKey(payload.siteKey);
    if (key && typeof payload.siteEnabled === 'boolean') {
      const set = new Set(previewState.autoMode.disabledSites || []);
      if (payload.siteEnabled) set.delete(key); else set.add(key);
      previewState.autoMode.disabledSites = Array.from(set);
    }
    return Promise.resolve({ ok: true, state: structuredClone(previewState) });
  }
  if (payload?.type === 'WVB_RESET_SETTINGS') {
    previewState.settings = { enabled: true, respectPlayerVolume: true, preset: 'balanced', cutStrength: 100, liftStrength: 100, targetLoudnessDb: -19, maxLiftDb: null };
    previewState.siteSettings = {};
    previewState.autoMode = { enabled: true, disabledSites: [] };
    return Promise.resolve({ ok: true, state: structuredClone(previewState) });
  }
  /* WVB_DEV_DIAGNOSTICS_START */
  if (payload?.type === 'WVB_SET_LOCAL_DIAGNOSTICS') {
    previewState.localDiagnosticsEnabled = payload.enabled === true;
    return Promise.resolve({ ok: true, state: structuredClone(previewState) });
  }
  /* WVB_DEV_DIAGNOSTICS_END */
  return Promise.resolve({ ok: true });
}

function setSaveStatus(text, state = 'idle') {
  els.settingsHealth.textContent = text;
  els.settingsHealth.dataset.state = state;
}

function fmtDb(value, sign = false) {
  const next = Number(value) || 0;
  if (Math.abs(next) < 0.05) return '0 dB';
  return `${sign && next > 0 ? '+' : ''}${next.toFixed(1)} dB`;
}

function fmtAge(ms) {
  if (!Number.isFinite(ms)) return '--';
  return ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function clampPercent(value, fallback = 100) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : fallback;
}

function normalizeSiteKey(value) {
  return String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
}

function parseMaxLiftValue(value) {
  if (value == null || value === '' || value === 'auto') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(Math.min(24, Math.max(10, numeric))) : null;
}

function escapeHtml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function setRange(input, output, value) {
  const next = clampPercent(value);
  input.value = String(next);
  input.style.setProperty('--value', `${next}%`);
  output.textContent = String(next);
}

function clampTargetLoudness(value) {
  const numeric = Number(value);
  return Math.min(-16, Math.max(-22, Number.isFinite(numeric) ? numeric : -19));
}

function targetLoudnessLabel(value) {
  const target = clampTargetLoudness(value);
  const stereoLufs = target + 3;
  const mode = target <= -21
    ? t('targetModeGentle', undefined, 'Gentle')
    : target >= -17
      ? t('targetModeStrong', undefined, 'Strong')
      : t('targetModeBalanced', undefined, 'Balanced');
  return `${mode} · ${stereoLufs} LUFS`;
}

function modeLabel(preset) {
  const key = preset === 'custom' ? 'custom' : resolveMode(preset);
  if (key === 'speech') return t('modeSpeech', undefined, 'Speech');
  if (key === 'night') return t('modeNight', undefined, 'Night');
  if (key === 'music') return t('modeMusic', undefined, 'Music');
  if (key === 'custom') return t('modeCustom', undefined, 'Custom');
  return t('modeBalanced', undefined, 'Balanced');
}

function installModeOptions(select) {
  if (!select) return;
  select.replaceChildren(
    new Option(t('modeBalanced', undefined, 'Balanced'), 'balanced'),
    new Option(t('modeSpeech', undefined, 'Speech'), 'speech'),
    new Option(t('modeNight', undefined, 'Night'), 'night'),
    new Option(t('modeMusic', undefined, 'Music'), 'music'),
    new Option(t('modeCustom', undefined, 'Custom'), 'custom')
  );
}

function installMaxLiftOptions(select) {
  if (!select) return;
  select.replaceChildren(
    new Option(t('maxLiftAuto', undefined, 'Auto (follow mode)'), 'auto'),
    new Option(t('maxLiftGentle', undefined, 'Gentle (+12 dB · lowest noise)'), '12'),
    new Option(t('maxLiftBalanced', undefined, 'Standard (+18 dB)'), '18'),
    new Option(t('maxLiftHigh', undefined, 'High (+21 dB · quiet voices)'), '21'),
    new Option(t('maxLiftMax', undefined, 'Maximum (+24 dB · extreme quiet)'), '24')
  );
}

function installSiteRespectOptions(select) {
  if (!select) return;
  select.replaceChildren(
    new Option(t('siteRespectInherit', undefined, 'Follow global setting'), 'inherit'),
    new Option(t('siteRespectOn', undefined, 'Respect player volume'), 'on'),
    new Option(t('siteRespectOff', undefined, 'Ignore player slider (unify loudness)'), 'off')
  );
}

function renderGlobalModeCards(preset) {
  const isCustom = preset === 'custom';
  const activeMode = isCustom ? '' : resolveMode(preset);
  if (els.globalModeCustomBadge) {
    els.globalModeCustomBadge.hidden = !isCustom;
  }
  els.globalModeGrid?.querySelectorAll('[data-mode]').forEach((card) => {
    const selected = card.dataset.mode === activeMode;
    card.setAttribute('aria-checked', String(selected));
  });
}

function setTargetRange(input, output, value) {
  const next = clampTargetLoudness(value);
  input.value = String(next);
  input.style.setProperty('--value', `${((next + 22) / 6) * 100}%`);
  output.textContent = targetLoudnessLabel(next);
}

function bindTargetRange(input, output, onChange) {
  input.addEventListener('input', () => {
    setTargetRange(input, output, input.value);
    onChange?.();
  });
  input.addEventListener('change', () => onChange?.({ flush: true }));
}

function bindRange(input, output, onChange) {
  input.addEventListener('input', () => {
    setRange(input, output, input.value);
    onChange?.();
  });
  input.addEventListener('change', () => onChange?.({ flush: true }));
}

function installPreferenceOptions() {
  els.languageSelect.replaceChildren(...LANGUAGE_OPTIONS.map(([value, label]) => new Option(label, value)));
  els.themeSelect.replaceChildren(
    new Option(t('themeSystem', undefined, 'System'), 'system'),
    new Option(t('themeLight', undefined, 'Light'), 'light'),
    new Option(t('themeDark', undefined, 'Dark'), 'dark')
  );
  els.languageSelect.value = currentUiPreferences.locale;
  els.themeSelect.value = currentUiPreferences.theme;
  installModeOptions(els.globalMode);
  installModeOptions(els.siteMode);
  installMaxLiftOptions(els.globalMaxLift);
  installMaxLiftOptions(els.siteMaxLift);
  installSiteRespectOptions(els.siteRespect);
}

async function applyUiPreferences(next) {
  currentUiPreferences = uiPreferences.normalize(next);
  uiPreferences.applyTheme(currentUiPreferences.theme);
  await initializeI18n(currentUiPreferences.locale);
  applyI18n();
  installPreferenceOptions();
  renderOptionsState(lastOptionsState || previewState, { preserveEditor: true });
  setTargetRange(els.siteTarget, els.siteTargetValue, els.siteTarget.value);
  if (lastSnapshot) renderDiagnostics(lastSnapshot);
}

function switchView(name) {
  activeView = ['general', 'sites', 'diagnostics'].includes(name) ? name : 'general';
  document.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('isActive', button.dataset.view === activeView));
  document.querySelectorAll('[data-view-panel]').forEach((panel) => {
    const selected = panel.dataset.viewPanel === activeView;
    panel.hidden = !selected;
    panel.classList.toggle('isActive', selected);
  });
  if (activeView === 'diagnostics') loadDiagnostics().catch(reportDiagnosticsError);
}

function tabBadge(tab) {
  if (tab.staleEngine) return `<span class="badge warn">${t('statusNeedsRefresh', undefined, 'Needs refresh')}</span>`;
  if (tab.captureDspLive === true || (Number(tab.activeProcessorCount) || 0) > 0) return `<span class="badge">${t('statusPlaying', undefined, 'Playing')}</span>`;
  if (tab.captureConnected === true) return `<span class="badge">${t('statusCaptured', undefined, 'Connected')}</span>`;
  if ((Number(tab.captureActive) || 0) > 0 || tab.capture?.active) return `<span class="badge warn">${t('statusConnecting', undefined, 'Connecting')}</span>`;
  return `<span class="badge off">${t('statusIdle', undefined, 'Idle')}</span>`;
}

function renderFrames(frames = []) {
  if (!frames.length) return `<div class="empty compact">${t('noPageStatus', undefined, 'No page status received yet.')}</div>`;
  return frames.map((frame) => `
    <div class="frame">
      <div class="frameHeader"><strong>${t('frameLabel', undefined, 'Frame')} ${escapeHtml(frame.frameId)}</strong><span class="muted">${fmtAge(frame.ageMs)}</span></div>
      <p class="muted"><code>${escapeHtml(frame.href || frame.url || '--')}</code></p>
      <div class="metrics">
        <div class="metric"><span>${t('versionLabel', undefined, 'Runtime')}</span><strong>${escapeHtml(frame.engineVersion || '--')}</strong></div>
        <div class="metric"><span>${t('mediaLabel', undefined, 'Media')}</span><strong>${frame.processedCount}/${frame.mediaCount}</strong></div>
        <div class="metric"><span>${t('reductionLabel', undefined, 'Reduction')}</span><strong>${fmtDb(frame.averageReductionDb)}</strong></div>
      </div>
    </div>`).join('');
}

function renderTabs(tabs = []) {
  if (!tabs.length) {
    els.tabs.innerHTML = `<div class="empty">${t('noPageStatus', undefined, 'No page status received yet.')}</div>`;
    return;
  }
  els.tabs.innerHTML = tabs.map((tab) => `
    <article class="tabCard">
      <div class="tabTop"><strong>${t('tabLabel', undefined, 'Tab')} ${escapeHtml(tab.tabId)}</strong>${tabBadge(tab)}</div>
      <p class="muted"><code>${escapeHtml(tab.url || tab.capture?.tabUrl || '--')}</code></p>
      <div class="metrics">
        <div class="metric"><span>${t('mediaLabel', undefined, 'Media')}</span><strong>${tab.processedCount}/${tab.mediaCount}</strong></div>
        <div class="metric"><span>${t('reductionLabel', undefined, 'Reduction')}</span><strong>${fmtDb(tab.averageReductionDb)}</strong></div>
        <div class="metric"><span>${t('liftLabel', undefined, 'Lift')}</span><strong>${fmtDb(tab.averageLiftDb, true)}</strong></div>
      </div>
      <div class="frames">${renderFrames(tab.frames)}</div>
    </article>`).join('');
}

function renderEvents(events = []) {
  if (!events.length) {
    els.events.innerHTML = `<div class="empty">${t('noEvents', undefined, 'No background events')}</div>`;
    return;
  }
  els.events.innerHTML = events.slice(0, 40).map((event) => `
    <article class="event"><div class="eventHeader"><strong>${escapeHtml(event.type)}</strong><span class="muted">${new Date(event.at).toLocaleTimeString()}</span></div><pre>${escapeHtml(JSON.stringify(event.detail || {}, null, 2))}</pre></article>`).join('');
}

function fillSiteForm(siteKey = '', settings = {}) {
  const rawSiteRule = siteKey ? (lastOptionsState?.siteSettings?.[siteKey] || null) : null;
  els.siteKey.value = siteKey;
  if (els.siteMode) {
    els.siteMode.value = settings.preset === 'custom' ? 'custom' : resolveMode(settings.preset);
  }
  if (els.siteRespect) {
    if (rawSiteRule && typeof rawSiteRule.respectPlayerVolume === 'boolean') {
      els.siteRespect.value = rawSiteRule.respectPlayerVolume ? 'on' : 'off';
    } else {
      els.siteRespect.value = 'inherit';
    }
  }
  if (els.siteMaxLift) {
    const siteMax = rawSiteRule && rawSiteRule.maxLiftDb != null ? parseMaxLiftValue(rawSiteRule.maxLiftDb) : null;
    els.siteMaxLift.value = siteMax == null ? 'auto' : String(siteMax);
  }
  setRange(els.siteCut, els.siteCutValue, settings.cutStrength);
  setRange(els.siteLift, els.siteLiftValue, settings.liftStrength);
  setTargetRange(els.siteTarget, els.siteTargetValue, settings.targetLoudnessDb);
}

function renderSiteList(siteSettings = {}, globalSettings = {}) {
  const entries = Object.entries(siteSettings).sort(([left], [right]) => left.localeCompare(right));
  if (!entries.length) {
    els.siteList.innerHTML = `<div class="empty compact">${t('noSiteDefaults', undefined, 'No site rules yet.')}</div>`;
    return;
  }
  els.siteList.innerHTML = entries.map(([siteKey, settings]) => {
    const tags = [
      `<span class="pillTag isAccent">${escapeHtml(modeLabel(settings.preset))}</span>`,
      `<span class="pillTag">${escapeHtml(targetLoudnessLabel(settings.targetLoudnessDb ?? globalSettings.targetLoudnessDb))}</span>`,
      `<span class="pillTag">${t('reductionLabel', undefined, 'Reduction')} ${clampPercent(settings.cutStrength)}</span>`,
      `<span class="pillTag">${t('liftLabel', undefined, 'Lift')} ${clampPercent(settings.liftStrength)}</span>`
    ];
    if (typeof settings.respectPlayerVolume === 'boolean') {
      tags.push(`<span class="pillTag isSuccess">${escapeHtml(settings.respectPlayerVolume ? t('siteRespectTag', undefined, 'Respect volume') : t('siteUnifyTag', undefined, 'Unify volume'))}</span>`);
    }
    if (settings.maxLiftDb != null) {
      tags.push(`<span class="pillTag">${escapeHtml(t('siteMaxBoostTag', [String(settings.maxLiftDb)], `Max +${settings.maxLiftDb} dB`))}</span>`);
    }
    return `<button class="siteRow" type="button" data-site="${escapeHtml(siteKey)}"><strong class="siteRowHost">${escapeHtml(siteKey)}</strong><span class="siteRowMeta">${tags.join('')}</span></button>`;
  }).join('');
}

function renderPausedSites(disabledSites = []) {
  const sites = Array.isArray(disabledSites) ? disabledSites.filter(Boolean).sort() : [];
  if (!els.pausedSitesCard || !els.pausedSitesList) return;
  els.pausedSitesCard.hidden = sites.length === 0;
  if (!sites.length) {
    els.pausedSitesList.innerHTML = '';
    return;
  }
  els.pausedSitesList.innerHTML = sites.map((siteKey) => `
    <div class="pausedRow">
      <strong>${escapeHtml(siteKey)}</strong>
      <button class="quietButton" type="button" data-resume-site="${escapeHtml(siteKey)}">${escapeHtml(t('siteResumeAction', undefined, 'Resume'))}</button>
    </div>`).join('');
}

/* WVB_DEV_DIAGNOSTICS_START */
function renderLocalDiagnosticsState(enabled, available) {
  const connected = enabled === true && available === true;
  els.localDiagnosticsState.dataset.connected = String(connected);
  els.localDiagnosticsState.textContent = connected
    ? t('diagnosticsOn', undefined, 'Receiver connected')
    : t('diagnosticsOff', undefined, 'Receiver not connected');
}
/* WVB_DEV_DIAGNOSTICS_END */

function renderOptionsState(state, options = {}) {
  lastOptionsState = state || {};
  const settings = lastOptionsState.settings || {};
  const sites = lastOptionsState.siteSettings || {};
  const autoMode = lastOptionsState.autoMode || { enabled: true, disabledSites: [] };
  els.version.textContent = `v${lastOptionsState.version || '--'}`;
  els.globalEnabled.checked = settings.enabled !== false;
  if (els.globalAutoMode) {
    els.globalAutoMode.checked = autoMode.enabled !== false;
  }
  els.globalRespect.checked = settings.respectPlayerVolume !== false;
  const resolvedPreset = settings.preset === 'custom' ? 'custom' : resolveMode(settings.preset);
  if (els.globalMode) {
    els.globalMode.value = resolvedPreset;
  }
  renderGlobalModeCards(resolvedPreset);
  if (els.globalMaxLift) {
    const parsedMax = parseMaxLiftValue(settings.maxLiftDb);
    els.globalMaxLift.value = parsedMax == null ? 'auto' : String(parsedMax);
  }
  setRange(els.globalCut, els.globalCutValue, settings.cutStrength);
  setRange(els.globalLift, els.globalLiftValue, settings.liftStrength);
  setTargetRange(els.globalTarget, els.globalTargetValue, settings.targetLoudnessDb);
  /* WVB_DEV_DIAGNOSTICS_START */
  els.localDiagnostics.checked = lastOptionsState.localDiagnosticsEnabled === true;
  renderLocalDiagnosticsState(lastOptionsState.localDiagnosticsEnabled, lastOptionsState.localDiagnosticsAvailable);
  /* WVB_DEV_DIAGNOSTICS_END */
  renderSiteList(sites, settings);
  renderPausedSites(autoMode.disabledSites);
  if (!options.preserveEditor && !els.siteKey.value) fillSiteForm('', settings, null);
  setSaveStatus(t('settingsSummary', [String(lastOptionsState.version || '--'), String(Object.keys(sites).length)], `v${lastOptionsState.version || '--'}, ${Object.keys(sites).length} sites`), 'idle');
}

async function loadOptionsState() {
  renderOptionsState(await extensionMessage({ type: 'WVB_GET_OPTIONS_STATE' }));
}

function readGlobalSettings() {
  const selectedMode = els.globalMode?.value || 'custom';
  return {
    enabled: els.globalEnabled.checked,
    respectPlayerVolume: els.globalRespect.checked,
    preset: selectedMode === 'custom' ? 'custom' : resolveMode(selectedMode),
    cutStrength: clampPercent(els.globalCut.value),
    liftStrength: clampPercent(els.globalLift.value),
    targetLoudnessDb: clampTargetLoudness(els.globalTarget.value),
    maxLiftDb: parseMaxLiftValue(els.globalMaxLift?.value)
  };
}

function scheduleGlobalSave({ flush = false } = {}) {
  clearTimeout(globalSaveTimer);
  const revision = ++globalSaveRevision;
  const save = async () => {
    setSaveStatus(t('saving', undefined, 'Saving'), 'saving');
    const settings = readGlobalSettings();
    const response = await extensionMessage({ type: 'WVB_SAVE_SETTINGS', settings });
    if (revision !== globalSaveRevision) return;
    lastOptionsState = { ...(lastOptionsState || {}), settings: response || settings };
    renderOptionsState(lastOptionsState, { preserveEditor: true });
    setSaveStatus(t('saved', undefined, 'Saved'), 'saved');
  };
  globalSaveTimer = flush ? null : setTimeout(() => save().catch(reportSettingsError), 180);
  if (flush) save().catch(reportSettingsError);
}

function selectGlobalMode(modeKey) {
  const profile = LISTENING_MODES[modeKey];
  if (els.globalMode) {
    els.globalMode.value = profile ? profile.id : 'custom';
  }
  if (profile) {
    setRange(els.globalCut, els.globalCutValue, profile.cutStrength);
    setRange(els.globalLift, els.globalLiftValue, profile.liftStrength);
    setTargetRange(els.globalTarget, els.globalTargetValue, profile.targetLoudnessDb);
  }
  renderGlobalModeCards(els.globalMode?.value || 'balanced');
  scheduleGlobalSave({ flush: true });
}

async function toggleGlobalAutoMode() {
  setSaveStatus(t('saving', undefined, 'Saving'), 'saving');
  const response = await extensionMessage({ type: 'WVB_SET_AUTO_MODE', globalEnabled: els.globalAutoMode.checked });
  if (response?.ok === false) throw new Error(response.error || t('statusError', undefined, 'Error'));
  renderOptionsState(response.state || await extensionMessage({ type: 'WVB_GET_OPTIONS_STATE' }), { preserveEditor: true });
  setSaveStatus(t('saved', undefined, 'Saved'), 'saved');
}

async function resumePausedSite(siteKey) {
  setSaveStatus(t('saving', undefined, 'Saving'), 'saving');
  const response = await extensionMessage({ type: 'WVB_SET_AUTO_MODE', siteKey, siteEnabled: true });
  if (response?.ok === false) throw new Error(response.error || t('statusError', undefined, 'Error'));
  renderOptionsState(response.state || await extensionMessage({ type: 'WVB_GET_OPTIONS_STATE' }), { preserveEditor: true });
  setSaveStatus(t('saved', undefined, 'Saved'), 'saved');
}

async function saveSiteSettings(event) {
  event.preventDefault();
  setSaveStatus(t('saving', undefined, 'Saving'), 'saving');
  const sitePreset = els.siteMode?.value && els.siteMode.value !== 'custom'
    ? resolveMode(els.siteMode.value)
    : 'custom';
  const sitePayload = {
    preset: sitePreset,
    cutStrength: clampPercent(els.siteCut.value),
    liftStrength: clampPercent(els.siteLift.value),
    targetLoudnessDb: clampTargetLoudness(els.siteTarget.value)
  };
  if (els.siteRespect?.value === 'on') sitePayload.respectPlayerVolume = true;
  if (els.siteRespect?.value === 'off') sitePayload.respectPlayerVolume = false;
  const maxLift = parseMaxLiftValue(els.siteMaxLift?.value);
  if (maxLift != null) sitePayload.maxLiftDb = maxLift;
  const response = await extensionMessage({
    type: 'WVB_SAVE_SITE_SETTINGS',
    siteKey: els.siteKey.value,
    settings: sitePayload
  });
  if (response?.ok === false) throw new Error(response.error || t('statusError', undefined, 'Error'));
  renderOptionsState(response.state || await extensionMessage({ type: 'WVB_GET_OPTIONS_STATE' }), { preserveEditor: true });
  setSaveStatus(t('saved', undefined, 'Saved'), 'saved');
}

async function deleteSiteSettings() {
  const siteKey = els.siteKey.value.trim();
  if (!siteKey) {
    setSaveStatus(t('selectSiteFirst', undefined, 'Select a site first'), 'idle');
    return;
  }
  const response = await extensionMessage({ type: 'WVB_DELETE_SITE_SETTINGS', siteKey });
  if (response?.ok === false) throw new Error(response.error || t('statusError', undefined, 'Error'));
  fillSiteForm('', response.state?.settings || lastOptionsState?.settings || {}, null);
  renderOptionsState(response.state || await extensionMessage({ type: 'WVB_GET_OPTIONS_STATE' }));
  setSaveStatus(t('deleted', undefined, 'Deleted'), 'saved');
}

async function resetSettings() {
  if (!confirm(t('confirmReset', undefined, 'Reset all global settings and site defaults?'))) return;
  setSaveStatus(t('resetting', undefined, 'Resetting'), 'saving');
  const response = await extensionMessage({ type: 'WVB_RESET_SETTINGS' });
  if (response?.ok === false) throw new Error(response.error || t('statusError', undefined, 'Error'));
  fillSiteForm('', response.state?.settings || {}, null);
  renderOptionsState(response.state || await extensionMessage({ type: 'WVB_GET_OPTIONS_STATE' }));
  setSaveStatus(t('resetDone', undefined, 'Reset complete'), 'saved');
}

/* WVB_DEV_DIAGNOSTICS_START */
async function toggleLocalDiagnostics() {
  const response = await extensionMessage({ type: 'WVB_SET_LOCAL_DIAGNOSTICS', enabled: els.localDiagnostics.checked });
  if (response?.ok === false) throw new Error(response.error || t('statusError', undefined, 'Error'));
  renderOptionsState(response.state || await extensionMessage({ type: 'WVB_GET_OPTIONS_STATE' }), { preserveEditor: true });
}
/* WVB_DEV_DIAGNOSTICS_END */

function renderDiagnostics(snapshot) {
  lastSnapshot = snapshot;
  const tabs = snapshot.tabs || [];
  els.tabCount.textContent = String(tabs.length);
  els.sourceCount.textContent = String(tabs.reduce((sum, tab) => sum + (tab.captureConnected === true || Number(tab.activeProcessorCount) > 0 ? 1 : 0), 0));
  els.updatedAt.textContent = new Date(snapshot.now || Date.now()).toLocaleTimeString();
  els.health.textContent = tabs.some((tab) => tab.staleEngine) ? t('staleEngineFound', undefined, 'Outdated runtime found') : t('liveRefresh', undefined, 'Refreshing live');
  /* WVB_DEV_DIAGNOSTICS_START */
  renderLocalDiagnosticsState(snapshot.localDiagnosticsEnabled, snapshot.localDiagnosticsAvailable);
  /* WVB_DEV_DIAGNOSTICS_END */
  els.reportJson.textContent = JSON.stringify(supportReport(snapshot), null, 2);
  renderTabs(tabs);
  renderEvents(snapshot.events || []);
}

function supportReport(snapshot = {}) {
  const sanitizeError = (value) => String(value || '')
    .replace(/https?:\/\/\S+/gi, '[url removed]')
    .replace(/[a-z]:\\[^\s]+/gi, '[path removed]')
    .slice(0, 500);
  const tabs = snapshot.tabs || [];
  const eventCounts = {};
  const recentErrors = [];
  for (const event of snapshot.events || []) {
    const type = String(event.type || 'unknown');
    eventCounts[type] = (eventCounts[type] || 0) + 1;
    const error = sanitizeError(event.detail?.error || event.detail?.message || '');
    if (error && !recentErrors.includes(error)) recentErrors.push(error);
  }
  return {
    schemaVersion: 1,
    reportScope: 'manual-support-snapshot',
    product: 'LoudEase',
    version: String(snapshot.version || lastOptionsState?.version || '--'),
    generatedAt: new Date(snapshot.now || Date.now()).toISOString(),
    settings: {
      enabled: lastOptionsState?.settings?.enabled !== false,
      respectPlayerVolume: lastOptionsState?.settings?.respectPlayerVolume !== false,
      preset: String(lastOptionsState?.settings?.preset || 'balanced'),
      cutStrength: clampPercent(lastOptionsState?.settings?.cutStrength),
      liftStrength: clampPercent(lastOptionsState?.settings?.liftStrength),
      maxLiftDb: parseMaxLiftValue(lastOptionsState?.settings?.maxLiftDb)
    },
    summary: {
      sessions: tabs.length,
      connectedSources: tabs.reduce((sum, tab) => sum + (tab.captureConnected === true || Number(tab.activeProcessorCount) > 0 ? 1 : 0), 0),
      mediaElements: tabs.reduce((sum, tab) => sum + (Number(tab.mediaCount) || 0), 0),
      processedElements: tabs.reduce((sum, tab) => sum + (Number(tab.processedCount) || 0), 0)
    },
    sessions: tabs.map((tab) => ({
      mediaCount: Number(tab.mediaCount) || 0,
      processedCount: Number(tab.processedCount) || 0,
      captureActive: Boolean(tab.captureActive || tab.capture?.active),
      captureConnected: tab.captureConnected === true,
      dspLive: tab.captureDspLive === true,
      startupGateOpen: tab.startupGateOpen === true,
      captureState: String(tab.captureState || tab.capture?.state || ''),
      captureContextState: String(tab.captureContextState || ''),
      captureAudioTrackCount: Number(tab.captureAudioTrackCount) || 0,
      audibleCount: Number(tab.audibleCount) || 0,
      signalTickCount: Number(tab.signalTickCount) || 0,
      lastSignalAgeMs: tab.lastSignalAgeMs == null ? null : Number(tab.lastSignalAgeMs) || 0,
      averageInputDb: tab.averageInputDb == null ? null : Number(tab.averageInputDb),
      averageOutputDb: tab.averageOutputDb == null ? null : Number(tab.averageOutputDb),
      currentGainDb: Number(tab.currentGainDb) || 0,
      averageReductionDb: Number(tab.averageReductionDb) || 0,
      averageLiftDb: Number(tab.averageLiftDb) || 0,
      limiterMode: String(tab.limiterMode || ''),
      limiterActive: Boolean(tab.limiterActive),
      limiterReductionDb: Number(tab.limiterReductionDb) || 0,
      limiterTickCount: Number(tab.limiterTickCount) || 0,
      staleEngine: Boolean(tab.staleEngine),
      errors: (tab.failedErrors || []).map(sanitizeError)
    })),
    eventCounts,
    recentErrors: recentErrors.slice(0, 12)
  };
}

async function loadDiagnostics() {
  const revision = diagnosticsRequestRevision += 1;
  const snapshot = await extensionMessage({ type: 'WVB_GET_DIAGNOSTICS' });
  if (revision !== diagnosticsRequestRevision) {
    return;
  }
  renderDiagnostics(snapshot);
}

async function copyDiagnostics() {
  if (!lastSnapshot) await loadDiagnostics();
  await navigator.clipboard.writeText(JSON.stringify(supportReport(lastSnapshot), null, 2));
  els.health.textContent = t('diagnosticsCopied', undefined, 'Diagnostics copied');
}

async function openExternal(url) {
  if (globalThis.chrome?.tabs?.create) {
    await chrome.tabs.create({ url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

async function shareListeningFeedback() {
  await openExternal('https://github.com/WSL043/loudease/issues/new?template=feedback.yml');
  els.health.textContent = t('feedbackOpened', undefined, 'Listening feedback form opened.');
}

async function shareDiagnostics() {
  await copyDiagnostics();
  await openExternal('https://github.com/WSL043/loudease/issues/new?template=audio-quality.yml');
  els.health.textContent = t('reportCopiedOpenIssue', undefined, 'Report copied. Paste it into the GitHub form.');
}

async function downloadDiagnostics() {
  if (!lastSnapshot) await loadDiagnostics();
  const url = URL.createObjectURL(new Blob([JSON.stringify(supportReport(lastSnapshot), null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `loudease-support-report-${Date.now()}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  els.health.textContent = t('diagnosticsDownloaded', undefined, 'Diagnostics downloaded');
}

function reportSettingsError(error) { setSaveStatus(String(error?.message || error), 'error'); }
function reportDiagnosticsError(error) { els.health.textContent = String(error?.message || error); }

function bind() {
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
  els.refreshNow.addEventListener('click', () => Promise.all([loadOptionsState(), activeView === 'diagnostics' ? loadDiagnostics() : null]).catch(reportSettingsError));
  els.languageSelect.addEventListener('change', async () => {
    await applyUiPreferences(await uiPreferences.save({ locale: els.languageSelect.value }));
    setSaveStatus(t('saved', undefined, 'Saved'), 'saved');
  });
  els.themeSelect.addEventListener('change', async () => {
    currentUiPreferences = await uiPreferences.save({ theme: els.themeSelect.value });
    uiPreferences.applyTheme(currentUiPreferences.theme);
    setSaveStatus(t('saved', undefined, 'Saved'), 'saved');
  });
  els.globalEnabled.addEventListener('change', () => scheduleGlobalSave({ flush: true }));
  els.globalAutoMode?.addEventListener('change', () => toggleGlobalAutoMode().catch(reportSettingsError));
  els.globalRespect.addEventListener('change', () => scheduleGlobalSave({ flush: true }));
  els.globalMaxLift?.addEventListener('change', () => scheduleGlobalSave({ flush: true }));
  els.globalModeGrid?.addEventListener('click', (event) => {
    const card = event.target.closest('[data-mode]');
    if (!card) return;
    selectGlobalMode(card.dataset.mode);
  });
  els.globalMode?.addEventListener('change', () => {
    selectGlobalMode(els.globalMode.value);
  });
  els.siteMode?.addEventListener('change', () => {
    const profile = LISTENING_MODES[els.siteMode.value];
    if (profile) {
      setRange(els.siteCut, els.siteCutValue, profile.cutStrength);
      setRange(els.siteLift, els.siteLiftValue, profile.liftStrength);
      setTargetRange(els.siteTarget, els.siteTargetValue, profile.targetLoudnessDb);
    }
  });
  const markGlobalCustom = (opts) => {
    if (els.globalMode) els.globalMode.value = 'custom';
    renderGlobalModeCards('custom');
    scheduleGlobalSave(opts);
  };
  const markSiteCustom = () => {
    if (els.siteMode) els.siteMode.value = 'custom';
  };
  bindRange(els.globalCut, els.globalCutValue, markGlobalCustom);
  bindRange(els.globalLift, els.globalLiftValue, markGlobalCustom);
  bindTargetRange(els.globalTarget, els.globalTargetValue, markGlobalCustom);
  bindRange(els.siteCut, els.siteCutValue, markSiteCustom);
  bindRange(els.siteLift, els.siteLiftValue, markSiteCustom);
  bindTargetRange(els.siteTarget, els.siteTargetValue, markSiteCustom);
  els.siteForm.addEventListener('submit', (event) => saveSiteSettings(event).catch(reportSettingsError));
  els.deleteSite.addEventListener('click', () => deleteSiteSettings().catch(reportSettingsError));
  els.resetSettings.addEventListener('click', () => resetSettings().catch(reportSettingsError));
  /* WVB_DEV_DIAGNOSTICS_START */
  els.localDiagnostics.addEventListener('change', () => toggleLocalDiagnostics().catch(reportSettingsError));
  /* WVB_DEV_DIAGNOSTICS_END */
  els.siteList.addEventListener('click', (event) => {
    const row = event.target.closest('[data-site]');
    if (!row) return;
    const siteKey = row.dataset.site || '';
    fillSiteForm(siteKey, { ...(lastOptionsState?.settings || {}), ...(lastOptionsState?.siteSettings?.[siteKey] || {}) });
    setSaveStatus(t('editingSite', siteKey, `Editing ${siteKey}`), 'idle');
  });
  els.pausedSitesList?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-resume-site]');
    if (!button) return;
    resumePausedSite(button.dataset.resumeSite || '').catch(reportSettingsError);
  });
  els.copyJson.addEventListener('click', () => copyDiagnostics().catch(reportDiagnosticsError));
  els.shareFeedback.addEventListener('click', () => shareListeningFeedback().catch(reportDiagnosticsError));
  els.shareReport.addEventListener('click', () => shareDiagnostics().catch(reportDiagnosticsError));
  els.downloadJson.addEventListener('click', () => downloadDiagnostics().catch(reportDiagnosticsError));
  els.reloadExtension.addEventListener('click', () => {
    if (globalThis.chrome?.runtime?.reload) setTimeout(() => chrome.runtime.reload(), 80);
  });
}

async function start() {
  currentUiPreferences = await uiPreferences.read();
  await applyUiPreferences(currentUiPreferences);
  bind();
  fillSiteForm('', { cutStrength: 100, liftStrength: 100 }, null);
  await Promise.all([loadOptionsState(), loadDiagnostics()]);
  switchView('general');
  setInterval(() => {
    if (activeView === 'diagnostics') loadDiagnostics().catch(reportDiagnosticsError);
  }, 1000);
}

start().catch((error) => {
  setSaveStatus(String(error?.message || error), 'error');
});
