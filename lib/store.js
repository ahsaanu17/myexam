import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Load firebase-applet-config.json to determine projectId and named firestoreDatabaseId.
 */
export function loadFirebaseConfig() {
  const cfgPath = path.join(__dirname, '..', 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) {
    throw new Error('firebase-applet-config.json tidak ditemukan di root proyek.');
  }
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

/**
 * Initialize Firebase Admin SDK + named Firestore Enterprise database.
 */
export function createFirestoreStore() {
  const cfg = loadFirebaseConfig();
  const app =
    admin.apps.length > 0
      ? admin.app()
      : admin.initializeApp({
          projectId: cfg.projectId,
        });

  const db = getFirestore(app, cfg.firestoreDatabaseId);
  const auth = admin.auth(app);

  return {
    mode: 'firestore',
    projectId: cfg.projectId,
    databaseId: cfg.firestoreDatabaseId,
    auth,
    db,

    async getDoc(col, id) {
      const snap = await db.collection(col).doc(String(id)).get();
      if (!snap.exists) return null;
      return { id: snap.id, ...snap.data() };
    },

    async setDoc(col, id, data, merge = false) {
      const ref = db.collection(col).doc(String(id));
      await ref.set(data, { merge });
      return { id: String(id), ...data };
    },

    async addDoc(col, data) {
      const ref = await db.collection(col).add(data);
      return { id: ref.id, ...data };
    },

    async deleteDoc(col, id) {
      await db.collection(col).doc(String(id)).delete();
    },

    async listDocs(col, filters = []) {
      let q = db.collection(col);
      for (const f of filters) {
        q = q.where(f.field, f.op, f.value);
      }
      const snap = await q.get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },

    async runTransaction(fn) {
      return db.runTransaction(async (tx) => {
        const txApi = {
          async getDoc(col, id) {
            const snap = await tx.get(db.collection(col).doc(String(id)));
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
          },
          setDoc(col, id, data, merge = false) {
            tx.set(db.collection(col).doc(String(id)), data, { merge });
          },
        };
        return fn(txApi);
      });
    },
  };
}

/**
 * Isolated in-memory store used EXCLUSIVELY in automated unit & concurrency tests (NODE_ENV=test).
 */
export function createMemoryStore() {
  const cols = new Map();
  let seq = 1;
  const locks = new Map();

  const getCol = (name) => {
    if (!cols.has(name)) cols.set(name, new Map());
    return cols.get(name);
  };

  const matchFilter = (doc, f) => {
    const val = doc[f.field];
    if (f.op === '==') return val === f.value;
    if (f.op === 'array-contains') return Array.isArray(val) && val.includes(f.value);
    if (f.op === 'in') return Array.isArray(f.value) && f.value.includes(val);
    return true;
  };

  return {
    mode: 'memory-test',
    projectId: 'test-project',
    databaseId: 'test-db',
    auth: null,
    db: null,

    async getDoc(col, id) {
      const d = getCol(col).get(String(id));
      return d ? structuredClone(d) : null;
    },

    async setDoc(col, id, data, merge = false) {
      const m = getCol(col);
      const key = String(id);
      const prev = merge && m.has(key) ? m.get(key) : {};
      const next = structuredClone({ ...prev, ...data, id: key });
      m.set(key, next);
      return structuredClone(next);
    },

    async addDoc(col, data) {
      const id = `doc_${seq++}`;
      return this.setDoc(col, id, data, false);
    },

    async deleteDoc(col, id) {
      getCol(col).delete(String(id));
    },

    async listDocs(col, filters = []) {
      const out = [];
      for (const d of getCol(col).values()) {
        if (filters.every((f) => matchFilter(d, f))) {
          out.push(structuredClone(d));
        }
      }
      return out;
    },

    async runTransaction(fn) {
      // Serialize concurrent transactions safely in tests
      const prev = locks.get('tx') || Promise.resolve();
      let release;
      const next = new Promise((r) => {
        release = r;
      });
      locks.set('tx', prev.then(() => next));
      await prev;
      try {
        const txApi = {
          getDoc: (col, id) => this.getDoc(col, id),
          setDoc: (col, id, data, merge = false) => {
            const m = getCol(col);
            const key = String(id);
            const existing = merge && m.has(key) ? m.get(key) : {};
            m.set(key, structuredClone({ ...existing, ...data, id: key }));
          },
        };
        return await fn(txApi);
      } finally {
        release();
      }
    },
  };
}
