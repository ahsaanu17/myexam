import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import compression from 'compression';
import helmet from 'helmet';
import multer from 'multer';
import {
  computeAttemptScore,
  getQuestionTotalPoints,
  isQuestionAnswered,
  round2,
  sanitizePlainText,
  sanitizeStudentAnswers,
  shuffleDeterministic,
  toTitleCaseName,
  validateQuestionPayload,
} from './lib/scoring.js';
import { generateQuestionsFromPdf, gradeEssayAnswer } from './lib/pdf-generator.js';
import { generateCsvReport, generatePdfReport } from './lib/report-export.js';
import { createFirestoreStore } from './lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BOOTSTRAP_ADMIN_EMAILS = new Set(
  [
    'nadhifahaisyah99@gmail.com',
    ...(process.env.ADMIN_EMAILS || '').split(','),
  ]
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

function nowIso() {
  return new Date().toISOString();
}

function generateExamToken(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function generateClassCode(name = '') {
  const prefix =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4) || 'KLS';
  return `${prefix}-${generateExamToken(4)}`;
}

/**
 * Create the MyExam Express application.
 * Accepts optional { store, verifyToken } for deterministic automated testing.
 */
export function createApp({ store, verifyToken } = {}) {
  const dataStore = store || createFirestoreStore();
  const verifyIdToken =
    verifyToken ||
    (async (token) => {
      return dataStore.auth.verifyIdToken(token);
    });

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    })
  );
  app.use(compression());
  app.use(express.json({ limit: '2mb' }));

  const pdfUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
  });

  const imageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 700 * 1024 },
  });

  function isQuotaError(err) {
    const msg = String(err?.message || '').toLowerCase();
    const code = err?.code;
    return (
      code === 8 ||
      code === 429 ||
      code === 'resource-exhausted' ||
      code === 'RESOURCE_EXHAUSTED' ||
      msg.includes('resource_exhausted') ||
      msg.includes('quota')
    );
  }

  // In-memory TTL cache for exam question metadata (invalidated on every exam/question write)
  const examCache = new Map();
  const CACHE_TTL_MS = 30 * 60 * 1000;
  function invalidateExamCache(examId) {
    if (examId) examCache.delete(examId);
    else examCache.clear();
  }

  // In-memory TTL cache for user profiles to eliminate redundant Firestore reads per API call
  const userProfileCache = new Map();
  const USER_CACHE_TTL_MS = 5 * 60 * 1000;
  const USER_CACHE_MAX_ENTRIES = 500;
  function invalidateUserCache(uid) {
    if (uid) userProfileCache.delete(uid);
    else userProfileCache.clear();
  }
  function setCachedUserProfile(profile) {
    if (!profile?.uid) return;
    if (userProfileCache.has(profile.uid)) {
      userProfileCache.delete(profile.uid);
    } else if (userProfileCache.size >= USER_CACHE_MAX_ENTRIES) {
      const oldestKey = userProfileCache.keys().next().value;
      if (oldestKey !== undefined) userProfileCache.delete(oldestKey);
    }
    userProfileCache.set(profile.uid, { ts: Date.now(), value: profile });
  }
  async function getExamWithQuestionsCached(examId) {
    const cached = examCache.get(examId);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.value;
    }
    const [exam, secret, questions, keys] = await Promise.all([
      dataStore.getDoc('exams', examId),
      dataStore.getDoc('exam_secrets', examId),
      dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]),
      dataStore.listDocs('question_keys', [{ field: 'examId', op: '==', value: examId }]),
    ]);
    questions.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const keysById = new Map(keys.map((k) => [k.questionId || k.id, k]));
    const value = { exam, secret, questions, keysById };
    examCache.set(examId, { ts: Date.now(), value });
    return value;
  }

  // Load bundled exams:
  // 1) 10-question Teka-Teki sample exam (public landing preview)
  // 2) Uploaded 33-question Bahasa Indonesia exams for Kelas 7 (KLS7), Kelas 8 (KLS8), and Kelas 9 (KLS9)
  function loadBundledJson(filename) {
    const filePath = path.join(__dirname, 'data', filename);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return null;
    }
  }

  const sampleExamBundle = loadBundledJson('sample-tekateki.json');
  const kelas7ExamBundle = loadBundledJson('exam-bindo-kelas7.json');
  const kelas8ExamBundle = loadBundledJson('exam-bindo-kelas8.json');
  const kelas9ExamBundle = loadBundledJson('exam-bindo-kelas9.json');

  async function seedExamBundleIfMissing(bundle, fallbackClassIds = []) {
    if (!bundle?.exam?.id) return false;
    const ex = bundle.exam;
    const targetVersion = Number(ex.seedVersion || 1);
    const existingExam = await dataStore.getDoc('exams', ex.id);
    if (existingExam && Number(existingExam.seedVersion || 1) >= targetVersion) {
      return false;
    }

    // If upgrading an older seeded exam version, remove stale questions/keys cleanly first
    if (existingExam) {
      const [oldQs, oldKeys] = await Promise.all([
        dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: ex.id }]),
        dataStore.listDocs('question_keys', [{ field: 'examId', op: '==', value: ex.id }]),
      ]);
      await Promise.all([
        ...oldQs.map((q) => dataStore.deleteDoc('questions', q.id)),
        ...oldKeys.map((k) => dataStore.deleteDoc('question_keys', k.id)),
      ]);
    }

    const now = nowIso();
    const qs = bundle.questions || [];
    const totalPoints = round2(qs.reduce((sum, q) => sum + getQuestionTotalPoints(q), 0));
    const classIds = Array.isArray(ex.classIds) && ex.classIds.length > 0 ? ex.classIds : fallbackClassIds;

    await Promise.all(
      qs.map((q, idx) => {
        const qId = `${ex.id}_q${String(idx + 1).padStart(2, '0')}`;
        return Promise.all([
          dataStore.setDoc(
            'questions',
            qId,
            {
              examId: ex.id,
              order: idx + 1,
              type: q.type,
              promptHtml: q.promptHtml,
              imageId: q.imageId || '',
              points: q.points,
              options: q.options || [],
              statements: q.statements || [],
              rubric: q.rubric || '',
              requireReason: Boolean(q.requireReason || Number(q.reasonPoints) > 0),
              reasonPoints: Number(q.reasonPoints || 0),
              reasonRubric: q.reasonRubric || '',
              createdAt: now,
              updatedAt: now,
            },
            false
          ),
          dataStore.setDoc(
            'question_keys',
            qId,
            {
              examId: ex.id,
              questionId: qId,
              type: q.type,
              correctOptionIds: q.correctOptionIds || [],
              correctMap: q.correctMap || {},
              sampleAnswer: q.sampleAnswer || '',
              reasonSampleAnswer: q.reasonSampleAnswer || '',
              updatedAt: now,
            },
            false
          ),
        ]);
      })
    );

    await dataStore.setDoc(
      'exam_secrets',
      ex.id,
      { examId: ex.id, token: ex.token || generateExamToken(6), updatedAt: now },
      false
    );

    await dataStore.setDoc(
      'exams',
      ex.id,
      {
        title: ex.title,
        description: ex.description,
        classIds,
        durationMinutes: ex.durationMinutes || 60,
        startTime: existingExam?.startTime || new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        endTime: existingExam?.endTime || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        status: ex.status || 'published',
        requireToken: Boolean(ex.requireToken),
        shuffleQuestions: Boolean(ex.shuffleQuestions),
        shuffleOptions: Boolean(ex.shuffleOptions),
        maxTabSwitches: ex.maxTabSwitches ?? 3,
        showResultToStudent: ex.showResultToStudent !== false,
        partialScoring: ex.partialScoring !== false,
        questionCount: qs.length,
        totalPoints,
        seedVersion: targetVersion,
        createdBy: existingExam?.createdBy || 'system_seed',
        createdAt: existingExam?.createdAt || now,
        updatedAt: now,
      },
      false
    );

    invalidateExamCache(ex.id);
    return true;
  }

  /**
   * Idempotently seed default classes Kelas 7 (KLS7), Kelas 8 (KLS8), Kelas 9 (KLS9),
   * and the uploaded 33-question Bahasa Indonesia exams for Kelas 7, 8, and 9.
   */
  async function ensureSampleExamSeeded() {
    const now = nowIso();

    const defaultClasses = [
      { id: 'kelas_7', name: 'Kelas 7', code: 'KLS7', description: 'Kelas 7 · Gunakan kode KLS7 untuk bergabung' },
      { id: 'kelas_8', name: 'Kelas 8', code: 'KLS8', description: 'Kelas 8 · Gunakan kode KLS8 untuk bergabung' },
      { id: 'kelas_9', name: 'Kelas 9', code: 'KLS9', description: 'Kelas 9 · Gunakan kode KLS9 untuk bergabung' },
    ];

    for (const c of defaultClasses) {
      const existingCls = await dataStore.getDoc('classes', c.id);
      if (!existingCls) {
        await dataStore.setDoc(
          'classes',
          c.id,
          {
            name: c.name,
            code: c.code,
            description: c.description,
            createdBy: 'system_seed',
            createdAt: now,
            updatedAt: now,
          },
          false
        );
      }
    }

    // Remove legacy sample class & legacy Bahasa Indonesia sample exam completely if present
    const legacyCls = await dataStore.getDoc('classes', 'kelas_9_bindo_sample');
    if (legacyCls) {
      await dataStore.deleteDoc('classes', 'kelas_9_bindo_sample');
    }

    const legacyExamId = 'exam_bindo_kelas9_sample';
    const legacyExam = await dataStore.getDoc('exams', legacyExamId);
    if (legacyExam) {
      const [oldQs, oldKeys, oldAttempts] = await Promise.all([
        dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: legacyExamId }]),
        dataStore.listDocs('question_keys', [{ field: 'examId', op: '==', value: legacyExamId }]),
        dataStore.listDocs('attempts', [{ field: 'examId', op: '==', value: legacyExamId }]),
      ]);
      await Promise.all([
        ...oldQs.map((q) => dataStore.deleteDoc('questions', q.id)),
        ...oldKeys.map((k) => dataStore.deleteDoc('question_keys', k.id)),
        ...oldAttempts.map((a) => dataStore.deleteDoc('attempts', a.id)),
        dataStore.deleteDoc('exam_secrets', legacyExamId),
        dataStore.deleteDoc('exams', legacyExamId),
      ]);
      invalidateExamCache(legacyExamId);
    }

    await seedExamBundleIfMissing(kelas7ExamBundle, ['kelas_7']);
    await seedExamBundleIfMissing(kelas8ExamBundle, ['kelas_8']);
    await seedExamBundleIfMissing(kelas9ExamBundle, ['kelas_9']);
  }

  let sampleSeedPromise = null;
  function triggerSampleSeedOnce() {
    if (dataStore.mode !== 'firestore') return Promise.resolve();
    if (!sampleSeedPromise) {
      sampleSeedPromise = ensureSampleExamSeeded().catch((err) => {
        console.error('Sample exam seed warning:', err?.message || err);
        sampleSeedPromise = null;
      });
    }
    return sampleSeedPromise;
  }

  /**
   * Ensure user profile exists in Firestore and auto-link pre-registered enrollment by email.
   * New students start with classIds = [] (unless pre-registered by Admin) and join via class code (KLS7/KLS8/KLS9).
   */
  async function ensureUserProfile(decoded) {
    await triggerSampleSeedOnce();
    const uid = decoded.uid;
    const cached = userProfileCache.get(uid);
    if (cached && Date.now() - cached.ts < USER_CACHE_TTL_MS) {
      return cached.value;
    }

    const email = String(decoded.email || '').trim().toLowerCase();
    const existing = await dataStore.getDoc('users', uid);

    const needsEnrollmentLookup =
      email &&
      (!existing || !Array.isArray(existing.classIds) || existing.classIds.length === 0);
    const enrollments = needsEnrollmentLookup
      ? await dataStore.listDocs('enrollments', [{ field: 'email', op: '==', value: email }])
      : [];
    const enrollment = enrollments[0] || null;

    if (existing) {
      let changed = false;
      const updated = { ...existing };

      if (BOOTSTRAP_ADMIN_EMAILS.has(email) && updated.role !== 'admin') {
        updated.role = 'admin';
        changed = true;
      }

      // Clean legacy demo classId if present
      if ((updated.classIds || []).includes('kelas_9_bindo_sample')) {
        updated.classIds = (updated.classIds || []).filter((id) => id !== 'kelas_9_bindo_sample');
        changed = true;
      }

      if (enrollment) {
        const mergedClasses = [...new Set([...(updated.classIds || []), ...(enrollment.classIds || [])])];
        if (mergedClasses.length !== (updated.classIds || []).length) {
          updated.classIds = mergedClasses;
          changed = true;
        }
        if (!updated.nis && enrollment.nis) {
          updated.nis = enrollment.nis;
          changed = true;
        }
        if (enrollment.linkedUid !== uid) {
          await dataStore.setDoc('enrollments', enrollment.id, { linkedUid: uid, updatedAt: nowIso() }, true);
        }
      }

      if (changed) {
        updated.updatedAt = nowIso();
        await dataStore.setDoc('users', uid, updated, true);
      }
      setCachedUserProfile(updated);
      return updated;
    }

    let role = 'student';
    if (BOOTSTRAP_ADMIN_EMAILS.has(email)) {
      role = 'admin';
    } else {
      const existingAdmins = await dataStore.listDocs('users', [{ field: 'role', op: '==', value: 'admin' }]);
      if (existingAdmins.length === 0) {
        role = 'admin';
      }
    }

    const now = nowIso();
    const profile = {
      uid,
      email,
      // For students, do NOT copy Google account name; require student to type their real full name in Step 1.
      displayName:
        role === 'admin'
          ? toTitleCaseName(decoded.name || email.split('@')[0] || 'Admin', 120)
          : enrollment?.name
          ? toTitleCaseName(enrollment.name, 120)
          : '',
      nameConfirmed: role === 'admin',
      nis: sanitizePlainText(enrollment?.nis || '', 40),
      role,
      classIds: Array.isArray(enrollment?.classIds) ? [...new Set(enrollment.classIds)] : [],
      createdAt: now,
      updatedAt: now,
    };

    await dataStore.setDoc('users', uid, profile, false);
    if (enrollment) {
      await dataStore.setDoc('enrollments', enrollment.id, { linkedUid: uid, updatedAt: now }, true);
    }
    setCachedUserProfile(profile);
    return profile;
  }

  /**
   * Authentication middleware verifying Firebase ID token.
   * Separates token verification errors (401) from database/quota errors (503).
   */
  async function requireAuth(req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ error: 'Sesi login diperlukan.' });
    }

    let decoded;
    try {
      decoded = await verifyIdToken(token);
      if (!decoded || !decoded.uid) {
        return res.status(401).json({ error: 'Token autentikasi tidak valid.' });
      }
    } catch (_err) {
      return res.status(401).json({ error: 'Sesi login tidak valid atau telah berakhir.' });
    }

    try {
      req.authUser = decoded;
      req.userProfile = await ensureUserProfile(decoded);
      next();
    } catch (err) {
      console.error('[requireAuth] profile error:', err?.message || err);
      if (isQuotaError(err)) {
        return res.status(503).json({
          error:
            'Kuota harian database sementara penuh. Jawaban Anda tetap aman tersimpan di perangkat — jangan tutup halaman ini.',
          quotaExceeded: true,
        });
      }
      return res.status(503).json({
        error: 'Layanan database sementara sibuk. Silakan coba beberapa saat lagi.',
      });
    }
  }

  function requireAdmin(req, res, next) {
    if (req.userProfile?.role !== 'admin') {
      return res.status(403).json({ error: 'Akses khusus Administrator.' });
    }
    next();
  }

  // ==================== PUBLIC HEALTH & KEY-FREE SAMPLE PREVIEW ====================
  app.get('/api/health', async (_req, res) => {
    let seeded = false;
    try {
      if (dataStore.mode === 'firestore') {
        await triggerSampleSeedOnce();
        seeded = true;
      }
    } catch {
      seeded = false;
    }
    res.json({ ok: true, service: 'myexam', seeded, serverNow: Date.now() });
  });

  /**
   * Read-only sample exam preview for Student POV exploration BEFORE sign-in.
   * NEVER exposes answer keys, rubrics, or sample answers; saving/submitting requires Google Sign-In.
   */
  app.get('/api/public/sample-exam', async (_req, res) => {
    await triggerSampleSeedOnce();
    if (!sampleExamBundle) {
      return res.status(404).json({ error: 'Contoh ujian belum tersedia.' });
    }
    const ex = sampleExamBundle.exam;
    const questions = (sampleExamBundle.questions || []).map((q, idx) => ({
      id: `${ex.id}_q${String(idx + 1).padStart(2, '0')}`,
      number: idx + 1,
      type: q.type,
      promptHtml: q.promptHtml,
      imageId: q.imageId || '',
      points: q.points,
      options: q.options || [],
      statements: q.statements || [],
    }));
    const nowMs = Date.now();
    res.json({
      previewMode: true,
      exam: {
        id: ex.id,
        title: ex.title,
        description: ex.description,
        durationMinutes: ex.durationMinutes,
        maxTabSwitches: ex.maxTabSwitches ?? 3,
        showResultToStudent: true,
        partialScoring: true,
      },
      questions,
      attempt: {
        id: 'preview',
        status: 'in_progress',
        startedAt: new Date(nowMs).toISOString(),
        deadlineAt: new Date(nowMs + (ex.durationMinutes || 60) * 60 * 1000).toISOString(),
        answers: {},
        flaggedIds: [],
        tabSwitchCount: 0,
        clientUpdatedAt: 0,
        lastSavedAt: null,
      },
      serverNow: nowMs,
    });
  });

  // ==================== AUTH PROFILE SYNC ====================
  app.post('/api/auth/sync', requireAuth, async (req, res) => {
    res.json({ user: req.userProfile, serverNow: Date.now() });
  });

  app.patch('/api/auth/profile', requireAuth, async (req, res) => {
    const rawName = req.body?.displayName !== undefined ? req.body.displayName : req.userProfile.displayName;
    const displayName = toTitleCaseName(rawName, 120);
    const nis = sanitizePlainText(req.body?.nis ?? req.userProfile.nis ?? '', 40);
    if (!displayName || displayName.length < 2) {
      return res.status(400).json({ error: 'Nama lengkap minimal 2 huruf wajib diisi.' });
    }
    const updated = {
      ...req.userProfile,
      displayName,
      nameConfirmed: true,
      nis,
      updatedAt: nowIso(),
    };
    await dataStore.setDoc('users', req.userProfile.uid, updated, true);
    invalidateUserCache(req.userProfile.uid);
    res.json({ user: updated });
  });

  // ==================== QUESTION IMAGES ====================
  app.get('/api/images/:imageId', async (req, res) => {
    try {
      const img = await dataStore.getDoc('images', req.params.imageId);
      if (!img || !img.dataBase64) return res.status(404).end();
      const buf = Buffer.from(img.dataBase64, 'base64');
      res.setHeader('Content-Type', img.mimeType || 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  // ==================== ADMIN OVERVIEW ====================
  app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req, res) => {
    const [classes, users, enrollments, exams, attempts] = await Promise.all([
      dataStore.listDocs('classes'),
      dataStore.listDocs('users'),
      dataStore.listDocs('enrollments'),
      dataStore.listDocs('exams'),
      dataStore.listDocs('attempts'),
    ]);

    const students = users.filter((u) => u.role === 'student');
    const publishedExams = exams.filter((e) => e.status === 'published');
    const activeAttempts = attempts.filter((a) => a.status === 'in_progress');
    const submittedAttempts = attempts.filter((a) => a.status === 'submitted');
    const ungradedEssays = submittedAttempts.filter((a) => !a.essayGraded);
    const avgScore =
      submittedAttempts.length > 0
        ? Math.round(
            (submittedAttempts.reduce((sum, a) => sum + Number(a.finalScore || 0), 0) /
              submittedAttempts.length) *
              10
          ) / 10
        : 0;

    res.json({
      stats: {
        totalClasses: classes.length,
        totalStudents: Math.max(students.length, enrollments.length),
        signedInStudents: students.length,
        totalExams: exams.length,
        publishedExams: publishedExams.length,
        activeAttempts: activeAttempts.length,
        submittedAttempts: submittedAttempts.length,
        ungradedEssays: ungradedEssays.length,
        avgScore,
      },
      hasServerGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  // ==================== ADMIN CLASSES ====================
  app.get('/api/admin/classes', requireAuth, requireAdmin, async (_req, res) => {
    const [classes, users, enrollments] = await Promise.all([
      dataStore.listDocs('classes'),
      dataStore.listDocs('users'),
      dataStore.listDocs('enrollments'),
    ]);
    const enriched = classes
      .map((c) => {
        const memberUids = new Set(
          users.filter((u) => u.role === 'student' && (u.classIds || []).includes(c.id)).map((u) => u.email)
        );
        for (const e of enrollments) {
          if ((e.classIds || []).includes(c.id)) memberUids.add(e.email);
        }
        return { ...c, studentCount: memberUids.size };
      })
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'id'));
    res.json({ classes: enriched });
  });

  app.post('/api/admin/classes', requireAuth, requireAdmin, async (req, res) => {
    const name = sanitizePlainText(req.body?.name, 80);
    const description = sanitizePlainText(req.body?.description || '', 240);
    if (!name) return res.status(400).json({ error: 'Nama kelas wajib diisi.' });
    const now = nowIso();
    const code = sanitizePlainText(req.body?.code || generateClassCode(name), 20)
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, '');
    const created = await dataStore.addDoc('classes', {
      name,
      code: code || generateClassCode(name),
      description,
      createdBy: req.userProfile.uid,
      createdAt: now,
      updatedAt: now,
    });
    res.status(201).json({ classRoom: { ...created, studentCount: 0 } });
  });

  app.put('/api/admin/classes/:classId', requireAuth, requireAdmin, async (req, res) => {
    const existing = await dataStore.getDoc('classes', req.params.classId);
    if (!existing) return res.status(404).json({ error: 'Kelas tidak ditemukan.' });
    const name = sanitizePlainText(req.body?.name ?? existing.name, 80);
    const description = sanitizePlainText(req.body?.description ?? existing.description ?? '', 240);
    if (!name) return res.status(400).json({ error: 'Nama kelas wajib diisi.' });
    const updated = { ...existing, name, description, updatedAt: nowIso() };
    await dataStore.setDoc('classes', existing.id, updated, true);
    res.json({ classRoom: updated });
  });

  app.delete('/api/admin/classes/:classId', requireAuth, requireAdmin, async (req, res) => {
    const existing = await dataStore.getDoc('classes', req.params.classId);
    if (!existing) return res.status(404).json({ error: 'Kelas tidak ditemukan.' });
    await dataStore.deleteDoc('classes', existing.id);
    res.json({ ok: true });
  });

  // ==================== ADMIN STUDENTS & ENROLLMENTS ====================
  app.get('/api/admin/students', requireAuth, requireAdmin, async (_req, res) => {
    const [users, enrollments] = await Promise.all([
      dataStore.listDocs('users'),
      dataStore.listDocs('enrollments'),
    ]);

    const byEmail = new Map();
    for (const e of enrollments) {
      byEmail.set(e.email, {
        id: e.id,
        enrollmentId: e.id,
        uid: e.linkedUid || null,
        email: e.email,
        displayName: e.name,
        nis: e.nis || '',
        role: 'student',
        classIds: e.classIds || [],
        signedIn: false,
        createdAt: e.createdAt,
      });
    }
    for (const u of users) {
      const prev = byEmail.get(u.email);
      byEmail.set(u.email, {
        id: u.uid,
        enrollmentId: prev?.enrollmentId || null,
        uid: u.uid,
        email: u.email,
        displayName: u.displayName || prev?.displayName || u.email,
        nis: u.nis || prev?.nis || '',
        role: u.role,
        classIds: u.classIds?.[0]
          ? [u.classIds[0]]
          : prev?.classIds?.[0]
          ? [prev.classIds[0]]
          : [],
        signedIn: true,
        createdAt: u.createdAt,
      });
    }

    const list = [...byEmail.values()].sort((a, b) =>
      String(a.displayName).localeCompare(String(b.displayName), 'id')
    );
    res.json({ students: list });
  });

  app.post('/api/admin/students', requireAuth, requireAdmin, async (req, res) => {
    const email = sanitizePlainText(req.body?.email || '', 200).toLowerCase();
    const name = sanitizePlainText(req.body?.name || '', 120);
    const nis = sanitizePlainText(req.body?.nis || '', 40);
    const rawClassIds = Array.isArray(req.body?.classIds) ? req.body.classIds.map(String).filter(Boolean) : [];
    const singleClassIds = rawClassIds.length > 0 ? [rawClassIds[0]] : [];

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Email Google siswa yang valid wajib diisi.' });
    }
    if (!name) return res.status(400).json({ error: 'Nama siswa wajib diisi.' });

    const now = nowIso();
    const existingEnroll = await dataStore.listDocs('enrollments', [{ field: 'email', op: '==', value: email }]);
    let saved;
    if (existingEnroll[0]) {
      const nextClassIds =
        singleClassIds.length > 0
          ? singleClassIds
          : existingEnroll[0].classIds?.[0]
          ? [existingEnroll[0].classIds[0]]
          : [];
      saved = {
        ...existingEnroll[0],
        name,
        nis: nis || existingEnroll[0].nis || '',
        classIds: nextClassIds,
        updatedAt: now,
      };
      await dataStore.setDoc('enrollments', existingEnroll[0].id, saved, true);
    } else {
      saved = await dataStore.addDoc('enrollments', {
        email,
        name,
        nis,
        classIds: singleClassIds,
        linkedUid: '',
        createdAt: now,
        updatedAt: now,
      });
    }

    // Also update already signed-in user if present (strictly 1 class per student)
    const matchingUsers = await dataStore.listDocs('users', [{ field: 'email', op: '==', value: email }]);
    if (matchingUsers[0]) {
      const u = matchingUsers[0];
      const nextClassIds =
        singleClassIds.length > 0
          ? singleClassIds
          : u.classIds?.[0]
          ? [u.classIds[0]]
          : [];
      await dataStore.setDoc(
        'users',
        u.uid,
        { displayName: name, nis: nis || u.nis || '', classIds: nextClassIds, updatedAt: now },
        true
      );
    }

    invalidateUserCache();
    res.status(201).json({ student: saved });
  });

  app.post('/api/admin/students/import-csv', requireAuth, requireAdmin, async (req, res) => {
    const csvText = String(req.body?.csv || '');
    const defaultClassId = req.body?.classId ? String(req.body.classId) : '';
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      return res.status(400).json({ error: 'Data CSV kosong.' });
    }

    let imported = 0;
    let skipped = 0;
    const now = nowIso();

    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(/[,;\t]/).map((p) => p.replace(/^"|"$/g, '').trim());
      if (i === 0 && /email/i.test(lines[i])) continue; // skip header row
      const [nameRaw, emailRaw, nisRaw = ''] = parts.length >= 2 && /@/.test(parts[1])
        ? [parts[0], parts[1], parts[2] || '']
        : /@/.test(parts[0])
        ? [parts[1] || parts[0].split('@')[0], parts[0], parts[2] || '']
        : ['', '', ''];

      const email = emailRaw.toLowerCase();
      const name = sanitizePlainText(nameRaw, 120);
      const nis = sanitizePlainText(nisRaw, 40);
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) {
        skipped++;
        continue;
      }

      const classIds = defaultClassId ? [defaultClassId] : [];
      const existing = await dataStore.listDocs('enrollments', [{ field: 'email', op: '==', value: email }]);
      if (existing[0]) {
        const nextClassIds =
          classIds.length > 0 ? classIds : existing[0].classIds?.[0] ? [existing[0].classIds[0]] : [];
        await dataStore.setDoc('enrollments', existing[0].id, { name, nis, classIds: nextClassIds, updatedAt: now }, true);
      } else {
        await dataStore.addDoc('enrollments', {
          email,
          name,
          nis,
          classIds,
          linkedUid: '',
          createdAt: now,
          updatedAt: now,
        });
      }

      const users = await dataStore.listDocs('users', [{ field: 'email', op: '==', value: email }]);
      if (users[0]) {
        const nextClassIds =
          classIds.length > 0 ? classIds : users[0].classIds?.[0] ? [users[0].classIds[0]] : [];
        await dataStore.setDoc('users', users[0].uid, { classIds: nextClassIds, updatedAt: now }, true);
      }
      imported++;
    }

    invalidateUserCache();
    res.json({ ok: true, imported, skipped });
  });

  // Assign or move a student to exactly 1 class (or empty string to remove from class)
  app.put('/api/admin/students/class', requireAuth, requireAdmin, async (req, res) => {
    const email = sanitizePlainText(req.body?.email || '', 200).toLowerCase();
    const classId = sanitizePlainText(req.body?.classId || '', 80);
    if (!email) return res.status(400).json({ error: 'Email siswa wajib diisi.' });

    let cls = null;
    if (classId) {
      cls = await dataStore.getDoc('classes', classId);
      if (!cls) return res.status(404).json({ error: 'Kelas tidak ditemukan.' });
    }

    const nextClassIds = classId ? [classId] : [];
    const now = nowIso();
    const [enrolls, users] = await Promise.all([
      dataStore.listDocs('enrollments', [{ field: 'email', op: '==', value: email }]),
      dataStore.listDocs('users', [{ field: 'email', op: '==', value: email }]),
    ]);

    if (enrolls.length === 0 && users.length === 0) {
      return res.status(404).json({ error: 'Siswa tidak ditemukan.' });
    }

    await Promise.all([
      ...enrolls.map((e) => dataStore.setDoc('enrollments', e.id, { classIds: nextClassIds, updatedAt: now }, true)),
      ...users.map((u) => dataStore.setDoc('users', u.uid, { classIds: nextClassIds, updatedAt: now }, true)),
    ]);

    invalidateUserCache();
    res.json({ ok: true, email, classId: classId || '', className: cls?.name || '' });
  });

  app.post('/api/admin/classes/:classId/members', requireAuth, requireAdmin, async (req, res) => {
    const classId = req.params.classId;
    const cls = await dataStore.getDoc('classes', classId);
    if (!cls) return res.status(404).json({ error: 'Kelas tidak ditemukan.' });

    const emails = Array.isArray(req.body?.emails)
      ? req.body.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
      : [];
    const action = req.body?.action === 'remove' ? 'remove' : 'add';
    const now = nowIso();

    for (const email of emails) {
      const [enrolls, users] = await Promise.all([
        dataStore.listDocs('enrollments', [{ field: 'email', op: '==', value: email }]),
        dataStore.listDocs('users', [{ field: 'email', op: '==', value: email }]),
      ]);

      for (const e of enrolls) {
        const nextClassIds =
          action === 'add' ? [classId] : (e.classIds || []).filter((id) => id !== classId).slice(0, 1);
        await dataStore.setDoc('enrollments', e.id, { classIds: nextClassIds, updatedAt: now }, true);
      }
      for (const u of users) {
        const nextClassIds =
          action === 'add' ? [classId] : (u.classIds || []).filter((id) => id !== classId).slice(0, 1);
        await dataStore.setDoc('users', u.uid, { classIds: nextClassIds, updatedAt: now }, true);
      }
    }

    invalidateUserCache();
    res.json({ ok: true, count: emails.length });
  });

  app.patch('/api/admin/users/:uid/role', requireAuth, requireAdmin, async (req, res) => {
    const role = req.body?.role;
    if (!['admin', 'student'].includes(role)) {
      return res.status(400).json({ error: 'Peran harus admin atau student.' });
    }
    const target = await dataStore.getDoc('users', req.params.uid);
    if (!target) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    if (target.uid === req.userProfile.uid && role !== 'admin') {
      return res.status(400).json({ error: 'Anda tidak dapat menurunkan peran akun Anda sendiri.' });
    }
    await dataStore.setDoc('users', target.uid, { role, updatedAt: nowIso() }, true);
    invalidateUserCache(target.uid);
    res.json({ ok: true });
  });

  // ==================== ADMIN EXAMS ====================
  app.get('/api/admin/exams', requireAuth, requireAdmin, async (_req, res) => {
    const [exams, secrets] = await Promise.all([
      dataStore.listDocs('exams'),
      dataStore.listDocs('exam_secrets'),
    ]);
    const secretMap = new Map(secrets.map((s) => [s.examId || s.id, s.token]));
    const enriched = exams
      .map((e) => ({ ...e, token: secretMap.get(e.id) || '' }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ exams: enriched });
  });

  app.post('/api/admin/exams', requireAuth, requireAdmin, async (req, res) => {
    const title = sanitizePlainText(req.body?.title, 140);
    const description = sanitizePlainText(req.body?.description || '', 1000);
    const classIds = Array.isArray(req.body?.classIds) ? [...new Set(req.body.classIds.map(String))] : [];
    const durationMinutes = Number(req.body?.durationMinutes || 60);
    const startTime = req.body?.startTime ? new Date(req.body.startTime).toISOString() : nowIso();
    const endTime = req.body?.endTime
      ? new Date(req.body.endTime).toISOString()
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    if (!title) return res.status(400).json({ error: 'Nama ujian wajib diisi.' });
    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
      return res.status(400).json({ error: 'Durasi ujian harus antara 1 sampai 1440 menit.' });
    }
    if (new Date(endTime).getTime() <= new Date(startTime).getTime()) {
      return res.status(400).json({ error: 'Waktu selesai jadwal harus setelah waktu mulai.' });
    }

    const now = nowIso();
    const token =
      sanitizePlainText(req.body?.token || '', 24)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '') || generateExamToken(6);

    const exam = await dataStore.addDoc('exams', {
      title,
      description,
      classIds,
      durationMinutes: Math.round(durationMinutes),
      startTime,
      endTime,
      status: ['draft', 'published', 'closed'].includes(req.body?.status) ? req.body.status : 'draft',
      requireToken: Boolean(req.body?.requireToken),
      shuffleQuestions: Boolean(req.body?.shuffleQuestions),
      shuffleOptions: Boolean(req.body?.shuffleOptions),
      maxTabSwitches: Math.max(0, Math.min(20, Math.floor(Number(req.body?.maxTabSwitches ?? 3)))),
      showResultToStudent: req.body?.showResultToStudent !== false,
      partialScoring: req.body?.partialScoring !== false,
      questionCount: 0,
      totalPoints: 0,
      createdBy: req.userProfile.uid,
      createdAt: now,
      updatedAt: now,
    });

    await dataStore.setDoc('exam_secrets', exam.id, { examId: exam.id, token, updatedAt: now }, false);
    invalidateExamCache(exam.id);
    res.status(201).json({ exam: { ...exam, token } });
  });

  app.put('/api/admin/exams/:examId', requireAuth, requireAdmin, async (req, res) => {
    const existing = await dataStore.getDoc('exams', req.params.examId);
    if (!existing) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });

    const title = sanitizePlainText(req.body?.title ?? existing.title, 140);
    const description = sanitizePlainText(req.body?.description ?? existing.description ?? '', 1000);
    const classIds = Array.isArray(req.body?.classIds)
      ? [...new Set(req.body.classIds.map(String))]
      : existing.classIds;
    const durationMinutes = Number(req.body?.durationMinutes ?? existing.durationMinutes);
    const startTime = req.body?.startTime ? new Date(req.body.startTime).toISOString() : existing.startTime;
    const endTime = req.body?.endTime ? new Date(req.body.endTime).toISOString() : existing.endTime;

    if (!title) return res.status(400).json({ error: 'Nama ujian wajib diisi.' });
    if (!Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
      return res.status(400).json({ error: 'Durasi ujian harus antara 1 sampai 1440 menit.' });
    }
    if (new Date(endTime).getTime() <= new Date(startTime).getTime()) {
      return res.status(400).json({ error: 'Waktu selesai jadwal harus setelah waktu mulai.' });
    }

    const nextStatus = ['draft', 'published', 'closed'].includes(req.body?.status) ? req.body.status : existing.status;
    if (nextStatus === 'published' && Number(existing.questionCount || 0) > 0) {
      const currentTotal = round2(Number(existing.totalPoints || 0));
      if (Math.abs(currentTotal - 100) >= 0.01) {
        return res.status(400).json({
          error: `Total bobot poin ujian saat ini ${currentTotal} poin. Wajib tepat 100 poin sebelum ujian dipublikasikan.`,
        });
      }
    }

    const now = nowIso();
    const updated = {
      ...existing,
      title,
      description,
      classIds,
      durationMinutes: Math.round(durationMinutes),
      startTime,
      endTime,
      status: nextStatus,
      requireToken: req.body?.requireToken !== undefined ? Boolean(req.body.requireToken) : existing.requireToken,
      shuffleQuestions:
        req.body?.shuffleQuestions !== undefined ? Boolean(req.body.shuffleQuestions) : existing.shuffleQuestions,
      shuffleOptions:
        req.body?.shuffleOptions !== undefined ? Boolean(req.body.shuffleOptions) : existing.shuffleOptions,
      maxTabSwitches:
        req.body?.maxTabSwitches !== undefined
          ? Math.max(0, Math.min(20, Math.floor(Number(req.body.maxTabSwitches))))
          : existing.maxTabSwitches,
      showResultToStudent:
        req.body?.showResultToStudent !== undefined
          ? Boolean(req.body.showResultToStudent)
          : existing.showResultToStudent,
      partialScoring:
        req.body?.partialScoring !== undefined ? Boolean(req.body.partialScoring) : existing.partialScoring,
      updatedAt: now,
    };

    await dataStore.setDoc('exams', existing.id, updated, true);

    let token = (await dataStore.getDoc('exam_secrets', existing.id))?.token || '';
    if (typeof req.body?.token === 'string' && req.body.token.trim()) {
      token = req.body.token.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
      if (token) {
        await dataStore.setDoc('exam_secrets', existing.id, { examId: existing.id, token, updatedAt: now }, true);
      }
    }

    invalidateExamCache(existing.id);
    res.json({ exam: { ...updated, token } });
  });

  app.post('/api/admin/exams/:examId/regenerate-token', requireAuth, requireAdmin, async (req, res) => {
    const existing = await dataStore.getDoc('exams', req.params.examId);
    if (!existing) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });
    const token = generateExamToken(6);
    await dataStore.setDoc('exam_secrets', existing.id, { examId: existing.id, token, updatedAt: nowIso() }, false);
    invalidateExamCache(existing.id);
    res.json({ token });
  });

  app.delete('/api/admin/exams/:examId', requireAuth, requireAdmin, async (req, res) => {
    const examId = req.params.examId;
    const existing = await dataStore.getDoc('exams', examId);
    if (!existing) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });

    const attempts = await dataStore.listDocs('attempts', [{ field: 'examId', op: '==', value: examId }]);
    if (attempts.length > 0 && req.query.force !== '1') {
      return res.status(409).json({
        error: `Ujian ini sudah memiliki ${attempts.length} riwayat pengerjaan siswa. Gunakan konfirmasi hapus paksa jika benar-benar ingin menghapus.`,
      });
    }

    const [questions, keys] = await Promise.all([
      dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]),
      dataStore.listDocs('question_keys', [{ field: 'examId', op: '==', value: examId }]),
    ]);
    await Promise.all([
      ...questions.map((q) => dataStore.deleteDoc('questions', q.id)),
      ...keys.map((k) => dataStore.deleteDoc('question_keys', k.id)),
      ...attempts.map((a) => dataStore.deleteDoc('attempts', a.id)),
      dataStore.deleteDoc('exam_secrets', examId),
      dataStore.deleteDoc('exams', examId),
    ]);
    invalidateExamCache(examId);
    res.json({ ok: true });
  });

  // ==================== ADMIN QUESTIONS & IMAGES ====================
  async function syncExamQuestionStats(examId) {
    const questions = await dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]);
    const totalPoints = round2(questions.reduce((sum, q) => sum + getQuestionTotalPoints(q), 0));
    await dataStore.setDoc(
      'exams',
      examId,
      { questionCount: questions.length, totalPoints, updatedAt: nowIso() },
      true
    );
    invalidateExamCache(examId);
    return { questionCount: questions.length, totalPoints };
  }

  async function recalculateSubmittedAttempts(examId, now) {
    const attempts = await dataStore.listDocs('attempts', [{ field: 'examId', op: '==', value: examId }]);
    const submittedAttempts = attempts.filter((a) => a.status === 'submitted');
    if (submittedAttempts.length === 0) return 0;
    const { exam, questions, keysById } = await getExamWithQuestionsCached(examId);
    let recalculated = 0;
    await Promise.all(
      submittedAttempts.map(async (att) => {
        const score = computeAttemptScore({
          questions,
          keysById,
          answers: att.answers || {},
          essayGrades: att.essayGrades || {},
          partialScoring: exam?.partialScoring !== false,
        });
        await dataStore.setDoc(
          'attempts',
          att.id,
          {
            autoScore: score.autoScore,
            autoMaxScore: score.autoMaxScore,
            essayScore: score.essayScore,
            essayMaxScore: score.essayMaxScore,
            finalScore: score.finalScore,
            maxScore: score.maxScore,
            essayGraded: score.essayGraded,
            questionBreakdown: score.questionBreakdown,
            updatedAt: now,
          },
          true
        );
        recalculated++;
      })
    );
    return recalculated;
  }

  app.post('/api/admin/images', requireAuth, requireAdmin, imageUpload.single('image'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'File gambar wajib dipilih.' });
    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(req.file.mimetype)) {
      return res.status(400).json({ error: 'Format gambar harus PNG, JPG, atau WebP (maks. 700 KB).' });
    }
    const imageId = crypto.randomBytes(12).toString('hex');
    await dataStore.setDoc(
      'images',
      imageId,
      {
        examId: sanitizePlainText(req.body?.examId || 'general', 80),
        mimeType: req.file.mimetype,
        dataBase64: req.file.buffer.toString('base64'),
        uploadedBy: req.userProfile.uid,
        createdAt: nowIso(),
      },
      false
    );
    res.status(201).json({ imageId, url: `/api/images/${imageId}` });
  });

  app.get('/api/admin/exams/:examId/questions', requireAuth, requireAdmin, async (req, res) => {
    const examId = req.params.examId;
    const exam = await dataStore.getDoc('exams', examId);
    if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });

    const [questions, keys, attempts] = await Promise.all([
      dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]),
      dataStore.listDocs('question_keys', [{ field: 'examId', op: '==', value: examId }]),
      dataStore.listDocs('attempts', [{ field: 'examId', op: '==', value: examId }]),
    ]);
    const keyMap = new Map(keys.map((k) => [k.questionId || k.id, k]));
    const locked = attempts.length > 0;
    const merged = questions
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((q) => {
        const k = keyMap.get(q.id) || {};
        return {
          ...q,
          correctOptionIds: k.correctOptionIds || [],
          correctMap: k.correctMap || {},
          sampleAnswer: k.sampleAnswer || '',
          reasonSampleAnswer: k.reasonSampleAnswer || '',
        };
      });
    res.json({ exam, questions: merged, locked, attemptCount: attempts.length });
  });

  app.post('/api/admin/exams/:examId/questions', requireAuth, requireAdmin, async (req, res) => {
    const examId = req.params.examId;
    const exam = await dataStore.getDoc('exams', examId);
    if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });

    const v = validateQuestionPayload(req.body);
    if (!v.valid) return res.status(400).json({ error: v.errors.join(' ') });

    const existing = await dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]);
    const currentTotal = round2(existing.reduce((sum, q) => sum + getQuestionTotalPoints(q), 0));
    const addedPts = getQuestionTotalPoints(v.questionData);
    const projectedTotal = round2(currentTotal + addedPts);
    if (projectedTotal > 100.001) {
      return res.status(400).json({
        error: `Total poin ujian akan menjadi ${projectedTotal} poin (melebihi batas maksimal 100 poin). Sisa poin tersedia: ${round2(Math.max(0, 100 - currentTotal))} poin.`,
      });
    }

    const nextOrder = existing.length > 0 ? Math.max(...existing.map((q) => Number(q.order || 0))) + 1 : 1;
    const now = nowIso();

    const created = await dataStore.addDoc('questions', {
      examId,
      order: nextOrder,
      ...v.questionData,
      createdAt: now,
      updatedAt: now,
    });

    await dataStore.setDoc(
      'question_keys',
      created.id,
      { examId, questionId: created.id, ...v.keyData, updatedAt: now },
      false
    );

    const stats = await syncExamQuestionStats(examId);
    res.status(201).json({ question: { ...created, ...v.keyData }, totalPoints: stats.totalPoints });
  });

  // Batch update question weights (points + reasonPoints) — STRICTLY requires total === 100
  app.put('/api/admin/exams/:examId/questions/weights', requireAuth, requireAdmin, async (req, res) => {
    const examId = req.params.examId;
    const exam = await dataStore.getDoc('exams', examId);
    if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });

    const updates = Array.isArray(req.body?.weights) ? req.body.weights : [];
    if (updates.length === 0) {
      return res.status(400).json({ error: 'Daftar bobot poin kosong.' });
    }

    const existing = await dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]);
    const byId = new Map(existing.map((q) => [q.id, q]));
    const updateMap = new Map();
    for (const item of updates) {
      if (!item?.id || !byId.has(item.id)) continue;
      const q = byId.get(item.id);
      const pts = Number(item.points);
      const reasonPts = q.type === 'benar_salah' ? Number(item.reasonPoints ?? 0) : 0;
      if (!Number.isFinite(pts) || pts <= 0 || pts > 100) {
        return res.status(400).json({ error: 'Setiap bobot poin soal harus antara 0.5 sampai 100.' });
      }
      if (!Number.isFinite(reasonPts) || reasonPts < 0 || reasonPts > 100) {
        return res.status(400).json({ error: 'Setiap bobot poin alasan harus antara 0 sampai 100.' });
      }
      updateMap.set(item.id, {
        points: round2(pts),
        reasonPoints: round2(reasonPts),
        requireReason: q.type === 'benar_salah' ? reasonPts > 0 : false,
      });
    }

    const projectedTotal = round2(
      existing.reduce((sum, q) => {
        const u = updateMap.get(q.id);
        return sum + getQuestionTotalPoints(u ? { ...q, ...u } : q);
      }, 0)
    );
    if (Math.abs(projectedTotal - 100) >= 0.01) {
      return res.status(400).json({
        error: `Total bobot poin saat ini ${projectedTotal} poin. Total poin wajib tepat 100 agar dapat disimpan.`,
      });
    }

    const now = nowIso();
    await Promise.all(
      [...updateMap.entries()].map(([qId, u]) =>
        dataStore.setDoc(
          'questions',
          qId,
          {
            points: u.points,
            reasonPoints: u.reasonPoints,
            requireReason: u.requireReason,
            updatedAt: now,
          },
          true
        )
      )
    );

    const stats = await syncExamQuestionStats(examId);
    const recalculatedAttempts = await recalculateSubmittedAttempts(examId, now);
    res.json({ ok: true, totalPoints: stats.totalPoints, recalculatedAttempts });
  });

  app.put('/api/admin/exams/:examId/questions/:questionId', requireAuth, requireAdmin, async (req, res) => {
    const { examId, questionId } = req.params;
    const existing = await dataStore.getDoc('questions', questionId);
    if (!existing || existing.examId !== examId) {
      return res.status(404).json({ error: 'Soal tidak ditemukan.' });
    }

    const [attempts, allQuestions] = await Promise.all([
      dataStore.listDocs('attempts', [{ field: 'examId', op: '==', value: examId }]),
      dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]),
    ]);
    const hasAttempts = attempts.length > 0;
    if (hasAttempts && req.body?.type && req.body.type !== existing.type) {
      return res.status(409).json({
        error:
          'Jenis soal tidak dapat diganti karena ujian sudah memiliki jawaban siswa. Anda tetap dapat mengedit teks, opsi, kunci jawaban, rubrik, dan bobot poin.',
      });
    }

    const v = validateQuestionPayload({
      ...req.body,
      type: hasAttempts ? existing.type : req.body?.type,
    });
    if (!v.valid) return res.status(400).json({ error: v.errors.join(' ') });

    const otherTotal = round2(
      allQuestions.filter((q) => q.id !== questionId).reduce((sum, q) => sum + getQuestionTotalPoints(q), 0)
    );
    const projectedTotal = round2(otherTotal + getQuestionTotalPoints(v.questionData));
    if (projectedTotal > 100.001) {
      return res.status(400).json({
        error: `Total poin ujian akan menjadi ${projectedTotal} poin (melebihi batas maksimal 100 poin). Maksimal poin untuk soal ini: ${round2(Math.max(0, 100 - otherTotal))} poin.`,
      });
    }

    const now = nowIso();
    const updated = {
      ...existing,
      ...v.questionData,
      order: Number.isFinite(Number(req.body?.order)) ? Number(req.body.order) : existing.order,
      updatedAt: now,
    };
    await dataStore.setDoc('questions', questionId, updated, true);
    await dataStore.setDoc(
      'question_keys',
      questionId,
      { examId, questionId, ...v.keyData, updatedAt: now },
      false
    );

    const stats = await syncExamQuestionStats(examId);
    const recalculatedAttempts = await recalculateSubmittedAttempts(examId, now);

    res.json({
      question: { ...updated, ...v.keyData },
      totalPoints: stats.totalPoints,
      recalculatedAttempts,
    });
  });

  app.delete('/api/admin/exams/:examId/questions/:questionId', requireAuth, requireAdmin, async (req, res) => {
    const { examId, questionId } = req.params;
    const existing = await dataStore.getDoc('questions', questionId);
    if (!existing || existing.examId !== examId) {
      return res.status(404).json({ error: 'Soal tidak ditemukan.' });
    }
    const attempts = await dataStore.listDocs('attempts', [{ field: 'examId', op: '==', value: examId }]);
    if (attempts.length > 0) {
      return res.status(409).json({
        error: 'Soal tidak dapat dihapus karena ujian sudah memiliki jawaban siswa.',
      });
    }
    await Promise.all([
      dataStore.deleteDoc('questions', questionId),
      dataStore.deleteDoc('question_keys', questionId),
    ]);
    await syncExamQuestionStats(examId);
    res.json({ ok: true });
  });

  app.delete('/api/admin/exams/:examId/questions', requireAuth, requireAdmin, async (req, res) => {
    const examId = req.params.examId;
    const attempts = await dataStore.listDocs('attempts', [{ field: 'examId', op: '==', value: examId }]);
    if (attempts.length > 0) {
      return res.status(409).json({
        error: 'Seluruh penghapusan ditolak karena ujian sudah memiliki jawaban siswa.',
      });
    }
    const [questions, keys] = await Promise.all([
      dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]),
      dataStore.listDocs('question_keys', [{ field: 'examId', op: '==', value: examId }]),
    ]);
    await Promise.all([
      ...questions.map((q) => dataStore.deleteDoc('questions', q.id)),
      ...keys.map((k) => dataStore.deleteDoc('question_keys', k.id)),
    ]);
    await syncExamQuestionStats(examId);
    res.json({ ok: true, deleted: questions.length });
  });

  // ==================== ADMIN PDF IMPORT & BATCH SAVE ====================
  app.post('/api/admin/exams/:examId/import-pdf', requireAuth, requireAdmin, pdfUpload.single('pdf'), async (req, res) => {
    try {
      const exam = await dataStore.getDoc('exams', req.params.examId);
      if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });
      if (!req.file) return res.status(400).json({ error: 'Pilih file PDF terlebih dahulu (maks. 10 MB).' });

      const existing = await dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: req.params.examId }]);
      const existingTotal = round2(existing.reduce((s, q) => s + getQuestionTotalPoints(q), 0));
      const remainingTarget = existingTotal > 0 && existingTotal < 100 ? round2(100 - existingTotal) : 100;

      const counts = {
        pg_kompleks: Number(req.body?.pgCount ?? 4),
        benar_salah: Number(req.body?.bsCount ?? 3),
        esai: Number(req.body?.esaiCount ?? 2),
      };
      const difficulty = sanitizePlainText(req.body?.difficulty || 'sedang', 30);
      const topic = sanitizePlainText(req.body?.topic || '', 150);
      const apiKey =
        String(req.headers['x-gemini-api-key'] || '').trim() ||
        String(process.env.GEMINI_API_KEY || '').trim();

      const result = await generateQuestionsFromPdf({
        buffer: req.file.buffer,
        counts,
        difficulty,
        topic,
        apiKey,
        targetTotal: remainingTarget,
      });

      if (!result.ok) {
        return res.status(422).json({ error: result.message, code: result.code });
      }

      res.json({ ...result, existingTotal, targetTotal: remainingTarget });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Gagal memproses file PDF.' });
    }
  });

  app.post('/api/admin/exams/:examId/questions/batch', requireAuth, requireAdmin, async (req, res) => {
    const examId = req.params.examId;
    const exam = await dataStore.getDoc('exams', examId);
    if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });

    const items = Array.isArray(req.body?.questions) ? req.body.questions : [];
    if (items.length === 0) {
      return res.status(400).json({ error: 'Daftar draf soal kosong.' });
    }

    const validated = [];
    for (let i = 0; i < items.length; i++) {
      const v = validateQuestionPayload(items[i]);
      if (!v.valid) {
        return res.status(400).json({ error: `Soal #${i + 1} tidak valid: ${v.errors.join(' ')}` });
      }
      validated.push(v);
    }

    const existing = await dataStore.listDocs('questions', [{ field: 'examId', op: '==', value: examId }]);
    const existingTotal = round2(existing.reduce((s, q) => s + getQuestionTotalPoints(q), 0));
    const batchTotal = round2(validated.reduce((s, v) => s + getQuestionTotalPoints(v.questionData), 0));
    const projectedTotal = round2(existingTotal + batchTotal);
    if (Math.abs(projectedTotal - 100) >= 0.01) {
      return res.status(400).json({
        error: `Total bobot poin ujian akan menjadi ${projectedTotal} poin (soal lama ${existingTotal} + soal baru ${batchTotal}). Total poin wajib tepat 100 agar soal dapat disimpan.`,
      });
    }

    let nextOrder = existing.length > 0 ? Math.max(...existing.map((q) => Number(q.order || 0))) + 1 : 1;
    const now = nowIso();
    const saved = [];

    for (const v of validated) {
      const created = await dataStore.addDoc('questions', {
        examId,
        order: nextOrder++,
        ...v.questionData,
        createdAt: now,
        updatedAt: now,
      });
      await dataStore.setDoc(
        'question_keys',
        created.id,
        { examId, questionId: created.id, ...v.keyData, updatedAt: now },
        false
      );
      saved.push({ ...created, ...v.keyData });
    }

    const stats = await syncExamQuestionStats(examId);
    res.status(201).json({ ok: true, savedCount: saved.length, totalPoints: stats.totalPoints, questions: saved });
  });

  // ==================== ADMIN MONITORING, GRADING & REPORTS ====================
  async function getFilteredAttempts({ examId, classId, status }) {
    const filters = [];
    if (examId && examId !== 'all') filters.push({ field: 'examId', op: '==', value: examId });
    if (status && status !== 'all') filters.push({ field: 'status', op: '==', value: status });

    let attempts = await dataStore.listDocs('attempts', filters);
    if (classId && classId !== 'all') {
      attempts = attempts.filter((a) => Array.isArray(a.classIds) && a.classIds.includes(classId));
    }
    attempts.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return attempts;
  }

  app.get('/api/admin/attempts', requireAuth, requireAdmin, async (req, res) => {
    const attempts = await getFilteredAttempts({
      examId: req.query.examId,
      classId: req.query.classId,
      status: req.query.status,
    });
    res.json({ attempts, serverNow: Date.now() });
  });

  app.get('/api/admin/attempts/:attemptId', requireAuth, requireAdmin, async (req, res) => {
    const attempt = await dataStore.getDoc('attempts', req.params.attemptId);
    if (!attempt) return res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });

    const { exam, questions, keysById } = await getExamWithQuestionsCached(attempt.examId);
    const fullQuestions = questions.map((q) => {
      const k = keysById.get(q.id) || {};
      return {
        ...q,
        correctOptionIds: k.correctOptionIds || [],
        correctMap: k.correctMap || {},
        sampleAnswer: k.sampleAnswer || '',
        reasonSampleAnswer: k.reasonSampleAnswer || '',
      };
    });

    res.json({ attempt, exam, questions: fullQuestions });
  });

  app.post('/api/admin/attempts/:attemptId/grade-essay', requireAuth, requireAdmin, async (req, res) => {
    const attempt = await dataStore.getDoc('attempts', req.params.attemptId);
    if (!attempt) return res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });

    const questionId = String(req.body?.questionId || '');
    const score = Number(req.body?.score);
    const feedback = sanitizePlainText(req.body?.feedback || '', 1000);

    const { exam, questions, keysById } = await getExamWithQuestionsCached(attempt.examId);
    const q = questions.find(
      (item) =>
        item.id === questionId &&
        (item.type === 'esai' || (item.type === 'benar_salah' && Number(item.reasonPoints) > 0))
    );
    if (!q) return res.status(404).json({ error: 'Soal esai atau alasan Benar/Salah tidak ditemukan pada ujian ini.' });

    const maxPts = q.type === 'benar_salah' ? Number(q.reasonPoints) : Number(q.points);
    if (!Number.isFinite(score) || score < 0 || score > maxPts) {
      return res.status(400).json({ error: `Skor harus antara 0 sampai ${maxPts}.` });
    }

    const essayGrades = {
      ...(attempt.essayGrades || {}),
      [questionId]: {
        score: Math.round(score * 100) / 100,
        maxScore: maxPts,
        feedback,
        gradedBy: req.userProfile.email,
        gradedAt: nowIso(),
      },
    };

    const computed = computeAttemptScore({
      questions,
      keysById,
      answers: attempt.answers || {},
      essayGrades,
      partialScoring: exam?.partialScoring !== false,
    });

    const updated = {
      ...attempt,
      essayGrades,
      ...computed,
      updatedAt: nowIso(),
    };
    await dataStore.setDoc('attempts', attempt.id, updated, true);
    res.json({ attempt: updated });
  });

  app.post('/api/admin/attempts/grade-essays-batch', requireAuth, requireAdmin, async (req, res) => {
    const attemptIds = Array.isArray(req.body?.attemptIds) ? req.body.attemptIds.map(String) : [];
    const apiKey =
      String(req.headers['x-gemini-api-key'] || '').trim() ||
      String(process.env.GEMINI_API_KEY || '').trim();

    let attempts = [];
    if (attemptIds.length > 0) {
      const fetched = await Promise.all(attemptIds.map((id) => dataStore.getDoc('attempts', id)));
      attempts = fetched.filter((a) => a && a.status === 'submitted');
    } else {
      attempts = await getFilteredAttempts({
        examId: req.body?.examId,
        classId: req.body?.classId,
        status: 'submitted',
      });
    }

    let gradedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const attempt of attempts) {
      const { exam, questions, keysById } = await getExamWithQuestionsCached(attempt.examId);
      const manualQs = questions.filter(
        (q) => q.type === 'esai' || (q.type === 'benar_salah' && Number(q.reasonPoints) > 0)
      );
      if (manualQs.length === 0) continue;

      const essayGrades = { ...(attempt.essayGrades || {}) };
      let mutated = false;

      for (const q of manualQs) {
        if (essayGrades[q.id] && Number.isFinite(Number(essayGrades[q.id].score))) {
          skippedCount++;
          continue;
        }
        try {
          const key = keysById.get(q.id) || {};
          const isBsReason = q.type === 'benar_salah';
          const maxPts = isBsReason ? Number(q.reasonPoints) : Number(q.points);
          const studentAnswer = isBsReason
            ? String(attempt.answers?.[q.id]?._reason || '')
            : String(attempt.answers?.[q.id] || '');
          const promptForGrader = isBsReason
            ? `${q.promptHtml} Pernyataan: ${(q.statements || []).map((s) => s.text).join('; ')}`
            : q.promptHtml;
          const resGrade = await gradeEssayAnswer({
            promptHtml: promptForGrader,
            rubric: isBsReason ? q.reasonRubric : q.rubric,
            sampleAnswer: isBsReason ? key.reasonSampleAnswer : key.sampleAnswer,
            studentAnswer,
            maxPoints: maxPts,
            apiKey,
          });
          essayGrades[q.id] = {
            score: resGrade.score,
            maxScore: maxPts,
            feedback: resGrade.feedback,
            gradedBy: resGrade.mode === 'ai' ? 'AI Gemini' : 'Auto-Rubrik',
            gradedAt: nowIso(),
          };
          mutated = true;
          gradedCount++;
        } catch {
          failedCount++;
        }
      }

      if (mutated) {
        const computed = computeAttemptScore({
          questions,
          keysById,
          answers: attempt.answers || {},
          essayGrades,
          partialScoring: exam?.partialScoring !== false,
        });
        await dataStore.setDoc(
          'attempts',
          attempt.id,
          { ...attempt, essayGrades, ...computed, updatedAt: nowIso() },
          true
        );
      }
    }

    res.json({ ok: true, gradedCount, skippedCount, failedCount });
  });

  app.post('/api/admin/attempts/:attemptId/extend-time', requireAuth, requireAdmin, async (req, res) => {
    const attempt = await dataStore.getDoc('attempts', req.params.attemptId);
    if (!attempt) return res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });

    const rawMinutes = Number(req.body?.minutes ?? 5);
    const minutes = Number.isFinite(rawMinutes) ? Math.max(1, Math.min(120, Math.round(rawMinutes))) : 5;
    const nowMs = Date.now();
    const existingDeadlineMs = new Date(attempt.deadlineAt).getTime();
    const baseMs =
      attempt.status === 'submitted' || !Number.isFinite(existingDeadlineMs)
        ? nowMs
        : Math.max(nowMs, existingDeadlineMs);

    const nextDeadlineAt = new Date(baseMs + minutes * 60 * 1000).toISOString();
    const totalExtendedMinutes = Number(attempt.timeExtendedMinutes || 0) + minutes;
    const now = nowIso();

    const patch = {
      status: 'in_progress',
      deadlineAt: nextDeadlineAt,
      timeExtendedMinutes: totalExtendedMinutes,
      lastExtendedBy: req.userProfile.email,
      lastExtendedAt: now,
      updatedAt: now,
    };

    const updated = { ...attempt, ...patch };
    await dataStore.setDoc('attempts', attempt.id, patch, true);
    res.json({
      ok: true,
      attempt: updated,
      addedMinutes: minutes,
      totalExtendedMinutes,
      wasReopened: attempt.status === 'submitted',
    });
  });

  app.delete('/api/admin/attempts/:attemptId', requireAuth, requireAdmin, async (req, res) => {
    const attempt = await dataStore.getDoc('attempts', req.params.attemptId);
    if (!attempt) return res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });
    await dataStore.deleteDoc('attempts', attempt.id);
    res.json({ ok: true });
  });

  async function resolveClassLabel(classId) {
    if (!classId || classId === 'all') return { label: 'Semua Kelas', slug: 'semua-kelas' };
    const cls = await dataStore.getDoc('classes', String(classId));
    const name = cls?.name || String(classId);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'kelas';
    return { label: cls?.code ? `${name} (${cls.code})` : name, slug };
  }

  app.get('/api/admin/reports/csv', requireAuth, requireAdmin, async (req, res) => {
    const [rows, clsMeta] = await Promise.all([
      getFilteredAttempts({
        examId: req.query.examId,
        classId: req.query.classId,
        status: req.query.status,
      }),
      resolveClassLabel(req.query.classId),
    ]);
    const csv = generateCsvReport(rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="rekap-nilai-${clsMeta.slug}-myexam.csv"`);
    res.send(csv);
  });

  app.get('/api/admin/reports/pdf', requireAuth, requireAdmin, async (req, res) => {
    const [rows, clsMeta] = await Promise.all([
      getFilteredAttempts({
        examId: req.query.examId,
        classId: req.query.classId,
        status: req.query.status,
      }),
      resolveClassLabel(req.query.classId),
    ]);
    const pdfBuf = await generatePdfReport({
      title: `Rekap Nilai ${clsMeta.label} — MyExam`,
      subtitle: `Dicetak oleh ${req.userProfile.displayName} · ${new Date().toLocaleString('id-ID')}`,
      rows,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="rekap-nilai-${clsMeta.slug}-myexam.pdf"`);
    res.send(pdfBuf);
  });

  // ==================== STUDENT PORTAL & EXAM ENGINE ====================
  app.post('/api/student/join-class', requireAuth, async (req, res) => {
    const code = sanitizePlainText(req.body?.code || '', 24)
      .toUpperCase()
      .replace(/\s+/g, '');
    if (!code) return res.status(400).json({ error: 'Kode kelas wajib diisi (contoh: KLS7, KLS8, atau KLS9).' });
    const matches = await dataStore.listDocs('classes', [{ field: 'code', op: '==', value: code }]);
    const cls = matches[0];
    if (!cls) {
      return res.status(404).json({
        error: `Kode kelas "${code}" tidak ditemukan. Periksa kembali kode dari guru/admin (contoh: KLS7, KLS8, KLS9).`,
      });
    }

    const currentClassIds = Array.isArray(req.userProfile.classIds)
      ? req.userProfile.classIds.filter(Boolean)
      : [];
    if (
      req.userProfile.role !== 'admin' &&
      currentClassIds.length > 0 &&
      !currentClassIds.includes(cls.id)
    ) {
      const existingCls = await dataStore.getDoc('classes', currentClassIds[0]);
      const existingLabel = existingCls ? `${existingCls.name} (${existingCls.code})` : currentClassIds[0];
      return res.status(409).json({
        error: `Anda sudah terdaftar di ${existingLabel}. Setiap siswa hanya dapat terdaftar pada 1 kelas. Hubungi Guru/Admin jika ingin pindah kelas.`,
      });
    }

    const classIds = [cls.id];
    const displayName = req.body?.displayName
      ? toTitleCaseName(req.body.displayName, 120)
      : req.userProfile.displayName;
    const nis = req.body?.nis !== undefined ? sanitizePlainText(req.body.nis, 40) : req.userProfile.nis;

    const updated = {
      ...req.userProfile,
      displayName: displayName || req.userProfile.displayName,
      nameConfirmed: req.userProfile.nameConfirmed || Boolean(displayName),
      nis,
      classIds,
      updatedAt: nowIso(),
    };
    await dataStore.setDoc('users', req.userProfile.uid, updated, true);
    invalidateUserCache(req.userProfile.uid);
    res.json({ ok: true, classRoom: cls, user: updated });
  });

  app.get('/api/student/exams', requireAuth, async (req, res) => {
    const user = req.userProfile;
    const isAdminPreview = user.role === 'admin';
    const [allExams, classes, myAttempts] = await Promise.all([
      dataStore.listDocs('exams'),
      dataStore.listDocs('classes'),
      dataStore.listDocs('attempts', [{ field: 'studentUid', op: '==', value: user.uid }]),
    ]);

    const classMap = new Map(classes.map((c) => [c.id, c.name]));
    const attemptMap = new Map(myAttempts.map((a) => [a.examId, a]));

    const visibleExams = allExams
      .filter((e) => {
        if (isAdminPreview) return e.status !== 'draft' || req.query.includeDraft === '1';
        if (e.status === 'draft') return false;
        const userClasses = new Set(user.classIds || []);
        return (e.classIds || []).some((cid) => userClasses.has(cid));
      })
      .map((e) => {
        const attempt = attemptMap.get(e.id);
        return {
          ...e,
          classNames: (e.classIds || []).map((cid) => classMap.get(cid)).filter(Boolean),
          attempt: attempt
            ? {
                id: attempt.id,
                status: attempt.status,
                startedAt: attempt.startedAt,
                deadlineAt: attempt.deadlineAt,
                submittedAt: attempt.submittedAt || null,
                answeredCount: attempt.answeredCount || 0,
                totalQuestions: attempt.totalQuestions || e.questionCount || 0,
                finalScore: e.showResultToStudent ? attempt.finalScore : null,
                autoScore: e.showResultToStudent ? attempt.autoScore : null,
                autoMaxScore: e.showResultToStudent ? attempt.autoMaxScore : null,
                essayScore: e.showResultToStudent ? attempt.essayScore : null,
                essayMaxScore: e.showResultToStudent ? attempt.essayMaxScore : null,
                essayGraded: attempt.essayGraded,
              }
            : null,
        };
      })
      .sort((a, b) => String(b.startTime || '').localeCompare(String(a.startTime || '')));

    const myClasses = classes.filter((c) => (user.classIds || []).includes(c.id));
    res.json({ exams: visibleExams, classes: myClasses, serverNow: Date.now() });
  });

  /**
   * Helper: build student-safe ordered question list (NEVER includes answer keys or rubrics).
   */
  function buildStudentQuestions(questions, questionOrder, optionOrders) {
    const byId = new Map(questions.map((q) => [q.id, q]));
    const orderedIds = Array.isArray(questionOrder) && questionOrder.length > 0
      ? questionOrder.filter((id) => byId.has(id))
      : questions.map((q) => q.id);

    return orderedIds.map((id, idx) => {
      const q = byId.get(id);
      let options = q.options || [];
      if (q.type === 'pg_kompleks' && Array.isArray(optionOrders?.[id])) {
        const optMap = new Map(options.map((o) => [o.id, o]));
        options = optionOrders[id].map((oid) => optMap.get(oid)).filter(Boolean);
      }
      return {
        id: q.id,
        number: idx + 1,
        type: q.type,
        promptHtml: q.promptHtml,
        imageId: q.imageId || '',
        points: q.points,
        requireReason: q.type === 'benar_salah' ? Boolean(q.requireReason || Number(q.reasonPoints) > 0) : false,
        reasonPoints: q.type === 'benar_salah' ? Number(q.reasonPoints || 0) : 0,
        options,
        statements: q.statements || [],
      };
    });
  }

  /**
   * Start or Resume an exam session.
   * Loads ALL questions once per session (zero server round-trip when navigating 1..N).
   * Locks startedAt + deadlineAt on the server inside a transaction.
   */
  app.post('/api/student/attempts/:examId/start', requireAuth, async (req, res) => {
    try {
      const examId = req.params.examId;
      const user = req.userProfile;
      const { exam, secret, questions } = await getExamWithQuestionsCached(examId);

      if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });
      if (user.role !== 'admin') {
        if (exam.status !== 'published') {
          return res.status(403).json({ error: 'Ujian belum dipublikasikan atau sudah ditutup.' });
        }
        const userClasses = new Set(user.classIds || []);
        if (!(exam.classIds || []).some((cid) => userClasses.has(cid))) {
          return res.status(403).json({ error: 'Anda tidak terdaftar pada kelas peserta ujian ini.' });
        }
      }
      if (questions.length === 0) {
        return res.status(400).json({ error: 'Ujian belum memiliki soal.' });
      }

      const attemptId = `${examId}_${user.uid}`;
      const existing = await dataStore.getDoc('attempts', attemptId);

      // Schedule & token check only when starting a brand-new attempt
      const nowMs = Date.now();
      if (!existing) {
        if (user.role !== 'admin') {
          const startMs = new Date(exam.startTime).getTime();
          const endMs = new Date(exam.endTime).getTime();
          if (Number.isFinite(startMs) && nowMs < startMs) {
            return res.status(403).json({ error: 'Jadwal ujian belum dimulai.' });
          }
          if (Number.isFinite(endMs) && nowMs > endMs) {
            return res.status(403).json({ error: 'Jadwal ujian sudah berakhir.' });
          }
        }
        if (exam.requireToken && user.role !== 'admin') {
          const inputToken = sanitizePlainText(req.body?.token || '', 24).toUpperCase();
          const expectedToken = String(secret?.token || '').toUpperCase();
          if (!inputToken || inputToken !== expectedToken) {
            return res.status(403).json({ error: 'Token ujian salah. Periksa kembali token dari pengawas.' });
          }
        }
      }

      const attempt = await dataStore.runTransaction(async (tx) => {
        const cur = await tx.getDoc('attempts', attemptId);
        if (cur) return cur;

        const seed = `${examId}:${user.uid}`;
        const orderedQuestions = exam.shuffleQuestions
          ? shuffleDeterministic(questions, seed)
          : questions;
        const questionOrder = orderedQuestions.map((q) => q.id);

        const optionOrders = {};
        for (const q of orderedQuestions) {
          if (q.type === 'pg_kompleks' && Array.isArray(q.options)) {
            const opts = exam.shuffleOptions
              ? shuffleDeterministic(q.options, `${seed}:${q.id}`)
              : q.options;
            optionOrders[q.id] = opts.map((o) => o.id);
          }
        }

        const startIso = new Date(nowMs).toISOString();
        const rawDeadlineMs = nowMs + Number(exam.durationMinutes || 60) * 60 * 1000;
        const scheduleEndMs = new Date(exam.endTime).getTime();
        const effectiveDeadlineMs =
          user.role !== 'admin' && Number.isFinite(scheduleEndMs)
            ? Math.min(rawDeadlineMs, scheduleEndMs)
            : rawDeadlineMs;

        const newAttempt = {
          examId,
          examTitle: exam.title,
          studentUid: user.uid,
          studentName: user.displayName,
          studentEmail: user.email,
          studentNis: user.nis || '',
          classIds: user.classIds || [],
          status: 'in_progress',
          startedAt: startIso,
          deadlineAt: new Date(Math.max(nowMs + 5000, effectiveDeadlineMs)).toISOString(),
          submittedAt: '',
          answers: {},
          flaggedIds: [],
          questionOrder,
          optionOrders,
          tabSwitchCount: 0,
          answeredCount: 0,
          totalQuestions: questions.length,
          autoScore: 0,
          autoMaxScore: 0,
          essayScore: 0,
          essayMaxScore: 0,
          finalScore: 0,
          maxScore: 0,
          essayGraded: false,
          essayGrades: {},
          questionBreakdown: {},
          clientUpdatedAt: 0,
          lastSavedAt: startIso,
          updatedAt: startIso,
        };
        tx.setDoc('attempts', attemptId, newAttempt, false);
        return { id: attemptId, ...newAttempt };
      });

      const studentQuestions = buildStudentQuestions(questions, attempt.questionOrder, attempt.optionOrders);
      res.json({
        exam: {
          id: exam.id,
          title: exam.title,
          description: exam.description,
          durationMinutes: exam.durationMinutes,
          maxTabSwitches: exam.maxTabSwitches,
          showResultToStudent: exam.showResultToStudent,
          partialScoring: exam.partialScoring,
        },
        questions: studentQuestions,
        attempt: {
          id: attempt.id,
          status: attempt.status,
          startedAt: attempt.startedAt,
          deadlineAt: attempt.deadlineAt,
          submittedAt: attempt.submittedAt || null,
          answers: attempt.answers || {},
          flaggedIds: attempt.flaggedIds || [],
          tabSwitchCount: attempt.tabSwitchCount || 0,
          clientUpdatedAt: attempt.clientUpdatedAt || 0,
          lastSavedAt: attempt.lastSavedAt,
          finalScore: exam.showResultToStudent ? attempt.finalScore : null,
          autoScore: exam.showResultToStudent ? attempt.autoScore : null,
          autoMaxScore: exam.showResultToStudent ? attempt.autoMaxScore : null,
          essayScore: exam.showResultToStudent ? attempt.essayScore : null,
          essayMaxScore: exam.showResultToStudent ? attempt.essayMaxScore : null,
          essayGraded: attempt.essayGraded,
        },
        serverNow: Date.now(),
      });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Gagal memulai sesi ujian.' });
    }
  });

  /**
   * Auto-save student answers (Layer 2 server persistence).
   * Writes ONLY to attempts/{examId}_{uid} -> zero lock contention for 30+ concurrent students!
   * Guards against stale out-of-order network retries using clientUpdatedAt.
   */
  app.put('/api/student/attempts/:examId/answers', requireAuth, async (req, res) => {
    try {
      const examId = req.params.examId;
      const user = req.userProfile;
      const attemptId = `${examId}_${user.uid}`;
      const { questions } = await getExamWithQuestionsCached(examId);
      const questionsById = new Map(questions.map((q) => [q.id, q]));

      const incomingAnswers = sanitizeStudentAnswers(req.body?.answers, questionsById);
      const incomingFlags = Array.isArray(req.body?.flaggedIds)
        ? [...new Set(req.body.flaggedIds.map(String).filter((id) => questionsById.has(id)))]
        : null;
      const incomingTabSwitches = Number.isFinite(Number(req.body?.tabSwitchCount))
        ? Math.max(0, Math.min(500, Math.floor(Number(req.body.tabSwitchCount))))
        : null;
      const incomingClientTs = Number.isFinite(Number(req.body?.clientUpdatedAt))
        ? Number(req.body.clientUpdatedAt)
        : Date.now();

      const result = await dataStore.runTransaction(async (tx) => {
        const attempt = await tx.getDoc('attempts', attemptId);
        if (!attempt) return { error: 'Sesi ujian belum dimulai.', status: 404 };
        if (attempt.status === 'submitted') {
          return { alreadySubmitted: true, attempt, status: 200 };
        }

        // Allow 30s network grace window for delayed offline sync right around deadline
        const deadlineMs = new Date(attempt.deadlineAt).getTime();
        if (Number.isFinite(deadlineMs) && Date.now() > deadlineMs + 30000) {
          return { error: 'Waktu pengerjaan telah berakhir.', expired: true, status: 409 };
        }

        const isStale =
          Number(attempt.clientUpdatedAt || 0) > incomingClientTs &&
          Object.keys(attempt.answers || {}).length > 0;

        // Always merge cleanly so answers saved from another tab/device aren't wiped by stale retry
        const mergedAnswers = isStale
          ? { ...incomingAnswers, ...(attempt.answers || {}) }
          : { ...(attempt.answers || {}), ...incomingAnswers };

        let answeredCount = 0;
        for (const q of questions) {
          if (isQuestionAnswered(q, mergedAnswers[q.id])) answeredCount++;
        }

        const now = nowIso();
        const patch = {
          answers: mergedAnswers,
          flaggedIds: incomingFlags !== null && !isStale ? incomingFlags : attempt.flaggedIds || [],
          tabSwitchCount: Math.max(attempt.tabSwitchCount || 0, incomingTabSwitches ?? 0),
          answeredCount,
          clientUpdatedAt: Math.max(Number(attempt.clientUpdatedAt || 0), incomingClientTs),
          lastSavedAt: now,
          updatedAt: now,
        };

        tx.setDoc('attempts', attemptId, patch, true);
        return {
          status: 200,
          savedAt: now,
          answeredCount,
          deadlineAt: attempt.deadlineAt,
          staleIgnored: isStale,
        };
      });

      if (result.error) {
        return res.status(result.status).json({ error: result.error, expired: Boolean(result.expired) });
      }
      res.json({ ok: true, ...result, serverNow: Date.now() });
    } catch (err) {
      console.error('[PUT /answers] error:', err?.message || err);
      if (isQuotaError(err)) {
        return res.status(503).json({
          error:
            'Kuota harian database sementara penuh. Jawaban Anda tetap aman tersimpan di perangkat — jangan tutup halaman ini.',
          quotaExceeded: true,
        });
      }
      res.status(500).json({ error: err?.message || 'Gagal menyimpan jawaban.' });
    }
  });

  /**
   * Idempotent Exam Submission.
   * Safe under rapid double-clicks or concurrent network retries.
   * Computes exact PG Kompleks + Benar/Salah scores on the server from isolated question_keys.
   */
  app.post('/api/student/attempts/:examId/submit', requireAuth, async (req, res) => {
    try {
      const examId = req.params.examId;
      const user = req.userProfile;
      const attemptId = `${examId}_${user.uid}`;
      const { exam, questions, keysById } = await getExamWithQuestionsCached(examId);
      if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });

      const questionsById = new Map(questions.map((q) => [q.id, q]));
      const finalIncomingAnswers = req.body?.answers
        ? sanitizeStudentAnswers(req.body.answers, questionsById)
        : null;
      const incomingTabSwitches = Number.isFinite(Number(req.body?.tabSwitchCount))
        ? Math.max(0, Math.min(500, Math.floor(Number(req.body.tabSwitchCount))))
        : 0;

      const outcome = await dataStore.runTransaction(async (tx) => {
        const attempt = await tx.getDoc('attempts', attemptId);
        if (!attempt) return { status: 404, error: 'Sesi ujian belum dimulai.' };

        // Idempotent guard: already submitted -> return existing saved result cleanly!
        if (attempt.status === 'submitted') {
          return { status: 200, idempotent: true, attempt };
        }

        const mergedAnswers = finalIncomingAnswers
          ? { ...(attempt.answers || {}), ...finalIncomingAnswers }
          : attempt.answers || {};

        const computed = computeAttemptScore({
          questions,
          keysById,
          answers: mergedAnswers,
          essayGrades: attempt.essayGrades || {},
          partialScoring: exam.partialScoring !== false,
        });

        const now = nowIso();
        const completed = {
          ...attempt,
          status: 'submitted',
          submittedAt: now,
          answers: mergedAnswers,
          tabSwitchCount: Math.max(attempt.tabSwitchCount || 0, incomingTabSwitches),
          ...computed,
          lastSavedAt: now,
          updatedAt: now,
        };

        tx.setDoc('attempts', attemptId, completed, true);
        return { status: 200, idempotent: false, attempt: completed };
      });

      if (outcome.error) {
        return res.status(outcome.status).json({ error: outcome.error });
      }

      const a = outcome.attempt;
      res.json({
        ok: true,
        idempotent: outcome.idempotent,
        showResultToStudent: Boolean(exam.showResultToStudent),
        result: {
          status: a.status,
          submittedAt: a.submittedAt,
          answeredCount: a.answeredCount,
          totalQuestions: a.totalQuestions,
          essayGraded: a.essayGraded,
          finalScore: exam.showResultToStudent ? a.finalScore : null,
          autoScore: exam.showResultToStudent ? a.autoScore : null,
          autoMaxScore: exam.showResultToStudent ? a.autoMaxScore : null,
          essayScore: exam.showResultToStudent ? a.essayScore : null,
          essayMaxScore: exam.showResultToStudent ? a.essayMaxScore : null,
          maxScore: exam.showResultToStudent ? a.maxScore : null,
        },
        serverNow: Date.now(),
      });
    } catch (err) {
      console.error('[POST /submit] error:', err?.message || err);
      if (isQuotaError(err)) {
        return res.status(503).json({
          error:
            'Kuota harian database sementara penuh. Jawaban Anda tetap aman tersimpan di perangkat — jangan tutup halaman ini.',
          quotaExceeded: true,
        });
      }
      res.status(500).json({ error: err?.message || 'Gagal mengumpulkan ujian.' });
    }
  });

  // ==================== STATIC FRONTEND (PRODUCTION DIST) ====================
  const distDir = path.join(__dirname, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { maxAge: '1h', index: false }));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'Endpoint tidak ditemukan.' });
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Multer & global error handler
  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: `Kesalahan unggah berkas: ${err.message}` });
    }
    res.status(500).json({ error: err?.message || 'Terjadi kesalahan internal server.' });
  });

  return app;
}

// Start server only when executed directly (not imported by tests)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const app = createApp();
  app.listen(port, host, () => {
    console.log(`MyExam server running at http://localhost:${port}`);
  });
}
