import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  Activity,
  Award,
  BookOpen,
  Check,
  Copy,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileText,
  FileUp,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../api';
import { db, handleFirestoreError, OperationType } from '../firebase';
import PdfImportModal from './PdfImportModal';
import QuestionEditorModal from './QuestionEditorModal';

function toDatetimeLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function AdminPortal({ userProfile, onLogout, onSwitchToStudentPreview }) {
  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [classes, setClasses] = useState([]);
  const [students, setStudents] = useState([]);
  const [exams, setExams] = useState([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState('');

  // Class & Student forms
  const [newClassName, setNewClassName] = useState('');
  const [newClassCode, setNewClassCode] = useState('');
  const [newClassDesc, setNewClassDesc] = useState('');
  const [selectedClassId, setSelectedClassId] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [newStuName, setNewStuName] = useState('');
  const [newStuEmail, setNewStuEmail] = useState('');
  const [newStuNis, setNewStuNis] = useState('');
  const [csvText, setCsvText] = useState('');
  const [showCsvModal, setShowCsvModal] = useState(false);

  // Exam & Question management
  const [selectedExamId, setSelectedExamId] = useState('');
  const [examQuestions, setExamQuestions] = useState([]);
  const [examLocked, setExamLocked] = useState(false);
  const [showExamForm, setShowExamForm] = useState(false);
  const [editingExam, setEditingExam] = useState(null);
  const [showQuestionModal, setShowQuestionModal] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState(null);
  const [editingQuestionNumber, setEditingQuestionNumber] = useState(null);
  const [questionSearch, setQuestionSearch] = useState('');
  const [questionTypeFilter, setQuestionTypeFilter] = useState('all');
  const [showPdfModal, setShowPdfModal] = useState(false);

  // Monitoring & Grades
  const [monitorExamId, setMonitorExamId] = useState('');
  const [liveMonitorRows, setLiveMonitorRows] = useState([]);
  const [gradeClassFilter, setGradeClassFilter] = useState('all');
  const [gradeExamFilter, setGradeExamFilter] = useState('all');
  const [gradeRows, setGradeRows] = useState([]);
  const [gradingBatch, setGradingBatch] = useState(false);
  const [detailAttempt, setDetailAttempt] = useState(null);
  const [essayInputs, setEssayInputs] = useState({});

  const notify = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  };

  const loadCoreData = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, cls, stu, ex] = await Promise.all([
        apiFetch('/api/admin/overview'),
        apiFetch('/api/admin/classes'),
        apiFetch('/api/admin/students'),
        apiFetch('/api/admin/exams'),
      ]);
      setOverview(ov);
      setClasses(cls.classes || []);
      setStudents(stu.students || []);
      setExams(ex.exams || []);
      if (!selectedClassId && cls.classes?.[0]) setSelectedClassId(cls.classes[0].id);
      if (!selectedExamId && ex.exams?.[0]) setSelectedExamId(ex.exams[0].id);
      if (!monitorExamId && ex.exams?.[0]) setMonitorExamId(ex.exams[0].id);
    } catch (err) {
      notify(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, [selectedClassId, selectedExamId, monitorExamId]);

  useEffect(() => {
    loadCoreData();
  }, []);

  // Load questions when selectedExamId changes
  const loadQuestions = useCallback(async (examId) => {
    if (!examId) {
      setExamQuestions([]);
      return;
    }
    try {
      const data = await apiFetch(`/api/admin/exams/${examId}/questions`);
      setExamQuestions(data.questions || []);
      setExamLocked(Boolean(data.locked));
    } catch (err) {
      notify(err.message);
    }
  }, []);

  useEffect(() => {
    if (tab === 'exams' && selectedExamId) {
      loadQuestions(selectedExamId);
    }
  }, [tab, selectedExamId, loadQuestions]);

  // Realtime Firestore onSnapshot for Admin Live Monitoring
  useEffect(() => {
    if (tab !== 'monitor' || !monitorExamId) return;
    const q = query(collection(db, 'attempts'), where('examId', '==', monitorExamId));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        setLiveMonitorRows(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'attempts')
    );
    return () => unsub();
  }, [tab, monitorExamId]);

  // Load Grades with AJAX filter
  const loadGrades = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        classId: gradeClassFilter,
        examId: gradeExamFilter,
      }).toString();
      const data = await apiFetch(`/api/admin/attempts?${qs}`);
      setGradeRows(data.attempts || []);
    } catch (err) {
      notify(err.message);
    }
  }, [gradeClassFilter, gradeExamFilter]);

  useEffect(() => {
    if (tab === 'grades') loadGrades();
  }, [tab, loadGrades]);

  // Class CRUD
  const handleCreateClass = async (e) => {
    e.preventDefault();
    if (!newClassName.trim()) return;
    try {
      const res = await apiFetch('/api/admin/classes', {
        method: 'POST',
        body: {
          name: newClassName.trim(),
          code: newClassCode.trim().toUpperCase(),
          description: newClassDesc.trim(),
        },
      });
      setNewClassName('');
      setNewClassCode('');
      setNewClassDesc('');
      setSelectedClassId(res.classRoom.id);
      notify(`Kelas "${res.classRoom.name}" berhasil dibuat (Kode: ${res.classRoom.code}).`);
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const handleDeleteClass = async (cls) => {
    if (!window.confirm(`Hapus kelas "${cls.name}"?`)) return;
    try {
      await apiFetch(`/api/admin/classes/${cls.id}`, { method: 'DELETE' });
      notify('Kelas dihapus.');
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  // Student CRUD
  const handleAddStudent = async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/students', {
        method: 'POST',
        body: {
          name: newStuName.trim(),
          email: newStuEmail.trim(),
          nis: newStuNis.trim(),
          classIds: selectedClassId ? [selectedClassId] : [],
        },
      });
      setNewStuName('');
      setNewStuEmail('');
      setNewStuNis('');
      notify('Siswa berhasil ditambahkan.');
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const handleImportCsv = async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/admin/students/import-csv', {
        method: 'POST',
        body: { csv: csvText, classId: selectedClassId },
      });
      setShowCsvModal(false);
      setCsvText('');
      notify(`Berhasil mengimpor ${res.imported} siswa (${res.skipped} dilewati).`);
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const toggleClassMembership = async (email, isMember) => {
    if (!selectedClassId) return;
    try {
      await apiFetch(`/api/admin/classes/${selectedClassId}/members`, {
        method: 'POST',
        body: { emails: [email], action: isMember ? 'remove' : 'add' },
      });
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  // Exam Save
  const handleSaveExam = async (payload) => {
    try {
      if (editingExam?.id) {
        await apiFetch(`/api/admin/exams/${editingExam.id}`, { method: 'PUT', body: payload });
        notify('Pengaturan ujian diperbarui.');
      } else {
        const res = await apiFetch('/api/admin/exams', { method: 'POST', body: payload });
        setSelectedExamId(res.exam.id);
        notify(`Ujian "${res.exam.title}" dibuat (Token: ${res.exam.token}).`);
      }
      setShowExamForm(false);
      setEditingExam(null);
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const handleToggleExamStatus = async (exam, nextStatus) => {
    try {
      await apiFetch(`/api/admin/exams/${exam.id}`, { method: 'PUT', body: { status: nextStatus } });
      notify(`Status ujian diubah menjadi ${nextStatus}.`);
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const handleRegenerateToken = async (examId) => {
    try {
      const res = await apiFetch(`/api/admin/exams/${examId}/regenerate-token`, { method: 'POST' });
      notify(`Token baru: ${res.token}`);
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const handleDeleteExam = async (exam) => {
    if (!window.confirm(`Hapus ujian "${exam.title}" beserta seluruh soalnya?`)) return;
    try {
      await apiFetch(`/api/admin/exams/${exam.id}?force=1`, { method: 'DELETE' });
      if (selectedExamId === exam.id) setSelectedExamId('');
      notify('Ujian dihapus.');
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const handleDeleteQuestion = async (qId) => {
    if (!window.confirm('Hapus soal ini?')) return;
    try {
      await apiFetch(`/api/admin/exams/${selectedExamId}/questions/${qId}`, { method: 'DELETE' });
      loadQuestions(selectedExamId);
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  // Attempt Detail & Essay Grading
  const openAttemptDetail = async (attemptId) => {
    try {
      const data = await apiFetch(`/api/admin/attempts/${attemptId}`);
      setDetailAttempt(data);
      const initInputs = {};
      (data.questions || [])
        .filter((q) => q.type === 'esai')
        .forEach((q) => {
          const g = data.attempt.essayGrades?.[q.id];
          initInputs[q.id] = {
            score: g?.score ?? '',
            feedback: g?.feedback ?? '',
          };
        });
      setEssayInputs(initInputs);
    } catch (err) {
      notify(err.message);
    }
  };

  const handleSaveEssayGrade = async (questionId) => {
    if (!detailAttempt) return;
    const inp = essayInputs[questionId];
    try {
      const res = await apiFetch(`/api/admin/attempts/${detailAttempt.attempt.id}/grade-essay`, {
        method: 'POST',
        body: { questionId, score: Number(inp?.score ?? 0), feedback: inp?.feedback || '' },
      });
      setDetailAttempt({ ...detailAttempt, attempt: res.attempt });
      notify('Nilai esai disimpan & nilai akhir diperbarui.');
      loadGrades();
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const handleBatchGradeEssays = async () => {
    if (!window.confirm('Nilai seluruh jawaban esai yang belum dinilai sesuai filter saat ini?')) return;
    setGradingBatch(true);
    try {
      const key = sessionStorage.getItem('myexam_gemini_key') || '';
      const headers = key ? { 'x-gemini-api-key': key } : {};
      const res = await apiFetch('/api/admin/attempts/grade-essays-batch', {
        method: 'POST',
        headers,
        body: { classId: gradeClassFilter, examId: gradeExamFilter },
      });
      notify(`Selesai: ${res.gradedCount} esai dinilai, ${res.skippedCount} dilewati.`);
      loadGrades();
      loadCoreData();
    } catch (err) {
      notify(err.message);
    } finally {
      setGradingBatch(false);
    }
  };

  const handleResetAttempt = async (attemptId, studentName) => {
    if (!window.confirm(`Reset sesi ujian milik ${studentName} agar dapat mengulang ujian?`)) return;
    try {
      await apiFetch(`/api/admin/attempts/${attemptId}`, { method: 'DELETE' });
      notify(`Sesi ${studentName} berhasil direset.`);
      loadGrades();
      loadCoreData();
    } catch (err) {
      notify(err.message);
    }
  };

  const selectedExamObj = useMemo(
    () => exams.find((e) => e.id === selectedExamId) || null,
    [exams, selectedExamId]
  );

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        String(s.displayName || '').toLowerCase().includes(q) ||
        String(s.email || '').toLowerCase().includes(q) ||
        String(s.nis || '').toLowerCase().includes(q)
    );
  }, [students, studentSearch]);

  const navItems = [
    { id: 'overview', label: 'Ringkasan', icon: LayoutDashboard },
    { id: 'classes', label: 'Kelas & Siswa', icon: Users },
    { id: 'exams', label: 'Ujian & Soal', icon: BookOpen },
    { id: 'monitor', label: 'Monitoring Live', icon: Activity },
    { id: 'grades', label: 'Nilai & Esai', icon: Award },
  ];

  return (
    <div className="min-h-screen bg-[#FAF8F3] flex flex-col">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 bg-[#9F2D3A] text-white shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-300 text-[#7F1F2B] flex items-center justify-center shadow-xs -rotate-3">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div>
              <span className="font-display font-bold text-base block leading-tight">MyExam Admin</span>
              <span className="text-[11px] text-rose-100/90">{userProfile.displayName}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onSwitchToStudentPreview}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-300 text-[#7F1F2B] text-xs font-bold hover:bg-amber-200 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Pratinjau Mode Siswa</span>
              <span className="sm:hidden">Mode Siswa</span>
            </button>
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

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white px-4 py-3 rounded-xl shadow-xl text-sm font-medium flex items-center gap-2 max-w-md">
          <Check className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Workspace Container */}
      <div className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 grid lg:grid-cols-12 gap-6 items-start">
        {/* Sidebar Navigation */}
        <aside className="lg:col-span-3 bg-white rounded-2xl border border-stone-200/90 p-3 shadow-xs lg:sticky lg:top-22">
          <nav className="flex lg:flex-col gap-1 overflow-x-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'bg-[#9F2D3A] text-white shadow-xs'
                      : 'text-slate-600 hover:bg-stone-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Panel */}
        <main className="lg:col-span-9 space-y-5 min-w-0">
          {loading && !overview ? (
            <div className="bg-white rounded-2xl border border-stone-200 p-12 text-center text-slate-500 text-sm">
              <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-[#9F2D3A]" />
              Memuat panel administrasi...
            </div>
          ) : (
            <>
              {/* ==================== TAB 1: OVERVIEW ==================== */}
              {tab === 'overview' && (
                <div className="space-y-5">
                  <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-xs flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <span className="text-xs font-bold uppercase tracking-wider text-[#9F2D3A]">
                        Dasbor Administrasi
                      </span>
                      <h1 className="text-2xl font-bold text-slate-900 mt-0.5">
                        Selamat datang, {userProfile.displayName}
                      </h1>
                      <p className="text-sm text-slate-600 mt-1">
                        Kelola kelas, susun soal dari PDF, pantau ujian real-time, dan unduh rekap nilai dalam satu tempat.
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        setEditingExam(null);
                        setShowExamForm(true);
                        setTab('exams');
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      Buat Ujian Baru
                    </button>
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    {[
                      { label: 'Total Kelas', val: overview?.stats?.totalClasses ?? 0, sub: 'Aktif dikelola' },
                      { label: 'Total Siswa', val: overview?.stats?.totalStudents ?? 0, sub: `${overview?.stats?.signedInStudents ?? 0} sudah login` },
                      { label: 'Ujian Dipublikasi', val: overview?.stats?.publishedExams ?? 0, sub: `dari ${overview?.stats?.totalExams ?? 0} total ujian` },
                      { label: 'Esai Menunggu', val: overview?.stats?.ungradedEssays ?? 0, sub: `Rata-rata nilai ${overview?.stats?.avgScore ?? 0}` },
                    ].map((s) => (
                      <div key={s.label} className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs">
                        <span className="text-xs font-semibold text-slate-500">{s.label}</span>
                        <div className="font-display font-bold text-3xl text-slate-900 mt-1">{s.val}</div>
                        <span className="text-[11px] text-slate-500 mt-1 block">{s.sub}</span>
                      </div>
                    ))}
                  </div>

                  <div className="grid sm:grid-cols-3 gap-4">
                    <button
                      onClick={() => setTab('classes')}
                      className="text-left bg-white rounded-2xl border border-stone-200 p-5 hover:border-[#9F2D3A]/50 transition cursor-pointer"
                    >
                      <Users className="w-6 h-6 text-[#9F2D3A] mb-2" />
                      <h3 className="font-bold text-slate-900">1. Siapkan Kelas & Siswa</h3>
                      <p className="text-xs text-slate-600 mt-1">
                        Buat kelas, bagikan kode gabung, atau impor daftar email siswa sekaligus lewat CSV.
                      </p>
                    </button>
                    <button
                      onClick={() => setTab('exams')}
                      className="text-left bg-white rounded-2xl border border-stone-200 p-5 hover:border-[#9F2D3A]/50 transition cursor-pointer"
                    >
                      <FileUp className="w-6 h-6 text-[#9F2D3A] mb-2" />
                      <h3 className="font-bold text-slate-900">2. Buat Ujian & Impor PDF</h3>
                      <p className="text-xs text-slate-600 mt-1">
                        Unggah PDF materi/soal untuk langsung menghasilkan draf PG Kompleks, Benar/Salah, dan Esai.
                      </p>
                    </button>
                    <button
                      onClick={() => setTab('monitor')}
                      className="text-left bg-white rounded-2xl border border-stone-200 p-5 hover:border-[#9F2D3A]/50 transition cursor-pointer"
                    >
                      <Activity className="w-6 h-6 text-[#9F2D3A] mb-2" />
                      <h3 className="font-bold text-slate-900">3. Pantau Live & Koreksi</h3>
                      <p className="text-xs text-slate-600 mt-1">
                        Pantau progres 30+ siswa serentak secara real-time, koreksi esai, dan unduh PDF/CSV.
                      </p>
                    </button>
                  </div>
                </div>
              )}

              {/* ==================== TAB 2: CLASSES & STUDENTS ==================== */}
              {tab === 'classes' && (
                <div className="space-y-5">
                  {/* Create Class */}
                  <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs">
                    <h2 className="font-display font-bold text-lg text-slate-900 mb-3">Buat Kelas Baru</h2>
                    <form onSubmit={handleCreateClass} className="grid sm:grid-cols-12 gap-3 items-end">
                      <div className="sm:col-span-4">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">Nama Kelas</label>
                        <input
                          type="text"
                          required
                          value={newClassName}
                          onChange={(e) => setNewClassName(e.target.value)}
                          placeholder="Contoh: Kelas 7"
                          className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">Kode Kelas</label>
                        <input
                          type="text"
                          value={newClassCode}
                          onChange={(e) => setNewClassCode(e.target.value.toUpperCase())}
                          placeholder="KLS7 (opsional)"
                          className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm font-mono uppercase"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">Keterangan</label>
                        <input
                          type="text"
                          value={newClassDesc}
                          onChange={(e) => setNewClassDesc(e.target.value)}
                          placeholder="Opsional"
                          className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <button
                          type="submit"
                          className="w-full py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer"
                        >
                          Buat
                        </button>
                      </div>
                    </form>

                    {classes.length > 0 && (
                      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-4 pt-4 border-t border-stone-100">
                        {classes.map((c) => (
                          <div
                            key={c.id}
                            onClick={() => setSelectedClassId(c.id)}
                            className={`rounded-xl p-3.5 border cursor-pointer transition ${
                              selectedClassId === c.id
                                ? 'bg-rose-50/70 border-[#9F2D3A]'
                                : 'bg-stone-50 border-stone-200 hover:border-stone-300'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <h3 className="font-bold text-sm text-slate-900">{c.name}</h3>
                                <p className="text-[11px] text-slate-500">{c.studentCount} siswa</p>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteClass(c);
                                }}
                                className="p-1 text-rose-500 hover:bg-rose-100 rounded cursor-pointer"
                                title="Hapus kelas"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className="mt-2 flex items-center justify-between bg-white rounded-lg px-2.5 py-1 border border-stone-200">
                              <span className="text-[11px] font-mono font-bold text-[#9F2D3A]">
                                Kode: {c.code}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigator.clipboard?.writeText(c.code);
                                  notify(`Kode kelas ${c.code} disalin!`);
                                }}
                                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                                title="Salin kode"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Add / Import Students */}
                  <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-display font-bold text-lg text-slate-900">Daftarkan Siswa</h2>
                        <p className="text-xs text-slate-500">
                          Siswa yang didaftarkan dengan email Google otomatis masuk ke kelas saat login pertama kali.
                        </p>
                      </div>
                      <button
                        onClick={() => setShowCsvModal(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-stone-300 text-xs font-semibold text-slate-700 hover:bg-stone-50 cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Impor CSV Massal
                      </button>
                    </div>

                    <form onSubmit={handleAddStudent} className="grid sm:grid-cols-12 gap-2.5 items-end">
                      <div className="sm:col-span-4">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">Nama Siswa</label>
                        <input
                          type="text"
                          required
                          value={newStuName}
                          onChange={(e) => setNewStuName(e.target.value)}
                          placeholder="Ahmad Fahrezy"
                          className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">Email Google Siswa</label>
                        <input
                          type="email"
                          required
                          value={newStuEmail}
                          onChange={(e) => setNewStuEmail(e.target.value)}
                          placeholder="ahmad@gmail.com"
                          className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">NIS</label>
                        <input
                          type="text"
                          value={newStuNis}
                          onChange={(e) => setNewStuNis(e.target.value)}
                          placeholder="202601"
                          className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <button
                          type="submit"
                          className="w-full py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer"
                        >
                          Tambah
                        </button>
                      </div>
                    </form>

                    {/* Student Roster Table */}
                    <div className="pt-3 border-t border-stone-100 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <input
                          type="search"
                          value={studentSearch}
                          onChange={(e) => setStudentSearch(e.target.value)}
                          placeholder="Cari nama, email, atau NIS siswa..."
                          className="w-full sm:w-72 rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
                        />
                        <span className="text-xs text-slate-500">
                          Total {filteredStudents.length} pengguna · Klik tombol untuk tambah/keluarkan dari kelas terpilih
                        </span>
                      </div>

                      <div className="overflow-x-auto border border-stone-200 rounded-xl">
                        <table className="w-full text-sm text-left">
                          <thead className="bg-stone-50 text-xs uppercase text-slate-500 border-b border-stone-200">
                            <tr>
                              <th className="px-4 py-2.5">Nama</th>
                              <th className="px-4 py-2.5">Email</th>
                              <th className="px-4 py-2.5">NIS</th>
                              <th className="px-4 py-2.5">Status</th>
                              <th className="px-4 py-2.5 text-right">Keanggotaan Kelas Terpilih</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-stone-100">
                            {filteredStudents.length === 0 ? (
                              <tr>
                                <td colSpan={5} className="px-4 py-8 text-center text-slate-500 text-xs">
                                  Belum ada siswa terdaftar. Tambahkan manual, impor CSV, atau bagikan Kode Kelas.
                                </td>
                              </tr>
                            ) : (
                              filteredStudents.map((s) => {
                                const inClass = selectedClassId && (s.classIds || []).includes(selectedClassId);
                                return (
                                  <tr key={s.email} className="hover:bg-stone-50/70">
                                    <td className="px-4 py-2.5 font-semibold text-slate-900">
                                      {s.displayName}
                                      {s.role === 'admin' && (
                                        <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">
                                          ADMIN
                                        </span>
                                      )}
                                    </td>
                                    <td className="px-4 py-2.5 text-slate-600 text-xs">{s.email}</td>
                                    <td className="px-4 py-2.5 text-slate-600 text-xs">{s.nis || '-'}</td>
                                    <td className="px-4 py-2.5">
                                      <span
                                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                                          s.signedIn
                                            ? 'bg-emerald-50 text-emerald-700'
                                            : 'bg-stone-100 text-stone-600'
                                        }`}
                                      >
                                        {s.signedIn ? 'Aktif' : 'Pra-daftar'}
                                      </span>
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                      {selectedClassId && s.role !== 'admin' ? (
                                        <button
                                          onClick={() => toggleClassMembership(s.email, inClass)}
                                          className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                                            inClass
                                              ? 'bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200'
                                              : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200'
                                          }`}
                                        >
                                          {inClass ? 'Keluarkan' : '+ Masukkan'}
                                        </button>
                                      ) : (
                                        <span className="text-xs text-slate-400">—</span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ==================== TAB 3: EXAMS & QUESTIONS + PDF IMPORT ==================== */}
              {tab === 'exams' && (
                <div className="space-y-5">
                  <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="font-display font-bold text-lg text-slate-900">Daftar Ujian</h2>
                        <p className="text-xs text-slate-500">
                          Buat ujian, atur token & keamanan, lalu kelola soal atau impor langsung dari PDF.
                        </p>
                      </div>
                      <button
                        onClick={() => {
                          setEditingExam(null);
                          setShowExamForm(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        Tambah Ujian
                      </button>
                    </div>

                    {exams.length === 0 ? (
                      <div className="rounded-xl bg-stone-50 border border-stone-200 p-8 text-center text-sm text-slate-500">
                        Belum ada ujian. Klik <strong>Tambah Ujian</strong> untuk memulai.
                      </div>
                    ) : (
                      <div className="grid md:grid-cols-2 gap-3">
                        {exams.map((ex) => {
                          const selected = ex.id === selectedExamId;
                          return (
                            <div
                              key={ex.id}
                              onClick={() => setSelectedExamId(ex.id)}
                              className={`rounded-2xl p-4 border transition cursor-pointer space-y-3 ${
                                selected
                                  ? 'bg-rose-50/50 border-[#9F2D3A] shadow-xs'
                                  : 'bg-white border-stone-200 hover:border-stone-300'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <h3 className="font-bold text-slate-900">{ex.title}</h3>
                                  <p className="text-xs text-slate-500 mt-0.5">
                                    {ex.durationMinutes} menit · {ex.questionCount || 0} soal ({ex.totalPoints || 0} poin)
                                  </p>
                                </div>
                                <span
                                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase ${
                                    ex.status === 'published'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : ex.status === 'closed'
                                      ? 'bg-stone-200 text-stone-700'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {ex.status}
                                </span>
                              </div>

                              {/* Token Bar */}
                              <div className="flex items-center justify-between bg-amber-50/90 border border-amber-200 rounded-xl px-3 py-2">
                                <div className="flex items-center gap-2 text-xs">
                                  <KeyRound className="w-3.5 h-3.5 text-amber-700" />
                                  <span className="text-amber-900">Token:</span>
                                  <span className="font-mono font-bold text-sm tracking-widest text-slate-900">
                                    {ex.token || '------'}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      navigator.clipboard?.writeText(ex.token || '');
                                      notify(`Token ${ex.token} disalin!`);
                                    }}
                                    className="p-1 text-amber-800 hover:bg-amber-200/60 rounded cursor-pointer"
                                    title="Salin token"
                                  >
                                    <Copy className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleRegenerateToken(ex.id);
                                    }}
                                    className="p-1 text-amber-800 hover:bg-amber-200/60 rounded cursor-pointer"
                                    title="Buat token baru"
                                  >
                                    <RefreshCw className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <div className="flex gap-1.5">
                                  {ex.status !== 'published' ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleToggleExamStatus(ex, 'published');
                                      }}
                                      className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer"
                                    >
                                      Publikasikan
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleToggleExamStatus(ex, 'closed');
                                      }}
                                      className="px-2.5 py-1 rounded-lg bg-stone-200 text-stone-800 text-xs font-semibold hover:bg-stone-300 cursor-pointer"
                                    >
                                      Tutup Ujian
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setEditingExam(ex);
                                      setShowExamForm(true);
                                    }}
                                    className="px-2.5 py-1 rounded-lg border border-stone-300 text-xs font-semibold text-slate-700 hover:bg-stone-50 cursor-pointer"
                                  >
                                    Pengaturan
                                  </button>
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteExam(ex);
                                  }}
                                  className="p-1.5 text-rose-600 hover:bg-rose-100 rounded-lg cursor-pointer"
                                  title="Hapus ujian"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Selected Exam Question Bank */}
                  {selectedExamObj && (
                    <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="font-display font-bold text-lg text-slate-900">
                            Bank Soal: {selectedExamObj.title}
                          </h3>
                          <p className="text-xs text-slate-500">
                            {examQuestions.length} soal · Mendukung Pilihan Ganda Kompleks, Benar/Salah, dan Esai.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => setShowPdfModal(true)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                          >
                            <Sparkles className="w-4 h-4" />
                            Impor PDF → Generate Soal
                          </button>
                          <button
                            onClick={() => {
                              setEditingQuestion(null);
                              setEditingQuestionNumber(null);
                              setShowQuestionModal(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-xs font-bold cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                            Tambah Soal Manual
                          </button>
                        </div>
                      </div>

                      {examLocked && (
                        <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 leading-relaxed">
                          Ujian ini sudah memiliki jawaban siswa. Anda tetap dapat mengklik <strong>Edit Soal</strong> untuk memperbaiki teks, opsi, kunci jawaban, rubrik, atau bobot poin (nilai siswa yang sudah submit akan dihitung ulang otomatis). Penghapusan soal dinonaktifkan demi integritas data.
                        </div>
                      )}

                      {examQuestions.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="relative flex-1 min-w-[200px]">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={questionSearch}
                              onChange={(e) => setQuestionSearch(e.target.value)}
                              placeholder="Cari teks soal atau nomor (mis. 12, Teks 3)..."
                              className="w-full rounded-xl border border-stone-300 bg-white pl-8 pr-3 py-1.5 text-xs outline-none focus:border-[#9F2D3A]"
                            />
                          </div>
                          <select
                            value={questionTypeFilter}
                            onChange={(e) => setQuestionTypeFilter(e.target.value)}
                            className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                          >
                            <option value="all">Semua Jenis ({examQuestions.length})</option>
                            <option value="pg_kompleks">
                              PG Kompleks ({examQuestions.filter((q) => q.type === 'pg_kompleks').length})
                            </option>
                            <option value="benar_salah">
                              Benar / Salah ({examQuestions.filter((q) => q.type === 'benar_salah').length})
                            </option>
                            <option value="esai">
                              Esai ({examQuestions.filter((q) => q.type === 'esai').length})
                            </option>
                          </select>
                        </div>
                      )}

                      {examQuestions.length === 0 ? (
                        <div className="rounded-xl bg-stone-50 border border-dashed border-stone-300 p-8 text-center space-y-2">
                          <FileUp className="w-8 h-8 mx-auto text-stone-400" />
                          <p className="text-sm font-semibold text-slate-700">Belum ada soal pada ujian ini</p>
                          <p className="text-xs text-slate-500">
                            Klik <strong>Impor PDF → Generate Soal</strong> atau tambah soal secara manual.
                          </p>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {examQuestions
                            .map((q, idx) => ({ q, number: idx + 1 }))
                            .filter(({ q, number }) => {
                              if (questionTypeFilter !== 'all' && q.type !== questionTypeFilter) return false;
                              const kw = questionSearch.trim().toLowerCase();
                              if (!kw) return true;
                              const plain = `${number} ${q.promptHtml || ''} ${(q.options || [])
                                .map((o) => o.text)
                                .join(' ')} ${(q.statements || []).map((s) => s.text).join(' ')} ${
                                q.rubric || ''
                              }`.toLowerCase();
                              return plain.includes(kw);
                            })
                            .map(({ q, number }) => (
                              <div key={q.id} className="rounded-xl border border-stone-200 p-4 space-y-2 bg-stone-50/40">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="w-7 h-7 rounded-lg bg-[#9F2D3A] text-white text-xs font-bold flex items-center justify-center">
                                      {number}
                                    </span>
                                    <span className="text-xs font-bold uppercase tracking-wider text-slate-600 bg-white border border-stone-200 px-2 py-0.5 rounded-md">
                                      {q.type === 'pg_kompleks'
                                        ? 'PG Kompleks'
                                        : q.type === 'benar_salah'
                                        ? 'Benar / Salah'
                                        : 'Esai'}
                                    </span>
                                    <span className="text-xs font-semibold text-emerald-700">{q.points} poin</span>
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <button
                                      onClick={() => {
                                        setEditingQuestion(q);
                                        setEditingQuestionNumber(number);
                                        setShowQuestionModal(true);
                                      }}
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-100 hover:bg-stone-200 text-slate-800 border border-stone-300 text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                                      title="Edit soal ini"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                      Edit Soal
                                    </button>
                                    {!examLocked && (
                                      <button
                                        onClick={() => handleDeleteQuestion(q.id)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                                        title="Hapus soal"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        Hapus
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <div
                                  className="myexam-content text-sm text-slate-800"
                                  dangerouslySetInnerHTML={{ __html: q.promptHtml }}
                                />

                                {q.imageId && (
                                  <img
                                    src={`/api/images/${q.imageId}`}
                                    alt={`Lampiran soal ${number}`}
                                    className="max-h-48 rounded-lg border border-stone-200 bg-white"
                                  />
                                )}

                                {q.type === 'pg_kompleks' && (
                                  <div className="grid sm:grid-cols-2 gap-1.5 pt-1">
                                    {(q.options || []).map((opt) => {
                                      const isCorrect = (q.correctOptionIds || []).includes(opt.id);
                                      return (
                                        <div
                                          key={opt.id}
                                          className={`text-xs px-3 py-1.5 rounded-lg border ${
                                            isCorrect
                                              ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-semibold'
                                              : 'bg-white border-stone-200 text-slate-600'
                                          }`}
                                        >
                                          <strong>{opt.id}.</strong> {opt.text} {isCorrect ? '✓' : ''}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}

                                {q.type === 'benar_salah' && (
                                  <div className="space-y-1 pt-1">
                                    {(q.statements || []).map((st, sIdx) => (
                                      <div
                                        key={st.id}
                                        className="text-xs flex items-center justify-between gap-2 bg-white border border-stone-200 rounded-lg px-3 py-1.5"
                                      >
                                        <span>
                                          {sIdx + 1}. {st.text}
                                        </span>
                                        <span
                                          className={`font-bold px-2 py-0.5 rounded shrink-0 ${
                                            q.correctMap?.[st.id]
                                              ? 'bg-emerald-100 text-emerald-800'
                                              : 'bg-rose-100 text-rose-800'
                                          }`}
                                        >
                                          {q.correctMap?.[st.id] ? 'Benar' : 'Salah'}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {q.type === 'esai' && (q.rubric || q.sampleAnswer) && (
                                  <div className="space-y-1.5 pt-1">
                                    {q.rubric && (
                                      <p className="text-xs text-slate-600 bg-white border border-stone-200 rounded-lg px-3 py-2">
                                        <strong>Rubrik:</strong> {q.rubric}
                                      </p>
                                    )}
                                    {q.sampleAnswer && (
                                      <p className="text-xs text-slate-600 bg-white border border-stone-200 rounded-lg px-3 py-2">
                                        <strong>Contoh Jawaban:</strong> {q.sampleAnswer}
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>
                            ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* ==================== TAB 4: LIVE MONITORING ==================== */}
              {tab === 'monitor' && (
                <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                        <h2 className="font-display font-bold text-lg text-slate-900">Monitoring Ujian Real-Time</h2>
                      </div>
                      <p className="text-xs text-slate-500">
                        Progres pengerjaan, status simpan jawaban, dan deteksi pindah tab diperbarui otomatis tanpa refresh.
                      </p>
                    </div>
                    <select
                      value={monitorExamId}
                      onChange={(e) => setMonitorExamId(e.target.value)}
                      className="rounded-xl border border-stone-300 px-3.5 py-2 text-sm font-semibold bg-white"
                    >
                      <option value="">Pilih Ujian...</option>
                      {exams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="overflow-x-auto border border-stone-200 rounded-xl">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-stone-50 text-xs uppercase text-slate-500 border-b border-stone-200">
                        <tr>
                          <th className="px-4 py-2.5">Siswa</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5">Progres Soal</th>
                          <th className="px-4 py-2.5">Pindah Tab</th>
                          <th className="px-4 py-2.5">Terakhir Simpan</th>
                          <th className="px-4 py-2.5 text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {liveMonitorRows.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                              Belum ada peserta yang memulai ujian ini.
                            </td>
                          </tr>
                        ) : (
                          liveMonitorRows.map((row) => {
                            const pct =
                              row.totalQuestions > 0
                                ? Math.round(((row.answeredCount || 0) / row.totalQuestions) * 100)
                                : 0;
                            return (
                              <tr key={row.id} className="hover:bg-stone-50/70">
                                <td className="px-4 py-3">
                                  <div className="font-semibold text-slate-900">{row.studentName}</div>
                                  <div className="text-[11px] text-slate-500">{row.studentEmail}</div>
                                </td>
                                <td className="px-4 py-3">
                                  <span
                                    className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                                      row.status === 'submitted'
                                        ? 'bg-emerald-50 text-emerald-700'
                                        : 'bg-amber-50 text-amber-800'
                                    }`}
                                  >
                                    {row.status === 'submitted' ? 'Selesai' : 'Mengerjakan'}
                                  </span>
                                </td>
                                <td className="px-4 py-3 min-w-[150px]">
                                  <div className="flex items-center justify-between text-xs mb-1">
                                    <span>
                                      {row.answeredCount || 0}/{row.totalQuestions || 0}
                                    </span>
                                    <span className="font-bold">{pct}%</span>
                                  </div>
                                  <div className="h-2 rounded-full bg-stone-200 overflow-hidden">
                                    <div className="h-full bg-[#9F2D3A] transition-all" style={{ width: `${pct}%` }} />
                                  </div>
                                </td>
                                <td className="px-4 py-3">
                                  <span
                                    className={`text-xs font-bold ${
                                      (row.tabSwitchCount || 0) >= 3 ? 'text-rose-600' : 'text-slate-600'
                                    }`}
                                  >
                                    {row.tabSwitchCount || 0}x
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-xs text-slate-500">
                                  {row.lastSavedAt
                                    ? new Date(row.lastSavedAt).toLocaleTimeString('id-ID')
                                    : '-'}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <button
                                    onClick={() => handleResetAttempt(row.id, row.studentName)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 text-rose-700 text-xs font-semibold hover:bg-rose-50 cursor-pointer"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    Reset
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* ==================== TAB 5: GRADES & ESSAY GRADING ==================== */}
              {tab === 'grades' && (
                <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display font-bold text-lg text-slate-900">Rekap Nilai & Koreksi Esai</h2>
                      <p className="text-xs text-slate-500">
                        PG Kompleks & Benar/Salah dinilai otomatis. Koreksi esai secara manual atau massal di server.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={handleBatchGradeEssays}
                        disabled={gradingBatch}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        {gradingBatch ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                        Nilai Semua Esai Otomatis
                      </button>
                      <button
                        onClick={() =>
                          apiDownload(
                            `/api/admin/reports/pdf?classId=${gradeClassFilter}&examId=${gradeExamFilter}`,
                            'laporan-nilai-myexam.pdf'
                          ).catch((err) => notify(err.message))
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-xs font-bold cursor-pointer"
                      >
                        <FileText className="w-4 h-4" />
                        Laporan PDF
                      </button>
                      <button
                        onClick={() =>
                          apiDownload(
                            `/api/admin/reports/csv?classId=${gradeClassFilter}&examId=${gradeExamFilter}`,
                            'laporan-nilai-myexam.csv'
                          ).catch((err) => notify(err.message))
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-stone-300 text-slate-700 text-xs font-bold hover:bg-stone-50 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-4 h-4" />
                        Ekspor CSV
                      </button>
                    </div>
                  </div>

                  {/* Filters */}
                  <div className="grid sm:grid-cols-2 gap-3 pb-3 border-b border-stone-100">
                    <div>
                      <label className="text-xs font-semibold text-slate-600 block mb-1">Filter Kelas</label>
                      <select
                        value={gradeClassFilter}
                        onChange={(e) => setGradeClassFilter(e.target.value)}
                        className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white"
                      >
                        <option value="all">Semua Kelas</option>
                        {classes.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-600 block mb-1">Filter Ujian</label>
                      <select
                        value={gradeExamFilter}
                        onChange={(e) => setGradeExamFilter(e.target.value)}
                        className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white"
                      >
                        <option value="all">Semua Ujian</option>
                        {exams.map((ex) => (
                          <option key={ex.id} value={ex.id}>
                            {ex.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Grades Table */}
                  <div className="overflow-x-auto border border-stone-200 rounded-xl">
                    <table className="w-full min-w-[700px] text-sm text-left">
                      <thead className="bg-stone-50 text-xs uppercase text-slate-500 border-b border-stone-200">
                        <tr>
                          <th className="px-4 py-3 whitespace-nowrap">Siswa</th>
                          <th className="px-4 py-3 whitespace-nowrap">Ujian</th>
                          <th className="px-4 py-3 whitespace-nowrap">PG / B-S</th>
                          <th className="px-4 py-3 whitespace-nowrap">Esai</th>
                          <th className="px-4 py-3 whitespace-nowrap">Nilai Akhir</th>
                          <th className="px-4 py-3 whitespace-nowrap">Status</th>
                          <th className="px-4 py-3 text-right whitespace-nowrap">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {gradeRows.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                              Belum ada hasil ujian sesuai filter.
                            </td>
                          </tr>
                        ) : (
                          gradeRows.map((row) => (
                            <tr key={row.id} className="hover:bg-stone-50/70 align-middle">
                              <td className="px-4 py-3">
                                <div className="font-semibold text-slate-900">{row.studentName}</div>
                                <div className="text-[11px] text-slate-500">{row.studentNis || row.studentEmail}</div>
                              </td>
                              <td className="px-4 py-3 text-xs font-medium text-slate-700">{row.examTitle}</td>
                              <td className="px-4 py-3 text-xs whitespace-nowrap tabular-nums">
                                {row.autoScore ?? 0} / {row.autoMaxScore ?? 0}
                              </td>
                              <td className="px-4 py-3 text-xs whitespace-nowrap tabular-nums">
                                {row.essayScore ?? 0} / {row.essayMaxScore ?? 0}
                              </td>
                              <td className="px-4 py-3 font-display font-bold text-base text-[#9F2D3A] whitespace-nowrap tabular-nums">
                                {row.finalScore ?? 0}
                              </td>
                              <td className="px-4 py-3 whitespace-nowrap">
                                <div className="flex flex-col items-start gap-1.5">
                                  {row.status !== 'submitted' ? (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-stone-100 text-stone-700 border border-stone-200 text-[11px] font-semibold whitespace-nowrap">
                                      <span className="w-1.5 h-1.5 rounded-full bg-stone-500" />
                                      Mengerjakan
                                    </span>
                                  ) : row.essayGraded ? (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold whitespace-nowrap">
                                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                      Final
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-semibold whitespace-nowrap">
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                      Esai Belum Dinilai
                                    </span>
                                  )}
                                  <button
                                    onClick={() => openAttemptDetail(row.id)}
                                    className="inline-flex items-center justify-center px-3 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-slate-800 border border-stone-300 text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                                  >
                                    Periksa
                                  </button>
                                </div>
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <button
                                  onClick={() => handleResetAttempt(row.id, row.studentName)}
                                  className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                                >
                                  Ulang
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Exam Create/Edit Modal */}
      {showExamForm && (
        <ExamFormModal
          classes={classes}
          initialExam={editingExam}
          onSave={handleSaveExam}
          onClose={() => {
            setShowExamForm(false);
            setEditingExam(null);
          }}
        />
      )}

      {/* Question Editor Modal */}
      {showQuestionModal && selectedExamObj && (
        <QuestionEditorModal
          key={editingQuestion?.id || 'new'}
          examId={selectedExamObj.id}
          initialQuestion={editingQuestion}
          questionNumber={editingQuestionNumber}
          examHasAttempts={examLocked}
          onSaved={(res) => {
            const wasEdit = Boolean(editingQuestion?.id);
            setShowQuestionModal(false);
            setEditingQuestion(null);
            setEditingQuestionNumber(null);
            loadQuestions(selectedExamObj.id);
            loadCoreData();
            if (res?.recalculatedAttempts > 0) {
              loadGrades();
              notify(
                `Soal diperbarui & ${res.recalculatedAttempts} nilai siswa otomatis dihitung ulang.`
              );
            } else {
              notify(wasEdit ? 'Perubahan soal berhasil disimpan.' : 'Soal baru berhasil ditambahkan.');
            }
          }}
          onClose={() => {
            setShowQuestionModal(false);
            setEditingQuestion(null);
            setEditingQuestionNumber(null);
          }}
        />
      )}

      {/* PDF Import Modal */}
      {showPdfModal && selectedExamObj && (
        <PdfImportModal
          examId={selectedExamObj.id}
          examTitle={selectedExamObj.title}
          hasServerGeminiKey={Boolean(overview?.hasServerGeminiKey)}
          onSaved={() => {
            setShowPdfModal(false);
            loadQuestions(selectedExamObj.id);
            loadCoreData();
            notify('Draf soal dari PDF berhasil disimpan ke ujian!');
          }}
          onClose={() => setShowPdfModal(false)}
        />
      )}

      {/* CSV Import Modal */}
      {showCsvModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-stone-200 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg text-slate-900">Impor Siswa Massal (CSV)</h3>
              <button onClick={() => setShowCsvModal(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Tempel daftar siswa dengan format <code>Nama,Email,NIS</code> per baris (NIS opsional). Seluruh siswa akan
              otomatis ditambahkan ke kelas yang sedang dipilih.
            </p>
            <form onSubmit={handleImportCsv} className="space-y-3">
              <textarea
                rows={7}
                required
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'Nama,Email,NIS\nAbi Ansori,abi@gmail.com,202601\nDina Hafizha,dina@gmail.com,202602'}
                className="w-full rounded-xl border border-stone-300 p-3 text-xs font-mono"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCsvModal(false)}
                  className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-[#9F2D3A] text-white text-sm font-semibold cursor-pointer"
                >
                  Impor Sekarang
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Attempt Detail & Essay Grading Modal */}
      {detailAttempt && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-stone-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-stone-200 bg-[#FAF8F3] flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-lg text-slate-900">
                  Lembar Jawaban: {detailAttempt.attempt.studentName}
                </h3>
                <p className="text-xs text-slate-500">
                  {detailAttempt.exam?.title} · Nilai Akhir:{' '}
                  <strong className="text-[#9F2D3A]">{detailAttempt.attempt.finalScore}</strong> / 100
                </p>
              </div>
              <button
                onClick={() => setDetailAttempt(null)}
                className="p-1.5 rounded-xl hover:bg-stone-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 flex-1">
              {(detailAttempt.questions || []).map((q, idx) => {
                const ans = detailAttempt.attempt.answers?.[q.id];
                const bd = detailAttempt.attempt.questionBreakdown?.[q.id];
                return (
                  <div key={q.id} className="rounded-xl border border-stone-200 p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-900">
                        Soal #{idx + 1} · {q.type === 'pg_kompleks' ? 'PG Kompleks' : q.type === 'benar_salah' ? 'Benar/Salah' : 'Esai'}
                      </span>
                      <span className="font-bold text-emerald-700">
                        Skor: {bd?.earned ?? 0} / {q.points}
                      </span>
                    </div>
                    <div className="myexam-content text-sm text-slate-800" dangerouslySetInnerHTML={{ __html: q.promptHtml }} />

                    {q.type === 'pg_kompleks' && (
                      <div className="text-xs space-y-1 bg-stone-50 p-3 rounded-lg">
                        <div>
                          <strong>Jawaban Siswa:</strong>{' '}
                          {Array.isArray(ans) && ans.length ? ans.join(', ') : '(kosong)'}
                        </div>
                        <div className="text-emerald-700">
                          <strong>Kunci Benar:</strong> {(q.correctOptionIds || []).join(', ')}
                        </div>
                        {bd && bd.totalCorrect > 0 && (
                          <div className="text-slate-600">
                            <strong>Rincian Proporsional:</strong> benar {bd.correctSelected ?? 0}/{bd.totalCorrect}
                            {bd.wrongSelected > 0 ? ` · keliru ${bd.wrongSelected}` : ''} →{' '}
                            <strong>
                              {bd.earned} / {q.points} poin
                            </strong>
                          </div>
                        )}
                      </div>
                    )}

                    {q.type === 'benar_salah' && (
                      <div className="space-y-1 text-xs">
                        {(q.statements || []).map((st) => (
                          <div key={st.id} className="flex justify-between bg-stone-50 px-3 py-1.5 rounded-lg">
                            <span>{st.text}</span>
                            <span>
                              Siswa:{' '}
                              <strong>
                                {typeof ans?.[st.id] === 'boolean' ? (ans[st.id] ? 'Benar' : 'Salah') : '-'}
                              </strong>{' '}
                              · Kunci:{' '}
                              <strong className="text-emerald-700">
                                {q.correctMap?.[st.id] ? 'Benar' : 'Salah'}
                              </strong>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {q.type === 'esai' && (
                      <div className="space-y-2.5 bg-amber-50/50 border border-amber-200/80 p-3.5 rounded-xl">
                        <div className="text-xs">
                          <strong className="text-slate-700 block mb-1">Jawaban Siswa:</strong>
                          <p className="whitespace-pre-wrap text-slate-900 bg-white p-3 rounded-lg border border-stone-200">
                            {ans || '(Tidak dijawab)'}
                          </p>
                        </div>
                        {q.rubric && (
                          <p className="text-[11px] text-slate-600">
                            <strong>Rubrik:</strong> {q.rubric}
                          </p>
                        )}
                        <div className="flex flex-wrap items-end gap-2 pt-1">
                          <div>
                            <label className="text-[11px] font-bold text-slate-700 block">
                              Skor (0 - {q.points})
                            </label>
                            <input
                              type="number"
                              step="0.5"
                              min={0}
                              max={q.points}
                              value={essayInputs[q.id]?.score ?? ''}
                              onChange={(e) =>
                                setEssayInputs({
                                  ...essayInputs,
                                  [q.id]: { ...(essayInputs[q.id] || {}), score: e.target.value },
                                })
                              }
                              className="w-24 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold"
                            />
                          </div>
                          <div className="flex-1 min-w-[180px]">
                            <label className="text-[11px] font-bold text-slate-700 block">Catatan / Umpan Balik</label>
                            <input
                              type="text"
                              value={essayInputs[q.id]?.feedback ?? ''}
                              onChange={(e) =>
                                setEssayInputs({
                                  ...essayInputs,
                                  [q.id]: { ...(essayInputs[q.id] || {}), feedback: e.target.value },
                                })
                              }
                              placeholder="Opsional..."
                              className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                          </div>
                          <button
                            onClick={() => handleSaveEssayGrade(q.id)}
                            className="px-3.5 py-1.5 rounded-lg bg-[#9F2D3A] text-white text-xs font-bold hover:bg-[#7F1F2B] cursor-pointer"
                          >
                            Simpan Nilai
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ExamFormModal({ classes, initialExam, onSave, onClose }) {
  const [title, setTitle] = useState(initialExam?.title || '');
  const [description, setDescription] = useState(initialExam?.description || '');
  const [classIds, setClassIds] = useState(initialExam?.classIds || (classes[0] ? [classes[0].id] : []));
  const [durationMinutes, setDurationMinutes] = useState(initialExam?.durationMinutes ?? 60);
  const [startTime, setStartTime] = useState(
    toDatetimeLocal(initialExam?.startTime || new Date().toISOString())
  );
  const [endTime, setEndTime] = useState(
    toDatetimeLocal(initialExam?.endTime || new Date(Date.now() + 7 * 86400000).toISOString())
  );
  const [status, setStatus] = useState(initialExam?.status || 'published');
  const [requireToken, setRequireToken] = useState(initialExam?.requireToken ?? false);
  const [shuffleQuestions, setShuffleQuestions] = useState(initialExam?.shuffleQuestions ?? true);
  const [shuffleOptions, setShuffleOptions] = useState(initialExam?.shuffleOptions ?? true);
  const [partialScoring, setPartialScoring] = useState(initialExam?.partialScoring ?? true);
  const [showResultToStudent, setShowResultToStudent] = useState(initialExam?.showResultToStudent ?? true);
  const [maxTabSwitches, setMaxTabSwitches] = useState(initialExam?.maxTabSwitches ?? 3);

  const toggleClass = (id) => {
    setClassIds(classIds.includes(id) ? classIds.filter((c) => c !== id) : [...classIds, id]);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave({
      title,
      description,
      classIds,
      durationMinutes: Number(durationMinutes),
      startTime: new Date(startTime).toISOString(),
      endTime: new Date(endTime).toISOString(),
      status,
      requireToken,
      shuffleQuestions,
      shuffleOptions,
      partialScoring,
      showResultToStudent,
      maxTabSwitches: Number(maxTabSwitches),
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-stone-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-200 bg-[#FAF8F3] flex items-center justify-between">
          <h3 className="font-display font-bold text-lg text-slate-900">
            {initialExam ? 'Pengaturan Ujian' : 'Buat Ujian Baru'}
          </h3>
          <button onClick={onClose} className="p-1.5 rounded-xl hover:bg-stone-200 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4">
          <div>
            <label className="text-xs font-bold text-slate-700 block mb-1">Nama Ujian</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Contoh: UTS Pemrograman Dasar Semester 1"
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label className="text-xs font-bold text-slate-700 block mb-1">Instruksi Ujian (Opsional)</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Bacalah setiap pertanyaan dengan saksama..."
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label className="text-xs font-bold text-slate-700 block mb-1.5">Kelas Peserta</label>
            {classes.length === 0 ? (
              <p className="text-xs text-amber-700 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
                Belum ada kelas. Anda tetap dapat membuat ujian sekarang dan menugaskan kelas nanti.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {classes.map((c) => {
                  const checked = classIds.includes(c.id);
                  return (
                    <button
                      type="button"
                      key={c.id}
                      onClick={() => toggleClass(c.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                        checked
                          ? 'bg-[#9F2D3A] text-white border-[#7F1F2B]'
                          : 'bg-stone-50 text-slate-700 border-stone-300'
                      }`}
                    >
                      {checked ? '✓ ' : ''}
                      {c.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Durasi (menit)</label>
              <input
                type="number"
                min={1}
                max={1440}
                required
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white"
              >
                <option value="published">Published (Terbuka)</option>
                <option value="draft">Draft (Tersembunyi)</option>
                <option value="closed">Closed (Ditutup)</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Batas Pindah Tab</label>
              <input
                type="number"
                min={0}
                max={20}
                value={maxTabSwitches}
                onChange={(e) => setMaxTabSwitches(Number(e.target.value))}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Jadwal Mulai</label>
              <input
                type="datetime-local"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Jadwal Selesai</label>
              <input
                type="datetime-local"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-2.5 bg-stone-50 p-4 rounded-xl border border-stone-200 text-xs">
            {[
              { label: 'Wajib Token Masuk Ujian', val: requireToken, set: setRequireToken },
              { label: 'Acak Urutan Soal per Siswa', val: shuffleQuestions, set: setShuffleQuestions },
              { label: 'Acak Urutan Opsi PG Kompleks', val: shuffleOptions, set: setShuffleOptions },
              { label: 'Skor Proporsional PG & B/S (mis. benar 2/3 → 2/3 poin, benar 1/2 → 1/2 poin)', val: partialScoring, set: setPartialScoring },
              { label: 'Tampilkan Nilai ke Siswa Setelah Submit', val: showResultToStudent, set: setShowResultToStudent },
            ].map((opt) => (
              <label key={opt.label} className="flex items-center gap-2 cursor-pointer font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={opt.val}
                  onChange={(e) => opt.set(e.target.checked)}
                  className="w-4 h-4 accent-[#9F2D3A]"
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold text-slate-700 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer"
            >
              Simpan Ujian
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
