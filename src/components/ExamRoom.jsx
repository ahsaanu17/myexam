import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  Flag,
  Loader2,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { apiFetch } from '../api';

function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function isAnsweredClient(q, ans) {
  if (!q || ans === undefined || ans === null) return false;
  if (q.type === 'pg_kompleks') return Array.isArray(ans) && ans.length > 0;
  if (q.type === 'benar_salah') {
    if (typeof ans !== 'object') return false;
    const stmts = q.statements || [];
    if (stmts.length === 0) return Object.values(ans).some((v) => typeof v === 'boolean');
    return stmts.every((st) => typeof ans[st.id] === 'boolean');
  }
  if (q.type === 'esai') return typeof ans === 'string' && ans.trim().length > 0;
  return false;
}

export default function ExamRoom({ session, userUid, onFinished, onExit, previewMode = false, onRequestSignIn }) {
  const { exam, questions, attempt, serverNow } = session;
  const storageKey = previewMode ? null : `myexam_draft_${exam.id}_${userUid}`;

  // Compute server-client clock drift so device clock manipulation never breaks timer
  const clockOffsetRef = useRef((serverNow || Date.now()) - Date.now());
  const [deadlineMs, setDeadlineMs] = useState(() => new Date(attempt.deadlineAt).getTime());
  const [timeExtendedNotice, setTimeExtendedNotice] = useState('');

  // Layer 1 recovery: merge server answers with any newer local draft saved during network outage
  const initialRecovered = useMemo(() => {
    let localDraft = null;
    if (storageKey) {
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) localDraft = JSON.parse(raw);
      } catch {
        localDraft = null;
      }
    }

    const serverTs = Number(attempt.clientUpdatedAt || 0);
    const localTs = Number(localDraft?.clientUpdatedAt || 0);
    const useLocalOverlay = localDraft && localTs > serverTs;

    return {
      answers: useLocalOverlay
        ? { ...(attempt.answers || {}), ...(localDraft.answers || {}) }
        : { ...(attempt.answers || {}) },
      flaggedIds: useLocalOverlay
        ? Array.isArray(localDraft.flaggedIds)
          ? localDraft.flaggedIds
          : attempt.flaggedIds || []
        : attempt.flaggedIds || [],
      tabSwitchCount: Math.max(
        Number(attempt.tabSwitchCount || 0),
        Number(localDraft?.tabSwitchCount || 0)
      ),
      hadUnsyncedLocal: Boolean(useLocalOverlay),
      clientUpdatedAt: Math.max(serverTs, localTs),
    };
  }, [attempt, storageKey]);

  const [answers, setAnswers] = useState(initialRecovered.answers);
  const [flaggedIds, setFlaggedIds] = useState(initialRecovered.flaggedIds);
  const [tabSwitchCount, setTabSwitchCount] = useState(initialRecovered.tabSwitchCount);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [remainingMs, setRemainingMs] = useState(() =>
    Math.max(0, deadlineMs - (Date.now() + clockOffsetRef.current))
  );

  // Sync status: 'synced' | 'saving' | 'offline' | 'error' | 'preview'
  const [syncState, setSyncState] = useState(
    previewMode ? 'preview' : initialRecovered.hadUnsyncedLocal ? 'saving' : 'synced'
  );
  const [syncErrorMsg, setSyncErrorMsg] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(attempt.lastSavedAt || null);
  const [tabWarning, setTabWarning] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const answersRef = useRef(answers);
  const flaggedRef = useRef(flaggedIds);
  const tabCountRef = useRef(tabSwitchCount);
  const clientTsRef = useRef(initialRecovered.clientUpdatedAt || Date.now());
  const dirtyRef = useRef(initialRecovered.hadUnsyncedLocal);
  const syncTimerRef = useRef(null);
  const syncingRef = useRef(false);
  const submittedRef = useRef(false);
  const backoffUntilRef = useRef(0);
  const consecutiveErrsRef = useRef(0);

  // Layer 1: Instant localStorage persistence (authenticated sessions only)
  const persistLocal = useCallback(
    (nextAnswers, nextFlags, nextTabs, ts) => {
      if (!storageKey || previewMode) return;
      try {
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            answers: nextAnswers,
            flaggedIds: nextFlags,
            tabSwitchCount: nextTabs,
            clientUpdatedAt: ts,
          })
        );
      } catch {
        // Ignore storage quota errors gracefully
      }
    },
    [storageKey, previewMode]
  );

  // Layer 2: Debounced server auto-save with exponential backoff on errors
  const flushToServer = useCallback(async (forceManual = false) => {
    if (previewMode || submittedRef.current || syncingRef.current) return;
    if (!forceManual && Date.now() < backoffUntilRef.current) return;
    if (!navigator.onLine) {
      setSyncState('offline');
      return;
    }

    syncingRef.current = true;
    setSyncState('saving');
    const snapshotTs = clientTsRef.current;

    try {
      const res = await apiFetch(`/api/student/attempts/${exam.id}/answers`, {
        method: 'PUT',
        body: {
          answers: answersRef.current,
          flaggedIds: flaggedRef.current,
          tabSwitchCount: tabCountRef.current,
          clientUpdatedAt: snapshotTs,
        },
      });
      consecutiveErrsRef.current = 0;
      backoffUntilRef.current = 0;
      setSyncErrorMsg('');
      if (res.alreadySubmitted) {
        submittedRef.current = true;
        if (storageKey) {
          try {
            localStorage.removeItem(storageKey);
          } catch {}
        }
        onFinished(res.attempt);
        return;
      }
      if (res.serverNow) {
        clockOffsetRef.current = res.serverNow - Date.now();
      }
      if (res.deadlineAt) {
        const serverDeadlineMs = new Date(res.deadlineAt).getTime();
        if (Number.isFinite(serverDeadlineMs) && serverDeadlineMs > deadlineMs + 1000) {
          setDeadlineMs(serverDeadlineMs);
          setTimeExtendedNotice('Waktu ujian Anda telah ditambah oleh Guru/Admin.');
          setTimeout(() => setTimeExtendedNotice(''), 6000);
        }
      }
      setLastSyncedAt(res.savedAt || new Date().toISOString());
      if (clientTsRef.current === snapshotTs) {
        dirtyRef.current = false;
        setSyncState('synced');
      } else {
        dirtyRef.current = true;
      }
    } catch (err) {
      if (err?.data?.expired) {
        handleFinalSubmit(true);
        return;
      }
      consecutiveErrsRef.current += 1;
      const backoffMs = Math.min(120000, 30000 * Math.pow(2, consecutiveErrsRef.current - 1));
      backoffUntilRef.current = Date.now() + backoffMs;
      setSyncErrorMsg(
        err?.data?.quotaExceeded
          ? err.message
          : err?.message || 'Gagal sinkron ke server. Jawaban tetap aman tersimpan di perangkat.'
      );
      setSyncState(navigator.onLine ? 'error' : 'offline');
    } finally {
      syncingRef.current = false;
    }
  }, [exam.id, storageKey, previewMode, onFinished, deadlineMs]);

  const scheduleSync = useCallback(
    (delayMs = 5000) => {
      if (previewMode) return;
      dirtyRef.current = true;
      if (!navigator.onLine) {
        setSyncState('offline');
        return;
      }
      if (Date.now() < backoffUntilRef.current) {
        setSyncState('error');
        return;
      }
      setSyncState('saving');
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        flushToServer(false);
      }, delayMs);
    },
    [flushToServer, previewMode]
  );

  useEffect(() => {
    if (!previewMode && initialRecovered.hadUnsyncedLocal) {
      flushToServer(false);
    }
  }, [previewMode, initialRecovered.hadUnsyncedLocal, flushToServer]);

  useEffect(() => {
    if (previewMode) return undefined;
    const onOnline = () => {
      if (dirtyRef.current) flushToServer(true);
    };
    const onOffline = () => setSyncState('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const interval = setInterval(() => {
      if (
        dirtyRef.current &&
        navigator.onLine &&
        !syncingRef.current &&
        !submittedRef.current &&
        Date.now() >= backoffUntilRef.current
      ) {
        flushToServer(false);
      }
    }, 30000);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      clearInterval(interval);
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, [flushToServer, previewMode]);

  useEffect(() => {
    if (previewMode) return undefined;
    const onBeforeUnload = (e) => {
      if (!submittedRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [previewMode]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && !submittedRef.current) {
        const nextCount = tabCountRef.current + 1;
        tabCountRef.current = nextCount;
        setTabSwitchCount(nextCount);
        setTabWarning(true);
        const ts = Date.now();
        clientTsRef.current = ts;
        persistLocal(answersRef.current, flaggedRef.current, nextCount, ts);
        scheduleSync(600);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [persistLocal, scheduleSync]);

  // Final idempotent submit (in preview mode, prompts Google Sign-In first)
  const handleFinalSubmit = useCallback(
    async (isAutoTimeout = false) => {
      if (previewMode) {
        setConfirmSubmit(false);
        onRequestSignIn?.();
        return;
      }
      if (submittedRef.current || submitting) return;
      setSubmitting(true);
      setSubmitError('');
      try {
        const res = await apiFetch(`/api/student/attempts/${exam.id}/submit`, {
          method: 'POST',
          body: {
            answers: answersRef.current,
            tabSwitchCount: tabCountRef.current,
          },
        });
        submittedRef.current = true;
        if (storageKey) {
          try {
            localStorage.removeItem(storageKey);
          } catch {}
        }
        onFinished({ ...res.result, showResultToStudent: res.showResultToStudent, autoTimeout: isAutoTimeout });
      } catch (err) {
        setSubmitError(
          !navigator.onLine
            ? 'Koneksi internet terputus. Jawaban Anda aman tersimpan di perangkat — coba klik Kumpulkan lagi saat koneksi kembali.'
            : err.message || 'Gagal mengumpulkan ujian. Silakan coba lagi.'
        );
      } finally {
        setSubmitting(false);
      }
    },
    [exam.id, storageKey, submitting, previewMode, onFinished, onRequestSignIn]
  );

  // Server-synced countdown timer
  useEffect(() => {
    const tick = setInterval(() => {
      const rem = Math.max(0, deadlineMs - (Date.now() + clockOffsetRef.current));
      setRemainingMs(rem);
      if (rem <= 0 && !submittedRef.current) {
        clearInterval(tick);
        handleFinalSubmit(true);
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [deadlineMs, handleFinalSubmit]);

  // Answer mutation helpers (instant Layer 1 + debounced Layer 2)
  const updateAnswer = (qId, nextVal) => {
    const nextAnswers = { ...answersRef.current, [qId]: nextVal };
    const ts = Date.now();
    answersRef.current = nextAnswers;
    clientTsRef.current = ts;
    setAnswers(nextAnswers);
    persistLocal(nextAnswers, flaggedRef.current, tabCountRef.current, ts);
    scheduleSync(5000);
  };

  const togglePgOption = (qId, optionId) => {
    const cur = Array.isArray(answersRef.current[qId]) ? answersRef.current[qId] : [];
    const exists = cur.includes(optionId);
    const next = exists ? cur.filter((id) => id !== optionId) : [...cur, optionId];
    updateAnswer(qId, next);
  };

  const setBenarSalahValue = (qId, stmtId, boolVal) => {
    const cur =
      answersRef.current[qId] && typeof answersRef.current[qId] === 'object'
        ? answersRef.current[qId]
        : {};
    updateAnswer(qId, { ...cur, [stmtId]: boolVal });
  };

  const toggleFlag = (qId) => {
    const cur = flaggedRef.current;
    const next = cur.includes(qId) ? cur.filter((id) => id !== qId) : [...cur, qId];
    const ts = Date.now();
    flaggedRef.current = next;
    clientTsRef.current = ts;
    setFlaggedIds(next);
    persistLocal(answersRef.current, next, tabCountRef.current, ts);
    scheduleSync(1200);
  };

  const currentQ = questions[currentIdx];
  const answeredCount = useMemo(
    () => questions.filter((q) => isAnsweredClient(q, answers[q.id])).length,
    [questions, answers]
  );
  const unansweredCount = questions.length - answeredCount;
  const isFlagged = currentQ ? flaggedIds.includes(currentQ.id) : false;

  const timerUrgent = remainingMs <= 60 * 1000;
  const timerWarn = remainingMs <= 5 * 60 * 1000 && !timerUrgent;

  const typeLabel =
    currentQ?.type === 'pg_kompleks'
      ? 'Pilihan Ganda Kompleks'
      : currentQ?.type === 'benar_salah'
      ? 'Benar / Salah'
      : 'Esai Uraian';

  return (
    <div className="min-h-screen bg-[#FAF8F3] flex flex-col">
      {/* Sticky Exam Topbar */}
      <header className="sticky top-0 z-30 bg-white border-b border-stone-200 shadow-xs">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display font-bold text-base sm:text-lg text-slate-900 truncate">
              {exam.title}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs mt-0.5">
              {syncState === 'preview' && (
                <span className="inline-flex items-center gap-1.5 text-amber-800 font-semibold bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
                  Pratinjau POV Siswa · Masuk Google untuk menyimpan jawaban & melihat nilai
                </span>
              )}
              {syncState === 'synced' && (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                  <Cloud className="w-3.5 h-3.5" />
                  Tersimpan di server
                  {lastSyncedAt && (
                    <span className="text-slate-400 hidden sm:inline">
                      ({new Date(lastSyncedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })})
                    </span>
                  )}
                </span>
              )}
              {syncState === 'saving' && (
                <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Menyimpan jawaban...
                </span>
              )}
              {(syncState === 'offline' || syncState === 'error') && (
                <span className="inline-flex items-center gap-1 text-rose-700 font-semibold bg-rose-50 px-2 py-0.5 rounded-full">
                  <CloudOff className="w-3.5 h-3.5" />
                  Offline — jawaban aman di perangkat (sinkron otomatis)
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-mono font-bold text-sm border ${
                timerUrgent
                  ? 'bg-rose-600 text-white border-rose-700 animate-pulse'
                  : timerWarn
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-stone-100 text-slate-900 border-stone-200'
              }`}
            >
              <Clock className="w-4 h-4" />
              {formatCountdown(remainingMs)}
            </div>

            <button
              onClick={() => setConfirmSubmit(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold shadow-xs transition cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">Kumpulkan</span>
            </button>
          </div>
        </div>
      </header>

      {/* Time Extended Notice */}
      {timeExtendedNotice && (
        <div className="max-w-6xl w-full mx-auto px-4 pt-4">
          <div className="rounded-2xl bg-emerald-50 border border-emerald-300 px-4 py-3 flex items-center gap-2.5 text-sm text-emerald-900 font-semibold">
            <Clock className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{timeExtendedNotice}</span>
          </div>
        </div>
      )}

      {/* Sync Error / Quota Warning Banner */}
      {syncState === 'error' && syncErrorMsg && (
        <div className="max-w-6xl w-full mx-auto px-4 pt-4">
          <div
            role="alert"
            className="rounded-2xl bg-rose-50 border border-rose-300 px-4 py-3 flex items-center justify-between gap-3 text-sm text-rose-950"
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
              <span>
                <strong>Sinkronisasi Tertunda:</strong> {syncErrorMsg}
              </span>
            </div>
            <button
              onClick={() => flushToServer(true)}
              className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-rose-200/80 hover:bg-rose-200 text-rose-900 shrink-0 cursor-pointer"
            >
              Coba Lagi
            </button>
          </div>
        </div>
      )}

      {/* Anti-cheat Tab Switch Warning */}
      {tabWarning && (
        <div className="max-w-6xl w-full mx-auto px-4 pt-4">
          <div
            role="alert"
            className="rounded-2xl bg-amber-50 border border-amber-300 px-4 py-3 flex items-center justify-between gap-3 text-sm text-amber-950"
          >
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0" />
              <span>
                <strong>Peringatan Fokus Ujian:</strong> Aktivitas pindah tab/jendela tercatat ({tabSwitchCount}x
                {exam.maxTabSwitches > 0 ? ` · batas toleransi ${exam.maxTabSwitches}x` : ''}). Harap tetap berada di halaman ujian.
              </span>
            </div>
            <button
              onClick={() => setTabWarning(false)}
              className="text-xs font-semibold px-3 py-1 rounded-lg bg-amber-200/70 hover:bg-amber-200 cursor-pointer"
            >
              Mengerti
            </button>
          </div>
        </div>
      )}

      {/* Main Split Workspace */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-6 grid lg:grid-cols-12 gap-6 items-start">
        {/* Question Card */}
        <section className="lg:col-span-8 bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 sm:p-7">
          {currentQ && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-5 border-b border-stone-100">
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-xl bg-[#9F2D3A] text-white font-display font-bold flex items-center justify-center text-sm">
                    {currentQ.number}
                  </span>
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-[#9F2D3A] block">
                      {typeLabel}
                    </span>
                    <span className="text-xs text-slate-500">
                      Soal {currentIdx + 1} dari {questions.length} ·{' '}
                      {currentQ.type === 'benar_salah' && Number(currentQ.reasonPoints) > 0
                        ? `Bobot ${currentQ.points} poin B/S + ${currentQ.reasonPoints} poin Alasan`
                        : `Bobot ${currentQ.points} poin`}
                    </span>
                  </div>
                </div>

                <button
                  onClick={() => toggleFlag(currentQ.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                    isFlagged
                      ? 'bg-amber-100 text-amber-900 border-amber-300'
                      : 'bg-white text-slate-600 border-stone-200 hover:bg-stone-50'
                  }`}
                >
                  <Flag className="w-3.5 h-3.5" />
                  {isFlagged ? 'Ditandai Ragu-ragu' : 'Tandai Ragu-ragu'}
                </button>
              </div>

              {/* Prompt HTML */}
              <div
                className="myexam-content text-slate-800 text-base mb-5"
                dangerouslySetInnerHTML={{ __html: currentQ.promptHtml }}
              />

              {currentQ.imageId && (
                <div className="mb-5">
                  <img
                    src={`/api/images/${currentQ.imageId}`}
                    alt={`Ilustrasi soal ${currentQ.number}`}
                    className="max-h-80 rounded-xl border border-stone-200"
                  />
                </div>
              )}

              {/* TYPE 1: Pilihan Ganda Kompleks */}
              {currentQ.type === 'pg_kompleks' && (
                <div className="space-y-2.5">
                  <p className="text-xs font-semibold text-slate-500 mb-2">
                    Pilih <strong>satu atau lebih</strong> jawaban yang menurut Anda benar
                    {exam.partialScoring
                      ? ' (penilaian proporsional sesuai persentase benar; hindari mencentang opsi yang keliru):'
                      : ':'}
                  </p>
                  {(currentQ.options || []).map((opt) => {
                    const selected = Array.isArray(answers[currentQ.id]) && answers[currentQ.id].includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-start gap-3.5 p-4 rounded-xl border-2 transition cursor-pointer select-none ${
                          selected
                            ? 'bg-rose-50/70 border-[#9F2D3A] text-slate-900'
                            : 'bg-stone-50/60 border-stone-200 hover:border-stone-300 text-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => togglePgOption(currentQ.id, opt.id)}
                          className="mt-0.5 w-5 h-5 rounded accent-[#9F2D3A] cursor-pointer shrink-0"
                        />
                        <div className="flex-1 text-sm sm:text-base leading-relaxed">
                          <span className="font-bold text-[#9F2D3A] mr-2">{opt.id}.</span>
                          <span>{opt.text}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* TYPE 2: Benar / Salah + Alasan */}
              {currentQ.type === 'benar_salah' && (
                <div className="space-y-4">
                  <p className="text-xs font-semibold text-slate-500">
                    Tentukan status <strong>Benar</strong> atau <strong>Salah</strong> untuk setiap pernyataan
                    {currentQ.requireReason || Number(currentQ.reasonPoints) > 0
                      ? ', kemudian tuliskan alasan Anda di kolom bawah:'
                      : ':'}
                  </p>
                  <div className="divide-y divide-stone-200 border border-stone-200 rounded-2xl overflow-hidden">
                    {(currentQ.statements || []).map((st, sIdx) => {
                      const val = answers[currentQ.id]?.[st.id];
                      return (
                        <div
                          key={st.id}
                          className="p-4 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="text-sm sm:text-base text-slate-800 flex-1">
                            <span className="inline-block font-bold text-slate-400 mr-2">{sIdx + 1}.</span>
                            {st.text}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setBenarSalahValue(currentQ.id, st.id, true)}
                              className={`px-4 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                                val === true
                                  ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                                  : 'bg-stone-50 text-slate-600 border-stone-200 hover:bg-emerald-50'
                              }`}
                            >
                              Benar
                            </button>
                            <button
                              type="button"
                              onClick={() => setBenarSalahValue(currentQ.id, st.id, false)}
                              className={`px-4 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                                val === false
                                  ? 'bg-rose-600 text-white border-rose-700 shadow-xs'
                                  : 'bg-stone-50 text-slate-600 border-stone-200 hover:bg-rose-50'
                              }`}
                            >
                              Salah
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {(currentQ.requireReason || Number(currentQ.reasonPoints) > 0) && (
                    <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-xs font-bold text-slate-800">
                          Alasan (Mengapa Benar atau Mengapa Salah)
                        </label>
                        {Number(currentQ.reasonPoints) > 0 && (
                          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-200">
                            Bobot Alasan: {currentQ.reasonPoints} poin (Dinilai Guru)
                          </span>
                        )}
                      </div>
                      <textarea
                        rows={3}
                        value={typeof answers[currentQ.id]?._reason === 'string' ? answers[currentQ.id]._reason : ''}
                        onChange={(e) => {
                          const prevObj =
                            answers[currentQ.id] && typeof answers[currentQ.id] === 'object'
                              ? answers[currentQ.id]
                              : {};
                          updateAnswer(currentQ.id, { ...prevObj, _reason: e.target.value });
                        }}
                        placeholder="Jelaskan secara singkat mengapa pernyataan di atas Benar, atau tuliskan perbaikannya jika Salah..."
                        className="w-full rounded-xl border border-stone-300 focus:border-[#9F2D3A] focus:ring-2 focus:ring-rose-200 outline-none p-3 text-sm leading-relaxed bg-white"
                      />
                      <p className="text-[11px] text-slate-500">
                        Tersimpan otomatis · Poin pilihan Benar/Salah ({currentQ.points} poin) dinilai otomatis, sedangkan alasan dinilai langsung oleh Guru.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* TYPE 3: Esai */}
              {currentQ.type === 'esai' && (
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-500 block">
                    Tulis jawaban uraian Anda secara jelas dan terstruktur:
                  </label>
                  <textarea
                    rows={7}
                    value={typeof answers[currentQ.id] === 'string' ? answers[currentQ.id] : ''}
                    onChange={(e) => updateAnswer(currentQ.id, e.target.value)}
                    placeholder="Ketik jawaban esai Anda di sini..."
                    className="w-full rounded-xl border border-stone-300 focus:border-[#9F2D3A] focus:ring-2 focus:ring-rose-200 outline-none p-4 text-sm sm:text-base leading-relaxed bg-white"
                  />
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Tersimpan otomatis saat Anda mengetik</span>
                    <span>
                      {(typeof answers[currentQ.id] === 'string' ? answers[currentQ.id] : '')
                        .trim()
                        .split(/\s+/)
                        .filter(Boolean).length}{' '}
                      kata
                    </span>
                  </div>
                </div>
              )}

              {/* Prev / Next Controls */}
              <div className="flex items-center justify-between gap-3 mt-7 pt-5 border-t border-stone-100">
                <button
                  onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
                  disabled={currentIdx === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-stone-300 text-slate-700 text-sm font-semibold hover:bg-stone-50 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                  Sebelumnya
                </button>

                {currentIdx < questions.length - 1 ? (
                  <button
                    onClick={() => setCurrentIdx((i) => Math.min(questions.length - 1, i + 1))}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer"
                  >
                    Selanjutnya
                    <ChevronRight className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    onClick={() => setConfirmSubmit(true)}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Selesai & Kumpulkan
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        {/* Right Sidebar: Question Navigator */}
        <aside className="lg:col-span-4 bg-white rounded-2xl border border-stone-200/90 shadow-xs p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display font-bold text-sm text-slate-900">Navigasi Soal</h2>
            <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">
              {answeredCount} / {questions.length} dijawab
            </span>
          </div>

          <div className="grid grid-cols-5 sm:grid-cols-6 lg:grid-cols-5 gap-2">
            {questions.map((q, idx) => {
              const answered = isAnsweredClient(q, answers[q.id]);
              const flagged = flaggedIds.includes(q.id);
              const active = idx === currentIdx;
              return (
                <button
                  key={q.id}
                  onClick={() => setCurrentIdx(idx)}
                  className={`h-10 rounded-xl text-xs font-bold border transition cursor-pointer relative ${
                    active
                      ? 'bg-[#9F2D3A] text-white border-[#7F1F2B] ring-2 ring-rose-200'
                      : flagged
                      ? 'bg-amber-100 text-amber-900 border-amber-300'
                      : answered
                      ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                      : 'bg-stone-50 text-slate-600 border-stone-200 hover:bg-stone-100'
                  }`}
                >
                  {q.number}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-stone-100 text-[11px] text-slate-600">
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-emerald-200 border border-emerald-400" />
              Sudah dijawab
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-amber-200 border border-amber-400" />
              Ragu-ragu
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-stone-100 border border-stone-300" />
              Belum dijawab
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-[#9F2D3A]" />
              Sedang dibuka
            </div>
          </div>

          <div className="pt-2 border-t border-stone-100 flex flex-col gap-2">
            <button
              onClick={() => flushToServer(true)}
              className="w-full py-2 rounded-xl border border-stone-200 text-xs font-semibold text-slate-600 hover:bg-stone-50 cursor-pointer"
            >
              Sinkronkan Jawaban Sekarang
            </button>
            <button
              onClick={onExit}
              className="w-full py-2 rounded-xl text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Kembali ke Daftar Ujian (Timer tetap berjalan)
            </button>
          </div>
        </aside>
      </main>

      {/* Confirm Submit Modal */}
      {confirmSubmit && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-stone-200 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-display font-bold text-lg text-slate-900">Kumpulkan Ujian?</h3>
                <p className="text-xs text-slate-500">Setelah dikumpulkan, jawaban tidak dapat diubah lagi.</p>
              </div>
            </div>

            <div className="rounded-xl bg-stone-50 border border-stone-200 p-4 text-sm space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-600">Soal terjawab</span>
                <strong className="text-emerald-700">{answeredCount} soal</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Belum terjawab</span>
                <strong className={unansweredCount > 0 ? 'text-rose-700' : 'text-slate-900'}>
                  {unansweredCount} soal
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Ditandai ragu-ragu</span>
                <strong className="text-amber-700">{flaggedIds.length} soal</strong>
              </div>
            </div>

            {submitError && (
              <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700 font-medium">
                {submitError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={() => setConfirmSubmit(false)}
                disabled={submitting}
                className="px-4 py-2.5 rounded-xl border border-stone-300 text-sm font-semibold text-slate-700 hover:bg-stone-50 cursor-pointer"
              >
                Periksa Lagi
              </button>
              <button
                onClick={() => handleFinalSubmit(false)}
                disabled={submitting}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                {submitting ? 'Mengumpulkan...' : 'Ya, Kumpulkan Sekarang'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
