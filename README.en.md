# HA Secure KeyPass

[한국어](https://github.com/redchupa/ha-secure-keypass/blob/main/README.md) | [English](https://github.com/redchupa/ha-secure-keypass/blob/main/README.en.md)

[![Release](https://img.shields.io/github/v/release/redchupa/ha-secure-keypass?label=release)](https://github.com/redchupa/ha-secure-keypass/releases)

**A password manager that lives in your own Home Assistant.** It keeps the username and password of every site in one place and fills them in with one click when you sign in.

- Your passwords are kept in **your Home Assistant**, not on a company's server
- The vault opens **only inside your browser**. Neither Home Assistant nor the developer can read it
- It is **free**: no ads, no paid features
- It is a standard KeePass file, so other apps such as KeePassXC can open it too

![The KeyPass panel](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-vault.png)

## What you need

- Home Assistant **2026.10** or later
- A Home Assistant address that opens with **`https://`** ([how to set one up](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.en.md#getting-https-ready))
- **Chrome** or **Edge** (for Firefox, see [INSTALL](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english))

## Install

1. Select this button to install **HA Secure KeyPass**, then restart Home Assistant

   [![Open this repository in the Marketplace (HACS) of your Home Assistant](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=redchupa&repository=ha-secure-keypass&category=integration)

2. Select this button to add it to Home Assistant. There is nothing to fill in

   [![Add HA Secure KeyPass to Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=ha_secure_keypass)

3. Open **KeyPass** in the sidebar and create a vault. Choose a master password, and print the **emergency kit** it offers at the end
4. Install the browser extension: [Chrome Web Store](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp) · [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ha-secure-keypass/nfccjhjnankdimaooajhkgbbkdehddoj)
5. The extension's settings page opens by itself. Enter your Home Assistant address (for example `https://your_ha_url`), select **Add address** › **Allow access** › **Sign in with Home Assistant**, then choose the vault

New to this? Follow the [step-by-step guide](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.en.md#install-and-set-up).

## How to use it

![The browser extension](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-popup.png)

- **Open the vault**: select the KeyPass icon in the browser toolbar and enter your master password
- **Sign in to a site**: on its sign-in page, select the KeyPass icon, then **Fill** next to the login
- **Save a new login**: type the username and password on the site, then KeyPass icon › **Add login** › **Get from this page** › **Save**
- **Bring over the passwords saved in Chrome**: export them from Chrome, then in KeyPass select ⋮ (top right) › **Import** ([details](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.en.md#step-4-add-your-logins))

The **KeyPass** page in the Home Assistant sidebar finds, shows and edits your logins too, also in the Home Assistant app on your phone.

## Remember

- **If you forget the master password, nobody can open the vault for you**, not the developer and not a Home Assistant administrator. Write it on the emergency kit and keep it somewhere safe
- There has been no external security audit yet. Now and then, save a copy of important vaults with ⋮ › **Export** and keep it somewhere else, such as a USB stick

## Learn more

- [User guide](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.en.md): unlocking with a fingerprint or PIN, sharing with your family, backup and recovery, phones, themes, locking everything when the house is empty
- [FAQ](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/FAQ.md#english)
- [Install, update and remove in detail](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#english): Firefox, manual install, command-line tool
- [Security](https://github.com/redchupa/ha-secure-keypass/blob/main/SECURITY.md) · [Privacy policy](https://github.com/redchupa/ha-secure-keypass/blob/main/PRIVACY.md)
- Something wrong? Tell us in [GitHub issues](https://github.com/redchupa/ha-secure-keypass/issues)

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

GPL-3.0-or-later. The works used and their sources are listed in [NOTICE](https://github.com/redchupa/ha-secure-keypass/blob/main/NOTICE).

<!-- ai-policy:start -->
## 🛡️ AI use and server protection

The only reuse terms are those of the [LICENSE](LICENSE) (GPL-3.0-or-later). What follows is the author's request, not an additional license condition.
If you collect, train on or rewrite this code with AI tools, please keep its **server-protection logic** (request pacing, delays, cooldowns) intact, even when copying only part of the code, so that third-party servers are not overloaded.
Guidance for AI coding tools and agents is in [AGENTS.md](AGENTS.md).
<!-- ai-policy:end -->
