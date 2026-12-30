import { EventEmitter } from 'node:events';
import net from 'node:net';
import type { CameraConfig, CameraHealthStatus, HealthChangeEvent } from '../types/camera.js';
import { parseRtspEndpoint } from '../utils/url.js';
import { logger } from '../utils/logger.js';

/**
 * TCP port va RTSP OPTIONS so'rovi orqali kameraning aloqada ekanligini tekshiradi.
 */
export async function probeCameraEndpoint(
  rtspUrl: string,
  timeoutMs = 3500
): Promise<{ online: boolean; latencyMs: number | null; error?: string }> {
  const endpoint = parseRtspEndpoint(rtspUrl);
  if (!endpoint) {
    return {
      online: false,
      latencyMs: null,
      error: "RTSP/HTTP manzili noto'g'ri formatda",
    };
  }

  const startedAt = Date.now();
  const isRtsp = rtspUrl.startsWith('rtsp://') || rtspUrl.startsWith('rtsps://');

  return new Promise((resolve) => {
    const socket = net.createConnection({
      host: endpoint.host,
      port: endpoint.port,
    });

    let finished = false;
    const finish = (online: boolean, error?: string) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolve({
        online,
        latencyMs: online ? Date.now() - startedAt : null,
        error,
      });
    };

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      if (!isRtsp) {
        finish(true);
        return;
      }
      // RTSP serveri jonli ekanini OPTIONS orqali tekshiramiz
      const cleanUrl = rtspUrl.replace(/\/\/[^@]+@/, '//');
      const request =
        `OPTIONS ${cleanUrl} RTSP/1.0\r\n` +
        `CSeq: 1\r\n` +
        `User-Agent: CameraGuardBot/1.0\r\n\r\n`;
      socket.write(request);
    });

    socket.on('data', (data: Buffer) => {
      const response = data.toString('utf-8');
      if (response.startsWith('RTSP/')) {
        finish(true);
      } else {
        finish(true);
      }
    });

    socket.on('timeout', () => {
      finish(false, `Ulanish vaqti tugadi (${timeoutMs} ms)`);
    });

    socket.on('error', (err: Error) => {
      finish(false, err.message);
    });
  });
}

export class HealthMonitor extends EventEmitter {
  private readonly statuses = new Map<string, CameraHealthStatus>();
  private readonly failureCounts = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private getCameras: () => CameraConfig[] = () => [];
  private readonly intervalSec: number;

  constructor(intervalSec = 60) {
    super();
    this.intervalSec = intervalSec;
  }

  start(getCameras: () => CameraConfig[]): void {
    this.getCameras = getCameras;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.intervalSec <= 0) {
      return;
    }

    // Dastlabki tekshiruvni fon rejimida tezroq boshlaymiz
    void this.checkAll().catch((err) => {
      logger.warn({ err }, 'Dastlabki kamera holati tekshiruvida xato');
    });

    this.timer = setInterval(() => {
      void this.checkAll().catch((err) => {
        logger.warn({ err }, 'Fon rejimida kamera holati tekshiruvida xato');
      });
    }, this.intervalSec * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getCachedStatus(cameraId: string): CameraHealthStatus | undefined {
    return this.statuses.get(cameraId);
  }

  async checkCamera(camera: CameraConfig): Promise<CameraHealthStatus> {
    const previous = this.statuses.get(camera.id);
    const probe = await probeCameraEndpoint(camera.rtspUrl);

    let effectiveOnline = probe.online;
    if (!probe.online) {
      const fails = (this.failureCounts.get(camera.id) ?? 0) + 1;
      this.failureCounts.set(camera.id, fails);
      // Oldin online bo'lgan bo'lsa, 1 marta tasodifiy uzilishda darhol offline xabari bermaymiz
      if (previous?.online && fails < 2) {
        effectiveOnline = true;
      }
    } else {
      this.failureCounts.set(camera.id, 0);
    }

    const status: CameraHealthStatus = {
      cameraId: camera.id,
      online: probe.online,
      latencyMs: probe.latencyMs,
      checkedAt: new Date().toISOString(),
      error: probe.error,
    };

    if (previous && previous.online !== effectiveOnline) {
      const event: HealthChangeEvent = {
        camera,
        previousOnline: previous.online,
        currentOnline: effectiveOnline,
        error: probe.error,
        timestamp: new Date(),
      };
      this.emit('statusChange', event);
    }

    // Agar ikkinchi marta ham yiqilmasa, cached statusni haqiqiy qiymat bilan yangilaymiz
    this.statuses.set(camera.id, {
      ...status,
      online: effectiveOnline,
    });

    return status;
  }

  async checkAll(camerasOverride?: CameraConfig[]): Promise<CameraHealthStatus[]> {
    const cameras = camerasOverride ?? this.getCameras();
    const results = await Promise.all(cameras.map((cam) => this.checkCamera(cam)));
    return results;
  }
}
