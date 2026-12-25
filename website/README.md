# Openfold website

Plain HTML and CSS on Cloudflare Pages, at https://openfold.pages.dev.

```sh
npx tauri build --bundles app,dmg   # in the project folder, to renew the download
node website/build.mjs
cd website && npx wrangler pages deploy --branch main
```
