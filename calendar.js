// Sinkron dua arah dengan Google Calendar (kalender utama pengguna).
// Email pengingat dikirim oleh Google Calendar sendiri.
(function () {
  const ROOT = 'https://www.googleapis.com/calendar/v3';
  const eventsPath = calendarId => '/calendars/' + encodeURIComponent(calendarId) + '/events';

  function client(token, fetchFn) {
    const doFetch = fetchFn || window.fetch.bind(window);
    return async function request(method, path, payload) {
      const res = await doFetch(ROOT + path, {
        method,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: payload && JSON.stringify(payload)
      });
      if (res.ok) return res.status === 204 ? null : res.json();
      const detail = await res.json().catch(() => ({}));
      const err = new Error((detail.error && detail.error.message) || 'Calendar ' + res.status);
      err.status = res.status;
      throw err;
    };
  }
  const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const pad = n => String(n).padStart(2, '0');
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const addDays = (s, n) => { const d = new Date(s + 'T00:00'); d.setDate(d.getDate() + n); return iso(d); };

  // ID acara dibuat tetap dari ID data, jadi tidak pernah ada acara ganda.
  const eventId = (scopeId, id, suffix) => 'kp' + Array.from(new TextEncoder().encode(scopeId + '/' + id))
    .map(b => b.toString(16).padStart(2, '0')).join('') + suffix;

  function plusHour(t) {
    const m = Math.min(23 * 60 + 59, Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + 60);
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  }
  const signature = e => JSON.stringify([e.title, e.date, e.start, e.end, e.days || null]);

  // Ubah data aplikasi menjadi daftar acara yang seharusnya ada di Calendar.
  function entries({ tasks, blocks, routines, projects = [] }) {
    const list = [];
    const add = (kind, item, suffix, fields) => {
      const e = { kind, item, id: eventId(item.scopeId, item.id, suffix), title: item.title,
        scopeName: item.scopeName, done: !!item.done, updatedAt: item.updatedAt || 0,
        start: '', end: '', calendarId: item.calendarId || 'primary', ...fields };
      if (e.start && (!e.end || e.end <= e.start)) e.end = plusHour(e.start);
      if (!e.start) e.end = '';
      list.push(e);
    };
    tasks.forEach(t => {
      if (t.planDate) {
        add('plan', t, 's', { date: t.planDate, start: t.start || '', end: t.end || '' });
        if (t.linked) list[list.length - 1].link = t.linked;
      }
      if (t.due && !t.done) add('due', t, 'd', { date: t.due });
    });
    blocks.forEach(b => add('block', b, 'b', { date: b.date, start: b.start, end: b.end }));
    routines.forEach(r => {
      // Tanggal awal harus jatuh pada salah satu hari yang berulang.
      let date = iso(new Date(r.createdAt || Date.now()));
      while (!r.days.includes(new Date(date + 'T00:00').getDay())) date = addDays(date, 1);
      add('routine', r, 'r', { date, start: r.start, end: r.end, days: r.days });
    });
    projects.filter(p => p.status !== 'selesai').forEach(p => {
      const date = p.due || iso(new Date(p.createdAt || Date.now()));
      add('project', { ...p, title: p.name }, 'p', { date });
    });
    return list;
  }

  function reminders(e) {
    const email = minutes => ({ method: 'email', minutes });
    const popup = minutes => ({ method: 'popup', minutes });
    if (e.done) return [];
    if (e.kind === 'project') return [popup(900)];
    if (e.kind === 'due') return [email(900), popup(900)]; // jam 09.00 sehari sebelumnya
    if (e.kind === 'plan') return e.start ? [email(60), popup(10)] : [email(900)];
    return [popup(10)]; // blok dan rutinitas tanpa email supaya inbox tidak penuh
  }

  function body(e) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const at = time => ({ dateTime: e.date + 'T' + time + ':00', timeZone });
    return {
      summary: (e.done ? '✓ ' : '') + ({ due: 'Tenggat: ', project: 'Project: ' }[e.kind] || '') + e.title,
      description: 'Dari Kanban Project' + (e.scopeName ? ' · ' + e.scopeName : ''),
      status: 'confirmed',
      start: e.start ? at(e.start) : { date: e.date },
      end: e.start ? at(e.end) : { date: addDays(e.date, 1) },
      recurrence: e.days ? ['RRULE:FREQ=WEEKLY;BYDAY=' + e.days.map(d => BYDAY[d]).join(',')] : undefined,
      reminders: { useDefault: false, overrides: reminders(e) },
      extendedProperties: { private: { kp: '1', sig: signature(e), done: e.done ? '1' : '0' } }
    };
  }

  function read(event) {
    const title = (event.summary || '').replace(/^✓ /, '').replace(/^(Tenggat|Project): /, '').replace(/^\[Task\] /, '').trim();
    if (event.start.date) return { title, date: event.start.date, start: '', end: '' };
    const a = new Date(event.start.dateTime);
    const z = new Date(event.end.dateTime);
    const time = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
    return { title, date: iso(a), start: time(a), end: iso(z) === iso(a) ? time(z) : '23:59' };
  }

  // apply(entry, perubahan) dipanggil bila acara diubah di Calendar; null = dihapus di Calendar.
  // calendars = semua kalender yang bisa ditulis, supaya acara yang pindah scope ikut dibersihkan.
  async function sync({ token, data, apply, calendars = [], fetchFn }) {
    const request = client(token, fetchFn);
    const tally = { toCalendar: 0, fromCalendar: 0, removed: 0 };
    const oldest = addDays(iso(new Date()), -30);
    const list = entries(data);
    const targets = new Set(['primary', ...calendars, ...list.filter(e => !e.link).map(e => e.calendarId)]);

    // Acara asli milik pengguna: hanya judul dan waktunya yang disentuh, tidak pernah dihapus.
    async function syncLinked(e) {
      const get = async calendarId => {
        try {
          const ev = await request('GET', eventsPath(calendarId) + '/' + e.link.eventId);
          return ev.status === 'cancelled' ? null : { ev, path: eventsPath(calendarId) + '/' + e.link.eventId };
        } catch (err) {
          if (err.status !== 404 && err.status !== 410) throw err;
          return null;
        }
      };
      // Bila sudah dipindahkan, cari di kalender scope.
      let hit = null;
      for (const id of new Set([e.link.calendarId, e.calendarId, 'primary'])) {
        hit = await get(id);
        if (hit) break;
      }
      if (!hit) {
        await apply(e, null);
        tally.fromCalendar++;
        return;
      }
      const { ev, path } = hit;
      const props = (ev.extendedProperties && ev.extendedProperties.private) || {};
      const mine = signature(e);
      const done = e.done ? '1' : '0';
      const remote = read(ev);
      const theirs = signature({ ...remote, days: null });
      const mark = sig => ({ extendedProperties: { private: { kpsig: sig, kpdone: done } } });
      const push = async () => {
        await request('PATCH', path, { ...times(e), summary: (e.done ? '✓ ' : '') + e.title, ...mark(mine) });
        tally.toCalendar++;
      };
      if (theirs === mine) {
        if ((props.kpdone || '0') !== done) return push();
        if (props.kpsig !== mine) await request('PATCH', path, mark(mine));
        return;
      }
      const pull = theirs !== props.kpsig && (props.kpsig === mine || Date.parse(ev.updated) > e.updatedAt);
      if (!pull) return push();
      await apply(e, remote);
      await request('PATCH', path, mark(theirs));
      tally.fromCalendar++;
    }

    async function syncCalendar(calendarId) {
      const base = eventsPath(calendarId);
      const call = (method, path, payload) => request(method, base + path, payload);
      const found = new Map();
      let page = '';
      do {
        const result = await call('GET', '?privateExtendedProperty=kp%3D1&showDeleted=true&maxResults=2500' +
          (page ? '&pageToken=' + encodeURIComponent(page) : ''));
        (result.items || []).forEach(ev => found.set(ev.id, ev));
        page = result.nextPageToken;
      } while (page);

      const mineHere = list.filter(e => !e.link && e.calendarId === calendarId);
      const push = async e => { await call('PUT', '/' + e.id, body(e)); tally.toCalendar++; };
      const markSig = (e, sig) => call('PATCH', '/' + e.id, { extendedProperties: { private: { sig } } }).catch(() => {});

      for (const e of mineHere) {
        let ev = found.get(e.id);
        if (!ev) {
          if (!e.days && e.kind !== 'project' && e.date < oldest) continue; // data lama tidak dikirim
          try {
            await call('POST', '', { id: e.id, ...body(e) });
            tally.toCalendar++;
            continue;
          } catch (err) {
            if (err.status !== 409) throw err;
            ev = await call('GET', '/' + e.id);
          }
        }
        const props = (ev.extendedProperties && ev.extendedProperties.private) || {};
        const mine = signature(e);
        const stale = props.sig !== mine || props.done !== (e.done ? '1' : '0');

        if (ev.status === 'cancelled') {
          if (props.sig && props.sig !== mine) await push(e);      // diubah di aplikasi: hidupkan lagi
          else if (e.kind === 'plan' || e.kind === 'block') {      // dihapus di Calendar
            await apply(e, null);
            await markSig(e, 'x');
            tally.fromCalendar++;
          }
          continue;
        }
        if (e.kind === 'routine' || e.kind === 'project') { if (stale) await push(e); continue; }

        const remote = read(ev);
        const theirs = signature({ ...remote, days: null });
        if (theirs === mine) { if (stale) await push(e); continue; }

        let pull;
        if (theirs === props.sig) pull = false;                    // hanya aplikasi yang berubah
        else if (props.sig === mine) pull = true;                  // hanya Calendar yang berubah
        else pull = Date.parse(ev.updated) > e.updatedAt;          // dua-duanya: yang terbaru menang
        if (e.kind === 'block' && !remote.start) pull = false;     // blok wajib punya jam

        if (pull) {
          await apply(e, remote);
          await markSig(e, theirs);
          tally.fromCalendar++;
        } else await push(e);
      }

      // Acara yang datanya sudah dihapus, dikosongkan, atau pindah kalender.
      const wanted = new Set(mineHere.map(e => e.id));
      for (const ev of found.values()) {
        if (wanted.has(ev.id) || ev.status === 'cancelled' || ev.recurringEventId) continue;
        await call('PATCH', '/' + ev.id, { status: 'cancelled', extendedProperties: { private: { sig: 'x' } } });
        tally.removed++;
      }
    }

    for (const e of list) if (e.link) await syncLinked(e);
    for (const calendarId of targets) await syncCalendar(calendarId);
    return tally;
  }

  async function calendars({ token, fetchFn }) {
    const result = await client(token, fetchFn)('GET', '/users/me/calendarList?maxResults=250');
    return result.items.map(c => ({ id: c.primary ? 'primary' : c.id, name: c.summaryOverride || c.summary || '',
      writable: c.accessRole === 'owner' || c.accessRole === 'writer' }));
  }
  async function createCalendar({ token, name, fetchFn }) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const made = await client(token, fetchFn)('POST', '/calendars', { summary: name, timeZone });
    return made.id;
  }
  async function move({ token, eventId, to, fetchFn }) {
    await client(token, fetchFn)('POST', eventsPath('primary') + '/' + eventId + '/move?destination=' + encodeURIComponent(to));
  }

  // Bentuk waktu untuk PATCH; field jenis lain dikosongkan supaya bisa berganti jenis.
  function times(e) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!e.start) return { start: { date: e.date, dateTime: null }, end: { date: addDays(e.date, 1), dateTime: null } };
    const end = e.end && e.end > e.start ? e.end : plusHour(e.start);
    const at = t => ({ dateTime: e.date + 'T' + t + ':00', timeZone, date: null });
    return { start: at(e.start), end: at(end) };
  }

  // Semua acara lain di kalender pengguna dalam rentang tanggal (selain buatan aplikasi).
  async function external({ token, from, to, fetchFn }) {
    const request = client(token, fetchFn);
    let calendars;
    try {
      calendars = (await request('GET', '/users/me/calendarList')).items
        .filter(c => !c.hidden && c.selected !== false);
    } catch (err) {
      if (err.status !== 403) throw err;
      calendars = [{ id: 'primary', summary: 'Kalender utama', accessRole: 'owner' }];
    }
    const list = [];
    for (const c of calendars) {
      let page = '';
      do {
        const result = await request('GET', eventsPath(c.id) + '?singleEvents=true&maxResults=2500' +
          '&timeMin=' + encodeURIComponent(new Date(from + 'T00:00').toISOString()) +
          '&timeMax=' + encodeURIComponent(new Date(to + 'T23:59').toISOString()) +
          (page ? '&pageToken=' + encodeURIComponent(page) : ''));
        for (const ev of result.items || []) {
          const props = (ev.extendedProperties && ev.extendedProperties.private) || {};
          if (ev.status === 'cancelled' || !ev.start || props.kp === '1') continue;
          const when = read(ev);
          const lastDay = ev.end.date ? addDays(ev.end.date, -1) : when.date;
          list.push({ ...when, title: when.title || '(tanpa judul)', lastDay,
            calendarId: c.primary ? 'primary' : c.id, eventId: ev.id, calName: c.summaryOverride || c.summary || '',
            color: c.backgroundColor || '', writable: c.accessRole === 'owner' || c.accessRole === 'writer' });
        }
        page = result.nextPageToken;
      } while (page);
    }
    return list;
  }

  async function update({ token, event, change, fetchFn }) {
    await client(token, fetchFn)('PATCH', eventsPath(event.calendarId) + '/' + event.eventId,
      { ...times(change), summary: change.title });
  }
  async function remove({ token, event, fetchFn }) {
    await client(token, fetchFn)('DELETE', eventsPath(event.calendarId) + '/' + event.eventId);
  }

  window.KanbanCalendar = { sync, entries, external, update, remove, calendars, createCalendar, move };
})();
