// How Electron Forge builds and packages the desktop app. The packaged app is
// unsigned: on a Mac, mac/build.sh puts it inside the menu bar app and signs
// the two together.

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";

const signIn = resolve("node_modules/.cache/SignIn.node");
const dictation = resolve("node_modules/.cache/Dictation");

const config: ForgeConfig = {
  hooks: {
    generateAssets: async (_, platform) => {
      if (platform !== "darwin") return;
      mkdirSync(dirname(signIn), { recursive: true });
      execFileSync("xcrun", ["swiftc", "-parse-as-library", "-target", "arm64-apple-macosx26.0",
        "native/Dictation.swift", "-o", dictation], { stdio: "inherit" });
      execFileSync("xcrun", ["clang", "-fobjc-arc", "-mmacosx-version-min=26.0", "-bundle", "-undefined", "dynamic_lookup",
        "-I", resolve(dirname(process.execPath), "../include/node"), "-framework", "AppKit", "-framework", "AuthenticationServices",
        "native/SignIn.m", "-o", signIn], { stdio: "inherit" });
    },
  },
  packagerConfig: {
    name: "Sidebots",
    appBundleId: "app.sidebots.desktop",
    // mac/build.sh names the version of the Mac app this one ships inside, which the app then reports as its own. Outside that build it is package.json's.
    appVersion: process.env.SIDEBOTS_VERSION,
    buildVersion: process.env.SIDEBOTS_BUILD,
    icon: "../mac/AppIcon.icns",
    appCategoryType: "public.app-category.productivity",
    asar: true,
    extendInfo: { LSMinimumSystemVersion: "26.0", NSMicrophoneUsageDescription: "Sidebots uses the microphone for on-device dictation, voice notes and voice calls with agents." },
    extraResource: process.platform === "darwin" ? [signIn, dictation] : [],
  },
  plugins: [
    new VitePlugin({
      build: [
        // A build made with E2E=1 for the tests in e2e starts from e2e/main.ts, which keeps the app out of the way of whoever is at the computer.
        { entry: process.env.E2E === "1" ? "e2e/main.ts" : "src/main/main.ts", config: "vite.node.config.ts", target: "main" },
        { entry: "src/preload.ts", config: "vite.node.config.ts", target: "preload" },
      ],
      renderer: [{ name: "main_window", config: "vite.renderer.config.ts" }],
      // In development, a change to the main process starts the app again.
      hotRestart: true,
    }),
    // What the packaged program refuses to do, whatever it is started with. The plugin signs an unsigned arm64 Mac build again for this Mac only, since changing these breaks the signature Electron came with.
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      // The shared browser keeps the person signed in to sites, so its cookies are encrypted with a key from the system's keychain. The tests in e2e sign in to nothing, and would be asked for that key.
      [FuseV1Options.EnableCookieEncryption]: process.env.E2E !== "1",
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      // Playwright drives the app through Node's inspector, so a build made with E2E=1 for the tests in e2e keeps it.
      [FuseV1Options.EnableNodeCliInspectArguments]: process.env.E2E === "1",
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    }),
  ],
};

export default config;
