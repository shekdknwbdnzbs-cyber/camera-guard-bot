import crypto from 'node:crypto';
import type { CameraConfig, PtzDirection, PtzPreset } from '../types/camera.js';
import { parseRtspEndpoint } from '../utils/url.js';

export interface OnvifDeviceInfo {
  manufacturer?: string;
  model?: string;
  firmwareVersion?: string;
  serialNumber?: string;
}

interface ResolvedEndpoints {
  deviceUrl: string;
  mediaUrl: string;
  ptzUrl: string;
  profileToken: string;
}

const PTZ_VECTORS: Record<PtzDirection, { x: number; y: number; z: number }> = {
  up: { x: 0, y: 1, z: 0 },
  down: { x: 0, y: -1, z: 0 },
  left: { x: -1, y: 0, z: 0 },
  right: { x: 1, y: 0, z: 0 },
  up_left: { x: -0.8, y: 0.8, z: 0 },
  up_right: { x: 0.8, y: 0.8, z: 0 },
  down_left: { x: -0.8, y: -0.8, z: 0 },
  down_right: { x: 0.8, y: -0.8, z: 0 },
  zoom_in: { x: 0, y: 0, z: 1 },
  zoom_out: { x: 0, y: 0, z: -1 },
};

/**
 * ONVIF WS-Security UsernameToken PasswordDigest sarlavhasini yaratadi.
 */
export function buildWsSecurityHeader(
  username?: string,
  password?: string,
  now: Date = new Date()
): string {
  if (!username) {
    return '';
  }

  const nonceBytes = crypto.randomBytes(16);
  const created = now.toISOString();
  const digest = crypto
    .createHash('sha1')
    .update(
      Buffer.concat([
        nonceBytes,
        Buffer.from(created, 'utf-8'),
        Buffer.from(password ?? '', 'utf-8'),
      ])
    )
    .digest('base64');

  const nonceBase64 = nonceBytes.toString('base64');

  return `<s:Header>
    <Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <UsernameToken>
        <Username>${escapeXml(username)}</Username>
        <Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>
        <Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonceBase64}</Nonce>
        <Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>
      </UsernameToken>
    </Security>
  </s:Header>`;
}

export function buildSoapEnvelope(bodyXml: string, username?: string, password?: string): string {
  const header = buildWsSecurityHeader(username, password);
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
            xmlns:tds="http://www.onvif.org/ver10/device/wsdl"
            xmlns:trt="http://www.onvif.org/ver10/media/wsdl"
            xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"
            xmlns:tt="http://www.onvif.org/ver10/schema">
  ${header}
  <s:Body>
    ${bodyXml}
  </s:Body>
</s:Envelope>`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function extractTagValue(xml: string, localTagName: string): string | undefined {
  const regex = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${localTagName}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localTagName}>`,
    'i'
  );
  const match = regex.exec(xml);
  return match?.[1]?.trim();
}

export function parseCapabilitiesXml(xml: string, baseOrigin: string): {
  mediaUrl: string;
  ptzUrl: string;
} {
  const mediaSection = /<(?:[a-z0-9_-]+:)?Media[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?Media>/i.exec(xml)?.[1] ?? '';
  const ptzSection = /<(?:[a-z0-9_-]+:)?PTZ[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?PTZ>/i.exec(xml)?.[1] ?? '';

  const rawMedia = extractTagValue(mediaSection, 'XAddr');
  const rawPtz = extractTagValue(ptzSection, 'XAddr');

  return {
    mediaUrl: resolveServiceUrl(rawMedia, `${baseOrigin}/onvif/media_service`),
    ptzUrl: resolveServiceUrl(rawPtz, `${baseOrigin}/onvif/ptz_service`),
  };
}

export function parseProfilesXml(xml: string): string[] {
  const tokens: string[] = [];
  const regex = /<(?:[a-z0-9_-]+:)?Profiles\b[^>]*\btoken="([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    if (match[1]) {
      tokens.push(match[1]);
    }
  }
  return tokens;
}

export function parsePresetsXml(xml: string): PtzPreset[] {
  const presets: PtzPreset[] = [];
  const regex =
    /<(?:[a-z0-9_-]+:)?Preset\b[^>]*\btoken="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?Preset>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const token = match[1];
    const inner = match[2] ?? '';
    if (!token) continue;
    const name = extractTagValue(inner, 'Name') || `Preset ${token}`;
    presets.push({ token, name });
  }
  return presets;
}

function resolveServiceUrl(rawUrl: string | undefined, fallback: string): string {
  if (!rawUrl) return fallback;
  try {
    const parsed = new URL(rawUrl);
    return parsed.toString();
  } catch {
    return fallback;
  }
}

export type FetchLike = typeof fetch;

export class OnvifClient {
  private readonly cache = new Map<string, ResolvedEndpoints>();
  private readonly fetchImpl: FetchLike;
  private readonly requestTimeoutMs: number;

  constructor(fetchImpl: FetchLike = fetch, requestTimeoutMs = 6000) {
    this.fetchImpl = fetchImpl;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  invalidateCache(cameraId: string): void {
    this.cache.delete(cameraId);
  }

  private getConnectionDetails(camera: CameraConfig): {
    baseOrigin: string;
    deviceUrl: string;
    username?: string;
    password?: string;
  } {
    if (!camera.onvif?.enabled) {
      throw new Error(`"${camera.name}" kamerasi uchun ONVIF yoqilmagan.`);
    }

    const endpoint = parseRtspEndpoint(camera.rtspUrl);
    const host = camera.onvif.host || endpoint?.host;
    if (!host) {
      throw new Error(`"${camera.name}" uchun ONVIF host aniqlanmadi.`);
    }

    const port = camera.onvif.port ?? 80;
    const baseOrigin = `http://${host}:${port}`;
    return {
      baseOrigin,
      deviceUrl: `${baseOrigin}/onvif/device_service`,
      username: camera.onvif.username,
      password: camera.onvif.password,
    };
  }

  private async soapRequest(
    url: string,
    bodyXml: string,
    username?: string,
    password?: string
  ): Promise<string> {
    const envelope = buildSoapEnvelope(bodyXml, username, password);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

    try {
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/soap+xml; charset=utf-8',
        },
        body: envelope,
        signal: controller.signal,
      });

      const text = await res.text();
      if (!res.ok) {
        const fault = extractTagValue(text, 'Text') || extractTagValue(text, 'faultstring');
        throw new Error(
          `ONVIF HTTP ${res.status}${fault ? `: ${fault}` : ''}`
        );
      }

      const fault = extractTagValue(text, 'Text') || extractTagValue(text, 'faultstring');
      if (/<(?:[a-z0-9_-]+:)?Fault\b/i.test(text)) {
        throw new Error(`ONVIF SOAP xatosi: ${fault || "Noma'lum xato"}`);
      }

      return text;
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveEndpoints(camera: CameraConfig): Promise<ResolvedEndpoints> {
    const cached = this.cache.get(camera.id);
    if (cached) {
      return cached;
    }

    const { baseOrigin, deviceUrl, username, password } = this.getConnectionDetails(camera);

    const capXml = await this.soapRequest(
      deviceUrl,
      `<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>`,
      username,
      password
    );
    const { mediaUrl, ptzUrl } = parseCapabilitiesXml(capXml, baseOrigin);

    let profileToken = camera.onvif.profileToken?.trim() || '';
    if (!profileToken) {
      const profilesXml = await this.soapRequest(
        mediaUrl,
        `<trt:GetProfiles/>`,
        username,
        password
      );
      const tokens = parseProfilesXml(profilesXml);
      if (tokens.length === 0) {
        throw new Error('ONVIF media profili topilmadi');
      }
      profileToken = tokens[0]!;
    }

    const resolved: ResolvedEndpoints = {
      deviceUrl,
      mediaUrl,
      ptzUrl,
      profileToken,
    };
    this.cache.set(camera.id, resolved);
    return resolved;
  }

  async getDeviceInformation(camera: CameraConfig): Promise<OnvifDeviceInfo> {
    const { deviceUrl, username, password } = this.getConnectionDetails(camera);
    const xml = await this.soapRequest(
      deviceUrl,
      `<tds:GetDeviceInformation/>`,
      username,
      password
    );

    return {
      manufacturer: extractTagValue(xml, 'Manufacturer'),
      model: extractTagValue(xml, 'Model'),
      firmwareVersion: extractTagValue(xml, 'FirmwareVersion'),
      serialNumber: extractTagValue(xml, 'SerialNumber'),
    };
  }

  async stepMove(
    camera: CameraConfig,
    direction: PtzDirection,
    speed = 0.5,
    durationMs = 450
  ): Promise<void> {
    const endpoints = await this.resolveEndpoints(camera);
    const { username, password } = this.getConnectionDetails(camera);
    const vec = PTZ_VECTORS[direction];

    const clampedSpeed = Math.max(0.1, Math.min(1, speed));
    const panX = (vec.x * clampedSpeed).toFixed(2);
    const tiltY = (vec.y * clampedSpeed).toFixed(2);
    const zoomZ = (vec.z * clampedSpeed).toFixed(2);

    const moveBody = `<tptz:ContinuousMove>
      <tptz:ProfileToken>${escapeXml(endpoints.profileToken)}</tptz:ProfileToken>
      <tptz:Velocity>
        <tt:PanTilt x="${panX}" y="${tiltY}" space="http://www.onvif.org/ver10/tptz/PanTiltSpaces/VelocityGenericSpace"/>
        <tt:Zoom x="${zoomZ}" space="http://www.onvif.org/ver10/tptz/ZoomSpaces/VelocityGenericSpace"/>
      </tptz:Velocity>
    </tptz:ContinuousMove>`;

    await this.soapRequest(endpoints.ptzUrl, moveBody, username, password);

    await new Promise((resolve) => setTimeout(resolve, durationMs));
    await this.stop(camera);
  }

  async stop(camera: CameraConfig): Promise<void> {
    const endpoints = await this.resolveEndpoints(camera);
    const { username, password } = this.getConnectionDetails(camera);
    const stopBody = `<tptz:Stop>
      <tptz:ProfileToken>${escapeXml(endpoints.profileToken)}</tptz:ProfileToken>
      <tptz:PanTilt>true</tptz:PanTilt>
      <tptz:Zoom>true</tptz:Zoom>
    </tptz:Stop>`;
    await this.soapRequest(endpoints.ptzUrl, stopBody, username, password);
  }

  async gotoHomePosition(camera: CameraConfig): Promise<void> {
    const endpoints = await this.resolveEndpoints(camera);
    const { username, password } = this.getConnectionDetails(camera);
    const body = `<tptz:GotoHomePosition>
      <tptz:ProfileToken>${escapeXml(endpoints.profileToken)}</tptz:ProfileToken>
    </tptz:GotoHomePosition>`;
    await this.soapRequest(endpoints.ptzUrl, body, username, password);
  }

  async getPresets(camera: CameraConfig): Promise<PtzPreset[]> {
    const endpoints = await this.resolveEndpoints(camera);
    const { username, password } = this.getConnectionDetails(camera);
    const body = `<tptz:GetPresets>
      <tptz:ProfileToken>${escapeXml(endpoints.profileToken)}</tptz:ProfileToken>
    </tptz:GetPresets>`;
    const xml = await this.soapRequest(endpoints.ptzUrl, body, username, password);
    return parsePresetsXml(xml);
  }

  async gotoPreset(camera: CameraConfig, presetToken: string): Promise<void> {
    const endpoints = await this.resolveEndpoints(camera);
    const { username, password } = this.getConnectionDetails(camera);
    const body = `<tptz:GotoPreset>
      <tptz:ProfileToken>${escapeXml(endpoints.profileToken)}</tptz:ProfileToken>
      <tptz:PresetToken>${escapeXml(presetToken)}</tptz:PresetToken>
    </tptz:GotoPreset>`;
    await this.soapRequest(endpoints.ptzUrl, body, username, password);
  }
}
