import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  AnprService,
  cropAndAnnotatePlate,
  findPlateCandidates,
  normalizePlateText,
} from '../src/services/anprService.js';

describe('ANPR service & Uzbekistan plate normalization', () => {
  it("O'zbekiston shaxsiy va yuridik avtomobil raqamlarini to'g'ri formatlaydi", () => {
    expect(normalizePlateText('01A777BC')).toEqual({
      plate: '01A777BC',
      formattedPlate: '01 A 777 BC',
      isUzFormat: true,
    });

    expect(normalizePlateText('01 123 ABC')).toEqual({
      plate: '01123ABC',
      formattedPlate: '01 123 ABC',
      isUzFormat: true,
    });

    // OCR chalkashuvlarini tuzatish: O->0, I->1, 8->B
    expect(normalizePlateText('O1A7I78C')).toEqual({
      plate: '01A717BC',
      formattedPlate: '01 A 717 BC',
      isUzFormat: true,
    });

    expect(normalizePlateText('short')).toBeNull();
  });

  it("sintetik tasvirdan raqam sohasini topadi va alohida rasmga kesib yozadi", async () => {
    // 800x450 kulrang fon ustiga oq rangli "01 A 777 BC" avtomobil raqami chizamiz
    const sceneSvg = Buffer.from(`
      <svg width="800" height="450" xmlns="http://www.w3.org/2000/svg">
        <rect width="800" height="450" fill="#4B5563"/>
        <rect x="270" y="250" width="260" height="60" rx="6" fill="#F9FAFB" stroke="#111827" stroke-width="3"/>
        <text x="400" y="292" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="36" font-weight="bold" fill="#111827">01A777BC</text>
      </svg>
    `);

    const sceneJpeg = await sharp(sceneSvg).jpeg({ quality: 95 }).toBuffer();
    const candidates = await findPlateCandidates(sceneJpeg, 4);

    expect(candidates.length).toBeGreaterThan(0);
    // Kamida bitta nomzod raqam markazi (x=400, y=280) bilan kesishishi kerak
    const hitsPlate = candidates.some(
      (b) => b.xmin <= 420 && b.xmax >= 380 && b.ymin <= 290 && b.ymax >= 270
    );
    expect(hitsPlate).toBe(true);

    const plateCrop = await cropAndAnnotatePlate(
      sceneJpeg,
      { xmin: 270, ymin: 250, xmax: 530, ymax: 310 },
      '01 A 777 BC'
    );

    const cropMeta = await sharp(plateCrop).metadata();
    expect(cropMeta.format).toBe('jpeg');
    expect(cropMeta.width).toBeGreaterThanOrEqual(460);
    expect(cropMeta.height).toBeGreaterThan(100);
  });

  it('Tesseract OCR orqali lokal rejimda raqamni o‘qiydi va alohida rasm qaytaradi', async () => {
    const plateSvg = Buffer.from(`
      <svg width="640" height="220" xmlns="http://www.w3.org/2000/svg">
        <rect width="640" height="220" fill="#374151"/>
        <rect x="120" y="65" width="400" height="90" rx="8" fill="#FFFFFF" stroke="#000000" stroke-width="4"/>
        <text x="320" y="128" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="56" font-weight="bold" fill="#000000">01A777BC</text>
      </svg>
    `);

    const jpegBuffer = await sharp(plateSvg).jpeg({ quality: 96 }).toBuffer();
    const anpr = new AnprService({ enabled: true, provider: 'local' });

    try {
      const result = await anpr.detectPlate(jpegBuffer);
      expect(result).not.toBeNull();
      expect(result?.plate).toBe('01A777BC');
      expect(result?.formattedPlate).toBe('01 A 777 BC');
      expect(result?.plateCropBuffer[0]).toBe(0xff);
      expect(result?.plateCropBuffer[1]).toBe(0xd8);
    } finally {
      await anpr.close();
    }
  }, 30000);
});
