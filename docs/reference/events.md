# Telemetry event format

`POST /ingest/v1/events` takes a JSON body with an `events` array of 1 to 100 objects.

```json
{
  "events": [
    {
      "type": "crash",
      "name": "PortTimeoutError",
      "message": "Port 5 not responding after 3 retries",
      "stack": "PortTimeoutError: Port 5 not responding\n    at UsbPort.flash (src/usb/port.js:88:11)",
      "version": "4.3.0",
      "os": "windows",
      "arch": "x64",
      "deviceId": "7f9c2c1e-6a43-4c0b-9a3e-2b1d5f0e8c11",
      "sessionId": "c2a1f0d4-1e9b-4d63-8f5a-90b7e3c4d2aa",
      "props": { "port": 5, "board": "STM32H723" },
      "timestamp": "2026-12-14T09:41:15.120Z"
    }
  ]
}
```

| Field | Type | Max | Notes |
| --- | --- | --- | --- |
| `type` | string | | **Required.** `session`, `event`, `error` or `crash` |
| `name` | string | 200 | Event name for `event` (e.g. `report.exported`); error class for `error` and `crash` (e.g. `TypeError`) |
| `message` | string | 4,000 | Error message |
| `stack` | string | 16,000 | Stack trace. The first frame is used for grouping |
| `version` | string | 64 | Your app's version |
| `os` | string | 40 | Suggested: `windows`, `macos`, `linux`, `android`, `ios`, `web`, `firmware` |
| `arch` | string | 20 | Suggested: `x64`, `arm64`, `x86`, `armv7` |
| `deviceId` | string | 80 | Stable random ID per installation. Used to count users |
| `sessionId` | string | 80 | Random ID per run. Used for crash-free sessions |
| `props` | object | | Any extra properties. Keep it small |
| `timestamp` | string or number | | ISO 8601 or milliseconds since 1970. Accepted up to 24 h in the past and 1 min in the future; otherwise the arrival time is used |

Unknown fields are ignored.

## Grouping

Errors and crashes are grouped into issues by a fingerprint of `type`, `name`, `message` (first
line, with numbers, hex values and UUIDs removed) and the first stack frame that isn't from
`node:internal`, without line and column numbers. Stack frames are recognised in JavaScript
(`at …`), Python (`File "…"`), C#/Java (`Method(File:line)`) and native (`#0 …`) formats.

## Responses

| Status | Body |
| --- | --- |
| `202` | `{ "accepted": 3 }` |
| `401` | Missing or invalid ingest key |
| `422` | Invalid events; `detail` lists the problems |
| `429` | More than 1,200 events in a minute for this app |
