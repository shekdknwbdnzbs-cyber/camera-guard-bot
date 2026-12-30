#!/data/data/com.termux/files/usr/bin/sh
# Termux:Boot orqali telefon yonganda botni avtomatik ishga tushirish skripti
# O'rnatish (oddiy Termux ichida):
#   mkdir -p ~/.termux/boot
#   cp ~/camera-guard-bot/scripts/termux-boot-start.sh ~/.termux/boot/start-camera-bot.sh
#   chmod +x ~/.termux/boot/start-camera-bot.sh

termux-wake-lock
sleep 10
proot-distro login ubuntu -- bash -lc "cd /root/camera-guard-bot && (pm2 resurrect || pm2 start ecosystem.config.cjs) && pm2 save"
