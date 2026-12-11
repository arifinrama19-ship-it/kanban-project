// Hitungan jadwal: dipakai halaman Jadwal, Beranda, dan AI Schedule Assistant.
(function () {
  const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const toTime = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const span = e => {
    const from = toMin(e.start);
    const to = e.end ? toMin(e.end) : from + 60;
    return [from, to > from ? to : from + 60];
  };
  const timed = list => list.filter(e => e.start);

  function merge(intervals) {
    const out = [];
    intervals.slice().sort((a, z) => a[0] - z[0]).forEach(([from, to]) => {
      const last = out[out.length - 1];
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else out.push([from, to]);
    });
    return out;
  }
  const total = intervals => intervals.reduce((sum, [from, to]) => sum + to - from, 0);
  // Waktu terpakai: jadwal yang bertumpuk dihitung sekali.
  const busyMinutes = list => total(merge(timed(list).map(span)));

  // Blok panjang (4 jam lebih) yang memuat jadwal lain dianggap latar, misalnya "jam kerja".
  function background(list) {
    const items = timed(list);
    return new Set(items.filter(a => {
      const [from, to] = span(a);
      return to - from >= 240 && items.some(b => {
        const [x, y] = span(b);
        return b !== a && x >= from && y <= to && y - x < to - from;
      });
    }));
  }

  function conflicts(list) {
    const back = background(list);
    const front = timed(list).filter(e => !back.has(e) && !/done/.test(e.kind || ''));
    const pairs = [];
    front.forEach((a, i) => front.slice(i + 1).forEach(b => {
      const [from, to] = span(a), [x, y] = span(b);
      // Judul dan jam sama persis = acara yang sama, bukan bentrok.
      if (x < to && from < y && !(from === x && to === y && a.title === b.title)) pairs.push([a, b]);
    }));
    return pairs;
  }

  function freeSlots(list, start, end, min = 15) {
    const slots = [];
    let at = toMin(start);
    const stop = toMin(end);
    merge(timed(list).map(span)).forEach(([from, to]) => {
      if (Math.min(from, stop) - at >= min) slots.push([at, Math.min(from, stop)]);
      at = Math.max(at, to);
    });
    if (stop - at >= min) slots.push([at, stop]);
    return slots;
  }

  window.KanbanPlan = { toMin, toTime, span, busyMinutes, background, conflicts, freeSlots, total };
})();
