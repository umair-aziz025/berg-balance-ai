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

[Overview](#-overview) · [Features](#-features) · [Screenshots](#-screenshots) · [Architecture](#-architecture) · [Installation](#-installation) · [Deployment](#-deployment)

</div>

---

## 🎯 Overview

**AI Balance Assist** is a mobile and web application designed to support physiotherapists conducting the 14-task Berg Balance Scale (BBS) assessment, including stroke rehabilitation workflows. It combines camera-based movement analysis with clinician observations, task-by-task scoring, and longitudinal patient records.

The application uses **MoveNet SinglePose Lightning** to estimate 17 body landmarks where an inference backend is available, derives 2D movement indicators, and suggests a task score for clinician review. Confirmed task scores contribute to a total of **0–56**.

> **Clinical scope:** This is a research and assessment-support prototype, not a clinically validated diagnostic device. Movement indicators are 2D estimates, not direct measurements of biomechanics or force. Clinicians must review and confirm scores; fallback landmarks are not evidence of actual pose detection. Use synthetic patient data until security, privacy, and clinical validation are complete.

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

### 📊 Assessment summary and patient report

<div align="center">
  <img src="./docs/screenshots/06-assessment-summary.png" alt="Assessment progress" width="280" />
  <img src="./docs/screenshots/07-patient-report.png" alt="Patient report interface" width="280" />
</div>

*Interface walkthrough. Publish only synthetic data or approved, de-identified screenshots.*

## 🏗️ Architecture

The Expo client handles capture, inference, scoring assistance and report rendering. Firebase provides identity and clinical-record persistence, while the Express service handles privileged account operations. Clinical records primarily use Firestore directly rather than passing through the Express API.

```mermaid
flowchart TB
    U["Clinician / Clinic Admin / Patient"] --> APP["Expo Router · React Native · Web"]
    subgraph CLIENT["Client application"]
      APP --> CAM["Live camera / Video frames"]
      CAM --> POSE["TensorFlow.js · MoveNet"]
      POSE --> MET["Movement indicators and confidence"]
      MET --> REVIEW["Clinician scoring and confirmation"]
      APP --> PDF["PDF report generation"]
    end
    APP <-->|"Sign in / ID token"| AUTH["Firebase Authentication"]
    APP <-->|"Role-scoped record access"| RULES["Firestore Security Rules"]
    REVIEW --> RULES
    RULES <--> DB[("Cloud Firestore")]
    APP -->|"Bearer ID token"| API["Express Admin API"]
    API --> VERIFY["Identity verification and role checks"]
    VERIFY -->|"Server-only service account"| ADMIN["Firebase Auth / Firestore REST APIs"]
    ADMIN --> AUTH
    ADMIN --> DB
    DB --> PDF
    PDF --> EXPORT["Local PDF / Share"]
```

### 📂 Data model

| Collection | Purpose |
| --- | --- |
| `patients` | Patient identity and clinical profile records |
| `assessments` | Patient-linked session, task results, confirmed scores and progress |
| `clinicUsers` | User profile, clinic membership, role and account status |
| `auditLogs` | Application and administrative audit events |

Captured image/video frames are processed in the client inference pipeline. Patient profiles and confirmed assessment data are persisted remotely in Firestore. PDF files can be generated and shared from the device.

## 🤖 AI Assessment Pipeline

```mermaid
flowchart LR
    A["Select BBS task"] --> B["Live capture or video"]
    B --> C["Preprocess frames"]
    C --> D{"Pose available?"}
    D -->|Yes| E["MoveNet keypoints"]
    D -->|No / incomplete| F["Fallback proxy landmarks"]
    E --> G["Movement indicators"]
    F --> G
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

The scoring engine combines pose-derived heuristics with clinician observations of support or assistance. Ankle/hip/shoulder alignment serves as a **proxy** for weight asymmetry rather than measuring weight distribution. AI confidence and fallback flags help distinguish inference quality. Each assessment task has a clinician-confirmed score from 0 to 4; the sum of all 14 produces the BBS total.

## 🔐 Authentication & Authorization

The intended access model uses verified Firebase identities, custom claims and Firestore rules, with server-side authorization for privileged actions.

| Role | Intended permissions |
| --- | --- |
| Admin | Clinic record access, staff administration, account status management and audit review |
| Therapist | Create and update assigned assessment and patient records; review AI suggestions and export reports |
| Patient | Read-only access to records associated with a linked patient identifier |

Security controls include email verification, deny-by-default Firestore rules, server-held service-account credentials, ownership checks for therapist writes, and audit events. Patient linking, clinical record validation and tenant isolation require additional hardening before use with real patients. The verification-screen countdown is a UI timer; Firebase controls the actual email action-link validity.

## 🔌 API Reference

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/healthz` | Service health check |
| POST | `/api/admin/users/:uid/role` | Assign a user role and clinic membership |
| POST | `/api/admin/users/:uid/ban` | Disable or re-enable an account |
| POST | `/api/patient/link` | Associate a verified account with a patient identifier |

Privileged routes accept a Firebase ID token in the `Authorization: Bearer <token>` header. The included OpenAPI scaffold currently describes the health endpoint; the administrative routes are implemented in [admin.ts](./artifacts/api-server/src/routes/admin.ts).

## 🧰 Technology Stack

| Layer | Technologies |
| --- | --- |
| Application | Expo SDK 58, React Native 0.88, React 19, Expo Router, TypeScript |
| Computer vision | TensorFlow.js 4.22, MoveNet SinglePose Lightning, platform-specific inference backends |
| Capture & exports | Expo Camera, Image Manipulator, Video Thumbnails, Print, Sharing |
| Identity & storage | Firebase Authentication, Cloud Firestore, Custom Claims, Security Rules |
| Backend | Node.js, Express 5, Firebase REST APIs, Pino |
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
│   │   └── src/routes/            # Health, administration and patient linking
│   └── mockup-sandbox/            # Independent UI prototype workspace
├── lib/
│   ├── api-spec/                  # OpenAPI definitions
│   ├── api-client-react/          # Generated React API client
│   ├── api-zod/                   # Generated schema definitions
│   └── db/                        # PostgreSQL/Drizzle scaffold
├── scripts/manage-roles.mjs       # Administrative role CLI
├── docs/screenshots/              # Interface walkthrough
├── handoff/                       # Device testing notes
├── firestore.rules                # Firestore access policy
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
└── LICENSE
```

## 🚀 Installation

### 📦 Prerequisites

- A currently supported Node.js release compatible with the selected Expo SDK
- pnpm 10+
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
| `EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID` | Optional analytics measurement ID |
| `EXPO_PUBLIC_ADMIN_API_URL` | Admin API base URL for remote or physical-device usage |

Variables prefixed with `EXPO_PUBLIC_` are public client configuration, not secret storage. Never put service-account keys in these variables.

### 3. Start the backend

From the repository root, supply a Firebase service-account credential stored outside the repository:

```bash
export FIREBASE_SERVICE_ACCOUNT_PATH="/absolute/path/to/service-account.json"
export PORT=4000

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

### 5. Provision the first administrator

Create and verify a development account in Firebase. From the repository root, with the server credential configured:

```bash
node scripts/manage-roles.mjs set-role admin@example.com admin clinic-main
```

Replace the example email and clinic identifier with your own values. Sign out and back in to refresh custom claims. No default administrator password is included.

## 🧪 Verification

```bash
pnpm --filter @workspace/ai-balance-assist run typecheck
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/api-server run build
```

```bash
curl http://localhost:4000/api/healthz
```

For end-to-end testing, use synthetic accounts and records to verify sign-in, separate role permissions, camera capture, inference availability, task confirmation, assessment history, PDF export and cross-clinic isolation. Review the [physical-device test notes](./handoff/PHYSICAL_DEVICE_TEST_RESULTS.md) for prior device-specific observations.

## ☁️ Deployment

| Component | Deployment approach |
| --- | --- |
| Web client | Export from the Expo workspace with `pnpm exec expo export --platform web`; configure static hosting and routing |
| Native client | Configure platform credentials and a compatible development/release build using Expo tooling |
| Express API | Build the API workspace and run its start script on a Node-compatible HTTPS host |
| Firebase | Configure Auth domains, review Firestore rules and indexes, and provision least-privilege server credentials |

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
