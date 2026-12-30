import { loadEnvConfig } from './config/env.js';
import { CamerasStore } from './config/camerasStore.js';
import { PlatesStore } from './config/platesStore.js';
import { checkFfmpegAvailable } from './services/ffmpegService.js';
import { HealthMonitor } from './services/healthService.js';
import { MotionWatcherManager } from './services/motionService.js';
import { OnvifClient } from './services/onvifService.js';
import { AnprService } from './services/anprService.js';
import { createCameraBot, registerBotCommands } from './bot/createBot.js';
import { createLogger } from './utils/logger.js';

async function main(): Promise<void> {
  const config = loadEnvConfig();
  const log = createLogger(config.LOG_LEVEL);

  const ffmpegVersion = await checkFfmpegAvailable(config.FFMPEG_PATH);
  log.info({ ffmpegVersion }, 'FFmpeg tayyor');

  const camerasStore = new CamerasStore(config.CAMERAS_CONFIG_PATH);
  const cameras = await camerasStore.load();
  log.info({ count: cameras.length }, 'Kameralar konfiguratsiyasi yuklandi');

  const platesStore = new PlatesStore(config.DATA_DIR);
  const plates = await platesStore.load();
  log.info({ count: plates.length }, 'Mashina raqamlari jurnali yuklandi');

  const anprService = new AnprService({
    enabled: config.ANPR_ENABLED,
    provider: config.ANPR_PROVIDER,
    plateRecognizerToken: config.PLATE_RECOGNIZER_TOKEN,
  });

  const healthMonitor = new HealthMonitor(config.HEALTH_CHECK_INTERVAL_SEC);
  const onvifClient = new OnvifClient();
  const motionManager = new MotionWatcherManager({
    ffmpegPath: config.FFMPEG_PATH,
    cooldownSec: config.MOTION_COOLDOWN_SEC,
    pixelThreshold: config.MOTION_PIXEL_THRESHOLD,
    areaPercent: config.MOTION_AREA_PERCENT,
    snapshotTimeoutMs: config.SNAPSHOT_TIMEOUT_MS,
    clipDurationSec: config.MOTION_CLIP_DURATION_SEC,
    capturesDir: config.CAPTURES_DIR,
    anprService,
    platesStore,
  });

  const bot = createCameraBot({
    config,
    camerasStore,
    platesStore,
    healthMonitor,
    motionManager,
    onvifClient,
    anprService,
  });

  await registerBotCommands(bot);

  healthMonitor.start(() => camerasStore.list());
  motionManager.syncCameras(cameras);

  const shutdown = async (signal: string) => {
    log.info({ signal }, "Bot to'xtatilmoqda...");
    healthMonitor.stop();
    motionManager.stopAll();
    await anprService.close();
    await bot.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  log.info('Kamera Nazorat Boti ishga tushmoqda...');
  await bot.start({
    onStart: (botInfo) => {
      log.info({ username: botInfo.username }, 'Telegram bot faol!');
    },
  });
}

main().catch((err) => {
  console.error('Botni ishga tushirishda kritik xato:', err);
  process.exit(1);
});
