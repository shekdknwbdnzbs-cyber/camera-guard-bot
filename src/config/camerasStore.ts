import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CameraConfig } from '../types/camera.js';
import { slugifyCameraId } from '../utils/url.js';

const onvifSchema = z.object({
  enabled: z.boolean().default(false),
  host: z.string().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  profileToken: z.string().optional(),
});

const cameraSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  rtspUrl: z.string().min(5),
  subStreamUrl: z.string().optional(),
  rtspTransport: z.enum(['tcp', 'udp']).default('tcp'),
  motionEnabled: z.boolean().default(false),
  onvif: onvifSchema.default({ enabled: false }),
});

const camerasFileSchema = z.object({
  cameras: z.array(cameraSchema).default([]),
});

export interface CreateCameraInput {
  name: string;
  rtspUrl: string;
  subStreamUrl?: string;
  rtspTransport?: 'tcp' | 'udp';
  motionEnabled?: boolean;
  onvif?: CameraConfig['onvif'];
}

export class CamerasStore {
  private cameras: CameraConfig[] = [];
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  async load(): Promise<CameraConfig[]> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf-8');
      const parsedJson = JSON.parse(raw) as unknown;
      const validated = camerasFileSchema.parse(parsedJson);
      this.cameras = validated.cameras;
      return this.list();
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        this.cameras = [];
        await this.save();
        return [];
      }
      throw error;
    }
  }

  async save(): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    const payload = JSON.stringify({ cameras: this.cameras }, null, 2);
    await fs.writeFile(tmpPath, `${payload}\n`, 'utf-8');
    await fs.rename(tmpPath, this.filePath);
  }

  list(): CameraConfig[] {
    return this.cameras.map((cam) => ({
      ...cam,
      onvif: { ...cam.onvif },
    }));
  }

  getById(id: string): CameraConfig | undefined {
    const found = this.cameras.find((cam) => cam.id === id);
    return found ? { ...found, onvif: { ...found.onvif } } : undefined;
  }

  async add(input: CreateCameraInput): Promise<CameraConfig> {
    const existingIds = new Set(this.cameras.map((c) => c.id));
    const id = slugifyCameraId(input.name, existingIds);

    const camera: CameraConfig = {
      id,
      name: input.name.trim(),
      rtspUrl: input.rtspUrl.trim(),
      subStreamUrl: input.subStreamUrl?.trim() || undefined,
      rtspTransport: input.rtspTransport ?? 'tcp',
      motionEnabled: input.motionEnabled ?? false,
      onvif: input.onvif ? { ...input.onvif } : { enabled: false },
    };

    this.cameras.push(camera);
    await this.save();
    return { ...camera, onvif: { ...camera.onvif } };
  }

  async update(
    id: string,
    patch: Partial<Omit<CameraConfig, 'id'>>
  ): Promise<CameraConfig | undefined> {
    const idx = this.cameras.findIndex((c) => c.id === id);
    if (idx === -1) {
      return undefined;
    }
    const current = this.cameras[idx]!;
    const updated: CameraConfig = {
      ...current,
      ...patch,
      id: current.id,
      onvif: patch.onvif ? { ...current.onvif, ...patch.onvif } : { ...current.onvif },
    };
    this.cameras[idx] = updated;
    await this.save();
    return { ...updated, onvif: { ...updated.onvif } };
  }

  async remove(id: string): Promise<boolean> {
    const initialLen = this.cameras.length;
    this.cameras = this.cameras.filter((c) => c.id !== id);
    if (this.cameras.length === initialLen) {
      return false;
    }
    await this.save();
    return true;
  }
}
