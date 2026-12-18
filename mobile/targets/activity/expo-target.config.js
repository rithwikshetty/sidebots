// The widget extension. It draws an agent's Live Activity on the Lock Screen
// and in the Dynamic Island from what the app gave the activity when it
// started it. It also draws the Today widget and the control that starts
// dictation. Today asks the computer itself, with the key the app keeps in the
// Keychain group they share, so it has the app's own entitlement. What is in
// _shared is built into the app too, where Siri and Shortcuts look for it.

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "widget",
  bundleIdentifier: ".activity",
  deploymentTarget: config.ios.deploymentTarget,
  frameworks: ["SwiftUI", "WidgetKit", "ActivityKit", "AppIntents"],
  entitlements: { "keychain-access-groups": config.ios.entitlements["keychain-access-groups"] },
});
