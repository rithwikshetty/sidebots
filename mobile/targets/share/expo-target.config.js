// The share extension: Sidebots in the share sheet, which sends text, a link,
// a PDF or images to an agent. It asks the computer itself, with the key the
// app keeps in the Keychain group they share, so it has the app's own
// entitlement. Info.plist says what it can be given.

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "share",
  bundleIdentifier: ".share",
  displayName: config.name,
  deploymentTarget: config.ios.deploymentTarget,
  frameworks: ["SwiftUI", "UniformTypeIdentifiers"],
  entitlements: { "keychain-access-groups": config.ios.entitlements["keychain-access-groups"] },
});
