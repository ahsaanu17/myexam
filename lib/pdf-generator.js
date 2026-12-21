import { getDocumentProxy } from 'unpdf';
import { validateQuestionPayload, sanitizePlainText } from './scoring.js';

/**
 * Normalize common PDF font ligature extraction artifacts (e.g. "Personi fi kasi" -> "Personifikasi").
 */
function normalizePdfTextArtifacts(raw) {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/([a-zA-Z])-\s+(fi|fl)\b/g, '$1-$2')
    .replace(/([a-zA-Z])\s+(fi|fl)\s+([a-zA-Z])/g, '$1$2$3')
    .replace(/\bfi\s+(le|nis|skal)\b/gi, 'fi$1')
    .replace(/([a-zA-Z])\s+(ṣ|ś)\s+([a-zA-Zāīū])/g, '$1$2$3')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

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

    const rawText = normalizePdfTextArtifacts(allPageTexts.join('\n\n'));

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
 * Deterministic parser for structured Indonesian exam PDFs.
 * Supports:
 * - Reading passages: "Teks N: <Title> (untuk soal X–Y)" automatically attached to questions X..Y
 * - Numbered items "1. ..." with options A–H (including checkbox prefixes like "☐ A.", "[ ] A.")
 * - Multi-key PG Kompleks lines like "Kunci: B, E, F — penjelasan..."
 * - Benar/Salah items with statements & keys
 * - Explicit Essay blocks ("Esai 1. ...", "Acuan kunci / fokus nilai: ...")
 * - Automatically stops before trailing "Daftar Kunci Jawaban" teacher summary tables.
 */
export function parseStructuredQuestions(fullText) {
  const text = normalizePdfTextArtifacts(fullText);

  // Split off trailing teacher answer-key summary if present (extract sample essay answers if any)
  const summaryIdx = text.search(/\nDaftar Kunci Jawaban(?:\s|&|$)/i);
  const bodyText = summaryIdx > 0 ? text.slice(0, summaryIdx) : text;
  const summaryText = summaryIdx > 0 ? text.slice(summaryIdx) : '';

  // Extract optional sample answers from summary ("Esai 1 ... Contoh tulisan/jawaban: ...")
  const essaySamples = new Map();
  if (summaryText) {
    const sampleMatches = summaryText.matchAll(
      /Esai\s+(\d+)[\s\S]*?Contoh\s+(?:tulisan|jawaban):\s*([\s\S]*?)(?=\nEsai\s+\d+\s*[—.-]|$)/gi
    );
    for (const m of sampleMatches) {
      essaySamples.set(Number(m[1]), m[2].replace(/\s+/g, ' ').trim());
    }
  }

  // Pass 1: Walk line by line to collect reading passages, numbered questions, and Esai blocks
  const rawLines = bodyText.split('\n').map((l) => l.trim()).filter(Boolean);
  const passagesByQuestionNum = new Map();
  const questionEntries = [];
  const essayEntries = [];

  let mode = 'preamble'; // preamble | passage | question | essay
  let currentPassage = null; // { title, start, end, lines[] }
  let currentQ = null; // { num, passage, lines[] }
  let currentEssay = null; // { num, title, lines[] }

  const flushPassage = () => {
    if (!currentPassage) return;
    const body = currentPassage.lines.join(' ').replace(/\s+/g, ' ').trim();
    if (body && currentPassage.start && currentPassage.end) {
      for (let n = currentPassage.start; n <= currentPassage.end; n++) {
        passagesByQuestionNum.set(n, { title: currentPassage.title, body });
      }
    }
    currentPassage = null;
  };

  const flushQ = () => {
    if (currentQ) {
      questionEntries.push(currentQ);
      currentQ = null;
    }
  };

  const flushEssay = () => {
    if (currentEssay) {
      essayEntries.push(currentEssay);
      currentEssay = null;
    }
  };

  for (const line of rawLines) {
    // Section header like "I. Bahasa Konotatif..." or "IV. Soal Benar / Salah..."
    // Clear active passage mappings so later sections (e.g. Benar/Salah 1..10) don't inherit earlier passages.
    if (/^(I|II|III|IV|V|VI|VII|VIII|IX|X)\.\s+/.test(line)) {
      flushPassage();
      flushQ();
      flushEssay();
      passagesByQuestionNum.clear();
      mode = 'preamble';
      continue;
    }

    // Reading passage header: "Teks 1: Menunggu Hujan Reda (untuk soal 1–3)"
    const passageMatch = line.match(
      /^Teks\s+\d+\s*:\s*(.+?)\s*\(untuk\s+soal\s+(\d+)\s*[–-]\s*(\d+)\)\s*$/i
    );
    if (passageMatch) {
      flushPassage();
      flushQ();
      flushEssay();
      currentPassage = {
        title: line.replace(/\s*\(untuk\s+soal.*$/i, '').trim(),
        start: Number(passageMatch[2]),
        end: Number(passageMatch[3]),
        lines: [],
      };
      mode = 'passage';
      continue;
    }

    // Explicit Esai item: "Esai 1. Menyulap Catatan Datar..."
    const essayMatch = line.match(/^Esai\s+(\d+)[.)]\s*(.+)$/i);
    if (essayMatch) {
      flushPassage();
      flushQ();
      flushEssay();
      currentEssay = {
        num: Number(essayMatch[1]),
        title: essayMatch[2].trim(),
        lines: [],
      };
      mode = 'essay';
      continue;
    }

    // Numbered question start: "1. ..." (only if not inside an essay body)
    const qMatch = mode !== 'essay' ? line.match(/^(\d{1,3})[.)]\s+(.+)$/) : null;
    if (qMatch) {
      flushPassage();
      flushQ();
      const qNum = Number(qMatch[1]);
      currentQ = {
        num: qNum,
        passage: passagesByQuestionNum.get(qNum) || null,
        lines: [qMatch[2].trim()],
      };
      mode = 'question';
      continue;
    }

    if (mode === 'passage' && currentPassage) {
      currentPassage.lines.push(line);
    } else if (mode === 'question' && currentQ) {
      currentQ.lines.push(line);
    } else if (mode === 'essay' && currentEssay) {
      currentEssay.lines.push(line);
    }
  }
  flushPassage();
  flushQ();
  flushEssay();

  const results = [];

  // Process numbered questions (PG Kompleks / Benar-Salah / inline Esai)
  for (const entry of questionEntries) {
    const passage = entry.passage || null;
    const passageHtml = passage
      ? `<blockquote><p><strong>${escapeHtml(passage.title)}</strong></p><p>${escapeHtml(passage.body).replace(/\n/g, '<br/>')}</p></blockquote>`
      : '';

    // Separate key/explanation lines from question/option lines
    let keyLines = [];
    let collectingKey = false;
    const contentLines = [];

    for (const line of entry.lines) {
      if (/^(kunci|jawaban|key|rubrik|acuan kunci|acuan nilai)\s*[:=-]/i.test(line)) {
        collectingKey = true;
        keyLines.push(line);
      } else if (collectingKey) {
        keyLines.push(line);
      } else {
        contentLines.push(line);
      }
    }

    const keyLine = keyLines.join(' ').trim();

    // Parse lettered options A–H (supporting optional checkbox/bullet prefix like "☐ A.", "[ ] A.")
    const optionMatches = [];
    const promptLines = [];
    let inOptions = false;

    for (const line of contentLines) {
      const optMatch = line.match(/^(?:[☐□☑✓•*-]|\[\s*\])?\s*([A-Ha-h])[.)]\s+(.+)$/);
      if (optMatch) {
        inOptions = true;
        optionMatches.push({ id: optMatch[1].toUpperCase(), text: optMatch[2].trim() });
      } else if (!inOptions) {
        promptLines.push(line);
      } else if (optionMatches.length > 0) {
        optionMatches[optionMatches.length - 1].text += ' ' + line;
      }
    }

    const promptText = promptLines.join(' ').trim();
    if (!promptText) continue;

    // Case 1: Pilihan Ganda Kompleks
    if (optionMatches.length >= 2) {
      const keyValRaw = keyLine.replace(/^(kunci|jawaban|key)\s*[:=-]\s*/i, '').trim();
      // Only take answer letters BEFORE explanation separator (em-dash "—", en-dash "–", " - ", "(")
      const keyHead = keyValRaw.split(/\s*(?:—|–|\s-\s|\()\s*/)[0] || keyValRaw;
      const foundKeys = (keyHead.match(/\b[A-Ha-h]\b/g) || []).map((k) => k.toUpperCase());
      const validIds = new Set(optionMatches.map((o) => o.id));
      const correctOptionIds = [...new Set(foundKeys.filter((k) => validIds.has(k)))];
      if (correctOptionIds.length === 0) {
        correctOptionIds.push(optionMatches[0].id);
      }
      const candidate = {
        type: 'pg_kompleks',
        promptHtml: `${passageHtml}<p>${escapeHtml(promptText)}</p>`,
        points: 10,
        options: optionMatches,
        correctOptionIds,
      };
      const v = validateQuestionPayload(candidate);
      if (v.valid) results.push({ ...v.questionData, ...v.keyData });
      continue;
    }

    // Case 2: Benar / Salah
    const combinedRaw = entry.lines.join('\n');
    if (
      /(\[?\s*benar\s*\/\s*salah\s*\]?|\bbenar atau salah\b|[☐□]\s*benar\s*[☐□]\s*salah)/i.test(combinedRaw) ||
      /^(kunci|jawaban)\s*[:=-]\s*(benar|salah|true|false)/i.test(keyLine)
    ) {
      // Strip printed checkbox/fill-in answer lines like "☐ Benar ☐ Salah | Perbaikan (jika Salah): ....."
      const cleanBsLines = contentLines.filter(
        (l) =>
          !/^(?:[☐□]|\[\s*\])\s*benar\s*(?:[☐□]|\[\s*\])\s*salah/i.test(l) &&
          !/^perbaikan\s*\(jika\s+salah\)/i.test(l)
      );
      const stmtMatches = cleanBsLines.filter((l) => /^[-•*]\s+/.test(l));
      const cleanPromptText = cleanBsLines.join(' ').trim() || promptText;
      const statements =
        stmtMatches.length > 0
          ? stmtMatches.map((s, idx) => ({
              id: `S${idx + 1}`,
              text: s.replace(/^[-•*]\s+/, '').trim(),
            }))
          : [
              {
                id: 'S1',
                text: cleanPromptText.replace(/\[?\s*benar\s*\/\s*salah\s*\]?:?/i, '').trim() || cleanPromptText,
              },
            ];

      const keyHead = keyLine.replace(/^(kunci|jawaban|key)\s*[:=-]\s*/i, '').split(/\s*(?:—|–|\s-\s)\s*/)[0] || keyLine;
      const keyTokens = (keyHead.match(/\b(benar|salah|true|false|b|s)\b/gi) || []).map((t) =>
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
            ? `${passageHtml}<p>${escapeHtml(cleanBsLines[0] || 'Tentukan pernyataan berikut Benar atau Salah.')}</p>`
            : `${passageHtml}<p>Tentukan apakah pernyataan berikut <strong>Benar</strong> atau <strong>Salah</strong>.</p>`,
        points: 10,
        statements,
        correctMap,
      };
      const v = validateQuestionPayload(candidate);
      if (v.valid) results.push({ ...v.questionData, ...v.keyData });
      continue;
    }

    // Case 3: Numbered Esai
    const rubric = keyLine.replace(/^(kunci|jawaban|rubrik|acuan nilai|acuan kunci(?:\s*\/\s*fokus nilai)?)\s*[:=-]\s*/i, '').trim();
    const candidate = {
      type: 'esai',
      promptHtml: `${passageHtml}<p>${escapeHtml(promptText)}</p>`,
      points: 20,
      rubric: rubric || 'Dinilai berdasarkan ketepatan konsep, kelengkapan alasan, dan kejelasan penjelasan.',
      sampleAnswer: rubric || '',
    };
    const v = validateQuestionPayload(candidate);
    if (v.valid) results.push({ ...v.questionData, ...v.keyData });
  }

  // Process explicit "Esai N." blocks
  for (const es of essayEntries) {
    const promptParts = [];
    const rubricParts = [];
    let inRubric = false;
    for (const line of es.lines) {
      if (/^(acuan kunci|acuan nilai|rubrik|kunci|fokus nilai)/i.test(line)) {
        inRubric = true;
        rubricParts.push(
          line.replace(/^(acuan kunci(?:\s*\/\s*fokus nilai)?|acuan nilai|rubrik|kunci|fokus nilai)\s*[:=-]\s*/i, '').trim()
        );
      } else if (inRubric) {
        rubricParts.push(line);
      } else {
        promptParts.push(line);
      }
    }
    const promptBody = promptParts.join(' ').trim();
    const rubricText = rubricParts.join(' ').trim();
    const sample = essaySamples.get(es.num) || rubricText;
    const candidate = {
      type: 'esai',
      promptHtml: `<p><strong>Esai ${es.num}: ${escapeHtml(es.title)}</strong></p><p>${escapeHtml(promptBody)}</p>`,
      points: 20,
      rubric: rubricText || 'Dinilai berdasarkan ketepatan konsep, kelengkapan alasan, dan kerapian bahasa.',
      sampleAnswer: sample,
    };
    const v = validateQuestionPayload(candidate);
    if (v.valid) results.push({ ...v.questionData, ...v.keyData });
  }

  return results;
}

/**
 * Fallback local draft generator from raw study material text when Gemini API key is not configured.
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
- ${nPg} soal tipe "pg_kompleks" (Pilihan Ganda Kompleks: 4-6 opsi, WAJIB memiliki 1 sampai 3 jawaban benar pada correctOptionIds)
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

  // If PDF already contains structured exam questions AND no AI key was explicitly provided (or structured matches well):
  const structured = parseStructuredQuestions(extracted.text);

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
      const fallbackQuestions = structured.length > 0 ? structured : buildLocalDraftFromMaterial(extracted.text, counts);
      return {
        ok: true,
        mode: structured.length > 0 ? 'structured_parser' : 'local_draft',
        numPages: extracted.numPages,
        charCount: extracted.charCount,
        questions: fallbackQuestions,
        warning: `Gemini AI tidak dapat dihubungi (${err.message}). Sistem otomatis beralih ke parser lokal — silakan tinjau dan edit draf sebelum disimpan.`,
      };
    }
  }

  if (structured.length > 0) {
    return {
      ok: true,
      mode: 'structured_parser',
      numPages: extracted.numPages,
      charCount: extracted.charCount,
      questions: structured,
      notice: `Terdeteksi ${structured.length} soal terstruktur langsung dari PDF (termasuk bacaan teks, opsi A–F, kunci jawaban, dan esai). Silakan tinjau sebelum disimpan.`,
    };
  }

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
