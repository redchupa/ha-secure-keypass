# HA Secure KeyPass

[한국어](README.md) | [English](README.en.md)

[![HACS Action](https://github.com/redchupa/ha-secure-keypass/actions/workflows/hacs.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/hacs.yml)
[![Hassfest](https://github.com/redchupa/ha-secure-keypass/actions/workflows/validate.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/validate.yml)
[![Python](https://github.com/redchupa/ha-secure-keypass/actions/workflows/python.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/python.yml)
[![JavaScript](https://github.com/redchupa/ha-secure-keypass/actions/workflows/js.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/js.yml)
[![Release](https://img.shields.io/github/v/release/redchupa/ha-secure-keypass?label=release)](https://github.com/redchupa/ha-secure-keypass/releases)
[![License](https://img.shields.io/github/license/redchupa/ha-secure-keypass)](LICENSE)

A self-hosted password manager for Home Assistant. Home Assistant keeps your
password vault **encrypted only**; it is decrypted **only in your browser**,
in a Chrome extension and in a sidebar panel.

Vaults are standard **KDBX 4** files, so KeePassXC, KeePassDX and Strongbox
open them as they are. Home Assistant stores the ciphertext, its revisions
and backups. It never receives the master password or any plaintext.

> There has been no external security audit yet. Keep a copy of important
> vaults somewhere else (KeePassXC opens them). The security model and its
> limits are in [SECURITY.md](SECURITY.md).

[![Open your Home Assistant instance and open a repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=redchupa&repository=ha-secure-keypass&category=integration)

![The panel: the entry table and a preview](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-vault.png)

## Features

**Vaults and the panel**

- A **KeyPass** sidebar panel: create a vault (master password strength
  check, a KDF tuned to this device), unlock, lock automatically
- The entry table: saved date, site, address, username and password (masked,
  shown only with the eye button), logins grouped per site, a preview pane,
  columns to choose and sort
- KeePassXC-level data management: groups, tags, recycle bin, history,
  attachments, icons, expiry, the search syntax, saved searches, placeholders
  and references
- Password and passphrase generators, one-time codes (TOTP, Steam), strength
  meter
- Import KDBX, CSV (Chrome, Edge, Firefox), Bitwarden (also encrypted),
  1Password (1PUX) and Proton Pass. Export KDBX, CSV, XML and HTML
- Vault settings (cipher, KDF, compression, master key, key file), backups to
  list, download and restore, a printable emergency kit
- Item types besides logins: cards, identities, secure notes and Wi-Fi (with
  a Wi-Fi QR code). The values are plain KDBX fields, so KeePassXC keeps them
- Website passkeys kept in the vault (the same format as KeePassXC), import
  and export of `.passkey` files
- Several vaults open side by side in tabs, KeePassXC-style linked vaults
  (AutoOpen), groups exchanged as separate password-protected files
  (KeeShare)
- Family sharing: use a vault together with other Home Assistant users. The
  vault key is sealed for each person with their own sharing key, so Home
  Assistant can't open it, and you compare five-word fingerprints before
  adding someone. Removing someone re-encrypts the vault with a new key

**Browser extension (Chrome, Edge, Firefox)**

- Sign in with your Home Assistant account (OAuth + PKCE). Toolbar button →
  this site's logins → fill
- The vault opens only inside the browser. The latest ciphertext is cached,
  so you can unlock and look things up while Home Assistant is off. Offline
  edits are merged and uploaded when you are back
- Page integration (optional permission): icons in login fields and an
  account menu, offers to save or update logins, one-time codes, a password
  generator on sign-up forms, context menu and shortcuts, site rules, HTTP
  basic authentication. Autofill and auto-submit are off by default
- Quick unlock with a passkey (WebAuthn PRF) or a session PIN
- Cards and identities: the popup offers them only on pages with those
  fields and fills them only when you click. A payment provider's frame shows
  its site name and waits for your permission first
- Website passkeys (optional, off by default): create a site's passkey in the
  vault and sign in with it; when the vault has none, the browser's own
  window takes over
- Shared and linked vaults open along with yours, and entries can be limited
  to chosen browsers (KeePassXC's `BrowserRestrictKey`)
- Microsoft Edge uses the same extension as Chrome. Firefox gets a reduced
  Firefox build (no in-page menu or passkeys, and a temporary add-on until
  Mozilla signs it)

**Home Assistant side**

- Reports: health check (KeePassXC's scoring), breach check with Have I Been
  Pwned (only the first five characters of each password's hash leave the
  browser), statistics
- A read-only Lovelace dashboard card that unlocks on its own
- Statistics sensors (only when both an administrator and the vault owner
  turn them on, numbers only), services `lock_all`, `backup_now` and
  `prune_backups`, diagnostics, repairs (weak KDF, storage limit, a newly
  connected browser and more)
- See and revoke signed-in browsers in panel › Settings › Connected browsers

**Command-line tool (optional)**

- `haskp`: list vaults, show, add and edit entries, backups and restore,
  connected browsers and lock-all from a terminal. It uses only Python's
  standard library and leaves decryption, editing and merging to KeePassXC's
  `keepassxc-cli`. Shared vaults open only in the panel and the extension

**For everyone**

- 10 languages (Korean, English, Japanese, Simplified Chinese, German, French,
  Spanish, Portuguese, Italian, Dutch), switched at once
- Everything works with the keyboard, controls have names and roles for
  screen readers, and colours keep WCAG AA contrast with your Home Assistant
  theme, light or dark

## Screenshots

| Chrome extension | The account menu on a page |
|---|---|
| ![Extension popup](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-popup.png) | ![Account menu](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-menu.png) |

| Editing an entry, with the generator | Reports (health check) |
|---|---|
| ![Entry editor](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-editor.png) | ![Reports](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-reports.png) |

| Dark theme | Dashboard card |
|---|---|
| ![Dark theme](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-dark.png) | ![Card](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/card.png) |

Every account in the screenshots is an example (`example.com`).

## Requirements

- Home Assistant **2026.10.0** or later
- Home Assistant reached over **HTTPS** (Home Assistant Cloud, a reverse
  proxy, Let's Encrypt and so on). Over plain HTTP the panel won't open a
  vault, because other devices on the network could read or change the page
  (`localhost` is the exception)
- For the extension: Chrome or Microsoft Edge 120 or later, or Firefox 153
  or later (the Firefox build)
- For the command-line tool (optional): Python 3.10 or later and KeePassXC
  2.7 or later

## Installation

### 1. The integration (HACS)

1. Use the **Open your Home Assistant instance** button above, or add
   `https://github.com/redchupa/ha-secure-keypass` in HACS › ⋮ (top right) ›
   **Custom repositories** with the type **Integration**
2. Download **HA Secure KeyPass** and restart Home Assistant
3. Settings › Devices & services › **Add integration** › **HA Secure KeyPass**

Without HACS, unzip `ha_secure_keypass.zip` from the
[releases](https://github.com/redchupa/ha-secure-keypass/releases) into
`<config>/custom_components/ha_secure_keypass/` and restart.

### 2. The Chrome extension

1. Install it from the
   [Chrome Web Store](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp)
   (**Add to Chrome**). Chrome keeps it up to date
2. In the extension's options, add your Home Assistant address
   (`https://your_ha_url`), choose **Allow access**, then **Sign in with Home
   Assistant**

You can also load the release zip in developer mode instead of using the
store ([installing](docs/INSTALL.md#english)). The Edge Add-ons listing is
still in review; until then, Edge users install from the Chrome Web Store or
load the same zip from `edge://extensions`. For Firefox and the command-line
tool, see [installing](docs/INSTALL.md#english).

### Passkeys for the Home Assistant login (optional)

This integration keeps vaults and doesn't change how you sign in to Home
Assistant. To sign in with a passkey too (Windows Hello, a security key),
install [ha-webauthn-mfa](https://github.com/anrolosia/ha-webauthn-mfa)
alongside it as its guide says; the two don't touch each other. If a passkey
login doesn't work in the extension's sign-in window, sign in with your
password or use a long-lived access token in the extension's options
([details](docs/INSTALL.md#english)). This is separate from the passkeys that
unlock a vault.

Updating, removing and troubleshooting are covered in
[docs/INSTALL.md](docs/INSTALL.md).

## Getting started

1. Open **KeyPass** in the sidebar and create a vault with a master password.
   Print the **emergency kit** offered at the end: nobody can recover a
   forgotten master password
2. Add entries, or bring your passwords over with Tools › **Import**
   (a KeePassXC vault, a Chrome CSV, Bitwarden, 1Password, Proton Pass)
3. Sign in to the extension, then on a site: toolbar button → account →
   **Fill**. For field icons and offers to save, turn on the "all sites"
   permission under the extension's options › Page integration
4. Tired of typing the master password? Set up a passkey or a session PIN in
   the extension's options › **Quick unlock**

More answers are in [docs/FAQ.md](docs/FAQ.md).

## Security at a glance

- A vault is KDBX 4, encrypted with your master password and an optional key
  file (Argon2id with ChaCha20 or AES). The server API has no field for
  plaintext secrets
- In the panel, plaintext and key entry live only inside a sandboxed frame
  without `allow-same-origin`; other scripts on the Home Assistant page (such
  as cards) can't read it
- The extension's content scripts never receive the vault, and the place to
  fill is taken from the tab and frame the browser reports
- No remote code, CDN or `eval`; dependencies come from an allowlist at exact
  versions; secrets never go into logs, diagnostics, events or sensors
- These rules (invariants I1–I10) are enforced by automated tests in CI

The threat model, trust boundaries and known limits are in
[SECURITY.md](SECURITY.md); the privacy policy is [PRIVACY.md](PRIVACY.md).

## Automation examples

For statistics sensors, an administrator turns on **Statistics sensors** in
Settings › Devices & services › HA Secure KeyPass › **Configure**, and the
vault owner turns on **Publish statistics to Home Assistant** in the panel's
vault settings › Shown before unlocking. Each published vault gets a device
named after it, with sensors for the number of entries, weak and reused
passwords, expired entries, the next expiry and the last change (no titles,
addresses or passwords). The numbers update when the vault is opened in the
panel.

Replace the entity IDs (`sensor.my_vault_…`) and the notify action
(`notify.mobile_app_my_phone`) below with your own, and paste into "Edit in
YAML" of the automation editor.

Notify when an entry has expired:

```yaml
alias: KeyPass expired entries
triggers:
  - trigger: numeric_state
    entity_id: sensor.my_vault_expired_entries
    above: 0
actions:
  - action: notify.mobile_app_my_phone
    data:
      title: KeyPass
      message: An entry has expired. See the reports in the panel.
mode: single
```

Notify seven days before the earliest expiry (the next expiry sensor is a
timestamp, so a time trigger can use it directly):

```yaml
alias: KeyPass expiry in 7 days
triggers:
  - trigger: time
    at:
      entity_id: sensor.my_vault_next_expiry
      offset: "-168:00:00"
actions:
  - action: notify.mobile_app_my_phone
    data:
      title: KeyPass
      message: An entry expires in a week.
mode: single
```

Notify when a new browser connects (the event carries a random id only; who
and which browser is shown in the notice under Settings › System › Repairs):

```yaml
alias: KeyPass new browser
triggers:
  - trigger: event
    event_type: ha_secure_keypass_device_registered
actions:
  - action: notify.mobile_app_my_phone
    data:
      title: KeyPass
      message: A new browser connected to a vault. Check Settings › System › Repairs.
mode: single
```

Lock every open vault when everyone has left (`lock_all` is an
administrator-only action):

```yaml
alias: KeyPass lock all when away
triggers:
  - trigger: numeric_state
    entity_id: zone.home
    below: 1
actions:
  - action: ha_secure_keypass.lock_all
mode: single
```

## Languages

The panel, the extension and the setup screens come in 10 languages. The
panel follows your Home Assistant profile language and the extension your
browser language; a choice in the settings applies at once.

Korean and English are written by hand. The other eight languages started
from machine translation, so **reviews and fixes are welcome**: edit the
language file in [`locales/`](locales/) (panel and extension) or
[`custom_components/ha_secure_keypass/translations/`](custom_components/ha_secure_keypass/translations/)
(setup, services, sensors) and open a pull request. CI checks keys and
placeholders.

## Documentation

| Document | Contents |
|---|---|
| [docs/INSTALL.md](docs/INSTALL.md) | Install, update, remove, HTTPS, troubleshooting |
| [docs/FAQ.md](docs/FAQ.md) | Frequently asked questions |
| [SECURITY.md](SECURITY.md) | Security model, threats, limits, reporting a vulnerability |
| [PRIVACY.md](PRIVACY.md) | Privacy policy (integration and extension) |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | HTTP API, WebSocket, messages, sync |
| [docs/PARITY.md](docs/PARITY.md) | Feature parity with KeePassXC and KeePassXC-Browser |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Building from source, dev setup, tests |
| [docs/PUBLISHING.md](docs/PUBLISHING.md) | Releases, HACS and the Chrome Web Store |
| [PLAN.md](PLAN.md) | Design and roadmap (Korean) |

## Support the project

If this is useful to you, a coffee keeps it going ☕

<table>
  <tr>
    <td align="center">
      <b>Toss</b><br/>
      <img src="https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/toss-donation.png" alt="Toss donation QR code" width="200"/>
    </td>
    <td align="center">
      <b>PayPal</b><br/>
      <img src="https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/paypal-donation.png" alt="PayPal donation QR code" width="200"/>
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/sponsors/redchupa"><img src="https://img.shields.io/badge/GitHub_Sponsors-❤️-pink?style=for-the-badge&logo=githubsponsors" alt="GitHub Sponsors"></a>
  <a href="https://www.paypal.com/redchupa"><img src="https://img.shields.io/badge/PayPal-Donate-00457C?style=for-the-badge&logo=paypal&logoColor=white" alt="PayPal"></a>
</p>

A ⭐ star on the repository helps too.

## License

GPL-3.0-or-later, because parts of KeePassXC's algorithms were ported. The
works used and their sources are listed in [NOTICE](NOTICE).

<!-- ai-policy:start -->
## 🛡️ AI use and server protection

The only reuse terms are those of the [LICENSE](LICENSE) (GPL-3.0-or-later). What follows is the author's request, not an additional license condition.
If you collect, train on or rewrite this code with AI tools, please keep its **server-protection logic** (request pacing, delays, cooldowns) intact, even when copying only part of the code, so that third-party servers are not overloaded.
Guidance for AI coding tools and agents is in [AGENTS.md](AGENTS.md).
<!-- ai-policy:end -->
