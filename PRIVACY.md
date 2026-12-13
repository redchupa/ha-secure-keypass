# 개인정보 처리방침 / Privacy policy

[한국어](#한국어) | [English](#english)

적용 대상: HA Secure KeyPass 통합(`ha_secure_keypass`), 사이드바 패널과 대시보드 카드,
브라우저 확장프로그램 "HA Secure KeyPass"(크롬·엣지, 파이어폭스판), 명령줄 도구 `haskp`.
시행일: 2026-12-14(버전 1.2.0). 이전 판: 2026-12-12(버전 1.1.1), 2026-12-12(버전 1.1.0),
2026-12-05(버전 1.0.0).

---

## 한국어

### 요약

- 개발자는 **어떤 데이터도 수집하지 않습니다.** 분석·원격 측정·오류 보고·광고·원격 설정이
  없고, 개발자가 운영하는 서버도 없습니다.
- 금고는 **여러분의 Home Assistant에만** 암호문(KDBX 4)으로 저장됩니다. 복호화는 여러분의
  브라우저(확장프로그램, 패널의 격리된 프레임) 안에서만 일어납니다.
- 마스터 비밀번호, 키 파일, 복호화된 비밀은 어디로도 전송되지 않습니다. Home Assistant도
  받지 않습니다.

### 데이터가 오가는 곳

| 어디로 | 언제 | 무엇이 |
|---|---|---|
| 여러분의 Home Assistant | 로그인, 동기화, 패널·명령줄 도구 사용 | 로그인 토큰, 암호화된 금고 파일, 금고 이름·리비전 같은 관리 정보, 금고를 공유할 때 공개 공유 키와 봉한 금고 키(암호문) |
| 로그인하려는 사이트(페이지 자신) | 확장 옵션 "새 계정에 사이트 아이콘 저장"을 켰을 때만(기본 꺼짐) | 그 사이트의 아이콘 요청 하나. 쿠키는 보내지 않습니다 |
| 페이지가 패스키에 지정한 사이트 | 확장 옵션 "패스키에 금고 사용"을 켰고(기본 꺼짐), 페이지가 자기 도메인이 아닌 사이트의 패스키를 요청할 때만 | 그 사이트의 `/.well-known/webauthn` 요청 하나(두 사이트가 패스키를 함께 쓰는지 확인). 쿠키와 리퍼러는 보내지 않습니다 |
| Have I Been Pwned(`api.pwnedpasswords.com`) | 패널에서 유출 확인을 직접 시작했을 때만 | 확인하는 비밀번호마다 SHA-1 해시의 **앞 5글자**. 비밀번호와 전체 해시는 보내지 않습니다. 이 서비스는 여러분의 IP 주소와, 브라우저가 붙이는 `Origin` 헤더로 Home Assistant 주소를 봅니다 |
| 블루프린트에서 여러분이 고른 알림 서비스(예: 컴패니언 앱으로 휴대폰) | 이 통합의 블루프린트로 자동화를 만들었을 때만 | Home Assistant가 보내는 일반 문구(블루프린트에 적힌 기본 문구 또는 여러분이 바꾼 문구)와, "새 브라우저" 알림이면 확인·끊기 단추의 id(실행마다 새로 만든 값). 브라우저·사람 이름, 금고 내용은 넣지 않습니다. 알림이 어디를 거쳐 가는지는 그 알림 서비스의 방침을 따릅니다 |

이 밖의 곳으로는 아무것도 보내지 않습니다. 확장프로그램은 원격 코드를 내려받거나 실행하지
않습니다.

### 저장하는 것

**Home Assistant(`<config>/ha_secure_keypass/` 폴더)**

- 금고 파일(KDBX 4 암호문)과 그 백업
- 금고 목록: 이름, 소유자(Home Assistant 사용자 ID), 리비전, 크기, 시각
- 패널 설정(열 선택 같은 화면 설정. 비밀은 없음)과 모양 설정: 테마, 강조 색, 간격·글자 크기,
  사이드바 항목과 순서, 여러분이 만든 테마(이름과 색). 비밀은 없습니다
- 연결된 브라우저 목록: 사용자가 정한 이름, 확장 버전, 만든 시각, 그 브라우저의 Home
  Assistant 로그인 토큰 ID
- 간편 잠금 해제 묶음: 패스키나 PIN 없이는 열 수 없는 암호화된 데이터
- 통계 공개를 켠 금고의 숫자(항목 수, 약한·재사용·만료된 비밀번호 수, 다음 만료 시각, 보안
  점수 0–100)
- 공유 키를 만든 사용자: 공개 공유 키와, 개인 키를 둔 금고의 ID(개인 키는 그 금고 안에
  암호문으로만 있습니다)
- 공유 금고: 구성원(Home Assistant 사용자 ID)과, 사람마다 그 사람의 공유 키로 봉한 금고
  키(암호문)

관리자가 통계 센서를 켜고 금고 주인이 통계를 공개하면 그 숫자가 Home Assistant 센서가 됩니다.
Home Assistant는 다른 센서처럼 그 값을 기록(recorder)과 장기 통계에 남기고, 대시보드와 자동화를
만들 수 있는 사람은 그 값을 봅니다. 숫자와 시각뿐이며 항목 이름이나 비밀번호는 없습니다. 공개를
끄면 센서는 사라집니다. 이미 남은 기록은 Home Assistant의 기록 보관 기간이 지나면 지워지고,
장기 통계는 개발자 도구 › 통계에서 지울 수 있습니다.

공유 키를 만들면 같은 Home Assistant의 다른 사용자가 금고를 함께 쓸 사람을 고를 때 여러분의
Home Assistant 이름과 공개 공유 키를 봅니다. 공유 키를 지우면 이 목록에서 빠집니다.

통합을 지워도 이 폴더는 남습니다. 지우려면 폴더를 직접 삭제하세요. Home Assistant 백업에는
이 폴더가 들어갑니다(금고는 암호문 그대로).

**확장프로그램(이 브라우저 안)**

- `chrome.storage.local`(파이어폭스에서는 `browser.storage.local`): 설정, Home Assistant 주소,
  Home Assistant 로그인 토큰, 브라우저 ID, 패널과 같은 모양을 쓰도록 받아 둔 계정 모양 사본
  (테마·간격과 쓰는 테마의 색. 로그아웃하면 지워짐)
- IndexedDB: 마지막으로 받은 금고 암호문과 아직 올리지 못한 변경(암호문), 패스키 간편 잠금
  해제 묶음(암호화), "이 브라우저에 기억"을 고른 경우의 키 파일 값
- `chrome.storage.session`: 세션 PIN으로 봉한 잠금 해제 정보. 브라우저를 닫으면 사라집니다

로그아웃하거나 패널에서 이 브라우저를 해지하면 로그인 토큰, 금고 캐시, PIN, 기억한 키 파일이
지워집니다. 확장프로그램을 제거하면 브라우저가 남은 데이터를 모두 지웁니다.

**명령줄 도구(이 컴퓨터)**

- 설정 폴더(Windows는 `%APPDATA%\haskp`, 그 밖은 `~/.config/haskp`):
  - `config.json`: Home Assistant 주소 같은 설정
  - `token`: 장기 액세스 토큰. 이 사용자만 읽을 수 있습니다
  - `kept/`: Home Assistant에 올리지 못한 금고 사본(암호문)
- 금고를 다루는 동안 내려받은 파일은 이 사용자만 여는 임시 폴더에 두고, 명령이 끝나면
  지웁니다

`haskp logout`은 토큰 파일을 지웁니다. 토큰 자체는 Home Assistant 프로필의 장기 액세스
토큰에서 지웁니다. 복호화는 KeePassXC의 `keepassxc-cli`가 이 컴퓨터에서 합니다.

### 확장프로그램 권한과 쓰는 이유

| 권한 | 쓰는 이유 |
|---|---|
| `storage` | 위 설정과 캐시 저장 |
| `activeTab`, `scripting` | 툴바 버튼을 누른 탭에 계정을 입력 |
| `offscreen` | 잠금 해제한 금고를 서비스워커 바깥의 확장 전용 문서에 보관 |
| `identity` | Home Assistant 로그인 창(OAuth) 열기 |
| `alarms`, `idle` | 자동 잠금과 동기화 시각 |
| `contextMenus` | 오른쪽 클릭 메뉴 |
| `clipboardWrite` | 값 복사와, 정해진 시간 뒤 클립보드 지우기 |
| 주소 권한(선택) | 여러분이 넣은 Home Assistant 주소에만 접속. "모든 사이트"는 페이지 연동을 켤 때만 |
| `webRequest`, `webRequestAuthProvider`(선택) | HTTP 기본 인증 창에 계정 입력 |
| `privacy`(선택) | 크롬 자체의 비밀번호 저장을 끄도록 요청할 때만 |

파이어폭스판은 `offscreen`(배경 페이지가 대신합니다), `webRequest`, `webRequestAuthProvider`를
쓰지 않습니다.

파이어폭스는 설치할 때 이 부가 기능이 브라우저 밖으로 보내는 데이터로 인증 정보, 개인 식별
정보, 금융·결제 정보를 보여 줍니다. 금고에 담긴 계정·신원·카드가 암호화된 채 여러분의 Home
Assistant로 가기 때문입니다(파이어폭스 부가 기능 정책은 사용자 자신의 서버로 가는 것도 셉니다).
개발자나 다른 곳으로는 가지 않습니다.

### 연락

질문은 GitHub 저장소의 Issues에, 보안 문제는 Security 탭의 비공개 보고에 남겨 주세요
([SECURITY.md](SECURITY.md)). 이 방침이 바뀌면 저장소 기록과 릴리스 노트에 남깁니다.

---

## English

### Summary

- The developer **collects no data at all**. There is no analytics, telemetry,
  crash reporting, advertising or remote configuration, and no server run by
  the developer.
- Vaults are stored **only in your own Home Assistant**, as ciphertext
  (KDBX 4). They are decrypted only in your browser: in the extension and in
  the panel's isolated frame.
- Your master password, key file and decrypted secrets are never sent
  anywhere, Home Assistant included.

### Where data goes

| To | When | What |
|---|---|---|
| Your Home Assistant | Sign-in, sync, using the panel or the command-line tool | Sign-in tokens, encrypted vault files, housekeeping data such as vault names and revisions, and for shared vaults public sharing keys and sealed vault keys (ciphertext) |
| The site you sign in to (the page itself) | Only with the extension option "Store the site icon with new logins" turned on (off by default) | One request for that site's icon, without cookies |
| The site a page names for a passkey | Only with the extension option "Use the vault for passkeys" turned on (off by default), when a page asks for a passkey of a domain other than its own | One request for that site's `/.well-known/webauthn`, which says whether the two sites share passkeys; no cookies or referrer |
| Have I Been Pwned (`api.pwnedpasswords.com`) | Only when you start a breach check in the panel | The **first five characters** of each checked password's SHA-1 hash; never the password or the full hash. The service sees your IP address, and your Home Assistant address in the `Origin` header the browser adds |
| The notification service you pick in a blueprint (for example your phone through the companion app) | Only when you create an automation from one of this integration's blueprints | Generic text sent by Home Assistant (the blueprint's default wording or yours) and, for the new-browser notification, the ids of its confirm and disconnect buttons (new for each run). No browser or person names and nothing from your vaults. The notification service's own policy covers where it travels |

Nothing is sent anywhere else. The extension never downloads or runs remote
code.

### What is stored

**Home Assistant (the `<config>/ha_secure_keypass/` folder)**

- Vault files (KDBX 4 ciphertext) and their backups
- The vault list: name, owner (Home Assistant user ID), revision, size, times
- Panel preferences (display settings such as chosen columns) and appearance
  settings: theme, accent colour, spacing and text size, sidebar sections and
  their order, and the themes you made (names and colours). No secrets
- Connected browsers: the name you gave, extension version, creation time and
  the ID of that browser's Home Assistant sign-in token
- Quick-unlock bundles: encrypted data that opens only with your passkey or PIN
- For vaults whose statistics you publish: counts (entries, weak, reused and
  expired passwords), the next expiry time and the security score (0–100)
- For users who create a sharing key: the public key and the ID of the vault
  that holds the private key (the private key exists only inside that vault,
  encrypted)
- For shared vaults: the members (Home Assistant user IDs) and, for each
  person, the vault key sealed with their sharing key (ciphertext)

When an administrator turns on statistics sensors and a vault's owner
publishes its statistics, those numbers become Home Assistant sensors. Like
any sensor, Home Assistant keeps their values in its recorder and long-term
statistics, and anyone who can build dashboards and automations sees them.
They are numbers and times only, never entry names or passwords. Turning
publishing off removes the sensors. Recorded values go when your Home
Assistant's recorder retention period ends; delete the long-term statistics
under Developer tools › Statistics.

Once you create a sharing key, other users of the same Home Assistant see
your Home Assistant name and public sharing key when they pick people to
share a vault with. Deleting the sharing key takes you off that list.

Removing the integration leaves this folder in place; delete it yourself to
remove the data. Home Assistant backups include it (vaults stay encrypted).

**The extension (in this browser)**

- `chrome.storage.local` (`browser.storage.local` in Firefox): settings, Home
  Assistant addresses, the Home Assistant sign-in token, the browser ID, and a
  copy of your account's look so the extension matches the panel (theme,
  spacing and the colours of the theme in use; deleted when you sign out)
- IndexedDB: the latest vault ciphertext and changes not uploaded yet
  (ciphertext), passkey quick-unlock bundles (encrypted), and a key file you
  chose to "remember in this browser"
- `chrome.storage.session`: unlock data sealed with the session PIN; gone when
  the browser closes

Signing out, or revoking this browser in the panel, deletes the sign-in
token, the vault cache, the PIN and remembered key files. Uninstalling the
extension makes the browser delete everything it kept.

**The command-line tool (on this computer)**

- The settings folder (`%APPDATA%\haskp` on Windows, `~/.config/haskp`
  elsewhere):
  - `config.json`: settings such as the Home Assistant address
  - `token`: a long-lived access token, readable only by your user
  - `kept/`: vault copies that could not be uploaded to Home Assistant
    (ciphertext)
- Vault files downloaded while a command works on them stay in a temporary
  folder only your user can open, deleted when the command ends

`haskp logout` deletes the token file; delete the token itself under
long-lived access tokens in your Home Assistant profile. KeePassXC's
`keepassxc-cli` does the decryption on this computer.

### Extension permissions and why

| Permission | Used for |
|---|---|
| `storage` | The settings and cache above |
| `activeTab`, `scripting` | Filling a login into the tab where you pressed the toolbar button |
| `offscreen` | Keeping an unlocked vault in an extension-only document outside the service worker |
| `identity` | Opening the Home Assistant sign-in window (OAuth) |
| `alarms`, `idle` | Automatic locking and sync timing |
| `contextMenus` | The right-click menu |
| `clipboardWrite` | Copying values, and clearing the clipboard after a set time |
| Host access (optional) | Only the Home Assistant addresses you enter; "all sites" only when you turn on page integration |
| `webRequest`, `webRequestAuthProvider` (optional) | Filling HTTP basic authentication prompts |
| `privacy` (optional) | Only to turn off Chrome's own password saving when you ask for it |

The Firefox build doesn't use `offscreen` (a background page takes its
place), `webRequest` or `webRequestAuthProvider`.

At install, Firefox lists authentication information, personally identifying
information, and financial and payment information as data this add-on sends
out of the browser. That is because the logins, identities and cards in your
vault travel, encrypted, to your Home Assistant; Firefox's add-on policies
count your own server too. None of it goes to the developer or anywhere else.

### Contact

Ask questions in the GitHub repository's Issues; report security problems
privately from its Security tab ([SECURITY.md](SECURITY.md)). Changes to this
policy are recorded in the repository history and the release notes.
