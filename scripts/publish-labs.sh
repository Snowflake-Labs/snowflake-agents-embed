#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# Builds the next Snowflake-Labs release: one squashed commit of <ref>'s tree, minus the internal-only paths in
# LABS_EXCLUDE, on top of labs/main. Scans it (gitleaks, placeholder hosts) and prints the release-branch push; never pushes.
# Usage: scripts/publish-labs.sh -m "<message>" [--ref main] [--remote labs]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# shellcheck source=scripts/lib/log.sh
source scripts/lib/log.sh

# GitHub Actions is not enabled on Snowflake-Labs (or Snowflake-Solutions), so no workflows ship; CI runs locally.
# The live e2e workflows also read Snowflake credentials from repo secrets on self-hosted runners.
LABS_EXCLUDE=(
  '.github/workflows/*'
)

msg='' ref=main remote=labs
while [[ $# -gt 0 ]]; do
  case "$1" in
    -m) msg="${2:-}"; shift 2 ;;
    --ref) ref="${2:-}"; shift 2 ;;
    --remote) remote="${2:-}"; shift 2 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "$msg" ]] || die 'usage: scripts/publish-labs.sh -m "<message>" [--ref main] [--remote labs]'
git remote get-url "$remote" >/dev/null 2>&1 || die "no git remote '$remote'"
command -v gitleaks >/dev/null || die 'gitleaks is required (brew install gitleaks)'

step "Fetch $remote"
git fetch -q "$remote"
base="$(git rev-parse --verify "$remote/main^{commit}")"
src="$(git rev-parse --verify "$ref^{commit}")"
info "base $remote/main ${base:0:12}, source $ref ${src:0:12}"

step 'Build the filtered tree'
idx="$(mktemp)"; out="$(mktemp -d)"
trap 'rm -rf "$idx" "$out"' EXIT
GIT_INDEX_FILE="$idx" git read-tree "$src"
for pat in "${LABS_EXCLUDE[@]}"; do
  GIT_INDEX_FILE="$idx" git rm -r --cached -q --ignore-unmatch -- "$pat"
done
tree="$(GIT_INDEX_FILE="$idx" git write-tree)"
c="$(git commit-tree "$tree" -p "$base" -m "$msg")"
info "commit ${c:0:12} ($(git diff --shortstat "$base" "$c" | sed 's/^ //'))"

step 'Check excluded paths are absent'
# ls-tree does not glob its pathspecs, so match each path in bash.
while IFS= read -r path; do
  for pat in "${LABS_EXCLUDE[@]}"; do
    # shellcheck disable=SC2053 # $pat is a glob on purpose
    [[ "$path" == $pat ]] && die "excluded path still in the tree: $path"
  done
done < <(git ls-tree -r --name-only "$c")
info 'ok'

step 'Scan'
gitleaks git --config .gitleaks.toml --no-banner --redact --log-opts="$base..$c" || die 'gitleaks found leaks'
git archive "$c" | tar -x -C "$out"
(cd "$out" && git init -q && git add -A && bash scripts/check-placeholder-hosts.sh) || die 'placeholder host check failed'

step 'Ready. Check new screenshots for names, emails and real hosts, then push to a release branch and open a PR'
info "(an org ruleset needs a PR, the security-bot check and one approval; squash-merge it):"
echo "  git push $remote $c:refs/heads/release/$(date -u +%Y-%m-%d)"
