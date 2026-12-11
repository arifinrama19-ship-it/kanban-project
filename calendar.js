// Sinkron dua arah dengan Google Calendar (kalender utama pengguna).
// Email pengingat dikirim oleh Google Calendar sendiri.
(function () {
  const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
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
  function entries({ tasks, blocks, routines }) {
    const list = [];
    const add = (kind, item, suffix, fields) => {
      const e = { kind, item, id: eventId(item.scopeId, item.id, suffix), title: item.title,
        scopeName: item.scopeName, done: !!item.done, updatedAt: item.updatedAt || 0,
        start: '', end: '', ...fields };
      if (e.start && (!e.end || e.end <= e.start)) e.end = plusHour(e.start);
      if (!e.start) e.end = '';
      list.push(e);
    };
    tasks.forEach(t => {
      if (t.planDate) add('plan', t, 's', { date: t.planDate, start: t.start || '', end: t.end || '' });
      if (t.due) add('due', t, 'd', { date: t.due });
    });
    blocks.forEach(b => add('block', b, 'b', { date: b.date, start: b.start, end: b.end }));
    routines.forEach(r => {
      // Tanggal awal harus jatuh pada salah satu hari yang berulang.
      let date = iso(new Date(r.createdAt || Date.now()));
      while (!r.days.includes(new Date(date + 'T00:00').getDay())) date = addDays(date, 1);
      add('routine', r, 'r', { date, start: r.start, end: r.end, days: r.days });
    });
    return list;
  }

  function reminders(e) {
    const email = minutes => ({ method: 'email', minutes });
    const popup = minutes => ({ method: 'popup', minutes });
    if (e.done) return [];
    if (e.kind === 'due') return [email(900), popup(900)]; // jam 09.00 sehari sebelumnya
    if (e.kind === 'plan') return e.start ? [email(60), popup(10)] : [email(900)];
    return [popup(10)]; // blok dan rutinitas tanpa email supaya inbox tidak penuh
  }

  function body(e) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const at = time => ({ dateTime: e.date + 'T' + time + ':00', timeZone });
    return {
      summary: (e.done ? '✓ ' : '') + (e.kind === 'due' ? 'Tenggat: ' : '') + e.title,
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
    const title = (event.summary || '').replace(/^✓ /, '').replace(/^Tenggat: /, '').trim();
    if (event.start.date) return { title, date: event.start.date, start: '', end: '' };
    const a = new Date(event.start.dateTime);
    const z = new Date(event.end.dateTime);
    const time = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
    return { title, date: iso(a), start: time(a), end: iso(z) === iso(a) ? time(z) : '23:59' };
  }

  // apply(entry, perubahan) dipanggil bila acara diubah di Calendar; null = dihapus di Calendar.
  async function sync({ token, data, apply, fetchFn }) {
    const doFetch = fetchFn || window.fetch.bind(window);
    async function call(method, path, payload) {
      const res = await doFetch(API + path, {
        method,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: payload && JSON.stringify(payload)
      });
      if (res.ok) return res.status === 204 ? null : res.json();
      const detail = await res.json().catch(() => ({}));
      const err = new Error((detail.error && detail.error.message) || 'Calendar ' + res.status);
      err.status = res.status;
      throw err;
    }

    const found = new Map();
    let page = '';
    do {
      const result = await call('GET', '?privateExtendedProperty=kp%3D1&showDeleted=true&maxResults=2500' +
        (page ? '&pageToken=' + encodeURIComponent(page) : ''));
      (result.items || []).forEach(ev => found.set(ev.id, ev));
      page = result.nextPageToken;
    } while (page);

    const tally = { toCalendar: 0, fromCalendar: 0, removed: 0 };
    const oldest = addDays(iso(new Date()), -30);
    const list = entries(data);

    const push = async e => { await call('PUT', '/' + e.id, body(e)); tally.toCalendar++; };
    const markSig = (e, sig) => call('PATCH', '/' + e.id, { extendedProperties: { private: { sig } } }).catch(() => {});

    for (const e of list) {
      let ev = found.get(e.id);
      if (!ev) {
        if (!e.days && e.date < oldest) continue; // data lama tidak dikirim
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
      if (e.kind === 'routine') { if (stale) await push(e); continue; }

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

    // Acara yang datanya sudah dihapus atau jadwalnya dikosongkan.
    const wanted = new Set(list.map(e => e.id));
    for (const ev of found.values()) {
      if (wanted.has(ev.id) || ev.status === 'cancelled' || ev.recurringEventId) continue;
      await call('PATCH', '/' + ev.id, { status: 'cancelled', extendedProperties: { private: { sig: 'x' } } });
      tally.removed++;
    }
    return tally;
  }

  window.KanbanCalendar = { sync, entries };
})();
