import { activity, lessons, preferences, type Preferences } from '@/lib/activity';
import { Feather } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { getThumbnailAsync } from 'expo-video-thumbnails';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { type ComponentRef, useEffect, useMemo, useRef, useState } from 'react';
import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  updateProfile,
  verifyBeforeUpdateEmail,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDocsFromServer as getDocs,
  getDocFromServer,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  ActivityIndicator,
  Alert as NativeAlert,
  Animated,
  AppState,
  Image,
  Linking,
  Modal,
  PanResponder,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import Svg, { Circle, Line, Path, Polyline } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors, useTheme, type ThemePreference } from '@/hooks/useColors';
import { auth, db } from '@/lib/firebase';
import {
  createFallbackPose,
  estimatePoseFromImageUri,
  getPoseBackendName,
  isPoseDetectorReady,
  LOW_CONFIDENCE_THRESHOLD,
  resetPoseTracker,
  selectHighestConfidenceFrameIndex,
  warmUpPoseDetector,
  type PoseFrame,
  type PoseKeypoint,
} from '@/lib/pose-estimator';

type UserRole = 'admin' | 'therapist' | 'patient';

// React Native Web's Alert implementation is a no-op.
const Alert = Platform.OS === 'web' ? {
  alert(title: string, message?: string, buttons?: import('react-native').AlertButton[]) {
    const prompt = [title, message].filter(Boolean).join('\n\n');
    if (!buttons?.length) return window.alert(prompt);
    const confirm = buttons.find(button => button.style !== 'cancel');
    if (window.confirm(prompt)) confirm?.onPress?.();
  },
} : NativeAlert;

function sanitizeInput(value: string): string {
  return value.replace(/[<>]/g, '').replace(/[\u0000-\u001F\u007F]/g, '');
}

function getAdminApiBase(): string {
  const configured = process.env.EXPO_PUBLIC_ADMIN_API_URL?.replace(/\/+$/, '');
  if (configured) return configured;
  // Keep forks and local demo projects on their own API.
  if (auth.app.options.projectId === 'ai-balance-fc2cc') {
    return 'https://berge-balance-9372f8136a07.herokuapp.com';
  }
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return __DEV__ ? window.location.protocol + '//' + window.location.hostname + ':4000' : window.location.origin;
  }
  return __DEV__ ? 'http://localhost:4000' : '';
}

async function clinicalRequest<T>(path: string, body: object): Promise<T> {
  const user = auth.currentUser;
  const base = getAdminApiBase();
  if (!user) throw new Error('Sign in again.');
  if (!base || (!__DEV__ && !base.startsWith('https://'))) throw new Error('Configure a secure API URL.');
  const idToken = await user.getIdToken();
  const res = await fetch(base + '/api/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + idToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (auth.currentUser !== user) throw new Error('Session changed.');
  if (res.status === 401) await signOut(auth);
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data as T;
}

type Screen =
  | 'login'
  | 'register'
  | 'forgot-password'
  | 'verify-email'
  | 'patient-link'
  | 'patient-register'
  | 'staff'
  | 'home'
  | 'patients'
  | 'reports'
  | 'progress'
  | 'settings'
  | 'profile'
  | 'language'
  | 'theme'
  | 'privacy'
  | 'about'
  | 'support'
  | 'guide'
  | 'notifications'
  | 'overview'
  | 'instructions'
  | 'recording'
  | 'analysis'
  | 'confirm'
  | 'summary';

type Patient = {
  id: string;
  recordId?: string;
  name: string;
  age: string;
  gender: string;
  diagnosis: string;
  strokeType: string;
  side: string;
  assistiveDevice: string;
  therapistName: string;
  assessmentDate?: string;
  createdAt?: string;
};

type AssessmentTask = {
  number: number;
  title: string;
  cue: string;
  instruction: string;
  defaultScore: number;
};

type TaskResult = {
  score: number;
  notes: string;
  aiSuggestion: string;
};

type AnalysisFrameData = {
  uri: string;
  keypoints?: PoseKeypoint[];
  width?: number;
  height?: number;
};

type MovementAnalysis = {
  frames: number;
  confidence: number;
  isLowConfidenceCapture: boolean;
  trunkSway: number;
  weightShift: number;
  armReach: number;
  stabilityHoldDuration: number;
  observations: string[];
  suggestedScore: number;
  thumbnailUri?: string;
  thumbnailWidth?: number;
  thumbnailHeight?: number;
  videoUri?: string;
  poseKeypoints?: PoseKeypoint[];
  poseSource?: PoseFrame['source'];
  poseImageWidth?: number;
  poseImageHeight?: number;
  representativeFrame?: number;
  representativeFrameUri: string;
  allFramesData?: AnalysisFrameData[];
};

type AssessmentHistory = {
  id: string;
  patientId: string;
  patientRecordId?: string;
  patientName: string;
  date: string;
  assessmentDate: string;
  therapistName: string;
  totalScore: number;
  fallRiskLevel: string;
  status: 'in-progress' | 'complete';
  taskResults: Record<string, TaskResult>;
  strengths: string[];
  areasOfDifficulty: string[];
  completedCount: number;
};

const CLINIC_NAME = 'Balance Rehabilitation Clinic';
const DEFAULT_THERAPIST_NAME = 'Therapist';
const SETTINGS_STORAGE_KEY = 'ai-balance-assist-settings';
const SUPPORT_EMAIL = 'umairaziz682@gmail.com';
const SUPPORT_LINKS = {
  github: 'https://github.com/umair-aziz025',
  linkedin: 'https://www.linkedin.com/in/umairaziz001/',
} as const;

const TRANSLATIONS = {
  en: {
    greeting: 'Good morning',
    startAssessment: 'Start assessment',
    patientRegistration: 'Patient registration',
    recentAssessment: 'RECENT ASSESSMENT',
    quickActions: 'QUICK ACTIONS',
    movementSummary: 'Movement summary',
    trunkSway: 'Trunk sway',
    weightAsymmetry: 'Weight asymmetry',
    stableHold: 'Stable hold',
    analysisComplete: 'Analysis Complete',
    language: 'Language',
    logOut: 'Log out',
    home: 'Home',
    patients: 'Patients',
    reports: 'Reports',
    more: 'More',
    keepGoing: 'Keep going',
    whatWouldYouLike: 'What would you like to do?',
    viewAll: 'View all',
    settings: 'Settings',
    assessmentOverview: 'Assessment overview',
    assessmentTasks: 'Assessment tasks',
    startTask: 'Start task',
    startCamera: 'Start camera',
    confirmScore: 'Confirm score',
    saveScore: 'Save score',
    cancel: 'Cancel',
    accept: 'Accept',
    modify: 'Modify',
    profile: 'Profile',
    dataPrivacy: 'Data & Privacy',
    aboutApp: 'About app',
    helpSupport: 'Help & Support',
    chooseLanguage: 'Choose your language',
    theme: 'Theme',
    chooseTheme: 'Choose your theme',
    followDevice: 'Follow device',
    light: 'Light',
    dark: 'Dark',
    english: 'English',
    urdu: 'اردو',
    patientReport: 'Patient report',
    patientProgress: 'Patient progress',
    assessmentSummary: 'Assessment summary',
    viewPatientReport: 'View patient report',
    continueWithPatient: 'Continue with this patient',
    saved: 'Saved',
  },
  ur: {
    greeting: 'صبح بخیر',
    startAssessment: 'تشخیص شروع کریں',
    patientRegistration: 'مریض کی رجسٹریشن',
    recentAssessment: 'حالیہ تشخیص',
    quickActions: 'فوری اقدامات',
    movementSummary: 'حرکت کا خلاصہ',
    trunkSway: 'جسم کا جھکاؤ',
    weightAsymmetry: 'وزن کا عدم توازن',
    stableHold: 'مستحکم قیام',
    analysisComplete: 'تجزیہ مکمل',
    language: 'زبان',
    logOut: 'لاگ آؤٹ کریں',
    home: 'ہوم',
    patients: 'مریض',
    reports: 'رپورٹس',
    more: 'مزید',
    keepGoing: 'جاری رکھیں',
    whatWouldYouLike: 'آپ کیا کرنا چاہتے ہیں؟',
    viewAll: 'سب دیکھیں',
    settings: 'ترتیبات',
    assessmentOverview: 'تشخیص کا جائزہ',
    assessmentTasks: 'تشخیص کے کام',
    startTask: 'کام شروع کریں',
    startCamera: 'کیمرہ شروع کریں',
    confirmScore: 'اسکور کی تصدیق',
    saveScore: 'اسکور محفوظ کریں',
    cancel: 'منسوخ کریں',
    accept: 'قبول کریں',
    modify: 'ترمیم کریں',
    profile: 'پروفائل',
    dataPrivacy: 'ڈیٹا اور رازداری',
    aboutApp: 'ایپ کے بارے میں',
    helpSupport: 'مدد اور معاونت',
    chooseLanguage: 'اپنی زبان منتخب کریں',
    theme: 'تھیم',
    chooseTheme: 'اپنی تھیم منتخب کریں',
    followDevice: 'ڈیوائس کے مطابق',
    light: 'روشن',
    dark: 'ڈارک',
    english: 'English',
    urdu: 'اردو',
    patientReport: 'مریض کی رپورٹ',
    patientProgress: 'مریض کی پیش رفت',
    assessmentSummary: 'تشخیص کا خلاصہ',
    viewPatientReport: 'مریض کی رپورٹ دیکھیں',
    continueWithPatient: 'اس مریض کے ساتھ جاری رکھیں',
    saved: 'محفوظ',
  },
} as const;

type Language = keyof typeof TRANSLATIONS;
type TranslationKey = keyof typeof TRANSLATIONS.en;
type Translator = (key: TranslationKey) => string;

const defaultTranslate: Translator = (key) => TRANSLATIONS.en[key];

let activeThemeColors: ReturnType<typeof useTheme>['colors'] | undefined;
let activeThemeIsDark = false;

const darkCardStyles = new Set([
  'inputWrap', 'outlineButton', 'actionCard', 'recentCard', 'bottomNav', 'backButton',
  'textField', 'formCard', 'selectField', 'dateModalCard', 'optionList', 'editPill',
  'taskList', 'tabPanel', 'observedList', 'metricCard', 'scoreOption', 'notesField',
  'reportHeader', 'totalScoreCard', 'performanceCard', 'summaryList', 'searchField',
  'patientRow', 'detailList', 'progressPatient', 'chartCard', 'historyRow', 'guideRow',
  'settingsProfile', 'settingsList', 'aboutHero', 'infoCard', 'supportList', 'settingsForm',
  'settingsOptionRow', 'privacyList',
]);
const darkMutedStyles = new Set([
  'actionIcon', 'patientMiniAvatar', 'taskIcon', 'guideIcon', 'guideNumber', 'settingsIcon',
  'privacyIcon', 'supportIcon', 'readOnlyInput', 'emptyNote', 'instructionTabs', 'segment',
]);
const darkTextStyles = new Set([
  'greeting', 'sectionTitle', 'headerTitle', 'pageTitle', 'fieldLabel', 'formSectionTitle',
  'selectText', 'bannerName', 'taskTitle', 'tabPanelTitle', 'optionTitle', 'profileName',
  'cardTitle', 'chartTitle', 'historyScore', 'guideTitle', 'guideRowTitle', 'settingsLabel',
  'detailHeroTitle', 'detailLabel', 'detailValue', 'patientListName', 'reportBullet',
  'summaryText', 'totalScore', 'aboutTitle', 'aboutSubtitle', 'input', 'searchInput',
]);
const darkMutedTextStyles = new Set([
  'authHint', 'authFooter', 'pageSubtitle', 'fieldErrorText', 'optionText', 'optionBody',
  'detailHeroBody', 'formLabel', 'profileRole', 'settingsValue', 'infoText', 'taskCue',
  'metricLabel', 'scoreProgressMeta', 'performanceLabel', 'patientListMeta', 'chartLabel',
  'detailList', 'disclaimerText', 'aboutVersion', 'cardBody', 'historyDate', 'guideBody',
  'supportRow', 'summaryText', 'emptyNoteText', 'recentMeta', 'actionCaption', 'recordLabel',
]);

function getThemeStyleOverride(name: string) {
  if (!activeThemeIsDark || !activeThemeColors) return undefined;
  const palette = activeThemeColors;
  const override: Record<string, string | number> = {};
  if (darkCardStyles.has(name)) {
    override.backgroundColor = palette.card;
    override.borderColor = palette.border;
  }
  if (darkMutedStyles.has(name)) {
    override.backgroundColor = palette.muted;
    override.borderColor = palette.border;
  }
  if (darkTextStyles.has(name)) override.color = palette.text;
  if (darkMutedTextStyles.has(name)) override.color = palette.mutedForeground;
  if (name === 'container' || name === 'splash' || name === 'authScreen' || name === 'recordingPage') override.backgroundColor = palette.background;
  if (name === 'primaryButton') override.backgroundColor = palette.primary;
  if (name === 'primaryButtonText') override.color = palette.primaryForeground;
  if (name === 'outlineButtonText' || name === 'headerAction' || name === 'scoreBadgeText' || name === 'metricValue' || name === 'performanceValue' || name === 'taskNumber' || name === 'taskScore' || name === 'patientListInitial' || name === 'chartDelta' || name === 'plotLabel') override.color = palette.primary;
  if (name === 'border' || name === 'input') override.borderColor = palette.border;
  if (name === 'optionRowSelected') {
    override.backgroundColor = palette.secondary;
    override.borderColor = palette.primary;
  }
  return Object.keys(override).length ? override : undefined;
}

const initialPatient: Patient = {
  id: '',
  recordId: undefined,
  name: '',
  age: '',
  gender: '',
  diagnosis: '',
  strokeType: '',
  side: '',
  assistiveDevice: '',
  therapistName: '',
  assessmentDate: new Date().toISOString(),
};

const initialPatients: Patient[] = [];

const diagnosisOptions = [
  'Ischemic Stroke',
  'Hemorrhagic Stroke',
  'Transient Ischemic Attack (TIA)',
  'Subarachnoid Hemorrhage',
  'Traumatic Brain Injury (TBI)',
  'Other Neurological Condition',
];
const strokeTypeOptions = ['Ischemic', 'Hemorrhagic'];
const genderOptions = ['Male', 'Female'];
const affectedSideOptions = ['Right', 'Left'];
const assistiveDeviceOptions = ['None', 'Cane', 'Walker'];

const tasks: AssessmentTask[] = [
  { number: 1, title: 'Sitting to Standing', cue: 'Rise without using your hands', instruction: 'Ask the patient to stand up from a chair without using their hands.', defaultScore: 3 },
  { number: 2, title: 'Standing Unsupported', cue: 'Stand still for two minutes', instruction: 'Ask the patient to stand unsupported for two minutes.', defaultScore: 4 },
  { number: 3, title: 'Sitting Unsupported', cue: 'Sit without back support', instruction: 'Ask the patient to sit unsupported with feet on the floor.', defaultScore: 4 },
  { number: 4, title: 'Standing to Sitting', cue: 'Reach back before sitting', instruction: 'Ask the patient to sit down using controlled movement.', defaultScore: 3 },
  { number: 5, title: 'Transfers', cue: 'Move safely between chairs', instruction: 'Ask the patient to transfer from one seat to another.', defaultScore: 3 },
  { number: 6, title: 'Standing with Eyes Closed', cue: 'Hold steady for ten seconds', instruction: 'Ask the patient to close their eyes and stand still.', defaultScore: 3 },
  { number: 7, title: 'Standing with Feet Together', cue: 'Keep feet together', instruction: 'Ask the patient to bring their feet together and stand unsupported.', defaultScore: 3 },
  { number: 8, title: 'Reaching Forward', cue: 'Reach as far as possible', instruction: 'Ask the patient to raise their arm to 90 degrees and reach forward.', defaultScore: 2 },
  { number: 9, title: 'Picking Up Object', cue: 'Pick up from the floor', instruction: 'Place an object in front of the patient and ask them to pick it up.', defaultScore: 3 },
  { number: 10, title: 'Turning to Look Behind', cue: 'Turn left and right', instruction: 'Ask the patient to turn and look over each shoulder.', defaultScore: 2 },
  { number: 11, title: 'Turning 360 Degrees', cue: 'Turn safely in a full circle', instruction: 'Ask the patient to turn completely around in a full circle.', defaultScore: 2 },
  { number: 12, title: 'Placing Alternate Foot', cue: 'Tap each step alternately', instruction: 'Ask the patient to place each foot alternately on a step or stool.', defaultScore: 2 },
  { number: 13, title: 'Standing with One Foot Ahead', cue: 'Hold tandem stance', instruction: 'Ask the patient to place one foot directly in front of the other.', defaultScore: 2 },
  { number: 14, title: 'Standing on One Leg', cue: 'Hold one-leg stance', instruction: 'Ask the patient to stand on one leg for as long as safely possible.', defaultScore: 2 },
];

function getAiSuggestion(task: AssessmentTask, score: number): string {
  if (score >= 3) return `Good ${task.title.toLowerCase()} control; continue reinforcing safe technique.`;
  if (score >= 1) return `Practice ${task.title.toLowerCase()} with close guarding and graded support.`;
  return `Provide maximal support and revisit ${task.title.toLowerCase()} when safe.`;
}

function getTimeBasedGreeting(language: Language, timeZone?: string): string {
  let hour = new Date().getHours();
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date());
    const parsed = Number.parseInt(formatted, 10);
    if (Number.isFinite(parsed)) {
      hour = parsed % 24;
    }
  } catch {
    // Fall back to local device clock
  }
  if (hour >= 5 && hour < 12) return language === 'ur' ? 'صبح بخیر' : 'Good morning';
  if (hour >= 12 && hour < 17) return language === 'ur' ? 'دوپہر بخیر' : 'Good afternoon';
  if (hour >= 17 && hour < 21) return language === 'ur' ? 'شام بخیر' : 'Good evening';
  return language === 'ur' ? 'شب بخیر' : 'Good night';
}

function getRiskLevel(score: number): string {
  if (score < 21) return 'High fall risk';
  if (score <= 40) return 'Medium fall risk';
  return 'Low fall risk';
}

function getAssessmentStatusLabel(history?: AssessmentHistory): string {
  if (!history) return 'Not started';
  const completed = history.completedCount ?? Object.keys(history.taskResults || {}).length;
  if (history.status !== 'complete' || completed < tasks.length) {
    return `In progress (${completed}/${tasks.length})`;
  }
  return getRiskLevel(history.totalScore);
}

function formatDate(date: string | undefined | null): string {
  if (!date) return 'Date unavailable';
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return 'Date unavailable';
  return parsed.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

function firestoreDate(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }
  return new Date().toISOString();
}

function patientFromFirestore(data: Record<string, unknown>, recordId = ''): Patient {
  return {
    id: String(data.patientId ?? data.id ?? recordId),
    recordId: recordId || undefined,
    name: String(data.name ?? data.patientName ?? ''),
    age: String(data.age ?? ''),
    gender: String(data.gender ?? ''),
    diagnosis: String(data.diagnosis ?? data.strokeType ?? ''),
    strokeType: String(data.strokeType ?? ''),
    side: String(data.affectedSide ?? ''),
    assistiveDevice: String(data.assistiveDevice ?? 'None'),
    therapistName: String(data.therapistName ?? DEFAULT_THERAPIST_NAME),
    assessmentDate: typeof data.assessmentDate === 'string' ? data.assessmentDate : new Date().toISOString(),
    createdAt: firestoreDate(data.createdAt),
  };
}

function getTherapistFirstName(name: string): string {
  const withoutTitle = name.replace(/^dr\.?\s+/i, '').trim();
  return withoutTitle.split(/\s+/)[0] || DEFAULT_THERAPIST_NAME;
}

function getTherapistInitials(name: string): string {
  const withoutTitle = name.replace(/^dr\.?\s+/i, '').trim();
  const initials = withoutTitle
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
  return initials || 'T';
}

function historyFromFirestore(data: Record<string, unknown>, id: string): AssessmentHistory {
  const assessmentDate = firestoreDate(data.assessmentDate ?? data.date ?? data.createdAt);
  const taskResults: Record<string, TaskResult> = {};
  const storedTaskScores = data.taskScores ?? data.taskResults ?? data.scores;
  const addTaskResult = (item: unknown, fallbackTaskNumber?: string) => {
    if (!item || typeof item !== 'object') return;
    const task = item as Record<string, unknown>;
    const taskNumber = Number(task.taskNumber ?? task.number ?? fallbackTaskNumber);
    if (!Number.isInteger(taskNumber) || taskNumber < 1 || taskNumber > tasks.length) return;
    const taskDefinition = tasks.find((candidate) => candidate.number === taskNumber);
    const rawScore = Number(task.score ?? task.value ?? 0);
    const score = Math.max(0, Math.min(4, Number.isFinite(rawScore) ? rawScore : 0));
    taskResults[String(taskNumber)] = {
      score,
      notes: String(task.notes ?? ''),
      aiSuggestion: String(task.aiSuggestion ?? (taskDefinition ? getAiSuggestion(taskDefinition, score) : '')),
    };
  };
  if (Array.isArray(storedTaskScores)) {
    storedTaskScores.forEach((item) => addTaskResult(item));
  } else if (storedTaskScores && typeof storedTaskScores === 'object') {
    Object.entries(storedTaskScores as Record<string, unknown>).forEach(([taskNumber, item]) => addTaskResult(item, taskNumber));
  }
  const derivedTotal = Object.values(taskResults).reduce((sum, result) => sum + result.score, 0);
  const storedTotal = Number(data.totalScore);
  const totalScore = Object.keys(taskResults).length > 0
    ? derivedTotal
    : Number.isFinite(storedTotal) ? storedTotal : derivedTotal;
  const status = data.status === 'in-progress' ? 'in-progress' : 'complete';
  const storedCompletedCount = Number(data.completedCount ?? data.tasksCompleted ?? data.completedTasks);
  const completedCount = Object.keys(taskResults).length
    ? Object.keys(taskResults).length
    : Number.isFinite(storedCompletedCount)
      ? Math.max(0, Math.min(tasks.length, storedCompletedCount))
      : status === 'complete' ? tasks.length : 0;
  return {
    id,
    patientRecordId: typeof data.patientRecordId === 'string' ? data.patientRecordId : undefined,
    patientId: String(data.patientId ?? data.patientRecordId ?? ''),
    patientName: String(data.patientName ?? data.name ?? ''),
    date: assessmentDate,
    assessmentDate,
    therapistName: String(data.therapistName ?? DEFAULT_THERAPIST_NAME),
    totalScore,
    fallRiskLevel: String(data.fallRiskLevel ?? getRiskLevel(totalScore)),
    status,
    taskResults,
    strengths: Array.isArray(data.strengths) ? data.strengths.map(String) : [],
    areasOfDifficulty: Array.isArray(data.areasOfDifficulty) ? data.areasOfDifficulty.map(String) : [],
    completedCount,
  };
}

function getHistoryHighlights(history: AssessmentHistory | undefined): { strengths: string[]; difficulties: string[] } {
  if (!history) return { strengths: [], difficulties: [] };
  const scoredTasks = tasks.filter((task) => history.taskResults[String(task.number)]);
  return {
    strengths: history.strengths.length ? history.strengths : scoredTasks.filter((task) => history.taskResults[String(task.number)].score >= 3).map((task) => task.title),
    difficulties: history.areasOfDifficulty.length ? history.areasOfDifficulty : scoredTasks.filter((task) => history.taskResults[String(task.number)].score < 3).map((task) => task.title),
  };
}

type FrameMovementMetrics = {
  trunkAngle: number;
  weightShift: number;
  trunkNeutral: boolean;
  weightNeutral: boolean;
};

function midpointX(points: Array<PoseKeypoint | undefined>): number | null {
  const validPoints = points.filter((point): point is PoseKeypoint => Boolean(point));
  if (!validPoints.length) return null;
  return validPoints.reduce((sum, point) => sum + point.x, 0) / validPoints.length;
}

function shouldRotatePoseCoordinates(namedKeypoints: Record<string, PoseKeypoint>): boolean {
  const leftShoulder = getNamedPosePoint(namedKeypoints, ['left_shoulder']);
  const rightShoulder = getNamedPosePoint(namedKeypoints, ['right_shoulder']);
  if (!leftShoulder || !rightShoulder) return false;

  // Shoulders are naturally side-by-side (horizontal). If TFJS processed a
  // sideways video, the shoulders will appear stacked vertically.
  const horizontalDist = Math.abs(leftShoulder.x - rightShoulder.x);
  const verticalDist = Math.abs(leftShoulder.y - rightShoulder.y);

  return verticalDist > horizontalDist;
}

function rotatePosePoint(point: PoseKeypoint | undefined): PoseKeypoint | undefined {
  if (!point) return undefined;
  return {
    ...point,
    x: point.y,
    y: 100 - point.x,
  };
}

function getFrameMovementMetrics(frame: PoseFrame): FrameMovementMetrics {
  const namedKeypoints = getNamedKeypoints(frame.keypoints);
  let leftShoulder = getNamedPosePoint(namedKeypoints, ['left_shoulder']);
  let rightShoulder = getNamedPosePoint(namedKeypoints, ['right_shoulder']);
  let leftHip = getNamedPosePoint(namedKeypoints, ['left_hip']);
  let rightHip = getNamedPosePoint(namedKeypoints, ['right_hip']);
  let leftAnkle = getNamedPosePoint(namedKeypoints, ['left_ankle']);
  let rightAnkle = getNamedPosePoint(namedKeypoints, ['right_ankle']);
  if (shouldRotatePoseCoordinates(namedKeypoints)) {
    leftShoulder = rotatePosePoint(leftShoulder);
    rightShoulder = rotatePosePoint(rightShoulder);
    leftHip = rotatePosePoint(leftHip);
    rightHip = rotatePosePoint(rightHip);
    leftAnkle = rotatePosePoint(leftAnkle);
    rightAnkle = rotatePosePoint(rightAnkle);
  }
  const shoulderMidX = midpointX([leftShoulder, rightShoulder]);
  const hipMidX = midpointX([leftHip, rightHip]);
  const shoulderMidY = leftShoulder && rightShoulder
    ? (leftShoulder.y + rightShoulder.y) / 2
    : leftShoulder?.y ?? rightShoulder?.y;
  const hipMidY = leftHip && rightHip
    ? (leftHip.y + rightHip.y) / 2
    : leftHip?.y ?? rightHip?.y;
  const trunkAngle = shoulderMidX !== null
    && hipMidX !== null
    && shoulderMidY !== undefined
    && hipMidY !== undefined
    ? Math.abs(Math.atan2(
      shoulderMidX - hipMidX,
      hipMidY - shoulderMidY,
    ) * (180 / Math.PI))
    : 0;

  const confidentAnkles = [leftAnkle, rightAnkle]
    .filter((point): point is PoseKeypoint => Boolean(point))
    .filter((point) => getPosePointConfidence(point) >= 0.25);
  const shoulderWidth = leftShoulder && rightShoulder
    ? Math.max(Math.abs(leftShoulder.x - rightShoulder.x), 12)
    : 18;
  const ankleOffsets = hipMidX === null
    ? []
    : confidentAnkles.map((point) => Math.abs(point.x - hipMidX));
  const rawLateralOffset = ankleOffsets.length >= 2
    ? Math.abs(ankleOffsets[0] - ankleOffsets[1])
    : shoulderMidX !== null && hipMidX !== null
      ? Math.abs(shoulderMidX - hipMidX)
      : ankleOffsets.length === 1
        ? ankleOffsets[0]
        : 0;
  // Coordinates are already 0-100%; normalize lateral offset by shoulder width
  // so small camera-distance variations don't inflate asymmetry.
  const weightShift = (rawLateralOffset / shoulderWidth) * 100;
  return {
    trunkAngle,
    weightShift: Math.min(100, weightShift),
    trunkNeutral: shoulderMidX === null || hipMidX === null || shoulderMidY === undefined || hipMidY === undefined,
    weightNeutral: hipMidX === null || (ankleOffsets.length === 0 && shoulderMidX === null),
  };
}

function selectRepresentativeFrame(frames: PoseFrame[]): number {
  if (!frames.length) return -1;

  // A failed frame should not make an otherwise successful MoveNet capture
  // look like a fallback analysis. Prefer real inference frames whenever at
  // least one is available, then apply the same clinical-deviation ranking.
  const candidateFrames = frames.some((frame) => frame.source === 'movenet')
    ? frames
      .map((frame, index) => ({ frame, index }))
      .filter(({ frame }) => frame.source === 'movenet')
    : frames.map((frame, index) => ({ frame, index }));
  const confidentFrames = candidateFrames
    .filter(({ frame }) => frame.confidence >= LOW_CONFIDENCE_THRESHOLD);

  if (confidentFrames.length) {
    return confidentFrames.reduce((best, candidate) => {
      const bestMetrics = getFrameMovementMetrics(best.frame);
      const candidateMetrics = getFrameMovementMetrics(candidate.frame);
      const bestDeviation = (bestMetrics.trunkAngle ?? 0) + (bestMetrics.weightShift ?? 0) * 0.25;
      const candidateDeviation = (candidateMetrics.trunkAngle ?? 0) + (candidateMetrics.weightShift ?? 0) * 0.25;
      return candidateDeviation > bestDeviation ? candidate : best;
    }).index;
  }

  // Preserve a usable frame for poor captures. The highest-confidence frame
  // gives the therapist something concrete to review instead of a blank state.
  const highestConfidenceCandidate = selectHighestConfidenceFrameIndex(candidateFrames.map(({ frame }) => frame));
  return candidateFrames[highestConfidenceCandidate]?.index ?? 0;
}

type AssistanceLevel = 'none' | 'supervision' | 'help';

function getBergTaskGroup(taskNumber: number): 'static' | 'transition' | 'reach' | 'turn_step' {
  if ([1, 4, 5].includes(taskNumber)) return 'transition';
  if ([8, 9].includes(taskNumber)) return 'reach';
  if ([10, 11, 12].includes(taskNumber)) return 'turn_step';
  return 'static';
}

function computePoseSuggestedScore(
  task: AssessmentTask,
  frames: PoseFrame[],
  trunkSway: number,
  weightShift: number,
  armReach: number,
  confidence: number,
): number {
  const group = getBergTaskGroup(task.number);
  const shoulderMidYs = frames
    .map((f) => {
      const named = getNamedKeypoints(f.keypoints);
      const ls = getNamedPosePoint(named, ['left_shoulder']);
      const rs = getNamedPosePoint(named, ['right_shoulder']);
      if (ls && rs) return (ls.y + rs.y) / 2;
      return ls?.y ?? rs?.y ?? null;
    })
    .filter((y): y is number => y !== null);
  const verticalRange = shoulderMidYs.length >= 2
    ? Math.max(...shoulderMidYs) - Math.min(...shoulderMidYs)
    : 0;

  const shoulderWidths = frames
    .map((f) => {
      const named = getNamedKeypoints(f.keypoints);
      const ls = getNamedPosePoint(named, ['left_shoulder']);
      const rs = getNamedPosePoint(named, ['right_shoulder']);
      return ls && rs ? Math.abs(ls.x - rs.x) : null;
    })
    .filter((w): w is number => w !== null);
  const shoulderWidthRange = shoulderWidths.length >= 2
    ? Math.max(...shoulderWidths) - Math.min(...shoulderWidths)
    : 0;

  let score = task.defaultScore;
  if (group === 'static') {
    if (trunkSway < 6 && weightShift < 8 && confidence >= 0.45) score = 4;
    else if (trunkSway < 12 && weightShift < 15) score = 3;
    else if (trunkSway < 20 && weightShift < 25) score = 2;
    else score = 1;
  } else if (group === 'transition') {
    if (verticalRange >= 6 && trunkSway < 15 && weightShift < 18) score = 4;
    else if (trunkSway < 18 && weightShift < 22) score = 3;
    else score = 2;
  } else if (group === 'reach') {
    if (armReach > 16 && weightShift < 25) score = 4;
    else if (armReach > 10 && weightShift < 28) score = 3;
    else score = 2;
  } else {
    // turn_step: reward observed rotation/step and tolerate normal turning sway
    if ((shoulderWidthRange > 4 || armReach > 12) && trunkSway < 24 && weightShift < 22) score = 4;
    else if (trunkSway < 28 && weightShift < 26) score = 3;
    else score = 2;
  }
  return Math.max(0, Math.min(4, score));
}

function applyClinicalModifiers(
  baseScore: number,
  usedHands: boolean,
  assistance: AssistanceLevel,
): number {
  let score = baseScore;
  if (usedHands) {
    score = Math.min(3, Math.max(0, score - 1));
  }
  if (assistance === 'supervision') {
    score = Math.min(2, score);
  } else if (assistance === 'help') {
    score = Math.min(1, score);
  }
  return Math.max(0, Math.min(4, score));
}

function buildMovementAnalysis(
  task: AssessmentTask,
  frames: PoseFrame[],
  media: Pick<MovementAnalysis, 'thumbnailUri' | 'thumbnailWidth' | 'thumbnailHeight' | 'videoUri' | 'representativeFrame' | 'allFramesData'> & {
    representativeFrameUri?: string;
    durationSeconds?: number;
  } = {},
): MovementAnalysis {
  if (!frames.length || frames.some(frame => frame.source !== 'movenet')) {
    return {
      frames: 0,
      confidence: 0,
      isLowConfidenceCapture: false,
      trunkSway: 0,
      weightShift: 0,
      armReach: 0,
      stabilityHoldDuration: 0,
      observations: [
        'No usable pose frames were captured',
        'Review the task directly with the patient',
        'Use therapist observation to confirm the score',
      ],
      suggestedScore: -1,
      representativeFrameUri: '',
      ...media,
      allFramesData: media.allFramesData ?? [],
    };
  }
  const frameMetrics = frames.map(getFrameMovementMetrics);
  const trunkAngles = frameMetrics
    .filter(({ trunkNeutral }) => !trunkNeutral)
    .map(({ trunkAngle }) => trunkAngle);
  const calculatedTrunkSway = trunkAngles.length
    ? Math.max(...trunkAngles) - Math.min(...trunkAngles)
    : 0;
  const trunkSway = Math.min(calculatedTrunkSway, 90);
  const weightShiftSamples = frameMetrics
    .filter(({ weightNeutral }) => !weightNeutral)
    .map(({ weightShift }) => weightShift);
  const calculatedWeightShift = weightShiftSamples.length
    ? weightShiftSamples.reduce((sum, value) => sum + value, 0) / weightShiftSamples.length
    : 0;
  const weightShift = Math.min(calculatedWeightShift, 100);
  const armReach = frames.reduce((maximum, frame) => {
    const namedKeypoints = getNamedKeypoints(frame.keypoints);
    const shoulder = getNamedPosePoint(namedKeypoints, ['left_shoulder', 'right_shoulder']);
    const wrist = getNamedPosePoint(namedKeypoints, ['left_wrist', 'right_wrist']);
    if (!shoulder || !wrist) return maximum;
    return Math.max(maximum, Math.hypot(wrist.x - shoulder.x, wrist.y - shoulder.y));
  }, 0);
  const confidence = frames.reduce((sum, frame) => sum + frame.confidence, 0) / frames.length;
  const measuredDuration = frames.length > 1
    ? Math.max(0, (frames[frames.length - 1].capturedAt - frames[0].capturedAt) / 1000)
    : 0;
  const stabilityHoldDuration = Math.max(
    measuredDuration,
    media.durationSeconds ?? 0,
  );
  const observations = [
    trunkSway < 8
      ? `Trunk remained controlled during ${task.title.toLowerCase()}`
      : `Trunk sway of ${trunkSway.toFixed(1)}° detected`,
    weightShift < 8
      ? 'Weight sharing stayed relatively even'
      : `Weight-shift asymmetry of ${weightShift.toFixed(1)}% detected`,
    armReach > 18
      ? `Observed ${task.title.toLowerCase()} movement across the captured frames`
      : 'Limited upper-limb reach detected',
    `Stable hold observed for ${stabilityHoldDuration.toFixed(1)} seconds`,
  ];
  const representativeIndex = selectRepresentativeFrame(frames);
  const representativeFrame = frames[representativeIndex];
  const representativeFrameUri = media.representativeFrameUri ?? media.thumbnailUri ?? '';
  const suggestedScore = computePoseSuggestedScore(
    task,
    frames,
    trunkSway,
    weightShift,
    armReach,
    confidence,
  );
  return {
    frames: frames.length,
    confidence,
    isLowConfidenceCapture: representativeFrame.confidence < LOW_CONFIDENCE_THRESHOLD,
    trunkSway,
    weightShift,
    armReach,
    stabilityHoldDuration,
    observations,
    suggestedScore,
    poseKeypoints: representativeFrame?.keypoints,
    poseSource: 'movenet',
    poseImageWidth: representativeFrame?.imageWidth,
    poseImageHeight: representativeFrame?.imageHeight,
    ...media,
    representativeFrameUri,
    allFramesData: media.allFramesData ?? [],
    representativeFrame: media.representativeFrame
      ?? representativeIndex + 1,
  };
}

function historyBelongsToPatient(history: AssessmentHistory, patient: Patient): boolean {
  return Boolean(patient.recordId && history.patientRecordId === patient.recordId);
}

function mostRecentPatient(patients: Patient[], visits: AssessmentHistory[]) {
  // loadCloudRecords returns visits newest first. Firestore patient order is unrelated.
  const byId = new Map(patients.filter(p => p.recordId).map(p => [p.recordId, p]));
  for (const visit of visits) {
    const owner = visit.patientRecordId && byId.get(visit.patientRecordId);
    if (owner) return owner;
  }
  return patients[0] ?? initialPatient;
}

function patientSessionKey(patient: Patient): string {
  return patient.recordId ?? patient.id;
}

async function loadCloudRecords(therapistUid: string, role: UserRole = 'patient', clinicId: string = '', patientId: string = ''): Promise<{ patients: Patient[]; histories: AssessmentHistory[] }> {
  if (!therapistUid) {
    throw new Error('A signed-in user is required to load clinical records.');
  }
  if (role === 'patient' && !patientId) {
    return { patients: [], histories: [] };
  }
  if (!clinicId || clinicId === 'pending') throw new Error('A clinic assignment is required.');
  const scope = [where('clinicId', '==', clinicId)];
  if (role === 'therapist') scope.push(where('therapistUid', '==', therapistUid));
  const patientDocs = role === 'patient'
    ? [await getDocFromServer(doc(db, 'patients', patientId))]
    : (await getDocs(query(collection(db, 'patients'), ...scope))).docs;
  const patients = patientDocs.filter(item => item.exists()).map(item =>
    patientFromFirestore(item.data() as Record<string, unknown>, item.id));
  if (role === 'patient') scope.push(where('patientRecordId', '==', patientId));
  const assessmentSnapshot = await getDocs(query(collection(db, 'assessments'), ...scope));
  const histories = Array.from(new Map(
    assessmentSnapshot.docs.map((item) => [item.id, historyFromFirestore(item.data() as Record<string, unknown>, item.id)] as const),
  ).values())
    .sort((left, right) => right.assessmentDate.localeCompare(left.assessmentDate));
  return { patients, histories };
}

const menuItems = [
  { label: 'New Patient', caption: 'Register a patient', icon: 'user-plus', screen: 'patient-register' as Screen },
  { label: 'Existing Patients', caption: 'View patient records', icon: 'users', screen: 'patients' as Screen },
  { label: 'New Assessment', caption: 'Start a Berg assessment', icon: 'clipboard', screen: 'overview' as Screen },
  { label: 'Patient Progress', caption: 'Track improvement', icon: 'trending-up', screen: 'progress' as Screen },
  { label: 'Learning & Guide', caption: 'BBS instructions & tips', icon: 'book-open', screen: 'guide' as Screen },
  { label: 'Settings', caption: 'App preferences', icon: 'settings', screen: 'settings' as Screen },
];

function Icon({ name, size = 20, color }: { name: string; size?: number; color: string }) {
  return <Feather name={name as keyof typeof Feather.glyphMap} size={size} color={color} />;
}

function LogoMark({ small = false }: { small?: boolean }) {
  return (
    <View style={[styles.logoMark, small && styles.logoMarkSmall]}>
      <Svg width={small ? 42 : 92} height={small ? 42 : 92} viewBox="0 0 100 100" accessibilityLabel="AI Balance Assist brain and balance icon">
        <Path d="M40 18c-7-5-15 1-14 9-8 1-11 11-5 16-6 7 0 17 9 17 2 8 12 11 18 5 5 6 16 3 17-5 9 0 15-10 9-17 6-5 3-15-5-16 1-8-7-14-14-9-5-7-13-7-15 0Z" fill="#EFF3FF" stroke="#6F7ED6" strokeWidth="2.5" strokeLinejoin="round" />
        <Path d="M38 26c4 3 4 7 1 10m-10 1c5-1 8 2 8 6m-4 9c5-1 9 2 10 7m11-33c-4 3-4 7-1 10m10 1c-5-1-8 2-8 6m4 9c-5-1-9 2-10 7M47 19v39" fill="none" stroke="#8795E5" strokeWidth="2" strokeLinecap="round" />
        <Circle cx="72" cy="51" r="6" fill="#3856BC" />
        <Path d="M72 59v19m-11-13 11-7 11 7M64 91l8-13 8 13" fill="none" stroke="#3856BC" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
        <Line x1="56" y1="92" x2="88" y2="92" stroke="#92A0E7" strokeWidth="2.2" strokeLinecap="round" />
      </Svg>
    </View>
  );
}

function PrimaryButton({
  label,
  onPress,
  icon,
  light = false,
  disabled = false,
  loading = false,
}: {
  label: string;
  onPress: () => void;
  icon?: string;
  light?: boolean;
  disabled?: boolean;
  loading?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      testID={`button-${label.toLowerCase().replaceAll(' ', '-')}`}
      disabled={disabled}
      onPress={() => {
        Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => [
        styles.primaryButton,
        light && { backgroundColor: colors.card },
        disabled && styles.buttonDisabled,
        pressed && { opacity: 0.82, transform: [{ scale: 0.985 }] },
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={light ? colors.primary : colors.primaryForeground} /> : <Text style={[styles.primaryButtonText, light && { color: colors.primary }]}>{label}</Text>}
      {!loading && icon ? <Icon name={icon} size={17} color={light ? colors.primary : colors.primaryForeground} /> : null}
    </Pressable>
  );
}

function OutlineButton({ label, onPress, icon, disabled = false }: { label: string; onPress: () => void; icon?: string; disabled?: boolean }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.outlineButton, disabled && styles.buttonDisabled, pressed && { opacity: 0.7 }]}
    >
      {icon ? <Icon name={icon} size={16} color={colors.primary} /> : null}
      <Text style={styles.outlineButtonText}>{label}</Text>
    </Pressable>
  );
}

function ScreenHeader({ title, onBack, action }: { title: string; onBack?: () => void; action?: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={styles.screenHeader}>
      <View style={styles.headerLeft}>
        {onBack ? (
          <Pressable onPress={onBack} hitSlop={12} style={styles.backButton}>
            <Icon name="chevron-left" size={22} color={colors.ink} />
          </Pressable>
        ) : null}
        <Text style={styles.headerTitle}>{title}</Text>
      </View>
      {action}
    </View>
  );
}

function BottomNav({ active, onNavigate, t = defaultTranslate }: { active: string; onNavigate: (screen: Screen) => void; t?: Translator }) {
  const colors = useColors();
  const items = [
    { label: t('home'), icon: 'home', screen: 'home' as Screen },
    { label: t('patients'), icon: 'users', screen: 'patients' as Screen },
    { label: t('reports'), icon: 'bar-chart-2', screen: 'reports' as Screen },
    { label: t('more'), icon: 'grid', screen: 'settings' as Screen },
  ];
  return (
    <View style={styles.bottomNav}>
      {items.map((item) => {
        const selected = active === item.screen;
        return (
          <Pressable key={item.label} onPress={() => onNavigate(item.screen)} style={styles.navItem}>
            <Icon name={item.icon} size={19} color={selected ? colors.primary : colors.mutedForeground} />
            <Text style={[styles.navLabel, selected && { color: colors.primary, fontWeight: '700' }]}>{item.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function SectionTitle({ eyebrow, title, action, onAction }: { eyebrow?: string; title: string; action?: string; onAction?: () => void }) {
  const colors = useColors();
  return (
    <View style={styles.sectionTitleRow}>
      <View>
        {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {action ? <Text onPress={onAction} style={{ color: colors.primary, fontSize: 12, fontWeight: '700' }}>{action}</Text> : null}
    </View>
  );
}

function AppShell({
  children,
  screen,
  onNavigate,
  t = defaultTranslate,
  noNav = false,
}: {
  children: React.ReactNode;
  screen: Screen;
  onNavigate: (screen: Screen) => void;
  t?: Translator;
  noNav?: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={[styles.container, { backgroundColor: colors.background, paddingTop: Math.max(insets.top, Platform.OS === 'web' ? 12 : 0), paddingBottom: noNav ? insets.bottom : 0, ...(Platform.OS === 'web' ? { maxWidth: 480, width: '100%', alignSelf: 'center' as const } : {}) }]}>
        {children}
        {!noNav ? <BottomNav active={screen} onNavigate={onNavigate} t={t} /> : null}
      </View>
    </View>
  );
}

function LoginScreen({ onLogin, onRegister, onForgotPassword, error, busy }: { onLogin: (email: string, password: string) => void; onRegister: () => void; onForgotPassword: (prefillEmail: string) => void; error?: string; busy?: boolean }) {
  const colors = useColors();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  return (
    <View style={styles.authScreen}>
      <LinearGradient colors={['#E8E9FF', '#F5F7FB']} style={styles.authGlow} />
      <View style={styles.authContent}>
        <LogoMark />
        <Text style={styles.authBrand}>AI Balance Assist</Text>
        <Text style={styles.authSubtitle}>Berg Balance Scale</Text>
        <Text style={styles.authHeading}>Welcome back</Text>
        <Text style={styles.authHint}>Sign in to continue your smarter assessment workflow.</Text>
        <View style={styles.form}>
          <View style={styles.inputWrap}>
            <Icon name="mail" size={17} color={colors.mutedForeground} />
            <TextInput value={email} onChangeText={setEmail} placeholder="Email / Username" placeholderTextColor={colors.mutedForeground} style={styles.input} autoCapitalize="none" keyboardType="email-address" />
          </View>
          <View style={styles.inputWrap}>
            <Icon name="lock" size={17} color={colors.mutedForeground} />
            <TextInput value={password} onChangeText={setPassword} placeholder="Password" placeholderTextColor={colors.mutedForeground} style={styles.input} secureTextEntry={!showPassword} />
            <Pressable onPress={() => setShowPassword((prev) => !prev)} hitSlop={8}>
              <Icon name={showPassword ? 'eye-off' : 'eye'} size={17} color={colors.mutedForeground} />
            </Pressable>
          </View>
        </View>
        {error ? <Text style={styles.authError}>{error}</Text> : null}
        <View style={styles.authActions}>
          <PrimaryButton label={busy ? 'Signing in…' : 'Log in'} onPress={() => onLogin(email.trim(), password)} icon="arrow-right" disabled={busy} loading={busy} />
          <OutlineButton label="Create New Account" onPress={onRegister} disabled={busy} />
        </View>
        <Pressable onPress={() => onForgotPassword(email.trim())} disabled={busy}>
          <Text style={styles.forgot}>Forgot Password?</Text>
        </Pressable>
      </View>
      <Text style={styles.authFooter}>Secure clinical workspace · v1.0</Text>
    </View>
  );
}

function ForgotPasswordScreen({ initialEmail, onBack, onSendReset }: { initialEmail: string; onBack: () => void; onSendReset: (email: string) => Promise<void> }) {
  const colors = useColors();
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState('');
  const handleSubmit = async () => {
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSendReset(trimmed);
      setSentTo(trimmed);
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? String((err as { code: string }).code) : '';
      if (code.includes('invalid-email')) setError('Please enter a valid email address.');
      else if (code.includes('user-not-found')) setSentTo(trimmed);
      else if (code.includes('too-many-requests')) setError('Too many requests. Please wait a few minutes and try again.');
      else setError('Could not send password reset email. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell screen="forgot-password" onNavigate={() => {}} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <ScreenHeader title="Reset password" onBack={onBack} />
        <View style={styles.authFormIntro}>
          <Text style={styles.pageTitle}>Forgot your password?</Text>
          <Text style={styles.pageSubtitle}>Enter your account email to request a password reset link.</Text>
        </View>
        <Text style={styles.fieldLabel}>Account email *</Text>
        <TextInput
          value={email}
          onChangeText={setEmail}
          placeholder="name@clinic.com"
          placeholderTextColor={colors.mutedForeground}
          style={styles.textField}
          autoCapitalize="none"
          keyboardType="email-address"
          maxLength={120}
        />
        <View style={styles.spacer20} />
        {error ? <Text style={styles.authError}>{error}</Text> : null}
        {sentTo ? (
          <Text style={styles.pageSubtitle}>If an account exists for {sentTo}, check your inbox and spam folder. If the link expires, request a new one.</Text>
        ) : null}
        <PrimaryButton label={busy ? 'Sending link…' : sentTo ? 'Resend reset link' : 'Send reset link'} onPress={() => void handleSubmit()} icon="mail" disabled={busy} loading={busy} />
      </ScrollView>
    </AppShell>
  );
}

function VerifyEmailScreen({ email, initialError, onCheckVerified, onResend, onLogout }: { email: string; initialError?: string; onCheckVerified: () => Promise<boolean>; onResend: () => Promise<void>; onLogout: () => void }) {
  const colors = useColors();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(initialError ?? '');
  const handleCheck = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const verified = await onCheckVerified();
      if (!verified) {
        setError('Your email is not verified yet. Please click the link in your inbox (or spam folder) and try again.');
      }
    } catch {
      setError('Could not check verification status. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await onResend();
      setMessage(`Verification link sent to ${email}.`);
    } catch {
      setError('Could not resend verification email right now. Please wait a moment and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell screen="verify-email" onNavigate={() => {}} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.authFormIntro}>
          <Text style={styles.pageTitle}>Verify your email address</Text>
          <Text style={styles.pageSubtitle}>
            Check {email || 'your email'} for a verification link. If it expires, request a new one.
          </Text>
        </View>
        {error ? <Text style={styles.authError}>{error}</Text> : null}
        {message ? (
          <View style={[styles.formCard, { backgroundColor: '#EEF8F2', borderColor: '#B8E2C8', marginBottom: 14 }]}>
            <Text style={[styles.pageSubtitle, { color: '#1F6D45', marginTop: 0 }]}>{message}</Text>
          </View>
        ) : null}
        <View style={{ gap: 10, marginTop: 8 }}>
          <PrimaryButton label={busy ? 'Checking…' : "I've Verified — Continue"} onPress={() => void handleCheck()} icon="check" disabled={busy} loading={busy} />
          <OutlineButton label="Resend Verification Email" onPress={() => void handleResend()} icon="mail" disabled={busy} />
          <OutlineButton label="Back to Sign In" onPress={onLogout} icon="log-out" disabled={busy} />
        </View>
        <Text style={[styles.pageSubtitle, { color: colors.mutedForeground, marginTop: 18, fontSize: 12 }]}>
          Tip: If you don&apos;t see it, check your Spam or Promotions folder.
        </Text>
      </ScrollView>
    </AppShell>
  );
}

function PatientLinkScreen({ email, onLinkPatient, onLogout }: { email: string; onLinkPatient: (patientId: string, code: string) => Promise<void>; onLogout: () => void }) {
  const colors = useColors();
  const [code, setCode] = useState('');
  const [clinic, setClinic] = useState('');
  const [status, setStatus] = useState('');
  const [patientIdInput, setPatientIdInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleVerify = async () => {
    const cleaned = sanitizeInput(patientIdInput).trim();
    if (!/^[A-Za-z0-9_-]{2,32}$/.test(cleaned)) {
      setError('Enter the exact Patient ID provided by your therapist (2-32 letters, numbers, - or _).');
      return;
    }
    if (!/^[a-f0-9]{32}$/i.test(code.trim())) {
      setError('Enter the 32-character code from your therapist.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onLinkPatient(cleaned, code.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify Patient ID.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell screen="patient-link" onNavigate={() => {}} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.authFormIntro}>
          <Text style={styles.pageTitle}>Patient Report Access</Text>
          <Text style={styles.pageSubtitle}>
            Signed in as {email}. Enter the Patient ID and private code provided by your therapist to view and print your personal Berg Balance reports.
          </Text>
        </View>
        <Text style={styles.fieldLabel}>Patient ID *</Text>
        <TextInput
          value={patientIdInput}
          onChangeText={(val) => setPatientIdInput(sanitizeInput(val))}
          placeholder="e.g. PT-1042"
          placeholderTextColor={colors.mutedForeground}
          style={styles.textField}
          autoCapitalize="none" autoCorrect={false}
          maxLength={32}
        />
        <Text style={styles.fieldLabel}>One-time code *</Text>
        <TextInput value={code} onChangeText={setCode} placeholder="32-character code" maxLength={32} autoCapitalize="none" autoCorrect={false} style={styles.textField} />
        <View style={styles.spacer20} />
        {error ? <Text style={styles.authError}>{error}</Text> : null}
        <View style={{ gap: 10 }}>
          <PrimaryButton label={busy ? 'Verifying ID…' : 'Verify & View My Reports'} onPress={() => void handleVerify()} icon="shield" disabled={busy} loading={busy} />
          <Text style={styles.fieldLabel}>Joining as staff?</Text>
          <TextInput value={clinic} onChangeText={setClinic} autoCapitalize="none" autoCorrect={false} maxLength={128} placeholder="Clinic ID from your administrator" style={styles.textField} />
          <OutlineButton label="Request clinic approval" disabled={busy || !clinic.trim()} onPress={async () => {
            setBusy(true);
            try {
              await clinicalRequest('clinic/request', { clinicId: clinic.trim() });
              setStatus('Request sent. Sign out and sign in again after approval.');
            } catch { setStatus('Request failed. Check your clinic ID or contact your administrator.'); }
            finally { setBusy(false); }
          }} />
          {status ? <Text style={styles.pageSubtitle}>{status}</Text> : null}
          <OutlineButton label="Sign Out" onPress={onLogout} icon="log-out" disabled={busy} />
        </View>
      </ScrollView>
    </AppShell>
  );
}

function RegisterScreen({ onBack, onSave, error, busy }: { onBack: () => void; onSave: (name: string, email: string, password: string) => void; error?: string; busy?: boolean }) {
  const colors = useColors();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <AppShell screen="register" onNavigate={() => {}} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <ScreenHeader title="Create account" onBack={onBack} />
        <View style={styles.authFormIntro}>
          <Text style={styles.pageTitle}>Set up your workspace</Text>
          <Text style={styles.pageSubtitle}>Create a secure account for your rehabilitation team.</Text>
        </View>
        <Text style={styles.fieldLabel}>Full name</Text>
        <TextInput value={name} onChangeText={setName} placeholder="Your name" placeholderTextColor={colors.mutedForeground} style={styles.textField} />
        <Text style={styles.fieldLabel}>Work email</Text>
        <TextInput value={email} onChangeText={setEmail} placeholder="name@clinic.com" placeholderTextColor={colors.mutedForeground} style={styles.textField} autoCapitalize="none" />
        <Text style={styles.fieldLabel}>Password</Text>
        <TextInput value={password} onChangeText={setPassword} placeholder="At least 12 characters" placeholderTextColor={colors.mutedForeground} style={styles.textField} secureTextEntry />
        <View style={styles.spacer20} />
        {error ? <Text style={styles.authError}>{error}</Text> : null}
        <PrimaryButton label={busy ? 'Creating account…' : 'Create account'} onPress={() => onSave(name.trim(), email.trim(), password)} icon="arrow-right" disabled={busy} loading={busy} />
      </ScrollView>
    </AppShell>
  );
}

function HomeScreen({ unread, onNavigate, onOpenRecent, patient, latestHistory, therapistName, userRole, greetingText, t }: { onNavigate: (screen: Screen) => void; unread: number; onOpenRecent: () => void; patient: Patient; latestHistory?: AssessmentHistory; therapistName: string; userRole: UserRole; greetingText: string; t: Translator }) {
  const latestScore = latestHistory?.totalScore ?? 0;
  const isReadOnly = userRole === 'patient';
  const roleTag = userRole === 'admin' ? 'CLINIC ADMIN' : isReadOnly ? 'PATIENT PORTAL · READ-ONLY' : 'THERAPIST';
  const visibleMenuItems = isReadOnly
    ? menuItems.filter((item) => item.screen === 'reports' || item.screen === 'progress')
    : menuItems;
  const guardWriteNav = (target: Screen) => {
    if (isReadOnly && (target === 'patient-register' || target === 'overview')) {
      onNavigate('reports');
      return;
    }
    onNavigate(target);
  };
  return (
    <AppShell screen="home" onNavigate={onNavigate} t={t}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={styles.homeHeader}>
          <View>
            <Text style={styles.eyebrow}>{roleTag}</Text>
            <Text style={styles.greeting}>{greetingText}, {getTherapistFirstName(therapistName)}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={'Notifications, ' + unread + ' unread'}
            onPress={() => onNavigate('notifications')} style={[styles.avatar, { flexDirection: 'row', gap: 3, minWidth: 60 }]}>
            <Icon name="bell" size={18} color="#5148B9" />
            <Text style={styles.avatarText}>{unread}</Text>
          </Pressable>
        </View>
        <LinearGradient colors={['#443BA4', '#5D55C8']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.heroCard}>
          <View style={styles.heroOrb} />
          <Text style={styles.heroKicker}>AI-POWERED</Text>
          <Text style={styles.heroTitle}>Berg Balance{'\n'}Assessment</Text>
          <Text style={styles.heroBody}>Assist · Guide · Improve</Text>
          <Pressable style={styles.heroButton} onPress={() => guardWriteNav(isReadOnly ? 'reports' : 'overview')}>
            <Text style={styles.heroButtonText}>{isReadOnly ? 'View My Reports' : t('startAssessment')}</Text>
            <Icon name="arrow-up-right" size={16} color="#443BA4" />
          </Pressable>
          <View style={styles.heroIcon}><Icon name="activity" size={42} color="rgba(255,255,255,0.9)" /></View>
        </LinearGradient>
        <SectionTitle eyebrow={t('quickActions')} title={t('whatWouldYouLike')} />
        <View style={styles.actionGrid}>
          {visibleMenuItems.map((item) => (
            <Pressable key={item.label} onPress={() => guardWriteNav(item.screen)} style={({ pressed }) => [styles.actionCard, pressed && { opacity: 0.75 }]}>
              <View style={styles.actionIcon}><Icon name={item.icon} size={18} color="#5148B9" /></View>
              <View style={styles.actionCopy}>
                <Text style={styles.actionLabel}>{item.label}</Text>
                <Text style={styles.actionCaption}>{item.caption}</Text>
              </View>
            </Pressable>
          ))}
        </View>
        <SectionTitle eyebrow={t('recentAssessment')} title={t('keepGoing')} action={t('viewAll')} onAction={() => onNavigate('progress')} />
         <Pressable style={styles.recentCard} onPress={isReadOnly ? () => onNavigate('reports') : onOpenRecent}>
          <View style={styles.patientMiniAvatar}><Icon name="user" size={17} color="#5148B9" /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.recentName}>{patient.name}</Text>
             <Text style={styles.recentMeta}>Berg Balance Scale · {latestHistory ? formatDate(latestHistory.date) : 'No assessment yet'}</Text>
          </View>
           <View style={styles.scoreBadge}><Text style={styles.scoreBadgeText}>{latestHistory ? `${latestScore}/56` : '—'}</Text><Text style={styles.scoreBadgeLabel}>{getAssessmentStatusLabel(latestHistory)}</Text></View>
        </Pressable>
      </ScrollView>
    </AppShell>
  );
}

function PatientRegistration({ patient, onBack, onStart }: { patient: Patient; onBack: () => void; onStart: (patient: Patient) => Promise<void> }) {
  const colors = useColors();
  const [draft, setDraft] = useState(patient);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [diagnosisOpen, setDiagnosisOpen] = useState(false);
  const [dateEditorOpen, setDateEditorOpen] = useState(false);
  const [dateDraft, setDateDraft] = useState(patient.assessmentDate?.slice(0, 10) ?? new Date().toISOString().slice(0, 10));
  const [isSaving, setIsSaving] = useState(false);
  const update = (key: keyof Patient, value: string) => setDraft((current) => ({ ...current, [key]: sanitizeInput(value) }));
  const fieldStyle = (key: string) => [styles.textField, errors[key] ? styles.fieldError : null];
  const validate = () => {
    const cleanedId = sanitizeInput(draft.id).trim();
    const cleanedName = sanitizeInput(draft.name).trim();
    const cleanedAge = sanitizeInput(draft.age).trim();
    const cleanedDiagnosis = sanitizeInput(draft.diagnosis).trim();
    const cleanedTherapist = sanitizeInput(draft.therapistName).trim();

    const nextErrors: Record<string, string> = {};
    if (!cleanedId) nextErrors.id = 'Patient ID is required';
    else if (!/^[A-Za-z0-9_-]{2,32}$/.test(cleanedId)) nextErrors.id = 'Use 2-32 letters, numbers, - or _ only';

    if (!cleanedName) nextErrors.name = 'Patient full name is required';
    else if (!/^[A-Za-z][A-Za-z\s'.-]{1,79}$/.test(cleanedName)) nextErrors.name = 'Enter 2-80 valid name characters';

    const ageNum = Number(cleanedAge);
    if (!cleanedAge) nextErrors.age = 'Age is required';
    else if (!Number.isInteger(ageNum) || ageNum < 1 || ageNum > 120) nextErrors.age = 'Enter a valid age (1-120)';

    if (!String(draft.gender ?? '').trim()) nextErrors.gender = 'Gender is required';
    if (!cleanedDiagnosis) nextErrors.diagnosis = 'Diagnosis is required';
    else if (cleanedDiagnosis.length < 2 || cleanedDiagnosis.length > 120) nextErrors.diagnosis = 'Diagnosis must be 2-120 characters';

    if (!String(draft.strokeType ?? '').trim()) nextErrors.strokeType = 'Stroke type is required';
    if (!String(draft.side ?? '').trim()) nextErrors.side = 'Affected side is required';
    if (!String(draft.assistiveDevice ?? '').trim()) nextErrors.assistiveDevice = 'Assistive device is required';

    if (!cleanedTherapist) nextErrors.therapistName = 'Therapist name is required';
    else if (cleanedTherapist.length < 2 || cleanedTherapist.length > 80) nextErrors.therapistName = 'Therapist name must be 2-80 characters';

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      const firstError = Object.values(nextErrors)[0];
      Alert.alert('Check patient details', firstError);
      return false;
    }
    return true;
  };
  return (
    <AppShell screen="overview" onNavigate={() => {}} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <ScreenHeader title="Patient registration" onBack={onBack} />
        <View style={styles.formCard}>
          <Text style={styles.formSectionTitle}>Patient details (* required)</Text>
          <Text style={styles.fieldLabel}>Patient ID *</Text>
          <TextInput editable={!patient.recordId} value={draft.id} onChangeText={(value) => update('id', value)} placeholder="e.g. PT-1042" placeholderTextColor={colors.mutedForeground} maxLength={32} autoCapitalize="characters" style={fieldStyle('id')} />
          {errors.id ? <Text style={styles.fieldErrorText}>{errors.id}</Text> : null}
          <Text style={styles.fieldLabel}>Full name *</Text>
          <TextInput value={draft.name} onChangeText={(value) => update('name', value)} placeholder="Patient full name" placeholderTextColor={colors.mutedForeground} maxLength={80} style={fieldStyle('name')} />
          {errors.name ? <Text style={styles.fieldErrorText}>{errors.name}</Text> : null}
          <View style={styles.twoCol}>
            <View style={styles.fieldColumn}>
              <Text style={styles.fieldLabel}>Age *</Text>
              <TextInput value={draft.age} onChangeText={(value) => update('age', value.replace(/\D/g, ''))} keyboardType="number-pad" maxLength={3} placeholder="1-120" placeholderTextColor={colors.mutedForeground} style={fieldStyle('age')} />
              {errors.age ? <Text style={styles.fieldErrorText}>{errors.age}</Text> : null}
            </View>
            <View style={styles.fieldColumn}>
              <Text style={styles.fieldLabel}>Gender *</Text>
              <View style={styles.segmentRow}>
                {genderOptions.map((value) => <Pressable key={value} onPress={() => update('gender', value)} style={[styles.segment, draft.gender === value && styles.segmentActive, errors.gender && styles.fieldError]}><Text style={[styles.segmentText, draft.gender === value && styles.segmentTextActive]}>{value}</Text></Pressable>)}
              </View>
              {errors.gender ? <Text style={styles.fieldErrorText}>{errors.gender}</Text> : null}
            </View>
          </View>
          <Text style={styles.fieldLabel}>Diagnosis *</Text>
          <Pressable onPress={() => setDiagnosisOpen((open) => !open)} style={[styles.selectField, errors.diagnosis && styles.fieldError]}>
            <Text style={[styles.selectText, !draft.diagnosis && { color: colors.mutedForeground }]}>{draft.diagnosis || 'Select diagnosis'}</Text>
            <Icon name={diagnosisOpen ? 'chevron-up' : 'chevron-down'} size={17} color={colors.mutedForeground} />
          </Pressable>
          {diagnosisOpen ? (
            <View style={styles.optionList}>
              {diagnosisOptions.map((option) => (
                <Pressable key={option} onPress={() => { update('diagnosis', option); setDiagnosisOpen(false); }} style={styles.optionRow}>
                  <Text style={[styles.optionText, draft.diagnosis === option && styles.optionTextActive]}>{option}</Text>
                  {draft.diagnosis === option ? <Icon name="check" size={16} color={colors.primary} /> : null}
                </Pressable>
              ))}
            </View>
          ) : null}
          {errors.diagnosis ? <Text style={styles.fieldErrorText}>{errors.diagnosis}</Text> : null}
          <Text style={styles.fieldLabel}>Stroke type *</Text>
          <View style={styles.segmentRow}>
            {strokeTypeOptions.map((value) => <Pressable key={value} onPress={() => update('strokeType', value)} style={[styles.segment, draft.strokeType === value && styles.segmentActive, errors.strokeType && styles.fieldError]}><Text style={[styles.segmentText, draft.strokeType === value && styles.segmentTextActive]}>{value}</Text></Pressable>)}
          </View>
          {errors.strokeType ? <Text style={styles.fieldErrorText}>{errors.strokeType}</Text> : null}
          <Text style={styles.fieldLabel}>Affected side *</Text>
          <View style={styles.segmentRow}>
            {affectedSideOptions.map((value) => <Pressable key={value} onPress={() => update('side', value)} style={[styles.segment, draft.side === value && styles.segmentActive, errors.side && styles.fieldError]}><Text style={[styles.segmentText, draft.side === value && styles.segmentTextActive]}>{value}</Text></Pressable>)}
          </View>
          {errors.side ? <Text style={styles.fieldErrorText}>{errors.side}</Text> : null}
          <Text style={styles.fieldLabel}>Assistive device *</Text>
          <View style={styles.segmentRow}>
            {assistiveDeviceOptions.map((value) => <Pressable key={value} onPress={() => update('assistiveDevice', value)} style={[styles.segment, draft.assistiveDevice === value && styles.segmentActive, errors.assistiveDevice && styles.fieldError]}><Text style={[styles.segmentText, draft.assistiveDevice === value && styles.segmentTextActive]}>{value}</Text></Pressable>)}
          </View>
          {errors.assistiveDevice ? <Text style={styles.fieldErrorText}>{errors.assistiveDevice}</Text> : null}
          <Text style={styles.fieldLabel}>Assessment date (optional)</Text>
          <Pressable onPress={() => { setDateDraft(draft.assessmentDate?.slice(0, 10) ?? new Date().toISOString().slice(0, 10)); setDateEditorOpen(true); }} style={styles.selectField}>
            <Text style={styles.selectText}>{formatDate(draft.assessmentDate)}</Text>
            <Icon name="calendar" size={17} color={colors.mutedForeground} />
          </Pressable>
          <Text style={styles.fieldLabel}>Therapist *</Text>
          <TextInput value={draft.therapistName} onChangeText={(value) => update('therapistName', value)} placeholder="Therapist name" placeholderTextColor={colors.mutedForeground} maxLength={80} style={fieldStyle('therapistName')} />
          {errors.therapistName ? <Text style={styles.fieldErrorText}>{errors.therapistName}</Text> : null}
        </View>
        <PrimaryButton
          label={isSaving ? 'Starting…' : 'Start assessment'}
          onPress={async () => {
            if (!validate() || isSaving) return;
            setIsSaving(true);
            try {
              await onStart(draft);
            } finally {
              setIsSaving(false);
            }
          }}
          icon="arrow-right"
          disabled={isSaving}
          loading={isSaving}
        />
      </ScrollView>
      <Modal
        visible={dateEditorOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setDateEditorOpen(false)}
      >
        <View style={styles.dateModalBackdrop}>
          <View style={styles.dateModalCard}>
            <Text style={styles.dateModalTitle}>Assessment date</Text>
            <Text style={styles.dateModalHint}>Enter a date using YYYY-MM-DD.</Text>
            <TextInput
              value={dateDraft}
              onChangeText={setDateDraft}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={colors.mutedForeground}
              style={styles.textField}
              autoCapitalize="none"
              keyboardType="numbers-and-punctuation"
            />
            <View style={styles.twoButtons}>
              <View style={{ flex: 1 }}>
                <OutlineButton label="Cancel" onPress={() => setDateEditorOpen(false)} />
              </View>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  label="Use date"
                  onPress={() => {
                    const parsedDate = new Date(`${dateDraft}T00:00:00`);
                    if (Number.isNaN(parsedDate.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(dateDraft)) {
                      Alert.alert('Invalid date', 'Enter the date in YYYY-MM-DD format.');
                      return;
                    }
                    update('assessmentDate', parsedDate.toISOString());
                    setDateEditorOpen(false);
                  }}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </AppShell>
  );
}

function PatientInvite({ recordId }: { recordId: string }) {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  if (!open) return <OutlineButton label="Invite patient to reports" icon="mail" onPress={() => setOpen(true)} />;
  return <View style={styles.formCard}>
    <Text style={styles.fieldLabel}>Verified patient email</Text>
    <TextInput style={styles.textField} placeholder="Patient account email" keyboardType="email-address" autoCapitalize="none" autoCorrect={false}
      value={email} onChangeText={value => { setEmail(value); setMessage(''); }} editable={!busy} />
    <Text style={styles.pageSubtitle}>Check the patient's identity and share the code privately. A new code replaces the old one.</Text>
    {message ? <Text selectable style={styles.fieldLabel}>{message}</Text> : null}
    <PrimaryButton label="Generate 15-minute code" icon="key" disabled={busy || !email.trim()} onPress={async () => {
      setBusy(true);
      try {
        const result = await clinicalRequest<{code:string}>('patient/invite', { recordId, email: email.trim() });
        setMessage(result.code);
      } catch { setMessage('Could not issue a code. Check the email and whether this record is already linked.'); }
      finally { setBusy(false); }
    }} />
    <OutlineButton label="Close" disabled={busy} onPress={() => { setOpen(false); setMessage(''); setEmail(''); }} />
  </View>;
}

function AssessmentOverview({ patient, scores, hasHistory, onBack, onEdit, onStart, onNewVisit, t }: { patient: Patient; scores: Record<number, number>; hasHistory: boolean; onBack: () => void; onEdit: () => void; onStart: (taskNumber: number) => void; onNewVisit: () => void; t: Translator }) {
  const nextUnscoredTask = tasks.find((task) => scores[task.number] === undefined)?.number ?? tasks.length;
  const hasAnyScores = Object.keys(scores).length > 0;
  return (
    <AppShell screen="overview" onNavigate={() => {}} t={t} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent}>
         <ScreenHeader title={t('assessmentOverview')} onBack={onBack} />
        <LinearGradient colors={['#EEF0FF', '#F8FAFF']} style={styles.assessmentBanner}>
          <View style={styles.patientMiniAvatar}><Icon name="user" size={20} color="#5148B9" /></View>
          <View style={{ flex: 1 }}><Text style={styles.bannerName}>{patient.name}</Text><Text style={styles.bannerMeta}>Age {patient.age} · {patient.gender}</Text><Text style={styles.bannerMeta}>{patient.diagnosis} · {patient.side} side</Text></View>
           <Pressable testID="edit-patient" accessibilityLabel="Edit patient details" onPress={onEdit} style={styles.editPill}><Icon name="edit-3" size={13} color="#5148B9" /></Pressable>
        </LinearGradient>
         {patient.recordId && <PatientInvite key={patient.recordId} recordId={patient.recordId} />}
         <SectionTitle eyebrow="BERG BALANCE SCALE" title={t('assessmentTasks')} />
         <Text style={styles.pageSubtitle}>{Object.keys(scores).length} / {tasks.length} tasks scored</Text>
        <View style={styles.taskList}>
           {tasks.map((task) => <Pressable testID={`assessment-task-${task.number}`} key={task.number} onPress={() => onStart(task.number)} style={({ pressed }) => [styles.taskRow, pressed && { opacity: 0.72 }]}><View style={styles.taskIcon}><Text style={styles.taskNumber}>{task.number}</Text></View><View style={{ flex: 1 }}><Text style={styles.taskTitle}>{task.title}</Text><Text style={styles.taskCue}>{task.cue}</Text></View><Text style={styles.taskScore}>{scores[task.number] ?? '—'}/4</Text><Icon name="chevron-right" size={16} color="#A8B2C2" /></Pressable>)}
        </View>
        <View style={styles.infoCallout}><Icon name="info" size={17} color="#5148B9" /><Text style={styles.infoText}>There are 14 tasks in the full Berg Balance Scale. Each task is scored from 0 to 4.</Text></View>
         <PrimaryButton label={`${t('startTask')} ${nextUnscoredTask}`} onPress={() => onStart(nextUnscoredTask)} icon="arrow-right" />
         {hasAnyScores || hasHistory ? (
           <OutlineButton label="Start New Visit (Re-assess)" onPress={onNewVisit} icon="rotate-ccw" />
         ) : null}
      </ScrollView>
    </AppShell>
  );
}

function InstructionsScreen({ task, onBack, onStart, onManual, t }: { onManual: () => void; task: AssessmentTask; onBack: () => void; onStart: () => void; t: Translator }) {
  const [activeTab, setActiveTab] = useState<'instructions' | 'observe' | 'safety'>('instructions');
  useEffect(() => {
    void warmUpPoseDetector();
  }, []);
  const observeItems = [
    `Watch the patient's ${task.title.toLowerCase()} movement from the side and front.`,
    'Note trunk control, foot placement, and use of the upper limbs.',
    'Record the safest performance the patient can complete without physical help.',
  ];
  const safetyItems = [
    'Stay within arm’s reach and guard the patient throughout the task.',
    'Use a stable chair or support surface and clear the floor around the patient.',
    'Stop immediately if the patient reports dizziness, pain, or feels unsafe.',
  ];
  return (
    <AppShell screen="overview" onNavigate={() => {}} t={t} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title={`Task ${task.number}: ${task.title}`} onBack={onBack} />
        <View style={styles.instructionTabs}>
          {(['instructions', 'observe', 'safety'] as const).map((tab) => (
            <Pressable key={tab} testID={`instruction-tab-${tab}`} onPress={() => setActiveTab(tab)} style={[styles.instructionTab, activeTab === tab && styles.instructionTabActive]}>
              <Text style={[styles.instructionTabText, activeTab === tab && styles.instructionTabTextActive]}>{tab[0].toUpperCase() + tab.slice(1)}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.instructionHero}><View style={styles.personIllustration}><Icon name="user" size={42} color="#5148B9" /><View style={styles.chairLine} /></View></View>
        {activeTab === 'instructions' ? (
          <>
            <Text style={styles.pageTitle}>{task.instruction}</Text>
            <View style={styles.checklist}>
              {['Feet positioned underneath knees', 'Trunk is upright', 'Use of upper limbs', 'Weight shift during movement'].map((text) => <View key={text} style={styles.checkRow}><View style={styles.checkCircle}><Icon name="check" size={12} color="#2E8E82" /></View><Text style={styles.checkText}>{text}</Text></View>)}
            </View>
          </>
        ) : null}
        {activeTab === 'observe' ? (
          <View style={styles.tabPanel}>
            <Text style={styles.tabPanelTitle}>What to observe</Text>
            {observeItems.map((text) => <View key={text} style={styles.checkRow}><View style={styles.checkCircle}><Icon name="eye" size={12} color="#2E8E82" /></View><Text style={styles.checkText}>{text}</Text></View>)}
          </View>
        ) : null}
        {activeTab === 'safety' ? (
          <View style={styles.tabPanel}>
            <Text style={styles.tabPanelTitle}>Safety checklist</Text>
            {safetyItems.map((text) => <View key={text} style={styles.checkRow}><View style={styles.checkCircle}><Icon name="shield" size={12} color="#2E8E82" /></View><Text style={styles.checkText}>{text}</Text></View>)}
          </View>
        ) : null}
        <View style={styles.safetyCard}><Icon name="alert-triangle" size={18} color="#C2852D" /><View style={{ flex: 1 }}><Text style={styles.safetyTitle}>Safety precautions</Text><Text style={styles.safetyText}>Stand close for support. Use a stable chair.</Text></View></View>
         <PrimaryButton label={t('startCamera')} onPress={onStart} icon="camera" />
         <OutlineButton label="Score manually" onPress={onManual} />
      </ScrollView>
    </AppShell>
  );
}

const posePoints = [
  { x: 50, y: 16 },
  { x: 50, y: 28 },
  { x: 39, y: 35 },
  { x: 61, y: 35 },
  { x: 35, y: 51 },
  { x: 65, y: 51 },
  { x: 42, y: 50 },
  { x: 58, y: 50 },
  { x: 43, y: 72 },
  { x: 57, y: 72 },
  { x: 40, y: 94 },
  { x: 60, y: 94 },
  { x: 50, y: 39 },
];

const SKELETON_CONNECTIONS_NAMES: Array<[string, string]> = [
  ['left_shoulder', 'right_shoulder'],
  ['left_shoulder', 'left_elbow'],
  ['left_elbow', 'left_wrist'],
  ['right_shoulder', 'right_elbow'],
  ['right_elbow', 'right_wrist'],
  ['left_shoulder', 'left_hip'],
  ['right_shoulder', 'right_hip'],
  ['left_hip', 'right_hip'],
  ['left_hip', 'left_knee'],
  ['left_knee', 'left_ankle'],
  ['right_hip', 'right_knee'],
  ['right_knee', 'right_ankle'],
];
const SKELETON_CONNECTION_COLORS = [
  '#F2C46D',
  '#FF9EAE', '#FF7087',
  '#9A9CFF', '#7378E8',
  '#F2C46D',
  '#75E6C8', '#A6F0D9',
  '#FF9EAE', '#FF7087',
  '#9A9CFF', '#7378E8',
];
const MOVE_NET_KEYPOINT_NAMES = [
  'nose',
  'left_eye',
  'right_eye',
  'left_ear',
  'right_ear',
  'left_shoulder',
  'right_shoulder',
  'left_elbow',
  'right_elbow',
  'left_wrist',
  'right_wrist',
  'left_hip',
  'right_hip',
  'left_knee',
  'right_knee',
  'left_ankle',
  'right_ankle',
] as const;
const MIN_POSE_KEYPOINT_SCORE = 0.3;
const LEGACY_FALLBACK_KEYPOINT_NAMES = [
  'nose',
  'neck',
  'left_shoulder',
  'right_shoulder',
  'left_elbow',
  'right_elbow',
  'left_wrist',
  'right_wrist',
  'left_hip',
  'right_hip',
  'left_knee',
  'right_knee',
  'pelvis',
] as const;

type PoseOverlayProps = {
  keypoints: PoseKeypoint[];
  tracking: boolean;
  statusLabel?: string;
  showStatus?: boolean;
  sourceWidth?: number;
  sourceHeight?: number;
  resizeMode?: 'cover' | 'contain' | 'stretch';
};

type OverlayPoint = {
  x: number;
  y: number;
};

function mapPosePointToContainer(
  point: PoseKeypoint,
  sourceWidth: number,
  sourceHeight: number,
  containerWidth: number,
  containerHeight: number,
  resizeMode: PoseOverlayProps['resizeMode'] = 'stretch',
  forceRotation = false,
): OverlayPoint {
  // PoseKeypoint coordinates are normalized to 0–100 in pose-estimator.ts.
  let safeSourceWidth = Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : 100;
  let safeSourceHeight = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 100;
  let normalizedX = point.x / 100;
  let normalizedY = point.y / 100;

  // TensorFlow.js can process the raw sideways bytes of an Android portrait
  // video while the Image component displays the EXIF-rotated frame.
  if (forceRotation) {
    const tempX = normalizedX;
    normalizedX = normalizedY;
    normalizedY = 1 - tempX;
    const tempDimension = safeSourceWidth;
    safeSourceWidth = safeSourceHeight;
    safeSourceHeight = tempDimension;
  }

  const sourceX = normalizedX * safeSourceWidth;
  const sourceY = normalizedY * safeSourceHeight;
  const scaleX = containerWidth / safeSourceWidth;
  const scaleY = containerHeight / safeSourceHeight;
  if (resizeMode === 'stretch') {
    return {
      x: sourceX * scaleX,
      y: sourceY * scaleY,
    };
  }

  const scale = resizeMode === 'cover'
    ? Math.max(containerWidth / safeSourceWidth, containerHeight / safeSourceHeight)
    : Math.min(containerWidth / safeSourceWidth, containerHeight / safeSourceHeight);
  const renderedWidth = safeSourceWidth * scale;
  const renderedHeight = safeSourceHeight * scale;
  return {
    x: sourceX * scale + (containerWidth - renderedWidth) / 2,
    y: sourceY * scale + (containerHeight - renderedHeight) / 2,
  };
}

function pointColor(name?: string): string {
  if (name?.includes('left')) return name.includes('wrist') || name.includes('ankle') ? '#FF7087' : '#FF9EAE';
  if (name?.includes('right')) return name.includes('wrist') || name.includes('ankle') ? '#7378E8' : '#9A9CFF';
  return '#F2C46D';
}

function normalizePosePointName(name: string | undefined): string | undefined {
  return name
    ?.trim()
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function inferredPosePointName(keypoints: PoseKeypoint[], index: number): string | undefined {
  if (keypoints.length >= MOVE_NET_KEYPOINT_NAMES.length) return MOVE_NET_KEYPOINT_NAMES[index];
  if (keypoints.length === LEGACY_FALLBACK_KEYPOINT_NAMES.length) return LEGACY_FALLBACK_KEYPOINT_NAMES[index];
  return undefined;
}

function getNamedKeypoints(keypoints: PoseKeypoint[]): Record<string, PoseKeypoint> {
  const named: Record<string, PoseKeypoint> = {};
  keypoints.forEach((point, index) => {
    const name = normalizePosePointName(point.name) ?? inferredPosePointName(keypoints, index);
    if (name) named[name] = point;
  });
  return named;
}

function getNamedPosePoint(
  namedKeypoints: Record<string, PoseKeypoint>,
  names: string[],
): PoseKeypoint | undefined {
  return names
    .map((name) => namedKeypoints[name])
    .find((point) => (
      Boolean(point)
      && Number.isFinite(point.x)
      && Number.isFinite(point.y)
      && (point.score ?? 1) >= 0.15
    ));
}

function getPosePointConfidence(point: PoseKeypoint): number {
  if (point.score === undefined || !Number.isFinite(point.score)) return 1;
  return point.score > 1 ? point.score / 100 : point.score;
}

function PoseOverlay({
  keypoints,
  tracking,
  statusLabel,
  showStatus = true,
  sourceWidth = 100,
  sourceHeight = 100,
  resizeMode = 'stretch',
}: PoseOverlayProps) {
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width !== containerSize.width || height !== containerSize.height) {
      setContainerSize({ width, height });
    }
  };
  const hasMeasuredContainer = containerSize.width > 0 && containerSize.height > 0;
  const namedKeypoints = getNamedKeypoints(keypoints);
  const forceRotation = shouldRotatePoseCoordinates(namedKeypoints);
  const resolvedKeypoints = keypoints
    .map((point, index) => ({
      ...point,
      name: normalizePosePointName(point.name) ?? inferredPosePointName(keypoints, index),
    }))
    .filter((point) => getPosePointConfidence(point) >= 0.25);
  const mappedPoints = resolvedKeypoints.map((point) => ({
    point,
    mapped: hasMeasuredContainer
      ? mapPosePointToContainer(
        point,
        sourceWidth,
        sourceHeight,
        containerSize.width,
        containerSize.height,
        resizeMode,
        forceRotation,
      )
      : { x: point.x, y: point.y },
  }));
  const svgWidth = hasMeasuredContainer ? containerSize.width : 100;
  const svgHeight = hasMeasuredContainer ? containerSize.height : 100;
  const allSkeletonSegments = SKELETON_CONNECTIONS_NAMES.flatMap(([startName, endName], index) => {
    const start = namedKeypoints[startName];
    const end = namedKeypoints[endName];
    if (
      !start
      || !end
      || getPosePointConfidence(start) < 0.25
      || getPosePointConfidence(end) < 0.25
      || !Number.isFinite(start.x)
      || !Number.isFinite(start.y)
      || !Number.isFinite(end.x)
      || !Number.isFinite(end.y)
    ) {
      return [];
    }
    return [{
      key: `${startName}-${endName}`,
      start: mapPosePointToContainer(
        start,
        sourceWidth,
        sourceHeight,
        svgWidth,
        svgHeight,
        resizeMode,
        forceRotation,
      ),
      end: mapPosePointToContainer(
        end,
        sourceWidth,
        sourceHeight,
        svgWidth,
        svgHeight,
        resizeMode,
        forceRotation,
      ),
      color: SKELETON_CONNECTION_COLORS[index % SKELETON_CONNECTION_COLORS.length],
      confident: getPosePointConfidence(start) >= MIN_POSE_KEYPOINT_SCORE
        && getPosePointConfidence(end) >= MIN_POSE_KEYPOINT_SCORE,
    }];
  });
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={handleLayout}>
      <Svg width="100%" height="100%" viewBox={`0 0 ${svgWidth} ${svgHeight}`} preserveAspectRatio="none">
        {allSkeletonSegments.map(({ key, start, end, color, confident }) => (
          <Line
            key={key}
            x1={start.x}
            y1={start.y}
            x2={end.x}
            y2={end.y}
            stroke={color}
            strokeWidth={hasMeasuredContainer ? 3 : 0.9}
            strokeOpacity={confident ? 0.9 : 0.3}
            strokeLinecap="round"
          />
        ))}
        {mappedPoints.map(({ point, mapped }, index) => (
          <Circle
            key={`${point.name ?? 'point'}-${index}`}
            cx={mapped.x}
            cy={mapped.y}
            r={hasMeasuredContainer ? 6 : 1.8}
            fill="#FFFFFF"
            fillOpacity={point.score !== undefined && point.score < 0.2 ? 0.5 : 1}
            stroke={pointColor(point.name)}
            strokeWidth={hasMeasuredContainer ? 2.5 : 0.8}
          />
        ))}
      </Svg>
      {showStatus ? (
        <View style={styles.poseStatus}>
          <View style={[styles.poseStatusDot, !tracking && styles.poseStatusDotSearching]} />
          <Text style={styles.poseStatusText}>{statusLabel ?? (tracking ? 'Live pose tracking' : 'Searching for patient')}</Text>
        </View>
      ) : null}
    </View>
  );
}

function RecordingScreen({ task, onBack, onComplete }: { task: AssessmentTask; onBack: () => void; onComplete: (analysis: MovementAnalysis) => void }) {
  const [captureMode, setCaptureMode] = useState<'live' | 'video'>('live');
  const [liveAI, setLiveAI] = useState(false);
  const [detectorReady, setDetectorReady] = useState(() => isPoseDetectorReady());
  const [cameraReady, setCameraReady] = useState(false);
  const [livePictureSize, setLivePictureSize] = useState<string | undefined>(
    Platform.OS === 'android' ? '1280x960' : undefined,
  );
  const [cameraError, setCameraError] = useState(false);
  const [recording, setRecording] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [processingFrameUri, setProcessingFrameUri] = useState<string | null>(null);
  const [processingFrameIndex, setProcessingFrameIndex] = useState(0);
  const [processingFrameTotal, setProcessingFrameTotal] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [poseFrames, setPoseFrames] = useState<PoseFrame[]>([]);
  const [savedLiveSnapshots, setSavedLiveSnapshots] = useState<Array<{ frame: PoseFrame; data: AnalysisFrameData }>>([]);
  const [savingLiveFrame, setSavingLiveFrame] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const recordingRef = useRef(false);
  const liveBusyRef = useRef(false);
  const latestSnapshotRef = useRef<{ frame: PoseFrame; data: AnalysisFrameData } | null>(null);
  const recordingStartedAtRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const framesRef = useRef<PoseFrame[]>([]);
  const lastFrame = poseFrames[poseFrames.length - 1];
  const latestPose = lastFrame?.source === 'movenet' ? lastFrame : undefined;
  useEffect(() => {
    mountedRef.current = true;
    void warmUpPoseDetector().then((ready) => {
      if (mountedRef.current) setDetectorReady(ready);
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') {
        setLiveAI(false);
        latestSnapshotRef.current = null;
        setPoseFrames([]);
      }
    });
    return () => {
      subscription.remove();
      mountedRef.current = false;
      if (recordingRef.current) {
        recordingRef.current = false;
        cameraRef.current?.stopRecording();
      }
    };
  }, []);

  useEffect(() => {
    if (!liveAI || captureMode !== 'live' || recording || processing || !cameraReady || (Platform.OS !== 'web' && !permission?.granted)) {
      return;
    }
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const postFramePauseMs = Platform.OS === 'web'
      ? 500
      : getPoseBackendName() === 'rn-webgl'
        ? 220
        : 350;

    const scheduleNext = (delayMs: number) => {
      if (cancelled || !mountedRef.current) return;
      timerId = setTimeout(() => {
        void runLiveTick();
      }, delayMs);
    };

    const runLiveTick = async () => {
      if (cancelled || !mountedRef.current || !cameraRef.current) return;
      if (liveBusyRef.current) {
        scheduleNext(200);
        return;
      }
      liveBusyRef.current = true;
      try {
        if (!isPoseDetectorReady()) {
          const warmed = await warmUpPoseDetector();
          if (mountedRef.current) setDetectorReady(warmed);
          if (cancelled || !mountedRef.current || !cameraRef.current) return;
        }
        const pic = await cameraRef.current.takePictureAsync({
          quality: 0.3,
          skipProcessing: Platform.OS !== 'android',
          shutterSound: false,
        });
        if (!pic?.uri || !pic.width || !pic.height || cancelled || !mountedRef.current) return;
        const frame = await estimatePoseFromImageUri(pic.uri, pic.width, pic.height, Date.now());
        if (cancelled || !mountedRef.current) return;
        latestSnapshotRef.current = {
          frame,
          data: { uri: pic.uri, keypoints: frame.keypoints, width: pic.width, height: pic.height },
        };
        setPoseFrames((prev) => [...prev.slice(-19), frame]);
      } catch (err) {
        // Keep Live Capture running continuously unless user manually stops or switches mode.
        console.warn('[AI Balance Assist] Live frame skipped', err);
      } finally {
        liveBusyRef.current = false;
      }
      // Always give the JS UI thread breathing time between frames so Back
      // button taps and overlays remain responsive on Android.
      scheduleNext(postFramePauseMs);
    };

    scheduleNext(60);
    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [liveAI, captureMode, recording, processing, cameraReady, permission?.granted]);

  const handleSaveLiveFrame = async () => {
    if (!liveAI || savingLiveFrame || processing || !cameraReady) return;
    if (Platform.OS !== 'web' && !permission?.granted) {
      const nextPermission = await requestPermission();
      if (!nextPermission.granted) {
        Alert.alert('Camera permission needed', 'Allow camera access to capture the balance task.');
      }
      return;
    }
    if (liveBusyRef.current) {
      const latest = latestSnapshotRef.current;
      if (latest && Date.now() - latest.frame.capturedAt < 1500) {
        setSavedLiveSnapshots(prev => [...prev, latest]);
      } else {
        Alert.alert('Capture in progress', 'Wait for the current frame to finish and try again.');
      }
      return;
    }
    liveBusyRef.current = true;
    setSavingLiveFrame(true);
    try {
      let snapshot = latestSnapshotRef.current;
      if ((!snapshot || Date.now() - snapshot.frame.capturedAt > 1500) && cameraRef.current) {
        const pic = await cameraRef.current.takePictureAsync({
          quality: 0.45,
          skipProcessing: Platform.OS !== 'android',
          shutterSound: false,
        });
        if (pic?.uri && pic.width && pic.height) {
          const frame = await estimatePoseFromImageUri(pic.uri, pic.width, pic.height, Date.now());
          snapshot = {
            frame,
            data: { uri: pic.uri, keypoints: frame.keypoints, width: pic.width, height: pic.height },
          };
          latestSnapshotRef.current = snapshot;
          setPoseFrames((prev) => [...prev.slice(-19), frame]);
        }
      }
      if (snapshot) {
        setSavedLiveSnapshots((prev) => [...prev, snapshot]);
      }
    } catch {
      Alert.alert('Capture failed', 'Could not capture frame. Hold steady and try again.');
    } finally {
      liveBusyRef.current = false;
      if (mountedRef.current) setSavingLiveFrame(false);
    }
  };

  const changeMode = (mode: 'live' | 'video') => {
    if (mode === captureMode || recordingRef.current || savingLiveFrame || processing) return;
    setLiveAI(false);
    setCameraError(false);
    latestSnapshotRef.current = null;
    setPoseFrames([]);
    void resetPoseTracker();
    setCaptureMode(mode);
  };

  const handleFinishLiveCapture = () => {
    if (!savedLiveSnapshots.length) {
      Alert.alert('No saved frames', 'Tap Save Frame at least once while the patient is in position.');
      return;
    }
    const frames = savedLiveSnapshots.map((s) => s.frame);
    const allFramesData = savedLiveSnapshots.map((s) => s.data);
    const repIdx = selectRepresentativeFrame(frames);
    const repData = allFramesData[repIdx] ?? allFramesData[0];
    finishRecording(frames, {
      durationSeconds: Math.max(1, savedLiveSnapshots.length * 2),
      thumbnailUri: repData?.uri,
      thumbnailWidth: repData?.width,
      thumbnailHeight: repData?.height,
      representativeFrameUri: repData?.uri,
      representativeFrame: repIdx >= 0 ? repIdx + 1 : 1,
      allFramesData,
    });
  };
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [recording]);
  useEffect(() => {
    if (seconds >= 60 && recordingRef.current) {
      void stopRecording();
    }
  }, [seconds]);

  const finishRecording = (
    analysisFrames: PoseFrame[],
    media: Pick<MovementAnalysis, 'thumbnailUri' | 'thumbnailWidth' | 'thumbnailHeight' | 'videoUri' | 'representativeFrame' | 'allFramesData'> & {
      representativeFrameUri?: string;
      durationSeconds?: number;
    } = {},
  ) => {
    if (!mountedRef.current) return;
    recordingRef.current = false;
    recordingStartedAtRef.current = null;
    setRecording(false);
    setProcessing(false);
    setProcessingFrameUri(null);
    setProcessingFrameIndex(0);
    setProcessingFrameTotal(0);
    const frames = analysisFrames.filter(frame => frame.source === 'movenet');
    const data = media.allFramesData?.filter((_, index) => analysisFrames[index]?.source === 'movenet') ?? [];
    framesRef.current = frames;
    setPoseFrames(frames);
    const index = frames.length ? selectRepresentativeFrame(frames) : -1;
    onComplete(buildMovementAnalysis(task, frames, {
      ...media, allFramesData: data, representativeFrame: index + 1,
      representativeFrameUri: data[index]?.uri ?? media.representativeFrameUri,
    }));
  };

  const processRecordedVideo = async (videoUri: string | undefined, durationSeconds: number) => {
    if (!mountedRef.current) return;
    setRecording(false);
    setProcessing(true);
    const startedAt = recordingStartedAtRef.current ?? Date.now() - durationSeconds * 1000;
    if (!videoUri) {
      const fallback = createFallbackPose(640, 480, startedAt + durationSeconds * 500);
      finishRecording([fallback], { durationSeconds });
      return;
    }
    try {
      await resetPoseTracker();
      const thumbnailFractions = Platform.OS === 'web'
        ? [0.1, 0.3, 0.5, 0.7, 0.9]
        : [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];
      const thumbnailTimes = thumbnailFractions.map((fraction) =>
        Math.max(0, durationSeconds * 1000 * fraction),
      );
      const analyzedFrames: PoseFrame[] = [];
      const analyzedFramesData: AnalysisFrameData[] = [];
      setProcessingFrameTotal(thumbnailTimes.length);
      for (let index = 0; index < thumbnailTimes.length; index += 1) {
        if (!mountedRef.current) return;
        setProcessingFrameIndex(index + 1);
        try {
          // Extract one thumbnail at a time so Android's media codec can seek
          // to each requested timestamp before the next extraction starts.
          const thumbnail = await getThumbnailAsync(videoUri, { time: thumbnailTimes[index] });
          setProcessingFrameUri(thumbnail.uri);

          const analyzedFrame = await estimatePoseFromImageUri(
            thumbnail.uri,
            thumbnail.width,
            thumbnail.height,
            startedAt + thumbnailTimes[index],
            { resetTracker: true },
          );
          analyzedFrames.push(analyzedFrame);
          analyzedFramesData.push({
            uri: thumbnail.uri,
            keypoints: analyzedFrame.keypoints,
            width: thumbnail.width,
            height: thumbnail.height,
          });
          if (Platform.OS !== 'web') {
            await new Promise((resolve) => setTimeout(resolve, 16));
          }
        } catch (error) {
          console.warn(
            `[AI Balance Assist] Thumbnail extraction failed at time ${thumbnailTimes[index]}`,
            error,
          );
        }
      }
      const representativeIndex = selectRepresentativeFrame(analyzedFrames);
      console.log(
        `[AI Balance Assist] Processed ${analyzedFrames.length} frames. Sources: ${analyzedFrames.map((frame) => frame.source).join(', ')}, Confidences: ${analyzedFrames.map((frame) => frame.confidence.toFixed(2)).join(', ')}`,
      );
      const representativeFrameData = analyzedFramesData[representativeIndex] ?? analyzedFramesData[0];
      finishRecording(analyzedFrames, {
        durationSeconds,
        videoUri,
        thumbnailUri: representativeFrameData?.uri,
        thumbnailWidth: representativeFrameData?.width,
        thumbnailHeight: representativeFrameData?.height,
        representativeFrameUri: representativeFrameData?.uri,
        representativeFrame: representativeIndex >= 0 ? representativeIndex + 1 : 1,
        allFramesData: analyzedFramesData,
      });
    } catch (error) {
      console.warn('[AI Balance Assist] Video frame extraction failed', error);
      const fallback = createFallbackPose(640, 480, startedAt + durationSeconds * 500);
      finishRecording([fallback], { durationSeconds, videoUri });
    }
  };

  const stopRecording = async () => {
    if (!recordingRef.current || processing) return;
    if (seconds < 3) {
      Alert.alert('Keep recording a little longer', 'Capture at least three seconds of movement before stopping.');
      return;
    }
    recordingRef.current = false;
    const durationSeconds = Math.max(
      1,
      Math.round((Date.now() - (recordingStartedAtRef.current ?? Date.now())) / 1000),
    );
    if (Platform.OS === 'web') {
      setRecording(false);
      setProcessing(true);
      try {
        const picture = await cameraRef.current?.takePictureAsync({ quality: 0.8 });
        setProcessingFrameTotal(1);
        setProcessingFrameIndex(1);
        if (picture?.uri) setProcessingFrameUri(picture.uri);
        const frame = picture?.uri && picture.width && picture.height
          ? await estimatePoseFromImageUri(picture.uri, picture.width, picture.height)
          : createFallbackPose(640, 480);
        finishRecording([frame], {
          durationSeconds,
          thumbnailUri: picture?.uri,
          thumbnailWidth: picture?.width,
          thumbnailHeight: picture?.height,
          allFramesData: picture?.uri
            ? [{
              uri: picture.uri,
              keypoints: frame.keypoints,
              width: picture.width,
              height: picture.height,
            }]
            : [],
        });
      } catch {
        finishRecording([createFallbackPose(640, 480)], { durationSeconds });
      }
      return;
    }
    try {
      cameraRef.current?.stopRecording();
    } catch {
      setRecording(false);
      Alert.alert('Recording interrupted', 'Retry or return to the instructions to score manually.');
    }
  };

  const startRecording = async () => {
    if (recordingRef.current) {
      await stopRecording();
      return;
    }
    if (Platform.OS !== 'web' && !permission?.granted) {
      const nextPermission = await requestPermission();
      if (!nextPermission.granted) {
        Alert.alert('Camera permission needed', 'Allow camera access to capture the balance task.');
      }
      // Let CameraView remount after the native permission dialog. The user
      // starts recording on the next press once the camera is ready.
      return;
    }
    if (!cameraReady || !cameraRef.current || processing) return;
    framesRef.current = [];
    setPoseFrames([]);
    setSeconds(0);
    setProcessing(false);
    setProcessingFrameUri(null);
    setProcessingFrameIndex(0);
    setProcessingFrameTotal(0);
    recordingStartedAtRef.current = Date.now();
    recordingRef.current = true;
    setRecording(true);
    if (Platform.OS === 'web') {
      return;
    }
    try {
      const recordingResult = await cameraRef.current.recordAsync({ maxDuration: 60 });
      if (!mountedRef.current) return;
      recordingRef.current = false;
      if (!recordingResult?.uri) throw new Error('No video returned');
      const startedAt = recordingStartedAtRef.current ?? Date.now();
      const durationSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      await processRecordedVideo(recordingResult?.uri, durationSeconds);
    } catch (error) {
      if (mountedRef.current) {
        Alert.alert('Recording unavailable', 'The camera could not record this task. You can try again.');
        console.warn('[AI Balance Assist] Recording failed', error);
        recordingRef.current = false;
        recordingStartedAtRef.current = null;
        setRecording(false);
      }
    }
  };
  const handleRecordingBack = () => {
    setLiveAI(false);
    if (recordingRef.current) {
      recordingRef.current = false;
      cameraRef.current?.stopRecording();
    }
    onBack();
  };
  return (
    <AppShell screen="overview" onNavigate={() => {}} noNav>
      <View style={styles.recordingPage}>
        <ScreenHeader title={`Task ${task.number}: Recording`} onBack={handleRecordingBack} action={<View style={styles.recordingBadge}><View style={styles.redDot} /><Text style={styles.recordingBadgeText}>{recording ? 'REC' : captureMode === 'live' ? (liveAI ? 'LIVE' : 'PREVIEW') : 'READY'}</Text></View>} />
        {!recording && !processing ? (
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
            <Pressable
              onPress={() => changeMode('live')}
              style={[styles.segment, { minHeight: 36 }, captureMode === 'live' && styles.segmentActive]}
            >
              <Text style={[styles.segmentText, captureMode === 'live' && styles.segmentTextActive]}>Live Capture</Text>
            </Pressable>
            <Pressable
              onPress={() => changeMode('video')}
              style={[styles.segment, { minHeight: 36 }, captureMode === 'video' && styles.segmentActive]}
            >
              <Text style={[styles.segmentText, captureMode === 'video' && styles.segmentTextActive]}>Video Record</Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.cameraFrame}>
          {processing ? (
            <>
              {processingFrameUri ? (
                <Image source={{ uri: processingFrameUri }} style={styles.processingFrameImage} resizeMode="cover" />
              ) : (
                <LinearGradient colors={['#20334F', '#101827']} style={StyleSheet.absoluteFill} />
              )}
              <View style={styles.processingFrameScrim} />
              <View style={styles.processingFrameContent}>
                <ActivityIndicator color="#FFFFFF" size="small" />
                <Text style={styles.processingFrameTitle}>
                  Analyzing frame {processingFrameIndex || 1} of {processingFrameTotal || 5}…
                </Text>
                <Text style={styles.processingFrameSubtitle}>Calculating landmarks and movement confidence</Text>
              </View>
            </>
          ) : (
            <>
              {!cameraError && (Platform.OS === 'web' || permission?.granted) ? (
                <CameraView
                  ref={cameraRef}
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  mode={captureMode === 'live' ? 'picture' : 'video'}
                  pictureSize={Platform.OS === 'android' && captureMode === 'live' ? livePictureSize : undefined}
                  videoQuality="720p"
                  flash="off"
                  animateShutter={false}
                  mute
                  onMountError={() => { setLiveAI(false); setCameraReady(false); setCameraError(true); }}
                  onCameraReady={() => {
                    setCameraReady(true);
                    if (Platform.OS === 'android' && cameraRef.current?.getAvailablePictureSizesAsync) {
                      void cameraRef.current.getAvailablePictureSizesAsync().then((sizes) => {
                        if (!mountedRef.current || !Array.isArray(sizes) || !sizes.length) return;
                        const parsed = sizes
                          .map((s) => {
                            const [w, h] = s.split('x').map(Number);
                            return { s, w, h };
                          })
                          .filter((item) => Number.isFinite(item.w) && Number.isFinite(item.h) && item.w >= 320 && item.h >= 240);
                        if (!parsed.length) return;
                        const standard43 = parsed.filter((item) => Math.abs(item.w / item.h - 4 / 3) < 0.08);
                        const candidates = (standard43.length ? standard43 : parsed).sort((a, b) => a.w * a.h - b.w * b.h);
                        setLivePictureSize(candidates[0].s);
                      }).catch(() => {});
                    }
                  }}
                />
              ) : (
                <LinearGradient colors={['#20334F', '#101827']} style={StyleSheet.absoluteFill} />
              )}
              <View style={styles.cameraGrid}><View style={styles.cameraCorner} /><View style={styles.cameraCornerRight} /><View style={styles.cameraCornerBottom} /></View>
              <View
                pointerEvents="none"
                style={[
                  StyleSheet.absoluteFill,
                  Platform.OS === 'web' ? { transform: [{ scaleX: -1 }] } : undefined,
                ]}
              >
                <PoseOverlay
                  showStatus={liveAI}
                  keypoints={latestPose?.keypoints ?? []}
                  tracking={Boolean(latestPose)}
                  sourceWidth={latestPose?.imageWidth}
                  sourceHeight={latestPose?.imageHeight}
                  resizeMode="cover"
                />
              </View>
              <View style={styles.cameraOverlayTop}>
                <Text style={styles.cameraTask}>{task.title}</Text>
                <Text style={styles.timerText}>
                  {captureMode === 'live' ? `${savedLiveSnapshots.length} saved` : `00:${String(seconds).padStart(2, '0')}`}
                </Text>
              </View>
              <View style={styles.cameraOverlayBottom}>
                {captureMode === 'live' ? (
                  <>
                    <Text style={styles.cameraHint}>Keep full body head-to-toe in bright light</Text>
                    <Text style={styles.cameraStatusHint}>
                      {!liveAI
                        ? (cameraReady ? 'Preview ready · Tap Start live AI' : 'Waiting for camera…')
                        : latestPose
                          ? Platform.OS === 'web'
                            ? `Live pose · ${(latestPose.confidence * 100).toFixed(0)}% conf`
                            : `Live pose (${getPoseBackendName() === 'rn-webgl' ? 'GPU' : 'CPU'}) · ${(latestPose.confidence * 100).toFixed(0)}% conf`
                          : !detectorReady
                            ? 'Loading pose model…'
                            : cameraReady
                              ? (!lastFrame ? 'Scanning for pose…' : 'Tracking · Keep full body in frame')
                              : 'Waiting for camera…'}
                    </Text>
                  </>
                ) : recording ? (
                  <>
                    <Text style={styles.cameraHint}>Keep the full body in frame</Text>
                    <Text style={styles.cameraStatusHint}>Video capture active</Text>
                  </>
                ) : (
                  <Text style={styles.cameraStatusHint}>{latestPose ? 'Ready for review' : 'Move into frame'}</Text>
                )}
              </View>
            </>
          )}
        </View>
        {cameraError ? (
          <PrimaryButton label="Camera unavailable · Back to scoring options" onPress={onBack} />
        ) : !processing && Platform.OS !== 'web' && !permission?.granted ? (
          <PrimaryButton label={permission?.canAskAgain === false ? 'Open camera settings' : 'Allow camera access'}
            disabled={!permission} onPress={async () => {
              try {
                if (permission?.canAskAgain === false) await Linking.openSettings();
                else await requestPermission();
              } catch { setCameraError(true); }
            }} icon="camera" />
        ) : captureMode === 'live' && !processing && !liveAI ? (
          <View style={{ gap: 10, marginTop: 10 }}>
            <Text style={styles.pageSubtitle}>Check the framing first. Start live AI to take and analyze frames on this device.</Text>
            <PrimaryButton label="Start live AI" disabled={!cameraReady} onPress={() => setLiveAI(true)} icon="play" />
          </View>
        ) : captureMode === 'live' && !processing ? (
          <View style={{ gap: 10, marginTop: 10 }}>
            <Text style={styles.pageSubtitle}>
              Live skeleton updates automatically. Tap Save Frame when the patient holds the position, then Analyze.
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <OutlineButton
                  label={savingLiveFrame ? 'Saving…' : `Save Frame (${savedLiveSnapshots.length})`}
                  onPress={() => void handleSaveLiveFrame()}
                  icon="camera"
                  disabled={savingLiveFrame || !cameraReady}
                />
              </View>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  label={`Analyze (${savedLiveSnapshots.length})`}
                  onPress={handleFinishLiveCapture}
                  icon="arrow-right"
                  disabled={savedLiveSnapshots.length === 0 || savingLiveFrame}
                />
              </View>
            </View>
            <OutlineButton
              label="Stop live AI"
              onPress={() => setLiveAI(false)}
              icon="pause"
            />
          </View>
        ) : (
          <>
            <View style={styles.recordingCopy}><Text style={styles.pageTitle}>{processing ? 'Preparing AI analysis…' : recording ? 'Recording movement…' : 'Ready to record'}</Text><Text style={styles.pageSubtitle}>{processing ? 'Extracting assessment frames and calculating landmarks.' : recording ? `Capture in progress · ${seconds}s` : 'Position the camera so the patient is visible from head to toe.'}</Text></View>
            <View style={styles.recordControls}><Pressable testID="record-button" accessibilityLabel={recording ? 'Stop recording' : 'Start recording'} disabled={processing || (!cameraReady && !recording)} onPress={startRecording} style={[styles.recordButton, recording && styles.recordButtonActive, processing && styles.buttonDisabled]}><View style={[styles.recordButtonInner, recording && styles.recordButtonInnerActive]} /></Pressable><Text style={styles.recordLabel}>{processing ? 'Analyzing capture' : recording ? 'Stop recording' : 'Start recording'}</Text><Text style={styles.recordHint}>{recording ? 'Stop after the movement is complete' : 'The video is analyzed after recording stops'}</Text></View>
          </>
        )}
      </View>
    </AppShell>
  );
}

function AnalysisScreen({ task, analysis, onBack, onContinue, t }: { task: AssessmentTask; analysis: MovementAnalysis; onBack: () => void; onContinue: (adjustedScore: number) => void; t: Translator }) {
  const [isAccepting, setIsAccepting] = useState(false);
  const [usedHands, setUsedHands] = useState(false);
  const [assistance, setAssistance] = useState<AssistanceLevel>('none');
  const [previewWidth, setPreviewWidth] = useState(0);
  const [activeFrameIndex, setActiveFrameIndex] = useState(0);
  const [isHoldingPreview, setIsHoldingPreview] = useState(false);
  const [zoomModalVisible, setZoomModalVisible] = useState(false);
  const [zoomDisplay, setZoomDisplay] = useState('1.0x');
  const scrollViewRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const activeFrameIndexRef = useRef(0);
  const representativeFrameUri = analysis.representativeFrameUri || analysis.thumbnailUri;
  const adjustedScore = applyClinicalModifiers(analysis.suggestedScore, usedHands, assistance);
  const framesList = analysis.allFramesData?.length
    ? analysis.allFramesData
    : representativeFrameUri
      ? [{
        uri: representativeFrameUri,
        keypoints: analysis.poseKeypoints ?? [],
        width: analysis.thumbnailWidth ?? analysis.poseImageWidth ?? 100,
        height: analysis.thumbnailHeight ?? analysis.poseImageHeight ?? 100,
      }]
      : [];
  const frameCount = framesList.length;
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const zoomStageWidth = Math.max(280, winWidth - 24);
  const zoomStageHeight = Math.max(340, Math.round(winHeight * 0.68));

  const pinchScaleAnim = useRef(new Animated.Value(1)).current;
  const panXAnim = useRef(new Animated.Value(0)).current;
  const panYAnim = useRef(new Animated.Value(0)).current;
  const zoomScaleRef = useRef(1);
  const panPosRef = useRef({ x: 0, y: 0 });
  const pinchStateRef = useRef({ active: false, startDist: 0, startScale: 1 });
  const panStartRef = useRef({ x: 0, y: 0, pageX: 0, pageY: 0, moved: false });
  const lastTapRef = useRef(0);

  const applyZoomTransform = (rawScale: number, rawX: number, rawY: number) => {
    const nextScale = Math.max(1, Math.min(4, rawScale));
    const maxX = ((nextScale - 1) * zoomStageWidth) / 2;
    const maxY = ((nextScale - 1) * zoomStageHeight) / 2;
    const nextX = Math.max(-maxX, Math.min(maxX, rawX));
    const nextY = Math.max(-maxY, Math.min(maxY, rawY));
    zoomScaleRef.current = nextScale;
    panPosRef.current = { x: nextX, y: nextY };
    pinchScaleAnim.setValue(nextScale);
    panXAnim.setValue(nextX);
    panYAnim.setValue(nextY);
  };

  const resetPinchZoom = () => {
    applyZoomTransform(1, 0, 0);
    setZoomDisplay('1.0x');
  };

  const zoomPanResponder = useMemo(
    () => PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => {
        const touches = evt.nativeEvent.touches;
        if (touches.length >= 2) {
          const dist = Math.max(
            10,
            Math.hypot(touches[0].pageX - touches[1].pageX, touches[0].pageY - touches[1].pageY),
          );
          pinchStateRef.current = { active: true, startDist: dist, startScale: zoomScaleRef.current };
        } else if (touches.length === 1) {
          pinchStateRef.current.active = false;
          panStartRef.current = {
            x: panPosRef.current.x,
            y: panPosRef.current.y,
            pageX: touches[0].pageX,
            pageY: touches[0].pageY,
            moved: false,
          };
        }
      },
      onPanResponderMove: (evt) => {
        const touches = evt.nativeEvent.touches;
        if (touches.length >= 2) {
          const dist = Math.max(
            10,
            Math.hypot(touches[0].pageX - touches[1].pageX, touches[0].pageY - touches[1].pageY),
          );
          if (!pinchStateRef.current.active) {
            pinchStateRef.current = { active: true, startDist: dist, startScale: zoomScaleRef.current };
          } else {
            const nextScale = pinchStateRef.current.startScale * (dist / pinchStateRef.current.startDist);
            applyZoomTransform(nextScale, panPosRef.current.x, panPosRef.current.y);
          }
          panStartRef.current.moved = true;
        } else if (touches.length === 1) {
          if (pinchStateRef.current.active) {
            pinchStateRef.current.active = false;
            panStartRef.current = {
              x: panPosRef.current.x,
              y: panPosRef.current.y,
              pageX: touches[0].pageX,
              pageY: touches[0].pageY,
              moved: true,
            };
            return;
          }
          const dx = touches[0].pageX - panStartRef.current.pageX;
          const dy = touches[0].pageY - panStartRef.current.pageY;
          if (Math.hypot(dx, dy) > 4) {
            panStartRef.current.moved = true;
          }
          if (zoomScaleRef.current > 1.02) {
            applyZoomTransform(zoomScaleRef.current, panStartRef.current.x + dx, panStartRef.current.y + dy);
          }
        }
      },
      onPanResponderRelease: () => {
        if (!panStartRef.current.moved && !pinchStateRef.current.active) {
          const now = Date.now();
          if (now - lastTapRef.current < 280) {
            if (zoomScaleRef.current > 1.05) {
              applyZoomTransform(1, 0, 0);
            } else {
              applyZoomTransform(2.2, 0, 0);
            }
            lastTapRef.current = 0;
          } else {
            lastTapRef.current = now;
          }
        }
        pinchStateRef.current.active = false;
        setZoomDisplay(`${zoomScaleRef.current.toFixed(1)}x`);
      },
      onPanResponderTerminate: () => {
        pinchStateRef.current.active = false;
        setZoomDisplay(`${zoomScaleRef.current.toFixed(1)}x`);
      },
    }),
    [zoomStageWidth, zoomStageHeight],
  );

  useEffect(() => {
    activeFrameIndexRef.current = activeFrameIndex;
  }, [activeFrameIndex]);

  useEffect(() => {
    setActiveFrameIndex(0);
    activeFrameIndexRef.current = 0;
  }, [analysis.allFramesData]);

  useEffect(() => {
    if (frameCount < 2 || previewWidth === 0 || isHoldingPreview || zoomModalVisible) return;
    const timer = setInterval(() => {
      const nextIndex = (activeFrameIndexRef.current + 1) % frameCount;
      activeFrameIndexRef.current = nextIndex;
      setActiveFrameIndex(nextIndex);
      scrollViewRef.current?.scrollTo({
        x: nextIndex * previewWidth,
        animated: true,
      });
    }, 5000);
    return () => clearInterval(timer);
  }, [frameCount, previewWidth, isHoldingPreview, zoomModalVisible]);

  if (!analysis.frames) return (
    <AppShell screen="overview" onNavigate={() => {}} t={t} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title={task.title} onBack={onBack} />
        <Text style={styles.pageTitle}>No usable pose detected</Text>
        <Text style={styles.pageSubtitle}>No movement metrics or AI score are available. Retry capture or enter your own observed score.</Text>
        <PrimaryButton label="Retry capture" onPress={onBack} icon="camera" />
        <OutlineButton label="Score manually" onPress={() => onContinue(-1)} />
      </ScrollView>
    </AppShell>
  );
  const acceptScore = () => {
    if (isAccepting) return;
    setIsAccepting(true);
    onContinue(adjustedScore);
  };
  const zoomedFrame = framesList[Math.min(activeFrameIndex, Math.max(0, frameCount - 1))];
  return (
    <AppShell screen="overview" onNavigate={() => {}} t={t} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title={`AI analysis · Task ${task.number}`} onBack={onBack} />
        <View
          style={styles.analysisPreview}
          onLayout={(event) => setPreviewWidth(event.nativeEvent.layout.width)}
          onTouchStart={() => setIsHoldingPreview(true)}
          onTouchEnd={() => setIsHoldingPreview(false)}
          onTouchCancel={() => setIsHoldingPreview(false)}
        >
          {analysis.allFramesData?.length && previewWidth > 0 ? (
            <ScrollView
              ref={scrollViewRef}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              scrollEventThrottle={16}
              onScrollBeginDrag={() => setIsHoldingPreview(true)}
              onScrollEndDrag={() => setIsHoldingPreview(false)}
              onMomentumScrollEnd={(event) => {
                setIsHoldingPreview(false);
                if (previewWidth > 0) {
                  const idx = Math.max(
                    0,
                    Math.min(frameCount - 1, Math.round(event.nativeEvent.contentOffset.x / previewWidth)),
                  );
                  activeFrameIndexRef.current = idx;
                  setActiveFrameIndex(idx);
                }
              }}
              style={StyleSheet.absoluteFill}
            >
              {analysis.allFramesData.map((frameData, index) => (
                <Pressable
                  key={`${frameData.uri}-${index}`}
                  onPress={() => {
                    setActiveFrameIndex(index);
                    resetPinchZoom();
                    setZoomModalVisible(true);
                  }}
                  style={{ width: previewWidth, height: '100%' }}
                >
                  <Image
                    source={{ uri: frameData.uri }}
                    style={StyleSheet.absoluteFill}
                    resizeMode="contain"
                  />
                  <View pointerEvents="none" style={styles.analysisScrim} />
                  {frameData.keypoints?.length ? (
                    <PoseOverlay
                      keypoints={frameData.keypoints}
                      tracking
                      showStatus={false}
                      sourceWidth={frameData.width ?? 100}
                      sourceHeight={frameData.height ?? 100}
                      resizeMode="contain"
                    />
                  ) : null}
                </Pressable>
              ))}
            </ScrollView>
          ) : (
            <Pressable
              disabled={!representativeFrameUri}
              onPress={() => {
                if (!representativeFrameUri) return;
                resetPinchZoom();
                setZoomModalVisible(true);
              }}
              style={StyleSheet.absoluteFill}
            >
              {representativeFrameUri ? (
                <Image source={{ uri: representativeFrameUri }} style={StyleSheet.absoluteFill} resizeMode="contain" />
              ) : (
                <LinearGradient colors={['#293C53', '#536F7E']} style={StyleSheet.absoluteFill}>
                  <View style={styles.analysisNoFrame}><Icon name="image" size={24} color="#DAF5EF" /><Text style={styles.analysisNoFrameText}>Captured frame unavailable</Text></View>
                </LinearGradient>
              )}
              {representativeFrameUri ? <View pointerEvents="none" style={styles.analysisScrim} /> : null}
              {analysis.poseKeypoints?.length && representativeFrameUri ? (
                <PoseOverlay
                  keypoints={analysis.poseKeypoints}
                  tracking={analysis.frames > 0}
                  showStatus={false}
                  sourceWidth={analysis.thumbnailWidth ?? analysis.poseImageWidth ?? 100}
                  sourceHeight={analysis.thumbnailHeight ?? analysis.poseImageHeight ?? 100}
                  resizeMode="contain"
                />
              ) : null}
            </Pressable>
          )}
          {frameCount > 0 ? (
            <View pointerEvents="none" style={styles.analysisFramePill}>
              <Text style={styles.analysisFramePillText}>
                {frameCount > 1 ? `Frame ${activeFrameIndex + 1} / ${frameCount}` : 'Frame 1 / 1'}
                {isHoldingPreview && frameCount > 1 ? ' · Paused' : ''}
              </Text>
            </View>
          ) : null}
          {frameCount > 0 ? (
            <Pressable
              onPress={() => {
                resetPinchZoom();
                setZoomModalVisible(true);
              }}
              style={styles.analysisZoomButton}
            >
              <Icon name="zoom-in" size={13} color="#FFFFFF" />
              <Text style={styles.analysisZoomButtonText}>Zoom</Text>
            </Pressable>
          ) : null}
          <View pointerEvents="none" style={styles.analysisCompleteBadge}>
            <Icon name="check-circle" size={16} color="#2E8E82" />
            <Text style={styles.analysisCompleteBadgeText}>{t('analysisComplete')}</Text>
          </View>
        </View>
        <Modal
          visible={zoomModalVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setZoomModalVisible(false)}
        >
          <View style={styles.zoomModalBackdrop}>
            <View style={styles.zoomModalHeader}>
              <Text style={styles.zoomModalTitle}>
                {frameCount > 1 ? `Frame ${activeFrameIndex + 1} of ${frameCount}` : 'Frame Inspection'}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <View style={styles.zoomLevelChip}>
                  <Text style={styles.zoomLevelText}>{zoomDisplay}</Text>
                </View>
                {zoomDisplay !== '1.0x' ? (
                  <Pressable onPress={resetPinchZoom} style={[styles.zoomLevelChip, styles.zoomLevelChipActive]}>
                    <Text style={styles.zoomLevelTextActive}>Reset</Text>
                  </Pressable>
                ) : null}
                <Pressable onPress={() => setZoomModalVisible(false)} style={styles.zoomCloseBtn}>
                  <Icon name="x" size={18} color="#FFFFFF" />
                </Pressable>
              </View>
            </View>
            {zoomedFrame ? (
              <View
                style={{ width: zoomStageWidth, height: zoomStageHeight, borderRadius: 16, backgroundColor: '#0B1220', overflow: 'hidden' }}
                {...zoomPanResponder.panHandlers}
              >
                <Animated.View
                  style={{
                    width: zoomStageWidth,
                    height: zoomStageHeight,
                    transform: [
                      { translateX: panXAnim },
                      { translateY: panYAnim },
                      { scale: pinchScaleAnim },
                    ],
                  }}
                >
                  <Image
                    source={{ uri: zoomedFrame.uri }}
                    style={StyleSheet.absoluteFill}
                    resizeMode="contain"
                  />
                  {zoomedFrame.keypoints?.length ? (
                    <PoseOverlay
                      keypoints={zoomedFrame.keypoints}
                      tracking
                      showStatus={false}
                      sourceWidth={zoomedFrame.width ?? 100}
                      sourceHeight={zoomedFrame.height ?? 100}
                      resizeMode="contain"
                    />
                  ) : null}
                </Animated.View>
              </View>
            ) : null}
            {frameCount > 1 ? (
              <View style={styles.zoomModalFooter}>
                <Pressable
                  onPress={() => {
                    resetPinchZoom();
                    setActiveFrameIndex((prev) => (prev - 1 + frameCount) % frameCount);
                  }}
                  style={styles.zoomNavBtn}
                >
                  <Icon name="chevron-left" size={16} color="#FFFFFF" />
                  <Text style={styles.zoomNavText}>Prev</Text>
                </Pressable>
                <Text style={styles.zoomHintText}>Pinch to zoom · Drag to pan</Text>
                <Pressable
                  onPress={() => {
                    resetPinchZoom();
                    setActiveFrameIndex((prev) => (prev + 1) % frameCount);
                  }}
                  style={styles.zoomNavBtn}
                >
                  <Text style={styles.zoomNavText}>Next</Text>
                  <Icon name="chevron-right" size={16} color="#FFFFFF" />
                </Pressable>
              </View>
            ) : (
              <Text style={styles.zoomHintText}>Pinch with 2 fingers to zoom · Double-tap to reset</Text>
            )}
          </View>
        </Modal>
        <SectionTitle eyebrow="OBSERVED MOVEMENTS" title={t('movementSummary')} />
          <View style={styles.observedList}>{analysis.observations.map((text) => <View key={text} style={styles.checkRow}><View style={styles.checkCircle}><Icon name="check" size={12} color="#2E8E82" /></View><Text style={styles.checkText}>{text}</Text></View>)}</View>
         {analysis.isLowConfidenceCapture ? (
           <View style={styles.lowConfidenceBanner}>
             <Icon name="alert-triangle" size={17} color="#9A6B24" />
             <Text style={styles.lowConfidenceBannerText}>⚠️ Poor Video Quality: Landmarks may be inaccurate. A retake is recommended.</Text>
           </View>
         ) : null}
          <View style={styles.metricGrid}>
             <View style={styles.metricCard}><Text style={styles.metricValue}>{analysis.trunkSway.toFixed(1)}°</Text><Text style={styles.metricLabel}>{t('trunkSway')}</Text></View>
             <View style={styles.metricCard}><Text style={styles.metricValue}>{analysis.weightShift.toFixed(1)}%</Text><Text style={styles.metricLabel}>{t('weightAsymmetry')}</Text></View>
             <View style={styles.metricCard}><Text style={styles.metricValue}>{analysis.stabilityHoldDuration.toFixed(1)}s</Text><Text style={styles.metricLabel}>{t('stableHold')}</Text></View>
          </View>
         <View style={[styles.formCard, { gap: 10 }]}>
           <Text style={styles.fieldLabel}>Used hands / support?</Text>
           <View style={styles.segmentRow}>
             <Pressable onPress={() => setUsedHands(false)} style={[styles.segment, !usedHands && styles.segmentActive]}>
               <Text style={[styles.segmentText, !usedHands && styles.segmentTextActive]}>No (Independent)</Text>
             </Pressable>
             <Pressable onPress={() => setUsedHands(true)} style={[styles.segment, usedHands && styles.segmentActive]}>
               <Text style={[styles.segmentText, usedHands && styles.segmentTextActive]}>Yes (Used support)</Text>
             </Pressable>
           </View>
           <Text style={styles.fieldLabel}>Assistance needed?</Text>
           <View style={styles.segmentRow}>
             {([
               ['none', 'None'],
               ['supervision', 'Supervision'],
               ['help', 'Physical help'],
             ] as const).map(([val, label]) => (
               <Pressable key={val} onPress={() => setAssistance(val)} style={[styles.segment, assistance === val && styles.segmentActive]}>
                 <Text style={[styles.segmentText, assistance === val && styles.segmentTextActive]}>{label}</Text>
               </Pressable>
             ))}
           </View>
         </View>
         <View style={styles.aiScoreCard}><View><Text style={styles.eyebrow}>AI SUGGESTED SCORE</Text><Text style={styles.aiScore}>{adjustedScore} <Text style={styles.aiScoreOutOf}>/ 4</Text></Text></View><View style={styles.aiSpark}><Icon name="zap" size={22} color="#5148B9" /></View></View>
          <View style={styles.twoButtons}><View style={{ flex: 1 }}><OutlineButton label={t('modify')} onPress={acceptScore} disabled={isAccepting} /></View><View style={{ flex: 1 }}><PrimaryButton label={isAccepting ? 'Accepting…' : t('accept')} onPress={acceptScore} disabled={isAccepting} /></View></View>
      </ScrollView>
    </AppShell>
  );
}

function ConfirmScreen({ task, suggestedScore, onBack, onSave, isSubmitting, t }: { task: AssessmentTask; suggestedScore: number; onBack: () => void; onSave: (score: number, notes: string) => void; isSubmitting: boolean; t: Translator }) {
  const colors = useColors();
  const [score, setScore] = useState(suggestedScore);
  const [notes, setNotes] = useState('');
  return (
    <AppShell screen="overview" onNavigate={() => {}} t={t} noNav>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
         <ScreenHeader title={t('confirmScore')} onBack={onBack} />
        <Text style={styles.pageTitle}>Task {task.number}: {task.title}</Text>
         {suggestedScore >= 0 && <View style={styles.confirmAI}><Text style={styles.eyebrow}>AI SUGGESTED SCORE</Text><Text style={styles.confirmScore}>{suggestedScore} <Text style={styles.aiScoreOutOf}>/ 4</Text></Text></View>}
        <Text style={styles.fieldLabel}>Your score</Text>
        <View style={styles.scorePicker}>{[0, 1, 2, 3, 4].map((value) => <Pressable key={value} onPress={() => setScore(value)} style={[styles.scoreOption, score === value && styles.scoreOptionActive]}><Text style={[styles.scoreOptionText, score === value && styles.scoreOptionTextActive]}>{value}</Text></Pressable>)}</View>
        <Text style={styles.fieldLabel}>Notes <Text style={{ color: colors.mutedForeground, fontWeight: '400' }}>(optional)</Text></Text>
        <TextInput value={notes} maxLength={2000} onChangeText={setNotes} style={[styles.notesField, { color: colors.text }]} placeholder="Enter any additional comments…" placeholderTextColor={colors.mutedForeground} multiline textAlignVertical="top" />
           <View style={styles.twoButtons}><View style={{ flex: 1 }}><OutlineButton label={t('cancel')} onPress={onBack} disabled={isSubmitting} /></View><View style={{ flex: 1 }}><PrimaryButton label={isSubmitting ? 'Saving…' : t('saveScore')} onPress={() => { if (score >= 0) onSave(score, notes); }} icon="check" disabled={isSubmitting || score < 0} /></View></View>
      </ScrollView>
    </AppShell>
  );
}

function SummaryScreen({ patient, scores, histories, onNavigate, onNextTask, onContinuePatient, t }: { patient: Patient; scores: Record<number, number>; histories: AssessmentHistory[]; onNavigate: (screen: Screen) => void; onNextTask: () => void; onContinuePatient: () => void; t: Translator }) {
  const patientHistory = histories.filter((item) => historyBelongsToPatient(item, patient)).sort((left, right) => right.date.localeCompare(left.date));
  const latestHistory = patientHistory[0];
  const hasCurrentScores = Object.keys(scores).length > 0;
  const persistedScores = latestHistory ? Object.fromEntries(Object.entries(latestHistory.taskResults).map(([taskNumber, result]) => [Number(taskNumber), result.score])) : {};
  const summaryScores = hasCurrentScores ? scores : persistedScores;
  const totalScore = latestHistory && !hasCurrentScores ? latestHistory.totalScore : Object.values(summaryScores).reduce((sum, score) => sum + score, 0);
  const completedCount = hasCurrentScores ? Object.keys(summaryScores).length : latestHistory?.completedCount ?? Object.keys(summaryScores).length;
  const scorePercentage = Math.round((totalScore / 56) * 100);
  const previousHistory = patientHistory[1];
  const improvement = latestHistory && previousHistory ? latestHistory.totalScore - previousHistory.totalScore : null;
  const highlights = getHistoryHighlights(latestHistory);
  const strengths = latestHistory && !hasCurrentScores ? highlights.strengths : tasks.filter((task) => summaryScores[task.number] >= 3).map((task) => task.title);
  const difficulties = latestHistory && !hasCurrentScores ? highlights.difficulties : tasks.filter((task) => summaryScores[task.number] < 3).map((task) => task.title);
  const summaryItems = [
    ...strengths.map((title) => ({ title, positive: true })),
    ...difficulties.map((title) => ({ title, positive: false })),
  ];
  const isHistoricalView = !hasCurrentScores && Boolean(latestHistory);
  return (
    <AppShell screen="reports" onNavigate={onNavigate} t={t}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
         <ScreenHeader title={t('assessmentSummary')} action={<View style={styles.donePill}><Icon name="check" size={13} color="#2E8E82" /><Text style={styles.donePillText}>{t('saved')}</Text></View>} />
        <View style={styles.reportHeader}><View style={styles.patientMiniAvatar}><Icon name="user" size={19} color="#5148B9" /></View><View style={{ flex: 1 }}><Text style={styles.bannerName}>{patient.name}</Text><Text style={styles.bannerMeta}>Assessment · {latestHistory ? formatDate(latestHistory.date) : 'New assessment'}</Text></View><Icon name="more-horizontal" size={20} color="#71809A" /></View>
        <View style={styles.totalScoreCard}><Text style={styles.eyebrow}>BBS TOTAL SCORE</Text><View style={styles.totalScoreRow}><Text style={styles.totalScore}>{totalScore}<Text style={styles.totalOut}>/56</Text></Text><View style={styles.riskBadge}><Text style={styles.riskText}>{completedCount < tasks.length ? `In progress (${completedCount}/14)` : getRiskLevel(totalScore)}</Text></View></View><View style={styles.scoreProgress}><View style={[styles.scoreProgressFill, { width: `${scorePercentage}%` }]} /></View><Text style={styles.scoreProgressMeta}>{completedCount} of 14 tasks scored · {scorePercentage}% of total</Text></View>
        <SectionTitle eyebrow="PERFORMANCE SUMMARY" title="What stands out" />
        <View style={styles.performanceGrid}><View style={styles.performanceCard}><Text style={styles.performanceValue}>{improvement === null ? 'Initial' : `${improvement >= 0 ? '+' : ''}${improvement}`}</Text><Text style={styles.performanceLabel}>{improvement === null ? 'Baseline visit' : 'Since last visit'}</Text><Text style={improvement === null ? styles.performanceNeutral : improvement >= 0 ? styles.performanceGood : styles.performanceNeutral}>{improvement === null ? 'Recorded' : improvement >= 0 ? 'Improving' : 'Needs review'}</Text></View><View style={styles.performanceCard}><Text style={styles.performanceValue}>{completedCount}/14</Text><Text style={styles.performanceLabel}>Tasks completed</Text><Text style={styles.performanceNeutral}>{completedCount === 14 ? 'Complete' : completedCount ? 'In progress' : 'Not started'}</Text></View></View>
        <View style={styles.summaryList}>{summaryItems.length ? summaryItems.map((item) => <View style={styles.summaryRow} key={item.title}><Icon name={item.positive ? 'check-circle' : 'alert-circle'} size={16} color={item.positive ? '#2E8E82' : '#B57A2B'} /><Text style={styles.summaryText}>{item.title}</Text></View>) : <Text style={styles.summaryText}>Complete assessment tasks to see strengths and focus areas.</Text>}</View>
         {isHistoricalView ? <PrimaryButton label={t('continueWithPatient')} onPress={onContinuePatient} icon="arrow-right" /> : completedCount < tasks.length ? <PrimaryButton label={`${t('startTask')} ${tasks.find(task => scores[task.number] === undefined)?.number ?? tasks.length}`} onPress={onNextTask} icon="arrow-right" /> : <PrimaryButton label={t('viewPatientReport')} onPress={() => onNavigate('reports')} icon="file-text" />}
         <OutlineButton label={t('viewPatientReport')} onPress={() => onNavigate('reports')} icon="file-text" />
      </ScrollView>
    </AppShell>
  );
}

function PatientsScreen({ patients, userRole, onNavigate, onSelectPatient }: { patients: Patient[]; userRole: UserRole; onNavigate: (screen: Screen) => void; onSelectPatient: (patient: Patient) => void }) {
  const isPatientRole = userRole === 'patient';
  const [searchQuery, setSearchQuery] = useState('');
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredPatients = useMemo(() => {
    if (!normalizedQuery || isPatientRole) return patients;
    return patients.filter((item) => (
      item.id.toLowerCase().includes(normalizedQuery)
      || item.name.toLowerCase().includes(normalizedQuery)
      || item.diagnosis.toLowerCase().includes(normalizedQuery)
    ));
  }, [patients, normalizedQuery, isPatientRole]);
  return (
    <AppShell screen="patients" onNavigate={onNavigate}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <ScreenHeader
          title={isPatientRole ? 'My Record' : 'Patients'}
          action={isPatientRole ? undefined : <Pressable onPress={() => onNavigate('patient-register')}><Icon name="user-plus" size={20} color="#5148B9" /></Pressable>}
        />
        {!isPatientRole ? (
          <View style={styles.searchField}>
            <Icon name="search" size={17} color="#71809A" />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search by Patient ID or name"
              placeholderTextColor="#71809A"
              style={styles.searchInput}
              autoCapitalize="none"
            />
            {searchQuery ? (
              <Pressable onPress={() => setSearchQuery('')} hitSlop={8}>
                <Icon name="x" size={16} color="#71809A" />
              </Pressable>
            ) : null}
          </View>
        ) : null}
         <SectionTitle eyebrow={isPatientRole ? 'PERSONAL RECORD' : 'ACTIVE PATIENTS'} title={isPatientRole ? 'Your assessment record' : 'Your caseload'} action={isPatientRole ? 'Read-only' : `${filteredPatients.length} patients`} />
          {filteredPatients.length === 0 ? (
            <View style={styles.emptyNote}>
              <Icon name="users" size={18} color="#71809A" />
              <Text style={styles.emptyNoteText}>
                {normalizedQuery ? `No patients matching "${searchQuery.trim()}".` : 'No patients registered yet.'}
              </Text>
            </View>
          ) : filteredPatients.map((item, index) => (
            <Pressable
              key={item.recordId ?? `${item.id}-${index}`}
              onPress={() => {
                onSelectPatient(item);
              }}
              style={styles.patientRow}
            >
              <View style={[styles.patientListAvatar, { backgroundColor: index % 3 === 0 ? '#E6E5FA' : index % 3 === 1 ? '#DDF4EF' : '#FBEBD4' }]}><Text style={styles.patientListInitial}>{item.name.split(' ').map((part) => part[0]).join('')}</Text></View>
              <View style={{ flex: 1 }}><Text style={styles.patientListName}>{item.name}</Text><Text style={styles.patientListMeta}>{item.id} · Age {item.age} · {item.diagnosis}</Text></View>
              <Icon name="chevron-right" size={18} color="#A8B2C2" />
            </Pressable>
          ))}
        <View style={styles.emptyNote}><Icon name="shield" size={18} color="#5148B9" /><Text style={styles.emptyNoteText}>{isPatientRole ? 'You can view and export your own Berg Balance reports only.' : 'Patient records are protected with role-based clinic access.'}</Text></View>
      </ScrollView>
    </AppShell>
  );
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character] ?? character);
}

function buildReportHtml(patient: Patient, history: AssessmentHistory): string {
  const safePatient = {
    id: patient?.id ?? '',
    name: patient?.name ?? '',
    age: patient?.age ?? '',
    gender: patient?.gender ?? '',
    diagnosis: patient?.diagnosis ?? '',
    strokeType: patient?.strokeType ?? '',
    side: patient?.side ?? '',
    therapistName: patient?.therapistName ?? DEFAULT_THERAPIST_NAME,
  };
  const safeHistory = {
    date: history?.date ?? history?.assessmentDate ?? '',
    totalScore: Number.isFinite(Number(history?.totalScore)) ? Number(history.totalScore) : 0,
    taskResults: history?.taskResults ?? {},
  };
  const results = tasks.map((task) => {
    const result = safeHistory.taskResults[String(task.number)];
    return `<tr><td>${task.number}</td><td>${escapeHtml(task.title)}</td><td>${result ? `${result.score} / 4` : '—'}</td><td>${escapeHtml(result?.aiSuggestion ?? '—')}</td><td>${escapeHtml(result?.notes || '—')}</td></tr>`;
  }).join('');
  const scored = tasks.filter((task) => safeHistory.taskResults[String(task.number)]);
   const strengths = Array.isArray(history.strengths) && history.strengths.length
     ? history.strengths
     : scored.filter((task) => safeHistory.taskResults[String(task.number)].score >= 3).map((task) => task.title);
   const difficulties = Array.isArray(history.areasOfDifficulty) && history.areasOfDifficulty.length
     ? history.areasOfDifficulty
     : scored.filter((task) => safeHistory.taskResults[String(task.number)].score < 3).map((task) => task.title);
  return `<!doctype html>
  <html><head><meta charset="utf-8"><style>
    @page { margin: 28px; } body { font-family: Arial, sans-serif; color: #17243D; }
    h1 { color: #443BA4; margin-bottom: 4px; } h2 { color: #443BA4; margin-top: 24px; }
    .muted { color: #66769A; font-size: 12px; } .header { border-bottom: 3px solid #5148B9; padding-bottom: 14px; }
    .summary { background: #EEF0FA; padding: 14px; margin-top: 18px; } .score { font-size: 28px; font-weight: bold; color: #5148B9; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 20px; margin-top: 12px; }
    table { border-collapse: collapse; width: 100%; font-size: 9px; } th { background: #5148B9; color: white; text-align: left; }
    th, td { border: 1px solid #DCE2EC; padding: 6px; vertical-align: top; } tr:nth-child(even) { background: #F7F8FB; }
    ul { margin-top: 6px; } li { margin-bottom: 4px; font-size: 12px; }
  </style></head><body>
    <div class="header"><h1>AI Balance Assist</h1><div class="muted">${escapeHtml(CLINIC_NAME)} · Berg Balance Scale clinical assessment sheet</div><div class="muted">Therapist: ${escapeHtml(safePatient.therapistName)} · Assessment date: ${escapeHtml(formatDate(safeHistory.date))}</div></div>
    <div class="summary"><div class="muted">BBS TOTAL SCORE</div><div class="score">${safeHistory.totalScore} / 56</div><div>${escapeHtml(getAssessmentStatusLabel(history))}</div></div>
    <h2>Patient details</h2><div class="grid">
      <div><b>Patient ID</b><br>${escapeHtml(safePatient.id)}</div><div><b>Patient name</b><br>${escapeHtml(safePatient.name)}</div>
      <div><b>Age</b><br>${escapeHtml(safePatient.age)}</div><div><b>Gender</b><br>${escapeHtml(safePatient.gender)}</div>
      <div><b>Stroke type / diagnosis</b><br>${escapeHtml(`${safePatient.strokeType}${safePatient.diagnosis ? ` · ${safePatient.diagnosis}` : ''}`)}</div><div><b>Affected side</b><br>${escapeHtml(safePatient.side)}</div>
      <div><b>Clinic / hospital</b><br>${escapeHtml(CLINIC_NAME)}</div>
    </div>
    <h2>Detailed task scores</h2><table><thead><tr><th>#</th><th>Task</th><th>Score</th><th>Score-based guidance</th><th>Therapist notes</th></tr></thead><tbody>${results}</tbody></table>
    <h2>Strengths vs. areas of difficulty</h2><div class="grid">
      <div><b>Strengths</b><ul>${(strengths.length ? strengths : ['No scored strengths yet']).map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>
      <div><b>Areas of difficulty</b><ul>${(difficulties.length ? difficulties : ['No areas flagged yet']).map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>
    </div>
    <p class="muted">Generated by AI Balance Assist. AI suggestions support, but do not replace, therapist clinical judgment.</p>
  </body></html>`;
}

// Expo Print on web prints the current page. Isolate the escaped report
// from the app shell, with no scripts or external resources.
async function printWebReport(html: string) {
  const frame = document.createElement('iframe');
  frame.title = 'Printable assessment';
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.style.cssText = 'position:fixed;width:1px;height:1px;left:-100px;top:0;border:0;';
  try {
    await new Promise<void>((resolve, reject) => {
      frame.onload = () => resolve();
      frame.onerror = () => reject(new Error('Could not prepare report.'));
      frame.srcdoc = html;
      document.body.appendChild(frame);
    });
    if (!frame.contentWindow) throw new Error('Print unavailable.');
    frame.contentWindow.print();
  } finally {
    frame.remove();
  }
}

function ReportsScreen({ selected, patient, histories, onNavigate }: { selected?: boolean; patient: Patient; histories: AssessmentHistory[]; onNavigate: (screen: Screen) => void }) {
  const [isExporting, setIsExporting] = useState(false);
  const history = histories.filter((item) => historyBelongsToPatient(item, patient)).sort((a, b) => b.date.localeCompare(a.date))[0];
  const scoredResults = history ? tasks.filter((task) => history.taskResults[String(task.number)]) : [];
  const highlights = getHistoryHighlights(history);
  const handleExport = async (mode: 'download' | 'share') => {
    if (!history) {
      Alert.alert('No report yet', 'Complete at least one assessment task before exporting a report.');
      return;
    }
    setIsExporting(true);
    try {
      const html = buildReportHtml(patient, history);
      if (Platform.OS === 'web') {
        await printWebReport(html);
      } else {
        const result = await Print.printToFileAsync({ html });
        if (mode === 'share' && await Sharing.isAvailableAsync()) {
          try {
            await Sharing.shareAsync(result.uri, { mimeType: 'application/pdf' });
          } catch {
            // Some Android preview builds reject the generated file URI. Keep
            // the report usable by falling back to the native print/save sheet.
            await Print.printAsync({ html });
          }
        } else {
          await Print.printAsync({ html });
        }
      }
    } catch (error) {
      console.error('[AI Balance Assist] Report generation failed', {
        mode,
        platform: Platform.OS,
        error,
      });
      Alert.alert('Report unavailable', 'The assessment sheet could not be generated. Please try again.');
    } finally {
      setIsExporting(false);
    }
  };
  return (
    <AppShell screen="reports" onNavigate={onNavigate}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title="Patient report" action={Platform.OS !== 'web' && <Pressable onPress={() => void handleExport('share')}><Icon name="share-2" size={20} color="#5148B9" /></Pressable>} />
        <View style={styles.reportHero}><Text style={styles.eyebrow}>{selected ? 'SELECTED ASSESSMENT' : 'LATEST ASSESSMENT'}</Text><Text style={styles.reportHeroTitle}>Berg Balance Scale</Text><Text style={styles.reportHeroMeta}>{patient.name} · {history ? formatDate(history.date) : 'No assessment yet'}</Text><View style={styles.reportHeroScore}><Text style={styles.reportHeroScoreText}>{history ? `${history.totalScore}/56` : '—'}</Text><Text style={styles.reportHeroRisk}>{getAssessmentStatusLabel(history)}</Text></View></View>
        <SectionTitle eyebrow="REPORT DETAILS" title="Assessment report" />
         <View style={styles.detailList}>{[['Clinic / hospital', CLINIC_NAME], ['Therapist', history?.therapistName || patient.therapistName || DEFAULT_THERAPIST_NAME], ['Patient ID', patient.id], ['Tasks completed', `${history?.completedCount ?? scoredResults.length} of 14`], ['Assessment type', 'Berg Balance Scale'], ['Status', history?.status === 'complete' ? 'Ready to share' : 'In progress']].map(([label, value]) => <View key={label} style={styles.detailRow}><Text style={styles.detailLabel}>{label}</Text><Text style={styles.detailValue}>{value}</Text></View>)}</View>
        <SectionTitle eyebrow="PERFORMANCE BREAKDOWN" title="Strengths and focus areas" />
         <View style={styles.performanceGrid}><View style={styles.performanceCard}><Text style={styles.performanceGood}>Strengths · {highlights.strengths.length}</Text>{(highlights.strengths.length ? highlights.strengths : ['Complete tasks to see strengths']).map((title) => <Text key={title} style={styles.reportBullet}>• {title}</Text>)}</View><View style={styles.performanceCard}><Text style={styles.performanceNeutral}>Focus areas · {highlights.difficulties.length}</Text>{(highlights.difficulties.length ? highlights.difficulties : ['No focus areas yet']).map((title) => <Text key={title} style={styles.reportBullet}>• {title}</Text>)}</View></View>
          <PrimaryButton label={isExporting ? 'Preparing report…' : Platform.OS === 'web' ? 'Print or save PDF' : 'Download PDF report'} onPress={() => void handleExport('download')} icon="download" disabled={isExporting} />
         {Platform.OS !== 'web' && <OutlineButton label={isExporting ? 'Preparing report…' : 'Share report'} onPress={() => void handleExport('share')} icon="share-2" disabled={isExporting} />}
        <OutlineButton label="Open progress view" onPress={() => onNavigate('progress')} icon="trending-up" />
      </ScrollView>
    </AppShell>
  );
}

function ProgressScreen({ patient, histories, onNavigate }: { patient: Patient; histories: AssessmentHistory[]; onNavigate: (screen: Screen) => void }) {
  const { width: screenWidth } = useWindowDimensions();
  const [chartMode, setChartMode] = useState<'tasks' | 'visits'>('tasks');
  const patientHistory = useMemo(() => histories.filter((item) => historyBelongsToPatient(item, patient)).sort((a, b) => a.date.localeCompare(b.date)), [histories, patient]);
  const points = patientHistory;
  const latestAssessment = patientHistory[patientHistory.length - 1];
  const taskSignalPoints = useMemo(() => {
    if (!latestAssessment?.taskResults) return [];
    return Object.entries(latestAssessment.taskResults)
      .map(([numStr, res]) => ({
        taskNumber: Number(numStr),
        title: tasks.find((t) => t.number === Number(numStr))?.title ?? `Task ${numStr}`,
        score: Number(res?.score ?? 0),
      }))
      .filter((item) => Number.isFinite(item.taskNumber) && Number.isFinite(item.score))
      .sort((a, b) => a.taskNumber - b.taskNumber);
  }, [latestAssessment]);

  const stepPx = 48;
  const padX = 24;
  const padY = 14;
  const svgHeight = 136;
  const plotHeight = svgHeight - padY * 2;
  const visibleChartWidth = Math.max(Math.min(screenWidth, 480) - 96, 220);
  const taskChartWidth = Math.max(visibleChartWidth, padX * 2 + Math.max(taskSignalPoints.length - 1, 0) * stepPx);
  const visitChartWidth = Math.max(visibleChartWidth, padX * 2 + Math.max(patientHistory.length - 1, 0) * 60);
  const maxScore = Math.max(...points.map((item) => item.totalScore), 56);
  const firstScore = points[0]?.totalScore ?? 0;
  const latestScore = points[points.length - 1]?.totalScore ?? 0;
  const getTaskPointXY = (index: number, score: number) => {
    const x = padX + index * stepPx;
    const y = padY + (1 - Math.max(0, Math.min(4, score)) / 4) * plotHeight;
    return { x, y };
  };
  const taskPolylinePoints = taskSignalPoints
    .map((item, idx) => {
      const { x, y } = getTaskPointXY(idx, item.score);
      return `${x},${y}`;
    })
    .join(' ');

  return (
    <AppShell screen="progress" onNavigate={onNavigate}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title="Patient progress" action={<Pressable onPress={() => onNavigate('reports')}><Text style={styles.headerAction}>Reports</Text></Pressable>} />
        <View style={styles.progressPatient}><View style={styles.patientMiniAvatar}><Icon name="user" size={18} color="#5148B9" /></View><View><Text style={styles.bannerName}>{patient.name}</Text><Text style={styles.bannerMeta}>{patientHistory.length} assessments{patientHistory[0] ? ` · Since ${formatDate(patientHistory[0].date)}` : ''}</Text></View></View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Pressable onPress={() => setChartMode('tasks')} style={[styles.segment, { minHeight: 38 }, chartMode === 'tasks' && styles.segmentActive]}>
            <Text style={[styles.segmentText, chartMode === 'tasks' && styles.segmentTextActive]}>Task Signal (0–4)</Text>
          </Pressable>
          <Pressable onPress={() => setChartMode('visits')} style={[styles.segment, { minHeight: 38 }, chartMode === 'visits' && styles.segmentActive]}>
            <Text style={[styles.segmentText, chartMode === 'visits' && styles.segmentTextActive]}>Visit Trend (0–56)</Text>
          </Pressable>
        </View>
         <View style={styles.chartCard}>
           <View style={styles.chartHeader}>
             <View>
               <Text style={styles.eyebrow}>{chartMode === 'tasks' ? 'TASK-BY-TASK SIGNAL' : 'SCORE TREND'}</Text>
               <Text style={styles.chartTitle}>{chartMode === 'tasks' ? `Latest Visit (${latestAssessment ? `${latestAssessment.totalScore}/56` : '—'})` : 'Berg Balance Scale'}</Text>
             </View>
             <Text style={styles.chartDelta}>
               {chartMode === 'tasks'
                 ? `${taskSignalPoints.length}/14 tasks`
                 : points.length <= 1
                   ? 'Initial visit'
                   : `${latestScore - firstScore >= 0 ? '+' : ''}${latestScore - firstScore} total`}
             </Text>
           </View>
           {chartMode === 'tasks' ? (
             <View style={styles.chart}>
               <View style={styles.chartAxis}><Text>4</Text><Text>3</Text><Text>2</Text><Text>1</Text><Text>0</Text></View>
               <ScrollView horizontal showsHorizontalScrollIndicator={taskChartWidth > visibleChartWidth} contentContainerStyle={{ minWidth: taskChartWidth }} style={styles.chartScroll}>
                 <View style={{ width: taskChartWidth }}>
                   {taskSignalPoints.length ? (
                     <>
                       <Svg width={taskChartWidth} height={svgHeight}>
                         {[0, 1, 2, 3, 4].map((tick) => {
                           const y = padY + (1 - tick / 4) * plotHeight;
                           return <Line key={tick} x1={0} y1={y} x2={taskChartWidth} y2={y} stroke="#E8ECF4" strokeWidth={1} />;
                         })}
                         {taskSignalPoints.length > 1 ? (
                           <Polyline
                             points={taskPolylinePoints}
                             fill="none"
                             stroke="#5148B9"
                             strokeWidth={3}
                             strokeLinecap="round"
                             strokeLinejoin="round"
                           />
                         ) : null}
                         {taskSignalPoints.map((item, idx) => {
                           const { x, y } = getTaskPointXY(idx, item.score);
                           return (
                             <Circle
                               key={item.taskNumber}
                               cx={x}
                               cy={y}
                               r={5.5}
                               fill="#FFFFFF"
                               stroke="#5148B9"
                               strokeWidth={3}
                             />
                           );
                         })}
                       </Svg>
                       <View style={{ position: 'relative', height: 22, width: taskChartWidth }}>
                         {taskSignalPoints.map((item, idx) => {
                           const { x } = getTaskPointXY(idx, item.score);
                           return (
                             <Pressable
                               key={`lbl-${item.taskNumber}`}
                               onPress={() => Alert.alert(`Task ${item.taskNumber}: ${item.title}`, `Score: ${item.score} / 4`)}
                               style={{ position: 'absolute', left: x - 20, width: 40, alignItems: 'center' }}
                             >
                               <Text style={styles.chartLabel}>T{item.taskNumber} ({item.score})</Text>
                             </Pressable>
                           );
                         })}
                       </View>
                     </>
                   ) : (
                     <View style={{ height: svgHeight, justifyContent: 'center', alignItems: 'center' }}>
                       <Text style={{ color: '#71809A', fontSize: 12 }}>Score at least one task to see the signal graph.</Text>
                     </View>
                   )}
                 </View>
               </ScrollView>
             </View>
           ) : (
             <View style={styles.chart}>
               <View style={styles.chartAxis}><Text>56</Text><Text>40</Text><Text>20</Text><Text>0</Text></View>
               <ScrollView horizontal showsHorizontalScrollIndicator={visitChartWidth > visibleChartWidth} contentContainerStyle={{ minWidth: visitChartWidth }} style={styles.chartScroll}>
                 <View style={{ width: visitChartWidth }}>
                   <View style={[styles.chartArea, { width: visitChartWidth }]}>
                     <View style={styles.chartLines}><View style={styles.gridLine} /><View style={styles.gridLine} /><View style={styles.gridLine} /><View style={styles.gridLine} /></View>
                     <View style={styles.plotLine}>
                       {points.slice(0, -1).map((item, index) => {
                         const next = points[index + 1];
                         const left = (index / Math.max(points.length - 1, 1)) * 100;
                         const width = 100 / Math.max(points.length - 1, 1);
                         const top = 125 - (item.totalScore / maxScore) * 116;
                         const nextTop = 125 - (next.totalScore / maxScore) * 116;
                         return <View key={`${item.id}-segment`} style={[styles.plotSegment, { left: `${left}%`, top, width: `${width}%`, transform: [{ rotate: `${Math.atan2(nextTop - top, visitChartWidth / Math.max(points.length - 1, 1)) * (180 / Math.PI)}deg` }] }]} />;
                       })}
                       {points.map((item, index) => (
                         <Pressable key={item.id} onPress={() => Alert.alert('Assessment score', `${formatDate(item.date)} · ${item.totalScore}/56`)} style={[styles.plotPoint, { left: `${(index / Math.max(points.length - 1, 1)) * 100}%`, top: 125 - (item.totalScore / maxScore) * 116 }]}>
                           <Text style={styles.plotLabel}>{item.totalScore}</Text>
                         </Pressable>
                       ))}
                     </View>
                   </View>
                   <View style={[styles.chartLabels, { width: visitChartWidth }]}>{points.length ? points.map((item) => <Text key={item.id} style={styles.chartLabel}>{formatDate(item.date).slice(0, 6)}</Text>) : <Text>No completed assessments yet</Text>}</View>
                 </View>
               </ScrollView>
             </View>
           )}
         </View>
        {chartMode === 'tasks' && taskSignalPoints.length > 0 ? (
          <>
            <SectionTitle eyebrow="TASK BREAKDOWN" title="Score progression per task" />
            {taskSignalPoints.map((item, idx) => {
              const prev = idx > 0 ? taskSignalPoints[idx - 1].score : null;
              const diff = prev === null ? null : item.score - prev;
              const diffLabel = diff === null ? 'Start' : diff > 0 ? `↑ +${diff}` : diff < 0 ? `↓ ${diff}` : '→ 0';
              return (
                <View key={item.taskNumber} style={styles.historyRow}>
                  <Text style={styles.historyDate}>T{item.taskNumber} · {item.title}</Text>
                  <Text style={styles.historyScore}>{item.score}/4</Text>
                  <Text style={styles.historyDelta}>{diffLabel}</Text>
                </View>
              );
            })}
          </>
        ) : null}
        <SectionTitle eyebrow="RECENT ASSESSMENTS" title="Assessment history" />
        {patientHistory.slice().reverse().map((item, index, items) => <View key={item.id} style={styles.historyRow}><Text style={styles.historyDate}>{formatDate(item.date)}</Text><Text style={styles.historyScore}>{item.totalScore}/56</Text><Text style={styles.historyDelta}>{index === items.length - 1 ? 'Initial' : `+${item.totalScore - patientHistory[Math.max(patientHistory.length - index - 2, 0)].totalScore}`}</Text></View>)}
        <View style={styles.infoCallout}><Icon name="info" size={17} color="#5148B9" /><Text style={styles.infoText}>Use the trend view to compare visits and discuss next steps with the care team.</Text></View>
      </ScrollView>
    </AppShell>
  );
}

function GuideScreen({ onNavigate, completed, save, t }: {
  onNavigate: (screen: Screen) => void; completed: number[]; save: (ids: number[]) => void; t: Translator;
}) {
  const colors = useColors();
  const [selected, select] = useState<number | null>(null);
  const [answer, choose] = useState<number | null>(null);
  const [reference, setReference] = useState(false);
  const [taskIndex, setTaskIndex] = useState<number | null>(null);
  const lesson = selected === null ? null : lessons[selected];
  const body = { color: colors.text, lineHeight: 22, marginVertical: 10 };
  const open = (index: number | null) => { choose(null); select(index); };
  return (
    <AppShell screen="guide" onNavigate={onNavigate} t={t}>
      <ScrollView key={String(selected) + reference} contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title="Learning & guide" onBack={() => selected === null ? onNavigate('home') : open(null)} />
        <View style={[styles.guideHero, { backgroundColor: colors.secondary }]}>
          <Icon name="book-open" size={24} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.guideTitle, { color: colors.text }]}>Berg Balance Scale</Text>
            <Text style={[styles.guideBody, { color: colors.text }]}>{completed.length} of {lessons.length} lessons completed on this device</Text>
          </View>
        </View>
        {lesson && selected !== null ? (
          <View style={{ gap: 10 }}>
            <Text style={[styles.detailHeroTitle, { color: colors.text }]}>{lesson.title}</Text>
            <Text style={body}>{lesson.body}</Text>
            <Text style={[body, { fontWeight: '700' }]}>{lesson.question}</Text>
            {lesson.answers.map((label, index) => (
              <OutlineButton key={label} label={label} onPress={() => {
                choose(index);
                if (index === lesson.correct && !completed.includes(selected)) save([...completed, selected]);
              }} />
            ))}
            {answer !== null && <Text accessibilityLiveRegion="polite" style={body}>
              {answer === lesson.correct ? 'Correct. ' : 'Try again. '}{lesson.why}
            </Text>}
            {answer === lesson.correct && <PrimaryButton label={selected + 1 < lessons.length ? 'Next lesson' : 'All lessons'}
              onPress={() => open(selected + 1 < lessons.length ? selected + 1 : null)} />}
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            <OutlineButton label={reference ? 'Back to lessons' : 'Browse all 14 tasks'} onPress={() => setReference(!reference)} />
            {reference ? <>
              <Text style={body}>For clinician review only. Use your approved protocol for scoring and safety.</Text>
              {tasks.map((task, i) => (
                <Pressable key={task.number} accessibilityRole="button" accessibilityState={{ expanded: taskIndex === i }}
                  onPress={() => setTaskIndex(taskIndex === i ? null : i)}
                  style={{ backgroundColor: colors.card, borderRadius: 14, padding: 16 }}>
                  <Text style={{ color: colors.text, fontWeight: '600' }}>{task.number}. {task.title}</Text>
                  {taskIndex === i && <Text style={body}>{task.instruction}{'\n'}Cue · {task.cue}</Text>}
                </Pressable>
              ))}
            </> : lessons.map((item, i) => (
              <Pressable key={item.title} accessibilityRole="button" style={[styles.guideRow, { backgroundColor: colors.card }]} onPress={() => open(i)}>
                <Icon name={completed.includes(i) ? 'check-circle' : 'circle'} size={18} color={colors.primary} />
                <Text style={[styles.guideRowTitle, { color: colors.text }]}>{item.title}</Text>
                <Icon name="chevron-right" size={17} color={colors.mutedForeground} />
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
    </AppShell>
  );
}

type Notice = ReturnType<typeof activity<AssessmentHistory>>[number];
function Inbox({ items, prefs, save, patient, onNavigate, t, offline, retry, open }: {
  items: Notice[]; prefs: Preferences; save: (changes: Partial<Preferences>) => void;
  patient: boolean; onNavigate: (screen: Screen) => void; t: Translator;
  offline: boolean; retry: () => void; open: (visit: AssessmentHistory) => void;
}) {
  const colors = useColors();
  const toggle = (kind: 'drafts' | 'reports', label: string) => (
    <View style={[styles.settingsRow, { borderBottomColor: colors.border }]}>
      <Text style={[styles.settingsLabel, { color: colors.text }]}>{label}</Text>
      <Switch accessibilityLabel={label} value={prefs[kind]} onValueChange={value => save({ [kind]: value })} />
    </View>
  );
  const mark = (keys: string[]) => save({ read: [...new Set([...keys, ...prefs.read])].slice(0, 50) });
  return (
    <SettingsDetailShell title="Notifications" onNavigate={onNavigate} t={t}>
      <Text style={{ color: colors.text, lineHeight: 21 }}>In-app updates on this device. The latest 50 matching visits appear here while signed in.</Text>
      {toggle('reports', 'Completed reports')}
      {!patient && toggle('drafts', 'Unfinished visits')}
      {offline && <OutlineButton label="Updates unavailable · Retry" onPress={retry} />}
      {items.some(item => item.unread) && <OutlineButton label="Mark all as read" onPress={() => mark(items.map(item => item.key))} />}
      {!items.length && !offline && <Text style={{ color: colors.text, marginVertical: 18 }}>No matching updates</Text>}
      {items.map(({ key, visit, unread }) => (
        <Pressable key={key} accessibilityRole="button" onPress={() => { mark([key]); open(visit); }}
          style={{ backgroundColor: unread ? colors.secondary : colors.card, marginTop: 10, padding: 16, borderRadius: 14 }}>
          <Text style={{ color: colors.text, fontWeight: '700' }}>{unread ? 'New · ' : ''}{visit.status === 'complete' ? 'Report ready' : 'Visit in progress'}</Text>
          <Text style={{ color: colors.text, marginTop: 6 }}>{visit.patientName} · {formatDate(visit.date)} · {visit.completedCount}/14 tasks</Text>
        </Pressable>
      ))}
    </SettingsDetailShell>
  );
}

function SettingsDetailShell({ title, onNavigate, children, t = defaultTranslate }: { title: string; onNavigate: (screen: Screen) => void; children: React.ReactNode; t?: Translator }) {
  const colors = useColors();
  return (
    <AppShell screen="settings" onNavigate={onNavigate} t={t}>
      <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title={title} onBack={() => onNavigate('settings')} />
        {children}
      </ScrollView>
    </AppShell>
  );
}

function ProfileScreen({ onNavigate, therapistName, email, emailVerified, userRole, clinicId, onSave, onReloadUser }: { onNavigate: (screen: Screen) => void; therapistName: string; email: string; emailVerified: boolean; userRole: UserRole; clinicId: string; onSave: (name: string) => Promise<void>; onReloadUser: () => Promise<void> }) {
  const colors = useColors();
  const [name, setName] = useState(therapistName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [securityBusy, setSecurityBusy] = useState(false);
  const [securityMessage, setSecurityMessage] = useState('');
  const [securityError, setSecurityError] = useState('');
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Enter the name you want to use in the app.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave(trimmedName);
      Alert.alert('Profile updated', 'Your account profile has been saved.');
    } catch {
      setError('We could not update your profile. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    const currentUser = auth.currentUser;
    if (!currentUser) return;
    setSecurityBusy(true);
    setSecurityError('');
    setSecurityMessage('');
    try {
      await sendEmailVerification(currentUser);
      setSecurityMessage(`Verification email sent to ${currentUser.email}.`);
    } catch {
      setSecurityError('Could not send verification email right now. Please try again shortly.');
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleSendReset = async () => {
    if (!email) return;
    setSecurityBusy(true);
    setSecurityError('');
    setSecurityMessage('');
    try {
      await sendPasswordResetEmail(auth, email);
      setSecurityMessage(`Password reset link sent to ${email}.`);
    } catch {
      setSecurityError('Could not send password reset email. Please try again.');
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleChangePassword = async () => {
    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.email) return;
    if (!currentPassword || newPassword.length < 12) {
      setSecurityMessage('');
      setSecurityError('Enter your current password and a new password of at least 12 characters.');
      return;
    }
    setSecurityBusy(true);
    setSecurityError('');
    setSecurityMessage('');
    try {
      const cred = EmailAuthProvider.credential(currentUser.email, currentPassword);
      await reauthenticateWithCredential(currentUser, cred);
      await updatePassword(currentUser, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setShowPasswordForm(false);
      setSecurityMessage('Your password has been updated.');
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? String((err as { code: string }).code) : '';
      setSecurityError(code.includes('invalid-credential') || code.includes('wrong-password') ? 'Current password is incorrect.' : 'Could not update password. Please try again.');
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleChangeEmail = async () => {
    const currentUser = auth.currentUser;
    const trimmedEmail = newEmail.trim();
    if (!currentUser || !currentUser.email) return;
    if (!trimmedEmail || !trimmedEmail.includes('@') || !emailPassword) {
      setSecurityMessage('');
      setSecurityError('Enter a valid new email address and your current password.');
      return;
    }
    setSecurityBusy(true);
    setSecurityError('');
    setSecurityMessage('');
    try {
      const cred = EmailAuthProvider.credential(currentUser.email, emailPassword);
      await reauthenticateWithCredential(currentUser, cred);
      await verifyBeforeUpdateEmail(currentUser, trimmedEmail);
      setNewEmail('');
      setEmailPassword('');
      setShowEmailForm(false);
      setSecurityMessage(`Confirmation link sent to ${trimmedEmail}. Your email will update after you click it.`);
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? String((err as { code: string }).code) : '';
      if (code.includes('invalid-credential') || code.includes('wrong-password')) setSecurityError('Current password is incorrect.');
      else if (code.includes('email-already-in-use')) setSecurityError('That email address is already in use.');
      else if (code.includes('invalid-email')) setSecurityError('Please enter a valid email address.');
      else setSecurityError('Could not start email change. Please try again.');
    } finally {
      setSecurityBusy(false);
    }
  };

  return (
    <SettingsDetailShell title="Profile" onNavigate={onNavigate}>
      <View style={[styles.detailHero, { backgroundColor: colors.secondary }]}>
        <View style={[styles.avatarLarge, { backgroundColor: colors.card }]}><Text style={[styles.avatarLargeText, { color: colors.primary }]}>{getTherapistInitials(name)}</Text></View>
        <Text style={[styles.detailHeroTitle, { color: colors.text }]}>Your account profile</Text>
        <Text style={[styles.detailHeroBody, { color: colors.mutedForeground }]}>This name appears on your home screen.</Text>
      </View>
      <View style={[styles.settingsForm, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.formLabel, { color: colors.text }]}>Display name</Text>
        <View style={[styles.inputWrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Icon name="user" size={17} color={colors.mutedForeground} />
          <TextInput value={name} onChangeText={setName} placeholder="Your name" placeholderTextColor={colors.mutedForeground} style={[styles.input, { color: colors.text }]} autoCapitalize="words" />
        </View>
        <Text style={[styles.formLabel, { color: colors.text }]}>Account email ({emailVerified ? 'Verified' : 'Unverified'})</Text>
        <View style={[styles.inputWrap, styles.readOnlyInput, { backgroundColor: colors.muted, borderColor: colors.border }]}>
          <Icon name="mail" size={17} color={colors.mutedForeground} />
          <TextInput value={email || 'No email available'} editable={false} style={[styles.input, { color: colors.text }]} />
        </View>
        <Text style={[styles.formLabel, { color: colors.text }]}>Role & Clinic</Text>
        <View style={[styles.inputWrap, styles.readOnlyInput, { backgroundColor: colors.muted, borderColor: colors.border }]}>
          <Icon name="shield" size={17} color={colors.mutedForeground} />
          <TextInput value={`${userRole.toUpperCase()}${clinicId ? ` · ${clinicId}` : ''}`} editable={false} style={[styles.input, { color: colors.text }]} />
        </View>
        {error ? <Text style={styles.fieldErrorText}>{error}</Text> : null}
        <PrimaryButton label={busy ? 'Saving…' : 'Save profile'} onPress={() => void handleSave()} icon="check" loading={busy} disabled={busy} />
      </View>

      <View style={[styles.settingsForm, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 14 }]}>
        <Text style={[styles.formSectionTitle, { color: colors.text }]}>Account security & emails</Text>
        <OutlineButton label="Refresh Role & Permissions" onPress={() => void onReloadUser().then(() => setSecurityMessage('Role and permissions refreshed from Firebase.'))} icon="refresh-cw" disabled={securityBusy} />
        {!emailVerified && email ? (
          <View style={{ gap: 8 }}>
            <OutlineButton label="Resend Verification Email" onPress={() => void handleResendVerification()} icon="mail" disabled={securityBusy} />
            <OutlineButton label="I've Verified — Refresh Status" onPress={() => void onReloadUser()} icon="refresh-cw" disabled={securityBusy} />
          </View>
        ) : null}
        <OutlineButton label="Send Password Reset Email" onPress={() => void handleSendReset()} icon="key" disabled={securityBusy || !email} />
        <OutlineButton label={showPasswordForm ? 'Cancel Password Change' : 'Change Password'} onPress={() => { setShowPasswordForm((v) => !v); setSecurityError(''); }} icon="lock" disabled={securityBusy} />
        {showPasswordForm ? (
          <View style={{ gap: 10, marginTop: 4 }}>
            <TextInput value={currentPassword} onChangeText={setCurrentPassword} placeholder="Current password" placeholderTextColor={colors.mutedForeground} style={[styles.textField, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }]} secureTextEntry />
            <TextInput value={newPassword} onChangeText={setNewPassword} placeholder="New password (min 12 chars)" placeholderTextColor={colors.mutedForeground} style={[styles.textField, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }]} secureTextEntry />
            <PrimaryButton label={securityBusy ? 'Updating…' : 'Update Password'} onPress={() => void handleChangePassword()} icon="check" loading={securityBusy} disabled={securityBusy} />
          </View>
        ) : null}
        <OutlineButton label={showEmailForm ? 'Cancel Email Change' : 'Change Account Email'} onPress={() => { setShowEmailForm((v) => !v); setSecurityError(''); }} icon="edit-2" disabled={securityBusy} />
        {showEmailForm ? (
          <View style={{ gap: 10, marginTop: 4 }}>
            <TextInput value={newEmail} onChangeText={setNewEmail} placeholder="New email address" placeholderTextColor={colors.mutedForeground} style={[styles.textField, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }]} autoCapitalize="none" keyboardType="email-address" />
            <TextInput value={emailPassword} onChangeText={setEmailPassword} placeholder="Current password to confirm" placeholderTextColor={colors.mutedForeground} style={[styles.textField, { color: colors.text, backgroundColor: colors.background, borderColor: colors.border }]} secureTextEntry />
            <PrimaryButton label={securityBusy ? 'Sending…' : 'Send Email Change Link'} onPress={() => void handleChangeEmail()} icon="mail" loading={securityBusy} disabled={securityBusy} />
          </View>
        ) : null}
        {securityError ? <Text style={styles.fieldErrorText}>{securityError}</Text> : null}
        {securityMessage ? <Text style={{ color: '#1F6D45', fontFamily: 'Inter_600SemiBold', fontSize: 12, lineHeight: 17 }}>{securityMessage}</Text> : null}
      </View>
    </SettingsDetailShell>
  );
}

function LanguageScreen({ onNavigate, language, onSelect, t }: { onNavigate: (screen: Screen) => void; language: Language; onSelect: (language: Language) => void; t: Translator }) {
  const colors = useColors();
  const languages: Array<{ id: Language; title: string; description: string }> = [
    { id: 'en', title: t('english'), description: language === 'ur' ? 'تشخیص کے کام کی جگہ کے لیے English استعمال کریں۔' : 'Use English for the assessment workspace.' },
    { id: 'ur', title: t('urdu'), description: language === 'ur' ? 'اپنی پسندیدہ زبان کے طور پر اردو محفوظ کریں۔' : 'Save Urdu as your preferred language for future translated content.' },
  ];

  return (
    <SettingsDetailShell title={t('language')} onNavigate={onNavigate} t={t}>
      <View style={[styles.detailHero, { backgroundColor: colors.secondary }]}>
        <View style={[styles.detailIcon, { backgroundColor: colors.card }]}><Icon name="globe" size={23} color={colors.primary} /></View>
        <Text style={[styles.detailHeroTitle, { color: colors.text }]}>{t('chooseLanguage')}</Text>
        <Text style={[styles.detailHeroBody, { color: colors.mutedForeground }]}>Your preference is saved on this device and will be used as more app content is translated.</Text>
      </View>
      <View style={styles.settingsOptionList}>
        {languages.map((item) => {
          const selected = item.id === language;
          return (
            <Pressable key={item.id} onPress={() => onSelect(item.id)} style={({ pressed }) => [styles.settingsOptionRow, { backgroundColor: colors.card, borderColor: colors.border }, selected && { backgroundColor: colors.secondary, borderColor: colors.primary }, pressed && { opacity: 0.78 }]}>
              <View style={[styles.optionIndicator, { borderColor: selected ? colors.primary : colors.input }]}>{selected ? <View style={[styles.optionDot, { backgroundColor: colors.primary }]} /> : null}</View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.optionTitle, { color: colors.text }]}>{item.title}</Text>
                <Text style={[styles.optionBody, { color: colors.mutedForeground }]}>{item.description}</Text>
              </View>
              {selected ? <Icon name="check" size={17} color={colors.primary} /> : null}
            </Pressable>
          );
        })}
      </View>
       <View style={[styles.infoCallout, { backgroundColor: colors.secondary }]}><Icon name="check-circle" size={17} color={colors.teal} /><Text style={[styles.infoText, { color: colors.cardForeground }]}>{t('language')}: {language === 'ur' ? t('urdu') : t('english')}</Text></View>
    </SettingsDetailShell>
  );
}

function ThemeScreen({ onNavigate, preference, onSelect, t }: { onNavigate: (screen: Screen) => void; preference: ThemePreference; onSelect: (preference: ThemePreference) => void; t: Translator }) {
  const colors = useColors();
  const options: Array<{ id: ThemePreference; title: string; description: string; icon: string }> = [
    { id: 'system', title: t('followDevice'), description: 'Automatically match your phone appearance setting.', icon: 'smartphone' },
    { id: 'light', title: t('light'), description: 'Use the bright clinical workspace theme.', icon: 'sun' },
    { id: 'dark', title: t('dark'), description: 'Use a comfortable dark workspace with high-contrast text.', icon: 'moon' },
  ];

  return (
    <SettingsDetailShell title={t('theme')} onNavigate={onNavigate} t={t}>
      <View style={[styles.detailHero, { backgroundColor: colors.secondary }]}>
        <View style={[styles.detailIcon, { backgroundColor: colors.card }]}><Icon name="moon" size={23} color={colors.primary} /></View>
        <Text style={[styles.detailHeroTitle, { color: colors.text }]}>{t('chooseTheme')}</Text>
        <Text style={[styles.detailHeroBody, { color: colors.mutedForeground }]}>Choose whether AI Balance Assist follows your device or stays light or dark.</Text>
      </View>
      <View style={styles.settingsOptionList}>
        {options.map((item) => {
          const selected = item.id === preference;
          return (
            <Pressable key={item.id} onPress={() => onSelect(item.id)} style={({ pressed }) => [styles.settingsOptionRow, { backgroundColor: colors.card, borderColor: colors.border }, selected && { backgroundColor: colors.secondary, borderColor: colors.primary }, pressed && { opacity: 0.78 }]}>
              <View style={[styles.themeOptionIcon, { backgroundColor: colors.muted }, selected && { backgroundColor: colors.secondary }]}><Icon name={item.icon} size={17} color={selected ? colors.primary : colors.mutedForeground} /></View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.optionTitle, { color: colors.text }]}>{item.title}</Text>
                <Text style={[styles.optionBody, { color: colors.mutedForeground }]}>{item.description}</Text>
              </View>
              {selected ? <Icon name="check" size={17} color={colors.primary} /> : null}
            </Pressable>
          );
        })}
      </View>
    </SettingsDetailShell>
  );
}

function PrivacyScreen({ onNavigate, onClearPreferences }: { onNavigate: (screen: Screen) => void; onClearPreferences: () => Promise<void> }) {
  const colors = useColors();
  const confirmClear = () => Alert.alert(
    'Clear saved preferences?',
    'This resets the language, notification settings, read status and lesson progress on this device. Patient and assessment records in Firebase will not be deleted.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear preferences', style: 'destructive', onPress: () => void onClearPreferences() },
    ],
  );

  return (
    <SettingsDetailShell title="Data & Privacy" onNavigate={onNavigate}>
      <View style={[styles.detailHero, { backgroundColor: colors.secondary }]}>
        <View style={[styles.detailIcon, { backgroundColor: colors.card }]}><Icon name="shield" size={23} color={colors.teal} /></View>
        <Text style={[styles.detailHeroTitle, { color: colors.text }]}>Your data, clearly explained</Text>
        <Text style={[styles.detailHeroBody, { color: colors.mutedForeground }]}>AI Balance Assist keeps your clinical workflow private and gives you control over local preferences.</Text>
      </View>
      <View style={[styles.privacyList, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[styles.privacyRow, { borderBottomColor: colors.border }]}><View style={[styles.privacyIcon, { backgroundColor: colors.muted }]}><Icon name="database" size={17} color={colors.primary} /></View><View style={{ flex: 1 }}><Text style={[styles.optionTitle, { color: colors.text }]}>Clinical records</Text><Text style={[styles.optionBody, { color: colors.mutedForeground }]}>Patient and assessment records are stored in the connected Firebase project for your signed-in account.</Text></View></View>
        <View style={[styles.privacyRow, { borderBottomColor: colors.border }]}><View style={[styles.privacyIcon, { backgroundColor: colors.muted }]}><Icon name="camera" size={17} color={colors.primary} /></View><View style={{ flex: 1 }}><Text style={[styles.optionTitle, { color: colors.text }]}>Camera analysis</Text><Text style={[styles.optionBody, { color: colors.mutedForeground }]}>Camera access is used only when you start a movement recording task.</Text></View></View>
        <View style={[styles.privacyRow, { borderBottomColor: colors.border }]}><View style={[styles.privacyIcon, { backgroundColor: colors.muted }]}><Icon name="lock" size={17} color={colors.primary} /></View><View style={{ flex: 1 }}><Text style={[styles.optionTitle, { color: colors.text }]}>Account access</Text><Text style={[styles.optionBody, { color: colors.mutedForeground }]}>Firebase Authentication protects access to your therapist workspace.</Text></View></View>
      </View>
      <OutlineButton label="Clear saved preferences" onPress={confirmClear} icon="trash-2" />
      <Text style={[styles.disclaimerText, { color: colors.mutedForeground }]}>Clearing preferences does not delete cloud records. Contact support if you need help with a data request.</Text>
    </SettingsDetailShell>
  );
}

function AboutScreen({ onNavigate }: { onNavigate: (screen: Screen) => void }) {
  const colors = useColors();
  return (
    <SettingsDetailShell title="About AI Balance Assist" onNavigate={onNavigate}>
      <View style={[styles.aboutHero, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <LogoMark small />
        <Text style={[styles.aboutTitle, { color: colors.text }]}>AI Balance Assist</Text>
        <Text style={[styles.aboutSubtitle, { color: colors.primary }]}>Berg Balance Scale</Text>
        <Text style={[styles.aboutVersion, { color: colors.mutedForeground }]}>Version 1.0.0</Text>
      </View>
      <View style={[styles.infoCard, { backgroundColor: colors.card, borderColor: colors.border }]}><Text style={[styles.cardTitle, { color: colors.text }]}>Built for better rehabilitation</Text><Text style={[styles.cardBody, { color: colors.mutedForeground }]}>AI Balance Assist helps physiotherapists guide Berg Balance Scale assessments, capture movement, review AI-assisted observations, and keep progress visible over time.</Text></View>
      <View style={[styles.infoCallout, { backgroundColor: colors.secondary }]}><Icon name="alert-circle" size={17} color={colors.warning} /><Text style={[styles.infoText, { color: colors.cardForeground }]}>AI suggestions support clinical judgment and should always be reviewed by a qualified physiotherapist.</Text></View>
    </SettingsDetailShell>
  );
}

async function openSupportLink(url: string, label: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Unable to open link', `Please open ${label} manually: ${url}`);
  }
}

function SupportScreen({ onNavigate }: { onNavigate: (screen: Screen) => void }) {
  const colors = useColors();
  return (
    <SettingsDetailShell title="Help & Support" onNavigate={onNavigate}>
      <View style={[styles.detailHero, { backgroundColor: colors.secondary }]}>
        <View style={[styles.detailIcon, { backgroundColor: colors.card }]}><Icon name="life-buoy" size={23} color={colors.primary} /></View>
        <Text style={[styles.detailHeroTitle, { color: colors.text }]}>We’re here to help</Text>
        <Text style={[styles.detailHeroBody, { color: colors.mutedForeground }]}>Reach out with product questions, clinical workflow feedback, or account support requests.</Text>
      </View>
      <View style={[styles.supportList, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Pressable onPress={() => void openSupportLink(`mailto:${SUPPORT_EMAIL}?subject=AI%20Balance%20Assist%20support`, 'email support')} style={({ pressed }) => [styles.supportRow, { borderBottomColor: colors.border }, pressed && { opacity: 0.75 }]}>
          <View style={[styles.supportIcon, { backgroundColor: colors.muted }]}><Icon name="mail" size={18} color={colors.primary} /></View><View style={{ flex: 1 }}><Text style={[styles.optionTitle, { color: colors.text }]}>Email support</Text><Text style={[styles.optionBody, { color: colors.mutedForeground }]}>{SUPPORT_EMAIL}</Text></View><Icon name="external-link" size={17} color={colors.mutedForeground} />
        </Pressable>
        <Pressable onPress={() => void openSupportLink(SUPPORT_LINKS.github, 'GitHub')} style={({ pressed }) => [styles.supportRow, { borderBottomColor: colors.border }, pressed && { opacity: 0.75 }]}>
          <View style={[styles.supportIcon, { backgroundColor: colors.muted }]}><Icon name="github" size={18} color={colors.primary} /></View><View style={{ flex: 1 }}><Text style={[styles.optionTitle, { color: colors.text }]}>GitHub</Text><Text style={[styles.optionBody, { color: colors.mutedForeground }]}>umair-aziz025</Text></View><Icon name="external-link" size={17} color={colors.mutedForeground} />
        </Pressable>
        <Pressable onPress={() => void openSupportLink(SUPPORT_LINKS.linkedin, 'LinkedIn')} style={({ pressed }) => [styles.supportRow, { borderBottomColor: colors.border }, pressed && { opacity: 0.75 }]}>
          <View style={[styles.supportIcon, { backgroundColor: colors.muted }]}><Icon name="linkedin" size={18} color={colors.primary} /></View><View style={{ flex: 1 }}><Text style={[styles.optionTitle, { color: colors.text }]}>LinkedIn</Text><Text style={[styles.optionBody, { color: colors.mutedForeground }]}>umair-aziz001</Text></View><Icon name="external-link" size={17} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <View style={[styles.infoCallout, { backgroundColor: colors.secondary }]}><Icon name="message-circle" size={17} color={colors.teal} /><Text style={[styles.infoText, { color: colors.cardForeground }]}>Support replies are handled by the AI Balance Assist project team.</Text></View>
    </SettingsDetailShell>
  );
}

function StaffAuditScreen({ onNavigate, clinicId, currentUid, patientsCount, assessmentsCount }: { onNavigate: (screen: Screen) => void; clinicId: string; currentUid: string; patientsCount: number; assessmentsCount: number }) {
  const colors = useColors();
  const [tab, setTab] = useState<'staff' | 'logs'>('staff');
  const [staff, setStaff] = useState<Array<{ uid: string; email: string; displayName: string; role: string; status: string; clinicId: string }>>([]);
  const [logs, setLogs] = useState<Array<{ id: string; action: string; actorEmail: string; targetEmail: string; details: string; createdAt: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [actionBusyUid, setActionBusyUid] = useState('');
  const [loadError, setLoadError] = useState('');
  const [actionMessage, setActionMessage] = useState('');


  const loadAdminData = async () => {
    if (!clinicId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const [clinicStaffSnap, clinicLogsSnap] = await Promise.all([
        getDocs(query(collection(db, 'clinicUsers'), where('clinicId', '==', clinicId))),
        getDocs(query(collection(db, 'auditLogs'), where('clinicId', '==', clinicId))),
      ]);
      const staffMap = new Map<string, { uid: string; email: string; displayName: string; role: string; status: string; clinicId: string }>();
      for (const d of clinicStaffSnap.docs) {
        const data = d.data() as Record<string, unknown>;
        staffMap.set(d.id, {
          uid: d.id,
          email: String(data.email || ''),
          displayName: String(data.displayName || ''),
          role: String(data.role || 'assistant'),
          status: String(data.status || 'active'),
          clinicId: String(data.clinicId || ''),
        });
      }
      const members = Array.from(staffMap.values());
      const confirmed = members.filter(m => m.status === 'active' || m.status === 'banned');
      for (let start = 0; start < confirmed.length; start += 100) {
        const batch = confirmed.slice(start, start + 100);
        const { emails } = await clinicalRequest<{ emails: { uid: string; email: string }[] }>(
          'admin/directory-emails', { uids: batch.map(m => m.uid) },
        );
        const verified = new Map(emails.map(entry => [entry.uid, entry.email]));
        for (const member of batch) member.email = verified.get(member.uid) ?? 'Email unavailable';
      }
      setStaff(members);

      const logMap = new Map<string, { id: string; action: string; actorEmail: string; targetEmail: string; details: string; createdAt: string }>();
      for (const d of clinicLogsSnap.docs) {
        const data = d.data() as Record<string, unknown>;
        logMap.set(d.id, {
          id: d.id,
          action: String(data.action || ''),
          actorEmail: String(data.actorEmail || ''),
          targetEmail: String(data.targetEmail || ''),
          details: String(data.details || ''),
          createdAt: String(data.createdAt || ''),
        });
      }
      setLogs(Array.from(logMap.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    } catch {
      setStaff([]);
      setLoadError('Could not load clinic staff directory and audit logs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAdminData();
  }, [clinicId]);

  const callAdminApi = async (path: string, body: Record<string, unknown>, targetUid: string, successText: string) => {
    const currentUser = auth.currentUser;
    if (!currentUser) return;
    setActionBusyUid(targetUid);
    setLoadError('');
    setActionMessage('');
    try {
      await clinicalRequest(path.slice('/api/'.length), body);
      setActionMessage(successText);
      await loadAdminData();
    } catch {
      setLoadError('Admin action failed. Check your permissions and connection.');
    } finally {
      setActionBusyUid('');
    }
  };

  const bannedCount = staff.filter((s) => s.status === 'banned').length;

  return (
    <SettingsDetailShell title="Admin Dashboard" onNavigate={onNavigate}>
      <View style={[styles.detailHero, { backgroundColor: colors.secondary }]}>
        <View style={[styles.detailIcon, { backgroundColor: colors.card }]}><Icon name="shield" size={23} color={colors.primary} /></View>
        <Text style={[styles.detailHeroTitle, { color: colors.text }]}>{clinicId || 'Clinic Workspace'}</Text>
        <Text style={[styles.detailHeroBody, { color: colors.mutedForeground }]}>
          {patientsCount} patients · {assessmentsCount} assessments · {staff.length} staff ({bannedCount} banned)
        </Text>
      </View>

      <OutlineButton label="Refresh directory" disabled={loading || !!actionBusyUid} onPress={() => void loadAdminData()} />
      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
        <Pressable onPress={() => setTab('staff')} style={[styles.segment, tab === 'staff' && styles.segmentActive]}>
          <Text style={[styles.segmentText, tab === 'staff' && styles.segmentTextActive]}>Staff & Roles ({staff.length})</Text>
        </Pressable>
        <Pressable onPress={() => setTab('logs')} style={[styles.segment, tab === 'logs' && styles.segmentActive]}>
          <Text style={[styles.segmentText, tab === 'logs' && styles.segmentTextActive]}>Audit Logs ({logs.length})</Text>
        </Pressable>
      </View>

      {loading ? <ActivityIndicator color={colors.primary} style={{ marginTop: 12 }} /> : null}
      {loadError ? <Text style={styles.authError}>{loadError}</Text> : null}
      {actionMessage ? <Text style={{ color: '#1F6D45', fontFamily: 'Inter_600SemiBold', fontSize: 12, marginBottom: 10 }}>{actionMessage}</Text> : null}

      {tab === 'staff' ? (
        <View style={{ gap: 10 }}>
          {staff.length === 0 && !loading ? (
            <View style={[styles.formCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={{ color: colors.mutedForeground }}>No staff records synced yet.</Text>
            </View>
          ) : staff.map((member) => {
            const isSelf = member.uid === currentUid;
            const isBanned = member.status === 'banned';
            const busy = actionBusyUid === member.uid;
            return (
              <View key={member.uid} style={[styles.formCard, { backgroundColor: colors.card, borderColor: colors.border, gap: 10 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.settingsLabel, { color: colors.text }]}>{member.displayName || member.email || member.uid}</Text>
                    <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{member.email}</Text>
                    <Text style={{ color: colors.mutedForeground, fontSize: 10, marginTop: 2 }}>
                      {member.status === 'requested' ? 'Pending clinic approval' : member.clinicId} · {member.status.toUpperCase()}
                    </Text>
                  </View>
                  <Text style={{ color: isBanned ? '#B7525E' : colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>
                    {member.role.toUpperCase()}
                  </Text>
                </View>
                {!isSelf ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                    {(['patient', 'therapist', 'admin'] as const).map((r) => {
                      const active = member.role === r && member.status !== 'requested';
                      return (
                        <Pressable
                          key={r}
                          disabled={busy || active || member.status === 'changing'}
                          onPress={() => void callAdminApi(`/api/admin/users/${member.uid}/role`, { role: r }, member.uid, `Updated ${member.email} to ${r}.`)}
                          style={{
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: active ? '#5148B9' : '#CBD4E4',
                            backgroundColor: active ? '#EEF0FA' : '#F5F7FB',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Text style={{ color: active ? '#5148B9' : '#52627B', fontFamily: 'Inter_700Bold', fontSize: 12 }}>
                            {r === 'patient' ? 'Patient' : r === 'therapist' ? 'Therapist' : 'Admin'}
                          </Text>
                        </Pressable>
                      );
                    })}
                    <Pressable
                      disabled={busy || member.status === 'requested'}
                      onPress={() => void callAdminApi(`/api/admin/users/${member.uid}/ban`, { banned: !isBanned }, member.uid, `${isBanned ? 'Unbanned' : 'Banned'} ${member.email}.`)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: isBanned ? '#1F6D45' : '#C94F58',
                        backgroundColor: isBanned ? '#EEF8F2' : '#FDF1F2',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Text style={{ color: isBanned ? '#1F6D45' : '#B7525E', fontFamily: 'Inter_700Bold', fontSize: 12 }}>
                        {isBanned ? 'Unban' : 'Ban'}
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>Current admin session</Text>
                )}
              </View>
            );
          })}
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          {logs.length === 0 && !loading ? (
            <View style={[styles.formCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={{ color: colors.mutedForeground }}>No audit events recorded yet.</Text>
            </View>
          ) : logs.map((entry) => (
            <View key={entry.id} style={[styles.formCard, { backgroundColor: colors.card, borderColor: colors.border, gap: 4 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>{entry.action}</Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 10 }}>{entry.createdAt ? entry.createdAt.slice(0, 19).replace('T', ' ') : ''}</Text>
              </View>
              <Text style={{ color: colors.text, fontSize: 12 }}>{entry.details}</Text>
              <Text style={{ color: colors.mutedForeground, fontSize: 10 }}>
                By: {entry.actorEmail || 'system'}{entry.targetEmail ? ` → ${entry.targetEmail}` : ''}
              </Text>
            </View>
          ))}
        </View>
      )}
    </SettingsDetailShell>
  );
}

function SettingsScreen({ onNavigate, onLogout, therapistName, email, userRole, language, themePreference, t }: { onNavigate: (screen: Screen) => void; onLogout: () => void; therapistName: string; email: string; userRole: UserRole; language: Language; themePreference: ThemePreference; t: Translator }) {
  const colors = useColors();
  const items: Array<{ icon: string; label: string; value: string; screen?: Screen }> = [
    { icon: 'user', label: t('profile'), value: therapistName, screen: 'profile' },
    ...(userRole === 'admin' ? [{ icon: 'users', label: 'Clinic Staff & Audit', value: 'Admin', screen: 'staff' as Screen }] : []),
    { icon: 'globe', label: t('language'), value: language === 'ur' ? t('urdu') : t('english'), screen: 'language' },
    { icon: 'moon', label: t('theme'), value: themePreference === 'dark' ? t('dark') : themePreference === 'light' ? t('light') : t('followDevice'), screen: 'theme' },
    { icon: 'bell', label: 'Notifications', value: 'In-app', screen: 'notifications' },
    { icon: 'shield', label: t('dataPrivacy'), value: 'Protected', screen: 'privacy' },
    { icon: 'info', label: t('aboutApp'), value: 'Version 1.0', screen: 'about' },
    { icon: 'help-circle', label: t('helpSupport'), value: '', screen: 'support' },
  ];

  const handleItemPress = (item: typeof items[number]) => {
    if (item.screen) {
      onNavigate(item.screen);
      return;
    }

  };

  return (
    <AppShell screen="settings" onNavigate={onNavigate} t={t}>
      <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={styles.scrollContent}>
        <ScreenHeader title={t('settings')} />
        <Pressable onPress={() => onNavigate('profile')} style={({ pressed }) => [styles.settingsProfile, { backgroundColor: colors.card, borderColor: colors.border }, pressed && { opacity: 0.78 }]}><View style={[styles.avatarLarge, { backgroundColor: colors.secondary }]}><Text style={[styles.avatarLargeText, { color: colors.primary }]}>{getTherapistInitials(therapistName)}</Text></View><View style={{ flex: 1 }}><Text style={[styles.profileName, { color: colors.text }]}>{therapistName}</Text><Text style={[styles.profileRole, { color: colors.mutedForeground }]}>{email || 'Physiotherapist · Balance clinic'}</Text></View><Icon name="chevron-right" size={18} color={colors.mutedForeground} /></Pressable>
        <View style={[styles.settingsList, { backgroundColor: colors.card, borderColor: colors.border }]}>{items.map((item) => <Pressable key={item.label} onPress={() => handleItemPress(item)} style={({ pressed }) => [styles.settingsRow, { borderBottomColor: colors.border }, pressed && { opacity: 0.7 }]}><View style={[styles.settingsIcon, { backgroundColor: colors.muted }]}><Icon name={item.icon} size={17} color={colors.primary} /></View><Text style={[styles.settingsLabel, { color: colors.cardForeground }]}>{item.label}</Text><Text style={[styles.settingsValue, { color: colors.mutedForeground }]}>{item.value}</Text><Icon name="chevron-right" size={17} color={colors.mutedForeground} /></Pressable>)}</View>
          <Pressable style={[styles.logoutButton, { backgroundColor: colors.secondary }]} onPress={onLogout}><Icon name="log-out" size={17} color={colors.destructive} /><Text style={[styles.logoutText, { color: colors.destructive }]}>{t('logOut')}</Text></Pressable>
      </ScrollView>
    </AppShell>
  );
}

export default function TabOneScreen() {
  const { preference: themePreference, setPreference: setThemePreference, colors: themeColors, isDark } = useTheme();
  activeThemeColors = themeColors;
  activeThemeIsDark = isDark;
  const [booting, setBooting] = useState(true);
  const [screen, setScreen] = useState<Screen>('login');
  const [patient, setPatient] = useState<Patient>(initialPatient);
  const [patients, setPatients] = useState<Patient[]>(initialPatients);
  const [histories, setHistories] = useState<AssessmentHistory[]>([]);
  const [currentTask, setCurrentTask] = useState(1);
  const [scores, setScores] = useState<Record<number, number>>({});
  const [taskNotes, setTaskNotes] = useState<Record<number, string>>({});

  const [movementAnalysis, setMovementAnalysis] = useState<MovementAnalysis>(() => buildMovementAnalysis(tasks[0], []));
  const [isSubmittingAssessment, setIsSubmittingAssessment] = useState(false);
  const submittingAssessmentRef = useRef(false);
  const activeAssessmentDocIdsRef = useRef<Record<string, string>>({});
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [userRole, setUserRole] = useState<UserRole>('patient');
  const [userClinicId, setUserClinicId] = useState('');
  const [linkedRecordId, setLinkedRecordId] = useState('');
  const [reportId, setReportId] = useState('');
  const [offline, setOffline] = useState(false);
  const [retry, setRetry] = useState(0);
  const scopeKey = authUser?.emailVerified && !booting && userClinicId && (userRole !== 'patient' || linkedRecordId)
    ? 'activity-v1:' + JSON.stringify([authUser.uid, userClinicId, userRole, linkedRecordId]) : '';
  const [saved, setSaved] = useState<{ key: string; prefs: Preferences } | null>(null);
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    let active = true;
    setSaved(null);
    if (scopeKey) void writes.current.then(() => AsyncStorage.getItem(scopeKey)).catch(() => null).then(raw => {
      if (active) setSaved({ key: scopeKey, prefs: preferences(raw) });
    });
    return () => { active = false; };
  }, [scopeKey]);
  const ready = saved?.key === scopeKey;
  const prefs = ready ? saved.prefs : preferences(null);
  const savePrefs = (changes: Partial<Preferences>) => {
    if (!scopeKey || !ready) return;
    const next = { ...prefs, ...changes };
    setSaved({ key: scopeKey, prefs: next });
    writes.current = writes.current.then(() => AsyncStorage.setItem(scopeKey, JSON.stringify(next)))
      .catch(() => Alert.alert('Storage unavailable', 'These preferences may be lost when you leave the app.'));
  };
  const notices = useMemo(() => activity(histories, prefs, userRole === 'patient'), [histories, prefs, userRole]);
  const unread = ready ? notices.filter(item => item.unread).length : 0;

  useEffect(() => {
    if (!scopeKey || !authUser) return;
    let active = true;
    const constraints = [where('clinicId', '==', userClinicId)];
    if (userRole === 'therapist') constraints.push(where('therapistUid', '==', authUser.uid));
    if (userRole === 'patient') constraints.push(where('patientRecordId', '==', linkedRecordId));
    const stop = onSnapshot(query(collection(db, 'assessments'), ...constraints),
      { includeMetadataChanges: true }, snapshot => {
        if (!active || auth.currentUser !== authUser) return;
        setOffline(snapshot.metadata.fromCache);
        if (snapshot.metadata.fromCache) return;
        setHistories(snapshot.docs.map(d => historyFromFirestore(d.data(), d.id))
          .sort((a, b) => b.assessmentDate.localeCompare(a.assessmentDate)));
      }, error => {
        if (!active || auth.currentUser !== authUser) return;
        setOffline(true);
        if (error.code === 'permission-denied') void signOut(auth);
      });
    return () => { active = false; stop(); };
  }, [scopeKey, authUser, userClinicId, userRole, linkedRecordId, retry]);

  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [profileName, setProfileName] = useState('');
  const [language, setLanguage] = useState<'en' | 'ur'>('en');
  const [deviceTimeZone] = useState<string>(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      return '';
    }
  });
  const t = (key: keyof typeof TRANSLATIONS.en) => TRANSLATIONS[language][key] || TRANSLATIONS.en[key];
  const therapistName = profileName.trim() || authUser?.displayName?.trim() || DEFAULT_THERAPIST_NAME;

  useEffect(() => {
    void AsyncStorage.getItem(SETTINGS_STORAGE_KEY)
      .then((storedSettings) => {
        if (!storedSettings) return;
        const parsed = JSON.parse(storedSettings) as { language?: string };
        if (parsed.language === 'en' || parsed.language === 'ur') setLanguage(parsed.language);
        if (parsed.language === 'English') setLanguage('en');
        if (parsed.language === 'Urdu') setLanguage('ur');
      })
      .catch(() => {
        // Settings are optional. Keep the default language if local storage is unavailable.
      });
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setPatients([]);
      setHistories([]);
      setPatient(initialPatient);
      setCurrentTask(1);
      setScores({});
      setTaskNotes({});
      setMovementAnalysis(buildMovementAnalysis(tasks[0], []));
      activeAssessmentDocIdsRef.current = {};
      setReportId('');
      setAuthUser(nextUser);
      setProfileName(nextUser?.displayName?.trim() || '');
      if (!nextUser) {
        setPatients([]);
        setHistories([]);
        setPatient(initialPatient);
        setUserRole('patient');
        setUserClinicId('');
        setLinkedRecordId('');
        setBooting(false);
        setScreen('login');
        return;
      }
      if (!nextUser.emailVerified) {
        setPatients([]);
        setHistories([]);
        setPatient(initialPatient);
        setBooting(false);
        setScreen('verify-email');
        return;
      }
      setBooting(true);
      void nextUser.getIdTokenResult(true)
        .then((tokenResult) => {
          if (auth.currentUser !== nextUser) throw new Error('Session changed.');
          const claimRole = tokenResult.claims.role;
          const resolvedRole: UserRole = claimRole === 'admin' || claimRole === 'therapist' ? claimRole : 'patient';
          const resolvedClinicId = typeof tokenResult.claims.clinicId === 'string' ? tokenResult.claims.clinicId : '';
          const resolvedPatientId = typeof tokenResult.claims.patientRecordId === 'string' ? tokenResult.claims.patientRecordId : '';
          setUserRole(resolvedRole);
          setUserClinicId(resolvedClinicId);
          setLinkedRecordId(resolvedPatientId);
          if (resolvedRole === 'patient' && !resolvedPatientId) {
            setScreen('patient-link');
            return { patients: [] as Patient[], histories: [] as AssessmentHistory[] };
          }
          setScreen('home');
          return loadCloudRecords(nextUser.uid, resolvedRole, resolvedClinicId, resolvedPatientId);
        })
        .then(({ patients: cloudPatients, histories: cloudHistories }) => {
          // Do not let a slow request from a previous session repopulate local state
          // after the therapist has signed out or switched accounts.
          if (auth.currentUser !== nextUser) return;
           setPatients(Array.from(new Map(cloudPatients.map((item) => [item.recordId ?? item.id, item] as const)).values()));
          setHistories(cloudHistories);
          const initialSelected = mostRecentPatient(cloudPatients, cloudHistories);
          setPatient(initialSelected);
          hydrateInProgressForPatient(initialSelected, cloudHistories);
        })
        .catch(() => {
          if (auth.currentUser !== nextUser) return;
           setPatients([]);
           setHistories([]);
           setPatient(initialPatient);
           setAuthError('Could not verify access. Check your connection or contact the clinic.');
           void signOut(auth);
        })
        .finally(() => { if (auth.currentUser === nextUser) setBooting(false); });
    });
    const bootTimeout = setTimeout(() => {
      if (!auth.currentUser) {
        setBooting(false);
        setScreen('login');
      }
    }, 5000);
    return () => {
      clearTimeout(bootTimeout);
      unsubscribe();
    };
  }, []);

  // A role change or suspension also blocks the currently open clinical UI.
  useEffect(() => {
    if (!authUser?.emailVerified || !userClinicId || (userRole === 'patient' && !linkedRecordId)) return;
    const session = authUser;
    return onSnapshot(doc(db, 'clinicUsers', session.uid), snapshot => {
      if (snapshot.metadata.fromCache || auth.currentUser !== session) return;
      const member = snapshot.data();
      if (!member || member.status !== 'active' || member.role !== userRole ||
          member.clinicId !== userClinicId || (userRole === 'patient' && member.patientRecordId !== linkedRecordId)) {
        void signOut(auth);
      }
    }, error => {
      if (auth.currentUser === session && error.code === 'permission-denied') void signOut(auth);
    });
  }, [authUser, userRole, userClinicId, linkedRecordId]);

  const handleLogin = async (email: string, password: string) => {
    if (!email || !password) {
      setAuthError('Enter your work email and password.');
      return;
    }
    setAuthBusy(true);
    setAuthError('');
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String((error as { code: string }).code) : '';
      if (code.includes('user-disabled')) {
        setAuthError('This account has been suspended by an administrator.');
      } else {
        setAuthError(code.includes('invalid-credential') || code.includes('wrong-password') ? 'The email or password is incorrect.' : 'We could not sign you in. Check your Firebase account and try again.');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const [resetEmailPrefill, setResetEmailPrefill] = useState('');
  const [verifyEmailError, setVerifyEmailError] = useState('');

  const handleRegister = async (name: string, email: string, password: string) => {
    if (!name || !email || password.length < 12) {
      setAuthError('Enter your name, a valid email, and a password of at least 12 characters.');
      return;
    }
    setAuthBusy(true);
    setAuthError('');
    setVerifyEmailError('');
    try {
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(credential.user, { displayName: name });
      try {
        await sendEmailVerification(credential.user);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to send verification email.';
        setVerifyEmailError(`Verification email could not be sent automatically: ${msg}`);
      }
      setProfileName(name);
      setUserRole('patient');
      setUserClinicId('');
      setLinkedRecordId('');
      setAuthUser(credential.user);
      setScreen('verify-email');
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String((error as { code: string }).code) : '';
      setAuthError(code.includes('email-already-in-use') ? 'An account already exists for this email.' : 'We could not create the account. Check the details and try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSendPasswordReset = async (email: string) => {
    await sendPasswordResetEmail(auth, email);
  };

  const reloadCurrentUser = async () => {
    const currentUser = auth.currentUser;
    if (!currentUser) return;
    try {
      await currentUser.reload();
      const tokenResult = await currentUser.getIdTokenResult(true);
      const claimRole = tokenResult.claims.role;
      const resolvedRole: UserRole = claimRole === 'admin' || claimRole === 'therapist' ? claimRole : 'patient';
      const resolvedClinicId = typeof tokenResult.claims.clinicId === 'string' ? tokenResult.claims.clinicId : '';
      const resolvedPatientId = typeof tokenResult.claims.patientRecordId === 'string' ? tokenResult.claims.patientRecordId : '';
      setUserRole(resolvedRole);
      setUserClinicId(resolvedClinicId);
      setLinkedRecordId(resolvedPatientId);
      setAuthUser(auth.currentUser);
      if (resolvedRole === 'patient' && !resolvedPatientId) {
        setScreen('patient-link');
      }
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? String((err as { code: string }).code) : '';
      if (code.includes('user-disabled')) {
        await signOut(auth);
        setAuthError('Your account has been suspended by an administrator.');
        setScreen('login');
      }
    }
  };

  const linkPatientId = async (patientId: string, code: string) => {
    const currentUser = auth.currentUser;
    if (!currentUser) throw new Error('Please sign in first.');
    await clinicalRequest('patient/link', { patientId, code });
    const { claims } = await currentUser.getIdTokenResult(true);
    if (auth.currentUser !== currentUser || typeof claims.clinicId !== 'string' || typeof claims.patientRecordId !== 'string') {
      throw new Error('Sign in again to refresh your access.');
    }
    const resolvedClinicId = claims.clinicId;
    const resolvedPatientId = claims.patientRecordId;
    const { patients: cloudPatients, histories: cloudHistories } = await loadCloudRecords(currentUser.uid, 'patient', resolvedClinicId, resolvedPatientId);
    if (auth.currentUser !== currentUser) return;
    setUserRole('patient');
    setUserClinicId(resolvedClinicId);
    setLinkedRecordId(resolvedPatientId);
    setPatients(cloudPatients);
    setHistories(cloudHistories);
    setPatient(cloudPatients[0] ?? initialPatient);
    setScreen('reports');
  };

  const checkEmailVerifiedAndEnter = async (): Promise<boolean> => {
    const currentUser = auth.currentUser;
    if (!currentUser) return false;
    await currentUser.reload();
    const refreshed = auth.currentUser;
    if (!refreshed?.emailVerified) {
      return false;
    }
    setVerifyEmailError('');
    const tokenResult = await refreshed.getIdTokenResult(true);
    if (auth.currentUser !== refreshed) return false;
    const claimRole = tokenResult.claims.role;
    const resolvedRole: UserRole = claimRole === 'admin' || claimRole === 'therapist' ? claimRole : 'patient';
    const resolvedClinicId = typeof tokenResult.claims.clinicId === 'string' ? tokenResult.claims.clinicId : '';
    const resolvedPatientId = typeof tokenResult.claims.patientRecordId === 'string' ? tokenResult.claims.patientRecordId : '';
    setUserRole(resolvedRole);
    setUserClinicId(resolvedClinicId);
    setLinkedRecordId(resolvedPatientId);
    setAuthUser(refreshed);
    if (resolvedRole === 'patient' && !resolvedPatientId) {
      setScreen('patient-link');
      return true;
    }
    setScreen('home');
    void loadCloudRecords(refreshed.uid, resolvedRole, resolvedClinicId, resolvedPatientId)
      .then(({ patients: cloudPatients, histories: cloudHistories }) => {
        if (auth.currentUser !== refreshed) return;
        setPatients(Array.from(new Map(cloudPatients.map((item) => [item.recordId ?? item.id, item] as const)).values()));
        setHistories(cloudHistories);
        const initialSelected = mostRecentPatient(cloudPatients, cloudHistories);
        setPatient(initialSelected);
        hydrateInProgressForPatient(initialSelected, cloudHistories);
      })
      .catch(() => {
        if (auth.currentUser !== refreshed) return;
        setPatients([]);
        setHistories([]);
        setPatient(initialPatient);
      });
    return true;
  };

  const resendVerificationEmail = async () => {
    const currentUser = auth.currentUser;
    if (!currentUser) throw new Error('No authenticated user');
    await sendEmailVerification(currentUser);
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } finally {
      setPatients([]);
      setHistories([]);
      setPatient(initialPatient);
      setScores({});
      setTaskNotes({});
      setCurrentTask(1);
      setAuthError('');
      setScreen('login');
    }
  };

  const saveProfile = async (name: string) => {
    const currentUser = auth.currentUser;
    if (!currentUser) throw new Error('No authenticated user');
    await updateProfile(currentUser, { displayName: name });
    setProfileName(name);
  };

  const saveLanguage = (nextLanguage: Language) => {
    setLanguage(nextLanguage);
    void AsyncStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ language: nextLanguage }));
  };

  const clearPreferences = async () => {
    savePrefs(preferences(null));
    await AsyncStorage.removeItem(SETTINGS_STORAGE_KEY);
    setLanguage('en');
    Alert.alert('Preferences cleared', 'Language, notifications and learning progress have been reset.');
  };

  const beginNewPatient = () => {
    setPatient({ ...initialPatient, id: `P-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, therapistName });
    setScreen('patient-register');
  };

  const hydrateInProgressForPatient = (targetPatient: Patient, historyList: AssessmentHistory[]) => {
    if (!targetPatient?.id) return;
    const key = patientSessionKey(targetPatient);
    const inProgress = historyList
      .filter((item) => historyBelongsToPatient(item, targetPatient) && item.status === 'in-progress')
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    if (!inProgress) {
      delete activeAssessmentDocIdsRef.current[key];
      setScores({});
      setTaskNotes({});
      setCurrentTask(1);
      return;
    }
    const hydratedScores: Record<number, number> = {};
    const hydratedNotes: Record<number, string> = {};
    Object.entries(inProgress.taskResults || {}).forEach(([numStr, res]) => {
      const num = Number(numStr);
      if (Number.isFinite(num) && res) {
        hydratedScores[num] = res.score;
        hydratedNotes[num] = res.notes || '';
      }
    });
    activeAssessmentDocIdsRef.current[key] = inProgress.id;
    setScores(hydratedScores);
    setTaskNotes(hydratedNotes);
    setCurrentTask(tasks.find((task) => hydratedScores[task.number] === undefined)?.number ?? tasks.length);
  };

  const startNewVisit = () => {
    const key = patientSessionKey(patient);
    delete activeAssessmentDocIdsRef.current[key];
    setScores({});
    setTaskNotes({});
    setCurrentTask(1);
    setScreen('overview');
  };

  const navigate = (nextScreen: Screen) => {
    setReportId('');
    if (userRole === 'patient' && (nextScreen === 'patient-register' || nextScreen === 'overview')) {
      setScreen('reports');
      return;
    }
    if (nextScreen === 'patient-register') {
      beginNewPatient();
      return;
    }
    if (nextScreen === 'overview') {
      if (!patient.id) {
        beginNewPatient();
        return;
      }
      if (Object.keys(scores).length === 0) {
        hydrateInProgressForPatient(patient, histories);
      }
    }
    setScreen(nextScreen);
  };

  const savePatient = async (nextPatient: Patient) => {
    if (userRole === 'patient') {
      Alert.alert('Read-only access', 'Patient accounts cannot create or edit clinical records.');
      return;
    }
    const currentUser = auth.currentUser;
    if (!currentUser) {
      setAuthError('Your session has expired. Sign in again before saving a patient.');
      setScreen('login');
      return;
    }
    const patientToSave = { ...nextPatient, therapistName: nextPatient.therapistName.trim() || therapistName, createdAt: nextPatient.createdAt || new Date().toISOString() };
    if (!patientToSave.id || !patientToSave.name || !patientToSave.age || !patientToSave.gender || !patientToSave.diagnosis || !patientToSave.strokeType || !patientToSave.side || !patientToSave.assistiveDevice || !patientToSave.therapistName) {
      Alert.alert('Patient details required', 'Complete every required patient field before starting the assessment.');
      return;
    }
    let savedPatientRecordId = patientToSave.recordId;
    try {
      const patientData = {
        patientId: patientToSave.id,
        name: patientToSave.name,
        age: patientToSave.age,
        gender: patientToSave.gender,
        diagnosis: patientToSave.diagnosis,
        strokeType: patientToSave.strokeType,
        affectedSide: patientToSave.side,
        assistiveDevice: patientToSave.assistiveDevice,
        therapistName: patientToSave.therapistName,
        assessmentDate: patientToSave.assessmentDate || new Date().toISOString(),
        recordId: patientToSave.recordId,
      };
      const saved = await clinicalRequest<{id:string}>('patients/save', patientData);
      if (auth.currentUser !== currentUser) return;
      savedPatientRecordId = saved.id;
    } catch (error) {
      Alert.alert('Could not save patient', error instanceof Error ? error.message : 'Check your connection.');
      return;
    }
    const patientWithRecordId = { ...patientToSave, recordId: savedPatientRecordId };
    setPatient(patientWithRecordId);
    setPatients((current) => Array.from(new Map([...current, patientWithRecordId].map((item) => [item.recordId ?? item.id, item] as const)).values()));
    if (!nextPatient.recordId) {
      setScores({});
      setTaskNotes({});
      setCurrentTask(1);
    }
    setScreen('overview');
  };
  const selectPatient = (nextPatient: Patient) => {
    setPatient(nextPatient);
    hydrateInProgressForPatient(nextPatient, histories);
  };
  const activeTask = tasks.find((task) => task.number === currentTask) ?? tasks[0];
  const beginTask = (taskNumber: number) => {
    setCurrentTask(taskNumber);
    setMovementAnalysis(buildMovementAnalysis(tasks.find((task) => task.number === taskNumber) ?? tasks[0], []));
    setScreen('instructions');
  };
  const saveScore = async (score: number, notes: string) => {
    if (userRole === 'patient') {
      Alert.alert('Read-only access', 'Patient accounts cannot save assessment scores.');
      return;
    }
    if (submittingAssessmentRef.current || !Number.isInteger(score) || score < 0 || score > 4) return;
    submittingAssessmentRef.current = true;
    setIsSubmittingAssessment(true);
    try {
      const nextScores = { ...scores, [currentTask]: score };
      const nextNotes = { ...taskNotes, [currentTask]: notes };
      if (patient.id) {
        const sessionKey = patientSessionKey(patient);
        const assessmentDate = new Date().toISOString();
        const scoredTasks = tasks.filter((task) => nextScores[task.number] !== undefined);
        const taskScores = scoredTasks.map((task) => ({
          taskNumber: task.number,
          taskTitle: task.title,
          score: nextScores[task.number] ?? 0,
          notes: nextNotes[task.number] ?? '',
          aiSuggestion: getAiSuggestion(task, nextScores[task.number] ?? 0),
        }));
        const totalScore = taskScores.reduce((sum, item) => sum + item.score, 0);
        const completedCount = taskScores.length;
        const isComplete = completedCount === tasks.length;
        const status: 'complete' | 'in-progress' = isComplete ? 'complete' : 'in-progress';
        const strengths = taskScores.filter((item) => item.score >= 3).map((item) => item.taskTitle);
        const areasOfDifficulty = taskScores.filter((item) => item.score < 3).map((item) => item.taskTitle);
        const currentUser = auth.currentUser;
        if (!currentUser) {
          setAuthError('Your session has expired. Sign in again before saving the assessment.');
          setScreen('login');
          return;
        }
        if (!patient.recordId) throw new Error('Save this patient before scoring.');
        const {id: savedAssessmentId} = await clinicalRequest<{id:string}>('assessments/save', {
          recordId: patient.recordId,
          assessmentId: activeAssessmentDocIdsRef.current[sessionKey],
          taskScores: taskScores.map(({taskNumber, score, notes}) => ({taskNumber, score, notes})),
        });
        if (auth.currentUser !== currentUser) return;
        setScores(nextScores);
        setTaskNotes(nextNotes);
        activeAssessmentDocIdsRef.current[sessionKey] = savedAssessmentId;
        const taskResults = Object.fromEntries(taskScores.map((item) => [String(item.taskNumber), {
          score: item.score,
          notes: item.notes,
          aiSuggestion: item.aiSuggestion,
        }]));
        setHistories((current) => Array.from(new Map([
          {
            id: savedAssessmentId,
            patientId: patient.id,
            patientRecordId: patient.recordId,
            patientName: patient.name,
            date: assessmentDate,
            assessmentDate,
            therapistName: patient.therapistName || therapistName,
            totalScore,
            fallRiskLevel: isComplete ? getRiskLevel(totalScore) : 'In progress',
            status,
            taskResults,
            strengths,
            areasOfDifficulty,
            completedCount,
          },
          ...current.filter(item => item.id !== savedAssessmentId),
        ].map((item) => [item.id, item] as const)).values()));
        if (isComplete) {
          delete activeAssessmentDocIdsRef.current[sessionKey];
        }
      }
      setScreen('summary');
    } catch (error) {
      Alert.alert('Assessment not saved', 'The full assessment could not be saved to Firestore. Check your connection and try again.');
    } finally {
      submittingAssessmentRef.current = false;
      setIsSubmittingAssessment(false);
    }
  };
  const latestHistory = histories.filter((item) => historyBelongsToPatient(item, patient)).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (booting) {
    return <View style={styles.splash}><LogoMark /><Text style={styles.splashTitle}>AI Balance Assist</Text><Text style={styles.splashScale}>Berg Balance Scale</Text><Text style={styles.splashSubtitle}>Smarter Assessment{'\n'}Better Rehabilitation</Text><ActivityIndicator color="#5148B9" style={{ marginTop: 36 }} /></View>;
  }
  if (screen === 'register') return <RegisterScreen onBack={() => { setAuthError(''); setScreen('login'); }} onSave={handleRegister} error={authError} busy={authBusy} />;
  if (screen === 'forgot-password') return <ForgotPasswordScreen initialEmail={resetEmailPrefill} onBack={() => { setAuthError(''); setScreen('login'); }} onSendReset={handleSendPasswordReset} />;
  if (authUser && !authUser.emailVerified) return <VerifyEmailScreen email={authUser.email ?? ''} initialError={verifyEmailError} onCheckVerified={checkEmailVerifiedAndEnter} onResend={resendVerificationEmail} onLogout={handleLogout} />;
  if (!authUser || screen === 'login') return <LoginScreen onLogin={handleLogin} onRegister={() => { setAuthError(''); setScreen('register'); }} onForgotPassword={(prefill) => { setAuthError(''); setResetEmailPrefill(prefill); setScreen('forgot-password'); }} error={authError} busy={authBusy} />;
  if (screen === 'patient-link' || (userRole === 'patient' && !linkedRecordId && screen !== 'settings' && screen !== 'profile')) return <PatientLinkScreen email={authUser?.email ?? ''} onLinkPatient={linkPatientId} onLogout={handleLogout} />;
   if (screen === 'patient-register' && userRole !== 'patient') return <PatientRegistration patient={patient} onBack={() => setScreen(patient.recordId ? 'overview' : 'home')} onStart={savePatient} />;
  if (userRole === 'patient' && ['patient-register', 'overview', 'instructions', 'recording', 'analysis', 'confirm', 'summary', 'staff'].includes(screen)) {
    return <ReportsScreen patient={patient} histories={histories} onNavigate={navigate} />;
  }
  if (screen === 'notifications' || screen === 'guide') {
    if (!ready) return <ActivityIndicator accessibilityLabel="Loading preferences" />;
    if (screen === 'guide') return <GuideScreen onNavigate={navigate} t={t} completed={prefs.completed} save={completed => savePrefs({ completed })} />;
    return <Inbox items={notices} prefs={prefs} save={savePrefs} onNavigate={navigate} t={t}
      patient={userRole === 'patient'} offline={offline} retry={() => setRetry(n => n + 1)}
      open={visit => {
        const owner = patients.find(person => historyBelongsToPatient(visit, person));
        if (!owner) return Alert.alert('Report unavailable', 'Reload your patient list by signing in again.');
        selectPatient(owner);
        setReportId(visit.id);
        setScreen('reports');
      }} />;
  }
  if (screen === 'home') return <HomeScreen unread={unread} onNavigate={navigate} onOpenRecent={() => { setScores({}); setTaskNotes({}); setScreen('summary'); }} patient={patient} latestHistory={latestHistory} therapistName={therapistName} userRole={userRole} greetingText={getTimeBasedGreeting(language, deviceTimeZone)} t={t} />;
   if (screen === 'patients') return <PatientsScreen patients={patients} userRole={userRole} onNavigate={navigate} onSelectPatient={item => {
     selectPatient(item);
     setReportId('');
     setScreen(userRole === 'patient' ? 'reports' : 'overview');
   }} />;
   if (screen === 'reports') return <ReportsScreen selected={Boolean(reportId)} patient={patient} histories={reportId ? histories.filter(h => h.id === reportId) : histories} onNavigate={navigate} />;
   if (screen === 'progress') return <ProgressScreen patient={patient} histories={histories} onNavigate={navigate} />;
   if (screen === 'settings') return <SettingsScreen onNavigate={navigate} onLogout={handleLogout} therapistName={therapistName} email={authUser?.email ?? ''} userRole={userRole} language={language} themePreference={themePreference} t={t} />;
  if (screen === 'profile') return <ProfileScreen onNavigate={navigate} therapistName={therapistName} email={authUser?.email ?? ''} emailVerified={Boolean(authUser?.emailVerified)} userRole={userRole} clinicId={userClinicId} onSave={saveProfile} onReloadUser={reloadCurrentUser} />;
  if (screen === 'staff' && userRole === 'admin') return <StaffAuditScreen onNavigate={navigate} clinicId={userClinicId} currentUid={authUser?.uid ?? ''} patientsCount={patients.length} assessmentsCount={histories.length} />;
  if (screen === 'language') return <LanguageScreen onNavigate={navigate} language={language} onSelect={saveLanguage} t={t} />;
   if (screen === 'theme') return <ThemeScreen onNavigate={navigate} preference={themePreference} onSelect={setThemePreference} t={t} />;
  if (screen === 'privacy') return <PrivacyScreen onNavigate={navigate} onClearPreferences={clearPreferences} />;
  if (screen === 'about') return <AboutScreen onNavigate={navigate} />;
  if (screen === 'support') return <SupportScreen onNavigate={navigate} />;

   if (screen === 'overview') return <AssessmentOverview patient={patient} scores={scores} hasHistory={histories.some((h) => historyBelongsToPatient(h, patient))} onBack={() => setScreen('home')} onEdit={() => setScreen('patient-register')} onStart={beginTask} onNewVisit={startNewVisit} t={t} />;
  if (screen === 'instructions') return <InstructionsScreen task={activeTask} onBack={() => setScreen('overview')} onStart={() => setScreen('recording')} onManual={() => {
    setMovementAnalysis(prev => ({ ...prev, frames: 0, suggestedScore: -1 }));
    setScreen('confirm');
  }} t={t} />;
   if (screen === 'recording') return <RecordingScreen task={activeTask} onBack={() => setScreen('instructions')} onComplete={(analysis) => { setMovementAnalysis(analysis); setScreen('analysis'); }} />;
   if (screen === 'analysis') return <AnalysisScreen task={activeTask} analysis={movementAnalysis} onBack={() => setScreen('recording')} onContinue={(adjustedScore) => { setMovementAnalysis((prev) => ({ ...prev, suggestedScore: adjustedScore })); setScreen('confirm'); }} t={t} />;
    if (screen === 'confirm') return <ConfirmScreen task={activeTask} suggestedScore={movementAnalysis.suggestedScore} onBack={() => setScreen(movementAnalysis.frames ? 'analysis' : 'instructions')} onSave={saveScore} isSubmitting={isSubmittingAssessment} t={t} />;
   return <SummaryScreen
     patient={patient}
     scores={scores}
     histories={histories}
     onNavigate={setScreen}
     onNextTask={() => { const nextTask = tasks.find((task) => scores[task.number] === undefined)?.number ?? tasks.length; beginTask(nextTask); }}
     onContinuePatient={() => {
       if (Object.keys(scores).length > 0) {
         setScreen('overview');
         return;
       }
       if (latestHistory && latestHistory.status === 'in-progress') {
         const hydratedScores: Record<number, number> = {};
         const hydratedNotes: Record<number, string> = {};
         Object.entries(latestHistory.taskResults || {}).forEach(([numStr, res]) => {
           const num = Number(numStr);
           if (Number.isFinite(num) && res) {
             hydratedScores[num] = res.score;
             hydratedNotes[num] = res.notes || '';
           }
         });
         activeAssessmentDocIdsRef.current[patientSessionKey(patient)] = latestHistory.id;
         setScores(hydratedScores);
         setTaskNotes(hydratedNotes);
         setCurrentTask(tasks.find((t) => hydratedScores[t.number] === undefined)?.number ?? tasks.length);
         setScreen('overview');
         return;
       }
       setScores({});
       setTaskNotes({});
       setCurrentTask(1);
       setScreen('overview');
     }}
      t={t}
   />;
}

 const baseStyles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F7FB' },
  scrollContent: { paddingHorizontal: 20, paddingBottom: 128, gap: 16 },
  splash: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F5F7FB' },
  splashTitle: { width: '100%', textAlign: 'center', marginTop: 16, color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 22 },
  splashScale: { width: '100%', textAlign: 'center', marginTop: 5, color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 13 },
  splashSubtitle: { width: '100%', marginTop: 27, color: '#71809A', fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 20, textAlign: 'center' },
  logoMark: { alignItems: 'center', justifyContent: 'center', width: 96, height: 96 },
  logoMarkSmall: { width: 48, height: 48 },
  logoImage: { width: '100%', height: '100%', borderRadius: 24 },
  logoImageSmall: { borderRadius: 12 },
  authScreen: { flex: 1, backgroundColor: '#F5F7FB', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28, overflow: 'hidden' },
  authGlow: { position: 'absolute', top: -220, left: -80, right: -80, height: 440, borderRadius: 220 },
  authContent: { width: '100%', alignItems: 'center', maxWidth: 430 },
  authBrand: { width: '100%', textAlign: 'center', color: '#17243D', fontSize: 24, fontFamily: 'Inter_700Bold', marginTop: 16 },
  authSubtitle: { width: '100%', textAlign: 'center', color: '#5148B9', fontSize: 13, fontFamily: 'Inter_600SemiBold', marginTop: 4 },
  authHeading: { width: '100%', alignSelf: 'flex-start', color: '#17243D', fontSize: 25, fontFamily: 'Inter_700Bold', marginTop: 40 },
  authHint: { width: '100%', alignSelf: 'flex-start', color: '#71809A', fontSize: 13, fontFamily: 'Inter_400Regular', marginTop: 7, lineHeight: 20 },
  authError: { alignSelf: 'flex-start', color: '#B7525E', fontFamily: 'Inter_600SemiBold', fontSize: 12, lineHeight: 18, marginTop: 12 },
  form: { width: '100%', gap: 12, marginTop: 26 },
  inputWrap: { height: 52, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E7F0', borderRadius: 14, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 15, gap: 11 },
  input: { flex: 1, color: '#17243D', fontFamily: 'Inter_400Regular', fontSize: 14 },
  authActions: { width: '100%', gap: 14, marginTop: 18 },
  primaryButton: { minHeight: 50, borderRadius: 14, backgroundColor: '#5148B9', alignItems: 'center', justifyContent: 'center', flexDirection: 'row', paddingHorizontal: 18, gap: 10, width: '100%' },
  primaryButtonText: { color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 14, flexShrink: 1, paddingHorizontal: 2 },
  outlineButton: { minHeight: 50, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD4E4', alignItems: 'center', justifyContent: 'center', flexDirection: 'row', paddingHorizontal: 18, gap: 9, width: '100%' },
  outlineButtonText: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 14, flexShrink: 1, paddingHorizontal: 2 },
  buttonDisabled: { opacity: 0.55 },
  forgot: { color: '#5148B9', fontFamily: 'Inter_600SemiBold', fontSize: 12, marginTop: 18, paddingHorizontal: 8, textAlign: 'center' },
  authFooter: { position: 'absolute', bottom: 28, left: 24, right: 24, textAlign: 'center', color: '#9AA5B7', fontFamily: 'Inter_400Regular', fontSize: 11 },
  homeHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 18, paddingBottom: 4 },
  greeting: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 23, marginTop: 7 },
  avatar: { width: 42, height: 42, borderRadius: 15, backgroundColor: '#E2E1FB', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 13 },
  eyebrow: { color: '#8A96AA', fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 1.1 },
  heroCard: { minHeight: 190, borderRadius: 24, padding: 21, overflow: 'hidden', position: 'relative', marginTop: 5 },
  heroOrb: { position: 'absolute', width: 220, height: 220, borderRadius: 110, borderWidth: 1, borderColor: 'rgba(255,255,255,0.13)', right: -55, top: -52 },
  heroKicker: { color: '#B9C6FF', fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 1.4 },
  heroTitle: { color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 25, lineHeight: 31, marginTop: 8 },
  heroBody: { color: '#D0D3F7', fontFamily: 'Inter_400Regular', fontSize: 12, marginTop: 8 },
  heroButton: { alignSelf: 'flex-start', marginTop: 16, backgroundColor: '#FFFFFF', borderRadius: 11, paddingHorizontal: 13, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 },
  heroButtonText: { color: '#443BA4', fontFamily: 'Inter_700Bold', fontSize: 12 },
  heroIcon: { position: 'absolute', right: 23, bottom: 25, width: 68, height: 68, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
  sectionTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 8 },
  sectionTitle: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 17, marginTop: 5 },
  actionGrid: { gap: 10 },
  actionCard: { width: '100%', minHeight: 68, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 12, borderWidth: 1, borderColor: '#E6EAF2', flexDirection: 'row', alignItems: 'center', gap: 12 },
  actionIcon: { width: 34, height: 34, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: '#EEF0FA' },
  actionCopy: { flex: 1 },
  actionLabel: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 11, lineHeight: 14 },
  actionCaption: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 9, lineHeight: 12, marginTop: 3 },
  recentCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E6EAF2', borderRadius: 16, minHeight: 74, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 11 },
  patientMiniAvatar: { width: 38, height: 38, borderRadius: 13, backgroundColor: '#E8E9FF', alignItems: 'center', justifyContent: 'center' },
  recentName: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 13 },
  recentMeta: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 4 },
  scoreBadge: { alignItems: 'flex-end' },
  scoreBadgeText: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 14 },
  scoreBadgeLabel: { color: '#B7525E', fontFamily: 'Inter_600SemiBold', fontSize: 9, marginTop: 3 },
  bottomNav: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 80, backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#E5E9F1', flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', paddingBottom: Platform.OS === 'web' ? 24 : 9 },
  navItem: { alignItems: 'center', justifyContent: 'center', gap: 5, minWidth: 54 },
  navLabel: { color: '#8793A7', fontFamily: 'Inter_500Medium', fontSize: 10 },
  screenHeader: { minHeight: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7 },
  backButton: { width: 32, height: 32, borderRadius: 10, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flexShrink: 1, color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 19, lineHeight: 24 },
  headerAction: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 12 },
  authFormIntro: { marginTop: 18, marginBottom: 8 },
  pageTitle: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 19, lineHeight: 26 },
  pageSubtitle: { color: '#71809A', fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 19, marginTop: 5 },
  fieldLabel: { color: '#52627B', fontFamily: 'Inter_700Bold', fontSize: 11, marginTop: 0, marginBottom: 6 },
  textField: { minHeight: 50, backgroundColor: '#FFFFFF', borderColor: '#E2E7F0', borderWidth: 1, borderRadius: 13, paddingHorizontal: 14, color: '#17243D', fontFamily: 'Inter_400Regular', fontSize: 14 },
  fieldColumn: { flex: 1, minWidth: 0 },
  fieldError: { borderColor: '#C94F58', borderWidth: 1.5 },
  fieldErrorText: { color: '#B7525E', fontFamily: 'Inter_600SemiBold', fontSize: 10, lineHeight: 14, marginTop: -10 },
  spacer20: { height: 20 },
  formCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: '#E6EAF2', gap: 16 },
  formSectionTitle: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 15, marginBottom: 1 },
  twoCol: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  segmentRow: { flexDirection: 'row', gap: 6, minHeight: 50 },
  segment: { flex: 1, minHeight: 50, borderRadius: 12, backgroundColor: '#F5F7FB', borderWidth: 1, borderColor: '#E2E7F0', alignItems: 'center', justifyContent: 'center' },
  segmentActive: { backgroundColor: '#EEF0FA', borderColor: '#5148B9' },
  segmentText: { color: '#71809A', fontFamily: 'Inter_600SemiBold', fontSize: 12 },
  segmentTextActive: { color: '#5148B9' },
  selectField: { minHeight: 50, backgroundColor: '#FFFFFF', borderColor: '#E2E7F0', borderWidth: 1, borderRadius: 13, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  selectText: { color: '#17243D', fontFamily: 'Inter_400Regular', fontSize: 14 },
  dateModalBackdrop: { flex: 1, backgroundColor: 'rgba(10,25,36,0.48)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  dateModalCard: { width: '100%', maxWidth: 420, backgroundColor: '#FFFFFF', borderRadius: 18, padding: 18, gap: 12 },
  dateModalTitle: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 17 },
  dateModalHint: { color: '#71809A', fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 18 },
  optionList: { backgroundColor: '#FFFFFF', borderRadius: 13, borderWidth: 1, borderColor: '#E2E7F0', overflow: 'hidden', marginTop: -8 },
  optionRow: { minHeight: 44, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: '#EEF1F6' },
  optionText: { color: '#52627B', fontFamily: 'Inter_500Medium', fontSize: 12, flex: 1 },
  optionTextActive: { color: '#5148B9', fontFamily: 'Inter_700Bold' },
  assessmentBanner: { borderRadius: 18, padding: 16, flexDirection: 'row', gap: 12, alignItems: 'center', borderWidth: 1, borderColor: '#E0E4FF' },
  bannerName: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 14 },
  bannerMeta: { color: '#71809A', fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 3 },
  editPill: { width: 30, height: 30, borderRadius: 10, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  taskList: { backgroundColor: '#FFFFFF', borderRadius: 18, borderWidth: 1, borderColor: '#E6EAF2', paddingHorizontal: 14 },
  taskRow: { flexDirection: 'row', alignItems: 'center', minHeight: 68, gap: 11, borderBottomWidth: 1, borderBottomColor: '#EEF1F6' },
  taskIcon: { width: 28, height: 28, borderRadius: 9, backgroundColor: '#EEF0FA', alignItems: 'center', justifyContent: 'center' },
  taskNumber: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 12 },
  taskTitle: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 12 },
  taskCue: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 3 },
  taskScore: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 12 },
  infoCallout: { backgroundColor: '#EEF0FA', borderRadius: 14, padding: 13, flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  infoText: { color: '#53627B', fontFamily: 'Inter_500Medium', fontSize: 11, lineHeight: 17, flex: 1 },
  instructionTabs: { backgroundColor: '#E9ECF5', borderRadius: 12, padding: 4, flexDirection: 'row', gap: 4 },
  instructionTab: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 9, borderRadius: 9 },
  instructionTabActive: { backgroundColor: '#FFFFFF' },
  instructionTabText: { color: '#7D8AA0', fontFamily: 'Inter_600SemiBold', fontSize: 11 },
  instructionTabTextActive: { color: '#5148B9', fontFamily: 'Inter_700Bold' },
  tabPanel: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, borderWidth: 1, borderColor: '#E6EAF2' },
  tabPanelTitle: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 16, marginBottom: 14 },
  instructionHero: { height: 180, borderRadius: 20, backgroundColor: '#E9ECFB', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  personIllustration: { height: 115, width: 160, alignItems: 'center', justifyContent: 'center', backgroundColor: '#D7DBF7', borderRadius: 20, position: 'relative' },
  chairLine: { position: 'absolute', height: 38, width: 65, borderWidth: 3, borderColor: '#5148B9', bottom: 15, right: 20, borderTopWidth: 0 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginBottom: 9 },
  checkCircle: { width: 19, height: 19, borderRadius: 9.5, backgroundColor: '#DDF4EF', alignItems: 'center', justifyContent: 'center' },
  checkText: { color: '#52627B', fontFamily: 'Inter_500Medium', fontSize: 12, flex: 1 },
  checklist: { marginTop: 2 },
  safetyCard: { backgroundColor: '#FBEFD8', borderRadius: 14, padding: 13, flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  safetyTitle: { color: '#9A6B24', fontFamily: 'Inter_700Bold', fontSize: 12 },
  safetyText: { color: '#8C754D', fontFamily: 'Inter_400Regular', fontSize: 11, marginTop: 4 },
  recordingPage: { flex: 1, paddingHorizontal: 20, backgroundColor: '#F5F7FB' },
  recordingBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FBE6E7', paddingVertical: 6, paddingHorizontal: 9, borderRadius: 8 },
  redDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#C94F58' },
  recordingBadgeText: { color: '#B7525E', fontFamily: 'Inter_700Bold', fontSize: 9 },
  cameraFrame: { height: 400, flexShrink: 1, borderRadius: 22, overflow: 'hidden', position: 'relative' },
  cameraGrid: { ...StyleSheet.absoluteFill, margin: 18, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)' },
  cameraCorner: { position: 'absolute', width: 22, height: 22, borderTopWidth: 3, borderLeftWidth: 3, borderColor: '#FFFFFF', top: -1, left: -1 },
  cameraCornerRight: { position: 'absolute', width: 22, height: 22, borderTopWidth: 3, borderRightWidth: 3, borderColor: '#FFFFFF', top: -1, right: -1 },
  cameraCornerBottom: { position: 'absolute', width: 22, height: 22, borderBottomWidth: 3, borderRightWidth: 3, borderColor: '#FFFFFF', bottom: -1, right: -1 },
  cameraOverlayTop: { position: 'absolute', top: 30, left: 28, right: 28, flexDirection: 'row', justifyContent: 'space-between' },
  cameraTask: { color: '#FFFFFF', fontFamily: 'Inter_600SemiBold', fontSize: 11 },
  timerText: { color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 12 },
  cameraOverlayBottom: { position: 'absolute', bottom: 30, left: 28, right: 28, alignItems: 'center' },
  cameraHint: { color: 'rgba(255,255,255,0.76)', fontFamily: 'Inter_400Regular', fontSize: 10, textAlign: 'center', marginBottom: 6 },
  cameraStatusHint: { color: '#FFFFFF', backgroundColor: 'rgba(10,25,36,0.62)', borderRadius: 8, paddingHorizontal: 9, paddingVertical: 5, fontFamily: 'Inter_600SemiBold', fontSize: 10, textAlign: 'center' },
  cameraProcessingHint: { marginBottom: 0 },
  processingFrameImage: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  processingFrameScrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(10,25,36,0.48)' },
  processingFrameContent: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  processingFrameTitle: { color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 14, textAlign: 'center', marginTop: 10 },
  processingFrameSubtitle: { color: 'rgba(255,255,255,0.82)', fontFamily: 'Inter_400Regular', fontSize: 10, textAlign: 'center', marginTop: 6 },
  poseStatus: { position: 'absolute', top: 58, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(10,25,36,0.62)', borderRadius: 10, paddingHorizontal: 9, paddingVertical: 6 },
  poseStatusDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#75E6C8' },
  poseStatusDotSearching: { backgroundColor: '#F2C46D' },
  poseStatusText: { color: '#DDFBF4', fontFamily: 'Inter_600SemiBold', fontSize: 9 },
  cameraSubject: { position: 'absolute', alignSelf: 'center', top: 112, width: 108, height: 220, alignItems: 'center' },
  subjectHead: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#D0E3DF' },
  subjectBody: { width: 68, height: 95, borderRadius: 28, backgroundColor: '#5B6CA9', marginTop: 8 },
  subjectLeg: { height: 74, width: 48, borderLeftWidth: 8, borderRightWidth: 8, borderColor: '#D0E3DF', marginTop: -2 },
  recordingCopy: { alignItems: 'center', paddingVertical: 20 },
  recordControls: { alignItems: 'center', gap: 10, paddingBottom: 18 },
  recordButton: { width: 70, height: 70, borderRadius: 35, borderWidth: 4, borderColor: '#E1A0A4', alignItems: 'center', justifyContent: 'center' },
  recordButtonActive: { borderColor: '#B7525E' },
  recordButtonInner: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#C94F58' },
  recordButtonInnerActive: { width: 28, height: 28, borderRadius: 6 },
  recordLabel: { color: '#52627B', fontFamily: 'Inter_600SemiBold', fontSize: 11 },
  recordHint: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 1 },
  analysisPreview: { height: 320, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', position: 'relative', backgroundColor: '#101827' },
  analysisScrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(10,25,36,0.12)' },
  analysisFramePill: { position: 'absolute', top: 12, right: 12, backgroundColor: 'rgba(15,23,42,0.78)', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' },
  analysisFramePillText: { color: '#FFFFFF', fontFamily: 'Inter_600SemiBold', fontSize: 11 },
  analysisZoomButton: { position: 'absolute', bottom: 16, right: 12, backgroundColor: 'rgba(15,23,42,0.82)', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  analysisZoomButtonText: { color: '#FFFFFF', fontFamily: 'Inter_600SemiBold', fontSize: 11 },
  zoomModalBackdrop: { flex: 1, backgroundColor: 'rgba(7,12,24,0.96)', alignItems: 'center', justifyContent: 'center', padding: 12, gap: 12 },
  zoomModalHeader: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  zoomModalTitle: { color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 15 },
  zoomLevelChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.12)' },
  zoomLevelChipActive: { backgroundColor: '#5148B9' },
  zoomLevelText: { color: '#CBD5E1', fontFamily: 'Inter_600SemiBold', fontSize: 12 },
  zoomLevelTextActive: { color: '#FFFFFF' },
  zoomCloseBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
  zoomModalFooter: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  zoomNavBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(255,255,255,0.14)', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  zoomNavText: { color: '#FFFFFF', fontFamily: 'Inter_600SemiBold', fontSize: 12 },
  zoomHintText: { color: '#94A3B8', fontFamily: 'Inter_500Medium', fontSize: 11 },
  analysisNoFrame: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 9 },
  analysisNoFrameText: { color: '#DAF5EF', fontFamily: 'Inter_600SemiBold', fontSize: 11 },
  analysisCompleteBadge: { position: 'absolute', bottom: 16, left: 12, backgroundColor: '#DDF4EF', borderRadius: 10, paddingHorizontal: 11, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 6 },
  analysisCompleteBadgeText: { color: '#2E8E82', fontFamily: 'Inter_700Bold', fontSize: 10 },
  observedList: { backgroundColor: '#FFFFFF', borderRadius: 15, padding: 14, borderWidth: 1, borderColor: '#E6EAF2' },
  lowConfidenceBanner: { backgroundColor: '#FFF4D8', borderRadius: 13, borderWidth: 1, borderColor: '#F0D18A', padding: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  lowConfidenceBannerText: { flex: 1, color: '#76521B', fontFamily: 'Inter_600SemiBold', fontSize: 11, lineHeight: 16 },
  metricGrid: { flexDirection: 'row', gap: 8 },
  metricCard: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 13, borderWidth: 1, borderColor: '#E6EAF2', padding: 11 },
  metricValue: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 16 },
  metricLabel: { color: '#8793A7', fontFamily: 'Inter_500Medium', fontSize: 9, lineHeight: 13, marginTop: 4 },
  aiScoreCard: { backgroundColor: '#E8E9FF', borderRadius: 16, padding: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  aiScore: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 28, marginTop: 4 },
  aiScoreOutOf: { fontSize: 15, color: '#8A91C8' },
  aiSpark: { width: 44, height: 44, borderRadius: 15, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  twoButtons: { flexDirection: 'row', gap: 10 },
  confirmAI: { backgroundColor: '#E8E9FF', borderRadius: 16, padding: 18, alignItems: 'center', marginTop: 3 },
  confirmScore: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 32, marginTop: 7 },
  scorePicker: { flexDirection: 'row', gap: 8 },
  scoreOption: { flex: 1, height: 46, borderRadius: 12, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E7F0', alignItems: 'center', justifyContent: 'center' },
  scoreOptionActive: { backgroundColor: '#5148B9', borderColor: '#5148B9' },
  scoreOptionText: { color: '#71809A', fontFamily: 'Inter_700Bold', fontSize: 16 },
  scoreOptionTextActive: { color: '#FFFFFF' },
  notesField: { minHeight: 110, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E7F0', borderRadius: 14, padding: 14, fontFamily: 'Inter_400Regular', fontSize: 13 },
  reportHeader: { flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 13, borderWidth: 1, borderColor: '#E6EAF2' },
  donePill: { backgroundColor: '#DDF4EF', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, flexDirection: 'row', gap: 4, alignItems: 'center' },
  donePillText: { color: '#2E8E82', fontFamily: 'Inter_700Bold', fontSize: 10 },
  totalScoreCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 18, borderWidth: 1, borderColor: '#E6EAF2' },
  totalScoreRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 7 },
  totalScore: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 39 },
  totalOut: { color: '#9AA5B7', fontSize: 18 },
  riskBadge: { backgroundColor: '#FBE6E7', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9 },
  riskText: { color: '#B7525E', fontFamily: 'Inter_700Bold', fontSize: 10 },
  scoreProgress: { height: 8, borderRadius: 4, backgroundColor: '#EEF1F6', marginTop: 12, overflow: 'hidden' },
  scoreProgressFill: { height: 8, borderRadius: 4, backgroundColor: '#5148B9' },
  scoreProgressMeta: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 7 },
  performanceGrid: { flexDirection: 'row', gap: 10 },
  performanceCard: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 15, borderWidth: 1, borderColor: '#E6EAF2', padding: 14 },
  performanceValue: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 21 },
  performanceLabel: { color: '#71809A', fontFamily: 'Inter_500Medium', fontSize: 10, marginTop: 5 },
  performanceGood: { color: '#2E8E82', fontFamily: 'Inter_700Bold', fontSize: 10, marginTop: 9 },
  performanceNeutral: { color: '#9A6B24', fontFamily: 'Inter_700Bold', fontSize: 10, marginTop: 9 },
  summaryList: { backgroundColor: '#FFFFFF', borderRadius: 15, padding: 14, borderWidth: 1, borderColor: '#E6EAF2' },
  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 9 },
  summaryText: { color: '#53627B', fontFamily: 'Inter_500Medium', fontSize: 11 },
  searchField: { backgroundColor: '#FFFFFF', borderRadius: 13, minHeight: 48, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: '#E2E7F0' },
  searchInput: { flex: 1, color: '#17243D', fontFamily: 'Inter_400Regular', fontSize: 13 },
  patientRow: { backgroundColor: '#FFFFFF', borderRadius: 16, minHeight: 72, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 11, borderWidth: 1, borderColor: '#E6EAF2' },
  patientListAvatar: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  patientListInitial: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 12 },
  patientListName: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 13 },
  patientListMeta: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 4 },
  emptyNote: { backgroundColor: '#EEF0FA', borderRadius: 14, padding: 13, flexDirection: 'row', gap: 9, alignItems: 'center' },
  emptyNoteText: { color: '#53627B', fontFamily: 'Inter_500Medium', fontSize: 10, flex: 1, lineHeight: 15 },
  reportHero: { backgroundColor: '#5148B9', borderRadius: 20, padding: 18, position: 'relative', overflow: 'hidden' },
  reportHeroTitle: { color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 21, marginTop: 8 },
  reportHeroMeta: { color: '#D1D2F5', fontFamily: 'Inter_400Regular', fontSize: 11, marginTop: 5 },
  reportHeroScore: { position: 'absolute', right: 18, bottom: 18, alignItems: 'flex-end' },
  reportHeroScoreText: { color: '#FFFFFF', fontFamily: 'Inter_700Bold', fontSize: 21 },
  reportHeroRisk: { color: '#F2B5B9', fontFamily: 'Inter_600SemiBold', fontSize: 9, marginTop: 4 },
  reportBullet: { color: '#53627B', fontFamily: 'Inter_400Regular', fontSize: 10, lineHeight: 16, marginTop: 7 },
  detailList: { backgroundColor: '#FFFFFF', borderRadius: 16, paddingHorizontal: 15, borderWidth: 1, borderColor: '#E6EAF2' },
  detailRow: { minHeight: 49, borderBottomWidth: 1, borderBottomColor: '#EEF1F6', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  detailLabel: { color: '#8793A7', fontFamily: 'Inter_500Medium', fontSize: 11 },
  detailValue: { flex: 1, marginLeft: 12, textAlign: 'right', color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 11 },
  progressPatient: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 13, flexDirection: 'row', gap: 10, alignItems: 'center', borderWidth: 1, borderColor: '#E6EAF2' },
  chartCard: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, borderWidth: 1, borderColor: '#E6EAF2' },
  chartHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  chartTitle: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 14, marginTop: 5 },
  chartDelta: { color: '#2E8E82', fontFamily: 'Inter_700Bold', fontSize: 11 },
  chart: { flexDirection: 'row', height: 166, marginTop: 15 },
  chartAxis: { justifyContent: 'space-between', paddingBottom: 9, width: 24 },
  chartScroll: { flex: 1, marginLeft: 7 },
  chartArea: { height: 145, position: 'relative' },
  chartLines: { ...StyleSheet.absoluteFill, justifyContent: 'space-between', paddingBottom: 9 },
  gridLine: { height: 1, backgroundColor: '#EEF1F6' },
  plotLine: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  plotSegment: { position: 'absolute', height: 3, backgroundColor: '#5148B9', borderRadius: 2, transformOrigin: 'left center' },
  plotPoint: { position: 'absolute', width: 10, height: 10, borderRadius: 5, backgroundColor: '#FFFFFF', borderWidth: 3, borderColor: '#5148B9', alignItems: 'center' },
  plotLabel: { position: 'absolute', top: -22, color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 10 },
  chartLabels: { flexDirection: 'row', justifyContent: 'space-around', marginTop: 8 },
  chartLabel: { color: '#71809A', fontFamily: 'Inter_500Medium', fontSize: 9, minWidth: 40, textAlign: 'center' },
  historyRow: { backgroundColor: '#FFFFFF', borderRadius: 13, minHeight: 48, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#E6EAF2' },
  historyDate: { flex: 1, color: '#71809A', fontFamily: 'Inter_500Medium', fontSize: 11 },
  historyScore: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 12, width: 55 },
  historyDelta: { color: '#2E8E82', fontFamily: 'Inter_700Bold', fontSize: 10, width: 42, textAlign: 'right' },
  guideHero: { backgroundColor: '#E8E9FF', borderRadius: 18, padding: 16, flexDirection: 'row', gap: 12, alignItems: 'center' },
  guideIcon: { width: 44, height: 44, borderRadius: 14, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  guideTitle: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 14 },
  guideBody: { color: '#66769A', fontFamily: 'Inter_400Regular', fontSize: 10, lineHeight: 15, marginTop: 4 },
  guideRow: { minHeight: 58, backgroundColor: '#FFFFFF', borderRadius: 15, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 11, borderWidth: 1, borderColor: '#E6EAF2' },
  guideNumber: { width: 28, height: 28, borderRadius: 9, backgroundColor: '#EEF0FA', alignItems: 'center', justifyContent: 'center' },
  guideRowTitle: { flex: 1, color: '#253451', fontFamily: 'Inter_600SemiBold', fontSize: 12 },
  guideNote: { backgroundColor: '#DDF4EF', borderRadius: 14, padding: 13, flexDirection: 'row', gap: 9, alignItems: 'center' },
  settingsProfile: { backgroundColor: '#FFFFFF', borderRadius: 18, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: '#E6EAF2' },
  avatarLarge: { width: 52, height: 52, borderRadius: 18, backgroundColor: '#E2E1FB', alignItems: 'center', justifyContent: 'center' },
  avatarLargeText: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 16 },
  profileName: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 14 },
  profileRole: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 4 },
  settingsList: { backgroundColor: '#FFFFFF', borderRadius: 17, paddingHorizontal: 13, borderWidth: 1, borderColor: '#E6EAF2' },
  settingsRow: { minHeight: 56, borderBottomWidth: 1, borderBottomColor: '#EEF1F6', flexDirection: 'row', alignItems: 'center', gap: 10 },
  settingsIcon: { width: 29, height: 29, borderRadius: 9, backgroundColor: '#EEF0FA', alignItems: 'center', justifyContent: 'center' },
  settingsLabel: { color: '#52627B', fontFamily: 'Inter_600SemiBold', fontSize: 12, flex: 1 },
  settingsValue: { maxWidth: 110, color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, textAlign: 'right' },
   detailHero: { backgroundColor: '#EEF0FA', borderRadius: 18, padding: 17, gap: 9, alignItems: 'center' },
  detailIcon: { width: 44, height: 44, borderRadius: 14, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
   detailHeroTitle: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 16, lineHeight: 21, textAlign: 'center' },
   detailHeroBody: { color: '#66769A', fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 17, textAlign: 'center' },
  settingsForm: { backgroundColor: '#FFFFFF', borderRadius: 17, padding: 15, gap: 9, borderWidth: 1, borderColor: '#E6EAF2' },
  formLabel: { color: '#52627B', fontFamily: 'Inter_700Bold', fontSize: 11, marginTop: 3 },
  readOnlyInput: { backgroundColor: '#F7F8FB' },
  settingsOptionList: { gap: 10 },
  settingsOptionRow: { minHeight: 76, backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: '#E6EAF2', padding: 13, flexDirection: 'row', alignItems: 'center', gap: 12 },
   themeOptionIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: '#EEF0FA', alignItems: 'center', justifyContent: 'center' },
   themeOptionIconSelected: { backgroundColor: '#E8E9FF' },
  optionRowSelected: { borderColor: '#9A94DF', backgroundColor: '#F5F4FF' },
  optionIndicator: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: '#B9C2D2', alignItems: 'center', justifyContent: 'center' },
  optionIndicatorSelected: { borderColor: '#5148B9' },
  optionDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#5148B9' },
  optionTitle: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 12 },
  optionBody: { color: '#71809A', fontFamily: 'Inter_400Regular', fontSize: 10, lineHeight: 15, marginTop: 3 },
  privacyList: { backgroundColor: '#FFFFFF', borderRadius: 17, paddingHorizontal: 13, borderWidth: 1, borderColor: '#E6EAF2' },
  privacyRow: { paddingVertical: 13, flexDirection: 'row', alignItems: 'flex-start', gap: 11, borderBottomWidth: 1, borderBottomColor: '#EEF1F6' },
  privacyIcon: { width: 30, height: 30, borderRadius: 10, backgroundColor: '#EEF0FA', alignItems: 'center', justifyContent: 'center' },
  disclaimerText: { color: '#8793A7', fontFamily: 'Inter_400Regular', fontSize: 10, lineHeight: 15, textAlign: 'center', paddingHorizontal: 8 },
  aboutHero: { alignItems: 'center', backgroundColor: '#FFFFFF', borderRadius: 18, padding: 20, borderWidth: 1, borderColor: '#E6EAF2' },
  aboutTitle: { color: '#17243D', fontFamily: 'Inter_700Bold', fontSize: 21, marginTop: 10 },
  aboutSubtitle: { color: '#5148B9', fontFamily: 'Inter_700Bold', fontSize: 12, marginTop: 4 },
  aboutVersion: { color: '#8793A7', fontFamily: 'Inter_500Medium', fontSize: 10, marginTop: 11 },
  infoCard: { backgroundColor: '#FFFFFF', borderRadius: 17, padding: 15, borderWidth: 1, borderColor: '#E6EAF2', gap: 6 },
  cardTitle: { color: '#253451', fontFamily: 'Inter_700Bold', fontSize: 13 },
  cardBody: { color: '#66769A', fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 17 },
  supportList: { backgroundColor: '#FFFFFF', borderRadius: 17, paddingHorizontal: 13, borderWidth: 1, borderColor: '#E6EAF2' },
  supportRow: { minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 11, borderBottomWidth: 1, borderBottomColor: '#EEF1F6' },
  supportIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: '#EEF0FA', alignItems: 'center', justifyContent: 'center' },
  logoutButton: { minHeight: 49, borderRadius: 14, backgroundColor: '#FBE6E7', flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
   logoutText: { color: '#B7525E', fontFamily: 'Inter_700Bold', fontSize: 12 },
 });

const styles = new Proxy(baseStyles, {
  get(target, property: string | symbol) {
    if (typeof property !== 'string') return target[property as unknown as keyof typeof baseStyles];
    const baseStyle = target[property as keyof typeof baseStyles];
    const override = getThemeStyleOverride(property);
    return override ? [baseStyle, override] : baseStyle;
  },
}) as typeof baseStyles;
