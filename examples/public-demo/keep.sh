#!/usr/bin/env bash
set -euo pipefail

cd "$1"
git add -A
if git diff --cached --quiet; then
  echo 'nothing new'
  exit 0
fi
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git commit --quiet -m "data: $2"
for _ in 1 2 3; do
  git push --quiet origin HEAD:demo-history && exit 0
  sleep 30
done
echo "::warning::Could not $2. The next night does it again."
exit 1
