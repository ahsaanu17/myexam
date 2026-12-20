import { getDocumentProxy } from 'unpdf';
import { validateQuestionPayload, sanitizePlainText } from './scoring.js';

/**
 * Extract readable text from a PDF buffer using modern pdfjs (unpdf),
 * preserving visual line breaks for reliable question & option parsing.
 * Detects scanned / image-only PDFs cleanly without crashing.
 */
export async function extractPdfText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {
      ok: false,
      code: 'PDF_EMPTY_FILE',
      message: 'File PDF kosong atau tidak valid.',
    };
  }

  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const numPages = pdf.numPages || 0;
    const allPageTexts = [];

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      const lines = [];
      let currentLine = '';
      let lastY = null;

      for (const item of content.items || []) {
        if (typeof item.str !== 'string') continue;
        const y = Array.isArray(item.transform) ? Math.round(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = '';
        }
        const piece = item.str;
        if (piece) {
          currentLine +=
            currentLine && !currentLine.endsWith(' ') && !piece.startsWith(' ') ? ` ${piece}` : piece;
        }
        if (y !== null) lastY = y;
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
      if (lines.length > 0) allPageTexts.push(lines.join('\n'));
    }

    const rawText = allPageTexts
      .join('\n\n')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (rawText.length < 20) {
      return {
        ok: false,
        code: 'PDF_NO_TEXT',
        message:
          'PDF tidak memiliki teks yang dapat dibaca (kemungkinan hasil scan/foto). Gunakan PDF berbasis teks atau lakukan OCR terlebih dahulu.',
        numPages,
      };
    }

    return {
      ok: true,
      text: rawText,
      numPages,
      charCount: rawText.length,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'PDF_PARSE_ERROR',
      message: `Gagal membaca struktur PDF: ${err?.message || 'Format PDF tidak dikenali.'}`,
    };
  }
}

/**
 * Deterministic parser for already-structured Indonesian exam PDFs.
 * Supports:
 * - Numbered items "1. ..."
 * - Options "A. ...", "B. ...", etc. -> pg_kompleks
 * - Statements with Benar/Salah markers -> benar_salah
 * - Essay items -> esai
 * - Keys: "Kunci: A, C" or "Jawaban: Benar, Salah"
 */
export function parseStructuredQuestions(text) {
  const blocks = text
    .split(/\n(?=\d{1,3}[.)]\s+)/)
    .map((b) => b.trim())
    .filter((b) => /^\d{1,3}[.)]\s+/.test(b));

  const results = [];

  for (const block of blocks) {
    const withoutNum = block.replace(/^\d{1,3}[.)]\s+/, '').trim();
    const lines = withoutNum.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    // Extract key line if present
    let keyLine = '';
    const contentLines = [];
    for (const line of lines) {
      if (/^(kunci|jawaban|key|rubrik)\s*[:=-]/i.test(line)) {
        keyLine = line;
      } else {
        contentLines.push(line);
      }
    }

    // Check for lettered options A. / B. / C.
    const optionMatches = [];
    const promptLines = [];
    let inOptions = false;

    for (const line of contentLines) {
      const m = line.match(/^([A-Ea-e])[.)]\s+(.+)$/);
      if (m) {
        inOptions = true;
        optionMatches.push({ id: m[1].toUpperCase(), text: m[2].trim() });
      } else if (!inOptions) {
        promptLines.push(line);
      } else if (optionMatches.length > 0) {
        optionMatches[optionMatches.length - 1].text += ' ' + line;
      }
    }

    const promptText = promptLines.join(' ').trim();
    if (!promptText) continue;

    // Case 1: Pilihan Ganda Kompleks (options detected)
    if (optionMatches.length >= 2) {
      const keyVal = keyLine.replace(/^(kunci|jawaban|key)\s*[:=-]\s*/i, '').trim();
      const foundKeys = (keyVal.match(/\b[A-Ea-e]\b/g) || []).map((k) => k.toUpperCase());
      const validIds = new Set(optionMatches.map((o) => o.id));
      const correctOptionIds = [...new Set(foundKeys.filter((k) => validIds.has(k)))];
      if (correctOptionIds.length === 0) {
        correctOptionIds.push(optionMatches[0].id);
      }
      const candidate = {
        type: 'pg_kompleks',
        promptHtml: `<p>${escapeHtml(promptText)}</p>`,
        points: 10,
        options: optionMatches,
        correctOptionIds,
      };
      const v = validateQuestionPayload(candidate);
      if (v.valid) results.push({ ...v.questionData, ...v.keyData });
      continue;
    }

    // Case 2: Benar / Salah detected explicitly
    if (
      /(\[?\s*benar\s*\/\s*salah\s*\]?|\bbenar atau salah\b)/i.test(withoutNum) ||
      /^(kunci|jawaban)\s*[:=-]\s*(benar|salah|true|false)/i.test(keyLine)
    ) {
      const stmtMatches = contentLines.filter((l) => /^[-•*]\s+/.test(l));
      const statements =
        stmtMatches.length > 0
          ? stmtMatches.map((s, idx) => ({
              id: `S${idx + 1}`,
              text: s.replace(/^[-•*]\s+/, '').trim(),
            }))
          : [{ id: 'S1', text: promptText.replace(/\[?\s*benar\s*\/\s*salah\s*\]?:?/i, '').trim() || promptText }];

      const keyTokens = (keyLine.match(/\b(benar|salah|true|false|b|s)\b/gi) || []).map((t) =>
        ['benar', 'true', 'b'].includes(t.toLowerCase())
      );
      const correctMap = {};
      statements.forEach((st, idx) => {
        correctMap[st.id] = keyTokens[idx] !== undefined ? keyTokens[idx] : true;
      });

      const candidate = {
        type: 'benar_salah',
        promptHtml:
          stmtMatches.length > 0
            ? `<p>${escapeHtml(promptLines[0] || 'Tentukan pernyataan berikut Benar atau Salah.')}</p>`
            : '<p>Tentukan apakah pernyataan berikut Benar atau Salah.</p>',
        points: 10,
        statements,
        correctMap,
      };
      const v = validateQuestionPayload(candidate);
      if (v.valid) results.push({ ...v.questionData, ...v.keyData });
      continue;
    }

    // Case 3: Esai
    const rubric = keyLine.replace(/^(kunci|jawaban|rubrik)\s*[:=-]\s*/i, '').trim();
    const candidate = {
      type: 'esai',
      promptHtml: `<p>${escapeHtml(promptText)}</p>`,
      points: 20,
      rubric: rubric || 'Dinilai berdasarkan ketepatan konsep, kelengkapan alasan, dan kejelasan penjelasan.',
      sampleAnswer: rubric || '',
    };
    const v = validateQuestionPayload(candidate);
    if (v.valid) results.push({ ...v.questionData, ...v.keyData });
  }

  return results;
}

/**
 * Fallback local draft generator from raw study material text when Gemini API key is not configured.
 * Produces cleanly structured editable drafts from factual sentences in the PDF.
 */
export function buildLocalDraftFromMaterial(text, counts = {}) {
  const nPg = clampInt(counts.pg_kompleks ?? 3, 0, 15);
  const nBs = clampInt(counts.benar_salah ?? 2, 0, 15);
  const nEsai = clampInt(counts.esai ?? 2, 0, 10);

  const sentences = text
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 35 && s.length <= 260);

  const pool = sentences.length > 0 ? sentences : [text.slice(0, 220)];
  const drafts = [];
  let cursor = 0;
  const pick = () => {
    const s = pool[cursor % pool.length];
    cursor++;
    return s;
  };

  for (let i = 0; i < nPg; i++) {
    const s1 = pick();
    const s2 = pick();
    const s3 = pick();
    drafts.push({
      type: 'pg_kompleks',
      promptHtml: `<p>Berdasarkan materi PDF, pilih <strong>semua pernyataan yang sesuai</strong> dengan pokok bahasan berikut:</p>`,
      points: 10,
      options: [
        { id: 'A', text: s1 },
        { id: 'B', text: s2 !== s1 ? s2 : 'Pernyataan pendukung yang sesuai dengan konsep materi.' },
        { id: 'C', text: `Pernyataan yang bertentangan dengan materi: tidak berkaitan dengan ${extractKeyword(s1)}.` },
        { id: 'D', text: s3 !== s1 && s3 !== s2 ? `Bukan bagian dari penjelasan utama: ${extractKeyword(s3)} diabaikan sepenuhnya.` : 'Semua konsep pada materi di atas tidak berlaku dalam praktik.' },
      ],
      correctOptionIds: ['A', 'B'],
    });
  }

  for (let i = 0; i < nBs; i++) {
    const s1 = pick();
    const s2 = pick();
    drafts.push({
      type: 'benar_salah',
      promptHtml: `<p>Tentukan apakah setiap pernyataan berikut <strong>Benar</strong> atau <strong>Salah</strong> berdasarkan materi:</p>`,
      points: 10,
      statements: [
        { id: 'S1', text: s1 },
        { id: 'S2', text: `Materi menyatakan bahwa konsep ${extractKeyword(s2)} sama sekali tidak diperlukan.` },
      ],
      correctMap: { S1: true, S2: false },
    });
  }

  for (let i = 0; i < nEsai; i++) {
    const s = pick();
    const kw = extractKeyword(s);
    drafts.push({
      type: 'esai',
      promptHtml: `<p>Jelaskan dengan bahasa Anda sendiri konsep mengenai <strong>${escapeHtml(kw)}</strong> berdasarkan materi yang telah dipelajari!</p>`,
      points: 20,
      rubric: `Jawaban ideal mencakup penjelasan yang sejalan dengan: "${s}"`,
      sampleAnswer: s,
    });
  }

  return drafts
    .map((d) => validateQuestionPayload(d))
    .filter((v) => v.valid)
    .map((v) => ({ ...v.questionData, ...v.keyData }));
}

/**
 * Generate structured questions via Gemini API from extracted PDF text.
 */
export async function generateQuestionsWithGemini({ text, counts, difficulty = 'sedang', topic = '', apiKey }) {
  const nPg = clampInt(counts?.pg_kompleks ?? 4, 0, 20);
  const nBs = clampInt(counts?.benar_salah ?? 3, 0, 20);
  const nEsai = clampInt(counts?.esai ?? 2, 0, 15);
  const total = nPg + nBs + nEsai;
  if (total === 0) {
    throw new Error('Minimal minta 1 soal untuk dibuat.');
  }

  const trimmedMaterial = text.slice(0, 28000);
  const systemPrompt = `Anda adalah pembuat soal ujian CBT profesional berbahasa Indonesia.
Tugas Anda: membaca teks PDF (bisa berupa materi pelajaran atau daftar soal mentah) lalu menghasilkan tepat:
- ${nPg} soal tipe "pg_kompleks" (Pilihan Ganda Kompleks: 4 opsi A-D, WAJIB memiliki 1 sampai 3 jawaban benar pada correctOptionIds; usahakan minimal 2 jawaban benar agar sesuai format PG Kompleks)
- ${nBs} soal tipe "benar_salah" (Benar/Salah: 2 sampai 4 pernyataan pada statements [{id:"S1", text:"..."}], dan kunci boolean pada correctMap {"S1": true, ...})
- ${nEsai} soal tipe "esai" (Esai uraian: sertakan rubric dan sampleAnswer yang jelas)

Tingkat kesulitan: ${difficulty}.
${topic ? `Fokus topik: ${topic}.` : ''}

ATURAN KETAT OUTPUT JSON:
Kembalikan HANYA objek JSON valid dengan format:
{
  "questions": [
    {
      "type": "pg_kompleks",
      "promptHtml": "<p>Pertanyaan jelas...</p>",
      "points": 10,
      "options": [{"id":"A","text":"..."},{"id":"B","text":"..."},{"id":"C","text":"..."},{"id":"D","text":"..."}],
      "correctOptionIds": ["A", "C"]
    },
    {
      "type": "benar_salah",
      "promptHtml": "<p>Tentukan kebenaran pernyataan berikut...</p>",
      "points": 10,
      "statements": [{"id":"S1","text":"..."},{"id":"S2","text":"..."}],
      "correctMap": {"S1": true, "S2": false}
    },
    {
      "type": "esai",
      "promptHtml": "<p>Jelaskan...</p>",
      "points": 20,
      "rubric": "Kriteria penilaian...",
      "sampleAnswer": "Contoh jawaban ideal..."
    }
  ]
}`;

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: systemPrompt },
            { text: `=== TEKS PDF ===\n${trimmedMaterial}` },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json',
      },
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API gagal (${res.status}): ${errText.slice(0, 200)}`);
  }

  const json = await res.json();
  const rawContent = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const cleanedJson = rawContent.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
  const parsed = JSON.parse(cleanedJson);
  const rawQuestions = Array.isArray(parsed?.questions) ? parsed.questions : [];

  const validQuestions = [];
  const rejectedCount = { count: 0 };
  for (const item of rawQuestions) {
    const v = validateQuestionPayload(item);
    if (v.valid) {
      validQuestions.push({ ...v.questionData, ...v.keyData });
    } else {
      rejectedCount.count++;
    }
  }

  if (validQuestions.length === 0) {
    throw new Error('AI tidak menghasilkan soal yang lolos validasi struktur.');
  }

  return { questions: validQuestions, rejectedCount: rejectedCount.count };
}

/**
 * Main entry point for PDF -> Question Drafts pipeline.
 */
export async function generateQuestionsFromPdf({ buffer, counts, difficulty, topic, apiKey }) {
  const extracted = await extractPdfText(buffer);
  if (!extracted.ok) {
    return extracted;
  }

  // 1. If Gemini API Key is available, generate with AI
  if (apiKey && apiKey.trim().length > 10) {
    try {
      const aiResult = await generateQuestionsWithGemini({
        text: extracted.text,
        counts,
        difficulty,
        topic,
        apiKey: apiKey.trim(),
      });
      return {
        ok: true,
        mode: 'ai',
        numPages: extracted.numPages,
        charCount: extracted.charCount,
        questions: aiResult.questions,
        notice: `Berhasil membuat ${aiResult.questions.length} draf soal menggunakan Gemini AI dari ${extracted.numPages} halaman PDF.`,
      };
    } catch (err) {
      // Fall back gracefully to local structured parser so Admin never hits a dead end
      const parsed = parseStructuredQuestions(extracted.text);
      const fallbackQuestions = parsed.length > 0 ? parsed : buildLocalDraftFromMaterial(extracted.text, counts);
      return {
        ok: true,
        mode: parsed.length > 0 ? 'structured_parser' : 'local_draft',
        numPages: extracted.numPages,
        charCount: extracted.charCount,
        questions: fallbackQuestions,
        warning: `Gemini AI tidak dapat dihubungi (${err.message}). Sistem otomatis beralih ke parser lokal — silakan tinjau dan edit draf sebelum disimpan.`,
      };
    }
  }

  // 2. Without Gemini API Key: try deterministic structured exam parser first
  const structured = parseStructuredQuestions(extracted.text);
  if (structured.length > 0) {
    return {
      ok: true,
      mode: 'structured_parser',
      numPages: extracted.numPages,
      charCount: extracted.charCount,
      questions: structured,
      notice: `Terdeteksi ${structured.length} soal terstruktur langsung dari PDF (tanpa AI). Silakan tinjau sebelum disimpan.`,
    };
  }

  // 3. Raw study material without Gemini API Key -> build clean editable local drafts + tip
  const drafts = buildLocalDraftFromMaterial(extracted.text, counts);
  return {
    ok: true,
    mode: 'local_draft',
    numPages: extracted.numPages,
    charCount: extracted.charCount,
    questions: drafts,
    notice: `Teks PDF berhasil dibaca (${extracted.numPages} halaman, ${extracted.charCount} karakter) dan disusun menjadi ${drafts.length} draf awal. Tambahkan Gemini API Key di kolom opsional untuk generasi soal AI yang lebih mendalam.`,
  };
}

/**
 * Grade an essay answer using Gemini AI (if key available) or rubric keyword overlap fallback.
 */
export async function gradeEssayAnswer({ promptHtml, rubric, sampleAnswer, studentAnswer, maxPoints, apiKey }) {
  const maxPts = Number(maxPoints) > 0 ? Number(maxPoints) : 20;
  const cleanAnswer = sanitizePlainText(studentAnswer || '', 12000);
  if (!cleanAnswer) {
    return {
      score: 0,
      maxScore: maxPts,
      feedback: 'Siswa tidak mengisi jawaban esai.',
      mode: 'auto_empty',
    };
  }

  if (apiKey && apiKey.trim().length > 10) {
    try {
      const plainPrompt = String(promptHtml || '').replace(/<[^>]+>/g, ' ').trim();
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Anda adalah penilai esai objektif berbahasa Indonesia.
Berikan skor antara 0 sampai ${maxPts} (angka desimal diperbolehkan) dan umpan balik singkat (maks 2 kalimat).
Kembalikan HANYA JSON: {"score": number, "feedback": "string"}

Soal: ${plainPrompt}
Rubrik/Kunci: ${rubric || sampleAnswer || 'Ketepatan konsep dan kejelasan penjelasan'}
Jawaban Siswa: ${cleanAnswer}`,
                },
              ],
            },
          ],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) {
        const json = await res.json();
        const txt = (json?.candidates?.[0]?.content?.parts?.[0]?.text || '')
          .replace(/^```json\s*/i, '')
          .replace(/```\s*$/i, '')
          .trim();
        const parsed = JSON.parse(txt);
        const rawScore = Number(parsed?.score);
        if (Number.isFinite(rawScore)) {
          return {
            score: Math.round(Math.max(0, Math.min(maxPts, rawScore)) * 100) / 100,
            maxScore: maxPts,
            feedback: sanitizePlainText(String(parsed?.feedback || 'Dinilai oleh AI.'), 500),
            mode: 'ai',
          };
        }
      }
    } catch {
      // Fall through to rubric heuristic
    }
  }

  // Deterministic rubric keyword overlap heuristic
  const refText = `${rubric || ''} ${sampleAnswer || ''}`.toLowerCase();
  const refWords = [...new Set(refText.split(/[^a-z0-9]+/i).filter((w) => w.length >= 4))];
  const ansLower = cleanAnswer.toLowerCase();
  let score = 0;
  if (refWords.length > 0) {
    const matched = refWords.filter((w) => ansLower.includes(w)).length;
    const ratio = Math.min(1, matched / Math.max(3, Math.ceil(refWords.length * 0.55)));
    score = Math.round(ratio * maxPts * 100) / 100;
  } else {
    const wordCount = cleanAnswer.split(/\s+/).filter(Boolean).length;
    score = Math.round(Math.min(1, wordCount / 25) * maxPts * 0.8 * 100) / 100;
  }

  return {
    score,
    maxScore: maxPts,
    feedback: 'Estimasi otomatis berdasarkan kesesuaian rubrik — silakan verifikasi Admin.',
    mode: 'rubric_heuristic',
  };
}

function clampInt(val, min, max) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function extractKeyword(sentence) {
  const stop = new Set([
    'yang', 'dengan', 'untuk', 'pada', 'dari', 'dalam', 'adalah', 'bahwa',
    'atau', 'akan', 'dapat', 'tidak', 'juga', 'oleh', 'sebagai', 'sebuah',
    'karena', 'sehingga', 'merupakan', 'tersebut', 'secara', 'lebih', 'hanya',
  ]);
  const words = sentence
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 5 && !stop.has(w.toLowerCase()));
  return words.slice(0, 3).join(' ') || 'materi utama';
}
