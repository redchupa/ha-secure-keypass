# 설치와 업데이트

[README](../README.md) · [사용 안내](GUIDE.md) · [FAQ](FAQ.md) · [보안](../SECURITY.md) · [개인정보](../PRIVACY.md)

English: see [the English section](#english) at the end.

## 준비

- Home Assistant **2026.10.0** 이상
- **HTTPS** 주소. 패널은 일반 HTTP에서 금고를 열지 않습니다(같은 네트워크의 다른 기기가
  페이지를 읽거나 바꿀 수 있어서. `localhost`만 예외). 방법은 아무거나 됩니다.
  - Home Assistant Cloud
  - 역방향 프록시(NGINX, Caddy, Traefik 등)나 Let's Encrypt 앱
  - 그다음 설정 › 시스템 › 네트워크에 HTTPS 주소를 넣습니다. 넣지 않으면 수리 항목
    "HA Secure KeyPass에는 HTTPS 주소가 필요합니다"가 알려 줍니다
- 확장프로그램: 크롬 또는 마이크로소프트 엣지 120 이상(같은 확장 파일), 또는 파이어폭스 153
  이상(파이어폭스용 빌드, [아래](#파이어폭스))
- 명령줄 도구(선택): 파이썬 3.10 이상과 KeePassXC 2.7 이상([3. 명령줄 도구](#3-명령줄-도구선택))

## 1. 통합 설치

HA Secure KeyPass는 HACS 기본 목록에 있어서, 저장소를 따로 추가하지 않고 검색해서 설치합니다.

### Marketplace(Home Assistant 2026.11 이상)

Home Assistant 2026.11부터 HACS는 설정 › **Marketplace**로 들어왔습니다.

1. [README의 Marketplace 버튼](../README.md#설치하기)을 누르거나, 설정 › **Marketplace**에서
   `KeyPass`를 검색해 **HA Secure KeyPass**를 엽니다. Marketplace를 처음 쓰면 안내 창에서
   **위험을 이해하고 동의합니다** › **계속**을 먼저 거칩니다
2. **설치**를 누르고, 설치가 끝나면 **Home Assistant 다시 시작**을 누릅니다
3. 다시 시작한 뒤 같은 화면의 **설정** 버튼을 누르거나, 설정 › 기기 및 서비스 ›
   **통합 구성 요소 추가** › **HA Secure KeyPass**를 고릅니다

### HACS(Home Assistant 2026.10)

1. HACS에서 `KeyPass`를 검색해 **HA Secure KeyPass**를 엽니다
2. **다운로드**하고 Home Assistant를 다시 시작합니다
3. 설정 › 기기 및 서비스 › **통합 구성 요소 추가** › **HA Secure KeyPass**

Marketplace와 HACS 모두 릴리스의 `ha_secure_keypass.zip`(패널 파일 포함)을 설치합니다.

### 검색에 나오지 않을 때

Marketplace나 HACS가 저장소 목록을 아직 새로 받지 않았으면 검색에 나오지 않을 수 있습니다. 그때는
저장소를 직접 추가한 뒤 위 단계를 이어 갑니다.

- Marketplace: 오른쪽 위 ⋮ › **사용자 지정 저장소** › **링크로 추가**. "GitHub 링크로 추가" 창의
  **GitHub 링크**에 `https://github.com/redchupa/ha-secure-keypass`를 넣고 **추가**를 누릅니다.
  GitHub를 아직 연결하지 않았으면 **GitHub 연결**도 거칩니다
- HACS: 오른쪽 위 ⋮ › **사용자 지정 저장소**에 같은 주소를 유형 통합(Integration)으로 추가합니다

### 직접 설치

1. [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)에서 `ha_secure_keypass.zip`을
   받습니다. `SHA256SUMS.txt`로 내려받은 파일을 확인할 수 있습니다
2. `<config>/custom_components/ha_secure_keypass/` 폴더를 만들고 그 안에 zip을 풉니다
   (`manifest.json`이 바로 그 폴더에 있어야 합니다)
3. Home Assistant를 다시 시작하고 통합 구성 요소를 추가합니다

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

### Home Assistant 로그인에 패스키(선택)

이 통합은 금고만 다루고 Home Assistant 로그인은 바꾸지 않습니다. 로그인 자체를 패스키(Windows
Hello, 보안 키 등)로 하려면 [ha-webauthn-mfa](https://github.com/anrolosia/ha-webauthn-mfa)를 그
안내대로 함께 설치하세요. 두 통합은 서로를 건드리지 않습니다. 확장의 로그인 창도 같은 Home
Assistant 로그인 화면이라, 그 창에서 패스키 로그인이 되지 않으면 비밀번호로 로그인하거나 확장
옵션에서 장기 액세스 토큰을 쓰세요. 금고의 간편 잠금 해제 패스키와는 별개입니다.

## 2. 크롬 확장프로그램 설치

1. [크롬 웹 스토어](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp)에서 **Chrome에 추가**를 누릅니다.
   업데이트는 크롬이 알아서 합니다
2. 툴바의 퍼즐 아이콘에서 HA Secure KeyPass를 고정해 두면 편합니다

### 릴리스 zip으로 설치(스토어를 쓰지 않을 때)

1. [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)에서
   `ha-secure-keypass-extension-<버전>.zip`을 받아 **계속 둘 폴더**에 풉니다. 크롬은 그 폴더에서
   확장을 읽으므로 폴더를 지우면 확장이 사라집니다
2. `chrome://extensions`를 열고 오른쪽 위 **개발자 모드**를 켠 뒤 **압축해제된 확장 프로그램을
   로드합니다**로 그 폴더를 고릅니다

스토어판과 zip판은 크롬에게 서로 다른 확장입니다(확장 ID가 다름). 둘 중 하나만 두세요. zip판을
쓰다가 스토어판으로 옮기면 스토어판에서 다시 로그인하고 금고를 다시 고른 뒤, 패널 › 설정 ›
**연결된 브라우저**에서 옛 브라우저를 해지하고 zip판을 삭제합니다. 세션 PIN과 이 브라우저의 패스키
간편 잠금 해제도 스토어판에서 다시 설정합니다. 금고는 서버에 있으므로 그대로입니다.

마이크로소프트 엣지: [엣지 애드온](https://microsoftedge.microsoft.com/addons/detail/ha-secure-keypass/nfccjhjnankdimaooajhkgbbkdehddoj)에서
**다운로드**를 누릅니다. 스토어를 쓰지 않으려면 같은 zip을 `edge://extensions`에서 **개발자 모드**를
켜고 압축을 푼 확장을 로드(영어 화면 **Load unpacked**)로 고릅니다. 연결과 쓰는 법은 아래와 같고,
"크롬"을 "엣지"로 읽으면 됩니다.

### 파이어폭스

파이어폭스 153 이상은 파이어폭스용 빌드를 씁니다(같은 코드, Manifest V2). 모질라 서명을 받기
전이라 지금은 **임시 부가 기능**으로만 올릴 수 있고, 파이어폭스를 다시 시작하면 다시 올려야 합니다.

1. [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)에서
   `ha-secure-keypass-firefox-<버전>.zip`(1.1.0부터)을 받아 폴더에 풉니다. 저장소에서 직접
   만들려면 `npm ci`, `npm run build`(Node.js 24) 뒤 생기는 `packages/extension/dist-firefox/`를
   씁니다
2. `about:debugging#/runtime/this-firefox` › **임시 부가 기능 로드** › 그 폴더의 `manifest.json`
3. 연결은 아래 크롬과 같습니다(옵션 › 주소 추가 › 접근 허용 › Home Assistant로 로그인)

파이어폭스판은 웹 페이지 안에 아무것도 그리지 않습니다(칸 아이콘, 계정 메뉴, 저장 제안.
클릭재킹을 막는 보임 검사를 파이어폭스가 지원하지 않음). 툴바 팝업, 오른쪽 클릭 메뉴, 단축키로
넣고, 페이지에 입력한 로그인은 팝업의 "현재 페이지에서 가져오기"로 저장합니다. 웹사이트 패스키,
HTTP 인증, 패스키 간편 잠금 해제(세션 PIN은 됨), 화면 잠금 시 잠금도 없습니다.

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

## 3. 명령줄 도구(선택)

터미널에서 금고를 다룰 수 있습니다. 항목을 읽고 바꾸는 일은 KeePassXC의 `keepassxc-cli`가 하고
(마스터 비밀번호도 keepassxc-cli가 직접 묻습니다), `haskp`는 Home Assistant와 금고 파일을
주고받습니다. 공유 금고는 패널과 확장에서만 열립니다.

1. 파이썬 3.10 이상과 [KeePassXC](https://keepassxc.org/)를 설치합니다. `keepassxc-cli`가 PATH에
   없으면 `--keepassxc-cli 경로`나 `HASKP_KEEPASSXC_CLI`로 알려 줍니다(Windows의
   `C:\Program Files\KeePassXC`와 macOS의 `/Applications/KeePassXC.app`은 스스로 찾습니다)
2. 저장소를 받습니다(`git clone` 또는 릴리스의 소스 코드 zip). 따로 설치할 패키지는 없습니다
3. Home Assistant 프로필 › 보안 › **장기 액세스 토큰**을 만들고, `python3 cli/haskp.py login`
   (Windows는 `py cli\haskp.py login`)에서 주소와 토큰을 넣습니다. 토큰은 나만 읽는 파일에
   저장됩니다. 환경 변수 `HASKP_SERVER`·`HASKP_TOKEN`을 써도 됩니다

```
haskp vaults                         금고 목록 (마스터 비밀번호 없이)
haskp ls 개인                        항목 목록 (keepassxc-cli가 마스터 비밀번호를 물음)
haskp show 개인 Example -s           항목 보기, 비밀번호 포함
haskp add 개인 새항목 -u alex@example.com -g     항목 추가, 비밀번호 생성
haskp open 개인                      keepassxc-cli 대화형 세션
haskp backups 개인                   백업 목록 (restore 개인 12 로 되돌리기)
haskp devices                        연결된 브라우저 (revoke "이름" 으로 해지)
haskp lock-all                       열린 모든 패널·브라우저의 금고 잠그기
haskp help                           모든 명령
```

(`haskp`는 `python3 cli/haskp.py`를 줄여 쓴 것입니다.) 바꾼 금고는 명령이 끝날 때 Home
Assistant에 올라갑니다. 그사이 다른 곳에서 바뀌었으면 keepassxc-cli로 합친 뒤 올리고(비밀번호를
한 번 더 묻습니다), 그래도 올리지 못한 변경은 설정 폴더의 `kept/`에 남기고 합치는 명령을 알려
줍니다. 일반 HTTP 주소는 이 컴퓨터가 아니면 `--allow-http`를 붙여야 합니다(토큰이 암호화 없이
갑니다). 사설 인증 기관을 쓰면 `--cafile`. 언어는 시스템 언어를 따르고 `HASKP_LANG=ko`로 정할 수
있습니다.

## 업데이트

- **통합**: 설정 화면이나 Marketplace(2026.10은 HACS)에 업데이트가 뜨면 설치하고 Home Assistant를
  다시 시작한 뒤, 열려 있던 Home Assistant 탭을 새로고침합니다. 새 버전이 아직 보이지 않으면
  Marketplace의 HA Secure KeyPass 화면 › ⋮ › **정보 새로고침**을 누릅니다
- **확장(스토어판)**: 크롬이 자동으로 업데이트합니다. 설정, 로그인, 캐시가 그대로 남습니다
- **확장(zip판)**: 새 zip을 받아, 쓰던 폴더의 내용을 지우고 그 자리에 풉니다. 그다음
  `chrome://extensions`에서 확장 카드의 새로고침(⟳)을 누릅니다. 설정, 로그인, 캐시가 그대로
  남습니다. 릴리스 zip은 모두 같은 확장 ID를 씁니다
- 확장을 **제거**했다가 다시 넣으면 설정, 로그인, 캐시, 이 브라우저의 패스키 간편 잠금 해제가
  지워집니다. 업데이트에는 새로고침을 쓰세요
- **파이어폭스판**: 새 릴리스의 zip을 같은 폴더에 풀고(직접 만들었으면 다시 빌드하고)
  `about:debugging`에서 **다시 불러오기**
- **명령줄 도구**: 저장소를 새로 받으면(`git pull`) 됩니다. 설정과 토큰은 그대로입니다

## 백업

- 통합이 금고마다 백업을 남깁니다(위 옵션). 패널 › 금고 설정 › **백업**에서 목록을 보고,
  내려받고, 되돌릴 수 있습니다
- Home Assistant 백업에 `<config>/ha_secure_keypass/` 폴더가 들어갑니다(금고는 암호문 그대로)
- 가끔은 패널의 ⋮(**더 보기**) › **내보내기**로 만든 KDBX 사본을 Home Assistant 밖(USB 등)에도
  두세요. KeePassXC, KeePassDX, Strongbox로 열립니다
- 마스터 비밀번호와 키 파일은 어떤 백업으로도 되살릴 수 없습니다. 금고를 만들 때 주는 비상
  키트를 인쇄해 두세요

## 제거

1. 금고를 KDBX로 내보내 둡니다
2. 패널 › 설정 › **연결된 브라우저**에서 브라우저를 해지합니다
3. 설정 › 기기 및 서비스 › HA Secure KeyPass › ⋮ › **삭제**. Home Assistant 2026.11 이상에서
   "HA Secure KeyPass 설치도 제거하시겠습니까?"가 나오면 **제거**를 누릅니다(**유지**를 눌렀다면
   Marketplace의 HA Secure KeyPass 화면에서 **제거**). 2026.10은 HACS에서 제거합니다. 그다음
   Home Assistant를 다시 시작합니다
4. 금고 파일은 `<config>/ha_secure_keypass/`에 남습니다. 필요 없으면 이 폴더를 직접 지웁니다
5. 크롬: `chrome://extensions`에서 **삭제**. 크롬이 확장의 저장 데이터를 모두 지웁니다
6. 명령줄 도구: `haskp logout`으로 저장한 토큰을 지우고, Home Assistant 프로필에서 그 장기
   액세스 토큰도 삭제합니다

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| 패널이 "HTTPS가 필요합니다"라고 함 | Home Assistant를 HTTPS 주소로 열었는지. 설정 › 시스템 › 네트워크의 HTTPS 주소 |
| 패널이 비어 있거나 "패널 파일이 없습니다" 수리 항목이 뜸 | Marketplace의 HA Secure KeyPass 화면 › ⋮ › **다시 설치**(2026.10은 HACS에서 다시 다운로드, 직접 설치했다면 릴리스 zip)를 하고 다시 시작 |
| 확장이 "연결 안 됨" | 옵션에 주소가 있는지, **접근 허용**을 했는지, 로그인했는지 |
| 바깥에서만 연결 안 됨 | 바깥 주소도 옵션에 추가 |
| 로그인 창이 바로 닫힘 | 주소가 Home Assistant에 실제로 접속되는 주소인지(브라우저로 열어 보기) |
| "용량 초과"로 저장 실패 | 큰 첨부 파일을 지우거나 옵션의 최대 금고 크기를 올림 |
| "이전 리비전" 경고 | 서버가 이 브라우저가 본 것보다 오래된 금고를 줌. 일부러 백업을 되돌린 게 아니면 백업 목록을 확인 |
| "동기화 충돌" 그룹이 생김 | 다른 곳에서 지운 항목을 이쪽에서 고쳤을 때 고친 사본을 버리지 않고 모아 둔 곳. 확인 후 옮기거나 지움 |
| 파이어폭스를 다시 시작하니 확장이 없음 | 임시 부가 기능이라 다시 올려야 함(모질라 서명 전까지) |
| `haskp`가 keepassxc-cli를 찾지 못함 | KeePassXC 설치, 또는 `--keepassxc-cli 경로` |
| `haskp`가 인증서를 믿지 못함 | 사설 인증 기관이면 `--cafile 인증서.pem` |
| `haskp`가 바꾼 사본을 `kept/`에 남김 | 알려 준 `haskp merge 금고 "파일"`로 합침. 사본은 암호문 그대로 |
| 오류를 알리고 싶음 | 설정 › 기기 및 서비스 › HA Secure KeyPass › ⋮ › **진단 다운로드**(비밀 없음)와 확장 옵션의 진단 정보를 이슈에 첨부 |

---

## English

**Requirements**: Home Assistant 2026.10.0 or later; Home Assistant reached
over **HTTPS** (Home Assistant Cloud, a reverse proxy, the Let's Encrypt app;
then enter the HTTPS URL under Settings › System › Network); Chrome or
Microsoft Edge 120 or later for the extension (the same extension files), or
Firefox 153 or later (a Firefox build, below); for the optional command-line
tool, Python 3.10 or later and KeePassXC 2.7 or later.

**Integration (Marketplace, Home Assistant 2026.11 or later)**: since
2026.11, HACS is part of Home Assistant as Settings › **Marketplace**. HA
Secure KeyPass is in the HACS default list, so there is no repository to add:
use the Marketplace button in the [README](../README.en.md#install), or search
for `KeyPass` in Settings › **Marketplace** and open **HA Secure KeyPass**.
The first time, accept the Marketplace's warning
(**I understand the risks and agree** › **Continue**).
Then **Install** it, select **Restart Home Assistant**, and afterwards
**Set up** on the same page (or Settings › Devices & services ›
**Add integration** › **HA Secure KeyPass**).

**Integration (HACS, Home Assistant 2026.10)**: search for `KeyPass` in HACS,
download **HA Secure KeyPass**, restart, then Settings › Devices & services ›
Add integration › **HA Secure KeyPass**. The Marketplace and HACS both install
the release's `ha_secure_keypass.zip`, which includes the panel files.

**If the search doesn't find it**: the Marketplace or HACS may not have
fetched a new repository list yet. Add the repository yourself, then carry on
as above. In the Marketplace: ⋮ › **Custom repositories** › **Add from link**,
enter `https://github.com/redchupa/ha-secure-keypass` as the **GitHub link**
and add it (**Connect GitHub** if it isn't connected yet). In HACS: ⋮ ›
Custom repositories, the same address, type Integration.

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

**Passkeys for the Home Assistant login** (optional): this integration keeps
vaults and doesn't change how you sign in to Home Assistant. To sign in with
a passkey (Windows Hello, a security key), install
[ha-webauthn-mfa](https://github.com/anrolosia/ha-webauthn-mfa) alongside it
as its guide says; the two don't touch each other. The extension's sign-in
window shows the same Home Assistant login page; if a passkey login doesn't
work there, sign in with your password or use a long-lived access token in
the extension's options. This is separate from the passkeys that unlock a
vault.

**Extension**: install it from the
[Chrome Web Store](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp);
Chrome keeps it up to date. Without the store, unzip
`ha-secure-keypass-extension-<version>.zip` into a folder you keep, open
`chrome://extensions`, turn on **Developer mode**, **Load unpacked** and choose
the folder. The store copy and the zip copy are different extensions to Chrome
(different IDs): keep only one. Moving from the zip to the store means signing
in again in the store copy, choosing the vault again, revoking the old browser
in panel › Settings › Connected browsers and removing the zip copy; set up the
session PIN and passkey quick unlock again there (vaults stay on the server).
Edge users install it from
[Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ha-secure-keypass/nfccjhjnankdimaooajhkgbbkdehddoj),
or load the same zip from `edge://extensions` (**Developer mode**, **Load
unpacked**). In the options: add your address
(`https://your_ha_url`; add both a home and an outside address if you have
them), **Allow access**, **Sign in with Home Assistant** (two-factor
authentication works; a long-lived access token is the alternative), check the
browser name shown in panel › Settings › Connected browsers, then open a vault
from the toolbar button. Field icons, the account menu and save offers need
the optional "all sites" permission under Options › Page integration.
Autofill, auto-submit and automatic one-time codes are off by default.

**Firefox** (153 or later): a Firefox build of the same code (Manifest V2).
Until it is signed by Mozilla, Firefox loads it only as a temporary add-on,
which is gone after a restart. Unzip `ha-secure-keypass-firefox-<version>.zip`
(from 1.1.0) from the
[releases](https://github.com/redchupa/ha-secure-keypass/releases) into a
folder, or build it from the repository (`npm ci`, `npm run build` with
Node.js 24; the result is `packages/extension/dist-firefox/`). Then
`about:debugging#/runtime/this-firefox` › **Load Temporary Add-on** › its
`manifest.json`. Connect as above. The
Firefox build draws nothing in web pages (no field icons, account menu or
save offers: Firefox lacks the visibility check they need against
click-jacking); fill from the toolbar popup, the context menu or a shortcut,
and save a login you typed with "Get from this page" in the popup. It has no
website passkeys, HTTP authentication, passkey quick unlock (a session PIN
works) or locking when the screen locks.

**Command-line tool** (optional): `haskp` works with vaults in a terminal.
KeePassXC's `keepassxc-cli` reads and changes entries and asks for the master
password itself; `haskp` moves the encrypted file to and from Home Assistant.
Install Python 3.10+ and [KeePassXC](https://keepassxc.org/) (`keepassxc-cli`
on the PATH, in `C:\Program Files\KeePassXC` or in
`/Applications/KeePassXC.app`, or give `--keepassxc-cli PATH`), get the
repository (nothing else to install), create a long-lived access token in
your Home Assistant profile › Security, and run `python3 cli/haskp.py login`
(Windows: `py cli\haskp.py login`); or set `HASKP_SERVER` and `HASKP_TOKEN`.
Then for example `haskp vaults`, `haskp ls Personal`,
`haskp show Personal Example -s`, `haskp add Personal New -u alex@example.com -g`,
`haskp open Personal`, `haskp backups Personal`, `haskp devices`,
`haskp lock-all`, `haskp help`. A changed vault is uploaded when the command
ends; if it changed elsewhere meanwhile, keepassxc-cli merges both first, and
a change that still can't be uploaded is kept in `kept/` in the settings
folder with the command to merge it later. Plain HTTP is refused except to
this computer unless you add `--allow-http`; use `--cafile` for a private
certificate authority. Shared vaults open only in the panel and the
extension.

**Updating**: the integration updates through the Marketplace (HACS on
2026.10): install the update, restart, then reload open Home Assistant tabs.
If a new version doesn't show yet, select ⋮ › **Refresh information** on the
HA Secure KeyPass page in the Marketplace. The store copy of the extension updates itself. For
the zip copy, replace the contents of its folder with the new zip and press
reload (⟳) on its card in `chrome://extensions`; settings, sign-in and cache
stay. Every release zip has the same extension ID. Removing and re-adding the
extension deletes its settings, sign-in, cache and passkey quick unlock. The
Firefox build: unzip the new release into the same folder (or rebuild) and
press **Reload** in `about:debugging`. The
command-line tool: update the repository (`git pull`); settings and token
stay.

**Backups**: the integration keeps a backup ring per vault (panel › Vault
settings › Backups to list, download and restore), and Home Assistant backups
include `<config>/ha_secure_keypass/`. Export a KDBX copy now and then and
keep it outside Home Assistant. Nothing can recover a forgotten master
password or a lost key file: print the emergency kit.

**Removing**: export your vaults, revoke browsers in panel › Settings ›
Connected browsers, then delete the integration in Settings › Devices &
services. On 2026.11 or later, answer "Also uninstall HA Secure KeyPass?" with
**Uninstall** (if you chose **Keep**, uninstall it on its Marketplace page); on
2026.10, remove it in HACS. Restart Home Assistant.
Vault files stay in `<config>/ha_secure_keypass/` until you delete the folder.
Removing the extension in Chrome deletes everything it kept. For the
command-line tool run `haskp logout` and delete its long-lived access token in
your Home Assistant profile.

**Troubleshooting**: "needs HTTPS" → open Home Assistant by its HTTPS address.
Blank panel or the "panel files are missing" repair → ⋮ › **Reinstall** on
its Marketplace page (on 2026.10 download it again in HACS; if you installed
by hand, the release zip), then restart. Extension "not connected" → address added, access allowed,
signed in. "Too large" → remove big attachments or raise the size limit. "Older
revision" warning → the server returned an older vault than this browser has
seen; check the backups unless you restored one on purpose. A "Sync conflicts"
group holds edits to entries deleted elsewhere, kept rather than dropped. For
bug reports attach the integration's diagnostics and the extension's
diagnostics from its options (neither contains secrets).
