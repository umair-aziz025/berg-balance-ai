import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { once } from "node:events";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import express from "express";
import { createClinicalRouter } from "../src/routes/admin";
import api from "../src/app";
import { migrate } from "../../../scripts/migrate-records.mjs";

const client = createRequire(
  new URL("../../ai-balance-assist/package.json", import.meta.url),
);
const sdk = client("firebase/firestore");
const projectId = "demo-berg";
const host = "127.0.0.1:8787";
const base = "http://" + host + "/emulator/v1/projects/" + projectId;
const email = (uid: string) => uid + "@example.org";

test("HTTP controls", async (t) => {
  const server = api.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as any).port + "/api";
  assert.equal((await fetch(url + "/healthz")).status, 200);
  assert.equal(
    (
      await fetch(url + "/healthz", {
        headers: { origin: "https://unlisted.example.org" },
      })
    ).status,
    403,
  );
  const response = await fetch(url + "/healthz", {
    headers: { origin: "http://localhost:8081" },
  });
  assert.equal(
    response.headers.get("access-control-allow-origin"),
    "http://localhost:8081",
  );
  for (let i = 0; i <= 20; i++)
    assert.equal(
      (await fetch(url + "/patient/link", { method: "POST" })).status,
      i === 20 ? 429 : 401,
    );
});

test("Clinical API and Firestore authorization with synthetic records", async (t) => {
  assert.equal(
    process.env.FIRESTORE_EMULATOR_HOST,
    host,
    "Start the local Firestore emulator with project demo-berg",
  );
  const rules = readFileSync(
    new URL("../../../firestore.rules", import.meta.url),
    "utf8",
  );
  const loaded = await fetch(base + ":securityRules", {
    method: "PUT",
    body: JSON.stringify({
      rules: { files: [{ name: "firestore.rules", content: rules }] },
    }),
  });
  assert.equal(loaded.ok, true, await loaded.text());
  assert.ok(
    (await fetch(base + "/databases/(default)/documents", { method: "DELETE" }))
      .ok,
  );
  const db = getFirestore(initializeApp({ projectId }));
  t.after(() => db.terminate());
  const claims: Record<string, any> = {
    alpha: { role: "admin", clinicId: "A" },
    bob: { role: "therapist", clinicId: "A" },
    chris: { role: "therapist", clinicId: "A" },
    other: { role: "admin", clinicId: "B" },
  };
  const revoked = new Set<string>();
  for (const [uid, c] of Object.entries(claims))
    await db.doc("clinicUsers/" + uid).set({ uid, ...c, status: "active" });
  // Identity provider double only. Database transactions and client rules use the emulator.
  const auth = {
    async verifyIdToken(uid: string, check: boolean) {
      assert.ok(check);
      if (uid === "revoked") throw Error();
      return {
        uid,
        email: email(uid),
        email_verified: uid !== "unverified",
        ...claims[uid],
      };
    },
    async getUsers(ids: Array<{ uid: string }>) {
      return { users: await Promise.all(ids.map(({ uid }) => this.getUser(uid))) };
    },
    async getUser(uid: string) {
      return {
        uid,
        email: email(uid),
        emailVerified: true,
        disabled: false,
        customClaims: claims[uid],
      };
    },
    async setCustomUserClaims(uid: string, v: object) {
      claims[uid] = v;
    },
    async revokeRefreshTokens(uid: string) {
      revoked.add(uid);
    },
    async updateUser() {},
  };
  const server = express()
    .use(
      express.json(),
      createClinicalRouter(() => ({ db, auth: auth as any })),
    )
    .listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as any).port + "/";
  async function post(
    uid: string,
    path: string,
    payload: object,
    status = 200,
  ) {
    const res = await fetch(url + path, {
      method: "POST",
      headers: {
        authorization: "Bearer " + uid,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    assert.equal(res.status, status, path + " " + uid + " " + data.error);
    return data;
  }
  const directory = "admin/directory-emails";
  const bob = db.doc("clinicUsers/bob");
  await bob.update({ email: "old@example.org" });
  const beforeSync = (await bob.get()).data();
  assert.deepEqual(await post("alpha", directory, { uids: ["bob", "bob"] }), {
    emails: [{ uid: "bob", email: email("bob") }],
  });
  const afterSync = (await bob.get()).data()!;
  assert.deepEqual(afterSync, { ...beforeSync, email: email("bob"), updatedAt: afterSync.updatedAt });
  await post("alpha", directory, { uids: ["bob"] });
  assert.equal((await db.collection("auditLogs").where("action", "==", "DIRECTORY_EMAIL_UPDATED").get()).size, 1);
  let n = 0;
  function as(uid: string, extra: object = {}) {
    const app = client("firebase/app").initializeApp(
      { projectId },
      "test" + n++,
    );
    const store = sdk.getFirestore(app);
    sdk.connectFirestoreEmulator(store, "127.0.0.1", 8787, {
      mockUserToken: {
        sub: uid,
        email: email(uid),
        email_verified: true,
        ...claims[uid],
        ...extra,
      },
    });
    t.after(() => sdk.terminate(store));
    return store;
  }
  const example = {
    patientId: "AB-12",
    age: "52",
    name: "Example",
    diagnosis: "Synthetic",
    strokeType: "Ischemic",
    gender: "Male",
    affectedSide: "Right",
    assistiveDevice: "None",
    therapistName: "Example Staff",
    assessmentDate: "2026-01-01",
  };
  await post("revoked", "patients/save", example, 401);
  await post("unverified", "patients/save", example, 403);
  await post("bob", "patients/save", { ...example, clinicId: "B" }, 400);
  const { id: recordId } = await post("bob", "patients/save", example);
  await post("chris", "patients/save", example, 409);
  const other = await post("other", "patients/save", example);
  await post("other", "patients/save", { ...example, recordId }, 403);
  await post("chris", "patients/save", { ...example, recordId }, 403);
  await post("bob", "patients/save", { ...example, recordId, name: "Changed" });
  const scores = Array.from({ length: 14 }, (_, i) => ({
    taskNumber: i + 1,
    score: 4,
    notes: "",
  }));
  const save = "assessments/save";
  for (const taskScores of [
    [],
    [scores[0], scores[0]],
    [{ ...scores[0], score: 5 }],
    [{ ...scores[0], score: 0.5 }],
  ])
    await post("bob", save, { recordId, taskScores }, 400);
  await post(
    "bob",
    save,
    { recordId, taskScores: scores, totalScore: 10 },
    400,
  );
  await post("other", save, { recordId, taskScores: scores }, 403);
  const { id: assessmentId } = await post("bob", save, {
    recordId,
    taskScores: scores.slice(0, 2),
  });
  const completed = { recordId, assessmentId, taskScores: scores };
  assert.equal((await post("bob", save, completed)).totalScore, 56);
  await post("bob", save, completed, 403);
  const zeros = scores.map((task) => ({ ...task, score: 0 }));
  const zeroVisit = await post("bob", save, { recordId, taskScores: zeros });
  assert.equal(zeroVisit.totalScore, 0);
  const saved = (await db.doc("assessments/" + zeroVisit.id).get()).data()!;
  assert.equal(saved.completedCount, 14);
  assert.equal(saved.status, "complete");
  assert.equal(saved.totalScore, 0);
  const issue = () =>
    post("bob", "patient/invite", { recordId, email: email("pat") });
  const redeem = (uid: string, code: string, status: number) =>
    post(uid, "patient/link", { patientId: example.patientId, code }, status);
  await post("pat", "patient/link", { patientId: example.patientId }, 400);
  const stale = await issue();
  const expired = await issue();
  const invites = await db.collection("patientInvites").get();
  await invites.docs[0].ref.update({ expiresAt: new Date(0) });
  await redeem("pat", expired.code, 403);
  const { code } = await issue();
  await redeem("pat", stale.code, 403);
  await redeem("another", code, 403);
  await redeem("pat", code, 200);
  await redeem("pat", code, 403);
  await post("pat", save, completed, 403);
  const pat = as("pat"),
    therapist = as("bob"),
    admin = as("alpha");
  const read = (client: any, path: string) =>
    sdk.getDocFromServer(sdk.doc(client, path));
  const denied = (request: Promise<unknown>) =>
    assert.rejects(request, { code: "permission-denied" });
  assert.ok((await read(pat, "patients/" + recordId)).exists());
  assert.ok((await read(pat, "clinicUsers/pat")).exists());
  await denied(read(pat, "clinicUsers/bob"));
  await denied(
    read(as("pat", { patientRecordId: "different" }), "patients/" + recordId),
  );
  await denied(read(pat, "patients/" + other.id));
  await denied(read(as("chris"), "patients/" + recordId));
  await denied(
    read(as("bob", { email_verified: false }), "patients/" + recordId),
  );
  await denied(
    read(as("pat", { patientRecordId: other.id }), "patients/" + recordId),
  );
  await denied(read(as("other"), "patients/" + recordId));
  const query = (c: any, name: string, ...filters: string[][]) =>
    sdk.getDocsFromServer(
      sdk.query(
        sdk.collection(c, name),
        ...filters.map(([k, v]) => sdk.where(k, "==", v)),
      ),
    );
  const clinic = ["clinicId", "A"];
  assert.equal(
    (await query(therapist, "patients", clinic, ["therapistUid", "bob"])).size,
    1,
  );
  assert.equal(
    (await query(pat, "assessments", clinic, ["patientRecordId", recordId]))
      .size,
    2,
  );
  await denied(query(pat, "assessments", clinic));
  await denied(query(therapist, "patients", clinic));
  assert.ok((await query(admin, "auditLogs", clinic)).size > 0);
  await denied(query(admin, "clinicUsers", ["clinicId", "B"]));
  for (const name of [
    "patients",
    "assessments",
    "clinicUsers",
    "auditLogs",
    "patientInvites",
    "patientBindings",
  ])
    await denied(
      sdk.setDoc(sdk.doc(admin, name + "/sample"), { clinicId: "A" }),
    );
  await post("new", "clinic/request", { clinicId: "A" });
  await post("other", "admin/users/new/role", { role: "admin" }, 403);
  await post("alpha", "admin/users/new/role", { role: "therapist" });
  assert.ok(revoked.has("new"));
  await post("alpha", "admin/users/alpha/ban", { banned: true }, 403);
  await post("alpha", "admin/users/bob/ban", { banned: "false" }, 400);
  await post("alpha", "admin/users/bob/ban", { banned: true });
  await denied(read(therapist, "patients/" + recordId));
  await post("alpha", "admin/users/bob/ban", { banned: false });
  await denied(read(therapist, "patients/" + recordId));
  assert.ok((await read(as("bob"), "patients/" + recordId)).exists());
  const legacy = {
    clinicId: "A",
    therapistUid: "bob",
    patientId: example.patientId,
  };
  await db.doc("assessments/legacy").set(legacy);
  await db.doc("assessments/orphan").set({ ...legacy, therapistUid: "other" });
  assert.equal((await migrate(db)).ready, 1);
  assert.equal(
    (await db.doc("assessments/legacy").get()).get("patientRecordId"),
    undefined,
  );
  assert.equal((await migrate(db, true)).updated, 1);
  assert.equal(
    (await db.doc("assessments/legacy").get()).get("patientRecordId"),
    recordId,
  );
  assert.equal((await migrate(db, true)).updated, 0);
  await denied(read(pat, "assessments/orphan"));
  await db.doc("patients/duplicate").set(legacy);
  await db.doc("assessments/ambiguous").set(legacy);
  assert.equal((await migrate(db, true)).updated, 0);
  await denied(read(pat, "assessments/ambiguous"));
});
