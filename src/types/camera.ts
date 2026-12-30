export type RtspTransport = 'tcp' | 'udp';

export type PtzDirection =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'up_left'
  | 'up_right'
  | 'down_left'
  | 'down_right'
  | 'zoom_in'
  | 'zoom_out';

export interface OnvifConfig {
  enabled: boolean;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  profileToken?: string;
}

export interface CameraConfig {
  id: string;
  name: string;
  rtspUrl: string;
  subStreamUrl?: string;
  rtspTransport: RtspTransport;
  motionEnabled: boolean;
  onvif: OnvifConfig;
}

export interface CameraHealthStatus {
  cameraId: string;
  online: boolean;
  latencyMs: number | null;
  checkedAt: string;
  error?: string;
  onvifReachable?: boolean;
}

export interface PtzPreset {
  token: string;
  name: string;
}

export interface BoundingBox {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
}

export interface PlateDetectionResult {
  plate: string;
  formattedPlate: string;
  rawText: string;
  confidence: number;
  provider: 'platerecognizer' | 'local';
  box: BoundingBox;
  plateCropBuffer: Buffer;
  plateImagePath?: string;
  vehicleType?: string;
}

export interface PlateRecord {
  id: string;
  timestamp: string;
  cameraId: string;
  cameraName: string;
  plate: string;
  formattedPlate: string;
  confidence: number;
  provider: 'platerecognizer' | 'local';
  plateImagePath?: string;
  frameImagePath?: string;
  videoPath?: string;
}

export interface MotionEvent {
  camera: CameraConfig;
  changedPercent: number;
  timestamp: Date;
  snapshotBuffer: Buffer | null;
  videoBuffer: Buffer | null;
  videoPath?: string;
  framePath?: string;
  plateDetection?: PlateDetectionResult | null;
}

export interface HealthChangeEvent {
  camera: CameraConfig;
  previousOnline: boolean;
  currentOnline: boolean;
  error?: string;
  timestamp: Date;
}
