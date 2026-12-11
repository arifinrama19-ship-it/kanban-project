(function () {
  const $ = id => document.getElementById(id);
  const state = {
    email: null, profile: null, boards: [], boardId: null,
    cards: [], users: [], editingCard: null, editingBoard: null, query: ''
  };
  let store;
  const stops = { profile: null, boards: null, cards: null, users: null };

  const isSuper = () => state.profile && state.profile.role === 'super';
  const board = () => state.boards.find(b => b.id === state.boardId);
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // Semua teks dari pengguna dipasang lewat textContent, bukan innerHTML.
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  let toastTimer;
  function toast(msg) {
    $('toast').textContent = msg;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000);
  }
  window.kanbanError = err => {
    console.error(err);
    toast(err && err.code === 'permission-denied'
      ? 'Akses ditolak. Cek peran Anda atau firestore.rules.'
      : 'Gagal: ' + (err && (err.code || err.message) || err));
  };
  // Penulisan Firestore tidak ditunggu supaya tetap lancar saat sinyal lemah.
  const run = promise => promise.catch(window.kanbanError);

  function stop(...names) {
    names.forEach(n => { if (stops[n]) stops[n](); stops[n] = null; });
  }

  function showGate(msg, { login = false, switchAccount = false } = {}) {
    $('app').hidden = true;
    $('topbar').hidden = true;
    $('gate').hidden = false;
    $('gateMsg').textContent = msg;
    $('btnLogin').hidden = !login;
    $('btnSwitch').hidden = !switchAccount;
  }

  /* ---------- Sesi ---------- */

  async function onUser(user) {
    stop('profile', 'boards', 'cards', 'users');
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    Object.assign(state, { email: user && user.email, profile: null, boards: [], boardId: null, cards: [], users: [] });
    if (!user) return showGate('Masuk dengan akun Google yang sudah didaftarkan.', { login: true });

    showGate('Memuat data...');
    try { await store.bootstrap(user.email); } catch (err) { window.kanbanError(err); }

    stops.profile = store.watchProfile(user.email, profile => {
      if (!profile) {
        stop('boards', 'cards', 'users');
        state.profile = null;
        return showGate(user.email + ' belum terdaftar. Minta Super User menambahkan Anda.', { switchAccount: true });
      }
      const old = state.profile;
      state.profile = profile;
      $('gate').hidden = true;
      $('app').hidden = false;
      $('topbar').hidden = false;
      $('who').textContent = profile.name + (profile.role === 'super' ? ' (Super User)' : '');
      $('btnTeam').hidden = !isSuper() || store.demo;
      $('btnNewBoard').hidden = !isSuper();
      $('btnLogout').hidden = store.demo;

      const same = old && old.role === profile.role && String(old.boards) === String(profile.boards);
      if (!same) watchBoards();
    });
  }

  function watchBoards() {
    stop('boards', 'users');
    stops.boards = store.watchBoards(state.profile, boards => {
      state.boards = boards.sort((a, b) => (a.order || 0) - (b.order || 0));
      if (!board()) selectBoard(state.boards[0] ? state.boards[0].id : null);
      else render();
    });
    if (isSuper()) {
      stops.users = store.watchUsers(users => {
        state.users = users;
        if ($('dlgTeam').open) renderMembers();
      });
    }
  }

  function selectBoard(id) {
    stop('cards');
    state.boardId = id;
    state.cards = [];
    render();
    if (id) stops.cards = store.watchCards(id, cards => { state.cards = cards; render(); });
  }

  /* ---------- Tampilan ---------- */

  // Kartu yang kolomnya sudah dihapus masuk ke kolom pertama.
  function columnOf(card, b) {
    return b.columns.some(c => c.id === card.columnId) ? card.columnId : b.columns[0].id;
  }

  function render() {
    const b = board();
    $('btnEditBoard').hidden = !isSuper() || !b;
    $('tabs').replaceChildren(...state.boards.map(item => {
      const tab = el('button', 'tab' + (item.id === state.boardId ? ' active' : ''), item.name);
      tab.onclick = () => selectBoard(item.id);
      return tab;
    }));

    const wrap = $('columns');
    const scroll = wrap.scrollLeft;
    if (!b) {
      wrap.replaceChildren(el('p', '', 'Belum ada papan yang bisa Anda akses.'));
      return;
    }
    const q = state.query.toLowerCase();
    const visible = state.cards.filter(c => !q || (c.title + ' ' + (c.assignee || '')).toLowerCase().includes(q));

    wrap.replaceChildren(...b.columns.map((col, index) => {
      const section = el('section', 'column');
      const cards = visible.filter(c => columnOf(c, b) === col.id)
        .sort((a, z) => (a.due || '9999').localeCompare(z.due || '9999') || a.createdAt - z.createdAt);

      const head = el('h3', '', col.name);
      head.append(el('span', 'count', String(cards.length)));
      const list = el('div', 'cards');
      list.append(...cards.map(c => cardNode(c, b, index)));
      const add = el('button', 'add', '+ Tambah kartu');
      add.onclick = () => openCard(null, col.id);
      section.append(head, list, add);

      section.ondragover = e => { e.preventDefault(); section.classList.add('over'); };
      section.ondragleave = () => section.classList.remove('over');
      section.ondrop = e => {
        e.preventDefault();
        section.classList.remove('over');
        const card = state.cards.find(c => c.id === e.dataTransfer.getData('text/plain'));
        if (card) moveCard(card, col.id);
      };
      return section;
    }));
    wrap.scrollLeft = scroll;
  }

  function today() {
    const d = new Date();
    return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  function cardNode(card, b, colIndex) {
    const node = el('article', 'card ' + card.priority);
    node.draggable = true;
    node.tabIndex = 0;
    node.ondragstart = e => e.dataTransfer.setData('text/plain', card.id);
    node.onclick = () => openCard(card);
    node.onkeydown = e => { if (e.key === 'Enter' && e.target === node) openCard(card); };
    node.append(el('div', 'card-title', card.title));

    const meta = el('div', 'meta');
    if (card.assignee) meta.append(el('span', '', card.assignee));
    if (card.due) {
      const late = card.due < today() && colIndex < b.columns.length - 1;
      const date = new Date(card.due + 'T00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
      meta.append(el('span', late ? 'late' : '', (late ? 'Telat: ' : 'Tenggat: ') + date));
    }
    if (card.checklist && card.checklist.length) {
      meta.append(el('span', '', card.checklist.filter(i => i.done).length + '/' + card.checklist.length + ' tugas'));
    }
    node.append(meta);

    // Tombol geser untuk layar sentuh (drag & drop hanya jalan di PC).
    const move = el('div', 'move');
    [[-1, '‹'], [1, '›']].forEach(([step, label]) => {
      const target = b.columns[colIndex + step];
      if (!target) return;
      const btn = el('button', '', label);
      btn.title = 'Pindah ke ' + target.name;
      btn.setAttribute('aria-label', btn.title);
      btn.onclick = e => { e.stopPropagation(); moveCard(card, target.id); };
      move.append(btn);
    });
    node.append(move);
    return node;
  }

  /* ---------- Kartu ---------- */

  function saveCard(card) {
    const { id, ...data } = card;
    run(store.saveCard(state.boardId, id, data));
  }

  function moveCard(card, columnId) {
    if (card.columnId !== columnId) saveCard({ ...card, columnId, updatedAt: Date.now(), updatedBy: state.email });
  }

  function openCard(card, columnId) {
    const form = $('formCard');
    const b = board();
    state.editingCard = card;
    form.reset();
    form.columnId.replaceChildren(...b.columns.map(c => new Option(c.name, c.id)));
    $('cardHeading').textContent = card ? 'Ubah kartu' : 'Kartu baru';
    $('btnDeleteCard').hidden = !card || !isSuper();
    form.title.value = card ? card.title : '';
    form.desc.value = card ? card.desc || '' : '';
    form.columnId.value = card ? columnOf(card, b) : columnId;
    form.priority.value = card ? card.priority : 'sedang';
    form.assignee.value = card ? card.assignee || '' : '';
    form.due.value = card ? card.due || '' : '';
    form.checklist.value = card ? (card.checklist || []).map(i => (i.done ? 'x ' : '') + i.text).join('\n') : '';
    $('dlgCard').showModal();
  }

  $('formCard').onsubmit = () => {
    const form = $('formCard');
    const old = state.editingCard;
    const title = form.title.value.trim();
    if (!title) return;
    const checklist = form.checklist.value.split('\n').map(s => s.trim()).filter(Boolean)
      .map(s => /^x\s+/i.test(s) ? { text: s.replace(/^x\s+/i, ''), done: true } : { text: s, done: false });
    saveCard({
      id: old ? old.id : newId(),
      title,
      desc: form.desc.value.trim(),
      columnId: form.columnId.value,
      priority: form.priority.value,
      assignee: form.assignee.value.trim(),
      due: form.due.value,
      checklist,
      createdAt: old ? old.createdAt : Date.now(),
      updatedAt: Date.now(),
      updatedBy: state.email
    });
  };

  $('btnDeleteCard').onclick = () => {
    if (!confirm('Hapus kartu "' + state.editingCard.title + '"?')) return;
    run(store.deleteCard(state.boardId, state.editingCard.id));
    $('dlgCard').close();
  };

  /* ---------- Papan ---------- */

  function openBoard(b) {
    const form = $('formBoard');
    state.editingBoard = b;
    $('boardHeading').textContent = b ? 'Atur papan' : 'Papan baru';
    $('btnDeleteBoard').hidden = !b;
    form.elements.name.value = b ? b.name : '';
    form.elements.columns.value = b ? b.columns.map(c => c.name).join('\n') : 'Rencana\nDikerjakan\nSelesai';
    $('dlgBoard').showModal();
  }

  $('formBoard').onsubmit = () => {
    const form = $('formBoard');
    const old = state.editingBoard;
    const name = form.elements.name.value.trim();
    const names = form.elements.columns.value.split('\n').map(s => s.trim()).filter(Boolean);
    if (!name || !names.length) return toast('Nama papan dan minimal satu kolom wajib diisi.');

    // Pertahankan id kolom: cocokkan nama dulu, lalu posisi (kolom ganti nama).
    const previous = old ? old.columns : [];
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

    const id = old ? old.id : newId();
    const order = old ? old.order || 0 : Date.now();
    run(store.saveBoard(id, { name, columns, order }));
    if (!old) setTimeout(() => selectBoard(id), 0);
  };

  $('btnDeleteBoard').onclick = () => {
    const b = state.editingBoard;
    if (!confirm('Hapus papan "' + b.name + '" beserta semua kartunya? Tidak bisa dibatalkan.')) return;
    $('dlgBoard').close();
    run(store.deleteBoard(b.id));
  };

  /* ---------- Tim ---------- */

  function renderMemberBoards(selected) {
    const box = $('memberBoards');
    box.replaceChildren(box.querySelector('legend'), ...state.boards.map(b => {
      const label = el('label');
      const check = el('input');
      check.type = 'checkbox';
      check.value = b.id;
      check.checked = selected.includes(b.id);
      label.append(check, ' ' + b.name);
      return label;
    }));
  }

  function renderMembers() {
    $('memberList').replaceChildren(...state.users.map(u => {
      const li = el('li');
      const info = el('div', 'info', u.name);
      info.append(el('small', '', u.id + ' · ' + (u.role === 'super' ? 'Super User' : 'User Terbatas')));
      li.append(info);

      const edit = el('button', 'btn small', 'Ubah');
      edit.onclick = () => {
        const form = $('formMember');
        form.elements.name.value = u.name;
        form.elements.email.value = u.id;
        form.elements.role.value = u.role;
        renderMemberBoards(u.boards || []);
        syncRole();
      };
      li.append(edit);

      // Pemilik dan akun sendiri tidak bisa dihapus supaya tidak terkunci.
      if (u.id !== state.email && u.id !== window.KANBAN_OWNER) {
        const del = el('button', 'btn small danger', 'Hapus');
        del.onclick = () => { if (confirm('Cabut akses ' + u.id + '?')) run(store.deleteUser(u.id)); };
        li.append(del);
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

  /* ---------- Tombol umum ---------- */

  $('btnTeam').onclick = () => {
    $('formMember').reset();
    renderMembers();
    renderMemberBoards([]);
    syncRole();
    $('dlgTeam').showModal();
  };
  $('btnNewBoard').onclick = () => openBoard(null);
  $('btnEditBoard').onclick = () => openBoard(board());
  $('btnLogin').onclick = () => run(store.signIn());
  $('btnLogout').onclick = $('btnSwitch').onclick = () => run(store.signOut());
  $('search').oninput = e => { state.query = e.target.value; render(); };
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
