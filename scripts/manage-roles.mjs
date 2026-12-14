import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const VALID_ROLES = new Set(['admin', 'therapist', 'patient']);

function loadServiceAccount() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  }
  const saPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  if (!saPath || !fs.existsSync(saPath)) {
    throw new Error('Set FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_SERVICE_ACCOUNT_JSON.');
  }
  return JSON.parse(fs.readFileSync(saPath, 'utf8'));
}

async function getAdminToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (v) => Buffer.from(v).toString('base64url');
  const unsigned = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
      scope: 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/firebase https://www.googleapis.com/auth/identitytoolkit',
    })
  )}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${sig}`,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`OAuth failed: ${JSON.stringify(data)}`);
  return data.access_token;
}

async function lookupUser(sa, token, emailOrUid) {
  const body = emailOrUid.includes('@') ? { email: [emailOrUid] } : { localId: [emailOrUid] };
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:lookup`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  const user = data.users?.[0];
  if (!user) throw new Error(`User not found: ${emailOrUid}`);
  return user;
}

async function main() {
  const [cmd, arg1, arg2, arg3] = process.argv.slice(2);
  if (!cmd) {
    console.log('Usage:');
    console.log('  node scripts/manage-roles.mjs list-users');
    console.log('  node scripts/manage-roles.mjs set-role <email|uid> <admin|therapist|patient> <clinicId>');
    console.log('  node scripts/manage-roles.mjs verify-email <email|uid>');
    process.exit(1);
  }

  const sa = loadServiceAccount();
  const token = await getAdminToken(sa);

  if (cmd === 'list-users') {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnUserInfo: true, limit: 100 }),
    });
    const data = await res.json();
    const users = (data.userInfo || []).map((u) => {
      let claims = {};
      try { claims = u.customAttributes ? JSON.parse(u.customAttributes) : {}; } catch {}
      return { uid: u.localId, email: u.email, emailVerified: !!u.emailVerified, role: claims.role || '(default:patient)', clinicId: claims.clinicId || null };
    });
    console.table(users);
    return;
  }

  if (cmd === 'set-role') {
    if (!arg1 || !VALID_ROLES.has(arg2) || !arg3) {
      throw new Error('Usage: set-role <email|uid> <admin|therapist|patient> <clinicId>');
    }
    const user = await lookupUser(sa, token, arg1);
    const claims = { role: arg2, clinicId: arg3 };
    const updRes = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:update`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ localId: user.localId, customAttributes: JSON.stringify(claims) }),
    });
    if (!updRes.ok) throw new Error(`Failed to set claims: ${await updRes.text()}`);

    const fsRes = await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/clinicUsers/${user.localId}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            uid: { stringValue: user.localId },
            email: { stringValue: user.email || '' },
            displayName: { stringValue: user.displayName || '' },
            role: { stringValue: arg2 },
            clinicId: { stringValue: arg3 },
            updatedAt: { stringValue: new Date().toISOString() },
          },
        }),
      }
    );
    if (!fsRes.ok) throw new Error(`Failed to sync clinicUsers doc: ${await fsRes.text()}`);
    console.log(`Assigned role="${arg2}", clinicId="${arg3}" to ${user.email} (${user.localId})`);
    return;
  }

  if (cmd === 'verify-email') {
    if (!arg1) throw new Error('Usage: verify-email <email|uid>');
    const user = await lookupUser(sa, token, arg1);
    const updRes = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:update`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ localId: user.localId, emailVerified: true }),
    });
    if (!updRes.ok) throw new Error(`Failed to verify email: ${await updRes.text()}`);
    console.log(`Marked emailVerified=true for ${user.email} (${user.localId})`);
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
