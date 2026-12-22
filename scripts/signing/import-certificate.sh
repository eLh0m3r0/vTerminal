#!/bin/sh
# Puts the signing certificate (.p12) into a keychain of its own, so that `codesign` can use it
# without any prompt: the keychain has its own password, never locks by itself, and its key may
# be used by Apple's signing tools (partition list). It is NOT added to the keychain search list;
# scripts/package.mjs adds it there only while it signs.
#
#   scripts/signing/import-certificate.sh <p12> <p12-password-file> <keychain> <keychain-password-file>
#
# Local use: scripts/signing/create-certificate.sh calls it. The release workflow calls it with a
# temporary keychain made from the repository secrets VTERM_SIGNING_P12_BASE64 and
# VTERM_SIGNING_P12_PASSWORD.
set -eu

if [ "$#" -ne 4 ]; then
  echo "usage: $0 <p12> <p12-password-file> <keychain> <keychain-password-file>" >&2
  exit 2
fi
p12="$1"
p12_password="$(cat "$2")"
keychain="$3"
keychain_password="$(cat "$4")"

if [ -e "$keychain" ]; then
  echo "error: $keychain exists" >&2
  exit 1
fi

# `create-keychain` may add the new keychain to the search list; keep the list as it was.
search_list="$(security list-keychains -d user | sed 's/^[[:space:]]*"//; s/"$//')"
restore_search_list() {
  printf '%s\n' "$search_list" | tr '\n' '\0' | xargs -0 security list-keychains -d user -s
}

security create-keychain -p "$keychain_password" "$keychain"
restore_search_list
chmod 600 "$keychain"
# No auto-lock timeout, no lock on sleep.
security set-keychain-settings "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$p12" -k "$keychain" -f pkcs12 -P "$p12_password" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" \
  "$keychain" >/dev/null
security find-identity -p codesigning "$keychain" | sed -n 's/^ *1) \([0-9A-F]\{40\}\) .*/identity \1/p'
