import { describe, expect, it, vi } from 'vitest';
import {
  OnvifClient,
  buildWsSecurityHeader,
  parseCapabilitiesXml,
  parsePresetsXml,
  parseProfilesXml,
} from '../src/services/onvifService.js';
import type { CameraConfig } from '../src/types/camera.js';

describe('ONVIF SOAP client & XML parsers', () => {
  it('WS-Security UsernameToken sarlavhasini yaratadi', () => {
    const header = buildWsSecurityHeader(
      'admin',
      '12345',
      new Date('2026-01-01T00:00:00.000Z')
    );
    expect(header).toContain('<Username>admin</Username>');
    expect(header).toContain('PasswordDigest');
    expect(header).toContain('2026-01-01T00:00:00.000Z');
  });

  it('GetCapabilities, GetProfiles va GetPresets XML javoblarini parse qiladi', () => {
    const capXml = `
      <s:Envelope><s:Body><tds:GetCapabilitiesResponse><tds:Capabilities>
        <tt:Media><tt:XAddr>http://192.168.1.50:80/onvif/Media</tt:XAddr></tt:Media>
        <tt:PTZ><tt:XAddr>http://192.168.1.50:80/onvif/PTZ</tt:XAddr></tt:PTZ>
      </tds:Capabilities></tds:GetCapabilitiesResponse></s:Body></s:Envelope>
    `;
    expect(parseCapabilitiesXml(capXml, 'http://192.168.1.50:80')).toEqual({
      mediaUrl: 'http://192.168.1.50/onvif/Media',
      ptzUrl: 'http://192.168.1.50/onvif/PTZ',
    });

    const profilesXml = `
      <trt:GetProfilesResponse>
        <trt:Profiles token="Profile_1"><tt:Name>MainStream</tt:Name></trt:Profiles>
        <trt:Profiles token="Profile_2"><tt:Name>SubStream</tt:Name></trt:Profiles>
      </trt:GetProfilesResponse>
    `;
    expect(parseProfilesXml(profilesXml)).toEqual(['Profile_1', 'Profile_2']);

    const presetsXml = `
      <tptz:GetPresetsResponse>
        <tptz:Preset token="1"><tt:Name>Darvoza</tt:Name></tptz:Preset>
        <tptz:Preset token="2"><tt:Name>Hovli</tt:Name></tptz:Preset>
      </tptz:GetPresetsResponse>
    `;
    expect(parsePresetsXml(presetsXml)).toEqual([
      { token: '1', name: 'Darvoza' },
      { token: '2', name: 'Hovli' },
    ]);
  });

  it('stepMove ContinuousMove va Stop SOAP so‘rovlarini yuboradi', async () => {
    const calls: Array<{ url: string; body: string }> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      calls.push({ url, body });

      if (body.includes('GetCapabilities')) {
        return new Response(
          `<s:Envelope><s:Body><tds:GetCapabilitiesResponse><tds:Capabilities>
            <tt:Media><tt:XAddr>http://192.168.1.50:80/onvif/media</tt:XAddr></tt:Media>
            <tt:PTZ><tt:XAddr>http://192.168.1.50:80/onvif/ptz</tt:XAddr></tt:PTZ>
          </tds:Capabilities></tds:GetCapabilitiesResponse></s:Body></s:Envelope>`,
          { status: 200 }
        );
      }

      if (body.includes('GetProfiles')) {
        return new Response(
          `<s:Envelope><s:Body><trt:GetProfilesResponse>
            <trt:Profiles token="prof_main"/>
          </trt:GetProfilesResponse></s:Body></s:Envelope>`,
          { status: 200 }
        );
      }

      return new Response(`<s:Envelope><s:Body><tptz:Ok/></s:Body></s:Envelope>`, {
        status: 200,
      });
    });

    const client = new OnvifClient(mockFetch as unknown as typeof fetch, 3000);
    const cam: CameraConfig = {
      id: 'cam_1',
      name: 'Test PTZ',
      rtspUrl: 'rtsp://admin:pass@192.168.1.50:554/stream',
      rtspTransport: 'tcp',
      motionEnabled: false,
      onvif: {
        enabled: true,
        host: '192.168.1.50',
        port: 80,
        username: 'admin',
        password: 'pass',
      },
    };

    await client.stepMove(cam, 'right', 0.6, 10);

    expect(calls).toHaveLength(4);
    expect(calls[0]!.url).toBe('http://192.168.1.50:80/onvif/device_service');
    expect(calls[1]!.url).toBe('http://192.168.1.50/onvif/media');
    expect(calls[2]!.url).toBe('http://192.168.1.50/onvif/ptz');
    expect(calls[2]!.body).toContain('<tptz:ContinuousMove>');
    expect(calls[2]!.body).toContain('<tptz:ProfileToken>prof_main</tptz:ProfileToken>');
    expect(calls[3]!.body).toContain('<tptz:Stop>');
  });
});
