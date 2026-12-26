# Openpleat on the web

One Cloudflare Worker with the page, accounts, files and live editing. How it is built is in [docs/cloud/PLAN.md](../docs/cloud/PLAN.md). All commands are run in the root of the repository.

## On this computer

1. Put a secret of at least 32 characters into `cloud/.dev.vars`, which git ignores:

   ```sh
   echo "AUTH_SECRET=$(openssl rand -base64 32)" >> cloud/.dev.vars
   ```

2. Make the tables, now and after every new migration:

   ```sh
   npx wrangler d1 migrations apply openpleat --local --config cloud/wrangler.jsonc
   ```

3. `npm run dev:cloud`, then open http://localhost:8787. Use this address and not `127.0.0.1`: it has to equal `APP_URL`.

Nothing leaves the computer: D1, R2, the rooms and the hubs are in `cloud/.wrangler`. There is no mail and no limit on requests on localhost. `npm run test:cloud` runs the tests.

## On Cloudflare

The app is at https://openpleat.pages.dev/app. That address is the website (`website/`, on Cloudflare Pages), which passes on to this Worker what `website/public/_routes.json` lists. The Worker has no address of its own.

It runs on the free plan, within its limits:

- A request may use 10 ms of CPU time. Making a password slow to guess takes longer than that on purpose, so the page does it (`src/renderer/src/web/password.ts`) and the server hashes the result once more. A script that sends a plain password gets the slow hash, which takes about 50 ms.
- 100,000 requests a day, for the whole account.
- 10 minutes a day for HTML pages exported as PDF or PNG.
- Mail goes through [Resend](https://resend.com), which has a free plan of its own and needs a domain of yours.

To set it up in another account:

1. The bucket. It must stay without a public address: no `r2.dev` address and no domain of its own. The second command shows that the first is off.

   ```sh
   npx wrangler login
   npx wrangler r2 bucket create openpleat-files
   npx wrangler r2 bucket dev-url get openpleat-files
   ```

2. The database. Put the id that is printed into `database_id` in `cloud/wrangler.jsonc`, that of your account into `account_id`, and the address of the website into `APP_URL`.

   ```sh
   npx wrangler d1 create openpleat
   npx wrangler d1 migrations apply openpleat --remote --config cloud/wrangler.jsonc
   ```

3. Google. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), create an OAuth client of the type “Web application” with the redirect URI `https://openpleat.pages.dev/api/auth/callback/google`, and publish the app under “Audience”. Before that, “Branding” needs the home page and the privacy policy, `https://openpleat.pages.dev/privacy`. Whoever changes what is stored, or for how long, changes `website/public/privacy.html` too. Until then only test users can sign in.

4. The Worker and its secrets. Whoever changes `AUTH_SECRET` later signs everyone out.

   ```sh
   npm run build:cloud && npx wrangler deploy --config cloud/wrangler.jsonc
   openssl rand -base64 32 | npx wrangler secret put AUTH_SECRET --config cloud/wrangler.jsonc
   npx wrangler secret put GOOGLE_CLIENT_ID --config cloud/wrangler.jsonc
   npx wrangler secret put GOOGLE_CLIENT_SECRET --config cloud/wrangler.jsonc
   npx wrangler secret put RESEND_API_KEY --config cloud/wrangler.jsonc
   ```

5. The website, as in [website/README.md](../website/README.md).

For a new version, apply the migrations as in step 2 and deploy the Worker as in the first line of step 4. The website only has to follow when its own files or the list of routes change.

Mail needs a domain that is verified at Resend, a sender on it in `EMAIL_FROM` (`cloud/wrangler.jsonc`), and an API key as the secret `RESEND_API_KEY`. The key only needs the right to send from that domain. Without the key nothing is mailed: whoever invites someone passes on the link.

## Settings

| Name | | |
| --- | --- | --- |
| `APP_URL` | variable | Where people reach the app, without a slash at the end. Requests from any other origin are refused |
| `AUTH_SECRET` | secret | At least 32 characters. Signs the cookies |
| `PASSWORDS` | variable | `on` lets accounts have a password. Only with mail on a public server: without it nobody can prove an address or replace a forgotten password. `npm run dev:cloud` sets it |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secrets | Sign-in with Google. Only with both |
| `RESEND_API_KEY` | secret | Sends mail through Resend. Only together with `EMAIL_FROM` |
| `EMAIL_FROM` | variable | The sender, on a domain that is verified at Resend |

With mail, a password account has to confirm its address, and invitations are mailed. Without mail, whoever invites copies the link `/invite/<id>` and passes it on.

## Accounts, for the page

[Better Auth](https://www.better-auth.com/docs) serves `/api/auth/*`, always with JSON. Its errors are `{ code, message }`, not `CloudError`; too many requests give 429 with `X-Retry-After` in seconds.

| | |
| --- | --- |
| `POST /sign-up/email` `{ name, email, password, callbackURL }` | Passwords have 10 to 128 characters. With mail there is no session yet (`token` is null), and the answer is the same when the address is taken |
| `POST /sign-in/email` `{ email, password, callbackURL }` | `EMAIL_NOT_VERIFIED` (403) sends the mail again |
| `GET /verify-email` | The link in the mail. Leads to `callbackURL`, with `?error=` if it failed. The person then signs in |
| `POST /request-password-reset` `{ email }` | Mails a link to `/reset?token=`. `RESET_PASSWORD_DISABLED` without mail |
| `POST /reset-password` `{ token, newPassword }` | Works once and for an hour. Ends all sessions |
| `POST /sign-in/social` `{ provider: "google", callbackURL, errorCallbackURL }` | Gives `{ url }` to go to |
| `POST /link-social`, the same body | Links Google while signed in. The address at Google must be that of the account |
| `POST /organization/create` `{ name, slug }` | `slug` is not shown anywhere: send `crypto.randomUUID()`. At most 20 workspaces for a person |
| `POST /organization/invite-member` `{ organizationId, email, role }` | Gives the `id` for the link. Valid for 7 days, at most 100 people in a workspace |
| `GET /organization/get-invitation?id=`, `POST /organization/accept-invitation` `{ invitationId }` | Only for the person it is for, who has to be signed in |
| `GET /organization/get-full-organization?organizationId=` | Members, and invitations for those who may invite |
| `POST /organization/update-member-role` `{ organizationId, memberId, role }`, `/remove-member` `{ organizationId, memberIdOrEmail }`, `/leave`, `/delete` `{ organizationId }` | `memberId` is the id of the membership, not of the person |
| `GET /device?user_code=`, then `POST /device/approve` or `/device/deny` `{ userCode }` | The first has to be asked by the same person before the others work |
| `GET /list-sessions`, `POST /revoke-session` `{ token }` | The list needs a sign-in within the last day (`SESSION_NOT_FRESH`) |
| `POST /delete-user` `{ password }` | Without a password, within a day of signing in. `ONLY_OWNER` while others are in a workspace that would have no owner |

After Google, `errorCallbackURL` gets `?error=`:

| | |
| --- | --- |
| `account_not_linked` | There is a password account with this address, and nobody has proven that the address is theirs. Sign in with the password and link Google in the settings |
| `email_does_not_match` | On linking: Google has another address than the account |
| `email_not_verified` | Google has not confirmed the address |
| `access_denied` | The person turned back at Google |

## AI apps

They connect to `<APP_URL>/mcp`. [docs/cloud/MCP.md](../docs/cloud/MCP.md) has the rules and all routes. There is nothing to set up: it needs the migrations, the Durable Object `HUB`, which the deployment makes, and the addresses `/connect`, `/mcp`, `/oauth/*` and `/.well-known/*` in the routes of the website.

| | |
| --- | --- |
| `GET /.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` | Where an app finds the rest. Everything else below `/.well-known` is 404 |
| `POST /oauth/register`, `/oauth/token`, `/oauth/revoke` | For the apps. Errors are `{ error, error_description }` |
| `POST /mcp` | JSON-RPC, with the token of an app |
| `GET /connect` | The page where a person lets an app in |
| `/api/v1/mcp/*`, `GET /api/v1/w/:ws/mcp` | For the page, with the cookie only |

| Limit | |
| --- | --- |
| Registrations, and looking up apps that identify themselves with an address | 30 each in 10 minutes for each address of the internet, IPv6 by /64. None on localhost |
| Requests to `/oauth/*` | 600 a minute for each address |
| Connected apps | 20 for each person |
| Tabs, and calls that run at once | 50 each for a person in one workspace |

## Signing in from the desktop app

[RFC 8628](https://datatracker.ietf.org/doc/html/rfc8628), with JSON in both directions. Send no `Cookie` and no `Origin`, and a `User-Agent` that a person recognises in the list of sessions, such as `Openpleat/0.5 (macOS)`.

1. Ask for a code.

   ```
   POST /api/auth/device/code   { "client_id": "openpleat-desktop" }
   200 { "device_code": "…40 characters", "user_code": "KVMQDSBR", "verification_uri": "https://app.example.com/device",
         "verification_uri_complete": "https://app.example.com/device?user_code=KVMQDSBR", "expires_in": 600, "interval": 5 }
   ```

   Show `user_code`, and open `verification_uri_complete` in the browser.

2. Ask every `interval` seconds whether it was approved.

   ```
   POST /api/auth/device/token   { "grant_type": "urn:ietf:params:oauth:grant-type:device_code", "device_code": "…", "client_id": "openpleat-desktop" }
   200 { "access_token": "…", "token_type": "Bearer", "expires_in": 2592000, "scope": "" }
   400 { "error": "…", "error_description": "…" }
   ```

   | `error` | |
   | --- | --- |
   | `authorization_pending` | Go on asking |
   | `slow_down` | Asked too early. Wait 5 seconds longer each time from now on |
   | `access_denied` | Denied in the browser. Stop |
   | `expired_token` | 10 minutes are over. Stop |
   | `invalid_grant` | Unknown code, or used already. Stop |
   | `invalid_client`, or a 400 without `error` | A mistake in the app. Stop |

   A 429 has no `error`: wait for the seconds in `X-Retry-After` and go on.

3. Send `Authorization: Bearer <access_token>` with everything from now on. `GET /api/v1/me` gives `Me`. The token stays the same and lasts 30 days from its last use, so any request once a day keeps it alive. A 401 with the code `signed-out` means it is over: forget it and ask the person to sign in again.

4. Sign out: `POST /api/auth/sign-out` with the token and the body `{}` gives `200 { "success": true }`. Forget the token even when the server cannot be reached.
