# Platform detection

Every file in a release has a **platform**: an operating system and a CPU. Visitors are offered
the file that matches their device, so getting this right matters.

## From the file name

Kofra reads the platform from the file's extension:

| File | Platform |
| --- | --- |
| `.msi` `.msix` `.msixbundle` `.appx` `.exe` | Windows |
| `.deb` `.rpm` `.AppImage` `.snap` `.flatpak` | Linux |
| `.dmg` `.pkg` | macOS |
| `.apk` `.aab` | Android |
| `.ipa` | iOS |
| `.bin` `.hex` `.img` `.elf` `.uf2` `.fw` `.dfu` | Firmware |
| `.whl` | From the wheel's platform tag (`win_amd64`, `manylinux…`, `macosx…`), otherwise any platform |
| A name containing `windows-`, `win64_`, `macos-`, `darwin-`, `linux-` … | That OS |
| Anything else (`.vsix`, `.zip`, `.tar.gz`, …) | Any platform |

…and the CPU from words in the name:

| In the name | CPU |
| --- | --- |
| `x64`, `amd64`, `x86_64`, `win64` | x64 |
| `arm64`, `aarch64` | ARM64 |
| `armv7`, `armhf`, `arm32` | ARM 32-bit |
| `x86`, `i386`, `i686`, `win32` | x86 |
| `universal`, `fat` | Universal |
| nothing | Any CPU |

So these names just work:

```
my-tool-1.4.0-x64.msi          → Windows x64
my-tool-1.4.0-arm64.msi        → Windows ARM64
my-tool_1.4.0_amd64.deb        → Linux x64
my-tool_1.4.0_arm64.deb        → Linux ARM64
my-tool-1.4.0.AppImage         → Linux, any CPU
my-tool-1.4.0-universal.dmg    → macOS universal
my-tool-1.4.0.apk              → Android
my_tool-1.4.0-py3-none-any.whl → any platform
my-tool-1.4.0.vsix             → any platform
```

## Overriding

- **In the browser**, change the OS and CPU next to each file before uploading.
- **From CI**, set `os` and `arch` for all files, or per file with `os:<file name>` and
  `arch:<file name>`. See [Publish from CI](./ci).

OS values: `windows`, `macos`, `linux`, `android`, `ios`, `web`, `firmware`, `any`.
CPU values: `x64`, `arm64`, `armv7`, `x86`, `universal`, `any`.

## How a visitor's device is detected

Kofra reads the browser's **client hints** (`Sec-CH-UA-Platform`, `Sec-CH-UA-Arch`) where the
browser sends them, otherwise the user agent. Browsers don't always report the CPU; when it
can't tell, Kofra assumes x64 on Windows and Linux. People can
choose their device on **All apps**.

## Which file is offered

For each app, Kofra scores every file in the latest release and offers the best:

1. same OS and same CPU;
2. same OS, file for any CPU (or universal);
3. same OS, when the visitor's CPU is unknown;
4. a file for any platform.

If nothing matches, the button becomes **See downloads** and lists every file.
