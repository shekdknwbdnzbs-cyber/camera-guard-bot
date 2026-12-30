import fs from 'node:fs/promises';
import path from 'node:path';
import { Bot, InputFile, type Context } from 'grammy';
import type { AppConfig } from '../config/env.js';
import type { CamerasStore } from '../config/camerasStore.js';
import type { PlatesStore } from '../config/platesStore.js';
import type { HealthMonitor } from '../services/healthService.js';
import type { MotionWatcherManager } from '../services/motionService.js';
import type { OnvifClient } from '../services/onvifService.js';
import type { AnprService } from '../services/anprService.js';
import { captureSnapshot, recordVideoClip } from '../services/ffmpegService.js';
import type {
  CameraConfig,
  HealthChangeEvent,
  MotionEvent,
  PtzDirection,
} from '../types/camera.js';
import { maskRtspUrl, parseRtspEndpoint } from '../utils/url.js';
import { logger } from '../utils/logger.js';
import { createAdminAuthMiddleware } from './middleware/auth.js';
import {
  cameraPanelKeyboard,
  camerasListKeyboard,
  confirmDeleteKeyboard,
  guardMenuKeyboard,
  mainMenuKeyboard,
  motionAlertKeyboard,
  onvifChoiceKeyboard,
  platesMenuKeyboard,
  presetsKeyboard,
  ptzKeyboard,
} from './keyboards.js';
import { WizardManager } from './wizard.js';

export interface BotDependencies {
  config: AppConfig;
  camerasStore: CamerasStore;
  platesStore: PlatesStore;
  healthMonitor: HealthMonitor;
  motionManager: MotionWatcherManager;
  onvifClient: OnvifClient;
  anprService: AnprService;
}

const VALID_PTZ_DIRECTIONS = new Set<string>([
  'up',
  'down',
  'left',
  'right',
  'up_left',
  'up_right',
  'down_left',
  'down_right',
  'zoom_in',
  'zoom_out',
]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatTime(date: Date = new Date()): string {
  return date.toLocaleString('uz-UZ', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

async function safeEditMessage(
  ctx: Context,
  text: string,
  replyMarkup?: ReturnType<typeof mainMenuKeyboard>
): Promise<void> {
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes('message is not modified')) {
      throw err;
    }
  }
}

export function createCameraBot(deps: BotDependencies): Bot {
  const {
    config,
    camerasStore,
    platesStore,
    healthMonitor,
    motionManager,
    onvifClient,
    anprService,
  } = deps;
  const bot = new Bot(config.BOT_TOKEN);
  const wizard = new WizardManager();

  // Xavfsizlik: faqat ADMIN_IDS foydalanuvchilariga ruxsat beriladi
  bot.use(createAdminAuthMiddleware(config.ADMIN_IDS));

  const renderMainMenuText = (): string => {
    const cameras = camerasStore.list();
    const onlineCount = cameras.filter(
      (c) => healthMonitor.getCachedStatus(c.id)?.online
    ).length;
    const motionCount = cameras.filter((c) => c.motionEnabled).length;
    const recentPlates = platesStore.listRecent(1000).length;

    return (
      `🛡 <b>Kamera Nazorat Boti</b>\n\n` +
      `📷 Jami kameralar: <b>${cameras.length}</b>\n` +
      `🟢 Aloqada (online): <b>${onlineCount}</b>\n` +
      `🚨 Harakat nazorati: <b>${motionCount}</b>\n` +
      `🚘 Qayd etilgan raqamlar: <b>${recentPlates}</b>\n\n` +
      `Kerakli bo'limni tanlang:`
    );
  };

  const renderCameraPanelText = (cam: CameraConfig): string => {
    const status = healthMonitor.getCachedStatus(cam.id);
    const statusText =
      status === undefined
        ? '⚪️ Tekshirilmagan'
        : status.online
          ? `🟢 Online (${status.latencyMs ?? 0} ms)`
          : `🔴 Offline (${escapeHtml(status.error || "aloqa yo'q")})`;

    const motionText = cam.motionEnabled ? '🚨 Yoqilgan' : "🔕 O'chirilgan";
    const onvifText = cam.onvif.enabled
      ? `✅ Yoqilgan (${escapeHtml(cam.onvif.host || 'avto')}:${cam.onvif.port ?? 80})`
      : "❌ O'chirilgan";

    return (
      `📷 <b>${escapeHtml(cam.name)}</b>\n` +
      `🆔 ID: <code>${escapeHtml(cam.id)}</code>\n` +
      `📡 Holat: ${statusText}\n` +
      `🚨 Harakat nazorati: ${motionText}\n` +
      `🕹 ONVIF / PTZ: ${onvifText}\n` +
      `🔗 Oqim: <code>${escapeHtml(maskRtspUrl(cam.rtspUrl))}</code>`
    );
  };

  const renderPlatesHistoryText = (query?: string): string => {
    const records = query
      ? platesStore.findByPlate(query)
      : platesStore.listRecent(15);

    if (records.length === 0) {
      return query
        ? `🚘 <code>${escapeHtml(query)}</code> bo'yicha raqam topilmadi.`
        : `🚘 <b>Aniqlangan avtomobil raqamlari tarixi</b>\n\nHozircha birorta mashina raqami qayd etilmagan.`;
    }

    const lines = records.map((r, idx) => {
      const t = formatTime(new Date(r.timestamp));
      const conf = Math.round(r.confidence * 100);
      return `${idx + 1}. <b>${escapeHtml(r.formattedPlate)}</b> — ${escapeHtml(r.cameraName)} (${conf}%, ${t})`;
    });

    return (
      `🚘 <b>Aniqlangan avtomobil raqamlari</b>${query ? ` (qidiruv: <code>${escapeHtml(query)}</code>)` : ''}\n\n` +
      lines.join('\n')
    );
  };

  const sendCameraSnapshot = async (
    ctx: Context,
    cam: CameraConfig
  ): Promise<void> => {
    await ctx.replyWithChatAction('upload_photo');
    try {
      const buffer = await captureSnapshot({
        ffmpegPath: config.FFMPEG_PATH,
        rtspUrl: cam.rtspUrl,
        rtspTransport: cam.rtspTransport,
        timeoutMs: config.SNAPSHOT_TIMEOUT_MS,
      });

      await ctx.replyWithPhoto(new InputFile(buffer, `${cam.id}.jpg`), {
        caption: `📸 <b>${escapeHtml(cam.name)}</b>\n🕒 ${formatTime()}`,
        parse_mode: 'HTML',
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await ctx.reply(
        `❌ <b>${escapeHtml(cam.name)}</b> kamerasidan rasm olib bo'lmadi:\n<code>${escapeHtml(errMsg)}</code>`,
        { parse_mode: 'HTML' }
      );
    }
  };

  const sendCameraClip = async (
    ctx: Context,
    cam: CameraConfig
  ): Promise<void> => {
    const duration = Math.max(3, config.MOTION_CLIP_DURATION_SEC || 10);
    await ctx.reply(`🎬 <b>${escapeHtml(cam.name)}</b> dan ${duration} soniyalik video yozilmoqda...`, {
      parse_mode: 'HTML',
    });
    await ctx.replyWithChatAction('upload_video');

    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const outputPath = path.join(
        path.resolve(config.CAPTURES_DIR),
        'videos',
        `${cam.id}_manual_${stamp}.mp4`
      );
      const { buffer } = await recordVideoClip({
        ffmpegPath: config.FFMPEG_PATH,
        rtspUrl: cam.rtspUrl,
        rtspTransport: cam.rtspTransport,
        durationSec: duration,
        outputPath,
      });

      await ctx.replyWithVideo(new InputFile(buffer, `${cam.id}.mp4`), {
        caption: `🎬 <b>${escapeHtml(cam.name)}</b> (${duration}s)\n🕒 ${formatTime()}`,
        parse_mode: 'HTML',
        supports_streaming: true,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await ctx.reply(
        `❌ <b>${escapeHtml(cam.name)}</b> kamerasidan video yozib bo'lmadi:\n<code>${escapeHtml(errMsg)}</code>`,
        { parse_mode: 'HTML' }
      );
    }
  };

  const runOnDemandAnpr = async (
    ctx: Context,
    cam: CameraConfig
  ): Promise<void> => {
    await ctx.replyWithChatAction('upload_photo');
    try {
      const snapshot = await captureSnapshot({
        ffmpegPath: config.FFMPEG_PATH,
        rtspUrl: cam.rtspUrl,
        rtspTransport: cam.rtspTransport,
        timeoutMs: config.SNAPSHOT_TIMEOUT_MS,
      });

      const now = new Date();
      const stamp = now.toISOString().replace(/[:.]/g, '-');
      const capturesRoot = path.resolve(config.CAPTURES_DIR);
      const framePath = path.join(capturesRoot, 'frames', `${cam.id}_anpr_${stamp}.jpg`);
      await fs.mkdir(path.dirname(framePath), { recursive: true });
      await fs.writeFile(framePath, snapshot);

      const detected = await anprService.detectPlate(snapshot);
      if (!detected) {
        await ctx.replyWithPhoto(new InputFile(snapshot, `${cam.id}.jpg`), {
          caption: `🚘 <b>${escapeHtml(cam.name)}</b>\nKadrda aniq avtomobil raqami topilmadi.\n🕒 ${formatTime(now)}`,
          parse_mode: 'HTML',
        });
        return;
      }

      const safePlate = detected.plate.replace(/[^A-Z0-9]/g, '') || 'PLATE';
      const plateImagePath = path.join(
        capturesRoot,
        'plates',
        `${cam.id}_${stamp}_${safePlate}.jpg`
      );
      await fs.mkdir(path.dirname(plateImagePath), { recursive: true });
      await fs.writeFile(plateImagePath, detected.plateCropBuffer);

      await platesStore.append({
        timestamp: now.toISOString(),
        cameraId: cam.id,
        cameraName: cam.name,
        plate: detected.plate,
        formattedPlate: detected.formattedPlate,
        confidence: detected.confidence,
        provider: detected.provider,
        plateImagePath,
        frameImagePath: framePath,
      });

      await ctx.replyWithPhoto(new InputFile(snapshot, `${cam.id}_full.jpg`), {
        caption: `📸 <b>${escapeHtml(cam.name)}</b> — To'liq kadr\n🕒 ${formatTime(now)}`,
        parse_mode: 'HTML',
      });

      await ctx.replyWithPhoto(
        new InputFile(detected.plateCropBuffer, `${cam.id}_${safePlate}.jpg`),
        {
          caption:
            `🚘 <b>Aniqlangan raqam:</b> <code>${escapeHtml(detected.formattedPlate)}</code>\n` +
            `🎯 Ishonchlilik: <b>${Math.round(detected.confidence * 100)}%</b> (${detected.provider})\n` +
            `💾 Saqlandi va jurnalga yozildi.`,
          parse_mode: 'HTML',
        }
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await ctx.reply(
        `❌ Raqam aniqlashda xato:\n<code>${escapeHtml(errMsg)}</code>`,
        { parse_mode: 'HTML' }
      );
    }
  };

  const sendAllSnapshots = async (ctx: Context): Promise<void> => {
    const cameras = camerasStore.list();
    if (cameras.length === 0) {
      await ctx.reply(
        "📷 Hozircha birorta kamera qo'shilmagan. /add buyrug'i bilan kamera qo'shing."
      );
      return;
    }

    await ctx.reply(`⏳ ${cameras.length} ta kameradan rasm olinmoqda...`);
    for (const cam of cameras) {
      await sendCameraSnapshot(ctx, cam);
    }
  };

  const buildStatusReport = async (): Promise<string> => {
    const cameras = camerasStore.list();
    if (cameras.length === 0) {
      return "📷 Hozircha kameralar ro'yxati bo'sh.";
    }

    const results = await healthMonitor.checkAll(cameras);
    const lines = results.map((st) => {
      const cam = cameras.find((c) => c.id === st.cameraId);
      const name = cam ? escapeHtml(cam.name) : st.cameraId;
      const badge = st.online ? '🟢 Online' : '🔴 Offline';
      const detail = st.online
        ? `${st.latencyMs ?? 0} ms`
        : escapeHtml(st.error || "aloqa yo'q");
      const motion = cam?.motionEnabled ? ' | 🚨' : '';
      return `• <b>${name}</b>: ${badge} (${detail})${motion}`;
    });

    return `📡 <b>Kameralar holati</b>\n🕒 ${formatTime()}\n\n${lines.join('\n')}`;
  };

  const startAddCameraWizard = async (ctx: Context): Promise<void> => {
    const userId = ctx.from?.id;
    if (!userId) return;
    wizard.start(userId);
    await ctx.reply(
      `➕ <b>Yangi kamera qo'shish (1-qadam)</b>\n\n` +
        `Kamera uchun nom kiriting (masalan: <i>Kirish darvozasi</i>).\n` +
        `Bekor qilish uchun /cancel yuboring.`,
      { parse_mode: 'HTML' }
    );
  };

  // ==================== SLASH COMMANDS ====================

  bot.command(['start', 'menu'], async (ctx) => {
    if (ctx.from?.id) wizard.clear(ctx.from.id);
    await ctx.reply(renderMainMenuText(), {
      parse_mode: 'HTML',
      reply_markup: mainMenuKeyboard(),
    });
  });

  bot.command('cameras', async (ctx) => {
    const cameras = camerasStore.list();
    if (cameras.length === 0) {
      await ctx.reply("📷 Kameralar ro'yxati bo'sh. Yangi kamera qo'shish: /add");
      return;
    }
    await ctx.reply('📷 <b>Kameralar ro‘yxati:</b>', {
      parse_mode: 'HTML',
      reply_markup: camerasListKeyboard(cameras, (id) =>
        healthMonitor.getCachedStatus(id)
      ),
    });
  });

  bot.command('snap', async (ctx) => {
    const arg = ctx.match?.trim();
    if (arg) {
      const cam = camerasStore.getById(arg);
      if (!cam) {
        await ctx.reply(`❌ <code>${escapeHtml(arg)}</code> ID li kamera topilmadi.`, {
          parse_mode: 'HTML',
        });
        return;
      }
      await sendCameraSnapshot(ctx, cam);
      return;
    }
    await sendAllSnapshots(ctx);
  });

  bot.command('clip', async (ctx) => {
    const arg = ctx.match?.trim();
    const cameras = camerasStore.list();
    if (cameras.length === 0) {
      await ctx.reply("📷 Kameralar ro'yxati bo'sh.");
      return;
    }

    const cam = arg ? camerasStore.getById(arg) : cameras[0];
    if (!cam) {
      await ctx.reply(`❌ <code>${escapeHtml(arg || '')}</code> ID li kamera topilmadi.`, {
        parse_mode: 'HTML',
      });
      return;
    }
    await sendCameraClip(ctx, cam);
  });

  bot.command('plates', async (ctx) => {
    const query = ctx.match?.trim() || undefined;
    await ctx.reply(renderPlatesHistoryText(query), {
      parse_mode: 'HTML',
      reply_markup: platesMenuKeyboard(),
    });
  });

  bot.command('status', async (ctx) => {
    const loading = await ctx.reply('📡 Kameralar holati tekshirilmoqda...');
    const report = await buildStatusReport();
    await ctx.api.editMessageText(ctx.chat.id, loading.message_id, report, {
      parse_mode: 'HTML',
    });
  });

  bot.command('arm', async (ctx) => {
    const cameras = camerasStore.list();
    for (const cam of cameras) {
      await camerasStore.update(cam.id, { motionEnabled: true });
    }
    motionManager.syncCameras(camerasStore.list());
    await ctx.reply(
      `🚨 Barcha kameralarda (${cameras.length} ta) harakat nazorati, video yozish va avtomobil raqami aniqlash <b>yoqildi</b>.`,
      { parse_mode: 'HTML' }
    );
  });

  bot.command('disarm', async (ctx) => {
    const cameras = camerasStore.list();
    for (const cam of cameras) {
      await camerasStore.update(cam.id, { motionEnabled: false });
    }
    motionManager.syncCameras(camerasStore.list());
    await ctx.reply(`🔕 Barcha kameralarda harakat nazorati <b>o'chirildi</b>.`, {
      parse_mode: 'HTML',
    });
  });

  bot.command('add', async (ctx) => {
    await startAddCameraWizard(ctx);
  });

  bot.command('cancel', async (ctx) => {
    const userId = ctx.from?.id;
    if (userId && wizard.clear(userId)) {
      await ctx.reply('❌ Joriy amal bekor qilindi.');
    } else {
      await ctx.reply("Bekor qilinadigan faol amal yo'q.");
    }
  });

  bot.command('help', async (ctx) => {
    await ctx.reply(
      `📖 <b>Kamera Nazorat Boti — Qo'llanma</b>\n\n` +
        `/start yoki /menu — Bosh boshqaruv paneli\n` +
        `/cameras — Kameralar ro'yxati va boshqaruvi\n` +
        `/snap — Barcha kameralardan rasm olish (yoki <code>/snap cam_id</code>)\n` +
        `/clip — Kameradan video yozib olish (yoki <code>/clip cam_id</code>)\n` +
        `/plates — Aniqlangan mashina raqamlari tarixi (yoki <code>/plates 01A</code>)\n` +
        `/status — Kameralar holatini tekshirish\n` +
        `/arm — Harakat nazorati + video + raqam aniqlashni yoqish\n` +
        `/disarm — Harakat nazoratini o'chirish\n` +
        `/add — Yangi IP/RTSP kamera qo'shish ustasi\n` +
        `/cancel — Kamera qo'shish jarayonini bekor qilish`,
      { parse_mode: 'HTML' }
    );
  });

  // ==================== CALLBACK QUERIES ====================

  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data;

    try {
      if (data === 'menu:home') {
        await ctx.answerCallbackQuery();
        await safeEditMessage(ctx, renderMainMenuText(), mainMenuKeyboard());
        return;
      }

      if (data === 'menu:cameras') {
        await ctx.answerCallbackQuery();
        const cameras = camerasStore.list();
        const text =
          cameras.length === 0
            ? "📷 Hozircha kamera qo'shilmagan."
            : '📷 <b>Kameralar ro‘yxati:</b>\n\n🟢 Online | 🔴 Offline | 🚨 Harakat nazorati | 🕹 PTZ';
        await safeEditMessage(
          ctx,
          text,
          camerasListKeyboard(cameras, (id) => healthMonitor.getCachedStatus(id))
        );
        return;
      }

      if (data === 'menu:snap_all') {
        await ctx.answerCallbackQuery({ text: 'Rasmlar olinmoqda...' });
        await sendAllSnapshots(ctx);
        return;
      }

      if (data === 'menu:status') {
        await ctx.answerCallbackQuery({ text: 'Tekshirilmoqda...' });
        const report = await buildStatusReport();
        await safeEditMessage(ctx, report, mainMenuKeyboard());
        return;
      }

      if (data === 'menu:guard') {
        await ctx.answerCallbackQuery();
        const cameras = camerasStore.list();
        const armed = cameras.filter((c) => c.motionEnabled).length;
        await safeEditMessage(
          ctx,
          `🛡 <b>Harakat nazorati (Guard)</b>\n\nFaol kameralar: <b>${armed}/${cameras.length}</b>\nKamera ustiga bosib yoqing yoki o'chiring:`,
          guardMenuKeyboard(cameras)
        );
        return;
      }

      if (data === 'menu:plates') {
        await ctx.answerCallbackQuery();
        await safeEditMessage(
          ctx,
          renderPlatesHistoryText(),
          platesMenuKeyboard()
        );
        return;
      }

      if (data === 'plates:csv') {
        await ctx.answerCallbackQuery({ text: 'CSV tayyorlanmoqda...' });
        const csvPath = platesStore.getCsvPath();
        const exists = await fs
          .access(csvPath)
          .then(() => true)
          .catch(() => false);
        if (!exists) {
          await ctx.reply("📄 Hozircha CSV jurnal fayli bo'sh.");
          return;
        }
        await ctx.replyWithDocument(new InputFile(csvPath, 'plates.csv'), {
          caption: '🚘 Aniqlangan avtomobil raqamlari jurnali (CSV)',
        });
        return;
      }

      if (data === 'menu:add_cam') {
        await ctx.answerCallbackQuery();
        await startAddCameraWizard(ctx);
        return;
      }

      if (data === 'guard:arm_all') {
        const cameras = camerasStore.list();
        for (const cam of cameras) {
          await camerasStore.update(cam.id, { motionEnabled: true });
        }
        const updated = camerasStore.list();
        motionManager.syncCameras(updated);
        await ctx.answerCallbackQuery({ text: '✅ Barchasida yoqildi' });
        await safeEditMessage(
          ctx,
          `🛡 <b>Harakat nazorati (Guard)</b>\n\nFaol kameralar: <b>${updated.length}/${updated.length}</b>`,
          guardMenuKeyboard(updated)
        );
        return;
      }

      if (data === 'guard:disarm_all') {
        const cameras = camerasStore.list();
        for (const cam of cameras) {
          await camerasStore.update(cam.id, { motionEnabled: false });
        }
        const updated = camerasStore.list();
        motionManager.syncCameras(updated);
        await ctx.answerCallbackQuery({ text: "🔕 Barchasi o'chirildi" });
        await safeEditMessage(
          ctx,
          `🛡 <b>Harakat nazorati (Guard)</b>\n\nFaol kameralar: <b>0/${updated.length}</b>`,
          guardMenuKeyboard(updated)
        );
        return;
      }

      if (data.startsWith('guard:toggle:')) {
        const camId = data.slice('guard:toggle:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        await camerasStore.update(camId, { motionEnabled: !cam.motionEnabled });
        const updated = camerasStore.list();
        motionManager.syncCameras(updated);
        const armed = updated.filter((c) => c.motionEnabled).length;
        await ctx.answerCallbackQuery({
          text: !cam.motionEnabled ? '🚨 Yoqildi' : "🔕 O'chirildi",
        });
        await safeEditMessage(
          ctx,
          `🛡 <b>Harakat nazorati (Guard)</b>\n\nFaol kameralar: <b>${armed}/${updated.length}</b>`,
          guardMenuKeyboard(updated)
        );
        return;
      }

      if (data.startsWith('guard:snooze10:')) {
        const camId = data.slice('guard:snooze10:'.length);
        motionManager.snoozeCamera(camId, 10 * 60 * 1000);
        await ctx.answerCallbackQuery({
          text: '🔕 Ushbu kamera xabarlari 10 daqiqaga tinchlantirildi.',
          show_alert: true,
        });
        return;
      }

      if (data.startsWith('cam:open:')) {
        const camId = data.slice('cam:open:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        await ctx.answerCallbackQuery();
        await safeEditMessage(ctx, renderCameraPanelText(cam), cameraPanelKeyboard(cam));
        return;
      }

      if (data.startsWith('cam:snap:')) {
        const camId = data.slice('cam:snap:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        await ctx.answerCallbackQuery({ text: '📸 Rasm olinmoqda...' });
        await sendCameraSnapshot(ctx, cam);
        return;
      }

      if (data.startsWith('cam:clip:')) {
        const camId = data.slice('cam:clip:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        await ctx.answerCallbackQuery({ text: '🎬 Video yozilmoqda...' });
        await sendCameraClip(ctx, cam);
        return;
      }

      if (data.startsWith('cam:anpr:')) {
        const camId = data.slice('cam:anpr:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        await ctx.answerCallbackQuery({ text: '🚘 Raqam tekshirilmoqda...' });
        await runOnDemandAnpr(ctx, cam);
        return;
      }

      if (data.startsWith('cam:check:')) {
        const camId = data.slice('cam:check:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        const status = await healthMonitor.checkCamera(cam);
        await ctx.answerCallbackQuery({
          text: status.online
            ? `🟢 Online (${status.latencyMs ?? 0} ms)`
            : `🔴 Offline: ${status.error || "aloqa yo'q"}`,
        });
        await safeEditMessage(ctx, renderCameraPanelText(cam), cameraPanelKeyboard(cam));
        return;
      }

      if (data.startsWith('cam:motion:')) {
        const camId = data.slice('cam:motion:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        const updated = await camerasStore.update(camId, {
          motionEnabled: !cam.motionEnabled,
        });
        motionManager.syncCameras(camerasStore.list());
        await ctx.answerCallbackQuery({
          text: updated?.motionEnabled
            ? '🚨 Harakat nazorati yoqildi'
            : "🔕 Harakat nazorati o'chirildi",
        });
        if (updated) {
          await safeEditMessage(
            ctx,
            renderCameraPanelText(updated),
            cameraPanelKeyboard(updated)
          );
        }
        return;
      }

      if (data.startsWith('cam:ptz:')) {
        const camId = data.slice('cam:ptz:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        if (!cam.onvif.enabled) {
          await ctx.answerCallbackQuery({
            text: 'Bu kamerada ONVIF PTZ yoqilmagan.',
            show_alert: true,
          });
          return;
        }
        await ctx.answerCallbackQuery();
        await safeEditMessage(
          ctx,
          `🕹 <b>${escapeHtml(cam.name)} — PTZ Boshqaruv</b>\n\nKamerani burish yoki yaqinlashtirish uchun tugmalarni bosing:`,
          ptzKeyboard(cam.id)
        );
        return;
      }

      if (data.startsWith('cam:del_ask:')) {
        const camId = data.slice('cam:del_ask:'.length);
        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }
        await ctx.answerCallbackQuery();
        await safeEditMessage(
          ctx,
          `⚠️ <b>${escapeHtml(cam.name)}</b> kamerasini o'chirishni tasdiqlaysizmi?`,
          confirmDeleteKeyboard(cam.id)
        );
        return;
      }

      if (data.startsWith('cam:del_yes:')) {
        const camId = data.slice('cam:del_yes:'.length);
        const removed = await camerasStore.remove(camId);
        onvifClient.invalidateCache(camId);
        motionManager.syncCameras(camerasStore.list());
        await ctx.answerCallbackQuery({
          text: removed ? "🗑 Kamera o'chirildi" : 'Kamera topilmadi',
        });
        const cameras = camerasStore.list();
        await safeEditMessage(
          ctx,
          cameras.length === 0
            ? "📷 Barcha kameralar o'chirildi."
            : '📷 <b>Kameralar ro‘yxati:</b>',
          camerasListKeyboard(cameras, (id) => healthMonitor.getCachedStatus(id))
        );
        return;
      }

      if (data.startsWith('ptz:')) {
        const parts = data.split(':');
        const camId = parts[1];
        const action = parts[2];
        const extra = parts[3];

        if (!camId || !action) {
          await ctx.answerCallbackQuery();
          return;
        }

        const cam = camerasStore.getById(camId);
        if (!cam) {
          await ctx.answerCallbackQuery({ text: 'Kamera topilmadi', show_alert: true });
          return;
        }

        if (action === 'snap') {
          await ctx.answerCallbackQuery({ text: '📸 Yangi rasm olinmoqda...' });
          await sendCameraSnapshot(ctx, cam);
          return;
        }

        if (action === 'home') {
          await onvifClient.gotoHomePosition(cam);
          await ctx.answerCallbackQuery({ text: '🏠 Boshlang‘ich holatga qaytdi' });
          return;
        }

        if (action === 'stop') {
          await onvifClient.stop(cam);
          await ctx.answerCallbackQuery({ text: '⏹ To‘xtatildi' });
          return;
        }

        if (action === 'presets') {
          const presets = await onvifClient.getPresets(cam);
          if (presets.length === 0) {
            await ctx.answerCallbackQuery({
              text: 'Saqlangan presetlar topilmadi.',
              show_alert: true,
            });
            return;
          }
          await ctx.answerCallbackQuery();
          await safeEditMessage(
            ctx,
            `📌 <b>${escapeHtml(cam.name)} — PTZ Presetlar</b>`,
            presetsKeyboard(cam.id, presets)
          );
          return;
        }

        if (action === 'preset' && extra) {
          await onvifClient.gotoPreset(cam, extra);
          await ctx.answerCallbackQuery({ text: `📌 Preset #${extra} ga o‘tildi` });
          return;
        }

        if (VALID_PTZ_DIRECTIONS.has(action)) {
          await onvifClient.stepMove(cam, action as PtzDirection);
          await ctx.answerCallbackQuery({ text: '✅ Bajarildi' });
          return;
        }
      }

      if (data === 'wiz:onvif_yes' || data === 'wiz:onvif_no') {
        const userId = ctx.from?.id;
        if (!userId) return;
        const draft = wizard.get(userId);
        if (!draft || draft.step !== 'awaiting_onvif_choice') {
          await ctx.answerCallbackQuery({ text: 'Jarayon eskirgan. /add ni bosing.' });
          return;
        }

        await ctx.answerCallbackQuery();

        if (data === 'wiz:onvif_no') {
          const saved = await camerasStore.add({
            name: draft.name!,
            rtspUrl: draft.rtspUrl!,
            onvif: { enabled: false },
          });
          wizard.clear(userId);
          await ctx.reply(
            `✅ <b>Kamera muvaffaqiyatli qo'shildi!</b>\n\n` +
              `📷 Nomi: <b>${escapeHtml(saved.name)}</b>\n` +
              `🆔 ID: <code>${escapeHtml(saved.id)}</code>`,
            {
              parse_mode: 'HTML',
              reply_markup: cameraPanelKeyboard(saved),
            }
          );
          return;
        }

        const endpoint = parseRtspEndpoint(draft.rtspUrl!);
        draft.onvifEnabled = true;
        draft.onvifHost = endpoint?.host;
        draft.step = 'awaiting_onvif_port';
        await ctx.reply(
          `🔌 <b>ONVIF portini kiriting</b> (odatda <code>80</code>, <code>8000</code>, <code>8080</code> yoki Tapo uchun <code>2020</code>).\n` +
            `Standart <code>80</code> ishlatish uchun <code>80</code> deb yozing:`,
          { parse_mode: 'HTML' }
        );
        return;
      }

      await ctx.answerCallbackQuery();
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error({ err, data }, 'Callback query bajarishda xato');
      await ctx
        .answerCallbackQuery({
          text: `❌ Xato: ${errMsg.slice(0, 150)}`,
          show_alert: true,
        })
        .catch(() => undefined);
    }
  });

  // ==================== WIZARD TEXT HANDLER ====================

  bot.on('message:text', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    const draft = wizard.get(userId);
    if (!draft) return;

    const text = ctx.message.text.trim();
    if (text.startsWith('/')) {
      return;
    }

    if (draft.step === 'awaiting_name') {
      if (text.length < 2 || text.length > 50) {
        await ctx.reply('Kamera nomi 2 tadan 50 tagacha belgidan iborat bo‘lsin:');
        return;
      }
      draft.name = text;
      draft.step = 'awaiting_rtsp';
      await ctx.reply(
        `🔗 <b>2-qadam: RTSP manzilini kiriting</b>\n\n` +
          `Masalan:\n<code>rtsp://admin:parol@192.168.1.101:554/Streaming/Channels/101</code>`,
        { parse_mode: 'HTML' }
      );
      return;
    }

    if (draft.step === 'awaiting_rtsp') {
      if (
        !text.startsWith('rtsp://') &&
        !text.startsWith('rtsps://') &&
        !text.startsWith('http://') &&
        !text.startsWith('https://')
      ) {
        await ctx.reply(
          "❌ URL <code>rtsp://</code> yoki <code>http://</code> bilan boshlanishi kerak. Qaytadan kiriting:",
          { parse_mode: 'HTML' }
        );
        return;
      }
      draft.rtspUrl = text;
      draft.step = 'awaiting_onvif_choice';
      await ctx.reply(
        `🕹 <b>3-qadam: Ushbu kamerada ONVIF / PTZ (burish) bormi?</b>`,
        {
          parse_mode: 'HTML',
          reply_markup: onvifChoiceKeyboard(),
        }
      );
      return;
    }

    if (draft.step === 'awaiting_onvif_port') {
      const port = Number(text);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        await ctx.reply("❌ Noto'g'ri port. 1 dan 65535 gacha son kiriting:");
        return;
      }
      draft.onvifPort = port;
      draft.step = 'awaiting_onvif_user';
      await ctx.reply(
        `👤 <b>ONVIF login (username) ni kiriting</b> (masalan: <code>admin</code>).\n` +
          `Agar login bo'lmasa <code>-</code> yuboring:`,
        { parse_mode: 'HTML' }
      );
      return;
    }

    if (draft.step === 'awaiting_onvif_user') {
      draft.onvifUsername = text === '-' ? undefined : text;
      draft.step = 'awaiting_onvif_pass';
      await ctx.reply(
        `🔑 <b>ONVIF parolini kiriting</b>.\nAgar parol bo'lmasa <code>-</code> yuboring:`,
        { parse_mode: 'HTML' }
      );
      return;
    }

    if (draft.step === 'awaiting_onvif_pass') {
      const password = text === '-' ? undefined : text;
      const saved = await camerasStore.add({
        name: draft.name!,
        rtspUrl: draft.rtspUrl!,
        onvif: {
          enabled: true,
          host: draft.onvifHost,
          port: draft.onvifPort ?? 80,
          username: draft.onvifUsername,
          password,
        },
      });
      wizard.clear(userId);
      await ctx.reply(
        `✅ <b>Kamera ONVIF bilan muvaffaqiyatli qo'shildi!</b>\n\n` +
          `📷 Nomi: <b>${escapeHtml(saved.name)}</b>\n` +
          `🆔 ID: <code>${escapeHtml(saved.id)}</code>\n` +
          `🕹 ONVIF: <code>${escapeHtml(saved.onvif.host || 'avto')}:${saved.onvif.port ?? 80}</code>`,
        {
          parse_mode: 'HTML',
          reply_markup: cameraPanelKeyboard(saved),
        }
      );
    }
  });

  // ==================== BACKGROUND ALERTS ====================

  motionManager.on('motion', (event: MotionEvent) => {
    const plateLine = event.plateDetection
      ? `\n🚘 Mashina raqami: <b>${escapeHtml(event.plateDetection.formattedPlate)}</b>`
      : '';

    const caption =
      `🚨 <b>Harakat aniqlandi!</b>\n\n` +
      `📷 Kamera: <b>${escapeHtml(event.camera.name)}</b>\n` +
      `📊 O'zgarish: <b>${event.changedPercent}%</b>` +
      plateLine +
      `\n🕒 Vaqt: ${formatTime(event.timestamp)}`;

    const replyMarkup = motionAlertKeyboard(
      event.camera.id,
      event.camera.onvif.enabled
    );

    for (const adminId of config.ADMIN_IDS) {
      void (async () => {
        try {
          if (event.videoBuffer) {
            await bot.api.sendVideo(
              adminId,
              new InputFile(event.videoBuffer, `${event.camera.id}_motion.mp4`),
              {
                caption,
                parse_mode: 'HTML',
                reply_markup: replyMarkup,
                supports_streaming: true,
              }
            );
          } else if (event.snapshotBuffer) {
            await bot.api.sendPhoto(
              adminId,
              new InputFile(event.snapshotBuffer, `${event.camera.id}_motion.jpg`),
              {
                caption,
                parse_mode: 'HTML',
                reply_markup: replyMarkup,
              }
            );
          } else {
            await bot.api.sendMessage(adminId, caption, {
              parse_mode: 'HTML',
              reply_markup: replyMarkup,
            });
          }

          // Mashina raqami aniqlangan bo'lsa, alohida kesilgan va raqam yozilgan rasmni ham yuboramiz
          if (event.plateDetection) {
            const p = event.plateDetection;
            await bot.api.sendPhoto(
              adminId,
              new InputFile(p.plateCropBuffer, `${event.camera.id}_${p.plate}.jpg`),
              {
                caption:
                  `🚘 <b>Alohida raqam rasmi</b>\n` +
                  `🔢 Davlat raqami: <code>${escapeHtml(p.formattedPlate)}</code>\n` +
                  `🎯 Aniqlik: <b>${Math.round(p.confidence * 100)}%</b> (${p.provider})\n` +
                  `📝 Jurnalga yozildi.`,
                parse_mode: 'HTML',
              }
            );
          }
        } catch (err) {
          logger.error({ err, adminId }, 'Motion video/raqam xabarini yuborishda xato');
        }
      })();
    }
  });

  healthMonitor.on('statusChange', (event: HealthChangeEvent) => {
    const text = event.currentOnline
      ? `🟢 <b>Kamera aloqaga qaytdi!</b>\n\n📷 <b>${escapeHtml(event.camera.name)}</b>\n🕒 ${formatTime(event.timestamp)}`
      : `🔴 <b>Kamera aloqadan uzildi!</b>\n\n📷 <b>${escapeHtml(event.camera.name)}</b>\n⚠️ Sabab: <code>${escapeHtml(event.error || "aloqa yo'q")}</code>\n🕒 ${formatTime(event.timestamp)}`;

    for (const adminId of config.ADMIN_IDS) {
      void bot.api
        .sendMessage(adminId, text, { parse_mode: 'HTML' })
        .catch((err) => {
          logger.error({ err, adminId }, 'Health ogohlantirish yuborishda xato');
        });
    }
  });

  bot.catch((err) => {
    logger.error(
      {
        err: err.error,
        updateId: err.ctx?.update?.update_id,
      },
      'Telegram bot xatolik ushladi'
    );
  });

  return bot;
}

export async function registerBotCommands(bot: Bot): Promise<void> {
  await bot.api.setMyCommands([
    { command: 'start', description: 'Bosh menyuni ochish' },
    { command: 'cameras', description: "Kameralar ro'yxati" },
    { command: 'snap', description: 'Barcha kameralardan rasm olish' },
    { command: 'clip', description: 'Kameradan video yozib olish' },
    { command: 'plates', description: 'Aniqlangan mashina raqamlari' },
    { command: 'status', description: 'Kameralar holatini tekshirish' },
    { command: 'arm', description: 'Harakat va raqam nazoratini yoqish' },
    { command: 'disarm', description: "Harakat nazoratini o'chirish" },
    { command: 'add', description: "Yangi kamera qo'shish" },
    { command: 'help', description: "Qo'llanma" },
  ]);
}
