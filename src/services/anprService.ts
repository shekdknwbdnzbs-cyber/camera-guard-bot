import sharp from 'sharp';
import { createWorker, type Worker } from 'tesseract.js';
import type { BoundingBox, PlateDetectionResult } from '../types/camera.js';
import { logger } from '../utils/logger.js';

export interface NormalizedPlate {
  plate: string;
  formattedPlate: string;
  isUzFormat: boolean;
}

const DIGIT_CONFUSIONS: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  G: '6',
  B: '8',
};

const LETTER_CONFUSIONS: Record<string, string> = {
  '0': 'O',
  '1': 'I',
  '2': 'Z',
  '4': 'A',
  '5': 'S',
  '6': 'G',
  '8': 'B',
};

function coerceDigits(chars: string): string {
  return chars
    .split('')
    .map((ch) => (/\d/.test(ch) ? ch : (DIGIT_CONFUSIONS[ch] ?? ch)))
    .join('');
}

function coerceLetters(chars: string): string {
  return chars
    .split('')
    .map((ch) => (/[A-Z]/.test(ch) ? ch : (LETTER_CONFUSIONS[ch] ?? ch)))
    .join('');
}

/**
 * OCR dan chiqqan matnni O'zbekiston va umumiy avtomobil davlat raqami formatiga keltiradi.
 * Masalan:
 *  - Jismoniy shaxs: 01 A 777 BC (8 belgi: DD L DDD LL)
 *  - Yuridik shaxs: 01 777 ABC (8 belgi: DD DDD LLL)
 */
export function normalizePlateText(rawText: string): NormalizedPlate | null {
  const cleaned = rawText.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 5) {
    return null;
  }

  // 8 belgili O'zbekiston formatlarini qidiramiz
  for (let i = 0; i <= cleaned.length - 8; i++) {
    const sub = cleaned.slice(i, i + 8);

    // 1) Jismoniy shaxs formati: DD L DDD LL (masalan 01A777BC)
    const pRegion = coerceDigits(sub.slice(0, 2));
    const pSeries1 = coerceLetters(sub.slice(2, 3));
    const pNum = coerceDigits(sub.slice(3, 6));
    const pSeries2 = coerceLetters(sub.slice(6, 8));
    const privateCandidate = `${pRegion}${pSeries1}${pNum}${pSeries2}`;
    if (/^\d{2}[A-Z]\d{3}[A-Z]{2}$/.test(privateCandidate)) {
      return {
        plate: privateCandidate,
        formattedPlate: `${pRegion} ${pSeries1} ${pNum} ${pSeries2}`,
        isUzFormat: true,
      };
    }

    // 2) Yuridik shaxs formati: DD DDD LLL (masalan 01777ABC)
    const cRegion = coerceDigits(sub.slice(0, 2));
    const cNum = coerceDigits(sub.slice(2, 5));
    const cSeries = coerceLetters(sub.slice(5, 8));
    const corpCandidate = `${cRegion}${cNum}${cSeries}`;
    if (/^\d{2}\d{3}[A-Z]{3}$/.test(corpCandidate)) {
      return {
        plate: corpCandidate,
        formattedPlate: `${cRegion} ${cNum} ${cSeries}`,
        isUzFormat: true,
      };
    }
  }

  // Umumiy alfanumerik avtomobil raqami fallback (kamida 2 ta raqam va 1 ta harf)
  const matches = cleaned.match(/[A-Z0-9]{5,10}/g) ?? [];
  for (const token of matches) {
    const digitCount = (token.match(/\d/g) ?? []).length;
    const letterCount = (token.match(/[A-Z]/g) ?? []).length;
    if (digitCount >= 2 && letterCount >= 1) {
      return {
        plate: token,
        formattedPlate: token,
        isUzFormat: false,
      };
    }
  }

  return null;
}

function iou(a: BoundingBox, b: BoundingBox): number {
  const ixMin = Math.max(a.xmin, b.xmin);
  const iyMin = Math.max(a.ymin, b.ymin);
  const ixMax = Math.min(a.xmax, b.xmax);
  const iyMax = Math.min(a.ymax, b.ymax);
  const iw = Math.max(0, ixMax - ixMin);
  const ih = Math.max(0, iyMax - iyMin);
  const inter = iw * ih;
  if (inter === 0) return 0;
  const areaA = (a.xmax - a.xmin) * (a.ymax - a.ymin);
  const areaB = (b.xmax - b.xmin) * (b.ymax - b.ymin);
  return inter / (areaA + areaB - inter);
}

/**
 * Tasvirdan avtomobil raqami bo'lishi mumkin bo'lgan to'rtburchak sohalarni lokal aniqlaydi.
 * Gorizontal kontrast/qirra zichligi (vertical edge density) yuqori bo'lgan 3:1..5:1 nisbatli sohalarni qidiradi.
 */
export async function findPlateCandidates(
  imageBuffer: Buffer,
  maxCandidates = 4
): Promise<BoundingBox[]> {
  const meta = await sharp(imageBuffer).metadata();
  const origW = meta.width ?? 0;
  const origH = meta.height ?? 0;
  if (origW < 40 || origH < 40) {
    return [];
  }

  const targetW = Math.min(640, origW);
  const scale = targetW / origW;
  const targetH = Math.max(30, Math.round(origH * scale));

  const { data } = await sharp(imageBuffer)
    .resize(targetW, targetH, { fit: 'fill' })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Integral image (Float64Array) gorizontal gradient energiyasi va yorug'lik uchun
  const stride = targetW + 1;
  const edgeIntegral = new Float64Array((targetH + 1) * stride);
  const lumIntegral = new Float64Array((targetH + 1) * stride);

  for (let y = 0; y < targetH; y++) {
    let rowEdgeSum = 0;
    let rowLumSum = 0;
    const rowOff = y * targetW;
    const intRow = (y + 1) * stride;
    const prevIntRow = y * stride;

    for (let x = 0; x < targetW; x++) {
      const left = data[rowOff + Math.max(0, x - 1)] ?? 0;
      const right = data[rowOff + Math.min(targetW - 1, x + 1)] ?? 0;
      const val = data[rowOff + x] ?? 0;
      const gx = Math.abs(right - left);

      rowEdgeSum += gx;
      rowLumSum += val;
      edgeIntegral[intRow + x + 1] = edgeIntegral[prevIntRow + x + 1]! + rowEdgeSum;
      lumIntegral[intRow + x + 1] = lumIntegral[prevIntRow + x + 1]! + rowLumSum;
    }
  }

  const boxSum = (integral: Float64Array, x1: number, y1: number, x2: number, y2: number): number =>
    integral[y2 * stride + x2]! -
    integral[y1 * stride + x2]! -
    integral[y2 * stride + x1]! +
    integral[y1 * stride + x1]!;

  const candidates: Array<{ box: BoundingBox; score: number }> = [];
  const winWidths = [
    Math.round(targetW * 0.14),
    Math.round(targetW * 0.22),
    Math.round(targetW * 0.32),
    Math.round(targetW * 0.45),
  ].filter((w) => w >= 45 && w <= targetW);

  const aspectRatios = [3.6, 4.4];

  for (const w of winWidths) {
    for (const ar of aspectRatios) {
      const h = Math.max(14, Math.round(w / ar));
      if (h >= targetH) continue;

      const stepX = Math.max(6, Math.round(w * 0.2));
      const stepY = Math.max(4, Math.round(h * 0.25));

      for (let y = 0; y <= targetH - h; y += stepY) {
        for (let x = 0; x <= targetW - w; x += stepX) {
          const area = w * h;
          const meanEdge = boxSum(edgeIntegral, x, y, x + w, y + h) / area;
          const meanLum = boxSum(lumIntegral, x, y, x + w, y + h) / area;

          // Avtomobil raqamlari odatda yorqin fonli va yuqori gorizontal qirrali bo'ladi
          if (meanEdge < 14 || meanLum < 55) continue;

          // Tasvirning pastki 75% qismida mashina bo'lish ehtimoli biroz yuqoriroq
          const verticalWeight = y > targetH * 0.2 ? 1.15 : 0.9;
          const score = meanEdge * (0.6 + meanLum / 255) * verticalWeight;

          candidates.push({
            score,
            box: {
              xmin: Math.max(0, Math.round((x - w * 0.08) / scale)),
              ymin: Math.max(0, Math.round((y - h * 0.15) / scale)),
              xmax: Math.min(origW, Math.round((x + w * 1.08) / scale)),
              ymax: Math.min(origH, Math.round((y + h * 1.15) / scale)),
            },
          });
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const selected: BoundingBox[] = [];
  for (const item of candidates) {
    if (selected.every((existing) => iou(existing, item.box) < 0.35)) {
      selected.push(item.box);
      if (selected.length >= maxCandidates) break;
    }
  }

  return selected;
}

function escapeSvg(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Aniqlangan raqam sohasini asl tasvirdan alohida JPEG rasm sifatida kesib oladi
 * va pastki qismiga aniqlangan davlat raqamini yozib qo'yadi.
 */
export async function cropAndAnnotatePlate(
  imageBuffer: Buffer,
  box: BoundingBox,
  labelText: string,
  timestamp: Date = new Date()
): Promise<Buffer> {
  const meta = await sharp(imageBuffer).metadata();
  const imgW = meta.width ?? 1;
  const imgH = meta.height ?? 1;

  const boxW = Math.max(10, box.xmax - box.xmin);
  const boxH = Math.max(10, box.ymax - box.ymin);
  const padX = Math.round(boxW * 0.12);
  const padY = Math.round(boxH * 0.18);

  const left = Math.max(0, box.xmin - padX);
  const top = Math.max(0, box.ymin - padY);
  const width = Math.min(imgW - left, boxW + padX * 2);
  const height = Math.min(imgH - top, boxH + padY * 2);

  let cropped = sharp(imageBuffer).extract({
    left,
    top,
    width: Math.max(1, width),
    height: Math.max(1, height),
  });

  // Juda kichik kesmalarni o'qish oson bo'lishi uchun kattalashtiramiz
  const outWidth = Math.max(460, Math.min(900, width * 2));
  const outHeight = Math.max(100, Math.round((height / width) * outWidth));

  cropped = cropped.resize(outWidth, outHeight, { fit: 'fill' }).sharpen();
  const croppedJpeg = await cropped.jpeg({ quality: 92 }).toBuffer();

  const bannerH = 54;
  const timeStr = timestamp.toLocaleTimeString('uz-UZ', { hour12: false });
  const svgOverlay = Buffer.from(
    `<svg width="${outWidth}" height="${bannerH}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${outWidth}" height="${bannerH}" fill="#111827" fill-opacity="0.92"/>
      <text x="16" y="34" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="bold" fill="#FACC15">${escapeSvg(labelText)}</text>
      <text x="${outWidth - 14}" y="33" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" fill="#D1D5DB">${escapeSvg(timeStr)}</text>
    </svg>`
  );

  return sharp({
    create: {
      width: outWidth,
      height: outHeight + bannerH,
      channels: 3,
      background: { r: 17, g: 24, b: 39 },
    },
  })
    .composite([
      { input: croppedJpeg, top: 0, left: 0 },
      { input: svgOverlay, top: outHeight, left: 0 },
    ])
    .jpeg({ quality: 92 })
    .toBuffer();
}

export interface AnprConfig {
  enabled: boolean;
  provider: 'auto' | 'local' | 'platerecognizer';
  plateRecognizerToken?: string;
}

export class AnprService {
  private readonly config: AnprConfig;
  private workerPromise: Promise<Worker> | null = null;

  constructor(config: AnprConfig) {
    this.config = config;
  }

  private async getOcrWorker(): Promise<Worker> {
    if (!this.workerPromise) {
      this.workerPromise = (async () => {
        const worker = await createWorker('eng');
        await worker.setParameters({
          tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
        });
        return worker;
      })();
    }
    return this.workerPromise;
  }

  async close(): Promise<void> {
    if (this.workerPromise) {
      try {
        const worker = await this.workerPromise;
        await worker.terminate();
      } catch {
        // ignore termination error
      }
      this.workerPromise = null;
    }
  }

  async recognizeTextFromBuffer(cropBuffer: Buffer): Promise<{
    text: string;
    confidence: number;
  }> {
    const meta = await sharp(cropBuffer).metadata();
    const w = meta.width ?? 200;

    // OCR aniqligini oshirish uchun 2x kattalashtiramiz va kontrastni kuchaytiramiz
    const preprocessed = await sharp(cropBuffer)
      .resize(Math.max(400, w * 2))
      .grayscale()
      .normalize()
      .sharpen()
      .png()
      .toBuffer();

    const worker = await this.getOcrWorker();
    const result = await worker.recognize(preprocessed);
    return {
      text: result.data.text.trim(),
      confidence: Number(((result.data.confidence ?? 0) / 100).toFixed(2)),
    };
  }

  async detectPlate(imageBuffer: Buffer): Promise<PlateDetectionResult | null> {
    if (!this.config.enabled) {
      return null;
    }

    const useCloud =
      this.config.provider === 'platerecognizer' ||
      (this.config.provider === 'auto' && Boolean(this.config.plateRecognizerToken));

    if (useCloud && this.config.plateRecognizerToken) {
      try {
        const cloudResult = await this.detectViaPlateRecognizer(
          imageBuffer,
          this.config.plateRecognizerToken
        );
        if (cloudResult) {
          return cloudResult;
        }
      } catch (err) {
        logger.warn({ err }, 'Plate Recognizer API xatosi, lokal ANPR ga o‘tilmoqda');
        if (this.config.provider === 'platerecognizer') {
          return null;
        }
      }
    }

    return this.detectLocally(imageBuffer);
  }

  private async detectViaPlateRecognizer(
    imageBuffer: Buffer,
    token: string
  ): Promise<PlateDetectionResult | null> {
    const formData = new FormData();
    formData.append(
      'upload',
      new Blob([new Uint8Array(imageBuffer)], { type: 'image/jpeg' }),
      'frame.jpg'
    );
    formData.append('regions', 'uz');

    const res = await fetch('https://api.platerecognizer.com/v1/plate-reader/', {
      method: 'POST',
      headers: {
        Authorization: `Token ${token}`,
      },
      body: formData,
    });

    if (!res.ok) {
      throw new Error(`Plate Recognizer HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      results?: Array<{
        plate: string;
        score: number;
        box: BoundingBox;
        vehicle?: { type?: string };
      }>;
    };

    const best = data.results?.[0];
    if (!best) return null;

    const normalized = normalizePlateText(best.plate) ?? {
      plate: best.plate.toUpperCase(),
      formattedPlate: best.plate.toUpperCase(),
      isUzFormat: false,
    };

    const plateCropBuffer = await cropAndAnnotatePlate(
      imageBuffer,
      best.box,
      normalized.formattedPlate
    );

    return {
      plate: normalized.plate,
      formattedPlate: normalized.formattedPlate,
      rawText: best.plate,
      confidence: Number(best.score.toFixed(2)),
      provider: 'platerecognizer',
      box: best.box,
      plateCropBuffer,
      vehicleType: best.vehicle?.type,
    };
  }

  async detectLocally(imageBuffer: Buffer): Promise<PlateDetectionResult | null> {
    const meta = await sharp(imageBuffer).metadata();
    const imgW = meta.width ?? 0;
    const imgH = meta.height ?? 0;
    if (imgW < 40 || imgH < 40) return null;

    const candidates = await findPlateCandidates(imageBuffer, 4);
    // Agar tasvir allaqachon kichik yoki to'g'ridan-to'g'ri raqam bo'lsa, to'liq kadrni ham sinab ko'ramiz
    candidates.push({ xmin: 0, ymin: 0, xmax: imgW, ymax: imgH });

    let bestMatch: {
      normalized: NormalizedPlate;
      rawText: string;
      confidence: number;
      box: BoundingBox;
    } | null = null;

    for (const box of candidates) {
      const w = Math.max(1, box.xmax - box.xmin);
      const h = Math.max(1, box.ymax - box.ymin);
      const cropRaw = await sharp(imageBuffer)
        .extract({ left: box.xmin, top: box.ymin, width: w, height: h })
        .jpeg({ quality: 92 })
        .toBuffer();

      const ocr = await this.recognizeTextFromBuffer(cropRaw);
      const normalized = normalizePlateText(ocr.text);
      if (!normalized) continue;

      const rank = (normalized.isUzFormat ? 1 : 0) + ocr.confidence;
      const bestRank = bestMatch
        ? (bestMatch.normalized.isUzFormat ? 1 : 0) + bestMatch.confidence
        : -1;

      if (rank > bestRank) {
        bestMatch = {
          normalized,
          rawText: ocr.text,
          confidence: ocr.confidence,
          box,
        };
      }

      if (normalized.isUzFormat && ocr.confidence >= 0.55) {
        break;
      }
    }

    if (!bestMatch) {
      return null;
    }

    const plateCropBuffer = await cropAndAnnotatePlate(
      imageBuffer,
      bestMatch.box,
      bestMatch.normalized.formattedPlate
    );

    return {
      plate: bestMatch.normalized.plate,
      formattedPlate: bestMatch.normalized.formattedPlate,
      rawText: bestMatch.rawText,
      confidence: bestMatch.confidence,
      provider: 'local',
      box: bestMatch.box,
      plateCropBuffer,
    };
  }
}
