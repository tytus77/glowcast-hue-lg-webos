# GlowCast for Hue

[English](README.md) · **Polski**

Lekka, natywna aplikacja webOS na zrootowany telewizor LG (testowana na LG OLED
GX, webOS 5), która synchronizuje światła **Philips Hue** z obrazem na TV — z
**dowolnego źródła**, w tle, bez PC i bez komercyjnego Hue Sync Box.

> Projekt nieoficjalny. Niezwiązany z Signify / Philips Hue ani LG. „Philips
> Hue" i „LG" to znaki towarowe ich właścicieli. Potwierdzone działanie na LG
> OLED GX (2020); powinno działać na innych zrootowanych TV LG webOS bez
> oficjalnej synchronizacji Hue.

Projektowana pod jedno główne wymaganie autora: **banalnie prosta konfiguracja**
(trzy kliknięcia: sparuj mostek → wybierz strefę → Start). Robi tylko jedno —
sync świateł z obrazem — bez rozbudowanego stosu Hyperion/HyperHDR.

## Jak to działa

```
Obraz TV ──(hyperion-webos: libvtcapture, natywne przechwytywanie)──► lokalny socket
                                                                         │
                                        services/ (Node, w tle na TV) ◄──┘
                                          ├─ mapowanie obraz → strefy (uśrednianie)
                                          ├─ wygładzanie czasowe (anty-miganie)
                                          └─ HueStream v2 → DTLS → Hue Bridge v2 :2100
                                                                         ▼
                                                   Taśmy LED wokół TV + lampy w pokoju
```

- **Przechwytywanie obrazu** reużywa sprawdzonego, zreverse-engineeringowanego
  natywnego komponentu **hyperion-webos** (backend `libvtcapture` dla GX/webOS 5).
  To jedyna trudna, platformowa część — nie ma sensu (ani jak bez TV) pisać jej od zera.
- **Reszta jest nasza**: klient Hue (parowanie + CLIP v2 + strumień Entertainment v2),
  mapowanie obrazu na strefy, wygładzanie i pakowanie jako aplikacja webOS z autostartem.
- **Strefy czyta z mostka**: pozycje świateł są już ustawione w strefie Entertainment
  w aplikacji Hue, więc aplikacja pobiera je z mostka i mapuje automatycznie — zero ręcznego układania.

## Struktura

```
app/                 Frontend webOS (IPK) — minimalne UI setupu
  appinfo.json
  index.html  app.js
service/             Usługa w tle (Node / luna service)
  services.json  package.json
  src/
    hue/entertainment.js   Enkoder pakietów HueStream v2  [testowane]
    hue/bridge.js          Discovery, parowanie, CLIP v2, start/stop streamu
    pipeline/zones.js      Obraz → kolor na strefę (auto z pozycji)  [testowane]
    pipeline/smooth.js     Wygładzanie czasowe  [testowane]
    capture/source.js      Odbiór klatek z hyperion-webos
    main.js                Pętla sync (startSync)
    service.js             Metody luna dla frontendu + autostart
  test/                    Testy jednostkowe (node, bez TV)
```

## Architektura (dlaczego natywnie w C)

webOS 5 ma **Node.js 8.12**, który nie uruchomi nowoczesnych bibliotek DTLS w czystym JS
(a strumień Hue Entertainment v2 wymaga DTLS-PSK z AES-128-GCM). Dlatego:
- **data-plane = natywna binarka C** (`native/huestream.c`): serwer flatbuffers na :19400
  (odbiera klatki z hyperion-webos), uśrednianie stref, wygładzanie, i strumień DTLS do mostka.
  Linkowana statycznie z **mbedTLS 2.28**; kompilowana **zig cc** pod `arm-linux-musleabi`
  (bez sprzętu ARM i bez SDK LG). Parsowanie klatek przez **flatcc** (ten sam co hyperion-webos).
- **control-plane = usługa JS** (`service/`): discovery, parowanie, CLIP v2 start/stop,
  zapis configu i uruchomienie binarki. Działa na Node 8.12 (tylko HTTPS, bez DTLS).
- **UI = aplikacja webOS** (`app/`): 3 kroki, luna bus przez `PalmServiceBridge` (bez zewn. JS).

## Funkcje

- Synchronizacja kolorów z **dowolnego źródła HDMI lub aplikacji TV** (treści DRM,
  np. Netflix, przechwytują się na czarno — to samo ograniczenie ma Hue Sync Box).
- Suwaki **jasności** i **szybkości zmian** (na żywo, zapamiętywane).
- **Automatyczny start/stop z telewizorem** + **autostart po restarcie**.
- Tryb **„tylko gdy ciemno"**: start o **zachodzie słońca** (z regulacją ±90 min),
  gaśnięcie o świcie — liczone offline z lokalizacji (miasto z listy albo własne
  współrzędne), bez sieci i bez czujnika światła.
- **Przełącznik języka PL / EN**.

## Budowanie i instalacja

- Instalacja na TV: **patrz `INSTALL-pl.md`** (po angielsku: `README.md`).
- Przebudowa binarki + IPK na czystym Linuksie: **`WORK=/tmp/hsg bash native/build.sh`**.
- Testy JS: `cd service && npm test`.

## Ograniczenia platformy

- Treści z DRM w aplikacjach TV (Netflix/Disney+/Amazon) nie dają się przechwycić
  (czarny obraz) — to samo ograniczenie ma komercyjny Hue Sync Box. Źródła HDMI
  (konsola, odtwarzacz, FireStick, Apple TV) i większość apek działają.
- Wyłącz w TV opcje „AI obrazu" (Ustawienia → Ogólne → Usługa AI) — używają tego
  samego bufora co przechwytywanie i powodują przerwy.

## Licencja

MIT — patrz `LICENSE`. Komponenty przechwytywania (hyperion-webos, PicCap) mają
własne licencje.
