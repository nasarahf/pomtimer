(() => {
  'use strict';

  // ---------- constants & state ----------
  const KEY = 'pomtimer.v1';
  const RING_LEN = 2 * Math.PI * 54;

  const BACKGROUNDS = [
    { name: 'Sakura crossing', file: 'backgrounds/sakura-train.png' },
    { name: 'Cliff town',      file: 'backgrounds/cliff-town.png' },
    { name: 'Pink city',       file: 'backgrounds/pink-city.png' },
    { name: 'Rainy cats',      file: 'backgrounds/rainy-cats.png' },
    { name: 'Night bakery',    file: 'backgrounds/night-bakery.png' },
  ];

  const DEFAULTS = { workMin: 25, breakMin: 5, longBreakMin: 15, longEvery: 4, webhookUrl: '', bg: 0 };

  function loadState() {
    const fresh = { settings: { ...DEFAULTS }, days: {}, timer: { phase: 'idle' }, sentIds: {}, lastTask: '' };
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && typeof d === 'object') {
        return {
          settings: { ...DEFAULTS, ...(d.settings || {}) },
          days: d.days || {},
          timer: d.timer && d.timer.phase ? d.timer : { phase: 'idle' },
          sentIds: d.sentIds || {},
          lastTask: d.lastTask || '',
        };
      }
    } catch (e) { /* corrupted storage: start fresh */ }
    return fresh;
  }

  const S = loadState();
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(S)); }
    catch (e) { setStatus('Could not save to localStorage: ' + e.message, true); }
  };

  // timer shape: { phase: 'idle'|'work'|'break'|'prompt', running, task, startedAt,
  //                totalMs, endTime, remainingMs, kind, pendingId }
  const t = S.timer;

  // ---------- helpers ----------
  let pipWin = null; // floating (Picture-in-Picture) window, when open
  // Elements can live in either the page or the floating window, so look in both.
  const $ = (id) => document.getElementById(id) || (pipWin && pipWin.document.getElementById(id));
  const bodies = () => (pipWin ? [document.body, pipWin.document.body] : [document.body]);
  const ask = (msg) => (pipWin || window).confirm(msg);
  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const hhmm = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
  const round1 = (n) => Math.round(n * 10) / 10;
  const todayKey = () => dateKey(Date.now());
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const hash = (str) => { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    });
    kids.flat().forEach((c) => el.append(c instanceof Node ? c : document.createTextNode(c)));
    return el;
  }

  const dayOf = (key) => (S.days[key] ||= { notes: '', cycles: [] });
  const settings = () => S.settings;

  // ---------- audio & notifications ----------
  let audioCtx = null;
  function beep() {
    try {
      audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.22, 0.44].forEach((delay) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, audioCtx.currentTime + delay);
        g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + delay + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + delay + 0.18);
        o.connect(g).connect(audioCtx.destination);
        o.start(audioCtx.currentTime + delay);
        o.stop(audioCtx.currentTime + delay + 0.2);
      });
    } catch (e) { /* audio unavailable */ }
  }
  function notify(title, body) {
    beep();
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification(title, { body });
        n.onclick = () => { window.focus(); n.close(); };
      } catch (e) { /* ignore */ }
    }
  }

  // ---------- timer logic ----------
  function remainingMs() {
    if (t.phase !== 'work' && t.phase !== 'break') return 0;
    return t.running ? Math.max(0, t.endTime - Date.now()) : (t.remainingMs ?? t.totalMs);
  }

  function startWork(task) {
    const now = Date.now();
    const totalMs = settings().workMin * 60000;
    Object.assign(t, { phase: 'work', running: true, task, startedAt: now, totalMs, endTime: now + totalMs, remainingMs: null, pendingId: null });
    S.lastTask = task;
    save(); render();
  }

  function startBreak() {
    const doneToday = dayOf(todayKey()).cycles.filter((c) => c.completed).length;
    const long = doneToday > 0 && doneToday % settings().longEvery === 0;
    const totalMs = (long ? settings().longBreakMin : settings().breakMin) * 60000;
    const now = Date.now();
    Object.assign(t, { phase: 'break', running: true, kind: long ? 'long' : 'short', task: t.task, startedAt: now, totalMs, endTime: now + totalMs, remainingMs: null, pendingId: null });
    save(); render();
  }

  function goIdle() {
    Object.assign(t, { phase: 'idle', running: false, endTime: null, remainingMs: null, pendingId: null });
    save(); render();
  }

  function finishWork(natural) {
    const rem = remainingMs();
    const now = Date.now();
    const endedAt = natural ? Math.min(now, t.endTime) : now;
    const focusedMs = natural ? t.totalMs : t.totalMs - rem;
    if (!natural && focusedMs < 15000) { goIdle(); return; } // nothing worth logging
    const cycle = {
      id: uid(), task: t.task, startedAt: t.startedAt, endedAt,
      minutes: round1(focusedMs / 60000), completed: !!natural, note: '',
    };
    dayOf(dateKey(t.startedAt)).cycles.push(cycle);
    Object.assign(t, { phase: 'prompt', running: false, endTime: null, remainingMs: null, pendingId: cycle.id });
    save();
    if (natural) notify('Cycle complete', cycle.task);
    render(); renderLog(); openDialog();
  }

  let shownDay = todayKey();
  function tick() {
    if (todayKey() !== shownDay) { shownDay = todayKey(); render(); } // page left open past midnight
    if (t.running && Date.now() >= t.endTime) {
      if (t.phase === 'work') finishWork(true);
      else if (t.phase === 'break') { notify('Break over', 'Ready for the next cycle?'); goIdle(); }
    }
    renderTimer();
  }

  // ---------- rendering: timer ----------
  function renderTimer() {
    const active = t.phase === 'work' || t.phase === 'break';
    const rem = active ? remainingMs() : settings().workMin * 60000;
    const total = active ? t.totalMs : settings().workMin * 60000;
    $('timeText').textContent = mmss(rem);
    $('timeText').classList.toggle('editable', !active && t.phase === 'idle');
    $('ringFill').style.strokeDashoffset = String(RING_LEN * (active ? 1 - rem / total : 0));
    document.title = active ? `${mmss(rem)} · ${t.phase === 'work' ? t.task : 'Break'}` : 'pomtimer';
  }

  function render() {
    const p = t.phase;
    bodies().forEach((b) => b.classList.toggle('is-break', p === 'break'));
    $('phaseLabel').textContent =
      p === 'work' ? (t.running ? 'Focus' : 'Paused — focus')
      : p === 'break' ? (t.running ? (t.kind === 'long' ? 'Long break' : 'Break') : 'Paused — break')
      : p === 'prompt' ? 'Cycle complete' : 'Ready';

    $('startBtn').hidden = p !== 'idle';
    $('pauseBtn').hidden = !(p === 'work' || p === 'break');
    $('pauseBtn').textContent = t.running ? 'Pause' : 'Resume';
    $('finishBtn').hidden = p !== 'work';
    $('skipBtn').hidden = p !== 'break';
    $('resetBtn').hidden = p !== 'work';

    const input = $('taskInput');
    input.disabled = p === 'prompt';
    if (p === 'work') input.value = t.task;
    else if (p === 'idle' && !input.value) input.value = S.lastTask || '';

    const today = dayOf(todayKey()).cycles;
    const mins = round1(today.reduce((a, c) => a + c.minutes, 0));
    $('todayLine').textContent = `Today: ${today.length} cycle${today.length === 1 ? '' : 's'} · ${mins} min focused`;
    renderTodos(); // also refreshes which "work on this" buttons are enabled
    renderTimer();
  }

  // ---------- to-do list (today only) ----------
  const todayTodos = () => (dayOf(todayKey()).todos ||= []);

  function renderTodos() {
    const todos = todayTodos();
    const doneCount = todos.filter((x) => x.done).length;
    $('todoCount').textContent = todos.length ? `${doneCount}/${todos.length} done` : '';
    $('clearDoneBtn').hidden = doneCount === 0;
    const canPick = t.phase === 'idle' || t.phase === 'break';

    $('todoList').replaceChildren(...todos.map((item) => h('li', { class: item.done ? 'done' : '' },
      h('input', {
        type: 'checkbox', 'aria-label': 'Done', ...(item.done ? { checked: '' } : {}),
        onchange: (ev) => { item.done = ev.target.checked; save(); renderTodos(); },
      }),
      h('span', { class: 'todo-text' }, item.text),
      h('button', {
        class: 'icon-btn', title: canPick ? 'Work on this' : 'Finish the current cycle first', 'aria-label': 'Work on this',
        ...(canPick ? {} : { disabled: '' }),
        onclick: () => {
          $('taskInput').value = item.text; S.lastTask = item.text; save();
          $('taskInput').focus();
        },
      }, '▶'),
      h('button', {
        class: 'icon-btn', title: 'Delete', 'aria-label': 'Delete to-do',
        onclick: () => { const d = dayOf(todayKey()); d.todos = d.todos.filter((x) => x.id !== item.id); save(); renderTodos(); renderTaskList(); },
      }, '×'))));
  }

  $('todoForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('todoInput').value.trim();
    if (!text) return;
    todayTodos().push({ id: uid(), text, done: false });
    $('todoInput').value = '';
    save(); renderTodos(); renderTaskList();
  });
  $('clearDoneBtn').addEventListener('click', () => {
    const d = dayOf(todayKey());
    d.todos = d.todos.filter((x) => !x.done);
    save(); renderTodos();
  });

  // ---------- rendering: log ----------
  function renderTaskList() {
    const names = new Set();
    Object.values(S.days).forEach((d) => {
      d.cycles.forEach((c) => names.add(c.task));
      (d.todos || []).forEach((x) => names.add(x.text));
    });
    $('taskList').replaceChildren(...[...names].sort().map((n) => h('option', { value: n })));
  }

  function renderLog() {
    const key = $('dayPicker').value || todayKey();
    const day = S.days[key] || { notes: '', cycles: [] };
    const cycles = [...day.cycles].sort((a, b) => a.startedAt - b.startedAt);

    const byTask = new Map();
    cycles.forEach((c) => {
      const e = byTask.get(c.task) || { n: 0, min: 0 };
      e.n += 1; e.min += c.minutes; byTask.set(c.task, e);
    });

    const summary = $('summary');
    const list = $('cycleList');
    if (!cycles.length) {
      summary.replaceChildren();
      list.replaceChildren(h('p', { class: 'empty' }, 'No cycles logged for this day.'));
    } else {
      summary.replaceChildren(h('table', {},
        h('tr', {}, h('th', {}, 'Task'), h('th', { class: 'num' }, 'Cycles'), h('th', { class: 'num' }, 'Min')),
        ...[...byTask].map(([task, e]) => h('tr', {}, h('td', {}, task), h('td', { class: 'num' }, String(e.n)), h('td', { class: 'num' }, String(round1(e.min)))))));

      list.replaceChildren(h('table', { class: 'cycle-table' },
        h('tr', {}, h('th', {}, 'Time'), h('th', {}, 'Task / note'), h('th', { class: 'num' }, 'Min'), h('th', {}, '')),
        ...cycles.map((c) => h('tr', {},
          h('td', {}, `${hhmm(c.startedAt)}–${hhmm(c.endedAt)}`),
          h('td', {}, c.task, h('input', {
            class: 'cycle-note', type: 'text', placeholder: 'note…', value: c.note || '',
            onchange: (ev) => { c.note = ev.target.value; save(); },
          })),
          h('td', { class: 'num' }, String(c.minutes)),
          h('td', {}, h('button', {
            class: 'del', title: 'Delete cycle', 'aria-label': 'Delete cycle',
            onclick: () => deleteCycle(key, c.id),
          }, '×'))))));
    }
    $('dayNotes').value = day.notes || '';
    renderTaskList();
  }

  function deleteCycle(key, id) {
    if (t.phase === 'prompt' && t.pendingId === id) return;
    if (!confirm('Delete this cycle from the log?')) return;
    const day = S.days[key];
    day.cycles = day.cycles.filter((c) => c.id !== id);
    save(); render(); renderLog();
  }

  // ---------- cycle-end dialog ----------
  const dlg = $('endDialog');
  const pendingCycle = () => {
    for (const d of Object.values(S.days)) {
      const c = d.cycles.find((x) => x.id === t.pendingId);
      if (c) return c;
    }
    return null;
  };

  function openDialog() {
    const c = pendingCycle();
    if (!c) { goIdle(); return; }
    $('dlgTask').textContent = `${c.task} — ${c.minutes} min`;
    $('dlgNote').value = c.note || '';
    $('switchBox').hidden = true;
    $('dlgNewTask').value = '';
    // Show the prompt where the user is looking: in the floating window if it's open.
    const doc = pipWin ? pipWin.document : document;
    if (dlg.ownerDocument !== doc) { if (dlg.open) dlg.close(); doc.body.append(dlg); }
    if (!dlg.open) dlg.showModal();
  }

  function closeDialogSavingNote() {
    const c = pendingCycle();
    if (c) c.note = $('dlgNote').value.trim();
    dlg.close();
    renderLog();
  }

  dlg.addEventListener('cancel', (e) => e.preventDefault()); // must pick an option

  $('extendBtn').addEventListener('click', () => {
    const task = pendingCycle()?.task || t.task;
    closeDialogSavingNote();
    startWork(task);
  });
  $('breakBtn').addEventListener('click', () => {
    const task = pendingCycle()?.task || t.task;
    t.task = task;
    closeDialogSavingNote();
    startBreak();
  });
  $('switchBtn').addEventListener('click', () => {
    if ($('switchBox').hidden) {
      $('switchBox').hidden = false;
      $('dlgNewTask').focus();
      $('switchBtn').textContent = 'Start new task';
      return;
    }
    confirmSwitch();
  });
  $('dlgNewTask').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmSwitch(); } });

  function confirmSwitch() {
    const next = $('dlgNewTask').value.trim();
    if (!next) { flash($('dlgNewTask')); return; }
    closeDialogSavingNote();
    $('switchBtn').textContent = 'Switch task';
    startWork(next);
  }
  dlg.addEventListener('close', () => { $('switchBtn').textContent = 'Switch task'; });

  // ---------- controls ----------
  function flash(el) {
    el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); el.focus();
  }

  $('startBtn').addEventListener('click', () => {
    const task = $('taskInput').value.trim();
    if (!task) { flash($('taskInput')); return; }
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); // unlock audio on user gesture
    startWork(task);
  });

  $('pauseBtn').addEventListener('click', () => {
    if (t.running) {
      t.remainingMs = Math.max(0, t.endTime - Date.now());
      t.running = false; t.endTime = null;
    } else {
      t.endTime = Date.now() + t.remainingMs;
      t.running = true; t.remainingMs = null;
    }
    save(); render();
  });

  $('finishBtn').addEventListener('click', () => finishWork(false));
  $('skipBtn').addEventListener('click', goIdle);
  $('resetBtn').addEventListener('click', () => {
    if (ask('Discard this cycle without logging it?')) goIdle();
  });

  $('taskInput').addEventListener('input', (e) => {
    if (t.phase === 'work') { t.task = e.target.value; save(); }
    e.target.classList.remove('shake');
  });
  $('taskInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && t.phase === 'idle') $('startBtn').click(); });

  $('dayNotes').addEventListener('change', (e) => {
    const key = $('dayPicker').value || todayKey();
    dayOf(key).notes = e.target.value;
    save();
  });
  $('dayPicker').addEventListener('change', renderLog);

  // ---------- settings ----------
  const settingFields = [
    ['setWork', 'workMin', Number], ['setBreak', 'breakMin', Number],
    ['setLong', 'longBreakMin', Number], ['setEvery', 'longEvery', (v) => Math.max(1, Math.round(Number(v)))],
    ['setWebhook', 'webhookUrl', (v) => v.trim()],
  ];
  settingFields.forEach(([id, key, conv]) => {
    $(id).value = S.settings[key];
    $(id).addEventListener('change', (e) => {
      const v = conv(e.target.value);
      if (typeof v === 'number' && !(v > 0)) { e.target.value = S.settings[key]; return; }
      S.settings[key] = v; save(); renderTimer();
    });
  });

  // Clicking the big clock while idle jumps to the work-length field.
  $('timeText').addEventListener('click', () => {
    if (t.phase === 'idle') { $('setWork').focus(); $('setWork').select(); }
  });
  $('timeText').title = 'Click to edit work length (when idle)';

  // ---------- backgrounds ----------
  let activeLayer = 0;
  const layers = [$('bgA'), $('bgB')];
  function setBg(i, instant) {
    const n = BACKGROUNDS.length;
    S.settings.bg = ((i % n) + n) % n;
    const next = layers[1 - activeLayer];
    const prev = layers[activeLayer];
    next.style.backgroundImage = `url("${BACKGROUNDS[S.settings.bg].file}")`;
    if (instant) next.style.transition = 'none';
    next.classList.add('show');
    prev.classList.remove('show');
    if (instant) { void next.offsetWidth; next.style.transition = ''; }
    activeLayer = 1 - activeLayer;
    [...$('bgThumbs').children].forEach((b, idx) => b.classList.toggle('active', idx === S.settings.bg));
    applyPipBg();
    save();
  }
  BACKGROUNDS.forEach((bg, i) => {
    $('bgThumbs').append(h('button', {
      class: 'thumb', title: bg.name, 'aria-label': bg.name,
      style: `background-image:url("${bg.file}")`, onclick: () => setBg(i),
    }));
  });
  $('bgPrev').addEventListener('click', () => setBg(S.settings.bg - 1));
  $('bgNext').addEventListener('click', () => setBg(S.settings.bg + 1));

  // ---------- floating window (Document Picture-in-Picture; Edge/Chrome 116+) ----------
  const popBtn = $('popBtn');
  const supportsPip = 'documentPictureInPicture' in window;
  let pipPlaceholder = null;
  let pipTimer = null;
  if (!supportsPip) popBtn.hidden = true;

  function applyPipBg() {
    if (!pipWin) return;
    const url = new URL(BACKGROUNDS[S.settings.bg].file, location.href).href;
    pipWin.document.body.style.backgroundImage = `url("${url}")`;
  }

  async function openPip() {
    let w;
    try {
      w = await window.documentPictureInPicture.requestWindow({ width: 340, height: 480 });
    } catch (e) {
      alert('Could not open the floating window: ' + e.message);
      return;
    }
    // Copy the page's styles into the new window (absolute URLs, since it has no base).
    document.querySelectorAll('link[rel="stylesheet"]').forEach((l) => {
      const c = w.document.createElement('link');
      c.rel = 'stylesheet'; c.href = l.href;
      w.document.head.append(c);
    });
    w.document.title = 'pomtimer';
    w.document.body.classList.add('pip');

    // Move the real timer card (keeps all its handlers) into the floating window.
    const card = document.querySelector('.timer-card');
    pipPlaceholder = h('section', { class: 'card timer-card' },
      h('p', { class: 'empty' }, 'The timer is in the floating window.'),
      h('button', { onclick: () => w.close() }, 'Bring it back'));
    card.replaceWith(pipPlaceholder);
    w.document.body.append(card);

    pipWin = w;
    popBtn.textContent = 'Dock';
    popBtn.title = 'Return the timer to the page';
    applyPipBg();
    // Timers in a hidden page get throttled, so also tick from the floating window.
    pipTimer = w.setInterval(tick, 250);
    w.addEventListener('pagehide', closePip);
    render();
  }

  function closePip() {
    if (!pipWin) return;
    const w = pipWin;
    const card = w.document.querySelector('.timer-card');
    pipWin = null;
    if (pipTimer) { w.clearInterval(pipTimer); pipTimer = null; }
    if (card && pipPlaceholder) pipPlaceholder.replaceWith(card);
    pipPlaceholder = null;
    if (dlg.ownerDocument !== document) {
      const wasOpen = dlg.open;
      if (wasOpen) dlg.close();
      document.body.append(dlg);
      if (wasOpen) dlg.showModal();
    }
    popBtn.textContent = 'Pop out';
    popBtn.title = 'Pop out as a floating window';
    render();
  }

  popBtn.addEventListener('click', () => { if (pipWin) pipWin.close(); else openPip(); });

  // ---------- export ----------
  const setStatus = (msg, isErr) => {
    const el = $('exportStatus'); el.textContent = msg; el.classList.toggle('err', !!isErr);
  };

  function rangeKeys() {
    let from = $('exFrom').value, to = $('exTo').value;
    if (!from || !to) { setStatus('Pick a from and to date.', true); return null; }
    if (from > to) [from, to] = [to, from];
    return { from, to };
  }

  // Same rows feed the .xlsx file and the Google Sheet.
  function buildRows(from, to) {
    const rows = [];
    Object.keys(S.days).filter((k) => k >= from && k <= to).sort().forEach((k) => {
      const day = S.days[k];
      [...day.cycles].sort((a, b) => a.startedAt - b.startedAt).forEach((c) => {
        rows.push({ id: c.id, date: k, start: hhmm(c.startedAt), end: hhmm(c.endedAt), minutes: c.minutes, task: c.task, note: c.note || '' });
      });
      if (day.notes && day.notes.trim()) {
        rows.push({ id: `note-${k}-${hash(day.notes)}`, date: k, start: '', end: '', minutes: '', task: '(day notes)', note: day.notes });
      }
    });
    return rows;
  }

  $('xlsxBtn').addEventListener('click', () => {
    const r = rangeKeys(); if (!r) return;
    if (typeof XLSX === 'undefined') { setStatus('The Excel library did not load (offline?). Reconnect and reload.', true); return; }
    const rows = buildRows(r.from, r.to);
    if (!rows.length) { setStatus('Nothing to export in that range.', true); return; }

    const cycleRows = rows.filter((x) => x.minutes !== '');
    const byTask = new Map();
    cycleRows.forEach((x) => { const e = byTask.get(x.task) || { n: 0, m: 0 }; e.n += 1; e.m += x.minutes; byTask.set(x.task, e); });

    const wb = XLSX.utils.book_new();
    const cyc = XLSX.utils.aoa_to_sheet([
      ['Date', 'Start', 'End', 'Minutes', 'Task', 'Note'],
      ...cycleRows.map((x) => [x.date, x.start, x.end, x.minutes, x.task, x.note]),
    ]);
    cyc['!cols'] = [{ wch: 11 }, { wch: 7 }, { wch: 7 }, { wch: 9 }, { wch: 36 }, { wch: 50 }];
    XLSX.utils.book_append_sheet(wb, cyc, 'Cycles');

    const sum = XLSX.utils.aoa_to_sheet([
      ['Task', 'Cycles', 'Minutes'],
      ...[...byTask].sort((a, b) => b[1].m - a[1].m).map(([task, e]) => [task, e.n, round1(e.m)]),
    ]);
    sum['!cols'] = [{ wch: 40 }, { wch: 8 }, { wch: 10 }];
    XLSX.utils.book_append_sheet(wb, sum, 'Summary');

    const notes = XLSX.utils.aoa_to_sheet([
      ['Date', 'Notes'],
      ...rows.filter((x) => x.task === '(day notes)').map((x) => [x.date, x.note]),
    ]);
    notes['!cols'] = [{ wch: 11 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(wb, notes, 'Notes');

    const name = `pomtimer-${r.from}${r.to !== r.from ? '_to-' + r.to : ''}.xlsx`;
    XLSX.writeFile(wb, name);
    setStatus(`Downloaded ${name}`);
  });

  $('sheetsBtn').addEventListener('click', async () => {
    const r = rangeKeys(); if (!r) return;
    const url = S.settings.webhookUrl;
    if (!url) { setStatus('Add your Apps Script web-app URL under Settings first.', true); return; }
    let rows = buildRows(r.from, r.to);
    if (!$('resendAll').checked) rows = rows.filter((x) => !S.sentIds[x.id]);
    if (!rows.length) { setStatus('Nothing new to send (everything in range was already sent).'); return; }
    setStatus('Sending…');
    try {
      // text/plain avoids a CORS preflight, which Apps Script cannot answer.
      await fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ rows }) });
      rows.forEach((x) => { S.sentIds[x.id] = Date.now(); });
      save();
      setStatus(`Sent ${rows.length} row${rows.length === 1 ? '' : 's'} at ${hhmm(Date.now())}. (Google can't confirm receipt — check your Sheet.)`);
    } catch (e) {
      setStatus('Send failed: ' + e.message, true);
    }
  });

  // ---------- init ----------
  const today = todayKey();
  $('dayPicker').value = today;
  $('exFrom').value = today;
  $('exTo').value = today;

  // Fix up any state left over from an older/odd save.
  if (t.phase === 'prompt' && !pendingCycle()) { t.phase = 'idle'; }
  if ((t.phase === 'work' || t.phase === 'break') && t.running && !t.endTime) t.running = false;

  setBg(S.settings.bg, true);
  renderLog();
  render();
  if (t.phase === 'prompt') openDialog();
  setInterval(tick, 250);
  tick();
})();
