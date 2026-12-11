(function () {
  const $ = id => document.getElementById(id);
  const DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const SCOPE_TYPES = ['Kantor', 'Freelance', 'Usaha', 'Pribadi', 'Lainnya'];
  const PAGES = [['home', 'Beranda'], ['calendar', 'Jadwal'], ['scopes', 'Scope'],
    ['tasks', 'Kanban'], ['tracker', 'Tracker'], ['notes', 'Catatan']];
  const HOUR = 46; // tinggi satu jam di kalender (px)

  const state = {
    email: null, profile: null, boards: [], items: {}, users: [],
    page: 'home', scopeId: '', noteScope: '', filterOpen: false, projectId: '', query: '', taskView: 'kanban',
    detailId: null, detailTab: 'project', calView: 'week', calDate: null, trackerScope: '',
    external: [], extRange: null, calendars: []
  };
  let store;
  const stops = { profile: null, boards: null, users: null };
  const itemStops = new Map();

  const isSuper = () => state.profile && state.profile.role === 'super';
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const scope = id => state.boards.find(b => b.id === id);

  /* ---------- Alat bantu ---------- */

  // Semua teks dari pengguna dipasang lewat textContent, bukan innerHTML.
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function wrap(tag, cls, ...children) {
    const node = el(tag, cls);
    node.append(...children.filter(Boolean));
    return node;
  }
  function button(label, cls, onClick) {
    const b = el('button', cls, label);
    b.type = 'button';
    b.onclick = onClick;
    return b;
  }
  function clickable(node, fn) {
    node.tabIndex = 0;
    node.onclick = fn;
    node.onkeydown = e => { if (e.key === 'Enter' && e.target === node) fn(); };
    return node;
  }

  const pad = n => String(n).padStart(2, '0');
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parse = s => new Date(s + 'T00:00');
  const today = () => iso(new Date());
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const fmt = (s, opt) => parse(s).toLocaleDateString('id-ID', opt || { day: 'numeric', month: 'short' });
  const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

  let toastTimer;
  function toast(msg, undo) {
    // Dialog modal menutupi halaman, jadi pesan dipindah ke dalamnya.
    (document.querySelector('dialog[open]') || document.body).append($('toast'));
    $('toast').textContent = msg;
    if (undo) $('toast').append(button('Urungkan', 'undo', () => { $('toast').hidden = true; undo(); }));
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, undo ? 8000 : 4000);
  }
  window.kanbanError = err => {
    console.error(err);
    toast(err && err.code === 'auth/popup-blocked'
      ? 'Jendela Google diblokir browser. Izinkan pop-up atau buka aplikasi di Chrome.'
      : err && err.code === 'permission-denied'
      ? 'Akses ditolak. Cek peran Anda atau firestore.rules.'
      : 'Gagal: ' + (err && (err.code || err.message) || err));
  };
  // Penulisan Firestore tidak ditunggu supaya tetap lancar saat sinyal lemah.
  const run = promise => promise.catch(window.kanbanError);

  /* ---------- Data ---------- */
  // Task, project, catatan, blok waktu, dan rutinitas disimpan per scope,
  // dibedakan oleh field "type" (data lama tanpa type dianggap task).

  const typeOf = i => i.type || 'task';
  function all(type, scopeId) {
    return state.boards.filter(b => !scopeId || b.id === scopeId)
      .flatMap(b => (state.items[b.id] || []).filter(i => typeOf(i) === type)
        .map(i => ({ ...i, scopeId: b.id })));
  }
  function save(item) {
    const { id, scopeId, ...data } = item;
    run(store.saveCard(scopeId, id, data));
  }
  const remove = item => run(store.deleteCard(item.scopeId, item.id));
  // Hapus oleh pengguna: beri kesempatan mengurungkan.
  function removeUndo(item) {
    remove(item);
    toast('Data dihapus.', () => save(item));
  }
  const stamp = () => ({ updatedAt: Date.now(), updatedBy: state.email });

  const lastColumn = b => b.columns[b.columns.length - 1].id;
  // Task yang kolomnya sudah dihapus masuk ke kolom pertama.
  const columnOf = (t, b) => b.columns.some(c => c.id === t.columnId) ? t.columnId : b.columns[0].id;
  const isDone = t => { const b = scope(t.scopeId); return !!b && columnOf(t, b) === lastColumn(b); };
  const isLate = t => !!t.due && t.due < today() && !isDone(t);
  const projectName = t => {
    const p = all('project', t.scopeId).find(x => x.id === t.projectId);
    return p ? p.name : '';
  };

  function moveTask(task, columnId) {
    if (task.columnId === columnId) return;
    const done = columnId === lastColumn(scope(task.scopeId));
    save({ ...task, columnId, doneAt: done ? Date.now() : null, ...stamp() });
    const column = scope(task.scopeId).columns.find(c => c.id === columnId);
    toast('Task dipindah ke ' + column.name + '.', () => save({ ...task, ...stamp() }));
  }
  function toggleDone(task) {
    const b = scope(task.scopeId);
    moveTask(task, isDone(task) ? b.columns[0].id : lastColumn(b));
  }

  /* ---------- Google Calendar ---------- */

  const TOKEN_KEY = 'kanban-calendar-token-2';
  const cal = { timer: null, busy: false, again: false };

  function calendarToken() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY));
      return saved && saved.email === state.email && saved.expires > Date.now() ? saved.token : null;
    } catch (e) { return null; }
  }
  function calendarButton() {
    $('btnCalendar').hidden = !state.profile || !store.connectCalendar;
    $('btnCalendar').textContent = cal.busy ? 'Sinkron...' : calendarToken() ? 'Sinkron Calendar' : 'Hubungkan Calendar';
  }
  function scheduleSync(delay = 2500) {
    clearTimeout(cal.timer);
    if (calendarToken()) cal.timer = setTimeout(() => syncCalendar(false), delay);
  }

  // Perubahan yang datang dari Google Calendar.
  function applyFromCalendar(entry, change) {
    const item = all(entry.kind === 'block' ? 'block' : 'task', entry.item.scopeId).find(i => i.id === entry.item.id);
    if (!item) return;
    // Acara asli dihapus di Calendar: putuskan tautannya juga.
    if (!change && entry.link) item.gcal = null;
    if (entry.kind === 'block') {
      if (change) save({ ...item, ...change, ...stamp() });
      else if (isSuper()) remove(item);
      return;
    }
    const title = (change && change.title) || item.title;
    if (entry.kind === 'due') save({ ...item, title, due: change.date, ...stamp() });
    else save({ ...item, title, planDate: change ? change.date : '', start: change ? change.start : '', end: change ? change.end : '', ...stamp() });
  }

  const calendarOf = b => b.gcal && b.gcal.owner === state.email ? b.gcal.id : 'primary';
  const boardData = ({ id, ...data }) => data;

  // Cari kalender bernama sama; kalau belum ada, buat baru.
  async function findOrCreateCalendar(token, name) {
    const clean = s => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const found = state.calendars.find(c => c.writable && c.id !== 'primary' && clean(c.name) === clean(name));
    if (found) return found.id;
    const id = await window.KanbanCalendar.createCalendar({ token, name: name.trim() });
    state.calendars.push({ id, name: name.trim(), writable: true });
    return id;
  }

  // Setiap scope punya kalender sendiri di Google Calendar.
  async function ensureCalendars(token) {
    state.calendars = await window.KanbanCalendar.calendars({ token });
    if (!isSuper()) return;
    for (const b of state.boards) {
      const emptyDefault = window.KANBAN_INITIAL_DATA.some(d => d.id === b.id) && !(state.items[b.id] || []).length;
      // Kalender yang sudah dihapus dari Google Calendar dibuat lagi.
      const gone = b.gcal && b.gcal.owner === state.email && !state.calendars.some(c => c.id === b.gcal.id);
      if ((b.gcal && !gone) || b.noCalendar || emptyDefault) continue;
      const gcal = { id: await findOrCreateCalendar(token, b.name), owner: state.email };
      b.gcal = gcal;
      await store.saveBoard(b.id, boardData(b));
    }
  }

  async function syncCalendar(showResult) {
    const token = calendarToken();
    // Tunggu semua scope termuat, supaya acara tidak terhapus karena data belum datang.
    if (!token || !state.boards.length || !state.boards.every(b => state.items[b.id])) return calendarButton();
    if (cal.busy) { cal.again = true; return; }
    cal.busy = true;
    calendarButton();
    try {
      await ensureCalendars(token);
      const named = type => all(type).map(i => ({ ...i, scopeName: scope(i.scopeId).name,
        calendarId: calendarOf(scope(i.scopeId)) }));
      const n = await window.KanbanCalendar.sync({
        token,
        data: {
          tasks: named('task').map(t => ({ ...t, done: isDone(t),
            linked: t.gcal && t.gcal.owner === state.email ? t.gcal : null })),
          blocks: named('block'),
          routines: named('routine'),
          projects: named('project').filter(p => !scope(p.scopeId).noCalendar)
        },
        calendars: state.calendars.filter(c => c.writable).map(c => c.id),
        apply: applyFromCalendar
      });
      await loadExternal(token);
      if (showResult) toast(`Calendar tersinkron: ${n.toCalendar} dikirim, ${n.fromCalendar} diambil, ${n.removed} dihapus, ${state.external.length} jadwal lain tampil.`);
    } catch (err) {
      console.error(err);
      if (err.status === 401) sessionStorage.removeItem(TOKEN_KEY);
      toast(err.status === 401 ? 'Sambungan Calendar berakhir. Klik Hubungkan Calendar.' : 'Calendar gagal: ' + err.message);
    }
    cal.busy = false;
    calendarButton();
    if (cal.again) { cal.again = false; scheduleSync(); }
  }

  // Jadwal lain yang sudah ada di Google Calendar. Hanya ditampilkan, tidak disimpan ke database.
  async function loadExternal(token) {
    const center = state.calDate || today();
    const from = addDays(center < today() ? center : today(), -40);
    const to = addDays(center > today() ? center : today(), 60);
    state.external = await window.KanbanCalendar.external({ token, from, to });
    state.extRange = { from, to };
    render();
  }

  function externalForm(ev) {
    const token = calendarToken();
    if (!token) return toast('Klik Hubungkan Calendar dulu.');
    if (!ev.writable) return toast('Kalender "' + ev.calName + '" hanya bisa dibaca.');
    const done = () => { toast('Google Calendar diperbarui.'); scheduleSync(300); };
    openForm({
      title: 'Jadwal dari ' + ev.calName,
      confirmText: 'Hapus acara ini dari Google Calendar?',
      anyoneCanDelete: true,
      fields: [
        { name: 'title', label: 'Kegiatan', value: ev.title, required: true },
        { name: 'date', label: 'Tanggal', type: 'date', value: ev.date, required: true },
        { name: 'start', label: 'Jam mulai', type: 'time', value: ev.start, half: true },
        { name: 'end', label: 'Jam selesai', type: 'time', value: ev.end, half: true },
        { name: 'toScope', label: 'Jadikan task Kanban', type: 'select', value: '',
          options: [['', 'Tidak'], ...state.boards.map(b => [b.id, 'Ya, di scope ' + b.name])] }
      ],
      onSave: d => {
        if (!d.title || badTime(d)) return false;
        const change = { title: d.title, date: d.date, start: d.start, end: d.start ? d.end : '' };
        if (d.toScope) {
          save({ id: newId(), scopeId: d.toScope, type: 'task', title: d.title, columnId: scope(d.toScope).columns[0].id,
            priority: 'sedang', checklist: [], planDate: change.date, start: change.start, end: change.end,
            gcal: { calendarId: ev.calendarId, eventId: ev.eventId, owner: state.email },
            createdAt: Date.now(), ...stamp() });
          toast('Task dibuat dan tertaut ke jadwal.');
          scheduleSync(500);
          return;
        }
        run(window.KanbanCalendar.update({ token, event: ev, change }).then(done));
      },
      onDelete: () => run(window.KanbanCalendar.remove({ token, event: ev }).then(done))
    });
  }

  $('btnCalendar').onclick = async () => {
    if (calendarToken()) return syncCalendar(true);
    try {
      const token = await store.connectCalendar();
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, email: state.email, expires: Date.now() + 55 * 60000 }));
      syncCalendar(true);
    } catch (err) { window.kanbanError(err); }
  };
  // Ambil perubahan dari Calendar saat kembali ke aplikasi dan tiap 5 menit.
  window.addEventListener('focus', () => scheduleSync(500));
  setInterval(() => { if (state.profile) { calendarButton(); scheduleSync(0); } }, 5 * 60000);

  /* ---------- Impor dari aplikasi lama ---------- */

  function importForm() {
    openForm({
      title: 'Impor data lama',
      fields: [{ name: 'link', label: 'Link spreadsheet database aplikasi lama' }],
      onSave: d => { importOld(d.link || ''); }
    });
  }

  async function importOld(link) {
    const match = link.match(/[-\w]{30,}/);
    if (!match) return toast('Link spreadsheet tidak dikenali.');
    try {
      const token = await store.connectCalendar(true);
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, email: state.email, expires: Date.now() + 55 * 60000 }));
      toast('Membaca data lama...');
      const plan = window.KanbanImport.build(await window.KanbanImport.read({ token, sheetId: match[0] }), { today: today(), owner: state.email });
      if (!confirm(`Impor ${plan.scopes.length} scope, ${plan.counts.project} project, ${plan.counts.task} task, ` +
        `${plan.counts.note} catatan, lalu pindahkan ${plan.moves.length} jadwal Calendar ke kalender scope masing-masing?`)) return;

      state.calendars = await window.KanbanCalendar.calendars({ token });
      const calendarIds = {};
      for (const s of plan.scopes) {
        const old = scope(s.id);
        const data = old ? boardData(old) : s.data;
        if (!data.noCalendar && !data.gcal) {
          data.gcal = { id: await findOrCreateCalendar(token, data.name), owner: state.email };
        }
        calendarIds[s.id] = data.gcal && data.gcal.id;
        await store.saveBoard(s.id, data);
      }
      // Data yang sudah ada tidak ditimpa, jadi impor ulang aman.
      for (const { scopeId, id, data } of plan.items) {
        if ((state.items[scopeId] || []).some(i => i.id === id)) continue;
        if (data.gcal) data.gcal.calendarId = calendarIds[scopeId] || 'primary';
        await store.saveCard(scopeId, id, data);
      }
      let moved = 0;
      for (const m of plan.moves) {
        if (!calendarIds[m.scopeId]) continue;
        try {
          await window.KanbanCalendar.move({ token, eventId: m.eventId, to: calendarIds[m.scopeId] });
          moved++;
        } catch (err) {
          if (![400, 403, 404, 410].includes(err.status)) throw err; // sudah dipindah atau sudah tidak ada
        }
      }
      toast(`Impor selesai. ${moved} jadwal dipindahkan.`);
      scheduleSync(1500);
    } catch (err) {
      console.error(err);
      toast('Impor gagal: ' + err.message);
    }
  }

  function backup() {
    const data = { exportedAt: new Date().toISOString(), scopes: state.boards.map(b => ({ ...b, items: state.items[b.id] || [] })) };
    const link = el('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    link.download = 'kanban-cadangan-' + today() + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    toast('Cadangan diunduh.');
  }

  /* ---------- Formulir ---------- */

  let formSave, formDelete, formConfirm;
  function openForm({ title, fields, onSave, onDelete, confirmText, anyoneCanDelete }) {
    formConfirm = confirmText || 'Hapus data ini? Tidak bisa dibatalkan.';
    $('formTitle').textContent = title;
    const form = $('formDyn');
    const box = $('formFields');
    const nodes = fields.map(f => {
      if (f.type === 'days') {
        const set = wrap('fieldset', 'full days', el('legend', '', f.label));
        DAYS.forEach((d, i) => {
          const check = el('input');
          check.type = 'checkbox';
          check.name = f.name;
          check.value = i;
          check.checked = (f.value || []).includes(i);
          set.append(wrap('label', '', check, ' ' + d));
        });
        return set;
      }
      let input;
      if (f.type === 'select') {
        input = el('select');
        input.append(...f.options.map(([v, text]) => new Option(text, v)));
      } else if (f.type === 'textarea') {
        input = el('textarea');
        input.rows = f.rows || 3;
        input.maxLength = f.max || 8000;
      } else {
        input = el('input');
        input.type = f.type || 'text';
        if (input.type === 'text') input.maxLength = f.max || 140;
      }
      input.name = f.name;
      if (f.type === 'number') { input.min = 0; input.step = 0.25; }
      input.value = f.value || (f.type === 'select' && f.options[0] ? f.options[0][0] : '');
      input.required = !!f.required;
      input.disabled = !!f.disabled;
      if (f.onChange) input.onchange = () => f.onChange(input.value, form);
      return wrap('label', f.half ? 'half' : 'full', f.label, input);
    });
    const extra = nodes.filter((n, i) => fields[i].more);
    box.replaceChildren(...nodes.filter((n, i) => !fields[i].more),
      ...(extra.length ? [wrap('details', 'full more', el('summary', '', 'Detail lainnya'), wrap('div', 'fields', ...extra))] : []));
    formSave = onSave;
    formDelete = onDelete;
    $('btnDelete').hidden = !onDelete || !(isSuper() || anyoneCanDelete);
    $('dlgForm').showModal();
  }
  $('formDyn').onsubmit = e => {
    e.preventDefault();
    const form = $('formDyn');
    const data = {};
    for (const input of form.querySelectorAll('input,select,textarea')) {
      if (!input.name) continue;
      if (input.type === 'checkbox') {
        data[input.name] ||= [];
        if (input.checked) data[input.name].push(Number(input.value));
      } else data[input.name] = input.value.trim();
    }
    if (formSave(data) !== false) $('dlgForm').close();
  };
  $('btnDelete').onclick = () => {
    if (!confirm(formConfirm)) return;
    $('dlgForm').close();
    formDelete();
  };

  const scopeOptions = () => state.boards.map(b => [b.id, b.name]);
  const projectOptions = id => [['', '(tanpa project)'], ...all('project', id).map(p => [p.id, p.name])];
  function refill(select, options) {
    select.replaceChildren(...options.map(([v, text]) => new Option(text, v)));
  }
  function defaultScope() {
    const id = state.page === 'scopes' && state.detailId || state.scopeId;
    return scope(id) ? id : state.boards[0] && state.boards[0].id;
  }
  function needScope() {
    if (state.boards.length) return false;
    toast('Buat scope dulu di halaman Scope.');
    return true;
  }
  function badTime(d) {
    if (d.start && d.end && d.end <= d.start) { toast('Jam selesai harus setelah jam mulai.'); return true; }
    return false;
  }

  function taskForm(task, preset = {}) {
    if (!task && needScope()) return;
    const t = task || { scopeId: preset.scopeId || defaultScope(), priority: 'sedang', ...preset };
    const b = scope(t.scopeId);
    openForm({
      title: task ? 'Ubah task' : 'Task baru',
      fields: [
        { name: 'title', label: 'Judul', value: t.title, required: true },
        { name: 'scopeId', label: 'Scope', type: 'select', options: scopeOptions(), value: t.scopeId, half: true, disabled: !!task,
          onChange: (id, form) => {
            refill(form.elements.projectId, projectOptions(id));
            refill(form.elements.columnId, scope(id).columns.map(c => [c.id, c.name]));
          } },
        { name: 'due', label: 'Tenggat', type: 'date', value: t.due, half: true },
        { name: 'priority', label: 'Prioritas', type: 'select', options: [['rendah', 'Rendah'], ['sedang', 'Sedang'], ['tinggi', 'Tinggi']], value: t.priority, half: true },
        { name: 'projectId', label: 'Project', type: 'select', options: projectOptions(t.scopeId), value: t.projectId, half: true, more: true },
        { name: 'columnId', label: 'Status', type: 'select', options: b.columns.map(c => [c.id, c.name]), value: task ? columnOf(t, b) : t.columnId, half: true, more: true },
        { name: 'planDate', label: 'Jadwalkan tanggal', type: 'date', value: t.planDate, half: true, more: true },
        { name: 'estimate', label: 'Estimasi (jam)', type: 'number', value: t.estimate, half: true, more: true },
        { name: 'start', label: 'Jam mulai', type: 'time', value: t.start, half: true, more: true },
        { name: 'end', label: 'Jam selesai', type: 'time', value: t.end, half: true, more: true },
        { name: 'assignee', label: 'Penanggung jawab', value: t.assignee, max: 60, more: true },
        { name: 'desc', label: 'Catatan task', type: 'textarea', value: t.desc, more: true },
        { name: 'checklist', label: 'Checklist (satu baris satu tugas, awali "x " jika selesai)', type: 'textarea', more: true,
          value: (t.checklist || []).map(i => (i.done ? 'x ' : '') + i.text).join('\n') }
      ],
      onSave: d => {
        if (!d.title) return false;
        if (badTime(d)) return false;
        const scopeId = task ? task.scopeId : d.scopeId;
        const checklist = d.checklist.split('\n').map(s => s.trim()).filter(Boolean)
          .map(s => /^x\s+/i.test(s) ? { text: s.replace(/^x\s+/i, ''), done: true } : { text: s, done: false });
        const done = d.columnId === lastColumn(scope(scopeId));
        save({
          ...(task || { id: newId(), createdAt: Date.now() }),
          ...d, scopeId, checklist, type: 'task',
          doneAt: done ? (task && task.doneAt) || Date.now() : null,
          ...stamp()
        });
      },
      onDelete: task && (() => removeUndo(task))
    });
  }

  function projectForm(project) {
    if (!project && needScope()) return;
    const p = project || { scopeId: defaultScope(), status: 'aktif' };
    openForm({
      title: project ? 'Ubah project' : 'Project baru',
      fields: [
        { name: 'name', label: 'Nama project', value: p.name, required: true },
        { name: 'scopeId', label: 'Scope', type: 'select', options: scopeOptions(), value: p.scopeId, disabled: !!project },
        { name: 'status', label: 'Status', type: 'select', options: [['aktif', 'Aktif'], ['selesai', 'Selesai']], value: p.status, half: true },
        { name: 'due', label: 'Target selesai', type: 'date', value: p.due, half: true },
        { name: 'desc', label: 'Keterangan', type: 'textarea', value: p.desc }
      ],
      onSave: d => {
        if (!d.name) return false;
        save({ ...(project || { id: newId(), createdAt: Date.now() }), ...d,
          scopeId: project ? project.scopeId : d.scopeId, type: 'project', ...stamp() });
      },
      onDelete: project && (() => removeUndo(project))
    });
  }

  function noteForm(note) {
    if (!note && needScope()) return;
    const n = note || { scopeId: defaultScope() };
    openForm({
      title: note ? 'Ubah catatan' : 'Catatan baru',
      fields: [
        { name: 'title', label: 'Judul', value: n.title, required: true },
        { name: 'scopeId', label: 'Scope', type: 'select', options: scopeOptions(), value: n.scopeId, half: true, disabled: !!note,
          onChange: (id, form) => refill(form.elements.projectId, projectOptions(id)) },
        { name: 'projectId', label: 'Project', type: 'select', options: projectOptions(n.scopeId), value: n.projectId, half: true },
        { name: 'body', label: 'Isi catatan', type: 'textarea', rows: 12, max: 20000, value: n.body }
      ],
      onSave: d => {
        if (!d.title) return false;
        save({ ...(note || { id: newId(), createdAt: Date.now() }), ...d,
          scopeId: note ? note.scopeId : d.scopeId, type: 'note', ...stamp() });
      },
      onDelete: note && (() => removeUndo(note))
    });
  }

  function blockForm(block, preset = {}) {
    if (!block && needScope()) return;
    const k = block || { scopeId: defaultScope(), date: today(), start: '08:00', end: '09:00', ...preset };
    const openTasks = () => [['', '(blok biasa)'], ...all('task').filter(t => !isDone(t))
      .map(t => [t.scopeId + '/' + t.id, t.title])];
    openForm({
      title: block ? 'Ubah blok waktu' : 'Blok waktu baru',
      fields: [
        !block && { name: 'task', label: 'Jadwalkan task yang sudah ada', type: 'select', options: openTasks(),
          onChange: (v, form) => {
            form.elements.title.required = !v;
            form.elements.title.disabled = form.elements.scopeId.disabled = !!v;
          } },
        { name: 'title', label: 'Kegiatan', value: k.title, required: true },
        { name: 'scopeId', label: 'Scope', type: 'select', options: scopeOptions(), value: k.scopeId, disabled: !!block },
        { name: 'date', label: 'Tanggal', type: 'date', value: k.date, required: true },
        { name: 'start', label: 'Jam mulai', type: 'time', value: k.start, required: true, half: true },
        { name: 'end', label: 'Jam selesai', type: 'time', value: k.end, required: true, half: true }
      ].filter(Boolean),
      onSave: d => {
        if (badTime(d)) return false;
        if (d.task) {
          const t = all('task').find(x => x.scopeId + '/' + x.id === d.task);
          if (t) save({ ...t, planDate: d.date, start: d.start, end: d.end, ...stamp() });
          return;
        }
        if (!d.title) return false;
        save({ ...(block || { id: newId(), createdAt: Date.now() }),
          title: d.title, date: d.date, start: d.start, end: d.end,
          scopeId: block ? block.scopeId : d.scopeId, type: 'block', ...stamp() });
      },
      onDelete: block && (() => removeUndo(block))
    });
  }

  function routineForm(routine) {
    if (!routine && needScope()) return;
    const r = routine || { scopeId: defaultScope(), days: [1, 2, 3, 4, 5], start: '08:00', end: '10:00' };
    openForm({
      title: routine ? 'Ubah rutinitas' : 'Rutinitas baru',
      fields: [
        { name: 'title', label: 'Kegiatan', value: r.title, required: true },
        { name: 'scopeId', label: 'Scope', type: 'select', options: scopeOptions(), value: r.scopeId, disabled: !!routine },
        { name: 'days', label: 'Berulang setiap', type: 'days', value: r.days },
        { name: 'start', label: 'Jam mulai', type: 'time', value: r.start, required: true, half: true },
        { name: 'end', label: 'Jam selesai', type: 'time', value: r.end, required: true, half: true }
      ],
      onSave: d => {
        if (!d.title) return false;
        if (!d.days.length) { toast('Pilih minimal satu hari.'); return false; }
        if (badTime(d)) return false;
        save({ ...(routine || { id: newId(), createdAt: Date.now() }), ...d,
          scopeId: routine ? routine.scopeId : d.scopeId, type: 'routine', ...stamp() });
      },
      onDelete: routine && (() => removeUndo(routine))
    });
  }

  function scopeForm(b) {
    openForm({
      title: b ? 'Atur scope' : 'Scope baru',
      fields: [
        { name: 'name', label: 'Nama scope', value: b && b.name, required: true, max: 60 },
        { name: 'kind', label: 'Jenis', type: 'select', options: SCOPE_TYPES.map(t => [t, t]), value: b ? b.kind || 'Lainnya' : 'Kantor' },
        { name: 'desc', label: 'Keterangan', type: 'textarea', value: b && b.desc },
        { name: 'calendar', label: 'Kalender Google', type: 'select', value: b && b.gcal && b.gcal.owner === state.email ? b.gcal.id : '',
          options: [['', 'Otomatis (kalender sesuai nama scope)'],
            ...state.calendars.filter(c => c.writable).map(c => [c.id, c.id === 'primary' ? 'Kalender utama' : c.name])] },
        { name: 'columns', label: 'Kolom Kanban (satu baris satu kolom, baris terakhir = selesai)', type: 'textarea', rows: 5, required: true,
          value: b ? b.columns.map(c => c.name).join('\n') : 'Rencana\nDikerjakan\nSelesai' }
      ],
      onSave: d => {
        const names = d.columns.split('\n').map(s => s.trim()).filter(Boolean);
        if (!d.name || !names.length) { toast('Nama dan minimal satu kolom wajib diisi.'); return false; }
        // Pertahankan id kolom: cocokkan nama dulu, lalu posisi (kolom ganti nama).
        const previous = b ? b.columns : [];
        const used = new Set();
        const columns = names.map(n => {
          const match = previous.find(c => c.name === n && !used.has(c.id));
          if (match) used.add(match.id);
          return { id: match ? match.id : null, name: n };
        });
        columns.forEach((c, i) => {
          if (c.id) return;
          const at = previous[i];
          c.id = at && !used.has(at.id) ? at.id : newId();
          used.add(c.id);
        });
        const id = b ? b.id : newId();
        // Pilihan kalender hanya diubah bila daftar kalender sudah termuat.
        const gcal = d.calendar ? { id: d.calendar, owner: state.email }
          : state.calendars.length ? null : (b && b.gcal) || null;
        run(store.saveBoard(id, { ...(b ? boardData(b) : {}), name: d.name, kind: d.kind, desc: d.desc, columns,
          gcal, order: b ? b.order || 0 : Date.now() }));
        scheduleSync();
      },
      onDelete: b && (() => { state.detailId = null; run(store.deleteBoard(b.id)); })
    });
  }

  /* ---------- Bagian tampilan ---------- */

  function heading(title, ...actions) {
    return wrap('div', 'heading', el('h1', '', title), wrap('div', 'tools', ...actions));
  }
  function picker(value, options, onChange) {
    const s = el('select', 'picker');
    s.append(...options.map(([v, text]) => new Option(text, v)));
    s.value = value;
    s.onchange = () => onChange(s.value);
    return s;
  }
  function toggle(options, value, onChange) {
    return wrap('div', 'toggle', ...options.map(([v, text]) =>
      button(text, v === value ? 'active' : '', () => onChange(v))));
  }
  const empty = text => el('p', 'empty', text);
  // Alamat mencatat menu, supaya refresh dan tombol back kembali ke tempat yang sama.
  function readAddress() {
    const [page, id] = location.hash.slice(1).split('/');
    state.page = PAGES.some(p => p[0] === page) ? page : 'home';
    state.detailId = state.page === 'scopes' && id ? decodeURIComponent(id) : null;
  }
  const address = () => '#' + state.page + (state.page === 'scopes' && state.detailId ? '/' + encodeURIComponent(state.detailId) : '');
  window.addEventListener('popstate', () => { readAddress(); render(); });
  const go = (page, extra) => {
    Object.assign(state, { page, query: '' }, extra);
    if (location.hash !== address()) history.pushState(null, '', address());
    render();
    window.scrollTo(0, 0);
  };

  function taskRow(t) {
    const b = scope(t.scopeId);
    const done = isDone(t);
    const check = button(done ? '✓' : '', 'check' + (done ? ' on' : ''), e => { e.stopPropagation(); toggleDone(t); });
    check.setAttribute('aria-label', done ? 'Batalkan selesai' : 'Tandai selesai');
    const sub = [b.name, projectName(t), t.planDate && 'Jadwal ' + fmt(t.planDate) + (t.start ? ' ' + t.start : '')]
      .filter(Boolean).join(' · ');
    const badge = t.due ? el('span', 'badge' + (isLate(t) ? ' late' : ''),
      t.due === today() ? 'Hari ini' : fmt(t.due)) : null;
    return clickable(wrap('div', 'row-item ' + t.priority + (done ? ' done' : ''), check,
      wrap('div', 'info', el('div', 'title', t.title), el('small', '', sub)), badge), () => taskForm(t));
  }
  const taskList = (tasks, none) => tasks.length
    ? wrap('div', 'list', ...tasks.map(taskRow)) : empty(none);

  function group(title, tasks) {
    return tasks.length ? wrap('section', '', el('h3', '', title + ' (' + tasks.length + ')'),
      wrap('div', 'list', ...tasks.map(taskRow))) : null;
  }
  const byDue = (a, z) => (a.due || '9999').localeCompare(z.due || '9999') || a.createdAt - z.createdAt;
  function groupedTasks(tasks) {
    const week = addDays(today(), 7);
    const open = tasks.filter(t => !isDone(t)).sort(byDue);
    const done = tasks.filter(isDone).sort((a, z) => (z.doneAt || 0) - (a.doneAt || 0)).slice(0, 20);
    if (!tasks.length) return empty('Belum ada task.');
    return wrap('div', '',
      group('Terlambat', open.filter(isLate)),
      group('Tujuh hari ke depan', open.filter(t => !isLate(t) && t.due && t.due <= week)),
      group('Nanti', open.filter(t => t.due > week)),
      group('Tanpa tenggat', open.filter(t => !t.due)),
      group('Selesai', done));
  }

  function externalOn(date, scopeId) {
    // Acara yang sudah menjadi task terjadwal tidak ditampilkan dua kali.
    const linked = new Set(all('task').filter(t => t.planDate && t.gcal && t.gcal.owner === state.email)
      .map(t => t.gcal.eventId));
    const calendar = scopeId && scope(scopeId) && calendarOf(scope(scopeId));
    return state.external.filter(ev => ev.date <= date && date <= ev.lastDay && !linked.has(ev.eventId)
      && (!scopeId || (calendar !== 'primary' && ev.calendarId === calendar)))
      .map(ev => ({ ...ev, kind: 'google', open: () => externalForm(ev) }));
  }

  // Semua yang terjadwal pada satu tanggal: rutinitas, blok, task, dan jadwal Google.
  function events(date, scopeId) {
    const day = parse(date).getDay();
    return [
      ...all('routine', scopeId).filter(r => r.days.includes(day))
        .map(r => ({ ...r, kind: 'routine', open: () => routineForm(r) })),
      ...all('block', scopeId).filter(k => k.date === date)
        .map(k => ({ ...k, kind: 'block', open: () => blockForm(k) })),
      ...all('task', scopeId).filter(t => t.planDate === date)
        .map(t => ({ ...t, kind: 'task' + (isDone(t) ? ' done' : ''), open: () => taskForm(t) })),
      ...externalOn(date, scopeId)
    ].sort((a, z) => (a.start || '').localeCompare(z.start || ''));
  }
  const timeText = e => e.start ? e.start + (e.end ? '–' + e.end : '') : 'Tanpa jam';
  function agenda(date, scopeId) {
    const list = events(date, scopeId);
    if (!list.length) return empty('Tidak ada jadwal.');
    const clash = new Set(window.KanbanPlan.conflicts(list).flat());
    return wrap('div', 'list', ...list.map(e => clickable(wrap('div', 'row-item agenda ' + e.kind + (clash.has(e) ? ' clash' : ''),
      el('span', 'time', timeText(e)),
      wrap('div', 'info', el('div', 'title', e.title), el('small', '', (e.calName !== undefined ? e.calName : scope(e.scopeId).name) + (clash.has(e) ? ' · ⚠ bentrok' : '')))), e.open)));
  }

  function stats(tasks) {
    const done = tasks.filter(isDone);
    const weekAgo = Date.now() - 7 * 86400000;
    return {
      open: tasks.length - done.length,
      late: tasks.filter(isLate).length,
      week: done.filter(t => t.doneAt > weekAgo).length,
      percent: tasks.length ? Math.round(done.length / tasks.length * 100) : 0
    };
  }
  function figure(value, label, cls) {
    return wrap('div', 'figure ' + (cls || ''), el('strong', '', String(value)), el('span', '', label));
  }
  function progress(percent) {
    const bar = el('div', 'progress');
    const fill = el('div');
    fill.style.width = percent + '%';
    bar.append(fill);
    return bar;
  }
  function scopeCard(b) {
    const s = stats(all('task', b.id));
    const active = all('project', b.id).filter(p => p.status !== 'selesai').length;
    return clickable(wrap('article', 'tile',
      wrap('div', 'tile-head', el('h3', '', b.name), el('span', 'badge', b.kind || 'Lainnya')),
      b.desc ? el('p', 'muted', b.desc) : null,
      wrap('div', 'figures', figure(active, 'Project aktif'), figure(s.open, 'Task terbuka'),
        figure(s.late, 'Terlambat', s.late ? 'bad' : ''), figure(s.week, 'Selesai 7 hari')),
      progress(s.percent), el('small', 'muted', s.percent + '% task selesai')
    ), () => go('scopes', { detailId: b.id, detailTab: 'project' }));
  }
  function projectCard(p) {
    const tasks = all('task', p.scopeId).filter(t => t.projectId === p.id);
    const s = stats(tasks);
    const info = [scope(p.scopeId).name, p.status === 'selesai' ? 'Selesai' : 'Aktif',
      p.due && 'Target ' + fmt(p.due), tasks.length + ' task', s.late && s.late + ' terlambat'].filter(Boolean).join(' · ');
    const edit = button('Ubah', 'btn small', e => { e.stopPropagation(); projectForm(p); });
    return clickable(wrap('article', 'tile',
      wrap('div', 'tile-head', el('h3', '', p.name), edit),
      p.desc ? el('p', 'muted', p.desc) : null,
      el('small', 'muted', info), progress(s.percent), el('small', 'muted', s.percent + '% selesai')
    ), () => go('tasks', { scopeId: p.scopeId, projectId: p.id }));
  }
  function noteCard(n) {
    const info = [scope(n.scopeId).name, projectName(n), fmt(iso(new Date(n.updatedAt)))].filter(Boolean).join(' · ');
    return clickable(wrap('article', 'tile note', el('h3', '', n.title),
      el('p', 'muted', n.body || ''), el('small', 'muted', info)), () => noteForm(n));
  }
  const grid = (cards, none) => cards.length ? wrap('div', 'grid', ...cards) : empty(none);

  /* ---------- Halaman ---------- */

  function homePage() {
    const tasks = all('task');
    const open = tasks.filter(t => !isDone(t));
    const mins = window.KanbanPlan.busyMinutes(events(today()));
    const compact = localStorage.getItem('kanban-hero') === 'compact';
    const soon = addDays(today(), 7);
    const hour = new Date().getHours();
    const greeting = hour < 11 ? 'pagi' : hour < 15 ? 'siang' : hour < 18 ? 'sore' : 'malam';
    const chip = (value, label) => wrap('span', 'stat', el('b', '', String(value)), ' ' + label);
    const arabic = el('p', 'arab', 'كَمْ مِنْ عَمَلٍ يَتَصَوَّرُ بِصُوْرَةِ أَعْمَالِ الدُّنْيَا، وَيَصِيْرُ بِحُسْنِ النِّيَّةِ مِنْ أَعْمَالِ الْآخِرَةِ. وَكَمْ مِنْ عَمَلٍ يَتَصَوَّرُ بِصُوْرَةِ أَعْمَالِ الْآخِرَةِ، ثُمَّ يَصِيْرُ مِنْ أَعْمَالِ الدُّنْيَا بِسُوْءِ النِّيَّةِ');
    arabic.lang = 'ar';
    arabic.dir = 'rtl';
    return [
      wrap('section', 'hero' + (compact ? ' compact' : ''),
        wrap('div', 'hero-main',
          el('div', 'date', fmt(today(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })),
          el('div', '', 'Selamat ' + greeting + ', ' + state.profile.name),
          el('h1', '', 'Niatkan semua dengan yang baik, panjang umur segala hal baik'),
          el('p', 'intro', 'Aplikasi ini digunakan untuk produktivitas dan improvement diri: rencanakan waktu, selesaikan task, dan catat perkembanganmu.'),
          el('div', '', 'Hari ini ada:'),
          wrap('div', 'stats-row',
            chip(open.filter(t => t.due && t.due <= today()).length, 'task jatuh tempo'),
            chip(open.filter(t => t.due > today() && t.due <= addDays(today(), 3)).length, 'mendekati tenggat'),
            chip((mins / 60).toLocaleString('id-ID', { maximumFractionDigits: 1 }), 'jam terjadwal'),
            chip(all('project').filter(p => p.status !== 'selesai').length, 'project aktif')),
          wrap('div', 'tools',
            button('+ Task', 'btn solid', () => taskForm()),
            button('+ Blok waktu', 'btn', () => blockForm()),
            button('+ Catatan', 'btn', () => noteForm()),
            button('+ Project', 'btn', () => projectForm()),
            button(compact ? 'Tampilkan kutipan' : 'Ringkas', 'btn', () => {
              localStorage.setItem('kanban-hero', compact ? '' : 'compact');
              render();
            }))),
        wrap('blockquote', 'quote', arabic,
          el('p', 'meaning', '“Banyak amal perbuatan yang terlihat sebagai perbuatan duniawi, namun berubah menjadi amal akhirat (ibadah) karena baiknya niat. Dan banyak pula amal perbuatan yang terlihat sebagai amal akhirat, namun berubah menjadi amal duniawi karena buruknya niat.”'),
          el('cite', '', 'HIKMAH TENTANG NIAT'))),
      el('h2', '', 'Jadwal hari ini'), agenda(today()),
      el('h2', '', 'Perlu dikerjakan (terlambat dan 7 hari ke depan)'),
      taskList(open.filter(t => t.due && t.due <= soon).sort(byDue), 'Tidak ada task mendesak.')
    ];
  }

  /* ----- Jadwal ----- */

  function weekStart(date) {
    return addDays(date, -((parse(date).getDay() + 6) % 7));
  }
  function shiftCalendar(step) {
    if (state.calView === 'day') state.calDate = addDays(state.calDate, step);
    else if (state.calView === 'week') state.calDate = addDays(state.calDate, 7 * step);
    else {
      const d = parse(state.calDate);
      state.calDate = iso(new Date(d.getFullYear(), d.getMonth() + step, 1));
    }
    render();
  }

  function timeGrid(dates) {
    const lists = dates.map(d => events(d));
    const timed = lists.flat().filter(e => e.start);
    const first = Math.min(6, ...timed.map(e => Math.floor(minutes(e.start) / 60)));
    const last = Math.max(22, ...timed.map(e => Math.ceil(minutes(e.end || e.start) / 60) + (e.end ? 0 : 1)));
    const hours = Array.from({ length: last - first }, (_, i) => first + i);

    const corner = el('div', 'cal-head');
    const labels = wrap('div', 'cal-hours', corner, ...hours.map(h => {
      const n = el('div', 'hour', pad(h) + ':00');
      n.style.height = HOUR + 'px';
      return n;
    }));

    const columns = dates.map((date, i) => {
      const head = clickable(el('div', 'cal-head' + (date === today() ? ' today' : ''),
        fmt(date, { weekday: 'short', day: 'numeric' })), () => { state.calView = 'day'; state.calDate = date; render(); });
      // Task dengan tanggal tetapi tanpa jam tampil di bawah judul hari.
      lists[i].filter(e => !e.start).forEach(e => {
        const chip = el('div', 'chip ' + e.kind, e.title);
        chip.onclick = ev => { ev.stopPropagation(); e.open(); };
        head.append(chip);
      });

      const body = el('div', 'cal-body');
      body.style.height = hours.length * HOUR + 'px';
      body.onclick = ev => {
        if (ev.target !== body) return;
        const h = Math.min(23, first + Math.floor((ev.clientY - body.getBoundingClientRect().top) / HOUR));
        blockForm(null, { date, start: pad(h) + ':00', end: h === 23 ? '23:59' : pad(h + 1) + ':00' });
      };

      // Jadwal yang bertabrakan dibagi ke jalur bersebelahan.
      const back = window.KanbanPlan.background(lists[i]);
      const clash = new Set(window.KanbanPlan.conflicts(lists[i]).flat());
      back.forEach(e => {
        const [from, to] = window.KanbanPlan.span(e);
        const node = clickable(wrap('div', 'event backdrop ' + e.kind, el('b', '', e.title)), e.open);
        node.title = timeText(e) + ' · ' + e.title;
        node.style.top = (from - first * 60) / 60 * HOUR + 'px';
        node.style.height = (to - from) / 60 * HOUR - 2 + 'px';
        body.append(node);
      });
      const lanes = [];
      const placed = lists[i].filter(e => e.start && !back.has(e)).map(e => {
        const from = minutes(e.start);
        const to = e.end ? Math.max(minutes(e.end), from + 20) : from + 60;
        let lane = lanes.findIndex(end => end <= from);
        if (lane < 0) lane = lanes.length;
        lanes[lane] = to;
        return { e, from, to, lane };
      });
      placed.forEach(({ e, from, to, lane }) => {
        const node = clickable(wrap('div', 'event ' + e.kind + (clash.has(e) ? ' clash' : ''),
          el('b', '', (clash.has(e) ? '⚠ ' : '') + e.title), el('span', '', timeText(e))), e.open);
        node.title = timeText(e) + ' · ' + e.title + (clash.has(e) ? ' (bentrok)' : '');
        node.style.top = (from - first * 60) / 60 * HOUR + 'px';
        node.style.height = (to - from) / 60 * HOUR - 2 + 'px';
        // Jadwal latar diberi ruang di kiri supaya tetap terlihat dan bisa diklik.
        const inset = back.size ? 18 : 0;
        node.style.left = `calc(${inset}px + (100% - ${inset}px) * ${lane / lanes.length})`;
        node.style.width = `calc((100% - ${inset}px) / ${lanes.length})`;
        if (e.color) node.style.borderLeft = '4px solid ' + e.color;
        body.append(node);
      });
      return wrap('div', 'cal-col', head, body);
    });

    // Samakan tinggi judul hari agar jam sejajar.
    const maxChips = Math.max(0, ...lists.map(l => l.filter(e => !e.start).length));
    [corner, ...columns.map(c => c.firstChild)].forEach(h => { h.style.height = 34 + maxChips * 22 + 'px'; });
    return wrap('div', 'cal ' + (dates.length > 1 ? 'week' : 'single'), labels, ...columns);
  }

  // Kalender yang disembunyikan di tampilan Bulan (hanya di perangkat ini, sinkron tidak terpengaruh).
  const HIDDEN_KEY = 'kanban-hidden-calendars';
  function hiddenCalendars() {
    try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY)) || []); } catch (e) { return new Set(); }
  }
  function calendarFilter() {
    const list = new Map(state.external.map(ev => [ev.calendarId, ev]));
    if (list.size < 2) return null;
    const hidden = hiddenCalendars();
    const box = wrap('details', 'cal-filter',
      el('summary', 'btn small', 'Kalender (' + [...list.keys()].filter(id => !hidden.has(id)).length + '/' + list.size + ')'));
    box.open = state.filterOpen;
    box.ontoggle = () => { state.filterOpen = box.open; };
    box.append(wrap('div', 'cal-filter-list', ...[...list].map(([id, ev]) => {
      const dot = el('i');
      dot.style.background = ev.color || '#188038';
      const node = button('', 'cal-toggle' + (hidden.has(id) ? ' off' : ''), () => {
        hidden.has(id) ? hidden.delete(id) : hidden.add(id);
        localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
        render();
      });
      node.append(dot, ev.calName.trim() || 'Kalender');
      return node;
    })));
    return box;
  }
  function monthChip(e) {
    const title = e.title.replace(/^\[[^\]]*\]\s*/, '');
    const holiday = e.kind === 'google' && e.calendarId.includes('#holiday@');
    const node = wrap('div', 'chip ' + e.kind + (holiday ? ' holiday' : ''),
      e.start ? el('b', '', e.start) : null, ' ' + title);
    node.title = timeText(e) + ' · ' + e.title + (e.calName ? ' (' + e.calName.trim() + ')' : '');
    if (e.color && !holiday) {
      node.style.borderLeftColor = e.color;
      node.style.background = e.color + '2e';
    }
    return node;
  }

  function monthGrid() {
    const d = parse(state.calDate);
    const month = d.getMonth();
    const first = new Date(d.getFullYear(), month, 1);
    const start = weekStart(iso(first));
    // Hanya minggu yang berisi tanggal bulan ini.
    const weeks = Math.ceil(((first.getDay() + 6) % 7 + new Date(d.getFullYear(), month + 1, 0).getDate()) / 7);
    const cells = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
    const hidden = hiddenCalendars();
    return wrap('div', 'month', ...[1, 2, 3, 4, 5, 6, 0].map(i => el('div', 'month-head', DAYS[i])),
      ...cells.map(date => {
        // Hari libur dan acara tanpa jam di atas, sisanya urut jam.
        const list = events(date).filter(e => e.kind !== 'routine' && !(e.kind === 'google' && hidden.has(e.calendarId)));
        const cell = el('div', 'day' + (parse(date).getMonth() !== month ? ' out' : '') + (date === today() ? ' today' : ''));
        cell.append(el('strong', '', String(parse(date).getDate())), ...list.slice(0, 6).map(monthChip));
        if (list.length > 6) cell.append(el('small', 'more', '+' + (list.length - 6) + ' lagi'));
        return clickable(cell, () => { state.calView = 'day'; state.calDate = date; render(); });
      }));
  }

  function openAssistant() {
    const names = new Map(state.external.map(ev => [ev.calendarId, ev.calName.trim() || 'Kalender']));
    window.KanbanAI.open({
      calendars: [...names].map(([id, name]) => ({ id, name })),
      notice: store.connectCalendar && !state.extRange
        ? 'Jadwal Google Calendar belum dimuat. Klik Hubungkan Calendar dulu supaya analisisnya lengkap.' : '',
      events: date => events(date).map(e => ({ title: e.title, start: e.start, end: e.end, kind: e.kind, calendarId: e.calendarId,
        source: e.calName !== undefined ? e.calName : scope(e.scopeId).name })),
      tasks: all('task').filter(t => !isDone(t)).map(t => ({ title: t.title, scope: scope(t.scopeId).name, due: t.due,
        priority: t.priority, planDate: t.planDate, start: t.start, end: t.end, estimate: t.estimate }))
    });
  }

  function calendarPage() {
    // Pindah ke tanggal di luar rentang yang sudah diambil: ambil lagi.
    if (state.extRange && (state.calDate < state.extRange.from || state.calDate > state.extRange.to)) scheduleSync(300);
    const monday = weekStart(state.calDate);
    const title = state.calView === 'day' ? fmt(state.calDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : state.calView === 'week' ? fmt(monday) + ' – ' + fmt(addDays(monday, 6), { day: 'numeric', month: 'short', year: 'numeric' })
      : fmt(state.calDate, { month: 'long', year: 'numeric' });
    return [
      heading('Time Blocking',
        button('✨ AI Schedule Assistant', 'btn ai-open', openAssistant),
        button('+ Rutinitas', 'btn', () => routineForm()),
        button('+ Blok waktu', 'btn primary', () => blockForm(null, { date: state.calDate }))),
      wrap('div', 'tools',
        button('‹', 'btn small', () => shiftCalendar(-1)),
        button('Hari ini', 'btn small', () => { state.calDate = today(); render(); }),
        button('›', 'btn small', () => shiftCalendar(1)),
        el('strong', '', title), el('span', 'grow'),
        toggle([['day', 'Hari'], ['week', 'Minggu'], ['month', 'Bulan']], state.calView, v => { state.calView = v; render(); })),
      wrap('div', 'legend', el('span', 'chip routine', 'Rutin'), el('span', 'chip block', 'Blok jadwal'), el('span', 'chip task', 'Task terjadwal'), el('span', 'chip google', 'Google Calendar')),
      state.calView === 'month' ? calendarFilter() : null,
      state.calView === 'month' ? monthGrid()
        : timeGrid(state.calView === 'day' ? [state.calDate] : Array.from({ length: 7 }, (_, i) => addDays(monday, i)))
    ];
  }

  /* ----- Scope ----- */

  function scopesPage() {
    const b = scope(state.detailId);
    if (!b) {
      const kinds = SCOPE_TYPES.filter(k => state.boards.some(x => (x.kind || 'Lainnya') === k));
      return [
        heading('Scope Kerja',
          button('Unduh data', 'btn', backup),
          isSuper() && store.connectCalendar ? button('Impor data lama', 'btn', importForm) : null,
          isSuper() ? button('+ Scope baru', 'btn primary', () => scopeForm(null)) : null),
        el('p', 'muted', 'Setiap scope (kantor, freelance, usaha) punya project, task, catatan, dan jadwal sendiri.'),
        ...kinds.flatMap(k => [el('h2', '', k), grid(state.boards.filter(x => (x.kind || 'Lainnya') === k).map(scopeCard), '')]),
        state.boards.length ? null : empty('Belum ada scope.')
      ];
    }
    const s = stats(all('task', b.id));
    const projects = all('project', b.id);
    const tab = state.detailTab;
    let content;
    if (tab === 'project') {
      content = [wrap('div', 'tools', button('+ Project', 'btn primary', () => projectForm())),
        grid(projects.map(projectCard), 'Belum ada project di scope ini.')];
    } else if (tab === 'task') {
      content = [wrap('div', 'tools', button('+ Task', 'btn primary', () => taskForm()),
        button('Buka Kanban', 'btn', () => go('tasks', { scopeId: b.id, projectId: '', taskView: 'kanban' }))),
        groupedTasks(all('task', b.id))];
    } else if (tab === 'note') {
      content = [wrap('div', 'tools', button('+ Catatan', 'btn primary', () => noteForm())),
        grid(all('note', b.id).sort((a, z) => z.updatedAt - a.updatedAt).map(noteCard), 'Belum ada catatan.')];
    } else {
      content = [wrap('div', 'tools', button('+ Blok waktu', 'btn primary', () => blockForm()),
        button('+ Rutinitas', 'btn', () => routineForm())),
        ...Array.from({ length: 7 }, (_, i) => addDays(today(), i))
          .filter(d => events(d, b.id).length)
          .flatMap(d => [el('h3', '', fmt(d, { weekday: 'long', day: 'numeric', month: 'short' })), agenda(d, b.id)])];
      if (content.length === 1) content.push(empty('Tidak ada jadwal 7 hari ke depan.'));
    }
    return [
      button('‹ Scope Kerja', 'link', () => go('scopes', { detailId: null })),
      heading(b.name, isSuper() ? button('Atur scope', 'btn', () => scopeForm(b)) : null),
      el('p', 'muted', [b.kind || 'Lainnya', b.desc].filter(Boolean).join('. ')),
      wrap('div', 'figures', figure(projects.filter(p => p.status !== 'selesai').length, 'Project aktif'),
        figure(s.open, 'Task terbuka'), figure(s.late, 'Terlambat', s.late ? 'bad' : ''), figure(s.percent + '%', 'Task selesai')),
      wrap('div', 'tools', toggle([['project', 'Project'], ['task', 'Task'], ['note', 'Catatan'], ['jadwal', 'Jadwal']],
        tab, v => { state.detailTab = v; render(); })),
      ...content
    ];
  }

  /* ----- Kanban ----- */

  function kanbanCard(t, b, index) {
    const node = el('article', 'card ' + t.priority);
    node.draggable = true;
    node.ondragstart = e => e.dataTransfer.setData('text/plain', t.id);
    clickable(node, () => taskForm(t));
    const meta = el('div', 'meta');
    const project = projectName(t);
    if (project) meta.append(el('span', 'badge', project));
    if (t.assignee) meta.append(el('span', '', t.assignee));
    if (t.due) meta.append(el('span', isLate(t) ? 'late' : '', (isLate(t) ? 'Telat: ' : 'Tenggat: ') + fmt(t.due)));
    if (t.planDate) meta.append(el('span', '', 'Jadwal: ' + fmt(t.planDate) + (t.start ? ' ' + t.start : '')));
    if (t.checklist && t.checklist.length) {
      meta.append(el('span', '', t.checklist.filter(i => i.done).length + '/' + t.checklist.length + ' tugas'));
    }
    // Tombol geser untuk layar sentuh (drag & drop hanya jalan di PC).
    const move = el('div', 'move');
    [[-1, '‹'], [1, '›']].forEach(([step, label]) => {
      const target = b.columns[index + step];
      if (!target) return;
      const btn = button(label, '', e => { e.stopPropagation(); moveTask(t, target.id); });
      btn.title = 'Pindah ke ' + target.name;
      btn.setAttribute('aria-label', btn.title);
      move.append(btn);
    });
    node.append(el('div', 'card-title', t.title), meta, move);
    return node;
  }

  function kanban(b, tasks) {
    return wrap('div', 'columns', ...b.columns.map((col, index) => {
      const cards = tasks.filter(t => columnOf(t, b) === col.id).sort(byDue);
      const section = wrap('section', 'column',
        wrap('h3', '', col.name, el('span', 'count', String(cards.length))),
        wrap('div', 'cards', ...cards.map(t => kanbanCard(t, b, index))),
        button('+ Tambah task', 'add', () => taskForm(null, { scopeId: b.id, columnId: col.id, projectId: state.projectId })));
      section.ondragover = e => { e.preventDefault(); section.classList.add('over'); };
      section.ondragleave = () => section.classList.remove('over');
      section.ondrop = e => {
        e.preventDefault();
        section.classList.remove('over');
        const task = all('task', b.id).find(t => t.id === e.dataTransfer.getData('text/plain'));
        if (task) moveTask(task, col.id);
      };
      return section;
    }));
  }

  function searchBox(placeholder, onInput) {
    const input = el('input', 'search');
    input.type = 'search';
    input.id = 'search';
    input.placeholder = placeholder;
    input.value = state.query;
    input.oninput = () => { state.query = input.value; onInput(); };
    return input;
  }

  function tasksPage() {
    const view = state.taskView;
    // Kanban butuh satu scope karena tiap scope punya kolom sendiri.
    if (!scope(state.scopeId) && (view === 'kanban' || state.scopeId)) {
      // Scope terakhir yang dibuka; kalau belum ada, yang task terbukanya paling banyak.
      const openCount = b => all('task', b.id).filter(t => !isDone(t)).length;
      const last = scope(localStorage.getItem('kanban-last-scope'));
      const busiest = state.boards.slice().sort((a, z) => openCount(z) - openCount(a))[0];
      state.scopeId = view === 'kanban' && state.boards[0] ? (last || busiest).id : '';
    }
    if (state.projectId && !all('project', state.scopeId).some(p => p.id === state.projectId)) state.projectId = '';
    const scopeChoices = view === 'kanban' ? scopeOptions() : [['', 'Semua scope'], ...scopeOptions()];
    const result = el('div');
    const fill = () => {
      const q = state.query.toLowerCase();
      const tasks = all('task', state.scopeId)
        .filter(t => !state.projectId || t.projectId === state.projectId)
        .filter(t => !q || (t.title + ' ' + (t.assignee || '')).toLowerCase().includes(q));
      const b = scope(state.scopeId);
      result.replaceChildren(view === 'kanban' ? (b ? kanban(b, tasks) : empty('Belum ada scope.')) : groupedTasks(tasks));
    };
    fill();
    return [
      heading('Task & Kanban', button('+ Task', 'btn primary', () => taskForm(null, { projectId: state.projectId }))),
      wrap('div', 'tools',
        picker(state.scopeId, scopeChoices, v => { localStorage.setItem('kanban-last-scope', v); state.scopeId = v; state.projectId = ''; render(); }),
        picker(state.projectId, [['', 'Semua project'], ...all('project', state.scopeId).map(p => [p.id, p.name])],
          v => { state.projectId = v; render(); }),
        toggle([['kanban', 'Kanban'], ['list', 'Daftar']], view, v => { state.taskView = v; render(); })),
      searchBox('Cari task atau penanggung jawab', fill),
      result
    ];
  }

  const activity = b => all('task', b.id).filter(t => !isDone(t)).length * 2
    + all('project', b.id).filter(p => p.status !== 'selesai').length;
  function trackerPage() {
    if (state.trackerScope && !scope(state.trackerScope)) state.trackerScope = '';
    const id = state.trackerScope;
    const s = stats(all('task', id));
    const projects = all('project', id).sort((a, z) => (a.status || '').localeCompare(z.status || '') || (a.due || '9999').localeCompare(z.due || '9999'));
    return [
      heading('Tracker Project & Task',
        button('+ Project', 'btn', () => projectForm()),
        button('+ Task', 'btn primary', () => taskForm(null, id ? { scopeId: id } : {}))),
      wrap('div', 'tools', picker(id, [['', 'Semua scope'], ...scopeOptions()], v => { state.trackerScope = v; render(); })),
      wrap('div', 'figures', figure(s.open, 'Task terbuka'), figure(s.late, 'Terlambat', s.late ? 'bad' : ''),
        figure(s.week, 'Selesai 7 hari'), figure(s.percent + '%', 'Task selesai')),
      el('h2', '', 'Per scope'), grid(state.boards.filter(b => !id || b.id === id)
        .sort((a, z) => activity(z) - activity(a)).map(scopeCard), 'Belum ada scope.'),
      el('h2', '', 'Per project'), grid(projects.map(projectCard), 'Belum ada project.'),
      el('h2', '', 'Task terlambat'), taskList(all('task', id).filter(isLate).sort(byDue), 'Tidak ada yang terlambat.')
    ];
  }

  function notesPage() {
    if (state.noteScope && !scope(state.noteScope)) state.noteScope = '';
    const result = el('div');
    const fill = () => {
      const q = state.query.toLowerCase();
      const notes = all('note', state.noteScope)
        .filter(n => !q || (n.title + ' ' + (n.body || '')).toLowerCase().includes(q))
        .sort((a, z) => z.updatedAt - a.updatedAt);
      result.replaceChildren(grid(notes.map(noteCard), 'Belum ada catatan.'));
    };
    fill();
    return [
      heading('Catatan', button('+ Catatan', 'btn primary', () => noteForm())),
      wrap('div', 'tools', picker(state.noteScope, [['', 'Semua scope'], ...scopeOptions()], v => { state.noteScope = v; render(); })),
      searchBox('Cari catatan', fill),
      result
    ];
  }

  const VIEWS = { home: homePage, calendar: calendarPage, scopes: scopesPage, tasks: tasksPage, tracker: trackerPage, notes: notesPage };

  function render() {
    if (!state.profile) return;
    const app = $('app');
    const scroller = () => app.querySelector('.columns, .cal, .month');
    const left = scroller() ? scroller().scrollLeft : 0;
    const focused = document.activeElement && document.activeElement.id === 'search';
    app.dataset.page = state.page;
    app.replaceChildren(...VIEWS[state.page]().filter(Boolean));
    if (scroller()) scroller().scrollLeft = left;
    if (focused && $('search')) $('search').focus();
    $('nav').replaceChildren(...PAGES.map(([id, label]) =>
      button(label, id === state.page ? 'active' : '', () => go(id, id === 'scopes' ? { detailId: null } : {}))));
  }

  /* ---------- Tim ---------- */

  function renderMemberBoards(selected) {
    const box = $('memberBoards');
    box.replaceChildren(box.querySelector('legend'), ...state.boards.map(b => {
      const check = el('input');
      check.type = 'checkbox';
      check.value = b.id;
      check.checked = selected.includes(b.id);
      return wrap('label', '', check, ' ' + b.name);
    }));
  }

  function renderMembers() {
    $('memberList').replaceChildren(...state.users.map(u => {
      const info = el('div', 'info', u.name);
      info.append(el('small', '', u.id + ' · ' + (u.role === 'super' ? 'Super User' : 'User Terbatas')));
      const li = wrap('li', '', info);
      li.append(button('Ubah', 'btn small', () => {
        const form = $('formMember');
        form.elements.name.value = u.name;
        form.elements.email.value = u.id;
        form.elements.role.value = u.role;
        renderMemberBoards(u.boards || []);
        syncRole();
      }));
      // Pemilik dan akun sendiri tidak bisa dihapus supaya tidak terkunci.
      if (u.id !== state.email && u.id !== window.KANBAN_OWNER) {
        li.append(button('Hapus', 'btn small danger', () => {
          if (confirm('Cabut akses ' + u.id + '?')) run(store.deleteUser(u.id));
        }));
      }
      return li;
    }));
  }

  const syncRole = () => { $('memberBoards').hidden = $('formMember').elements.role.value === 'super'; };
  $('formMember').elements.role.onchange = syncRole;

  $('formMember').onsubmit = e => {
    e.preventDefault();
    const form = $('formMember');
    const email = form.elements.email.value.trim().toLowerCase();
    const role = form.elements.role.value;
    if ((email === state.email || email === window.KANBAN_OWNER) && role !== 'super') {
      return toast('Peran akun ini harus tetap Super User.');
    }
    const boards = [...$('memberBoards').querySelectorAll('input:checked')].map(i => i.value);
    run(store.saveUser(email, { name: form.elements.name.value.trim(), role, boards }));
    form.reset();
    renderMemberBoards([]);
    syncRole();
    toast('Anggota disimpan.');
  };

  /* ---------- Sesi ---------- */

  function stop(...names) {
    names.forEach(n => { if (stops[n]) stops[n](); stops[n] = null; });
  }
  function stopItems() {
    itemStops.forEach(off => off());
    itemStops.clear();
    state.items = {};
  }

  function showGate(msg, { login = false, switchAccount = false } = {}) {
    $('app').hidden = true;
    $('nav').hidden = true;
    $('topbar').hidden = true;
    $('gate').hidden = false;
    $('gateMsg').textContent = msg;
    $('btnLogin').hidden = !login;
    $('btnSwitch').hidden = !switchAccount;
  }

  async function onUser(user) {
    stop('profile', 'boards', 'users');
    stopItems();
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    Object.assign(state, { email: user && user.email, profile: null, boards: [], users: [],
      scopeId: '', noteScope: '', projectId: '', calDate: today(), external: [], extRange: null });
    readAddress();
    if (!user) return showGate('Masuk dengan akun Google yang sudah didaftarkan.', { login: true });

    showGate('Memuat data...');
    try { await store.bootstrap(user.email); } catch (err) { window.kanbanError(err); }

    stops.profile = store.watchProfile(user.email, profile => {
      if (!profile) {
        stop('boards', 'users');
        stopItems();
        state.profile = null;
        return showGate(user.email + ' belum terdaftar. Minta Super User menambahkan Anda.', { switchAccount: true });
      }
      const old = state.profile;
      state.profile = profile;
      $('gate').hidden = true;
      $('app').hidden = $('nav').hidden = $('topbar').hidden = false;
      $('who').textContent = profile.name + (profile.role === 'super' ? ' (Super User)' : '');
      $('btnTeam').hidden = !isSuper() || store.demo;
      $('btnLogout').hidden = store.demo;
      calendarButton();
      render();
      const same = old && old.role === profile.role && String(old.boards) === String(profile.boards);
      if (!same) watchBoards();
    });
  }

  function watchBoards() {
    stop('boards', 'users');
    stopItems();
    stops.boards = store.watchBoards(state.profile, boards => {
      state.boards = boards.sort((a, b) => (a.order || 0) - (b.order || 0));
      const ids = new Set(boards.map(b => b.id));
      itemStops.forEach((off, id) => {
        if (ids.has(id)) return;
        off();
        itemStops.delete(id);
        delete state.items[id];
      });
      ids.forEach(id => {
        if (itemStops.has(id)) return;
        itemStops.set(id, () => {});
        itemStops.set(id, store.watchCards(id, items => { state.items[id] = items; render(); scheduleSync(); }));
      });
      render();
    });
    if (isSuper()) {
      stops.users = store.watchUsers(users => {
        state.users = users;
        if ($('dlgTeam').open) renderMembers();
      });
    }
  }

  /* ---------- Mulai ---------- */

  $('btnTeam').onclick = () => {
    $('formMember').reset();
    renderMembers();
    renderMemberBoards([]);
    syncRole();
    $('dlgTeam').showModal();
  };
  $('btnLogin').onclick = () => run(store.signIn());
  $('btnLogout').onclick = $('btnSwitch').onclick = () => {
    sessionStorage.removeItem(TOKEN_KEY);
    run(store.signOut());
  };
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.onclick = () => btn.closest('dialog').close();
  });

  window.createStore().then(s => {
    store = s;
    $('demoBanner').hidden = !s.demo;
    s.onAuth(onUser);
  }).catch(err => {
    console.error(err);
    showGate('Gagal memuat Firebase. Cek koneksi dan firebase-config.js.');
  });
})();
