// Membaca spreadsheet aplikasi lama (hanya tab kerja; keuangan dan check-in tidak dibaca).
(function () {
  const TABS = ['Workspace', 'Project', 'Task', 'WorkNote', 'Routine', 'Schedule'];
  // Workspace lama yang diarsipkan digabung ke penerusnya.
  const SUCCESSOR = { 'WS-001': 'WS-015', 'WS-005': 'WS-015', 'WS-008': 'WS-015', 'WS-003': 'WS-016', 'WS-010': 'WS-016',
    'WS-004': 'WS-017', 'WS-009': 'WS-017', 'WS-007': 'WS-018', 'WS-011': 'WS-018', 'WS-014': 'WS-018' };
  const OLD = 'arsip-lama';

  async function read({ token, sheetId }) {
    const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + sheetId + '/values:batchGet?' +
      TABS.map(t => 'ranges=' + t).join('&'), { headers: { Authorization: 'Bearer ' + token } });
    const body = await res.json();
    if (!res.ok) throw new Error((body.error && body.error.message) || 'Sheets ' + res.status);
    return Object.fromEntries(TABS.map((tab, i) => {
      const [head = [], ...rows] = body.valueRanges[i].values || [];
      return [tab, rows.map(r => Object.fromEntries(head.map((h, j) => [h, String(r[j] || '')])))];
    }));
  }

  function build(sheets, { today, owner }) {
    const stamp = s => Date.parse(s) || Date.now();
    const eventId = s => (s || '').split('@')[0];
    const active = sheets.Workspace.filter(w => w.status === 'Aktif');
    const activeIds = new Set(active.map(w => w.workspace_id));
    const scopeOf = ws => {
      const target = activeIds.has(ws) ? ws : SUCCESSOR[ws];
      return activeIds.has(target) ? 'lama-' + target : OLD;
    };
    const columns = [{ id: 'todo', name: 'To do' }, { id: 'proses', name: 'Proses' }, { id: 'selesai', name: 'Selesai' }];
    const scopes = active.map((w, i) => ({ id: 'lama-' + w.workspace_id, data: {
      name: w.name.replace(/\s+/g, ' ').trim(), kind: ['Kantor', 'Freelance', 'Usaha', 'Pribadi'].includes(w.type) ? w.type : 'Lainnya',
      desc: w.description, columns, order: 100 + i } }));

    const items = [];
    const add = (scopeId, id, data) => items.push({ scopeId, id, data });
    const tasks = sheets.Task.filter(t => t.title && t.status !== 'Arsip');
    const notes = sheets.WorkNote.filter(n => n.status !== 'Arsip');
    const used = new Set([...tasks, ...notes].map(x => x.project_id).filter(Boolean));
    const projects = sheets.Project.filter(p => p.status !== 'Arsip' || used.has(p.project_id));

    // Project mengikuti scope tempat task-nya berada.
    const projectScope = Object.fromEntries(projects.map(p => [p.project_id, scopeOf(p.workspace_id)]));
    projects.forEach(p => add(projectScope[p.project_id], p.project_id, {
      type: 'project', name: p.name, desc: p.description, due: p.due_date,
      status: p.status === 'Aktif' && (!p.due_date || p.due_date >= today) ? 'aktif' : 'selesai',
      createdAt: stamp(p.created_at), updatedAt: stamp(p.updated_at) }));
    const keepProject = (id, scopeId) => projectScope[id] === scopeId ? id : '';

    tasks.forEach(t => {
      const scopeId = scopeOf(t.workspace_id);
      const done = t.status === 'Selesai';
      const [planDate = '', start = ''] = done ? [] : t.start_time.split('T');
      const [endDate, end = ''] = t.end_time.split('T');
      const data = { type: 'task', title: t.title, desc: t.notes, priority: (t.priority || 'Sedang').toLowerCase(),
        columnId: done ? 'selesai' : t.status === 'Proses' ? 'proses' : 'todo', projectId: keepProject(t.project_id, scopeId),
        due: t.due_date, planDate, start, end: planDate && endDate === planDate ? end : '', checklist: [], assignee: '',
        doneAt: done ? stamp(t.done_at || t.updated_at) : null, createdAt: stamp(t.created_at), updatedAt: stamp(t.updated_at) };
      if (planDate && t.calendar_event_id) data.gcal = { calendarId: 'primary', eventId: eventId(t.calendar_event_id), owner };
      add(scopeId, t.task_id, data);
    });

    notes.forEach(n => {
      const scopeId = scopeOf(n.workspace_id);
      const body = [...new Set([n.result, n.obstacle, n.next_action, n.attachment_url].filter(Boolean))].join('\n\n');
      add(scopeId, n.note_id, { type: 'note', title: n.activity || 'Catatan', body, projectId: keepProject(n.project_id, scopeId),
        createdAt: stamp(n.created_at), updatedAt: stamp(n.updated_at) });
    });

    if (items.some(i => i.scopeId === OLD)) {
      scopes.push({ id: OLD, data: { name: 'Arsip lama', kind: 'Lainnya', desc: 'Data dari scope yang sudah diarsipkan.',
        columns, order: 200, noCalendar: true } });
    }

    // Jadwal dan rutinitas sudah ada di Google Calendar: cukup dipindahkan ke kalender scope-nya.
    const moves = [];
    sheets.Routine.filter(r => r.status === 'Aktif' && activeIds.has(r.workspace_id) && r.calendar_series_id
      && (!r.end_date || r.end_date >= today))
      .forEach(r => moves.push({ eventId: eventId(r.calendar_series_id), scopeId: 'lama-' + r.workspace_id }));
    sheets.Schedule.filter(s => s.status === 'Aktif' && activeIds.has(s.workspace_id) && s.calendar_event_id
      && s.start_time.slice(0, 10) >= today)
      .forEach(s => moves.push({ eventId: eventId(s.calendar_event_id), scopeId: 'lama-' + s.workspace_id }));
    items.filter(i => i.data.gcal).forEach(i => moves.push({ eventId: i.data.gcal.eventId, scopeId: i.scopeId }));

    const counts = { project: 0, task: 0, note: 0 };
    items.forEach(i => counts[i.data.type]++);
    return { scopes, items, moves, counts };
  }

  window.KanbanImport = { read, build };
})();
