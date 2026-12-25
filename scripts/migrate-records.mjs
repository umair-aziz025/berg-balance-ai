// Run in a maintenance window with clinical writes stopped. Default is read-only.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export async function migrate(db, apply = false) {
  const stats = {
    ready: 0,
    updated: 0,
    alreadyBound: 0,
    review: 0,
    profilesToReview: 0,
  };
  const index = new Map();
  const key = (d, value) => JSON.stringify([d.clinicId, d.therapistUid, value]);
  for (const doc of (await db.collection("patients").get()).docs) {
    const p = doc.data();
    if (
      !p.clinicId ||
      p.clinicId === "pending" ||
      !p.therapistUid ||
      !p.patientId
    ) {
      stats.review++;
      continue;
    }
    for (const value of [p.patientId, doc.id]) {
      const k = key(p, value);
      if (!index.has(k)) index.set(k, new Set());
      index.get(k).add(doc.id);
    }
  }
  for (const doc of (await db.collection("clinicUsers").get()).docs) {
    const p = doc.data();
    if (
      !p.status ||
      ["changing", "linking"].includes(p.status) ||
      p.clinicId === "pending" ||
      (p.patientId && !p.patientRecordId)
    )
      stats.profilesToReview++;
  }
  for (const doc of (await db.collection("assessments").get()).docs) {
    const d = doc.data();
    const matches = index.get(key(d, d.patientId));
    if (
      matches?.size !== 1 ||
      (d.patientRecordId && !matches.has(d.patientRecordId))
    ) {
      stats.review++;
      continue;
    }
    if (d.patientRecordId) {
      stats.alreadyBound++;
      continue;
    }
    stats.ready++;
    if (!apply) continue;
    const batch = db.batch();
    batch.update(
      doc.ref,
      { patientRecordId: [...matches][0] },
      { lastUpdateTime: doc.updateTime },
    );
    batch.create(db.collection("auditLogs").doc(), {
      actorUid: "operator",
      targetUid: doc.id,
      clinicId: d.clinicId,
      action: "ASSESSMENT_MIGRATED",
      createdAt: new Date().toISOString(),
    });
    await batch.commit();
    stats.updated++;
  }
  return stats;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const requireApi = createRequire(
    new URL("../artifacts/api-server/package.json", import.meta.url),
  );
  const { initializeApp, cert } = requireApi("firebase-admin/app");
  const { getFirestore } = requireApi("firebase-admin/firestore");
  const sa = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
      readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH, "utf8"),
  );
  const apply = process.argv[2] === "--apply";
  if (apply && (!sa.project_id || process.argv[3] !== sa.project_id))
    throw Error("Confirm the target project after --apply.");
  const db = getFirestore(initializeApp({ credential: cert(sa) }));
  console.log(await migrate(db, apply));
}
