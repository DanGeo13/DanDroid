#!/usr/bin/env bash
# Phase 9 pre-work: prints the dev-machine facts for docs/coding-routing/00-device-baseline.md.
# Read-only: installs nothing and sends nothing. Optional: pass the phone's address to test it's reachable,
#   bash dev-inventory.sh 192.168.1.23:8080
echo "== Tools"
for c in node npm python3 pip3 git; do command -v $c >/dev/null && echo "$c: $($c --version 2>&1 | head -1)" || echo "$c: not found"; done
echo "== Coding agents' config"
[ -d "$HOME/.claude" ] && echo "Claude Code: ~/.claude/ exists" || echo "Claude Code: ~/.claude/ not found"
[ -f "$HOME/.aider.conf.yml" ] && echo "Aider: ~/.aider.conf.yml exists" || echo "Aider: no ~/.aider.conf.yml"
command -v aider >/dev/null && echo "aider: $(aider --version 2>&1 | head -1)"
if [ -n "$1" ]; then
  echo "== Phone reachable?"
  curl -s --max-time 5 "http://$1/v1/models" | head -c 300 || echo "no answer from http://$1"
  echo
fi
