import type { Context, NextFunction } from 'grammy';
import { logger } from '../../utils/logger.js';

export function createAdminAuthMiddleware(adminIds: number[]) {
  const allowed = new Set(adminIds);

  return async (ctx: Context, next: NextFunction): Promise<void> => {
    const userId = ctx.from?.id;
    if (!userId || !allowed.has(userId)) {
      logger.warn(
        {
          userId,
          username: ctx.from?.username,
          firstName: ctx.from?.first_name,
        },
        "Ruxsatsiz foydalanuvchi botga murojaat qildi"
      );

      if (ctx.callbackQuery) {
        await ctx.answerCallbackQuery({
          text: '⛔️ Ruxsat berilmagan.',
          show_alert: true,
        });
        return;
      }

      if (ctx.chat?.type === 'private') {
        await ctx.reply(
          `⛔️ <b>Kirish rad etildi.</b>\n\n` +
            `Ushbu bot faqat ruxsat etilgan administratorlar uchun.\n` +
            `Sizning Telegram ID: <code>${userId ?? "noma'lum"}</code>\n` +
            `Ruxsat olish uchun ushbu ID ni <code>.env</code> faylidagi <code>ADMIN_IDS</code> ro'yxatiga qo'shing.`,
          { parse_mode: 'HTML' }
        );
      }
      return;
    }

    await next();
  };
}
