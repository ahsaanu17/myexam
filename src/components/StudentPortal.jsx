import React, { useCallback, useEffect, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  ArrowLeft,
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  GraduationCap,
  KeyRound,
  Loader2,
  LogOut,
  PlayCircle,
  Plus,
  RefreshCw,
  UserCheck,
} from 'lucide-react';
import { apiFetch } from '../api';
import { db, handleFirestoreError, OperationType } from '../firebase';
import ExamRoom from './ExamRoom';

function formatDateTime(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toTitleCase(str) {
  const cleaned = String(str || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned
    .toLocaleLowerCase('id-ID')
    .replace(/(^|[\s\-'])(\p{L})/gu, (_m, sep, ch) => sep + ch.toLocaleUpperCase('id-ID'));
}

export default function StudentPortal({ userProfile, onProfileUpdated, onLogout, isAdminPreview, onBackToAdmin }) {
  const [exams, setExams] = useState([]);
  const [classes, setClasses] = useState([]);
  const [liveAttempts, setLiveAttempts] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Onboarding & profile state (do NOT pre-fill Google account name when unconfirmed)
  const [onboardingStep, setOnboardingStep] = useState(() =>
    userProfile.nameConfirmed && userProfile.displayName ? 'class' : 'name'
  );
  const [nameInput, setNameInput] = useState(() =>
    userProfile.nameConfirmed ? userProfile.displayName || '' : ''
  );
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState('');

  const [classCode, setClassCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinMsg, setJoinMsg] = useState('');
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileName, setProfileName] = useState(userProfile.displayName || '');
  const [profileNis, setProfileNis] = useState(userProfile.nis || '');

  // Token prompt & active exam session
  const [tokenModalExam, setTokenModalExam] = useState(null);
  const [tokenInput, setTokenInput] = useState('');
  const [startingExam, setStartingExam] = useState(false);
  const [startError, setStartError] = useState('');
  const [activeSession, setActiveSession] = useState(null);
  const [finishedResult, setFinishedResult] = useState(null);

  const loadExams = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch(`/api/student/exams${isAdminPreview ? '?includeDraft=1' : ''}`);
      setExams(data.exams || []);
      setClasses(data.classes || []);
    } catch (err) {
      setError(err.message || 'Gagal memuat daftar ujian.');
    } finally {
      setLoading(false);
    }
  }, [isAdminPreview]);

  useEffect(() => {
    loadExams();
  }, [loadExams]);

  // Realtime Firestore listener on student's own attempts (paused during active exam to save reads)
  useEffect(() => {
    if (!userProfile?.uid || activeSession) return;
    const q = query(collection(db, 'attempts'), where('studentUid', '==', userProfile.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const next = {};
        snap.docs.forEach((d) => {
          const data = d.data();
          next[data.examId] = { id: d.id, ...data };
        });
        setLiveAttempts(next);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'attempts');
      }
    );
    return () => unsub();
  }, [userProfile?.uid, activeSession]);

  // Step 1: Student enters full name -> auto-capitalized Title Case -> advances to Step 2 (Class Code)
  const handleConfirmName = async (e) => {
    e.preventDefault();
    const formatted = toTitleCase(nameInput);
    if (formatted.length < 2) {
      setNameError('Masukkan nama lengkap Anda (minimal 2 huruf).');
      return;
    }
    setSavingName(true);
    setNameError('');
    try {
      const res = await apiFetch('/api/auth/profile', {
        method: 'PATCH',
        body: { displayName: formatted, nis: profileNis.trim() },
      });
      setNameInput(res.user.displayName);
      setProfileName(res.user.displayName);
      onProfileUpdated(res.user);
      setOnboardingStep('class');
    } catch (err) {
      setNameError(err.message || 'Gagal menyimpan nama lengkap.');
    } finally {
      setSavingName(false);
    }
  };

  // Step 2: Student enters class code (KLS7 / KLS8 / KLS9) -> auto-registered -> exams appear
  const handleJoinClass = async (e) => {
    e.preventDefault();
    if (!classCode.trim()) return;
    setJoining(true);
    setJoinMsg('');
    try {
      const res = await apiFetch('/api/student/join-class', {
        method: 'POST',
        body: { code: classCode.trim().toUpperCase() },
      });
      setClassCode('');
      setJoinMsg(`Berhasil terdaftar di ${res.classRoom.name} (${res.classRoom.code})!`);
      onProfileUpdated(res.user);
      loadExams();
    } catch (err) {
      setJoinMsg(err.message || 'Kode kelas tidak ditemukan.');
    } finally {
      setJoining(false);
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/auth/profile', {
        method: 'PATCH',
        body: { displayName: toTitleCase(profileName), nis: profileNis },
      });
      setProfileName(res.user.displayName);
      onProfileUpdated(res.user);
      setEditingProfile(false);
    } catch (err) {
      alert(err.message);
    }
  };

  const startExamSession = async (exam, token = '') => {
    setStartingExam(true);
    setStartError('');
    try {
      const session = await apiFetch(`/api/student/attempts/${exam.id}/start`, {
        method: 'POST',
        body: { token },
      });
      if (session.attempt.status === 'submitted') {
        setFinishedResult({
          examTitle: exam.title,
          ...session.attempt,
          showResultToStudent: exam.showResultToStudent,
        });
        setTokenModalExam(null);
        return;
      }
      setTokenModalExam(null);
      setTokenInput('');
      setActiveSession(session);
    } catch (err) {
      setStartError(err.message || 'Gagal membuka ruang ujian.');
    } finally {
      setStartingExam(false);
    }
  };

  const handleExamAction = (exam, attempt) => {
    setStartError('');
    if (attempt?.status === 'in_progress') {
      startExamSession(exam, '');
      return;
    }
    if (exam.requireToken && !isAdminPreview) {
      setTokenInput('');
      setTokenModalExam(exam);
      return;
    }
    startExamSession(exam, '');
  };

  // Render full-screen ExamRoom when active
  if (activeSession) {
    return (
      <ExamRoom
        session={activeSession}
        userUid={userProfile.uid}
        onFinished={(result) => {
          setFinishedResult({ examTitle: activeSession.exam.title, ...result });
          setActiveSession(null);
          loadExams();
        }}
        onExit={() => {
          setActiveSession(null);
          loadExams();
        }}
      />
    );
  }

  const needsNameStep = !loading && !isAdminPreview && (!userProfile.nameConfirmed || !userProfile.displayName || onboardingStep === 'name');
  const needsClassStep = !loading && !isAdminPreview && !needsNameStep && classes.length === 0;
  const needsOnboarding = needsNameStep || needsClassStep;
  const formattedPreview = toTitleCase(nameInput);

  return (
    <div className="min-h-screen bg-[#FAF8F3] flex flex-col">
      {/* Topbar */}
      <header className="sticky top-0 z-30 bg-[#9F2D3A] text-white shadow-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-300 text-[#7F1F2B] flex items-center justify-center shadow-xs -rotate-3">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div>
              <span className="font-display font-bold text-base block leading-tight">MyExam Siswa</span>
              <span className="text-[11px] text-rose-100/90">
                {userProfile.displayName || userProfile.email}{' '}
                {userProfile.nis ? `· NIS ${userProfile.nis}` : ''}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isAdminPreview && (
              <button
                onClick={onBackToAdmin}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-300 text-[#7F1F2B] text-xs font-bold hover:bg-amber-200 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Kembali ke Portal Admin
              </button>
            )}
            {!needsOnboarding && (
              <button
                onClick={() => {
                  setProfileName(userProfile.displayName || '');
                  setProfileNis(userProfile.nis || '');
                  setEditingProfile(true);
                }}
                className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer hidden sm:inline-flex items-center gap-1.5"
              >
                <UserCheck className="w-3.5 h-3.5" />
                Profil
              </button>
            )}
            <button
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Keluar
            </button>
          </div>
        </div>
      </header>

      {needsOnboarding ? (
        <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
          <div className="bg-white rounded-3xl border border-stone-200 shadow-lg max-w-md w-full p-7 sm:p-8 space-y-6">
            {/* Step Indicator */}
            <div className="flex items-center justify-center gap-3 text-xs font-bold">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full ${
                  needsNameStep
                    ? 'bg-[#9F2D3A] text-white'
                    : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {needsNameStep ? '1' : '✓'} Nama Lengkap
              </span>
              <span className="text-stone-300">→</span>
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full ${
                  needsClassStep
                    ? 'bg-[#9F2D3A] text-white'
                    : 'bg-stone-100 text-stone-500'
                }`}
              >
                2 Kode Kelas
              </span>
            </div>

            {needsNameStep ? (
              /* STEP 1: FULL NAME INPUT (NO GOOGLE NAME AUTO-FILL) */
              <div className="space-y-5">
                <div className="text-center space-y-1.5">
                  <div className="w-14 h-14 rounded-2xl bg-rose-50 text-[#9F2D3A] flex items-center justify-center mx-auto">
                    <UserCheck className="w-7 h-7" />
                  </div>
                  <h1 className="font-display font-bold text-2xl text-slate-900">
                    Isi Nama Lengkap Anda
                  </h1>
                  <p className="text-sm text-slate-600">
                    Ketik nama lengkap sesuai daftar absen sekolah (huruf awal tiap kata akan dirapikan otomatis).
                  </p>
                </div>

                <form onSubmit={handleConfirmName} className="space-y-4">
                  <div>
                    <label className="text-xs font-bold text-slate-700 block mb-1">Nama Lengkap</label>
                    <input
                      type="text"
                      required
                      autoFocus
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      placeholder="Contoh: Ahmad Fahrezy Pratama"
                      className="w-full rounded-2xl border-2 border-stone-300 focus:border-[#9F2D3A] focus:ring-2 focus:ring-rose-100 outline-none px-4 py-3 text-base font-medium"
                    />
                    {formattedPreview && (
                      <p className="text-xs text-emerald-700 mt-1.5 font-medium">
                        Akan disimpan sebagai: <strong>{formattedPreview}</strong>
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-600 block mb-1">
                      NIS / Nomor Induk (Opsional)
                    </label>
                    <input
                      type="text"
                      value={profileNis}
                      onChange={(e) => setProfileNis(e.target.value)}
                      placeholder="Opsional"
                      className="w-full rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm"
                    />
                  </div>

                  {nameError && (
                    <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700 font-medium">
                      {nameError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={savingName || formattedPreview.length < 2}
                    className="w-full inline-flex items-center justify-center gap-2 py-3.5 rounded-2xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white font-bold text-sm shadow-sm transition cursor-pointer disabled:opacity-50"
                  >
                    {savingName && <Loader2 className="w-4 h-4 animate-spin" />}
                    {savingName ? 'Menyimpan Nama...' : 'Lanjut Masukkan Kode Kelas →'}
                  </button>
                </form>
              </div>
            ) : (
              /* STEP 2: CLASS CODE INPUT */
              <div className="space-y-5">
                <div className="text-center space-y-1.5">
                  <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
                    <KeyRound className="w-7 h-7" />
                  </div>
                  <h1 className="font-display font-bold text-2xl text-slate-900">
                    Halo, {userProfile.displayName}!
                  </h1>
                  <p className="text-sm text-slate-600">
                    Sekarang masukkan <strong>Kode Kelas</strong> dari guru (misalnya <strong>KLS7</strong>,{' '}
                    <strong>KLS8</strong>, atau <strong>KLS9</strong>) agar ujian kelas Anda muncul.
                  </p>
                </div>

                <form onSubmit={handleJoinClass} className="space-y-4">
                  <div>
                    <label className="text-xs font-bold text-slate-700 block mb-1">Kode Kelas</label>
                    <input
                      type="text"
                      required
                      autoFocus
                      value={classCode}
                      onChange={(e) => setClassCode(e.target.value.toUpperCase())}
                      placeholder="KLS7 / KLS8 / KLS9"
                      className="w-full rounded-2xl border-2 border-stone-300 focus:border-[#9F2D3A] focus:ring-2 focus:ring-rose-100 outline-none px-4 py-3.5 text-center font-mono font-bold text-xl tracking-[0.2em] uppercase"
                    />
                  </div>

                  {joinMsg && (
                    <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700 font-medium">
                      {joinMsg}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={joining || !classCode.trim()}
                    className="w-full inline-flex items-center justify-center gap-2 py-3.5 rounded-2xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white font-bold text-sm shadow-sm transition cursor-pointer disabled:opacity-50"
                  >
                    {joining && <Loader2 className="w-4 h-4 animate-spin" />}
                    {joining ? 'Mendaftarkan ke Kelas...' : 'Masuk ke Kelas & Lihat Ujian'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setNameInput(userProfile.displayName || '');
                      setOnboardingStep('name');
                    }}
                    className="w-full text-center text-xs font-semibold text-slate-500 hover:text-[#9F2D3A] cursor-pointer"
                  >
                    ← Ubah Nama Lengkap
                  </button>
                </form>
              </div>
            )}
          </div>
        </main>
      ) : (
        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-7 space-y-6">
        {/* Welcome + Join Class Banner */}
        <section className="grid lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white rounded-2xl p-6 border border-stone-200/90 shadow-xs">
            <span className="text-xs font-bold uppercase tracking-wider text-[#9F2D3A]">
              {isAdminPreview ? 'Mode Pratinjau Siswa (Admin)' : 'Ruang Ujian Siswa'}
            </span>
            <h1 className="text-2xl font-bold text-slate-900 mt-1">
              Halo, {userProfile.displayName}!
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Berikut adalah daftar ujian yang menjadi tanggungan kelas Anda. Jawaban direkam otomatis di perangkat dan
              disinkronkan ke server agar tetap aman saat jaringan terganggu.
            </p>
            <div className="flex flex-wrap items-center gap-2 mt-4">
              <span className="text-xs font-semibold text-slate-500">Kelas Terdaftar:</span>
              {classes.length === 0 ? (
                <span className="text-xs text-amber-700 bg-amber-50 px-2.5 py-1 rounded-full border border-amber-200">
                  Mode Pratinjau Admin (menampilkan semua ujian)
                </span>
              ) : (
                classes.map((c) => (
                  <span
                    key={c.id}
                    className="text-xs font-bold text-[#7F1F2B] bg-rose-50 px-3 py-1 rounded-full border border-rose-200"
                  >
                    {c.name} ({c.code})
                  </span>
                ))
              )}
            </div>
          </div>

          <div className="lg:col-span-5 bg-white rounded-2xl p-6 border border-stone-200/90 shadow-xs flex flex-col justify-between">
            {classes.length > 0 && !isAdminPreview ? (
              <div className="space-y-2">
                <h2 className="font-display font-bold text-base text-slate-900">Identitas Kelas Terdaftar</h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Anda terdaftar pada{' '}
                  <strong className="text-[#9F2D3A]">
                    {classes[0].name} ({classes[0].code})
                  </strong>
                  . Setiap siswa hanya dapat terdaftar di <strong>1 kelas</strong>. Hubungi Guru/Admin jika salah memilih kelas.
                </p>
              </div>
            ) : (
              <>
                <div>
                  <h2 className="font-display font-bold text-base text-slate-900">Gabung Kelas</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Masukkan kode kelas dari Admin (contoh: KLS7, KLS8, KLS9).
                  </p>
                </div>
                <form onSubmit={handleJoinClass} className="mt-4 flex gap-2">
                  <input
                    type="text"
                    value={classCode}
                    onChange={(e) => setClassCode(e.target.value.toUpperCase())}
                    placeholder="Contoh: KLS7"
                    className="flex-1 rounded-xl border border-stone-300 px-3.5 py-2 text-sm font-mono uppercase focus:border-[#9F2D3A] focus:ring-2 focus:ring-rose-100 outline-none"
                  />
                  <button
                    type="submit"
                    disabled={joining || !classCode.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4" />
                    Gabung
                  </button>
                </form>
                {joinMsg && <p className="text-xs font-medium text-[#9F2D3A] mt-2">{joinMsg}</p>}
              </>
            )}
          </div>
        </section>

        {/* Result Banner if just submitted */}
        {finishedResult && (
          <section className="bg-emerald-50 border border-emerald-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <Award className="w-6 h-6" />
              </div>
              <div>
                <h2 className="font-display font-bold text-lg text-emerald-950">
                  Ujian Berhasil Dikumpulkan!
                </h2>
                <p className="text-sm text-emerald-800 mt-0.5">
                  <strong>{finishedResult.examTitle}</strong>{' '}
                  {finishedResult.autoTimeout ? '(waktu habis — otomatis dikumpulkan)' : ''} ·{' '}
                  {finishedResult.answeredCount ?? 0} dari {finishedResult.totalQuestions ?? 0} soal terjawab.
                </p>
                {finishedResult.showResultToStudent !== false && finishedResult.finalScore !== null ? (
                  <div className="flex flex-wrap items-center gap-3 mt-2 text-xs font-semibold">
                    <span className="px-3 py-1 rounded-full bg-white text-emerald-900 border border-emerald-300">
                      Nilai: {finishedResult.finalScore} / 100
                    </span>
                    <span className="px-3 py-1 rounded-full bg-white text-slate-700 border border-emerald-200">
                      PG & Benar/Salah: {finishedResult.autoScore ?? 0} / {finishedResult.autoMaxScore ?? 0}
                    </span>
                    {!finishedResult.essayGraded && (
                      <span className="px-3 py-1 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                        Menunggu Penilaian Esai oleh Admin
                      </span>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-emerald-700 mt-1.5">
                    Nilai akan diumumkan oleh Admin setelah proses koreksi selesai.
                  </p>
                )}
              </div>
            </div>
            <button
              onClick={() => setFinishedResult(null)}
              className="self-start sm:self-center px-3.5 py-1.5 rounded-xl bg-white text-emerald-900 border border-emerald-300 text-xs font-semibold hover:bg-emerald-100 cursor-pointer"
            >
              Tutup
            </button>
          </section>
        )}

        {/* Exam List */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display font-bold text-xl text-slate-900">Daftar Ujian</h2>
              <p className="text-xs text-slate-500">Status dan nilai diperbarui otomatis secara real-time.</p>
            </div>
            <button
              onClick={loadExams}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-stone-200 text-xs font-semibold text-slate-700 hover:bg-stone-50 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Segarkan
            </button>
          </div>

          {error && (
            <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-4 text-sm text-rose-700">
              {error}
            </div>
          )}

          {loading ? (
            <div className="bg-white rounded-2xl border border-stone-200 p-12 text-center text-slate-500 text-sm">
              <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-[#9F2D3A]" />
              Memuat jadwal ujian...
            </div>
          ) : exams.length === 0 ? (
            <div className="bg-white rounded-2xl border border-stone-200 p-12 text-center space-y-2">
              <BookOpen className="w-10 h-10 mx-auto text-stone-300" />
              <h3 className="font-bold text-slate-800">Belum ada ujian tersedia</h3>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Pastikan Anda sudah bergabung ke kelas yang tepat atau tunggu hingga Admin mempublikasikan ujian.
              </p>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-4">
              {exams.map((exam) => {
                const liveAtt = liveAttempts[exam.id] || exam.attempt;
                const now = Date.now();
                const startMs = new Date(exam.startTime).getTime();
                const endMs = new Date(exam.endTime).getTime();
                const notStarted = !isAdminPreview && now < startMs;
                const expired = !isAdminPreview && now > endMs;
                const isSubmitted = liveAtt?.status === 'submitted';
                const isInProgress = liveAtt?.status === 'in_progress';

                return (
                  <div
                    key={exam.id}
                    className="bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 flex flex-col justify-between gap-4 hover:shadow-md transition"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display font-bold text-lg text-slate-900 leading-snug">
                          {exam.title}
                        </h3>
                        {isSubmitted ? (
                          <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Selesai
                          </span>
                        ) : isInProgress ? (
                          <span className="shrink-0 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-bold">
                            Sedang Dikerjakan
                          </span>
                        ) : exam.status === 'closed' || expired ? (
                          <span className="shrink-0 px-2.5 py-1 rounded-full bg-stone-100 text-stone-600 text-xs font-bold">
                            Ditutup
                          </span>
                        ) : notStarted ? (
                          <span className="shrink-0 px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-bold">
                            Terjadwal
                          </span>
                        ) : (
                          <span className="shrink-0 px-2.5 py-1 rounded-full bg-rose-50 text-[#9F2D3A] border border-rose-200 text-xs font-bold">
                            Tersedia
                          </span>
                        )}
                      </div>

                      {exam.description && (
                        <p className="text-sm text-slate-600 line-clamp-2">{exam.description}</p>
                      )}

                      <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 bg-stone-50 rounded-xl p-3 border border-stone-100">
                        <div className="flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-[#9F2D3A]" />
                          <span>Durasi: <strong>{exam.durationMinutes} menit</strong></span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <BookOpen className="w-3.5 h-3.5 text-[#9F2D3A]" />
                          <span>Jumlah: <strong>{exam.questionCount || 0} soal</strong></span>
                        </div>
                        <div className="col-span-2 flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                          <span>
                            {formatDateTime(exam.startTime)} — {formatDateTime(exam.endTime)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-stone-100 flex items-center justify-between gap-3">
                      {isSubmitted ? (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          {exam.showResultToStudent ? (
                            <>
                              <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 font-bold border border-emerald-200">
                                Nilai Akhir: {liveAtt.finalScore ?? 0}
                              </span>
                              {!liveAtt.essayGraded && (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-semibold whitespace-nowrap">
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                  Esai Belum Dinilai
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-slate-500">Jawaban telah terkirim dengan aman.</span>
                          )}
                        </div>
                      ) : (
                        <>
                          <span className="text-xs text-slate-500 inline-flex items-center gap-1">
                            {exam.requireToken && !isAdminPreview ? (
                              <>
                                <KeyRound className="w-3.5 h-3.5 text-amber-600" />
                                Memerlukan token
                              </>
                            ) : (
                              'Tanpa token'
                            )}
                          </span>
                          <button
                            onClick={() => handleExamAction(exam, liveAtt)}
                            disabled={startingExam || (!isInProgress && (notStarted || expired || exam.status === 'closed' || (exam.questionCount || 0) === 0))}
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold shadow-xs transition cursor-pointer disabled:opacity-45"
                          >
                            <PlayCircle className="w-4 h-4" />
                            {isInProgress ? 'Lanjutkan Ujian' : 'Mulai Ujian'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
      )}

      {/* Token Verification Modal */}
      {tokenModalExam && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-stone-200 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-display font-bold text-lg text-slate-900">Masukkan Token Ujian</h3>
                <p className="text-xs text-slate-500">{tokenModalExam.title}</p>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                startExamSession(tokenModalExam, tokenInput.trim().toUpperCase());
              }}
              className="space-y-4"
            >
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1.5">
                  Token dari Pengawas / Admin
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value.toUpperCase())}
                  placeholder="Contoh: A7K9P2"
                  className="w-full rounded-xl border border-stone-300 px-4 py-3 text-center font-mono font-bold text-xl tracking-[0.25em] uppercase focus:border-[#9F2D3A] focus:ring-2 focus:ring-rose-100 outline-none"
                />
              </div>

              {startError && (
                <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700 font-medium">
                  {startError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setTokenModalExam(null)}
                  className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold text-slate-700 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={startingExam || !tokenInput.trim()}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  {startingExam && <Loader2 className="w-4 h-4 animate-spin" />}
                  Masuk Ruang Ujian
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Profile Modal */}
      {editingProfile && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-stone-200 space-y-4">
            <h3 className="font-display font-bold text-lg text-slate-900">Perbarui Profil Siswa</h3>
            <form onSubmit={handleSaveProfile} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Nama Lengkap</label>
                <input
                  type="text"
                  required
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">NIS (Nomor Induk Siswa)</label>
                <input
                  type="text"
                  value={profileNis}
                  onChange={(e) => setProfileNis(e.target.value)}
                  placeholder="Opsional"
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingProfile(false)}
                  className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold text-slate-600 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#9F2D3A] text-white text-sm font-semibold cursor-pointer"
                >
                  Simpan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
