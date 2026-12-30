/**
 * RTSP/HTTP URL ichidagi parollarni log va xabarlarda yashirish uchun yordamchi funksiya.
 */
export function maskRtspUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) {
      parsed.password = '***';
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/\/\/([^:@]+):([^@]+)@/g, '//$1:***@');
  }
}

/**
 * RTSP URL dan host va portni ajratib oladi.
 */
export function parseRtspEndpoint(rawUrl: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname) {
      return null;
    }
    const defaultPort = parsed.protocol === 'rtsps:' ? 322 : parsed.protocol === 'http:' ? 80 : 554;
    const port = parsed.port ? Number(parsed.port) : defaultPort;
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      return null;
    }
    return { host: parsed.hostname, port };
  } catch {
    return null;
  }
}

/**
 * Kamera nomidan xavfsiz qisqa ID yaratadi.
 */
export function slugifyCameraId(name: string, existingIds: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'cam';

  let candidate = base.startsWith('cam_') ? base : `cam_${base}`;
  let counter = 2;
  while (existingIds.has(candidate)) {
    candidate = `${base.startsWith('cam_') ? base : `cam_${base}`}_${counter}`;
    counter += 1;
  }
  return candidate;
}
