import React, { useState } from 'react';
import { ImagePlus, Loader2, Plus, Trash2, X } from 'lucide-react';
import { apiFetch } from '../api';

export default function QuestionEditorModal({ examId, initialQuestion, onSaved, onClose }) {
  const isEdit = Boolean(initialQuestion?.id);
  const [type, setType] = useState(initialQuestion?.type || 'pg_kompleks');
  const [promptHtml, setPromptHtml] = useState(initialQuestion?.promptHtml || '');
  const [imageId, setImageId] = useState(initialQuestion?.imageId || '');
  const [points, setPoints] = useState(initialQuestion?.points ?? 10);

  const [options, setOptions] = useState(
    initialQuestion?.options?.length >= 2
      ? initialQuestion.options
      : [
          { id: 'A', text: '' },
          { id: 'B', text: '' },
          { id: 'C', text: '' },
          { id: 'D', text: '' },
        ]
  );
  const [correctOptionIds, setCorrectOptionIds] = useState(initialQuestion?.correctOptionIds || ['A']);

  const [statements, setStatements] = useState(
    initialQuestion?.statements?.length >= 1
      ? initialQuestion.statements
      : [
          { id: 'S1', text: '' },
          { id: 'S2', text: '' },
        ]
  );
  const [correctMap, setCorrectMap] = useState(initialQuestion?.correctMap || { S1: true, S2: false });

  const [rubric, setRubric] = useState(initialQuestion?.rubric || initialQuestion?.sampleAnswer || '');
  const [uploadingImg, setUploadingImg] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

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
    const nextLetter = String.fromCharCode(65 + options.length);
    setOptions([...options, { id: nextLetter, text: '' }]);
  };

  const addStatement = () => {
    const nextId = `S${statements.length + 1}`;
    setStatements([...statements, { id: nextId, text: '' }]);
    setCorrectMap({ ...correctMap, [nextId]: true });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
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
        rubric: type === 'esai' ? rubric : '',
        sampleAnswer: type === 'esai' ? rubric : '',
      };

      if (isEdit) {
        await apiFetch(`/api/admin/exams/${examId}/questions/${initialQuestion.id}`, {
          method: 'PUT',
          body: payload,
        });
      } else {
        await apiFetch(`/api/admin/exams/${examId}/questions`, {
          method: 'POST',
          body: payload,
        });
      }
      onSaved();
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
            {isEdit ? 'Edit Soal' : 'Tambah Soal Baru'}
          </h3>
          <button onClick={onClose} className="p-1.5 rounded-xl hover:bg-stone-200 text-slate-600 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4 flex-1">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Jenis Soal</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-semibold bg-white"
              >
                <option value="pg_kompleks">Pilihan Ganda Kompleks (Multi-pilih)</option>
                <option value="benar_salah">Benar / Salah (Pernyataan)</option>
                <option value="esai">Esai Uraian</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">Bobot Poin</label>
              <input
                type="number"
                min={1}
                max={1000}
                required
                value={points}
                onChange={(e) => setPoints(Number(e.target.value))}
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm font-semibold"
              />
            </div>
          </div>

          {/* Prompt + Quick Formatting + Image */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-slate-700">Pertanyaan Soal</label>
              <div className="flex items-center gap-1.5">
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
                <label className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded border border-stone-300 text-xs font-semibold text-[#9F2D3A] hover:bg-rose-50 cursor-pointer">
                  <ImagePlus className="w-3.5 h-3.5" />
                  {uploadingImg ? 'Mengunggah...' : 'Gambar'}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleImageUpload} />
                </label>
              </div>
            </div>
            <textarea
              rows={4}
              required
              value={promptHtml}
              onChange={(e) => setPromptHtml(e.target.value)}
              placeholder="Tulis teks soal di sini (mendukung teks biasa maupun format HTML dasar seperti <strong>, <ul>, <code>)..."
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm focus:border-[#9F2D3A] outline-none"
            />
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
                <button
                  type="button"
                  onClick={addOption}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#9F2D3A] hover:underline cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Tambah Opsi
                </button>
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
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Benar / Salah Statements */}
          {type === 'benar_salah' && (
            <div className="space-y-2.5 bg-stone-50 p-4 rounded-xl border border-stone-200">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700">
                  Daftar Pernyataan & Kunci Benar / Salah
                </span>
                <button
                  type="button"
                  onClick={addStatement}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#9F2D3A] hover:underline cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Tambah Pernyataan
                </button>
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
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Esai Rubric */}
          {type === 'esai' && (
            <div>
              <label className="text-xs font-bold text-slate-700 block mb-1">
                Rubrik / Kunci Jawaban Referensi (Hanya terlihat oleh Admin & Penilai AI)
              </label>
              <textarea
                rows={3}
                value={rubric}
                onChange={(e) => setRubric(e.target.value)}
                placeholder="Tulis poin-poin penting yang diharapkan ada pada jawaban siswa..."
                className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm"
              />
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
              disabled={saving}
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
