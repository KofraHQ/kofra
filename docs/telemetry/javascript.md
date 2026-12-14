# JavaScript SDK

One file, no dependencies, for **browsers**, **Node.js 18+** and **Electron**.

## Get it

Download it from your store and add it to your project:

```bash
curl -o src/kofra-telemetry.js https://apps.example.com/assets/sdk/kofra-telemetry.js
```

It's an ES module. With a bundler (Vite, webpack, esbuild) import it like any other file.

## Start reporting

Call `init` once, as early as possible:

```js
import { init, track, captureException } from "./kofra-telemetry.js";

init({
  server: "https://apps.example.com",
  key: "kti_…",                // from the app's Insights page
  version: "1.4.0",            // your app's version
});
```

`init` sends a `session` event and, unless you turn it off, reports uncaught errors as
crashes.

## Track what people do

```js
track("report.exported", { rows: 1200, format: "csv" });
track("flash.completed", { boards: 32, seconds: 41 });
```

Name events `noun.verb` in lowercase so they sort well. Keep properties small: numbers, short
strings and booleans. **Top events** on Insights counts events and the devices that sent them.

## Report errors

```js
try {
  await exportReport();
} catch (err) {
  captureException(err, { step: "export" });   // reported as an error
  showError(err);
}

// A failure you caught that ends the app anyway: report it as a crash.
captureException(err, { during: "startup" }, { fatal: true });
```

## Automatic capture

| Environment | Reported |
| --- | --- |
| Browser | `window` `error` events as crashes; unhandled promise rejections as errors |
| Node.js, Electron main process | `uncaughtException` as a crash (the SDK sends it, then exits with code 1); unhandled rejections as errors |

Turn it off with `autoCapture: false` and report errors yourself.

## Sending and batching

Events are queued and sent every 5 seconds, when 50 are waiting, or straight away for a
crash. In browsers, the queue is sent with `navigator.sendBeacon` when the page is hidden or
closed. If the store can't be reached, events stay queued (up to 500) and are sent with the next
batch. Call `flush()` to send now, for example before your own shutdown:

```js
import { flush } from "./kofra-telemetry.js";
await flush();
```

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `server` | required | Store address |
| `key` | required | The app's ingest key |
| `version` | — | Your app's version, shown per version on Insights |
| `deviceId` | see below | A stable ID for this installation |
| `autoCapture` | `true` | Report uncaught errors automatically |
| `flushInterval` | `5000` | Milliseconds between sends |

### Device ID

In browsers the SDK keeps a random ID in `localStorage`, so returning users count once. **Node.js
and Electron have no such storage**, so pass your own stable ID, or every run counts as a new
user:

```js
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const file = path.join(app.getPath("userData"), "device-id");
let deviceId;
try {
  deviceId = fs.readFileSync(file, "utf8");
} catch {
  deviceId = randomUUID();
  fs.writeFileSync(file, deviceId);
}

init({ server, key, version: app.getVersion(), deviceId });
```

## Electron

Call `init` in the **main process** for main-process crashes. For the renderer, load the SDK
in the page too (it uses the browser capture), with the same `deviceId` passed from the main
process. The ingest endpoint accepts requests from any origin, so pages loaded from `file://`
or a custom protocol can send too.

## Content Security Policy

If your web app sets a CSP, allow the store in `connect-src`:

```
Content-Security-Policy: connect-src 'self' https://apps.example.com
```
