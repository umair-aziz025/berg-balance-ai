import { Platform } from 'react-native';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

export type PoseKeypoint = {
  name?: string;
  x: number;
  y: number;
  score?: number;
};

export type PoseFrame = {
  keypoints: PoseKeypoint[];
  confidence: number;
  capturedAt: number;
  source: 'movenet' | 'fallback';
  imageWidth: number;
  imageHeight: number;
};

export const LOW_CONFIDENCE_THRESHOLD = 0.4;

export function selectHighestConfidenceFrameIndex(frames: PoseFrame[]): number {
  if (!frames.length) return -1;
  return frames.reduce(
    (bestIndex, frame, index) => frame.confidence > frames[bestIndex].confidence ? index : bestIndex,
    0,
  );
}

type PoseDetector = {
  estimatePoses: (
    image: unknown,
    estimationConfig?: { maxPoses?: number },
  ) => Promise<Array<{
    keypoints?: Array<{
      name?: string;
      x?: number;
      y?: number;
      score?: number;
    } | null>;
    box?: {
      xMin?: number;
      yMin?: number;
      xMax?: number;
      yMax?: number;
      width?: number;
      height?: number;
    } | null;
  }>>;
  dispose?: () => void;
  reset?: () => void;
};

type BoundingBox = {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  width: number;
  height: number;
};

type DetectorBoundingBox = {
  xMin?: number;
  yMin?: number;
  xMax?: number;
  yMax?: number;
  width?: number;
  height?: number;
};

type DetectorKeypoint = {
  name?: string;
  x?: number;
  y?: number;
  score?: number;
};

const POSE_LANDMARK_NAMES = [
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

const MOVENET_SINGLEPOSE_LIGHTNING_URL =
  'https://tfhub.dev/google/tfjs-model/movenet/singlepose/lightning/4';
const MOVENET_ASYNC_STORAGE_KEY = 'movenet_singlepose_lightning_v4';
const MOVENET_PERSISTENT_PREFIX = 'movenet_singlepose_lightning_v4_persistent';
const WEIGHT_CHUNK_BYTES = 512 * 1024; // 512 KB binary (~683 KB base64) per SQLite row

let detectorPromise: Promise<PoseDetector | null> | null = null;
let detectorReady = false;
let inferenceQueue: Promise<void> = Promise.resolve();
let lastInferenceAt = 0;

function bytesToBase64(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    output +=
      chars[(triple >> 18) & 63]
      + chars[(triple >> 12) & 63]
      + (has1 ? chars[(triple >> 6) & 63] : '=')
      + (has2 ? chars[triple & 63] : '=');
  }
  return output;
}

type StoredModelArtifacts = {
  modelTopology?: unknown;
  format?: string;
  generatedBy?: string;
  convertedBy?: string;
  signature?: unknown;
  weightSpecs?: unknown;
  weightData?: ArrayBuffer;
};

async function savePersistentMoveNet(artifacts: StoredModelArtifacts): Promise<void> {
  if (!artifacts.weightData) return;
  try {
    const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default;
    const bytes = new Uint8Array(artifacts.weightData);
    const chunkCount = Math.ceil(bytes.byteLength / WEIGHT_CHUNK_BYTES);
    for (let index = 0; index < chunkCount; index += 1) {
      const slice = bytes.subarray(index * WEIGHT_CHUNK_BYTES, (index + 1) * WEIGHT_CHUNK_BYTES);
      await AsyncStorage.setItem(`${MOVENET_PERSISTENT_PREFIX}/chunk_${index}`, bytesToBase64(slice));
      await yieldToEventLoop(0);
    }
    const { weightData: _ignored, ...artifactsWithoutWeights } = artifacts;
    await AsyncStorage.setItem(
      `${MOVENET_PERSISTENT_PREFIX}/meta`,
      JSON.stringify({ chunkCount, totalBytes: bytes.byteLength, artifacts: artifactsWithoutWeights }),
    );
  } catch {
    // Persistence is best-effort; in-memory & bundled weights remain active.
  }
}

async function loadPersistentMoveNet(): Promise<StoredModelArtifacts | null> {
  try {
    const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default;
    const rawMeta = await AsyncStorage.getItem(`${MOVENET_PERSISTENT_PREFIX}/meta`);
    if (!rawMeta) return null;
    const meta = JSON.parse(rawMeta) as {
      chunkCount?: number;
      totalBytes?: number;
      artifacts?: StoredModelArtifacts;
    };
    if (!meta?.chunkCount || !meta?.totalBytes || !meta?.artifacts) return null;
    const combined = new Uint8Array(meta.totalBytes);
    let offset = 0;
    for (let index = 0; index < meta.chunkCount; index += 1) {
      const chunkB64 = await AsyncStorage.getItem(`${MOVENET_PERSISTENT_PREFIX}/chunk_${index}`);
      if (!chunkB64) return null;
      const chunkBytes = base64ToBytes(chunkB64);
      combined.set(chunkBytes, offset);
      offset += chunkBytes.byteLength;
    }
    if (offset !== meta.totalBytes) return null;
    return {
      ...meta.artifacts,
      weightData: combined.buffer,
    };
  } catch {
    return null;
  }
}

function enqueuePoseInference<T>(task: () => Promise<T>): Promise<T> {
  const run = inferenceQueue.then(task, task);
  inferenceQueue = run.then(() => undefined, () => undefined);
  return run;
}

function yieldToEventLoop(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isPoseDetectorReady(): boolean {
  return detectorReady;
}

let activeBackendName = '';
let disableGpuOnNative = false;

export function getPoseBackendName(): string {
  return activeBackendName;
}

async function getDetector(): Promise<PoseDetector | null> {
  if (!detectorPromise) {
    detectorReady = false;
    detectorPromise = (async () => {
      try {
        const tf = await import('@tensorflow/tfjs');
        if (Platform.OS === 'web') {
          await import('@tensorflow/tfjs-backend-webgl');
          await tf.ready();
          if (!tf.getBackend()) {
            await tf.setBackend('cpu');
            await tf.ready();
          }
        } else {
          await import('@tensorflow/tfjs-react-native/dist/platform_react_native');
          let gpuActive = false;
          if (!disableGpuOnNative) {
            try {
              // Avoid packed OpenGL ES shader / Mali narrow-texture precision loss
              // in expo-gl before initializing the rn-webgl backend.
              tf.env().set('WEBGL_PACK', false);
              tf.env().set('WEBGL_CONV_IM2COL', false);
              tf.env().set('WEBGL_LAZILY_UNPACK', false);
              tf.env().set('WEBGL_AUTO_SQUARIFY_NARROW_TEXTURE_SHAPE', true);
              const gpuSet = await Promise.race([
                tf.setBackend('rn-webgl'),
                new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
              ]);
              if (gpuSet) {
                await tf.ready();
                gpuActive = tf.getBackend() === 'rn-webgl';
              }
            } catch {
              gpuActive = false;
            }
          }
          if (!gpuActive) {
            disableGpuOnNative = true;
            await tf.setBackend('cpu');
            await tf.ready();
          }
        }
        const poseDetection = await import('@tensorflow-models/pose-detection');
        const backend = tf.getBackend();
        if (!backend) {
          throw new Error('TensorFlow initialized without an active backend');
        }
        activeBackendName = backend;
        if (Platform.OS !== 'web') {
          const float32 = backend === 'rn-webgl' ? tf.env().getBool('WEBGL_RENDER_FLOAT32_ENABLED') : false;
          const pack = backend === 'rn-webgl' ? tf.env().getBool('WEBGL_PACK') : false;
          console.log(`[AI Balance Assist] Pose backend: ${backend} (float32=${float32}, pack=${pack})`);
        }
        const modelType = poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING;
        // Disable 30fps temporal smoothing so slow/discrete mobile snapshots
        // immediately reflect sit-to-stand posture changes without lagging.
        const baseConfig = { modelType, enableSmoothing: false };

        if (Platform.OS !== 'web') {
          // 1. Load from persistent AsyncStorage (survives Android Clear Cache;
          // only removed on Clear Data or app uninstall).
          try {
            const persistentArtifacts = await loadPersistentMoveNet();
            if (persistentArtifacts) {
              const detector = (await poseDetection.createDetector(
                poseDetection.SupportedModels.MoveNet,
                {
                  ...baseConfig,
                  modelUrl: { load: async () => persistentArtifacts } as never,
                },
              )) as unknown as PoseDetector;
              detectorReady = true;
              return detector;
            }
          } catch {
            // Fall through to bundled weights
          }

          // 2. Load bundled local model assets and persist into AsyncStorage
          try {
            const { bundleResourceIO } = await import('@tensorflow/tfjs-react-native/dist/bundle_resource_io');
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const modelJson = require('../assets/models/movenet/model.json');
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const shard1 = require('../assets/models/movenet/group1-shard1of2.bin');
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const shard2 = require('../assets/models/movenet/group1-shard2of2.bin');
            const bundledHandler = bundleResourceIO(modelJson, [shard1, shard2]);
            const bundledLoad = bundledHandler.load?.bind(bundledHandler);
            if (!bundledLoad) {
              throw new Error('Bundled MoveNet loader is unavailable');
            }
            const persistingHandler = {
              load: async () => {
                const loaded = await bundledLoad();
                void savePersistentMoveNet(loaded as StoredModelArtifacts);
                return loaded;
              },
            };
            const detector = (await poseDetection.createDetector(
              poseDetection.SupportedModels.MoveNet,
              {
                ...baseConfig,
                modelUrl: persistingHandler as never,
              },
            )) as unknown as PoseDetector;
            detectorReady = true;
            return detector;
          } catch {
            // Expo Go may not support bundleResourceIO on all devices; fall through
          }

          // 3. Fallback to legacy single-key AsyncStorage model if present
          try {
            const { asyncStorageIO } = await import('@tensorflow/tfjs-react-native/dist/async_storage_io');
            const detector = (await poseDetection.createDetector(
              poseDetection.SupportedModels.MoveNet,
              {
                ...baseConfig,
                modelUrl: asyncStorageIO(MOVENET_ASYNC_STORAGE_KEY),
              },
            )) as unknown as PoseDetector;
            detectorReady = true;
            return detector;
          } catch {
            // Not cached yet; fall through to network download
          }
        }

        try {
          const detector = (await poseDetection.createDetector(
            poseDetection.SupportedModels.MoveNet,
            {
              ...baseConfig,
              modelUrl: MOVENET_SINGLEPOSE_LIGHTNING_URL,
            },
          )) as unknown as PoseDetector;
          detectorReady = true;
          return detector;
        } catch {
          const detector = (await poseDetection.createDetector(
            poseDetection.SupportedModels.MoveNet,
            baseConfig,
          )) as unknown as PoseDetector;
          detectorReady = true;
          return detector;
        }
      } catch (error) {
        detectorPromise = null;
        detectorReady = false;
        console.warn('[AI Balance Assist] Pose model unavailable; no pose available', error);
        return null;
      }
    })();
  }
  return detectorPromise;
}

const BASE64_LOOKUP = (() => {
  const table = new Uint8Array(256);
  table.fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i += 1) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

function base64ToBytes(base64: string): Uint8Array {
  const commaIdx = base64.startsWith('data:') ? base64.indexOf(',') : -1;
  const start = commaIdx >= 0 ? commaIdx + 1 : 0;
  const len = base64.length - start;
  const bytes = new Uint8Array(Math.floor((len * 3) / 4));
  let outputIndex = 0;
  let acc = 0;
  let bits = 0;
  for (let index = start; index < base64.length; index += 1) {
    const code = base64.charCodeAt(index);
    if (code === 61) break; // '=' padding
    const val = code < 256 ? BASE64_LOOKUP[code] : 255;
    if (val === 255) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[outputIndex++] = (acc >> bits) & 0xff;
    }
  }
  return bytes.subarray(0, outputIndex);
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, value));
}

function fallbackBoundingBox(): BoundingBox {
  return { xMin: 24, yMin: 8, xMax: 76, yMax: 95, width: 52, height: 87 };
}

function isValidBoundingBox(value: BoundingBox | null | undefined): value is BoundingBox {
  return Boolean(
    value
    && Number.isFinite(value.xMin)
    && Number.isFinite(value.yMin)
    && Number.isFinite(value.xMax)
    && Number.isFinite(value.yMax)
    && value.xMax > value.xMin
    && value.yMax > value.yMin,
  );
}

function calculateBoundingBoxFromKeypoints(
  keypoints: Array<DetectorKeypoint | null>,
  width: number,
  height: number,
): DetectorBoundingBox {
  const imageWidth = safeImageDimension(width, 640);
  const imageHeight = safeImageDimension(height, 480);
  const valid = keypoints.filter((point): point is DetectorKeypoint => Boolean(
    point
    && (point.score ?? 0) > 0.15
    && Number.isFinite(point.x)
    && Number.isFinite(point.y)
  ));
  if (!valid.length) {
    return {
      xMin: 0,
      yMin: 0,
      xMax: imageWidth,
      yMax: imageHeight,
      width: imageWidth,
      height: imageHeight,
    };
  }
  const xs = valid.map((point) => point.x as number);
  const ys = valid.map((point) => point.y as number);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  return {
    xMin,
    yMin,
    xMax,
    yMax,
    width: Math.max(0, xMax - xMin),
    height: Math.max(0, yMax - yMin),
  };
}

function normalizePoseBoundingBox(
  box: DetectorBoundingBox | null | undefined,
  width: number,
  height: number,
): BoundingBox | null {
  if (!box) return null;
  const imageWidth = safeImageDimension(width, 640);
  const imageHeight = safeImageDimension(height, 480);
  const xMin = box.xMin;
  const yMin = box.yMin;
  const xMax = box.xMax ?? (
    xMin !== undefined && box.width !== undefined ? xMin + box.width : undefined
  );
  const yMax = box.yMax ?? (
    yMin !== undefined && box.height !== undefined ? yMin + box.height : undefined
  );
  if (
    xMin === undefined
    || yMin === undefined
    || xMax === undefined
    || yMax === undefined
    || !Number.isFinite(xMin)
    || !Number.isFinite(yMin)
    || !Number.isFinite(xMax)
    || !Number.isFinite(yMax)
  ) {
    return null;
  }
  if (!(xMax > xMin) || !(yMax > yMin)) return null;
  return {
    xMin: clampPercent((xMin / imageWidth) * 100),
    yMin: clampPercent((yMin / imageHeight) * 100),
    xMax: clampPercent((xMax / imageWidth) * 100),
    yMax: clampPercent((yMax / imageHeight) * 100),
    width: clampPercent(((xMax - xMin) / imageWidth) * 100),
    height: clampPercent(((yMax - yMin) / imageHeight) * 100),
  };
}

function safeImageDimension(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function normalizeKeypointScore(score: number | undefined): number {
  if (!Number.isFinite(score)) return 0;
  const value = score as number;
  return Math.max(0, Math.min(1, value > 1 ? value / 100 : value));
}

function normalizeKeypointName(name: string | undefined, index: number): string | undefined {
  const normalizedName = name?.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (normalizedName && POSE_LANDMARK_NAMES.includes(
    normalizedName as typeof POSE_LANDMARK_NAMES[number],
  )) {
    return normalizedName;
  }
  return POSE_LANDMARK_NAMES[index];
}

function normalizeDetectorKeypoints(
  keypoints: Array<DetectorKeypoint | null>,
  width: number,
  height: number,
): PoseKeypoint[] {
  const imageWidth = safeImageDimension(width, 640);
  const imageHeight = safeImageDimension(height, 480);
  return keypoints.flatMap((point, index) => {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return [];
    const rawX = point.x as number;
    const rawY = point.y as number;
    // MoveNet normally returns source-image pixels. Accept normalized model
    // output as well so both detector adapters use the same 0–100 contract.
    const sourceX = Math.abs(rawX) <= 1.5 ? rawX * imageWidth : rawX;
    const sourceY = Math.abs(rawY) <= 1.5 ? rawY * imageHeight : rawY;
    return [{
      name: normalizeKeypointName(point.name, index),
      x: clampPercent((sourceX / imageWidth) * 100),
      y: clampPercent((sourceY / imageHeight) * 100),
      score: normalizeKeypointScore(point.score),
    }];
  });
}

// Missing inference carries no synthetic coordinates or confidence.
export function createFallbackPose(width: number, height: number, capturedAt = Date.now(), _box?: BoundingBox | null): PoseFrame {
  return { keypoints: [], confidence: 0, capturedAt, source: 'fallback',
    imageWidth: safeImageDimension(width, 640), imageHeight: safeImageDimension(height, 480) };
}

function mergeDetectedKeypoints(
  detected: PoseKeypoint[],
  width: number,
  height: number,
  capturedAt: number,
  boundingBox?: BoundingBox | null,
): PoseFrame {
  const fallback = createFallbackPose(width, height, capturedAt, boundingBox);
  const sourceWidth = fallback.imageWidth;
  const sourceHeight = fallback.imageHeight;
  const detectedByName = new Map(
    detected
      .filter((point) => (
        point.name
        && POSE_LANDMARK_NAMES.includes(point.name as typeof POSE_LANDMARK_NAMES[number])
        && Number.isFinite(point.x)
        && Number.isFinite(point.y)
      ))
      .map((point) => [
        point.name as string,
        {
          name: point.name,
          x: clampPercent(point.x),
          y: clampPercent(point.y),
          score: normalizeKeypointScore(point.score),
        },
      ]),
  );
  const keypoints = [...detectedByName.values()];
  const detectedKeypoints = keypoints.filter((point) => (point.score ?? 0) > 0);
  if (detectedKeypoints.length < 5) return fallback;
  return {
    keypoints,
    confidence: detectedKeypoints.reduce((sum, point) => sum + (point.score ?? 0), 0) / detectedKeypoints.length,
    capturedAt,
    source: 'movenet',
    imageWidth: sourceWidth,
    imageHeight: sourceHeight,
  };
}

export async function warmUpPoseDetector(): Promise<boolean> {
  const detector = await getDetector();
  return Boolean(detector);
}

export async function resetPoseTracker(): Promise<void> {
  await enqueuePoseInference(async () => {
    const detector = await getDetector();
    detector?.reset?.();
    lastInferenceAt = 0;
  });
}

async function runSerializedEstimatePoses(
  input: unknown,
  options?: { resetTracker?: boolean },
): Promise<Awaited<ReturnType<PoseDetector['estimatePoses']>>> {
  return enqueuePoseInference(async () => {
    let detector = await getDetector();
    if (!detector) return [];
    const now = Date.now();
    // Reset crop tracker if explicitly requested or >3s has elapsed so old
    // sitting crops do not linger after the patient stands up.
    if (options?.resetTracker || (lastInferenceAt > 0 && now - lastInferenceAt > 3000)) {
      detector.reset?.();
    }
    try {
      const poses = await detector.estimatePoses(input, { maxPoses: 1 });
      lastInferenceAt = Date.now();
      return poses;
    } catch (inferErr) {
      const msg = inferErr instanceof Error ? inferErr.message : String(inferErr);
      if (msg.toLowerCase().includes('disposed')) {
        detectorPromise = null;
        detectorReady = false;
        detector = await getDetector();
        if (!detector) return [];
        const poses = await detector.estimatePoses(input, { maxPoses: 1 });
        lastInferenceAt = Date.now();
        return poses;
      }
      if (msg.includes('yMin') || msg.toLowerCase().includes('null')) {
        // Recover from corrupted cropRegion state inside MoveNet SinglePose
        detector.reset?.();
        const poses = await detector.estimatePoses(input, { maxPoses: 1 });
        lastInferenceAt = Date.now();
        return poses;
      }
      if (Platform.OS !== 'web' && activeBackendName === 'rn-webgl') {
        console.warn('[AI Balance Assist] GPU rn-webgl pose failed, falling back to CPU:', msg);
        disableGpuOnNative = true;
        detectorPromise = null;
        detectorReady = false;
        detector = await getDetector();
        if (!detector) return [];
        const poses = await detector.estimatePoses(input, { maxPoses: 1 });
        lastInferenceAt = Date.now();
        return poses;
      }
      throw inferErr;
    }
  });
}

export async function estimatePoseFromBase64(
  base64: string,
  width: number,
  height: number,
  capturedAt = Date.now(),
  options?: { resetTracker?: boolean },
): Promise<PoseFrame> {
  const fallback = createFallbackPose(width, height, capturedAt);
  if (!base64 || !width || !height) return fallback;
  try {
    const detector = await getDetector();
    if (!detector) return fallback;
    if (Platform.OS !== 'web') {
      await yieldToEventLoop(0);
    }
    const tfReactNative = await import('@tensorflow/tfjs-react-native/dist/decode_image');
    const tfImage = tfReactNative.decodeJpeg(base64ToBytes(base64), 3);
    const tensorHeight = Number(tfImage.shape?.[0]) || height;
    const tensorWidth = Number(tfImage.shape?.[1]) || width;
    if (Platform.OS !== 'web') {
      await yieldToEventLoop(0);
    }
    let poses: Awaited<ReturnType<PoseDetector['estimatePoses']>> = [];
    try {
      poses = await runSerializedEstimatePoses(tfImage, options);
    } finally {
      tfImage.dispose();
    }
    if (Platform.OS !== 'web') {
      await yieldToEventLoop(0);
    }
    const pose = Array.isArray(poses) ? poses[0] : undefined;
    const rawKeypoints = Array.isArray(pose?.keypoints) ? pose.keypoints : [];
    const detected = normalizeDetectorKeypoints(rawKeypoints, tensorWidth, tensorHeight);
    // MoveNet may omit the box or return a partial box on individual frames.
    // Only read it through optional chaining, then derive safe boundaries from
    // reliable keypoints before falling back to the standard pose shape.
    const box = pose?.box ?? calculateBoundingBoxFromKeypoints(rawKeypoints, tensorWidth, tensorHeight);
    const boundingBox = normalizePoseBoundingBox(box, tensorWidth, tensorHeight);
    if (detected.filter((point) => (point.score ?? 0) > 0).length < 5) {
      return createFallbackPose(tensorWidth, tensorHeight, capturedAt, boundingBox);
    }
    return mergeDetectedKeypoints(detected, tensorWidth, tensorHeight, capturedAt, boundingBox);
  } catch (error) {
    console.warn('[AI Balance Assist] Pose frame unavailable', error);
    return fallback;
  }
}

async function estimatePoseOnWebUri(
  uri: string,
  width: number,
  height: number,
  capturedAt: number,
  options?: { resetTracker?: boolean },
): Promise<PoseFrame> {
  const fallback = createFallbackPose(width, height, capturedAt);
  const detector = await getDetector();
  if (!detector || typeof document === 'undefined' || typeof window === 'undefined') return fallback;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new window.Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to load web snapshot'));
    el.src = uri;
  });
  const srcW = img.naturalWidth || width || 640;
  const srcH = img.naturalHeight || height || 480;
  const targetW = srcW > 256 ? 256 : srcW;
  const targetH = Math.max(1, Math.round((srcH / srcW) * targetW));
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return fallback;
  ctx.drawImage(img, 0, 0, targetW, targetH);
  const poses = await runSerializedEstimatePoses(
    canvas as unknown as Parameters<PoseDetector['estimatePoses']>[0],
    options,
  );
  const pose = Array.isArray(poses) ? poses[0] : undefined;
  const rawKeypoints = Array.isArray(pose?.keypoints) ? pose.keypoints : [];
  const detected = normalizeDetectorKeypoints(rawKeypoints, targetW, targetH);
  const box = pose?.box ?? calculateBoundingBoxFromKeypoints(rawKeypoints, targetW, targetH);
  const boundingBox = normalizePoseBoundingBox(box, targetW, targetH);
  if (detected.filter((point) => (point.score ?? 0) > 0).length < 5) {
    return createFallbackPose(targetW, targetH, capturedAt, boundingBox);
  }
  return mergeDetectedKeypoints(detected, targetW, targetH, capturedAt, boundingBox);
}

export async function estimatePoseFromImageUri(
  uri: string,
  width: number,
  height: number,
  capturedAt = Date.now(),
  options?: { resetTracker?: boolean },
): Promise<PoseFrame> {
  const fallback = createFallbackPose(width, height, capturedAt);
  if (!uri || !width || !height) return fallback;
  try {
    if (Platform.OS === 'web') {
      return await estimatePoseOnWebUri(uri, width, height, capturedAt, options);
    }
    // Use crisp 256px width on GPU (rn-webgl) for accurate limb detection;
    // keep 192px on pure-JS CPU fallback to minimize blocking.
    const maxWidth = activeBackendName === 'cpu' ? 192 : 256;
    const targetWidth = width > maxWidth ? maxWidth : width;
    const image = await manipulateAsync(
      uri,
      [{ resize: { width: targetWidth } }],
      {
        compress: activeBackendName === 'cpu' ? 0.45 : 0.65,
        format: SaveFormat.JPEG,
        base64: true,
      },
    );
    if (!image.base64) {
      throw new Error('ImageManipulator did not return JPEG base64 data');
    }
    return estimatePoseFromBase64(image.base64, image.width, image.height, capturedAt, options);
  } catch (error) {
    console.warn('[AI Balance Assist] Thumbnail inference failed; no pose available', error);
    return fallback;
  }
}

export function disposePoseDetector(): void {
  // Keep the MoveNet detector cached across tasks so rapid task transitions
  // never dispose active weights mid-inference ("Tensor is disposed").
}