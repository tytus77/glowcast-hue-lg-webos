# GlowCast for Hue — instalacja i test (PL)

Natywna aplikacja webOS na **zrootowany telewizor LG** (testowana na LG OLED GX,
webOS 5), która synchronizuje światła **Philips Hue** z obrazem na TV — z
dowolnego źródła, w tle, bez PC. Treści z DRM (np. Netflix wewnątrz TV)
przechwytują się na czarno — to ograniczenie platformy, nie aplikacji.

> Projekt nieoficjalny, niezwiązany z Philips Hue ani LG.

---

## Co jest potrzebne (jednorazowo)

1. **Root + Homebrew Channel** na telewizorze.
2. **PicCap** (przechwytywanie obrazu) — zainstaluj z Homebrew Channel. To jedyny
   dodatkowy komponent; ta aplikacja go nie zastępuje, tylko odbiera od niego obraz.
3. **Mostek Philips Hue v2** (kwadratowy) z gotową strefą **Entertainment** w aplikacji Hue.

## Krok 1 — Ustaw PicCap

Uruchom PicCap i ustaw:
- Adres odbiorcy: **`127.0.0.1`**, port **`19400`**.
- Format: **RGB** (NV12 **wyłączone**).
- Backend: **vtcapture** (dla GX / webOS 5).
- Włącz **Autostart** PicCap (żeby przechwytywanie ruszało też po restarcie).
- W TV wyłącz opcje „AI obrazu" (Ustawienia → Ogólne → Usługa AI) — kolidują z przechwytywaniem.

## Krok 2 — Zainstaluj IPK

Pobierz najnowszy `com.tytus77.glowcast_<wersja>_all.ipk` i zainstaluj jedną z metod:

- **Device Manager** (webosbrew): *Apps → Install from URL/file*.
- **Tryb dewelopera + ares-install:**
  ```sh
  ares-install --device <tv> com.tytus77.glowcast_<wersja>_all.ipk
  ```
- **SSH (skoro masz roota):**
  ```sh
  scp com.tytus77.glowcast_<wersja>_all.ipk root@IP_TV:/tmp/gc.ipk
  ssh root@IP_TV "luna-send -i -f luna://com.webos.appInstallService/dev/install \
    '{\"id\":\"com.tytus77.glowcast\",\"ipkUrl\":\"/tmp/gc.ipk\",\"subscribe\":true}'"
  ```

Po instalacji na liście aplikacji pojawi się **GlowCast for Hue**.

## Krok 3 — Uruchom aplikację

1. **Otwórz aplikację** — przy pierwszym uruchomieniu nada sobie uprawnienia root
   (przez Homebrew Channel), żeby działała automatyka i autostart.
2. **Znajdź i sparuj mostek** — kliknij, a gdy aplikacja poprosi, **naciśnij
   przycisk (link) na mostku Hue**. Jeśli nie wykryje mostka, wpisz jego IP ręcznie.
3. **Wybierz strefę Entertainment** (tę już ustawioną: taśmy + lampy).
4. **Włącz synchronizację.**

Pozycje świateł aplikacja czyta z mostka i sama mapuje strefy — nic nie układasz
ręcznie. Ustawienia i sparowanie są zapamiętywane i przeżywają restart.

## Opcje

- **Jasność** i **szybkość zmian** — suwaki na żywo.
- **Włączaj automatycznie z telewizorem** — sync wraca po włączeniu TV, gaśnie po wyłączeniu.
- **Tylko gdy ciemno** — start o **zachodzie słońca** (z regulacją ±90 min),
  gaśnięcie o świcie; wybierz miasto lub podaj własne współrzędne.
- **Język PL / EN** — przełącznik w prawym górnym rogu.

## Diagnostyka

W aplikacji karta **Automatyka** (uprawnienia, autostart, zdarzenia zasilania) i
**Diagnostyka** (DTLS, przechwytywanie, klatki, test kolorów). Jeśli lampy
reagują na „Test kolorów", ale nie na obraz — problem jest po stronie
przechwytywania (sprawdź PicCap: RGB, port 19400).

## Przebudowa od zera

`WORK=/tmp/hsg bash native/build.sh` odtwarza binarkę i IPK na czystym Linuksie
(zig + mbedTLS + flatcc, bez sprzętu ARM i bez SDK LG). Testy: `cd service && npm test`.
