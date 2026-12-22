import React, { useState } from 'react';
import { Eye, EyeOff, ImagePlus, Loader2, Plus, Trash2, X } from 'lucide-react';
import { apiFetch } from '../api';

function sanitizePreviewHtml(raw) {
  const html = /<[a-z][\s\S]*>/i.test(raw || '')
    ? String(raw || '')
    : `<p>${String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br/>')}</p>`;
  return html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

export default function QuestionEditorModal({
  examId,
  initialQuestion,
  questionNumber = null,
  examHasAttempts = false,
  otherQuestionsTotalPoints = 0,
  onSaved,
  onClose,
}) {
  const isEdit = Boolean(initialQuestion?.id);
  const [type, setType] = useState(initialQuestion?.type || 'pg_kompleks');
  const [promptHtml, setPromptHtml] = useState(initialQuestion?.promptHtml || '');
  const [showPreview, setShowPreview] = useState(false);
  const [imageId, setImageId] = useState(initialQuestion?.imageId || '');
  const [points, setPoints] = useState(
    initialQuestion?.points ?? (initialQuestion?.type === 'benar_salah' ? 1 : 2)
  );

  const [options, setOptions] = useState(
    initialQuestion?.options?.length >= 2
      ? initialQuestion.options.map((o) => ({ id: o.id, text: o.text }))
      : [
          { id: 'A', text: '' },
          { id: 'B', text: '' },
          { id: 'C', text: '' },
          { id: 'D', text: '' },
        ]
  );
  const [correctOptionIds, setCorrectOptionIds] = useState(
    Array.isArray(initialQuestion?.correctOptionIds) && initialQuestion.correctOptionIds.length > 0
      ? [...initialQuestion.correctOptionIds]
      : ['A']
  );

  const [statements, setStatements] = useState(
    initialQuestion?.statements?.length >= 1
      ? initialQuestion.statements.map((s) => ({ id: s.id, text: s.text }))
      : [
          { id: 'S1', text: '' },
        ]
  );
  const [correctMap, setCorrectMap] = useState(
    initialQuestion?.correctMap && Object.keys(initialQuestion.correctMap).length > 0
      ? { ...initialQuestion.correctMap }
      : { S1: true }
  );
  const [requireReason, setRequireReason] = useState(
    initialQuestion ? Boolean(initialQuestion.requireReason || Number(initialQuestion.reasonPoints) > 0) : true
  );
  const [reasonPoints, setReasonPoints] = useState(
    initialQuestion ? Number(initialQuestion.reasonPoints ?? 0) : 2
  );
  const [reasonRubric, setReasonRubric] = useState(
    initialQuestion?.reasonRubric || initialQuestion?.reasonSampleAnswer || ''
  );

  const [rubric, setRubric] = useState(initialQuestion?.rubric || '');
  const [sampleAnswer, setSampleAnswer] = useState(initialQuestion?.sampleAnswer || '');
  const [uploadingImg, setUploadingImg] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const thisQuestionTotal =
    Math.round(
      ((Number(points) || 0) + (type === 'benar_salah' && requireReason ? Number(reasonPoints) || 0 : 0)) * 100
    ) / 100;
  const projectedExamTotal = Math.round(((Number(otherQuestionsTotalPoints) || 0) + thisQuestionTotal) * 100) / 100;
  const exceedsMax100 = projectedExamTotal > 100.001;

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 700 * 1024) {
      setError('Ukuran gambar maksimal 700 KB (format PNG, JPG, atau WebP).');
      return;
    }
    setUploadingImg(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('image', file);
      fd.append('examId', examId);
      const res = await apiFetch('/api/admin/images', { method: 'POST', body: fd });
      setImageId(res.imageId);
    } catch (err) {
      setError(err.message || 'Gagal mengunggah gambar.');
    } finally {
      setUploadingImg(false);
    }
  };

  const addOption = () => {
    if (options.length >= 8) return;
    const used = new Set(options.map((o) => o.id));
    const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    const nextLetter = letters.find((l) => !used.has(l)) || String.fromCharCode(65 + options.length);
    setOptions([...options, { id: nextLetter, text: '' }]);
  };

  const addStatement = () => {
    if (statements.length >= 10) return;
    const used = new Set(statements.map((s) => s.id));
    let n = statements.length + 1;
    while (used.has(`S${n}`)) n++;
    const nextId = `S${n}`;
    setStatements([...statements, { id: nextId, text: '' }]);
    setCorrectMap({ ...correctMap, [nextId]: true });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (exceedsMax100) {
      setError(`Total poin ujian tidak boleh melebihi 100 (saat ini akan menjadi ${projectedExamTotal} poin).`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (type === 'pg_kompleks' && correctOptionIds.length === 0) {
        setError('Centang minimal 1 pilihan jawaban benar.');
        setSaving(false);
        return;
      }

      const formattedPrompt = /<[a-z][\s\S]*>/i.test(promptHtml)
        ? promptHtml
        : `<p>${promptHtml.replace(/\n/g, '<br/>')}</p>`;

      const payload = {
        type,
        promptHtml: formattedPrompt,
        imageId,
        points: Number(points),
        options: type === 'pg_kompleks' ? options : [],
        correctOptionIds: type === 'pg_kompleks' ? correctOptionIds : [],
        statements: type === 'benar_salah' ? statements : [],
        correctMap: type === 'benar_salah' ? correctMap : {},
        requireReason: type === 'benar_salah' ? requireReason : false,
        reasonPoints: type === 'benar_salah' && requireReason ? Number(reasonPoints) : 0,
        reasonRubric: type === 'benar_salah' && requireReason ? reasonRubric : '',
        reasonSampleAnswer: type === 'benar_salah' && requireReason ? reasonRubric : '',
        rubric: type === 'esai' ? rubric : '',
        sampleAnswer: type === 'esai' ? sampleAnswer : '',
      };

      let res;
      if (isEdit) {
        res = await apiFetch(`/api/admin/exams/${examId}/questions/${initialQuestion.id}`, {
          method: 'PUT',
          body: payload,
        });
      } else {
        res = await apiFetch(`/api/admin/exams/${examId}/questions`, {
          method: 'POST',
          body: payload,
        });
      }
      onSaved(res);
    } catch (err) {
      setError(err.message || 'Gagal menyimpan soal.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-stone-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-200 flex items-center justify-between bg-[#FAF8F3]">
          <h3 className="font-display font-bold text-lg text-slate-900">
            {isEdit ? `Edit Soal${questionNumber ? ` #${questionNumber}` : ''}` : 'Tambah Soal Baru'}
          </h3>
          <button onClick={onClose} className="p-1.5 rounded-xl hover:bg-stone-200 text-slate-600 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4 flex-1">
          {/* Live 100-Point Budget Bar */}
          <div
            className={`rounded-xl border p-3 text-xs flex flex-wrap items-center justify-between gap-2 ${
              exceedsMax100
                ? 'bg-rose-50 border-rose-300 text-rose-800'
                : Math.abs(projectedExamTotal - 100) < 0.01
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <span>
              Total Poin Ujian setelah disimpan:{' '}
              <strong className="font-display text-sm">{projectedExamTotal} / 100 poin</strong>
            </span>
            <span className="font-semibold">
              {exceedsMax100
                ? `Kelebihan ${Math.round((projectedExamTotal - 100) * 100) / 100} poin — kurangi bobot!`
                : Math.abs(projectedExamTotal - 100) < 0.01
                ? 'Pas 100 Poin ✓'
                : `Sisa ${Math.round((100 - projectedExamTotal) * 100) / 100} poin menuju 100`}
            </span>
          </div>

          {isEdit && examHasAttempts && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 leading-relaxed">
              <strong>Mode Edit Aman:</strong> Ujian ini sudah memiliki jawaban siswa. Jenis soal dikunci agar struktur jawaban tidak rusak; perubahan kunci jawaban atau bobot poin akan <strong>otomatis menghitung ulang</strong> nilai siswa yang sudah submit.
            </div>
          )}

          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Jenis Soal</label>
              <select
                value={type}
                disabled={isEdit && examHasAttempts}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setType(nextType);
                  if (!isEdit && nextType === 'benar_salah') {
                    setPoints(1);
                    setRequireReason(true);
                    setReasonPoints(2);
                  }
                }}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-semibold bg-white disabled:bg-stone-100 disabled:text-slate-500 disabled:cursor-not-allowed"
              >
                <option value="pg_kompleks">Pilihan Ganda Kompleks (Multi-pilih)</option>
                <option value="benar_salah">Benar / Salah + Alasan</option>
                <option value="esai">Esai Uraian</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">
                {type === 'benar_salah' ? 'Poin Pilihan Benar/Salah (Otomatis)' : 'Bobot Poin'}
              </label>
              <input
                type="number"
                min={0.5}
                max={100}
                step="any"
                required
                value={points}
                onChange={(e) => setPoints(Number(e.target.value))}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-semibold"
              />
            </div>
          </div>

          {/* Prompt + Quick Formatting + Preview + Image */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="text-xs font-bold text-slate-700">Pertanyaan Soal</label>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPromptHtml((p) => `${p}<strong>teks tebal</strong>`)}
                  className="px-2 py-0.5 rounded border border-stone-300 text-xs font-bold hover:bg-stone-100 cursor-pointer"
                >
                  B
                </button>
                <button
                  type="button"
                  onClick={() => setPromptHtml((p) => `${p}<em>miring</em>`)}
                  className="px-2 py-0.5 rounded border border-stone-300 text-xs italic hover:bg-stone-100 cursor-pointer"
                >
                  I
                </button>
                <button
                  type="button"
                  onClick={() => setPromptHtml((p) => `${p}<code>kode</code>`)}
                  className="px-2 py-0.5 rounded border border-stone-300 text-xs font-mono hover:bg-stone-100 cursor-pointer"
                >
                  &lt;/&gt;
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreview((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded border text-xs font-semibold cursor-pointer ${
                    showPreview
                      ? 'border-[#9F2D3A] bg-rose-50 text-[#9F2D3A]'
                      : 'border-stone-300 text-slate-700 hover:bg-stone-100'
                  }`}
                >
                  {showPreview ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  {showPreview ? 'Tutup Pratinjau' : 'Pratinjau'}
                </button>
                <label className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded border border-stone-300 text-xs font-semibold text-[#9F2D3A] hover:bg-rose-50 cursor-pointer">
                  <ImagePlus className="w-3.5 h-3.5" />
                  {uploadingImg ? 'Mengunggah...' : 'Gambar'}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleImageUpload} />
                </label>
              </div>
            </div>
            <textarea
              rows={5}
              required
              value={promptHtml}
              onChange={(e) => setPromptHtml(e.target.value)}
              placeholder="Tulis teks soal di sini (mendukung teks biasa maupun format HTML dasar seperti <strong>, <blockquote>, <ul>, <code>)..."
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm focus:border-[#9F2D3A] outline-none"
            />
            {showPreview && (
              <div className="mt-2 rounded-xl border border-stone-200 bg-[#FAF8F3] p-3.5 space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Pratinjau Tampilan Siswa
                </div>
                <div
                  className="myexam-content text-sm text-slate-800"
                  dangerouslySetInnerHTML={{ __html: sanitizePreviewHtml(promptHtml) }}
                />
              </div>
            )}
            {imageId && (
              <div className="mt-2 flex items-center gap-3 p-2 rounded-xl bg-stone-50 border border-stone-200">
                <img src={`/api/images/${imageId}`} alt="Lampiran soal" className="h-16 rounded-lg border" />
                <button
                  type="button"
                  onClick={() => setImageId('')}
                  className="text-xs text-rose-600 font-semibold hover:underline cursor-pointer"
                >
                  Hapus Gambar
                </button>
              </div>
            )}
          </div>

          {/* PG Kompleks Options */}
          {type === 'pg_kompleks' && (
            <div className="space-y-2.5 bg-stone-50 p-4 rounded-xl border border-stone-200">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">
                  Pilihan Jawaban (Centang 1 atau lebih kunci benar)
                </span>
                {options.length < 8 && (
                  <button
                    type="button"
                    onClick={addOption}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#9F2D3A] hover:underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Tambah Opsi
                  </button>
                )}
              </div>

              {options.map((opt, idx) => {
                const checked = correctOptionIds.includes(opt.id);
                return (
                  <div key={opt.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setCorrectOptionIds(
                          checked ? correctOptionIds.filter((id) => id !== opt.id) : [...correctOptionIds, opt.id]
                        )
                      }
                      className="w-4 h-4 accent-[#9F2D3A] cursor-pointer"
                      title="Tandai sebagai kunci benar"
                    />
                    <span className="w-6 text-xs font-bold text-slate-700">{opt.id}.</span>
                    <input
                      type="text"
                      required
                      value={opt.text}
                      onChange={(e) =>
                        setOptions(options.map((o, i) => (i === idx ? { ...o, text: e.target.value } : o)))
                      }
                      placeholder={`Isi opsi ${opt.id}`}
                      className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm"
                    />
                    {options.length > 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          setOptions(options.filter((_, i) => i !== idx));
                          setCorrectOptionIds(correctOptionIds.filter((id) => id !== opt.id));
                        }}
                        className="p-1 text-rose-500 hover:bg-rose-50 rounded cursor-pointer"
                        title="Hapus opsi"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Benar / Salah Statements + Alasan */}
          {type === 'benar_salah' && (
            <div className="space-y-3">
              <div className="space-y-2.5 bg-stone-50 p-4 rounded-xl border border-stone-200">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    Daftar Pernyataan & Kunci Benar / Salah
                  </span>
                  {statements.length < 10 && (
                    <button
                      type="button"
                      onClick={addStatement}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#9F2D3A] hover:underline cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Tambah Pernyataan
                    </button>
                  )}
                </div>

                {statements.map((st, idx) => (
                  <div key={st.id} className="flex items-center gap-2">
                    <span className="w-6 text-xs font-bold text-slate-500">{idx + 1}.</span>
                    <input
                      type="text"
                      required
                      value={st.text}
                      onChange={(e) =>
                        setStatements(statements.map((s, i) => (i === idx ? { ...s, text: e.target.value } : s)))
                      }
                      placeholder={`Pernyataan ${idx + 1}`}
                      className="flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm"
                    />
                    <select
                      value={correctMap[st.id] ? 'true' : 'false'}
                      onChange={(e) => setCorrectMap({ ...correctMap, [st.id]: e.target.value === 'true' })}
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold"
                    >
                      <option value="true">Benar</option>
                      <option value="false">Salah</option>
                    </select>
                    {statements.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setStatements(statements.filter((_, i) => i !== idx));
                          const nextMap = { ...correctMap };
                          delete nextMap[st.id];
                          setCorrectMap(nextMap);
                        }}
                        className="p-1 text-rose-500 hover:bg-rose-50 rounded cursor-pointer"
                        title="Hapus pernyataan"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Alasan (Dinilai Guru) */}
              <div className="bg-amber-50/50 border border-amber-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireReason}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setRequireReason(checked);
                        if (checked && Number(reasonPoints) <= 0) setReasonPoints(2);
                        if (!checked) setReasonPoints(0);
                      }}
                      className="w-4 h-4 accent-[#9F2D3A]"
                    />
                    Sertakan Kolom Alasan (Mengapa Benar / Salah — Dinilai Guru)
                  </label>
                  {requireReason && (
                    <label className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-900">
                      Poin Alasan:
                      <input
                        type="number"
                        min={0.5}
                        max={100}
                        step="any"
                        required
                        value={reasonPoints}
                        onChange={(e) => setReasonPoints(Number(e.target.value))}
                        className="w-20 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-900"
                      />
                    </label>
                  )}
                </div>
                {requireReason && (
                  <div>
                    <label className="text-[11px] font-bold text-slate-700 block mb-1">
                      Acuan / Kunci Alasan (Hanya terlihat oleh Admin saat menilai)
                    </label>
                    <textarea
                      rows={2}
                      value={reasonRubric}
                      onChange={(e) => setReasonRubric(e.target.value)}
                      placeholder="Contoh: Seharusnya disebut Komplikasi (Resolusi adalah penyelesaian masalah)."
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Esai Rubric & Sample Answer */}
          {type === 'esai' && (
            <div className="space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Rubrik / Acuan Penilaian (Hanya terlihat oleh Admin)
                </label>
                <textarea
                  rows={2}
                  value={rubric}
                  onChange={(e) => setRubric(e.target.value)}
                  placeholder="Tulis kriteria penilaian atau pembagian poin jawaban..."
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Contoh Jawaban Referensi (Opsional · Hanya terlihat oleh Admin)
                </label>
                <textarea
                  rows={3}
                  value={sampleAnswer}
                  onChange={(e) => setSampleAnswer(e.target.value)}
                  placeholder="Tulis contoh jawaban ideal sebagai acuan koreksi..."
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
                />
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700 font-medium">
              {error}
            </div>
          )}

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
              disabled={saving || exceedsMax100}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#9F2D3A] hover:bg-[#7F1F2B] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              {isEdit ? 'Simpan Perubahan' : 'Simpan Soal'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
