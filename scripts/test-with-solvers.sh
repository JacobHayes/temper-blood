#!/usr/bin/env bash
# Run tests with the solver and the proof checker that some of `pkg/admit` and `pkg/serve` need. The first run
# downloads the pinned releases into bin/solvers, which git ignores, and nothing is installed on the machine.
#
#   ./scripts/test-with-solvers.sh [blood test args...]
#
# Tests pkg/admit and pkg/serve if no arguments are passed.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DIR="$ROOT/bin/solvers"
CVC5=cvc5-1.5.0
CVC5_SHA=1627d6a1debbb64d1f7ae3659233d8e14e1ac53db22c1f4e5663da8972ddd6a6
CARCARA=carcara-1.2.0
CARCARA_SHA=37fa4204911ea77c9a450fd4585cf9c434fc479b4b7cb572fae496102e6c9773

export PATH="$DIR/$CVC5:$DIR/$CARCARA:$PATH"

if ! command -v cvc5 >/dev/null || ! command -v carcara >/dev/null; then
  if [ "$(uname -sm)" != "Linux x86_64" ]; then
    echo "error: put cvc5 1.5.0 and carcara 1.2.0 on the PATH; README.md says where they come from" >&2
    exit 1
  fi
  mkdir -p "$DIR"
  WORK=$(mktemp -d "$DIR/get.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT
  # Fetches $1, which has to have the SHA-256 $2, as $3.
  get() {
    curl -fsSL --retry 3 -o "$3" "$1"
    echo "$2  $3" | sha256sum --check --quiet
  }
  get "https://github.com/cvc5/cvc5/releases/download/$CVC5/cvc5-Linux-x86_64-static.zip" "$CVC5_SHA" "$WORK/cvc5.zip"
  get "https://github.com/ufmg-smite/carcara/releases/download/$CARCARA/carcara-linux" "$CARCARA_SHA" "$WORK/carcara"
  mkdir -p "$DIR/$CVC5" "$DIR/$CARCARA"
  unzip -qjo "$WORK/cvc5.zip" '*/bin/cvc5' -d "$DIR/$CVC5"
  install -m 755 "$WORK/carcara" "$DIR/$CARCARA/carcara"
  rm -rf "$WORK"
fi

cd "$ROOT"
if [ $# -gt 0 ]; then exec blood test "$@"; fi
failed=0
for package in pkg/admit pkg/serve; do blood test "$package" || failed=1; done
exit $failed
