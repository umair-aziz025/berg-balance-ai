<div align="center">
  <img src="./artifacts/ai-balance-assist/assets/images/logo-mark.png" width="88" alt="AI Balance Assist logo" />

# AI Balance Assist

**Berg Balance Scale assessments with on-device pose tracking**

[![Download Android APK](https://img.shields.io/badge/Android-Download%20APK-18794E?style=for-the-badge&logo=android&logoColor=white)](https://github.com/umair-aziz025/berg-balance-ai/releases/download/v1.0.1/AI-Balance-Assist-v1.0.1-Android.apk)
[![Download iOS Simulator build](https://img.shields.io/badge/iOS%20Simulator-Download-5046B5?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/umair-aziz025/berg-balance-ai/releases/download/v1.0.1/AI-Balance-Assist-v1.0.1-iOS-Simulator.tar.gz)

[Release v1.0.1](https://github.com/umair-aziz025/berg-balance-ai/releases/tag/v1.0.1) · The iOS build runs in Xcode Simulator on macOS only.

[![Expo](https://img.shields.io/badge/Expo-SDK%2058-000020?style=for-the-badge&logo=expo&logoColor=white)](https://expo.dev/)
[![React Native](https://img.shields.io/badge/React%20Native-0.88-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://reactnative.dev/)
[![TensorFlow.js](https://img.shields.io/badge/TensorFlow.js-MoveNet-FF6F00?style=for-the-badge&logo=tensorflow&logoColor=white)](https://www.tensorflow.org/js)
<br/>
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5-242424?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![Firebase](https://img.shields.io/badge/Firebase-Auth%20%26%20Firestore-FFCA28?style=for-the-badge&logo=firebase&logoColor=black)](https://firebase.google.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E?style=for-the-badge)](./LICENSE)

[App walkthrough](#app-walkthrough) · [Movement analysis](#movement-analysis) · [Technology stack](#technology-stack) · [Architecture](#architecture) · [Quick start](#quick-start)

</div>

AI Balance Assist helps physiotherapists guide patients through **14 balance tasks**, review movement and compare visits. Each task receives a clinician-confirmed score from **0 to 4**, for a maximum of **56 points**. The therapist can score any task manually, with or without the camera.

## App walkthrough

### Sign in or create an account

<table align="center">
  <tr>
    <td align="center"><img src="./docs/screenshots/android/01-splash.webp" width="240" alt="Splash screen" /><br/><sub><b>Splash screen</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/02-login.webp" width="240" alt="Sign in" /><br/><sub><b>Sign in</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/03-create-account.webp" width="240" alt="Create account" /><br/><sub><b>Create account</b></sub></td>
  </tr>
</table>

### Find or register a patient

Search by name or Patient ID. For a new patient, keep the suggested ID or enter a clinic-specific one before saving. The app links each visit to the underlying Firestore record.

<table align="center">
  <tr>
    <td align="center"><img src="./docs/screenshots/android/04-dashboard.webp" width="190" alt="Clinic dashboard" /><br/><sub><b>Clinic dashboard</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/05-patients.webp" width="190" alt="Patient search" /><br/><sub><b>Patient search</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/06-registration.webp" width="190" alt="Patient details" /><br/><sub><b>Patient details</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/07-clinical-details.webp" width="190" alt="Clinical details" /><br/><sub><b>Clinical details</b></sub></td>
  </tr>
</table>

### Resume an assessment

The example below has six scored tasks. Tasks 7 and 8 are already complete, so **Start task 5** opens the first gap. **Start New Visit** begins a separate assessment. To grant read-only report access, send a 15-minute invitation code privately to the verified patient.

<table align="center">
  <tr>
    <td align="center"><img src="./docs/screenshots/android/08-assessment.webp" width="240" alt="Assessment overview" /><br/><sub><b>Assessment overview</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/09-tasks.webp" width="240" alt="Resume a visit" /><br/><sub><b>Resume a visit</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/10-invitation.webp" width="240" alt="Report invitation" /><br/><sub><b>Report invitation</b></sub></td>
  </tr>
</table>

## Movement analysis

Open the camera to check framing, then tap **Start live AI**. Save individual frames or record a video. The first image shows live tracking during Task 2. The next three show a sit-to-stand sequence from Task 1.

<table align="center">
  <tr>
    <td align="center"><img src="./docs/screenshots/android/11-live-pose.webp" width="190" alt="Live tracking" /><br/><sub><b>Live tracking</b></sub></td>
    <td align="center"><img src="./docs/screenshots/03-ai-analysis-sitting.png" width="190" alt="Sitting" /><br/><sub><b>Sitting</b></sub></td>
    <td align="center"><img src="./docs/screenshots/04-ai-analysis-rising.png" width="190" alt="Rising" /><br/><sub><b>Rising</b></sub></td>
    <td align="center"><img src="./docs/screenshots/05-ai-analysis-standing.png" width="190" alt="Standing" /><br/><sub><b>Standing</b></sub></td>
  </tr>
</table>

- **Capture** — The mobile app samples ten frames across a recorded video. Pinch to zoom and pan to inspect a frame.
- **Detection** — MoveNet SinglePose Lightning estimates 17 body landmarks on the device. The mobile app bundles the model and uses the CPU if GPU initialization fails.
- **Review** — The therapist checks the overlay and confidence, records any assistance and confirms the score. If detection fails, retry or score manually.

## Review and share results

The demo visit shows **21 points from 6 of 14 tasks**. The report marks it as in progress and marks unscored tasks with a dash. Export a PDF with notes, inspect individual task scores or compare totals across visits.

<table align="center">
  <tr>
    <td align="center"><img src="./docs/screenshots/android/12-report.webp" width="190" alt="Visit report" /><br/><sub><b>Visit report</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/13-breakdown.webp" width="190" alt="Strengths and focus areas" /><br/><sub><b>Strengths and focus areas</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/14-pdf.webp" width="190" alt="PDF preview" /><br/><sub><b>PDF preview</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/15-progress.webp" width="190" alt="Task progress" /><br/><sub><b>Task progress</b></sub></td>
  </tr>
</table>

## Manage the workspace

Administrators review staff requests and audit events. Staff can open the in-app inbox, complete four short lessons and look up any task. Clearing local preferences leaves saved assessments in Firestore.

<table align="center">
  <tr>
    <td align="center"><img src="./docs/screenshots/android/16-settings.webp" width="190" alt="Settings" /><br/><sub><b>Settings</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/17-privacy.webp" width="190" alt="Data and privacy" /><br/><sub><b>Data and privacy</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/18-about.webp" width="190" alt="About the app" /><br/><sub><b>About the app</b></sub></td>
    <td align="center"><img src="./docs/screenshots/android/19-support.webp" width="190" alt="Help and support" /><br/><sub><b>Help and support</b></sub></td>
  </tr>
</table>

## Technology stack

| Layer | Technologies |
| --- | --- |
| Mobile and web | React Native 0.88, Expo SDK 58, Expo Router, TypeScript |
| Pose estimation | MoveNet SinglePose Lightning, TensorFlow.js, Expo GL with CPU fallback |
| Camera and reports | Expo Camera, Video Thumbnails, Print and Sharing |
| Backend API | Express 5 on Node.js 24, Zod for request validation |
| Authentication and data | Firebase Authentication, Cloud Firestore, Firebase Admin SDK |
| Access controls | Clinic roles, Firestore Security Rules, Express rate limiting |
| Hosting and builds | Heroku for the API, Expo EAS Build for Android and iOS |

## Architecture

```mermaid
flowchart TD
    App["Expo · React Native"] -->|Sign in| Auth["Firebase Authentication"]
    App -->|Camera frames| Pose["MoveNet · TensorFlow.js"]
    Pose -->|Landmarks| Review["Therapist review"]
    App -->|Manual score| Review
    Review -->|Confirmed scores and notes| API["Express API · Heroku"]
    Auth -->|ID token via app| API
    API -->|Validated writes and audit events| DB["Cloud Firestore"]
    DB -->|Reads allowed by Firestore rules| App
```

The app processes camera frames locally. Reading and saving clinic records requires a connection. The API checks the signed-in user's role, clinic and record access, calculates totals and locks completed visits.

## Quick start

Use Node.js 24 and pnpm 11.25.0. For a new deployment, follow the [Firebase and API setup guide](./docs/setup.md) first.

```bash
git clone https://github.com/umair-aziz025/berg-balance-ai.git
cd berg-balance-ai
pnpm install --frozen-lockfile
cd artifacts/ai-balance-assist
cp .env.example .env.local
```

Set the Firebase web configuration and `EXPO_PUBLIC_ADMIN_API_URL` in `.env.local`. Keep Firebase Admin credentials on the server.

```bash
pnpm exec expo start
```

For Android, the [EAS preview profile](./artifacts/ai-balance-assist/eas.json) produces an installable APK. The production profile produces a Google Play app bundle.

[Setup and operations](./docs/setup.md) · [API handlers](./artifacts/api-server/src/routes/admin.ts) · [Firestore rules](./firestore.rules) · [MIT License](./LICENSE)

Built by [Umair Aziz](https://github.com/umair-aziz025)
