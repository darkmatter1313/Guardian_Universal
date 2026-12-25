(() => {
  'use strict';

  const u = {
    profiles: [],
    profile: null,
    selectedPickerId: localStorage.getItem('guardianUniversalConsoleId') || 'ah-sq6',
    connected: false,
    mode: 'sim',
    ip: '',
    mixMode: 'monitor',
    fxTypes: [],
    state: null,
    selectedCh: 1,
    locked: new Set(),
    aiTimer: null,
    proposals: [],
    maxStepDb: 1.5,
    lastSyncAt: null,
    labelSource: '',
    importedCount: 0,
    kb: null,
    kbTopic: '',
    lastBundleFiles: null,
    lastBundleResult: null,
    previewTab: 'channels',
    activeSceneIndex: 0,
    setlist: { title: "Today's Service / Show", activeSongId: '', songs: [] },
    currentScene: { index: 1, name: 'Scene 01', source: 'init', dirty: false, matchedSong: null, activity: [] },
    recallFilters: { defs: [], categories: {}, lockedChannels: [] },
    fxBpm: 72,
    fxRoom: 'medium_sanctuary',
    tapTimes: [],
    scenePollTimer: null,
  };

  const ROLE_OPTIONS = [
    ['vocal', 'Vocal'], ['speech', 'Speech / Mic'], ['kick', 'Kick'], ['snare', 'Snare'],
    ['tom', 'Toms'], ['overhead', 'Overheads / Hat'], ['bass', 'Bass'], ['acoustic', 'Acoustic Gtr'],
    ['electric', 'Electric Gtr'], ['keys', 'Keys / Pad'], ['track', 'Track / Aux'],
  ];

  const $ = (id) => document.getElementById(id);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const faderDbText = (v) => v <= 0.005 ? '-inf' : `${Math.round((v - 0.75) * 40)} dB`;
  const hpfHzText = (v) => `${Math.round(20 * Math.pow(20, v))} Hz`;
  const eqGainDbText = (v) => { const d = (v - 0.5) * 30; return `${d >= 0 ? '+' : ''}${d.toFixed(1)} dB`; };
  const eqFreqHzText = (v) => { const hz = 20 * Math.pow(1000, v); return hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${Math.round(hz)} Hz`; };
  const escapeHtml = (t) => { const e = document.createElement('span'); e.textContent = String(t ?? ''); return e.innerHTML; };

  function inferChannelRole(name) {
    const n = String(name || '').trim().toUpperCase();
    if (!n) return 'track';
    if (/\b(HI[-\s]?HAT|HIHAT|HAT)\b/.test(n)) return 'overhead';
    if (/\b(HH\s*\d+|HANDHELD|LAV\b|LAVALIER|PASTOR|PREACH|PULPIT|PODIUM|SPEECH|MC\b|MIC\b)\b/.test(n)) return 'speech';
    if (/\b(OH\b|OVERHEAD|CYMBAL|RIDE|CRASH|ROOM\b)/.test(n)) return 'overhead';
    if (/\b(KICK|BD\b|BASS\s*DRUM)\b/.test(n)) return 'kick';
    if (/\b(SNARE|SNR\b)\b/.test(n)) return 'snare';
    if (/\b(TOM\b|RACK\s*TOM|FLOOR\s*TOM|RACK\b|FLOOR\b|RT\s*\d*|FT\s*\d*)\b/.test(n)) return 'tom';
    if (/\b(BASS)\b/.test(n)) return 'bass';
    if (/\b(AG\b|A\s*GTR|ACOUSTIC)\b/.test(n)) return 'acoustic';
    if (/\b(EG\b|E\s*GTR|ELEC|ELECTRIC|GTR|GUITAR)\b/.test(n)) return 'electric';
    if (/\b(KEY|KEYS|PIANO|PNO|SYNTH|PAD|ORGAN|B3)\b/.test(n)) return 'keys';
    if (/\b(VOX|VOCAL|BGV|CHOIR|LEAD|SINGER|TENOR|ALTO|SOPRANO)\b/.test(n)) return 'vocal';
    if (/\b(TRACK|TRACKS|CLICK|GUIDE|CUES?|LOOP|PLAYBACK|STEM)\b/.test(n)) return 'track';
    return 'track';
  }

  async function parseJsonSafe(res, path) {
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; }
    catch (_) { throw new Error(`Backend returned non-JSON for ${path} (HTTP ${res.status}).`); }
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    return data;
  }
  async function apiGet(path) { return parseJsonSafe(await fetch(path, { cache: 'no-store' }), path); }
  async function apiPost(path, body = {}) {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return parseJsonSafe(res, path);
  }

  function setViewTab(view) {
    document.body.dataset.view = view;
    ['dashboard', 'console', 'setlist', 'guide', 'diagnostics'].forEach((v) => {
      const btn = $(`${v}View`);
      if (btn) { btn.classList.toggle('active', v === view); btn.setAttribute('aria-pressed', String(v === view)); }
    });
    localStorage.setItem('guardianUniversalView', view);
  }

  function applyProfileToUi(profile) {
    if (!profile) return;
    u.profile = profile;
    localStorage.setItem('guardianUniversalConsoleId', profile.id);
    const protoText = profile.protocol === 'osc-udp' ? `OSC UDP ${profile.port}` : `MIDI-TCP ${profile.port}`;
    document.title = `Guardian Universal — ${profile.brand} ${profile.name}`;
    if ($('uBrandSub')) $('uBrandSub').textContent = `${profile.brand} ${profile.name} · ${protoText}`;
    if ($('uConsoleBadge')) $('uConsoleBadge').textContent = `${profile.brand} ${profile.name}`;
    if ($('uProtoBadge')) $('uProtoBadge').textContent = protoText;
    if ($('uPanelTitle')) $('uPanelTitle').textContent = `${profile.brand} ${profile.name} Controls & AI Engineer`;
    if ($('uPanelEyebrow')) $('uPanelEyebrow').textContent = `${profile.brand.toUpperCase()} • ${protoText}`;
    if ($('uIpInput')) { $('uIpInput').placeholder = profile.defaultIp; $('uIpInput').value = profile.defaultIp; }
    if ($('uDiscoverBtn')) $('uDiscoverBtn').style.display = profile.protocol === 'osc-udp' ? '' : 'none';
    if ($('uScopeNote')) $('uScopeNote').innerHTML = `<strong>${escapeHtml(profile.brand)} ${escapeHtml(profile.name)} scope:</strong> ${escapeHtml(profile.scopeNote)}`;
    if ($('uFxHeading')) $('uFxHeading').textContent = `${profile.fxLabel} Rack (Slots 1–${profile.fxSlots})`;
    if ($('diagConsole')) $('diagConsole').textContent = `${profile.brand} ${profile.name}`;
    if ($('diagPort')) $('diagPort').textContent = protoText;

    const exts = Array.isArray(profile.acceptedExtensions) && profile.acceptedExtensions.length
      ? profile.acceptedExtensions
      : (profile.sceneAccept ? profile.sceneAccept.split(',').map((s) => s.trim()).filter(Boolean) : ['.scn', '.snap', '.json', '.rpp']);
    if ($('uBundleFilesInput')) $('uBundleFilesInput').accept = exts.join(',');
    if ($('uAcceptedFormats')) {
      $('uAcceptedFormats').innerHTML = `<span class="u-format-label">Accepted:</span>${exts.map((x) => `<span class="u-format-badge">${escapeHtml(x)}</span>`).join('')}`;
    }
    if ($('uImportHint')) {
      $('uImportHint').textContent = profile.importHint || 'Select your console files or show folder to load channel names, DSP, FX, libraries, scenes, and safeguards.';
    }

    if (profile.brandLogo) {
      ['hdrBrandLogo', 'diagBrandLogo', 'panelBrandLogo'].forEach((id) => {
        const el = $(id);
        if (el) { el.src = profile.brandLogo; el.alt = profile.brand; }
      });
    }
    if (profile.seriesLogo) {
      ['hdrSeriesLogo', 'diagSeriesLogo', 'panelSeriesLogo'].forEach((id) => {
        const el = $(id);
        if (el) { el.src = profile.seriesLogo; el.alt = `${profile.family} Series`; }
      });
    }
    if ($('cgConsoleSelect')) $('cgConsoleSelect').value = profile.id;
    renderConnectionGuide(profile);
    updateStatusPills();
  }

  function renderPicker() {
    const ah = $('pickerAhGrid');
    const bh = $('pickerBhGrid');
    if (!ah || !bh) return;
    const makeCard = (p) => `<button type="button" class="picker-card ${u.selectedPickerId === p.id ? 'active' : ''}" data-pid="${p.id}">
      <div class="picker-card-top"><strong>${escapeHtml(p.name)}</strong>${p.seriesLogo ? `<img src="${escapeHtml(p.seriesLogo)}" alt="${escapeHtml(p.family)}" class="picker-series-img">` : ''}</div>
      <small>${p.channels} ch · ${p.fxSlots} ${escapeHtml(p.fxLabel)} · ${p.protocol === 'osc-udp' ? `UDP ${p.port}` : `TCP ${p.port}`}</small>
    </button>`;
    ah.innerHTML = u.profiles.filter((p) => p.brand === 'Allen & Heath').map(makeCard).join('');
    bh.innerHTML = u.profiles.filter((p) => p.brand === 'Behringer').map(makeCard).join('');
    document.querySelectorAll('.picker-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        u.selectedPickerId = btn.dataset.pid;
        renderPicker();
      });
    });
  }

  function openPicker() { $('consolePickerOverlay')?.classList.remove('hidden'); renderPicker(); }
  function closePicker() { $('consolePickerOverlay')?.classList.add('hidden'); }

  function resetBundleUi() {
    u.lastBundleFiles = null;
    u.lastBundleResult = null;
    u.previewTab = 'channels';
    u.activeSceneIndex = 0;
    if ($('uSceneSwitchRow')) $('uSceneSwitchRow').classList.add('u-hidden');
    if ($('uPreviewTabs')) { $('uPreviewTabs').classList.add('u-hidden'); $('uPreviewTabs').innerHTML = ''; }
    if ($('uBinaryNotice')) { $('uBinaryNotice').classList.add('u-hidden'); $('uBinaryNotice').textContent = ''; }
    if ($('showImportResults')) {
      $('showImportResults').innerHTML = `
        <div><span class="label">SOURCE</span><strong>—</strong></div>
        <div><span class="label">CHANNELS</span><strong>—</strong></div>
        <div><span class="label">DSP / FX LOADED</span><strong>Awaiting file</strong></div>
        <div><span class="label">SCENES &amp; LIBRARIES</span><strong>—</strong></div>
        <div><span class="label">SAFEGUARDS</span><strong>—</strong></div>`;
    }
    if ($('channelProfileList')) $('channelProfileList').textContent = 'No console files, show folder, or session loaded.';
    if ($('showImportState')) { $('showImportState').textContent = 'No file loaded'; $('showImportState').classList.remove('ready'); }
  }

  async function selectConsole(profileId, startSim = false) {
    const res = await apiPost('/api/console/select', { profileId });
    u.state = res.state;
    u.fxTypes = res.fxTypes || [];
    u.selectedCh = 1;
    u.connected = false;
    u.labelSource = '';
    u.importedCount = 0;
    u.locked = new Set();
    resetBundleUi();
    applyProfileToUi(res.profile);
    if (startSim) {
      const c = await apiPost('/api/console/connect', { mode: 'sim' });
      u.connected = c.connected; u.mode = c.mode; u.ip = c.ip; u.state = c.state; u.lastSyncAt = c.lastSyncAt;
    }
    updateStatusPills(); await loadV15State(); renderChannelsGrid(); renderChannelEditor(); renderFxRack(); renderLrControls();
    closePicker();
  }

  function updateStatusPills() {
    const pill = $('uConnStatus');
    const diag = $('diagControlStatus');
    if (pill) {
      if (!u.connected) { pill.textContent = 'Offline'; pill.className = 'u-pill'; }
      else if (u.mode === 'sim') { pill.textContent = 'Simulator active'; pill.className = 'u-pill sim'; }
      else { pill.textContent = `Live: ${u.ip}`; pill.className = 'u-pill ok'; }
    }
    if (diag) { diag.textContent = pill?.textContent || 'Offline'; diag.classList.toggle('connected', u.connected); }
    if ($('diagTransport')) $('diagTransport').textContent = u.connected ? (u.mode === 'sim' ? 'Simulator' : u.profile?.protocol || 'Live') : 'Standby';
    if ($('diagSync')) $('diagSync').textContent = u.lastSyncAt ? new Date(u.lastSyncAt * 1000).toLocaleTimeString() : 'Never';
  }

  function sliderHtml(id, label, value, display, path) {
    return `<label class="u-slider-row"><span><strong>${label}</strong><em id="${id}-val">${display}</em></span><input id="${id}" type="range" min="0" max="1" step="0.01" value="${value}" data-u="${path}"></label>`;
  }

  function renderChannelsGrid() {
    const grid = $('uChannelGrid');
    if (!grid || !u.state?.channels || !u.profile) return;
    const total = u.profile.channels;
    const srcBadge = $('uStripSourceBadge');
    if (srcBadge) {
      srcBadge.textContent = u.labelSource ? `Source: ${u.labelSource} (${u.importedCount} ch)` : `Default (${total} ch)`;
      srcBadge.className = `u-pill ${u.labelSource ? 'ok' : ''}`;
    }
    const items = [];
    for (let i = 1; i <= total; i += 1) {
      const ch = u.state.channels[String(i)];
      if (!ch) continue;
      const isSel = i === u.selectedCh;
      const isLock = u.locked.has(i);
      items.push(`<button type="button" class="u-ch-btn ${isSel ? 'selected' : ''} ${isLock ? 'locked' : ''}" data-ch="${i}">
        <div class="ch-top"><span>${i}. ${escapeHtml(ch.name)}</span><span>${isLock ? 'LOCK' : ''}</span></div>
        <div class="ch-sub"><span>${escapeHtml(ch.role)}</span><span>${faderDbText(ch.fader)}${ch.mute ? ' · MUTE' : ''}</span></div>
      </button>`);
    }
    grid.innerHTML = items.join('');
    grid.querySelectorAll('.u-ch-btn').forEach((b) => b.addEventListener('click', () => { u.selectedCh = Number(b.dataset.ch); renderChannelsGrid(); renderChannelEditor(); }));
  }

  function renderChannelEditor() {
    const box = $('uChannelEditor');
    if (!box || !u.state?.channels || !u.profile) return;
    const i = u.selectedCh;
    const ch = u.state.channels[String(i)];
    if (!ch) return;
    const p = `/ch/${String(i).padStart(2, '0')}`;
    const eqLbl = u.profile.eqLabel || 'EQ';
    const fxCount = Math.min(8, u.profile.fxSlots || 4);

    box.innerHTML = `
      <h3>
        <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">CH ${i}: ${escapeHtml(ch.name)}
          <select id="uChRoleSelect" aria-label="Channel role" style="min-height:24px;padding:0 6px;font-size:11px;border-radius:5px;border:1px solid rgba(125,181,220,.3);background:#0f1928;color:#f0f6fc;">
            ${ROLE_OPTIONS.map(([v, l]) => `<option value="${v}" ${ch.role === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </span>
        <span style="display:flex;gap:8px;align-items:center;">
          <label style="font-size:11px;cursor:pointer;"><input id="uChLock" type="checkbox" ${u.locked.has(i) ? 'checked' : ''}> Lock (AI ignores)</label>
          <button type="button" class="button" id="uChMute" style="min-height:28px;padding:0 8px;font-size:11px;">${ch.mute ? 'Unmute' : 'Mute'}</button>
        </span>
      </h3>
      <div class="u-dsp-grid">
        <div class="u-card">
          <h3><span>Fader / Pan / HPF / Gate</span></h3>
          ${sliderHtml('uFader', 'Fader', ch.fader, faderDbText(ch.fader), `${p}/fader`)}
          ${sliderHtml('uPan', 'Pan', ch.pan, ch.pan === 0.5 ? 'C' : ch.pan < 0.5 ? `L${Math.round((0.5 - ch.pan) * 200)}` : `R${Math.round((ch.pan - 0.5) * 200)}`, `${p}/pan`)}
          <label style="font-size:11px;display:block;margin:6px 0;"><input type="checkbox" data-u-bool="${p}/hpfon" ${ch.hpfon ? 'checked' : ''}> HPF Active</label>
          ${sliderHtml('uHpf', 'HPF Freq', ch.hpf, hpfHzText(ch.hpf), `${p}/hpf`)}
          <label style="font-size:11px;display:block;margin:6px 0;"><input type="checkbox" data-u-bool="${p}/gate/on" ${ch.gate.on ? 'checked' : ''}> Gate Active</label>
          ${sliderHtml('uGateThr', 'Gate Thr', ch.gate.thr, `${Math.round((ch.gate.thr - 1) * 80)} dB`, `${p}/gate/thr`)}
        </div>
        <div class="u-card">
          <h3><span>4-Band ${escapeHtml(eqLbl)}</span><label style="font-size:11px;"><input type="checkbox" data-u-bool="${p}/eq/on" ${ch.eq.on ? 'checked' : ''}> On</label></h3>
          ${['1', '2', '3', '4'].map((b) => `<div style="margin-bottom:5px;border-bottom:1px solid rgba(125,181,220,.1);">
            ${sliderHtml(`uEqF${b}`, `B${b} Freq`, ch.eq[b].f, eqFreqHzText(ch.eq[b].f), `${p}/eq/${b}/f`)}
            ${sliderHtml(`uEqG${b}`, `B${b} Gain`, ch.eq[b].g, eqGainDbText(ch.eq[b].g), `${p}/eq/${b}/g`)}
          </div>`).join('')}
        </div>
        <div class="u-card">
          <h3><span>Compressor &amp; ${escapeHtml(u.profile.fxLabel)} Sends</span><label style="font-size:11px;"><input type="checkbox" data-u-bool="${p}/comp/on" ${ch.comp.on ? 'checked' : ''}> Comp</label></h3>
          ${sliderHtml('uCompThr', 'Comp Thr', ch.comp.thr, `${Math.round((ch.comp.thr - 1) * 60)} dB`, `${p}/comp/thr`)}
          ${sliderHtml('uCompRatio', 'Ratio', ch.comp.ratio, `${(1 + ch.comp.ratio * 9).toFixed(1)}:1`, `${p}/comp/ratio`)}
          ${sliderHtml('uCompGain', 'Makeup', ch.comp.mgain, `+${(ch.comp.mgain * 24).toFixed(1)} dB`, `${p}/comp/mgain`)}
          <div style="margin-top:8px;border-top:1px solid rgba(125,181,220,.12);padding-top:6px;">
            ${Array.from({ length: fxCount }, (_, k) => String(k + 1)).map((s) => sliderHtml(`uFxS${s}`, `FX ${s} Send`, ch.fx[s] ?? 0, `${Math.round((ch.fx[s] ?? 0) * 100)}%`, `${p}/fx/${s}`)).join('')}
          </div>
        </div>
      </div>`;

    box.querySelector('#uChRoleSelect')?.addEventListener('change', async (e) => { await sendParam(`${p}/role`, e.target.value, `Set CH ${i} role to ${e.target.value}`); renderChannelsGrid(); });
    box.querySelector('#uChLock')?.addEventListener('change', async (e) => {
      if (e.target.checked) u.locked.add(i); else u.locked.delete(i);
      await apiPost('/api/ai/config', { lockedChannels: [...u.locked] }).catch(() => {});
      renderChannelsGrid();
    });
    box.querySelector('#uChMute')?.addEventListener('click', async () => { await sendParam(`${p}/mute`, ch.mute ? 0 : 1, `Manual ${ch.mute ? 'unmute' : 'mute'} CH ${i}`); renderChannelsGrid(); renderChannelEditor(); });
    box.querySelectorAll('input[data-u]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const el = box.querySelector(`#${inp.id}-val`);
        const v = Number(inp.value);
        if (!el) return;
        if (inp.id === 'uFader') el.textContent = faderDbText(v);
        else if (inp.id === 'uHpf') el.textContent = hpfHzText(v);
        else if (inp.id.startsWith('uEqF')) el.textContent = eqFreqHzText(v);
        else if (inp.id.startsWith('uEqG')) el.textContent = eqGainDbText(v);
        else if (inp.id.startsWith('uFxS')) el.textContent = `${Math.round(v * 100)}%`;
      });
      inp.addEventListener('change', () => sendParam(inp.dataset.u, Number(inp.value), `Manual CH ${i} ${inp.id}`));
    });
    box.querySelectorAll('input[data-u-bool]').forEach((chk) => chk.addEventListener('change', () => sendParam(chk.dataset.uBool, chk.checked ? 1 : 0, `Manual toggle ${chk.dataset.uBool}`)));
  }

  function renderFxRack() {
    const rack = $('uFxRack');
    if (!rack || !u.state?.fx || !u.profile) return;
    const opts = u.fxTypes.map((f) => `<option value="${f.id}">${escapeHtml(f.name)} (${escapeHtml(f.category)})</option>`).join('');
    rack.innerHTML = Array.from({ length: u.profile.fxSlots }, (_, k) => String(k + 1)).map((slot) => {
      const fx = u.state.fx[slot];
      return `<div class="u-card"><h3><span>${escapeHtml(u.profile.fxLabel)} ${slot}</span></h3>
        <select data-fx-type="${slot}" style="width:100%;margin-bottom:8px;min-height:30px;font-size:11px;">${opts}</select>
        ${['01', '02', '03', '04'].map((p) => sliderHtml(`uFx${slot}P${p}`, `Param ${p}`, fx.par[p] ?? 0.5, `${Math.round((fx.par[p] ?? 0.5) * 100)}%`, `/fx/${slot}/par/${p}`)).join('')}
      </div>`;
    }).join('');
    rack.querySelectorAll('select[data-fx-type]').forEach((sel) => {
      sel.value = String(u.state.fx[sel.dataset.fxType].type);
      sel.addEventListener('change', () => sendParam(`/fx/${sel.dataset.fxType}/type`, Number(sel.value), `Changed FX ${sel.dataset.fxType}`));
    });
    rack.querySelectorAll('input[data-u]').forEach((inp) => inp.addEventListener('change', () => sendParam(inp.dataset.u, Number(inp.value), `Manual FX ${inp.dataset.u}`)));
  }

  function renderLrControls() {
    const box = $('uLrBox');
    if (!box || !u.state?.lr) return;
    const lr = u.state.lr;
    box.innerHTML = `
      ${sliderHtml('uLrFader', 'Main LR Fader', lr.fader, faderDbText(lr.fader), '/lr/fader')}
      <label style="font-size:11px;display:block;margin:4px 0;"><input type="checkbox" data-lr-bool="/lr/comp/on" ${lr.comp.on ? 'checked' : ''}> Main LR Comp/Limiter</label>
      ${sliderHtml('uLrThr', 'Limiter Thr', lr.comp.thr, `${Math.round((lr.comp.thr - 1) * 60)} dB`, '/lr/comp/thr')}
      <label style="font-size:11px;display:block;margin:4px 0;"><input type="checkbox" data-lr-bool="/lr/eq/on" ${lr.eq.on ? 'checked' : ''}> Main LR ${escapeHtml(u.profile?.eqLabel || 'EQ')}</label>`;
    box.querySelectorAll('input[data-u]').forEach((inp) => inp.addEventListener('change', () => sendParam(inp.dataset.u, Number(inp.value), `Manual Main LR`)));
    box.querySelectorAll('input[data-lr-bool]').forEach((chk) => chk.addEventListener('change', () => sendParam(chk.dataset.lrBool, chk.checked ? 1 : 0, `Manual Main LR toggle`)));
  }

  function renderAiLog(entries = []) {
    const el = $('uAiLog');
    if (!el) return;
    el.innerHTML = entries.length
      ? entries.slice(0, 30).map((e) => `<div class="u-log-entry ${e.blocked ? 'blocked' : ''}"><time>${escapeHtml(e.time)}</time><strong>${escapeHtml(e.reason)}</strong> <code>${escapeHtml(e.path)} = ${escapeHtml(e.value)}</code></div>`).join('')
      : '<div class="u-log-entry">No AI actions yet. Switch to AI Assist or AI Auto-Mix to start.</div>';
  }

  function renderProposals() {
    const box = $('uAssistList');
    if (!box) return;
    if (!u.proposals.length) { box.innerHTML = '<p style="font-size:11.5px;color:#8db1c7;margin:0;">No pending suggestions.</p>'; return; }
    box.innerHTML = u.proposals.map((prop, idx) => `<div class="u-assist-item"><span><strong>${escapeHtml(prop.reason)}</strong> <code style="color:#7eeef3;">${escapeHtml(prop.path)} → ${prop.value}</code></span><button type="button" class="button primary" data-apply="${idx}" style="min-height:26px;padding:0 10px;font-size:11px;">Apply</button></div>`).join('');
    box.querySelectorAll('button[data-apply]').forEach((btn) => btn.addEventListener('click', async () => {
      const p = u.proposals.splice(Number(btn.dataset.apply), 1)[0];
      if (p) await sendParam(p.path, p.value, `[Assist Applied] ${p.reason}`);
      renderProposals(); renderChannelsGrid(); renderChannelEditor();
    }));
  }

  async function sendParam(path, value, reason) {
    try {
      await apiPost('/api/console/set', { path, value, reason });
      const ai = await apiGet('/api/ai/status');
      renderAiLog(ai.actionLog || []);
      const st = await apiGet('/api/console/status');
      u.state = st.state;
      refreshCurrentScene();
    } catch (err) { console.error(err); }
  }

  function computeAiMoves() {
    if (!u.state?.channels || !u.connected || !u.profile) return [];
    const moves = [];
    const maxStep = clamp01(u.maxStepDb / 40);
    const peakTarget = u.kb?.gainStaging?.peakTargetDb ?? -5;
    for (let i = 1; i <= Math.min(32, u.profile.channels); i += 1) {
      if (u.locked.has(i)) continue;
      const ch = u.state.channels[String(i)];
      if (!ch || ch.mute) continue;
      const p = `/ch/${String(i).padStart(2, '0')}`;
      const r = u.kb?.roles?.[ch.role];
      const dbText = $(`db-${i - 1}`)?.textContent || '';
      const m = dbText.replace('−', '-').match(/-?\d+/);
      const liveDb = m ? Number(m[0]) : null;
      if (r?.hpfOn && !ch.hpfon) moves.push({ path: `${p}/hpfon`, value: 1, reason: `CH ${i} ${ch.name}: Engaged HPF (~${r.hpfHz} Hz) to clear rumble (MMCSB p.21, p.56)` });
      if (ch.role === 'speech' && (ch.fx['1'] ?? 0) > 0.05) moves.push({ path: `${p}/fx/1`, value: 0, reason: `CH ${i} ${ch.name}: Kept speech dry (MMCSB p.31)` });
      if (liveDb !== null && liveDb > peakTarget + 2 && ch.fader > 0.15) moves.push({ path: `${p}/fader`, value: Number(Math.max(0.1, ch.fader - maxStep).toFixed(3)), reason: `CH ${i} ${ch.name}: Ducked fader (-${u.maxStepDb} dB) for ${peakTarget} dBFS headroom (MMCSB p.51-52)` });
      if (liveDb !== null && liveDb > -18 && ['vocal', 'acoustic', 'electric', 'keys', 'bass'].includes(ch.role) && ch.eq['2'].g > 0.43) moves.push({ path: `${p}/eq/2/g`, value: Number(Math.max(0.36, ch.eq['2'].g - 0.025).toFixed(3)), reason: `CH ${i} ${ch.name}: Cut ~${r?.eqCutHz || 250} Hz low-mid mud (MMCSB p.7, p.57)` });
      if (moves.length >= 2) break;
    }
    return moves;
  }

  function startAiLoop() {
    if (u.aiTimer) clearInterval(u.aiTimer);
    if (u.mixMode === 'monitor') return;
    u.aiTimer = setInterval(async () => {
      if (u.mixMode === 'monitor' || !u.connected) return;
      const moves = computeAiMoves();
      if (!moves.length) return;
      if (u.mixMode === 'assist') { u.proposals = [...moves, ...u.proposals].slice(0, 6); renderProposals(); }
      else if (u.mixMode === 'auto') { for (const mv of moves) await sendParam(mv.path, mv.value, `[AI Auto] ${mv.reason}`); renderChannelsGrid(); renderChannelEditor(); }
    }, 2200);
  }

  async function setMixMode(mode) {
    u.mixMode = mode;
    $('mixMonitor')?.classList.toggle('active', mode === 'monitor');
    $('mixAssist')?.classList.toggle('active', mode === 'assist');
    $('mixAuto')?.classList.toggle('ai-auto-active', mode === 'auto');
    if (mode !== 'assist') u.proposals = [];
    renderProposals();
    await apiPost('/api/ai/config', { mixMode: mode }).catch(() => {});
    startAiLoop();
  }

  function renderKbChips() {
    const row = $('kbChipRow');
    if (!row || !u.kb?.guides) return;
    row.innerHTML = u.kb.guides.map((g) => `<button type="button" class="kb-chip ${u.kbTopic === g.id ? 'active' : ''}" data-topic="${escapeHtml(g.id)}">${escapeHtml(g.topic)}</button>`).join('');
    row.querySelectorAll('.kb-chip').forEach((btn) => btn.addEventListener('click', () => { u.kbTopic = u.kbTopic === btn.dataset.topic ? '' : btn.dataset.topic; renderKbChips(); renderKbResults(); }));
  }
  function renderKbResults() {
    const box = $('kbResults');
    if (!box || !u.kb) return;
    const q = ($('kbSearchInput')?.value || '').trim().toLowerCase();
    const roleKey = $('kbRoleSelect')?.value || '';
    const cards = [];
    if (roleKey && u.kb.roles?.[roleKey]) {
      const r = u.kb.roles[roleKey];
      cards.push(`<div class="kb-card role-card"><div class="kb-card-head"><strong>${escapeHtml(r.label)}</strong><span class="kb-cite">MMCSB ${escapeHtml(r.page)}</span></div>
        <p><strong>Tone:</strong> ${escapeHtml(r.characteristics)}</p><p><strong>HPF / EQ:</strong> ${r.hpfOn ? `HPF ~${r.hpfHz} Hz. ` : ''}${escapeHtml(r.eqCutNote)}</p><p><strong>Comp:</strong> ${escapeHtml(r.compStyle)}</p><p><strong>FX:</strong> ${escapeHtml(r.fxDefault)}</p></div>`);
    }
    const guides = (u.kb.guides || []).filter((g) => (!u.kbTopic || g.id === u.kbTopic) && (!q || q.split(/\s+/).every((w) => `${g.topic} ${g.symptom} ${g.x18Action} ${(g.tags || []).join(' ')}`.toLowerCase().includes(w))));
    for (const g of guides.slice(0, u.kbTopic || q ? 6 : 4)) {
      cards.push(`<div class="kb-card"><div class="kb-card-head"><strong>${escapeHtml(g.topic)}</strong><span class="kb-cite">${escapeHtml(g.citation)}</span></div><p><strong>Hear:</strong> ${escapeHtml(g.symptom)}</p><p><strong>Fix:</strong> ${escapeHtml(g.x18Action.replace(/X18/g, u.profile?.name || 'Console'))}</p></div>`);
    }
    box.innerHTML = cards.join('') || '<p style="font-size:11.5px;color:#8db1c7;">No exact match.</p>';
  }

  async function refreshSnapshots() {
    try {
      const d = await apiGet('/api/console/snapshots');
      const sel = $('uSnapshotSelect');
      if (!sel) return;
      sel.innerHTML = d.snapshots?.length ? d.snapshots.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.label)}</option>`).join('') : '<option value="">No snapshots saved</option>';
    } catch (_) {}
  }

  // === v1.4 Multi-File & Folder Console Bundle Importer ===
  async function readBundleFiles(fileList) {
    const out = [];
    const maxBytes = 250_000;
    for (const file of Array.from(fileList || [])) {
      const name = file.name || 'file';
      const relPath = file.webkitRelativePath || name;
      const dot = name.lastIndexOf('.');
      const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
      const isBinary = ext === '.dat' || ext === '.bin';
      if (isBinary) {
        const buf = await file.slice(0, Math.min(file.size, 65_536)).arrayBuffer();
        const bytes = new Uint8Array(buf);
        let text = '';
        for (let i = 0; i < bytes.length; i += 1) {
          const b = bytes[i];
          text += (b >= 32 && b <= 126) ? String.fromCharCode(b) : ' ';
        }
        out.push({ name, path: relPath, binary: true, content: text });
      } else {
        const slice = file.size > maxBytes ? file.slice(0, maxBytes) : file;
        const content = await slice.text();
        out.push({ name, path: relPath, binary: false, content });
      }
    }
    return out;
  }

  function renderBundlePreview() {
    const res = u.lastBundleResult;
    const tabsEl = $('uPreviewTabs');
    const listEl = $('channelProfileList');
    if (!res || !listEl) return;

    const totalCh = u.profile?.channels || 0;
    const chItems = [];
    if (u.state?.channels) {
      for (let i = 1; i <= totalCh; i += 1) {
        const ch = u.state.channels[String(i)];
        if (ch) chItems.push({ ch: i, name: ch.name, role: ch.role, locked: u.locked.has(i) });
      }
    }
    const scenes = res.scenes || [];
    const libs = res.libraries || [];
    const fx = res.fx || [];
    const safes = res.safeguards || [];

    const tabs = [];
    if (chItems.length) tabs.push(['channels', `Channels (${chItems.length})`]);
    if (scenes.length) tabs.push(['scenes', `Scenes (${scenes.length})`]);
    if (libs.length) tabs.push(['libraries', `Libraries (${libs.length})`]);
    if (fx.length) tabs.push(['fx', `FX (${fx.length})`]);
    if (safes.length) tabs.push(['safeguards', `Safeguards (${safes.length})`]);

    if (!tabs.some(([k]) => k === u.previewTab) && tabs.length) u.previewTab = tabs[0][0];

    if (tabsEl) {
      if (tabs.length > 1) {
        tabsEl.classList.remove('u-hidden');
        tabsEl.innerHTML = tabs.map(([k, label]) => `<button type="button" class="u-preview-tab ${u.previewTab === k ? 'active' : ''}" role="tab" aria-selected="${u.previewTab === k}" data-ptab="${k}">${escapeHtml(label)}</button>`).join('');
        tabsEl.querySelectorAll('button[data-ptab]').forEach((btn) => {
          btn.addEventListener('click', () => { u.previewTab = btn.dataset.ptab; renderBundlePreview(); });
        });
      } else {
        tabsEl.classList.add('u-hidden');
        tabsEl.innerHTML = '';
      }
    }

    let html = '';
    if (u.previewTab === 'channels') {
      html = `<div class="u-chip-grid">${chItems.map((c) => `<span class="u-chip ${c.locked ? 'safe' : ''}"><strong>${c.ch}:</strong> ${escapeHtml(c.name)} <small>${escapeHtml(c.role)}${c.locked ? ' · LOCK' : ''}</small></span>`).join('')}</div>`;
    } else if (u.previewTab === 'scenes') {
      html = `<div class="u-chip-grid">${scenes.map((s) => `<span class="u-chip"><strong>${escapeHtml(s.name)}</strong> <small>${s.binaryCataloged ? 'binary cataloged' : `${s.paramsApplied} params`}</small></span>`).join('')}</div>`;
    } else if (u.previewTab === 'libraries') {
      html = `<div class="u-chip-grid">${libs.map((l) => `<span class="u-chip"><strong>${escapeHtml(l.name)}</strong> <small>${escapeHtml(l.category || 'preset')}</small></span>`).join('')}</div>`;
    } else if (u.previewTab === 'fx') {
      html = `<div class="u-chip-grid">${fx.map((f) => `<span class="u-chip fx"><strong>FX ${escapeHtml(f.slot)}:</strong> ${escapeHtml(f.name)}</span>`).join('')}</div>`;
    } else if (u.previewTab === 'safeguards') {
      html = `<div class="u-chip-grid">${safes.map((num) => {
        const chName = u.state?.channels?.[String(num)]?.name || `CH ${num}`;
        return `<span class="u-chip safe"><strong>CH ${num}:</strong> ${escapeHtml(chName)} <small>${u.locked.has(num) ? 'AI Locked' : 'Safe'}</small></span>`;
      }).join('')}</div>`;
    }
    listEl.innerHTML = html || 'No items in this category.';
  }

  function renderBundleSummary(res) {
    const c = res.counts || {};
    const dspSummary = `${c.dsp || 0} DSP · ${c.gates || 0} Gate · ${c.comps || 0} Comp · ${c.fx || 0} FX`;
    const scenesLibs = `${(res.scenes || []).length} scene(s) · ${(res.libraries || []).length} lib(s)`;
    const safesText = (res.safeguards || []).length
      ? `${res.safeguards.length} ch (${(res.lockedChannels || []).length} locked)`
      : (c.safeguards ? `${c.safeguards} file(s)` : 'None');

    if ($('showImportState')) {
      $('showImportState').textContent = `Loaded ${res.labelSource || 'bundle'}`;
      $('showImportState').classList.add('ready');
    }
    if ($('showImportResults')) {
      $('showImportResults').innerHTML = `
        <div><span class="label">SOURCE</span><strong>${escapeHtml(res.labelSource || 'Bundle')}</strong></div>
        <div><span class="label">CHANNELS</span><strong>${u.profile?.channels || 0} ch</strong></div>
        <div><span class="label">DSP / FX LOADED</span><strong>${escapeHtml(dspSummary)}</strong></div>
        <div><span class="label">SCENES &amp; LIBRARIES</span><strong>${escapeHtml(scenesLibs)}</strong></div>
        <div><span class="label">SAFEGUARDS</span><strong>${escapeHtml(safesText)}</strong></div>`;
    }

    const swRow = $('uSceneSwitchRow');
    const swSel = $('uActiveSceneSelect');
    const decodedScenes = (res.scenes || []).filter((s) => !s.binaryCataloged);
    if (swRow && swSel) {
      if (decodedScenes.length > 1) {
        swRow.classList.remove('u-hidden');
        swSel.innerHTML = decodedScenes.map((s, idx) => `<option value="${idx}" ${idx === u.activeSceneIndex ? 'selected' : ''}>${escapeHtml(s.name)} (${s.paramsApplied} params)</option>`).join('');
      } else {
        swRow.classList.add('u-hidden');
        swSel.innerHTML = '';
      }
    }

    const binEl = $('uBinaryNotice');
    if (binEl) {
      if (res.binaryNotice) {
        binEl.textContent = res.binaryNotice;
        binEl.classList.remove('u-hidden');
      } else {
        binEl.textContent = '';
        binEl.classList.add('u-hidden');
      }
    }
    renderBundlePreview();
  }

  async function uploadBundle(files, activeSceneIndex = 0) {
    if (!files || !files.length) return;
    const applySafesAsLocks = $('uApplySafes') ? Boolean($('uApplySafes').checked) : true;
    const pushLive = $('uPushLive') ? Boolean($('uPushLive').checked) : false;
    try {
      const res = await apiPost('/api/console/import-bundle', {
        files,
        applySafesAsLocks,
        pushLive,
        activeSceneIndex,
      });
      u.lastBundleFiles = files;
      u.lastBundleResult = res;
      u.activeSceneIndex = activeSceneIndex;
      u.state = res.state;
      u.labelSource = res.labelSource || `${files.length}-file bundle`;
      u.importedCount = u.profile?.channels || 0;
      if (applySafesAsLocks && Array.isArray(res.lockedChannels)) {
        u.locked = new Set(res.lockedChannels.map(Number));
      }
      renderBundleSummary(res);
      renderChannelsGrid();
      renderChannelEditor();
      renderFxRack();
      renderLrControls();
    } catch (err) {
      if ($('showImportState')) $('showImportState').textContent = `Import error: ${err.message}`;
      console.error('Bundle import failed:', err);
    }
  }


  // === v1.5 Setlist & Scenes, Real-Time Scene Tracking, Hard Recall Filters & BPM FX Calc ===
  const ROOM_PROFILES = {
    small_dead: { label: 'Small / Dead Room', decayScale: 1.15, voxSendDb: -8, voxDelaySendDb: -12, drumSendDb: -10, drumReturnDb: -6, hpfHz: 320, lpfHz: 7500 },
    medium_sanctuary: { label: 'Medium Sanctuary', decayScale: 0.95, voxSendDb: -11, voxDelaySendDb: -14, drumSendDb: -13, drumReturnDb: -9, hpfHz: 380, lpfHz: 6800 },
    large_hall: { label: 'Large Hall / Arena', decayScale: 0.72, voxSendDb: -15, voxDelaySendDb: -16, drumSendDb: -17, drumReturnDb: -13, hpfHz: 460, lpfHz: 6000 },
    reflective_wet: { label: 'Reflective / Hard-Surface Room', decayScale: 0.58, voxSendDb: -18, voxDelaySendDb: -17, drumSendDb: -20, drumReturnDb: -16, hpfHz: 520, lpfHz: 5400 },
  };

  function calcFxLocal(bpm, roomSize) {
    const safeBpm = Math.max(40, Math.min(220, Math.round(Number(bpm) || 120)));
    const key = ROOM_PROFILES[roomSize] ? roomSize : 'medium_sanctuary';
    const room = ROOM_PROFILES[key];
    const beatSec = 60 / safeBpm;
    const beatMs = 60000 / safeBpm;
    return {
      bpm: safeBpm,
      roomSize: key,
      roomLabel: room.label,
      delays: {
        quarterMs: Math.round(beatMs),
        dottedEighthMs: Math.round(beatMs * 0.75),
        eighthMs: Math.round(beatMs * 0.5),
        sixteenthMs: Math.round(beatMs * 0.25),
        slapbackMs: Math.round(Math.max(60, Math.min(120, beatMs * 0.25))),
      },
      vocal: {
        preDelayMs: Math.round(Math.max(15, Math.min(65, beatMs / 16))),
        decaySec: Math.round(Math.max(0.5, Math.min(3.2, beatSec * 2.1 * room.decayScale)) * 100) / 100,
        reverbSendDb: room.voxSendDb,
        delaySendDb: room.voxDelaySendDb,
        hpfHz: room.hpfHz,
        lpfHz: room.lpfHz,
      },
      drums: {
        preDelayMs: Math.round(Math.max(5, Math.min(25, beatMs / 32))),
        decaySec: Math.round(Math.max(0.3, Math.min(1.8, beatSec * 1.15 * room.decayScale)) * 100) / 100,
        snareTomSendDb: room.drumSendDb,
        returnLevelDb: room.drumReturnDb,
        hpfHz: Math.max(250, room.hpfHz - 60),
        lpfHz: room.lpfHz,
      },
    };
  }

  function renderSceneBadge() {
    const cs = u.currentScene || { index: 1, name: 'Scene 01', dirty: false };
    const idxStr = String(cs.index || 1).padStart(2, '0');
    const song = cs.matchedSong;
    const badge = $('uSceneBadge');
    if (badge) {
      badge.textContent = song
        ? `Scene ${idxStr} · ${song.title} · ${song.bpm} BPM${cs.dirty ? ' *' : ''}`
        : `Scene ${idxStr} · ${cs.name || 'Standby'}${cs.dirty ? ' *' : ''}`;
      badge.classList.toggle('dirty', Boolean(cs.dirty));
    }
    if ($('slCurrentScene')) $('slCurrentScene').textContent = `Scene ${idxStr} · ${cs.name || 'Scene'}`;
    if ($('slMatchedSong')) $('slMatchedSong').textContent = song ? `${song.title} (${song.bpm} BPM)` : 'No matching song';
    if ($('slTrackSource')) $('slTrackSource').textContent = String(cs.source || 'init').toUpperCase();
    const dirty = $('slDirtyPill');
    if (dirty) {
      dirty.textContent = cs.dirty ? 'Unsaved edits' : 'Saved';
      dirty.className = `u-pill ${cs.dirty ? 'sim' : 'ok'}`;
    }
    renderSceneActivity();
  }

  function renderSceneActivity() {
    const feed = $('slActivityFeed');
    if (!feed) return;
    const items = u.currentScene?.activity || [];
    feed.innerHTML = items.length
      ? items.map((a) => `<div class="u-log-entry ${a.event === 'blocked' ? 'blocked' : ''}"><time>${escapeHtml(a.time)}</time><strong>${escapeHtml(a.detail)}</strong></div>`).join('')
      : '<div class="u-log-entry">No scene activity yet.</div>';
  }

  function renderFxCalculator() {
    const box = $('fxCalcOutput');
    if (!box) return;
    const fx = calcFxLocal(u.fxBpm, u.fxRoom);
    box.innerHTML = `
      <div class="sl-fx-box">
        <strong>Vocal Reverb &amp; Delay</strong><br>
        Pre-Delay: <strong>${fx.vocal.preDelayMs} ms</strong><br>
        Decay (RT60): <strong>${fx.vocal.decaySec} s</strong><br>
        Plate/Hall Send: <strong>${fx.vocal.reverbSendDb} dB</strong><br>
        Delay Send (Dotted 8th): <strong>${fx.vocal.delaySendDb} dB</strong> (${fx.delays.dottedEighthMs} ms)<br>
        Damping: HPF ~${fx.vocal.hpfHz} Hz · LPF ~${fx.vocal.lpfHz} Hz
      </div>
      <div class="sl-fx-box">
        <strong>Drum Reverb &amp; Delays</strong><br>
        Drum Pre-Delay: <strong>${fx.drums.preDelayMs} ms</strong><br>
        Drum Decay: <strong>${fx.drums.decaySec} s</strong><br>
        Snare/Tom Send: <strong>${fx.drums.snareTomSendDb} dB</strong><br>
        Drum Return: <strong>${fx.drums.returnLevelDb} dB</strong><br>
        1/4: <strong>${fx.delays.quarterMs} ms</strong> · 1/8: <strong>${fx.delays.eighthMs} ms</strong> · 1/16: <strong>${fx.delays.sixteenthMs} ms</strong> · Slap: <strong>${fx.delays.slapbackMs} ms</strong>
      </div>`;
  }

  function renderSetlist() {
    const list = $('slSongList');
    if (!list) return;
    if ($('slTitleInput') && document.activeElement !== $('slTitleInput')) {
      $('slTitleInput').value = u.setlist.title || "Today's Service / Show";
    }
    const songs = u.setlist.songs || [];
    if (!songs.length) {
      list.innerHTML = '<p style="font-size:12px;color:#8db1c7;margin:6px 0;">No songs in today\'s setlist yet. Click <strong>+ Add Song</strong> to build your service/show scenes.</p>';
      return;
    }
    list.innerHTML = songs.map((s, idx) => {
      const isAct = s.id === u.setlist.activeSongId || Number(s.sceneIndex) === Number(u.currentScene?.index);
      return `<div class="sl-song-card ${isAct ? 'active' : ''}" data-idx="${idx}">
        <div class="sl-song-row">
          <input type="text" data-sf="title" value="${escapeHtml(s.title)}" placeholder="Song Title" style="flex:1;min-width:140px;">
          <input type="number" data-sf="sceneIndex" min="1" max="200" value="${s.sceneIndex}" title="Console Scene #" style="width:58px;">
          <input type="text" data-sf="sceneName" value="${escapeHtml(s.sceneName)}" placeholder="Scene Name" style="width:120px;">
          <input type="number" data-sf="bpm" min="40" max="220" value="${s.bpm}" title="BPM" style="width:62px;">
          <select data-sf="roomSize" title="Room Size" style="max-width:155px;">
            ${Object.entries(ROOM_PROFILES).map(([k, v]) => `<option value="${k}" ${s.roomSize === k ? 'selected' : ''}>${escapeHtml(v.label)}</option>`).join('')}
          </select>
        </div>
        <div class="sl-song-row">
          <input type="text" data-sf="notes" value="${escapeHtml(s.notes || '')}" placeholder="Notes (keys intro, dynamic build, etc.)" style="flex:1;min-width:160px;">
          <button type="button" class="button" data-act="up" style="min-height:26px;padding:0 7px;font-size:11px;" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="button" data-act="down" style="min-height:26px;padding:0 7px;font-size:11px;" ${idx === songs.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="button primary" data-act="recall" style="min-height:26px;padding:0 9px;font-size:11px;">Recall Scene</button>
          <button type="button" class="button" data-act="del" style="min-height:26px;padding:0 8px;font-size:11px;">Del</button>
        </div>
      </div>`;
    }).join('');

    list.querySelectorAll('.sl-song-card').forEach((card) => {
      const idx = Number(card.dataset.idx);
      const song = u.setlist.songs[idx];
      card.querySelectorAll('[data-sf]').forEach((el) => {
        el.addEventListener('change', () => {
          const field = el.dataset.sf;
          song[field] = (field === 'sceneIndex' || field === 'bpm') ? Number(el.value) : el.value;
          song.fxPreset = calcFxLocal(song.bpm, song.roomSize);
          if (field === 'bpm') { u.fxBpm = song.bpm; if ($('fxBpmInput')) $('fxBpmInput').value = song.bpm; renderFxCalculator(); }
          if (field === 'roomSize') { u.fxRoom = song.roomSize; if ($('fxRoomSelect')) $('fxRoomSelect').value = song.roomSize; renderFxCalculator(); }
        });
      });
      card.querySelector('[data-act="up"]')?.addEventListener('click', () => {
        if (idx <= 0) return;
        const tmp = u.setlist.songs[idx - 1]; u.setlist.songs[idx - 1] = u.setlist.songs[idx]; u.setlist.songs[idx] = tmp;
        renderSetlist(); saveSetlist();
      });
      card.querySelector('[data-act="down"]')?.addEventListener('click', () => {
        if (idx >= u.setlist.songs.length - 1) return;
        const tmp = u.setlist.songs[idx + 1]; u.setlist.songs[idx + 1] = u.setlist.songs[idx]; u.setlist.songs[idx] = tmp;
        renderSetlist(); saveSetlist();
      });
      card.querySelector('[data-act="del"]')?.addEventListener('click', () => {
        u.setlist.songs.splice(idx, 1); renderSetlist(); saveSetlist();
      });
      card.querySelector('[data-act="recall"]')?.addEventListener('click', async () => {
        await saveSetlist();
        const res = await apiPost('/api/scenes/recall', { sceneIndex: song.sceneIndex, sceneName: song.sceneName, songId: song.id, snapshotId: song.snapshotId || '', source: 'setlist' });
        u.currentScene = res.currentScene; u.state = res.state;
        u.setlist.activeSongId = song.id;
        u.fxBpm = song.bpm; u.fxRoom = song.roomSize;
        if ($('fxBpmInput')) $('fxBpmInput').value = song.bpm;
        if ($('fxRoomSelect')) $('fxRoomSelect').value = song.roomSize;
        renderSceneBadge(); renderSetlist(); renderFxCalculator(); renderChannelsGrid(); renderChannelEditor(); renderFxRack(); renderLrControls();
      });
    });
  }

  function renderRecallFilters() {
    const catGrid = $('rfCategoryGrid');
    const chGrid = $('rfChannelGrid');
    const defs = u.recallFilters.defs || [];
    const cats = u.recallFilters.categories || {};
    const locks = new Set((u.recallFilters.lockedChannels || []).map(Number));
    u.locked = locks;

    if (catGrid) {
      catGrid.innerHTML = defs.map((d) => `<label class="rf-cat-item ${cats[d.key] ? 'safe' : ''}">
        <input type="checkbox" data-rf-cat="${escapeHtml(d.key)}" ${cats[d.key] ? 'checked' : ''}>
        <span><strong>${escapeHtml(d.label)}</strong><small>${escapeHtml(d.desc)}</small></span>
      </label>`).join('');
      catGrid.querySelectorAll('input[data-rf-cat]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const next = { [chk.dataset.rfCat]: chk.checked };
          const res = await apiPost('/api/recall-filters', { categories: next });
          u.recallFilters = res;
          renderRecallFilters();
          refreshCurrentScene();
        });
      });
    }

    if (chGrid && u.profile) {
      const total = u.profile.channels;
      chGrid.innerHTML = Array.from({ length: total }, (_, k) => {
        const num = k + 1;
        const name = u.state?.channels?.[String(num)]?.name || `CH ${num}`;
        return `<label class="rf-ch-item ${locks.has(num) ? 'safe' : ''}" title="${escapeHtml(name)}">
          <input type="checkbox" data-rf-ch="${num}" ${locks.has(num) ? 'checked' : ''}>
          <span>${num}. ${escapeHtml(name)}</span>
        </label>`;
      }).join('');
      chGrid.querySelectorAll('input[data-rf-ch]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const num = Number(chk.dataset.rfCh);
          if (chk.checked) u.locked.add(num); else u.locked.delete(num);
          const res = await apiPost('/api/recall-filters', { lockedChannels: [...u.locked] });
          u.recallFilters = res;
          renderRecallFilters(); renderChannelsGrid(); renderChannelEditor(); refreshCurrentScene();
        });
      });
    }
  }

  async function saveSetlist() {
    if ($('slTitleInput')) u.setlist.title = $('slTitleInput').value.trim() || "Today's Service / Show";
    const res = await apiPost('/api/setlist', { title: u.setlist.title, activeSongId: u.setlist.activeSongId, songs: u.setlist.songs });
    u.setlist = res;
    u.currentScene = res.currentScene || u.currentScene;
    renderSceneBadge(); renderSetlist();
  }

  async function refreshCurrentScene() {
    try {
      const cs = await apiGet('/api/scenes/current');
      u.currentScene = cs;
      renderSceneBadge();
    } catch (_) {}
  }

  async function loadV15State() {
    try {
      const [sl, rf] = await Promise.all([apiGet('/api/setlist'), apiGet('/api/recall-filters')]);
      u.setlist = sl;
      u.currentScene = sl.currentScene || u.currentScene;
      u.recallFilters = rf;
      u.locked = new Set((rf.lockedChannels || []).map(Number));
      renderSceneBadge(); renderSetlist(); renderRecallFilters(); renderFxCalculator();
    } catch (_) {}
  }


  // === v1.6 Dynamic Inline SVG Connection Guide ===
  function populateGuideConsoleSelect() {
    const sel = $('cgConsoleSelect');
    if (!sel || !u.profiles.length) return;
    sel.innerHTML = u.profiles.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.brand)} ${escapeHtml(p.name)}</option>`).join('');
    if (u.profile) sel.value = u.profile.id;
  }

  function renderConnectionGuide(profile = u.profile) {
    if (!profile) return;
    const g = profile.connectionGuide || {
      controlCable: profile.protocol === 'osc-udp' ? 'Ethernet or Built-In Wi-Fi' : 'Ethernet (Cat5e/Cat6)',
      controlPort: profile.protocol === 'osc-udp' ? `OSC / UDP ${profile.port}` : `MIDI-over-TCP ${profile.port}`,
      wifiSupported: false,
      audioMode: 'usb-multitrack',
      audioLabel: 'Built-in USB-B Audio',
      audioDetail: 'Direct USB-B cable to laptop (no Dante card required).',
      fallbackNeeded: false,
      ipHint: profile.defaultIp || '192.168.1.50',
      danteRequired: false,
      driverHint: 'Install console USB audio driver on Windows (macOS is class-compliant).',
      steps: [
        'Connect Ethernet (and USB-B if supported) between your console and laptop.',
        `Match IP subnet and connect on ${profile.protocol === 'osc-udp' ? 'UDP' : 'TCP'} port ${profile.port}.`,
        'Select the console USB audio input (or a 2-ch USB interface) in Guardian Live dashboard.',
      ],
    };

    if ($('cgTitle')) $('cgTitle').textContent = `Connection Guide — ${profile.brand} ${profile.name}`;
    if ($('cgSubtitle')) $('cgSubtitle').textContent = `${g.controlPort}  ·  ${g.audioLabel}  ·  No Dante card required`;
    if ($('cgAudioBadge')) {
      $('cgAudioBadge').textContent = g.fallbackNeeded ? '2-ch USB Interface Fallback' : g.audioLabel;
      $('cgAudioBadge').className = `u-pill ${g.fallbackNeeded ? 'sim' : 'ok'}`;
    }

    const brandLogo = profile.brandLogo || 'assets/logos/allen-heath.svg';
    const seriesLogo = profile.seriesLogo || '';
    const isFallback = Boolean(g.fallbackNeeded);
    const consoleShort = escapeHtml(profile.name.length > 26 ? `${profile.name.slice(0, 25)}…` : profile.name);
    const brandText = escapeHtml(profile.brand);
    const ctrlLabel = escapeHtml(g.wifiSupported ? 'Cat5e / Built-in Wi-Fi' : 'Cat5e / Cat6 Ethernet');
    const portLabel = escapeHtml(g.controlPort);
    const audioShort = escapeHtml(isFallback ? 'Analog Monitor / PAFL / Aux Out' : g.audioLabel);
    const middleNodeTitle = escapeHtml(g.wifiSupported ? 'Booth Router / Wi-Fi' : 'Booth Router / Switch');
    const middleNodeSub = escapeHtml(g.wifiSupported ? 'Optional for direct AP mode' : 'Optional for direct Ethernet');

    const wrap = $('cgDiagramWrap');
    if (wrap) {
      wrap.innerHTML = `<svg viewBox="0 0 920 278" role="img" aria-label="Wiring diagram for ${brandText} ${consoleShort}">
        <defs>
          <marker id="cgArrowCyan" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#10dfeb"/>
          </marker>
          <marker id="cgArrowBlue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#3b82f6"/>
          </marker>
          <marker id="cgArrowAmber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b"/>
          </marker>
          <linearGradient id="cgBoxGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#10253b"/>
            <stop offset="100%" stop-color="#091526"/>
          </linearGradient>
        </defs>

        <!-- Node 1: Selected Console -->
        <rect x="20" y="54" width="235" height="168" rx="14" fill="url(#cgBoxGrad)" stroke="#10dfeb" stroke-width="2"/>
        <text x="137" y="80" text-anchor="middle" fill="#7eeef3" font-size="10.5" font-weight="700" letter-spacing="1.2">SOUND CONSOLE</text>
        <image href="${escapeHtml(brandLogo)}" x="52" y="92" width="170" height="32" preserveAspectRatio="xMidYMid meet"/>
        ${seriesLogo ? `<image href="${escapeHtml(seriesLogo)}" x="82" y="130" width="110" height="26" preserveAspectRatio="xMidYMid meet"/>` : ''}
        <text x="137" y="180" text-anchor="middle" fill="#f1f8ff" font-size="13.5" font-weight="700">${consoleShort}</text>
        <text x="137" y="200" text-anchor="middle" fill="#9cb6c8" font-size="11">${profile.channels} ch · ${profile.fxSlots} FX · No Dante Needed</text>

        <!-- Cable 1 (Top): Control & Scenes -->
        <line x1="255" y1="96" x2="355" y2="96" stroke="#10dfeb" stroke-width="3" marker-end="url(#cgArrowCyan)"/>
        <line x1="565" y1="96" x2="665" y2="96" stroke="#10dfeb" stroke-width="3" marker-end="url(#cgArrowCyan)"/>
        <rect x="358" y="56" width="205" height="78" rx="11" fill="#0d1e33" stroke="rgba(16,223,235,0.45)" stroke-width="1.5" stroke-dasharray="5 3"/>
        <text x="460" y="81" text-anchor="middle" fill="#10dfeb" font-size="10" font-weight="700" letter-spacing="1">CABLE 1 · CONTROL &amp; SCENES</text>
        <text x="460" y="100" text-anchor="middle" fill="#eaf5ff" font-size="12.5" font-weight="700">${middleNodeTitle}</text>
        <text x="460" y="118" text-anchor="middle" fill="#9cb6c8" font-size="10.5">${middleNodeSub}</text>
        <text x="306" y="84" text-anchor="middle" fill="#a5f3fc" font-size="9.5" font-weight="700">${ctrlLabel}</text>
        <text x="615" y="84" text-anchor="middle" fill="#a5f3fc" font-size="9.5" font-weight="700">${portLabel}</text>

        <!-- Cable 2 (Bottom): Live Audio & RTA -->
        ${isFallback ? `
          <line x1="255" y1="184" x2="355" y2="184" stroke="#f59e0b" stroke-width="3" marker-end="url(#cgArrowAmber)"/>
          <line x1="565" y1="184" x2="665" y2="184" stroke="#3b82f6" stroke-width="3" marker-end="url(#cgArrowBlue)"/>
          <rect x="358" y="150" width="205" height="72" rx="11" fill="#1a1c28" stroke="#f59e0b" stroke-width="1.6"/>
          <text x="460" y="172" text-anchor="middle" fill="#fde68a" font-size="10" font-weight="700" letter-spacing="0.8">NO-USB FALLBACK NODE</text>
          <text x="460" y="191" text-anchor="middle" fill="#f8fafc" font-size="12.5" font-weight="700">2-Ch USB Audio Interface</text>
          <text x="460" y="209" text-anchor="middle" fill="#cbd5e1" font-size="10">Line-in from Monitor / PAFL / Aux</text>
          <text x="306" y="172" text-anchor="middle" fill="#fde68a" font-size="9.5" font-weight="700">XLR / TRS</text>
          <text x="615" y="172" text-anchor="middle" fill="#93c5fd" font-size="9.5" font-weight="700">USB Audio</text>
          <text x="460" y="248" text-anchor="middle" fill="#fde68a" font-size="11" font-weight="600">Cable 2 · Live Audio &amp; RTA: ${audioShort} → 2-ch USB interface</text>
        ` : `
          <line x1="255" y1="184" x2="665" y2="184" stroke="#3b82f6" stroke-width="3.5" marker-end="url(#cgArrowBlue)"/>
          <rect x="342" y="164" width="236" height="38" rx="9" fill="#0d223d" stroke="#3b82f6" stroke-width="1.5"/>
          <text x="460" y="180" text-anchor="middle" fill="#93c5fd" font-size="9.5" font-weight="700" letter-spacing="0.9">CABLE 2 · LIVE AUDIO &amp; RTA</text>
          <text x="460" y="195" text-anchor="middle" fill="#f1f8ff" font-size="11.5" font-weight="700">${audioShort}</text>
          <text x="460" y="248" text-anchor="middle" fill="#93c5fd" font-size="11" font-weight="600">Direct USB-B cable to laptop — full multitrack meters, RTA &amp; clip alerts</text>
        `}

        <!-- Node 3: Guardian Laptop -->
        <rect x="668" y="54" width="232" height="168" rx="14" fill="url(#cgBoxGrad)" stroke="#3b82f6" stroke-width="2"/>
        <text x="784" y="80" text-anchor="middle" fill="#93c5fd" font-size="10.5" font-weight="700" letter-spacing="1.2">GUARDIAN LAPTOP</text>
        <image href="assets/guardian-shield.png" x="752" y="92" width="64" height="64" preserveAspectRatio="xMidYMid meet"/>
        <text x="784" y="180" text-anchor="middle" fill="#f1f8ff" font-size="13.5" font-weight="700">Guardian Universal</text>
        <text x="784" y="200" text-anchor="middle" fill="#9cb6c8" font-size="11">Control · AI · Setlists · RTA</text>
      </svg>`;
    }

    const meta = $('cgMetaGrid');
    if (meta) {
      meta.innerHTML = `
        <div><span class="label">CONTROL CABLE</span><strong>${escapeHtml(g.controlCable)}</strong></div>
        <div><span class="label">PROTOCOL &amp; PORT</span><strong>${escapeHtml(g.controlPort)}</strong></div>
        <div><span class="label">DEFAULT IP HINT</span><strong>${escapeHtml(g.ipHint)}</strong></div>
        <div><span class="label">AUDIO PATH</span><strong>${escapeHtml(g.audioLabel)}</strong></div>
        <div style="grid-column:1 / -1;"><span class="label">USB DRIVER / INTERFACE NOTE</span><strong>${escapeHtml(g.driverHint)}</strong></div>`;
    }

    const list = $('cgChecklist');
    if (list) {
      list.innerHTML = (g.steps || []).map((st) => `<li>${escapeHtml(st)}</li>`).join('');
    }

    const fb = $('cgFallbackNote');
    if (fb) {
      if (isFallback) {
        fb.classList.remove('u-hidden');
        fb.innerHTML = `<strong>No-USB Fallback Tip (${escapeHtml(profile.name)}):</strong> ${escapeHtml(g.audioDetail)}`;
      } else {
        fb.classList.add('u-hidden');
        fb.innerHTML = '';
      }
    }
  }

  function wireUi() {
    $('dashboardView')?.addEventListener('click', () => setViewTab('dashboard'));
    $('consoleView')?.addEventListener('click', () => setViewTab('console'));
    $('setlistView')?.addEventListener('click', () => { setViewTab('setlist'); loadV15State(); });
    $('guideView')?.addEventListener('click', () => { setViewTab('guide'); populateGuideConsoleSelect(); renderConnectionGuide(); });
    $('cgConsoleSelect')?.addEventListener('change', (e) => {
      const picked = u.profiles.find((pr) => pr.id === e.target.value);
      if (picked) renderConnectionGuide(picked);
    });
    $('diagnosticsView')?.addEventListener('click', () => setViewTab('diagnostics'));
    $('uOpenTab')?.addEventListener('click', () => setViewTab('console'));
    $('diagOpenConsole')?.addEventListener('click', () => setViewTab('console'));
    $('changeConsoleBtn')?.addEventListener('click', openPicker);
    $('pickerSelectBtn')?.addEventListener('click', () => selectConsole(u.selectedPickerId, false));
    $('pickerSimBtn')?.addEventListener('click', () => selectConsole(u.selectedPickerId, true));
    $('pickerCloseBtn')?.addEventListener('click', closePicker);
    $('mixMonitor')?.addEventListener('click', () => setMixMode('monitor'));
    $('mixAssist')?.addEventListener('click', () => setMixMode('assist'));
    $('mixAuto')?.addEventListener('click', () => setMixMode('auto'));
    $('uStopAi')?.addEventListener('click', () => setMixMode('monitor'));

    $('uDiscoverBtn')?.addEventListener('click', async () => {
      const msg = $('uMsg');
      if (msg) msg.textContent = `Broadcasting /xinfo on UDP ${u.profile?.port}…`;
      const res = await apiPost('/api/console/discover', { timeoutMs: 1200 });
      if (res.devices?.length) { $('uIpInput').value = res.devices[0].ip; if (msg) msg.textContent = `Found ${res.devices[0].name} at ${res.devices[0].ip}`; }
      else if (msg) msg.textContent = 'No console replied. Enter IP manually or click Connect Simulator.';
    });
    $('uConnectLiveBtn')?.addEventListener('click', async () => {
      const msg = $('uMsg');
      try {
        const res = await apiPost('/api/console/connect', { ip: $('uIpInput').value.trim(), mode: 'live' });
        u.connected = res.connected; u.mode = res.mode; u.ip = res.ip; u.state = res.state; u.lastSyncAt = res.lastSyncAt;
        updateStatusPills(); renderChannelsGrid(); renderChannelEditor(); renderFxRack(); renderLrControls();
        if (msg) msg.textContent = `Connected to live ${u.profile?.name} at ${res.ip}:${res.port}.`;
      } catch (e) { if (msg) msg.textContent = `Connect failed: ${e.message}`; }
    });
    $('uConnectSimBtn')?.addEventListener('click', async () => {
      const res = await apiPost('/api/console/connect', { mode: 'sim' });
      u.connected = res.connected; u.mode = res.mode; u.ip = res.ip; u.state = res.state; u.lastSyncAt = res.lastSyncAt;
      updateStatusPills(); renderChannelsGrid(); renderChannelEditor(); renderFxRack(); renderLrControls();
      if ($('uMsg')) $('uMsg').textContent = `Simulator connected for ${u.profile?.brand} ${u.profile?.name} (${u.profile?.channels} ch).`;
    });
    $('uSaveSnap')?.addEventListener('click', async () => { await apiPost('/api/console/snapshot', { action: 'save', label: `${u.profile?.name} ${new Date().toLocaleTimeString()}` }); refreshSnapshots(); });
    $('uRevertSnap')?.addEventListener('click', async () => {
      const id = $('uSnapshotSelect')?.value;
      if (!id) return;
      await setMixMode('monitor');
      const res = await apiPost('/api/console/snapshot', { action: 'restore', id });
      u.state = res.state; renderChannelsGrid(); renderChannelEditor(); renderFxRack(); renderLrControls();
    });

    $('uBundleFilesInput')?.addEventListener('change', async (e) => {
      const files = await readBundleFiles(e.target.files);
      if (files.length) await uploadBundle(files, 0);
      e.target.value = '';
    });
    $('uBundleFolderInput')?.addEventListener('change', async (e) => {
      const files = await readBundleFiles(e.target.files);
      if (files.length) await uploadBundle(files, 0);
      e.target.value = '';
    });
    $('uActiveSceneSelect')?.addEventListener('change', async (e) => {
      const idx = Number(e.target.value) || 0;
      if (u.lastBundleFiles) await uploadBundle(u.lastBundleFiles, idx);
    });
    $('slAddSongBtn')?.addEventListener('click', () => {
      const nextNum = (u.setlist.songs?.length || 0) + 1;
      const id = `song-${Date.now()}`;
      u.setlist.songs = u.setlist.songs || [];
      u.setlist.songs.push({ id, title: `Song ${nextNum}`, sceneIndex: nextNum, sceneName: `Scene ${String(nextNum).padStart(2, '0')}`, bpm: u.fxBpm, roomSize: u.fxRoom, notes: '', fxPreset: calcFxLocal(u.fxBpm, u.fxRoom), snapshotId: '' });
      renderSetlist(); saveSetlist();
    });
    $('slSaveSetlistBtn')?.addEventListener('click', saveSetlist);
    $('slSaveSceneBtn')?.addEventListener('click', async () => {
      const res = await apiPost('/api/scenes/save', { label: u.currentScene?.name || `Scene ${u.currentScene?.index || 1}`, songId: u.setlist.activeSongId || '' });
      u.currentScene = res.currentScene;
      renderSceneBadge(); refreshSnapshots(); loadV15State();
    });
    $('slSimChangeBtn')?.addEventListener('click', async () => {
      const num = Math.max(1, Number($('slSimSceneNum')?.value) || 2);
      const res = await apiPost('/api/scenes/recall', { sceneIndex: num, source: 'simulator' });
      u.currentScene = res.currentScene; u.state = res.state;
      renderSceneBadge(); renderSetlist(); renderChannelsGrid(); renderChannelEditor();
    });
    $('slPrevSongBtn')?.addEventListener('click', async () => {
      const songs = u.setlist.songs || [];
      if (!songs.length) return;
      const curIdx = Math.max(0, songs.findIndex((s) => s.id === u.setlist.activeSongId));
      const target = songs[Math.max(0, curIdx - 1)];
      const res = await apiPost('/api/scenes/recall', { sceneIndex: target.sceneIndex, sceneName: target.sceneName, songId: target.id, source: 'setlist' });
      u.currentScene = res.currentScene; u.state = res.state; u.setlist.activeSongId = target.id;
      renderSceneBadge(); renderSetlist();
    });
    $('slNextSongBtn')?.addEventListener('click', async () => {
      const songs = u.setlist.songs || [];
      if (!songs.length) return;
      const curIdx = songs.findIndex((s) => s.id === u.setlist.activeSongId);
      const target = songs[Math.min(songs.length - 1, curIdx + 1)];
      const res = await apiPost('/api/scenes/recall', { sceneIndex: target.sceneIndex, sceneName: target.sceneName, songId: target.id, source: 'setlist' });
      u.currentScene = res.currentScene; u.state = res.state; u.setlist.activeSongId = target.id;
      renderSceneBadge(); renderSetlist();
    });
    $('fxBpmInput')?.addEventListener('input', (e) => { u.fxBpm = Number(e.target.value) || 120; renderFxCalculator(); });
    $('fxRoomSelect')?.addEventListener('change', (e) => { u.fxRoom = e.target.value; renderFxCalculator(); });
    $('fxTapTempoBtn')?.addEventListener('click', () => {
      const now = Date.now();
      u.tapTimes = u.tapTimes.filter((t) => now - t < 3500);
      u.tapTimes.push(now);
      if (u.tapTimes.length >= 2) {
        const gaps = [];
        for (let i = 1; i < u.tapTimes.length; i += 1) gaps.push(u.tapTimes[i] - u.tapTimes[i - 1]);
        const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
        const bpm = Math.max(40, Math.min(220, Math.round(60000 / avg)));
        u.fxBpm = bpm;
        if ($('fxBpmInput')) $('fxBpmInput').value = bpm;
        renderFxCalculator();
      }
    });
    $('fxSaveToSceneBtn')?.addEventListener('click', async () => {
      const fx = calcFxLocal(u.fxBpm, u.fxRoom);
      const songs = u.setlist.songs || [];
      const active = songs.find((s) => s.id === u.setlist.activeSongId) || songs.find((s) => Number(s.sceneIndex) === Number(u.currentScene?.index));
      if (active) {
        active.bpm = fx.bpm; active.roomSize = fx.roomSize; active.fxPreset = fx;
        await saveSetlist();
        if ($('fxStatusMsg')) $('fxStatusMsg').textContent = `Saved ${fx.bpm} BPM (${fx.roomLabel}) to ${active.title}.`;
      } else if ($('fxStatusMsg')) {
        $('fxStatusMsg').textContent = 'Add or select a setlist song first.';
      }
    });
    $('fxApplyToBoardBtn')?.addEventListener('click', async () => {
      const res = await apiPost('/api/fx/apply', { bpm: u.fxBpm, roomSize: u.fxRoom });
      const msg = $('fxStatusMsg');
      if (res.blocked) {
        if (msg) msg.textContent = res.reason;
      } else {
        u.state = res.state; u.currentScene = res.currentScene || u.currentScene;
        if (msg) msg.textContent = `Applied ${u.fxBpm} BPM FX to FX slots 1–2.`;
        renderFxRack(); renderSceneBadge();
      }
      const ai = await apiGet('/api/ai/status');
      renderAiLog(ai.actionLog || []);
    });
    $('clearShowImport')?.addEventListener('click', () => {
      resetBundleUi();
    });

    window.addEventListener('sq6:labels-imported', async (e) => {
      const d = e.detail || {};
      if (d.reset || !d.names?.length) {
        const res = await apiPost('/api/console/clear-labels', {});
        u.state = res.state; u.labelSource = ''; u.importedCount = 0; u.locked = new Set();
        resetBundleUi();
      } else {
        const channels = d.names.slice(0, u.profile?.channels || 48).map((n, idx) => ({ ch: idx + 1, name: n, role: inferChannelRole(n) }));
        const res = await apiPost('/api/console/import-labels', { source: d.source, channels });
        u.state = res.state; u.labelSource = res.labelSource; u.importedCount = res.importedCount;
        u.lastBundleResult = null;
        if ($('uSceneSwitchRow')) $('uSceneSwitchRow').classList.add('u-hidden');
        if ($('uPreviewTabs')) $('uPreviewTabs').classList.add('u-hidden');
        if ($('uBinaryNotice')) $('uBinaryNotice').classList.add('u-hidden');
        if ($('showImportResults')) {
          $('showImportResults').innerHTML = `
            <div><span class="label">SOURCE</span><strong>${escapeHtml(res.labelSource)}</strong></div>
            <div><span class="label">CHANNELS</span><strong>${res.importedCount} ch</strong></div>
            <div><span class="label">DSP / FX LOADED</span><strong>Track names &amp; roles</strong></div>
            <div><span class="label">SCENES &amp; LIBRARIES</span><strong>—</strong></div>
            <div><span class="label">SAFEGUARDS</span><strong>—</strong></div>`;
        }
      }
      renderChannelsGrid(); renderChannelEditor();
    });
  }

  async function init() {
    wireUi();
    try {
      const prof = await apiGet('/api/profiles');
      u.profiles = prof.profiles || [];
      populateGuideConsoleSelect();
      let st = await apiGet('/api/console/status');
      const savedId = localStorage.getItem('guardianUniversalConsoleId');
      if (savedId && st.profile?.id !== savedId && u.profiles.some((p) => p.id === savedId) && !st.connected) {
        st = await apiPost('/api/console/select', { profileId: savedId });
      }
      u.connected = st.connected; u.mode = st.mode; u.ip = st.ip; u.fxTypes = st.fxTypes || []; u.state = st.state;
      u.selectedPickerId = st.profile?.id || savedId || 'ah-sq6';
      applyProfileToUi(st.profile);
      renderChannelsGrid(); renderChannelEditor(); renderFxRack(); renderLrControls();
      refreshSnapshots();
      await loadV15State();
      if (u.scenePollTimer) clearInterval(u.scenePollTimer);
      u.scenePollTimer = setInterval(() => { if (u.connected) refreshCurrentScene(); }, 3000);
      u.kb = await apiGet('/api/knowledge');
      renderKbChips(); renderKbResults();
      $('kbSearchInput')?.addEventListener('input', () => { u.kbTopic = ''; renderKbChips(); renderKbResults(); });
      $('kbRoleSelect')?.addEventListener('change', renderKbResults);
    } catch (err) { console.error('Init failed:', err); }
    openPicker();
  }

  window.addEventListener('DOMContentLoaded', init);
})();
