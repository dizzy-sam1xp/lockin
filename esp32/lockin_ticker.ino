/*
  LockIn Ticker — STARTER SKETCH (not finished, not tested on hardware)
  ---------------------------------------------------------------------
  ESP32 pulls today's tasks from the LockIn server on the PC and shows
  them on an OLED. Button 1 scrolls, button 2 marks the task done,
  the buzzer beeps on completion.

  Finish this together with Saksham when the parts arrive. See README.md
  in this folder for the plan and wiring.

  Libraries (Arduino IDE -> Library Manager):
    - Adafruit SSD1306
    - Adafruit GFX Library
    - ArduinoJson
  Board: DOIT ESP32 DEVKIT V1
*/

#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

// ===== TODO: fill these in when setting up =====
const char* WIFI_SSID     = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* SERVER_IP     = "192.168.1.42";   // PC's LAN IP (ipconfig on Windows)
const int   SERVER_PORT   = 8788;
// ===============================================

// Pins (settled wiring)
#define BTN_SCROLL_PIN 32   // button 1 -> GND, INPUT_PULLUP
#define BTN_DONE_PIN   33   // button 2 -> GND, INPUT_PULLUP
#define BUZZER_PIN     25   // active buzzer signal
// OLED I2C: SDA GPIO21, SCL GPIO22, address 0x3C

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 32   // TODO: change to 64 if the OLED is the 0.96" 128x64 one
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

// Task list kept in memory (refreshed from the server)
struct TaskItem { String id; String title; bool done; };
TaskItem tasks[40];
int taskCount = 0;
int currentIndex = 0;

void beep(int ms) {
  digitalWrite(BUZZER_PIN, HIGH);
  delay(ms);
  digitalWrite(BUZZER_PIN, LOW);
}

void fetchTasks() {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  String url = "http://" + String(SERVER_IP) + ":" + String(SERVER_PORT) + "/api/tasks?today=true";
  http.begin(url);
  int code = http.GET();
  if (code == 200) {
    JsonDocument doc;
    if (deserializeJson(doc, http.getString()) == DeserializationError::Ok) {
      taskCount = 0;
      for (JsonObject t : doc.as<JsonArray>()) {
        if (t["done"]) continue;  // ticker shows pending tasks only
        if (taskCount < 40) {
          tasks[taskCount].id    = t["id"].as<String>();
          tasks[taskCount].title = t["title"].as<String>();
          tasks[taskCount].done  = false;
          taskCount++;
        }
      }
      if (currentIndex >= taskCount) currentIndex = 0;
    }
  }
  http.end();
}

void markCurrentDone() {
  if (taskCount == 0) return;
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  String url = "http://" + String(SERVER_IP) + ":" + String(SERVER_PORT) + "/api/tasks/" + tasks[currentIndex].id;
  http.begin(url);
  http.addHeader("Content-Type", "application/json");
  int code = http.PATCH("{\"done\":true}");
  http.end();
  if (code == 200) {
    beep(150); delay(80); beep(300);   // celebration beep
    fetchTasks();
  }
}

void showCurrent() {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  if (taskCount == 0) {
    display.println("LockIn: all done!");
    display.println("Nothing pending today.");
  } else {
    display.print("Task ");
    display.print(currentIndex + 1);
    display.print("/");
    display.println(taskCount);
    display.println();
    display.println(tasks[currentIndex].title);  // TODO: word-wrap long titles
  }
  display.display();
}

bool pressed(int pin) {
  // INPUT_PULLUP: pressed = LOW. Simple debounce.
  if (digitalRead(pin) == LOW) {
    delay(40);
    if (digitalRead(pin) == LOW) {
      while (digitalRead(pin) == LOW) delay(10);  // wait for release
      return true;
    }
  }
  return false;
}

void setup() {
  Serial.begin(115200);
  pinMode(BTN_SCROLL_PIN, INPUT_PULLUP);
  pinMode(BTN_DONE_PIN, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  Wire.begin(21, 22);
  if (!display.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    Serial.println("OLED not found at 0x3C");
  }
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.println("LockIn connecting...");
  display.display();

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) delay(500);
  Serial.println("WiFi connected: " + WiFi.localIP().toString());

  fetchTasks();
  showCurrent();
  beep(120);
}

unsigned long lastFetch = 0;
void loop() {
  if (pressed(BTN_SCROLL_PIN)) {
    if (taskCount > 0) currentIndex = (currentIndex + 1) % taskCount;
    showCurrent();
  }
  if (pressed(BTN_DONE_PIN)) {
    markCurrentDone();
    showCurrent();
  }
  if (millis() - lastFetch > 60000) {  // refresh every minute
    lastFetch = millis();
    fetchTasks();
    showCurrent();
  }
  delay(20);
}
