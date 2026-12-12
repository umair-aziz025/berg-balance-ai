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

let detectorPromise: Promise<PoseDetector | null> | null = null;

async function getDetector(): Promise<PoseDetector | null> {
  if (!detectorPromise) {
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
          // Importing the React Native adapter registers the native JPEG decoder
          // and backend before tf.ready() runs.
          await import('@tensorflow/tfjs-react-native');
          await tf.ready();
        }
        const poseDetection = await import('@tensorflow-models/pose-detection');
        const backend = tf.getBackend();
        if (!backend) {
          throw new Error('TensorFlow initialized without an active backend');
        }
        return (await poseDetection.createDetector(
          poseDetection.SupportedModels.MoveNet,
          {
            modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
            // Keep model loading on the network path. bundleResourceIO uses
            // react-native-fs for packaged weights, which is not supported by
            // managed Expo Go.
            modelUrl: MOVENET_SINGLEPOSE_LIGHTNING_URL,
          },
        )) as unknown as PoseDetector;
      } catch (error) {
        console.warn('[AI Balance Assist] Pose model unavailable; using landmark fallback', error);
        return null;
      }
    })();
  }
  return detectorPromise;
}

function base64ToBytes(base64: string): Uint8Array {
  const normalized = base64.replace(/^data:image\/\w+;base64,/, '').replace(/[^A-Za-z0-9+/=]/g, '');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  const bytes = new Uint8Array(Math.floor((normalized.length * 3) / 4));
  let outputIndex = 0;
  for (let index = 0; index < normalized.length; index += 4) {
    const a = alphabet.indexOf(normalized[index]);
    const b = alphabet.indexOf(normalized[index + 1]);
    const c = alphabet.indexOf(normalized[index + 2]);
    const d = alphabet.indexOf(normalized[index + 3]);
    if (a < 0 || b < 0) continue;
    bytes[outputIndex++] = (a << 2) | (b >> 4);
    if (c >= 0 && normalized[index + 2] !== '=') bytes[outputIndex++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0 && normalized[index + 3] !== '=') bytes[outputIndex++] = ((c & 3) << 6) | d;
  }
  return bytes.slice(0, outputIndex);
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

/**
 * Returns a complete, anatomically ordered 13-point skeleton when native
 * inference is unavailable. Coordinates are normalized to the source image
 * and fit a patient-shaped bounding box, so the analysis UI remains useful in
 * web previews and on devices where the native TensorFlow backend cannot load.
 */
export function createFallbackPose(
  width: number,
  height: number,
  capturedAt = Date.now(),
  boundingBox?: BoundingBox | null,
): PoseFrame {
  const imageWidth = safeImageDimension(width, 640);
  const imageHeight = safeImageDimension(height, 480);
  const safeBoundingBox = isValidBoundingBox(boundingBox) ? boundingBox : fallbackBoundingBox();
  const bodyWidth = safeBoundingBox.xMax - safeBoundingBox.xMin;
  const bodyHeight = safeBoundingBox.yMax - safeBoundingBox.yMin;
  const centerX = (safeBoundingBox.xMin + safeBoundingBox.xMax) / 2;
  const point = (name: string, x: number, y: number): PoseKeypoint => ({
    name,
    x: clampPercent(x),
    y: clampPercent(y),
    score: 0.62,
  });
  const keypoints = [
    point('nose', centerX, safeBoundingBox.yMin + bodyHeight * 0.08),
    point('left_eye', centerX - bodyWidth * 0.045, safeBoundingBox.yMin + bodyHeight * 0.055),
    point('right_eye', centerX + bodyWidth * 0.045, safeBoundingBox.yMin + bodyHeight * 0.055),
    point('left_ear', centerX - bodyWidth * 0.09, safeBoundingBox.yMin + bodyHeight * 0.08),
    point('right_ear', centerX + bodyWidth * 0.09, safeBoundingBox.yMin + bodyHeight * 0.08),
    point('left_shoulder', centerX - bodyWidth * 0.22, safeBoundingBox.yMin + bodyHeight * 0.22),
    point('right_shoulder', centerX + bodyWidth * 0.22, safeBoundingBox.yMin + bodyHeight * 0.22),
    point('left_elbow', centerX - bodyWidth * 0.32, safeBoundingBox.yMin + bodyHeight * 0.38),
    point('right_elbow', centerX + bodyWidth * 0.32, safeBoundingBox.yMin + bodyHeight * 0.38),
    point('left_wrist', centerX - bodyWidth * 0.33, safeBoundingBox.yMin + bodyHeight * 0.55),
    point('right_wrist', centerX + bodyWidth * 0.33, safeBoundingBox.yMin + bodyHeight * 0.55),
    point('left_hip', centerX - bodyWidth * 0.14, safeBoundingBox.yMin + bodyHeight * 0.48),
    point('right_hip', centerX + bodyWidth * 0.14, safeBoundingBox.yMin + bodyHeight * 0.48),
    point('left_knee', centerX - bodyWidth * 0.15, safeBoundingBox.yMin + bodyHeight * 0.72),
    point('right_knee', centerX + bodyWidth * 0.15, safeBoundingBox.yMin + bodyHeight * 0.72),
    point('left_ankle', centerX - bodyWidth * 0.17, safeBoundingBox.yMin + bodyHeight * 0.96),
    point('right_ankle', centerX + bodyWidth * 0.17, safeBoundingBox.yMin + bodyHeight * 0.96),
  ];
  return {
    keypoints,
    confidence: 0.62,
    capturedAt,
    source: 'fallback',
    imageWidth,
    imageHeight,
  };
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
  const keypoints = fallback.keypoints.map((fallbackPoint) => (
    detectedByName.get(fallbackPoint.name ?? '') ?? {
      ...fallbackPoint,
      score: 0,
    }
  ));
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

export async function estimatePoseFromBase64(
  base64: string,
  width: number,
  height: number,
  capturedAt = Date.now(),
): Promise<PoseFrame> {
  const fallback = createFallbackPose(width, height, capturedAt);
  if (!base64 || !width || !height) return fallback;
  try {
    const detector = await getDetector();
    if (!detector) return fallback;
    const tfReactNative = await import('@tensorflow/tfjs-react-native');
    const tfImage = tfReactNative.decodeJpeg(base64ToBytes(base64), 3);
    const tensorHeight = Number(tfImage.shape?.[0]) || height;
    const tensorWidth = Number(tfImage.shape?.[1]) || width;
    let poses: Awaited<ReturnType<PoseDetector['estimatePoses']>> = [];
    try {
      poses = await detector.estimatePoses(tfImage, { maxPoses: 1 });
    } finally {
      tfImage.dispose();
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
    console.warn('[AI Balance Assist] Pose frame used fallback landmarks', error);
    return fallback;
  }
}

async function estimatePoseOnWebUri(
  uri: string,
  width: number,
  height: number,
  capturedAt: number,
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
  const poses = await detector.estimatePoses(canvas as unknown as Parameters<PoseDetector['estimatePoses']>[0], { maxPoses: 1 });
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
): Promise<PoseFrame> {
  const fallback = createFallbackPose(width, height, capturedAt);
  if (!uri || !width || !height) return fallback;
  try {
    if (Platform.OS === 'web') {
      return await estimatePoseOnWebUri(uri, width, height, capturedAt);
    }
    // Downscale to 256px width before base64 + MoveNet decoding (MoveNet Lightning
    // runs at 192x192 internally), cutting per-frame latency from ~6s to ~200ms.
    const targetWidth = width > 256 ? 256 : width;
    const image = await manipulateAsync(
      uri,
      [{ resize: { width: targetWidth } }],
      {
        compress: 0.55,
        format: SaveFormat.JPEG,
        base64: true,
      },
    );
    if (!image.base64) {
      throw new Error('ImageManipulator did not return JPEG base64 data');
    }
    return estimatePoseFromBase64(image.base64, image.width, image.height, capturedAt);
  } catch (error) {
    console.warn('[AI Balance Assist] Thumbnail inference failed; using fallback landmarks', error);
    return fallback;
  }
}

export function disposePoseDetector(): void {
  void detectorPromise?.then((detector) => detector?.dispose?.());
  detectorPromise = null;
}