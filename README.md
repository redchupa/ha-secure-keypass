# HA Secure KeyPass

[한국어](README.md) | [English](README.en.md)

[![HACS Action](https://github.com/redchupa/ha-secure-keypass/actions/workflows/hacs.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/hacs.yml)
[![Hassfest](https://github.com/redchupa/ha-secure-keypass/actions/workflows/validate.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/validate.yml)
[![Python](https://github.com/redchupa/ha-secure-keypass/actions/workflows/python.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/python.yml)
[![JavaScript](https://github.com/redchupa/ha-secure-keypass/actions/workflows/js.yml/badge.svg)](https://github.com/redchupa/ha-secure-keypass/actions/workflows/js.yml)
[![Release](https://img.shields.io/github/v/release/redchupa/ha-secure-keypass?label=release)](https://github.com/redchupa/ha-secure-keypass/releases)
[![License](https://img.shields.io/github/license/redchupa/ha-secure-keypass)](LICENSE)

Home Assistant에 비밀번호 금고를 **암호문으로만** 보관하고, 크롬 확장프로그램과 사이드바 패널에서 **브라우저 안에서만** 풀어 쓰는 자체 호스팅 비밀번호 관리자입니다.

금고는 표준 **KDBX 4** 파일이라 KeePassXC·KeePassDX·Strongbox에서도 그대로 열립니다. Home Assistant는 암호문과 리비전, 백업만 맡고 마스터 비밀번호나 평문은 받지 않습니다.

> 외부 보안 감사는 아직 받지 않았습니다. 중요한 금고는 다른 곳에도 사본을 두세요(KeePassXC로 열립니다). 보안 모델과 한계는 [SECURITY.md](SECURITY.md)에 있습니다.

[![Home Assistant에서 HACS 저장소 열기](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=redchupa&repository=ha-secure-keypass&category=integration)

![패널: 항목 표와 미리보기](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-vault.png)

## 주요 기능

**금고와 패널**

- 사이드바 **KeyPass** 패널에서 금고 만들기(마스터 비밀번호 강도 검사, 이 기기에 맞춘 KDF), 잠금 해제, 자동 잠금
- 항목 표: 저장일 · 사이트명 · 주소 · 아이디 · 비밀번호(가림, 보기 버튼으로만 표시), 사이트별 묶음, 미리보기, 열 선택·정렬
- KeePassXC 수준의 데이터 관리: 그룹·태그·휴지통·히스토리, 첨부·아이콘·만료, 검색 문법, 저장된 검색, 자리표시자·참조
- 비밀번호·패스프레이즈 생성기, 일회용 코드(TOTP·Steam), 강도 표시
- 가져오기: KDBX, CSV(크롬·엣지·파이어폭스), Bitwarden(암호화 포함), 1Password(1PUX), Proton Pass / 내보내기: KDBX·CSV·XML·HTML
- 금고 설정(암호·KDF·압축·마스터 키·키 파일), 백업 목록·내려받기·되돌리기, 비상 키트 인쇄
- 항목 종류: 로그인 외에 카드·신원·보안 메모·와이파이(와이파이 QR). 값은 평범한 KDBX 속성이라 KeePassXC에서도 그대로 남습니다
- 웹사이트 패스키 보관(KeePassXC와 같은 형식), `.passkey` 가져오기·내보내기
- 여러 금고를 탭으로 함께 열기, KeePassXC 방식 연결 금고(AutoOpen), 그룹을 비밀번호가 걸린 별도 파일로 주고받기(KeeShare)
- 가족 공유: 다른 Home Assistant 사용자와 금고를 함께 씁니다. 금고 키는 사람마다 그 사람의 공유 키로 봉해 Home Assistant도 열 수 없고, 사람을 더하기 전에 다섯 단어 지문을 서로 비교합니다. 사람을 빼면 새 키로 다시 암호화합니다

**브라우저 확장프로그램(크롬·엣지·파이어폭스)**

- Home Assistant 계정으로 로그인(OAuth + PKCE). 툴바 버튼 → 지금 사이트의 계정 → 입력
- 금고는 브라우저 안에서만 열고 최신 암호문을 캐시해, HA가 꺼져 있어도 잠금 해제·조회가 됩니다. 오프라인에서 고친 내용은 다시 연결되면 합쳐 올립니다
- 페이지 연동(선택 권한): 칸 아이콘·계정 메뉴, 저장·갱신 제안, 일회용 코드, 페이지 생성기, 오른쪽 클릭·단축키, 사이트 규칙, HTTP 기본 인증. 자동 입력·자동 제출은 기본 꺼짐
- 간편 잠금 해제: 패스키(WebAuthn PRF)와 세션 PIN
- 카드·신원 입력: 그 칸이 있는 페이지에서만 팝업에 보이고, 누를 때만 넣습니다. 결제 대행사 프레임은 사이트 이름을 보여 허용받은 뒤에 넣습니다
- 웹사이트 패스키(선택, 기본 꺼짐): 사이트의 패스키를 금고에 만들고 그것으로 로그인합니다. 금고에 없으면 브라우저 자체 창으로 넘깁니다
- 공유 금고·연결 금고도 함께 열어 입력하고, 항목을 정한 브라우저에만 보이게 할 수 있습니다(KeePassXC `BrowserRestrictKey`)
- 마이크로소프트 엣지는 크롬과 같은 확장을 씁니다. 파이어폭스는 기능을 줄인 파이어폭스판입니다(페이지 안 메뉴·패스키 없음, 모질라 서명 전이라 임시 부가 기능)

**Home Assistant 연동**

- 리포트: 상태 점검(KeePassXC 채점 규칙), 유출 확인(Have I Been Pwned, 비밀번호 해시 앞 5자만 보냄), 통계
- 대시보드용 Lovelace 카드(읽기 전용, 카드마다 잠금 해제)
- 통계 센서(관리자와 금고 소유자가 둘 다 켰을 때만, 숫자만), 서비스 `lock_all`·`backup_now`·`prune_backups`, 진단, 수리 항목(약한 KDF·저장 한도·새 브라우저 연결 등)
- 패널 › 설정 › 연결된 브라우저에서 로그인한 브라우저를 보고 해지

**명령줄 도구(선택)**

- `haskp`: 터미널에서 금고 목록, 항목 보기·추가·편집, 백업·되돌리기, 연결된 브라우저, 모두 잠그기. 파이썬 표준 라이브러리만 쓰고 복호화·편집·병합은 KeePassXC의 `keepassxc-cli`가 합니다. 공유 금고는 패널·확장에서만 열립니다

**누구나 쓰기 쉽게**

- 10개 언어(한국어·영어·일본어·중국어 간체·독일어·프랑스어·스페인어·포르투갈어·이탈리아어·네덜란드어), 즉시 전환
- 키보드만으로 모든 기능, 스크린 리더용 이름·역할, HA 테마에 맞춰 명암비(WCAG AA)를 지키는 색, 밝은·어두운 테마

## 화면

| 크롬 확장프로그램 | 페이지의 계정 메뉴 |
|---|---|
| ![확장 팝업](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-popup.png) | ![계정 메뉴](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-menu.png) |

| 항목 편집과 생성기 | 리포트(상태 점검) |
|---|---|
| ![항목 편집](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-editor.png) | ![리포트](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-reports.png) |

| 어두운 테마 | 대시보드 카드 |
|---|---|
| ![어두운 테마](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-dark.png) | ![카드](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/card.png) |

화면의 계정은 모두 예시(`example.com`)입니다.

## 요구 사항

- Home Assistant **2026.10.0** 이상
- **HTTPS**로 접속하는 Home Assistant(Home Assistant Cloud, 리버스 프록시, Let's Encrypt 등). 일반 HTTP에서는 패널이 금고를 열지 않습니다. 같은 네트워크의 다른 기기가 페이지를 읽거나 바꿀 수 있기 때문입니다(`localhost`는 예외)
- 확장프로그램: 크롬 또는 마이크로소프트 엣지 120 이상, 파이어폭스 153 이상(파이어폭스판)
- 명령줄 도구(선택): 파이썬 3.10 이상, KeePassXC 2.7 이상

## 설치

### 1. 통합 (HACS)

1. 위의 **HACS 저장소 열기** 버튼을 누르거나, HACS › 오른쪽 위 ⋮ › **사용자 지정 저장소**에 `https://github.com/redchupa/ha-secure-keypass`를 유형 **통합**으로 추가합니다
2. **HA Secure KeyPass**를 내려받고 Home Assistant를 다시 시작합니다
3. 설정 › 기기 및 서비스 › **통합 추가** › **HA Secure KeyPass**

HACS 없이 설치하려면 [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)의 `ha_secure_keypass.zip`을 `<config>/custom_components/ha_secure_keypass/`에 풀고 다시 시작합니다.

### 2. 크롬 확장프로그램

1. [크롬 웹 스토어](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp)에서 **Chrome에 추가**를 누릅니다. 업데이트는 크롬이 알아서 합니다
2. 확장 옵션에서 Home Assistant 주소(`https://your_ha_url`)를 추가하고 **접근 허용** → **Home Assistant로 로그인**

스토어 대신 [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)의 zip을 개발자 모드로 로드할 수도 있습니다([설치 › 크롬 확장프로그램](docs/INSTALL.md#2-크롬-확장프로그램-설치)). 엣지 애드온 스토어는 검토 중이라, 엣지에서는 지금 크롬 웹 스토어에서 설치하거나 같은 zip을 `edge://extensions`에서 로드합니다. 파이어폭스는 [설치 › 파이어폭스](docs/INSTALL.md#파이어폭스), 명령줄 도구는 [설치 › 명령줄 도구](docs/INSTALL.md#3-명령줄-도구선택)를 보세요.

### Home Assistant 로그인에 패스키(선택)

이 통합은 금고만 다루고 Home Assistant 로그인은 바꾸지 않습니다. 로그인도 패스키(Windows Hello, 보안 키 등)로 하려면 [ha-webauthn-mfa](https://github.com/anrolosia/ha-webauthn-mfa)를 그 안내대로 함께 설치하세요. 두 통합은 서로를 건드리지 않습니다. 확장의 로그인 창에서 패스키 로그인이 되지 않으면 비밀번호로 로그인하거나 확장 옵션에서 장기 액세스 토큰을 쓰세요([자세히](docs/INSTALL.md#home-assistant-로그인에-패스키선택)). 금고를 여는 간편 잠금 해제 패스키와는 별개입니다.

업데이트, 삭제, 문제 해결까지 자세한 절차는 [docs/INSTALL.md](docs/INSTALL.md)에 있습니다.

## 처음 쓰기

1. 사이드바 **KeyPass**를 열고 마스터 비밀번호로 금고를 만듭니다. 마지막 화면의 **비상 키트**를 인쇄해 두세요. 마스터 비밀번호는 누구도 되찾아 줄 수 없습니다
2. 항목을 직접 추가하거나 도구 › **가져오기**로 기존 비밀번호를 옮깁니다(KeePassXC 금고, 크롬 CSV, Bitwarden, 1Password, Proton Pass)
3. 확장에서 로그인한 뒤 사이트에서 툴바 버튼 → 계정 → **입력**. 칸 옆 아이콘과 저장 제안을 쓰려면 확장 옵션 › 페이지 연동에서 "모든 사이트" 권한을 켭니다
4. 마스터 비밀번호를 매번 치기 번거로우면 확장 옵션 › **간편 잠금 해제**에서 패스키나 세션 PIN을 켭니다

궁금한 점은 [docs/FAQ.md](docs/FAQ.md)를 보세요.

## 보안 한눈에

- 금고는 마스터 비밀번호(와 선택한 키 파일)로 암호화된 KDBX 4입니다(Argon2id + ChaCha20 또는 AES). 서버 API에는 평문 비밀을 받을 자리가 없습니다
- 패널의 평문과 키 입력은 `allow-same-origin` 없는 샌드박스 프레임 안에서만 다룹니다. HA 페이지의 다른 스크립트(카드 등)는 프레임을 읽을 수 없습니다
- 확장의 콘텐츠 스크립트는 금고를 받지 않고, 입력할 곳은 브라우저가 알려 준 탭·프레임으로만 정합니다
- 외부 코드·CDN·`eval` 없음, 의존성은 허용 목록과 정확한 버전으로 고정, 비밀은 로그·진단·이벤트·센서에 넣지 않습니다
- 이 규칙들(불변식 I1–I10)은 CI의 자동 테스트로 지킵니다

위협 모델, 신뢰 경계, 알려진 한계는 [SECURITY.md](SECURITY.md)에 있습니다. 개인정보 처리방침은 [PRIVACY.md](PRIVACY.md)에 있습니다.

## 자동화 예시

통계 센서를 쓰려면 관리자가 설정 › 기기 및 서비스 › HA Secure KeyPass › **구성**에서 **통계 센서**를 켜고, 금고 소유자가 패널의 금고 설정 › 잠금 화면 표시에서 **HA에 통계 공개**를 켭니다. 공개한 금고마다 금고 이름의 기기가 생기고 항목 수, 약한·재사용 비밀번호, 만료된 항목, 다음 만료, 마지막 수정 센서가 붙습니다(제목·주소·비밀번호는 없습니다). 숫자는 패널에서 그 금고를 열 때 갱신됩니다.

아래 예시의 엔티티 ID(`sensor.my_vault_…`)와 알림 서비스(`notify.mobile_app_my_phone`)는 자기 것으로 바꾸세요. 자동화 편집기의 "YAML로 편집"에 붙여 넣으면 됩니다.

만료된 항목이 생기면 알림:

```yaml
alias: KeyPass 만료된 항목 알림
triggers:
  - trigger: numeric_state
    entity_id: sensor.my_vault_expired_entries
    above: 0
actions:
  - action: notify.mobile_app_my_phone
    data:
      title: KeyPass
      message: 만료된 항목이 있습니다. 패널의 리포트에서 확인하세요.
mode: single
```

가장 이른 만료 7일 전에 알림(다음 만료 센서는 시각 센서라 시간 트리거에 바로 쓸 수 있습니다):

```yaml
alias: KeyPass 만료 7일 전 알림
triggers:
  - trigger: time
    at:
      entity_id: sensor.my_vault_next_expiry
      offset: "-168:00:00"
actions:
  - action: notify.mobile_app_my_phone
    data:
      title: KeyPass
      message: 일주일 뒤 만료되는 항목이 있습니다.
mode: single
```

새 브라우저가 금고에 연결되면 알림(이벤트에는 무작위 id만 들어 있습니다. 누구의 어떤 브라우저인지는 설정 › 시스템 › 수리의 알림에서 봅니다):

```yaml
alias: KeyPass 새 브라우저 연결 알림
triggers:
  - trigger: event
    event_type: ha_secure_keypass_device_registered
actions:
  - action: notify.mobile_app_my_phone
    data:
      title: KeyPass
      message: 금고에 새 브라우저가 연결됐습니다. 설정 › 시스템 › 수리에서 확인하세요.
mode: single
```

모두 외출하면 열린 금고를 모두 잠그기(`lock_all`은 관리자 전용 서비스입니다):

```yaml
alias: KeyPass 외출하면 모두 잠그기
triggers:
  - trigger: numeric_state
    entity_id: zone.home
    below: 1
actions:
  - action: ha_secure_keypass.lock_all
mode: single
```

## 언어

패널·확장·설정 화면이 10개 언어로 나옵니다. 패널은 HA 프로필 언어를, 확장은 브라우저 언어를 따르고 설정에서 바꾸면 바로 적용됩니다.

한국어와 영어는 직접 다듬었고, 나머지 8개 언어는 기계 번역을 바탕으로 했습니다. **번역 검수와 수정 제안을 환영합니다**: [`locales/`](locales/)(패널·확장)와 [`custom_components/ha_secure_keypass/translations/`](custom_components/ha_secure_keypass/translations/)(설정 흐름·서비스·센서)의 해당 언어 파일을 고쳐 풀 리퀘스트를 보내 주세요. 키·자리표시자 검사는 CI가 합니다.

## 문서

| 문서 | 내용 |
|---|---|
| [docs/INSTALL.md](docs/INSTALL.md) | 설치·업데이트·삭제, HTTPS, 문제 해결 |
| [docs/FAQ.md](docs/FAQ.md) | 자주 묻는 질문 |
| [SECURITY.md](SECURITY.md) | 보안 모델, 위협과 대응, 한계, 취약점 신고 |
| [PRIVACY.md](PRIVACY.md) | 개인정보 처리방침(통합·확장) |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | HTTP API, WebSocket, 메시지, 동기화 |
| [docs/PARITY.md](docs/PARITY.md) | KeePassXC·KeePassXC-Browser 기능 대응표 |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 소스에서 빌드, 개발 환경, 테스트 |
| [docs/PUBLISHING.md](docs/PUBLISHING.md) | 릴리스·HACS·크롬 웹 스토어 발행 절차 |
| [PLAN.md](PLAN.md) | 설계와 일정 |

## ☕ 후원

유용하게 쓰고 계시다면 커피 한 잔으로 응원해 주세요 ☕
프로젝트를 꾸준히 유지하고 개선하는 데 큰 힘이 됩니다.

<table>
  <tr>
    <td align="center">
      <b>Toss (토스)</b><br/>
      <img src="https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/toss-donation.png" alt="Toss 후원 QR" width="200"/>
    </td>
    <td align="center">
      <b>PayPal</b><br/>
      <img src="https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/paypal-donation.png" alt="PayPal 후원 QR" width="200"/>
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/sponsors/redchupa"><img src="https://img.shields.io/badge/GitHub_Sponsors-❤️-pink?style=for-the-badge&logo=githubsponsors" alt="GitHub Sponsors"></a>
  <a href="https://www.paypal.com/redchupa"><img src="https://img.shields.io/badge/PayPal-후원-00457C?style=for-the-badge&logo=paypal&logoColor=white" alt="PayPal"></a>
</p>

도움이 되셨다면 저장소 오른쪽 위 ⭐ Star도 한 번 눌러 주세요.

## 라이선스

GPL-3.0-or-later. KeePassXC의 알고리즘을 옮긴 부분이 있어 같은 조건을 따릅니다. 사용한 외부 작업과 출처는 [NOTICE](NOTICE)에 있습니다.

<details>
<summary>English summary</summary>

HA Secure KeyPass is a self-hosted password manager for Home Assistant.
Vaults are standard KDBX 4 files that Home Assistant stores **encrypted
only**; they are decrypted in the Chrome extension and in a sandboxed panel
frame, never on the server. It covers KeePassXC-level data management, a
Chrome extension with page integration and quick unlock, reports with a
breach check, a read-only dashboard card, opt-in statistics sensors and
services, 10 languages and keyboard, screen reader and contrast support. It
needs Home Assistant 2026.10.0 or later, reached over HTTPS. No external
audit yet: keep a copy of important vaults.
The full English README is [README.en.md](README.en.md); the threat model and
known limits are in [SECURITY.md](SECURITY.md).

</details>

<!-- ai-policy:start -->
## 🛡️ AI 사용 및 서버 보호 정책

재사용 조건은 [LICENSE](LICENSE)(GPL-3.0-or-later)뿐이고, 아래는 라이선스에 더하는 조건이 아니라 저작자의 부탁입니다.
이 코드를 AI 도구로 수집·학습·재작성할 때, 외부 서비스를 호출하는 부분의 요청 간격·대기·쿨다운 같은 **서버 보호 로직**은 일부만 가져가거나 재작성하더라도 그대로 두어 주시기를 부탁드립니다. 타사 서버에 부담을 주지 않기 위해서입니다.
AI 코딩 도구와 에이전트를 위한 자세한 안내는 [AGENTS.md](AGENTS.md)에 있습니다.
<!-- ai-policy:end -->
