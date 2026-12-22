# Sidebots phone app

`AGENTS.md` is a symlink to this file. This is an Expo and React Native app, built for iOS.

## Read the Expo docs for this version

Expo renames, moves and removes APIs in every SDK release, so what you remember is likely out of date. Before writing code that touches an Expo or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, start from the index at https://docs.expo.dev/llms.txt and follow its links to the page you need.

## Commands

```bash
npx expo install <package>  # add a package at the version this SDK supports, in place of pnpm add
npx expo install --fix      # fix package versions the SDK doesn't support
npx expo-doctor             # find dependency and config problems
pnpm typecheck              # run after a code change
```

To run the app on the phone, follow `.agents/skills/sidebots-serve/SKILL.md` at the repo root. To release it, follow `.agents/skills/sidebots-deploy/SKILL.md`, which builds on this Mac with `testflight.sh`.

## Rules

- Use Expo Router for all navigation. Routes live in `src/app/`: every file there is a screen, and `_layout.tsx` files define navigators. Keep other code in `src/components/` and `src/lib/`.
- `ios/` is generated and ignored by Git. Never edit it by hand. Configure native behaviour in `app.config.ts`, config plugins, `modules/`, `targets/` and `native/`.
- The app has native code that Expo Go doesn't include, so it runs only as its own build.
- Prefer Expo's own modules over third-party libraries.
