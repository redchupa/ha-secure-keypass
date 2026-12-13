# HA Secure KeyPass

[한국어](https://github.com/redchupa/ha-secure-keypass/blob/main/README.md) | [English](https://github.com/redchupa/ha-secure-keypass/blob/main/README.en.md)

[![HACS Action](https://github.com/redchupa/ha-secure-keypass/actions/workflows/hacs.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/hacs.yml)
[![Hassfest](https://github.com/redchupa/ha-secure-keypass/actions/workflows/validate.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/validate.yml)
[![Python](https://github.com/redchupa/ha-secure-keypass/actions/workflows/python.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/python.yml)
[![JavaScript](https://github.com/redchupa/ha-secure-keypass/actions/workflows/js.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/js.yml)
[![Release](https://img.shields.io/github/v/release/redchupa/ha-secure-keypass?label=release)](https://github.com/redchupa/ha-secure-keypass/releases)
[![License](https://img.shields.io/github/license/redchupa/ha-secure-keypass)](https://github.com/redchupa/ha-secure-keypass/blob/main/LICENSE)

**A password manager that lives in your own Home Assistant.** It keeps the username and password of every site in one vault and fills them into Chrome with one click. It does the same job as 1Password or Bitwarden, but the vault sits in your Home Assistant instead of on a company's server.

- Home Assistant stores **only the encrypted vault file**. The vault opens only inside your browser, so neither Home Assistant nor the developer can read it
- Vaults are standard **KDBX 4** files, so KeePassXC, KeePassDX (Android) and Strongbox (iOS) open them as they are
- It is free: no paid features, no ads, no developer servers

> There has been no external security audit yet. Keep a copy of important vaults somewhere else (KeePassXC opens them). The security model and its limits are in [SECURITY.md](https://github.com/redchupa/ha-secure-keypass/blob/main/SECURITY.md).

[![Open this repository in the Marketplace (HACS) of your Home Assistant](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=redchupa&repository=ha-secure-keypass&category=integration)

![The KeyPass panel: the entry table and a preview](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-vault.png)

## Contents

- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Before you start](#before-you-start)
- [Install and set up](#install-and-set-up) (steps 1 to 6)
- [Everyday use](#everyday-use)
- [Making it easier](#making-it-easier)
- [Backup and recovery](#backup-and-recovery)
- [On your phone](#on-your-phone)
- [Sharing with your family](#sharing-with-your-family)
- [Updating and removing](#updating-and-removing)
- [When you're stuck](#when-youre-stuck)
- [Glossary](#glossary)
- [Themes and looks](#themes-and-looks) (nine themes, your own themes, a theme per card)
- [What Home Assistant makes possible](#what-home-assistant-makes-possible) (blueprints, status card)
- [Features](#features), [Security at a glance](#security-at-a-glance), [Automation examples](#automation-examples), [Languages](#languages), [Documentation](#documentation), [Support the project](#support-the-project)

## Quick start

If you have installed a Home Assistant integration before, these five lines are enough. If this is your first time, follow [Install and set up](#install-and-set-up) one step at a time.

1. Install **HA Secure KeyPass** from the Marketplace (HACS) with the button above, then restart Home Assistant
2. Settings › Devices & services › **Add integration** › **HA Secure KeyPass**
3. Open **KeyPass** in the sidebar, create a vault and print the **emergency kit**
4. Install the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp). In its settings: **Add address** › **Allow access** › **Sign in with Home Assistant** › choose the vault
5. On a site's sign-in page: the KeyPass toolbar icon › the login › **Fill**

## How it works

HA Secure KeyPass has three parts.

| Part | Where it goes | What it does |
|---|---|---|
| The integration | Home Assistant (Marketplace or HACS) | Keeps the encrypted vault files and their backups |
| The KeyPass panel | Appears in the Home Assistant sidebar once the integration is added | Creates and opens vaults; adds, edits and organizes logins |
| The browser extension | Chrome (or Edge) | Fills usernames and passwords into sign-in forms and saves new logins |

The vault is opened in one place and stored in another.

```text
Chrome extension, KeyPass panel (the browser on your computer)
  - You type the master password only here
  - The vault is opened only here
        |
        |  Only the encrypted vault file (KDBX 4) travels
        v
Home Assistant
  - Keeps the ciphertext and the backups
  - Doesn't know the master password, so it can't open the vault
```

**The one thing to remember is your master password.** It is the only key to the vault and it is stored nowhere. If you forget it, neither the developer nor a Home Assistant administrator can open the vault for you. Print the **emergency kit** offered when you create the vault, write the master password on it by hand, and keep it like a passport.

## Before you start

| You need | How to check |
|---|---|
| Home Assistant **2026.10.0** or later | Settings › **About** shows the version |
| Home Assistant opened over **HTTPS** | The address bar starts with `https://` and shows a padlock. If not, see [Getting HTTPS ready](#getting-https-ready) below |
| The Marketplace or HACS | Home Assistant 2026.11 and later have Settings › **Marketplace**. On 2026.10, [HACS](https://hacs.xyz/) must be installed |
| A Home Assistant administrator account | Only administrators can add an integration. Every user then uses their own vaults |
| Chrome or Microsoft Edge 120 or later | Chrome › Settings › **About Chrome**. Firefox 153 and later use a reduced Firefox build ([INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english)). There is no Safari extension |

### Getting HTTPS ready

The KeyPass panel opens vaults only on an `https://` address. Over plain `http://`, another device on the same network could read or change the page and capture your master password (`localhost` is the only exception).

If you already open Home Assistant from outside on an `https://` address, use that address. If not, pick one of these:

- **Home Assistant Cloud** (**Home Assistant Link** in Settings): the easiest. Turning it on gives you an `https://` remote address
- **The DuckDNS or Let's Encrypt app** (Settings › **Apps**): gets a certificate so that Home Assistant answers over HTTPS itself
- **A reverse proxy**: if you already run NGINX Proxy Manager, Caddy, Traefik, a Synology NAS or similar, put Home Assistant behind it

Then enter that `https://` address in Settings › System › **Network** › **Home Assistant URL** (Internet or Local network). Otherwise Settings › System › **Repairs** shows "HA Secure KeyPass needs an HTTPS address".

## Install and set up

There are six steps. A Home Assistant administrator does steps 1–2 once; steps 3–6 are for each person who uses a vault.

### Step 1. Install the integration

**Home Assistant 2026.11 or later: with the button (easiest)**

1. Select this button

   [![Open this repository in the Marketplace (HACS) of your Home Assistant](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=redchupa&repository=ha-secure-keypass&category=integration)

2. A my.home-assistant.io page opens. The first time, it asks for your Home Assistant address (for example `https://your_ha_url`). Enter it and select **Open link**
3. If you haven't used the Marketplace before, "Before you install from the Marketplace" appears. Read it, tick **I understand the risks and agree** and select **Continue**
4. At "Add the custom repository redchupa/ha-secure-keypass to the Marketplace?", select **Add**. If you are asked to connect GitHub, connect it with **Connect GitHub**, then select the button in 1 again
5. On the **HA Secure KeyPass** page, select **Install**. In the install window, check that the latest version is chosen and select **Install**
6. When "Home Assistant needs a restart to start using HA Secure KeyPass." appears, select **Restart Home Assistant**. It takes one to five minutes, and automations pause meanwhile

**If the button doesn't work, add it by hand**

- Home Assistant 2026.11 or later: Settings › **Marketplace** › ⋮ (top right) › **Custom repositories** › **Add from link**. In the "Add from a GitHub link" window, enter `https://github.com/redchupa/ha-secure-keypass` as the **GitHub link** and select **Add**. Then find **HA Secure KeyPass** in the Marketplace and do 5–6 above
- Home Assistant 2026.10 (HACS): HACS › ⋮ (top right) › **Custom repositories**: add the same address with the type Integration. Open **HA Secure KeyPass** in HACS, select **Download**, then restart with Settings › System › the power icon (top right) › **Restart Home Assistant**

To install without the Marketplace or HACS, see **Manual** in [INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english).

### Step 2. Add the integration

1. After the restart, the HA Secure KeyPass page in the Marketplace may show "HA Secure KeyPass is installed. Set it up to start using it." with a **Set up** button: select it. The button below, or Settings › **Devices & services** › **Add integration** (bottom right) › search for `KeyPass` › **HA Secure KeyPass**, does the same

   [![Add HA Secure KeyPass to your Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=ha_secure_keypass)

2. The **Set up HA Secure KeyPass** window opens. There is nothing to fill in: select **Submit**, then **Finish**
3. **KeyPass** appears in the sidebar on the left. If it doesn't, reload the browser

The integration is added once per Home Assistant; your family doesn't add it again. Every Home Assistant user gets the same KeyPass entry and sees only their own vaults. Administrators can't open other people's vaults either.

### Step 3. Create your first vault

1. Select **KeyPass** in the sidebar. The **Create your vault** screen opens
2. **Vault name**: for example `Personal`. The name is shown on the unlock screen, so it is stored unencrypted. Don't put secrets in it
3. **Master password**: choose one with the tips below. Its strength must be at least **good** to create the vault. The eye button shows what you typed
4. **Repeat master password**: type it again
5. Read the warning and tick "I understand that a forgotten master password cannot be recovered."
6. Select **Create vault**. It measures this device's speed, encrypts the vault and saves it to Home Assistant (a few seconds)
7. In **Vault created**, select **Print emergency kit** (or **Download emergency kit** to print it later). Write your master password by hand in the blank on the sheet and keep it somewhere safe. If you chose **Later**, you can print it any time from Vault settings › **Master key**

> **Tips for a master password**
>
> - Four or five unrelated words strung together are easy to remember and strong. Avoid song lyrics, sayings, birthdays and phone numbers
> - Use a new password you have never used anywhere else
> - You will also type it on phones and other computers, so letters, digits and symbols that are easy to type everywhere work best
> - Don't keep the filled-in kit as a phone photo or a file on a computer

### Step 4. Add your logins

![Editing an entry, with the password generator](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-editor.png)

**One at a time**

1. Select **Add login** at the top of the panel
2. Fill in **Site name**, **Username** and **Password**. For a new password, **Generate** makes a strong one
3. In **Site address**, enter the address of the site you sign in to (for example `https://example.com`). **The extension finds this login on that site only through this address**
4. Select **Save**. It goes to Home Assistant by itself, and **Saved** shows at the top

Cards, identities, secure notes and Wi-Fi networks are under ▾ (**Add another kind of item**) next to **Add login**.

**Moving the passwords saved in Chrome**

1. Open `chrome://password-manager/settings` in Chrome and select **Download file** under **Export passwords**. Enter your Windows password or PIN if asked, and save the CSV file
2. In the KeyPass panel, select ⋮ (**More**, top right) › **Import** › **Choose a file…** and pick that CSV
3. Check the note "Looks like a Chrome or Edge export." and the preview, then select **Import**
4. The imported logins go into one new group (**CSV Import**). Look them over, then move them to other groups or leave them there
5. **Delete the CSV file right away and empty the recycle bin.** It is an unencrypted list of your passwords

The same **Import** brings logins in from other places.

| From | File to prepare |
|---|---|
| Edge, Firefox | The password CSV each browser exports |
| KeePassXC, KeePass and others | The `.kdbx` file. Copy its entries into this vault, or add the file as another vault unchanged |
| Bitwarden | A JSON export (password-protected exports work too) |
| 1Password | A 1PUX export |
| Proton Pass | A JSON or ZIP export |

### Step 5. Install the Chrome extension

1. On [HA Secure KeyPass in the Chrome Web Store](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp), select **Add to Chrome** › **Add extension**
2. When it is installed, the **HA Secure KeyPass settings** page opens by itself. **Getting started** at the top lists what to do, in order
3. Select the puzzle-piece icon in the toolbar, then the pin next to HA Secure KeyPass, to keep it in the toolbar

- **Microsoft Edge**: the Edge Add-ons listing is still in review. Open the Chrome Web Store link above in Edge, select **Allow extensions from other stores**, then install. The rest is the same as in Chrome
- **Firefox**: there is a reduced Firefox build; see **Firefox** in [INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english)
- Without the web store, you can load the zip from a release in developer mode ([INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english))

### Step 6. Connect the extension to Home Assistant

You can also open the settings page by right-clicking the KeyPass toolbar icon › **Options**.

1. Under **Home Assistant**, enter the address and select **Add address**
   - Use only the start of the address you open Home Assistant with, for example `https://your_ha_url` (leave out paths such as `/lovelace/0`)
   - If your home and outside addresses differ, add both. They are tried from the top
2. Select **Allow access**, then **Allow** in the window Chrome shows. The extension connects only to the addresses you allowed
3. Select **Sign in with Home Assistant**. A new window shows your usual Home Assistant sign-in page. After you sign in (and pass two-factor authentication if you use it), the window closes and "Signed in as …" appears
4. **This browser**: change **Name shown in Home Assistant** to something you will recognize (for example `Living room PC Chrome`). It is how you find this browser later if you want to disconnect it
5. **Vault**: in **Vault used in this browser**, choose the vault from step 3. If it isn't listed, select **Refresh**
6. Select the KeyPass toolbar icon, type your master password and select **Unlock**

Once it is connected, **New browser connected to HA Secure KeyPass** appears at the top of the Home Assistant settings (Settings › System › **Repairs**). If it is the browser you just connected, open it and choose **I know this browser**. If you don't know the browser, choose **Disconnect this browser** and change your Home Assistant password.

The toolbar icon, and the text shown when you hover over it, tell you the current state.

| Icon | On hover | What to do |
|---|---|---|
| Grey icon, grey `!` | HA Secure KeyPass — not connected — open the settings | Do 1–3 on the settings page |
| Grey icon, orange `!` | HA Secure KeyPass — sign in from the settings | You signed out, this browser was disconnected, or the sign-in expired. Select **Sign in with Home Assistant** again |
| Grey icon | HA Secure KeyPass — locked | Select the icon and type your master password |
| Coloured icon | HA Secure KeyPass — unlocked | Ready to use |

## Everyday use

![The Chrome extension popup](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-popup.png)

### Signing in to a site

1. Open the sign-in page
2. Select the KeyPass toolbar icon. **This site** lists the saved logins
3. Select **Fill** on a login. The username and password go in
4. Press the site's sign-in button yourself (auto-submit is off by default)

The keyboard works too. On a Mac, press Control instead of Alt.

| Shortcut | What it does |
|---|---|
| Alt+Shift+U | Fill username and password |
| Alt+Shift+P | Fill password only |
| Alt+Shift+O | Fill one-time code (TOTP) |
| Alt+Shift+G | Show password generator |

You can change the shortcuts at `chrome://extensions/shortcuts`. You can also right-click a sign-in field and fill from the KeyPass menu.

### Saving a new login

- **By default**: type the username and password on the site and, before pressing its sign-in button, select the KeyPass toolbar icon › **Add login** › **Get from this page** › **Save**
- **With page integration on**: after you sign in, a bar offers to save the login. Select **Save as new** or **Update** ([Turn on page integration](#turn-on-page-integration))

### Viewing and editing in the panel

- Passwords in the table are masked; select the eye button to show one. A password copied with the copy button is cleared from the clipboard after the time you set
- The search box at the top finds titles, usernames, addresses, tags and notes. You can also see the logins of each site together (**Group by site**)
- When you are done, select **Lock**. The vault also locks by itself after a while without use

## Making it easier

### Turn on page integration

![The account menu on a page](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-menu.png)

Select extension settings › **Page integration** › **Turn on**, and allow access to all sites when Chrome asks. Then:

- A KeyPass icon appears in sign-in fields; selecting it opens an account menu
- After you sign in, a bar offers to save or update the login
- One-time code fields and new-password fields get icons too

Without it you can still fill with the toolbar icon, the context menu and the shortcuts; the extension then looks only at the page where you asked. Either way, the login list never leaves the extension, and the page receives only the values of the login you chose.

### Turn off Chrome's password saving

If Chrome also offers to save passwords, you get asked twice. Select extension settings › **Chrome's password saving** › **Turn off Chrome's password saving** and allow the permission, and only KeyPass asks. **Give it back to Chrome's setting** undoes it.

### Quick unlock (passkey, PIN)

If typing the master password every time gets tiresome, use extension settings › **Quick unlock** while the vault is unlocked.

- **Register a passkey**: unlock with Windows Hello (face, fingerprint or PIN), Touch ID or a security key. The popup gets **Unlock with a passkey**. The passkey has to support the PRF extension; if it doesn't, registration tells you
- **Session PIN**: unlock with a short PIN until the browser closes. Five wrong tries erase it

Both stop working when the master key changes; set them up again.

The panel has Vault settings › **Quick unlock** too. In the panel, though, the passkey's secret passes through the Home Assistant page before it reaches the vault frame, so turn it on only if you trust every custom card and frontend add-on installed in your Home Assistant. Quick unlock in the browser extension runs outside the Home Assistant page and doesn't have this risk.

### Automatic locking

- Extension: settings › **Security** › **Lock after inactivity** (a time), **Lock when the computer is locked**
- Panel: the gear at the top right (**Settings**) › **Lock after inactivity**, **Lock when the panel is hidden**
- If you left a computer unlocked somewhere, panel › Settings › **Lock everywhere** locks every panel and extension open with your account

### Several computers

Install the extension on each computer and do [step 6](#step-6-connect-the-extension-to-home-assistant). A file saved with extension settings › **Settings file** › **Save to a file**, read in another browser with **Load from a file**, moves your settings in one go. The file holds no sign-in, passwords or vault contents.

### Autofill and auto-submit

Autofill, which fills a login as soon as a page opens, and auto-submit, which sends the form right after filling, can be turned on in extension settings › **Filling**. They are off by default because a page posing as a sign-in form could abuse them.

### Passkeys for the Home Assistant login too

This integration deals only with vaults; it doesn't change how you sign in to Home Assistant. To sign in to Home Assistant with Windows Hello or a security key as well, install [ha-webauthn-mfa](https://github.com/anrolosia/ha-webauthn-mfa) alongside it, following its guide. The two don't touch each other. If a passkey sign-in doesn't work in the extension's sign-in window, sign in with your password or use **Use a long-lived access token instead** in the extension settings (more in [INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english)).

## Backup and recovery

Four things keep you from losing a vault.

1. **The emergency kit**: the sheet with your master password on it. Without it, the backups below don't open either
2. **Automatic backups**: Home Assistant keeps a backup each time the vault is saved (by default the last 20, plus one a day for 30 days). Panel › ⋮ (top right) › **Vault settings** › **Backups** lists them, with **Download (encrypted)** and **Restore**
3. **Home Assistant backups**: Settings › System › **Backups** include the vault folder (`<config>/ha_secure_keypass/`) as ciphertext
4. **A copy away from home**: now and then, keep the file from panel › ⋮ › **Export** › **KeePass database (encrypted)** outside Home Assistant, on a USB stick for example

If Home Assistant breaks, restoring a Home Assistant backup is the easiest way: the vault folder comes back with it. Even when no backup can be restored, the vault file (`.kdbx`) opens in KeePassXC, KeePassDX and Strongbox with your master password. To use it again in a new Home Assistant, create a vault in KeyPass, then select ⋮ › **Import**, choose the file and pick **Add the file as another vault, unchanged**. It keeps its master password and key file.

The extension keeps the last ciphertext it received in the browser, so while Home Assistant is briefly down you can still unlock it, find logins and fill them. Changes made meanwhile are merged and uploaded when you are back online.

## On your phone

- **The panel**: open **KeyPass** in the sidebar in a phone browser or the Home Assistant app to find, view, copy and edit logins (needs the `https://` address)
- **Filling other apps**: open the file from panel › ⋮ › **Export** › **KeePass database (encrypted)** in KeePassDX (Android) or Strongbox (iOS). That copy doesn't stay in step with Home Assistant, so use it for reading and make changes in the panel or in Chrome

## Sharing with your family

Each family member uses KeyPass with their own Home Assistant account. If someone has none, an administrator creates one in Settings › **People** › **Add person** with **Allow login** turned on. The vaults each person creates are theirs alone.

A shared vault lets several people use one vault together. Its key is sealed for each person with their own sharing key, so Home Assistant can't open it either.

1. **Everyone**: open your own vault, then ⋮ › **Vault settings** › **Sharing** › **Set up sharing in this vault**. **Your fingerprint** shows five words. This vault now holds your sharing key and can't be shared itself
2. **The person creating the vault (the owner)**: in the same **Sharing** tab, enter a name (for example `Family`) under **New shared vault** and select **Create**
3. **The owner**: open the new shared vault, then **Vault settings** › **Sharing** › **Add a person**, and choose a family member. Compare the five words on screen with the fingerprint that person sees in their own Vault settings › Sharing, face to face or read out over the phone. If they match, select **Add**
4. **Family members**: on the panel's unlock screen, choose the vault whose name ends in **(shared)** and unlock it with the master password of your own vault from 1. In the extension, unlocking that vault opens the shared vaults too

Everyone in a shared vault can read and edit every entry. Removing someone re-encrypts the vault with a new key they never had. Up to 10 people besides the owner. How it is protected is in [SECURITY.md › Several vaults and shared vaults](https://github.com/redchupa/ha-secure-keypass/blob/main/SECURITY.md#several-vaults-and-shared-vaults).

## Updating and removing

- **The integration**: when the update shows up in Settings, install it, restart Home Assistant, then reload any open Home Assistant tabs. If the new version doesn't show, select ⋮ › **Refresh information** on the HA Secure KeyPass page in the Marketplace
- **The Chrome extension**: Chrome updates it by itself. Your settings and sign-in stay
- **Removing**: export your vaults to KDBX first, then follow **Removing** in [INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english). Removing the integration leaves the vault files in `<config>/ha_secure_keypass/`

## When you're stuck

| Problem | Try this |
|---|---|
| There is no KeyPass in the sidebar | Check that you did step 2, then reload the browser. If an administrator turned off **Show in sidebar** in Settings › Devices & services › HA Secure KeyPass › **Configure**, add `/secure-keypass` to the end of the address |
| The panel says "HTTPS is required" | You opened an `http://` address. See [Getting HTTPS ready](#getting-https-ready) |
| The panel says "The vault frame could not be loaded" | On the HA Secure KeyPass page in the Marketplace, select ⋮ › **Reinstall**, restart Home Assistant, then reload the page |
| "HA Secure KeyPass is already set up" | It is already added. Use KeyPass in the sidebar |
| The master password is rejected | Check Caps Lock and the keyboard layout. If the vault uses a key file, choose the key file too |
| Unlocking takes a few seconds | That is normal: it is slow on purpose so that passwords are hard to guess (about a second on the device that created the vault). Slower devices take longer |
| The toolbar icon shows `!` | Hover over it to see the state, then do [step 6](#step-6-connect-the-extension-to-home-assistant) again |
| The sign-in window closes at once or shows an error | Open the address you entered in the browser and check that Home Assistant appears. Leave out paths such as `/lovelace` |
| The popup says "No saved logins for …" | Check that the login's **Site address** is on the same domain as the site. With no site address, the extension can't find the login |
| It fails only away from home | Add your outside address in the extension settings too. Even without a connection, the extension unlocks and fills from the last copy it has, and changes are merged and uploaded when you reconnect |
| I lost my laptop | On another device, select panel › Settings (gear) › **Connected browsers** › **Revoke**. The copy left in that browser is encrypted and doesn't open without the master password |
| A **Sync conflicts** group appeared | When you edit a login here that was deleted elsewhere, the edited copy is kept there instead of being dropped. Look it over, then move or delete it |
| I want to report a bug | Open a [GitHub issue](https://github.com/redchupa/ha-secure-keypass/issues) and attach the file from Settings › Devices & services › HA Secure KeyPass › ⋮ › **Download diagnostics** and the extension's **Diagnostics** from its settings. Neither contains secrets |

More questions and answers are in the [FAQ](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/FAQ.md#english); the details of installing, updating and removing are in [INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english).

## Glossary

| Word | Meaning |
|---|---|
| Vault | One encrypted file (KDBX 4) holding your logins. You can have several |
| Entry, login | One line in a vault: a site's username, password, address and so on |
| Master password | The one password that opens a vault. It is stored nowhere |
| Key file | (Optional) a file needed together with the master password to open a vault |
| Lock, unlock | Closing and opening a vault. Locking clears its contents from the browser's memory |
| Emergency kit | A printable sheet on which you write down what you need to open the vault without the panel |
| Quick unlock | Unlocking with a passkey (face, fingerprint) or a PIN instead of the master password |
| Integration | The part installed in Home Assistant. It keeps only encrypted files |
| Panel | The KeyPass screen in the Home Assistant sidebar |
| Extension | The part installed in Chrome. It fills usernames and passwords on sites |
| Page integration | An optional extension feature that puts icons in sign-in fields and offers to save logins |
| Connected browsers | The extensions signed in with your account. You see and disconnect them in the panel's settings |
| Sharing key, fingerprint | Your key for family sharing, and the five words that confirm it is the right key |
| KDBX | The vault file format the KeePass family of apps shares |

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
- A dashboard status card (security score, weak, reused and expired counts,
  next expiry; reads sensors only), a "Lock all vaults" button and seven
  blueprints
- Statistics sensors (only when both an administrator and the vault owner
  turn them on, numbers only, security score included), services
  `lock_all`, `backup_now`, `prune_backups`, `acknowledge_browser` and
  `revoke_browser`, diagnostics, repairs (weak KDF, storage limit, a newly
  connected browser and more)
- See and revoke signed-in browsers in panel › Settings › Connected browsers

**Command-line tool (optional)**

- `haskp`: list vaults, show, add and edit entries, backups and restore,
  connected browsers and lock-all from a terminal. It uses only Python's
  standard library and leaves decryption, editing and merging to KeePassXC's
  `keepassxc-cli`. Shared vaults open only in the panel and the extension
  (see **Command-line tool** in [INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english))

**For everyone**

- 10 languages (Korean, English, Japanese, Simplified Chinese, German, French,
  Spanish, Portuguese, Italian, Dutch), switched at once
- Everything works with the keyboard, controls have names and roles for
  screen readers, and colours keep WCAG AA contrast with your Home Assistant
  theme, light or dark, plus [nine themes and your own](#themes-and-looks)

## Themes and looks

![Theme gallery: Midnight, Aurora, Neon, Graphite, Paper, Sakura](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/themes.png)

Pick them in the panel under Settings › Appearance. A choice applies at once; "Undo" goes back to the look the dialog opened with.

- **Themes**: follow your Home Assistant theme, light or dark automatically, or Midnight, Aurora, Neon, Graphite, Forest, Paper, Glacier, Sakura and High contrast. Every theme keeps text and buttons readable (WCAG AA contrast)
- **My themes**: choose the 15 colours yourself, name the result and keep up to 10. A combination that is hard to read is not saved, and you are told which colours clash. Hand one to your family as a short share code (`HKP1-…`) or a file: colours and a name, no secrets
- **Details**: accent colour, corners, spacing (compact, normal, roomy), text size, the list as rows or cards, the header band (gradient, solid, none), a glass effect, animations, and which sidebar sections show in which order
- **The same look everywhere**: the look is stored with your Home Assistant account, so the panel on another computer or phone matches. The Chrome extension follows it too, or keeps its own if you choose "this browser only" in its options
- **Dashboard cards**: each card can take its own theme and spacing in the card editor, and the security status card follows your KeyPass theme

![Settings › Appearance: the theme gallery and making your own theme](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-appearance.png)

## Screenshots

| Reports (health check) | Dark theme |
|---|---|
| ![Reports](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-reports.png) | ![Dark theme](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-dark.png) |

| Dashboard card |
|---|
| ![Card](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/card.png) |

Every account in the screenshots in this document is an example (`example.com`).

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
[SECURITY.md](https://github.com/redchupa/ha-secure-keypass/blob/main/SECURITY.md); the privacy policy is [PRIVACY.md](https://github.com/redchupa/ha-secure-keypass/blob/main/PRIVACY.md).

## What Home Assistant makes possible

The vault moves with your home. A cloud password manager cannot know who is
home or whether the alarm is set.

- **It locks when the house is empty.** When the last person leaves, at
  bedtime or when the alarm is set, every open vault in the panel and in
  every browser locks, and the extensions forget their session PIN. Opening
  again takes the master password or a passkey
- **Lock it by voice or with a tag.** Tell Assist, or scan an NFC tag by the
  front door
- **See it on a dashboard.** The status card shows the security score, the
  number of weak, reused and expired passwords and the next expiry, with a
  "Lock all vaults" button. Dashboards get numbers and a time only, never
  vault contents
- **A new browser is asked about on your phone.** When someone's browser
  connects to a vault, confirm it or disconnect it from the notification's
  buttons
- **Reminders before passwords expire,** a few days ahead, the way you choose

### Blueprints

A badge opens the blueprint import in your own Home Assistant. After the
import, create the automation in Settings › Automations & scenes ›
Blueprints.

| Blueprint | When | Import |
|---|---|---|
| Lock when everyone leaves | Nobody left in a zone (`zone.home` by default) | [![Import the Lock when everyone leaves blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fredchupa%2Fha-secure-keypass%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fha_secure_keypass%2Flock_when_everyone_leaves.yaml) |
| Lock at bedtime | At a time, on the days you pick | [![Import the Lock at bedtime blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fredchupa%2Fha-secure-keypass%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fha_secure_keypass%2Flock_at_bedtime.yaml) |
| Lock when the alarm is set | An alarm panel switches to away, night and so on | [![Import the Lock when the alarm is set blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fredchupa%2Fha-secure-keypass%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fha_secure_keypass%2Flock_when_alarm_arms.yaml) |
| Lock by voice | You say a sentence to Assist (it answers) | [![Import the Lock by voice blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fredchupa%2Fha-secure-keypass%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fha_secure_keypass%2Flock_with_voice.yaml) |
| Lock with an NFC tag | A tag is scanned, by the front door for example | [![Import the Lock with an NFC tag blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fredchupa%2Fha-secure-keypass%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fha_secure_keypass%2Flock_with_nfc_tag.yaml) |
| Remind before passwords expire | N days before the earliest expiry, with your notification | [![Import the Remind before passwords expire blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fredchupa%2Fha-secure-keypass%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fha_secure_keypass%2Fnotify_before_expiry.yaml) |
| Ask about a new browser | Confirm or disconnect it from the phone notification's buttons | [![Import the Ask about a new browser blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fredchupa%2Fha-secure-keypass%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fha_secure_keypass%2Fask_about_new_browser.yaml) |

The lock blueprints call the administrator service `ha_secure_keypass.lock_all`
(automations run with administrator rights). The expiry reminder needs the
statistics sensors (how to turn them on: "Automation examples" below).

### Button, sensor, services

- **"Lock all vaults" button** on the HA Secure KeyPass device. Anyone who
  uses the dashboard may press it, administrator or not: locking shows
  nothing, the master password opens the vault again, and changes not yet
  uploaded are kept. Anyone in the family can lock everything on the way out
- **Security score sensor** (0–100) for each vault with statistics sensors:
  the same number as the panel's header band, sent when the panel opens the
  vault
- **Services `acknowledge_browser` and `revoke_browser`** (administrators):
  the "new browser" repair's Confirm and Disconnect, for automations. The
  `device_id` comes with the `ha_secure_keypass_device_registered` event

### Status card

Edit dashboard › Add card › **HA Secure KeyPass status**, or in YAML:

```yaml
type: custom:ha-secure-keypass-status-card
# entity: sensor.personal_security_score  # default: the first published vault
```

Without statistics sensors the card says how to turn them on; its lock button
works anyway.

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
language file in [`locales/`](https://github.com/redchupa/ha-secure-keypass/tree/main/locales) (panel and extension) or
[`custom_components/ha_secure_keypass/translations/`](https://github.com/redchupa/ha-secure-keypass/tree/main/custom_components/ha_secure_keypass/translations)
(setup, services, sensors) and open a pull request. CI checks keys and
placeholders.

## Documentation

| Document | Contents |
|---|---|
| [docs/INSTALL.md](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english) | Install, update, remove, HTTPS, Firefox, command-line tool, troubleshooting |
| [docs/FAQ.md](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/FAQ.md#english) | Frequently asked questions |
| [SECURITY.md](https://github.com/redchupa/ha-secure-keypass/blob/main/SECURITY.md) | Security model, threats, limits, reporting a vulnerability |
| [PRIVACY.md](https://github.com/redchupa/ha-secure-keypass/blob/main/PRIVACY.md) | Privacy policy (integration and extension) |
| [docs/PROTOCOL.md](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/PROTOCOL.md) | HTTP API, WebSocket, messages, sync |
| [docs/PARITY.md](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/PARITY.md) | Feature parity with KeePassXC and KeePassXC-Browser |
| [docs/DEVELOPMENT.md](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/DEVELOPMENT.md) | Building from source, dev setup, tests |
| [docs/PUBLISHING.md](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/PUBLISHING.md) | Releases, HACS and the Chrome Web Store |
| [PLAN.md](https://github.com/redchupa/ha-secure-keypass/blob/main/PLAN.md) | Design and roadmap (Korean) |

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
works used and their sources are listed in [NOTICE](https://github.com/redchupa/ha-secure-keypass/blob/main/NOTICE).

<!-- ai-policy:start -->
## 🛡️ AI use and server protection

The only reuse terms are those of the [LICENSE](LICENSE) (GPL-3.0-or-later). What follows is the author's request, not an additional license condition.
If you collect, train on or rewrite this code with AI tools, please keep its **server-protection logic** (request pacing, delays, cooldowns) intact, even when copying only part of the code, so that third-party servers are not overloaded.
Guidance for AI coding tools and agents is in [AGENTS.md](AGENTS.md).
<!-- ai-policy:end -->
