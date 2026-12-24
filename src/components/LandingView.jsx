import React, { useState } from 'react';
import {
  BookOpen,
  CheckSquare,
  FileUp,
  GraduationCap,
  ShieldCheck,
  WifiOff,
  ArrowRight,
  ExternalLink,
  Sparkles,
  Clock,
  Mail,
  Eye,
  EyeOff,
} from 'lucide-react';
import { getStandaloneUrl, isEmbeddedIframe } from '../firebase';

export default function LandingView({
  onSignIn,
  onEmailAuth,
  onResetPassword,
  onOpenSamplePreview,
  loadingPreview,
  signingIn,
  authError,
  authNotice,
  needsStandaloneLink,
}) {
  const embedded = isEmbeddedIframe();
  const standaloneUrl = getStandaloneUrl();
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailMode, setEmailMode] = useState('login'); // 'login' | 'register'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleEmailSubmit = (e) => {
    e.preventDefault();
    onEmailAuth?.({ mode: emailMode, email, password });
  };

  return (
    <div className="min-h-screen bg-paper-grid flex flex-col">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 bg-white/85 backdrop-blur-md border-b border-stone-200/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#9F2D3A] text-[#FDE68A] flex items-center justify-center shadow-sm -rotate-3">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div>
              <span className="font-display font-bold text-lg text-slate-900 tracking-tight block leading-none">
                MyExam
              </span>
              <span className="text-[11px] font-medium text-slate-500">
                Ujian Digital Modern
              </span>
            </div>
          </div>

          <button
            onClick={onSignIn}
            disabled={signingIn}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold shadow-sm transition cursor-pointer disabled:opacity-60"
          >
            {signingIn ? 'Membuka Google...' : 'Masuk dengan Google'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-10 sm:py-16">
        {/* Hero Card */}
        <section className="rounded-3xl bg-gradient-to-br from-[#9F2D3A] via-[#8B2430] to-[#6B1A24] text-white p-7 sm:p-12 shadow-xl relative overflow-hidden">
          <div className="absolute -top-24 -right-24 w-72 h-72 rounded-full bg-amber-300/10 blur-3xl pointer-events-none" />
          <div className="grid lg:grid-cols-12 gap-8 items-center relative z-10">
            <div className="lg:col-span-7 space-y-5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 border border-white/20 text-amber-200 text-xs font-semibold tracking-wider uppercase">
                <Sparkles className="w-3.5 h-3.5" />
                Computer Based Testing · Portal Admin & Siswa
              </span>
              <h1 className="text-3xl sm:text-5xl font-bold leading-tight text-white">
                Ujian digital lebih cepat, aman, dan anti hilang jawaban.
              </h1>
              <p className="text-rose-100/90 text-base sm:text-lg leading-relaxed max-w-xl">
                Dirancang khusus untuk kelas modern: dukung Pilihan Ganda Kompleks, Benar/Salah,
                dan Esai, impor soal otomatis dari PDF, serta rekam jawaban 2 lapis yang tetap aman
                saat koneksi internet siswa terganggu.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  onClick={onOpenSamplePreview}
                  disabled={loadingPreview}
                  className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-amber-300 hover:bg-amber-200 text-[#6B1A24] font-bold text-sm sm:text-base shadow-lg transition cursor-pointer disabled:opacity-60"
                >
                  <BookOpen className="w-5 h-5" />
                  {loadingPreview ? 'Memuat 10 Soal...' : 'Lihat Contoh Teka-Teki (POV Siswa)'}
                </button>
                <button
                  onClick={onSignIn}
                  disabled={signingIn}
                  className="inline-flex items-center gap-2.5 px-6 py-3.5 rounded-2xl bg-white text-[#7F1F2B] hover:bg-amber-50 font-bold text-sm sm:text-base shadow-lg transition cursor-pointer disabled:opacity-60"
                >
                  <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                    />
                    <path
                      fill="#34A853"
                      d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                    />
                  </svg>
                  {signingIn ? 'Menghubungkan...' : 'Masuk dengan Google'}
                </button>
              </div>

              {/* Optional Email & Password Login */}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowEmailForm((v) => !v)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/25 text-white text-xs sm:text-sm font-semibold transition cursor-pointer"
                >
                  <Mail className="w-4 h-4" />
                  {showEmailForm ? 'Tutup Form Email & Password' : 'Atau Masuk / Daftar dengan Email Biasa'}
                </button>

                {showEmailForm && (
                  <form
                    onSubmit={handleEmailSubmit}
                    className="mt-3 max-w-md rounded-2xl bg-white text-slate-800 p-4 shadow-xl border border-amber-100 space-y-3"
                  >
                    <div className="grid grid-cols-2 gap-1.5 bg-stone-100 p-1 rounded-xl">
                      <button
                        type="button"
                        onClick={() => setEmailMode('login')}
                        className={`py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          emailMode === 'login' ? 'bg-white text-[#9F2D3A] shadow-xs' : 'text-slate-600'
                        }`}
                      >
                        Masuk
                      </button>
                      <button
                        type="button"
                        onClick={() => setEmailMode('register')}
                        className={`py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          emailMode === 'register' ? 'bg-white text-[#9F2D3A] shadow-xs' : 'text-slate-600'
                        }`}
                      >
                        Daftar Baru
                      </button>
                    </div>

                    <div>
                      <label className="text-[11px] font-bold text-slate-600 block mb-1">Email</label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="nama@email.com"
                        className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm outline-none focus:border-[#9F2D3A]"
                      />
                    </div>

                    <div>
                      <label className="text-[11px] font-bold text-slate-600 block mb-1">Kata Sandi</label>
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={6}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Minimal 6 karakter"
                          className="w-full rounded-xl border border-stone-300 pl-3 pr-10 py-2 text-sm outline-none focus:border-[#9F2D3A]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                          aria-label={showPassword ? 'Sembunyikan sandi' : 'Lihat sandi'}
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      {emailMode === 'login' ? (
                        <button
                          type="button"
                          disabled={signingIn}
                          onClick={() => onResetPassword?.(email)}
                          className="text-xs font-semibold text-[#9F2D3A] hover:underline cursor-pointer disabled:opacity-50"
                        >
                          Lupa Password?
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-500">Untuk siswa tanpa akun Google</span>
                      )}
                      <button
                        type="submit"
                        disabled={signingIn}
                        className="px-4 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        {signingIn
                          ? 'Memproses...'
                          : emailMode === 'register'
                          ? 'Buat Akun & Masuk'
                          : 'Masuk'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {(authError || authNotice || needsStandaloneLink || embedded) && (
                <div
                  role="alert"
                  className="mt-4 rounded-2xl bg-amber-50 text-slate-900 p-4 border border-amber-200 text-sm space-y-2"
                >
                  {authError && <p className="font-medium text-rose-700">{authError}</p>}
                  {authNotice && <p className="font-medium text-emerald-700">{authNotice}</p>}
                  {(needsStandaloneLink || embedded) && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-700">
                        Jika jendela login diblokir pada pratinjau tertanam, buka di tab browser penuh:
                      </span>
                      <a
                        href={standaloneUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#9F2D3A] text-white font-semibold text-xs hover:bg-[#7F1F2B]"
                      >
                        Open in Browser to Sign In
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  )}
                </div>
              )}

              <p className="text-xs text-rose-200/90">
                Admin dan Siswa masuk lewat halaman yang sama — sistem otomatis mengarahkan ke portal sesuai peran akun Anda.
              </p>
            </div>

            {/* Interactive Exam Preview Card */}
            <div className="lg:col-span-5">
              <div className="bg-white text-slate-800 rounded-2xl p-5 shadow-2xl border border-amber-100/80">
                <div className="flex items-center justify-between pb-3 mb-4 border-b border-stone-200">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#9F2D3A]">
                      Pratinjau Ruang Ujian
                    </span>
                    <h2 className="text-sm font-bold text-slate-900">Soal 01 · Pilihan Ganda Kompleks</h2>
                  </div>
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-semibold">
                    <Clock className="w-3.5 h-3.5" />
                    54:12
                  </div>
                </div>

                <p className="text-sm text-slate-700 font-medium mb-3">
                  Manakah pernyataan yang <strong>benar</strong> mengenai struktur data dan algoritma pencarian?
                </p>

                <div className="space-y-2 mb-4">
                  {[
                    { label: 'A', text: 'Binary search mensyaratkan data sudah terurut', checked: true },
                    { label: 'B', text: 'Stack menggunakan prinsip LIFO', checked: true },
                    { label: 'C', text: 'Queue mengeluarkan elemen terakhir masuk lebih dulu', checked: false },
                  ].map((opt) => (
                    <div
                      key={opt.label}
                      className={`flex items-center gap-3 p-2.5 rounded-xl border text-xs ${
                        opt.checked
                          ? 'bg-rose-50/70 border-[#9F2D3A]/40 text-slate-900 font-medium'
                          : 'bg-stone-50 border-stone-200 text-slate-600'
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-md flex items-center justify-center text-[11px] font-bold ${
                          opt.checked ? 'bg-[#9F2D3A] text-white' : 'bg-white border border-stone-300 text-slate-500'
                        }`}
                      >
                        {opt.checked ? '✓' : opt.label}
                      </span>
                      <span>{opt.text}</span>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-stone-100">
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    Jawaban tersimpan otomatis
                  </span>
                  <span>1 dari 20 soal</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Feature Grid */}
        <section id="keunggulan" className="mt-12 sm:mt-16">
          <div className="text-center max-w-2xl mx-auto mb-10">
            <span className="text-xs font-bold uppercase tracking-widest text-[#9F2D3A]">
              Fitur Utama MyExam
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 mt-1">
              Lengkap untuk Admin, tenang dan lancar untuk 30+ Siswa serentak
            </h2>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              {
                icon: CheckSquare,
                title: '3 Tipe Soal Lengkap',
                desc: 'Pilihan Ganda Kompleks (multi-pilih), Benar/Salah (tabel pernyataan), dan Esai uraian dengan penilaian otomatis & rubrik.',
              },
              {
                icon: FileUp,
                title: 'Impor PDF ke Soal',
                desc: 'Unggah PDF materi atau bank soal — sistem mengekstrak teks, menyusun draf soal tervalidasi, dan siap diedit sebelum disimpan.',
              },
              {
                icon: WifiOff,
                title: 'Rekam Jawaban 2 Lapis',
                desc: 'Setiap klik & ketikan langsung direkam di perangkat siswa lalu disinkronkan ke server. Tetap aman walau jaringan putus.',
              },
              {
                icon: ShieldCheck,
                title: 'Keamanan & Monitoring',
                desc: 'Timer dikunci server, token masuk ujian, acak soal/opsi, deteksi pindah tab, serta pemantauan progres siswa secara real-time.',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="bg-white rounded-2xl p-6 border border-stone-200/90 shadow-xs hover:shadow-md transition"
                >
                  <div className="w-11 h-11 rounded-xl bg-rose-50 text-[#9F2D3A] flex items-center justify-center mb-4">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="font-bold text-base text-slate-900 mb-2">{item.title}</h3>
                  <p className="text-sm text-slate-600 leading-relaxed">{item.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Two Portals Explanation */}
        <section className="mt-12 grid md:grid-cols-2 gap-5">
          <div className="bg-white rounded-2xl p-6 border border-stone-200/90 shadow-xs flex gap-4">
            <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900">Portal Admin</h3>
              <p className="text-sm text-slate-600 mt-1">
                Kelola kelas & daftar siswa (termasuk impor CSV), susun jadwal & token ujian, impor PDF menjadi soal,
                pantau peserta secara langsung, koreksi esai, serta unduh laporan PDF & CSV.
              </p>
            </div>
          </div>
          <div className="bg-white rounded-2xl p-6 border border-stone-200/90 shadow-xs flex gap-4">
            <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900">Portal Siswa</h3>
              <p className="text-sm text-slate-600 mt-1">
                Gabung kelas dengan kode singkat, buka ujian yang dijadwalkan, kerjakan soal tanpa lag di HP maupun
                laptop, dan pantau status penyimpanan jawaban secara langsung.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-stone-200/80 py-6 text-center text-xs text-slate-500 bg-white/60">
        © {new Date().getFullYear()} MyExam · Sistem Ujian Berbasis Komputer
      </footer>
    </div>
  );
}
