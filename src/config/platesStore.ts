import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PlateRecord } from '../types/camera.js';

const plateRecordSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  cameraId: z.string(),
  cameraName: z.string(),
  plate: z.string(),
  formattedPlate: z.string(),
  confidence: z.number(),
  provider: z.enum(['platerecognizer', 'local']),
  plateImagePath: z.string().optional(),
  frameImagePath: z.string().optional(),
  videoPath: z.string().optional(),
});

const platesFileSchema = z.object({
  records: z.array(plateRecordSchema).default([]),
});

function escapeCsvCell(value: string | number | undefined): string {
  if (value === undefined || value === null) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export class PlatesStore {
  private records: PlateRecord[] = [];
  private readonly jsonPath: string;
  private readonly csvPath: string;
  private readonly maxRecords: number;

  constructor(dataDir: string, maxRecords = 1000) {
    const resolvedDir = path.resolve(dataDir);
    this.jsonPath = path.join(resolvedDir, 'plates_log.json');
    this.csvPath = path.join(resolvedDir, 'plates.csv');
    this.maxRecords = maxRecords;
  }

  getCsvPath(): string {
    return this.csvPath;
  }

  getJsonPath(): string {
    return this.jsonPath;
  }

  async load(): Promise<PlateRecord[]> {
    try {
      const raw = await fs.readFile(this.jsonPath, 'utf-8');
      const parsed = platesFileSchema.parse(JSON.parse(raw));
      this.records = parsed.records;
      return this.listRecent(this.maxRecords);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        this.records = [];
        await this.ensureInitialized();
        return [];
      }
      throw error;
    }
  }

  private async ensureInitialized(): Promise<void> {
    await fs.mkdir(path.dirname(this.jsonPath), { recursive: true });
    await this.saveJson();
    try {
      await fs.access(this.csvPath);
    } catch {
      const header =
        'timestamp,cameraId,cameraName,plate,formattedPlate,confidence,provider,plateImagePath,frameImagePath,videoPath\n';
      await fs.writeFile(this.csvPath, header, 'utf-8');
    }
  }

  private async saveJson(): Promise<void> {
    const tmpPath = `${this.jsonPath}.tmp`;
    await fs.writeFile(
      tmpPath,
      `${JSON.stringify({ records: this.records }, null, 2)}\n`,
      'utf-8'
    );
    await fs.rename(tmpPath, this.jsonPath);
  }

  async append(input: Omit<PlateRecord, 'id'>): Promise<PlateRecord> {
    await fs.mkdir(path.dirname(this.jsonPath), { recursive: true });

    const record: PlateRecord = {
      id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ...input,
    };

    this.records.push(record);
    if (this.records.length > this.maxRecords) {
      this.records = this.records.slice(-this.maxRecords);
    }

    await this.saveJson();

    const csvExists = await fs
      .access(this.csvPath)
      .then(() => true)
      .catch(() => false);
    if (!csvExists) {
      await fs.writeFile(
        this.csvPath,
        'timestamp,cameraId,cameraName,plate,formattedPlate,confidence,provider,plateImagePath,frameImagePath,videoPath\n',
        'utf-8'
      );
    }

    const row =
      [
        escapeCsvCell(record.timestamp),
        escapeCsvCell(record.cameraId),
        escapeCsvCell(record.cameraName),
        escapeCsvCell(record.plate),
        escapeCsvCell(record.formattedPlate),
        escapeCsvCell(record.confidence),
        escapeCsvCell(record.provider),
        escapeCsvCell(record.plateImagePath),
        escapeCsvCell(record.frameImagePath),
        escapeCsvCell(record.videoPath),
      ].join(',') + '\n';

    await fs.appendFile(this.csvPath, row, 'utf-8');
    return record;
  }

  listRecent(limit = 15): PlateRecord[] {
    return this.records.slice(-limit).reverse();
  }

  findByPlate(query: string): PlateRecord[] {
    const clean = query.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!clean) return [];
    return this.records
      .filter((r) => r.plate.includes(clean))
      .slice(-20)
      .reverse();
  }
}
