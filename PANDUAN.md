# Kanban Project: cara online-kan (Firebase + GitHub Pages)

Coba dulu: klik dua kali `index.html`. Selama Firebase belum diisi, aplikasi
berjalan dalam mode coba (data hanya di browser itu).

## 1. Project Firebase
1. Buka https://console.firebase.google.com, klik **Create a project**, beri nama
   misalnya `kanban-project`. Google Analytics boleh dimatikan.
2. **Authentication** > Get started > Sign-in method > **Google** > Enable > Save.
3. Authentication > Settings > **Authorized domains** > Add domain:
   `USERNAME-GITHUB-ANDA.github.io`

## 2. Database
1. **Firestore Database** > Create database > `asia-southeast2 (Jakarta)` >
   **production mode**.
2. Tab **Rules**: tempel seluruh isi `firestore.rules`, ganti
   `GANTI-DENGAN-EMAIL-ANDA@gmail.com` dengan Gmail Anda, lalu **Publish**.

## 3. Konfigurasi
1. Project settings (ikon gerigi) > Your apps > ikon `</>` > Register app.
2. Salin nilai `firebaseConfig` ke `firebase-config.js`.
3. Isi `initialSuperUserEmail` (huruf kecil, sama dengan di rules) dan
   `initialSuperUserName`.

## 4. GitHub Pages
1. https://github.com/new > nama `kanban-project` > **Public** > Create.
2. Klik **uploading an existing file**, tarik file ini:
   `index.html`, `styles.css`, `app.js`, `store.js`, `initial-data.js`,
   `firebase-config.js`, `manifest.json`, `icon.svg`, `icon-180.png`,
   `icon-192.png`, `icon-512.png`
3. Commit changes.
4. Settings > Pages > Branch `main`, folder `/ (root)` > Save.
5. Tunggu 1-2 menit, buka `https://USERNAME-GITHUB-ANDA.github.io/kanban-project/`.

## 5. Pakai
- Login pertama dengan Gmail pemilik: otomatis jadi Super User.
- HP Android: Chrome > menu titik tiga > Tambahkan ke layar utama.
- iPhone: Safari > Share > Add to Home Screen.
- Tambah anggota lewat tombol **Kelola Tim**.

| Hak | Super User | User Terbatas |
|---|---|---|
| Lihat papan | semua | yang dicentang |
| Tambah, ubah, pindah kartu | ya | ya |
| Hapus kartu | ya | tidak |
| Buat, atur, hapus papan | ya | tidak |
| Kelola tim | ya | tidak |

## Keamanan
Repository Public berarti kode, `firebase-config.js` (termasuk email Anda), dan
`initial-data.js` bisa dibaca siapa saja. Jangan isi data rahasia di file.
Kartu yang dibuat lewat aplikasi tersimpan di Firestore dan dilindungi rules.

## Membuat Kanban lain
Salin folder ini, buat project Firebase dan repository baru, lalu ulangi
langkah di atas. Kalau hanya butuh papan tambahan, cukup tombol **+ Papan**.
