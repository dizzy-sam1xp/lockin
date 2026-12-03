# LockIn ESP32 Ticker — planned integration

A starter, to be finished together with Saksham when his ESP32 parts arrive
(30-pin CP2102 board, OLED, buttons, buzzer — expected 3–4 Dec 2026).
Nothing here is final; `lockin_ticker.ino` is a skeleton with TODOs.

## How it will work

1. LockIn runs on the PC: `node server.js` (port **8788**).
2. The ESP32 joins the same Wi-Fi and fetches today's pending tasks
   for its owner (LockIn is multi-user now, so the request carries the
   owner's personal API key — the "ESP32 API key" button in the app —
   as the `x-api-key` header):
   `GET http://<PC-LAN-IP>:8788/api/tasks?today=true`
   (the server listens on 0.0.0.0, so it's reachable on the LAN —
   find the PC's LAN IP with `ipconfig` on Windows, e.g. 192.168.1.42.)
3. Tasks are shown one at a time (or as a short list) on the OLED.
4. **Button 1** scrolls to the next task. **Button 2** marks the shown
   task done: `PATCH /api/tasks/<id>` with `{"done": true}`.
5. When a task is marked done, the **active buzzer beeps** in celebration.
6. The ticker re-fetches every so often so the PC and the ticker stay in sync.

## Wiring (settled list)

| Part | Connection |
|---|---|
| OLED (I2C, address 0x3C) | SDA → GPIO21, SCL → GPIO22, VCC → 3V3, GND → GND |
| Button 1 (scroll) | GPIO32 → button → GND (uses INPUT_PULLUP) |
| Button 2 (mark done) | GPIO33 → button → GND (uses INPUT_PULLUP) |
| Active buzzer module | Signal → GPIO25, VCC → 3V3/5V, GND → GND |

## Libraries (Arduino IDE → Library Manager)

- Adafruit SSD1306
- Adafruit GFX Library
- ArduinoJson

Board: DOIT ESP32 DEVKIT V1 (or the matching ESP32 Dev Module entry).

## TODO when the parts arrive

- Fill in Wi-Fi SSID/password and the PC's LAN IP in the sketch.
- Test the OLED, buttons and buzzer one at a time before combining.
- Tune the OLED layout for the actual display size (0.91" vs 0.96").
