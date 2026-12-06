# Security

## Status

Version 1.0. Every invariant below has automated tests that run in CI, and
the shell ↔ frame and extension message schemas are fuzz-tested (milestone
M5, the security review). There has been **no external audit** yet, so keep
a copy of important vaults somewhere else as well. The files are standard
KDBX 4 and open in KeePassXC.

Reports with a breach check, optional statistics sensors, diagnostics and a
dashboard card came in M6. What each of them reveals, and to whom, is listed
under [Reports and the breach check](#reports-and-the-breach-check) and
[Home Assistant side](#home-assistant-side). The extension can keep website
passkeys in the vault since M8 (off by default, see
[Website passkeys](#website-passkeys)). Since M9 several vaults can be open
at once, and Home Assistant users can share a vault without sharing a
password, see [Several vaults and shared vaults](#several-vaults-and-shared-vaults).
M10 adds item types (cards, identities, secure notes, Wi-Fi networks) and
filling cards and addresses into page forms, see
[Cards and identities in page forms](#cards-and-identities-in-page-forms),
a Firefox build of the extension ([Firefox](#firefox)) and a command-line
tool that leaves decryption to KeePassXC
([Command-line tool](#command-line-tool)).
What the integration and the extension keep, and where, is in
[PRIVACY.md](PRIVACY.md).

| Version | Supported |
|---|---|
| 1.0.x | Yes: fixes are released as 1.0.x |
| Earlier development builds | No |

## Design in one paragraph

Vaults are standard KDBX 4 files encrypted with your master password and an
optional key file (Argon2id with ChaCha20 or AES). Only two places decrypt
them: the browser extension, and a sandboxed frame inside the Home Assistant
panel. (The command-line tool decrypts nothing itself: it hands a copy to
KeePassXC on your computer.) Home Assistant stores the encrypted file, its
revisions and backups.
It never receives the master password, derived keys or plaintext. `PLAN.md`
§4.3 has the full model; this page sums it up.

## Trust model

| Path | Why it can be trusted | What it still depends on |
|---|---|---|
| Browser extension | Its code comes from the store or a local build. It never runs code that Home Assistant sends. | A clean browser: no malware and no malicious extension with broad permissions. Memory while the vault is open. |
| Panel (sandboxed vault frame) | The frame is isolated (`sandbox` without `allow-same-origin`, strict CSP), so other scripts on the Home Assistant page can't read it. | An unmodified Home Assistant server. A server that changes the frame HTML, or shows a fake frame, defeats it. **The extension is the strongest path.** |
| Command-line tool (`haskp`) | It has no cryptography and never sees the master password: KeePassXC's own `keepassxc-cli` opens a private copy and asks for it. The tool uses Python's standard library only. | The computer and account it runs on, the KeePassXC you installed, and the long-lived access token it keeps. |
| Home Assistant server | Not trusted with secrets. It only keeps ciphertext, and for shared vaults public keys and vault keys sealed to them, which it can't open. | Availability: it can delete or roll back files. Backups and rollback detection (below) cover that. For shared vaults, people comparing key fingerprints once (below). |

## Threats and responses

| Threat | What an attacker gets | Response |
|---|---|---|
| Leaked Home Assistant backup or config folder | KDBX ciphertext for offline guessing | Argon2id with 64 MiB by default, a minimum master password strength, optional key file, a repair for weak settings |
| Malicious Home Assistant integration (Python) | Ciphertext and metadata; it can change the panel's code | The extension is not affected. A documented limit for the panel |
| Malicious frontend card or add-on | The Home Assistant token | Plaintext and key input exist only inside the frame. (Panel quick unlock is the exception, see below) |
| Network attacker on the LAN | Over HTTP: tokens, ciphertext, injected panel code | The panel refuses to start over plain HTTP. The extension warns on HTTP |
| Malicious web page | Misused autofill, clickjacking, forged messages | Origins come from the browser, never from the page. Fill only on a user action. Menus in extension-origin iframes, checked for visibility |
| Phishing page asking for a passkey | A passkey signature to use on the real site | The origin comes from the browser and must match the site's relying party ID, and every signature needs a click in an extension window the page can't cover |
| Leaked Home Assistant token | Download, overwrite or delete the ciphertext | Backup ring, revision checks, revoking browsers from the panel |
| Server serves an older revision (rollback) | Deleted entries come back, recent changes disappear | KDBX integrity (HMAC) plus a comparison with the newest revision each browser has seen |
| Lost device | Encrypted cache, Home Assistant token | The vault still needs the master password. Revoke the browser from the panel |
| Server that swaps a sharing key | A shared vault's key, if the owner seals it to the server's key, or what a member saves in a vault the server made up | Five words per key to compare before adding someone. The vault remembers the keys it was sealed to and seals new vault keys to those again. Members remember the owner's key and are warned if it changes. The people list shows the keys the vault uses, not the server's listing |
| Removed member of a shared vault | What they saw or copied while they had access | The server refuses them at once, and the owner's panel gives the vault a new key. Change the passwords that matter |
| Curious breach-check service | Your IP, your Home Assistant address and five hex characters of each checked password's SHA-1 | k-anonymity with padded answers, and only when you start a check |

## Invariants

These rules are enforced by tests in CI. `packages/core/test/invariant-coverage.test.ts`
lists the tests for each one and fails if any of them disappears.

- **I1** The server API has no field for plaintext secrets, master passwords or
  derived keys. The vault body is opaque KDBX bytes.
- **I2** Frame → shell messages carry no plaintext; message types are checked
  against an allowlist. Shell → frame commands can't reveal or export secrets:
  that only starts from a user action inside the frame.
- **I3** Content scripts never receive the whole vault or entries for other
  origins. Only the chosen entry's values go to the target frame, at fill time.
- **I4** The service worker works out the fill target from `sender` (tab and
  frame), never from a URL sent by a page or a content script.
- **I5** No remote code, CDN or `eval`. Extension CSP:
  `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
- **I6** Secrets never go into logs, diagnostics, events or entity attributes.
  Statistics sensors carry counts and dates and have no state attributes;
  diagnostics carry versions and counts; events carry ids.
- **I7** No home-made cryptography: KDBX 4 through `kdbxweb`, WebCrypto
  (AES-GCM, HKDF) and `hash-wasm` only.
- **I8** The server backs up the previous revision before every overwrite.
- **I9** Every string from a vault is rendered as untrusted text: text bindings
  only, never `innerHTML`.
- **I10** Safe defaults: no autofill on page load, no auto-submit, and no panel
  over plain HTTP.

## Quick unlock

Quick unlock opens a vault without typing the master password. It is off
until you set it up. A new master key (password or key file) cancels every
quick unlock for that vault: passkeys and PINs have to be set up again.

### Passkey (WebAuthn PRF)

A passkey with the PRF extension (Windows Hello, Touch ID, a security key)
gives a 32-byte secret only after you verify yourself. That secret goes
through HKDF-SHA256 to an AES-256-GCM key, which seals the vault's composite
key parts (the password hash and the key file hash). The sealed bundle is
bound to the vault and to its master-key version (`credentials_epoch`), so it
can't be used for another vault or after a master key change.

- **In the extension** (recommended): you register the passkey in the options
  page. The bundle stays in the extension's own storage, and the unlock runs
  in a small extension window. The PRF secret never leaves the extension.
- **In the panel** (optional, with a warning): the browser allows WebAuthn
  only on the Home Assistant page, not inside the sandboxed frame. So the PRF
  secret passes through the Home Assistant page on its way to the frame, and
  the sealed bundle is stored on the server (up to 10 passkeys per vault).
  Any script that runs on the Home Assistant page while you unlock, such as a
  compromised custom card or frontend add-on, could read the PRF secret and,
  with the server's bundle, open the vault. Use panel quick unlock only if you
  trust every frontend extension installed in Home Assistant.
- The Home Assistant Companion app's web view doesn't support WebAuthn. Use the
  master password there.

### Session PIN (extension only)

After you unlock with the master password, you can set a PIN (4 to 64
characters) for the rest of the browser session. The key parts are sealed with
Argon2id (19 MiB, 2 passes) and AES-GCM. The bundle is kept in
`chrome.storage.session`, which lives in memory only, is cleared when the
browser closes, and is readable only by the extension's own pages.

Five wrong PINs delete it, and so do "lock all", signing out, a revoked
browser and a new master key. The PIN keeps the "lock all" count from when
it was set, so a "lock all" that ran while the vault was locked voids it too:
the extension refuses the PIN and deletes it. The five-try limit is enforced
by the extension. Code that can already read the extension's memory could try
every short PIN offline. A PIN protects against someone at the keyboard, not
against malware on the computer.

## Website passkeys

The extension can create passkeys for websites, sign in with them and keep
them in the vault, the way KeePassXC does. This is not the same thing as
[unlocking the vault with a passkey](#passkey-webauthn-prf). It is off until
you turn on "Use the vault for passkeys" in the options, and it also needs
page integration (permission for all sites).

- **The private key stays in the vault.** The extension's vault engine makes
  and uses it with WebCrypto (ES256, EdDSA or RS256) and saves it as a
  protected attribute of an entry, in KeePassXC's format, so the same entry
  works in KeePassXC. The service worker, the content scripts and the page get
  only what a site always gets: the credential id, the public key, the
  signature and the user handle (I3).
- **The script on the page holds nothing secret.** A small script in the
  page's own JavaScript world answers `navigator.credentials.create()` and
  `get()`. It has no key and no vault data. A page that tampers with it
  changes only its own requests.
- **The origin comes from Chrome** (`sender`, I4), never from the page. The
  relying party ID must belong to that origin, as browsers require (or be
  listed at `https://<RP ID>/.well-known/webauthn` for related origins), and
  the signed client data carries that origin. A phishing site can't get a
  signature that works on the real site.
- **Nothing is created or signed without your click** in an extension window
  that the page can't cover or click into. It shows the site as Chrome
  reports it, the account and where the passkey goes. Names that come from
  the page are shown as plain text (I9). A tab can have one such window at a
  time. It closes when the page cancels or the page's time limit (270 seconds
  at most) runs out. A locked vault is unlocked in the same window.
- **Chrome answers** every request while passkeys are off, and always for
  plain HTTP sites (`localhost` only if you allow it), sites with the rule
  "No passkeys" and autofill-style passkey prompts (conditional UI). With
  "Let the browser handle requests the vault cannot answer" on, the default,
  Chrome also answers for frames from another origin, a signed-out
  extension, algorithms the extension doesn't support and sign-ins on sites
  with no passkey in the open vault, and the window offers "Use another
  device" (a phone or a security key). With it off, the extension refuses
  those requests and the window has no "Use another device".
- **What sites see:** "none" attestation with an all-zero AAGUID, so the
  passkey shows up as an anonymous authenticator (KeePassXC puts its own
  AAGUID there). The backup flags (BE, BS) say the passkey is backed up,
  because it lives in a synced vault. The user-verified flag is always set:
  the vault was opened with its master key or a quick unlock, and you
  confirmed in the window, as with KeePassXC. Sites that accept only certain
  hardware authenticators refuse it.
- **`.passkey` files** hold the private key unencrypted, in KeePassXC's
  format. The panel warns before exporting one (or a zip of several), and
  makes the file inside the vault frame (I2). Delete it once it has been
  imported.

## Cards and identities in page forms

Cards, identities, secure notes and Wi-Fi networks are ordinary KDBX entries
with a type mark (`HASKP_TYPE` custom data) and their values in attributes;
card numbers, security codes, PINs and identity document numbers are
protected attributes. The extension fills cards and identities into page
forms the way it fills logins:

- **Only on your click** in the popup, which lists a card or an identity
  only when the page has fields of that kind. Nothing is filled when a page
  loads or a field gets focus (I10).
- **Values go out last, and only what each frame's fields take** (I3). The
  service worker first finds the frames with such fields (no values in that
  step), then asks the vault engine for the values those fields need, and
  gives each frame only the values of its own fields: a payment frame gets
  the card number, not your address.
- **Another site's frame needs your answer.** Card fields often sit in a
  payment provider's frame. The popup names such sites and fills them only
  if you allow them; before that nothing at all is filled. The page's own
  origin comes from Chrome (I4); "allow" is checked against the frames the
  extension found, so allowing a site the page doesn't show adds nothing.
  Frames with no site of their own (sandboxed or `data:` frames, whose
  origin is opaque) are never offered or filled: there is no site to ask
  you about.
- **Cards only on secure pages.** Card values go only into HTTPS pages (or
  http on this computer, which browsers treat as secure) and frames that
  are secure contexts. Identities also fill plain http pages, as browsers'
  own address autofill does.
- **Field detection is guesswork.** The extension reads `autocomplete`
  attributes first, then names and labels (English and Korean words). A
  page can label a field misleadingly, so check what was filled before you
  submit, as with any autofill. Hidden, disabled and read-only fields are
  never filled.
- **The popup's details** show concealed fields one at a time on request;
  the details themselves carry no concealed values. Copied concealed
  values are cleared from the clipboard like passwords.

## Firefox

The Firefox build is the same code as the Chrome and Edge extension, packed
as a Manifest V2 add-on with a persistent background page that holds the
vault engine in a frame of its own (Chrome's offscreen document). The same
rules apply: origins come from the browser, nothing is filled without your
click, and the content security policy is the same (I3, I4, I5, I10). It
leaves out what Firefox can't do safely or at all:

- **Nothing is drawn in web pages.** The field icons, account menu and save
  bar rely on the click-jacking guard (IntersectionObserver v2, which tells
  whether a frame is really visible), and Firefox doesn't have it. Fill from
  the toolbar popup, the context menu or the shortcuts instead.
- **No website passkeys, no HTTP authentication, no passkey quick unlock**
  (a session PIN works), and no locking when the screen locks, which Firefox
  doesn't report. The vault still locks after the time you set.
- Until the add-on is signed and listed by Mozilla (not done yet), Firefox
  loads it only as a temporary add-on from a local build.

## Command-line tool

`cli/haskp.py` uses Python's standard library and contains no cryptography.
It downloads the encrypted vault, writes it to a temporary folder only you
can open, and runs KeePassXC's `keepassxc-cli` on it. keepassxc-cli asks for
the master password and key file itself; the tool never sees them, a vault
key or a decrypted value (I1, I7). What keepassxc-cli prints or writes
(`show`, `export`, `clip`) goes where you tell it, as when you use KeePassXC
directly.

- **Changes are never dropped.** A changed copy is uploaded only on top of
  the revision it came from (`If-Match`). If the vault changed meanwhile,
  keepassxc-cli merges both first. A copy that still can't be uploaded is
  kept, encrypted, in the tool's configuration folder (`kept/`), and the tool
  tells you how to merge it later. The temporary folder is deleted when the
  command ends.
- **The token.** The tool signs in with a Home Assistant long-lived access
  token, from `HASKP_TOKEN` or a file only your account can read (on Linux
  and macOS the tool refuses a token file others can read; on Windows the
  file sits in your profile's application data). Such a token can download,
  overwrite and delete ciphertext and revoke browsers, like any Home
  Assistant token, but it can't open a vault. Delete it in your Home
  Assistant profile when you no longer need it; `haskp logout` only removes
  the local copy.
- **Transport.** Plain `http://` is refused except to this computer, unless
  you add `--allow-http`, because the token would travel unencrypted.
  Redirects are never followed (they would carry the token elsewhere).
  Certificates are checked; a private certificate authority is given with
  `--cafile`. Downloads are checked against their SHA-256.
- **Shared vaults** stay with the panel and the extension: their key is
  sealed to each person's sharing key, which only those two hold.

## Rollback detection

The KDBX integrity check stops a changed file, but not a valid older one. A
restored Home Assistant backup, or someone with access to the server, can put
an older revision back. Each browser remembers the newest revision it has
seen of each vault: the panel in the Home Assistant page's local storage, the
extension in its encrypted cache. When the server offers an older one:

- The panel warns after unlocking and keeps warning until you press "Continue
  with this version". Older revisions are under Vault settings › Backups.
- If it happens while a vault is open, saving pauses until you choose between
  keeping your version and taking the server's. Nothing is overwritten
  silently either way.

The check works per browser. A new browser, a browser with its site data
cleared, or another device has no history to compare with. Restoring a backup
from the panel creates a new revision, so it doesn't warn.

## Emergency kit

The vault creation wizard ends with an emergency kit, a sheet to print or
download. It is also under Vault settings › Master key. It contains no secret:
the vault name and ID, the date, whether a key file is needed, where the
encrypted file is in the Home Assistant config folder, and blank lines for the
Home Assistant address and the master password, to fill in by hand. Store it
like a passport. Nobody can recover a forgotten master password, not even
Home Assistant.

## Several vaults and shared vaults

Since M9 a user can keep several vaults open together and share a vault with
other people on the same Home Assistant.

- **Several open vaults.** The panel shows each open vault in a tab. In the
  extension, the vault you unlock also opens the vaults it links to (an
  entry in its `AutoOpen` group holds the other vault's master password, as
  in KeePassXC) and the vaults shared with you. They lock together. A linked
  vault is as safe as the vault that holds its password.
- **How sharing works.** Everyone who shares makes a sharing key (X25519) in
  their browser. The private half is kept inside one of their own vaults,
  which can't itself be shared; Home Assistant gets only the public half. A
  shared vault is an ordinary KDBX 4 file whose master password is a random
  256-bit vault key. The owner's browser seals that key to each person's
  public key and hands Home Assistant the sealed copies. A copy opens only
  for that person, that vault and that key generation, and only with the
  private half. Home Assistant can't open any of them (I1).
- **The cryptography is standard (I7).** Sealing is HPKE (RFC 9180) in its
  authenticated mode, with the owner's sharing key as the sender:
  DHKEM(X25519, HKDF-SHA256), HKDF-SHA256 and AES-128-GCM. It is built from
  WebCrypto's X25519, HMAC-SHA-256 and AES-GCM exactly as the RFC defines it
  and checked against the RFC's test vectors. Nothing new is designed here.
- **The server is not trusted with keys.** Before you add someone, compare
  the five words of their key: they read theirs from Vault settings ›
  Sharing, you read the ones your panel shows. The vault remembers the keys
  it was sealed to, and a later vault key is sealed to those remembered keys,
  never to a key fetched from the server again. A member's own vault
  remembers the owner's key the first time a shared vault opens. If a vault
  later comes from another key, the panel warns and shows the old and new
  words, and the extension refuses it. The people list shows the words of
  the keys the vault really uses, not of whatever the server lists.
- **Who can do what.** Everyone with access reads and changes the vault, and
  changes merge as they do between your own devices. Only the owner adds or
  removes people (up to ten besides the owner), gives the vault a new key or
  deletes it. A member can leave.
- **Removing someone.** Home Assistant refuses them at once and drops their
  sealed copy; their browsers close the vault and delete their cached copy.
  The owner's panel then gives the vault a new key (at once if the vault is
  open there, otherwise the next time it opens), so later revisions don't
  open with the old one. Whatever they saw or copied while they had access
  stays with them, as with any shared password: change the passwords that
  matter.
- **What Home Assistant learns.** Who shares which vault with whom, when keys
  change, the public keys and sealed copies, and the usual sizes and
  revisions. Registering a sharing key puts your name in the list of people
  others on this Home Assistant can share with. Diagnostics count shared
  vaults, memberships and sharing keys, nothing more.
- **What follows from the design.** Shared vaults have no quick unlock: they
  open with your sharing key, through your own vault. Backups of a shared
  vault from before its current key can't be restored, because nobody holds
  a copy of that key any more.
- **Group containers (KeeShare).** Exporting a group writes a separate
  KDBX 4 file protected by the password you choose. Signed containers aren't
  supported, so make sure of where a container came from before you merge it.
- **Browser restriction (`BrowserRestrictKey`).** Limiting a group to one
  connected browser keeps its logins out of page filling in the other
  browsers. It is a filter, not a protection: every browser that opens the
  vault still has all of it.

## Reports and the breach check

The health check, statistics and browser statistics run inside the frame on
the open vault. Nothing leaves it.

The breach check asks Have I Been Pwned (`api.pwnedpasswords.com`) whether
your passwords appear in known breaches, with k-anonymity:

- The frame hashes every distinct password with SHA-1 and passes only the
  first five hex characters of each hash to the panel shell. The full hash
  and the password never leave the frame.
- The shell asks for the list of hashes starting with that prefix, with
  `Add-Padding: true` so every answer is about the same size, and without
  cookies, referrer or redirects. The frame looks for the rest of the hash in
  the answer.
- Hundreds of known hashes, and far more unknown ones, share each prefix, so
  the service can't tell which password you have.
- The browser adds an `Origin` header to the request. The service (behind
  Cloudflare) therefore learns your IP address, your Home Assistant address
  and the prefixes you asked about.
- It runs only when you press "Check now" in the panel's reports. Dashboard
  cards can't run it.

## Home Assistant side

### Repairs

The integration raises these repairs (Settings › System › Repairs). They
carry counts only, never vault names or owners.

- **HTTPS address missing**: Home Assistant has no HTTPS address. Serve HTTPS
  (for example the Let's Encrypt or NGINX add-on, Home Assistant Cloud, or a
  reverse proxy) and enter the HTTPS address under Settings › System ›
  Network. The panel won't open the vault over plain HTTP.
- **Weak key derivation**: a vault uses Argon2 with less than 16 MiB or fewer
  than 2 passes, or AES-KDF with fewer than 1,000,000 rounds. Weak settings
  make guessing the master password from a leaked backup cheaper. Unlock the
  vault in the panel and choose Argon2id with at least 64 MiB under Vault
  settings › Security (or in KeePassXC under Database settings › Security).
- **Vault close to the size limit**: a vault uses more than 80% of the
  configured limit. Uploads above it are refused. Remove large attachments or
  raise the limit in the integration options.
- **Panel files missing**: the frontend files are missing. Reinstall from HACS
  and restart.
- **New browser connected**: every newly signed-in extension raises a notice
  for administrators. Opening it shows the Home Assistant user, the browser's
  name and when it connected, with two choices: "I know this browser" closes
  the notice, and "Disconnect" revokes the browser the way its owner can in
  the panel. The stored notice holds only the browser's random id, because
  Home Assistant puts repair issues into diagnostics downloads; the names are
  looked up when the notice is opened. The notice goes away by itself when
  the browser is revoked or signs out.

### Lock all

The `ha_secure_keypass.lock_all` service (administrators only) locks every
open vault in every panel and connected extension, for all users. Extensions
also forget their session PIN. It can run from an automation, for example
when everyone leaves home.

Home Assistant also counts every "lock all" and keeps the count, which only
ever grows. A panel or extension that was not connected when it ran (offline,
reconnecting, or unlocked a moment earlier and still connecting) sees the
count has moved as soon as it connects again, and locks. Until then such a
vault stays open under its own auto-lock (idle time, screen lock). The count
is a plain number, not a secret.

### Connected browsers and backups

Every signed-in extension appears in the panel under "Connected browsers".
Revoking one deletes its Home Assistant refresh token, and an open vault in
that browser locks at once. Every overwrite keeps the previous revision in a
backup ring (I8). A deleted vault stays in the server's trash for 30 days, and
deleted entries go to the vault's recycle bin first. The `backup_now` and
`prune_backups` services (administrators only) copy every vault's current
revision into its backup ring, or apply the retention options, right away.

### Statistics sensors

They are off by default and need two people to agree, because every Home
Assistant user can see entities and a vault's device is named after the
vault: an administrator turns on statistics sensors in the integration
options, and the vault's owner turns on "Publish statistics to Home
Assistant" in the panel (Vault settings › Shown before unlocking).

A published vault then gets a device with its number of entries, weak,
reused and expired passwords, the next expiry date, the last change, the
revision and the file size. The panel works out the counts after you unlock
the vault (the server can't, I1) and sends numbers and a date only: no
titles, user names or addresses. The sensors have no state attributes, and
Home Assistant records their history like any other sensor's. Anyone holding
the owner's token could send false counts, so treat them as information
only. Turning publishing off deletes the stored counts and the device.

### Diagnostics and events

Diagnostics (the integration's "Download diagnostics") hold versions, limits,
options and counts. They leave out vault names and ids, user ids, browser
names and the sidebar title, because diagnostics get attached to public bug
reports. Bus events (`ha_secure_keypass_vault_updated`, `_device_registered`,
`_device_revoked`) carry ids only.

### Dashboard card

The `custom:ha-secure-keypass-card` card shows one of your vaults, read-only,
on a dashboard. It runs the same sandboxed frame as the panel, so the master
password is typed inside the frame, and every card unlocks on its own: cards
never share an open vault, because the key would have to pass through the
Home Assistant page. A card can't edit, upload, change settings or run the
breach check; the panel shell blocks those requests as well as the frame.
Its configuration holds a title and a vault id, no secrets. Whoever opens
the dashboard sees only their own vaults, and only after unlocking. A card
showing a shared vault unlocks the vault keeping the sharing key inside the
same frame.

## Supply chain

- Every dependency is on an allowlist (`PLAN.md` appendix C), pinned to an exact
  version, and installed from the lockfile with `npm ci`. Every package has an
  npm registry URL and a `sha512` integrity hash.
- `.npmrc` sets `ignore-scripts=true`, so dependency install scripts don't
  run.
- The packages that end up in the panel and extension bundles, and their
  licences (MIT, BSD-3-Clause, Apache-2.0), are checked by
  `packages/core/test/supply-chain.test.ts`. A new package fails that test
  until it is reviewed.
- CI runs `npm audit`. The Python integration has no runtime dependencies
  beyond Home Assistant itself, and the command-line tool none beyond
  Python's standard library (and the KeePassXC you install).
- No code is loaded at runtime from anywhere else: no CDN, no remote scripts,
  no `eval` (I5).

## Known limits

- A forgotten master password can't be recovered.
- JavaScript can't guarantee that memory is wiped. Locking drops references
  and clears the page, as well as it can.
- The panel relies on an unmodified Home Assistant server. The extension is
  the strongest path.
- An infected computer or browser, or a malicious extension with broad
  permissions, can read what you see and type.
- The breach check tells Have I Been Pwned your IP address, your Home
  Assistant address and five hex characters per checked password (see
  above). Published statistics are visible to every Home Assistant user.
- A passkey in the vault is a key that can be copied, unlike one locked in a
  security key or in the operating system: whoever has the vault file and
  its master key has your passkeys. The same holds for passkeys in KeePassXC
  and other password managers.
- A page can tell that the extension handles passkeys on it, because the
  extension answers the page's capability checks (a platform authenticator,
  no conditional UI).
- A page can measure the account menu's frame while the menu is open on it.
  The frame fits its content, so its height tells how many saved accounts
  match the page (up to five) and which kind of screen the menu shows,
  nothing more. Titles and user names stay inside the extension's frame, and
  the content script still receives only the number of accounts.
- A member who never compares words with the owner can't tell, the first
  time, a vault the server made up from the real one. Compare them once.
- A member can copy everything in a shared vault while they have access.
  Removing them can't take that back.
- After someone leaves a shared vault, uploads still use the old vault key
  until the owner's panel gives it a new one (the extension leaves that to
  the panel). Home Assistant already refuses the person who left, so this
  matters only if they can also read the server's files.
- If the command-line tool is killed in the middle of a command, the
  encrypted temporary copy can stay in your temporary folder. It opens only
  with the master password; delete `haskp-*` folders there if you find one.
- Debug logging for Home Assistant's WebSocket API
  (`homeassistant.components.websocket_api`) makes Home Assistant itself
  write every message to its log. That includes vault and passkey names,
  the encrypted quick-unlock bundles and, for shared vaults, public keys and
  sealed vault keys. A bundle opens only with your
  authenticator, and vault files never travel over WebSocket. Still, turn
  that logging off when you are done and read a log before you share it.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting ("Report a vulnerability"
on the Security tab) rather than a public issue. Include the version, the
component (integration, panel frame, extension) and steps to reproduce. Use
test data only: never send a real vault, password or token. This is a
volunteer project, so replies are best effort.
