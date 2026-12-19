# 스토어 등록 자료

크롬 웹 스토어, Microsoft Edge 애드온, 파이어폭스 부가 기능(AMO)에 옮겨 적는 내용이다. 등록은
사용자 결정(`PLAN.md` 부록 A-5)이고, 2026-12-12 사용자가 승인했다. 계정 만들기·약관 동의·
등록비 결제는 사용자 본인이 하고, 항목 등록은 이 문서대로 한다. 절차는
[PUBLISHING.md](PUBLISHING.md#스토어).

붙여 넣을 칸은 영어가 기본이고, 한국어 설명은 언어를 더할 수 있는 스토어에 함께 넣는다.

## 올릴 파일

| 스토어 | 파일 | 비고 |
|---|---|---|
| 크롬 웹 스토어 | `ha-secure-keypass-extension-<버전>-chrome-web-store.zip` | 압축 해제판과 같은 빌드에서 manifest `key`만 뺐다. 스토어가 자기 ID를 준다 |
| 엣지 애드온 | 같은 파일 | 엣지도 자기 ID를 준다 |
| 파이어폭스 AMO | `ha-secure-keypass-firefox-<버전>.zip` | 빌드 도구가 코드를 묶으므로 소스 zip도 올린다(아래) |

스토어판은 확장 ID가 압축 해제판과 달라서, 옮겨 가는 사용자는 옵션에서 다시 로그인한다
(설정·캐시는 따라오지 않는다).

## 이미지

`scripts/make-store-images.mjs`가 README 스크린샷(합성 데이터)으로 만든다. 만드는 순서는 그
파일 머리말에 있다. 결과는 `dist/store/`(저장소에 넣지 않음. 버전마다 따로 두려면 두 번째
인자로 폴더를 준다 — 1.2.0은 `dist/store-1.2.0/`).

1.2.0의 다섯 장: 확장(스토어 목록이 확장이므로 첫 장), 금고(보안 점수·빠른 찾기), 테마 갤러리,
Home Assistant라서 되는 것(상태 카드와 자동화), 상태 점검. 1.1의 편집기·어두운 화면은 테마
갤러리가 대신한다. 확장 두 장은 `e2e/store-shots.spec.ts`가 보통의 HTTPS 사이트처럼 보이게 따로
찍는다(시험 사이트의 포트와 "암호화되지 않음" 안내가 없다. README 화면은 다른 확장 e2e가 찍는다).

| 파일 | 크롬 웹 스토어 | 엣지 | AMO |
|---|---|---|---|
| `icon-128.png` | 스토어 아이콘(필수) | | (패키지 아이콘을 씀) |
| `logo-300.png` | | 확장 로고(필수, 1:1) | |
| `screenshot-1-extension` … `screenshot-5-reports.png`(1280×800) | 스크린샷 1–5장(1장 이상 필수) | 스크린샷(선택, 6장까지) | 스크린샷(선택) |
| `promo-440x280.png` | 작은 홍보 타일(선택) | 작은 홍보 타일(선택) | |

## 공통 정보

| 칸 | 값 |
|---|---|
| 이름 | HA Secure KeyPass (manifest `__MSG_extName__`, 언어별) |
| 짧은 설명 | manifest `__MSG_extDescription__`(언어별, 132자 이하). 엣지도 manifest에서 읽는다 |
| 카테고리 | 크롬: Privacy & Security, 엣지: Productivity, AMO: Privacy & Security |
| 홈페이지 | `https://github.com/redchupa/ha-secure-keypass` |
| 지원 | `https://github.com/redchupa/ha-secure-keypass/issues` |
| 개인정보 처리방침 | `https://github.com/redchupa/ha-secure-keypass/blob/main/PRIVACY.md` |
| 가격·공개 | 무료, 공개, 모든 지역 |
| 성인 콘텐츠 | 없음 |
| 라이선스(AMO) | GNU General Public License v3.0 (`GPL-3.0-or-later`) |
| 검색어(엣지, 7개까지) | password manager, KeePass, Home Assistant, self-hosted, KDBX, passkeys, TOTP |

## 자세한 설명 — 크롬·엣지 (en)

```
HA Secure KeyPass is a password manager for people who run Home Assistant.

New in 1.2:
• Ten themes, or your own colours. The extension follows the look you pick in
  Home Assistant, or keeps its own. Every theme keeps text readable (WCAG AA).
• In the Home Assistant panel: a security score, quick find (Ctrl+K) and site
  avatars.
• What only Home Assistant can do: lock every vault when everyone leaves or the
  alarm arms, by voice ("lock my passwords") or with an NFC tag; confirm or
  disconnect a newly signed-in browser from your phone. Ready-made blueprints.

• Your vault is a standard KeePass file (KDBX 4). Home Assistant stores it
  encrypted; it is decrypted only inside this extension. Your master password
  never leaves your browser.
• Sign in with your Home Assistant account (two-factor authentication works).
• Fill logins from the toolbar button, the right-click menu or shortcuts.
  Optionally: icons in login fields, an account menu, offers to save new or
  changed passwords, one-time codes (TOTP), a password generator and site rules.
• Passkeys: sites can keep passkeys in your vault and sign you in with them
  (optional, off by default).
• Cards and identities: fill payment and address forms, only when you click.
• Several vaults, and family sharing: a shared vault is encrypted with a key
  that only its members hold; Home Assistant never sees it.
• Works offline from the last encrypted copy; edits are merged when Home
  Assistant is back.
• Unlock with a passkey or a session PIN if you like.
• Autofill and auto-submit are off by default.
• No analytics, no ads, no developer servers. The extension talks only to the
  Home Assistant addresses you enter.

Requires the HA Secure KeyPass integration (free, HACS) on Home Assistant
2026.10.0 or later, reached over HTTPS.
Source code and security model: github.com/redchupa/ha-secure-keypass
```

## 자세한 설명 — 크롬·엣지 (ko)

```
Home Assistant를 쓰는 사람을 위한 비밀번호 관리자입니다.

1.2에서 새로워진 것:
• 테마 10종, 또는 내 색으로 만든 테마. 확장은 Home Assistant에서 고른 모양을 따르거나
  자기 모양을 씁니다. 어떤 테마든 글자가 잘 읽힙니다(WCAG AA).
• Home Assistant 패널: 보안 점수, 빠른 찾기(Ctrl+K), 사이트 아바타.
• Home Assistant라서 되는 것: 모두 집을 나가거나 경보를 켜면 모든 금고 잠금, 음성("비밀번호
  잠가 줘")이나 NFC 태그로 잠금, 새로 로그인한 브라우저를 휴대폰에서 확인하거나 끊기.
  바로 쓰는 블루프린트.

• 금고는 표준 KeePass 파일(KDBX 4)입니다. Home Assistant는 암호문으로만 보관하고,
  복호화는 이 확장 안에서만 합니다. 마스터 비밀번호는 브라우저 밖으로 나가지 않습니다.
• Home Assistant 계정으로 로그인합니다(2단계 인증 지원).
• 툴바 버튼, 오른쪽 클릭 메뉴, 단축키로 계정을 입력합니다. 원하면 로그인 칸 아이콘,
  계정 메뉴, 새 비밀번호 저장 제안, 일회용 코드(TOTP), 비밀번호 생성기, 사이트 규칙도 씁니다.
• 패스키: 사이트가 패스키를 금고에 저장하고 그것으로 로그인합니다(선택, 기본 꺼짐).
• 카드와 신원: 결제·주소 양식을 누를 때만 채웁니다.
• 금고 여러 개와 가족 공유: 공유 금고는 구성원만 가진 키로 암호화되어, Home Assistant도
  볼 수 없습니다.
• Home Assistant에 연결되지 않아도 마지막 암호문으로 열 수 있고, 연결되면 병합합니다.
• 패스키나 세션 PIN으로 간편하게 열 수 있습니다.
• 자동 입력과 자동 제출은 기본으로 꺼져 있습니다.
• 분석, 광고, 개발자 서버가 없습니다. 여러분이 넣은 Home Assistant 주소에만 접속합니다.

Home Assistant 2026.10.0 이상(HTTPS)에 HA Secure KeyPass 통합(무료, HACS)이 필요합니다.
소스 코드와 보안 모델: github.com/redchupa/ha-secure-keypass
```

## AMO 요약과 설명

파이어폭스판은 페이지 연동(칸 아이콘·계정 메뉴·저장 제안), 패스키, HTTP 기본 인증, 패스키
간편 잠금 해제, 화면이 잠길 때 금고 잠금이 없다(M10). 설명은 그것을 말한다. 1.2의 테마·계정
모양 따르기는 파이어폭스판에도 있다(같은 코드).

요약(250자 이하):

```
Self-hosted password manager: your KeePass (KDBX 4) vault is stored encrypted in Home Assistant and decrypted only in your browser. Needs the free HA Secure KeyPass integration.
```

설명(en):

```
HA Secure KeyPass is a password manager for people who run Home Assistant.

New in 1.2:
• Ten themes, or your own colours. The add-on follows the look you pick in
  Home Assistant, or keeps its own. Every theme keeps text readable (WCAG AA).
• In the Home Assistant panel: a security score, quick find (Ctrl+K) and site
  avatars.
• What only Home Assistant can do: lock every vault when everyone leaves or the
  alarm arms, by voice or with an NFC tag; confirm or disconnect a newly
  signed-in browser from your phone. Ready-made blueprints.

• Your vault is a standard KeePass file (KDBX 4). Home Assistant stores it
  encrypted; it is decrypted only inside this add-on. Your master password
  never leaves your browser.
• Sign in with your Home Assistant account (two-factor authentication works).
• Fill logins, one-time codes (TOTP), cards and identities from the toolbar
  button, the right-click menu or shortcuts. Nothing is filled until you ask.
• Generate passwords; save a login you typed on a page from the toolbar popup.
• Several vaults, and family sharing: a shared vault is encrypted with a key
  that only its members hold.
• Works offline from the last encrypted copy; edits are merged when Home
  Assistant is back.
• Unlock with a session PIN if you like.
• No analytics, no ads, no developer servers. The add-on talks only to the
  Home Assistant addresses you enter.

The Firefox version has no icons, menus or save offers inside web pages, no
passkeys, no HTTP authentication, no passkey quick unlock and no locking when
the screen locks: they rely on browser features Firefox lacks. The Chrome and
Edge versions have them.

Requires the HA Secure KeyPass integration (free, HACS) on Home Assistant
2026.10.0 or later, reached over HTTPS.
Source code and security model: github.com/redchupa/ha-secure-keypass
```

## 개인정보 보호 (크롬·엣지)

### 단일 목적

```
Fill and save website logins from the user's own KeePass (KDBX 4) vault, which is stored encrypted in the user's Home Assistant and decrypted only in the extension.
```

### 권한별 사유

| 권한 | 사유(그대로 붙여 넣기) |
|---|---|
| storage | Keeps the user's settings, Home Assistant addresses and sign-in token, and an encrypted copy of the vault for offline use. |
| activeTab | Fills the chosen login into the current tab when the user presses the toolbar button or a shortcut. |
| scripting | Injects the fill script into the tab the user acted on, and registers page-integration scripts only after the user grants the optional all-sites permission. |
| alarms | Locks the vault when the user's chosen auto-lock time has passed. |
| idle | Locks the vault when the computer is idle or locked, if the user chose that. |
| offscreen | Keeps the unlocked vault in an extension-only document, because the service worker may stop at any time. |
| identity | Opens the Home Assistant sign-in page (OAuth 2.0 with PKCE) in a browser window. |
| contextMenus | Adds fill, generator and save commands to the right-click menu. |
| clipboardWrite | Copies a username, password or one-time code on request and clears the clipboard after the user's chosen delay. |
| Host permissions (optional) | Requested per address for the user's own Home Assistant. Access to all sites is requested only when the user turns on page integration (field icons, account menu, save offers, passkeys). |
| webRequest, webRequestAuthProvider (optional) | Answers HTTP basic authentication prompts with a login the user chose. Requested only when the user turns this on. |
| privacy (optional) | Turns off the browser's own password-saving prompt when the user asks, so only one manager offers to save. |

### 원격 코드

`No, I am not using remote code.` 모든 코드는 패키지 안에 있다. CSP의 `'wasm-unsafe-eval'`은
패키지 안의 Argon2 WebAssembly(`hash-wasm`)용이다.

### 데이터 사용

보수적으로 신고한다. 금고(계정·카드·신원)는 암호화한 채 **사용자 자신의** Home Assistant로만
간다. 개발자에게 오는 데이터는 없다.

- 신고할 항목: **Authentication information**(계정), **Personally identifiable information**
  (신원 항목), **Financial and payment information**(카드 항목), **Website content**(로그인 칸을
  찾으려고 페이지 양식을 읽고, 사용자가 저장을 고르면 그 값이 금고에 들어간다)
- 다음 세 가지에 모두 동의(certify):
  - 승인된 사용 사례 외에 제3자에게 판매·전송하지 않음
  - 단일 목적과 관계없는 용도로 쓰거나 전송하지 않음
  - 신용도 판단·대출 목적으로 쓰거나 전송하지 않음

1.2.0에서 다시 확인했다: **신고는 바뀌지 않는다.** 확장이 새로 다루는 것은 계정 모양(테마·
간격·쓰는 테마의 색)뿐이고, 이것은 금고 목록 응답에 실려 Home Assistant에서 **받아** 이
브라우저에 두는 화면 설정이다. 개인 정보도 아니고 어디로 보내지도 않는다. 보안 점수·통계
센서·블루프린트는 패널과 통합 쪽 기능이라 확장의 데이터 흐름이 아니다.

파이어폭스는 manifest의 `data_collection_permissions`가 같은 내용을 말한다
(`authenticationInfo`, `personallyIdentifyingInfo`, `financialAndPaymentInfo`,
`packages/extension/build/firefox.mjs`). AMO는 사용자 자신의 서버로 가는 데이터도 센다.

## 버전 노트

AMO는 버전마다 "Release notes"를 받는다(크롬·엣지는 칸이 없다). 1.2.0:

```
Themes: ten built-in themes or your own colours, and the add-on can follow the look you chose in Home Assistant (Options > "Follow my Home Assistant account's look"). Popup header and site avatars. Needs the HA Secure KeyPass integration 1.2.0 for the shared look; older integrations keep working.
```

1.2.1(파이어폭스판에는 페이지 안 계정 메뉴가 없어 자동 잠금만 해당한다):

```
"Lock after inactivity" can now be up to 8 hours (Options > Security). Times of an hour or more are shown in hours.
```

1.2.2(확장 코드는 1.2.1과 같다. AMO에는 1.2.1을 올리지 않았으므로 1.2.1의 노트를 그대로 쓴다):

```
"Lock after inactivity" can now be up to 8 hours (Options > Security). Times of an hour or more are shown in hours.
```

1.2.3(파이어폭스판에는 페이지 안 메뉴가 없어 자동 잠금만 해당한다):

```
"Lock after inactivity" now counts time without keyboard or mouse input on the computer, time asleep included, instead of the time since the add-on was last used: the vault stays open while you work in other tabs and programs. Options > Security explains it.
```

## 검토자 안내

엣지 "Notes for certification", AMO "Notes to Reviewer"에 넣는다. 크롬 "Test instructions"는
500자까지만 들어가서 아래 짧은 판을 쓴다(긴 판은 1.1.1 때 3번 줄 링크 중간에서 잘렸다).
`<버전>`은 올리는 버전으로 바꾼다.

```
This extension is the browser client of a self-hosted Home Assistant integration, so testing needs a Home Assistant instance. There is no account with the developer and no developer server. A local setup takes about ten minutes:

1. Start Home Assistant: docker run -d --name ha -p 8123:8123 ghcr.io/home-assistant/home-assistant:stable
2. Open http://localhost:8123 and create the owner account.
3. Install the integration: download ha_secure_keypass.zip from https://github.com/redchupa/ha-secure-keypass/releases/tag/v<version>, then
   mkdir ha_secure_keypass && unzip ha_secure_keypass.zip -d ha_secure_keypass
   docker exec ha mkdir -p /config/custom_components
   docker cp ha_secure_keypass ha:/config/custom_components/
   docker restart ha
   Then Settings > Devices & services > Add integration > "HA Secure KeyPass".
4. Open "KeyPass" in the Home Assistant sidebar, create a vault (any master password) and add a login, for example https://example.com with user@example.com.
5. In the extension's options, add http://localhost:8123 (plain HTTP works with a warning; the Home Assistant panel needs HTTPS or localhost), sign in with the Home Assistant account, pick the vault and unlock it with the master password.
6. Open a login page and press the toolbar button to fill.

Security model and source: https://github.com/redchupa/ha-secure-keypass (SECURITY.md, docs/PROTOCOL.md).
```

크롬용 짧은 판(500자 이하. 1.2.0으로 넣으면 LF 479자, CRLF 483자):

```
No developer account; it uses your Home Assistant.
1. docker run -d --name ha -p 8123:8123 homeassistant/home-assistant, then create the owner at http://localhost:8123.
2. Unzip ha_secure_keypass.zip from github.com/redchupa/ha-secure-keypass/releases/tag/v<version> into ha:/config/custom_components/ha_secure_keypass, restart, add integration HA Secure KeyPass.
3. Sidebar KeyPass: create a vault and a login.
4. Extension options: add http://localhost:8123, sign in, unlock, fill.
```

## AMO 소스 코드

빌드 도구(Vite)가 TypeScript를 묶으므로 AMO는 소스를 요구한다. 태그로 만든다:

```
git archive --format=zip -o ha-secure-keypass-<버전>-source.zip v<버전>
```

"Notes to Reviewer"에 위 검토자 안내와 함께 넣는 빌드 방법:

```
Build (any OS): Node.js 22.12 or later (we use 24.15), npm 10 or later.
1. Unzip the source archive and open a terminal in it.
2. npm ci
3. npm run build
4. The add-on is packages/extension/dist-firefox. "node scripts/make-release.mjs" zips it into dist/release/ha-secure-keypass-firefox-<version>.zip, byte for byte the uploaded file (the zips are reproducible).
Third-party code comes from npm (package-lock.json); nothing is downloaded at run time. Ported KeePassXC code (GPL-3.0-or-later) is marked at the top of each file.
```
