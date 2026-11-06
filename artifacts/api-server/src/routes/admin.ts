import fs from "node:fs";
import crypto from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";

const router: IRouter = Router();

const VALID_ROLES = new Set(["admin", "therapist", "patient"]);

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface VerifiedAdmin {
  uid: string;
  email: string;
  clinicId: string;
}

function getServiceAccount(): ServiceAccount {
  const inlineJson = process.env["FIREBASE_SERVICE_ACCOUNT_JSON"];
  if (inlineJson) {
    return JSON.parse(inlineJson) as ServiceAccount;
  }
  const saPath = process.env["FIREBASE_SERVICE_ACCOUNT_PATH"];
  if (!saPath || !fs.existsSync(saPath)) {
    throw new Error(
      "Set FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_SERVICE_ACCOUNT_JSON before starting api-server.",
    );
  }
  return JSON.parse(fs.readFileSync(saPath, "utf8")) as ServiceAccount;
}

async function getAdminToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (v: string) => Buffer.from(v).toString("base64url");
  const unsigned = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
      scope:
        "https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/firebase https://www.googleapis.com/auth/identitytoolkit",
    }),
  )}`;
  const sig = crypto
    .createSign("RSA-SHA256")
    .update(unsigned)
    .sign(sa.private_key, "base64url");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${sig}`,
    }),
  });
  const data = (await res.json()) as { access_token?: string };
  if (!res.ok || !data.access_token) {
    throw new Error("Failed to acquire Firebase Admin OAuth token");
  }
  return data.access_token;
}

async function verifyAdminCaller(
  req: Request,
): Promise<{ sa: ServiceAccount; adminToken: string; caller: VerifiedAdmin }> {
  const authHeader = req.headers.authorization || "";
  const idToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";
  if (!idToken) {
    throw Object.assign(new Error("Missing Bearer ID token"), { status: 401 });
  }

  const sa = getServiceAccount();
  const adminToken = await getAdminToken(sa);

  const lookupRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:lookup`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ idToken }),
    },
  );
  const lookupData = (await lookupRes.json()) as {
    users?: Array<{
      localId: string;
      email?: string;
      emailVerified?: boolean;
      disabled?: boolean;
      customAttributes?: string;
    }>;
  };
  const user = lookupData.users?.[0];
  if (!lookupRes.ok || !user) {
    throw Object.assign(new Error("Invalid or expired Firebase ID token"), {
      status: 401,
    });
  }
  if (user.disabled) {
    throw Object.assign(new Error("Account is suspended"), { status: 403 });
  }
  if (!user.emailVerified) {
    throw Object.assign(new Error("Email verification required"), {
      status: 403,
    });
  }

  let claims: { role?: string; clinicId?: string } = {};
  try {
    claims = user.customAttributes
      ? (JSON.parse(user.customAttributes) as {
          role?: string;
          clinicId?: string;
        })
      : {};
  } catch {
    claims = {};
  }

  if (claims.role !== "admin" || !claims.clinicId) {
    throw Object.assign(new Error("Admin role and clinicId required"), {
      status: 403,
    });
  }

  return {
    sa,
    adminToken,
    caller: {
      uid: user.localId,
      email: user.email || "",
      clinicId: claims.clinicId,
    },
  };
}

async function writeAuditLog(
  sa: ServiceAccount,
  adminToken: string,
  entry: {
    action: string;
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    targetEmail: string;
    clinicId: string;
    details: string;
  },
) {
  await fetch(
    `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/auditLogs`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          action: { stringValue: entry.action },
          actorUid: { stringValue: entry.actorUid },
          actorEmail: { stringValue: entry.actorEmail },
          targetUid: { stringValue: entry.targetUid },
          targetEmail: { stringValue: entry.targetEmail },
          clinicId: { stringValue: entry.clinicId },
          details: { stringValue: entry.details },
          createdAt: { stringValue: new Date().toISOString() },
        },
      }),
    },
  );
}

router.post("/admin/users/:uid/role", async (req: Request, res: Response) => {
  try {
    const { sa, adminToken, caller } = await verifyAdminCaller(req);
    const targetUid = String(req.params["uid"] || "").trim();
    const nextRole = String(req.body?.role || "").trim();
    if (!targetUid || !VALID_ROLES.has(nextRole)) {
      res.status(400).json({ error: "Valid target uid and role required." });
      return;
    }

    const targetRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:lookup`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ localId: [targetUid] }),
      },
    );
    const targetData = (await targetRes.json()) as {
      users?: Array<{
        localId: string;
        email?: string;
        displayName?: string;
        disabled?: boolean;
        customAttributes?: string;
      }>;
    };
    const target = targetData.users?.[0];
    if (!target) {
      res.status(404).json({ error: "Target user not found." });
      return;
    }

    let targetClaims: { role?: string; clinicId?: string } = {};
    try {
      targetClaims = target.customAttributes
        ? (JSON.parse(target.customAttributes) as {
            role?: string;
            clinicId?: string;
          })
        : {};
    } catch {
      targetClaims = {};
    }

    if (
      targetClaims.clinicId &&
      targetClaims.clinicId !== "pending" &&
      targetClaims.clinicId !== caller.clinicId
    ) {
      res
        .status(403)
        .json({ error: "Cannot modify a user from another clinic." });
      return;
    }

    if (targetUid === caller.uid && nextRole !== "admin") {
      res
        .status(400)
        .json({ error: "Admins cannot demote themselves from the dashboard." });
      return;
    }

    const claims = { role: nextRole, clinicId: caller.clinicId };
    const updRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          localId: targetUid,
          customAttributes: JSON.stringify(claims),
        }),
      },
    );
    if (!updRes.ok) {
      res.status(502).json({ error: "Failed to update Firebase Auth claims." });
      return;
    }

    await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/clinicUsers/${targetUid}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fields: {
            uid: { stringValue: targetUid },
            email: { stringValue: target.email || "" },
            displayName: { stringValue: target.displayName || "" },
            role: { stringValue: nextRole },
            status: { stringValue: target.disabled ? "banned" : "active" },
            clinicId: { stringValue: caller.clinicId },
            updatedAt: { stringValue: new Date().toISOString() },
          },
        }),
      },
    );

    await writeAuditLog(sa, adminToken, {
      action: "ROLE_CHANGED",
      actorUid: caller.uid,
      actorEmail: caller.email,
      targetUid,
      targetEmail: target.email || "",
      clinicId: caller.clinicId,
      details: `Changed role to ${nextRole} (${caller.clinicId})`,
    });

    res.json({ ok: true, uid: targetUid, role: nextRole, clinicId: caller.clinicId });
  } catch (err) {
    const status =
      typeof err === "object" && err && "status" in err
        ? Number((err as { status: number }).status)
        : 500;
    const message =
      err instanceof Error ? err.message : "Failed to update user role.";
    res.status(status).json({ error: message });
  }
});

router.post("/admin/users/:uid/ban", async (req: Request, res: Response) => {
  try {
    const { sa, adminToken, caller } = await verifyAdminCaller(req);
    const targetUid = String(req.params["uid"] || "").trim();
    const banned = Boolean(req.body?.banned);
    if (!targetUid) {
      res.status(400).json({ error: "Target uid required." });
      return;
    }
    if (targetUid === caller.uid) {
      res.status(400).json({ error: "Admins cannot ban their own account." });
      return;
    }

    const targetRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:lookup`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ localId: [targetUid] }),
      },
    );
    const targetData = (await targetRes.json()) as {
      users?: Array<{
        localId: string;
        email?: string;
        displayName?: string;
        customAttributes?: string;
      }>;
    };
    const target = targetData.users?.[0];
    if (!target) {
      res.status(404).json({ error: "Target user not found." });
      return;
    }

    let targetClaims: { role?: string; clinicId?: string } = {};
    try {
      targetClaims = target.customAttributes
        ? (JSON.parse(target.customAttributes) as {
            role?: string;
            clinicId?: string;
          })
        : {};
    } catch {
      targetClaims = {};
    }

    if (
      targetClaims.clinicId &&
      targetClaims.clinicId !== "pending" &&
      targetClaims.clinicId !== caller.clinicId
    ) {
      res
        .status(403)
        .json({ error: "Cannot ban/unban a user from another clinic." });
      return;
    }

    const updRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          localId: targetUid,
          disableUser: banned,
        }),
      },
    );
    if (!updRes.ok) {
      res.status(502).json({ error: "Failed to update Firebase Auth status." });
      return;
    }

    const nextStatus = banned ? "banned" : "active";
    await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/clinicUsers/${targetUid}?updateMask.fieldPaths=status&updateMask.fieldPaths=updatedAt`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fields: {
            status: { stringValue: nextStatus },
            updatedAt: { stringValue: new Date().toISOString() },
          },
        }),
      },
    );

    await writeAuditLog(sa, adminToken, {
      action: banned ? "USER_BANNED" : "USER_UNBANNED",
      actorUid: caller.uid,
      actorEmail: caller.email,
      targetUid,
      targetEmail: target.email || "",
      clinicId: caller.clinicId,
      details: banned ? "Account suspended by admin" : "Account restored by admin",
    });

    res.json({ ok: true, uid: targetUid, status: nextStatus });
  } catch (err) {
    const status =
      typeof err === "object" && err && "status" in err
        ? Number((err as { status: number }).status)
        : 500;
    const message =
      err instanceof Error ? err.message : "Failed to update user status.";
    res.status(status).json({ error: message });
  }
});

router.post("/patient/link", async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (!idToken) {
      res.status(401).json({ error: "Missing Bearer ID token" });
      return;
    }

    const patientId = String(req.body?.patientId || "").trim();
    if (!/^[A-Za-z0-9_-]{2,32}$/.test(patientId)) {
      res.status(400).json({
        error: "Enter a valid Patient ID (2-32 letters, numbers, - or _).",
      });
      return;
    }

    const sa = getServiceAccount();
    const adminToken = await getAdminToken(sa);

    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:lookup`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ idToken }),
      },
    );
    const lookupData = (await lookupRes.json()) as {
      users?: Array<{
        localId: string;
        email?: string;
        displayName?: string;
        emailVerified?: boolean;
        disabled?: boolean;
        customAttributes?: string;
      }>;
    };
    const caller = lookupData.users?.[0];
    if (!lookupRes.ok || !caller) {
      res.status(401).json({ error: "Invalid or expired Firebase ID token" });
      return;
    }
    if (caller.disabled) {
      res.status(403).json({ error: "Account is suspended" });
      return;
    }
    if (!caller.emailVerified) {
      res.status(403).json({ error: "Email verification required" });
      return;
    }

    let existingClaims: { role?: string; clinicId?: string } = {};
    try {
      existingClaims = caller.customAttributes
        ? (JSON.parse(caller.customAttributes) as {
            role?: string;
            clinicId?: string;
          })
        : {};
    } catch {
      existingClaims = {};
    }

    if (existingClaims.role === "admin" || existingClaims.role === "therapist") {
      res.status(403).json({
        error: "Staff accounts cannot link a personal Patient ID.",
      });
      return;
    }

    const queryRes = await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents:runQuery`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: "patients" }],
            where: {
              fieldFilter: {
                field: { fieldPath: "patientId" },
                op: "EQUAL",
                value: { stringValue: patientId },
              },
            },
            limit: 1,
          },
        }),
      },
    );
    const rows = (await queryRes.json()) as Array<{
      document?: {
        fields?: {
          clinicId?: { stringValue?: string };
          name?: { stringValue?: string };
        };
      };
    }>;
    const matchedDoc = rows.find((r) => r.document)?.document;
    if (!matchedDoc) {
      res.status(404).json({
        error:
          "Patient ID not found. Please check the ID provided by your therapist.",
      });
      return;
    }

    const clinicId =
      matchedDoc.fields?.clinicId?.stringValue?.trim() || "clinic-main";
    const claims = { role: "patient", clinicId, patientId };

    const updRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          localId: caller.localId,
          customAttributes: JSON.stringify(claims),
        }),
      },
    );
    if (!updRes.ok) {
      res.status(502).json({ error: "Failed to bind Patient ID to session." });
      return;
    }

    await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/clinicUsers/${caller.localId}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fields: {
            uid: { stringValue: caller.localId },
            email: { stringValue: caller.email || "" },
            displayName: { stringValue: caller.displayName || "" },
            role: { stringValue: "patient" },
            status: { stringValue: "active" },
            clinicId: { stringValue: clinicId },
            patientId: { stringValue: patientId },
            updatedAt: { stringValue: new Date().toISOString() },
          },
        }),
      },
    );

    await writeAuditLog(sa, adminToken, {
      action: "PATIENT_ID_LINKED",
      actorUid: caller.localId,
      actorEmail: caller.email || "",
      targetUid: caller.localId,
      targetEmail: caller.email || "",
      clinicId,
      details: `Verified and linked Patient ID ${patientId}`,
    });

    res.json({ ok: true, role: "patient", clinicId, patientId });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to verify Patient ID.";
    res.status(500).json({ error: message });
  }
});

export default router;
