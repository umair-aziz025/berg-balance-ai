# Physical Device Test Results & UI Bugs

The previous session created the Settings sub-screens (Theme, Profile, Data & Privacy, and Help & Support), but stopped before dynamic styling and native splash work were finished.

## Bugs to fix

1. **Dark mode / static colors** — changing to dark mode updates the screen background, but cards, text, and inputs can remain light because the new sub-screens use static values such as `#FFFFFF` and `#17243D` in `StyleSheet.create`.
2. **Delayed theme switching** — selecting a theme persists the preference, but the active Theme screen does not update until navigating back. The state change must propagate through the active component tree immediately.
3. **Native splash** — the app can still show the old native splash image at boot.

## Required implementation

- Audit `SettingsScreen`, `ThemeScreen`, `ProfileScreen`, `DataPrivacyScreen`, and `HelpSupportScreen` in `artifacts/ai-balance-assist/app/(tabs)/index.tsx`.
- Pull backgrounds, cards, text, borders, inputs, and controls from `useColors()` rather than relying on static light-mode values.
- Ensure the main app shell and every settings sub-screen apply `colors.background`.
- Make theme selection update the current screen immediately, while retaining AsyncStorage persistence and system appearance behavior.
- Keep `app.json` configured with a clean Expo splash using `#F5F7FB`; replace the stale splash asset with the existing clean logo asset or regenerate it from the in-app logo mark.
- Run `pnpm --filter @workspace/ai-balance-assist typecheck`.
- Restart Expo with `expo start -c` when verifying the native splash and theme behavior.

## Visual references

The attached device screenshots in the conversation are the source of truth for the Theme, Data & Privacy, Help & Support, and splash states. The extracted project also contains reference assets under `artifacts/ai-balance-assist/assets/images/` and a prior visual reference at `screenshots/ai-balance-assist-final.jpg`.