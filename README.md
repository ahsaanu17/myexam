# ExamHub v2 — Platform Ujian Digital Modern (CBT)

Platform Computer Based Testing (CBT) modern untuk **Portal Admin** dan **Portal Siswa**, dirancang untuk berjalan aman dan stabil bagi 30+ siswa secara bersamaan.

## Fitur Utama
- **2 Peran Terpadu (Admin & Siswa)** dengan autentikasi Google (Firebase Auth) dan kontrol akses ketat di server & Firestore Security Rules.
- **3 Jenis Soal Lengkap:**
  - **Pilihan Ganda Kompleks** (multi-pilih checkbox dengan skor parsial/proporsional atau mutlak di server).
  - **Benar / Salah** (pernyataan tunggal maupun tabel multi-pernyataan dengan skor otomatis di server).
  - **Esai Uraian** (sanitasi anti-XSS, koreksi manual Admin + koreksi otomatis/AI massal di server).
- **Impor PDF → Generate Soal Otomatis:**
  - Ekstraksi teks PDF dengan deteksi otomatis PDF kosong/hasil scan.
  - Mendukung generator AI (Gemini) maupun parser soal terstruktur lokal, lengkap dengan halaman pratinjau & edit draf sebelum disimpan.
- **Rekam Jawaban 2 Lapis (Tahan Error Jaringan):**
  - Lapis 1: simpan instan di `localStorage` perangkat siswa pada setiap klik/ketikan.
  - Lapis 2: *auto-save* debounced ke dokumen terisolasi per siswa (`attempts/{examId}_{uid}`) + sinkronisasi otomatis saat koneksi kembali + proteksi *retry* usang (`clientUpdatedAt`).
- **Integritas & Keamanan Ujian:**
  - Kunci jawaban (`question_keys`) dan token (`exam_secrets`) terisolasi 100% di server.
  - Timer hitung mundur tersinkronisasi dengan jam server.
  - Submit *idempotent* berbasis transaksi Firestore (aman dari klik ganda).
  - Deteksi pindah tab (*anti-cheat*), acak urutan soal & opsi deterministik, serta **Monitoring Ujian Real-Time**.
- **Laporan Nilai:** Ekspor **Laporan PDF** dan **CSV** (aman dari *CSV formula injection*).

## Pengembangan Lokal
```bash
npm install
npm run build
npm test
npm start
```
