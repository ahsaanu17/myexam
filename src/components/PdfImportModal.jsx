import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../api';

export default function PdfImportModal({ examId, examTitle, hasServerGeminiKey, onSaved, onClose }) {
  const [file, setFile] = useState(null);
  const [pgCount, setPgCount] = useState(4);
  const [bsCount, setBsCount] = useState(3);
  const [esaiCount, setEsaiCount] = useState(2);
  const [difficulty, setDifficulty] = useState('sedang');
  const [topic, setTopic] = useState('');
  const [geminiKey, setGeminiKey] = useState(() => sessionStorage.getItem('myexam_gemini_key') || '');

  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [meta, setMeta] = useState(null);
  const [drafts, setDrafts] = useState([]);

  const handleGenerate = async (e) => {
    e.preventDefault();
    if (!file) {
      setError('Pilih file PDF terlebih dahulu.');
      return;
    }
    if (geminiKey.trim()) {
      sessionStorage.setItem('myexam_gemini_key', geminiKey.trim());
    } else {
      sessionStorage.removeItem('myexam_gemini_key');
    }

    setGenerating(true);
    setError('');
    try {
      const formData = new FormData();
      formData.append('pdf', file);
      formData.append('pgCount', String(pgCount));
      formData.append('bsCount', String(bsCount));
      formData.append('esaiCount', String(esaiCount));
      formData.append('difficulty', difficulty);
      formData.append('topic', topic);

      const headers = {};
      if (geminiKey.trim()) headers['x-gemini-api-key'] = geminiKey.trim();

      const res = await apiFetch(`/api/admin/exams/${examId}/import-pdf`, {
        method: 'POST',
        body: formData,
        headers,
      });

      setMeta({
        mode: res.mode,
        numPages: res.numPages,
        charCount: res.charCount,
        notice: res.notice,
        warning: res.warning,
        existingTotal: Number(res.existingTotal || 0),
      });
      setDrafts(res.questions || []);
    } catch (err) {
      setError(err.message || 'Gagal memproses file PDF.');
    } finally {
      setGenerating(false);
    }
  };

  const updateDraft = (idx, patch) => {
    setDrafts((prev) => prev.map((q, i) => (i === idx ? { ...q, ...patch } : q)));
  };

  const removeDraft = (idx) => {
    setDrafts((prev) => prev.filter((_, i) => i !== idx));
  };

  const existingTotal = Number(meta?.existingTotal || 0);
  const draftTotal =
    Math.round(
      drafts.reduce(
        (sum, q) =>
          sum +
          (Number(q.points) || 0) +
          (q.type === 'benar_salah' && (q.requireReason || Number(q.reasonPoints) > 0)
            ? Number(q.reasonPoints) || 0
            : 0),
        0
      ) * 100
    ) / 100;
  const projectedTotal = Math.round((existingTotal + draftTotal) * 100) / 100;
  const isExact100 = Math.abs(projectedTotal - 100) < 0.01;

  const autoBalanceDraftsTo100 = () => {
    const target = Math.max(1, Math.round((100 - existingTotal) * 100) / 100);
    if (drafts.length === 0) return;
    const cloned = drafts.map((q) => ({ ...q }));
    const pgIdxs = [];
    const bsIdxs = [];
    const esaiIdxs = [];
    cloned.forEach((q, idx) => {
      if (q.type === 'pg_kompleks') pgIdxs.push(idx);
      else if (q.type === 'benar_salah') bsIdxs.push(idx);
      else if (q.type === 'esai') esaiIdxs.push(idx);
    });
    if (target === 100 && pgIdxs.length === 20 && bsIdxs.length === 10 && esaiIdxs.length === 3) {
      pgIdxs.forEach((i) => (cloned[i].points = 2));
      bsIdxs.forEach((i) => {
        cloned[i].points = 1;
        cloned[i].requireReason = true;
        cloned[i].reasonPoints = 2;
      });
      esaiIdxs.forEach((i) => (cloned[i].points = 10));
      setDrafts(cloned);
      return;
    }
    const slots = [];
    let fixed = 0;
    const fixBsOne = bsIdxs.length > 0 && bsIdxs.length <= Math.floor(target * 0.4);
    bsIdxs.forEach((i) => {
      cloned[i].requireReason = cloned[i].requireReason !== false;
      if (fixBsOne) {
        cloned[i].points = 1;
        fixed += 1;
      } else {
        slots.push({ idx: i, field: 'points', w: 1 });
      }
      if (cloned[i].requireReason) slots.push({ idx: i, field: 'reasonPoints', w: 2 });
      else cloned[i].reasonPoints = 0;
    });
    pgIdxs.forEach((i) => slots.push({ idx: i, field: 'points', w: 2 }));
    esaiIdxs.forEach((i) => slots.push({ idx: i, field: 'points', w: 8 }));
    const rem = Math.round((target - fixed) * 100) / 100;
    const totalW = slots.reduce((s, x) => s + x.w, 0);
    let running = fixed;
    if (totalW > 0 && rem > 0) {
      slots.forEach((sl) => {
        const val = Math.max(0.5, Math.round(((sl.w / totalW) * rem) * 2) / 2);
        cloned[sl.idx][sl.field] = val;
        running = Math.round((running + val) * 100) / 100;
      });
      let diff = Math.round((target - running) * 100) / 100;
      const order = [
        ...esaiIdxs.map((idx) => ({ idx, field: 'points' })),
        ...pgIdxs.map((idx) => ({ idx, field: 'points' })),
        ...bsIdxs.filter((idx) => cloned[idx].requireReason).map((idx) => ({ idx, field: 'reasonPoints' })),
      ];
      let guard = 0;
      while (Math.abs(diff) >= 0.01 && order.length > 0 && guard < 400) {
        guard++;
        const step = diff > 0 ? Math.min(0.5, diff) : -Math.min(0.5, Math.abs(diff));
        let changed = false;
        for (const item of order) {
          if (Math.abs(diff) < 0.01) break;
          const next = Math.round((Number(cloned[item.idx][item.field] || 0) + step) * 100) / 100;
          if (next >= 0.5) {
            cloned[item.idx][item.field] = next;
            diff = Math.round((diff - step) * 100) / 100;
            changed = true;
          }
        }
        if (!changed) break;
      }
    }
    setDrafts(cloned);
  };

  const handleSaveAll = async () => {
    if (drafts.length === 0) return;
    if (!isExact100) {
      setError(
        `Total bobot poin saat ini ${projectedTotal} poin. Total poin wajib tepat 100 agar soal dapat disimpan.`
      );
      return;
    }
    setSaving(true);
    setError('');
    try {
      await apiFetch(`/api/admin/exams/${examId}/questions/batch`, {
        method: 'POST',
        body: { questions: drafts },
      });
      onSaved();
    } catch (err) {
      setError(err.message || 'Gagal menyimpan draf soal.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-stone-200 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-stone-200 flex items-center justify-between bg-[#FAF8F3]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#9F2D3A] text-amber-200 flex items-center justify-center">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display font-bold text-lg text-slate-900">
                Impor PDF → Generate Soal Otomatis
              </h3>
              <p className="text-xs text-slate-500">Ujian: {examTitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-stone-200/70 text-slate-600 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {drafts.length === 0 ? (
            <form onSubmit={handleGenerate} className="space-y-5">
              {/* File Dropzone */}
              <label className="block border-2 border-dashed border-stone-300 hover:border-[#9F2D3A] rounded-2xl p-6 text-center cursor-pointer bg-stone-50/70 transition">
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
                <FileUp className="w-9 h-9 mx-auto text-[#9F2D3A] mb-2" />
                {file ? (
                  <div>
                    <p className="font-bold text-slate-900 text-sm">{file.name}</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {(file.size / 1024).toFixed(1)} KB · Klik untuk mengganti file PDF
                    </p>
                  </div>
                ) : (
                  <div>
                    <p className="font-semibold text-slate-800 text-sm">
                      Klik untuk pilih file PDF materi atau bank soal
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Maksimal 10 MB · Bobot poin akan dihitung otomatis tepat 100 poin agar Guru tinggal memeriksa
                    </p>
                  </div>
                )}
              </label>

              {/* Counts per 3 Question Types */}
              <div className="grid sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-stone-200 p-3.5 bg-white">
                  <label className="text-xs font-bold text-slate-700 block mb-1">
                    Pilihan Ganda Kompleks
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={15}
                    value={pgCount}
                    onChange={(e) => setPgCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-semibold"
                  />
                </div>
                <div className="rounded-xl border border-stone-200 p-3.5 bg-white">
                  <label className="text-xs font-bold text-slate-700 block mb-1">
                    Benar / Salah + Alasan
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={15}
                    value={bsCount}
                    onChange={(e) => setBsCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-semibold"
                  />
                </div>
                <div className="rounded-xl border border-stone-200 p-3.5 bg-white">
                  <label className="text-xs font-bold text-slate-700 block mb-1">
                    Esai Uraian
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={esaiCount}
                    onChange={(e) => setEsaiCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-semibold"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Tingkat Kesulitan</label>
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value)}
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm bg-white"
                  >
                    <option value="mudah">Mudah (Pemahaman Dasar)</option>
                    <option value="sedang">Sedang (Aplikasi & Analisis)</option>
                    <option value="sulit">Sulit (HOTS / Penalaran)</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Fokus Topik (Opsional)</label>
                  <input
                    type="text"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="Contoh: Bab 3 Teks Prosedur"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Optional Gemini API Key for AI generation */}
              {!hasServerGeminiKey && (
                <div className="rounded-xl bg-amber-50/80 border border-amber-200 p-4 space-y-2">
                  <label className="text-xs font-bold text-amber-950 block">
                    Gemini API Key (Opsional — untuk generasi soal AI dari PDF materi mentah)
                  </label>
                  <input
                    type="password"
                    value={geminiKey}
                    onChange={(e) => setGeminiKey(e.target.value)}
                    placeholder="AIza... (kosongkan jika PDF sudah berupa daftar soal terstruktur)"
                    className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm"
                  />
                  <p className="text-[11px] text-amber-900/80">
                    Kunci hanya disimpan sementara di sesi browser Admin ini. Tanpa kunci, sistem tetap mengekstrak PDF
                    secara lokal dan menyusun draf soal dengan bobot otomatis total 100 poin.
                  </p>
                </div>
              )}

              {error && (
                <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-sm text-rose-700 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl border border-stone-300 text-sm font-semibold text-slate-700 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={generating || !file}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  {generating ? 'Membaca PDF & Menyusun Soal...' : 'Generate Draf Soal'}
                </button>
              </div>
            </form>
          ) : (
            /* Draft Preview & Edit Screen */
            <div className="space-y-4">
              {meta?.notice && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 text-xs text-emerald-900 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 mt-0.5" />
                  <span>{meta.notice}</span>
                </div>
              )}
              {meta?.warning && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-900 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                  <span>{meta.warning}</span>
                </div>
              )}

              {/* Strict 100-point validator bar */}
              <div
                className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                  isExact100
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-rose-50 border-rose-300 text-rose-800'
                }`}
              >
                <div>
                  <span className="font-bold">
                    Total Bobot Poin: {projectedTotal} / 100 poin
                  </span>
                  {existingTotal > 0 && (
                    <span className="ml-1.5 opacity-80">
                      (soal lama {existingTotal} + draf baru {draftTotal})
                    </span>
                  )}
                  <p className="text-[11px] mt-0.5">
                    {isExact100
                      ? 'Bobot poin sudah tepat 100. Guru silakan tinjau lalu klik Simpan.'
                      : projectedTotal < 100
                      ? `Kurang ${Math.round((100 - projectedTotal) * 100) / 100} poin — soal belum bisa disimpan sebelum total tepat 100.`
                      : `Kelebihan ${Math.round((projectedTotal - 100) * 100) / 100} poin — soal belum bisa disimpan sebelum total tepat 100.`}
                  </p>
                </div>
                {!isExact100 && (
                  <button
                    type="button"
                    onClick={autoBalanceDraftsTo100}
                    className="px-3 py-1.5 rounded-lg bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white font-semibold cursor-pointer"
                  >
                    Auto-Atur ke 100 Poin
                  </button>
                )}
              </div>

              {error && (
                <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-xs text-rose-700">
                  {error}
                </div>
              )}

              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-900">
                  Pratinjau & Periksa Bobot ({drafts.length} soal)
                </span>
                <button
                  onClick={() => {
                    setDrafts([]);
                    setMeta(null);
                  }}
                  className="text-xs font-semibold text-[#9F2D3A] hover:underline cursor-pointer"
                >
                  ← Unggah PDF Lain
                </button>
              </div>

              <div className="space-y-3">
                {drafts.map((q, idx) => (
                  <div key={idx} className="rounded-2xl border border-stone-200 p-4 bg-stone-50/50 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-lg bg-[#9F2D3A] text-white text-xs font-bold">
                          #{idx + 1}
                        </span>
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                          {q.type === 'pg_kompleks'
                            ? 'Pilihan Ganda Kompleks'
                            : q.type === 'benar_salah'
                            ? 'Benar / Salah + Alasan'
                            : 'Esai'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="text-xs text-slate-600 flex items-center gap-1">
                          {q.type === 'benar_salah' ? 'Poin B/S:' : 'Poin:'}
                          <input
                            type="number"
                            min={0.5}
                            max={100}
                            step="any"
                            value={q.points}
                            onChange={(e) => updateDraft(idx, { points: Number(e.target.value) })}
                            className="w-16 rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs font-bold"
                          />
                        </label>
                        {q.type === 'benar_salah' && (
                          <label className="text-xs text-amber-800 flex items-center gap-1 font-semibold">
                            Poin Alasan:
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="any"
                              value={Number(q.reasonPoints ?? 0)}
                              onChange={(e) => {
                                const rp = Number(e.target.value);
                                updateDraft(idx, { reasonPoints: rp, requireReason: rp > 0 });
                              }}
                              className="w-16 rounded-lg border border-amber-300 bg-white px-2 py-1 text-xs font-bold text-slate-900"
                            />
                          </label>
                        )}
                        <button
                          onClick={() => removeDraft(idx)}
                          className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-100 cursor-pointer"
                          title="Hapus draf ini"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="text-[11px] font-semibold text-slate-500 block mb-1">Teks Pertanyaan</label>
                      <textarea
                        rows={2}
                        value={String(q.promptHtml || '').replace(/<\/?p>/g, '')}
                        onChange={(e) => updateDraft(idx, { promptHtml: `<p>${e.target.value}</p>` })}
                        className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                      />
                    </div>

                    {q.type === 'pg_kompleks' && (
                      <div className="space-y-1.5">
                        <span className="text-[11px] font-semibold text-slate-500 block">
                          Opsi & Centang Kunci Jawaban Benar (boleh &gt; 1):
                        </span>
                        {(q.options || []).map((opt, oIdx) => {
                          const isKey = (q.correctOptionIds || []).includes(opt.id);
                          return (
                            <div key={opt.id} className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={isKey}
                                onChange={() => {
                                  const nextKeys = isKey
                                    ? q.correctOptionIds.filter((k) => k !== opt.id)
                                    : [...(q.correctOptionIds || []), opt.id];
                                  updateDraft(idx, { correctOptionIds: nextKeys });
                                }}
                                className="w-4 h-4 accent-[#9F2D3A] cursor-pointer"
                              />
                              <span className="text-xs font-bold w-5">{opt.id}.</span>
                              <input
                                type="text"
                                value={opt.text}
                                onChange={(e) => {
                                  const nextOpts = q.options.map((o, j) =>
                                    j === oIdx ? { ...o, text: e.target.value } : o
                                  );
                                  updateDraft(idx, { options: nextOpts });
                                }}
                                className="flex-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {q.type === 'benar_salah' && (
                      <div className="space-y-2">
                        <span className="text-[11px] font-semibold text-slate-500 block">
                          Pernyataan & Kunci Benar/Salah:
                        </span>
                        {(q.statements || []).map((st, sIdx) => (
                          <div key={st.id} className="flex items-center gap-2">
                            <input
                              type="text"
                              value={st.text}
                              onChange={(e) => {
                                const nextStmts = q.statements.map((s, j) =>
                                  j === sIdx ? { ...s, text: e.target.value } : s
                                );
                                updateDraft(idx, { statements: nextStmts });
                              }}
                              className="flex-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                            />
                            <select
                              value={q.correctMap?.[st.id] ? 'true' : 'false'}
                              onChange={(e) =>
                                updateDraft(idx, {
                                  correctMap: { ...(q.correctMap || {}), [st.id]: e.target.value === 'true' },
                                })
                              }
                              className="rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs font-bold"
                            >
                              <option value="true">Benar</option>
                              <option value="false">Salah</option>
                            </select>
                          </div>
                        ))}
                        <div>
                          <label className="text-[11px] font-semibold text-amber-800 block mb-1">
                            Acuan / Kunci Alasan (Khusus Admin)
                          </label>
                          <input
                            type="text"
                            value={q.reasonRubric || q.reasonSampleAnswer || ''}
                            onChange={(e) =>
                              updateDraft(idx, { reasonRubric: e.target.value, reasonSampleAnswer: e.target.value })
                            }
                            placeholder="Acuan alasan benar atau perbaikan jika salah..."
                            className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                        </div>
                      </div>
                    )}

                    {q.type === 'esai' && (
                      <div>
                        <label className="text-[11px] font-semibold text-slate-500 block mb-1">
                          Rubrik / Kunci Referensi Esai
                        </label>
                        <textarea
                          rows={2}
                          value={q.rubric || q.sampleAnswer || ''}
                          onChange={(e) =>
                            updateDraft(idx, { rubric: e.target.value, sampleAnswer: e.target.value })
                          }
                          className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer for Draft Save */}
        {drafts.length > 0 && (
          <div className="px-6 py-4 border-t border-stone-200 bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-3">
            <span className={`text-xs font-semibold inline-flex items-center gap-1.5 ${isExact100 ? 'text-emerald-700' : 'text-rose-700'}`}>
              <FileText className="w-4 h-4" />
              {drafts.length} soal · Total {projectedTotal} / 100 poin {isExact100 ? '✓' : '(Wajib tepat 100)'}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                onClick={handleSaveAll}
                disabled={saving || !isExact100}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                Simpan {drafts.length} Soal ke Ujian
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
