// Lapisan data: Firebase bila config terisi, localStorage bila belum.
(function () {
  const cfg = window.KANBAN_CONFIG;
  const ownerEmail = (cfg.initialSuperUserEmail || '').trim().toLowerCase();

  function localStore() {
    const KEY = 'kanban-project-demo';
    const listeners = new Set();
    let db;
    try { db = JSON.parse(localStorage.getItem(KEY)); } catch (e) { db = null; }
    if (!db) {
      db = { boards: {}, cards: {}, users: {} };
      window.KANBAN_INITIAL_DATA.forEach((b, i) => { db.boards[b.id] = { ...b, order: i }; });
      db.users['demo@contoh.com'] = { name: 'Mode Coba', role: 'super', boards: [] };
    }
    const emit = () => {
      localStorage.setItem(KEY, JSON.stringify(db));
      listeners.forEach(fn => fn());
    };
    const watch = read => {
      listeners.add(read);
      read();
      return () => listeners.delete(read);
    };
    const list = obj => Object.entries(obj || {}).map(([id, v]) => ({ ...v, id }));

    return {
      demo: true,
      async onAuth(cb) { cb({ email: 'demo@contoh.com' }); },
      async signIn() {},
      async signOut() {},
      watchProfile(email, cb) { return watch(() => cb(db.users[email] || null)); },
      async bootstrap() {},
      watchBoards(profile, cb) {
        return watch(() => cb(list(db.boards)
          .filter(b => profile.role === 'super' || (profile.boards || []).includes(b.id))));
      },
      async saveBoard(id, data) { db.boards[id] = data; emit(); },
      async deleteBoard(id) { delete db.boards[id]; delete db.cards[id]; emit(); },
      watchCards(boardId, cb) { return watch(() => cb(list(db.cards[boardId]))); },
      async saveCard(boardId, id, data) { (db.cards[boardId] ||= {})[id] = data; emit(); },
      async deleteCard(boardId, id) { delete (db.cards[boardId] || {})[id]; emit(); },
      watchUsers(cb) { return watch(() => cb(list(db.users))); },
      async saveUser(email, data) { db.users[email] = data; emit(); },
      async deleteUser(email) { delete db.users[email]; emit(); }
    };
  }

  async function firebaseStore() {
    const base = 'https://www.gstatic.com/firebasejs/10.12.2/';
    const [{ initializeApp }, A, F] = await Promise.all([
      import(base + 'firebase-app.js'),
      import(base + 'firebase-auth.js'),
      import(base + 'firebase-firestore.js')
    ]);
    const app = initializeApp(cfg.firebaseConfig);
    const auth = A.getAuth(app);
    const db = F.getFirestore(app);
    const provider = new A.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    const rows = snap => snap.docs.map(d => ({ ...d.data(), id: d.id }));
    const fail = err => window.kanbanError(err);

    return {
      demo: false,
      async onAuth(cb) {
        A.onAuthStateChanged(auth, u => cb(u ? { email: u.email.toLowerCase() } : null));
      },
      signIn: () => A.signInWithPopup(auth, provider),
      signOut: () => A.signOut(auth),
      // Minta izin Google Calendar; token berlaku sekitar 1 jam.
      async connectCalendar(withSheets) {
        const calendar = new A.GoogleAuthProvider();
        calendar.addScope('https://www.googleapis.com/auth/calendar.events');
        calendar.addScope('https://www.googleapis.com/auth/calendar.calendarlist.readonly');
        calendar.addScope('https://www.googleapis.com/auth/calendar.app.created');
        if (withSheets) calendar.addScope('https://www.googleapis.com/auth/spreadsheets.readonly');
        calendar.setCustomParameters({ login_hint: auth.currentUser.email });
        const result = await A.reauthenticateWithPopup(auth.currentUser, calendar);
        return A.GoogleAuthProvider.credentialFromResult(result).accessToken;
      },
      watchProfile(email, cb) {
        return F.onSnapshot(F.doc(db, 'users', email), s => cb(s.exists() ? s.data() : null), fail);
      },
      // Login pertama pemilik: buat akun Super User dan papan awal.
      async bootstrap(email) {
        if (!ownerEmail || email !== ownerEmail) return;
        const me = F.doc(db, 'users', email);
        if ((await F.getDoc(me)).exists()) return;
        const batch = F.writeBatch(db);
        const existing = await F.getDocs(F.collection(db, 'boards'));
        if (existing.empty) {
          window.KANBAN_INITIAL_DATA.forEach((b, i) => {
            batch.set(F.doc(db, 'boards', b.id), { name: b.name, columns: b.columns, order: i });
          });
        }
        batch.set(me, { name: cfg.initialSuperUserName, role: 'super', boards: [] });
        await batch.commit();
      },
      watchBoards(profile, cb) {
        if (profile.role === 'super') {
          return F.onSnapshot(F.collection(db, 'boards'), s => cb(rows(s)), fail);
        }
        // User Terbatas hanya boleh membaca papan miliknya, satu per satu.
        const found = new Map();
        const ids = profile.boards || [];
        if (!ids.length) cb([]);
        const stops = ids.map(id => F.onSnapshot(F.doc(db, 'boards', id), s => {
          if (s.exists()) found.set(id, { ...s.data(), id });
          else found.delete(id);
          cb([...found.values()]);
        }, fail));
        return () => stops.forEach(stop => stop());
      },
      saveBoard: (id, data) => F.setDoc(F.doc(db, 'boards', id), data),
      async deleteBoard(id) {
        const cards = await F.getDocs(F.collection(db, 'boards', id, 'cards'));
        for (const d of cards.docs) await F.deleteDoc(d.ref);
        await F.deleteDoc(F.doc(db, 'boards', id));
      },
      watchCards(boardId, cb) {
        return F.onSnapshot(F.collection(db, 'boards', boardId, 'cards'), s => cb(rows(s)), fail);
      },
      saveCard: (boardId, id, data) => F.setDoc(F.doc(db, 'boards', boardId, 'cards', id), data),
      deleteCard: (boardId, id) => F.deleteDoc(F.doc(db, 'boards', boardId, 'cards', id)),
      watchUsers(cb) {
        return F.onSnapshot(F.collection(db, 'users'), s => cb(rows(s)), fail);
      },
      saveUser: (email, data) => F.setDoc(F.doc(db, 'users', email), data),
      deleteUser: email => F.deleteDoc(F.doc(db, 'users', email))
    };
  }

  window.createStore = async () => cfg.firebaseConfig.apiKey ? firebaseStore() : localStore();
  window.KANBAN_OWNER = ownerEmail;
})();
