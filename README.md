# AdVault

A self-hosted "save ads" tool for teams. A Chrome extension adds a Save button to ad libraries and social
sites. The ad's details and media are copied into your team's own library, where they stay after the platform
takes the ad down.

| Part | Path | What |
|---|---|---|
| Chrome extension | `extension/` | Manifest V3, no build step. Save buttons on the Meta Ad Library, TikTok (Creative Center, Ad Library and tiktok.com), Instagram, Pinterest, YouTube Shorts and the LinkedIn Ad Library. |
| API | `backend/` | Flask service for Cloud Run. Normalises each ad, copies its images and videos to Cloud Storage, transcribes video audio with an open Whisper model, and stores everything in Firestore. |
| Website | `web/` | Static app on Firebase Hosting. Search, filters, boards and folders, ad details with transcripts, and read-only share links. |
| Deployment | `firebase/`, `firebase.template.json`, `scripts/` | Firestore and Storage rules, Hosting settings, and the organization configuration. |

## Platform terms and content

**You are responsible for complying with each platform's terms.** That includes Meta, TikTok, Instagram,
Pinterest, YouTube and LinkedIn, and the rights of the people whose ads and posts you save.

- Some platforms restrict automated collection, downloading or re-hosting of their content. Check the current
  terms for every site you enable before you deploy AdVault.
- The extension only acts when a signed-in person clicks Save on a page they are viewing. It reads the data
  that page has already loaded. It does not crawl, and it does not bypass logins, paywalls or rate limits.
- Saved media is copied to storage you control. Board share links and individual ad links can be opened
  without signing in, so treat anything you save as visible to anyone who has the link.
- YouTube Shorts are saved as a thumbnail plus details. The video itself is not downloaded.

AdVault is not affiliated with or endorsed by any of these platforms. Their names are used only to describe
compatibility.

## How it works

- **Save.** The extension reads ad data from the page's own JSON: intercepted GraphQL, XHR and fetch
  responses, and server-rendered scripts. It does not rely on CSS class names. Meta cards are matched through
  their React props, with a "Library ID" text fallback.
- **Formats.** Image, video, carousel, catalogue (DPA) and dynamic creative (DCO) ads.
- **Media.** The API downloads every video, image, thumbnail and logo when you save, because ad-library CDN
  links expire. If the server cannot fetch a file, the extension fetches it from the browser (without cookies)
  and uploads it.
- **Limits.** Files are streamed to temporary storage, up to 150 MiB each (`ADVAULT_MAX_MEDIA_BYTES` lowers
  this). Browser uploads are capped at 31 MiB.
- **Transcripts.** faster-whisper with the open Whisper "small" model, on CPU. No paid API is used.
- **Data.** A dedicated Firestore database (`advault` by default) with three collections: `ads`, `nodes`
  (folders and boards) and `shares` (read-only board links).
- **Sign-in.** Google sign-in through Firebase Authentication, limited to verified accounts on one email
  domain. The website hands its session to the extension, so people sign in once.

## Configure your organization

Every deployment-specific value lives in one file: email domain, Firebase web settings, Cloud project, bucket,
service and website URLs, and the extension's name.

```sh
cp organization.example.json organization.json   # then edit it
scripts/organization.py check
scripts/organization.py render
```

`render` writes the generated files. Git ignores all of them.

- `web/organization.mjs`: the website's settings
- `web/privacy.html`: the privacy page, from `web/privacy.template.html`
- `firebase.json` and `.firebaserc`: Hosting, Firestore and Storage deployment settings
- `firebase/cors.json`: the media bucket's CORS policy
- `dist/extension/`: the configured extension, ready to load unpacked or package

| Field | Meaning |
|---|---|
| `organizationName` | Shown in the website header and sign-in screen. |
| `allowedEmailDomain` | Only verified Google accounts on this domain can sign in. With no domain, nobody can. |
| `privacyContact` | Contact address on the privacy page. |
| `apiBaseURL` | The Cloud Run service's URL (an https origin). |
| `webBaseURL` | Where people open the library. Share links use it. |
| `webOrigins` | Origins that serve the website, for example `https://<site>.web.app`. The first is the primary one: the API allows it for CORS and the extension gets host access to it. The extension accepts sign-in only from these origins and `webBaseURL`. |
| `extensionOrigins` | Exact Chrome extension origins allowed by backend CORS. Set this to the installed extension origin, for example `chrome-extension://<32-character-id>`. Empty by default. |
| `extensionInstallURL` | Optional. Where "Get the Chrome extension" points. Defaults to the ZIP that `tools/deploy-web.sh` publishes at `/downloads/advault-extension.zip`. An https URL also adds a `/install` redirect. |
| `firebase.*` | The Firebase web app's `apiKey`, `authDomain`, `projectId` and `appId` (Firebase console, Project settings). These are public client settings, not secrets. |
| `gcp.project`, `gcp.region` | The Google Cloud project and region. |
| `gcp.firestoreDatabase` | The Firestore database name. |
| `gcp.mediaBucket` | The Cloud Storage bucket for copied media. |
| `gcp.service`, `gcp.serviceAccount` | The Cloud Run service name and its runtime service account. |
| `gcp.hostingSite` | The Firebase Hosting site ID. |
| `extension.name`, `extension.description` | The extension's name and description in Chrome. |
| `media.extraGcsBuckets` | Optional. Public Cloud Storage buckets the API may also copy media from. |

The API reads the same settings from environment variables. `backend/deploy.sh` sets them from the file
(`scripts/organization.py env`). For local runs it falls back to `organization.json`, or to the file named by
`ADVAULT_ORGANIZATION_FILE`.

## Deploy

You need a Google Cloud project with Firebase, the `gcloud` and `firebase` CLIs, and Python 3.12.

1. In Firebase: enable Authentication with the Google provider, create a web app, and add your website origins
   as authorised domains.
2. Create the Firestore database named in `gcp.firestoreDatabase` and the media bucket named in
   `gcp.mediaBucket`.
3. Create the runtime service account. It needs Firestore user access, object admin on the media bucket, and
   permission to look up Firebase Auth users.
4. Fill in `organization.json`, then run `scripts/organization.py check` and `scripts/organization.py render`.
5. Deploy the API: `backend/deploy.sh`. It uses Cloud Build and Cloud Run, and bakes the Whisper model into
   the image.
6. Deploy the rules: `firebase deploy --only firestore,storage:advault`.
7. Apply the bucket CORS policy: `gsutil cors set firebase/cors.json gs://<mediaBucket>`.
8. Deploy the website: `tools/deploy-web.sh`. It packages the extension into `web/downloads/` first.

Only deploy with `--only` targets if the Firebase project hosts other apps.

**Install the extension.** Run `tools/package-extension.sh` to build `dist/advault-extension-<version>.zip`.
Then either:

- load `dist/extension/` unpacked from `chrome://extensions`, or
- publish the ZIP to the Chrome Web Store, privately for your organization if you prefer.

## Develop and test

```sh
python3.12 -m venv backend/.venv && backend/.venv/bin/pip install -r backend/requirements-dev.txt
npm test                                  # extension and website (node --test), then API and scripts (pytest)
node tools/gen-canonical-fixtures.js      # regenerate the extension-to-API contract fixtures
python3 tools/api-smoke.py VIDEO          # save one fixture ad against a deployment
```

`tools/api-smoke.py` signs in as a disposable password user that you create in Firebase Authentication. It
reads that user's `{"email", "password"}` from `~/.config/advault/e2e-user.json`.

Test fixtures are synthetic. They keep the structure of each platform's responses but contain no real ads,
accounts or media.


## Licence

MIT, see [LICENSE](LICENSE). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
