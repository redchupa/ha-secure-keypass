# 크롬 웹 스토어 등록 초안

스토어 등록은 사용자 결정 사항이다(`PLAN.md` 부록 A-5: 개발자 등록비). 기본 배포는 GitHub
릴리스 zip이다. 등록하기로 하면 이 초안을 개발자 대시보드에 옮겨 적는다. 절차는
[PUBLISHING.md](PUBLISHING.md).

## 올릴 파일

`ha-secure-keypass-extension-<버전>-chrome-web-store.zip`(릴리스에 첨부됨). 압축 해제용 zip과
같은 빌드에서 manifest의 `key`만 뺀 것이다. 스토어는 `key`를 받지 않고 자기 ID를 준다. 그래서
스토어판과 압축 해제판은 **확장 ID가 다르고**, 옮겨 가는 사용자는 옵션에서 다시 로그인해야
한다(설정·캐시는 따라오지 않음).

## 기본 정보

| 칸 | 값 |
|---|---|
| 이름 | HA Secure KeyPass (manifest `__MSG_extName__`, 언어별) |
| 카테고리 | Privacy & Security |
| 언어 | 영어(기본), 한국어, 일본어, 중국어(간체), 독일어, 프랑스어, 스페인어, 포르투갈어(브라질·포르투갈), 이탈리아어, 네덜란드어(`_locales`) |
| 홈페이지 | `https://github.com/redchupa/ha-secure-keypass` |
| 지원 | `https://github.com/redchupa/ha-secure-keypass/issues` |
| 개인정보 처리방침 | `https://github.com/redchupa/ha-secure-keypass/blob/main/PRIVACY.md` |
| 아이콘 | `icons/icon-128.png`(패키지 안) |

### 짧은 설명 (132자 이하)

- en: `Self-hosted password manager: your KeePass (KDBX 4) vault is stored encrypted in Home Assistant and decrypted only in your browser.`
- ko: `자체 호스팅 비밀번호 관리자. KeePass(KDBX 4) 금고를 Home Assistant에 암호문으로 두고 브라우저에서만 엽니다.`

### 자세한 설명 (en)

```
HA Secure KeyPass is a password manager for people who run Home Assistant.

• Your vault is a standard KeePass file (KDBX 4). Home Assistant stores it
  encrypted; it is decrypted only inside this extension. Your master password
  never leaves your browser.
• Sign in with your Home Assistant account (two-factor authentication works).
• Fill logins from the toolbar button. Optionally: icons in login fields, an
  account menu, offers to save new or changed passwords, one-time codes
  (TOTP), a password generator, shortcuts and site rules.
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

### 자세한 설명 (ko)

```
Home Assistant를 쓰는 사람을 위한 비밀번호 관리자입니다.

• 금고는 표준 KeePass 파일(KDBX 4)입니다. Home Assistant는 암호문으로만 보관하고,
  복호화는 이 확장 안에서만 합니다. 마스터 비밀번호는 브라우저 밖으로 나가지 않습니다.
• Home Assistant 계정으로 로그인합니다(2단계 인증 지원).
• 툴바 버튼으로 계정을 입력합니다. 원하면 로그인 칸 아이콘, 계정 메뉴, 새 비밀번호 저장
  제안, 일회용 코드(TOTP), 비밀번호 생성기, 단축키, 사이트 규칙도 씁니다.
• Home Assistant에 연결되지 않아도 마지막 암호문으로 열 수 있고, 연결되면 병합합니다.
• 패스키나 세션 PIN으로 간편하게 열 수 있습니다.
• 자동 입력과 자동 제출은 기본으로 꺼져 있습니다.
• 분석, 광고, 개발자 서버가 없습니다. 여러분이 넣은 Home Assistant 주소에만 접속합니다.

Home Assistant 2026.10.0 이상(HTTPS)에 HA Secure KeyPass 통합(무료, HACS)이 필요합니다.
소스 코드와 보안 모델: github.com/redchupa/ha-secure-keypass
```

## 개인정보 보호 탭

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
| Host permissions (optional) | Requested per address for the user's own Home Assistant. Access to all sites is requested only when the user turns on page integration (field icons, account menu, save offers). |
| webRequest, webRequestAuthProvider (optional) | Answers HTTP basic authentication prompts with a login the user chose. Requested only when the user turns this on. |
| privacy (optional) | Turns off Chrome's own password-saving prompt when the user asks, so only one manager offers to save. |

### 원격 코드

`No, I am not using remote code.` 모든 코드는 패키지 안에 있다. CSP의 `'wasm-unsafe-eval'`은
패키지 안의 Argon2 WebAssembly(`hash-wasm`)용이다.

### 데이터 사용

보수적으로 신고한다. 확장은 계정 정보(비밀번호)를 다루고, 암호화한 채로 **사용자 자신의**
Home Assistant로 보낸다. 개발자에게 오는 데이터는 없다.

- 신고할 항목: **인증 정보**(Authentication information), **웹사이트 콘텐츠**(로그인 칸을 찾으려고
  페이지의 양식을 읽음. 페이지 연동을 켠 경우)
- 다음 세 가지에 모두 동의(certify):
  - 승인된 사용 사례 외에 제3자에게 판매·전송하지 않음
  - 단일 목적과 관계없는 용도로 쓰거나 전송하지 않음
  - 신용도 판단·대출 목적으로 쓰거나 전송하지 않음

## 스크린샷과 홍보 이미지

스토어는 1280×800 또는 640×400 스크린샷(1–5장)과 선택 사항인 440×280 작은 홍보 타일을
받는다. README의 `docs/images/` 이미지는 크기가 달라 그대로 쓸 수 없다. 등록할 때 테스트
데이터(`example.com`)로 해당 크기를 새로 찍는다(`scripts/make-screenshots.mjs`와 확장 e2e의
`HASKP_SCREENSHOTS`를 참고).
