# Claude Usage widget
Scriptable iOS widget showing your claude.ai plan usage (% used). Reads an unofficial claude.ai endpoint; your sessionKey stays in Scriptable's Keychain.
**Install:** in Scriptable, create a script named `Update Claude Usage`, paste in `Update Claude Usage.js`, run it, then run `Claude Usage` and paste your sessionKey.
**Rotate key:** run `Claude Usage` in the app and paste the new key. The widget shows "Sign in" when the old key stops working.
**Update:** run `Update Claude Usage`.
Network: claude.ai only (the updater also reads raw.githubusercontent.com). No analytics.

## Chrome extension (`extension/`)
Popup with this week's ring, per-model bars (Fable), reset times, a run-out warning, a toolbar ring icon (no number) and the Rhythm wave (when in the day you use Claude most). Uses your signed-in claude.ai session in Chrome: no key is copied or stored. History stays in Chrome on this computer (35 days).
**Install:** `chrome://extensions` → turn on Developer mode → Load unpacked → pick the `extension` folder.
**Update:** replace the folder, then click the reload arrow on the extension's card.
**Tests:** `cd extension && npm test`. Preview without Chrome: serve `extension/` over http and open `test/preview.html?scenario=hot&view=activity`.
