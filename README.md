<div align="center">

# 🩺 AI Balance Assist

**AI-assisted Berg Balance Scale (BBS) assessment platform for stroke rehabilitation — combining real-time on-device MoveNet pose estimation, task-specific clinical scoring, RBAC security, and PDF patient reporting.**

[![Expo SDK 58](https://img.shields.io/badge/Expo-SDK%2058-000020?style=for-the-badge&logo=expo&logoColor=white)](https://expo.dev/)
[![React Native](https://img.shields.io/badge/React%20Native-0.88-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://reactnative.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![TensorFlow.js](https://img.shields.io/badge/TensorFlow.js-MoveNet-FF6F00?style=for-the-badge&logo=tensorflow&logoColor=white)](https://www.tensorflow.org/js)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%26%20Firestore-FFCA28?style=for-the-badge&logo=firebase&logoColor=black)](https://firebase.google.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E?style=for-the-badge)](./LICENSE)

</div>

---

## 🎯 Overview

**AI Balance Assist** helps physiotherapists conduct standardized **14-task Berg Balance Scale (BBS)** assessments using a phone or webcam. It runs **Google MoveNet SinglePose Lightning** directly on-device (Android, iOS, and Web) to extract 17 body keypoints, computes clinical biomechanics metrics, and pairs them with therapist observations to suggest a `0–4` score per task.

- **Cross-platform:** Runs on **Android / iOS (Expo Go)** and **Web** from a single TypeScript codebase.
- **Clinical RBAC:** Built-in `admin`, `therapist`, and read-only `patient` roles enforced via **Firebase Custom Claims** and **Firestore Security Rules**.
- **End-to-end persistence:** Real-time progress (`1/14` through `14/14`), audit logging, and printable HTML/PDF reports.

---

## ✨ Key Features

- 🤖 **On-Device AI Pose Estimation:** MoveNet SinglePose Lightning (`@tensorflow/tfjs` + `@tensorflow-models/pose-detection`) with automatic 256px frame downscaling (~200ms/frame).
- 📸 **Dual Capture Modes:**
  - **Live Capture (Fast):** Real-time skeleton overlay with confidence readout and instant **Save Frame** → **Analyze** workflow.
  - **Video Record:** Full video capture with multi-frame extraction and representative-frame selection.
- 📐 **4 Task-Specific Scoring Profiles:** Tailored biomechanics rules for **Static Hold**, **Transitions**, **Reach & Bend**, and **Turning & Stepping** tasks, plus live **Used hands/support** and **Assistance needed** clinical toggles.
- 🔐 **Zero-Trust RBAC & Security:**
  - Email verification gate with **15-minute link expiration** and single-use `oobCode` enforcement.
  - **`patient`** role links via therapist-issued **Patient ID** (`POST /api/patient/link`) for strictly read-only personal report & PDF export access.
  - **Admin Dashboard** (`Staff & Audit`) for role promotion/demotion, user ban/unban, and immutable `auditLogs`.
- 📄 **PDF Clinical Reports & Progress Tracking:** Export/share formatted BBS reports and track longitudinal `/56` score trends.
- 🌍 **Bilingual & Timezone-Aware:** English & Urdu (`اردو`) UI, dark/light/system theme, and automatic network/device time-of-day greetings.

---

## 📸 Step-by-Step Walkthrough

### 1. 🏠 Clinic Dashboard & Dynamic Greeting
Therapists and clinic admins see quick actions (**New Patient**, **Existing Patients**, **New Assessment**, **Patient Progress**, **Learning & Guide**, **Settings**) along with a timezone-aware greeting and recent in-progress assessments.

<div align="center">
  <img src="./docs/screenshots/01-home-dashboard.png" alt="Home Dashboard" width="320" />
</div>

---

### 2. 📸 Live Pose Capture (MoveNet Skeleton Overlay)
Open any of the 14 Berg Balance tasks in **Live Capture (Fast)** mode to see real-time 17-point skeleton tracking and confidence % directly on the camera feed, then tap **Save Frame** as the patient performs the movement.

<div align="center">
  <img src="./docs/screenshots/02-live-pose-capture.jpg" alt="Live Pose Capture" width="320" />
</div>

---

### 3. 🧠 AI Movement Analysis (Sitting → Rising → Standing)
Captured frames are analyzed across the movement sequence (e.g., *Task 1: Sitting to Standing*). The app computes **Trunk Sway (°)**, **Weight Asymmetry (%)**, and **Stable Hold (s)**, lets the clinician toggle **Used hands / support?** and **Assistance needed?**, and calculates the **AI Suggested Score (`0–4`)**.

<div align="center">
  <img src="./docs/screenshots/03-ai-analysis-sitting.png" alt="AI Analysis Sitting" width="240" />
  <img src="./docs/screenshots/04-ai-analysis-rising.png" alt="AI Analysis Rising" width="240" />
  <img src="./docs/screenshots/05-ai-analysis-standing.png" alt="AI Analysis Standing" width="240" />
</div>

---

### 4. 📊 Assessment Summary (Real-Time Progress)
Every confirmed task is immediately saved to Firestore (`in-progress` until `14/14` tasks are scored), showing live `/56` points, strengths, focus areas, and **Start task N** / **Continue with this patient** continuity.

<div align="center">
  <img src="./docs/screenshots/06-assessment-summary.png" alt="Assessment Summary" width="320" />
</div>

---

### 5. 📄 Patient Report & PDF Export
Clinicians (and verified patients linked via their **Patient ID**) can review the complete assessment summary and download or share a formatted **PDF report**.

<div align="center">
  <img src="./docs/screenshots/07-patient-report.png" alt="Patient Report" width="320" />
</div>

---

## 🧠 How AI Scoring Works

1. **Pose Extraction (`lib/pose-estimator.ts`):** MoveNet detects 17 body keypoints and normalizes coordinates to `0–100%` using the decoded tensor's actual dimensions.
2. **Biomechanics Metrics (`getFrameMovementMetrics`):**
   - **Trunk Sway (°):** Angle variance between shoulder midpoint and hip midpoint across frames.
   - **Weight Asymmetry (%):** Lateral shoulder/ankle offset from hip midpoint, normalized by shoulder width.
   - **Arm Reach:** Maximum shoulder-to-wrist distance.
   - **Hold Duration (s):** Elapsed time between first and last captured frames.
3. **Task-Group Rules (`computePoseSuggestedScore`):**
   - **Static Hold** *(Tasks 2, 3, 6, 7, 13, 14)*: Evaluates sway & weight symmetry.
   - **Transitions** *(Tasks 1, 4, 5)*: Evaluates vertical shoulder displacement + stability.
   - **Reach & Bend** *(Tasks 8, 9)*: Rewards arm reach while monitoring lateral balance.
   - **Turning & Stepping** *(Tasks 10, 11, 12)*: Evaluates shoulder-width rotation while tolerating normal turning sway.
4. **Clinician Modifiers (`applyClinicalModifiers`):** Live toggles for **Used hands / support** (`-1`, max `3`) and **Assistance needed** (`Supervision` max `2`, `Physical help` max `1`).

---

## 🔐 Role-Based Access Control (RBAC)

| Role | Access Scope | Enforcement |
| :--- | :--- | :--- |
| **Admin** | View/audit all clinic records, manage staff roles, ban/unban users, view immutable `auditLogs` | Firebase Custom Claims + `firestore.rules` + `/api/admin/*` |
| **Therapist** | Register validated patients, run 14-task BBS assessments, save/update own records | Firebase Custom Claims + `firestore.rules` |
| **Patient** | Enter therapist-issued **Patient ID** (`POST /api/patient/link`) to view & export **own** reports only | Firebase Custom Claims (`patientId`) + `firestore.rules` |

---

## 🏗️ Project Structure

```text
AI-Balance-Assist/
├── artifacts/
│   ├── ai-balance-assist/       # Expo SDK 58 React Native + Web app
│   │   ├── app/(tabs)/index.tsx # Main app screens, RBAC, clinical scoring & reporting
│   │   ├── lib/firebase.ts      # Firebase Auth (AsyncStorage persistence) & Firestore
│   │   └── lib/pose-estimator.ts# MoveNet detector (WebGL + RN) & 256px frame pipeline
│   └── api-server/              # Express 5 Admin & Patient-Link API
│       └── src/routes/admin.ts  # Role management, user ban/unban, Patient ID verification
├── scripts/
│   └── manage-roles.mjs         # Admin CLI for user listing & custom claim assignment
├── docs/screenshots/            # App walkthrough screenshots
├── firestore.rules              # Zero-trust RBAC & immutable audit log rules
└── LICENSE                      # MIT License
```

---

## ⚙️ Setup & Running Locally

### Prerequisites
- **Node.js** `20+` and **pnpm** `10+`
- **Expo Go** (SDK 58) on Android/iOS or Chrome/Edge for Web
- **Firebase Project** with Email/Password Auth, Firestore, and a Service Account JSON

### 1. Install Dependencies
```bash
pnpm install
```

### 2. Start the Admin & Patient-Link API Server
```bash
# Set path to your Firebase Admin service account JSON (or use default path)
export FIREBASE_SERVICE_ACCOUNT_PATH="/path/to/service-account.json"
export PORT=4000

pnpm --filter @workspace/api-server run build
pnpm --filter @workspace/api-server run start
```

### 3. Start the Expo App (Web & Mobile)
```bash
cd artifacts/ai-balance-assist
npx expo start -c --port 8081
```
- **Web:** Open `http://localhost:8081`
- **Mobile:** Scan the QR code with **Expo Go**

### 4. Assign the First Clinic Admin
```bash
node scripts/manage-roles.mjs set-role your-email@clinic.com admin clinic-main
```

---

## 🧪 Typechecking & Verification

```bash
pnpm --filter @workspace/ai-balance-assist run typecheck
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/api-server run build
```

---

## 📄 License

This project is licensed under the **MIT License** — see the [LICENSE](./LICENSE) file for details.
