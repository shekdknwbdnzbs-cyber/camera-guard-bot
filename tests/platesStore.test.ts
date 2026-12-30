import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PlatesStore } from '../src/config/platesStore.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plates-store-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('PlatesStore', () => {
  it('raqamlarni JSON va CSV fayllariga yozadi va qidiradi', async () => {
    const dir = await makeTempDir();
    const store = new PlatesStore(dir);
    await store.load();

    await store.append({
      timestamp: '2026-12-30T05:00:00.000Z',
      cameraId: 'cam_gate',
      cameraName: 'Darvoza',
      plate: '01A777BC',
      formattedPlate: '01 A 777 BC',
      confidence: 0.91,
      provider: 'local',
      plateImagePath: '/tmp/plate_1.jpg',
      videoPath: '/tmp/video_1.mp4',
    });

    await store.append({
      timestamp: '2026-12-30T05:05:00.000Z',
      cameraId: 'cam_gate',
      cameraName: 'Darvoza',
      plate: '10123AAA',
      formattedPlate: '10 123 AAA',
      confidence: 0.85,
      provider: 'platerecognizer',
    });

    const recent = store.listRecent(10);
    expect(recent).toHaveLength(2);
    expect(recent[0]!.plate).toBe('10123AAA');

    const found = store.findByPlate('01 A 777');
    expect(found).toHaveLength(1);
    expect(found[0]!.formattedPlate).toBe('01 A 777 BC');

    const csv = await fs.readFile(store.getCsvPath(), 'utf-8');
    expect(csv).toContain('timestamp,cameraId,cameraName,plate,formattedPlate');
    expect(csv).toContain('01A777BC,01 A 777 BC,0.91,local');

    const reloaded = new PlatesStore(dir);
    expect(await reloaded.load()).toHaveLength(2);
  });
});
