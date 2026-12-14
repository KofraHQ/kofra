# HTTP API and other languages

Any program that can send an HTTPS request can report to Kofra. There's one endpoint:

```http
POST /ingest/v1/events
Content-Type: application/json
X-Kofra-Key: kti_…

{ "events": [ { "type": "session", "version": "1.4.0", "os": "windows", "deviceId": "…", "sessionId": "…" } ] }
```

- Up to **100 events** per request, **512 KB** per body.
- The key can also go in the query string, `?key=kti_…`, for clients that can't set headers
  (such as `navigator.sendBeacon`).
- The response is `202 {"accepted": <n>}`. Errors: `401` (bad key), `422` (invalid events,
  with details), `429` (more than 1,200 events a minute for the app).
- The endpoint allows requests from any origin (CORS), so browsers can call it directly.

The full field list is in the [event format reference](/reference/events).

## What a good client does

1. Make a random **device ID** on first run and keep it (a file in the app's data folder).
2. Make a random **session ID** each time the app starts, and send a `session` event.
3. Queue events and send them in batches every few seconds, and at exit.
4. Catch unhandled exceptions, send a `crash` with the stack trace, flush, then let the app
   end.
5. Never let telemetry break the app: ignore network errors, keep a bounded queue.

## curl

```bash
curl -X POST https://apps.example.com/ingest/v1/events \
  -H "content-type: application/json" -H "x-kofra-key: $KOFRA_KEY" \
  -d '{"events":[
        {"type":"session","version":"1.4.0","os":"linux","arch":"x64","deviceId":"d-1","sessionId":"s-1"},
        {"type":"event","name":"report.exported","props":{"rows":1200},"deviceId":"d-1","sessionId":"s-1"},
        {"type":"crash","name":"IOError","message":"Disk full","stack":"at save (report.c:88)","deviceId":"d-1","sessionId":"s-1"}
      ]}'
```

## C# / .NET

There is a ready-made [.NET SDK](./dotnet). The raw call, if you prefer it:

```csharp
using System.Net.Http.Json;
using System.Runtime.InteropServices;

public static class Kofra
{
    static readonly HttpClient Http = new() { BaseAddress = new Uri("https://apps.example.com") };
    static readonly string Session = Guid.NewGuid().ToString();
    static string Device = "";
    static string Version = "";

    public static void Init(string key, string version)
    {
        Http.DefaultRequestHeaders.Add("x-kofra-key", key);
        Version = version;
        var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MyTool", "device-id");
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        if (!File.Exists(file)) File.WriteAllText(file, Guid.NewGuid().ToString());
        Device = File.ReadAllText(file);

        Send(new { type = "session" });
        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
        {
            var ex = (Exception)e.ExceptionObject;
            Send(new { type = "crash", name = ex.GetType().Name, message = ex.Message, stack = ex.ToString() }).Wait(3000);
        };
    }

    public static Task Track(string name, object? props = null) => Send(new { type = "event", name, props });
    public static Task Error(Exception ex) => Send(new { type = "error", name = ex.GetType().Name, message = ex.Message, stack = ex.ToString() });

    static async Task Send(object e)
    {
        var ev = new Dictionary<string, object?>(e.GetType().GetProperties().ToDictionary(p => p.Name, p => p.GetValue(e)))
        {
            ["version"] = Version, ["os"] = "windows",
            ["arch"] = RuntimeInformation.OSArchitecture.ToString().ToLowerInvariant(),
            ["deviceId"] = Device, ["sessionId"] = Session,
        };
        try { await Http.PostAsJsonAsync("/ingest/v1/events", new { events = new[] { ev } }); }
        catch { /* never let telemetry break the app */ }
    }
}

// Program.cs
Kofra.Init("kti_…", "1.4.0");
await Kofra.Track("report.exported", new { rows = 1200 });
```

For WPF and WinForms, also hook `Application.DispatcherUnhandledException` or
`Application.ThreadException`.

## C++ (libcurl)

There is a ready-made [C++ SDK](./cpp). The raw call, if you prefer it:

```cpp
#include <curl/curl.h>
#include <string>

// Sends one event. Call from a background thread in real apps.
void kofra_send(const std::string& key, const std::string& eventJson) {
    CURL* curl = curl_easy_init();
    if (!curl) return;
    std::string body = "{\"events\":[" + eventJson + "]}";
    struct curl_slist* h = nullptr;
    h = curl_slist_append(h, "content-type: application/json");
    h = curl_slist_append(h, ("x-kofra-key: " + key).c_str());
    curl_easy_setopt(curl, CURLOPT_URL, "https://apps.example.com/ingest/v1/events");
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, h);
    curl_easy_setopt(curl, CURLOPT_POSTFIELDS, body.c_str());
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 5L);
    curl_easy_perform(curl);              // errors are ignored on purpose
    curl_slist_free_all(h);
    curl_easy_cleanup(curl);
}

// kofra_send(key, R"({"type":"session","version":"2.1.0","os":"windows","deviceId":"…","sessionId":"…"})");
```

Use a JSON library (nlohmann/json, RapidJSON) to escape messages and stack traces properly.

## Go

```go
type Event struct {
	Type      string         `json:"type"`
	Name      string         `json:"name,omitempty"`
	Message   string         `json:"message,omitempty"`
	Stack     string         `json:"stack,omitempty"`
	Version   string         `json:"version,omitempty"`
	OS        string         `json:"os,omitempty"`
	Arch      string         `json:"arch,omitempty"`
	DeviceID  string         `json:"deviceId,omitempty"`
	SessionID string         `json:"sessionId,omitempty"`
	Props     map[string]any `json:"props,omitempty"`
}

func send(key string, events ...Event) {
	body, _ := json.Marshal(map[string]any{"events": events})
	req, _ := http.NewRequest("POST", "https://apps.example.com/ingest/v1/events", bytes.NewReader(body))
	req.Header.Set("content-type", "application/json")
	req.Header.Set("x-kofra-key", key)
	if res, err := http.DefaultClient.Do(req); err == nil {
		res.Body.Close()
	}
}

// send(key, Event{Type: "session", Version: "1.4.0", OS: runtime.GOOS, Arch: runtime.GOARCH, DeviceID: id, SessionID: sid})
// defer func() { if r := recover(); r != nil { send(key, Event{Type: "crash", Name: "panic", Message: fmt.Sprint(r), Stack: string(debug.Stack())}); panic(r) } }()
```

## PowerShell

```powershell
$event = @{ type = "event"; name = "script.finished"; version = "1.0.0"; os = "windows"; props = @{ machines = 12 } }
Invoke-RestMethod -Method Post -Uri "https://apps.example.com/ingest/v1/events" `
  -Headers @{ "x-kofra-key" = $env:KOFRA_KEY } -ContentType "application/json" `
  -Body (@{ events = @($event) } | ConvertTo-Json -Depth 5)
```

## Firmware and devices

Microcontrollers rarely speak HTTPS to the store directly. Two common patterns:

- **Through a gateway.** The device reports over its usual link (UART, CAN, MQTT, BLE) and the
  gateway or the PC tool that talks to it sends events to Kofra, with the device's serial
  number as `deviceId` and the firmware version as `version`.
- **Direct, from a connected device** (ESP32, cellular modems): send one small JSON POST at
  boot (`session`) and after a watchdog or fault reset (`crash`, with the reset reason as
  `name` and the fault registers as `stack`).

```c
// ESP-IDF: after boot
const char *body =
  "{\"events\":[{\"type\":\"session\",\"version\":\"3.1.7\",\"os\":\"firmware\",\"arch\":\"esp32\","
  "\"deviceId\":\"SN-24001\",\"sessionId\":\"boot-42\"}]}";
esp_http_client_config_t cfg = { .url = "https://apps.example.com/ingest/v1/events", .method = HTTP_METHOD_POST };
esp_http_client_handle_t c = esp_http_client_init(&cfg);
esp_http_client_set_header(c, "content-type", "application/json");
esp_http_client_set_header(c, "x-kofra-key", CONFIG_KOFRA_KEY);
esp_http_client_set_post_field(c, body, strlen(body));
esp_http_client_perform(c);
esp_http_client_cleanup(c);
```

Keep the ingest key out of public firmware images if devices leave your control; it can only
send data for that app, and you can replace it on the Insights page.
