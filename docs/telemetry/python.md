# Python SDK

One file for **Python 3.8+**, using only the standard library.

## Get it

```bash
curl -o kofra_telemetry.py https://apps.example.com/assets/sdk/kofra_telemetry.py
```

Put it next to your code, or in your package.

## Start reporting

```python
import kofra_telemetry as kofra

kofra.init(
    server="https://apps.example.com",
    key="kti_…",          # from the app's Insights page
    version="1.4.0",      # your app's version
)
```

`init` sends a `session` event, starts sending in the background, sends what's left when the
program exits, and reports uncaught exceptions as crashes.

## Track what people do

```python
kofra.track("report.exported", rows=1200, format="csv")
kofra.track("flash.completed", boards=32, seconds=41)
```

## Report errors

```python
try:
    export_report()
except Exception as e:
    kofra.capture_exception(e, step="export")    # reported as an error
    raise
```

Inside an `except` block you can leave out the exception: `kofra.capture_exception()` reports
the one being handled. Use `fatal=True` to report it as a crash.

## Automatic capture

`init` installs `sys.excepthook` (uncaught exceptions in the main thread) and
`threading.excepthook` (uncaught exceptions in other threads). Both report a crash, then call
the previous hook, so your existing handling still runs. `KeyboardInterrupt` isn't reported.

Turn it off with `auto_capture=False`.

## Sending

Events are sent from a background timer every 5 seconds, when 50 are waiting, at exit, and
straight away for a crash. If the store can't be reached, up to 500 events wait for the next
send. Call `kofra.flush()` to send now.

## Options

| Argument | Default | Meaning |
| --- | --- | --- |
| `server` | required | Store address |
| `key` | required | The app's ingest key |
| `version` | required | Your app's version |
| `auto_capture` | `True` | Report uncaught exceptions automatically |
| `flush_interval` | `5.0` | Seconds between sends |

The device ID is a random UUID kept in `~/.kofra/device-id`, shared by all your Python apps on
that machine.

## Frozen apps

The SDK works in apps built with PyInstaller, cx_Freeze or Nuitka. For GUI apps without a
console, uncaught exceptions in Qt or Tk callbacks may not reach `sys.excepthook`; report them
from your framework's error handler with `capture_exception`.
