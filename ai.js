// AI Schedule Assistant: menyusun prompt dari jadwal. Tidak ada API AI; tidak ada data yang dikirim otomatis.
(function () {
  const P = () => window.KanbanPlan;

  const MODES = [
    ['daily', 'Analisis hari ini', 'Analisis seluruh jadwal hari ini.'],
    ['weekly', 'Analisis mingguan', 'Analisis jadwal selama 7 hari ke depan.'],
    ['free', 'Cari waktu kosong', 'Identifikasi waktu kosong yang bisa dipakai dalam 7 hari ke depan.'],
    ['next', 'Apa berikutnya?', 'Tentukan aktivitas terbaik untuk waktu yang tersisa hari ini.'],
    ['growth', 'Pengembangan diri', 'Beri saran pengembangan diri berdasarkan jadwal dan target saya.'],
    ['review', 'Evaluasi produktivitas', 'Evaluasi pembagian waktu dan produktivitas minggu ini.']
  ];
  const AIS = [
    ['ChatGPT', 'AI assistant untuk analisis dan konsultasi.', 'https://chatgpt.com/', 'chatgpt.com'],
    ['Gemini', 'Google AI untuk analisis dan rekomendasi.', 'https://gemini.google.com/app', 'gemini.google.com'],
    ['Claude', 'AI assistant untuk analisis mendalam dan konsultasi.', 'https://claude.ai/new', 'claude.ai']
  ];

  const PERSONA = `Anda bertindak sebagai Personal Development Mentor, Productivity Consultant, dan Time Management Coach.
Tugas Anda adalah membantu pengguna mengelola waktu, menentukan prioritas, mengembangkan keterampilan, membangun kebiasaan positif, dan mencapai tujuan pribadi.
Analisis data jadwal yang diberikan secara objektif.
Identifikasi waktu kosong yang dapat dimanfaatkan tanpa mengorbankan waktu istirahat.
Berikan rekomendasi pekerjaan yang paling tepat berdasarkan ketersediaan waktu, tingkat prioritas, deadline, estimasi durasi, tingkat kepentingan, dan target pengembangan diri.
Jangan memberikan rekomendasi yang tidak sesuai dengan durasi waktu yang tersedia.
Jika waktu kosong terlalu pendek, sarankan aktivitas ringan yang realistis.
Jika jadwal terlalu padat, berikan saran untuk mengatur ulang aktivitas.
Jangan selalu menyarankan bekerja. Pertimbangkan istirahat, refleksi, pembelajaran, olahraga, dan pengembangan keterampilan.
Berikan maksimal tiga rekomendasi utama beserta alasan dan manfaatnya.
Gunakan bahasa yang profesional, suportif, objektif, dan konstruktif.
Jadilah mentor yang membantu pengguna mengambil keputusan lebih baik, bukan hanya memberikan motivasi umum.`;

  const FORMAT = `Susun jawaban dengan struktur:
A. Schedule Overview (ringkasan jadwal dan distribusi waktu)
B. Available Free Time (waktu kosong beserta durasinya)
C. Priority Analysis (pekerjaan yang diprioritaskan)
D. Best Activities Recommendation (aktivitas yang cocok untuk tiap waktu kosong)
E. Self-Development Advice
F. Time Management Evaluation
G. Action Plan (rencana yang bisa langsung diterapkan)`;

  // Email, link, dan nomor telepon tidak ikut dibagikan.
  const clean = s => String(s || '').replace(/\S+@\S+\.\S+/g, '[email]').replace(/https?:\/\/\S+/g, '[link]')
    .replace(/\+?\d[\d\s-]{8,}\d/g, '[nomor]').replace(/\s+/g, ' ').trim();
  const hours = m => (m / 60).toLocaleString('id-ID', { maximumFractionDigits: 1 }) + ' jam';
  const pad = n => String(n).padStart(2, '0');
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const addDays = (s, n) => { const d = new Date(s + 'T00:00'); d.setDate(d.getDate() + n); return iso(d); };
  const day = s => new Date(s + 'T00:00').toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const rank = { tinggi: 0, sedang: 1, rendah: 2 };

  // ctx: { events(date), tasks: [{title, scope, due, priority, planDate, start, end, estimate}], now }
  function analyze(ctx, { mode, activeStart, activeEnd, excluded }) {
    const now = ctx.now || new Date();
    const today = iso(now);
    const monday = addDays(today, -((now.getDay() + 6) % 7));
    const [first, count] = mode === 'daily' || mode === 'next' ? [today, 1] : mode === 'review' ? [monday, 7] : [today, 7];
    const nowTime = pad(now.getHours()) + ':' + pad(now.getMinutes());

    const days = Array.from({ length: count }, (_, i) => addDays(first, i)).map(date => {
      const events = ctx.events(date).filter(e => !(e.kind === 'google' && excluded.has(e.calendarId)));
      // Untuk "waktu kosong" dan "apa berikutnya", jam yang sudah lewat tidak dihitung.
      const from = date === today && (mode === 'free' || mode === 'next') && nowTime > activeStart ? nowTime : activeStart;
      return {
        date, events, busy: P().busyMinutes(events), conflicts: P().conflicts(events),
        free: from < activeEnd ? P().freeSlots(events, from, activeEnd) : []
      };
    });
    const end = days[days.length - 1].date;
    const open = ctx.tasks.slice().sort((a, z) => (a.due || '9999').localeCompare(z.due || '9999')
      || (rank[a.priority] ?? 1) - (rank[z.priority] ?? 1));
    const upcoming = open.filter(t => (t.due && t.due >= today && t.due <= addDays(end, 7))
      || (t.planDate && t.planDate >= first && t.planDate <= end));
    return {
      mode, first, end, today, nowTime, days, open, upcoming,
      busy: days.reduce((s, d) => s + d.busy, 0),
      free: days.reduce((s, d) => s + P().total(d.free), 0),
      conflicts: days.reduce((s, d) => s + d.conflicts.length, 0),
      events: days.reduce((s, d) => s + d.events.length, 0)
    };
  }

  function prompt(a, { activeStart, activeEnd, goal }) {
    const mode = MODES.find(m => m[0] === a.mode);
    const T = P().toTime;
    const dayText = d => {
      const list = d.events.map(e => '- ' + (e.start ? e.start + (e.end ? '–' + e.end : '') : 'Tanpa jam') + ' ' + clean(e.title) +
        (e.source ? ' (' + clean(e.source) + ')' : '') + (/done/.test(e.kind) ? ' [selesai]' : ''));
      const free = d.free.map(([x, y]) => `${T(x)}–${T(y)} (${y - x} menit)`);
      const clash = d.conflicts.map(([x, y]) => `${clean(x.title)} (${x.start}) vs ${clean(y.title)} (${y.start})`);
      return `### ${day(d.date)}\nTotal terjadwal: ${hours(d.busy)}\n${list.join('\n') || '- Tidak ada jadwal'}\n` +
        `Waktu kosong: ${free.join(', ') || 'tidak ada'}\nBentrok: ${clash.join('; ') || 'tidak ada'}`;
    };
    const estimate = t => t.estimate ? t.estimate + ' jam'
      : t.start && t.end ? (P().toMin(t.end) - P().toMin(t.start)) + ' menit (sesuai jadwal)' : 'belum diisi';
    const shown = a.open.slice(0, 30);
    const tasks = shown.map(t => `- ${clean(t.title)} | ${clean(t.scope)} | prioritas ${t.priority || 'sedang'} | deadline ${t.due || '-'}` +
      `${t.due && t.due < a.today ? ' (TERLAMBAT)' : ''} | estimasi ${estimate(t)}`);

    return [PERSONA, '', '## Permintaan', mode[2], '', '## Konteks',
      `Tanggal analisis: ${day(a.today)}, pukul ${a.nowTime}`,
      `Rentang yang dianalisis: ${day(a.first)}${a.end !== a.first ? ' sampai ' + day(a.end) : ''}`,
      `Jam aktif saya: ${activeStart}–${activeEnd}`,
      `Total terjadwal: ${hours(a.busy)}. Total waktu kosong: ${hours(a.free)}. Bentrok: ${a.conflicts}.`,
      `Target pengembangan diri: ${clean(goal) || 'belum diisi'}`, '',
      '## Jadwal', a.days.map(dayText).join('\n\n'), '',
      `## Task belum selesai (${a.open.length}${a.open.length > shown.length ? ', ditampilkan ' + shown.length + ' paling mendesak' : ''})`,
      tasks.join('\n') || '- Tidak ada', '', FORMAT].join('\n');
  }

  /* ---------- Tampilan ---------- */

  const KEY = 'kanban-ai-settings';
  function load() {
    const base = { mode: 'daily', activeStart: '05:00', activeEnd: '22:00', goal: '', skip: null };
    try { return { ...base, ...JSON.parse(localStorage.getItem(KEY)) }; } catch (e) { return base; }
  }
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const add = (node, ...children) => { node.append(...children.filter(Boolean)); return node; };
  const act = (label, cls, fn) => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };

  function open(ctx) {
    const settings = load();
    const dialog = document.getElementById('dlgAI');
    // Bawaan: kalender hari libur tidak ikut dibagikan.
    const calendars = ctx.calendars;
    const excluded = new Set(settings.skip || calendars.filter(c => c.id.includes('#holiday@')).map(c => c.id));
    let consent = false, preview = false, optionsOpen = false, note = '';

    const keep = () => localStorage.setItem(KEY, JSON.stringify({ ...settings, skip: [...excluded] }));
    // Data berubah: persetujuan diminta lagi.
    function change(fn) { fn(); consent = false; note = ''; keep(); draw(); }

    function draw() {
      const top = dialog.scrollTop;
      const a = analyze(ctx, { ...settings, excluded });
      const text = prompt(a, settings);

      const close = act('×', 'ai-close', () => dialog.close());
      close.setAttribute('aria-label', 'Tutup');

      const figures = add(el('div', 'figures'), ...[
        [hours(a.busy), 'Total terjadwal'], [hours(a.free), 'Waktu kosong'], [a.upcoming.length, 'Task mendatang'],
        [a.conflicts, 'Jadwal bentrok'], [a.open.length, 'Belum selesai']
      ].map(([v, l]) => add(el('div', 'figure'), el('strong', '', String(v)), el('span', '', l))));

      const modes = add(el('div', 'ai-modes'), ...MODES.map(([id, title, desc]) => {
        const b = act('', 'ai-mode' + (id === settings.mode ? ' active' : ''), () => change(() => { settings.mode = id; }));
        b.setAttribute('aria-pressed', id === settings.mode);
        return add(b, el('b', '', title), el('span', '', desc));
      }));

      const field = (label, type, key, cls) => {
        const input = el(type === 'textarea' ? 'textarea' : 'input');
        if (type === 'textarea') { input.rows = 2; input.maxLength = 500; } else input.type = type;
        input.value = settings[key];
        input.onchange = () => change(() => { if (input.value || type === 'textarea') settings[key] = input.value; });
        return add(el('label', cls), label, input);
      };
      const options = add(el('details', 'ai-options'),
        el('summary', '', 'Jam aktif, target, dan kalender'),
        add(el('div', 'fields'), field('Jam aktif mulai', 'time', 'activeStart', 'half'),
          field('Jam aktif selesai', 'time', 'activeEnd', 'half'),
          field('Target pengembangan diri (opsional)', 'textarea', 'goal', 'full')),
        calendars.length ? add(el('fieldset', 'days'), el('legend', '', 'Kalender yang dibagikan'), ...calendars.map(c => {
          const check = el('input');
          check.type = 'checkbox';
          check.checked = !excluded.has(c.id);
          check.onchange = () => change(() => { check.checked ? excluded.delete(c.id) : excluded.add(c.id); });
          return add(el('label'), check, ' ' + c.name);
        })) : null);
      options.open = optionsOpen;
      options.ontoggle = () => { optionsOpen = options.open; };

      const agree = el('input');
      agree.type = 'checkbox';
      agree.checked = consent;
      agree.onchange = () => { consent = agree.checked; draw(); };
      const share = add(el('div', 'ai-share'),
        el('b', '', 'Data yang akan dibagikan'),
        el('p', '', `${a.events} jadwal (${a.days.length} hari) dan ${Math.min(30, a.open.length)} task belum selesai: judul, scope, prioritas, tenggat, estimasi` +
          `${settings.goal ? ', serta target Anda' : ''}. Catatan, isi task, penanggung jawab, email, link, dan nomor telepon tidak ikut.`),
        add(el('label', 'ai-agree'), agree, ' Saya setuju menyalin data ini untuk ditempel di layanan AI.'));

      const copy = async () => {
        try {
          await navigator.clipboard.writeText(text);
          note = 'Prompt tersalin. Di halaman AI, tekan Ctrl+V (di HP: tahan lalu Tempel), lalu kirim.';
          return true;
        } catch (e) {
          preview = true;
          note = 'Browser menolak menyalin otomatis. Salin manual dari kotak Preview.';
          return false;
        }
      };
      const copyButton = act('Copy Prompt', 'btn', async () => { await copy(); draw(); });
      copyButton.disabled = !consent;
      const tools = add(el('div', 'tools'),
        act(preview ? 'Tutup Preview' : 'Preview Prompt', 'btn', () => { preview = !preview; draw(); }), copyButton);

      let area = null;
      if (preview) {
        area = el('textarea', 'ai-preview');
        area.readOnly = true;
        area.rows = 12;
        area.value = text;
      }

      const cards = add(el('div', 'ai-cards'), ...AIS.map(([name, desc, url, domain]) => {
        // Ikon resmi diambil dari situs masing-masing (lewat layanan favicon Google).
        const icon = el('img');
        icon.src = 'https://www.google.com/s2/favicons?sz=64&domain=' + domain;
        icon.alt = '';
        icon.width = icon.height = 28;
        icon.referrerPolicy = 'no-referrer';
        const go = act('Open ' + name, 'btn primary', async () => {
          if (await copy()) window.open(url, '_blank', 'noopener');
          draw();
        });
        go.disabled = !consent;
        return add(el('div', 'ai-card'), icon, el('b', '', name), el('span', '', desc), go);
      }));

      dialog.replaceChildren(...[
        add(el('div', 'ai-head'), add(el('div'), el('h2', '', '✨ AI Schedule Assistant'),
          el('p', 'muted', 'Temukan waktu terbaik, atur prioritas, dan kembangkan potensi dirimu.')), close),
        ctx.notice ? el('p', 'ai-notice', ctx.notice) : null,
        figures, el('h3', '', 'Pilih analisis'), modes, options, share, tools, area,
        note ? el('p', 'ai-notice', note) : null, cards,
        el('p', 'muted ai-foot', 'Aplikasi hanya menyalin prompt. Analisis berlangsung di layanan AI pilihan Anda.')
      ].filter(Boolean));
      dialog.scrollTop = top;
    }
    draw();
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  window.KanbanAI = { open, analyze, prompt };
})();
