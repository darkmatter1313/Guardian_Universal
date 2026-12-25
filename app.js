(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const ui = {
    device: $('deviceSelect'), channels: $('channelCount'), start: $('startButton'), demo: $('demoButton'),
    refresh: $('refreshButton'), notice: $('permissionNotice'), stateDot: $('stateDot'), stateText: $('stateText'),
    source: $('sourceName'), stream: $('streamInfo'), masterPeak: $('masterPeak'), warningCount: $('warningCount'),
    headroomBar: $('headroomBar'), headroomValue: $('headroomValue'), meters: $('meters'), canvas: $('spectrumCanvas'),
    activeAlert: $('activeAlert'), alertList: $('alertList'), clearAlerts: $('clearAlerts'), clock: $('clock'),
    clip: $('clipThreshold'), hot: $('hotThreshold'), quiet: $('quietThreshold'),
    clipOutput: $('clipOutput'), hotOutput: $('hotOutput'), quietOutput: $('quietOutput'), profile: $('mixProfile'),
    profileHint: $('profileHint'), coachGain: $('coachGain'), coachLow: $('coachLow'), coachFeedback: $('coachFeedback'),
    connectMidi: $('connectMidi'), midiStatus: $('midiStatus'), midiChannel: $('midiChannel'), manualTrim: $('manualTrim'),
    lrConfirm: $('lrConfirm'), autoProtect: $('autoProtect'), actionHint: $('actionHint'), actionLog: $('actionLog'),
    roomDevice: $('roomDevice'), startRoom: $('startRoom'), calibrateRoom: $('calibrateRoom'), roomState: $('roomState'), roomDb: $('roomDb'), roomUnit: $('roomUnit'), roomBar: $('roomBar'), roomCalibration: $('roomCalibration'), roomLeq: $('roomLeq'), roomPeak: $('roomPeak'), roomThreshold: $('roomThreshold'), roomThresholdOutput: $('roomThresholdOutput'),
    setupDialog: $('setupDialog'), openSetup: $('openSetup'), wizardDetect: $('wizardDetect'), wizardDetectStatus: $('wizardDetectStatus'), wizardMapping: $('wizardMapping'), wizardRoom: $('wizardRoom'), setupBack: $('setupBack'), setupNext: $('setupNext'), setupProgress: $('setupProgress'), setupCount: $('setupCount'), calibrationDialog: $('calibrationDialog'), referenceSpl: $('referenceSpl'), calibrationRaw: $('calibrationRaw'), saveCalibration: $('saveCalibration'),
    showFolderInput: $('showFolderInput'), rppFileInput: $('rppFileInput'), clearShowImport: $('clearShowImport'), showImportState: $('showImportState'), showImportResults: $('showImportResults'), channelProfileList: $('channelProfileList'),
    dashboardView: $('dashboardView'), diagnosticsView: $('diagnosticsView')
  };

  const state = {
    context: null, stream: null, sourceNode: null, masterAnalyser: null, analyzers: [], data: [], frequencyData: null,
    silentGain: null, requestedChannels: 8, active: false, demo: false, connecting: false, frame: null, peaks: [], peakTimes: [], deviceId: null,
    alarms: new Map(), history: [], lastSpectrum: Array(31).fill(-90), demoNodes: [], demoTimer: null, levels: Array(8).fill(-96),
    coach: { rumbleSince: 0, feedbackSince: 0, feedbackBand: -1 }, midi: { access: null, output: null, trims: Array(8).fill(0), lastTrimAt: Array(8).fill(0), lastClipAt: Array(8).fill(0) },
    room: { context: null, stream: null, analyser: null, data: null, active: false, demo: false, demoStartedAt: 0, frame: null, rawDb: -96, samples: [], calibrationOffset: null }, setupStep: 0,
    showImport: null, channelNames: []
  };
  const centres = Array.from({ length: 31 }, (_, i) => 20 * Math.pow(2, i / 3));

  const db = (value) => value > 0.00001 ? Math.max(-96, 20 * Math.log10(value)) : -96;
  const fmtDb = (value) => value <= -95 ? '−∞' : `${Math.round(value)} dBFS`;
  const thresholds = () => ({ clip: +ui.clip.value, hot: +ui.hot.value, quiet: +ui.quiet.value });
  const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const requestedChannelCount = () => ui.channels.value === 'auto' ? (state.showImport?.channelCount || 8) : +ui.channels.value;
  const browserAnalysisLimit = 32;
  const clipResetCooldownMs = 15000;
  const channelName = (index) => state.channelNames[index] || `Channel ${index + 1}`;

  function setNotice(message, error = false) {
    ui.notice.innerHTML = message;
    ui.notice.classList.toggle('error', error);
  }

  function renderMeters(count) {
    state.peaks = Array(count).fill(-96);
    state.peakTimes = Array(count).fill(0);
    state.levels = Array(count).fill(-96);
    state.midi.trims = Array(count).fill(0);
    state.midi.lastTrimAt = Array(count).fill(0);
    state.midi.lastClipAt = Array(count).fill(0);
    const density = count <= 8 ? 'low' : count <= 16 ? 'mid' : count <= 32 ? 'high' : 'ultra';
    const layout = count > 16 ? 'horizontal' : 'vertical';
    ui.meters.dataset.channels = String(count);
    ui.meters.dataset.density = density;
    ui.meters.dataset.layout = layout;
    document.body.dataset.meterDensity = density;
    ui.meters.innerHTML = Array.from({ length: count }, (_, i) => {
      const fullName = channelName(i);
      const safeName = escapeHtml(fullName);
      const labelHtml = `<span class="channel-num">${i + 1}</span><span class="channel-name" title="${safeName}">${safeName}</span>`;
      const expectHtml = `<label class="expect-toggle" title="Alert if CH ${i + 1} (${safeName}) stays quiet"><input id="expect-${i}" type="checkbox" aria-label="Expected on ${safeName}" ${state.demo && [0, 2, 4].includes(i) ? 'checked' : ''}><span class="expect-label">Expected</span></label>`;
      if (layout === 'horizontal') {
        return `
      <article class="meter meter-h" id="meter-${i}" style="--level:0%;--peak:0%">
        <div class="meter-head">${labelHtml}${expectHtml}</div>
        <div class="meter-h-track-row"><div class="meter-well"><i class="meter-fill" id="fill-${i}"></i><i class="peak-marker" id="peak-${i}"></i></div><span class="db-readout" id="db-${i}">−∞</span></div>
      </article>`;
      }
      return `
      <article class="meter" id="meter-${i}" style="--level:0%;--peak:0%">
        <div class="meter-head">${labelHtml}<span class="db-readout" id="db-${i}">−∞</span></div>
        <div class="meter-well"><i class="meter-fill" id="fill-${i}"></i><i class="peak-marker" id="peak-${i}"></i></div>
        ${expectHtml}
      </article>`;
    }).join('');
  }

  function showActiveAlert(level, title, fix) {
    const symbol = level === 'danger' ? '!' : level === 'warning' ? '!' : '✓';
    ui.activeAlert.className = `active-alert ${level}`;
    ui.activeAlert.innerHTML = `<span class="alert-icon">${symbol}</span><div><strong>${title}</strong><p>${fix}</p></div>`;
  }

  function renderAlertHistory() {
    ui.alertList.innerHTML = state.history.map(item => `<article class="alert-entry"><time>${item.time}</time><strong>${item.title}</strong><p>${item.fix}</p></article>`).join('');
  }

  function addAlert(key, level, title, fix) {
    const prior = state.alarms.get(key);
    if (prior?.raised) return;
    state.alarms.set(key, { since: performance.now(), raised: true, level, title, fix });
    state.history.unshift({ time: stamp(), title, fix });
    state.history = state.history.slice(0, 24);
    renderAlertHistory();
  }

  function checkAlarm(key, condition, holdMs, level, title, fix) {
    const current = state.alarms.get(key);
    const now = performance.now();
    if (!condition) { state.alarms.delete(key); return; }
    if (!current) state.alarms.set(key, { since: now, raised: false, level, title, fix });
    else if (!current.raised && now - current.since >= holdMs) addAlert(key, level, title, fix);
  }

  function refreshActiveAlert() {
    const raised = [...state.alarms.values()].filter(alarm => alarm.raised);
    ui.warningCount.textContent = `${raised.length} active`;
    if (!raised.length) return showActiveAlert('good', 'Levels are within limits', 'Watching enabled channels for sustained changes.');
    const worst = raised.find(alarm => alarm.level === 'danger') || raised[0];
    showActiveAlert(worst.level, worst.title, worst.fix);
  }

  function updateState(mode) {
    ui.stateDot.className = `state-dot ${mode === 'live' ? 'live' : mode === 'demo' ? 'demo' : ''}`;
    ui.stateText.textContent = mode === 'live' ? 'Monitoring live' : mode === 'demo' ? 'Demo signal' : 'Standby';
  }

  function setView(view) {
    const target = (view === 'diagnostics' || view === 'sq6') ? view : 'dashboard';
    document.body.dataset.view = target;
    ['dashboard', 'sq6', 'diagnostics'].forEach((v) => {
      const btn = $(`${v}View`);
      if (btn) { btn.classList.toggle('active', v === target); btn.setAttribute('aria-pressed', String(v === target)); }
    });
    localStorage.setItem('sqGuardianView', target);
    history.replaceState(null, '', `#${target}`);
  }

  function findSqDevice(inputs) {
    return inputs.find(device => /allen\s*&?\s*heath|(?:^|\b)sq(?:\b|[-_ ](?:usb|audio|6)\b)/i.test(device.label));
  }

  function populateInputSelect(select, inputs, current, emptyText) {
    select.innerHTML = inputs.length ? inputs.map((device, i) => `<option value="${device.deviceId}">${escapeHtml(device.label || `Audio input ${i + 1}`)}</option>`).join('') : `<option>${emptyText}</option>`;
    select.disabled = !inputs.length;
    if ([...select.options].some(option => option.value === current)) select.value = current;
  }

  async function listDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const current = ui.device.value;
    const currentRoom = ui.roomDevice.value;
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'audioinput');
    populateInputSelect(ui.device, inputs, current, 'No audio inputs found');
    populateInputSelect(ui.roomDevice, inputs, currentRoom, 'No audio inputs found');
    const sqDevice = findSqDevice(inputs);
    if (sqDevice) ui.device.value = sqDevice.deviceId;
    else if ([...ui.device.options].some(option => option.value === current)) ui.device.value = current;
    return { inputs, sqDevice };
  }

  function escapeHtml(value) { const tag = document.createElement('span'); tag.textContent = value; return tag.innerHTML; }

  function closeAudio() {
    cancelAnimationFrame(state.frame);
    if (state.demoTimer) clearInterval(state.demoTimer);
    state.demoTimer = null;
    if (state.stream) state.stream.getTracks().forEach(track => track.stop());
    state.demoNodes.forEach(node => { try { node.stop?.(); node.disconnect?.(); } catch (_) {} });
    state.demoNodes = [];
    state.sourceNode?.disconnect();
    state.masterAnalyser?.disconnect();
    state.analyzers.forEach(analyser => analyser.disconnect());
    state.silentGain?.disconnect();
    state.context?.close();
    Object.assign(state, { context: null, stream: null, sourceNode: null, masterAnalyser: null, analyzers: [], data: [], frequencyData: null, silentGain: null, active: false, demo: false, deviceId: null });
  }

  function stopRoomMonitor() {
    cancelAnimationFrame(state.room.frame);
    state.room.stream?.getTracks().forEach(track => track.stop());
    state.room.analyser?.disconnect();
    state.room.context?.close();
    Object.assign(state.room, { context: null, stream: null, analyser: null, data: null, active: false, demo: false, demoStartedAt: 0, frame: null, rawDb: -96, samples: [] });
    ui.startRoom.textContent = 'Start room monitor';
    ui.calibrateRoom.disabled = true;
    ui.roomState.textContent = 'Not monitoring'; ui.roomState.className = 'room-state';
    ui.roomDb.textContent = '—'; ui.roomLeq.textContent = '—'; ui.roomPeak.textContent = '—'; ui.roomBar.style.width = '0%';
    ui.roomUnit.textContent = 'dBFS';
    ui.roomCalibration.textContent = 'Uncalibrated: showing microphone dBFS only.';
    document.querySelector('.room-reading')?.classList.remove('warning', 'danger');
  }

  function roomDisplayDb(rawDb) { return state.room.calibrationOffset === null ? rawDb : rawDb + state.room.calibrationOffset; }
  function roomValueText(value) { return value <= -95 ? '−∞' : `${Math.round(value)}`; }

  function renderRoomCalibration() {
    const calibrated = state.room.calibrationOffset !== null;
    ui.roomUnit.textContent = calibrated ? 'dB SPL*' : 'dBFS';
    ui.roomCalibration.textContent = calibrated ? 'Calibrated to the saved room-microphone reference. *Advisory measurement; verify with your SPL meter.' : 'Uncalibrated: showing microphone dBFS only.';
  }

  async function startRoomMonitor() {
    if (state.room.active || state.room.demo) { stopRoomMonitor(); return; }
    try {
      if (ui.roomDevice.disabled) {
        const permissionProbe = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        permissionProbe.getTracks().forEach(track => track.stop());
        await listDevices();
      }
      const deviceId = ui.roomDevice.value;
      if (!deviceId) throw new Error('Choose a room microphone first.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
      const context = new (window.AudioContext || window.webkitAudioContext)();
      await context.resume();
      const analyser = context.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = .65;
      const silentGain = context.createGain(); silentGain.gain.value = 0;
      context.createMediaStreamSource(stream).connect(analyser); analyser.connect(silentGain); silentGain.connect(context.destination);
      Object.assign(state.room, { context, stream, analyser, data: new Uint8Array(analyser.fftSize), active: true, demo: false, samples: [] });
      ui.startRoom.textContent = 'Stop room monitor'; ui.calibrateRoom.disabled = false; ui.roomState.textContent = 'Monitoring live'; ui.roomState.classList.add('live');
      renderRoomCalibration();
      updateRoomMonitor();
    } catch (error) {
      stopRoomMonitor();
      ui.roomState.textContent = 'Room input unavailable';
      setNotice(`<strong>Room monitor could not start.</strong> ${escapeHtml(error.message)}`, true);
    }
  }

  function updateRoomMonitor() {
    if (!state.room.active || !state.room.analyser) return;
    state.room.analyser.getByteTimeDomainData(state.room.data);
    state.room.rawDb = rmsDb(state.room.data);
    const level = roomDisplayDb(state.room.rawDb), now = performance.now();
    state.room.samples.push({ time: now, db: level });
    state.room.samples = state.room.samples.filter(sample => now - sample.time <= 60000);
    const energy = state.room.samples.reduce((sum, sample) => sum + Math.pow(10, sample.db / 10), 0) / Math.max(1, state.room.samples.length);
    const leq = 10 * Math.log10(energy); const peak = Math.max(...state.room.samples.map(sample => sample.db));
    const calibrated = state.room.calibrationOffset !== null, threshold = +ui.roomThreshold.value;
    ui.roomDb.textContent = roomValueText(level); ui.roomLeq.textContent = `${roomValueText(leq)} ${calibrated ? 'dB SPL' : 'dBFS'}`; ui.roomPeak.textContent = `${roomValueText(peak)} ${calibrated ? 'dB SPL' : 'dBFS'}`;
    ui.roomBar.style.width = `${Math.max(0, Math.min(100, calibrated ? (level - 55) / 55 * 100 : (level + 90) / 90 * 100))}%`;
    ui.roomBar.style.background = calibrated && level >= threshold ? 'var(--red)' : calibrated && level >= threshold - 8 ? 'var(--yellow)' : 'var(--teal)';
    ui.roomState.textContent = calibrated && level >= threshold ? 'Advisory threshold exceeded' : 'Monitoring live';
    ui.roomState.classList.toggle('live', !(calibrated && level >= threshold));
    state.room.frame = requestAnimationFrame(updateRoomMonitor);
  }

  function startDemoRoom() {
    Object.assign(state.room, { context: null, stream: null, analyser: null, data: null, active: false, demo: true, demoStartedAt: performance.now(), frame: null, rawDb: -96, samples: [] });
    ui.roomState.className = 'room-state live';
    ui.roomState.textContent = 'Demo room live';
    ui.roomDb.textContent = '—'; ui.roomLeq.textContent = '—'; ui.roomPeak.textContent = '—'; ui.roomBar.style.width = '0%';
    ui.roomUnit.textContent = 'dB SPL • DEMO';
    ui.roomCalibration.textContent = 'Simulated audience-area level for live-event training; not a microphone measurement.';
    document.querySelector('.room-reading')?.classList.remove('warning', 'danger');
  }

  function updateDemoRoom(now) {
    if (!state.room.demo) return;
    const elapsed = (now - state.room.demoStartedAt) / 1000, threshold = +ui.roomThreshold.value, scene = elapsed % 18;
    const musicBed = 77 + Math.sin(elapsed * .72) * 2.3 + Math.sin(elapsed * 2.5) * 1.5;
    const kick = Math.pow(Math.max(0, Math.sin(elapsed * Math.PI * 2)), 9) * 5.5;
    const crowd = Math.max(0, Math.sin(elapsed * .37 + .8)) * 3.2;
    const build = scene < 5 ? 0 : scene < 9 ? (scene - 5) * 2.3 : scene < 14 ? 17 + Math.sin(elapsed * 4.2) * 2.2 : 4;
    const level = Math.max(62, Math.min(104, musicBed + kick + crowd + build));
    state.room.samples.push({ time: now, db: level });
    state.room.samples = state.room.samples.filter(sample => now - sample.time <= 60000);
    const energy = state.room.samples.reduce((sum, sample) => sum + Math.pow(10, sample.db / 10), 0) / Math.max(1, state.room.samples.length);
    const leq = 10 * Math.log10(energy), peak = Math.max(...state.room.samples.map(sample => sample.db));
    const danger = level >= threshold, warning = !danger && level >= threshold - 8;
    ui.roomDb.textContent = roomValueText(level); ui.roomLeq.textContent = `${roomValueText(leq)} dB SPL`; ui.roomPeak.textContent = `${roomValueText(peak)} dB SPL`;
    ui.roomBar.style.width = `${Math.max(0, Math.min(100, (level - 55) / 55 * 100))}%`;
    ui.roomBar.style.background = danger ? 'var(--red)' : warning ? 'var(--yellow)' : 'var(--teal)';
    ui.roomState.className = `room-state ${danger ? 'danger' : warning ? 'warning' : 'live'}`;
    ui.roomState.textContent = danger ? 'Demo: advisory exceeded' : warning ? 'Demo: caution level' : 'Demo room live';
    document.querySelector('.room-reading')?.classList.toggle('warning', warning);
    document.querySelector('.room-reading')?.classList.toggle('danger', danger);
  }

  function openCalibration() {
    if (!state.room.active) return;
    ui.calibrationRaw.textContent = `Current microphone level: ${fmtDb(state.room.rawDb)}. Keep the reference sound stable while saving.`;
    ui.calibrationDialog.showModal();
  }

  function saveCalibration() {
    const reference = +ui.referenceSpl.value;
    if (!Number.isFinite(reference) || reference < 40 || reference > 120) return;
    state.room.calibrationOffset = reference - state.room.rawDb;
    localStorage.setItem('sqGuardianRoomCalibration', String(state.room.calibrationOffset));
    renderRoomCalibration(); ui.calibrationDialog.close();
    ui.roomState.textContent = 'Calibrated and monitoring'; ui.roomState.classList.add('live');
  }

  function updateShowImportUi(summary = null) {
    if (!summary) {
      ui.showImportState.textContent = 'No file loaded'; ui.showImportState.classList.remove('ready');
      ui.showImportResults.innerHTML = '<div><span class="label">SOURCE</span><strong>—</strong></div><div><span class="label">CHANNELS</span><strong>—</strong></div><div><span class="label">DATA LOADED</span><strong>Awaiting file</strong></div>';
      ui.channelProfileList.textContent = 'No show backup or session loaded.';
      return;
    }
    const total = summary.channelCount || 0;
    const isRpp = /rpp/i.test(summary.source || '');
    const dataLoaded = isRpp ? 'Track names only' : `${summary.fileCount} files scanned`;
    ui.showImportState.textContent = `Loaded ${summary.folder}`; ui.showImportState.classList.add('ready');
    ui.showImportResults.innerHTML = `<div><span class="label">SOURCE</span><strong>${escapeHtml(summary.folder)}</strong></div><div><span class="label">CHANNELS</span><strong>${total ? `${total} ch` : 'Manual count'}</strong></div><div><span class="label">DATA LOADED</span><strong>${escapeHtml(dataLoaded)}</strong></div>`;
    ui.channelProfileList.innerHTML = total
      ? summary.channelMap.map((name, i) => name ? `<span class="channel-profile-chip">${i + 1}: ${escapeHtml(name)}</span>` : '').join('')
      : 'No trustworthy numbered channel names detected in this SQ backup. Select channel count manually.';
  }

  function extractChannelMap(strings) {
    const map = Array(48).fill('');
    const patterns = [
      /^(?:ch(?:annel)?|input|in)\s*(\d{1,2})\s*[:=\-|]\s*(.{2,})$/i,
      /^(?:ch(?:annel)?|input|in)\s*(\d{1,2})\s+(.{2,})$/i,
      /^(\d{1,2})\s*[-.:]\s*(.{2,})$/
    ];
    for (const text of strings) {
      for (const pattern of patterns) {
        const match = text.match(pattern);
        if (!match) continue;
        const number = +match[1], name = match[2].trim().replace(/\s+/g, ' ');
        if (number >= 1 && number <= 48 && /^[\w .()\-/]+$/.test(name) && name.length <= 36) map[number - 1] = name;
        break;
      }
    }
    const highestNamed = map.reduce((highest, name, index) => name ? index + 1 : highest, 0);
    return { channelMap: highestNamed ? map.slice(0, highestNamed) : [], channelCount: highestNamed };
  }

  function asciiStrings(buffer) {
    const bytes = new Uint8Array(buffer); let current = '', strings = [];
    for (const byte of bytes) {
      if (byte >= 32 && byte <= 126) current += String.fromCharCode(byte);
      else { if (current.length >= 5) strings.push(current.trim()); current = ''; }
    }
    if (current.length >= 5) strings.push(current.trim());
    return strings;
  }

  async function inspectShowFolder(files) {
    const paths = files.map(file => file.webkitRelativePath || file.name);
    const folderNames = new Set(paths.map(path => path.split('/').slice(0, -1).join('/')).filter(Boolean));
    const match = paths.join('\n').match(/(?:^|\/)(SHOW[^/\\]+)(?:\/|$)/i);
    const folder = match?.[1] || paths[0]?.split('/')[0] || 'Selected folder';
    const candidates = files.filter(file => file.size > 0 && file.size <= 4_000_000).slice(0, 40);
    const allStrings = [];
    for (const file of candidates) {
      try { allStrings.push(...asciiStrings(await file.slice(0, 262144).arrayBuffer())); } catch (_) { /* Skip unreadable file. */ }
    }
    const labels = [...new Set(allStrings.filter(text => /^[\w .,:()=|\-\/]{5,70}$/.test(text) && /[A-Za-z]/.test(text)))].slice(0, 80);
    const sceneTerms = labels.filter(text => /scene|show|snapshot/i.test(text));
    const patchTerms = labels.filter(text => /usb|patch|route|input|output|direct/i.test(text));
    const context = sceneTerms.length || patchTerms.length ? `${sceneTerms.length ? `${sceneTerms.length} scene-like` : ''}${sceneTerms.length && patchTerms.length ? '; ' : ''}${patchTerms.length ? `${patchTerms.length} patch-like` : ''} labels found` : 'Manifest captured; no authoritative binary parse';
    return { source: 'SQ show folder', folder, fileCount: files.length, folderCount: folderNames.size || 1, labelCount: labels.length, labels, context, ...extractChannelMap(labels), importedAt: new Date().toISOString() };
  }

  async function importShowFolder(event) {
    const files = [...event.target.files];
    if (!files.length) return;
    ui.showImportState.textContent = 'Inspecting selected show backup…';
    try {
      const summary = await inspectShowFolder(files);
      state.showImport = summary;
      state.channelNames = summary.channelMap || [];
      if (summary.channelCount && ui.channels) {
        ui.channels.value = 'auto';
        if (state.active) state.demo ? startDemo() : startLive(state.deviceId);
        else renderMeters(requestedChannelCount());
      }
      localStorage.setItem('sqGuardianShowManifest', JSON.stringify(summary));
      window.dispatchEvent(new CustomEvent('sq6:labels-imported', { detail: { source: summary.folder, names: summary.channelMap || [], count: summary.channelCount || 0 } }));
      updateShowImportUi(summary);
      setNotice(`<strong>Show backup imported locally.</strong> ${escapeHtml(summary.folder)} contains ${summary.fileCount} files.${summary.channelCount ? ` A ${summary.channelCount}-channel named profile is available in Auto from show.` : ''} Review the manifest and confirm the live SQ USB patch before monitoring.`, false);
    } catch (error) {
      updateShowImportUi();
      setNotice(`<strong>Show import could not be inspected.</strong> ${escapeHtml(error.message)}`, true);
    }
  }

  function parseRppTracks(text) {
    const tracks = []; let current = null; let depth = 0;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^<TRACK(?:\s|$)/.test(line)) {
        current = { name: '' };
        tracks.push(current);
        depth = 1;
        continue;
      }
      if (!current) continue;
      if (line.startsWith('<')) { depth += 1; continue; }
      if (line === '>') {
        depth -= 1;
        if (depth <= 0) { current = null; depth = 0; }
        continue;
      }
      if (depth !== 1 || current.name) continue;
      const quoted = line.match(/^NAME\s+"((?:\\.|[^"])*)"/);
      if (quoted) {
        current.name = quoted[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
        continue;
      }
      const unquoted = line.match(/^NAME\s+(.+)$/);
      if (unquoted) current.name = unquoted[1].trim();
    }
    return tracks;
  }

  async function importRppFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    ui.showImportState.textContent = 'Reading Reaper project…';
    try {
      const text = await file.text();
      if (!/^<REAPER_PROJECT(?:\s|$)/m.test(text)) throw new Error('The selected file does not appear to be a Reaper RPP project.');
      const tracks = parseRppTracks(text);
      if (!tracks.length) throw new Error('No Reaper track blocks were found.');
      const channelMap = tracks.slice(0, 64).map((track, index) => track.name || `Track ${index + 1}`);
      const summary = { source: 'Reaper RPP', folder: file.name, fileCount: 1, folderCount: 1, labelCount: channelMap.length, labels: channelMap, channelMap, channelCount: channelMap.length, context: `Reaper track-order profile: ${tracks.length} tracks found; first ${channelMap.length} loaded`, importedAt: new Date().toISOString() };
      state.showImport = summary; state.channelNames = summary.channelMap; ui.channels.value = 'auto';
      if (state.active) state.demo ? startDemo() : startLive(state.deviceId); else renderMeters(requestedChannelCount());
      localStorage.setItem('sqGuardianShowManifest', JSON.stringify(summary));
      window.dispatchEvent(new CustomEvent('sq6:labels-imported', { detail: { source: summary.folder, names: summary.channelMap || [], count: summary.channelCount || 0 } }));
      window.dispatchEvent(new CustomEvent('sq6:labels-imported', { detail: { source: summary.folder, names: summary.channelMap || [], count: summary.channelCount || 0 } }));
      updateShowImportUi(summary);
      setNotice(`<strong>Reaper project imported locally.</strong> ${channelMap.length} track names are now mapped in order to Guardian channels 1–${channelMap.length}. Confirm the matching live SQ USB patch before using correction controls.`, false);
    } catch (error) {
      updateShowImportUi(state.showImport);
      setNotice(`<strong>Reaper import could not be used.</strong> ${escapeHtml(error.message)}`, true);
    }
  }

  function clearShowImport() {
    state.showImport = null; state.channelNames = []; if (ui.showFolderInput) ui.showFolderInput.value = ''; if (ui.rppFileInput) ui.rppFileInput.value = ''; localStorage.removeItem('sqGuardianShowManifest'); window.dispatchEvent(new CustomEvent('sq6:labels-imported', { detail: { source: '', names: [], count: 0, reset: true } })); updateShowImportUi();
    if (ui.channels.value === 'auto') { ui.channels.value = '8'; renderMeters(8); }
  }

  function isMidiConnected() { return Boolean(state.midi.output && state.midi.output.state === 'connected'); }

  function updateMidiUi(message) {
    const connected = isMidiConnected();
    ui.midiStatus?.classList.toggle('connected', connected);
    if (ui.midiStatus) if (ui.midiStatus) ui.midiStatus.textContent = message || (connected ? `Connected: ${state.midi.output.name}` : 'MIDI control not connected');
    if (ui.manualTrim) ui.manualTrim.disabled = !connected;
    if (ui.autoProtect) if (ui.autoProtect) ui.autoProtect.disabled = !connected || !ui.lrConfirm?.checked;
    if (!connected && ui.autoProtect) ui.autoProtect.checked = false;
  }

  function logControl(message) { if (ui.actionLog) if (ui.actionLog) ui.actionLog.textContent = `${stamp()} — ${message}`; }

  async function connectMidi() {
    if (!navigator.requestMIDIAccess) {
      updateMidiUi('Web MIDI is unavailable in this browser');
      logControl('Console control unavailable: use a current Chromium-based browser on Windows.');
      return;
    }
    try {
      state.midi.access = await navigator.requestMIDIAccess({ sysex: false });
      const outputs = [...state.midi.access.outputs.values()];
      state.midi.output = outputs.find(output => /allen\s*&?\s*heath|\bsq\b/i.test(output.name)) || outputs[0] || null;
      state.midi.access.onstatechange = () => {
        const refreshed = [...state.midi.access.outputs.values()];
        state.midi.output = refreshed.find(output => /allen\s*&?\s*heath|\bsq\b/i.test(output.name)) || refreshed[0] || null;
        updateMidiUi();
      };
      if (!state.midi.output) throw new Error('No MIDI output device is available.');
      await state.midi.output.open();
      updateMidiUi();
      logControl('SQ MIDI output connected. Engineer-approved mode is active; auto-protect remains off.');
    } catch (error) {
      state.midi.output = null;
      updateMidiUi('SQ MIDI connection failed');
      logControl(`MIDI connection failed: ${error.message}`);
    }
  }

  function sendRelativeFaderTrim(channelIndex, reason) {
    if (!isMidiConnected()) { logControl('No correction sent: connect the SQ MIDI output first.'); return false; }
    if (channelIndex < 0 || channelIndex >= state.analyzers.length) return false;
    if (state.midi.trims[channelIndex] >= 3) { logControl(`No correction sent: CH ${channelIndex + 1} has reached its 3 dB incident limit.`); return false; }
    const midiStatus = 0xB0 + (+(ui.midiChannel?.value || 1) - 1);
    // SQ MIDI NRPN: Input channel n -> LR level is address MSB 0x40, LSB n-1.
    // CC 97 value 0 is a single negative relative step (1 dB) on that parameter.
    state.midi.output.send([midiStatus, 99, 0x40]);
    state.midi.output.send([midiStatus, 98, channelIndex]);
    state.midi.output.send([midiStatus, 97, 0x00]);
    state.midi.trims[channelIndex] += 1;
    state.midi.lastTrimAt[channelIndex] = performance.now();
    logControl(`${reason}: sent −1 dB trim to SQ Input ${channelIndex + 1} → LR (${state.midi.trims[channelIndex]} of 3 dB incident limit).`);
    return true;
  }

  function maybeAutoProtect() {
    if (!ui.autoProtect?.checked || !ui.lrConfirm?.checked || !isMidiConnected() || !state.active || state.demo) return;
    const { clip } = thresholds();
    const loudest = state.levels.reduce((best, level, index) => level > state.levels[best] ? index : best, 0);
    const clipAlarm = state.alarms.get(`clip-${loudest}`);
    if (state.levels[loudest] < clip || !clipAlarm?.raised || performance.now() - state.midi.lastTrimAt[loudest] < 5000) return;
    if (sendRelativeFaderTrim(loudest, 'Auto-protect hard-clip response')) {
      setNotice(`<strong>Auto-protect applied a guarded correction.</strong> SQ Input ${loudest + 1} → LR was trimmed 1 dB. Confirm the result by listening and correct source/preamp clipping at the console.`, true);
    }
  }

  function configureGraph(source, requestedChannels) {
    const context = state.context;
    const analyzedChannels = Math.min(requestedChannels, browserAnalysisLimit);
    state.sourceNode = source;
    state.masterAnalyser = context.createAnalyser();
    state.masterAnalyser.fftSize = 4096;
    state.masterAnalyser.smoothingTimeConstant = .72;
    state.masterAnalyser.minDecibels = -96;
    state.masterAnalyser.maxDecibels = 0;
    state.frequencyData = new Float32Array(state.masterAnalyser.frequencyBinCount);
    state.silentGain = context.createGain();
    state.silentGain.gain.value = 0;
    source.connect(state.masterAnalyser);
    state.masterAnalyser.connect(state.silentGain);
    state.silentGain.connect(context.destination);

    const splitter = context.createChannelSplitter(analyzedChannels);
    source.connect(splitter);
    state.analyzers = Array.from({ length: analyzedChannels }, (_, index) => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = .55;
      splitter.connect(analyser, index);
      analyser.connect(state.silentGain);
      return analyser;
    });
    state.data = state.analyzers.map(analyser => new Uint8Array(analyser.fftSize));
    renderMeters(requestedChannels);
  }

  async function requestInput(deviceId, requestedChannels) {
    return navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId ? { exact: deviceId } : undefined, channelCount: { ideal: requestedChannels }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false
    });
  }

  async function startLive(preferredDeviceId = null, automatic = false) {
    if (state.connecting) return;
    state.connecting = true;
    const requestedChannels = requestedChannelCount();
    closeAudio();
    try {
      let deviceId = preferredDeviceId || (ui.device.disabled ? null : ui.device.value);
      // Browser privacy rules hide device labels until this one-time permission prompt is approved.
      if (!deviceId) {
        const permissionProbe = await requestInput(null, requestedChannels);
        permissionProbe.getTracks().forEach(track => track.stop());
        const devices = await listDevices();
        if (!devices?.sqDevice) {
          setNotice('<strong>SQ6 USB input was not detected.</strong> Confirm the console and USB-B cable are connected. If Windows uses a different device name, select it from the input list and choose Enable SQ auto-detect again.', true);
          state.connecting = false;
          return;
        }
        deviceId = devices.sqDevice.deviceId;
      }
      const stream = await requestInput(deviceId, requestedChannels);
      state.context = new (window.AudioContext || window.webkitAudioContext)();
      await state.context.resume();
      state.stream = stream;
      const track = stream.getAudioTracks()[0];
      const settings = track.getSettings();
      configureGraph(state.context.createMediaStreamSource(stream), requestedChannels);
      state.active = true;
      state.demo = false;
      state.deviceId = deviceId;
      state.requestedChannels = requestedChannels;
      const inputName = ui.device.options[ui.device.selectedIndex]?.text || track.label || 'Windows audio input';
      ui.source.textContent = inputName;
      const captureNote = requestedChannels > browserAnalysisLimit ? ` · profile ${requestedChannels} ch (browser analyzes first ${browserAnalysisLimit})` : '';
      ui.stream.textContent = `${settings.channelCount || requestedChannels} ch · ${Math.round(settings.sampleRate || state.context.sampleRate)} Hz${captureNote}`;
      ui.start.textContent = 'Stop monitoring';
      ui.demo.textContent = 'Run demo signal';
      updateState('live');
      setNotice(`<strong>${automatic ? 'SQ6 detected and monitoring started.' : 'Live monitor active.'}</strong> SQ Guardian is listening only.${requestedChannels > browserAnalysisLimit ? ` The 48-channel profile is displayed, but this browser capture path analyzes channels 1–${browserAnalysisLimit}; use a native ASIO capture bridge for live analysis of channels ${browserAnalysisLimit + 1}–${requestedChannels}.` : ' Mark a source channel “Expected” when silence should be reported.'}`);
      await listDevices();
      state.connecting = false;
      animate();
    } catch (error) {
      closeAudio();
      state.connecting = false;
      ui.start.textContent = 'Enable SQ auto-detect';
      updateState('standby');
      setNotice(`<strong>Could not start input monitoring.</strong> ${escapeHtml(error.name === 'NotAllowedError' ? 'Allow microphone/input access for localhost, then try again.' : error.message)}`, true);
    }
  }

  async function startDemo() {
    closeAudio();
    if (state.room.active || state.room.demo) stopRoomMonitor();
    const requestedChannels = requestedChannelCount();
    state.context = new (window.AudioContext || window.webkitAudioContext)();
    await state.context.resume();
    const demoChannels = Math.min(requestedChannels, browserAnalysisLimit);
    const merger = state.context.createChannelMerger(demoChannels);
    const now = state.context.currentTime, channels = [];
    const remember = node => { state.demoNodes.push(node); return node; };
    const addTone = (channel, frequency, type, level, detune = 0) => {
      if (!channels[channel]) return;
      const oscillator = remember(state.context.createOscillator()), gain = remember(state.context.createGain());
      oscillator.type = type; oscillator.frequency.value = frequency; oscillator.detune.value = detune; gain.gain.value = level;
      oscillator.connect(gain).connect(channels[channel]); oscillator.start(now);
    };
    const addMotion = (channel, frequency, depth) => {
      if (!channels[channel]) return;
      const lfo = remember(state.context.createOscillator()), amount = remember(state.context.createGain());
      lfo.type = 'sine'; lfo.frequency.value = frequency; amount.gain.value = depth;
      lfo.connect(amount).connect(channels[channel].gain); lfo.start(now);
    };
    const addNoise = (channel, level) => {
      if (!channels[channel]) return;
      const buffer = state.context.createBuffer(1, state.context.sampleRate * 2, state.context.sampleRate), samples = buffer.getChannelData(0);
      for (let index = 0; index < samples.length; index++) samples[index] = Math.random() * 2 - 1;
      const source = remember(state.context.createBufferSource()), gain = remember(state.context.createGain());
      source.buffer = buffer; source.loop = true; gain.gain.value = level; source.connect(gain).connect(channels[channel]); source.start(now);
    };
    for (let index = 0; index < demoChannels; index++) {
      const bus = remember(state.context.createGain());
      bus.gain.value = index === 1 ? .56 : index === 4 ? .006 : .12 + (index % 3) * .035;
      bus.connect(merger, 0, index); channels.push(bus);
    }

    // Moving band sources make the demo behave like an active stage, not a static test tone.
    addTone(0, 58, 'sine', .68); addTone(0, 94, 'sine', .16);                    // Kick
    addTone(1, 185, 'sawtooth', .50); addTone(1, 370, 'sine', .18, 7); addMotion(1, .23, .16); // Vocal
    addTone(2, 74, 'sawtooth', .52); addTone(2, 148, 'sine', .18); addMotion(2, 1.9, .075);     // Bass
    addTone(3, 196, 'triangle', .34); addTone(3, 294, 'triangle', .18, -6); addTone(3, 392, 'sine', .11); addMotion(3, .68, .10); // Guitar
    addTone(4, 261.6, 'sine', .42); addTone(4, 329.6, 'sine', .26); addTone(4, 392, 'sine', .20); addMotion(4, .12, .004); // Quiet keys
    addNoise(5, .07); addTone(5, 480, 'sine', .055); addMotion(5, .38, .045);    // Crowd / ambience
    addNoise(6, .20); addTone(6, 210, 'triangle', .15);                            // Snare
    addNoise(7, .045); addTone(7, 620, 'sine', .065); addMotion(7, 2.4, .028);    // Overheads
    for (let index = 8; index < demoChannels; index++) { addTone(index, 110 + index * 43, index % 2 ? 'triangle' : 'sine', .22); addMotion(index, .35 + (index % 4) * .17, .065); }

    const pulse = (channel, level, duration) => {
      if (!channels[channel]) return;
      const time = state.context.currentTime, parameter = channels[channel].gain;
      parameter.cancelScheduledValues(time); parameter.setValueAtTime(Math.max(.002, parameter.value), time);
      parameter.linearRampToValueAtTime(level, time + .012); parameter.exponentialRampToValueAtTime(Math.max(.002, level * .35), time + duration);
    };
    let lastSixteenth = -1;
    state.demoTimer = setInterval(() => {
      const sixteenth = Math.floor((state.context.currentTime - now) * 8);
      if (sixteenth === lastSixteenth) return;
      lastSixteenth = sixteenth;
      const beat = sixteenth % 8, bar = Math.floor(sixteenth / 32) % 4;
      if (beat === 0 || beat === 4 || (beat === 6 && bar % 2)) pulse(0, .68, .17);
      if (beat === 2 || beat === 6) pulse(6, .36, .08);
      if (beat % 2 === 0) pulse(2, .28 + (beat === 0 ? .12 : 0), .13);
      if (beat === 1 || beat === 5) pulse(3, .26, .10);
      if (beat === 0 || beat === 3 || beat === 5) pulse(1, .70 - (bar === 3 ? .12 : 0), .19);
      if (beat === 7) pulse(5, .19, .12);
    }, 35);
    configureGraph(merger, requestedChannels);
    state.active = true;
    state.demo = true;
    state.requestedChannels = requestedChannels;
    ui.source.textContent = 'Internal live-event simulation';
    ui.stream.textContent = `${demoChannels} ch demo${requestedChannels > browserAnalysisLimit ? ` · ${requestedChannels} ch profile` : ''} · ${state.context.sampleRate} Hz`;
    ui.start.textContent = 'Enable SQ auto-detect';
    ui.demo.textContent = 'Stop demo';
    updateState('demo');
    startDemoRoom();
    setNotice('<strong>Live-event demo active.</strong> A simulated band moves through kick, vocal, bass, guitar, keys, crowd, snare, and overhead activity. CH 2 runs hot and CH 5 remains intentionally quiet so you can validate warnings and suggested actions.');
    animate();
  }

  function stop() {
    closeAudio();
    if (state.room.demo) stopRoomMonitor();
    ui.source.textContent = 'Not connected'; ui.stream.textContent = '—'; ui.masterPeak.textContent = '— dBFS'; ui.headroomValue.textContent = '—';
    ui.headroomBar.style.width = '0%'; ui.start.textContent = 'Start monitoring'; ui.demo.textContent = 'Run demo signal';
    state.alarms.clear(); state.midi.trims.fill(0); state.midi.lastClipAt.fill(0); refreshActiveAlert(); updateState('standby');
    setNotice('<strong>Auto-detect is ready.</strong> Plug in the SQ6 USB-B cable. The next detected SQ input will start automatically after input access has been approved once.');
  }

  function rmsDb(buffer) {
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) { const sample = (buffer[i] - 128) / 128; sum += sample * sample; }
    return db(Math.sqrt(sum / buffer.length));
  }

  function updateMeter(index, level, now) {
    state.levels[index] = level;
    const fill = Math.max(0, Math.min(100, (level + 60) / 60 * 100));
    if (level >= state.peaks[index] || now - state.peakTimes[index] > 2000) { state.peaks[index] = level; state.peakTimes[index] = now; }
    const peakFill = Math.max(0, Math.min(100, (state.peaks[index] + 60) / 60 * 100));
    const meterEl = $('meter-' + index);
    meterEl.style.setProperty('--level', `${fill}%`);
    meterEl.style.setProperty('--peak', `${peakFill}%`);
    $('db-' + index).textContent = fmtDb(level);
    const meter = $('meter-' + index); const { clip, hot, quiet } = thresholds();
    meter.classList.toggle('hot', level > hot); meter.classList.toggle('clip', level > clip);
    const channel = index + 1; const expected = $('expect-' + index).checked;
    checkAlarm(`clip-${index}`, level >= clip, 100, 'danger', `CH ${channel} is clipping (${fmtDb(level)})`, 'Reduce the SQ preamp gain or source output now. If the source is already low, engage its pad or lower its output trim.');
    if (level >= clip) state.midi.lastClipAt[index] = now;
    else if (state.midi.trims[index] > 0 && state.midi.lastClipAt[index] > 0 && now - state.midi.lastClipAt[index] >= clipResetCooldownMs) {
      state.midi.trims[index] = 0;
      state.midi.lastClipAt[index] = 0;
    }
    checkAlarm(`hot-${index}`, level >= hot && level < clip, 700, 'warning', `CH ${channel} has low headroom (${fmtDb(level)})`, 'Trim this channel 3–6 dB at the source or SQ preamp. Keep the channel fader near unity when possible.');
    checkAlarm(`quiet-${index}`, expected && level <= quiet, 8000, 'warning', `CH ${channel} is unexpectedly quiet (${fmtDb(level)})`, 'Check the source, phantom power/pad, cable or wireless link, and SQ routing/mute. Clear “Expected” if this channel is intentionally idle.');
  }

  function drawSpectrum() {
    const canvas = ui.canvas, parent = canvas.parentElement, rect = parent.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1, width = Math.floor(rect.width * ratio), height = Math.floor(rect.height * ratio);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const ctx = canvas.getContext('2d'); ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const w = rect.width, h = rect.height, top = 18, bottom = h - 18, plotHeight = bottom - top;
    ctx.clearRect(0, 0, w, h);

    // Dark glass viewport with a low-key radial glow behind the live analysis.
    const backdrop = ctx.createRadialGradient(w * .5, h * .52, 8, w * .5, h * .52, Math.max(w, h) * .7);
    backdrop.addColorStop(0, 'rgba(26,104,170,.23)');
    backdrop.addColorStop(.58, 'rgba(11,35,67,.20)');
    backdrop.addColorStop(1, 'rgba(5,15,30,.06)');
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let level = -90; level <= 0; level += 15) {
      const y = top + ((0 - level) / 90) * plotHeight;
      ctx.strokeStyle = level === -6 ? 'rgba(255,191,72,.46)' : 'rgba(100,197,255,.15)';
      ctx.lineWidth = level === -6 ? 1.3 : 1;
      ctx.beginPath(); ctx.moveTo(24, y); ctx.lineTo(w - 5, y); ctx.stroke();
      ctx.fillStyle = level === -6 ? 'rgba(255,207,120,.82)' : 'rgba(158,203,230,.55)';
      ctx.font = '10px "Segoe UI", sans-serif';
      ctx.fillText(level === 0 ? '0' : level, 1, Math.max(11, y - 3));
    }
    const columnWidth = (w - 28) / centres.length;
    for (let index = 0; index <= centres.length; index += 3) {
      const x = 26 + index * columnWidth;
      ctx.strokeStyle = 'rgba(91,172,231,.075)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    }
    ctx.restore();

    const barWidth = (w - 28) / centres.length;
    const points = [];
    centres.forEach((frequency, i) => {
      const bin = Math.round(frequency / (state.context.sampleRate / state.masterAnalyser.fftSize));
      const around = [bin - 1, bin, bin + 1].filter(n => n >= 0 && n < state.frequencyData.length);
      const value = around.reduce((max, n) => Math.max(max, state.frequencyData[n]), -96);
      state.lastSpectrum[i] += (value - state.lastSpectrum[i]) * .28;
      const y = top + ((0 - state.lastSpectrum[i]) / 90) * plotHeight;
      const x = 28 + i * barWidth + 1.5, safeY = Math.max(top, y), barH = Math.max(2, bottom - safeY), barW = Math.max(2, barWidth - 3.5);
      const gradient = ctx.createLinearGradient(0, bottom, 0, safeY);
      gradient.addColorStop(0, '#2854e9');
      gradient.addColorStop(.43, '#1998ef');
      gradient.addColorStop(.7, '#11e0d8');
      gradient.addColorStop(.87, '#ffc34d');
      gradient.addColorStop(1, '#ff5b77');
      ctx.save();
      ctx.shadowColor = state.lastSpectrum[i] > -18 ? 'rgba(255,174,65,.62)' : 'rgba(16,223,235,.52)';
      ctx.shadowBlur = state.lastSpectrum[i] > -18 ? 12 : 8;
      ctx.fillStyle = gradient;
      ctx.beginPath(); ctx.roundRect(x, bottom - barH, barW, barH, Math.min(4, barW / 2)); ctx.fill();
      ctx.restore();

      // Fine cap makes peaks easy to read while the luminosity keeps the display feeling alive.
      ctx.fillStyle = state.lastSpectrum[i] > -6 ? '#fff2d3' : '#bdffff';
      ctx.fillRect(x + 1, bottom - barH, Math.max(1, barW - 2), 1.5);
      points.push({ x: x + barW / 2, y: safeY });
    });

    // A softly glowing trace ties the 31 bands together like an RTA flight path.
    if (points.length) {
      ctx.save();
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(80,239,255,.8)'; ctx.shadowBlur = 15;
      ctx.strokeStyle = 'rgba(151,253,255,.8)'; ctx.lineWidth = 1.35;
      ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
      for (let index = 1; index < points.length; index++) {
        const previous = points[index - 1], point = points[index];
        ctx.quadraticCurveTo(previous.x, previous.y, (previous.x + point.x) / 2, (previous.y + point.y) / 2);
      }
      ctx.lineTo(points.at(-1).x, points.at(-1).y); ctx.stroke();
      ctx.restore();
    }

    ctx.fillStyle = 'rgba(151,220,250,.55)'; ctx.font = '600 9px "Segoe UI", sans-serif';
    ctx.fillText('LIVE RTA', 30, top - 7);
    ctx.fillStyle = 'rgba(16,223,235,.62)'; ctx.fillText('31 BAND', Math.max(88, w - 69), top - 7);
  }

  function setCoachCard(card, level, stateLabel, title, detail) {
    card.className = `coach-card ${level}`;
    card.innerHTML = `<span class="coach-state">${stateLabel}</span><h3>${title}</h3><p>${detail}</p>`;
  }

  function averageBand(minHz, maxHz) {
    const items = state.lastSpectrum.filter((_, index) => centres[index] >= minHz && centres[index] <= maxHz);
    return items.reduce((sum, item) => sum + item, 0) / Math.max(items.length, 1);
  }

  function updateMixCoach(masterLevel) {
    const now = performance.now();
    const profileCopy = {
      speech: 'Prioritize speech intelligibility. Use high-pass filters thoughtfully on vocal channels, keep unused microphones closed, and preserve feedback margin.',
      music: 'Protect transient headroom. Balance at safe input levels before using EQ or compression to shape the mix.',
      hybrid: 'Balance intelligibility and impact. Keep vocal cues clear without sacrificing musical transient headroom.'
    };
    ui.profileHint.textContent = profileCopy[ui.profile.value];

    if (masterLevel <= -30) setCoachCard(ui.coachGain, '', 'LOW SIGNAL', 'Gain structure', 'The monitored feed is very low. Verify USB direct-out routing and source activity before adding gain.');
    else if (masterLevel > -6) setCoachCard(ui.coachGain, 'danger', 'HEADROOM LOW', 'Gain structure', 'Peak exceeds the conservative -5 to -6 dBFS headroom target (MMCSB p.51-52). Trim preamp/source level before using faders or PEQ.');
    else if (masterLevel >= -18) setCoachCard(ui.coachGain, '', 'HEALTHY', 'Gain structure', 'Peak headroom is usable. Keep faders near a practical working position and avoid solving level problems with excessive EQ boost.');
    else setCoachCard(ui.coachGain, '', 'CHECK', 'Gain structure', 'Signal is present with generous headroom. Set input gain for the loudest expected performance moments, not rehearsal averages.');

    const low = averageBand(20, 100), mids = averageBand(250, 1000);
    const rumble = low > mids + 10 && masterLevel > -42;
    if (rumble) { if (!state.coach.rumbleSince) state.coach.rumbleSince = now; } else state.coach.rumbleSince = 0;
    if (state.coach.rumbleSince && now - state.coach.rumbleSince > 1800) {
      setCoachCard(ui.coachLow, 'warning', 'LISTEN', 'Low-frequency buildup', 'Low-band energy is dominant. High-pass non-bass sources below 100 Hz and cut 200-400 Hz mud on competing tracks rather than cutting Main LR (MMCSB p.7, p.21, p.56).');
    } else setCoachCard(ui.coachLow, '', 'STABLE', 'Low-frequency buildup', 'No sustained low-band dominance detected. Use source-appropriate HPFs and judge changes in the room, not only on the display.');

    let best = { index: -1, difference: -Infinity };
    for (let index = 2; index < state.lastSpectrum.length - 2; index++) {
      const neighbours = (state.lastSpectrum[index - 1] + state.lastSpectrum[index + 1]) / 2;
      const difference = state.lastSpectrum[index] - neighbours;
      if (difference > best.difference) best = { index, difference };
    }
    const narrowPeak = best.index >= 0 && best.difference > 12 && state.lastSpectrum[best.index] > -30;
    if (narrowPeak && best.index === state.coach.feedbackBand) {
      if (!state.coach.feedbackSince) state.coach.feedbackSince = now;
    } else { state.coach.feedbackSince = 0; state.coach.feedbackBand = narrowPeak ? best.index : -1; }
    if (state.coach.feedbackSince && now - state.coach.feedbackSince > 1800) {
      const frequency = Math.round(centres[best.index]);
      setCoachCard(ui.coachFeedback, 'warning', 'POSSIBLE RING', 'Feedback risk', `A persistent narrow peak near ${frequency >= 1000 ? `${(frequency / 1000).toFixed(1)} kHz` : `${frequency} Hz`} detected. Confirm audibly; reduce feedback path first, then apply a narrow surgical PEQ cut (high Q) without altering overall tone (MMCSB p.9, p.21, p.56).`);
    } else setCoachCard(ui.coachFeedback, '', 'STABLE', 'Feedback risk', 'No persistent narrow peak detected. Keep loudspeakers out of microphone pickup patterns and minimize open microphones.');
  }

  function renderSetupStep() {
    document.querySelectorAll('.setup-step').forEach((step, index) => step.classList.toggle('active', index === state.setupStep));
    if (ui.setupProgress) ui.setupProgress.style.width = `${(state.setupStep + 1) * 20}%`;
    if (ui.setupCount) ui.setupCount.textContent = `Step ${state.setupStep + 1} of 5`;
    if (ui.setupBack) ui.setupBack.disabled = state.setupStep === 0;
    if (ui.setupNext) ui.setupNext.textContent = state.setupStep === 4 ? 'Finish' : 'Next';
  }

  function openSetupGuide() {
    state.setupStep = 0;
    renderSetupStep();
    ui.setupDialog.showModal();
  }

  function animate() {
    if (!state.active || !state.masterAnalyser) return;
    const now = performance.now(); let maxLevel = -96;
    state.analyzers.forEach((analyser, index) => { analyser.getByteTimeDomainData(state.data[index]); const level = rmsDb(state.data[index]); maxLevel = Math.max(maxLevel, level); updateMeter(index, level, now); });
    state.masterAnalyser.getFloatFrequencyData(state.frequencyData); drawSpectrum();
    if (state.demo) updateDemoRoom(now);
    const headroom = Math.max(0, -maxLevel); ui.masterPeak.textContent = fmtDb(maxLevel); ui.headroomValue.textContent = `${Math.round(headroom)} dB`;
    ui.headroomBar.style.width = `${Math.min(100, headroom / 24 * 100)}%`;
    ui.headroomBar.style.background = maxLevel >= +ui.clip.value ? 'var(--red)' : maxLevel >= +ui.hot.value ? 'var(--yellow)' : 'var(--green)';
    refreshActiveAlert();
    updateMixCoach(maxLevel);
    maybeAutoProtect();
    state.frame = requestAnimationFrame(animate);
  }

  function wireThreshold(input, output) { input.addEventListener('input', () => output.textContent = `${input.value} dBFS`); }
  wireThreshold(ui.clip, ui.clipOutput); wireThreshold(ui.hot, ui.hotOutput); wireThreshold(ui.quiet, ui.quietOutput);
  ui.start.addEventListener('click', () => state.active ? stop() : startLive());
  ui.demo.addEventListener('click', () => state.demo ? stop() : startDemo());
  ui.refresh.addEventListener('click', () => listDevices().catch(() => setNotice('<strong>Unable to refresh inputs.</strong> Start monitoring once and allow device access, then try again.', true)));
  ui.channels.addEventListener('change', () => { if (state.active) state.demo ? startDemo() : startLive(state.deviceId); else renderMeters(requestedChannelCount()); });
  ui.device.addEventListener('change', () => { if (state.active && !state.demo) startLive(ui.device.value); });
  ui.clearAlerts.addEventListener('click', () => { state.history = []; renderAlertHistory(); });
  ui.profile.addEventListener('change', () => updateMixCoach(-96));
  ui.connectMidi?.addEventListener('click', connectMidi);
  ui.lrConfirm?.addEventListener('change', () => {
    if (ui.autoProtect) if (ui.autoProtect) ui.autoProtect.disabled = !isMidiConnected() || !ui.lrConfirm?.checked;
    if (ui.lrConfirm && !ui.lrConfirm?.checked && ui.autoProtect) ui.autoProtect.checked = false;
  });
  ui.autoProtect?.addEventListener('change', () => {
    if (ui.autoProtect?.checked) {
      state.midi.trims.fill(0);
      state.midi.lastClipAt.fill(0);
      logControl('Guarded auto-protect armed: only sustained hard clips on confirmed mapped channels can trigger limited fader trims.');
    } else {
      state.midi.trims.fill(0);
      state.midi.lastClipAt.fill(0);
      logControl('Guarded auto-protect disarmed. Engineer-approved action remains available.');
    }
  });
  ui.manualTrim?.addEventListener('click', () => {
    const loudest = state.levels.reduce((best, level, index) => level > state.levels[best] ? index : best, 0);
    sendRelativeFaderTrim(loudest, 'Engineer-approved correction');
  });
  ui.startRoom.addEventListener('click', startRoomMonitor);
  ui.calibrateRoom.addEventListener('click', openCalibration);
  ui.saveCalibration.addEventListener('click', saveCalibration);
  ui.roomThreshold.addEventListener('input', () => ui.roomThresholdOutput.textContent = `${ui.roomThreshold.value} dB SPL`);
  ui.showFolderInput?.addEventListener('change', importShowFolder);
  ui.rppFileInput.addEventListener('change', importRppFile);
  ui.clearShowImport.addEventListener('click', clearShowImport);
  // View tab routing handled in universal-ui.js
  
  ui.openSetup.addEventListener('click', openSetupGuide);
  ui.wizardDetect?.addEventListener('click', async () => {
    if (ui.wizardDetectStatus) ui.wizardDetectStatus.textContent = 'Requesting input access and checking for SQ6…';
    await startLive();
    if (ui.wizardDetectStatus) ui.wizardDetectStatus.textContent = state.active ? `Detected: ${ui.source.textContent}` : 'SQ6 was not detected yet. Check cable, driver, and Windows audio devices.';
  });
  ui.setupBack.addEventListener('click', () => { state.setupStep = Math.max(0, state.setupStep - 1); renderSetupStep(); });
  ui.setupNext.addEventListener('click', () => {
    if (state.setupStep === 4) ui.setupDialog.close();
    else { state.setupStep += 1; renderSetupStep(); }
  });
  ui.setupDialog.addEventListener('close', () => localStorage.setItem('sqGuardianSetupComplete', 'true'));
  if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', async () => {
    try {
      const { sqDevice } = await listDevices() || {};
      if (!sqDevice && state.active && !state.demo) {
        stop();
        setNotice('<strong>SQ USB input disconnected.</strong> Monitoring stopped. Reconnect the cable and SQ Guardian will resume automatically.', true);
      } else if (sqDevice && !state.active) {
        await startLive(sqDevice.deviceId, true);
      } else if (sqDevice && state.active && !state.demo && sqDevice.deviceId !== state.deviceId) {
        await startLive(sqDevice.deviceId, true);
      }
    } catch (_) { /* The browser can reject automatic access until the first user approval. */ }
  });
  setInterval(() => ui.clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), 1000);
  const savedCalibrationText = localStorage.getItem('sqGuardianRoomCalibration');
  const savedCalibration = savedCalibrationText === null ? NaN : Number(savedCalibrationText);
  if (Number.isFinite(savedCalibration)) state.room.calibrationOffset = savedCalibration;
  const savedShowManifest = localStorage.getItem('sqGuardianShowManifest');
  if (savedShowManifest) {
    try { state.showImport = JSON.parse(savedShowManifest); state.channelNames = state.showImport.channelMap || []; } catch (_) { localStorage.removeItem('sqGuardianShowManifest'); }
  }
  const initialView = location.hash === '#diagnostics' ? 'diagnostics' : location.hash === '#sq6' ? 'sq6' : (localStorage.getItem('sqGuardianView') || 'dashboard');
  // Initial view managed cleanly
  renderRoomCalibration(); updateShowImportUi(state.showImport); renderMeters(requestedChannelCount()); refreshActiveAlert();
  // Welcome Soundboard Picker handles first launch in universal-ui.js
})();
