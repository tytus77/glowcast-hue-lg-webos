#!/bin/bash
# Reproducible cross-build of the huestream ARM binary + IPK, from a clean Linux box.
# Produces a statically-linked arm-linux-musleabi binary (runs on webOS 5 ARM)
# and packages the webOS IPK. No ARM hardware or LG toolchain required.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
WORK="${WORK:-/tmp/hsg-build}"
mkdir -p "$WORK"; cd "$WORK"

# 1. zig (provides the C cross-compiler + llvm-ar) via pip
python3 -m venv zigenv && . zigenv/bin/activate
pip install -q ziglang
cat > zcc  <<EOF
#!/bin/sh
exec python -m ziglang cc -target arm-linux-musleabi "\$@"
EOF
cat > zar  <<'EOF'
#!/bin/sh
exec python -m ziglang ar "$@"
EOF
cat > zranlib <<'EOF'
#!/bin/sh
exec python -m ziglang ranlib "$@"
EOF
chmod +x zcc zar zranlib
export PATH="$PWD/zigenv/bin:$PATH"

# 2. mbedTLS 2.28 static libs for ARM (DTLS-PSK + AES-GCM, self-contained)
[ -d mbedtls ] || git clone --depth 1 -b v2.28.9 https://github.com/Mbed-TLS/mbedtls.git
make -C mbedtls/library clean >/dev/null 2>&1 || true
make -C mbedtls/library CC="$PWD/zcc" AR="$PWD/zar" RANLIB="$PWD/zranlib" CFLAGS="-Os -fPIC -I../include"

# 3. flatcc: compiler (native) to generate readers + runtime objects for ARM
[ -d flatcc ] || git clone --depth 1 https://github.com/dvidelabs/flatcc.git
( cd flatcc && mkdir -p build && cd build && cmake -DFLATCC_TEST=OFF -DCMAKE_BUILD_TYPE=Release .. >/dev/null && make -j4 >/dev/null )
# schema from hyperion-webos
[ -d hw ] || git clone --depth 1 https://github.com/webosbrew/hyperion-webos.git hw
mkdir -p gen
flatcc/bin/flatcc -a -o gen hw/fbs/hyperion_request.fbs
flatcc/bin/flatcc -a -o gen hw/fbs/hyperion_reply.fbs
mkdir -p obj
for f in builder emitter refmap; do ./zcc -Os -Iflatcc/include -c flatcc/src/runtime/$f.c -o obj/$f.o; done

# 4. compile huestream (static)
./zcc -Os -static -Imbedtls/include -Iflatcc/include -Igen \
  "$HERE/huestream.c" obj/*.o \
  -Lmbedtls/library -lmbedtls -lmbedx509 -lmbedcrypto \
  -o huestream
file huestream

# 5. stage into service and package IPK with @webos-tools/cli
mkdir -p "$ROOT/service/bin"
cp huestream "$ROOT/service/bin/huestream"; chmod +x "$ROOT/service/bin/huestream"
npm install --no-save @webos-tools/cli >/dev/null 2>&1 || npm install -g @webos-tools/cli
mkdir -p "$ROOT/dist"
npx ares-package "$ROOT/app" "$ROOT/service" -o "$ROOT/dist"
echo "IPK in $ROOT/dist/"
