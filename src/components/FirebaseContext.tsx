import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType, signInWithGoogle, signOutFirebase } from '../firebase';

export interface WipBatchCloudPayload {
  fileName: string;
  totalPages: number;
  totalPdfRows: number;
  totalPdfQty: number;
  matchedSentWosCount: number;
  updatedWoNumbers: string[];
}

export interface OrderCloudPayload {
  orderNumber: string;
  clientId: number;
  clientName: string;
  clientPhone: string;
  orderDate: string;
  deliveryDate: string;
  notes: string;
  totalOrdered: number;
  status: 'Open' | 'Completed' | 'Cancelled';
  takenBy: string;
}

interface FirebaseContextValue {
  firebaseUser: User | null;
  firebaseReady: boolean;
  authBusy: boolean;
  firebaseError: string;
  signIn: () => Promise<void>;
  signOutUser: () => Promise<void>;
  syncWipBatchToFirestore: (payload: WipBatchCloudPayload) => Promise<void>;
  syncOrderToFirestore: (payload: OrderCloudPayload) => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [firebaseReady, setFirebaseReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [firebaseError, setFirebaseError] = useState('');

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setFirebaseReady(true);
      if (user && user.emailVerified) {
        await ensureUserProfile(user);
      }
    });
    return () => unsubscribe();
  }, []);

  async function ensureUserProfile(user: User) {
    const uid = user.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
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
        await setDoc(
          userRef,
          {
            displayName,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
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
    const ownerId = firebaseUser.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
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
    const ownerId = firebaseUser.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
    if (!ownerId) return;

    const orderNumber = payload.orderNumber.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    if (!orderNumber) return;
    const path = `orders/${orderNumber}`;

    const sanitizedPayload = {
      orderNumber,
      ownerId,
      clientId: Math.max(0, Math.round(Number(payload.clientId) || 0)),
      clientName: (payload.clientName || 'Client').trim().slice(0, 120),
      clientPhone: (payload.clientPhone || '').trim().slice(0, 32),
      orderDate: String(payload.orderDate || '').slice(0, 10),
      deliveryDate: String(payload.deliveryDate || '').slice(0, 10),
      notes: (payload.notes || '').slice(0, 1000),
      totalOrdered: Math.max(0, Math.round(Number(payload.totalOrdered) || 0)),
      status: payload.status || 'Open',
      takenBy: (payload.takenBy || 'Salesman').slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'orders', orderNumber), sanitizedPayload, { merge: true });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        firebaseReady,
        authBusy,
        firebaseError,
        signIn,
        signOutUser,
        syncWipBatchToFirestore,
        syncOrderToFirestore,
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
