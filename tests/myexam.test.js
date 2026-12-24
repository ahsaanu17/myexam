import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import PDFDocument from 'pdfkit';
import {
  computeAttemptScore,
  getQuestionTotalPoints,
  gradeBenarSalah,
  gradePgKompleks,
  sanitizeRichHtml,
  shuffleDeterministic,
  toTitleCaseName,
  validateQuestionPayload,
} from '../lib/scoring.js';
import {
  autoAssignPointsTo100,
  extractPdfText,
  generateQuestionsFromPdf,
  parseStructuredQuestions,
} from '../lib/pdf-generator.js';
import { generateCsvReport, generatePdfReport } from '../lib/report-export.js';
import { createMemoryStore } from '../lib/store.js';
import { createApp } from '../server.js';

function makePdfBuffer(lines) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument();
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    for (const line of lines) {
      doc.text(line);
    }
    doc.end();
  });
}

// ==================== 1. SCORING & SECURITY UNIT TESTS ====================
test('gradePgKompleks handles exact, proportional (2/3, 1/2), anti-check-all, and zero keys safely', () => {
  // Exact match
  assert.equal(gradePgKompleks(['A', 'C'], ['A', 'C'], 10, true, 4), 10);
  assert.equal(gradePgKompleks(['A', 'C'], ['A', 'C'], 10, false, 4), 10);
  // 2 correct keys, student picks 1 right -> 1/2 (half points)
  assert.equal(gradePgKompleks(['A'], ['A', 'C'], 10, true, 4), 5);
  assert.equal(gradePgKompleks(['A'], ['A', 'C'], 10, false, 4), 0);
  // 3 correct keys, student picks 2 right -> 2/3 points (6.67 of 10; 20 of 30)
  assert.equal(gradePgKompleks(['A', 'C'], ['A', 'C', 'D'], 10, true, 4), 6.67);
  assert.equal(gradePgKompleks(['A', 'C'], ['A', 'C', 'D'], 30, true, 4), 20);
  // 3 correct keys, student picks 1 right -> 1/3 points (3.33 of 10)
  assert.equal(gradePgKompleks(['A'], ['A', 'C', 'D'], 10, true, 4), 3.33);
  // Anti-gaming: checking ALL 4 options when only 3 are correct -> 0
  assert.equal(gradePgKompleks(['A', 'B', 'C', 'D'], ['A', 'C', 'D'], 10, true, 4), 0);
  assert.equal(gradePgKompleks(['A', 'B', 'C', 'D'], ['A', 'C'], 10, true, 4), 0);
  // 2 correct + 1 wrong on 2-key question -> (2-1)/2 = 50%
  assert.equal(gradePgKompleks(['A', 'C', 'D'], ['A', 'C'], 10, true, 4), 5);
  // Edge cases: empty / zero key
  assert.equal(gradePgKompleks([], ['A'], 10, true, 4), 0);
  assert.equal(gradePgKompleks(['A'], [], 10, true, 4), 0);
});

test('gradeBenarSalah handles single statement, multi-statement, partial and strict modes', () => {
  assert.equal(gradeBenarSalah({ S1: true }, { S1: true }, 10, true), 10);
  assert.equal(gradeBenarSalah({ S1: false }, { S1: true }, 10, true), 0);
  assert.equal(
    gradeBenarSalah({ S1: true, S2: true, S3: false, S4: true }, { S1: true, S2: false, S3: false, S4: true }, 20, true),
    15
  );
  assert.equal(
    gradeBenarSalah({ S1: true, S2: true }, { S1: true, S2: false }, 20, false),
    0
  );
  assert.equal(gradeBenarSalah({}, {}, 10, true), 0);
});

test('computeAttemptScore handles zero questions, mixed types, and ungraded essays safely', () => {
  // Zero questions -> no NaN / division by zero
  const empty = computeAttemptScore({ questions: [], keysById: new Map(), answers: {} });
  assert.equal(empty.finalScore, 0);
  assert.equal(empty.essayGraded, true);

  const questions = [
    { id: 'q1', type: 'pg_kompleks', points: 25, options: [{ id: 'A' }, { id: 'B' }, { id: 'C' }] },
    { id: 'q2', type: 'benar_salah', points: 25, statements: [{ id: 'S1' }, { id: 'S2' }] },
    { id: 'q3', type: 'esai', points: 50 },
  ];
  const keysById = new Map([
    ['q1', { correctOptionIds: ['A', 'C'] }],
    ['q2', { correctMap: { S1: true, S2: false } }],
    ['q3', { sampleAnswer: 'Algoritma binary search' }],
  ]);

  const beforeEssay = computeAttemptScore({
    questions,
    keysById,
    answers: { q1: ['A', 'C'], q2: { S1: true, S2: false }, q3: 'Binary search membagi dua data terurut.' },
    essayGrades: {},
    partialScoring: true,
  });
  assert.equal(beforeEssay.autoScore, 50);
  assert.equal(beforeEssay.essayGraded, false);
  assert.equal(beforeEssay.finalScore, 50);

  const afterEssay = computeAttemptScore({
    questions,
    keysById,
    answers: { q1: ['A', 'C'], q2: { S1: true, S2: false }, q3: 'Binary search membagi dua data terurut.' },
    essayGrades: { q3: { score: 40 } },
    partialScoring: true,
  });
  assert.equal(afterEssay.essayGraded, true);
  assert.equal(afterEssay.essayScore, 40);
  assert.equal(afterEssay.finalScore, 90);
});

test('sanitizeRichHtml blocks XSS scripts and external images while allowing internal /api/images/', () => {
  const dirty = '<p>Halo</p><script>alert(1)</script><img src="https://evil.com/x.png" onerror="alert(2)"><img src="/api/images/abc123456789">';
  const clean = sanitizeRichHtml(dirty);
  assert.ok(!clean.includes('<script'));
  assert.ok(!clean.includes('onerror'));
  assert.ok(!clean.includes('evil.com'));
  assert.ok(clean.includes('/api/images/abc123456789'));
});

test('shuffleDeterministic is reproducible for the same seed', () => {
  const arr = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'];
  assert.deepEqual(shuffleDeterministic(arr, 'exam1:user1'), shuffleDeterministic(arr, 'exam1:user1'));
  assert.equal(shuffleDeterministic(arr, 'exam1:user1').length, arr.length);
});

test('validateQuestionPayload rejects invalid questions across all 3 types', () => {
  assert.equal(validateQuestionPayload({ type: 'pg_kompleks', promptHtml: 'Q', options: [{ id: 'A', text: '1' }], correctOptionIds: ['A'] }).valid, false);
  assert.equal(validateQuestionPayload({ type: 'pg_kompleks', promptHtml: 'Q', options: [{ id: 'A', text: '1' }, { id: 'B', text: '2' }], correctOptionIds: [] }).valid, false);
  assert.equal(validateQuestionPayload({ type: 'benar_salah', promptHtml: 'Q', statements: [{ id: 'S1', text: 'P1' }], correctMap: {} }).valid, false);
  assert.equal(validateQuestionPayload({ type: 'esai', promptHtml: 'Jelaskan OOP', points: 20 }).valid, true);
});

// ==================== 2. PDF IMPORT & REPORT EXPORT TESTS ====================
test('PDF pipeline extracts structured questions and handles empty/scanned PDFs gracefully', async () => {
  const structuredPdf = await makePdfBuffer([
    '1. Pilih semua struktur data linear berikut ini:',
    'A. Array',
    'B. Linked List',
    'C. Binary Tree',
    'D. Stack',
    'Kunci: A, B, D',
    '',
    '2. [Benar/Salah] Tentukan pernyataan berikut:',
    '- HTTP berjalan di atas lapisan aplikasi.',
    '- RAM bersifat non-volatile.',
    'Kunci: Benar, Salah',
    '',
    '3. Jelaskan perbedaan antara proses dan thread pada sistem operasi!',
    'Rubrik: Proses memiliki ruang memori terpisah sedangkan thread berbagi memori.',
  ]);

  const res = await generateQuestionsFromPdf({ buffer: structuredPdf, counts: { pg_kompleks: 2, benar_salah: 1, esai: 1 } });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'structured_parser');
  assert.equal(res.questions.length, 3);
  assert.equal(res.questions[0].type, 'pg_kompleks');
  assert.deepEqual(res.questions[0].correctOptionIds, ['A', 'B', 'D']);
  assert.equal(res.questions[1].type, 'benar_salah');
  assert.deepEqual(res.questions[1].correctMap, { S1: true, S2: false });
  assert.equal(res.questions[2].type, 'esai');

  // Empty / scanned PDF test
  const emptyPdf = await makePdfBuffer(['']);
  const emptyRes = await extractPdfText(emptyPdf);
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.code, 'PDF_NO_TEXT');

  // 6-option checkbox A-F + Teks passage + Esai block test
  const complexPdf = await makePdfBuffer([
    'Teks 1: Menunggu Hujan Reda (untuk soal 1-1)',
    'Langit kembali menumpahkan rindunya sore ini.',
    '1. Pilih semua ungkapan konotatif:',
    '[ ] A. hujan turun deras',
    '[ ] B. Langit menumpahkan rindunya',
    '[ ] C. seragam basah',
    '[ ] D. kursi empuk',
    '[ ] E. buah bibir',
    '[ ] F. tangan kanannya',
    'Kunci: B, D, E - B, D, E kiasan; A, C, F denotatif.',
    'Esai 1. Menyulap Paragraf Bermajas',
    'Tulis ulang paragraf menggunakan minimal 3 majas perbandingan.',
    'Acuan kunci / fokus nilai: Ketepatan majas (50) dan diksi (50).',
  ]);
  const complexRes = await generateQuestionsFromPdf({ buffer: complexPdf });
  assert.equal(complexRes.ok, true);
  assert.equal(complexRes.questions.length, 2);
  assert.equal(complexRes.questions[0].options.length, 6);
  assert.deepEqual(complexRes.questions[0].correctOptionIds, ['B', 'D', 'E']);
  assert.ok(complexRes.questions[0].promptHtml.includes('Teks 1: Menunggu Hujan Reda'));
  assert.equal(complexRes.questions[1].type, 'esai');
  assert.ok(complexRes.questions[1].rubric.includes('Ketepatan majas'));
});

test('CSV and PDF exporters escape formulas and return valid PDF buffer', async () => {
  const rows = [
    {
      studentName: '=CMD|calc',
      studentNis: '202601',
      studentEmail: 'siswa1@test.id',
      examTitle: 'UTS Informatika',
      status: 'submitted',
      autoScore: 45,
      autoMaxScore: 50,
      essayScore: 40,
      essayMaxScore: 50,
      finalScore: 85,
      essayGraded: true,
      tabSwitchCount: 1,
    },
  ];
  const csv = generateCsvReport(rows);
  assert.ok(csv.includes("'=CMD|calc"));
  const pdf = await generatePdfReport({ rows });
  assert.equal(pdf.subarray(0, 5).toString('utf8'), '%PDF-');
});

// ==================== 3. END-TO-END & 30-CONCURRENT-STUDENT LOAD TEST ====================
test('End-to-end API & 30 concurrent students start, auto-save, stale-retry guard, and 90 concurrent idempotent submits', async () => {
  const store = createMemoryStore();
  const fakeVerifyToken = async (token) => {
    if (token === 'admin-token') {
      return { uid: 'admin_1', email: 'nadhifahaisyah99@gmail.com', name: 'Ust Ahsan' };
    }
    const m = token.match(/^student-(\d+)$/);
    if (m) {
      const idx = m[1];
      return { uid: `stu_${idx}`, email: `siswa${idx}@school.id`, name: `Siswa ${idx}` };
    }
    throw new Error('Invalid token');
  };

  const app = createApp({ store, verifyToken: fakeVerifyToken });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const reqJson = async (method, urlPath, token, body) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  try {
    // 1. Admin creates class & imports 30 students via CSV
    const clsRes = await reqJson('POST', '/api/admin/classes', 'admin-token', {
      name: 'Kelas 9A Informatika',
      description: 'Kelas Ujian Serentak 30 Siswa',
    });
    assert.equal(clsRes.status, 201);
    const classId = clsRes.data.classRoom.id;

    const csvLines = ['Nama,Email,NIS'];
    for (let i = 1; i <= 30; i++) {
      csvLines.push(`Siswa ${i},siswa${i}@school.id,NIS${String(i).padStart(3, '0')}`);
    }
    const csvRes = await reqJson('POST', '/api/admin/students/import-csv', 'admin-token', {
      csv: csvLines.join('\n'),
      classId,
    });
    assert.equal(csvRes.status, 200);
    assert.equal(csvRes.data.imported, 30);

    // 2. Admin creates published exam with token & adds all 3 question types
    const examRes = await reqJson('POST', '/api/admin/exams', 'admin-token', {
      title: 'UTS CBT 30 Siswa',
      classIds: [classId],
      durationMinutes: 60,
      startTime: new Date(Date.now() - 60000).toISOString(),
      endTime: new Date(Date.now() + 3600000).toISOString(),
      status: 'published',
      requireToken: true,
      shuffleQuestions: true,
      shuffleOptions: true,
      partialScoring: true,
      showResultToStudent: true,
    });
    assert.equal(examRes.status, 201);
    const examId = examRes.data.exam.id;
    const examToken = examRes.data.exam.token;

    const batchQRes = await reqJson('POST', `/api/admin/exams/${examId}/questions/batch`, 'admin-token', {
      questions: [
        {
          type: 'pg_kompleks',
          promptHtml: '<p>Pilih bahasa pemrograman bertipe statis:</p>',
          points: 30,
          options: [
            { id: 'A', text: 'Go' },
            { id: 'B', text: 'Rust' },
            { id: 'C', text: 'Python' },
            { id: 'D', text: 'JavaScript' },
          ],
          correctOptionIds: ['A', 'B'],
        },
        {
          type: 'benar_salah',
          promptHtml: '<p>Evaluasi pernyataan jaringan komputer:</p>',
          points: 30,
          statements: [
            { id: 'S1', text: 'HTTPS menggunakan enkripsi TLS.' },
            { id: 'S2', text: 'Port standar HTTP adalah 443.' },
          ],
          correctMap: { S1: true, S2: false },
        },
        {
          type: 'esai',
          promptHtml: '<p>Jelaskan fungsi indeks pada basis data!</p>',
          points: 40,
          rubric: 'Mempercepat query pencarian data pada tabel besar.',
        },
      ],
    });
    assert.equal(batchQRes.status, 201);
    assert.equal(batchQRes.data.savedCount, 3);
    const [qPg, qBs, qEsai] = batchQRes.data.questions;

    // 3. Security checks: student blocked from admin API & wrong exam token
    const forbidAdmin = await reqJson('GET', '/api/admin/exams', 'student-1');
    assert.equal(forbidAdmin.status, 403);

    const wrongToken = await reqJson('POST', `/api/student/attempts/${examId}/start`, 'student-1', {
      token: 'WRONG1',
    });
    assert.equal(wrongToken.status, 403);

    // 4. 30 CONCURRENT STUDENTS start exam simultaneously!
    const startPromises = Array.from({ length: 30 }, (_, idx) =>
      reqJson('POST', `/api/student/attempts/${examId}/start`, `student-${idx + 1}`, {
        token: examToken,
      })
    );
    const starts = await Promise.all(startPromises);
    for (const s of starts) {
      assert.equal(s.status, 200);
      assert.equal(s.data.questions.length, 3);
      // Answer keys & rubrics MUST NEVER leak to students
      for (const q of s.data.questions) {
        assert.equal(q.correctOptionIds, undefined);
        assert.equal(q.correctMap, undefined);
        assert.equal(q.rubric, undefined);
        assert.equal(q.sampleAnswer, undefined);
      }
    }

    // 5. 30 CONCURRENT STUDENTS auto-save answers simultaneously (2 waves)
    const nowTs = Date.now();
    const saveWave1 = Array.from({ length: 30 }, (_, idx) => {
      const n = idx + 1;
      return reqJson('PUT', `/api/student/attempts/${examId}/answers`, `student-${n}`, {
        answers: {
          [qPg.id]: n % 2 === 0 ? ['A', 'B'] : ['A'], // even = 30pts, odd = 15pts
          [qBs.id]: { S1: true, S2: false }, // 30pts
          [qEsai.id]: `Jawaban esai siswa ${n}: mempercepat query pencarian data pada tabel.`,
        },
        flaggedIds: [qEsai.id],
        tabSwitchCount: n % 3,
        clientUpdatedAt: nowTs + 2000,
      });
    });
    const saveRes1 = await Promise.all(saveWave1);
    for (const r of saveRes1) {
      assert.equal(r.status, 200);
      assert.equal(r.data.answeredCount, 3);
    }

    // 6. Stale out-of-order network retry MUST NOT overwrite newer answers
    const staleRetry = await reqJson('PUT', `/api/student/attempts/${examId}/answers`, 'student-2', {
      answers: { [qPg.id]: ['C'] },
      clientUpdatedAt: nowTs + 500, // older timestamp!
    });
    assert.equal(staleRetry.status, 200);
    assert.equal(staleRetry.data.staleIgnored, true);

    // 7. 30 CONCURRENT STUDENTS × 3 RAPID SUBMIT CLICKS = 90 CONCURRENT SUBMIT REQUESTS!
    const submitPromises = [];
    for (let i = 1; i <= 30; i++) {
      for (let click = 0; click < 3; click++) {
        submitPromises.push(
          reqJson('POST', `/api/student/attempts/${examId}/submit`, `student-${i}`, {})
        );
      }
    }
    const submitResults = await Promise.all(submitPromises);
    for (const r of submitResults) {
      assert.equal(r.status, 200);
      assert.equal(r.data.ok, true);
      assert.equal(r.data.result.status, 'submitted');
    }

    // Verify student-2 kept exact newer answer ['A','B'] = 30 + 30 = 60 autoScore (stale retry didn't corrupt!)
    const attemptsRes = await reqJson('GET', `/api/admin/attempts?examId=${examId}`, 'admin-token');
    assert.equal(attemptsRes.status, 200);
    assert.equal(attemptsRes.data.attempts.length, 30);
    const stu2 = attemptsRes.data.attempts.find((a) => a.studentUid === 'stu_2');
    assert.equal(stu2.autoScore, 60);
    assert.equal(stu2.essayGraded, false);
    assert.equal(stu2.finalScore, 60);

    // 8. Admin runs server-side batch essay grading across all 30 students
    const batchGradeRes = await reqJson('POST', '/api/admin/attempts/grade-essays-batch', 'admin-token', {
      examId,
    });
    assert.equal(batchGradeRes.status, 200);
    assert.equal(batchGradeRes.data.gradedCount, 30);

    const afterBatch = await reqJson('GET', `/api/admin/attempts?examId=${examId}`, 'admin-token');
    for (const a of afterBatch.data.attempts) {
      assert.equal(a.essayGraded, true);
      assert.ok(a.finalScore > a.autoScore);
    }

    // 9. Admin exports PDF & CSV reports
    const pdfReportRes = await fetch(`${baseUrl}/api/admin/reports/pdf?examId=${examId}`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(pdfReportRes.status, 200);
    const pdfBytes = Buffer.from(await pdfReportRes.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString('utf8'), '%PDF-');

    const csvReportRes = await fetch(`${baseUrl}/api/admin/reports/csv?examId=${examId}`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(csvReportRes.status, 200);
    const csvBody = await csvReportRes.text();
    assert.ok(csvBody.includes('Siswa 30'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ==================== 4. CLASS-CODE JOIN (KLS7 / KLS8 / KLS9) & STRICT EXAM ISOLATION ====================
test('Students joining KLS7, KLS8, KLS9 see ONLY exams assigned to their own class', async () => {
  const store = createMemoryStore();
  const fakeVerifyToken = async (token) => {
    if (token === 'admin-token') {
      return { uid: 'admin_1', email: 'nadhifahaisyah99@gmail.com', name: 'Admin' };
    }
    if (token === 'stu-7') return { uid: 'u7', email: 'anak7@school.id', name: 'Siswa Tujuh' };
    if (token === 'stu-8') return { uid: 'u8', email: 'anak8@school.id', name: 'Siswa Delapan' };
    if (token === 'stu-9') return { uid: 'u9', email: 'anak9@school.id', name: 'Siswa Sembilan' };
    throw new Error('Invalid token');
  };

  const app = createApp({ store, verifyToken: fakeVerifyToken });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const reqJson = async (method, urlPath, token, body) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };

  try {
    const c7 = (await reqJson('POST', '/api/admin/classes', 'admin-token', { name: 'Kelas 7', code: 'KLS7' })).data.classRoom;
    const c8 = (await reqJson('POST', '/api/admin/classes', 'admin-token', { name: 'Kelas 8', code: 'KLS8' })).data.classRoom;
    const c9 = (await reqJson('POST', '/api/admin/classes', 'admin-token', { name: 'Kelas 9', code: 'KLS9' })).data.classRoom;

    const makeExam = async (title, classId) => {
      const ex = (
        await reqJson('POST', '/api/admin/exams', 'admin-token', {
          title,
          classIds: [classId],
          durationMinutes: 45,
          startTime: new Date(Date.now() - 60000).toISOString(),
          endTime: new Date(Date.now() + 3600000).toISOString(),
          status: 'published',
          requireToken: false,
        })
      ).data.exam;
      await reqJson('POST', `/api/admin/exams/${ex.id}/questions`, 'admin-token', {
        type: 'esai',
        promptHtml: `<p>Soal untuk ${title}</p>`,
        points: 100,
      });
      return ex;
    };

    const ex7 = await makeExam('Ujian IPA Kelas 7', c7.id);
    const ex8 = await makeExam('Ujian MTK Kelas 8', c8.id);
    const ex9 = await makeExam('Ujian Bahasa Indonesia Kelas 9', c9.id);

    // Step 0: New student does NOT inherit Google account display name
    const sync7 = await reqJson('POST', '/api/auth/sync', 'stu-7', {});
    assert.equal(sync7.data.user.nameConfirmed, false);
    assert.equal(sync7.data.user.displayName, '');

    // Step 1: Student enters messy-case full name -> normalized to Title Case
    assert.equal(toTitleCaseName('  ahmad   FAHREZY  al-fatih '), 'Ahmad Fahrezy Al-Fatih');
    const nameSave = await reqJson('PATCH', '/api/auth/profile', 'stu-7', {
      displayName: '  budi   SANTOSO  al-hidayah ',
      nis: '7001',
    });
    assert.equal(nameSave.status, 200);
    assert.equal(nameSave.data.user.nameConfirmed, true);
    assert.equal(nameSave.data.user.displayName, 'Budi Santoso Al-Hidayah');

    // Before entering class code, student sees 0 exams
    const beforeJoin = await reqJson('GET', '/api/student/exams', 'stu-7');
    assert.equal(beforeJoin.data.classes.length, 0);
    assert.equal(beforeJoin.data.exams.length, 0);

    // Step 2: Student 7 enters KLS7 -> auto-enrolled in Kelas 7, sees ONLY ex7
    const join7 = await reqJson('POST', '/api/student/join-class', 'stu-7', {
      code: 'kls7',
    });
    assert.equal(join7.status, 200);
    assert.equal(join7.data.classRoom.code, 'KLS7');
    assert.equal(join7.data.user.displayName, 'Budi Santoso Al-Hidayah');

    const list7 = await reqJson('GET', '/api/student/exams', 'stu-7');
    assert.equal(list7.data.exams.length, 1);
    assert.equal(list7.data.exams[0].id, ex7.id);

    // Student 7 CANNOT join a 2nd class (KLS8) -> 409 Conflict (1 student = 1 class)
    const joinSecond = await reqJson('POST', '/api/student/join-class', 'stu-7', { code: 'KLS8' });
    assert.equal(joinSecond.status, 409);

    // Student 7 CANNOT start Kelas 9 exam directly -> 403 Forbidden
    const crossClass = await reqJson('POST', `/api/student/attempts/${ex9.id}/start`, 'stu-7', {});
    assert.equal(crossClass.status, 403);

    // Admin moves Student 7 to Kelas 8 via PUT /api/admin/students/class -> strictly 1 class (Kelas 8 only!)
    const move7to8 = await reqJson('PUT', '/api/admin/students/class', 'admin-token', {
      email: 'anak7@school.id',
      classId: c8.id,
    });
    assert.equal(move7to8.status, 200);
    const list7AfterMove = await reqJson('GET', '/api/student/exams', 'stu-7');
    assert.equal(list7AfterMove.data.classes.length, 1);
    assert.equal(list7AfterMove.data.classes[0].id, c8.id);
    assert.equal(list7AfterMove.data.exams.length, 1);
    assert.equal(list7AfterMove.data.exams[0].id, ex8.id);

    // Student 8 enters KLS8 -> sees ONLY ex8
    await reqJson('POST', '/api/student/join-class', 'stu-8', { code: 'KLS8' });
    const list8 = await reqJson('GET', '/api/student/exams', 'stu-8');
    assert.equal(list8.data.exams.length, 1);
    assert.equal(list8.data.exams[0].id, ex8.id);

    // Student 9 enters KLS9 -> sees ONLY ex9
    await reqJson('POST', '/api/student/join-class', 'stu-9', { code: 'KLS9' });
    const list9 = await reqJson('GET', '/api/student/exams', 'stu-9');
    assert.equal(list9.data.exams.length, 1);
    assert.equal(list9.data.exams[0].id, ex9.id);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ==================== 11. KELAS 7 STRUCTURED PARSER & DATASET INTEGRITY ====================
test('parseStructuredQuestions isolates section passages, strips BS checkboxes, and Kelas 7 dataset is complete', () => {
  const sampleText = [
    'I. Pilihan Ganda Kompleks — Teks Deskripsi',
    'Teks 1: Kantin Pojok Sekolahku (untuk soal 1–2)',
    'Kantin pojok terletak di belakang sekolah.',
    '1. Manakah pernyataan benar?',
    '☐ A. Kantin di belakang sekolah.',
    '☐ B. Kantin di lantai tiga.',
    '☐ C. Semua jawaban salah',
    'Kunci: A — Sesuai teks.',
    'IV. Soal Benar / Salah (Perbaiki Jika Salah)',
    '1. Bagian pembuka teks deskripsi disebut Identifikasi.',
    '☐ Benar ☐ Salah | Perbaikan (jika Salah): ....................',
    'Kunci: Benar — Sudah benar.',
    '2. Bentuk baku meN- + pesona adalah mempesona.',
    '☐ Benar ☐ Salah | Perbaikan (jika Salah): ....................',
    'Kunci: Salah — Seharusnya memesona.',
    'V. Soal Esai Singkat',
    'Esai 1. Teks Deskripsi Singkat',
    'Tulis 2 kalimat deskripsi kamarmu.',
    'Acuan nilai: Min. 2 pancaindra (50) • EYD V rapi (50).',
    'Daftar Kunci Jawaban & Catatan Singkat Guru',
    'Esai 1 — Teks Deskripsi Singkat: rubrik.',
    'Contoh jawaban: Kamar tidurku bercat biru muda dan berbau segar.',
  ].join('\n');

  const parsed = parseStructuredQuestions(sampleText);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].type, 'pg_kompleks');
  assert.ok(parsed[0].promptHtml.includes('Teks 1: Kantin Pojok Sekolahku'));
  assert.deepEqual(parsed[0].correctOptionIds, ['A']);

  // Benar/Salah 1 & 2 MUST NOT inherit Teks 1 from Section I and MUST NOT contain printed checkboxes
  assert.equal(parsed[1].type, 'benar_salah');
  assert.equal(parsed[1].promptHtml.includes('Teks 1'), false);
  assert.equal(parsed[1].statements[0].text, 'Bagian pembuka teks deskripsi disebut Identifikasi.');
  assert.deepEqual(parsed[1].correctMap, { S1: true });

  assert.equal(parsed[2].type, 'benar_salah');
  assert.equal(parsed[2].statements[0].text.includes('☐'), false);
  assert.deepEqual(parsed[2].correctMap, { S1: false });

  assert.equal(parsed[3].type, 'esai');
  assert.ok(parsed[3].rubric.includes('Min. 2 pancaindra'));
  assert.ok(parsed[3].sampleAnswer.includes('Kamar tidurku bercat biru muda'));

  // Verify bundled Bahasa Indonesia Kelas 7, 8, and 9 datasets (33 questions each, total exact 100 pts)
  for (const [k, file, clsId] of [
    ['7', '../data/exam-bindo-kelas7.json', 'kelas_7'],
    ['8', '../data/exam-bindo-kelas8.json', 'kelas_8'],
    ['9', '../data/exam-bindo-kelas9.json', 'kelas_9'],
  ]) {
    const rawJson = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.equal(/examhub/i.test(rawJson), false, `Kelas ${k} contains examhub`);
    const bundle = JSON.parse(rawJson);
    assert.equal(bundle.exam.id, `exam_bindo_kelas${k}`);
    assert.deepEqual(bundle.exam.classIds, [clsId]);
    assert.equal(bundle.exam.shuffleOptions, false);
    assert.equal(bundle.exam.requireToken, false);
    assert.equal(bundle.questions.length, 33);

    const pgCount = bundle.questions.filter((q) => q.type === 'pg_kompleks').length;
    const bsList = bundle.questions.filter((q) => q.type === 'benar_salah');
    const esaiCount = bundle.questions.filter((q) => q.type === 'esai').length;
    const totalPts = bundle.questions.reduce((s, q) => s + getQuestionTotalPoints(q), 0);
    assert.equal(pgCount, 20);
    assert.equal(bsList.length, 10);
    assert.equal(esaiCount, 3);
    assert.equal(totalPts, 100);
    for (const bs of bsList) {
      assert.equal(bs.points, 1);
      assert.equal(bs.requireReason, true);
      assert.equal(bs.reasonPoints, 2);
    }

    for (const q of bundle.questions) {
      const v = validateQuestionPayload(q);
      assert.equal(v.valid, true, `Kelas ${k} question failed validation: ${v.errors?.join(', ')}`);
    }
  }
});

// ==================== 12. EDIT SOAL + AUTO-RECALCULATION + SECURITY CHECKS ====================
test('Admin can edit questions safely after attempts with auto-recalculation, XSS sanitization, type lock, and RBAC', async () => {
  const store = createMemoryStore();
  const tokenMap = new Map([
    ['admin-tok', { uid: 'admin-1', email: 'nadhifahaisyah99@gmail.com', name: 'Admin' }],
    ['stu-tok', { uid: 'stu-edit-1', email: 'siswa.edit@school.id', name: 'Siswa Edit' }],
  ]);
  const app = createApp({
    store,
    verifyToken: async (tok) => {
      if (!tokenMap.has(tok)) throw new Error('Invalid token');
      return tokenMap.get(tok);
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  async function reqJson(method, urlPath, token, body) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    // Unauthenticated access to admin & student endpoints MUST be blocked (401)
    const unauthAdmin = await reqJson('GET', '/api/admin/exams', null);
    assert.equal(unauthAdmin.status, 401);
    const unauthStudent = await reqJson('GET', '/api/student/exams', null);
    assert.equal(unauthStudent.status, 401);

    // Public sample exam MUST never leak answer keys
    const pubSample = await reqJson('GET', '/api/public/sample-exam', null);
    assert.equal(pubSample.status, 200);
    for (const q of pubSample.data.questions || []) {
      assert.equal(q.correctOptionIds, undefined);
      assert.equal(q.correctMap, undefined);
      assert.equal(q.sampleAnswer, undefined);
      assert.equal(q.rubric, undefined);
    }

    // Create class & exam
    const clsRes = await reqJson('POST', '/api/admin/classes', 'admin-tok', {
      name: 'Kelas Edit Test',
      code: 'KLS7',
    });
    const exRes = await reqJson('POST', '/api/admin/exams', 'admin-tok', {
      title: 'Ujian Uji Edit Soal',
      classIds: [clsRes.data.classRoom.id],
      durationMinutes: 30,
      status: 'published',
      requireToken: false,
      partialScoring: true,
    });
    const examId = exRes.data.exam.id;

    // Add 1 PG Kompleks question (key initially A, 10 points)
    const qRes = await reqJson('POST', `/api/admin/exams/${examId}/questions`, 'admin-tok', {
      type: 'pg_kompleks',
      promptHtml: '<p>Soal awal sebelum diedit</p>',
      points: 10,
      options: [
        { id: 'A', text: 'Opsi A' },
        { id: 'B', text: 'Opsi B' },
        { id: 'C', text: 'Opsi C' },
      ],
      correctOptionIds: ['A'],
    });
    assert.equal(qRes.status, 201);
    const qId = qRes.data.question.id;

    // Student joins KLS7, starts exam, picks B (wrong under initial key A -> score 0), submits
    await reqJson('PATCH', '/api/auth/profile', 'stu-tok', { displayName: 'budi edit' });
    await reqJson('POST', '/api/student/join-class', 'stu-tok', { code: 'KLS7' });
    const startRes = await reqJson('POST', `/api/student/attempts/${examId}/start`, 'stu-tok', {});
    assert.equal(startRes.status, 200);
    const submitRes = await reqJson('POST', `/api/student/attempts/${examId}/submit`, 'stu-tok', {
      answers: { [qId]: ['B'] },
    });
    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.data.result.finalScore, 0);

    // Security: Student MUST NOT be able to edit question -> 403
    const stuEdit = await reqJson('PUT', `/api/admin/exams/${examId}/questions/${qId}`, 'stu-tok', {
      type: 'pg_kompleks',
      promptHtml: '<p>Hacked</p>',
      points: 100,
      options: [
        { id: 'A', text: 'A' },
        { id: 'B', text: 'B' },
      ],
      correctOptionIds: ['B'],
    });
    assert.equal(stuEdit.status, 403);

    // Security: Cross-exam IDOR edit MUST return 404
    const idorEdit = await reqJson('PUT', `/api/admin/exams/nonexistent_exam/questions/${qId}`, 'admin-tok', {
      type: 'pg_kompleks',
      promptHtml: '<p>IDOR</p>',
      points: 10,
      options: [
        { id: 'A', text: 'A' },
        { id: 'B', text: 'B' },
      ],
      correctOptionIds: ['B'],
    });
    assert.equal(idorEdit.status, 404);

    // Integrity: Changing question type after attempts MUST be blocked (409)
    const typeChange = await reqJson('PUT', `/api/admin/exams/${examId}/questions/${qId}`, 'admin-tok', {
      type: 'esai',
      promptHtml: '<p>Ganti jadi esai</p>',
      points: 20,
      rubric: 'Rubrik',
    });
    assert.equal(typeChange.status, 409);

    // Admin edits question text (with XSS script attempt), fixes key from A -> B, updates points 10 -> 20
    const editRes = await reqJson('PUT', `/api/admin/exams/${examId}/questions/${qId}`, 'admin-tok', {
      type: 'pg_kompleks',
      promptHtml: '<p>Soal sudah diperbaiki</p><script>alert(1)</script>',
      points: 20,
      options: [
        { id: 'A', text: 'Opsi A revisi' },
        { id: 'B', text: 'Opsi B benar' },
        { id: 'C', text: 'Opsi C' },
      ],
      correctOptionIds: ['B'],
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.recalculatedAttempts, 1);
    assert.equal(editRes.data.question.promptHtml.includes('<script'), false);
    assert.ok(editRes.data.question.promptHtml.includes('Soal sudah diperbaiki'));

    // Verify submitted student attempt was automatically recalculated to 20/20 (finalScore = 100)!
    const attemptsRes = await reqJson('GET', `/api/admin/attempts?examId=${examId}`, 'admin-tok');
    assert.equal(attemptsRes.status, 200);
    assert.equal(attemptsRes.data.attempts.length, 1);
    assert.equal(attemptsRes.data.attempts[0].autoScore, 20);
    assert.equal(attemptsRes.data.attempts[0].maxScore, 20);
    assert.equal(attemptsRes.data.attempts[0].finalScore, 100);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ==================== 13. BENAR/SALAH ALASAN + STRICT 100-POINT RULE + AUTO-WEIGHTING ====================
test('Benar/Salah Alasan grading, strict 100-point save enforcement, and autoAssignPointsTo100 work end-to-end', async () => {
  // Unit check: autoAssignPointsTo100 ALWAYS sums to 100 across arbitrary question mixes
  const mix1 = autoAssignPointsTo100([
    { type: 'pg_kompleks', points: 10 },
    { type: 'pg_kompleks', points: 10 },
    { type: 'pg_kompleks', points: 10 },
    { type: 'benar_salah', points: 1, requireReason: true, reasonPoints: 2 },
    { type: 'benar_salah', points: 1, requireReason: true, reasonPoints: 2 },
    { type: 'esai', points: 20 },
  ]);
  const sum1 = Math.round(mix1.reduce((s, q) => s + getQuestionTotalPoints(q), 0) * 100) / 100;
  assert.equal(sum1, 100);
  assert.equal(mix1[3].points, 1);
  assert.ok(mix1[3].reasonPoints > 0);

  const store = createMemoryStore();
  const tokenMap = new Map([
    ['admin-tok', { uid: 'admin-1', email: 'nadhifahaisyah99@gmail.com', name: 'Admin' }],
    ['stu-tok', { uid: 'stu-bs-1', email: 'siswa.bs@school.id', name: 'Siswa BS' }],
  ]);
  const app = createApp({
    store,
    verifyToken: async (tok) => {
      if (!tokenMap.has(tok)) throw new Error('Invalid token');
      return tokenMap.get(tok);
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function reqJson(method, urlPath, token, body) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    const cls = await reqJson('POST', '/api/admin/classes', 'admin-tok', { name: 'Kelas 8', code: 'KLS8' });
    const ex = await reqJson('POST', '/api/admin/exams', 'admin-tok', {
      title: 'Ujian B/S Alasan & 100 Poin',
      classIds: [cls.data.classRoom.id],
      durationMinutes: 45,
      status: 'draft',
      requireToken: false,
    });
    const examId = ex.data.exam.id;

    // 1) Batch save with 90 points (< 100) MUST be rejected (400)
    const under100 = await reqJson('POST', `/api/admin/exams/${examId}/questions/batch`, 'admin-tok', {
      questions: [
        {
          type: 'benar_salah',
          promptHtml: '<p>Pernyataan 1</p>',
          points: 1,
          requireReason: true,
          reasonPoints: 9,
          reasonRubric: 'Seharusnya memesona',
          statements: [{ id: 'S1', text: 'Bentuk baku meN- + pesona adalah mempesona.' }],
          correctMap: { S1: false },
        },
        {
          type: 'pg_kompleks',
          promptHtml: '<p>PG 1</p>',
          points: 80,
          options: [
            { id: 'A', text: 'Benar' },
            { id: 'B', text: 'Salah' },
          ],
          correctOptionIds: ['A'],
        },
      ],
    });
    assert.equal(under100.status, 400);

    // 2) Batch save with 110 points (> 100) MUST be rejected (400)
    const over100 = await reqJson('POST', `/api/admin/exams/${examId}/questions/batch`, 'admin-tok', {
      questions: [
        {
          type: 'pg_kompleks',
          promptHtml: '<p>PG 1</p>',
          points: 60,
          options: [
            { id: 'A', text: 'A' },
            { id: 'B', text: 'B' },
          ],
          correctOptionIds: ['A'],
        },
        {
          type: 'pg_kompleks',
          promptHtml: '<p>PG 2</p>',
          points: 50,
          options: [
            { id: 'A', text: 'A' },
            { id: 'B', text: 'B' },
          ],
          correctOptionIds: ['A'],
        },
      ],
    });
    assert.equal(over100.status, 400);

    // 3) Batch save with EXACT 100 points (B/S: 1 pt choice + 19 pt Alasan = 20; PG: 80 -> total 100) succeeds!
    const exact100 = await reqJson('POST', `/api/admin/exams/${examId}/questions/batch`, 'admin-tok', {
      questions: [
        {
          type: 'benar_salah',
          promptHtml: '<p>Tentukan Benar/Salah dan alasannya.</p>',
          points: 1,
          requireReason: true,
          reasonPoints: 19,
          reasonRubric: 'Seharusnya memesona',
          statements: [{ id: 'S1', text: 'Bentuk baku meN- + pesona adalah mempesona.' }],
          correctMap: { S1: false },
        },
        {
          type: 'pg_kompleks',
          promptHtml: '<p>PG 1</p>',
          points: 80,
          options: [
            { id: 'A', text: 'Benar' },
            { id: 'B', text: 'Salah' },
          ],
          correctOptionIds: ['A'],
        },
      ],
    });
    assert.equal(exact100.status, 201);
    assert.equal(exact100.data.totalPoints, 100);
    const bsQId = exact100.data.questions[0].id;
    const pgQId = exact100.data.questions[1].id;

    // 4) Batch weights update with 95 points MUST be rejected (400), 100 points succeeds (200)
    const badWeights = await reqJson('PUT', `/api/admin/exams/${examId}/questions/weights`, 'admin-tok', {
      weights: [
        { id: bsQId, points: 1, reasonPoints: 14 },
        { id: pgQId, points: 80 },
      ],
    });
    assert.equal(badWeights.status, 400);

    const goodWeights = await reqJson('PUT', `/api/admin/exams/${examId}/questions/weights`, 'admin-tok', {
      weights: [
        { id: bsQId, points: 1, reasonPoints: 29 },
        { id: pgQId, points: 70 },
      ],
    });
    assert.equal(goodWeights.status, 200);
    assert.equal(goodWeights.data.totalPoints, 100);

    // Publish exam (exact 100 -> allowed!)
    const pub = await reqJson('PUT', `/api/admin/exams/${examId}`, 'admin-tok', { status: 'published' });
    assert.equal(pub.status, 200);

    // Student joins KLS8, starts exam (verify requireReason & reasonPoints present, reasonRubric NOT leaked)
    await reqJson('PATCH', '/api/auth/profile', 'stu-tok', { displayName: 'dina alasan' });
    await reqJson('POST', '/api/student/join-class', 'stu-tok', { code: 'KLS8' });
    const startRes = await reqJson('POST', `/api/student/attempts/${examId}/start`, 'stu-tok', {});
    assert.equal(startRes.status, 200);
    const stuBsQ = startRes.data.questions.find((q) => q.id === bsQId);
    assert.equal(stuBsQ.points, 1);
    assert.equal(stuBsQ.requireReason, true);
    assert.equal(stuBsQ.reasonPoints, 29);
    assert.equal(stuBsQ.reasonRubric, undefined);

    // Student submits: PG right (70) + B/S choice right (1) + Alasan text (ungraded yet -> 0) => finalScore = 71, essayGraded = false
    const subRes = await reqJson('POST', `/api/student/attempts/${examId}/submit`, 'stu-tok', {
      answers: {
        [pgQId]: ['A'],
        [bsQId]: { S1: false, _reason: 'Huruf p luluh sehingga bentuk bakunya adalah memesona.' },
      },
    });
    assert.equal(subRes.status, 200);
    assert.equal(subRes.data.result.autoScore, 71);
    assert.equal(subRes.data.result.essayGraded, false);
    assert.equal(subRes.data.result.finalScore, 71);

    // Admin grades the Benar/Salah Alasan with 25 out of 29 -> finalScore becomes 71 + 25 = 96, essayGraded = true!
    const attemptId = `${examId}_stu-bs-1`;
    const gradeRes = await reqJson('POST', `/api/admin/attempts/${attemptId}/grade-essay`, 'admin-tok', {
      questionId: bsQId,
      score: 25,
      feedback: 'Alasan tepat dan jelas.',
    });
    assert.equal(gradeRes.status, 200);
    assert.equal(gradeRes.data.attempt.essayScore, 25);
    assert.equal(gradeRes.data.attempt.finalScore, 96);
    assert.equal(gradeRes.data.attempt.essayGraded, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ==================== 14. +5 MINUTE REPEATABLE TIME EXTENSION ====================
test('Admin can grant repeatable +5 minute extensions with RBAC, reopen submitted attempts, and sync deadlineAt', async () => {
  const store = createMemoryStore();
  const tokenMap = new Map([
    ['admin-tok', { uid: 'admin-1', email: 'nadhifahaisyah99@gmail.com', name: 'Admin' }],
    ['stu-tok', { uid: 'stu-ext-1', email: 'siswa.ext@school.id', name: 'Siswa Ext' }],
  ]);
  const app = createApp({
    store,
    verifyToken: async (tok) => {
      if (!tokenMap.has(tok)) throw new Error('Invalid token');
      return tokenMap.get(tok);
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function reqJson(method, urlPath, token, body) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    const cls = await reqJson('POST', '/api/admin/classes', 'admin-tok', { name: 'Kelas 7', code: 'KLS7' });
    const ex = await reqJson('POST', '/api/admin/exams', 'admin-tok', {
      title: 'Ujian Uji Tambah Waktu',
      classIds: [cls.data.classRoom.id],
      durationMinutes: 10,
      status: 'draft',
      requireToken: false,
    });
    const examId = ex.data.exam.id;

    const qRes = await reqJson('POST', `/api/admin/exams/${examId}/questions`, 'admin-tok', {
      type: 'esai',
      promptHtml: '<p>Jelaskan jawabanmu.</p>',
      points: 100,
      rubric: 'Lengkap dan jelas',
    });
    assert.equal(qRes.status, 201);
    const qId = qRes.data.question.id;
    await reqJson('PUT', `/api/admin/exams/${examId}`, 'admin-tok', { status: 'published' });

    await reqJson('PATCH', '/api/auth/profile', 'stu-tok', { displayName: 'andi waktu' });
    await reqJson('POST', '/api/student/join-class', 'stu-tok', { code: 'KLS7' });
    const startRes = await reqJson('POST', `/api/student/attempts/${examId}/start`, 'stu-tok', {});
    assert.equal(startRes.status, 200);
    const initialDeadlineMs = new Date(startRes.data.attempt.deadlineAt).getTime();
    const attemptId = `${examId}_stu-ext-1`;

    // Student MUST NOT be able to extend their own time -> 403
    const stuExt = await reqJson('POST', `/api/admin/attempts/${attemptId}/extend-time`, 'stu-tok', { minutes: 5 });
    assert.equal(stuExt.status, 403);

    // Admin extends +5 minutes twice -> cumulative +10 minutes
    const ext1 = await reqJson('POST', `/api/admin/attempts/${attemptId}/extend-time`, 'admin-tok', { minutes: 5 });
    assert.equal(ext1.status, 200);
    assert.equal(ext1.data.totalExtendedMinutes, 5);
    assert.equal(ext1.data.wasReopened, false);
    const d1 = new Date(ext1.data.attempt.deadlineAt).getTime();
    assert.ok(d1 >= initialDeadlineMs + 4.9 * 60 * 1000);

    const ext2 = await reqJson('POST', `/api/admin/attempts/${attemptId}/extend-time`, 'admin-tok', { minutes: 5 });
    assert.equal(ext2.status, 200);
    assert.equal(ext2.data.totalExtendedMinutes, 10);
    const d2 = new Date(ext2.data.attempt.deadlineAt).getTime();
    assert.ok(d2 >= d1 + 4.9 * 60 * 1000);

    // Student auto-save response MUST return the updated deadlineAt
    const saveRes = await reqJson('PUT', `/api/student/attempts/${examId}/answers`, 'stu-tok', {
      answers: { [qId]: 'Jawaban tersimpan' },
      clientUpdatedAt: Date.now(),
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.data.deadlineAt, ext2.data.attempt.deadlineAt);

    // Student submits, then Admin clicks +5 Menit again -> reopens cleanly keeping saved answer!
    const subRes = await reqJson('POST', `/api/student/attempts/${examId}/submit`, 'stu-tok', {
      answers: { [qId]: 'Jawaban tersimpan' },
    });
    assert.equal(subRes.status, 200);

    const ext3 = await reqJson('POST', `/api/admin/attempts/${attemptId}/extend-time`, 'admin-tok', { minutes: 5 });
    assert.equal(ext3.status, 200);
    assert.equal(ext3.data.wasReopened, true);
    assert.equal(ext3.data.totalExtendedMinutes, 15);
    assert.equal(ext3.data.attempt.status, 'in_progress');
    assert.equal(ext3.data.attempt.answers[qId], 'Jawaban tersimpan');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
// ==================== 15. QUOTA ERROR SEPARATION (503 NOT 401) ====================
test('requireAuth returns 503 with quotaExceeded instead of fake 401 on Firestore quota errors', async () => {
  const store = createMemoryStore();
  const origGetDoc = store.getDoc.bind(store);
  let throwQuota = false;
  store.getDoc = async (col, id) => {
    if (throwQuota && col === 'users') {
      const err = new Error('RESOURCE_EXHAUSTED: Quota exceeded for quota metric Free daily read units');
      err.code = 8;
      throw err;
    }
    return origGetDoc(col, id);
  };

  const tokenMap = new Map([
    ['stu-tok', { uid: 'stu-q-1', email: 'siswa.quota@school.id', name: 'Siswa Quota' }],
  ]);
  const app = createApp({
    store,
    verifyToken: async (tok) => {
      if (!tokenMap.has(tok)) throw new Error('Invalid token');
      return tokenMap.get(tok);
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // Bad token still returns 401
    const badTokRes = await fetch(`${base}/api/student/exams`, {
      headers: { Authorization: 'Bearer bad-token' },
    });
    assert.equal(badTokRes.status, 401);

    // Valid token + DB quota error returns 503 with quotaExceeded: true (NOT 401!)
    throwQuota = true;
    const quotaRes = await fetch(`${base}/api/student/exams`, {
      headers: { Authorization: 'Bearer stu-tok' },
    });
    assert.equal(quotaRes.status, 503);
    const quotaBody = await quotaRes.json();
    assert.equal(quotaBody.quotaExceeded, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ==================== 16. USER PROFILE CACHE & INVALIDATION ====================
test('userProfileCache prevents repeated users getDoc reads and invalidates on profile update', async () => {
  const store = createMemoryStore();
  let userGetCalls = 0;
  let enrollmentListCalls = 0;
  const origGetDoc = store.getDoc.bind(store);
  const origListDocs = store.listDocs.bind(store);
  store.getDoc = async (col, id) => {
    if (col === 'users' && id === 'stu-cache-1') userGetCalls++;
    return origGetDoc(col, id);
  };
  store.listDocs = async (col, filters) => {
    if (col === 'enrollments' && filters?.some((f) => f.value === 'siswa.cache@school.id')) {
      enrollmentListCalls++;
    }
    return origListDocs(col, filters);
  };

  const tokenMap = new Map([
    ['admin-tok', { uid: 'admin-1', email: 'nadhifahaisyah99@gmail.com', name: 'Admin' }],
    ['stu-tok', { uid: 'stu-cache-1', email: 'siswa.cache@school.id', name: 'Siswa Cache' }],
  ]);
  const app = createApp({
    store,
    verifyToken: async (tok) => {
      if (!tokenMap.has(tok)) throw new Error('Invalid token');
      return tokenMap.get(tok);
    },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function reqJson(method, urlPath, token, body) {
    const headers = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    // Seed class, exam, and question
    const cls = await reqJson('POST', '/api/admin/classes', 'admin-tok', { name: 'Kelas Cache', code: 'KLS7' });
    const ex = await reqJson('POST', '/api/admin/exams', 'admin-tok', {
      title: 'Ujian Cache Test',
      classIds: [cls.data.classRoom.id],
      durationMinutes: 30,
      status: 'draft',
      requireToken: false,
    });
    const examId = ex.data.exam.id;
    const qRes = await reqJson('POST', `/api/admin/exams/${examId}/questions`, 'admin-tok', {
      type: 'esai',
      promptHtml: '<p>Pertanyaan cache.</p>',
      points: 100,
      rubric: 'Rubrik',
    });
    const qId = qRes.data.question.id;
    await reqJson('PUT', `/api/admin/exams/${examId}`, 'admin-tok', { status: 'published' });

    // First student request warms cache (1 getDoc + 1 enrollments query)
    await reqJson('POST', '/api/auth/sync', 'stu-tok');
    assert.equal(userGetCalls, 1);
    assert.equal(enrollmentListCalls, 1);

    // Consecutive profile/join/start/answers requests hit cache until invalidated
    await reqJson('POST', '/api/auth/sync', 'stu-tok');
    await reqJson('POST', '/api/auth/sync', 'stu-tok');
    assert.equal(userGetCalls, 1);

    // PATCH /api/auth/profile invalidates cache -> next request refreshes once
    const patchRes = await reqJson('PATCH', '/api/auth/profile', 'stu-tok', { displayName: 'budi cache' });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.user.displayName, 'Budi Cache');
    const afterPatch = await reqJson('POST', '/api/auth/sync', 'stu-tok');
    assert.equal(afterPatch.data.user.displayName, 'Budi Cache');
    assert.equal(userGetCalls, 2);

    // Join class (invalidates cache), then start exam + 3 consecutive PUT /answers
    await reqJson('POST', '/api/student/join-class', 'stu-tok', { code: 'KLS7' });
    await reqJson('POST', `/api/student/attempts/${examId}/start`, 'stu-tok', {});
    const callsAfterStart = userGetCalls;
    const enrollAfterStart = enrollmentListCalls;

    await reqJson('PUT', `/api/student/attempts/${examId}/answers`, 'stu-tok', {
      answers: { [qId]: 'Jawaban 1' },
      clientUpdatedAt: Date.now(),
    });
    await reqJson('PUT', `/api/student/attempts/${examId}/answers`, 'stu-tok', {
      answers: { [qId]: 'Jawaban 2' },
      clientUpdatedAt: Date.now() + 1000,
    });
    await reqJson('PUT', `/api/student/attempts/${examId}/answers`, 'stu-tok', {
      answers: { [qId]: 'Jawaban 3' },
      clientUpdatedAt: Date.now() + 2000,
    });
    assert.equal(userGetCalls, callsAfterStart);
    assert.equal(enrollmentListCalls, enrollAfterStart);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
