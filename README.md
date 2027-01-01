# GlowCast for Hue
### LG webOS TVs (rooted)

**English** · [Polski](README.pl.md)

<img src="assets/icon-512.png" alt="GlowCast for Hue icon" width="120" align="right" />

A lightweight, native **webOS app for rooted LG TVs** that syncs your
**Philips Hue** lights to whatever is on the TV — from **any source**, in the
background, with **no PC** and no commercial Hue Sync Box.

> **Unofficial project.** Not affiliated with, endorsed by, or connected to
> Signify / Philips Hue or LG Electronics. "Philips Hue" and "LG" are trademarks
> of their respective owners. Developed and tested on the **LG OLED GX (2020,
> webOS 5)**; it should work on other rooted LG webOS TVs that have no official
> Hue sync, but only the GX is confirmed so far.

It is built around one goal: **dead-simple setup** (three taps — pair the bridge →
pick the entertainment area → Start). It does one thing only — sync the lights to
the picture — without the heavy Hyperion/HyperHDR stack.

The interface is **bilingual (Polish / English)** with a PL / EN switch in the
top-right corner; the choice is remembered.

## How it works

```
TV picture ──(hyperion-webos: libvtcapture native capture)──► local socket :19400
                                                                 │
                              service/ (Node, running on the TV) ◄┘
                                ├─ picture → zones (averaging)
                                ├─ temporal smoothing (anti-flicker)
                                └─ HueStream v2 → DTLS → Hue Bridge v2 :2100
                                                                 ▼
                                        LED strips around the TV + room lamps
```

- **Screen capture** reuses the proven, reverse-engineered native component
  **hyperion-webos** (the `libvtcapture` backend for GX / webOS 5). On-device
  capture on webOS 5 requires root; this is the one hard, platform-specific part.
- **Everything else is ours**: the Hue client (pairing + CLIP v2 + Entertainment
  v2 stream), the picture→zone mapping, smoothing, and packaging as a webOS app
  with autostart.
- **Zones come from the bridge**: light positions are already set in your Hue
  Entertainment area, so the app reads them from the bridge and maps them
  automatically — no manual layout.

## Features

- Color sync from **any HDMI source or TV app** (DRM content such as Netflix is
  captured black — the same limit as the commercial Hue Sync Box).
- **Brightness** and **change-speed** (smoothing) sliders — live, remembered.
- **Start automatically with the TV**: sync resumes when the TV turns on and
  stops when it turns off.
- **Only when it is dark outside** (optional): auto-start happens at sunset and
  turns off again at sunrise, computed offline from your location (no network, no
  light sensor). An adjustable **offset** (±90 min) shifts it earlier or later if
  you prefer. Pick a city, or choose **Other (coordinates)** and enter your
  latitude/longitude — works anywhere in the world.
- **Boot autostart** so the lights come back by themselves after a full reboot.
- A built-in **Automation** and **Diagnostics** panel (permissions, power events,
  DTLS/capture state) so problems are one screenshot away.

## Why a native C binary

webOS 5 ships **Node.js 8.12**, which cannot run modern pure-JS DTLS libraries
(and the Hue Entertainment v2 stream needs DTLS-PSK with AES-128-GCM). So:

- **data plane = a native C binary** (`native/huestream.c`): a flatbuffers server
  on `:19400` (receives frames from hyperion-webos), zone averaging, smoothing,
  and the DTLS stream to the bridge. Statically linked with **mbedTLS 2.28**,
  cross-compiled with **zig cc** for `arm-linux-musleabi` (no ARM hardware or LG
  SDK needed). Frame parsing via **flatcc** (same schema as hyperion-webos).
- **control plane = a JS luna service** (`service/`): discovery, pairing, CLIP v2
  start/stop, config writing, launching the binary, and TV-power automation.
- **UI = a webOS app** (`app/`): three steps, luna bus via `PalmServiceBridge`,
  no external JS.

## Requirements

- LG OLED **GX (2020)** or another webOS 5 TV, **rooted** with
  [Homebrew Channel](https://github.com/webosbrew/webos-homebrew).
- [**PicCap**](https://github.com/TBSniller/piccap) installed from the webosbrew
  Homebrew app store (this provides the native capture).
- A **Philips Hue Bridge v2** (square) with an **Entertainment area** already
  configured in the official Hue app.

## Install

1. **Root your TV** with the Homebrew Channel if you have not already.
2. **Install PicCap** from the Homebrew Channel app store. Open it and set:
   - Target: **127.0.0.1**, port **19400**
   - Format: **RGB** (turn NV12 **OFF**)
   - Backend: **vtcapture**
   - Turn its own **Autostart ON** (so capture also starts at boot).
3. **Install GlowCast for Hue.** Download the latest
   `com.tytus77.glowcast_<version>_all.ipk` from the Releases, then either:
   - **Device Manager** (webosbrew): *Apps → Install from URL/file*, or
   - **Developer Mode + ares-install**:
     ```
     ares-install --device <tv> com.tytus77.glowcast_<version>_all.ipk
     ```
4. **Open GlowCast for Hue.** On first launch it grants its background service root
   rights via the Homebrew Channel (same mechanism PicCap uses) so TV-power
   automation and boot autostart can work.
5. **Pair**: tap *Find and pair the bridge*, then press the link button on the
   Hue Bridge. If discovery fails, enter the bridge IP manually.
6. **Pick your Entertainment area**, then tap **Start**.

That's it — the app remembers the pairing and settings across reboots.

## Tips / limitations

- **DRM apps** (Netflix, Disney+, Amazon) capture as a black screen — an OS-level
  limit shared with the Hue Sync Box. HDMI sources (console, player, Fire TV,
  Apple TV) and most apps work fine.
- Turn off the TV's **"AI Picture"** options (Settings → General → AI Service);
  they use the same buffer as capture and cause stalls.
- If the lights do not change color, open **Diagnostics**: if the color test
  works, DTLS is fine and the problem is capture (check PicCap's RGB/port).

## Build from source

- Rebuild the ARM binary and package the IPK on a clean Linux box:
  `WORK=/tmp/hsg bash native/build.sh` (needs Python 3, git, cmake; no ARM
  hardware required — it cross-compiles with zig).
- Run the JS unit tests: `cd service && npm test`.

## Project layout

```
app/        webOS frontend (IPK) — minimal setup UI, bilingual PL/EN
service/    background luna service (Node 8.12) + staged native binary
native/     huestream.c (C data plane) + build.sh (reproducible cross-build)
```

## Credits

Capture relies on [hyperion-webos](https://github.com/webosbrew/hyperion-webos)
and [PicCap](https://github.com/TBSniller/piccap). The Hue client, zone mapping,
smoothing, automation and packaging are original to this project.

## License

Released under the **MIT License** — see [`LICENSE`](LICENSE). Note that the
capture components this app builds on (hyperion-webos, PicCap) carry their own
licenses.
