// Adaptador de sincronización en tiempo real:
// 1. Si pegas tus credenciales reales de Firebase en `firebaseConfig`, usa Firestore
//    con `onSnapshot` para sincronizar todos los dispositivos al instante.
// 2. Mientras `firebaseConfig` conserve valores de ejemplo, activa automáticamente
//    el respaldo en `localStorage` (+ BroadcastChannel entre pestañas).

import { initializeApp, getApps } from 'firebase/app';
import {
  getFirestore,
  collection,
  doc,
  onSnapshot,
  setDoc,
  deleteDoc,
  getDocs,
  writeBatch,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import { createSeedData } from './defaults.js';

/**
 * Reemplaza estos valores por los de tu proyecto en Firebase Console
 * (Configuración del proyecto -> Tus apps -> SDK de Firebase).
 */
export const firebaseConfig = {
  apiKey: 'AIzaSyCNyYPcZWDAd6lL-rgYafQn5Muehb0Rh7Q',
  authDomain: 'cronograma-depa.firebaseapp.com',
  projectId: 'cronograma-depa',
  storageBucket: 'cronograma-depa.firebasestorage.app',
  messagingSenderId: '20582475898',
  appId: '1:20582475898:web:8d093787aafe9c64c9b3c3',
};

const COLLECTIONS = ['profiles', 'timeSlots', 'tasks', 'products', 'purchases', 'logs'];
const LOCAL_STORAGE_KEY = 'tablero_depa_v2_data';
const CHANNEL_NAME = 'tablero_depa_sync_v2';

const PLACEHOLDER_TOKENS = ['TU_API_KEY', 'tu-proyecto', '000000000000'];

export function isPlaceholderConfig(cfg = firebaseConfig) {
  if (!cfg || !cfg.apiKey || !cfg.projectId || !cfg.appId) return true;
  const values = [cfg.apiKey, cfg.projectId, cfg.appId, cfg.authDomain || ''];
  return values.some(
    (v) =>
      typeof v !== 'string' ||
      v.trim() === '' ||
      PLACEHOLDER_TOKENS.some((tok) => v.includes(tok))
  );
}

const USE_LOCAL_FALLBACK = isPlaceholderConfig();
let db = null;

if (!USE_LOCAL_FALLBACK) {
  try {
    const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
    db = getFirestore(app);
  } catch (err) {
    console.error('No se pudo inicializar Firebase, usando respaldo local:', err);
    db = null;
  }
}

export function getSyncMode() {
  return !USE_LOCAL_FALLBACK && db ? 'firestore' : 'local';
}

export function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeDoc(rawId, data) {
  const clean = { id: rawId, ...data };
  for (const field of ['createdAt', 'updatedAt', 'completedAt']) {
    const val = clean[field];
    if (val && typeof val === 'object' && typeof val.toMillis === 'function') {
      clean[field] = val.toMillis();
    }
  }
  return clean;
}

// --- Capa de respaldo en localStorage ---

let broadcastChannel = null;
const localListeners = new Set();

function getBroadcastChannel() {
  if (typeof window === 'undefined' || !('BroadcastChannel' in window)) return null;
  if (!broadcastChannel) {
    try {
      broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return broadcastChannel;
}

function cloneSeed() {
  return createSeedData();
}

function readLocalState() {
  if (typeof window === 'undefined') return cloneSeed();
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) {
      const seed = cloneSeed();
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Formato local inválido');
    }
    const ensured = {};
    for (const col of COLLECTIONS) {
      ensured[col] = Array.isArray(parsed[col]) ? parsed[col] : [];
    }
    return ensured;
  } catch (err) {
    console.warn('No se pudo leer el almacenamiento local, restaurando base inicial:', err);
    const seed = cloneSeed();
    try {
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(seed));
    } catch {
      // Ignora si el almacenamiento está bloqueado (ej. navegación privada estricta)
    }
    return seed;
  }
}

let inMemoryLocalState = null;

function writeLocalState(nextState) {
  inMemoryLocalState = nextState;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(nextState));
    } catch (err) {
      console.warn('No se pudo guardar en localStorage:', err);
    }
    const ch = getBroadcastChannel();
    if (ch) {
      try {
        ch.postMessage({ type: 'sync', ts: Date.now() });
      } catch {
        // Sin soporte de canal
      }
    }
  }
  for (const listener of localListeners) {
    listener(nextState);
  }
}

function getLocalSnapshot() {
  if (typeof window !== 'undefined') {
    const disk = readLocalState();
    inMemoryLocalState = disk;
    return disk;
  }
  if (!inMemoryLocalState) {
    inMemoryLocalState = cloneSeed();
  }
  return inMemoryLocalState;
}

// --- API pública uniforme (Firestore / localStorage) ---

export function subscribeAll({ onData, onStatus, onError }) {
  const mode = getSyncMode();

  if (mode === 'local') {
    onStatus?.('local');
    const emitCurrent = () => {
      onData?.(getLocalSnapshot());
    };
    const listener = (state) => {
      onData?.(state);
    };
    localListeners.add(listener);

    // Simula un micro-pulso inicial para renderizar el estado de carga cleanly
    const timer = window.setTimeout(emitCurrent, 60);

    const onStorage = (evt) => {
      if (evt.key === LOCAL_STORAGE_KEY) {
        emitCurrent();
      }
    };
    window.addEventListener('storage', onStorage);

    const ch = getBroadcastChannel();
    const onMessage = () => emitCurrent();
    ch?.addEventListener('message', onMessage);

    return () => {
      window.clearTimeout(timer);
      localListeners.delete(listener);
      window.removeEventListener('storage', onStorage);
      ch?.removeEventListener('message', onMessage);
    };
  }

  // Modo Firestore en tiempo real
  onStatus?.('connecting');
  const snapshotState = {
    profiles: [],
    timeSlots: [],
    tasks: [],
    products: [],
    purchases: [],
    logs: [],
  };
  const loaded = new Set();
  const unsubs = [];

  let ensuredBaseSlots = false;
  let migratedMorningSlot = false;

  const handleCollection = (colName, docs) => {
    snapshotState[colName] = docs;
    loaded.add(colName);
    if (colName === 'timeSlots' && !migratedMorningSlot) {
      const legacyMorning = docs.find((s) => s.id === 'slot-manana' && s.range === '07:00–10:00');
      if (legacyMorning) {
        migratedMorningSlot = true;
        setDoc(doc(db, 'timeSlots', 'slot-manana'), { ...legacyMorning, range: '05:00–12:00' }, { merge: true }).catch(
          (err) => console.warn('No se pudo actualizar el rango de Mañana:', err)
        );
      }
    }
    if (loaded.size === COLLECTIONS.length) {
      onStatus?.(navigator.onLine ? 'firestore' : 'offline');
      // En un proyecto Firestore recién creado, carga solo los 4 bloques horarios base
      if (
        !ensuredBaseSlots &&
        snapshotState.profiles.length === 0 &&
        snapshotState.timeSlots.length === 0 &&
        snapshotState.tasks.length === 0
      ) {
        ensuredBaseSlots = true;
        seedIfFirestoreEmpty().catch((err) => {
          console.warn('No se pudieron crear los bloques horarios iniciales en Firestore:', err);
        });
      }
    }
    onData?.({
      profiles: [...snapshotState.profiles],
      timeSlots: [...snapshotState.timeSlots],
      tasks: [...snapshotState.tasks],
      products: [...snapshotState.products],
      purchases: [...snapshotState.purchases],
      logs: [...snapshotState.logs],
    });
  };

  const handleErr = (colName, err) => {
    console.error(`Error en snapshot de ${colName}:`, err);
    onStatus?.('error');
    onError?.(
      `No se pudo sincronizar "${colName}" con Firebase Firestore. Revisa tu conexión o las reglas de seguridad.`
    );
  };

  for (const colName of COLLECTIONS) {
    const colRef = collection(db, colName);
    const refToWatch =
      colName === 'logs'
        ? query(colRef, orderBy('createdAt', 'desc'), limit(200))
        : colRef;

    const unsub = onSnapshot(
      refToWatch,
      (snap) => {
        const rows = snap.docs.map((d) => normalizeDoc(d.id, d.data()));
        handleCollection(colName, rows);
      },
      (err) => handleErr(colName, err)
    );
    unsubs.push(unsub);
  }

  return () => {
    for (const u of unsubs) u();
  };
}

export async function upsertDoc(collectionName, id, data) {
  if (!COLLECTIONS.includes(collectionName)) {
    throw new Error(`Colección desconocida: ${collectionName}`);
  }
  const cleanData = { ...data, id };

  if (getSyncMode() === 'local') {
    const state = getLocalSnapshot();
    const list = [...(state[collectionName] || [])];
    const idx = list.findIndex((item) => item.id === id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...cleanData };
    } else {
      list.push(cleanData);
    }
    writeLocalState({ ...state, [collectionName]: list });
    return cleanData;
  }

  await setDoc(doc(db, collectionName, id), cleanData, { merge: true });
  return cleanData;
}

export async function deleteDocById(collectionName, id) {
  if (!COLLECTIONS.includes(collectionName)) {
    throw new Error(`Colección desconocida: ${collectionName}`);
  }

  if (getSyncMode() === 'local') {
    const state = getLocalSnapshot();
    const list = (state[collectionName] || []).filter((item) => item.id !== id);
    writeLocalState({ ...state, [collectionName]: list });
    return;
  }

  await deleteDoc(doc(db, collectionName, id));
}

export async function clearCollection(collectionName) {
  if (!COLLECTIONS.includes(collectionName)) {
    throw new Error(`Colección desconocida: ${collectionName}`);
  }

  if (getSyncMode() === 'local') {
    const state = getLocalSnapshot();
    writeLocalState({ ...state, [collectionName]: [] });
    return;
  }

  const snap = await getDocs(collection(db, collectionName));
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

export async function seedIfFirestoreEmpty() {
  if (getSyncMode() !== 'firestore') return false;
  const [profilesSnap, slotsSnap] = await Promise.all([
    getDocs(collection(db, 'profiles')),
    getDocs(collection(db, 'timeSlots')),
  ]);
  if (!profilesSnap.empty || !slotsSnap.empty) return false;

  const seed = createSeedData();
  const batch = writeBatch(db);
  for (const slot of seed.timeSlots) {
    batch.set(doc(db, 'timeSlots', slot.id), slot);
  }
  await batch.commit();
  return true;
}

export async function resetDemoData() {
  const seed = createSeedData();
  if (getSyncMode() === 'local') {
    writeLocalState(seed);
    return;
  }

  // En Firestore limpia y vuelve a cargar la plantilla inicial
  for (const colName of COLLECTIONS) {
    await clearCollection(colName);
  }
  const batch = writeBatch(db);
  for (const colName of COLLECTIONS) {
    for (const item of seed[colName]) {
      batch.set(doc(db, colName, item.id), item);
    }
  }
  await batch.commit();
}
