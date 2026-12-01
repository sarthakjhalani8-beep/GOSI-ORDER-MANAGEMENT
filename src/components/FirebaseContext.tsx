import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentReference,
} from 'firebase/firestore';
import { setAuthToken } from '../api';
import { auth, db, handleFirestoreError, OperationType, signInWithGoogle, signOutFirebase } from '../firebase';
import type { Role } from '../types';

const ADMIN_EMAIL = 'sarthakjhalani8@gmail.com';

export interface WipBatchCloudPayload {
  fileName: string;
  totalPages: number;
  totalPdfRows: number;
  totalPdfQty: number;
  matchedSentWosCount: number;
  updatedWoNumbers: string[];
}

export interface OrderCloudPayload {
  localId?: number;
  orderNumber: string;
  clientId: number;
  clientName: string;
  clientPhone: string;
  orderDate: string;
  deliveryDate: string;
  notes: string;
  totalOrdered: number;
  status: 'Open' | 'Completed' | 'Cancelled';
  cancelReason?: string;
  reopenReason?: string;
  takenBy: string;
}

export interface UserPreferencesCloudPayload {
  categoryOrder: string[];
  itemOrder: Record<string, string[]>;
  expandedCategories: Record<string, boolean>;
  preferredRole: Role;
}

export interface CloudOrderRecord extends OrderCloudPayload {
  ownerId: string;
}

export interface CloudWipBatchRecord extends WipBatchCloudPayload {
  batchId: string;
  ownerId: string;
  status: 'confirmed';
}

export interface WorkspaceSnapshotPayload {
  version: number;
  updatedAt: string;
  designs: Array<Record<string, unknown>>;
  variations: Array<Record<string, unknown>>;
  clients: Array<Record<string, unknown>>;
  orders: Array<Record<string, unknown>>;
  order_lines: Array<Record<string, unknown>>;
  demand_remarks: Array<Record<string, unknown>>;
  work_orders: Array<Record<string, unknown>>;
  work_order_lines: Array<Record<string, unknown>>;
  wo_client_links: Array<Record<string, unknown>>;
  wo_receipts: Array<Record<string, unknown>>;
  deliveries: Array<Record<string, unknown>>;
  manufacturers: Array<Record<string, unknown>>;
  settings: Array<Record<string, unknown>>;
}

interface FirebaseContextValue {
  firebaseUser: User | null;
  firebaseReady: boolean;
  authBusy: boolean;
  firebaseError: string;
  userPreferences: UserPreferencesCloudPayload | null;
  cloudOrders: CloudOrderRecord[];
  cloudWipBatches: CloudWipBatchRecord[];
  signIn: () => Promise<void>;
  signOutUser: () => Promise<void>;
  syncWipBatchToFirestore: (payload: WipBatchCloudPayload) => Promise<void>;
  syncOrderToFirestore: (payload: OrderCloudPayload) => Promise<void>;
  saveUserPreferencesToFirestore: (payload: UserPreferencesCloudPayload) => Promise<void>;
  syncWorkspaceSnapshotToFirestore: (snapshot: WorkspaceSnapshotPayload) => Promise<void>;
  loadWorkspaceSnapshotFromFirestore: () => Promise<WorkspaceSnapshotPayload | null>;
  deleteOrderFromFirestore: (orderNumber: string) => Promise<void>;
  deleteWorkOrderFromFirestore: (woNumber: string) => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

function sanitizeUid(uid: string): string {
  return uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
}

function sanitizeDocKey(raw: unknown, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 128);
  return cleaned || fallback;
}

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  const s = val === null || val === undefined ? fallback : String(val);
  return s.slice(0, maxLen);
}

function clampInt(val: unknown, minVal = 0, fallback = 0): number {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(minVal, n);
}

function clampNum(val: unknown, minVal = 0, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(minVal, n);
}

function sanitizePhotoList(rawPhotosJson: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(rawPhotosJson)) {
    list = rawPhotosJson;
  } else if (typeof rawPhotosJson === 'string' && rawPhotosJson.trim()) {
    try {
      const parsed = JSON.parse(rawPhotosJson);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  return list
    .filter((item): item is string => typeof item === 'string')
    .map((url) => url.trim())
    .filter((url) => url.length > 0 && url.length <= 500 && !url.startsWith('data:'))
    .slice(0, 10);
}

function sanitizePhotoUrl(rawUrl: unknown): string {
  const s = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!s || s.length > 500 || s.startsWith('data:')) return '';
  return s;
}

function isSameRecordFields(existingData: Record<string, unknown>, nextFields: Record<string, unknown>): boolean {
  for (const [key, val] of Object.entries(nextFields)) {
    if (key === 'ownerId' || key === 'createdAt' || key === 'updatedAt') continue;
    const prev = existingData[key];
    if (Array.isArray(val)) {
      if (!Array.isArray(prev) || prev.length !== val.length || val.some((item, i) => prev[i] !== item)) {
        return false;
      }
    } else if (prev !== val) {
      return false;
    }
  }
  return true;
}

type PendingOp =
  | { type: 'set'; ref: DocumentReference; data: Record<string, unknown> }
  | { type: 'update'; ref: DocumentReference; data: Record<string, unknown> }
  | { type: 'delete'; ref: DocumentReference };

async function commitBatchedOps(ops: PendingOp[]) {
  const CHUNK_SIZE = 380;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.type === 'set') {
        batch.set(op.ref, {
          ...op.data,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else if (op.type === 'update') {
        batch.update(op.ref, {
          ...op.data,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.delete(op.ref);
      }
    }
    await batch.commit();
  }
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [firebaseReady, setFirebaseReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [firebaseError, setFirebaseError] = useState('');
  const [userPreferences, setUserPreferences] = useState<UserPreferencesCloudPayload | null>(null);
  const [cloudOrders, setCloudOrders] = useState<CloudOrderRecord[]>([]);
  const [cloudWipBatches, setCloudWipBatches] = useState<CloudWipBatchRecord[]>([]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setFirebaseReady(true);
      if (user) {
        try {
          const token = await user.getIdToken();
          setAuthToken(token);
        } catch {
          setAuthToken(null);
        }
        if (user.emailVerified) {
          await ensureUserProfile(user);
        }
      } else {
        setAuthToken(null);
        setUserPreferences(null);
        setCloudOrders([]);
        setCloudWipBatches([]);
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!firebaseReady || !firebaseUser || !firebaseUser.emailVerified) {
      return;
    }
    const uid = sanitizeUid(firebaseUser.uid);
    if (!uid) return;
    const isAdminUser = firebaseUser.email === ADMIN_EMAIL;

    const prefsPath = `users/${uid}/private/preferences`;
    const unsubPrefs = onSnapshot(
      doc(db, 'users', uid, 'private', 'preferences'),
      (snap) => {
        if (!snap.exists()) {
          setUserPreferences(null);
          return;
        }
        const data = snap.data();
        setUserPreferences({
          categoryOrder: Array.isArray(data.categoryOrder)
            ? data.categoryOrder.filter((v): v is string => typeof v === 'string')
            : [],
          itemOrder:
            data.itemOrder && typeof data.itemOrder === 'object'
              ? (data.itemOrder as Record<string, string[]>)
              : {},
          expandedCategories:
            data.expandedCategories && typeof data.expandedCategories === 'object'
              ? (data.expandedCategories as Record<string, boolean>)
              : {},
          preferredRole: data.preferredRole === 'salesman' ? 'salesman' : 'admin',
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, prefsPath);
      },
    );

    const ordersPath = 'orders';
    const ordersQuery = isAdminUser
      ? query(collection(db, 'orders'), limit(250))
      : query(collection(db, 'orders'), where('ownerId', '==', uid), limit(250));
    const unsubOrders = onSnapshot(
      ordersQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as CloudOrderRecord);
        setCloudOrders(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, ordersPath);
      },
    );

    const wipPath = 'wipBatches';
    const wipQuery = isAdminUser
      ? query(collection(db, 'wipBatches'), limit(50))
      : query(collection(db, 'wipBatches'), where('ownerId', '==', uid), limit(50));
    const unsubWip = onSnapshot(
      wipQuery,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as CloudWipBatchRecord);
        setCloudWipBatches(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, wipPath);
      },
    );

    return () => {
      unsubPrefs();
      unsubOrders();
      unsubWip();
    };
  }, [firebaseReady, firebaseUser]);

  async function ensureUserProfile(user: User) {
    const uid = sanitizeUid(user.uid);
    if (!uid) return;
    const displayName = (user.displayName || user.email || 'Workspace User').trim().slice(0, 120) || 'Workspace User';
    const userPath = `users/${uid}`;
    const privatePath = `users/${uid}/private/info`;

    try {
      const userRef = doc(db, 'users', uid);
      const snap = await getDoc(userRef);
      if (!snap.exists()) {
        await setDoc(userRef, {
          uid,
          displayName,
          role: 'salesman',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(userRef, {
          displayName,
          updatedAt: serverTimestamp(),
        });
      }

      if (user.email) {
        const privRef = doc(db, 'users', uid, 'private', 'info');
        await setDoc(privRef, {
          uid,
          email: user.email.trim().slice(0, 254),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      try {
        handleFirestoreError(error, OperationType.WRITE, `${userPath} / ${privatePath}`);
      } catch (wrapped) {
        setFirebaseError(wrapped instanceof Error ? wrapped.message : 'Profile sync error');
      }
    }
  }

  async function signIn() {
    setFirebaseError('');
    setAuthBusy(true);
    try {
      await signInWithGoogle();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Google Sign-In failed.';
      setFirebaseError(msg);
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOutUser() {
    setFirebaseError('');
    setAuthBusy(true);
    try {
      await signOutFirebase();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Sign-out failed.';
      setFirebaseError(msg);
    } finally {
      setAuthBusy(false);
    }
  }

  async function syncWipBatchToFirestore(payload: WipBatchCloudPayload) {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    const ownerId = sanitizeUid(firebaseUser.uid);
    if (!ownerId) return;

    const batchId = `wip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const path = `wipBatches/${batchId}`;

    const sanitizedPayload = {
      batchId,
      ownerId,
      fileName: payload.fileName.trim().slice(0, 180) || 'vendor-wip.pdf',
      totalPages: Math.max(1, Math.min(500, Math.round(payload.totalPages))),
      totalPdfRows: Math.max(0, Math.min(10000, Math.round(payload.totalPdfRows))),
      totalPdfQty: Math.max(0, Math.min(1000000, Math.round(payload.totalPdfQty))),
      matchedSentWosCount: Math.max(0, Math.min(500, Math.round(payload.matchedSentWosCount))),
      updatedWoNumbers: payload.updatedWoNumbers.slice(0, 50).map((n) => String(n).slice(0, 32)),
      status: 'confirmed' as const,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'wipBatches', batchId), sanitizedPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  async function syncOrderToFirestore(payload: OrderCloudPayload) {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    const ownerId = sanitizeUid(firebaseUser.uid);
    if (!ownerId) return;

    const orderNumber = sanitizeDocKey(payload.orderNumber, '');
    if (!orderNumber) return;
    const path = `orders/${orderNumber}`;
    const ref = doc(db, 'orders', orderNumber);

    try {
      const existingSnap = await getDoc(ref);
      const existingData = existingSnap.exists() ? (existingSnap.data() as Record<string, unknown>) : null;
      const baseFields = {
        orderNumber,
        ownerId: typeof existingData?.ownerId === 'string' ? existingData.ownerId : ownerId,
        localId: clampInt(payload.localId ?? existingData?.localId ?? 1, 1, 1),
        clientId: clampInt(payload.clientId, 0, 0),
        clientName: clampString((payload.clientName || 'Client').trim(), 120, 'Client') || 'Client',
        clientPhone: clampString((payload.clientPhone || '').trim(), 32),
        orderDate: clampString(payload.orderDate, 10),
        deliveryDate: clampString(payload.deliveryDate, 10),
        notes: clampString(payload.notes, 1000),
        totalOrdered: clampInt(payload.totalOrdered, 0, 0),
        status: payload.status || 'Open',
        cancelReason: clampString(payload.cancelReason ?? existingData?.cancelReason ?? '', 500),
        reopenReason: clampString(payload.reopenReason ?? existingData?.reopenReason ?? '', 500),
        takenBy: clampString(payload.takenBy || 'Salesman', 120, 'Salesman'),
      };

      if (existingSnap.exists()) {
        await updateDoc(ref, {
          ...baseFields,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          ...baseFields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  async function saveUserPreferencesToFirestore(payload: UserPreferencesCloudPayload) {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    const uid = sanitizeUid(firebaseUser.uid);
    if (!uid) return;

    const path = `users/${uid}/private/preferences`;
    const categoryOrder = payload.categoryOrder
      .slice(0, 20)
      .map((c) => String(c).slice(0, 64));

    const itemOrderEntries = Object.entries(payload.itemOrder).slice(0, 20);
    const itemOrder: Record<string, string[]> = {};
    for (const [k, list] of itemOrderEntries) {
      itemOrder[String(k).slice(0, 64)] = Array.isArray(list)
        ? list.slice(0, 25).map((v) => String(v).slice(0, 64))
        : [];
    }

    const expandedEntries = Object.entries(payload.expandedCategories).slice(0, 20);
    const expandedCategories: Record<string, boolean> = {};
    for (const [k, v] of expandedEntries) {
      expandedCategories[String(k).slice(0, 64)] = Boolean(v);
    }

    const sanitizedPayload = {
      uid,
      categoryOrder,
      itemOrder,
      expandedCategories,
      preferredRole: payload.preferredRole === 'salesman' ? 'salesman' : 'admin',
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'users', uid, 'private', 'preferences'), sanitizedPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  async function deleteOrderFromFirestore(orderNumberRaw: string) {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    const uid = sanitizeUid(firebaseUser.uid);
    if (!uid) return;
    const isAdminUser = firebaseUser.email === ADMIN_EMAIL;
    const orderNumber = sanitizeDocKey(orderNumberRaw, '');
    if (!orderNumber) return;

    const path = `orders/${orderNumber}`;
    try {
      const ops: PendingOp[] = [];
      const linesQ = isAdminUser
        ? collection(db, 'orders', orderNumber, 'lines')
        : query(collection(db, 'orders', orderNumber, 'lines'), where('ownerId', '==', uid));
      const linesSnap = await getDocs(linesQ);
      for (const d of linesSnap.docs) {
        ops.push({ type: 'delete', ref: d.ref });
      }
      const orderRef = doc(db, 'orders', orderNumber);
      const orderSnap = await getDoc(orderRef);
      if (orderSnap.exists()) {
        ops.push({ type: 'delete', ref: orderRef });
      }
      if (ops.length > 0) {
        await commitBatchedOps(ops);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  async function deleteWorkOrderFromFirestore(woNumberRaw: string) {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    const uid = sanitizeUid(firebaseUser.uid);
    if (!uid) return;
    const isAdminUser = firebaseUser.email === ADMIN_EMAIL;
    const woNumber = sanitizeDocKey(woNumberRaw, '');
    if (!woNumber) return;

    const path = `workOrders/${woNumber}`;
    try {
      const ops: PendingOp[] = [];
      for (const subCol of ['lines', 'clientLinks', 'receipts'] as const) {
        const subQ = isAdminUser
          ? collection(db, 'workOrders', woNumber, subCol)
          : query(collection(db, 'workOrders', woNumber, subCol), where('ownerId', '==', uid));
        const subSnap = await getDocs(subQ);
        for (const d of subSnap.docs) {
          ops.push({ type: 'delete', ref: d.ref });
        }
      }
      const woRef = doc(db, 'workOrders', woNumber);
      const woSnap = await getDoc(woRef);
      if (woSnap.exists()) {
        ops.push({ type: 'delete', ref: woRef });
      }
      if (ops.length > 0) {
        await commitBatchedOps(ops);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  async function syncWorkspaceSnapshotToFirestore(snapshot: WorkspaceSnapshotPayload) {
    if (!firebaseUser || !firebaseUser.emailVerified) return;
    const uid = sanitizeUid(firebaseUser.uid);
    if (!uid) return;
    const isAdminUser = firebaseUser.email === ADMIN_EMAIL;

    const ops: PendingOp[] = [];

    const readCollectionMap = async (colName: string) => {
      const q = isAdminUser
        ? collection(db, colName)
        : query(collection(db, colName), where('ownerId', '==', uid));
      const snap = await getDocs(q);
      const map = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
      for (const d of snap.docs) {
        map.set(d.id, { ref: d.ref, data: d.data() as Record<string, unknown> });
      }
      return map;
    };

    const queueCollectionSync = (
      colName: string,
      existingMap: Map<string, { ref: DocumentReference; data: Record<string, unknown> }>,
      desiredEntries: Array<{ key: string; fields: Record<string, unknown> }>,
    ) => {
      const seenKeys = new Set<string>();
      for (const { key, fields } of desiredEntries) {
        seenKeys.add(key);
        const existing = existingMap.get(key);
        if (!existing) {
          ops.push({
            type: 'set',
            ref: doc(db, colName, key),
            data: { ...fields, ownerId: uid },
          });
        } else {
          const preservedOwner = typeof existing.data.ownerId === 'string' ? existing.data.ownerId : uid;
          const fullNext = { ...fields, ownerId: preservedOwner };
          if (!isSameRecordFields(existing.data, fullNext)) {
            ops.push({
              type: 'update',
              ref: existing.ref,
              data: fullNext,
            });
          }
        }
      }
      for (const [existingKey, entry] of existingMap.entries()) {
        if (!seenKeys.has(existingKey)) {
          ops.push({ type: 'delete', ref: entry.ref });
        }
      }
    };

    try {
      const [
        existingClients,
        existingMfgs,
        existingDesigns,
        existingVariations,
        existingOrders,
        existingWorkOrders,
        existingDeliveries,
      ] = await Promise.all([
        readCollectionMap('clients'),
        readCollectionMap('manufacturers'),
        readCollectionMap('catalogDesigns'),
        readCollectionMap('catalogVariations'),
        readCollectionMap('orders'),
        readCollectionMap('workOrders'),
        readCollectionMap('deliveries'),
      ]);

      const clientById = new Map<number, Record<string, unknown>>();
      for (const c of snapshot.clients) clientById.set(Number(c.id), c);

      const mfgById = new Map<number, Record<string, unknown>>();
      for (const m of snapshot.manufacturers) mfgById.set(Number(m.id), m);

      const variationById = new Map<number, Record<string, unknown>>();
      for (const v of snapshot.variations) variationById.set(Number(v.id), v);

      const remarkByDesignId = new Map<number, string>();
      for (const r of snapshot.demand_remarks) {
        remarkByDesignId.set(Number(r.design_id), clampString(r.remark, 500));
      }

      // 1. Manufacturers
      queueCollectionSync(
        'manufacturers',
        existingMfgs,
        snapshot.manufacturers.map((m) => {
          const localId = clampInt(m.id, 1, 1);
          const mfgKey = `mfg_${localId}`;
          return {
            key: mfgKey,
            fields: {
              mfgKey,
              localId,
              name: clampString(String(m.name || 'Manufacturer').trim(), 120, 'Manufacturer') || 'Manufacturer',
              leadDays: clampInt(m.lead_days, 1, 7),
              moqPerDesign: clampInt(m.moq_per_design, 1, 1),
              active: m.active === 0 ? 0 : 1,
            },
          };
        }),
      );

      // 2. Clients
      queueCollectionSync(
        'clients',
        existingClients,
        snapshot.clients.map((c) => {
          const localId = clampInt(c.id, 1, 1);
          const clientKey = `client_${localId}`;
          return {
            key: clientKey,
            fields: {
              clientKey,
              localId,
              name: clampString(String(c.name || 'Client').trim(), 120, 'Client') || 'Client',
              phone: clampString(String(c.phone || '').trim(), 32),
            },
          };
        }),
      );

      // 3. Catalog Designs
      queueCollectionSync(
        'catalogDesigns',
        existingDesigns,
        snapshot.designs.map((d) => {
          const localId = clampInt(d.id, 1, 1);
          const designKey = `design_${localId}`;
          const photos = sanitizePhotoList(d.photos_json ?? d.photos);
          return {
            key: designKey,
            fields: {
              designKey,
              localId,
              designCode: clampString(String(d.design_code || `D${localId}`).trim(), 64, `D${localId}`) || `D${localId}`,
              name: clampString(String(d.name || `Design ${localId}`).trim(), 160, `Design ${localId}`) || `Design ${localId}`,
              category: clampString(String(d.category || '').trim(), 64),
              description: clampString(String(d.description || '').trim(), 1000),
              status: d.status === 'Inactive' ? 'Inactive' : 'Active',
              photos,
              demandRemark: remarkByDesignId.get(localId) || '',
            },
          };
        }),
      );

      // 4. Catalog Variations
      queueCollectionSync(
        'catalogVariations',
        existingVariations,
        snapshot.variations.map((v) => {
          const localId = clampInt(v.id, 1, 1);
          const varKey = `var_${localId}`;
          return {
            key: varKey,
            fields: {
              varKey,
              localId,
              designId: clampInt(v.design_id, 1, 1),
              sku: clampString(String(v.sku || `SKU-${localId}`).trim(), 64, `SKU-${localId}`) || `SKU-${localId}`,
              finish: clampString(String(v.finish || '').trim(), 64),
              size: clampString(String(v.size || '').trim(), 32),
              karat: clampString(String(v.karat || '').trim(), 32),
              approxWeight: clampNum(v.approx_weight, 0, 0),
              photoUrl: sanitizePhotoUrl(v.photo_url),
              onHand: clampInt(v.on_hand, 0, 0),
              reserved: clampInt(v.reserved, 0, 0),
            },
          };
        }),
      );

      // 5. Deliveries
      queueCollectionSync(
        'deliveries',
        existingDeliveries,
        snapshot.deliveries.map((del) => {
          const localId = clampInt(del.id, 1, 1);
          const deliveryKey = `deliv_${localId}`;
          return {
            key: deliveryKey,
            fields: {
              deliveryKey,
              localId,
              deliveryNoteNo: clampString(del.delivery_note_no, 64),
              orderId: clampInt(del.order_id, 1, 1),
              orderLineId: clampInt(del.order_line_id, 1, 1),
              variationId: clampInt(del.variation_id, 1, 1),
              clientId: clampInt(del.client_id, 1, 1),
              qty: clampInt(del.qty, 1, 1),
              deliveryDate: clampString(del.delivery_date, 10),
              courierNote: clampString(del.courier_note, 500),
              deliveredBy: clampString(del.delivered_by, 120),
            },
          };
        }),
      );

      // 6. Orders + /lines subcollections
      const orderById = new Map<number, { orderNumber: string; ownerId: string }>();
      const orderLinesByOrderId = new Map<number, Array<Record<string, unknown>>>();
      for (const ol of snapshot.order_lines) {
        const oid = Number(ol.order_id);
        const arr = orderLinesByOrderId.get(oid) || [];
        arr.push(ol);
        orderLinesByOrderId.set(oid, arr);
      }

      const activeOrderNumbers = new Set<string>();
      const orderNumberEntries: Array<{ orderNumber: string; orderId: number; ownerId: string }> = [];

      for (const o of snapshot.orders) {
        const localId = clampInt(o.id, 1, 1);
        const orderNumber = sanitizeDocKey(o.order_number, `ORD-${localId}`);
        activeOrderNumbers.add(orderNumber);
        const clientId = clampInt(o.client_id, 0, 0);
        const client = clientById.get(clientId);
        const oLines = orderLinesByOrderId.get(localId) || [];
        const totalOrdered = oLines.reduce((sum, l) => sum + clampInt(l.qty_ordered, 0, 0), 0);
        const status =
          o.status === 'Completed' || o.status === 'Cancelled' ? (o.status as 'Completed' | 'Cancelled') : 'Open';

        const existing = existingOrders.get(orderNumber);
        const resolvedOwner = existing && typeof existing.data.ownerId === 'string' ? existing.data.ownerId : uid;
        orderById.set(localId, { orderNumber, ownerId: resolvedOwner });
        orderNumberEntries.push({ orderNumber, orderId: localId, ownerId: resolvedOwner });

        const fields = {
          orderNumber,
          localId,
          clientId,
          clientName: clampString(String(client?.name || 'Client').trim(), 120, 'Client') || 'Client',
          clientPhone: clampString(String(client?.phone || '').trim(), 32),
          orderDate: clampString(o.order_date, 10),
          deliveryDate: clampString(o.delivery_date, 10),
          notes: clampString(o.notes, 1000),
          totalOrdered,
          status,
          cancelReason: clampString(o.cancel_reason, 500),
          reopenReason: clampString(o.reopen_reason, 500),
          takenBy: clampString(o.taken_by || 'Workspace', 120, 'Workspace'),
        };

        if (!existing) {
          ops.push({ type: 'set', ref: doc(db, 'orders', orderNumber), data: { ...fields, ownerId: uid } });
        } else {
          const fullNext = { ...fields, ownerId: resolvedOwner };
          if (!isSameRecordFields(existing.data, fullNext)) {
            ops.push({ type: 'update', ref: existing.ref, data: fullNext });
          }
        }
      }

      // Sync /lines subcollections for active orders & clean up deleted orders + their subcollections
      const allOrderKeysToInspect = new Set<string>([...activeOrderNumbers, ...existingOrders.keys()]);
      await Promise.all(
        Array.from(allOrderKeysToInspect).map(async (orderNumber) => {
          const linesQ = isAdminUser
            ? collection(db, 'orders', orderNumber, 'lines')
            : query(collection(db, 'orders', orderNumber, 'lines'), where('ownerId', '==', uid));
          const linesSnap = await getDocs(linesQ);
          if (!activeOrderNumbers.has(orderNumber)) {
            for (const d of linesSnap.docs) ops.push({ type: 'delete', ref: d.ref });
            const existingOrder = existingOrders.get(orderNumber);
            if (existingOrder) ops.push({ type: 'delete', ref: existingOrder.ref });
            return;
          }
          const orderEntry = orderNumberEntries.find((e) => e.orderNumber === orderNumber)!;
          const existingLineMap = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
          for (const d of linesSnap.docs) existingLineMap.set(d.id, { ref: d.ref, data: d.data() as Record<string, unknown> });

          const targetLines = orderLinesByOrderId.get(orderEntry.orderId) || [];
          const seenLines = new Set<string>();
          for (const ol of targetLines) {
            const lineId = clampInt(ol.id, 1, 1);
            const lineKey = `oline_${lineId}`;
            seenLines.add(lineKey);
            const variation = variationById.get(Number(ol.variation_id));
            const lineFields = {
              lineKey,
              orderNumber,
              localId: lineId,
              orderId: orderEntry.orderId,
              variationId: clampInt(ol.variation_id, 1, 1),
              sku: clampString(String(variation?.sku || `SKU-${ol.variation_id}`).trim(), 64, `SKU-${ol.variation_id}`),
              qtyOrdered: clampInt(ol.qty_ordered, 1, 1),
              qtyInWo: clampInt(ol.qty_in_wo, 0, 0),
              qtyReady: clampInt(ol.qty_ready, 0, 0),
              qtyDelivered: clampInt(ol.qty_delivered, 0, 0),
              qtyShortClosed: clampInt(ol.qty_short_closed, 0, 0),
            };
            const existingLine = existingLineMap.get(lineKey);
            if (!existingLine) {
              ops.push({
                type: 'set',
                ref: doc(db, 'orders', orderNumber, 'lines', lineKey),
                data: { ...lineFields, ownerId: orderEntry.ownerId },
              });
            } else {
              const lineOwner = typeof existingLine.data.ownerId === 'string' ? existingLine.data.ownerId : orderEntry.ownerId;
              const fullNext = { ...lineFields, ownerId: lineOwner };
              if (!isSameRecordFields(existingLine.data, fullNext)) {
                ops.push({ type: 'update', ref: existingLine.ref, data: fullNext });
              }
            }
          }
          for (const [k, entry] of existingLineMap.entries()) {
            if (!seenLines.has(k)) ops.push({ type: 'delete', ref: entry.ref });
          }
        }),
      );

      // 7. Work Orders + /lines, /clientLinks, /receipts subcollections
      const woLinesByWoId = new Map<number, Array<Record<string, unknown>>>();
      const woIdByLineId = new Map<number, number>();
      for (const wol of snapshot.work_order_lines) {
        const wid = Number(wol.wo_id);
        woIdByLineId.set(Number(wol.id), wid);
        const arr = woLinesByWoId.get(wid) || [];
        arr.push(wol);
        woLinesByWoId.set(wid, arr);
      }

      const linksByWoId = new Map<number, Array<Record<string, unknown>>>();
      for (const lk of snapshot.wo_client_links) {
        const wid = woIdByLineId.get(Number(lk.wo_line_id));
        if (!wid) continue;
        const arr = linksByWoId.get(wid) || [];
        arr.push(lk);
        linksByWoId.set(wid, arr);
      }

      const receiptsByWoId = new Map<number, Array<Record<string, unknown>>>();
      for (const r of snapshot.wo_receipts) {
        const wid = Number(r.wo_id);
        const arr = receiptsByWoId.get(wid) || [];
        arr.push(r);
        receiptsByWoId.set(wid, arr);
      }

      const activeWoNumbers = new Set<string>();
      const woEntries: Array<{ woNumber: string; woId: number; ownerId: string }> = [];
      const allowedWoStatuses = new Set(['Draft', 'Sent', 'In Progress', 'Partly Received', 'Completed', 'Cancelled']);

      for (const wo of snapshot.work_orders) {
        const localId = clampInt(wo.id, 1, 1);
        const woNumber = sanitizeDocKey(wo.wo_number, `WO-${localId}`);
        activeWoNumbers.add(woNumber);
        const mfgId = clampInt(wo.manufacturer_id, 1, 1);
        const mfg = mfgById.get(mfgId);
        const rawStatus = String(wo.status || 'Sent');
        const status = allowedWoStatuses.has(rawStatus) ? rawStatus : 'Sent';

        const existing = existingWorkOrders.get(woNumber);
        const resolvedOwner = existing && typeof existing.data.ownerId === 'string' ? existing.data.ownerId : uid;
        woEntries.push({ woNumber, woId: localId, ownerId: resolvedOwner });

        const fields = {
          woNumber,
          localId,
          manufacturerId: mfgId,
          manufacturerName: clampString(String(mfg?.name || 'Manufacturer').trim(), 120, 'Manufacturer') || 'Manufacturer',
          expectedDate: clampString(wo.expected_date, 10),
          sentDate: clampString(wo.sent_date, 10),
          status,
          revision: clampInt(wo.revision, 1, 1),
          notes: clampString(wo.notes, 1000),
          belowMoqReason: clampString(wo.below_moq_reason, 500),
          createdBy: clampString(wo.created_by || 'Workspace', 120, 'Workspace'),
        };

        if (!existing) {
          ops.push({ type: 'set', ref: doc(db, 'workOrders', woNumber), data: { ...fields, ownerId: uid } });
        } else {
          const fullNext = { ...fields, ownerId: resolvedOwner };
          if (!isSameRecordFields(existing.data, fullNext)) {
            ops.push({ type: 'update', ref: existing.ref, data: fullNext });
          }
        }
      }

      const allWoKeysToInspect = new Set<string>([...activeWoNumbers, ...existingWorkOrders.keys()]);
      await Promise.all(
        Array.from(allWoKeysToInspect).map(async (woNumber) => {
          const getSubMap = async (subCol: 'lines' | 'clientLinks' | 'receipts') => {
            const subQ = isAdminUser
              ? collection(db, 'workOrders', woNumber, subCol)
              : query(collection(db, 'workOrders', woNumber, subCol), where('ownerId', '==', uid));
            const subSnap = await getDocs(subQ);
            const map = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
            for (const d of subSnap.docs) map.set(d.id, { ref: d.ref, data: d.data() as Record<string, unknown> });
            return map;
          };

          const [existingWolMap, existingLinksMap, existingReceiptsMap] = await Promise.all([
            getSubMap('lines'),
            getSubMap('clientLinks'),
            getSubMap('receipts'),
          ]);

          if (!activeWoNumbers.has(woNumber)) {
            for (const entry of existingWolMap.values()) ops.push({ type: 'delete', ref: entry.ref });
            for (const entry of existingLinksMap.values()) ops.push({ type: 'delete', ref: entry.ref });
            for (const entry of existingReceiptsMap.values()) ops.push({ type: 'delete', ref: entry.ref });
            const existingWo = existingWorkOrders.get(woNumber);
            if (existingWo) ops.push({ type: 'delete', ref: existingWo.ref });
            return;
          }

          const woEntry = woEntries.find((e) => e.woNumber === woNumber)!;

          // WO Lines
          const seenWol = new Set<string>();
          for (const wol of woLinesByWoId.get(woEntry.woId) || []) {
            const lineId = clampInt(wol.id, 1, 1);
            const lineKey = `woline_${lineId}`;
            seenWol.add(lineKey);
            const variation = variationById.get(Number(wol.variation_id));
            const wolFields = {
              lineKey,
              woNumber,
              localId: lineId,
              woId: woEntry.woId,
              variationId: clampInt(wol.variation_id, 1, 1),
              sku: clampString(String(variation?.sku || `SKU-${wol.variation_id}`).trim(), 64, `SKU-${wol.variation_id}`),
              qtyDemand: clampInt(wol.qty_demand, 0, 0),
              qtyFromStock: clampInt(wol.qty_from_stock, 0, 0),
              qtyExtraMoq: clampInt(wol.qty_extra_moq, 0, 0),
              qtyToVendor: clampInt(wol.qty_to_vendor, 0, 0),
              qtyReceived: clampInt(wol.qty_received, 0, 0),
              qtyAccepted: clampInt(wol.qty_accepted, 0, 0),
              qtyRejected: clampInt(wol.qty_rejected, 0, 0),
              qtyAwaitingQc: clampInt(wol.qty_awaiting_qc, 0, 0),
              qtyUndistributed: clampInt(wol.qty_undistributed, 0, 0),
              qtyShortClosed: clampInt(wol.qty_short_closed, 0, 0),
              qtyWip: clampInt(wol.qty_wip, 0, 0),
              wipPlanDate: clampString(wol.wip_plan_date, 32),
              lastWipDate: clampString(wol.last_wip_date, 32),
              wipStage: clampString(wol.wip_stage, 64),
              notes: clampString(wol.notes, 500),
            };
            const ex = existingWolMap.get(lineKey);
            if (!ex) {
              ops.push({
                type: 'set',
                ref: doc(db, 'workOrders', woNumber, 'lines', lineKey),
                data: { ...wolFields, ownerId: woEntry.ownerId },
              });
            } else {
              const lineOwner = typeof ex.data.ownerId === 'string' ? ex.data.ownerId : woEntry.ownerId;
              const fullNext = { ...wolFields, ownerId: lineOwner };
              if (!isSameRecordFields(ex.data, fullNext)) {
                ops.push({ type: 'update', ref: ex.ref, data: fullNext });
              }
            }
          }
          for (const [k, entry] of existingWolMap.entries()) {
            if (!seenWol.has(k)) ops.push({ type: 'delete', ref: entry.ref });
          }

          // WO Client Links
          const seenLinks = new Set<string>();
          for (const lk of linksByWoId.get(woEntry.woId) || []) {
            const linkId = clampInt(lk.id, 1, 1);
            const linkKey = `link_${linkId}`;
            seenLinks.add(linkKey);
            const linkFields = {
              linkKey,
              woNumber,
              localId: linkId,
              woLineId: clampInt(lk.wo_line_id, 1, 1),
              orderLineId: clampInt(lk.order_line_id, 1, 1),
              qtyLinked: clampInt(lk.qty_linked, 1, 1),
            };
            const ex = existingLinksMap.get(linkKey);
            if (!ex) {
              ops.push({
                type: 'set',
                ref: doc(db, 'workOrders', woNumber, 'clientLinks', linkKey),
                data: { ...linkFields, ownerId: woEntry.ownerId },
              });
            } else {
              const linkOwner = typeof ex.data.ownerId === 'string' ? ex.data.ownerId : woEntry.ownerId;
              const fullNext = { ...linkFields, ownerId: linkOwner };
              if (!isSameRecordFields(ex.data, fullNext)) {
                ops.push({ type: 'update', ref: ex.ref, data: fullNext });
              }
            }
          }
          for (const [k, entry] of existingLinksMap.entries()) {
            if (!seenLinks.has(k)) ops.push({ type: 'delete', ref: entry.ref });
          }

          // WO Receipts
          const seenReceipts = new Set<string>();
          for (const r of receiptsByWoId.get(woEntry.woId) || []) {
            const receiptId = clampInt(r.id, 1, 1);
            const receiptKey = `rcpt_${receiptId}`;
            seenReceipts.add(receiptKey);
            const rcptFields = {
              receiptKey,
              woNumber,
              localId: receiptId,
              woId: woEntry.woId,
              woLineId: clampInt(r.wo_line_id, 1, 1),
              variationId: clampInt(r.variation_id, 1, 1),
              receiptDate: clampString(r.receipt_date, 10),
              challanNo: clampString(r.challan_no, 64),
              qtyReceived: clampInt(r.qty_received, 0, 0),
              qtyAccepted: clampInt(r.qty_accepted, 0, 0),
              qtyRejected: clampInt(r.qty_rejected, 0, 0),
              rejectReason: clampString(r.reject_reason, 300),
              qcStatus: r.qc_status === 'Awaiting QC' ? 'Awaiting QC' : 'Completed',
              receivedBy: clampString(r.received_by || 'Workspace', 120, 'Workspace'),
              batchNo: clampString(r.batch_no, 64),
              netWeight: clampNum(r.net_weight, 0, 0),
              grossWeight: clampNum(r.gross_weight, 0, 0),
              karat: clampString(r.karat, 32),
            };
            const ex = existingReceiptsMap.get(receiptKey);
            if (!ex) {
              ops.push({
                type: 'set',
                ref: doc(db, 'workOrders', woNumber, 'receipts', receiptKey),
                data: { ...rcptFields, ownerId: woEntry.ownerId },
              });
            } else {
              const rOwner = typeof ex.data.ownerId === 'string' ? ex.data.ownerId : woEntry.ownerId;
              const fullNext = { ...rcptFields, ownerId: rOwner };
              if (!isSameRecordFields(ex.data, fullNext)) {
                ops.push({ type: 'update', ref: ex.ref, data: fullNext });
              }
            }
          }
          for (const [k, entry] of existingReceiptsMap.entries()) {
            if (!seenReceipts.has(k)) ops.push({ type: 'delete', ref: entry.ref });
          }
        }),
      );

      if (ops.length > 0) {
        await commitBatchedOps(ops);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'workspaceSnapshot');
    }
  }

  async function loadWorkspaceSnapshotFromFirestore(): Promise<WorkspaceSnapshotPayload | null> {
    if (!firebaseUser || !firebaseUser.emailVerified) return null;
    const uid = sanitizeUid(firebaseUser.uid);
    if (!uid) return null;
    const isAdminUser = firebaseUser.email === ADMIN_EMAIL;

    const readAll = async (colName: string) => {
      const q = isAdminUser
        ? collection(db, colName)
        : query(collection(db, colName), where('ownerId', '==', uid));
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.data() as Record<string, unknown>);
    };

    try {
      const [mfgDocs, clientDocs, designDocs, varDocs, orderDocs, woDocs, deliveryDocs] = await Promise.all([
        readAll('manufacturers'),
        readAll('clients'),
        readAll('catalogDesigns'),
        readAll('catalogVariations'),
        readAll('orders'),
        readAll('workOrders'),
        readAll('deliveries'),
      ]);

      if (orderDocs.length === 0 && woDocs.length === 0 && deliveryDocs.length === 0 && clientDocs.length === 0) {
        return null;
      }

      const orderLines: Array<Record<string, unknown>> = [];
      await Promise.all(
        orderDocs.map(async (o) => {
          const orderNumber = String(o.orderNumber || '');
          if (!orderNumber) return;
          const q = isAdminUser
            ? collection(db, 'orders', orderNumber, 'lines')
            : query(collection(db, 'orders', orderNumber, 'lines'), where('ownerId', '==', uid));
          const snap = await getDocs(q);
          for (const d of snap.docs) {
            const l = d.data();
            orderLines.push({
              id: clampInt(l.localId, 1, 1),
              order_id: clampInt(l.orderId ?? o.localId, 1, 1),
              variation_id: clampInt(l.variationId, 1, 1),
              sku: String(l.sku || ''),
              qty_ordered: clampInt(l.qtyOrdered, 1, 1),
              qty_in_wo: clampInt(l.qtyInWo, 0, 0),
              qty_ready: clampInt(l.qtyReady, 0, 0),
              qty_delivered: clampInt(l.qtyDelivered, 0, 0),
              qty_short_closed: clampInt(l.qtyShortClosed, 0, 0),
            });
          }
        }),
      );

      const workOrderLines: Array<Record<string, unknown>> = [];
      const woClientLinks: Array<Record<string, unknown>> = [];
      const woReceipts: Array<Record<string, unknown>> = [];

      await Promise.all(
        woDocs.map(async (wo) => {
          const woNumber = String(wo.woNumber || '');
          if (!woNumber) return;
          const subQ = (subCol: 'lines' | 'clientLinks' | 'receipts') =>
            isAdminUser
              ? collection(db, 'workOrders', woNumber, subCol)
              : query(collection(db, 'workOrders', woNumber, subCol), where('ownerId', '==', uid));

          const [linesSnap, linksSnap, receiptsSnap] = await Promise.all([
            getDocs(subQ('lines')),
            getDocs(subQ('clientLinks')),
            getDocs(subQ('receipts')),
          ]);

          for (const d of linesSnap.docs) {
            const wol = d.data();
            workOrderLines.push({
              id: clampInt(wol.localId, 1, 1),
              wo_id: clampInt(wol.woId ?? wo.localId, 1, 1),
              variation_id: clampInt(wol.variationId, 1, 1),
              sku: String(wol.sku || ''),
              qty_demand: clampInt(wol.qtyDemand, 0, 0),
              qty_from_stock: clampInt(wol.qtyFromStock, 0, 0),
              qty_extra_moq: clampInt(wol.qtyExtraMoq, 0, 0),
              qty_to_vendor: clampInt(wol.qtyToVendor, 0, 0),
              qty_received: clampInt(wol.qtyReceived, 0, 0),
              qty_accepted: clampInt(wol.qtyAccepted, 0, 0),
              qty_rejected: clampInt(wol.qtyRejected, 0, 0),
              qty_awaiting_qc: clampInt(wol.qtyAwaitingQc, 0, 0),
              qty_undistributed: clampInt(wol.qtyUndistributed, 0, 0),
              qty_short_closed: clampInt(wol.qtyShortClosed, 0, 0),
              qty_wip: clampInt(wol.qtyWip, 0, 0),
              wip_plan_date: String(wol.wipPlanDate || ''),
              last_wip_date: String(wol.lastWipDate || ''),
              wip_stage: String(wol.wipStage || ''),
              notes: String(wol.notes || ''),
            });
          }

          for (const d of linksSnap.docs) {
            const lk = d.data();
            woClientLinks.push({
              id: clampInt(lk.localId, 1, 1),
              wo_line_id: clampInt(lk.woLineId, 1, 1),
              order_line_id: clampInt(lk.orderLineId, 1, 1),
              qty_linked: clampInt(lk.qtyLinked, 1, 1),
            });
          }

          for (const d of receiptsSnap.docs) {
            const r = d.data();
            woReceipts.push({
              id: clampInt(r.localId, 1, 1),
              wo_id: clampInt(r.woId ?? wo.localId, 1, 1),
              wo_line_id: clampInt(r.woLineId, 1, 1),
              variation_id: clampInt(r.variationId, 1, 1),
              receipt_date: String(r.receiptDate || ''),
              challan_no: String(r.challanNo || ''),
              qty_received: clampInt(r.qtyReceived, 0, 0),
              qty_accepted: clampInt(r.qtyAccepted, 0, 0),
              qty_rejected: clampInt(r.qtyRejected, 0, 0),
              reject_reason: String(r.rejectReason || ''),
              qc_status: r.qcStatus === 'Awaiting QC' ? 'Awaiting QC' : 'Completed',
              received_by: String(r.receivedBy || 'Workspace'),
              batch_no: String(r.batchNo || ''),
              net_weight: clampNum(r.netWeight, 0, 0),
              gross_weight: clampNum(r.grossWeight, 0, 0),
              karat: String(r.karat || ''),
            });
          }
        }),
      );

      const demandRemarks: Array<Record<string, unknown>> = [];
      const designs = designDocs.map((d) => {
        const localId = clampInt(d.localId, 1, 1);
        const photos = Array.isArray(d.photos) ? d.photos.filter((p): p is string => typeof p === 'string') : [];
        if (typeof d.demandRemark === 'string' && d.demandRemark.trim()) {
          demandRemarks.push({ design_id: localId, remark: d.demandRemark });
        }
        return {
          id: localId,
          design_code: String(d.designCode || ''),
          name: String(d.name || ''),
          category: String(d.category || 'Pendant'),
          description: String(d.description || ''),
          status: d.status === 'Inactive' ? 'Inactive' : 'Active',
          photos,
        };
      });

      return {
        version: 1,
        updatedAt: new Date().toISOString(),
        manufacturers: mfgDocs.map((m) => ({
          id: clampInt(m.localId, 1, 1),
          name: String(m.name || ''),
          lead_days: clampInt(m.leadDays, 1, 7),
          moq_per_design: clampInt(m.moqPerDesign, 1, 1),
          active: m.active === 0 ? 0 : 1,
        })),
        clients: clientDocs.map((c) => ({
          id: clampInt(c.localId, 1, 1),
          name: String(c.name || ''),
          phone: String(c.phone || ''),
        })),
        designs,
        variations: varDocs.map((v) => ({
          id: clampInt(v.localId, 1, 1),
          design_id: clampInt(v.designId, 1, 1),
          sku: String(v.sku || ''),
          finish: String(v.finish || 'Yellow'),
          size: String(v.size || 'STD'),
          karat: String(v.karat || ''),
          approx_weight: clampNum(v.approxWeight, 0, 0),
          photo_url: String(v.photoUrl || ''),
          on_hand: clampInt(v.onHand, 0, 0),
          reserved: clampInt(v.reserved, 0, 0),
        })),
        demand_remarks: demandRemarks,
        orders: orderDocs.map((o) => ({
          id: clampInt(o.localId, 1, 1),
          order_number: String(o.orderNumber || ''),
          client_id: clampInt(o.clientId, 0, 0),
          client_name: String(o.clientName || 'Client'),
          client_phone: String(o.clientPhone || ''),
          order_date: String(o.orderDate || ''),
          delivery_date: String(o.deliveryDate || ''),
          notes: String(o.notes || ''),
          status: o.status === 'Completed' || o.status === 'Cancelled' ? o.status : 'Open',
          cancel_reason: String(o.cancelReason || ''),
          reopen_reason: String(o.reopenReason || ''),
          taken_by: String(o.takenBy || 'Workspace'),
        })),
        order_lines: orderLines,
        work_orders: woDocs.map((wo) => ({
          id: clampInt(wo.localId, 1, 1),
          wo_number: String(wo.woNumber || ''),
          manufacturer_id: clampInt(wo.manufacturerId, 1, 1),
          expected_date: String(wo.expectedDate || ''),
          sent_date: String(wo.sentDate || ''),
          status: String(wo.status || 'Sent'),
          revision: clampInt(wo.revision, 1, 1),
          notes: String(wo.notes || ''),
          below_moq_reason: String(wo.belowMoqReason || ''),
          created_by: String(wo.createdBy || 'Workspace'),
        })),
        work_order_lines: workOrderLines,
        wo_client_links: woClientLinks,
        wo_receipts: woReceipts,
        deliveries: deliveryDocs.map((del) => ({
          id: clampInt(del.localId, 1, 1),
          delivery_note_no: String(del.deliveryNoteNo || ''),
          order_id: clampInt(del.orderId, 1, 1),
          order_line_id: clampInt(del.orderLineId, 1, 1),
          variation_id: clampInt(del.variationId, 1, 1),
          client_id: clampInt(del.clientId, 1, 1),
          qty: clampInt(del.qty, 1, 1),
          delivery_date: String(del.deliveryDate || ''),
          courier_note: String(del.courierNote || ''),
          delivered_by: String(del.deliveredBy || 'Workspace'),
        })),
        settings: [],
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'workspaceSnapshot');
    }
  }

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        firebaseReady,
        authBusy,
        firebaseError,
        userPreferences,
        cloudOrders,
        cloudWipBatches,
        signIn,
        signOutUser,
        syncWipBatchToFirestore,
        syncOrderToFirestore,
        saveUserPreferencesToFirestore,
        syncWorkspaceSnapshotToFirestore,
        loadWorkspaceSnapshotFromFirestore,
        deleteOrderFromFirestore,
        deleteWorkOrderFromFirestore,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebase() {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider');
  }
  return ctx;
}
