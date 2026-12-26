[← Back to README](../README.en.md) · [简体中文](development.md) | **English**

# Development

```sh
npm test               # pure functions, the example extension compiled and activated in the host wrapper, patches applied to the official 0.1.18, asar read back, registry hashes
node tests/verify.cjs "/path/to/T3 Code (Beta).app"  # if your local official app isn't 0.1.18, point the patch checks at a 0.1.18 app
node lib/build.cjs     # regenerate registry/index.json
```

This repository contains only the host (patches, the `host` API, the settings page, the marketplace) and the example extension. Each extension is developed, tested and released in its own repository following [Publishing extensions](publishing.en.md); the host doesn't need to change for them.

`examples/hello-badge` is in the marketplace; `examples/ui-tour` is only a reference for developers. Update it together with the UI APIs; a test checks that it uses every slot.

To change the host API, add the API here first (along with `types/t3x.d.ts` and `docs/ui.en.md`), bump `API_VERSION` in `host/pure.js` and release, then have the extensions that use the new API set `apiVersion` to the new value.

## Following a new T3 version

Change only the host: whatever T3 changed, the host maps back to what the docs say, so extensions don't have to change.

1. Update the patch anchors and checksums (`lib/`) and `t3Version` in `package.json`, then run `npm test`. The tests check the new T3 for the functions and fields the APIs rely on and whether they still mean the same thing; fix whatever they report in the host.
2. Install the extensions from Browse **exactly as released** into the patched app and actually use each one (every page of the menu bar popover, the desktop pets, the edge glow, the effort slider, the usage bar, …). If something is broken, fix the host first; change an extension only when it relies on [things that aren't guaranteed](writing-extensions.en.md#will-a-t3-update-break-my-extension).
3. Don't raise `API_VERSION` in the release that follows a T3 version: ship new APIs in a separate release.

## Releasing

Bump `version` in `package.json` and commit, then:

```sh
git tag vX.Y.Z && git push origin main vX.Y.Z   # the tag must match package.json
d=$(mktemp -d) && git -c core.autocrlf=false archive --format=tar.gz --prefix=t3code-extensions/ -o "$d/t3code-extensions.tar.gz" vX.Y.Z &&
  gh release create vX.Y.Z "$d/t3code-extensions.tar.gz" --verify-tag --title vX.Y.Z --notes "…"
gh api --paginate repos/ZiHao256/t3code-extensions/releases -q '.[] | [.tag_name, ([.assets[] | select(.name == "t3code-extensions.tar.gz") | .download_count][0] // "N/A")] | @tsv'   # downloads per version; N/A means no attachment
```

Keep the attachment's name: the install commands in the README and in-app updates (from 0.14.3) download it by name. In-app updates check the commit in the archive header (`git archive` writes it when archiving a tag). If it doesn't match, or the attachment is missing or can't be downloaded within 30 seconds, they use the source archive GitHub builds for that commit instead, so updates still work. The number counts downloads of the attachment, not people, and doesn't tell new installs from updates; downloads of the source archive and updates from 0.14.2 or earlier aren't included.
