# .NET SDK

One file for **.NET 6 or later** (C# 10), with no packages to install.

## Get it

```bash
curl -o kofra-telemetry.cs https://apps.example.com/assets/sdk/kofra-telemetry.cs
```

Add the file to your project.

## Start reporting

```csharp
Kofra.Telemetry.Init(
    server: "https://apps.example.com",
    key: "kti_…",            // from the app's Insights page
    version: "1.4.0");       // your app's version
```

`Init` sends a `session` event, starts sending in the background, sends what's left when the
process exits, and reports unhandled exceptions as crashes.

## Track what people do

```csharp
Kofra.Telemetry.Track("report.exported", new { rows = 1200, format = "csv" });
```

Properties can be an anonymous object or a dictionary.

## Report errors

```csharp
try { ExportReport(); }
catch (Exception ex)
{
    Kofra.Telemetry.CaptureException(ex, props: new { step = "export" });   // an error
    throw;
}
```

Pass `fatal: true` to report it as a crash. The stack trace is `ex.ToString()`, so inner
exceptions are included.

## Automatic capture

`Init` listens to `AppDomain.UnhandledException` (reported as a crash and sent before the process
ends) and `TaskScheduler.UnobservedTaskException` (reported as an error). Your own handlers still
run. Turn it off with `autoCapture: false`.

For WPF, WinForms and ASP.NET, which catch exceptions before they become unhandled, call
`CaptureException` from `DispatcherUnhandledException`, `Application.ThreadException` or your
exception middleware.

## Sending

Events are sent every 5 seconds, when 50 are waiting, at exit, and straight away for a crash. If the
store can't be reached, up to 500 events wait for the next send. `Kofra.Telemetry.Flush()` sends now,
and `FlushAsync()` is the awaitable version.

The device ID is a random GUID kept in `~/.kofra/device-id` (your user profile folder on Windows).
