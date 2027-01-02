# T3 Connect setup

The nightly fork uses https://alcode.akyonlabs.com for web links and https://connect.akyonlabs.com for sign-in, discovery, push registration and webhook delivery. The build defaults come from [public-config.ts](../../scripts/lib/public-config.ts) and [connectAuth.ts](../../packages/shared/src/connectAuth.ts). Set T3CODE_RELAY_URL and T3CODE_HOSTED_APP_URL before building if those origins change. Leave Clerk variables unset.

## Akyon nightly deployment

- **Akyon hosted web** runs on pushes to `nightly` that change web inputs. Each run builds the latest branch tip, including retries. To redeploy manually, select `nightly` in GitHub Actions. In the `akyon-web` GitHub environment set the `CLOUDFLARE_ACCOUNT_ID` variable and a scoped `CLOUDFLARE_API_TOKEN` secret for Worker deployment and the custom domain. The workflow verifies the web route, legal page, CLI installers and Apple association file. Confirm it passes before releasing clients that depend on new URLs. Android verification requires the fork's signing certificate fingerprint in `assetlinks.json`.
- Import [openship.json](../../openship.json) from the nightly branch as one OpenShip project on Netcup. Disable automatic deployment on push so only **AlCode Connect** triggers production builds. Review service changes in OpenShip before dispatching this workflow. In the protected `akyon-connect` GitHub environment set `OPENSHIP_ORGANIZATION_ID`, `OPENSHIP_PROJECT_ID` and a project-scoped `OPENSHIP_TOKEN` secret with deployment read and write access. The workflow submits the selected commit and checks that it becomes active. Only the gateway receives public traffic. Keep the upstream Alchemy deployment disabled. It provisions PlanetScale and other services outside this stack.

### Connect on Netcup

- Keep one relay process and one PocketBase instance. PostgreSQL holds relay data and delivery jobs. PocketBase manages accounts, authorization and grants in SQLite. Each managed endpoint has an offline webhook inbox on the relay volume. Back up all three volumes off host. Preserve pending and completed account deletions when restoring backups.
- Supply the per-service variables in OpenShip from the references in [the deployment template](../../infra/connect/.env.template). Use the same database password for POSTGRES_PASSWORD and PGPASSWORD. Set CONNECT_INTERNAL_KEY on both auth and relay. Provide a 32-character PB_ENCRYPTION_KEY, separate APNS_JOB_SECRET and an Ed25519 key pair in PKCS#8 and SPKI PEM format for CLOUD_MINT_PRIVATE_KEY and CLOUD_MINT_PUBLIC_KEY. Keep the private keys out of client builds.
- Use a Cloudflare API token scoped to tunnel management and DNS edits in the specified account and zone. TUNNEL_DOMAIN must match the zone and support HTTPS for generated hostnames. Each server gets its own tunnel. Existing Tailscale routes stay independent. Do not send the relay through a caching proxy.
- Sign in on each server and enable Connect. All linked servers appear on clients signed into the same account. Each linked server must be running to handle connections, guest links and tasks.
- Threads and repositories stay on the user's server. The relay stores device tokens, project and thread titles, activity summaries and delivery results. It handles webhook bodies and can retain them for up to 24 hours when offline holding is enabled. Send only sanitized incident fields.
- Redalert uses signed OpenShip notifications and native Connect webhooks to start investigations on a linked server. Apple delivers iOS notifications through APNs.

## Nitro iOS beta

1. Register `com.akyonlabs.alcode`, its `.widgets` and `.sharing` extensions, and the shared App Group `group.com.akyonlabs.alcode` on team `UW39F529H5`. Enable Push Notifications, Sign in with Apple and Associated Domains for the app. Create its App Store Connect record with distinct fork branding per [the trademark policy](../../TRADEMARK.md).
2. Run `op run --env-file=apps/mobile-nitro/.env.template -- node .github/scripts/asc-next-build-number.mjs` from the repo root to verify access and get the next build number. Put the App Store Connect API credentials in the protected `akyon-testflight` environment as `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`. Limit deployment to `nightly`. Set `APNS_ENABLED=true` only after provisioning the signing key. The relay separately needs `APNS_ENVIRONMENT=production`, `APNS_BUNDLE_ID=com.akyonlabs.alcode`, `APNS_TEAM_ID=UW39F529H5`, `APNS_KEY_ID` and the secret `APNS_PRIVATE_KEY`. Keep the APNs key out of client builds.
3. If **Mobile Nitro CD** is disabled in GitHub Actions, enable it before dispatch. Run it manually on `nightly` with iOS selected. The default builds an archive without uploading to Apple. Select **upload** to send a signed build to TestFlight. Once Apple has processed it, the run adds it to the group with the public link and submits it for beta review, so create that group in App Store Connect first. It skips the submission while an earlier build is in review. Replace builds before their [90-day expiry](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/).

## Nitro Android nightlies

**Fork Nightly Android** starts when a nightly is published. To build one by hand, run it with that nightly's tag. Tags older than this workflow cannot be built. It signs with `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD` from the protected `akyon-android` environment. The originals are in the **AlCode Android signing key** item of the 1Password `agent-vault`. Never replace this key: Android refuses an update signed with another one, so users would have to reinstall. The repository secret `NITRO_ANDROID_GOOGLE_SERVICES_JSON` holds the Firebase config, `GOOGLE_SERVICES_JSON` in the **Akyon Connect** item. Without it, or from a tag older than this input, the APK builds but gets no push notifications. Run **Akyon hosted web** after changing `assetlinks.json`.

## Akyon account setup

The [Go service](../../infra/connect/auth/go.mod) and [web application](../../infra/connect/web/package.json) use pbauth. Set Google, GitHub, Apple and Hugging Face login credentials on the auth service only. Register https://connect.akyonlabs.com/api/oauth2-redirect as their callback. Use the Akyon Labs SES SMTP credentials for verification, sign-in codes and deletion notices. The auth service uses STARTTLS in eu-north-1 on port 2587.

Desktop, browser and mobile clients show an activation code. Approve only a matching code from a device you are connecting. Headless CLI sign-in uses the same page at /activate. Browser-capable CLIs use PKCE with a loopback callback. Manage linked identities and revoke grants at https://connect.akyonlabs.com/. Account deletion enters the relay cleanup queue on its next five-minute sweep.

Check /api/health and /health separately after deployment. Verify /internal/deletions returns 404 at the public origin. With a test account, link two servers, confirm both appear on mobile, revoke one device and check it loses access on refresh. Test a guest link, one webhook while offline, and delivery to a signed device before inviting users.

## Android FCM push setup

The relay sends Android push notifications directly via FCM HTTP v1 (no Expo Push account required):

1. Register each Android package (`com.akyonlabs.alcode.{dev,preview}` / `com.akyonlabs.alcode`) in Firebase and download `google-services.json`.
2. For `apps/mobile-nitro`, save it as `apps/mobile-nitro/android/app/google-services.json`, which Git ignores. For `apps/mobile`, pass `T3CODE_ANDROID_GOOGLE_SERVICES_FILE=/abs/path/google-services.json` when prebuilding/building locally or as an EAS file variable (available to fingerprint generation as well).
3. Enable the FCM API and store the Firebase service-account JSON only in the relay's `FCM_SERVICE_ACCOUNT` secret (never in EAS app env or the repo). Set `APNS_ENABLED=false` for an Android-only relay stage.
4. For local smoke/watch verification without deploying a relay, use `vp run push:android:smoke` and `vp run push:android:watch` from `infra/relay`.
