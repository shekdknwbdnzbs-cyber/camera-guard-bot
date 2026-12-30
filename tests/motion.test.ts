import { describe, expect, it } from 'vitest';
import { computeMotionScore } from '../src/services/motionService.js';

describe('computeMotionScore', () => {
  it('bir xil kadrlar uchun 0% qaytaradi', () => {
    const frameA = Buffer.alloc(160 * 90, 100);
    const frameB = Buffer.alloc(160 * 90, 100);

    const result = computeMotionScore(frameA, frameB, 25);
    expect(result.changedPixels).toBe(0);
    expect(result.changedPercent).toBe(0);
    expect(result.totalPixels).toBe(14400);
  });

  it("shovqin chegaradan (threshold) kichik bo'lsa harakat deb hisoblamaydi", () => {
    const frameA = Buffer.alloc(1000, 120);
    const frameB = Buffer.alloc(1000, 130); // farq = 10 < 25

    const result = computeMotionScore(frameA, frameB, 25);
    expect(result.changedPixels).toBe(0);
    expect(result.changedPercent).toBe(0);
  });

  it("yetarli piksellar o'zgarganda to'g'ri foizni hisoblaydi", () => {
    const frameA = Buffer.alloc(1000, 50);
    const frameB = Buffer.alloc(1000, 50);

    // 100 ta pikselni 50 -> 150 ga o'zgartiramiz (10%)
    for (let i = 0; i < 100; i++) {
      frameB[i] = 150;
    }

    const result = computeMotionScore(frameA, frameB, 25);
    expect(result.changedPixels).toBe(100);
    expect(result.changedPercent).toBe(10);
  });

  it("bo'sh buferlar uchun xatosiz 0 qaytaradi", () => {
    const result = computeMotionScore(Buffer.alloc(0), Buffer.alloc(0), 25);
    expect(result).toEqual({
      changedPixels: 0,
      totalPixels: 0,
      changedPercent: 0,
    });
  });
});
