import { readFileSync } from "node:fs";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export function services() {
  let app = getApps()[0];
  if (!app) {
    const raw =
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH!, "utf8");
    app = initializeApp({ credential: cert(JSON.parse(raw)) });
  }
  return { auth: getAuth(app), db: getFirestore(app) };
}
