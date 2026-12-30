import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkFfmpegAvailable,
  extractFrameFromVideo,
  recordVideoClip,
} from '../src/services/ffmpegService.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('FFmpeg service integration', () => {
  it('FFmpeg o‘rnatilganligini tekshiradi', async () => {
    const version = await checkFfmpegAvailable('ffmpeg');
    expect(version.toLowerCase()).toContain('ffmpeg');
  });

  it('virtual test video manbasidan haqiqiy JPEG kadr ola oladi', async () => {
    const jpegBuffer = await new Promise<Buffer>((resolve, reject) => {
      const proc = spawn('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x240:rate=5',
        '-frames:v',
        '1',
        '-q:v',
        '2',
        '-f',
        'image2',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ]);

      const chunks: Buffer[] = [];
      proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) {
          resolve(Buffer.concat(chunks));
        } else {
          reject(new Error(`FFmpeg code ${code}`));
        }
      });
    });

    expect(jpegBuffer.length).toBeGreaterThan(1000);
    expect(jpegBuffer[0]).toBe(0xff);
    expect(jpegBuffer[1]).toBe(0xd8);
    expect(jpegBuffer[2]).toBe(0xff);
  });

  it('virtual manbadan MP4 video yozadi va undan kadr ajratib oladi', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ffmpeg-clip-test-'));
    tempDirs.push(dir);
    const outPath = path.join(dir, 'clip.mp4');

    const { buffer, outputPath } = await recordVideoClip({
      ffmpegPath: 'ffmpeg',
      rtspUrl: 'testsrc=size=320x240:rate=10',
      inputFormat: 'lavfi',
      durationSec: 2,
      outputPath: outPath,
    });

    expect(outputPath).toBe(outPath);
    expect(buffer.length).toBeGreaterThan(2000);
    // MP4 ftyp box
    expect(buffer.toString('ascii', 4, 8)).toBe('ftyp');

    const frame = await extractFrameFromVideo(outPath, 1, 'ffmpeg');
    expect(frame[0]).toBe(0xff);
    expect(frame[1]).toBe(0xd8);
  });
});
