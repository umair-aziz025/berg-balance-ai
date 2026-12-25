import { getApp, getApps, initializeApp } from 'firebase/app';
import * as firebaseAuth from 'firebase/auth';
import type { Auth, Persistence } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getAnalytics, type Analytics } from 'firebase/analytics';
import ReactNativeAsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY || '',
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || '',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || '',
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID || '',
  measurementId: process.env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID || '',
};

export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);

function createAuth(): Auth {
  if (Platform.OS === 'web') {
    return firebaseAuth.getAuth(firebaseApp);
  }
  try {
    const getRNPersistence = (
      firebaseAuth as unknown as {
        getReactNativePersistence?: (storage: typeof ReactNativeAsyncStorage) => Persistence;
      }
    ).getReactNativePersistence;
    if (getRNPersistence) {
      return firebaseAuth.initializeAuth(firebaseApp, {
        persistence: getRNPersistence(ReactNativeAsyncStorage),
      });
    }
    return firebaseAuth.getAuth(firebaseApp);
  } catch {
    return firebaseAuth.getAuth(firebaseApp);
  }
}

export const auth = createAuth();
export const db = getFirestore(firebaseApp);

let analytics: Analytics | null = null;
if (process.env.EXPO_PUBLIC_ENABLE_ANALYTICS === 'true' && Platform.OS === 'web' && typeof window !== 'undefined') {
  try {
    analytics = getAnalytics(firebaseApp);
  } catch {
    analytics = null;
  }
}

export { analytics };