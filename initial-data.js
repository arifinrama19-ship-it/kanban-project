// Papan awal, dibuat sekali saat Super User pertama kali login.
// File ini ikut terbaca publik di GitHub, jadi jangan isi data rahasia.
window.KANBAN_INITIAL_DATA = [
  {
    id: 'project-utama',
    name: 'Project Utama',
    columns: [
      { id: 'rencana', name: 'Rencana' },
      { id: 'dikerjakan', name: 'Dikerjakan' },
      { id: 'review', name: 'Review' },
      { id: 'selesai', name: 'Selesai' }
    ]
  },
  {
    id: 'tugas-lainnya',
    name: 'Tugas Lainnya',
    columns: [
      { id: 'antrian', name: 'Antrian' },
      { id: 'proses', name: 'Proses' },
      { id: 'beres', name: 'Beres' }
    ]
  }
];
