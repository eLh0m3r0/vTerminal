#!/bin/sh
# Creates vTerminal's self-signed code-signing certificate — once. Every release is signed with
# it, so the app's designated requirement (`identifier "dev.vterminal.app" and certificate root =
# H"<its SHA-1>"`) stays the same across versions and Squirrel.Mac (electron-updater) accepts each
# update as the same app. It is not an Apple Developer ID: Gatekeeper still asks on the first
# open of a download.
#
#   scripts/signing/create-certificate.sh [folder]      (default: ~/.vterminal-signing)
#
# Writes into the folder (0700; secrets 0600, never into the repository):
#   vterminal-codesign.p12        certificate + private key (PKCS#12, legacy encryption so that
#                                 macOS `security import` reads it)
#   p12-password                  its generated password
#   vterminal-codesign.cer.pem    the certificate alone (public)
#   vterminal-signing.keychain-db a keychain with the identity for local `npm run package`
#   keychain-password             that keychain's generated password
#
# It refuses to touch an existing certificate: a new certificate means every installed copy has
# to be replaced by hand once (see docs/RELEASING.md, "Signing certificate"). Back the .p12 and
# its password up (a password manager); losing them has the same effect.
set -eu

dir="${1:-$HOME/.vterminal-signing}"
name="vTerminal"
here="$(cd "$(dirname "$0")" && pwd)"

if [ -e "$dir/vterminal-codesign.p12" ]; then
  echo "error: $dir/vterminal-codesign.p12 exists; refusing to replace the signing certificate" >&2
  exit 1
fi

# OpenSSL 3 (Homebrew) or LibreSSL (macOS) both work; OpenSSL 3 needs -legacy for the .p12.
openssl="$(command -v openssl)"
legacy=""
if "$openssl" version | grep -q '^OpenSSL 3'; then legacy="-legacy"; fi

umask 077
mkdir -p "$dir"
chmod 700 "$dir"
work="$(mktemp -d "$dir/.create.XXXXXX")"
trap 'rm -rf "$work"' EXIT

"$openssl" rand -base64 32 | tr -d '\n' >"$dir/p12-password"
"$openssl" rand -base64 32 | tr -d '\n' >"$dir/keychain-password"

# RSA 3072, valid 20 years: the certificate must outlive every release signed with it.
"$openssl" req -x509 -newkey rsa:3072 -sha256 -days 7305 -nodes \
  -subj "/CN=$name" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -keyout "$work/key.pem" -out "$dir/vterminal-codesign.cer.pem" 2>/dev/null
# shellcheck disable=SC2086 # $legacy is empty or one flag
"$openssl" pkcs12 -export $legacy -name "$name" \
  -inkey "$work/key.pem" -in "$dir/vterminal-codesign.cer.pem" \
  -out "$dir/vterminal-codesign.p12" -passout "file:$dir/p12-password"
chmod 600 "$dir/vterminal-codesign.p12" "$dir/p12-password" "$dir/keychain-password"
chmod 644 "$dir/vterminal-codesign.cer.pem"

"$here/import-certificate.sh" "$dir/vterminal-codesign.p12" "$dir/p12-password" \
  "$dir/vterminal-signing.keychain-db" "$dir/keychain-password"

echo
echo "Certificate SHA-1 (pin it in scripts/signing/identity.mjs):"
"$openssl" x509 -in "$dir/vterminal-codesign.cer.pem" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g'
echo "Created in $dir — back up vterminal-codesign.p12 and p12-password."
