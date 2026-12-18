#!/usr/bin/env bash
set -euo pipefail

mkdir -p "$2"
kept=$(cd "$2" && pwd)

cd "$1"
git add -A
if git diff --cached --quiet; then
  echo 'nothing new'
  exit 0
fi
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git commit --quiet -m "data: $3"
number=$(find "$kept" -name '*.patch' | wc -l)
git format-patch --quiet --binary --start-number "$((number + 1))" --output-directory "$kept" -1 HEAD
