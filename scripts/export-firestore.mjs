#!/usr/bin/env node
/**
 * Export all MyExam Firestore collections from `myexam-db` into `backup/myexam-db-backup.json`.
 * Run AFTER Firestore daily free quota resets (~15:00 WIB) from an authenticated Google Cloud environment:
 *   node scripts/export-firestore.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFirestoreStore } from '../lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const outDir = path.join(rootDir, 'backup');
const outPath = path.join(outDir, 'myexam-db-backup.json');

const COLLECTIONS = [
  'classes',
  'users',
  'enrollments',
  'exams',
  'exam_secrets',
  'questions',
  'question_keys',
  'attempts',
  'images',
];

async function main() {
  const store = createFirestoreStore();
  console.log(`Exporting Firestore database "${store.databaseId}" (project "${store.projectId}")...`);

  const collections = {};
  const counts = {};

  for (const col of COLLECTIONS) {
    const docs = await store.listDocs(col);
    collections[col] = docs;
    counts[col] = docs.length;
    console.log(`  - ${col}: ${docs.length} dokumen`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    exportedAt: new Date().toISOString(),
    projectId: store.projectId,
    databaseId: store.databaseId,
    counts,
    collections,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`\nSelesai! Backup tersimpan di: ${outPath}`);
  console.log('PERINGATAN: File ini berisi data siswa & kunci jawaban — JANGAN di-commit ke GitHub publik.');
}

main().catch((err) => {
  const msg = String(err?.message || err);
  if (msg.toLowerCase().includes('resource_exhausted') || msg.toLowerCase().includes('quota')) {
    console.error('\nGagal ekspor: Kuota harian gratis Firestore masih penuh. Coba lagi setelah ~15:00 WIB.');
  } else {
    console.error('\nGagal ekspor Firestore:', msg);
  }
  process.exit(1);
});
