# MyExam — Panduan Lanjut Project (Handoff ke Akun Lain)

Dokumen ini merangkum seluruh kondisi terkini **MyExam**, aturan bisnis yang sudah disepakati, infrastruktur aktif, serta langkah migrasi ke **Cloudflare Workers + D1** (atau melanjutkan di Google Cloud) agar akun/agent baru bisa langsung lanjut tanpa kehilangan konteks maupun data.

---

## 1. Informasi Repositori & Layanan Aktif

- **GitHub Repository:** `https://github.com/ahsaanu17/myexam` (branch `main`, publik)
- **Live URL (Google Cloud Run):** `https://myexam-cbt.cloud.run`
- **GCP Project (Akun Lama):** `manifest-heaven-b3zd3` (Starter Tier, region `asia-southeast1`)
- **Cloud Run Service:** `myexam` (revisi terakhir `myexam-00010-dh8`)
- **Database Firestore:** `myexam-db` (Enterprise native, `asia-southeast1`, free-tier-limited)
- **Bootstrap Admin Email:** `nadhifahaisyah99@gmail.com` (di `server.js` — bisa ditambah lewat env `ADMIN_EMAILS`)

---

## 2. Ringkasan Fitur & Aturan Bisnis yang Wajib Dipertahankan

1. **Hanya 2 Portal:** Admin/Guru dan Siswa (tanpa role tambahan).
2. **Alur Siswa:**
   - Login via **Google Sign-In** atau **Email & Password** (Firebase Auth).
   - Langkah 1: Siswa mengetik **Nama Lengkap** sendiri (tidak mengambil nama akun Google), otomatis dirapikan jadi *Title Case* (`toTitleCaseName`).
   - Langkah 2: Siswa memasukkan **Kode Kelas** (`KLS7`, `KLS8`, `KLS9`).
   - **Aturan ketat 1 Siswa = 1 Kelas:** Siswa tidak bisa bergabung ke kelas kedua (`409`); hanya Admin yang dapat memindahkan kelas siswa lewat dropdown `Atur / Pindah Kelas`.
   - Siswa hanya melihat ujian milik kelasnya sendiri. Tidak perlu token ujian terpisah (cukup kode kelas).
3. **3 Jenis Soal & Sistem Penilaian:**
   - **Pilihan Ganda Kompleks (`pg_kompleks`):** Penilaian proporsional parsial (mis. kunci 3, benar 2 → `2/3` poin; kunci 2, benar 1 → `1/2` poin; anti-centang-semua).
   - **Benar / Salah + Alasan (`benar_salah`):** 1 poin otomatis untuk pilihan Benar/Salah + poin terpisah untuk kolom **Alasan** (`_reason`, `requireReason`, `reasonPoints`) yang dinilai manual oleh Guru.
   - **Esai (`esai`):** Dinilai manual oleh Guru (bisa angka bebas/parsial) + tombol 1-klik **`Jawaban Benar`** yang langsung mengisi skor maksimal dan menyimpan.
   - **Aturan Total 100 Poin:** Total bobot poin per ujian wajib tepat **100** saat simpan batch, ubah bobot, atau publikasi. Ada auto-bobot otomatis (`autoAssignPointsTo100`) saat impor PDF.
4. **Soal Bawaan yang Sudah Di-seed (33 soal = 100 poin per kelas):**
   - `data/exam-bindo-kelas7.json` (`exam_bindo_kelas7`, `KLS7`)
   - `data/exam-bindo-kelas8.json` (`exam_bindo_kelas8`, `KLS8`)
   - `data/exam-bindo-kelas9.json` (`exam_bindo_kelas9`, `KLS9`)
   - Masing-masing: 20 PG Kompleks (2 pt = 40) + 10 Benar/Salah (1 pt B/S + 2 pt Alasan = 30) + 3 Esai (10 pt = 30).
5. **Fitur Admin Penting:**
   - **Edit Soal** selalu tersedia (termasuk setelah ada siswa mengerjakan; tipe soal dikunci; otomatis hitung ulang nilai siswa yang sudah *submit*).
   - **Rekap Nilai per Kelas** (CSV & PDF) + filter kelas di tab `Nilai & Esai` dan `Kelas & Siswa`.
   - **Tambah Waktu `+5 Menit` berulang** dengan modal konfirmasi; otomatis sinkron ke timer siswa dan membuka kembali ujian jika sudah *submit* tanpa menghapus jawaban.
   - **UI Nilai & Esai:** Tombol `Periksa` diletakkan di bawah badge `Esai Belum Dinilai`; tombol `Ulang` terpisah di sisi kanan.
6. **Keamanan & Ketahanan Jaringan (30+ siswa bersamaan):**
   - *Auto-save* 2 lapis: `localStorage` (`myexam_draft_<examId>_<userUid>`) + server `PUT /answers` (debounce 5 detik, *exponential backoff* 30→60→120 detik).
   - Kunci jawaban diisolasi di koleksi `question_keys` (tidak pernah dikirim ke siswa).
   - Kompresi `gzip` aktif (`compression`), cache soal 30 menit, cache profil 5 menit, pemisahan error `401` (token) vs `503` (database/kuota).
   - Tidak boleh ada kata `ExamHub` di kode/UI.

---

## 3. Cara Menyelamatkan / Memindahkan Data Lama (`myexam-db`)

Seluruh data nilai siswa, akun, kelas, dan soal saat ini tersimpan di Firestore `myexam-db` (project `manifest-heaven-b3zd3`).

> **Catatan:** Pada 24 Desember 2026 pagi, `myexam-db` sempat mencapai batas kuota baca harian gratis dan akan ter-reset otomatis sekitar **15:00 WIB**.

Setelah kuota reset (~15:00 WIB), jalankan 1 perintah ini dari akun Google pemilik project `manifest-heaven-b3zd3`:

```bash
node scripts/export-firestore.mjs
```

Skrip akan menghasilkan file `backup/myexam-db-backup.json` (otomatis di-ignore oleh `.gitignore` agar data siswa tidak ikut ter-push ke GitHub publik). Simpan file tersebut untuk diimpor ke database baru (Cloudflare D1 atau Firestore baru).

---

## 4. Rencana Migrasi ke Cloudflare Workers + D1 (Gratis)

Jika dilanjutkan dengan migrasi ke Cloudflare:
- **Database:** Cloudflare D1 (SQLite) — gratis **5 juta bacaan/hari**, **100 ribu tulisan/hari**, 5 GB storage.
- **Backend & Hosting:** Cloudflare Workers + Static Assets — gratis **100 ribu request/hari** (aset statis unlimited).
- **Login:** Tetap gunakan **Firebase Auth** (gratis 50.000 MAU/bulan, tidak memakai kuota Firestore) agar siswa & guru tidak perlu daftar ulang dan UID cocok dengan data backup. Verifikasi JWT dilakukan ringan dengan Web Crypto API di Worker.
- **Impor/Ekspor PDF:** Pindahkan ekstraksi PDF & pembuatan PDF rekap ke sisi browser agar tidak menyentuh batas 10 ms CPU Cloudflare Workers Free.
- **Monitoring Live:** Ganti `onSnapshot` Firestore dengan *polling* ringan tiap 10–15 detik ke API Worker.

---

## 5. Checklist Pemindahan Akun

1. **GitHub:** Clone/fork `https://github.com/ahsaanu17/myexam` di akun baru, atau tambahkan akun baru sebagai Collaborator di Settings → Collaborators.
2. **Backup Data:** Jalankan `node scripts/export-firestore.mjs` setelah pukul 15:00 WIB dari akun Google lama, lalu bawa file `backup/myexam-db-backup.json` ke akun baru.
3. **Cloudflare (jika migrasi ke Cloudflare):** Siapkan akun Cloudflare gratis + API Token (`Workers Scripts: Edit`, `D1: Edit`, `Account Settings: Read`).
4. **Firebase Auth (opsional):** Aktifkan penyedia **Email/Password** di Firebase Console jika ingin memakai login email biasa selain Google Sign-In.

---

## 6. Prompt Siap Pakai untuk Akun Baru

Salin teks berikut saat memulai chat di akun baru:

> Halo, saya ingin melanjutkan proyek **MyExam** dari repository GitHub `https://github.com/ahsaanu17/myexam`.
> Tolong baca file `HANDOFF.md` di root repo terlebih dahulu untuk memahami seluruh fitur, aturan bisnis, dan konteks proyek.
> Selanjutnya saya ingin migrasi backend & database MyExam ke **Cloudflare Workers + D1** (paket gratis) sambil mempertahankan semua fitur dan memastikan data backup dari `myexam-db` (`backup/myexam-db-backup.json`) bisa diimpor tanpa ada data yang hilang. Tolong konfirmasi rencana kerjanya dulu sebelum mulai coding.
