import { initializeApp, getApps, getApp, deleteApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";

/**
 * Public Firebase Web SDK config for kfinance-v2.
 * Environment overrides allow alternative Firebase environments cleanly.
 */
export const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "AIzaSyBfmI_vJfxDkTt49k2mCHPk0sZu1paSRYU",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "kfinance-v2.firebaseapp.com",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "kfinance-v2",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || "kfinance-v2.firebasestorage.app",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || "495543769425",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || "1:495543769425:web:b79a9f6ec6b0d8a1311b70",
};

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (cachedApp) return cachedApp;
  cachedApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  return cachedApp;
}

export function getFirebaseAuth(): Auth {
  if (cachedAuth) return cachedAuth;
  cachedAuth = getAuth(getFirebaseApp());
  return cachedAuth;
}

export function getFirebaseDb(): Firestore {
  if (cachedDb) return cachedDb;
  const app = getFirebaseApp();
  if (typeof window === "undefined") {
    cachedDb = getFirestore(app);
    return cachedDb;
  }
  try {
    cachedDb = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } catch {
    try {
      cachedDb = initializeFirestore(app, {
        localCache: memoryLocalCache(),
      });
    } catch {
      cachedDb = getFirestore(app);
    }
  }
  return cachedDb;
}

/**
 * Runs an operation with a secondary Firebase App + Auth instance so owners can
 * provision nested collector credentials without logging out of the main session.
 */
export async function withSecondaryAuth<T>(fn: (auth: Auth) => Promise<T>): Promise<T> {
  const secondaryName = `secondary-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const secondaryApp = initializeApp(firebaseConfig, secondaryName);
  try {
    const secondaryAuth = getAuth(secondaryApp);
    return await fn(secondaryAuth);
  } finally {
    await deleteApp(secondaryApp).catch(() => {});
  }
}
