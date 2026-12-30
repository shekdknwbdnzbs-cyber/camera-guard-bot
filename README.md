# 🛡 Kamera Nazorat Boti (`camera-guard-bot`)

**Node.js + TypeScript + grammY + FFmpeg + ONVIF + ANPR** asosida qurilgan IP/RTSP kameralarni boshqaruvchi, harakat aniqlanganda video yozuvchi va avtomobil davlat raqamini alohida rasmga olib yozib boruvchi Telegram bot.

## ✨ Imkoniyatlar

- **🚨 Harakat aniqlanganda video yozish:** Harakat sezilganda avtomatik ravishda MP4 (`H.264`) video yozib olib Telegramga yuboradi (`MOTION_CLIP_DURATION_SEC`, standart 10 soniya) va `./captures/videos/` ga saqlaydi.
- **🚘 Mashina raqamini aniqlash (ANPR) va alohida rasmga olish:**
  - Harakat paytida olingan kadr va videodagi kadrlardan avtomobil davlat raqamini topadi (O‘zbekiston `01 A 777 BC`, `01 777 ABC` va umumiy formatlar).
  - Raqam sohasini **alohida rasmga kesib oladi** va rasm ostiga aniqlangan raqam hamda vaqtni yozadi (`./captures/plates/`).
  - Alohida kesilgan raqam rasmini Telegramga yuboradi.
  - Barcha aniqlangan raqamlarni `./data/plates_log.json` va `./data/plates.csv` jurnaliga yozib boradi.
  - Ikkita rejim: **Lokal (oflayn)** (`sharp` + `tesseract.js`) yoki **Plate Recognizer API** (`PLATE_RECOGNIZER_TOKEN` kiritilsa).
- **📸 Buyruq orqali rasm va video olish:** `/snap` va `/clip` buyruqlari hamda tugmalar orqali bir zumda rasm/video olish.
- **🕹 PTZ boshqaruvi (ONVIF):** Kamerani burish (chap/o‘ng/tepa/past/diagonal), Zoom +/-, Home va Preset nuqtalariga o‘tish.
- **📡 Holat nazorati (Health Monitor):** Kameralarning `online/offline` holati va ping kechikishini kuzatish.
- **🔐 Xavfsizlik:** Faqat `.env` dagi `ADMIN_IDS` ro‘yxatidagi foydalanuvchilar botdan foydalana oladi.

---

## 🛠 Talablar

1. **Node.js 20+** (tavsiya: Node 22)
2. **FFmpeg** tizimda o‘rnatilgan bo‘lishi kerak:
   - **Ubuntu / Debian / Raspberry Pi OS:**
     ```bash
     sudo apt-get update && sudo apt-get install -y ffmpeg
     ```
   - **macOS (Homebrew):**
     ```bash
     brew install ffmpeg
     ```
   - **Windows:** [ffmpeg.org](https://ffmpeg.org/download.html) dan yuklab `PATH` ga qo‘shing.

---

## 🚀 O‘rnatish va ishga tushirish

1. **Paketlar o‘rnatish:**
   ```bash
   npm install
   ```

2. **Muhit o‘zgaruvchilarini sozlash (`.env`):**
   ```bash
   cp .env.example .env
   ```
   `.env` faylida kamida quyidagilarni kiriting:
   - `BOT_TOKEN` — `@BotFather` dan olingan Telegram bot tokeni.
   - `ADMIN_IDS` — Telegram User ID raqamingiz (`@userinfobot` dan olinadi).
   - *(Ixtiyoriy)* `PLATE_RECOGNIZER_TOKEN` — agar bulutli ANPR aniqligini xohlasangiz; bo‘sh qoldirsangiz lokal oflayn OCR ishlaydi.

3. **Kameralarni sozlash (`cameras.json`):**
   ```bash
   cp cameras.example.json cameras.json
   ```
   Yoki botni ishga tushirgandan so‘ng Telegramda `/add` buyrug‘i orqali qo‘shing.

4. **Ishga tushirish:**
   ```bash
   npm run dev
   ```
   Production rejimi:
   ```bash
   npm run build
   npm start
   ```

---

## 📱 Telegram buyruqlari

| Buyruq | Vazifasi |
| --- | --- |
| `/start` yoki `/menu` | Bosh boshqaruv panelini ochish |
| `/cameras` | Kameralar ro‘yxati va boshqaruvi |
| `/snap` | Barcha kameralardan rasm olish (yoki `/snap cam_id`) |
| `/clip` | Kameradan MP4 video yozib olish (yoki `/clip cam_id`) |
| `/plates` | Aniqlangan mashina raqamlari tarixi (yoki `/plates 01A`) |
| `/status` | Kameralar aloqa holati (`online/offline`) |
| `/arm` | Barcha kameralarda harakat + video + raqam nazoratini yoqish |
| `/disarm` | Harakat nazoratini o‘chirish |
| `/add` | Yangi kamera qo‘shish (qadamma-qadam) |
| `/cancel` | Joriy jarayonni bekor qilish |
| `/help` | Buyruqlar ro‘yxati |

---

## 🔄 24/7 Fon rejimida ishlatish (`PM2` yoki `systemd`)

Bot o‘chib qolmasdan 24 soat ishlashi uchun **PM2** dan foydalaning (Ubuntu VPS va Termux Ubuntu da ishlaydi):

```bash
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
```

*(Faqat VPS/Linux serverda server qayta yoqilganda ham o‘zi tushishi uchun: `pm2 startup`)*

---

## 🧪 Testlar va tekshiruv

```bash
npm run typecheck
npm test
npm run build
```
