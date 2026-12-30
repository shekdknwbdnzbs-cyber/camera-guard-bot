import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CameraConfig,
  MotionEvent,
  PlateDetectionResult,
} from '../types/camera.js';
import {
  captureSnapshot,
  extractFrameFromVideo,
  recordVideoClip,
  spawnMotionStream,
} from './ffmpegService.js';
import type { AnprService } from './anprService.js';
import type { PlatesStore } from '../config/platesStore.js';
import { logger } from '../utils/logger.js';
import { maskRtspUrl } from '../utils/url.js';

export interface MotionScoreResult {
  changedPixels: number;
  totalPixels: number;
  changedPercent: number;
}

/**
 * Ikki kulrang (8-bit grayscale) kadr orasidagi piksel farqini hisoblaydi.
 */
export function computeMotionScore(
  prevFrame: Buffer,
  currFrame: Buffer,
  pixelThreshold = 25
): MotionScoreResult {
  const len = Math.min(prevFrame.length, currFrame.length);
  if (len === 0) {
    return { changedPixels: 0, totalPixels: 0, changedPercent: 0 };
  }

  let changedPixels = 0;
  for (let i = 0; i < len; i++) {
    const diff = Math.abs((currFrame[i] ?? 0) - (prevFrame[i] ?? 0));
    if (diff >= pixelThreshold) {
      changedPixels += 1;
    }
  }

  const changedPercent = Number(((changedPixels / len) * 100).toFixed(2));
  return {
    changedPixels,
    totalPixels: len,
    changedPercent,
  };
}

export interface MotionServiceConfig {
  ffmpegPath: string;
  cooldownSec: number;
  pixelThreshold: number;
  areaPercent: number;
  snapshotTimeoutMs: number;
  clipDurationSec: number;
  capturesDir: string;
  anprService?: AnprService;
  platesStore?: PlatesStore;
}

interface WatcherHandle {
  camera: CameraConfig;
  process: ChildProcess | null;
  stopped: boolean;
  reconnectTimer: NodeJS.Timeout | null;
  reconnectAttempt: number;
  lastAlertAt: number;
  snoozedUntil: number;
}

function makeFileStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

export class MotionWatcherManager extends EventEmitter {
  private readonly watchers = new Map<string, WatcherHandle>();
  private readonly config: MotionServiceConfig;

  constructor(config: MotionServiceConfig) {
    super();
    this.config = config;
  }

  syncCameras(cameras: CameraConfig[]): void {
    const activeIds = new Set<string>();

    for (const cam of cameras) {
      if (cam.motionEnabled) {
        activeIds.add(cam.id);
        const existing = this.watchers.get(cam.id);
        const streamUrl = cam.subStreamUrl || cam.rtspUrl;
        const existingUrl = existing
          ? existing.camera.subStreamUrl || existing.camera.rtspUrl
          : null;

        if (!existing) {
          this.startWatcher(cam);
        } else if (
          existingUrl !== streamUrl ||
          existing.camera.rtspTransport !== cam.rtspTransport
        ) {
          this.stopWatcher(cam.id);
          this.startWatcher(cam);
        } else {
          existing.camera = cam;
        }
      }
    }

    for (const id of this.watchers.keys()) {
      if (!activeIds.has(id)) {
        this.stopWatcher(id);
      }
    }
  }

  snoozeCamera(cameraId: string, durationMs: number): number {
    const handle = this.watchers.get(cameraId);
    const until = Date.now() + durationMs;
    if (handle) {
      handle.snoozedUntil = until;
    }
    return until;
  }

  isSnoozed(cameraId: string): boolean {
    const handle = this.watchers.get(cameraId);
    return handle ? Date.now() < handle.snoozedUntil : false;
  }

  getActiveCount(): number {
    return this.watchers.size;
  }

  stopAll(): void {
    for (const id of Array.from(this.watchers.keys())) {
      this.stopWatcher(id);
    }
  }

  private startWatcher(camera: CameraConfig): void {
    const handle: WatcherHandle = {
      camera,
      process: null,
      stopped: false,
      reconnectTimer: null,
      reconnectAttempt: 0,
      lastAlertAt: 0,
      snoozedUntil: 0,
    };

    this.watchers.set(camera.id, handle);
    this.launchProcess(handle);
  }

  private stopWatcher(cameraId: string): void {
    const handle = this.watchers.get(cameraId);
    if (!handle) return;

    handle.stopped = true;
    if (handle.reconnectTimer) {
      clearTimeout(handle.reconnectTimer);
      handle.reconnectTimer = null;
    }
    if (handle.process) {
      handle.process.kill('SIGTERM');
      handle.process = null;
    }
    this.watchers.delete(cameraId);
  }

  private launchProcess(handle: WatcherHandle): void {
    if (handle.stopped) return;

    const streamUrl = handle.camera.subStreamUrl || handle.camera.rtspUrl;
    logger.info(
      { cameraId: handle.camera.id, url: maskRtspUrl(streamUrl) },
      'Harakat nazorati oqimi ishga tushmoqda'
    );

    const { process: proc, frameSize } = spawnMotionStream({
      ffmpegPath: this.config.ffmpegPath,
      rtspUrl: streamUrl,
      rtspTransport: handle.camera.rtspTransport,
      width: 160,
      height: 90,
      fps: 2,
    });

    handle.process = proc;

    let accumulator = Buffer.alloc(0);
    let prevFrame: Buffer | null = null;
    let warmupFrames = 4;
    let captureInProgress = false;

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (handle.stopped) return;

      handle.reconnectAttempt = 0;
      accumulator = Buffer.concat([accumulator, chunk]);

      while (accumulator.length >= frameSize) {
        const currentFrame = accumulator.subarray(0, frameSize);
        accumulator = accumulator.subarray(frameSize);

        if (warmupFrames > 0) {
          warmupFrames -= 1;
          prevFrame = Buffer.from(currentFrame);
          continue;
        }

        if (prevFrame) {
          const score = computeMotionScore(
            prevFrame,
            currentFrame,
            this.config.pixelThreshold
          );

          const now = Date.now();
          const cooldownPassed =
            now - handle.lastAlertAt >= this.config.cooldownSec * 1000;
          const notSnoozed = now >= handle.snoozedUntil;

          if (
            score.changedPercent >= this.config.areaPercent &&
            cooldownPassed &&
            notSnoozed &&
            !captureInProgress
          ) {
            handle.lastAlertAt = now;
            captureInProgress = true;

            void this.handleMotionCapture(handle.camera, score.changedPercent).finally(
              () => {
                captureInProgress = false;
              }
            );
          }
        }

        prevFrame = Buffer.from(currentFrame);
      }
    });

    let stderrMsg = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrMsg = maskRtspUrl(chunk.toString('utf-8').trim());
    });

    proc.on('close', (code) => {
      if (handle.stopped) return;

      handle.process = null;
      handle.reconnectAttempt += 1;
      const delayMs = Math.min(30000, 2000 * 2 ** (handle.reconnectAttempt - 1));

      logger.warn(
        {
          cameraId: handle.camera.id,
          code,
          stderr: stderrMsg,
          retryInMs: delayMs,
        },
        'Harakat nazorati oqimi uzildi, qayta ulanish rejalashtirildi'
      );

      handle.reconnectTimer = setTimeout(() => {
        handle.reconnectTimer = null;
        this.launchProcess(handle);
      }, delayMs);
      handle.reconnectTimer.unref();
    });

    proc.on('error', (err) => {
      logger.error({ cameraId: handle.camera.id, err }, 'Motion FFmpeg jarayonida xato');
    });
  }

  /**
   * Harakat aniqlanganda:
   * 1) Darhol kadr (snapshot) oladi
   * 2) Video yozib oladi (clipDurationSec > 0 bo'lsa)
   * 3) Kadr va videodagi kadrlardan avtomobil raqamini (ANPR) qidiradi, alohida rasmga kesib yozadi va jurnalga saqlaydi
   */
  private async handleMotionCapture(
    camera: CameraConfig,
    changedPercent: number
  ): Promise<void> {
    const timestamp = new Date();
    const stamp = makeFileStamp(timestamp);
    const capturesRoot = path.resolve(this.config.capturesDir);

    let snapshotBuffer: Buffer | null = null;
    let framePath: string | undefined;
    let videoBuffer: Buffer | null = null;
    let videoPath: string | undefined;
    let plateDetection: PlateDetectionResult | null = null;

    // 1. Darhol snapshot olamiz
    try {
      snapshotBuffer = await captureSnapshot({
        ffmpegPath: this.config.ffmpegPath,
        rtspUrl: camera.rtspUrl,
        rtspTransport: camera.rtspTransport,
        timeoutMs: this.config.snapshotTimeoutMs,
      });
      framePath = path.join(capturesRoot, 'frames', `${camera.id}_${stamp}.jpg`);
      await fs.mkdir(path.dirname(framePath), { recursive: true });
      await fs.writeFile(framePath, snapshotBuffer);
    } catch (err) {
      logger.warn(
        { cameraId: camera.id, err },
        'Harakat aniqlanganda dastlabki kadrni olishda xato'
      );
    }

    // 2. Qisqa video yozib olamiz
    if (this.config.clipDurationSec > 0) {
      try {
        const targetVideoPath = path.join(
          capturesRoot,
          'videos',
          `${camera.id}_${stamp}.mp4`
        );
        const clip = await recordVideoClip({
          ffmpegPath: this.config.ffmpegPath,
          rtspUrl: camera.rtspUrl,
          rtspTransport: camera.rtspTransport,
          durationSec: this.config.clipDurationSec,
          outputPath: targetVideoPath,
        });
        videoBuffer = clip.buffer;
        videoPath = clip.outputPath;
      } catch (err) {
        logger.warn(
          { cameraId: camera.id, err },
          'Harakat aniqlanganda video yozishda xato'
        );
      }
    }

    // 3. Avtomobil raqamini aniqlaymiz (dastlabki kadrdan yoki videodan)
    if (this.config.anprService) {
      const candidateFrames: Buffer[] = [];
      if (snapshotBuffer) {
        candidateFrames.push(snapshotBuffer);
      }
      if (videoPath && this.config.clipDurationSec >= 2) {
        for (const offset of [1.5, 3.5]) {
          if (offset < this.config.clipDurationSec) {
            try {
              const extracted = await extractFrameFromVideo(
                videoPath,
                offset,
                this.config.ffmpegPath
              );
              candidateFrames.push(extracted);
            } catch {
              // ignore frame extraction failure
            }
          }
        }
      }

      for (const frame of candidateFrames) {
        try {
          const detected = await this.config.anprService.detectPlate(frame);
          if (detected) {
            plateDetection = detected;
            if (!snapshotBuffer) {
              snapshotBuffer = frame;
            }
            break;
          }
        } catch (err) {
          logger.warn({ cameraId: camera.id, err }, 'ANPR tahlilida xato');
        }
      }

      if (plateDetection) {
        const safePlate = plateDetection.plate.replace(/[^A-Z0-9]/g, '') || 'PLATE';
        const plateImagePath = path.join(
          capturesRoot,
          'plates',
          `${camera.id}_${stamp}_${safePlate}.jpg`
        );
        await fs.mkdir(path.dirname(plateImagePath), { recursive: true });
        await fs.writeFile(plateImagePath, plateDetection.plateCropBuffer);
        plateDetection.plateImagePath = plateImagePath;

        if (this.config.platesStore) {
          await this.config.platesStore.append({
            timestamp: timestamp.toISOString(),
            cameraId: camera.id,
            cameraName: camera.name,
            plate: plateDetection.plate,
            formattedPlate: plateDetection.formattedPlate,
            confidence: plateDetection.confidence,
            provider: plateDetection.provider,
            plateImagePath,
            frameImagePath: framePath,
            videoPath,
          });
        }
      }
    }

    const event: MotionEvent = {
      camera,
      changedPercent,
      timestamp,
      snapshotBuffer,
      videoBuffer,
      videoPath,
      framePath,
      plateDetection,
    };

    this.emit('motion', event);
  }
}
