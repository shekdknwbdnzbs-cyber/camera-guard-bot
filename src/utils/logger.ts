import pino from 'pino';

export function createLogger(level: string = process.env.LOG_LEVEL ?? 'info'): pino.Logger {
  return pino({
    level,
    base: { service: 'camera-guard-bot' },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export const logger = createLogger();
