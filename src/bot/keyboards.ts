import { InlineKeyboard } from 'grammy';
import type { CameraConfig, CameraHealthStatus, PtzPreset } from '../types/camera.js';

export function mainMenuKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text('📷 Kameralar', 'menu:cameras')
    .text('📸 Barchasidan rasm', 'menu:snap_all')
    .row()
    .text('📡 Holat (Status)', 'menu:status')
    .text('🛡 Harakat nazorati', 'menu:guard')
    .row()
    .text('🚘 Raqamlar tarixi', 'menu:plates')
    .text("➕ Kamera qo'shish", 'menu:add_cam');
}

export function camerasListKeyboard(
  cameras: CameraConfig[],
  getStatus: (id: string) => CameraHealthStatus | undefined
): InlineKeyboard {
  const kb = new InlineKeyboard();

  for (const cam of cameras) {
    const st = getStatus(cam.id);
    const statusDot = st === undefined ? '⚪️' : st.online ? '🟢' : '🔴';
    const motionBadge = cam.motionEnabled ? ' 🚨' : '';
    const ptzBadge = cam.onvif.enabled ? ' 🕹' : '';
    kb.text(`${statusDot} ${cam.name}${motionBadge}${ptzBadge}`, `cam:open:${cam.id}`).row();
  }

  kb.text("➕ Yangi kamera", 'menu:add_cam')
    .text('⬅️ Bosh menyu', 'menu:home');
  return kb;
}

export function cameraPanelKeyboard(cam: CameraConfig): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text('📸 Rasm olish', `cam:snap:${cam.id}`)
    .text('🎬 Video yozish', `cam:clip:${cam.id}`)
    .row()
    .text('🚘 Raqam aniqlash', `cam:anpr:${cam.id}`)
    .text('📡 Holatni tekshirish', `cam:check:${cam.id}`)
    .row();

  if (cam.onvif.enabled) {
    kb.text('🕹 PTZ Boshqaruv', `cam:ptz:${cam.id}`);
  }

  const motionLabel = cam.motionEnabled
    ? "🚨 Harakat: Yoqilgan (O'chirish)"
    : '🔕 Harakat: O‘chiq (Yoqish)';
  kb.text(motionLabel, `cam:motion:${cam.id}`).row();

  kb.text("🗑 O'chirish", `cam:del_ask:${cam.id}`)
    .text('⬅️ Kameralar', 'menu:cameras');

  return kb;
}

export function confirmDeleteKeyboard(cameraId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("✅ Ha, o'chirilsin", `cam:del_yes:${cameraId}`)
    .text('❌ Bekor qilish', `cam:open:${cameraId}`);
}

export function ptzKeyboard(cameraId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('↖️', `ptz:${cameraId}:up_left`)
    .text('⬆️', `ptz:${cameraId}:up`)
    .text('↗️', `ptz:${cameraId}:up_right`)
    .row()
    .text('⬅️', `ptz:${cameraId}:left`)
    .text('🏠 Home', `ptz:${cameraId}:home`)
    .text('➡️', `ptz:${cameraId}:right`)
    .row()
    .text('↙️', `ptz:${cameraId}:down_left`)
    .text('⬇️', `ptz:${cameraId}:down`)
    .text('↘️', `ptz:${cameraId}:down_right`)
    .row()
    .text('🔍 +', `ptz:${cameraId}:zoom_in`)
    .text('⏹ Stop', `ptz:${cameraId}:stop`)
    .text('🔍 -', `ptz:${cameraId}:zoom_out`)
    .row()
    .text('📸 Yangi rasm', `ptz:${cameraId}:snap`)
    .text('📌 Presetlar', `ptz:${cameraId}:presets`)
    .row()
    .text('⬅️ Kamera paneli', `cam:open:${cameraId}`);
}

export function presetsKeyboard(cameraId: string, presets: PtzPreset[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (let i = 0; i < presets.length; i += 2) {
    const p1 = presets[i]!;
    kb.text(`📌 ${p1.name}`, `ptz:${cameraId}:preset:${p1.token}`);
    const p2 = presets[i + 1];
    if (p2) {
      kb.text(`📌 ${p2.name}`, `ptz:${cameraId}:preset:${p2.token}`);
    }
    kb.row();
  }
  kb.text('⬅️ PTZ panel', `cam:ptz:${cameraId}`);
  return kb;
}

export function guardMenuKeyboard(cameras: CameraConfig[]): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text('✅ Barchasida yoqish', 'guard:arm_all')
    .text("⏸ Barchasini o'chirish", 'guard:disarm_all')
    .row();

  for (const cam of cameras) {
    const icon = cam.motionEnabled ? '🚨' : '🔕';
    kb.text(`${icon} ${cam.name}`, `guard:toggle:${cam.id}`).row();
  }

  kb.text('⬅️ Bosh menyu', 'menu:home');
  return kb;
}

export function platesMenuKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text('📄 CSV faylni yuklash', 'plates:csv')
    .text('🔄 Yangilash', 'menu:plates')
    .row()
    .text('⬅️ Bosh menyu', 'menu:home');
}

export function motionAlertKeyboard(cameraId: string, hasOnvif: boolean): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text('📸 Yangi rasm', `cam:snap:${cameraId}`)
    .text('🚘 Raqamlar', 'menu:plates');
  if (hasOnvif) {
    kb.text('🕹 PTZ', `cam:ptz:${cameraId}`);
  }
  kb.row().text('🔕 10 daqiqa tinchlantirish', `guard:snooze10:${cameraId}`);
  return kb;
}

export function onvifChoiceKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ Ha (PTZ/ONVIF bor)', 'wiz:onvif_yes')
    .text("⏭ Yo'q, o'tkazib yuborish", 'wiz:onvif_no');
}
