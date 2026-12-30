import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { maskRtspUrl } from '../utils/url.js';
import type { RtspTransport } from '../types/camera.js';

export interface SnapshotOptions {
  ffmpegPath?: string;
  rtspUrl: string;
  rtspTransport?: RtspTransport;
  timeoutMs?: number;
}

export interface VideoClipOptions {
  ffmpegPath?: string;
  rtspUrl: string;
  rtspTransport?: RtspTransport;
  durationSec?: number;
  outputPath?: string;
  timeoutMs?: number;
  /** Testlar uchun lavfi kabi maxsus FFmpeg -f formati */
  inputFormat?: string;
}

export interface MotionStreamOptions {
  ffmpegPath?: string;
  rtspUrl: string;
  rtspTransport?: RtspTransport;
  width?: number;
  height?: number;
  fps?: number;
}

export function isRtspUrl(url: string): boolean {
  return url.startsWith('rtsp://') || url.startsWith('rtsps://');
}

/**
 * FFmpeg mavjudligini va versiyasini tekshiradi.
 */
export async function checkFfmpegAvailable(ffmpegPath = 'ffmpeg'): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ['-version'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });

    proc.on('error', (err) => {
      reject(new Error(`FFmpeg ishga tushmadi (${ffmpegPath}): ${err.message}`));
    });

    proc.on('close', (code) => {
      if (code === 0) {
        const firstLine = stdout.split('\n')[0]?.trim() || 'ffmpeg available';
        resolve(firstLine);
      } else {
        reject(new Error(`FFmpeg xato bilan tugadi (kod ${code}): ${stderr.trim()}`));
      }
    });
  });
}

/**
 * RTSP/video oqimidan bitta JPEG kadr (snapshot) oladi.
 */
export async function captureSnapshot(options: SnapshotOptions): Promise<Buffer> {
  const {
    ffmpegPath = 'ffmpeg',
    rtspUrl,
    rtspTransport = 'tcp',
    timeoutMs = 15000,
  } = options;

  const args: string[] = ['-hide_banner', '-loglevel', 'error'];

  if (isRtspUrl(rtspUrl)) {
    args.push('-rtsp_transport', rtspTransport);
  }

  args.push(
    '-i',
    rtspUrl,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    '-f',
    'image2',
    '-vcodec',
    'mjpeg',
    'pipe:1'
  );

  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill('SIGKILL');
        reject(
          new Error(
            `Rasm olish vaqti tugadi (${timeoutMs} ms): ${maskRtspUrl(rtspUrl)}`
          )
        );
      }
    }, timeoutMs);

    proc.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    proc.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`FFmpeg xatosi: ${err.message}`));
      }
    });

    proc.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      const imageBuffer = Buffer.concat(stdoutChunks);
      if (code === 0 && imageBuffer.length > 0) {
        resolve(imageBuffer);
        return;
      }

      const stderrText = maskRtspUrl(Buffer.concat(stderrChunks).toString('utf-8').trim());
      reject(
        new Error(
          stderrText || `FFmpeg rasm ola olmadi (kod: ${code}, manba: ${maskRtspUrl(rtspUrl)})`
        )
      );
    });
  });
}

/**
 * RTSP/video oqimidan belgilangan soniyalik MP4 (H.264) video yozib oladi.
 */
export async function recordVideoClip(
  options: VideoClipOptions
): Promise<{ buffer: Buffer; outputPath?: string }> {
  const {
    ffmpegPath = 'ffmpeg',
    rtspUrl,
    rtspTransport = 'tcp',
    durationSec = 10,
    outputPath,
    inputFormat,
    timeoutMs = Math.max(20000, durationSec * 1000 + 15000),
  } = options;

  const isTemp = !outputPath;
  const targetPath =
    outputPath ??
    path.join(
      os.tmpdir(),
      `cam_clip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`
    );

  await fs.mkdir(path.dirname(targetPath), { recursive: true });

  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-y'];

  if (inputFormat) {
    args.push('-f', inputFormat);
  } else if (isRtspUrl(rtspUrl)) {
    args.push('-rtsp_transport', rtspTransport);
  }

  args.push(
    '-i',
    rtspUrl,
    '-t',
    String(durationSec),
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '28',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    targetPath
  );

  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      const stderrChunks: Buffer[] = [];
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          proc.kill('SIGKILL');
          reject(
            new Error(
              `Video yozish vaqti tugadi (${timeoutMs} ms): ${maskRtspUrl(rtspUrl)}`
            )
          );
        }
      }, timeoutMs);

      proc.stderr.on('data', (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });

      proc.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`FFmpeg video yozish xatosi: ${err.message}`));
        }
      });

      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (code === 0) {
          resolve();
          return;
        }
        const stderrText = maskRtspUrl(
          Buffer.concat(stderrChunks).toString('utf-8').trim()
        );
        reject(
          new Error(
            stderrText ||
              `FFmpeg video yoza olmadi (kod: ${code}, manba: ${maskRtspUrl(rtspUrl)})`
          )
        );
      });
    });

    const buffer = await fs.readFile(targetPath);
    if (buffer.length === 0) {
      throw new Error('Yozilgan video fayl bo‘sh chiqdi');
    }

    return {
      buffer,
      outputPath: isTemp ? undefined : targetPath,
    };
  } finally {
    if (isTemp) {
      await fs.rm(targetPath, { force: true }).catch(() => undefined);
    }
  }
}

/**
 * Yozilgan MP4 videoning belgilangan soniyasidan bitta JPEG kadr ajratib oladi.
 */
export async function extractFrameFromVideo(
  videoPath: string,
  offsetSec = 1,
  ffmpegPath = 'ffmpeg'
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(offsetSec),
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-q:v',
        '2',
        '-f',
        'image2',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    proc.on('error', reject);
    proc.on('close', (code) => {
      const buf = Buffer.concat(stdoutChunks);
      if (code === 0 && buf.length > 0) {
        resolve(buf);
      } else {
        const msg = Buffer.concat(stderrChunks).toString('utf-8').trim();
        reject(new Error(msg || `Videodan kadr olib bo'lmadi (kod: ${code})`));
      }
    });
  });
}

/**
 * Harakatni aniqlash uchun yengil kulrang (grayscale) raw video oqimini ishga tushiradi.
 */
export function spawnMotionStream(options: MotionStreamOptions): {
  process: ChildProcess;
  width: number;
  height: number;
  frameSize: number;
} {
  const {
    ffmpegPath = 'ffmpeg',
    rtspUrl,
    rtspTransport = 'tcp',
    width = 160,
    height = 90,
    fps = 2,
  } = options;

  const args: string[] = ['-hide_banner', '-loglevel', 'error'];

  if (isRtspUrl(rtspUrl)) {
    args.push('-rtsp_transport', rtspTransport);
  }

  args.push(
    '-i',
    rtspUrl,
    '-an',
    '-vf',
    `fps=${fps},scale=${width}:${height},format=gray`,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    'pipe:1'
  );

  const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  return {
    process: proc,
    width,
    height,
    frameSize: width * height,
  };
}
