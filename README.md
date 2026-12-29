# Steady Hands Email

**Domain:** email.steadyhandsop.com  
**Supabase project:** glonbvrcudwuzjundrii (existing Steady Hands production project)  
**Release:** 2026.12.28.1

This is a standalone adaptation of the authorized Desert Forest Landscape email frontend and IMAP/SMTP Edge Functions, with Steady Hands' own logo and wordmark and a separate automation workspace. The reviewed/scheduled delivery design follows Vacation Destinations Admin. No mailbox data, client identities, passwords, private API keys, or other production data have been copied. The included public Supabase publishable key is intentionally browser-visible. No live changes or sends were performed while assembling this package.

## What is included

- Original mailbox inbox, sent, drafts, search, thread reader, attachment and signature controls, undo-send receipts, snooze, mail rules, notification support, PWA and update handling.
- Automations: template-based incoming reply rules (first matching rule, sender/subject conditions, outside business hours, cooldown, enabled dates, immediate or delayed delivery), authenticated server events, explicit follow-up events, one-time and recurring sends.
- Templates: create, preview, archive/restore, personalization variables, use in composer and in queue. The new template editor stores plain text; the original signature editor and composer HTML-signature rendering remain available.
- Queue: drafts, approval, scheduled delivery, edit, cancel, send now, status, delivery history and uncertain-delivery handling. Compose also includes a Schedule button and template selector.
- Integrations: register/disable mailboxes, status and actual IMAP connection test. Hostinger/custom TLS IMAP/SMTP and Google Workspace app-password setups, where supported by the account. Full OAuth-based Google/Outlook mailbox authorization is **not implemented** by this package; see limitations below.
- Isolated SQL migrations, five server-side Edge Functions, signed worker Cron SQL, static GitHub Pages workflow and tests.

## Start here (before deployment)

This is a source package, not a deployed service. Do not deploy against production until verified in staging with test inboxes. In particular, do not apply the old Desert Forest or Vacation Destinations schemas to the Steady Hands database.

1. Create a new repository (suggested: `Merci-Chi/email.steadyhandsop`) and extract the contents of the ZIP into its root. Keep the source sites unchanged.
2. Review all three additive SQL migrations in `supabase/migrations/`. Run them in order on a **staging copy/test project first**. They do not modify existing Steady Hands tables or functions, but they add new `sh_email_*` tables and a dedicated image bucket. If testing a different project, change only the target project URL and publishable key in `config.js`, `config.example.js`, `app.js`, `mail.js`, `account-pages.js`, and `reset-password.html`, and adjust CORS to your test origin.
3. Confirm that the selected deployed project is exactly `glonbvrcudwuzjundrii` before applying checked migrations. The migrations are an initial install and deliberately fail on unexpected existing table names instead of overwriting data. Keep the project's existing Auth settings and all other apps intact.
4. Add the email site's exact callback URLs to Supabase Authentication redirect URLs (e.g. `https://email.steadyhandsop.com/reset-password.html` and the login origin), without replacing existing URLs or changing global sign-up settings. Confirm the current Auth email templates are appropriate for the shared project.
5. Provision email-specific staff access for the intended existing Auth identity. Use the following **after replacing the placeholder with the exact verified UUID** from Authentication > Users; do not create another Auth account if the owner already has one.

```sql
insert into public.sh_email_mail_access (user_id, mailbox_email, role, active)
values ('REPLACE_WITH_VERIFIED_OWNER_AUTH_UUID', 'kiara@steadyhandsop.com', 'admin', true);
```

The existing app uses `admin` as the privileged owner/admin role and `user` for assigned staff; it does not infer privilege from email address. The insert will fail if the UUID is not a real Auth user. Existing employees can be provisioned similarly with role `user` and explicitly assigned mailboxes. Users with email access can be managed in Manage Emails. Global Auth passwords are shared across Steady Hands apps; don't reset them to provision a mailbox.

## Deploy functions

Use the Supabase CLI (check its version/help) or deploy the function folders from the Dashboard:

```bash
supabase link --project-ref glonbvrcudwuzjundrii
supabase functions deploy sh-mail
supabase functions deploy sh-email-control
supabase functions deploy sh-email-manage-users
supabase functions deploy sh-email-push-subscribe
supabase functions deploy sh-email-push-cron
```

The provided `supabase/config.toml` disables the gateway legacy JWT check for these functions because they authenticate the actual user JWT with Supabase Auth internally; the worker uses a signed request instead. Do not make equivalents public without their internal checks. Do not change the existing `vd-mail-relay`, `email-account-connect`, `admin-email-integrations`, `purchase-receipts` or any other deployed Steady Hands function.

### Mail provider setup

Register the real mailbox in **Integrations > Add mailbox** as an email administrator. This creates only the authorization/list record, not a provider mailbox. The provider must actually have a matching account ready. Mail identity is separate from the website login.

Configure the following in **Supabase Edge Function Secrets**, never in browser code or Git:
- `SH_MAIL_PASSWORD_<LOCAL_PART>`: actual provider mailbox password or authorized app password. The suffix is uppercase, with non-alphanumeric characters replaced by underscores. Example: `hello@steadyhandsop.com` uses `SH_MAIL_PASSWORD_HELLO`.
- Default transport is implicit TLS on `imap.hostinger.com:993` and `smtp.hostinger.com:465`. For a different provider set `SH_MAIL_IMAP_HOST`, `SH_MAIL_IMAP_PORT`, `SH_MAIL_SMTP_HOST`, `SH_MAIL_SMTP_PORT`, or per-mailbox overrides such as `SH_MAIL_IMAP_HOST_HELLO`.
- For Google Workspace where app passwords are authorized, use the provider's valid IMAP/SMTP hostnames and implicit TLS ports; the account must have permitted IMAP and app-password access. Do not use a normal Google password. Microsoft 365 tenants that require modern OAuth need an additional adapter, not a password workaround.
- Don't use duplicate normalized local-part suffixes. If there are punctuation-colliding names, provision a naming scheme or extend the secret mapping first.
- Test IMAP in Integrations, then separately send a test email from the real mailbox to verify SMTP and provider Sent folder behavior. A registered address or IMAP test alone is not proof of outgoing delivery.

### Worker and auto replies

Make a unique random secret (at least 32 characters) for `SH_EMAIL_WORKER_SECRET`; add the same value in Supabase Vault named `sh_email_worker_secret`. Do not reuse existing client or portal secrets. Confirm pg_cron, pg_net, Vault and pgcrypto are available in the intended project. Once manual sending/receiving is verified, run `supabase/enable-worker.sql` to schedule the signed call once per minute. The worker uses a lease and per-job claim, stores SMTP receipts, and doesn't automatically retry uncertain mail. The worker is part of `sh-mail` so all sends reuse the original transport and Sent synchronization.

All rules begin disabled. The first successful scan of each auto-reply mailbox establishes a UIDVALIDITY baseline; **only newer messages** can generate replies. Set up a test rule in review mode, enable it, wait for a successful baseline scan, then send a fresh test message from an external test mailbox. Test approval, scheduling, editing, cancelling and delivery receipt. Auto-replies exclude automated/list/bulk/no-reply messages and connected company mailboxes, preserve reply headers and use a cooldown. Large mailboxes are scanned incrementally; queue processing and polling are bounded by worker timing, so scheduling is minute-level rather than exact to the second.

Set optional `SH_EMAIL_VAPID_PUBLIC_KEY`, `SH_EMAIL_VAPID_PRIVATE_KEY`, `SH_EMAIL_VAPID_SUBJECT`, `SH_EMAIL_PUSH_CRON_SECRET` for browser push. The push subscription/cron code is included, but no push schedule is enabled by default; use a separate protected scheduler invoking `sh-email-push-cron` with a timestamped HMAC signature using the dedicated secret, or leave push disabled. Do not reuse the email-worker secret. The push worker reads only IMAP UID counters and sends only an encrypted generic signal; the browser displays “You have a new email.”

### External event integration

The control function exposes a server-only `event` action. Set a distinct high-entropy `SH_EMAIL_EVENT_SECRET` in function secrets and the calling trusted server (not a static frontend). Send `POST https://glonbvrcudwuzjundrii.supabase.co/functions/v1/sh-email-control` with `Content-Type: application/json` and `x-sh-event-secret: <secret>`.

Example JSON (test values only):
```json
{
  "action": "event",
  "source": "customer-portal",
  "external_id": "unique-test-payment-id",
  "event_type": "payment_received",
  "mailbox_email": "billing@steadyhandsop.com",
  "recipient": "test@example.invalid",
  "variables": {
    "first_name": "Customer",
    "service_name": "Website setup"
  }
}
```

Create a business-event automation with the exact matching event type. An event is idempotent by source plus external ID. Follow-up rules require an upstream, confirmed no-reply event (for example `customer_no_reply`); automatic inference of reply status across CRM conversations is not included. The other Steady Hands applications have **not** been modified to call this endpoint. Add their integrations deliberately, using stable event IDs and verified recipients and consent.

### GitHub Pages

Use the included Pages workflow after enabling **Settings > Pages > Build and deployment > GitHub Actions** in the new repository. It publishes only the static frontend, not SQL, server functions, or tests. The `CNAME` targets email.steadyhandsop.com. Verify your DNS host and GitHub's current custom domain instructions; configure DNS for the new repository without disturbing existing Steady Hands records. Enable HTTPS.

### Verification / test status

Run `node --test test-draft-backup.mjs test-update-manager.mjs test-viewport-lock.mjs test-automation.mjs` from the project root (Node 24 is recommended for native TS stripping in the new tests). Run `node --check` on browser JavaScript.

The original Playwright browser test scripts are included; run `python test-email-renderer.py` and `python test-mail-browser.py` with a working Chromium installation and matching Playwright. In the build environment, Chromium's executable was missing, so those browser tests could not run. No DB migrations were executed, no Deno runtime or real provider was tested, and no email was sent. Test table policies, Cron, auth, SMTP, IMAP, browser/mobile layout and duplicate prevention in staging before enabling real delivery. 

### Known scope and safety boundaries

- The template builder is plain-text with preview. It does not yet have the proposed full rich-text template/attachment editor, although normal compose accepts attachments and user signatures.
- Existing OAuth connections in the shared production project are not read or reused; the app does not yet provide full Google/Microsoft OAuth mailbox authorization. This avoids reusing client credentials or sending-only scopes.
- Admin and assigned-user permission tiers preserve the source application's core model; granular per-feature staff permissions and recurring business events require later setup.
- Local file contents are source code, configuration, and docs only. No database rows or secrets. The new function dependencies are pinned where possible; run a fresh Deno dependency check and stage the actual functions before release.
- Dates are stored in UTC and the UI converts to the browser's local timezone. The rule business-hours default is America/Los_Angeles.
- Provider acceptance is not proof a recipient has read a message. Unknown delivery is intentionally not retried automatically.

### Unified Steady Hands login (2026.12.28.2)
The email sign-in now uses the same visual assets and layout as the Steady Hands Client Portal. It offers password, Google sign-in, email link, and numeric code via the existing shared Supabase Auth project. All routes into the mailbox verify the email-specific access record; creating a Client Portal account does not grant email access. The sign-up tab directs users to the existing Client Portal to register rather than creating accounts from the email site.

Add the exact URLs `https://email.steadyhandsop.com/` and `https://email.steadyhandsop.com/reset-password.html` under Authentication > URL Configuration > Redirect URLs, preserving all other project entries. Google sign-in and emailed links use the first URL; recovery uses the second. Enable Enforce HTTPS in GitHub Pages when its certificate is ready. Production email page requests over HTTP redirect to the HTTPS host; never bypass a certificate warning to sign in.

Sidebar scroll is preserved in per-tab sessionStorage across full-page navigation and after asynchronous mailbox lists load. The main dashboard now uses the Steady Hands blue/navy theme.

### Message retrieval integrity (2026.12.28.4)

The reader verifies cached message identity against the provider before enabling mailbox actions. On a stale UID it searches the same folder by Message-ID, verifies an exact unique match and returns the current UID. Genuine provider failures may retain an identity-matched saved copy and create a private support ticket; successful reading clears only the reader warning. No provider messages are deleted or moved by reconciliation.
