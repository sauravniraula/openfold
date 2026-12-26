# Openpleat website

Plain HTML and CSS on Cloudflare Pages, at https://openpleat.pages.dev.

The Linux links in `public/index.html` point to the release on GitHub and name its version.

```sh
gh release download v0.4.2 -p '*.dmg' -D src-tauri/target/release/bundle/dmg --clobber   # the published Mac installer
node website/build.mjs
cd website && npx wrangler pages deploy --branch main
```
