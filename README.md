<div align="center">

# 🩺 AI Balance Assist

### AI-assisted Berg Balance Scale assessment & rehabilitation monitoring

A cross-platform clinical research prototype combining on-device pose estimation, clinician-reviewed movement analysis, patient progress tracking, and PDF reporting.

[![Expo](https://img.shields.io/badge/Expo-SDK%2058-000020?style=for-the-badge&logo=expo&logoColor=white)](https://expo.dev/)
[![React Native](https://img.shields.io/badge/React%20Native-0.88-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://reactnative.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5%2F6-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![TensorFlow.js](https://img.shields.io/badge/TensorFlow.js-MoveNet-FF6F00?style=for-the-badge&logo=tensorflow&logoColor=white)](https://www.tensorflow.org/js)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%26%20Firestore-FFCA28?style=for-the-badge&logo=firebase&logoColor=black)](https://firebase.google.com/)
[![Express](https://img.shields.io/badge/Express-5-242424?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![pnpm](https://img.shields.io/badge/pnpm-Workspace-F69220?style=for-the-badge&logo=pnpm&logoColor=white)](https://pnpm.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E?style=for-the-badge)](./LICENSE)

[Overview](#-overview) · [Features](#-features) · [Screenshots](#-screenshots) · [Architecture](#-architecture) · [Installation](#-installation) · [Security](#-authentication--authorization) · [Verification](#-verification) · [Deployment](#-deployment)

</div>

---

## 🎯 Overview

**AI Balance Assist** is a mobile and web application designed to support physiotherapists conducting the 14-task Berg Balance Scale (BBS) assessment, including stroke rehabilitation workflows. It combines camera-based movement analysis with clinician observations, task-by-task scoring, and longitudinal patient records.

The application uses **MoveNet SinglePose Lightning** to estimate 17 body landmarks where an inference backend is available, derives 2D movement indicators, and suggests a task score for clinician review. Confirmed task scores contribute to a total of **0–56**.

> **Clinical scope:** This is a research and assessment-support prototype, not a clinically validated diagnostic device. Movement indicators are 2D estimates, not direct measurements of biomechanics or force. Clinicians must review and confirm scores; failed inference provides no landmarks or score. Manual scoring remains available. Use synthetic patient data until security, privacy, and clinical validation are complete.

## ✨ Features

| Area | Capabilities |
| --- | --- |
| 🧠 AI movement analysis | TensorFlow.js MoveNet, skeleton overlay, confidence indicators, frame-based motion analysis |
| 📸 Capture workflows | Live camera capture, saved frames, video recording and representative-frame extraction |
| 📋 BBS assessment | 14 tasks, four scoring profiles, clinician observations, score review and confirmation |
| 👥 Patient management | Registration, patient records, assessment history, resumable in-progress assessments |
| 📊 Progress tracking | Task completion, confirmed scores, longitudinal trends and assessment summaries |
| 📄 Reporting | HTML-based PDF generation, export and sharing |
| 🔐 Identity and roles | Firebase email/password authentication, email verification, custom claims, clinic roles and audit events |
| 🛠️ Administration | Staff management, role assignment, account ban/unban and audit-log views |
| 🌍 Accessibility | English/Urdu interface, light/dark/system themes, mobile and web layouts |

## 📸 Screenshots

### 🏠 Clinic dashboard and live capture

<div align="center">
  <img src="./docs/screenshots/01-home-dashboard.png" alt="Clinic dashboard" width="280" />
  <img src="./docs/screenshots/02-live-pose-capture.jpg" alt="Live camera pose capture" width="280" />
</div>

### 🧠 Movement analysis

<div align="center">
  <img src="./docs/screenshots/03-ai-analysis-sitting.png" alt="Sitting analysis" width="220" />
  <img src="./docs/screenshots/04-ai-analysis-rising.png" alt="Rising analysis" width="220" />
  <img src="./docs/screenshots/05-ai-analysis-standing.png" alt="Standing analysis" width="220" />
</div>

### 📊 Assessment summary

<div align="center">
  <img src="./docs/screenshots/06-assessment-summary.png" alt="Assessment progress" width="280" />
</div>

*Interface walkthrough. Publish only synthetic data or approved, de-identified screenshots.*

## 🏗️ Architecture

The Expo client captures movement, runs inference and generates reports. It reads permitted records directly from Firestore. Every clinical write goes through Express, which checks identity, validates the submitted fields and writes an audit event with the record.

```mermaid
flowchart TB
    U["Clinician / Clinic Admin / Patient"] --> APP["Expo Router · React Native · Web"]
    subgraph CLIENT["Client application"]
      APP --> CAM["Live camera / Video frames"]
      CAM --> POSE["TensorFlow.js · MoveNet"]
      POSE --> MET["Movement indicators and confidence"]
      MET --> REVIEW["Clinician scoring and confirmation"]
      PDF["PDF report generation"]
    end
    APP <-->|"Sign in / ID token"| AUTH["Firebase Authentication"]
    APP -->|"Scoped reads"| RULES["Firestore Security Rules"]
    REVIEW -->|"Confirmed tasks"| API
    RULES <--> DB[("Cloud Firestore")]
    APP -->|"Bearer ID token"| API["Express clinical API"]
    API --> VERIFY["Identity verification and role checks"]
    VERIFY -->|"Server-only service account"| ADMIN["Firebase Admin SDK"]
    ADMIN --> AUTH
    ADMIN --> DB
    APP -->|"Authorised records"| PDF
    PDF --> EXPORT["Local PDF / Share"]
```

### 📂 Data model

| Collection | Purpose |
| --- | --- |
| `patients` | Patient identity and clinical profile records |
| `assessments` | Patient-linked session, task results, confirmed scores and progress |
| `clinicUsers` | User profile, clinic membership, role and account status |
| `auditLogs` | Server-created clinical, membership and access events |
| `patientKeys` | Clinic-specific patient ID reservations |
| `patientInvites`, `patientInviteKeys` | Hashed codes, recipient email digest, expiration and current invitation per record |
| `patientBindings` | Exclusive link between a patient document and an account UID |

Captured image/video frames are processed in the client inference pipeline. Patient profiles and confirmed assessment data are persisted remotely in Firestore. PDF files can be generated and shared from the device.

## 🤖 AI Assessment Pipeline

```mermaid
flowchart LR
    A["Select BBS task"] --> B["Live capture or video"]
    B --> C["Preprocess frames"]
    C --> D{"Pose available?"}
    D -->|Yes| E["MoveNet keypoints"]
    D -->|No usable frames| F["Retry or score manually"]
    E --> G["Movement indicators"]
    F -->|Retry| B
    F -->|Manual| J
    G --> H["Task-specific heuristic"]
    H --> I["Clinician observations"]
    I --> J["Review / override / confirm"]
    J --> K["Save task score"]
    K --> L["Session total & report"]
```

### 📐 Task-specific scoring profiles

| Profile | BBS task numbers | Movement indicators used |
| --- | --- | --- |
| Static hold | 2, 3, 6, 7, 13, 14 | Trunk sway, lateral alignment, captured hold duration |
| Transitions | 1, 4, 5 | Shoulder displacement, posture and stability |
| Reach and bend | 8, 9 | Arm reach and lateral stability |
| Turning and stepping | 10, 11, 12 | Shoulder-width change, movement and stability |

The scoring engine combines pose-derived heuristics with clinician observations of support or assistance. Ankle/hip/shoulder alignment serves as a **proxy** for weight asymmetry rather than measuring weight distribution. Only detected frames enter movement analysis. Confidence is displayed for clinician review. Score-based guidance in reports is derived from confirmed scores. Each assessment task has a clinician-confirmed score from 0 to 4; the sum of all 14 produces the BBS total.

## 🔐 Authentication & Authorization

Verified Firebase identities carry role and clinic claims. The client reads server data with clinic and ownership filters. Firestore checks those claims against the current membership, status and access version. Direct client writes are denied. The API independently checks ID token revocation, membership and record ownership before writing with the Admin SDK.

| Role | Intended permissions |
| --- | --- |
| Admin | Clinic record access, staff administration, account status management and audit review |
| Therapist | Create and update assigned assessment and patient records; review AI suggestions and export reports |
| Patient | Read-only access to one linked patient document and its assessments |

### 🔗 Patient access

1. The patient signs up and verifies their email. The therapist checks their identity separately.
2. On the assessment overview, select **Invite patient to reports** and enter the verified email. Share the 32-character code privately. It expires after 15 minutes and a replacement invalidates the previous code.
3. The patient enters the exact patient ID and code. A transaction checks the verified recipient, issuing staff member, clinic and specific patient document. It consumes the invitation and reserves the binding. Once claims are synced, the client refreshes its token.
4. Each account can hold one link. Patient IDs are immutable and unique within a clinic for new records. In a different clinic, the same display ID confers no access.

### 🏥 Staff access

Verified users can select **Request clinic approval** using the clinic ID supplied by their administrator. Only that clinic can see the request. Verify staff identity independently before assigning a role. The administrator cannot change their own account. Role or status changes rotate the access version and revoke refresh tokens. Sign in again after approval. A profile in `changing` or `linking` denies access until the operation finishes.

Open **Clinic Staff & Audit** or select **Refresh directory** to reconcile addresses with Firebase Authentication. The API checks current clinic membership and verified email for active and banned accounts. It logs each correction without copying the new address into the audit details. Pending requests retain the address originally submitted. Submit a fresh request after changing that address.

### In-app notifications and learning

Use the home bell or **Settings → Notifications** to review up to 50 recent visits. Select an entry to read its report. The inbox updates while signed in. Staff can filter unfinished visits and completed reports separately. Patients see completed reports only. This feature does not send background push, email or SMS.

Staff can open **Learning & Guide** for four lessons with quizzes and a reference for all 14 tasks. Completing a quiz leaves assessment scores unchanged. Use the clinic’s approved protocol for clinical decisions.

Preferences, lesson completion and read markers are local to the account and clinic on this device. Markers include assessment document IDs, timestamps, completion counts and status. Use **Clear saved preferences** to reset them and the language setting. Signing out stops the listener and retains these preferences.

### 🛡️ Operational controls

- Set a minimum of 12 characters in [Firebase Password Policy](https://firebase.google.com/docs/auth/web/password-auth#recommended_set_a_password_policy) to back the new-password UI check. Existing passwords still work at sign-in. Firebase controls verification-link expiry.
- Set `CORS_ORIGINS` to comma-separated exact web origins without trailing slashes, including the same-origin web host. On Heroku, the default browser origins are https://ai-balance-fc2cc.web.app and https://ai-balance-fc2cc.firebaseapp.com. Other production environments default to denying browser origins. An explicit CORS_ORIGINS replaces the defaults. Native calls without Origin still need authentication.
- The API accepts JSON up to 192 KiB. Per process, it limits each IP to 180 requests/minute and 20/minute across linking, invitations, membership requests and administration. Configure trusted forwarding and shared rate limits at the ingress for proxies or multiple replicas.
- Keep service-account files outside the checkout. Use least privilege and restrict access to reports, logs and backups. Configure Firestore TTL on `patientInvites.expiresAt` for cleanup. The API checks expiry even before cleanup.
- Current clients must be online for protected reads and writes. Use synthetic accounts until you have reviewed device storage, PDF sharing, screenshots, credentials, retention and clinical suitability.

## 🔌 API Reference

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/healthz` | Service health check |
| POST | `/api/admin/directory-emails` | Reconcile verified addresses for a batch of 1–100 clinic member UIDs in `uids`. Requires an active clinic admin |
| POST | `/api/admin/users/:uid/role` | Assign a user role and clinic membership |
| POST | `/api/admin/users/:uid/ban` | Disable or re-enable an account |
| POST | `/api/clinic/request` | Request review in one clinic with `clinicId` |
| POST | `/api/patients/save` | Create or edit a patient. Supply `recordId` only for edits |
| POST | `/api/assessments/save` | Send `recordId`, optional `assessmentId` and unique task scores with notes. The server computes totals and locks completed visits |
| POST | `/api/patient/invite` | Issue a code for `recordId` and `email` |
| POST | `/api/patient/link` | Redeem `patientId` and `code` as the verified recipient |

Privileged routes accept a Firebase ID token in the `Authorization: Bearer <token>` header. The included OpenAPI scaffold currently describes the health endpoint; the complete POST schemas and handlers are in [admin.ts](./artifacts/api-server/src/routes/admin.ts).

## 🧰 Technology Stack

| Layer | Technologies |
| --- | --- |
| Application | Expo SDK 58, React Native 0.88, React 19, Expo Router, TypeScript |
| Computer vision | TensorFlow.js 4.22, MoveNet SinglePose Lightning, platform-specific inference backends |
| Capture & exports | Expo Camera, Image Manipulator, Video Thumbnails, Print, Sharing |
| Identity & storage | Firebase Authentication, Cloud Firestore, Custom Claims, Security Rules |
| Backend | Node.js, Express 5, Firebase Admin SDK, Zod, express-rate-limit, Pino |
| Workspace | pnpm, TypeScript, esbuild, Orval, Zod |
| UI prototyping | Separate React/Vite/Tailwind mockup sandbox |

The monorepo also includes a PostgreSQL/Drizzle scaffold and generated API client modules. Firestore is the primary data store for the clinical workflows.

## 📁 Project Structure

```text
berg-balance-ai/
├── artifacts/
│   ├── ai-balance-assist/
│   │   ├── app/                  # Expo Router screens and clinical workflows
│   │   ├── lib/
│   │   │   ├── firebase.ts        # Auth and Firestore configuration
│   │   │   └── pose-estimator.ts  # Pose inference and landmark processing
│   │   ├── .env.example          # Public Firebase client configuration
│   │   └── package.json
│   ├── api-server/
│   │   ├── src/routes/            # Clinical writes, administration, linking and health
│   │   └── test/                  # HTTP and Firestore emulator regression tests
│   └── mockup-sandbox/            # Independent UI prototype workspace
├── lib/
│   ├── api-spec/                  # OpenAPI definitions
│   ├── api-client-react/          # Generated React API client
│   ├── api-zod/                   # Generated schema definitions
│   └── db/                        # PostgreSQL/Drizzle scaffold
├── scripts/manage-roles.mjs       # Administrative role CLI
├── scripts/migrate-records.mjs    # Legacy visit migration, dry run by default
├── firebase.json                  # Firestore rules and emulator configuration
├── docs/screenshots/              # Interface walkthrough
├── handoff/                       # Device testing notes
├── firestore.rules                # Firestore access policy
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
└── LICENSE
```

## 🚀 Installation

### 📦 Prerequisites

- Node.js 24 LTS and pnpm 11.25 (tested)
- Java 21 and the Firebase CLI for emulator tests
- A Firebase project with Email/Password Authentication and Cloud Firestore
- For native testing, compatible Android/iOS development tools or a custom Expo development build

### 1. Clone and install

```bash
git clone https://github.com/umair-aziz025/berg-balance-ai.git
cd berg-balance-ai
pnpm install --frozen-lockfile
```

### 2. Configure Firebase

Create a Firebase project, register a web app, enable Email/Password Authentication and create Firestore. Review and publish [firestore.rules](./firestore.rules) in a dedicated development project.

```bash
cp artifacts/ai-balance-assist/.env.example artifacts/ai-balance-assist/.env.local
```

Fill in the client configuration using **Firebase Console → Project settings → Your apps**.

| Client variable | Purpose |
| --- | --- |
| `EXPO_PUBLIC_FIREBASE_API_KEY` | Firebase client API key |
| `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` | Authentication domain |
| `EXPO_PUBLIC_FIREBASE_PROJECT_ID` | Project identifier |
| `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET` | Storage bucket identifier |
| `EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | Messaging sender ID |
| `EXPO_PUBLIC_FIREBASE_APP_ID` | Firebase app ID |
| `EXPO_PUBLIC_ENABLE_ANALYTICS` | Optional web analytics, disabled unless explicitly set to `true` |
| `EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID` | Optional analytics measurement ID |
| `EXPO_PUBLIC_ADMIN_API_URL` | Clinical API origin. The ai-balance-fc2cc project defaults to https://berge-balance-9372f8136a07.herokuapp.com. Set an explicit override for local API testing or a different host. Use HTTPS in release builds |

Variables prefixed with `EXPO_PUBLIC_` are public client configuration, not secret storage. Never put service-account keys in these variables.

### 3. Start the backend

From the repository root, supply a Firebase service-account credential stored outside the repository:

```bash
export FIREBASE_SERVICE_ACCOUNT_PATH="/absolute/path/to/service-account.json"
export PORT=4000
export CORS_ORIGINS="http://localhost:8081"

pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/api-server run start
```

The backend also supports `FIREBASE_SERVICE_ACCOUNT_JSON` as a server-only environment variable. Use one credential mechanism. On Windows PowerShell, set environment variables with `$env:VARIABLE_NAME = "value"`.

### 4. Start the application

In another terminal:

```bash
cd artifacts/ai-balance-assist
pnpm exec expo start -c --port 8081
```

- **Web:** Press `w` in Expo or run `pnpm exec expo start --web --port 8081`.
- **Mobile:** Use a compatible development build. Native inference dependencies may require a custom build rather than Expo Go.
- **Physical devices:** Set `EXPO_PUBLIC_ADMIN_API_URL` to the development machine's reachable LAN address or a deployed HTTPS API URL. A phone's localhost is not the development computer.

#### Android APK with Expo cloud

The app is linked to [@umair6172/berge-balance-ai-assesment](https://expo.dev/accounts/umair6172/projects/berge-balance-ai-assesment). In Expo project settings under GitHub, save `artifacts/ai-balance-assist` as the base directory. Keep the six Firebase client settings from the app's `.env.example` and `EXPO_PUBLIC_ADMIN_API_URL` in the Expo preview environment. The measurement ID is optional. Never put Firebase Admin credentials in the mobile project.

For the first Android build, use Node 24 and pnpm 11.25.0. Start in a clean checkout at the repository root.

```bash
pnpm install --frozen-lockfile
cd artifacts/ai-balance-assist
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
```

Sign in with access to the linked project. Let Expo generate a keystore on first use if there is no existing signing key for `com.umair6172.aibalanceassist`. Reuse that key for updates. Open the completed build link on Android to install the APK. Test with synthetic data before using real records.

After the first successful build, choose **Build from GitHub** in Expo, branch `main`, platform Android and profile `preview`. The `production` profile creates an Android App Bundle for Google Play. Increment `android.versionCode` in `app.json` before each new store release.

### 5. Provision the first administrator

Create and verify a development account in Firebase. From the repository root, with the server credential configured:

```bash
node scripts/manage-roles.mjs set-role admin@example.com admin clinic-main
```

Replace the example email and clinic identifier with your own values. Sign out and back in to refresh custom claims. No default administrator password is included.

## 🔄 Upgrading existing installations

Back up Firestore and Auth. Rehearse in a separate project. Plan a maintenance window and stop writes from older clients. **Old clients write directly to Firestore and cannot save under the new rules.**

1. Run `node scripts/migrate-records.mjs` with server credentials. The dry run counts visits matching one patient by clinic, therapist and original ID. Check flagged records privately. Resolve missing, duplicate or inconsistent identifiers against the original source. The script reads entire collections and is intended for small research datasets.
2. After review, use `node scripts/migrate-records.mjs --apply YOUR_PROJECT_ID` to add missing `patientRecordId` fields to unambiguous visits. Run the dry run again. Ambiguous cases are skipped. Legacy visits without this reference will not appear in patient history.
3. Check membership status and claims. Reprovision legacy staff missing a status with the trusted `set-role` command. Old ID-only patient links require a new invitation. Pending staff must request a named clinic.
4. Deploy the API with runtime dependencies including Firebase Admin and its Firestore package. Publish the reviewed rules with `firebase deploy --only firestore:rules --project YOUR_PROJECT_ID` and release the matching Expo clients together. Verify the workflows below before reopening access.
5. For interrupted Auth and Firestore updates, check the actual Firebase account, suspension status and intended membership first. The operator `set-role` command rotates access, preserves the Auth disabled state and clears any patient link. Reissue an invitation after verifying identity. The CLI's `verify-email` command reports state only. Use the account mailbox for verification.

## 🧪 Verification

```bash
pnpm audit
pnpm run typecheck
pnpm --filter @workspace/api-server run build
```

```bash
curl http://localhost:4000/api/healthz
```

Run `node --experimental-strip-types --test scripts/activity.test.mjs` with Node 22.6 or later for lesson and notification checks.

Run the [security suite](./artifacts/api-server/test/security.test.ts) from the repository root. It resets **only the local demo-berg emulator database** on port 8787. The suite uses synthetic identities, a Firebase Auth test double and actual Firestore rules and transactions. Expected permission denials may appear in the test output.

```bash
firebase emulators:exec --only firestore --project demo-berg "cd artifacts/api-server && node --import tsx --test test/security.test.ts"
```

For end-to-end testing, use synthetic accounts and records to verify sign-in, separate role permissions, camera capture, inference availability, task confirmation, assessment history, PDF export and cross-clinic isolation. Review the [physical-device test notes](./handoff/PHYSICAL_DEVICE_TEST_RESULTS.md) for prior device-specific observations.

## ☁️ Deployment

| Component | Deployment approach |
| --- | --- |
| Web client | Export from the Expo workspace with `pnpm exec expo export --platform web`; configure static hosting and routing |
| Native client | Configure platform credentials and a compatible development/release build using Expo tooling |
| Express API | Build the API workspace and run its start script on a Node-compatible HTTPS host |
| Firebase | Configure Auth domains, review Firestore rules and indexes, and provision least-privilege server credentials |

Native camera, TensorFlow adapter, sharing and PDF behaviour need physical-device checks. The TensorFlow React Native adapter declares older Expo Camera, GL and AsyncStorage peer ranges. Test a development build before release.

Set the deployed API URL and Firebase client variables before building the client. Keep private credentials in the API host's secret store. A production deployment handling health data requires independent security, privacy and clinical review.

## 📚 References

- [MoveNet pose estimation](https://www.tensorflow.org/hub/tutorials/movenet)
- [TensorFlow.js](https://www.tensorflow.org/js)
- [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/)
- [Firebase custom claims](https://firebase.google.com/docs/auth/admin/custom-claims)
- [Firestore security rules](https://firebase.google.com/docs/firestore/security/get-started)

## 📄 License

Released under the [MIT License](./LICENSE).

<div align="center">

**Made by [Umair Aziz](https://github.com/umair-aziz025)**

AI · Computer Vision · Digital Rehabilitation

</div>
