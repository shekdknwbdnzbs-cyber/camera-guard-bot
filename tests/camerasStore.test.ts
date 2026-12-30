import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CamerasStore } from '../src/config/camerasStore.js';
import { maskRtspUrl, parseRtspEndpoint } from '../src/utils/url.js';

const tempDirs: string[] = [];

async function makeTempFile(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-bot-test-'));
  tempDirs.push(dir);
  return path.join(dir, 'cameras.json');
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('CamerasStore & URL helpers', () => {
  it("mavjud bo'lmagan fayl uchun bo'sh ro'yxat yaratadi va saqlaydi", async () => {
    const filePath = await makeTempFile();
    const store = new CamerasStore(filePath);
    const list = await store.load();
    expect(list).toEqual([]);

    const fileExists = await fs
      .access(filePath)
      .then(() => true)
      .catch(() => false);
    expect(fileExists).toBe(true);
  });

  it("kamera qo'shish, yangilash va o'chirishni diskka saqlaydi", async () => {
    const filePath = await makeTempFile();
    const store = new CamerasStore(filePath);
    await store.load();

    const cam1 = await store.add({
      name: 'Kirish eshigi',
      rtspUrl: 'rtsp://admin:secret123@192.168.1.10:554/stream1',
    });
    const cam2 = await store.add({
      name: 'Kirish eshigi',
      rtspUrl: 'rtsp://admin:secret123@192.168.1.11:554/stream1',
    });

    expect(cam1.id).toBe('cam_kirish_eshigi');
    expect(cam2.id).toBe('cam_kirish_eshigi_2');

    const updated = await store.update(cam1.id, { motionEnabled: true });
    expect(updated?.motionEnabled).toBe(true);

    // Yangi instance bilan qayta o'qib tekshiramiz
    const reloaded = new CamerasStore(filePath);
    const loadedList = await reloaded.load();
    expect(loadedList).toHaveLength(2);
    expect(loadedList.find((c) => c.id === cam1.id)?.motionEnabled).toBe(true);

    const removed = await reloaded.remove(cam2.id);
    expect(removed).toBe(true);
    expect(reloaded.list()).toHaveLength(1);
  });

  it('RTSP URL parollarini yashiradi va host/portni ajratadi', () => {
    const masked = maskRtspUrl('rtsp://admin:MyPass!99@192.168.1.50:554/h264');
    expect(masked).not.toContain('MyPass!99');
    expect(masked).toContain('***');
    expect(masked).toContain('192.168.1.50:554');

    expect(parseRtspEndpoint('rtsp://admin:pass@10.0.0.5/live')).toEqual({
      host: '10.0.0.5',
      port: 554,
    });
    expect(parseRtspEndpoint('rtsp://10.0.0.5:8554/live')).toEqual({
      host: '10.0.0.5',
      port: 8554,
    });
  });
});
