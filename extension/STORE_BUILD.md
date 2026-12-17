# Chrome Web Store build — production variant

The in-repo `extension/manifest.json` is the **developer** manifest: it
requests `cookies` + `notifications` and grants localhost host-permissions so
the side panel can be tested against `http://localhost:3000`. That is fine for
`Load unpacked` development, but it must NOT be submitted to the Chrome Web
Store as-is — reviewers reject broad undeclared permissions, and the listing
(`STORE_LISTING.md`) justifies only the record-click permissions.

`scripts/package-extension.mjs` now builds **two** zips:

| Artifact | Manifest | Use |
|---|---|---|
| `dist/gauge-extension-<version>.zip` + `public/gauge-extension*.zip` | developer (unchanged) | website download + local testing |
| `dist/gauge-extension-store-<version>.zip` | **store variant** | Chrome Web Store submission only |

## Store variant rules (`buildStoreManifest`)

Applied automatically by the packager; enforced by `src/test/extension-package.test.ts`:

- `permissions` ⊆ `{storage, tabCapture, offscreen, sidePanel, alarms}` —
  `cookies` and `notifications` are stripped. **Consequence:** session-cookie
  watching and call-complete notifications are disabled in the store build;
  auth relies on the pasted Bearer key (`chrome.storage.session`). This is
  exactly the behavior `STORE_LISTING.md` describes.
- `host_permissions` ⊆ meeting providers + app origin — all
  `http://localhost*` / `http://127.0.0.1*` entries stripped.
- `content_scripts[].matches` — localhost/127.0.0.1 matches stripped.
- `action.default_popup` removed — the store build opens the recorder
  side panel directly (`side_panel.default_path` is kept). The popup's
  cookie-based quick-connect is part of the dev build only.
- Dev-only docs (`LOCAL_TESTING.md`, `STORE_BUILD.md`, `generate-icons.sh`,
  `icon.svg`) are excluded from the store zip but kept in the dev zip.

Do not hand-edit the generated store zip. To change what the store build
contains, change `buildStoreManifest` / `STORE_EXCLUDE` in
`scripts/package-extension.mjs` and update the justification table in
`STORE_LISTING.md` in the same commit.
