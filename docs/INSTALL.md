# 설치와 업데이트

[README](../README.md) · [FAQ](FAQ.md) · [보안](../SECURITY.md) · [개인정보](../PRIVACY.md)

English: see [the English section](#english) at the end.

## 준비

- Home Assistant **2026.10.0** 이상
- **HTTPS** 주소. 패널은 일반 HTTP에서 금고를 열지 않습니다(같은 네트워크의 다른 기기가
  페이지를 읽거나 바꿀 수 있어서. `localhost`만 예외). 방법은 아무거나 됩니다.
  - Home Assistant Cloud
  - 역방향 프록시(NGINX, Caddy, Traefik 등)나 Let's Encrypt 앱
  - 그다음 설정 › 시스템 › 네트워크에 HTTPS 주소를 넣습니다. 넣지 않으면 수리 항목
    "HA Secure KeyPass에는 HTTPS 주소가 필요합니다"가 알려 줍니다
- 확장프로그램: 크롬 또는 마이크로소프트 엣지 120 이상(같은 확장 파일)

## 1. 통합 설치

### HACS

1. HACS › 오른쪽 위 ⋮ › **사용자 지정 저장소**에 `https://github.com/redchupa/ha-secure-keypass`를
   종류 **통합구성요소**로 추가합니다
2. **HA Secure KeyPass**를 내려받고 Home Assistant를 다시 시작합니다
3. 설정 › 기기 및 서비스 › **통합구성요소 추가** › **HA Secure KeyPass**

HACS는 릴리스의 `ha_secure_keypass.zip`(패널 파일 포함)을 설치합니다.

### 직접 설치

1. [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)에서 `ha_secure_keypass.zip`을
   받습니다. `SHA256SUMS.txt`로 내려받은 파일을 확인할 수 있습니다
2. `<config>/custom_components/ha_secure_keypass/` 폴더를 만들고 그 안에 zip을 풉니다
   (`manifest.json`이 바로 그 폴더에 있어야 합니다)
3. Home Assistant를 다시 시작하고 통합구성요소를 추가합니다

저장소의 소스 코드를 그대로 복사하면 패널 파일(`frontend/`)이 없어 패널이 열리지 않습니다.
그때는 수리 항목 "HA Secure KeyPass 패널 파일이 없습니다"가 뜹니다. 릴리스 zip을 쓰세요.

### 옵션

설정 › 기기 및 서비스 › HA Secure KeyPass › **구성**(관리자만). 모든 사용자에게 적용됩니다.

| 옵션 | 기본값 | 설명 |
|---|---|---|
| 최대 금고 크기 | 32 MB | 이보다 큰 업로드는 거부합니다. 첨부 파일이 크기를 키웁니다 |
| 보관할 최근 백업 | 20 | 가장 최근 백업은 항상 남깁니다 |
| 일별 백업 보관 일수 | 30 | 날마다 마지막 백업 하나를 이 기간 동안 더 남깁니다. 0이면 끔 |
| 사이드바에 표시 | 켬 | 꺼도 패널 주소(`/secure-keypass`)로 열 수 있습니다 |
| 사이드바 이름 | KeyPass | |
| 통계 센서 | 끔 | 켜면 금고 소유자가 금고별로 숫자(항목 수 등)를 센서로 공개할 수 있습니다 |

모든 Home Assistant 사용자가 패널을 쓸 수 있고, 각자 자기 금고만 봅니다. 관리자도 다른 사람의
금고를 열 수 없습니다.

## 2. 크롬 확장프로그램 설치

1. [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)에서
   `ha-secure-keypass-extension-<버전>.zip`을 받아 **계속 둘 폴더**에 풉니다. 크롬은 그 폴더에서
   확장을 읽으므로 폴더를 지우면 확장이 사라집니다
2. `chrome://extensions`를 열고 오른쪽 위 **개발자 모드**를 켠 뒤 **압축해제된 확장 프로그램을
   로드합니다**로 그 폴더를 고릅니다
3. 툴바의 퍼즐 아이콘에서 HA Secure KeyPass를 고정해 두면 편합니다

마이크로소프트 엣지도 같은 zip을 씁니다. `edge://extensions`에서 **개발자 모드**를 켜고 압축을 푼
확장을 로드(영어 화면 **Load unpacked**)로 그 폴더를 고릅니다. 연결과 쓰는 법은 아래와 같고,
"크롬"을 "엣지"로 읽으면 됩니다.

### 연결

확장 아이콘을 오른쪽 클릭 › **옵션**(또는 팝업의 톱니바퀴):

1. **Home Assistant** 칸에 주소(`https://your_ha_url`)를 넣고 **주소 추가**. 집 안 주소와 바깥
   주소처럼 여러 개를 넣으면 위에서부터 차례로 시도합니다
2. **접근 허용** › 크롬 창에서 허용. 확장은 허용한 주소에만 접속합니다
3. **Home Assistant로 로그인**. Home Assistant 로그인 화면이 뜹니다(2단계 인증 포함). 로그인
   대신 장기 액세스 토큰을 쓸 수도 있습니다(프로필 › 보안에서 만듦)
4. **이 브라우저** 이름을 확인합니다. 패널 › 설정 › 연결된 브라우저에 이 이름으로 나오고, 거기서
   언제든 해지할 수 있습니다
5. 툴바 버튼을 눌러 금고를 고르고 마스터 비밀번호로 엽니다

### 페이지 연동(선택)

로그인 칸의 아이콘, 계정 메뉴, 저장 제안, 오른쪽 클릭 메뉴는 옵션 › **페이지 연동**에서 "모든
사이트" 권한을 허용해야 동작합니다. 허용하지 않아도 툴바 버튼으로 입력할 수 있습니다. 같은
곳에서 크롬 자체의 비밀번호 저장을 끌 수 있습니다(겹치는 저장 제안을 없앰).

자동 입력, 자동 제출, HTTP 인증 자동 전송, 일회용 코드 자동 입력은 기본으로 꺼져 있습니다.

## 업데이트

- **통합**: HACS에 업데이트가 뜨면 설치하고 Home Assistant를 다시 시작한 뒤, 열려 있던 Home Assistant
  탭을 새로고침합니다
- **확장**: 새 zip을 받아, 쓰던 폴더의 내용을 지우고 그 자리에 풉니다. 그다음
  `chrome://extensions`에서 확장 카드의 새로고침(⟳)을 누릅니다. 설정, 로그인, 캐시가 그대로
  남습니다. 릴리스 zip은 모두 같은 확장 ID를 씁니다
- 확장을 **제거**했다가 다시 넣으면 설정, 로그인, 캐시, 이 브라우저의 패스키 간편 잠금 해제가
  지워집니다. 업데이트에는 새로고침을 쓰세요

## 백업

- 통합이 금고마다 백업을 남깁니다(위 옵션). 패널 › 금고 설정 › **백업**에서 목록을 보고,
  내려받고, 되돌릴 수 있습니다
- Home Assistant 백업에 `<config>/ha_secure_keypass/` 폴더가 들어갑니다(금고는 암호문 그대로)
- 가끔은 도구 › **내보내기**의 KDBX 사본을 Home Assistant 밖(USB 등)에도 두세요. KeePassXC,
  KeePassDX, Strongbox로 열립니다
- 마스터 비밀번호와 키 파일은 어떤 백업으로도 되살릴 수 없습니다. 금고를 만들 때 주는 비상
  키트를 인쇄해 두세요

## 제거

1. 금고를 KDBX로 내보내 둡니다
2. 패널 › 설정 › **연결된 브라우저**에서 브라우저를 해지합니다
3. 설정 › 기기 및 서비스 › HA Secure KeyPass › ⋮ › **삭제**, 그다음 HACS에서 제거하고 다시
   시작합니다
4. 금고 파일은 `<config>/ha_secure_keypass/`에 남습니다. 필요 없으면 이 폴더를 직접 지웁니다
5. 크롬: `chrome://extensions`에서 **삭제**. 크롬이 확장의 저장 데이터를 모두 지웁니다

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| 패널이 "HTTPS가 필요합니다"라고 함 | Home Assistant를 HTTPS 주소로 열었는지. 설정 › 시스템 › 네트워크의 HTTPS 주소 |
| 패널이 비어 있거나 "패널 파일이 없습니다" 수리 항목이 뜸 | 릴리스 zip(HACS)으로 다시 설치하고 다시 시작 |
| 확장이 "연결 안 됨" | 옵션에 주소가 있는지, **접근 허용**을 했는지, 로그인했는지 |
| 바깥에서만 연결 안 됨 | 바깥 주소도 옵션에 추가 |
| 로그인 창이 바로 닫힘 | 주소가 Home Assistant에 실제로 접속되는 주소인지(브라우저로 열어 보기) |
| "용량 초과"로 저장 실패 | 큰 첨부 파일을 지우거나 옵션의 최대 금고 크기를 올림 |
| "이전 리비전" 경고 | 서버가 이 브라우저가 본 것보다 오래된 금고를 줌. 일부러 백업을 되돌린 게 아니면 백업 목록을 확인 |
| "동기화 충돌" 그룹이 생김 | 다른 곳에서 지운 항목을 이쪽에서 고쳤을 때 고친 사본을 버리지 않고 모아 둔 곳. 확인 후 옮기거나 지움 |
| 오류를 알리고 싶음 | 설정 › 기기 및 서비스 › HA Secure KeyPass › ⋮ › **진단 다운로드**(비밀 없음)와 확장 옵션의 진단 정보를 이슈에 첨부 |

---

## English

**Requirements**: Home Assistant 2026.10.0 or later; Home Assistant reached
over **HTTPS** (Home Assistant Cloud, a reverse proxy, the Let's Encrypt app;
then enter the HTTPS URL under Settings › System › Network); Chrome or
Microsoft Edge 120 or later for the extension (the same extension files).

**Integration (HACS)**: HACS › ⋮ › Custom repositories ›
`https://github.com/redchupa/ha-secure-keypass`, type Integration. Download
**HA Secure KeyPass**, restart, then Settings › Devices & services › Add
integration › **HA Secure KeyPass**. HACS installs the release's
`ha_secure_keypass.zip`, which includes the panel files.

**Manual**: unzip `ha_secure_keypass.zip` from the
[releases](https://github.com/redchupa/ha-secure-keypass/releases) into
`<config>/custom_components/ha_secure_keypass/` (with `manifest.json`
directly inside) and restart. A copy of the source tree has no `frontend/`
folder; the repair "panel files are missing" points that out.

**Options** (administrators, Settings › Devices & services › HA Secure
KeyPass › Configure): maximum vault size (32 MB), recent backups to keep (20),
daily backups to keep (30 days), show in sidebar (on; the panel is also at
`/secure-keypass`), sidebar title (KeyPass), statistics sensors (off). Every
user can use the panel and sees only their own vaults; administrators can't
open other people's vaults.

**Extension**: unzip `ha-secure-keypass-extension-<version>.zip` into a folder
you keep, open `chrome://extensions`, turn on **Developer mode**, **Load
unpacked** and choose the folder (in Microsoft Edge: `edge://extensions`,
**Developer mode**, **Load unpacked**). In the options: add your address
(`https://your_ha_url`; add both a home and an outside address if you have
them), **Allow access**, **Sign in with Home Assistant** (two-factor
authentication works; a long-lived access token is the alternative), check the
browser name shown in panel › Settings › Connected browsers, then open a vault
from the toolbar button. Field icons, the account menu and save offers need
the optional "all sites" permission under Options › Page integration.
Autofill, auto-submit and automatic one-time codes are off by default.

**Updating**: the integration updates through HACS (restart, then reload
open Home Assistant tabs). For
the extension, replace the contents of its folder with the new zip and press
reload (⟳) on its card in `chrome://extensions`; settings, sign-in and cache
stay. Every release zip has the same extension ID. Removing and re-adding the
extension deletes its settings, sign-in, cache and passkey quick unlock.

**Backups**: the integration keeps a backup ring per vault (panel › Vault
settings › Backups to list, download and restore), and Home Assistant backups
include `<config>/ha_secure_keypass/`. Export a KDBX copy now and then and
keep it outside Home Assistant. Nothing can recover a forgotten master
password or a lost key file: print the emergency kit.

**Removing**: export your vaults, revoke browsers in panel › Settings ›
Connected browsers, delete the integration and remove it in HACS, restart.
Vault files stay in `<config>/ha_secure_keypass/` until you delete the folder.
Removing the extension in Chrome deletes everything it kept.

**Troubleshooting**: "needs HTTPS" → open Home Assistant by its HTTPS address.
Blank panel or the "panel files are missing" repair → reinstall the release
zip and restart. Extension "not connected" → address added, access allowed,
signed in. "Too large" → remove big attachments or raise the size limit. "Older
revision" warning → the server returned an older vault than this browser has
seen; check the backups unless you restored one on purpose. A "Sync conflicts"
group holds edits to entries deleted elsewhere, kept rather than dropped. For
bug reports attach the integration's diagnostics and the extension's
diagnostics from its options (neither contains secrets).
