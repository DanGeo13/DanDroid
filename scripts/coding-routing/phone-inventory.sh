#!/data/data/com.termux/files/usr/bin/bash
# Phase 9 pre-work: prints the phone facts docs/coding-routing/00-device-baseline.md needs.
# Read-only: installs nothing, changes nothing, needs no root, sends nothing anywhere.
# Run in Termux:  bash ~/DanDroid/scripts/coding-routing/phone-inventory.sh
# Then copy the output into the chat (it contains no passwords or keys).
echo "== Hardware"
echo "model: $(getprop ro.product.marketname 2>/dev/null || getprop ro.product.model)"
echo "soc: $(getprop ro.soc.manufacturer 2>/dev/null) $(getprop ro.soc.model 2>/dev/null) / $(getprop ro.board.platform 2>/dev/null)"
echo "cpu cores: $(nproc)"
awk '/MemTotal|MemAvailable/ {printf "%s %.1f GB\n", $1, $2/1048576}' /proc/meminfo
df -h "$HOME" | tail -1 | awk '{print "storage free (Termux home): " $4}'
echo "== Termux"
echo "termux version: ${TERMUX_VERSION:-unknown}"
grep -h '^deb' "$PREFIX/etc/apt/sources.list" "$PREFIX"/etc/apt/sources.list.d/*.list 2>/dev/null | head -3
for p in llama-cpp nodejs python curl git termux-api; do
  if dpkg -s "$p" >/dev/null 2>&1; then echo "pkg $p: installed $(dpkg -s "$p" | awk '/^Version/ {print $2}')"; else echo "pkg $p: not installed"; fi
done
echo "== Local AI servers (this phone only)"
for port in 8080 8081 11434 1234; do
  r=$(curl -s --max-time 3 "http://127.0.0.1:$port/v1/models" 2>/dev/null | head -c 300)
  [ -n "$r" ] && echo "port $port: $r" || echo "port $port: nothing answering"
done
command -v llama-server >/dev/null && echo "llama-server: $(command -v llama-server)" || echo "llama-server: not found"
ls -la "$HOME/models" 2>/dev/null | head -10 || echo "no ~/models folder"
echo "== Network"
ip -4 addr 2>/dev/null | awk '/inet / && $2 !~ /^127/ {print "ipv4: " $2 " (" $NF ")"}'
echo "== Thermal / battery"
if command -v termux-battery-status >/dev/null; then termux-battery-status; else echo "termux-battery-status not available (install the Termux:API app and pkg termux-api)"; fi
for z in /sys/class/thermal/thermal_zone*/; do t=$(cat "$z/temp" 2>/dev/null) && echo "$(cat "$z/type" 2>/dev/null): $((t/1000)) C"; done 2>/dev/null | head -8
