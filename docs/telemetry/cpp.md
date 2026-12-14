# C++ SDK

One header for **C++17**. It sends with **libcurl**, or with your own HTTP code.

## Get it

```bash
curl -O https://apps.example.com/assets/sdk/kofra_telemetry.hpp
```

Link with libcurl (`-lcurl`, or `find_package(CURL)` in CMake).

## Start reporting

```cpp
#include "kofra_telemetry.hpp"

int main() {
    kofra::init("https://apps.example.com", "kti_…", "1.4.0");   // key from the app's Insights page
    // ...
}
```

`init` sends a `session` event, starts a background thread that sends events, and flushes at exit.

## Track what people do

```cpp
kofra::track("report.exported", {{"rows", 1200}, {"format", "csv"}, {"ok", true}});
```

Property values can be text, numbers or `true`/`false`.

## Report errors

```cpp
try { export_report(); }
catch (const std::exception& e) { kofra::capture_exception(e); }       // an error

kofra::capture_message("SerialError", "port 7 not responding");        // not an exception
```

Pass `fatal = true` to `capture_exception` to report a crash. C++ has no portable stack trace, so
pass your own as the last argument if you have one. Without it, issues are grouped by the exception
type and message.

## Crashes

`init` installs a `std::terminate` handler, so an uncaught exception is reported as a crash and sent
before the program ends. Your previous handler still runs afterwards.

Call `kofra::install_signal_handlers()` to also report `SIGSEGV`, `SIGABRT`, `SIGFPE` and `SIGILL`.
This is best effort: it isn't async-signal-safe, so on a badly corrupted process the report may not get
out. For hard native crashes, use a crash reporter such as Crashpad or Breakpad for the dump and
this SDK for everything else.

Pass `auto_capture = false` to `init` to skip both.

## Sending

Events are sent every 5 seconds, when 50 are waiting, at exit, and straight away for a crash. If the
store can't be reached, up to 500 events wait for the next send. `kofra::flush()` sends now.

## Your own HTTP stack

Define `KOFRA_NO_CURL` before including the header, then give it a function that POSTs the body:

```cpp
#define KOFRA_NO_CURL
#include "kofra_telemetry.hpp"

kofra::set_transport([](const std::string& url, const std::string& key, const std::string& body) {
    // POST body to url with the headers  content-type: application/json  and  x-kofra-key: <key>
    // return true when the response is 2xx
    return my_http_post(url, key, body);
});
kofra::init(...);
```

## Options

| Argument | Default | Meaning |
| --- | --- | --- |
| `server` | required | Store address |
| `key` | required | The app's ingest key |
| `version` | required | Your app's version |
| `auto_capture` | `true` | Report `std::terminate` as a crash |
| `flush_interval_seconds` | `5.0` | Seconds between sends |

The device ID is a random UUID kept in `~/.kofra/device-id` (`%USERPROFILE%` on Windows).
