#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Compile the firmware's real source for this PC against firmware/test/fake_idf
# and run it. Prints each program's serial transcript. Needs only a C compiler;
# with python3 present it also runs ESP-SDR's own tests on the copy in sdr-xw.
#   firmware/test/run.sh [output directory]
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-${TMPDIR:-/tmp}/espsdr-fw-host}
mkdir -p "$out"
flags="-std=gnu17 -Wall -Wextra -Werror -Wno-unused-function -g -fsanitize=address,undefined -fno-sanitize-recover=all -I $here/fake_idf"
caps="-DSOC_IEEE802154_SUPPORTED=1 -DSOC_WIFI_SUPPORT_5G=1 -DCONFIG_ESP_COEX_SW_COEXIST_ENABLE=1"
${CC:-cc} $flags $caps -I "$here/../sigsrc/main" "$here/sigsrc_host.c" "$here/../sigsrc/main/xw_proto.c" "$here/fake_idf/fake_idf.c" -o "$out/sigsrc_host"
"$out/sigsrc_host"
${CC:-cc} $flags $caps -I "$here/../sigsrc/main" "$here/sniffer_host.c" "$here/../sigsrc/main/xw_proto.c" "$here/fake_idf/fake_idf.c" -o "$out/sniffer_host"
"$out/sniffer_host"
${CC:-cc} $flags "$here/tone_host.c" "$here/fake_idf/fake_idf.c" -o "$out/tone_host"
"$out/tone_host"
# The same sources must also compile for chips with fewer radios: the C6 (802.15.4, no 5 GHz) and the C3 and S3 (neither).
for caps_other in "-DSOC_IEEE802154_SUPPORTED=1 -DCONFIG_ESP_COEX_SW_COEXIST_ENABLE=1" ""; do
  for image in sigsrc sniffer; do
    ${CC:-cc} -fsyntax-only -std=gnu17 -Wall -Wextra -Werror -Wno-unused-function -I "$here/fake_idf" -I "$here/../sigsrc/main" $caps_other "$here/../$image/main/main.c"
  done
done
echo "capability variants ok: sigsrc and sniffer compile with and without 802.15.4 and 5 GHz"
# The receiver's additions (firmware/sdr-xw), with and without a temperature sensor.
xw="$here/../sdr-xw"
for variant in "" "-DXW_TEST_NO_TSENS"; do
  ${CC:-cc} -std=gnu17 -Wall -Wextra -Werror -g -fsanitize=address,undefined -fno-sanitize-recover=all $variant -I "$here/fake_sdr" -I "$xw/main/common" "$here/sdrxw_host.c" "$xw/main/common/xw_health.c" -o "$out/sdrxw_host"
  "$out/sdrxw_host"
done
# ESP-SDR's own tests, on the copy as changed: they must all still pass.
if command -v python3 >/dev/null 2>&1; then
  (cd "$xw" && python3 -B -m unittest discover -s tests >"$out/esp-sdr-tests.log" 2>&1) || { tail -n 40 "$out/esp-sdr-tests.log"; echo "ESP-SDR's own tests FAILED on firmware/sdr-xw"; exit 1; }
  tail -n 3 "$out/esp-sdr-tests.log"
  echo "ESP-SDR's own tests pass on firmware/sdr-xw"
else
  echo "python3 not found: ESP-SDR's own tests were not run"
fi
