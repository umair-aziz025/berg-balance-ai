import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Router, type IRouter, type Request } from "express";
import type { Auth, DecodedIdToken } from "firebase-admin/auth";
import {
  Timestamp,
  type Firestore,
  type Transaction,
  type DocumentData,
} from "firebase-admin/firestore";
import { z } from "zod";
import { services } from "../lib/firebase";

type Backend = {
  db: Firestore;
  auth: Pick<
    Auth,
    | "verifyIdToken"
    | "getUser"
    | "getUsers"
    | "setCustomUserClaims"
    | "updateUser"
    | "revokeRefreshTokens"
  >;
};
type Identity = Pick<DecodedIdToken, "uid" | "email"> & Record<string, unknown>;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const clinic = id.refine((v) => v !== "pending");
const patientId = z.string().regex(/^[A-Za-z0-9_-]{2,32}$/);
const role = z.enum(["patient", "admin", "therapist"]);
const text = (max: number) => z.string().trim().min(1).max(max);
const patient = z.strictObject({
  recordId: id.optional(),
  patientId,
  name: text(80),
  age: z
    .string()
    .regex(/^\d{1,3}$/)
    .refine((v) => Number(v) >= 1 && Number(v) <= 120),
  gender: z.enum(["Male", "Female"]),
  diagnosis: text(120),
  strokeType: z.enum(["Ischemic", "Hemorrhagic"]),
  affectedSide: z.enum(["Left", "Right"]),
  assistiveDevice: z.enum(["None", "Cane", "Walker"]),
  therapistName: text(120),
  assessmentDate: z.union([z.iso.datetime({ offset: true }), z.iso.date()]),
});
const assessment = z.strictObject({
  recordId: id,
  assessmentId: id.optional(),
  taskScores: z
    .array(
      z.strictObject({
        taskNumber: z.number().int().min(1).max(14),
        score: z.number().int().min(0).max(4),
        notes: z.string().max(2000),
      }),
    )
    .min(1)
    .max(14)
    .refine(
      (items) => new Set(items.map((t) => t.taskNumber)).size === items.length,
    ),
});
const titles = [
  "Sitting to Standing",
  "Standing Unsupported",
  "Sitting Unsupported",
  "Standing to Sitting",
  "Transfers",
  "Standing with Eyes Closed",
  "Standing with Feet Together",
  "Reaching Forward",
  "Picking Up Object",
  "Turning to Look Behind",
  "Turning 360 Degrees",
  "Placing Alternate Foot",
  "Standing with One Foot Ahead",
  "Standing on One Leg",
];
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
class Denied extends Error {
  constructor(
    public status = 403,
    message = "Access denied.",
  ) {
    super(message);
  }
}
function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw new Denied();
}
function audit(
  db: Firestore,
  tx: Transaction,
  actor: Identity,
  clinicId: string,
  action: string,
  targetUid: string,
  details = "",
) {
  tx.create(db.collection("auditLogs").doc(), {
    actorUid: actor.uid,
    actorEmail: actor.email || "",
    clinicId,
    action,
    targetUid,
    details,
    createdAt: new Date().toISOString(),
  });
}
async function staff(
  db: Firestore,
  tx: Transaction,
  actor: Identity,
  admin = false,
) {
  const data = (
    await tx.get(db.collection("clinicUsers").doc(actor.uid))
  ).data();
  requireAccess(
    data &&
      data.uid === actor.uid &&
      data.status === "active" &&
      clinic.safeParse(actor.clinicId).success &&
      data.clinicId === actor.clinicId &&
      data.role === actor.role &&
      (data.accessVersion ?? "") === (actor.accessVersion ?? "") &&
      (actor.role === "admin" || (!admin && actor.role === "therapist")),
  );
  return data.clinicId as string;
}
function owns(
  data: DocumentData | undefined,
  actor: Identity,
  clinicId: string,
): asserts data is DocumentData {
  requireAccess(
    data &&
      data.clinicId === clinicId &&
      (actor.role === "admin" || data.therapistUid === actor.uid),
  );
}

// Stage privilege changes as inaccessible until Auth and the membership agree.
// A failed Auth operation leaves a recoverable, denied profile, never old access.
async function changeMember(
  { db, auth }: Backend,
  actor: Identity,
  uid: string,
  change: { role: string } | { banned: boolean },
) {
  requireAccess(actor.uid !== uid && actor.role === "admin");
  const ref = db.collection("clinicUsers").doc(uid);
  const version = randomUUID();
  const plan = await db.runTransaction(async (tx) => {
    const clinicId = await staff(db, tx, actor, true);
    const p = (await tx.get(ref)).data();
    requireAccess(
      p &&
        p.uid === uid &&
        p.clinicId === clinicId &&
        (["active", "banned"].includes(p.status) ||
          ("role" in change && p.status === "requested")),
    );
    const target = await auth.getUser(uid);
    const old = target.customClaims || {};
    requireAccess(
      (!old.clinicId ||
        old.clinicId === "pending" ||
        old.clinicId === clinicId) &&
        (p.status !== "requested" ||
          (!old.role && target.emailVerified && target.email === p.email)),
    );
    const nextRole = role.parse("role" in change ? change.role : p.role);
    const disabled = "banned" in change ? change.banned : target.disabled;
    const claims: Record<string, unknown> = {
      ...old,
      clinicId,
      role: nextRole,
      accessVersion: version,
    };
    if (nextRole !== "patient" || !p.patientRecordId) {
      delete claims["patientId"];
      delete claims["patientRecordId"];
    }
    tx.update(ref, { status: "changing", accessVersion: version });
    audit(db, tx, actor, clinicId, "ACCESS_CHANGE_STARTED", uid);
    return { clinicId, nextRole, disabled, claims, profile: p };
  });
  await auth.setCustomUserClaims(uid, plan.claims);
  if ("banned" in change)
    await auth.updateUser(uid, { disabled: plan.disabled });
  await auth.revokeRefreshTokens(uid);
  const status = plan.disabled ? "banned" : "active";
  await db.runTransaction(async (tx) => {
    requireAccess((await tx.get(ref)).get("accessVersion") === version);
    const profile: DocumentData = {
      ...plan.profile,
      role: plan.nextRole,
      status,
      accessVersion: version,
      updatedAt: new Date().toISOString(),
    };
    if (plan.nextRole !== "patient") {
      if (plan.profile.patientRecordId) {
        const ref = db
          .collection("patientBindings")
          .doc(plan.profile.patientRecordId);
        if ((await tx.get(ref)).data()?.uid === uid) tx.delete(ref);
      }
      delete profile["patientId"];
      delete profile["patientRecordId"];
    }
    tx.set(ref, profile);
    audit(
      db,
      tx,
      actor,
      plan.clinicId,
      "role" in change
        ? "ROLE_CHANGED"
        : plan.disabled
          ? "USER_BANNED"
          : "USER_UNBANNED",
      uid,
      plan.nextRole,
    );
  });
  return {
    ok: true,
    uid,
    role: plan.nextRole,
    clinicId: plan.clinicId,
    status,
  };
}

async function link({ db, auth }: Backend, actor: Identity, body: unknown) {
  const input = z
    .strictObject({ patientId, code: z.string().regex(/^[a-f0-9]{32}$/i) })
    .parse(body);
  const invite = db
    .collection("patientInvites")
    .doc(hash(input.code.toLowerCase()));
  const profile = db.collection("clinicUsers").doc(actor.uid);
  const account = await auth.getUser(actor.uid);
  const old = account.customClaims ?? {};
  requireAccess(
    (!old.role || old.role === "patient") &&
      account.emailVerified &&
      account.email === actor.email,
  );
  const result = await db.runTransaction(async (tx) => {
    const ticket = (await tx.get(invite)).data();
    const member = (await tx.get(profile)).data();
    requireAccess(
      ticket &&
        ticket.expiresAt.toMillis() > Date.now() &&
        ticket.patientId === input.patientId &&
        ticket.emailHash === hash(actor.email!.trim().toLowerCase()) &&
        clinic.safeParse(ticket.clinicId).success,
    );
    const recordId = id.parse(ticket.recordId);
    const binding = db.collection("patientBindings").doc(recordId);
    const lock = db.collection("patientInviteKeys").doc(recordId);
    const record = (
      await tx.get(db.collection("patients").doc(recordId))
    ).data();
    const issuer = (
      await tx.get(db.collection("clinicUsers").doc(ticket.actorUid))
    ).data();
    requireAccess(
      record &&
        record.clinicId === ticket.clinicId &&
        record.patientId === input.patientId &&
        issuer &&
        issuer.uid === ticket.actorUid &&
        (issuer.accessVersion ?? "") === ticket.issuerVersion &&
        issuer.clinicId === ticket.clinicId &&
        issuer.status === "active" &&
        (issuer.role === "admin" ||
          (issuer.role === "therapist" &&
            record.therapistUid === issuer.uid)) &&
        (await tx.get(lock)).get("key") === invite.id &&
        !(await tx.get(binding)).exists,
    );
    requireAccess(
      (!member ||
        (member.role === "patient" &&
          ["active", "requested"].includes(member.status) &&
          !member.patientRecordId &&
          ["pending", ticket.clinicId].includes(member.clinicId))) &&
        (!old.clinicId ||
          old.clinicId === "pending" ||
          old.clinicId === ticket.clinicId) &&
        !old.patientRecordId,
    );
    const claims = {
      role: "patient",
      clinicId: ticket.clinicId,
      patientId: input.patientId,
      patientRecordId: recordId,
      accessVersion: randomUUID(),
    };
    tx.create(binding, { uid: actor.uid, clinicId: ticket.clinicId });
    tx.delete(invite);
    tx.delete(lock);
    tx.set(profile, {
      uid: actor.uid,
      email: account.email!,
      displayName: account.displayName || "",
      ...claims,
      status: "linking",
      updatedAt: new Date().toISOString(),
    });
    audit(db, tx, actor, ticket.clinicId, "PATIENT_LINK_STARTED", actor.uid);
    return claims;
  });
  await auth.setCustomUserClaims(actor.uid, { ...old, ...result });
  await db.runTransaction(async (tx) => {
    const member = (await tx.get(profile)).data();
    requireAccess(
      member?.status === "linking" &&
        member.accessVersion === result.accessVersion,
    );
    tx.update(profile, { status: "active" });
    audit(db, tx, actor, result.clinicId, "PATIENT_ID_LINKED", actor.uid);
  });
  return {
    ok: true,
    role: "patient",
    clinicId: result.clinicId,
    patientId: result.patientId,
  };
}

export function createClinicalRouter(
  getBackend: () => Backend = services,
): IRouter {
  const router = Router();
  function post(
    path: string,
    handle: (b: Backend, a: Identity, r: Request) => Promise<unknown>,
  ) {
    router.post(path, async (req, res) => {
      try {
        const token = /^Bearer ([^\s]+)$/.exec(
          req.headers.authorization || "",
        )?.[1];
        if (!token) throw new Denied(401, "Sign in again.");
        const b = getBackend();
        const a = await b.auth.verifyIdToken(token, true).catch(() => {
          throw new Denied(401, "Sign in again.");
        });
        requireAccess(
          a.email_verified && a.email && id.safeParse(a.uid).success,
        );
        res.json(await handle(b, a, req));
      } catch (e) {
        if (e instanceof Denied)
          res.status(e.status).json({ error: e.message });
        else if (e instanceof z.ZodError)
          res
            .status(400)
            .json({ error: "Invalid request. Check the submitted fields." });
        else
          res
            .status(503)
            .json({
              error:
                "Unable to complete the request. Check account status before retrying.",
            });
      }
    });
  }
  // Use only server-confirmed addresses. Pending invitations remain bound
  // to the address reviewed at request time, even after an Auth change.
  post("/admin/directory-emails", async ({ db, auth }, actor, req) => {
    const { uids } = z.strictObject({ uids: z.array(id).min(1).max(100) }).parse(req.body);
    return db.runTransaction(async (tx) => {
      const clinicId = await staff(db, tx, actor, true);
      const refs = [...new Set(uids)].map(uid => db.collection("clinicUsers").doc(uid));
      const profiles = await tx.getAll(...refs);
      for (const doc of profiles) {
        requireAccess(doc.get("uid") === doc.id && doc.get("clinicId") === clinicId);
      }
      const { users } = await auth.getUsers(refs.map(({ id: uid }) => ({ uid })));
      const accounts = new Map(users.map(user => [user.uid, user]));
      const emails: Array<{ uid: string; email: string }> = [];
      for (const doc of profiles) {
        const user = accounts.get(doc.id);
        const claims = user?.customClaims;
        if (!user?.emailVerified || !user.email ||
            !["active", "banned"].includes(doc.get("status")) ||
            claims?.clinicId !== clinicId || claims.role !== doc.get("role") ||
            (claims.accessVersion ?? "") !== (doc.get("accessVersion") ?? "")) continue;
        emails.push({ uid: doc.id, email: user.email });
        if (doc.get("email") !== user.email) {
          tx.update(doc.ref, { email: user.email, updatedAt: new Date().toISOString() });
          audit(db, tx, actor, clinicId, "DIRECTORY_EMAIL_UPDATED", doc.id);
        }
      }
      return { emails };
    });
  });
  post("/admin/users/:uid/role", (b, a, r) =>
    changeMember(
      b,
      a,
      id.parse(r.params.uid),
      z.strictObject({ role }).parse(r.body),
    ),
  );
  post("/admin/users/:uid/ban", (b, a, r) =>
    changeMember(
      b,
      a,
      id.parse(r.params.uid),
      z.strictObject({ banned: z.boolean() }).parse(r.body),
    ),
  );
  post("/clinic/request", async ({ db, auth }, a, r) => {
    const { clinicId } = z.strictObject({ clinicId: clinic }).parse(r.body);
    const user = await auth.getUser(a.uid);
    requireAccess(
      !user.customClaims?.role &&
        !user.customClaims?.clinicId &&
        user.emailVerified &&
        user.email === a.email,
    );
    return db.runTransaction(async (tx) => {
      const ref = db.collection("clinicUsers").doc(a.uid);
      const current = (await tx.get(ref)).data();
      requireAccess(
        !current ||
          (current.clinicId === "pending" &&
            current.role === "patient" &&
            current.status === "active") ||
          current.status === "requested",
      );
      tx.set(ref, {
        uid: a.uid,
        displayName: user.displayName || "",
        email: a.email,
        clinicId,
        status: "requested",
        role: "patient",
        updatedAt: new Date().toISOString(),
      });
      audit(db, tx, a, clinicId, "MEMBERSHIP_REQUESTED", a.uid);
      return { ok: true };
    });
  });
  post("/patient/invite", async ({ db }, a, r) => {
    const { recordId, email } = z
      .strictObject({ recordId: id, email: z.email().max(254) })
      .parse(r.body);
    const code = randomBytes(16).toString("hex");
    return db.runTransaction(async (tx) => {
      const clinicId = await staff(db, tx, a);
      const p = (await tx.get(db.collection("patients").doc(recordId))).data();
      owns(p, a, clinicId);
      requireAccess(
        !(await tx.get(db.collection("patientBindings").doc(recordId))).exists,
      );
      const key = hash(code);
      const lock = db.collection("patientInviteKeys").doc(recordId);
      const before = (await tx.get(lock)).data();
      if (before) tx.delete(db.collection("patientInvites").doc(before.key));
      tx.set(lock, { key });
      tx.create(db.collection("patientInvites").doc(key), {
        actorUid: a.uid,
        issuerVersion: a.accessVersion ?? "",
        emailHash: hash(email.toLowerCase()),
        clinicId,
        recordId,
        patientId: p.patientId,
        expiresAt: Timestamp.fromMillis(Date.now() + 15 * 60 * 1000),
      });
      audit(db, tx, a, clinicId, "INVITE_ISSUED", recordId);
      return { code };
    });
  });
  post("/patient/link", (b, a, r) => link(b, a, r.body));
  post("/patients/save", async ({ db }, a, r) => {
    const { recordId, ...input } = patient.parse(r.body);
    const patients = db.collection("patients");
    const ref = recordId ? patients.doc(recordId) : patients.doc();
    return db.runTransaction(async (tx) => {
      const clinicId = await staff(db, tx, a);
      const existing = (await tx.get(ref)).data();
      if (recordId) {
        owns(existing, a, clinicId);
        requireAccess(existing.patientId === input.patientId);
      } else {
        const key = db
          .collection("patientKeys")
          .doc(hash(JSON.stringify([clinicId, input.patientId])));
        if (
          (await tx.get(key)).exists ||
          !(
            await tx.get(
              patients
                .where("clinicId", "==", clinicId)
                .where("patientId", "==", input.patientId)
                .limit(1),
            )
          ).empty
        )
          throw new Denied(409, "Patient ID already exists in this clinic.");
        tx.create(key, { recordId: ref.id });
      }
      tx.set(
        ref,
        {
          ...input,
          clinicId,
          therapistUid: existing?.therapistUid ?? a.uid,
          createdAt: existing?.createdAt ?? new Date().toISOString(),
        },
        { merge: true },
      );
      audit(
        db,
        tx,
        a,
        clinicId,
        recordId ? "PATIENT_UPDATED" : "PATIENT_CREATED",
        ref.id,
      );
      return { id: ref.id };
    });
  });
  post("/assessments/save", async ({ db }, a, r) => {
    const { recordId, assessmentId, taskScores } = assessment.parse(r.body);
    const records = db.collection("assessments");
    const ref = assessmentId ? records.doc(assessmentId) : records.doc();
    return db.runTransaction(async (tx) => {
      const clinicId = await staff(db, tx, a);
      const p = (await tx.get(db.collection("patients").doc(recordId))).data();
      owns(p, a, clinicId);
      if (assessmentId) {
        const existing = (await tx.get(ref)).data();
        owns(existing, a, clinicId);
        requireAccess(
          existing.patientRecordId === recordId &&
            existing.therapistUid === p.therapistUid &&
            existing.status === "in-progress",
        );
        if (
          !Array.isArray(existing.taskScores) ||
          !existing.taskScores.every((old) =>
            taskScores.some((t) => t.taskNumber === old.taskNumber),
          )
        )
          throw new Denied(409, "Refresh this visit before saving.");
      }
      const scores = taskScores.map((t) => ({
        ...t,
        taskTitle: titles[t.taskNumber - 1],
      }));
      const totalScore = scores.reduce((sum, t) => sum + t.score, 0);
      const complete = scores.length === 14;
      tx.set(ref, {
        patientRecordId: recordId,
        patientId: p.patientId,
        patientName: p.name,
        therapistUid: p.therapistUid,
        therapistName: p.therapistName,
        clinicId,
        assessmentDate: Timestamp.now(),
        taskScores: scores,
        totalScore,
        completedCount: scores.length,
        status: complete ? "complete" : "in-progress",
        fallRiskLevel: !complete
          ? "In progress"
          : totalScore < 21
            ? "High fall risk"
            : totalScore <= 40
              ? "Medium fall risk"
              : "Low fall risk",
        strengths: scores.filter((t) => t.score >= 3).map((t) => t.taskTitle),
        areasOfDifficulty: scores
          .filter((t) => t.score < 3)
          .map((t) => t.taskTitle),
      });
      audit(
        db,
        tx,
        a,
        clinicId,
        complete ? "ASSESSMENT_RECORDED" : "ASSESSMENT_SAVED",
        ref.id,
      );
      return { id: ref.id, totalScore };
    });
  });
  return router;
}
export default createClinicalRouter();
