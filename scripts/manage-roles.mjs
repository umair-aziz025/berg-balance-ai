// Trusted operator CLI only. Use the API workspace's installed Admin SDK.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const requireApi = createRequire(
  new URL("../artifacts/api-server/package.json", import.meta.url),
);
const { initializeApp, cert } = requireApi("firebase-admin/app");
const { getAuth } = requireApi("firebase-admin/auth");
const { getFirestore } = requireApi("firebase-admin/firestore");

async function main() {
  const [command, identity, role, clinicId] = process.argv.slice(2);
  if (!command)
    throw Error(
      "Use list-users, verify-email <email|uid>, or set-role <email|uid> <admin|therapist|patient> <clinicId>.",
    );
  const account =
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH, "utf8");
  const app = initializeApp({ credential: cert(JSON.parse(account)) });
  const auth = getAuth(app);
  const db = getFirestore(app);
  if (command === "list-users") {
    const { users } = await auth.listUsers(100);
    console.table(
      users.map((u) => ({
        uid: u.uid,
        email: u.email,
        verified: u.emailVerified,
        role: u.customClaims?.role,
        clinicId: u.customClaims?.clinicId,
        disabled: u.disabled,
      })),
    );
    return;
  }
  if (!identity) throw Error("Specify an account.");
  const user = identity.includes("@")
    ? await auth.getUserByEmail(identity)
    : await auth.getUser(identity);
  if (command === "verify-email") {
    if (!user.email) throw Error("Missing email.");
    console.log(
      user.emailVerified
        ? "Email already verified."
        : "Use Resend verification email in the app, then verify from the mailbox.",
    );
    return;
  }
  if (
    command !== "set-role" ||
    !["admin", "therapist", "patient"].includes(role) ||
    !clinicId ||
    clinicId === "pending" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(clinicId)
  )
    throw Error("Invalid command, role or clinic.");
  if (
    !user.emailVerified ||
    !user.email ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(user.uid)
  )
    throw Error("Verified account required.");
  const uid = user.uid;
  const ref = db.collection("clinicUsers").doc(uid);
  const version = randomUUID();
  const previous = await db.runTransaction(async (tx) => {
    const profile = (await tx.get(ref)).data();
    if (
      [profile?.clinicId, user.customClaims?.clinicId].some(
        (v) => v && v !== "pending" && v !== clinicId,
      )
    )
      throw Error("Resolve clinic mismatches separately.");
    tx.set(
      ref,
      { uid, status: "changing", clinicId, accessVersion: version },
      { merge: true },
    );
    tx.create(db.collection("auditLogs").doc(), {
      actorUid: "operator",
      targetUid: uid,
      clinicId,
      action: "OPERATOR_CHANGE_STARTED",
      createdAt: new Date().toISOString(),
    });
    return profile;
  });
  const claims = {
    ...user.customClaims,
    role,
    clinicId,
    accessVersion: version,
  };
  delete claims.patientId;
  delete claims.patientRecordId;
  await auth.setCustomUserClaims(uid, claims);
  await auth.revokeRefreshTokens(uid);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).get("accessVersion") !== version)
      throw Error("Concurrent change. Inspect membership.");
    if (previous?.patientRecordId) {
      const binding = db
        .collection("patientBindings")
        .doc(previous.patientRecordId);
      if ((await tx.get(binding)).data()?.uid === uid) tx.delete(binding);
    }
    tx.set(ref, {
      uid,
      role,
      clinicId,
      accessVersion: version,
      email: user.email,
      displayName: user.displayName || "",
      status: user.disabled ? "banned" : "active",
      updatedAt: new Date().toISOString(),
    });
    tx.create(db.collection("auditLogs").doc(), {
      actorUid: "operator",
      targetUid: uid,
      clinicId,
      action: "OPERATOR_ROLE_SET",
      details: role,
      createdAt: new Date().toISOString(),
    });
  });
  console.log(
    "Role updated. Sign in again. Patient access requires a new invitation.",
  );
}
main().catch((error) => {
  console.error(
    "Operator action failed. Check credentials, verified identity, role, clinic and membership state.",
    error.code || "",
  );
  process.exitCode = 1;
});
