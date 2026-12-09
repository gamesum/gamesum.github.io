# Alexa and Google Home — setup (Shane)

Everything below is one-time. Nothing here is live until step 5. The code is
in `functions/src/smartHome/` (not exported yet), `docs/link.html` (the page
people type the link code into) and `tools/alexa-lambda/index.mjs`.

Before you start: "Control from anywhere" must be deployed and working
(`cloudControl` function, firmware with cloud control, app with the Connect
card). Alexa and Google ride on it.

Console screens change often. If a button has moved, the values to enter are
what matters; they are all listed in the table at the end.

## 1. Make three secrets

Make three long random strings (on this PC, in Git Bash):

    openssl rand -hex 32     # run three times

Keep them in your password manager as:

- **AG_ALEXA_CLIENT_SECRET** — Alexa's account-linking client secret
- **AG_GOOGLE_CLIENT_SECRET** — Google's account-linking client secret
- **AG_ALEXA_LAMBDA_SECRET** — shared by the AWS Lambda and Firebase

Set them in Firebase (from `C:\Users\18018\Desktop\RIDGELINE\Afterglo`):

    firebase functions:secrets:set AG_ALEXA_CLIENT_SECRET
    firebase functions:secrets:set AG_GOOGLE_CLIENT_SECRET
    firebase functions:secrets:set AG_ALEXA_LAMBDA_SECRET

(Each one asks you to paste the value.)

## 2. Firestore cleanup rules (TTL), once

Old commands, rate counters and codes carry an `expireAt` field. Turn on
deletion for them (Google Cloud console > Firestore > Time-to-live, or):

    gcloud firestore fields ttls update expireAt --collection-group=commands --enable-ttl --project=afterglo-website-fbb89
    gcloud firestore fields ttls update expireAt --collection-group=cloudRate --enable-ttl --project=afterglo-website-fbb89
    gcloud firestore fields ttls update expireAt --collection-group=smartHomeLinkCodes --enable-ttl --project=afterglo-website-fbb89
    gcloud firestore fields ttls update expireAt --collection-group=smartHomeAuthCodes --enable-ttl --project=afterglo-website-fbb89

(Remote-support commands have no `expireAt`, so they are kept as before.)

## 3. Turn the functions on

1. In `functions/src/index.ts`, add one line next to the cloudControl export:

       export { smartHomeAuthorize, smartHomeToken, smartHomeGoogle, smartHomeAlexa } from "./smartHome";

2. Create `functions/.env` (it is git-ignored) with one line:

       AG_SMART_HOME=1

   This makes the app show the ALEXA & GOOGLE HOME card. Leave it out and the
   card stays hidden even with the functions deployed.
3. Deploy: `firebase deploy --only functions,firestore:rules,hosting`.
4. Note the URLs (all in us-central1):
   - Authorize page: `https://afterglolighting.org/link.html`
   - Token: `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeToken`
   - Google fulfillment: `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeGoogle`
   - Alexa (for the Lambda): `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeAlexa`

## 4a. Alexa

### Skill (developer.amazon.com > Alexa > Alexa Developer Console)

1. **Create Skill**. Name: `AFTERGLO`. Locale: English (US) (add English
   (CA) too if you like). Experience: **Smart Home**. Model: **Smart Home**.
   Hosting: **Provision your own**. Create.
2. On the Smart Home page, copy the **Skill ID** (amzn1.ask.skill....). Leave
   the "Default endpoint" empty for now.

### Lambda (console.aws.amazon.com, region **US East (N. Virginia) us-east-1**)

Alexa in North America calls Lambdas in us-east-1; use that region.

1. Lambda > **Create function** > Author from scratch. Name
   `afterglo-alexa`. Runtime **Node.js 22.x**. Architecture arm64 or x86,
   either. Create.
2. Code tab: rename `index.js` to `index.mjs` if needed, replace its
   contents with `tools/alexa-lambda/index.mjs` from this repo. **Deploy**.
3. Configuration > General configuration > Edit: **Timeout 8 s**, memory
   128 MB. Save.
4. Configuration > Environment variables > Edit > Add:
   - `AG_ENDPOINT` = `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeAlexa`
   - `AG_LAMBDA_SECRET` = the AG_ALEXA_LAMBDA_SECRET value
5. Add trigger > **Alexa** > **Alexa Smart Home**, paste the Skill ID,
   Add. (This stops any other skill from calling it.)
6. Copy the function's **ARN** (top right).

### Back in the skill

1. Smart Home > Default endpoint: paste the ARN. Save.
2. **Account Linking** (left menu):
   - Authorization grant type: **Auth Code Grant**
   - Web Authorization URI: `https://afterglolighting.org/link.html`
   - Access Token URI: `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeToken`
   - Client ID: `afterglo-alexa`
   - Client Secret: the AG_ALEXA_CLIENT_SECRET value
   - Client Authentication Scheme: **HTTP Basic** (either works)
   - Scope: `lights`
   - Domain list: leave empty
   - Save. The page lists **Alexa Redirect URLs**
     (`https://pitangui.amazon.com/api/skill/link/...`, `layla...`,
     `alexa.amazon.co.jp...`); the server already accepts those patterns.
3. **Permissions**: leave "Send Alexa Events" off (not used).

### Test with your own Alexa (before certification)

1. Developer console > **Test** tab: set "Skill testing is enabled in" to
   **Development**. The skill now shows up in the Alexa app signed in with
   the same Amazon account.
2. On your phone, at home: AFTERGLO app > Setup > Connect > turn on CONTROL
   FROM ANYWHERE (if not already) > ALEXA & GOOGLE HOME > **GET LINK CODE**.
3. Alexa app > More > Skills & Games > Your Skills > Dev > AFTERGLO >
   **Enable to use**. It opens the link page: type the code > LINK. It goes
   back to Alexa: "AFTERGLO has been successfully linked". Discover devices.
4. Try: "Alexa, turn off the roofline" (the controller's name), "Alexa, set
   roofline to 50 percent", "Alexa, set roofline to blue", "Alexa, set the
   roofline look to Christmas". Each should land in 1-3 s.
5. Unlink in the Alexa app, or tap REMOVE in the AFTERGLO app: the device
   stops answering.

Certification (to let customers use it) needs: the privacy policy URL
(`https://afterglolighting.org/privacy.html`), terms URL, icons (108 and 512
px), a description, and test instructions for Amazon (give them a test
controller's link code process, or a demo account flow). Submit from the
Distribution and Certification tabs.

## 4b. Google Home

### Project (console.home.google.com, the Google Home Developer Console)

1. **Create project** > name `AFTERGLO`. Inside it: **Add cloud-to-cloud
   integration**.
2. Integration name `AFTERGLO`, device type **Light**, your app icon.
3. **Cloud fulfillment URL**:
   `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeGoogle`
4. **Account linking**:
   - OAuth client ID: `afterglo-google`
   - Client secret: the AG_GOOGLE_CLIENT_SECRET value
   - Authorization URL: `https://afterglolighting.org/link.html`
   - Token URL: `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeToken`
   - Scopes: `lights`
   - "Google to transmit client ID and secret via HTTP basic auth header": either
5. Save. Note the **project ID** shown (it appears in Google's redirect
   `https://oauth-redirect.googleusercontent.com/r/<project-id>`; the server
   accepts any project id there, so nothing to change).
6. Leave **Report State** and **Request Sync** off: the integration says
   `willReportState: false` and Google asks with QUERY instead. (Turning
   them on later needs the HomeGraph API and is a follow-up.)

### Test with your own Google Home

1. In the console, **Test** (or "Deploy > Test"): this makes the integration
   visible as **[test] AFTERGLO** to accounts on the project.
2. On the phone, at home: AFTERGLO app > GET LINK CODE.
3. Google Home app > + > **Device** > **Works with Google Home** > search
   `[test] AFTERGLO` > it opens the link page > type the code > LINK.
4. Assign the light to a room. Try: "Hey Google, turn on the roofline",
   "...set the roofline to 30 percent", "...make the roofline red",
   "...set the roofline look to Halloween".
5. Remove the integration in Google Home: the server revokes the link
   (DISCONNECT).

To launch for customers, submit for certification in the console (it runs
Google's test suite against a test account; plan for a test controller).

If Google's requests are refused before reaching the function (401 with no
log line from `smartHomeGoogle`), the front end is rejecting its Bearer
token: smartHomeGoogle and smartHomeToken are 1st-gen functions to avoid
that, so first check they deployed as 1st gen (`firebase functions:list`).

## 5. Privacy text

`docs/privacy.html` already has a marked section (search for
`BEGIN control-from-anywhere`) describing Control from anywhere and Alexa /
Google Home. Read it before deploying hosting. The Spanish pages are made by
`tools/spanish`; regenerate them after. Suggested Terms addition (not yet in
`terms.html`):

> **Voice assistants and remote control.** If you link AFTERGLO to Amazon
> Alexa or Google Home, or turn on Control from anywhere, you are responsible
> for who can use those accounts and phones. Anyone who can use them can
> switch and change your lights. Remove a link or switch the feature off in
> the AFTERGLO app at any time. These features depend on the internet and on
> Amazon's and Google's services and may sometimes be unavailable.

## What the customer sees

- Setup > Connect > CONTROL FROM ANYWHERE (switch, one sentence). On: this
  phone is set up. Other phones tap USE ON THIS PHONE at home.
  REMOVE ALL OTHER PHONES resets everyone else (and Alexa/Google links).
- Below it, once this phone is set up and AG_SMART_HOME=1: ALEXA & GOOGLE
  HOME > GET LINK CODE (6 characters, 10 minutes, once) and a list of links
  with REMOVE.

## Values at a glance

| What | Value |
|---|---|
| Authorization URL (both) | `https://afterglolighting.org/link.html` |
| Token URL (both) | `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeToken` |
| Alexa client id / secret | `afterglo-alexa` / AG_ALEXA_CLIENT_SECRET |
| Google client id / secret | `afterglo-google` / AG_GOOGLE_CLIENT_SECRET |
| Scope | `lights` (not checked by the server) |
| Google fulfillment URL | `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeGoogle` |
| Lambda AG_ENDPOINT | `https://us-central1-afterglo-website-fbb89.cloudfunctions.net/smartHomeAlexa` |
| Lambda AG_LAMBDA_SECRET | AG_ALEXA_LAMBDA_SECRET |
| Lambda region / runtime | us-east-1 / Node.js 22.x, timeout 8 s |
