import sanitizeHtml from 'sanitize-html';

/**
 * Sanitize rich question HTML or plain text against XSS.
 */
export function sanitizeRichHtml(input) {
  if (typeof input !== 'string') return '';
  const cleaned = sanitizeHtml(input, {
    allowedTags: [
      'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup',
      'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'h2', 'h3', 'h4',
      'img', 'a', 'span', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    ],
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
      img: ['src', 'alt'],
      '*': ['class'],
    },
    allowedSchemes: ['https', 'http'],
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: {
          ...attribs,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      }),
      img: (tagName, attribs) => {
        const src = String(attribs.src || '');
        if (/^\/api\/images\/[a-zA-Z0-9_-]{6,80}$/.test(src)) {
          return { tagName, attribs: { src, alt: String(attribs.alt || 'Gambar soal').slice(0, 120) } };
        }
        return { tagName: 'span', attribs: {}, text: '' };
      },
    },
  });
  return cleaned.trim();
}

export function sanitizePlainText(input, maxLength = 4000) {
  if (typeof input !== 'string') return '';
  return input.replace(/\r\n/g, '\n').trim().slice(0, maxLength);
}

/**
 * Normalize a person's full name to Title Case (kapital di setiap kata),
 * collapsing extra whitespace and handling hyphenated/apostrophe names cleanly.
 */
export function toTitleCaseName(input, maxLength = 120) {
  const cleaned = sanitizePlainText(input, maxLength).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned
    .toLocaleLowerCase('id-ID')
    .replace(/(^|[\s\-'])(\p{L})/gu, (_m, sep, ch) => sep + ch.toLocaleUpperCase('id-ID'));
}

export function round2(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/**
 * Deterministic Fisher-Yates shuffle based on string seed (FNV-1a + Mulberry32).
 */
export function shuffleDeterministic(items, seedStr) {
  const arr = [...items];
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Grade Pilihan Ganda Kompleks (multi-select checkboxes).
 * - All-or-nothing mode: exact set equality earns maxPoints, else 0.
 * - Proportional mode (default):
 *   - 2 of 3 correct (0 wrong) -> 2/3 * maxPoints
 *   - 1 of 2 correct (0 wrong) -> 1/2 * maxPoints
 *   - Wrong choices reduce score proportionally: max(0, (correctSelected - wrongSelected) / totalCorrect) * maxPoints
 *   - Anti-check-all guard: if totalOptions > totalCorrect and student checks EVERY option, score is 0.
 */
export function gradePgKompleks(
  selectedIds,
  correctIds,
  maxPoints = 10,
  partialScoring = true,
  totalOptions = 0
) {
  const points = Number(maxPoints) > 0 ? Number(maxPoints) : 0;
  const correctSet = new Set(Array.isArray(correctIds) ? correctIds.map(String) : []);
  if (points === 0 || correctSet.size === 0) return 0;

  const selectedSet = new Set(Array.isArray(selectedIds) ? selectedIds.map(String) : []);
  if (selectedSet.size === 0) return 0;

  let correctSelected = 0;
  let wrongSelected = 0;
  for (const id of selectedSet) {
    if (correctSet.has(id)) correctSelected++;
    else wrongSelected++;
  }

  if (!partialScoring) {
    return correctSelected === correctSet.size && wrongSelected === 0 ? round2(points) : 0;
  }

  // Prevent gaming by checking every single option when distractors exist
  if (totalOptions > correctSet.size && selectedSet.size >= totalOptions) {
    return 0;
  }

  const ratio = Math.max(0, (correctSelected - wrongSelected) / correctSet.size);
  return round2(ratio * points);
}

/**
 * Grade Benar / Salah (supports 1 statement or N statements).
 * - All-or-nothing mode: every statement matches -> maxPoints, else 0.
 * - Partial mode: (matchedCount / totalStatements) * maxPoints.
 */
export function gradeBenarSalah(answerMap, correctMap, maxPoints = 10, partialScoring = true) {
  const points = Number(maxPoints) > 0 ? Number(maxPoints) : 0;
  if (points === 0 || !correctMap || typeof correctMap !== 'object') return 0;

  const keys = Object.keys(correctMap);
  if (keys.length === 0) return 0;

  const studentMap = answerMap && typeof answerMap === 'object' ? answerMap : {};
  let matched = 0;
  for (const stmtId of keys) {
    if (typeof studentMap[stmtId] === 'boolean' && studentMap[stmtId] === Boolean(correctMap[stmtId])) {
      matched++;
    }
  }

  if (!partialScoring) {
    return matched === keys.length ? round2(points) : 0;
  }

  return round2((matched / keys.length) * points);
}

/**
 * Check if a student has provided a non-empty answer for a question.
 */
export function isQuestionAnswered(question, answer) {
  if (!question || answer === undefined || answer === null) return false;
  if (question.type === 'pg_kompleks') {
    return Array.isArray(answer) && answer.length > 0;
  }
  if (question.type === 'benar_salah') {
    if (typeof answer !== 'object' || Array.isArray(answer)) return false;
    const stmtIds = (question.statements || []).map((s) => s.id);
    if (stmtIds.length === 0) return Object.values(answer).some((v) => typeof v === 'boolean');
    return stmtIds.every((id) => typeof answer[id] === 'boolean');
  }
  if (question.type === 'esai') {
    return typeof answer === 'string' && answer.trim().length > 0;
  }
  return false;
}

/**
 * Sanitize and normalize a student's incoming answers map against valid question IDs.
 */
export function sanitizeStudentAnswers(rawAnswers, questionsById) {
  const clean = {};
  if (!rawAnswers || typeof rawAnswers !== 'object') return clean;

  for (const [qId, val] of Object.entries(rawAnswers)) {
    const q = questionsById.get(qId);
    if (!q) continue;

    if (q.type === 'pg_kompleks') {
      const validOptIds = new Set((q.options || []).map((o) => String(o.id)));
      const arr = Array.isArray(val) ? val.map(String).filter((id) => validOptIds.has(id)) : [];
      clean[qId] = [...new Set(arr)];
    } else if (q.type === 'benar_salah') {
      const validStmtIds = new Set((q.statements || []).map((s) => String(s.id)));
      const obj = {};
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        for (const [stmtId, boolVal] of Object.entries(val)) {
          if (validStmtIds.has(String(stmtId)) && typeof boolVal === 'boolean') {
            obj[String(stmtId)] = boolVal;
          }
        }
        if (typeof val._reason === 'string') {
          obj._reason = sanitizePlainText(val._reason, 4000);
        }
      }
      clean[qId] = obj;
    } else if (q.type === 'esai') {
      clean[qId] = sanitizePlainText(typeof val === 'string' ? val : '', 12000);
    }
  }
  return clean;
}

/**
 * Compute total point weight of a single question (including Benar/Salah reasonPoints if enabled).
 */
export function getQuestionTotalPoints(q) {
  if (!q) return 0;
  const base = Number(q.points) > 0 ? Number(q.points) : 0;
  const reason =
    q.type === 'benar_salah' && Number(q.reasonPoints) > 0 ? Number(q.reasonPoints) : 0;
  return round2(base + reason);
}

/**
 * Compute full score breakdown for an attempt.
 * Safe against zero questions, skipped answers, and partially graded essays/reasons.
 */
export function computeAttemptScore({
  questions = [],
  keysById = new Map(),
  answers = {},
  essayGrades = {},
  partialScoring = true,
}) {
  let autoScore = 0;
  let autoMaxScore = 0;
  let essayScore = 0;
  let essayMaxScore = 0;
  let essayCount = 0;
  let gradedEssayCount = 0;
  let answeredCount = 0;
  const questionBreakdown = {};

  for (const q of questions) {
    const pts = Number(q.points) > 0 ? Number(q.points) : 0;
    const key = keysById.get(q.id) || {};
    const ans = answers[q.id];

    if (isQuestionAnswered(q, ans)) answeredCount++;

    if (q.type === 'pg_kompleks') {
      autoMaxScore += pts;
      const totalOptions = Array.isArray(q.options) ? q.options.length : 0;
      const correctSet = new Set(Array.isArray(key.correctOptionIds) ? key.correctOptionIds.map(String) : []);
      const selectedSet = new Set(Array.isArray(ans) ? ans.map(String) : []);
      let correctSelected = 0;
      let wrongSelected = 0;
      for (const id of selectedSet) {
        if (correctSet.has(id)) correctSelected++;
        else wrongSelected++;
      }
      const earned = gradePgKompleks(ans, key.correctOptionIds, pts, partialScoring, totalOptions);
      autoScore += earned;
      questionBreakdown[q.id] = {
        type: q.type,
        earned,
        maxPoints: pts,
        correctSelected,
        wrongSelected,
        totalCorrect: correctSet.size,
      };
    } else if (q.type === 'benar_salah') {
      autoMaxScore += pts;
      const earned = gradeBenarSalah(ans, key.correctMap, pts, partialScoring);
      autoScore += earned;

      const reasonPts = Number(q.reasonPoints) > 0 ? Number(q.reasonPoints) : 0;
      if (reasonPts > 0) {
        essayCount++;
        essayMaxScore += reasonPts;
        const g = essayGrades && essayGrades[q.id];
        if (g && Number.isFinite(Number(g.score))) {
          gradedEssayCount++;
          const clamped = round2(Math.max(0, Math.min(reasonPts, Number(g.score))));
          essayScore += clamped;
          questionBreakdown[q.id] = {
            type: q.type,
            earned,
            maxPoints: pts,
            reasonScore: clamped,
            reasonMaxPoints: reasonPts,
            reasonGraded: true,
          };
        } else {
          questionBreakdown[q.id] = {
            type: q.type,
            earned,
            maxPoints: pts,
            reasonScore: 0,
            reasonMaxPoints: reasonPts,
            reasonGraded: false,
          };
        }
      } else {
        questionBreakdown[q.id] = { type: q.type, earned, maxPoints: pts };
      }
    } else if (q.type === 'esai') {
      essayCount++;
      essayMaxScore += pts;
      const g = essayGrades && essayGrades[q.id];
      if (g && Number.isFinite(Number(g.score))) {
        gradedEssayCount++;
        const clamped = Math.max(0, Math.min(pts, Number(g.score)));
        essayScore += clamped;
        questionBreakdown[q.id] = {
          type: q.type,
          earned: round2(clamped),
          maxPoints: pts,
          graded: true,
        };
      } else {
        questionBreakdown[q.id] = {
          type: q.type,
          earned: 0,
          maxPoints: pts,
          graded: false,
        };
      }
    }
  }

  const maxScore = round2(autoMaxScore + essayMaxScore);
  const rawEarned = round2(autoScore + essayScore);
  const finalScore = maxScore > 0 ? round2((rawEarned / maxScore) * 100) : 0;
  const essayGraded = essayCount === 0 || gradedEssayCount === essayCount;

  return {
    autoScore: round2(autoScore),
    autoMaxScore: round2(autoMaxScore),
    essayScore: round2(essayScore),
    essayMaxScore: round2(essayMaxScore),
    maxScore,
    finalScore,
    essayGraded,
    essayCount,
    gradedEssayCount,
    answeredCount,
    totalQuestions: questions.length,
    questionBreakdown,
  };
}

/**
 * Validate a question payload (for both manual CRUD and AI/PDF draft import).
 */
export function validateQuestionPayload(payload) {
  const errors = [];
  const type = payload?.type;
  if (!['pg_kompleks', 'benar_salah', 'esai'].includes(type)) {
    errors.push('Tipe soal harus pg_kompleks, benar_salah, atau esai.');
  }

  const promptHtml = sanitizeRichHtml(String(payload?.promptHtml || payload?.prompt || ''));
  const plainPrompt = promptHtml.replace(/<[^>]+>/g, '').trim();
  if (!plainPrompt && !payload?.imageId && !promptHtml.includes('<img')) {
    errors.push('Teks atau gambar pertanyaan wajib diisi.');
  }

  const points = Number(payload?.points ?? 10);
  if (!Number.isFinite(points) || points <= 0 || points > 100) {
    errors.push('Bobot poin harus antara 0.5 sampai 100.');
  }

  let options = [];
  let correctOptionIds = [];
  let statements = [];
  let correctMap = {};
  let rubric = '';
  let sampleAnswer = '';
  let requireReason = false;
  let reasonPoints = 0;
  let reasonRubric = '';
  let reasonSampleAnswer = '';

  if (type === 'pg_kompleks') {
    const rawOpts = Array.isArray(payload?.options) ? payload.options : [];
    options = rawOpts
      .map((o, idx) => ({
        id: String(o?.id || String.fromCharCode(65 + idx)).trim(),
        text: sanitizePlainText(String(o?.text || ''), 1000),
      }))
      .filter((o) => o.id && o.text);

    if (options.length < 2) {
      errors.push('Pilihan Ganda Kompleks minimal memiliki 2 opsi jawaban.');
    }

    const optIdSet = new Set(options.map((o) => o.id));
    correctOptionIds = [
      ...new Set(
        (Array.isArray(payload?.correctOptionIds) ? payload.correctOptionIds : [])
          .map(String)
          .filter((id) => optIdSet.has(id))
      ),
    ];
    if (correctOptionIds.length < 1) {
      errors.push('Pilihan Ganda Kompleks wajib memiliki minimal 1 kunci jawaban benar.');
    }
  } else if (type === 'benar_salah') {
    const rawStmts = Array.isArray(payload?.statements) ? payload.statements : [];
    statements = rawStmts
      .map((s, idx) => ({
        id: String(s?.id || `S${idx + 1}`).trim(),
        text: sanitizePlainText(String(s?.text || ''), 1000),
      }))
      .filter((s) => s.id && s.text);

    if (statements.length < 1) {
      errors.push('Soal Benar/Salah minimal memiliki 1 pernyataan.');
    }

    const rawMap = payload?.correctMap && typeof payload.correctMap === 'object' ? payload.correctMap : {};
    for (const st of statements) {
      if (typeof rawMap[st.id] !== 'boolean') {
        errors.push(`Kunci Benar/Salah untuk pernyataan ${st.id} wajib dipilih.`);
      } else {
        correctMap[st.id] = rawMap[st.id];
      }
    }

    const rawReasonPts = Number(payload?.reasonPoints ?? 0);
    if (!Number.isFinite(rawReasonPts) || rawReasonPts < 0 || rawReasonPts > 100) {
      errors.push('Poin alasan Benar/Salah harus antara 0 sampai 100.');
    } else {
      reasonPoints = round2(rawReasonPts);
    }
    requireReason = Boolean(payload?.requireReason) || reasonPoints > 0;
    if (!requireReason) {
      reasonPoints = 0;
    }
    reasonRubric = sanitizePlainText(String(payload?.reasonRubric || ''), 2000);
    reasonSampleAnswer = sanitizePlainText(String(payload?.reasonSampleAnswer || reasonRubric || ''), 2000);
  } else if (type === 'esai') {
    rubric = sanitizePlainText(String(payload?.rubric || ''), 4000);
    sampleAnswer = sanitizePlainText(String(payload?.sampleAnswer || rubric || ''), 4000);
  }

  return {
    valid: errors.length === 0,
    errors,
    questionData: {
      type,
      promptHtml,
      imageId: payload?.imageId ? String(payload.imageId) : '',
      points: round2(points),
      options,
      statements,
      rubric,
      requireReason,
      reasonPoints,
      reasonRubric,
    },
    keyData: {
      type,
      correctOptionIds,
      correctMap,
      sampleAnswer,
      reasonSampleAnswer,
    },
  };
}
