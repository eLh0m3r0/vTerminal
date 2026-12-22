// electron-builder `mac.sign`: signs every piece of the app with vTerminal's certificate when
// scripts/package.mjs found it (VTERM_SIGNING_IDENTITY, see scripts/signing/identity.mjs), else
// ad-hoc exactly as electron-builder would. Hardened runtime and entitlements come from
// electron-builder's per-file options either way.
module.exports = async function sign(opts) {
  const { signAsync } = await import('@electron/osx-sign');
  const identity = process.env.VTERM_SIGNING_IDENTITY;
  if (!identity) return signAsync(opts);
  const requirement = process.env.VTERM_SIGNING_REQUIREMENT;
  const forFile = opts.optionsForFile;
  return signAsync({
    ...opts,
    identity,
    // The certificate is self-signed, so macOS does not list it as a "valid" identity.
    identityValidation: false,
    optionsForFile: (file) => ({
      ...(forFile ? forFile(file) : {}),
      // Apple's timestamp service only stamps Apple-issued certificates.
      timestamp: 'none',
      // The app's designated requirement names the certificate root, not this build's hash.
      ...(file === opts.app && requirement
        ? { requirements: `=designated => ${requirement}` }
        : {}),
    }),
  });
};
