# HA Secure KeyPass — 개발 계획서

> Home Assistant에 비밀번호 금고를 두고, 크롬 확장프로그램으로 불러와 입력·저장하는 자체 호스팅 비밀번호 관리자.
>
> - 작성일: 2026-12-01 · 계획: Fable 5.2 → 구현: Opus 5.5
> - 참고 코드(로컬 사본): `ha-webauthn-mfa/` (v1.7.2, MIT) · `keepassxc/` (GPL-2/3) · `keepassxc-browser/` (1.10.4.1, GPL-3, M0에서 받음)
> - 기능 대응표: [docs/PARITY.md](docs/PARITY.md) · 세션 부트스트랩: [CLAUDE.md](CLAUDE.md)
> - 공통 규칙: `../MASTER_PLAN.md` (보안·후원 메타·무료·코드 스타일·다국어)

---

## 0. 한눈에 보기

| 항목 | 결정 |
|---|---|
| 형태 | HACS 통합(`ha_secure_keypass`) + 크롬 확장프로그램(MV3) + 사이드바 패널 + Lovelace 카드 |
| 금고 형식 | **KDBX 4** 파일 그대로 (KeePassXC·KeePassDX 등에서 바로 열림, 종속 없음) |
| 암호화 위치 | **클라이언트에서만** 암·복호화. Home Assistant는 암호문 저장·동기화·백업만 담당 |
| 패널 보안 | 셸(HA 영역) + **샌드박스 보안 프레임**(평문·키 입력은 프레임 안에서만) |
| 확장프로그램 | 팝업에서 현재 사이트 계정을 골라 입력, 팝업에서 저장. 자동 감지·자동 저장 제안은 선택 권한 |
| 다국어 | 한국어·영어부터, 이후 10개 언어. 패널·확장 모두 실행 중 언어 전환 |
| 서버 의존성 | 파이썬 추가 패키지 0개 (`requirements: []`) |
| 라이선스 | GPL-3.0-or-later (KeePassXC 로직 포팅을 자유롭게 하기 위함, 부록 A-2) |

사용자가 요청한 다섯 가지 흐름과 구현 위치는 §3.3 요구사항 추적표에 있다.

---

## 1. 목적

Home Assistant를 쓰는 개인이 **자기 집 서버에 비밀번호를 암호화해 보관하고, 브라우저에서 한 번의 클릭으로 꺼내 쓰게** 한다.

- 1Password·Bitwarden은 남의 서버에 금고를 둔다. KeePassXC는 로컬 파일이라 여러 기기 동기화를 직접 해결해야 한다. Home Assistant는 이미 집에 24시간 켜져 있고 인증·백업·원격 접속을 갖추고 있어 동기화 서버로 쓰기에 알맞다.
- Home Assistant는 서드파티 통합과 카드가 같은 프로세스·같은 페이지에서 돌아가는 플랫폼이다. 그래서 "서버가 평문을 아는" 구조는 위험하다. 이 프로젝트는 **서버가 평문을 한 번도 보지 않는 구조**를 기본으로 한다.
- 금고가 표준 KDBX 파일이므로 프로젝트가 중단되거나 Home Assistant가 꺼져도 KeePassXC로 파일을 열면 된다.

## 2. 타겟 사용자

- 집에 Home Assistant를 운영하고, 비밀번호를 클라우드 서비스에 맡기고 싶지 않은 사람
- 크롬 계열 브라우저(Chrome, Edge, Brave, Whale)를 주로 쓰는 사람
- 가족 구성원마다 Home Assistant 계정이 있고, 일부 계정(공유기, OTT 등)은 함께 쓰고 싶은 가정
- 이미 KeePass 계열을 쓰고 있어 기존 `.kdbx`를 그대로 옮기고 싶은 사람

## 3. 범위

### 3.1 IN

**v0.1 (M1–M2) — 사용자가 요청한 핵심 흐름**
- 금고 생성·잠금 해제·자동 잠금, 항목 추가·수정·삭제
- 패널 목록: 저장일 · 사이트명 · 사이트 주소 · 계정 아이디 · 비밀번호(마스킹, 보기 버튼)
- 확장프로그램: Home Assistant 로그인 → 잠금 해제 → 현재 사이트 계정 표시 → 입력
- 확장프로그램에서 아이디·비밀번호 저장 → 암호화되어 Home Assistant에 저장
- 한국어·영어, 실행 중 언어 전환

**v0.5 (M3–M5) — KeePassXC 수준 기능과 보안 강화**
- 그룹·태그·휴지통·히스토리·첨부파일·사용자 속성·만료·아이콘
- 비밀번호·패스프레이즈 생성기, TOTP, 전체 검색 문법
- 가져오기(KDBX, CSV, Bitwarden, 1Password, Proton Pass)·내보내기(KDBX, CSV, XML, HTML)
- 확장프로그램 자동 감지·저장 제안·인라인 메뉴·단축키·HTTP 인증
- 패스키·PIN 간편 잠금 해제, 키 파일

**v1.0 (M6–M7) — 리포트·HA 연동·다국어·배포**
- 상태 점검·유출 확인(HIBP)·통계 리포트, Lovelace 카드, 센서·이벤트·서비스
- 10개 언어, 접근성, 문서, HACS 등록 준비

**v1.x (M8–M10)**
- 패스키 저장소(사이트 패스키를 금고에 저장), 가족 공유 금고, 선택 모듈

### 3.2 OUT

| 제외 | 이유 | 대안 |
|---|---|---|
| 서버에서 금고 복호화, 자동화에서 비밀번호 읽기 | 서버가 평문을 알면 이 프로젝트의 보안 전제가 무너진다 | 클라이언트가 계산한 통계만 센서로 공개(선택) |
| Auto-Type(데스크톱 앱에 키 입력) | 브라우저에서 불가능 | 확장프로그램 자동 입력 |
| SSH Agent, FreeDesktop Secret Service | 데스크톱 OS 연동 기능 | SSH 키를 첨부파일로 보관 |
| YubiKey 챌린지-응답(HMAC-SHA1) | 브라우저가 해당 USB 인터페이스 접근을 막는다 | WebAuthn PRF 간편 잠금 해제 |
| Twofish 암호 금고 | kdbxweb 미지원 | 가져올 때 안내 후 KeePassXC에서 ChaCha20/AES로 변환 |
| 모바일 전용 앱 | 범위 초과 | HA Companion 앱의 패널, 또는 KDBX를 KeePassDX로 열기 |
| 유료 서비스·외부 클라우드 | `MASTER_PLAN.md` 무료 원칙 | — |

### 3.3 요구사항 추적표

| # | 사용자 요청 | 구현 | 마일스톤 |
|---|---|---|---|
| R1 | HACS 통합으로 개인 HA에 암호화 저장 | KDBX4 금고를 HA에 암호문으로 보관 | M1 |
| R2 | 크롬 확장프로그램으로 안전하게 불러오기 | HA 인증 + 클라이언트 복호화 | M2 |
| R3 | 대시보드에 저장일·사이트명·주소·아이디·비밀번호(마스킹, 보기 버튼) | 패널 목록 화면, Lovelace 카드 | M1, M6 |
| R4 | 사이트 접속 후 확장 버튼 → 불러와 입력 | 팝업의 현재 사이트 계정 → 입력 | M2 |
| R5 | 확장에서 아이디·비밀번호 저장 → HA에 암호화 저장 | 팝업 저장, 이후 자동 저장 제안 | M2, M4 |
| R6 | 여러 나라에서 쓰도록 언어 변경 | i18n 런타임 + 언어 전환 UI | M1, M7 |
| R7 | 두 참고 프로젝트의 기능을 HA에 맞게 구현 | [docs/PARITY.md](docs/PARITY.md) 전 항목 | M3–M10 |
| R8 | 계획 후 Opus 5.5가 이어서 개발 | [CLAUDE.md](CLAUDE.md), §10 | — |

---

## 4. 아키텍처

### 4.1 구성요소

```
┌──────────────────────────── 브라우저 ────────────────────────────┐
│                                                                  │
│  ① 크롬 확장프로그램 (chrome-extension:// — 가장 신뢰하는 경로)   │
│     팝업 · 옵션 · 서비스워커 · offscreen 금고 엔진 · 콘텐츠 스크립트│
│                                                                  │
│  ② HA 프런트엔드 페이지 (HA origin — 서드파티 카드와 같은 영역)   │
│     ┌ 패널 셸: HA 인증 통신만 담당, 평문 없음                     │
│     └ ③ 보안 프레임 <iframe sandbox>: 복호화·화면 표시·키 입력    │
└───────────────┬──────────────────────────────┬───────────────────┘
                │ 암호문(KDBX)만 오간다          │
                ▼                              ▼
┌──────────────────── Home Assistant (서버) ───────────────────────┐
│  ④ ha_secure_keypass 통합                                         │
│     암호문 저장 · 리비전 관리 · 백업 링 · 기기 레지스트리 · 이벤트 │
│     평문·마스터 비밀번호·파생 키를 받는 API가 없다                 │
└──────────────────────────────────────────────────────────────────┘

공용 코드: packages/core (금고·URL 매칭·생성기·TOTP·리포트·가져오기·동기화·i18n)
           → ①과 ③이 같은 코드를 쓴다
```

### 4.2 핵심 설계 결정

구현 중 아래 결정을 바꾸려면 먼저 사용자에게 확인한다.

**D1. 종단간 암호화 — 서버는 평문을 모른다.**
Home Assistant는 커뮤니티 통합이 같은 파이썬 프로세스에서 돌고, 설정 폴더가 통째로 백업되어 클라우드에 올라가기도 한다. 서버 메모리에 금고 키를 두면 통합 하나가 감염되는 순간 전부 유출된다. 클라이언트에서만 복호화하면 서버·백업이 유출되어도 공격자가 얻는 것은 암호문이다.
- 얻는 것: 서버·백업 유출에 대한 내성, HA가 꺼져도 확장프로그램 캐시로 조회 가능
- 포기하는 것: 서버 측 검색, 자동화에서 비밀 읽기 (§3.2)

**D2. 금고 형식은 KDBX 4 그대로, 라이브러리는 `kdbxweb`.**
직접 암호 포맷을 설계하지 않는다. KDBX4(Argon2 + ChaCha20/AES-256 + HMAC-SHA256)는 검증된 형식이고, KeePassXC의 데이터 모델(그룹·항목·속성·첨부·히스토리·휴지통·태그·TOTP·패스키 속성)이 그대로 들어 있어 "KeePassXC와 동일한 기능" 요구를 데이터 수준에서 충족한다.
- `kdbxweb` 2.1.1(MIT)은 KDBX 3/4/4.1과 Argon2d/Argon2id를 지원한다. Argon2 구현은 호출자가 넣어야 하므로 `hash-wasm`을 `CryptoEngine.setArgon2Impl`에 연결한다.
- 유지보수가 활발하지 않으므로 버전을 고정하고, `packages/core/src/vault/`가 유일한 접점이 되게 감싸서 교체 가능하게 둔다.
- 대가: 변경 시 파일 전체를 다시 올린다. 가정용 규모(수백~수천 항목, 보통 1 MB 미만)에서는 문제없다. 첨부파일이 큰 금고는 크기 제한으로 관리한다.

**D3. 패널은 "셸 + 샌드박스 보안 프레임" 2단 구조.**
HA 프런트엔드에는 HACS 카드 같은 서드파티 JS가 같은 영역에서 실행된다. 같은 영역에 금고를 풀어두면 다른 카드가 메모리를 읽거나 키 입력을 가로챌 수 있다(키보드 이벤트는 섀도 DOM 경계를 넘는다). 그래서 평문과 마스터 비밀번호 입력은 `sandbox="allow-scripts …"`(`allow-same-origin` 없음) iframe 안에서만 다룬다. 브라우저가 출처 격리로 프레임 내부 접근을 막는다. 상세는 §4.7.

**D4. 확장프로그램은 Manifest V3, 금고 엔진은 offscreen document.**
서비스워커에는 `DOMParser`가 없고(KDBX는 XML) 30초 유휴 시 종료된다. offscreen document는 DOM·WASM·WebCrypto가 있고 수명이 서비스워커와 독립적이라, 잠금 해제 상태를 여기에 둔다. 상세는 §4.8. 파이어폭스판(M10)은 offscreen 문서가 없고 MV3 배경이 늘 비지속이라 Manifest V2의 지속 배경 페이지 안 프레임에 같은 엔진을 둔다(2026-12-06 사용자 결정, M10 메모).

**D5. 동기화는 파일 단위 + 리비전 낙관적 잠금 + 클라이언트 병합.**
업로드는 `If-Match: "<기준 리비전>"`을 요구한다. 불일치(412)면 클라이언트가 최신본을 받아 `kdbxweb`의 병합으로 합친 뒤 다시 올린다. 서버가 유일한 중앙 사본이라 `kdbxweb`가 요구하는 "중앙 복제본 하나" 조건과 맞는다. 상세는 §4.6.

**D6. 인증은 Home Assistant 표준 인증을 쓴다.**
확장프로그램은 HA의 OAuth 인가 코드 흐름(`/auth/authorize` → `/auth/token`)으로 로그인한다. 자체 토큰 체계를 만들지 않으므로 HA의 MFA·차단 목록·토큰 해지가 그대로 적용된다. 실패 시 대체 수단은 장기 액세스 토큰 붙여넣기. 상세는 §4.9.

**D7. 패널은 보안 컨텍스트(HTTPS 또는 localhost)에서만 동작한다.**
HTTP에서는 브라우저가 WebCrypto를 주지 않고, 같은 네트워크의 공격자가 페이지에 스크립트를 주입할 수 있다. HTTP로 접속하면 패널은 잠금 해제 화면 대신 안내를 보여준다. 확장프로그램은 내용이 종단간 암호화되어 있으므로 LAN의 HTTP 주소도 허용하되 경고를 띄운다(부록 A-3).

**D8. 서버 의존성 0, 프런트 의존성 최소·버전 고정.**
비밀번호 관리자에서 공급망은 가장 큰 공격면이다. 허용 목록은 부록 C. 목록 밖 패키지를 추가하려면 사용자 승인이 필요하다. M10의 명령줄 도구는 파이썬 표준 라이브러리만 쓰고(복호화는 사용자가 설치한 `keepassxc-cli`), 파이어폭스판 시험은 `web-ext`·`geckodriver` 없이 Node 내장 WebSocket으로 WebDriver BiDi를 쓴다(2026-12-06 사용자 결정, 부록 C 기록).

**D9. 모노레포(npm workspaces) + 공용 `core`.**
패널과 확장프로그램이 URL 매칭·생성기·TOTP·병합 로직을 따로 구현하면 동작이 어긋난다. 한 번 구현하고 한 번 테스트한다.

**D10. 프런트 빌드 산출물은 깃에 넣지 않고 릴리스 zip에 넣는다.**
`hacs.json`의 `zip_release`를 쓴다. CI가 빌드해 `ha_secure_keypass.zip`을 릴리스에 붙인다. 깃에는 검토 가능한 소스만 둔다.

**D11. WebAuthn은 두 곳에 쓴다 — 간편 잠금 해제(PRF)와 패스키 저장소.**
`ha-webauthn-mfa`의 "HA 로그인용 패스키"는 HA 인증 내부(`hass.auth._providers`, 로그인 뷰 교체)를 건드리는 기능이라 금고와 묶지 않는다. 그 통합을 함께 설치해 쓰는 것을 기본으로 하고, 내장은 선택 모듈로 미룬다(부록 A-4, M10). M10에서 내장하지 않기로 정했다(2026-12-06 사용자 결정, M10 메모).

### 4.3 보안 모델

#### 신뢰 수준

| 경로 | 신뢰 근거 | 남는 위험 |
|---|---|---|
| 확장프로그램 | 코드가 스토어/로컬 파일에서 오고 서버가 준 코드를 실행하지 않는다 | 감염된 브라우저·악성 확장, 잠금 해제 중 메모리 |
| 패널(보안 프레임) | 프레임 격리로 같은 페이지의 다른 JS를 차단 | 서버가 프레임 HTML을 변조하면 뚫린다. 가짜 프레임을 띄우는 화면 위조 |
| 서버(HA) | 신뢰하지 않는다 (암호문 보관자) | 가용성(삭제·롤백)은 서버에 달려 있다 → 백업 링, 롤백 감지 |

#### 위협과 대응

| 위협 | 공격자가 얻는 것 | 대응 |
|---|---|---|
| HA 백업·설정 폴더 유출 | KDBX 암호문 → 오프라인 대입 공격 | Argon2id, 마스터 비밀번호 최소 강도 강제, 키 파일(선택) |
| 악성 HA 통합(파이썬) | 암호문·메타데이터, 패널 코드 변조 가능 | 확장프로그램 경로는 영향 없음. 패널의 한계로 문서화 |
| 악성·감염된 프런트엔드 카드 | HA 토큰 | 평문·키 입력은 프레임 안에만 존재 |
| LAN의 네트워크 공격자 | HTTP일 때 토큰·암호문, 패널 JS 주입 | 패널은 HTTPS 필수, 확장은 HTTP 경고 |
| 악성 웹페이지 | 자동 입력 오용, 클릭재킹, 메시지 위조 | 출처 검증, 사용자 동작 기반 입력, 확장 출처 iframe UI |
| HA 토큰 유출 | 암호문 다운로드·덮어쓰기·삭제 | 백업 링, 리비전 감시, 기기 해지 |
| 서버의 이전 버전 제공(롤백) | 삭제한 항목 부활 등 | KDBX HMAC 무결성 + 클라이언트가 본 마지막 리비전과 비교 |
| 분실 기기 | 암호화된 캐시, HA 토큰 | 금고는 마스터 비밀번호 필요, 패널에서 기기 해지 |

#### 불변식 — 테스트로 강제한다

- **I1** 서버 API에는 평문 비밀·마스터 비밀번호·파생 키를 담는 필드가 없다. 금고 본문은 불투명 바이트(KDBX)뿐이다.
- **I2** 프레임 → 셸 메시지에 평문이 없다. 메시지 타입은 허용 목록으로 검사한다. 반대로 셸 → 프레임 명령은 비밀 표시·내보내기를 일으킬 수 없다(그런 동작은 프레임 안의 사용자 조작으로만 시작).
- **I3** 콘텐츠 스크립트는 금고 전체나 다른 출처의 항목을 받지 않는다. 선택한 한 항목의 값만, 입력 시점에, 해당 프레임으로 간다.
- **I4** 입력 대상 출처는 서비스워커가 `sender`(탭·프레임 정보)로 계산한다. 페이지나 콘텐츠 스크립트가 보낸 URL 문자열을 믿지 않는다.
- **I5** 원격 코드·CDN·`eval` 금지. 확장 CSP는 `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
- **I6** 비밀은 로그·진단·이벤트·엔티티 속성에 들어가지 않는다.
- **I7** 암호 프리미티브·포맷을 직접 설계하지 않는다. KDBX4(`kdbxweb`), WebCrypto(AES-GCM, HKDF), `hash-wasm`만 쓴다.
- **I8** 서버는 금고를 덮어쓰기 전에 직전 리비전을 백업한다.
- **I9** 금고의 모든 문자열은 신뢰하지 않는 입력으로 렌더링한다. 텍스트 바인딩만 쓰고 `innerHTML`을 쓰지 않는다.
- **I10** 기본값은 안전한 쪽이다. 페이지 로드 자동 입력 꺼짐, 자동 제출 꺼짐, HTTP 패널 차단.

#### 사용자에게 알릴 한계 (README·SECURITY.md에 명시)

- 마스터 비밀번호를 잊으면 복구할 수 없다. 금고 생성 시 비상 키트(인쇄용)를 안내한다.
- 자바스크립트는 메모리 소거를 보장하지 못한다. 잠금은 참조 제거와 DOM 정리까지의 최선의 노력이다.
- 패널의 보안은 HA 서버가 변조되지 않았다는 전제에 선다. 가장 강한 경로는 확장프로그램이다.

### 4.4 데이터 모델

금고 하나 = KDBX 4 파일 하나. 사용자는 금고를 여러 개 가질 수 있다(M9).

**기본 암호화 설정** (금고 생성 시)
- 암호: ChaCha20 · 압축: gzip · KDF: Argon2id, 메모리 64 MiB, 병렬 2, 반복은 "이 기기에서 약 1초" 벤치마크로 결정(최소 3)
- 마스터 비밀번호 최소 강도: zxcvbn 엔트로피 기준 "양호" 이상(설정으로 조정)

**KeePassXC 호환 규약** — 아래 이름을 그대로 써야 같은 파일이 KeePassXC에서 동일하게 동작한다.

| 용도 | 저장 위치 | 값 |
|---|---|---|
| TOTP | 속성 `otp` | `otpauth://totp/...` URI. 읽기는 `TOTP Seed`+`TOTP Settings`, `TimeOtp-*`도 지원 |
| 추가 URL | 속성 `KP2A_URL`, `KP2A_URL_1`, … | 와일드카드 `*`, `"정확히 일치"` 지원 |
| 브라우저 허용·거부 기억 | 항목 커스텀 데이터 `KeePassXC-Browser Settings` | JSON `{"Allow":[],"Deny":[],"Realm":""}` |
| 브라우저 옵션 | 커스텀 데이터 `BrowserHideEntry`, `BrowserSkipAutoSubmit`, `BrowserOnlyHttpAuth`, `BrowserNotHttpAuth`, 그룹 `BrowserOmitWww`, `BrowserRestrictKey` | `true`/`false` (그룹은 상속) |
| 추가 입력 필드 | 속성 접두사 `KPH: ` | 이름순 |
| 패스키 | 속성 `KPEX_PASSKEY_USERNAME`, `_CREDENTIAL_ID`, `_PRIVATE_KEY_PEM`, `_RELYING_PARTY`, `_USER_HANDLE`, `_FLAG_BE`, `_FLAG_BS`, `_GENERATED_USER_ID` | PEM은 PKCS#8 |
| 리포트 제외 | 커스텀 데이터 `KnownBad`(구형), KDBX 4.1 `QualityCheck` | — |

**이 프로젝트 전용 데이터** — `HASKP_` 접두사 커스텀 데이터에만 쓴다. 다른 KeePass 앱은 무시하고 보존한다.
- DB: `HASKP_SETTINGS`(금고에 따라다니는 설정 JSON), `HASKP_SCHEMA`(버전)
- 항목: `HASKP_TYPE`(항목 유형, M10)
- 확장프로그램 기본 저장 그룹 이름: `HA Secure KeyPass`
- 연결 금고 자동 열기: 루트 아래 `AutoOpen` 그룹, URL `haskp://vault/<vault_id>` (M9)

**목록 화면의 열과 KDBX 필드**

| 화면 열 | KDBX | 비고 |
|---|---|---|
| 저장일 | `Times.CreationTime` | 수정일(`LastModificationTime`) 열도 제공 |
| 사이트명 | `Title` | — |
| 사이트 주소 | `URL` | http/https만 링크로 표시 |
| 계정 아이디 | `UserName` | 같은 사이트의 여러 계정은 "사이트별 묶음" 보기에서 1번·2번 계정으로 표시 |
| 비밀번호 | `Password` | 기본 마스킹. 보기 버튼을 눌러야 표시, 일정 시간 뒤 다시 가림 |

### 4.5 서버 (HA 통합) 설계

`single_config_entry: true`, 런타임 상태는 `entry.runtime_data`(타입 지정 dataclass).

#### 저장소

```
<config>/.storage/ha_secure_keypass                  인덱스(JSON, Store private=True)
<config>/ha_secure_keypass/vaults/<vault_id>/current.kdbx
<config>/ha_secure_keypass/vaults/<vault_id>/backups/<revision>.kdbx
<config>/ha_secure_keypass/trash/<vault_id>/         삭제된 금고 (기본 30일 보관)
```

- 파일 쓰기: 같은 폴더 임시 파일 → `fsync` → `os.replace`, 권한 0600(폴더 0700), 모두 `hass.async_add_executor_job`
- `vault_id`는 `^[0-9a-f]{32}$`만 허용. 사용자 입력을 경로에 직접 붙이지 않는다
- 금고 파일이 보이는 폴더에 있으므로 사용자가 직접 복사해 KeePassXC로 열 수 있다(종속 없음의 근거)
- 인덱스 레코드(금고): `vault_id, owner_user_id, label, color, icon, revision, sha256, size, created_at, updated_at, updated_by{device_id, client}, kdbx{version, cipher, kdf, kdf_memory, kdf_iterations, kdf_parallelism}, credentials_epoch, backups[], members[]`
- `kdbx{}`는 서버가 KDBX **바깥 헤더**(암호화되지 않은 부분)에서 읽는다. 시그니처 `0x9AA2D903 0xB54BFB67`와 버전을 확인해 KDBX가 아닌 업로드를 거부하고, KDF 설정이 약하면 수리 항목을 띄운다
- 백업 보존: 최근 20개 + 하루 1개씩 30일 (옵션으로 조정)
- M1 구현 메모: `backups[]`는 인덱스에 두지 않고 `backups/` 폴더를 기준으로 읽는다(쓰기 도중 멈춰도 목록과 파일이 어긋나지 않는다)

#### HTTP API (`requires_auth = True`, 프레임만 예외)

| 메서드 | 경로 | 동작 |
|---|---|---|
| GET | `/api/ha_secure_keypass/info` | `api_version`, 통합 버전, 최소 클라이언트 버전, 제한값, 기능 플래그 |
| GET | `/api/ha_secure_keypass/vaults` | 내 금고 메타 목록 |
| POST | `/api/ha_secure_keypass/vaults` | 금고 생성. 본문 = KDBX 바이트, 헤더 `X-HASKP-Label`(URL 인코딩), `X-HASKP-SHA256` → 201 |
| GET | `/api/ha_secure_keypass/vaults/{vault_id}/blob` | 다운로드. `ETag: "<revision>"`, `X-HASKP-SHA256`, `Cache-Control: no-store`, `If-None-Match` 지원 |
| PUT | `/api/ha_secure_keypass/vaults/{vault_id}/blob` | 업로드. `If-Match: "<기준 리비전>"` 필수. 불일치 → 412 `{current_revision}` |
| GET | `/api/ha_secure_keypass/vaults/{vault_id}/backups/{revision}/blob` | 백업 다운로드 |
| POST | `/api/ha_secure_keypass/devices` | 기기 등록(이름, 클라이언트 종류·버전). M2: 본문 없이 헤더(`X-HASKP-Device-Name` 등)로 받고 요청의 리프레시 토큰에 묶는다. 같은 토큰이면 갱신(200) |
| GET | `/ha_secure_keypass/frame.html` | 보안 프레임. 인증 없음(공개 코드), CSP + nonce (§4.7) |
| GET | `/ha_secure_keypass/static/*` | 셸·카드 JS |

- 업로드는 스트리밍으로 받고 자체 크기 제한을 적용한다(기본 32 MiB). `request.read()`를 쓰면 HA 기본 본문 제한에 걸린다
- 금고별 `asyncio.Lock`으로 리비전 확인 → 백업 → 교체 → 인덱스 저장 → 이벤트 순서를 보장한다
- 모든 핸들러는 `request["hass_user"].id`로 소유권을 확인한다. 금고 본문은 소유자·구성원만 접근한다
- 오류 코드: `not_found`, `forbidden`, `revision_conflict`, `too_large`, `invalid_kdbx`, `quota_exceeded`, `rate_limited`, `unsupported_api_version`
- 남용 방지: 사용자당 금고 수 제한(기본 10), 쓰기 빈도 제한(분당 60회)

#### WebSocket 명령 (`ha_secure_keypass/…`)

`info` · `vaults/list` · `vaults/update` · `vaults/delete` · `vaults/backups` · `vaults/restore_backup` · `devices/list` · `devices/rename` · `devices/revoke` · `quick_unlock/list|put|delete` · `prefs/get|set` · `stats/report` · `lock_all` · `subscribe`

`subscribe`가 보내는 이벤트: `lock_state`(M5, 첫 이벤트), `vault_updated`, `vault_deleted`, `lock_requested`, `device_revoked`, `prefs_updated`

M1에서 구현: `info`, `vaults/list|update|delete|backups|restore_backup`, `prefs/get|set`, `lock_all`, `subscribe`. M2에서 구현: `devices/list|rename|revoke`, 이벤트 `device_revoked`. `quick_unlock/*`는 M5, `stats/report`는 M6.

#### HA다운 요소

- **설정 흐름**: 확인 1단계. 옵션 흐름에서 금고 최대 크기, 백업 보존, 사이드바 표시·제목·아이콘, 통계 센서 사용
- **사이드바 패널**: `panel_custom.async_register_panel`, `require_admin=False`(사용자마다 자기 금고)
- **엔티티**(기기 1개, 제조사 = 프로젝트 이름, 모델 `Service`, 버전 = 통합 버전): 금고 수(진단). 금고별 리비전·수정 시각·크기·항목 수·취약/재사용/만료 수는 금고 소유자가 "HA에 통계 공개"를 켠 경우에만 만든다(금고 이름이 다른 사용자에게 보이기 때문). M6: 관리자가 옵션의 통계 센서도 켜야 하고, 다음 만료 시각 센서를 더했다
- **이벤트**: `ha_secure_keypass_vault_updated`, `_device_registered`, `_device_revoked` (비밀 없음)
- **서비스**: `lock_all`, `backup_now`, `prune_backups`
- **수리 항목**: HTTPS 미사용, 약한 KDF, 용량 임박, 프런트 파일 누락
- **진단**: 개수·버전만, 금고 내용과 이름은 제외
- 새 기기가 등록되면 관리자에게 알린다(M6: 지속 알림 대신 고칠 흐름이 있는 수리 항목, "아는 브라우저"·"연결 끊기")

> M2 구현 메모: 버스 이벤트 `_device_registered`·`_device_revoked`는 M2에 넣었다(id만). 새 기기 지속 알림은 M6(HA 연동)로 미룬다. 지속 알림은 모든 사용자에게 보이고 커스텀 통합의 `strings.json`에 알림 문구를 번역할 자리가 없어, 수리 항목·센서와 함께 정한다. 그때까지는 패널의 "연결된 브라우저"에서 확인·해지한다(잠금 해제 후 설정 화면).

> M6 구현 메모: 지속 알림 대신 수리 항목으로 했다(관리자에게만 보이고 번역되며 그 자리에서 해지할 수 있다). 자세한 결정은 §6 M6, 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md) §8.

### 4.6 동기화 프로토콜

클라이언트 상태(금고별): `revision_seen`, 암호화된 캐시, `dirty`, `kdbxweb` 로컬 편집 상태

```
pull:   GET /vaults → revision > revision_seen 이면 blob 다운로드
          dirty 아님 → 교체
          dirty      → db.merge(remote) 후 push
push:   bytes = db.save();  PUT blob  If-Match: "revision_seen"
          200 → revision_seen 갱신, dirty 해제, 로컬 편집 상태 제거
          412 → pull(병합) 후 재시도 (최대 3회)
          오프라인 → dirty 유지, 연결 복구 시 재시도
감시:   subscribe 의 vault_updated → pull
        revision < revision_seen → "서버가 이전 버전으로 되돌려졌습니다" 경고 후 사용자가 선택
```

- 다른 기기에서 마스터 비밀번호가 바뀌면(`credentials_epoch` 증가) 최신본이 열리지 않는다. 새 비밀번호를 물어보고, 그동안 로컬 변경은 메모리에 유지한다. 끝내 합칠 수 없으면 `…(충돌 2026-12-01).kdbx`로 내려받게 한다. **변경을 조용히 버리지 않는다**
- 확장프로그램은 최신 암호문을 IndexedDB에 캐시해 HA가 꺼져 있어도 잠금 해제·조회가 된다. 오프라인 편집은 `dirty`로 쌓았다가 복구 시 올린다

> M2 구현 메모: (1) KDBX 시각이 초 단위라 같은 초의 양쪽 변경은 kdbxweb이 가리지 못한다. S6 보완은 "로컬이 이긴다"였는데, 이 기기가 고치지 않은 항목까지 낡은 로컬 값이 이겨 다른 기기의 수정이 히스토리로 밀렸다. `SyncClient`가 이 기기에서 고친 항목 **id**를 기억하고(보관본에도 id만) 실제로 고친 쪽이 이기게 바꿨다. (2) 업로드 도중의 편집이 업로드 완료와 함께 `dirty` 해제되어 올라가지 않던 경쟁 조건을 편집 번호로 고쳤다(패널에도 해당). 둘 다 `packages/core/test/s6-merge.test.ts`. (3) 확장은 편집마다 암호문을 `pending`으로 먼저 저장하고 같은 바이트로 업로드해 KDF를 한 번만 돈다. 상세는 [docs/PROTOCOL.md](docs/PROTOCOL.md) §4–§5.

### 4.7 패널 (셸 + 보안 프레임)

#### 셸 — `packages/shell`

- `ha-secure-keypass-panel` 커스텀 엘리먼트. HA 헤더(`ha-menu-button`, 제목)와 프레임을 그린다
- 하는 일: 암호문 다운로드·업로드(`hass.fetchWithAuth`), WS 호출·구독, 테마 색상·언어·사용자 표시명 전달, HIBP 범위 조회 대행
- `window.isSecureContext`가 아니면 프레임 대신 HTTPS 안내를 그린다
- 프레임은 패널 안에 둔다. 패널을 벗어나면 프레임이 사라지고 금고는 잠긴다(단순하고 안전한 기본값)

```html
<iframe sandbox="allow-scripts allow-downloads allow-modals"
        allow="clipboard-write" referrerpolicy="no-referrer"
        src="/ha_secure_keypass/frame.html?v=<버전>"></iframe>
```

`allow-same-origin`은 **절대 넣지 않는다**. 넣는 순간 격리가 사라진다.

#### 보안 프레임 — `packages/frame`

- 단일 HTML 파일로 빌드한다(스크립트·스타일·WASM 인라인). 출처가 불투명(`null`)이라 하위 리소스 요청이 CORS에 막히기 때문이다. `hash-wasm`은 WASM을 base64로 내장한다
- 빌드 결과의 `<script>`·`<style>` 태그에 자리표시자를 두고, 서버가 응답마다 nonce로 바꿔 다음 헤더와 함께 보낸다

```
Content-Security-Policy: default-src 'none'; script-src 'nonce-<N>' 'wasm-unsafe-eval';
  style-src 'nonce-<N>'; img-src data: blob:; font-src data:; worker-src blob:;
  connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

- `connect-src 'none'`: 프레임은 네트워크에 접근할 수 없다. 프레임 코드에 결함이 있어도 직접 유출 경로가 없다
- `frame-ancestors 'self'`: 다른 사이트가 프레임을 끼워 넣지 못한다
- 저장소가 없다(불투명 출처). 패널은 항상 서버에서 받아 온다

**셸 ↔ 프레임 통신**
1. 프레임이 `parent.postMessage({type:'haskp:ready'}, '*')`
2. 셸이 `event.source === iframe.contentWindow`와 `event.origin === 'null'`을 확인하고 `MessageChannel`을 만들어 포트를 넘긴다(`haskp:init`: 테마·언어·사용자 표시명·금고 메타, 비밀 없음)
3. 이후 모든 통신은 포트로만 한다. 프레임은 첫 `init` 이후의 창 메시지를 무시한다

| 방향 | 메시지 |
|---|---|
| 셸 → 프레임 | `init`(+오프라인 보관본), `blob`, `upload_result`, `event`, `theme_changed`, `language_changed`, `ws_result`, `ping` · M6: `hibp_range_result` |
| 프레임 → 셸 | `ready`, `request_blob`, `upload`(암호문), `create_vault`(암호문), `ws_call`(허용 목록), `open_url`(http/https만, 사용자 클릭 시), `stash_clear`, `pong` · M6: `hibp_range`(SHA-1 앞 5자) |

> M1 구현 메모: `toast`·`title`은 넣지 않았다(알림은 프레임 안에서 그린다. 제목에 항목 이름이 섞이면 I2 위반). HA에 닿지 못한 업로드는 셸이 암호문을 IndexedDB에 보관했다가 다음 잠금 해제 때 병합한다. 메시지 스키마와 검사는 [docs/PROTOCOL.md](docs/PROTOCOL.md) §3.

- 내보내기·첨부 저장·클립보드 복사·인쇄는 프레임 안에서 직접 한다. 평문을 셸로 보내지 않는다
- 파일 선택(가져오기, 키 파일)은 프레임 안의 `<input type="file">`

**화면**
- 잠금 해제(마스터 비밀번호, 키 파일, 금고 선택), 금고 만들기 마법사(이름 → 암호화 설정·벤치마크 → 마스터 비밀번호·강도 → 키 파일(선택) → 비상 키트 인쇄)
- 메인: 왼쪽 그룹·태그·저장된 검색 / 가운데 항목 표(§4.4 열, 정렬, 열 선택, 사이트별 묶음) / 아래 미리보기 / 도구 모음(추가, 수정, 삭제, 복사, 잠금, 생성기, 리포트, 설정, 동기화 상태)
- 항목 편집기: 기본 · 고급(속성, 첨부) · 아이콘 · 브라우저 연동 · TOTP · 패스키 · 히스토리 · 속성 정보
- 생성기, 리포트, 가져오기 마법사, 내보내기, 금고 설정, 앱 설정(언어, 테마, 자동 잠금, 클립보드)
- 자동 잠금: 유휴 15분(기본), 탭 숨김, `lock_requested`, 마스터 키 변경 시

#### Lovelace 카드 (M6)

`custom:ha-secure-keypass-card` — 저장일·사이트명·주소·아이디·비밀번호(마스킹, 보기 버튼) 표. 프레임을 카드 모드로 끼운다. 카드마다 잠금 해제가 필요하다(프레임끼리 상태를 공유하면 키가 HA 영역을 지나가므로 공유하지 않는다). `frontend.add_extra_js_url`로 자동 등록한다.

### 4.8 크롬 확장프로그램

#### 구성

| 부분 | 역할 | 비밀 보유 |
|---|---|---|
| 서비스워커 | 메시지 라우팅, HA API, 동기화 일정(`alarms`), 잠금 타이머(`alarms`, `idle`), 배지, 컨텍스트 메뉴, 단축키 | 없음(일시적) |
| offscreen document | 금고 엔진(`kdbxweb` + Argon2). 잠금 해제된 DB를 메모리에 보유. 클립보드 지우기 | 있음 |
| 팝업 | 잠금 해제, 현재 탭 계정, 검색, 상세, 추가·수정, 생성기, TOTP, 잠금 | 화면 표시분 |
| 옵션 페이지 | 서버 연결, 로그인, 금고 선택, 보안·자동 입력·사이트 규칙·언어 설정 | 없음 |
| 콘텐츠 스크립트(선택 권한) | 폼 감지, 인라인 아이콘, 입력 실행, 제출 감지, 저장 배너 | 입력할 한 항목 |

- offscreen document는 `chrome.runtime` API만 쓸 수 있다. 저장소 접근은 서비스워커를 거친다
- offscreen document가 닫혀 있으면(브라우저 재시작 등) 금고는 잠긴 상태다. "브라우저를 닫을 때까지 유지" 설정이 켜져 있으면 자격 증명 해시를 `chrome.storage.session`(메모리 전용, 신뢰 컨텍스트만 접근)에 두어 조용히 다시 연다

#### 권한 — 2단계

| 단계 | 권한 | 되는 것 |
|---|---|---|
| 1 (기본) | `storage`, `activeTab`, `scripting`, `alarms`, `idle`, `offscreen`, `identity`, `contextMenus`, `clipboardWrite` + HA 출처(선택 호스트 권한) | 툴바 버튼 → 현재 사이트 계정 → 입력. 팝업에서 저장("현재 페이지에서 가져오기"). 검색·복사·생성기·TOTP |
| 2 (사용자가 켬) | 모든 사이트 호스트 권한, `webNavigation`, 선택적으로 `webRequest`+`webRequestAuthProvider` | 폼 자동 감지, 인라인 아이콘·메뉴, 저장·갱신 제안 배너, 배지 숫자, HTTP 인증, 패스키 |

1단계만으로 R4·R5가 된다. 스토어 심사와 사용자 신뢰 양쪽에 유리하므로 2단계는 온보딩에서 설명하고 선택하게 한다.

#### 입력 흐름 (1단계)

1. 사용자가 툴바 버튼을 누른다 → `activeTab` 부여
2. 팝업이 서비스워커에 "현재 탭 계정"을 요청한다. 서비스워커가 `chrome.tabs`로 탭 URL을 읽고(페이지가 준 값이 아니다) 금고 엔진에 매칭을 요청한다
3. 사용자가 계정을 고른다 → `chrome.scripting.executeScript`로 입력 함수를 주입한다
4. 입력 함수는 보이는 필드에만 값을 넣고 `input`/`change` 이벤트를 발생시킨다. 실행 직전에 프레임 출처를 다시 확인한다

#### URL 매칭 — KeePassXC 규칙을 `packages/core/urlmatch`에 구현

- 기준 도메인(공개 접미사 목록, `tldts`)이 같아야 한다. 사이트 호스트가 항목 호스트와 같거나 그 하위 도메인이면 일치
- 항목 URL에 포트가 있으면 포트도 일치해야 한다. 스킴 일치 옵션(기본 켬)
- 추가 URL은 와일드카드(`https://*.example.com`, `/*/path`)와 따옴표 정확 일치를 지원
- 정렬 우선순위: 정확 일치 100 → 쿼리 제외 일치 90 → 상위 경로 85 → 호스트 일치 80(폼 URL은 70) → 하위 도메인 60(폼 50)
- 옵션: 최적 일치만, `www.` 무시(그룹), 만료 항목 제외, 항목 숨김
- 테스트는 `keepassxc/tests/TestBrowser.cpp`·`TestUrlTools.cpp`의 사례를 기준으로 새로 작성한다

> M2 구현 메모
> - 권한: `contextMenus`는 쓰는 기능(M4)이 생길 때 넣는다. 지금 매니페스트는 표의 1단계에서 `contextMenus`를 뺀 8개 + HA 주소 선택 호스트 권한이다. 콘텐츠 스크립트·`web_accessible_resources`·`externally_connectable` 없음
> - offscreen 문서에는 `chrome.runtime` 메시지 기능만 있다(`getURL`·`getManifest`를 부르면 스크립트가 멈춘다). 막 만든 문서는 리스너 등록 전에 메시지를 받을 수 있어 서비스워커가 다시 보낸다. 엔진은 HA REST·WebSocket을 직접 부르고(서비스워커가 액세스 토큰만 넘김), 암호문 캐시는 IndexedDB
> - 입력: 모든 프레임에 비밀 없는 탐색 함수 → 페이지와 같은 출처이고 로그인 칸이 있는 문서 하나 → 그 문서(`documentIds`)에만 값을 넣는다. 다른 출처 iframe은 M4의 확인 절차 전까지 입력하지 않는다
> - "현재 페이지에서 가져오기"는 출처만 저장한다(KeePassXC-Browser `saveDomainOnly` 기본값). 같은 주소·아이디가 있으면 갱신을 묻는다
> - 배지 숫자(사이트 계정 수)는 탭 URL을 늘 읽어야 해서 2단계 권한(M4). M2 배지는 상태 4가지만
> - 국제화 도메인은 지금 항상 퓨니코드(ASCII)로 보인다(안전한 쪽). 단일 문자 체계면 유니코드로 보이는 것은 M7
> - "브라우저를 닫을 때까지 유지"(자격 증명 해시를 `storage.session`)는 간편 잠금 해제와 함께 M5. 지금은 offscreen 문서가 사라지면 잠긴다
> - 클립보드 지우기는 offscreen 문서가 한다. `clipboardRead`가 없어 그사이 다른 것을 복사했어도 덮어쓴다
> - 테스트 빌드(`HASKP_EXT_TEST_HOSTS`)만 호스트 권한을 미리 받고 팝업이 `?tab=`을 받는다. 릴리스 빌드에는 둘 다 없다

#### 2단계 기능 (M4)

- 감지: `autocomplete` 속성, type·name·id·placeholder·label 키워드(언어별 사전: 아이디, 비밀번호, 이메일, 로그인 등), 2단계 로그인, SPA(`MutationObserver`), 열린 섀도 DOM, iframe
- 인라인 UI: 닫힌 섀도 루트의 아이콘, 메뉴는 확장 출처 iframe(`web_accessible_resources`, `use_dynamic_url`). 페이지 DOM에는 최종 입력값만 들어간다
- 클릭재킹 대응: 메뉴가 가려지거나 투명해졌는지 확인하고, 의심되면 팝업으로 유도한다. 다른 출처 iframe에 입력할 때는 그 출처를 보여주고 확인을 받는다
- 저장 제안: 제출 감지 → 서비스워커 메모리(`storage.session`, 60초 만료) → 이동 후 배너(저장 / 갱신 / 이 사이트 안 함 / 닫기)
- 단축키: 아이디+비밀번호 입력, 비밀번호만, TOTP, 생성기, 저장
- 사이트 규칙: 저장 안 함, 입력 안 함, 사용자 지정 필드

#### 그 밖의 보안 규칙

- `externally_connectable`를 선언하지 않는다(웹페이지 → 확장 메시지 차단)
- `chrome.storage.local`: 암호화된 금고 캐시, 설정, HA 토큰. 기본 접근 수준(신뢰 컨텍스트)을 유지한다
- 저장된 URL이 https인데 현재 페이지가 http면 경고한다
- 국제화 도메인은 혼합 문자일 때 퓨니코드로 보여준다
- `chrome.idle`의 `locked` 상태, 유휴 시간, 브라우저 종료 시 잠근다. 클립보드는 기본 10초 뒤 지운다
  - 유휴 시간은 이 컴퓨터에 키보드·마우스 입력이 없은 시간이고 잠자기 시간도 든다(1.2.3부터, 사용자 요청 2026-12-19 "새탭을 열때마다 금고 패스워드를 매번 입력해야되서 너무 사용하기 귀찮아"). 그 전에는 확장을 쓰지 않은 시간이라 다른 탭에서 일하는 동안에도 잠겼다. 자세한 동작은 PROTOCOL §5 "자동 잠금"
  - 잠긴 금고에서는 아이디 칸을 눌러도 계정 메뉴를 열지 않는다(1.2.3부터, 같은 날 "패스워드 입력하는 창을 가려버려서"). 칸 아이콘이 툴바 팝업을 연다

### 4.9 인증과 기기 연결

**기본 — HA OAuth 인가 코드 흐름**
- `client_id = https://<확장 ID>.chromiumapp.org/`, `redirect_uri = https://<확장 ID>.chromiumapp.org/cb` (HA는 리디렉션 URL이 client_id와 호스트·포트가 같으면 허용한다)
- `chrome.identity.launchWebAuthFlow`로 HA 로그인 창을 띄우고, 받은 코드를 `/auth/token`에서 토큰으로 바꾼다. PKCE(S256)를 함께 보낸다
- 액세스 토큰(30분)은 리프레시 토큰으로 갱신한다. REST는 `Authorization: Bearer`, WebSocket은 `auth` 메시지
- 확장 ID가 바뀌지 않도록 개발 빌드 매니페스트에 고정 공개키(`key`)를 넣는다. 개인키(`.pem`)는 커밋하지 않는다

**기기 레지스트리** — KeePassXC의 "브라우저 연결"에 해당
- 로그인 후 `POST /devices`로 이름을 등록한다. 서버는 요청의 리프레시 토큰 ID와 묶어 기록한다
- 패널의 "연결된 브라우저"에서 목록·마지막 접속·이름 변경·해지. 해지는 `hass.auth.async_remove_refresh_token`

**대체 수단**
- 장기 액세스 토큰 붙여넣기(HA 프로필에서 생성)
- 위 둘이 모두 막히면: 패널이 페어링 코드를 보여주고, 통합이 승인한 사용자 명의로 토큰을 발급하는 흐름

**서버 주소**: 내부 주소와 외부 주소를 여러 개 등록하고 순서대로 시도한다. 주소마다 선택 호스트 권한을 요청한다.

> M2 구현 메모: 기기 레지스트리는 `custom_components/ha_secure_keypass/devices.py`(인덱스 Store의 `devices`). 기기는 `POST /devices` 요청의 리프레시 토큰 **id**에 묶이고(토큰 값·id는 응답에 없음), 해지는 `async_remove_refresh_token`이다. 확장은 로그인 직후 `/info`로 통합 설치·API 버전·`min_client_version`을 확인하고, 실패하면 방금 받은 리프레시 토큰을 바로 해지한다. 붙여넣은 장기 토큰의 로그아웃은 자기 기기 `devices/revoke`(그 토큰이 지워진다). 실제 HA 2026.11.3 확인: `scripts/verify-dev-ha-extension.mjs` 13/13.
>
> 실제 크롬 확인(2026-12-02) 뒤 수정: 해지는 `device_revoked`를 먼저 보내고 1초 뒤 토큰을 지운다(HA는 토큰을 지우는 순간 그 WebSocket을 닫고 못 보낸 메시지를 버린다). 확장은 로그인이 어떤 이유로 끝나든 금고를 잠근다 — 금고가 로그인보다 오래 열려 있지 않는다. 실제 HA 확인 19/19(해지 0.12초, HA 프로필에서 토큰 삭제 4.5초 만에 잠김). 상세는 `docs/PROTOCOL.md`·`docs/MANUAL_CHECKS.md` "발견한 문제".

> 참고 코드 주석에 따르면 코어 2026.10부터 로그인 흐름에 PKCE가, 2026.11부터 `verify_client_id`에 요청 출처 인자가 추가됐다. M0 스파이크 S4에서 실제 동작을 확인하고 필요하면 대체 수단을 기본으로 올린다.

### 4.10 간편 잠금 해제 (WebAuthn PRF) — M5

KeePassXC의 Quick Unlock(Windows Hello, Touch ID)에 해당한다. `ha-webauthn-mfa`의 등록·인증 절차와 `origins.py`의 출처 정규화를 참고한다.

- 등록: 패스키 생성 시 `prf` 확장을 요청하고 지원 여부를 확인한다
- 잠금 해제: `navigator.credentials.get()`의 PRF 출력(32바이트) → HKDF-SHA256(salt=`vault_id`, info=`haskp-quick-unlock-v1`) → AES-256-GCM 키 → 저장해 둔 "금고 열쇠 묶음"을 푼다
- 묶음 내용: KDBX 복합 키 구성요소(비밀번호 해시, 키 파일 해시)와 `credentials_epoch`. 마스터 키가 바뀌면 묶음은 폐기된다
- 저장 위치: 확장프로그램은 `chrome.storage.local`, 패널은 서버(`quick_unlock/*`, 불투명 블롭). 인증기 없이는 풀 수 없다
- 서버는 인증 판단을 하지 않으므로 검증 로직과 `webauthn` 패키지가 필요 없다
- **확장프로그램 먼저**. 패널에서는 PRF 출력이 HA 영역(셸)을 지나가므로 경고와 함께 선택 기능으로 제공한다
- HA Companion 앱 웹뷰는 WebAuthn을 지원하지 않는다. 마스터 비밀번호로만 연다
- 보조 수단: PIN 재잠금 해제(브라우저 세션 동안만, 묶음은 `storage.session`, 시도 5회 제한)

### 4.11 다국어 (i18n)

- **원본**: `locales/en.json`. 네임스페이스 키(`common.*`, `unlock.*`, `entry.*`, `generator.*`, `reports.*`, `settings.*`, `ext.popup.*`, `ext.options.*`, `ext.content.*`, `errors.*`)
- **언어**: 한국어·영어(M1부터 완전 지원) → 일본어, 중국어 간체, 독일어, 프랑스어, 스페인어, 포르투갈어, 이탈리아어, 네덜란드어(M7). `ha_secure_space`와 같은 10개
- **전환**: 패널은 "자동(HA 프로필 언어) / 직접 선택", 확장은 "자동(브라우저 언어) / 직접 선택". 새로고침 없이 즉시 적용
- **런타임**: `packages/core/i18n` — `{name}` 치환, `Intl.PluralRules` 복수형, 키 단위 영어 대체, 대체 사슬(`pt-BR` → `pt` → `en`)
- **확장프로그램**: `chrome.i18n`은 실행 중 언어를 바꿀 수 없다. 화면 문자열은 자체 런타임으로 그리고, `_locales/<lang>/messages.json`은 매니페스트 이름·설명용으로만 생성한다
- **HA 백엔드 문자열**(설정 흐름·서비스·엔티티·수리 항목): `strings.json` + `translations/<lang>.json`. hassfest 스키마가 엄격하고 값에 URL을 쓸 수 없다
- **형식**: 날짜·숫자는 `Intl.DateTimeFormat`·`Intl.RelativeTimeFormat`. CSS는 논리 속성(`margin-inline-start`)으로 써서 RTL 언어를 나중에 추가할 수 있게 한다
- **검사**(CI): 언어 간 키 일치, `{name}` 자리표시자 일치, 빈 값 없음. 영어·한국어는 누락 시 실패, 나머지는 경고
- 기계 번역으로 채운 언어는 README에 "커뮤니티 검수 환영"으로 표시한다

---

## 5. 파일 구조

```
ha-secure-keypass/
├── PLAN.md · CLAUDE.md · README.md(한국어) · README.en.md · SECURITY.md · LICENSE
├── hacs.json                       # zip_release, filename, homeassistant 최소 버전
├── package.json                    # npm workspaces
├── tsconfig.base.json · pyproject.toml · requirements_test.txt · Makefile
├── compose.yaml · Caddyfile        # https://ha.test 개발 환경 (참고 프로젝트 방식)
├── custom_components/ha_secure_keypass/
│   ├── __init__.py · manifest.json · const.py · models.py
│   ├── config_flow.py · index_store.py · blob_store.py · kdbx_header.py
│   ├── http_views.py · websocket_api.py · panel.py
│   ├── sensor.py · services.py · services.yaml · repairs.py · diagnostics.py
│   ├── strings.json · icons.json · translations/<lang>.json
│   ├── brand/                      # icon.png, logo.png …
│   └── frontend/                   # 빌드 산출물 (깃 제외): shell.js, card.js, frame.html
├── packages/
│   ├── core/                       # 공용 TS
│   │   └── src/{crypto,vault,urlmatch,search,generator,totp,health,hibp,io,passkeys,sync,i18n,settings}/
│   ├── frame/                      # 보안 프레임 (Lit, 단일 HTML)
│   ├── shell/                      # 패널 셸 + Lovelace 카드 (Lit)
│   └── extension/                  # MV3 (파이어폭스판은 build/가 MV2로, M10)
│       ├── manifest.json · _locales/ · build/
│       └── src/{background,offscreen,popup,options,content,inline,shared}/
├── cli/                            # 명령줄 도구 haskp.py + locales/ (M10, 표준 라이브러리만)
├── locales/<lang>.json             # UI 문자열 원본
├── tests/                          # pytest (통합, 명령줄 도구)
├── e2e/                            # Playwright (확장 + 테스트 페이지, firefox/ BiDi 도우미)
├── docs/                           # PARITY.md · ARCHITECTURE.md · PROTOCOL.md · I18N.md · spikes/
├── scripts/                        # build, i18n-check, gen-locales, release, make-fixtures
├── .github/workflows/              # hassfest · hacs · pytest · lint · js-test · build · release
└── .gitignore                      # ha-webauthn-mfa/, keepassxc/, node_modules/, frontend/, *.pem
```

참고 사본 `ha-webauthn-mfa/`와 `keepassxc/`는 지금 위치에 둔 채 `.gitignore`에 넣는다. 저장소에 올리지 않는다.

---

## 6. 마일스톤

각 마일스톤은 **수락 테스트를 통과해야** 끝난다. 끝날 때마다 `CLAUDE.md`의 "현재 상태"를 갱신한다.

### M0 — 골격과 기술 검증

설계의 가정을 코드로 확인한다. 결과는 `docs/spikes/S<n>.md`에 남긴다(통과/실패, 대체안).

| 스파이크 | 확인할 것 | 실패 시 |
|---|---|---|
| S1 | `kdbxweb` + `hash-wasm` Argon2id로 KDBX4 생성·열기·저장. KeePassXC와 `keepassxc/share/demo.kdbx`로 상호 열기 | 다른 KDBX 라이브러리 검토 |
| S2 | HA 커스텀 패널 안의 샌드박스 단일 파일 프레임: 보안 컨텍스트, WASM, `MessageChannel`, nonce CSP, 다운로드, 클립보드, 파일 선택 | CSP 완화 범위를 사용자와 협의 |
| S3 | MV3 offscreen 금고 엔진: 서비스워커 종료 후 메모리 유지, 메시지 왕복 | 서비스워커 + `xmldom` 폴리필 |
| S4 | 확장 → HA OAuth(`launchWebAuthFlow`), 토큰 갱신, WebSocket 인증 — HA 2026.11.x | 장기 토큰 → 페어링 흐름 |
| S5 | 확장 → HA 통신: LAN HTTP와 HTTPS, 호스트 권한, 로컬 네트워크 접근 정책 | HTTPS 전용으로 제한 |
| S6 | 두 클라이언트 동시 편집 후 `kdbxweb` 병합(추가·수정·삭제·히스토리) | 항목 단위 충돌 해결 UI |

그 밖의 작업
- `git init`, `.gitignore`, LICENSE, 모노레포·타입스크립트·Vite·Vitest·ruff·pytest 설정
- CI: hassfest, HACS 액션, pytest, ruff, JS 테스트·빌드
- `https://ha.test` 개발 환경(`compose.yaml`, `Caddyfile` — 참고 프로젝트 방식)
- `keepassxreboot/keepassxc-browser`를 참고용으로 내려받을지 사용자에게 확인(로컬에 없다)
- 임시 브랜드 아이콘

**수락**: S1–S6 문서와 재현 코드, CI 통과, 빈 통합이 HA에 로드됨.

### M1 — 서버와 패널 MVP (R1, R3, R6)

- 통합: 설정 흐름, 인덱스·블롭 저장소, KDBX 헤더 검사, HTTP API, WS 명령, 패널 등록, 백업 링
- 프레임: 금고 만들기, 잠금 해제, 항목 표(저장일·사이트명·주소·아이디·비밀번호 마스킹과 보기 버튼), 추가·수정·삭제, 복사, 잠금·자동 잠금
- 셸: 통신, 테마·언어 전달, HTTPS 안내
- 동기화 엔진(단일 클라이언트 경로), i18n 런타임, 한국어·영어, 언어 전환

**수락**
- 패널에서 만든 금고 파일을 KeePassXC로 열어 같은 항목이 보인다(반대도)
- pytest: 소유권 격리(다른 사용자 403), `If-Match` 충돌 412, 크기 제한, KDBX 아닌 업로드 거부, 백업 생성·정리
- 불변식 I1·I2·I9 테스트 통과
- HTTP 접속 시 잠금 해제 화면이 나오지 않는다

### M2 — 확장프로그램 MVP (R2, R4, R5)

- 옵션: 서버 주소(여러 개), HA 로그인, 기기 이름, 금고 선택
- 금고 엔진(offscreen), 잠금 해제·자동 잠금, 암호문 캐시, 동기화(충돌 병합 포함)
- 팝업: 현재 탭 계정 → 입력, 검색, 상세·복사, 추가("현재 페이지에서 가져오기"), 기본 생성기, 잠금
- URL 매칭 모듈, 배지·아이콘 상태(미연결 / 로그인 필요 / 잠김 / 준비됨)
- 패널: 연결된 브라우저 목록·해지

**수락**
- e2e: 테스트 로그인 페이지에서 버튼 → 계정 선택 → 입력됨
- e2e: 확장에서 저장한 항목이 패널에 나타나고, 패널에서 고친 값이 확장에 반영됨
- e2e: 두 클라이언트 동시 수정 후 양쪽 변경이 모두 남는다
- HA를 끈 상태에서 확장이 캐시로 잠금 해제·조회한다
- 불변식 I3·I4·I5 테스트 통과, URL 매칭 단위 테스트

### M3 — 데이터 관리 기능 (KeePassXC 대응 I)

- 그룹(중첩)·태그·휴지통·복원·히스토리·복제·이동
- 사용자 속성(보호 표시), 첨부파일(추가·저장·미리보기), 아이콘·파비콘, 만료·색상
- 검색 문법 전체, 저장된 검색, 열 선택·정렬, 미리보기 창, 자리표시자·참조(`{REF:…}`)
- 생성기 전체(비밀번호 문자 종류·제외·유사 문자, 패스프레이즈 EFF 단어 목록·구분자·대소문자)
- TOTP 설정·표시·복사·QR
- 금고 설정: 이름, 기본 사용자명, 휴지통, 히스토리 한도, KDF·암호, 마스터 키 변경, 키 파일
- 백업 목록·복원
- 가져오기: KDBX, CSV(열 매핑 + 크롬·엣지·파이어폭스 프리셋), Bitwarden JSON, 1Password 1PUX, Proton Pass
- 내보내기: KDBX, CSV, XML, HTML(인쇄용)

**수락**: 가져오기·내보내기 형식별 왕복 테스트, 검색·생성기·TOTP 단위 테스트(RFC 6238 벡터), KeePassXC로 만든 금고의 모든 필드가 보존된다.

**구현 메모** (2026-12-03, 사용자 위임으로 결정)
- 그룹을 고르면 하위 그룹의 항목까지 보인다(KeePassXC는 그 그룹만). 휴지통 항목은 휴지통을 골랐을 때만 보인다
- KeePassXC와 기본값이 다른 것: 새 항목 비밀번호 자동 생성 켬, 휴지통 이동 확인 켬. 둘 다 설정에서 끌 수 있다
- 패널 설정(열, 미리보기, 숨김, 더블클릭 복사, 생성기 등)은 HA 사용자별로 서버 `prefs`에 둔다. 비밀이 아닌 값뿐이고, 이름에 비밀처럼 보이는 단어가 든 키는 참·거짓만 받는다
- 새 금고는 KDBX 4.0으로 둔다. 4.1에만 있는 값(그룹 태그, 휴지통에 넣기 전 그룹, 사용자 데이터 수정 시각, 품질 검사 제외)은 4.1 파일에서만 저장된다(kdbxweb 규칙, KeePassXC 2.7이 4.0 파일에 쓰는 것과 같다)
- KDBX 가져오기는 둘 중 하나다: 열린 금고의 새 그룹으로 복사(새 UUID, `{REF:}` 고침, 첨부·사용자 아이콘 포함, 원본 휴지통 제외) 또는 파일을 그대로 별도 금고로 올리기(자기 마스터 키 유지)
- CSV 내보내기는 KeePassXC처럼 휴지통을 뺀다. TOTP 열은 제목·아이디의 자리표시자를 풀어 쓴 otpauth 주소다
- 마스터 키 변경은 지금 키를 다시 확인해야 한다. 새 키로 올린 업로드가 성공할 때까지 받는 쪽은 옛 키로 열어 다른 기기의 변경과 병합한다. 다른 기기는 최신본을 열지 못하면 남은 변경을 보관하고 잠근다(M1·M2 규칙). 서버는 `credentials_epoch`를 올린다
- 강도 표시: zxcvbn 결과에서 무작위 구간(무차별 대입 토큰)은 글자 집합 크기로 다시 센다(zxcvbn-c, KeePassXC 방식). zxcvbn-ts는 한 글자를 10가지로 쳐서 무작위 20자도 "약함"으로 보였다
- 프레임 안의 동적 스타일은 `style` 속성이 아니라 CSSOM(`cssProps` 지시자)으로 넣는다. CSP `style-src 'nonce-…'`가 `style` 속성을 막기 때문이다(Lit `styleMap`도 첫 렌더에서 속성을 쓴다)
- 확장의 키 파일(PARITY A): "이 브라우저에 기억"은 키 파일이 아니라 복합 키에 들어가는 32바이트만 IndexedDB에 둔다. 고른 키 파일로 금고가 열린 뒤에만 저장하고 로그아웃하면 지운다. 팝업 파일 창이 팝업을 닫는 OS를 위해 옵션 페이지에서도 고른다
- kdbxweb은 32바이트 키 파일을 받은 버퍼 그대로 XOR한다. `makeCredentials`·`keyFileKey`는 항상 사본을 넘긴다
- 파비콘: 프레임에는 네트워크가 없어 패널은 그림 파일을 사용자 아이콘으로 넣는다. 탭 파비콘 저장은 M4(확장)
- KeePassXC 2.7.10 CLI로 하는 보존 검사(`packages/core/test/m3-preservation.test.ts`)는 CI `keepassxc-interop` 작업에서 돈다. KeePassXC의 XML 내보내기는 KDBX 4 파일의 첨부 데이터를 빼므로(`Meta/Binaries`는 KDBX 3 전용) 첨부는 `attachment-export`로 파일에 받아 비교한다(`--stdout`은 텍스트 스트림이라 바이트가 바뀐다). `_LAST_MODIFIED`·`KPXC_RANDOM_SLUG`는 KeePassXC가 불러오거나 저장할 때마다 새로 찍는 값이라 비교에서 뺀다(KeePassXC `CustomData::isAutoGenerated`)

### M4 — 확장프로그램 고급 기능 (KeePassXC-Browser 대응)

- 2단계 권한 온보딩, 폼 감지, 인라인 아이콘·메뉴, 저장·갱신 제안 배너
- TOTP 입력, 페이지 내 생성기, 컨텍스트 메뉴, 단축키
- 사용자 지정 로그인 필드, 사이트 규칙, 항목·그룹 브라우저 옵션, 추가 URL
- HTTP 기본 인증, 항목 접근 확인(허용·거부 기억, 선택), 최적 일치만

**수락**: 대표 로그인 유형 e2e(단일 폼, 2단계, SPA, iframe, 섀도 DOM), 클릭재킹 시나리오 테스트, 다른 출처 iframe 확인 절차.

**구현 메모** (2026-12-03, 사용자 위임으로 결정)
- 2단계는 "모든 사이트" 선택 호스트 권한(`http://*/*`·`https://*/*`) 하나다. 켜져 있으면 콘텐츠 스크립트를 실행 중에 등록하고(`registerContentScripts`, 모든 프레임), 꺼지면 지운다. 매니페스트에는 콘텐츠 스크립트가 없다. 표에 있던 `webNavigation`은 쓰지 않는다(새 페이지의 스크립트가 서비스워커에 물어 저장 제안을 이어 받는다). HTTP 인증(`webRequest`·`webRequestAuthProvider`)과 크롬 비밀번호 저장 끄기(`privacy`)는 각자 켤 때 따로 묻는 선택 권한이다. 1단계 기본 권한에 `contextMenus`를 더했다(오른쪽 클릭·단축키는 activeTab으로 1단계에서도 된다)
- 콘텐츠 스크립트가 생겼으므로 `chrome.storage.local`·`session`의 접근 수준을 시작할 때 신뢰 컨텍스트로 고정한다(로컬 저장소는 원래 콘텐츠 스크립트도 읽을 수 있다). 콘텐츠 스크립트는 계정 수와 설정만 받고, 목록은 확장 출처 iframe인 메뉴에만 간다(I3). 값은 고른 한 항목의 것만 메뉴를 연 한 문서(`documentId`)로 간다
- 메뉴·저장 제안 막대: `web_accessible_resources`에 그 두 페이지와 번들만, `use_dynamic_url`. 페이지 DOM에는 닫힌 섀도 루트의 호스트 요소만 있다
- 클릭재킹: 메뉴·막대는 IntersectionObserver v2로 0.4초 이상 완전히 보일 때만 누름을 받는다(가림·투명·변형이면 거부하고 툴바를 안내). 그래서 프레임은 자기 iframe 안에 다 들어가게 크기를 맞춘다. 페이지가 칸을 바꾼 직후 남은 아이콘이 다른 칸 위에 그려져 있을 수 있어(실제로 2단계 로그인에서 재현), 아이콘은 그 칸이 보일 때만 반응하고 페이지가 바뀌면 바로 다시 놓인다
- 다른 출처 iframe: 계정은 그 프레임 주소로 찾고(부모 페이지가 아니라), 출처를 보여 준 뒤 한 번 더 누르게 한다(사이트 규칙으로 생략 가능)
- 저장 제안: 보낸 값은 `storage.session`(메모리)에 탭별로 60초·페이지 이동 3번(KeePassXC-Browser `redirectAllowance`). 1단계 아이디는 같은 출처의 비밀번호 단계와 합친다. 비밀번호가 같은지 비교는 엔진 안에서만. "이 사이트 안 함"은 KeePassXC-Browser처럼 일반 무시 규칙(아이콘·메뉴·막대 없음, 툴바 입력은 됨)
- 접근 확인은 기본 꺼짐(KeePassXC 기본값은 묻기지만, 이 확장은 사용자가 메뉴에서 직접 고를 때만 값을 내보낸다). 켜면 KeePassXC와 같은 `KeePassXC-Browser Settings` JSON에 기억하고, 꺼져 있어도 Deny 목록은 따른다
- 자동 입력·자동 제출·HTTP 자동 전송·TOTP 자동 입력은 모두 기본 꺼짐(I10), 같은 출처 프레임에서 계정이 하나일 때만. 사이트 아이콘 저장도 기본 꺼짐(탭 아이콘만, 같은 출처나 `data:`, 쿠키 없이)
- 오른쪽 클릭·단축키: 그 주소의 계정이 하나면 바로 입력(프레임과 주소는 Chrome의 `info.frameId`·`info.frameUrl`), 아니면 툴바 팝업을 연다(`chrome.action.openPopup`)
- 패널: 항목 편집에 "브라우저" 탭(숨김·자동 제출 건너뛰기·HTTP 인증 전용·제외, 추가 주소 = `KP2A_URL*` 속성), 그룹 편집에 상속·켬·끔 다섯 가지(+`www.` 무시). 키 제한(`BrowserRestrictKey`)은 M9로 미룬다
- 테스트 빌드 환경 변수: `HASKP_EXT_PAGE_HOSTS`(그 주소들을 "모든 사이트"로 봄, 2단계 시험), `HASKP_EXT_TEST_PERMISSIONS`(선택 권한을 미리 줌, HTTP 인증 시험). 정식 빌드에는 없다
- 아이콘이 닫힌 섀도 루트에 있어 Playwright가 찾지 못하므로 e2e는 그려진 위치(칸 오른쪽)를 사람처럼 누른다. 메뉴·막대는 `page.frames()`에서 찾는다

### M5 — 보안 강화와 간편 잠금 해제

- WebAuthn PRF 간편 잠금 해제(확장 → 패널 선택 기능), PIN 재잠금 해제
- 롤백 감지, 수리 항목, `lock_all` 서비스, 비상 키트
- 보안 점검: 불변식 전체 테스트, 메시지 스키마 퍼징, 의존성 감사, `SECURITY.md`

**수락**: 불변식 I1–I10 자동 테스트, 마스터 키 변경 시 간편 잠금 묶음 폐기 확인.

**구현 메모** (2026-12-03, 사용자 위임으로 결정)
- 묶음은 `packages/core/src/quickunlock/`: 복합 키 구성요소(마스터 비밀번호의 SHA-256, 키 파일의 32바이트)를 AES-256-GCM으로 봉한다. 키는 PRF 출력 → HKDF-SHA256(salt = `vault_id`, info = `haskp-quick-unlock-v1`), 또는 PIN → Argon2id(19 MiB, 2회). 종류·금고·epoch를 AAD로 묶어 다른 금고로 옮기거나 바꿔 붙일 수 없다. 서버는 어설션을 검증하지 않는다(묶음이 열리는지가 판단, `webauthn` 패키지 없음)
- 확장의 묶음은 §4.10의 `chrome.storage.local` 대신 엔진의 IndexedDB(`quick`)에 둔다. 암호문 캐시와 같은 곳이라 로그아웃·금고 삭제·epoch 변경 때 함께 지우고, 확장 출처만 읽는다
- 확장 등록은 옵션 페이지, 잠금 해제는 팝업이 여는 작은 확장 창(`quick-unlock.html`)에서 한다. 팝업은 운영체제 확인 창이 뜨면 포커스를 잃고 닫혀 의식을 끝내지 못한다
- 패널: 샌드박스 프레임(불투명 출처)은 WebAuthn을 부를 수 없어 셸이 의식을 치르고 PRF 출력을 프레임에 넘긴다. I2의 문서화된 예외라 경고(`#quick-warning`)를 보이고 사용자가 고를 때만 쓴다. 묶음은 서버 `quick_unlock/*`(사용자·금고당 10개, 다른 epoch의 `put`은 409). 마스터 키를 바꾸는 업로드가 성공하면 서버가 그 금고의 묶음을 모두 지운다. 확장은 금고 목록의 `credentials_epoch`를 보고 자기 묶음과 PIN을 버린다
- PIN은 확장만 둔다(패널 PIN 없음). 패널은 페이지를 닫으면 상태가 사라지고, PIN 묶음을 서버에 두면 짧은 PIN을 오프라인으로 대입당한다. `chrome.storage.session`(메모리), 5회, `lock_all`·로그아웃·해지·마스터 키 변경 때 지운다
- 롤백 감지: 셸이 HA 출처 localStorage(`haskp:seen:<vault_id>`)에 본 최신 리비전을 둔다(프레임은 잠글 때 모두 잊고 서버는 믿지 않으므로). 그보다 낮은 리비전을 받으면 `blob.seen` → 사용자가 받아들일 때까지(`accept_revision`) 경고한다. 열린 동안 되감기면 업로드를 멈추고 "내 버전 유지 / 서버 버전 사용"을 고르게 한다. 확장은 캐시 리비전과 비교한다. 패널의 백업 되돌리기는 새 리비전이라 경고가 없다
- 비상 키트: 금고 만들기의 마지막 모달(나중에·내려받기·인쇄)과 금고 설정 › 마스터 키. 비밀은 넣지 않는다(손으로 채울 빈칸만). 인쇄는 프레임의 `window.print()`와 인쇄 CSS, 내려받기는 값을 모두 이스케이프한 HTML(CSP `default-src 'none'`)
- 수리 항목 모듈 이름은 `issues.py`다(HA는 `repairs.py`를 고칠 흐름이 있는 플랫폼으로 불러온다). 개수만 넣는다(I6). `lock_all` 서비스는 관리자 전용이고 모든 사용자를 잠근다. WebSocket `lock_all`은 그대로 자기 것만
- "모두 잠그기"는 이벤트만 보내지 않고 인덱스에 센다(서비스는 모든 사용자, WebSocket `lock_all`은 그 사용자. 늘기만 한다). 모든 `subscribe`의 첫 이벤트 `lock_state{lock_seq}`와 `GET /vaults`의 `lock_seq`로, 그 순간 연결돼 있지 않던 패널(HA 프런트엔드가 다시 구독할 때)과 확장(마지막으로 본 값을 IndexedDB에 둔다)도 다시 연결하면 잠근다. 세션 PIN은 정할 때의 횟수에 묶여 금고가 잠긴 동안의 "모두 잠그기"에도 무효가 된다. 처음엔 실시간 이벤트만 보내 오프라인·재연결 중·구독 전인 곳이 놓쳤다(M5 뒤 수정, `docs/PROTOCOL.md` §7)
- 보안 점검: 불변식 점검표(`packages/core/test/invariant-coverage.test.ts`: 불변식마다 테스트 2개 이상, PLAN의 목록과 같은지까지), 소스 검사에 `console.*`(I6)·`Math.random`(I7)·WebCrypto 사용 파일과 알고리즘 허용 목록·암호 라이브러리 금지(I7) 추가, 공급망 테스트(`supply-chain.test.ts`), 서버는 엔티티·진단이 없음(I6)과 간편 잠금 값이 로그에 없음. 메시지 퍼징으로 `toString` 같은 상속된 이름이 메시지 종류 검사를 통과하거나(셸 ↔ 프레임) 예외를 던지던(확장) 문제를 찾아 고쳤다(`Object.hasOwn`)
- e2e의 WebAuthn은 CDP 가상 인증기(`hasPrf: true`)로 한다. RP ID는 도메인이어야 해서 패널 간편 잠금 시험은 `localhost`로 연다(`127.0.0.1`은 안 됨). 크롬은 포커스된 탭에서만 WebAuthn에 답한다(`bringToFront`). 가상 인증기는 사용자 확인을 한 번 실패시키면 계속 실패하므로 "확인 창을 닫음"은 자격 증명을 지워서 확인한다

### M6 — 리포트와 HA 연동

- 리포트: 상태 점검(엔트로피·재사용·만료, KeePassXC 채점 규칙), HIBP(k-익명), 통계, 브라우저 통계
- HA: 통계 센서(선택), 이벤트, 서비스, 진단, 만료 알림 예시 자동화
- Lovelace 카드와 카드 편집기

**수락**: 채점 규칙 단위 테스트, HIBP가 SHA-1 앞 5자만 보내는지 확인, 카드가 대시보드에서 동작.

**구현 메모** (2026-12-04, 사용자 위임으로 결정. 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md) §8)
- 리포트는 `packages/core/src/reports/`에 KeePassXC 규칙 그대로 옮겼다(GPL 출처 표기): 상태 점검(`PasswordHealth`: zxcvbn 엔트로피, 재사용 −15×(n−1)·상한 74, 만료 0점, 30일 안 만료 상한 70·하루 −2, "좋음" 미만만 표시), HIBP(`HibpDownloader`), 통계(`DatabaseStats`, 재사용은 같은 비밀번호의 두 번째 사용부터), 브라우저 통계. "리포트에서 제외"는 KDBX 4.1 `QualityCheck`와 그 전 형식의 사용자 데이터 `KnownBad`를 모두 읽고, 4.0 금고(이 프로젝트의 새 금고)에는 `KnownBad`로 쓴다(KeePassXC가 읽어 옮긴다). 금고 설정 › 유지 관리(쓰지 않는 사용자 아이콘 정리)도 이때 넣었다
- HIBP: 프레임은 네트워크가 없어(CSP `connect-src 'none'`) 셸이 대신 묻는다. 프레임 밖으로 나가는 것은 SHA-1 앞 5자리(`hibp_range`)뿐이고, 셸은 `Add-Padding: true`·쿠키 없음·리퍼러 없음·리디렉션 거부로 묻고 형식이 맞는 줄만 돌려준다. HIBP가 CORS로 `Add-Padding`을 허용하는 것을 실제로 확인했다. 브라우저가 붙이는 `Origin`(HA 주소)은 막을 수 없어 SECURITY.md에 적었다. 사용자가 누를 때만 묻고 무료·무인증이다(§7)
- 통계 센서는 두 사람이 켜야 생긴다: 관리자 옵션 `stats_sensors`(기본 꺼짐, I10)와 소유자의 금고별 `publish_stats`. §4.5는 소유자의 선택만 적었지만 엔티티·기기 이름은 모든 HA 사용자가 보고 기록(history)에 남으므로 관리자도 동의하게 했다. 공개한 금고마다 금고 이름의 기기 하나(`via_device_id` = 통합 기기), 상태 속성 없음. 다음 만료(시각 센서)를 더해 만료 알림을 시간 트리거로 만들 수 있게 했다(README 예시)
- 통계는 서버가 계산할 수 없어(I1) 패널이 금고를 연 뒤 개수와 다음 만료만 보낸다(`stats/report`). 카드(읽기 전용)와 확장은 보내지 않는다. 상태 점검과 같은 계산(모든 비밀번호에 zxcvbn)이라 패널을 열 때 한 번이면 충분하고, 확장에서 저장한 변경은 다음에 패널을 열 때 반영된다. 서버는 확인할 수 있는 것만 확인한다(소유자·공개 중, 서버에 있는 리비전, 개수 ≤ 항목 수, 정수 범위, 시간대가 있는 시각). 오래된 리비전의 보고는 무시하고, 저장한 통계는 API 응답(`public()`)에 넣지 않는다
- 새 브라우저 알림은 §4.5의 지속 알림 대신 고칠 흐름이 있는 수리 항목(`new_device_<id>`)이다. 지속 알림은 모든 사용자에게 보이고 번역할 자리가 없다. HA는 이슈를 저장하고 진단 내려받기에 넣으므로 이름은 저장하지 않고 관리자가 열 때 읽는다(Markdown 이스케이프). 다시 불러와도 남고, 브라우저가 해지·로그아웃되면 사라지며, 통합을 지우면 모두 지운다. 고칠 흐름은 `repairs.py`, M5의 고칠 흐름 없는 항목은 그대로 `issues.py`
- 서비스 `backup_now`(모든 금고의 현재 리비전을 백업 링에 넣고 보존 규칙 적용)·`prune_backups`(지금 옵션으로 정리)는 관리자 전용이고 응답(`{vaults}`·`{removed}`)을 고를 수 있다. 진단은 버전·옵션(사람이 쓴 사이드바 제목 제외)·개수만
- 카드: `frontend.add_extra_js_url`(내용 해시 `?v=`)로 모든 페이지에 싣고 `window.customCards`에 올린다. 같은 프레임을 카드 모드로 열어 카드마다 잠금을 해제한다(§4.7). 읽기 전용은 셸의 허용 목록(`card-policy.ts`)과 프레임 양쪽에서 지킨다. 설정은 제목과 금고 id뿐이고, 편집기는 내 금고 목록에서 고른다
- 옵션을 바꾸면 HA가 설정 항목을 다시 불러온다. 이때 패널 등록이 잠깐 사라져 열린 패널이 기본 대시보드로 튕기고(금고가 닫힌다), 설정 항목마다 만들던 구독 허브 때문에 다시 불러온 뒤의 실시간 이벤트(`lock_requested` 포함)가 열린 패널·확장에 닿지 않았다. 실제 HA에서 통계 센서 옵션을 켜다 발견했다. 패널·카드 등록은 HA 실행 단위로 관리해 다시 불러오는 동안 그대로 두고(바뀐 값만 그 자리에서 바꿔 끼움, 계속 언로드되면 10초 뒤 해제, 통합을 지우면 바로), 구독 허브도 실행에 하나만 둔다. 실제 HA 확인 `m6_options_change_keeps_panel_open`이 이 경로를 지킨다
- e2e의 HIBP는 `page.route`로 가짜 범위(덧붙인 줄 포함)를 주고 요청을 모두 검사한다(접두사만, `Add-Padding`, 쿠키·리퍼러 없음, 해시 뒷부분·비밀번호 없음). 실제 HIBP는 실제 HA 확인에서 묻는다. 프레임은 업로드를 300 ms 모아서 하므로 리비전을 세는 시험은 저장마다 업로드를 기다린다

### M7 — 다국어·접근성·문서·배포 준비

- 10개 언어, 번역 완전성 검사, 키보드 조작·ARIA·명암비
- README(한국어 본문 + 영어), 설치·보안 모델·FAQ 문서, 화면 캡처
- HACS 기본 저장소 등록 요건 점검, 브랜드 이미지, 확장 스토어 패키지·개인정보 처리방침 초안

**수락**: hassfest·HACS 액션 통과, 릴리스 zip으로 깨끗한 HA에 설치 가능, 발행 전 점검(§7) 0건.

**구현 메모** (2026-12-05, 사용자 위임으로 결정)
- 언어: 한국어·영어 외에 일본어, 중국어(간체), 독일어, 프랑스어, 스페인어, 포르투갈어(HA는 `pt`·`pt-BR`, 확장은 `pt_PT`·`pt_BR`), 이탈리아어, 네덜란드어. 패널·카드·확장(`locales/`)과 설정 흐름·서비스·수리 항목(`translations/`)이 같은 키를 쓰고, 검사는 키·자리표시자·복수형(`Intl.PluralRules`)까지 본다(`packages/core/test/i18n.test.ts`, `tests/test_manifest_translations.py`). 한국어·영어 외는 기계 번역에서 시작했다고 README에 적고 검토를 받는다. 존댓말 "-습니다/-세요", 버튼은 동사. KeePassXC 호환 그룹 이름 "Sync conflicts"는 KeePassXC와 같게 영어로 둔다. 국제화 도메인(IDN)은 표시만 유니코드로, 다른 이름으로 보일 수 있으면(UTS #39 "Highly Restrictive" 밖, 라틴처럼 보이는 키릴·그리스 문자) `xn--` 그대로(`urlmatch/idn.ts`, 일치·저장은 ASCII)
- 명암비: 패널은 HA 테마 색을 그대로 쓰되 WCAG AA(글자 4.5:1, 큰 글자·UI 3:1)에 못 미치면 색상(hue)을 지키며 필요한 만큼만 밝기를 옮긴 팔레트를 만든다(`packages/core/src/contrast.ts`, `packages/frame/src/theme.ts`). 옅은 배경(선택·hover)은 "테마 색을 배경에 n% 섞음" 모델로 계산해 반올림 뒤에도 기준을 넘는지 CSS의 모든 섞음 값을 테스트한다(`packages/frame/test/theme.test.ts`). 확장은 고정 팔레트(밝게: 기본색 `#1860c0`), 시스템·밝게·어둡게와 보통·컴팩트, 모노크롬 툴바 아이콘
- 키보드·ARIA: 탭은 WAI-ARIA 탭 패턴(roving tabindex, 화살표·Home·End), 메뉴 버튼은 열면 첫 항목으로 초점·화살표 이동·Esc로 버튼 복귀, 체크박스 팝업은 펼침 패널(disclosure), 모든 대화 상자에 `aria-labelledby`, 선택 표시는 색만이 아니라 왼쪽 막대와 `aria-current`/`aria-selected`. 사이드바는 `tree` 역할 대신 평범한 중첩 목록(트리 키보드 모델을 다 갖추지 않으면 화면 읽기 프로그램이 오히려 헷갈린다)
- 초점: 네이티브 `<dialog>`는 `showModal()` 순간의 초점으로 돌아가는데, 메뉴 항목 클릭 이벤트의 리스너 사이 microtask에서 Lit이 대화 상자를 먼저 열어 사라질 메뉴 항목이 그 자리가 됐다. 메뉴 선택은 캡처 단계 리스너에서 메뉴를 닫고 메뉴 버튼으로 초점을 옮기고, 대화 상자가 닫힌 뒤 초점이 문서 밖이면 검색 칸으로 보낸다(`vault-view.ts`)
- 접근성 검사는 axe-core를 들이지 않고(부록 C) `e2e/a11y.ts`에 직접 만들었다: 이름·역할·상태, 고유 id, 초점 표시와 순서, 글자·UI 명암비(밝게·어둡게). 패널 모든 화면, 카드, 확장 팝업·옵션·빠른 잠금 해제 창·페이지 메뉴·막대에 돌린다. 라벨로 감싼 투명한 파일 입력은 라벨의 표시를 본다
- 앱 설정(KeePassXC GUI 옵션): `compact`, `hide_when_inactive`(창이 비활성이면 금고 위를 덮는 모달, Esc로 걷히지 않음. 프레임은 자기 포커스만 알아서 셸이 `window_active`로 알려 준다), 설정 파일 내보내기·가져오기(비밀 없음, 서버가 값을 다시 검사). 확장: 테마·밀도·모노크롬 아이콘, 공통 설정 파일(이 브라우저 이름·금고 선택·로그인 제외), 비밀 없는 진단 정보(I6), 옵션의 시작 가이드(5단계, 두 단계 권한 설명, 다 하면 접힘)
- 문서: README(한국어)·`README.en.md`, `docs/INSTALL.md`·`docs/FAQ.md`(한국어 + 영어), `PRIVACY.md`(한·영), `docs/STORE_LISTING.md`(스토어 등록 초안: 단일 목적, 권한별 사유, 데이터 사용 신고), `docs/PUBLISHING.md`(버전·발행 전 점검·릴리스·HACS 기본 저장소·스토어), SECURITY.md 상태 갱신, MANUAL_CHECKS 36–38. 화면은 `scripts/make-screenshots.mjs`(패널·카드)와 확장 e2e의 `HASKP_SCREENSHOTS`(팝업·계정 메뉴)로 합성 데이터에서 찍는다. 후원 이미지는 `../ha_secure_space/images/`에서 복사
- 릴리스: 버전 1.0.0(모든 manifest·package.json 같게, `MIN_CLIENT_VERSION`은 프로토콜이 그대로라 0.1.0 유지). `scripts/make-release.mjs`는 의존성 없이 `node:zlib`(`crc32`·`deflateRawSync`)로 zip을 직접 쓴다(정렬, 고정 시각 2026-01-01, 0644. 같은 커밋이면 같은 SHA-256). `fflate`는 `@haskp/core`의 의존성이라 루트 스크립트가 쓰면 선언하지 않은 의존성이 되고, 새 zip 라이브러리는 부록 C를 늘린다. 압축 해제판 확장은 manifest `key`를 지켜 모든 사본의 ID가 같고(업데이트해도 설정·로그인 유지), 스토어판은 `key`만 뺀다. `.github/workflows/release.yml`은 릴리스를 **발행**하면 태그된 코드에서 검사·빌드해 파일 4개를 붙인다(개발자 PC에서 만든 파일을 올리지 않는다)
- 깨끗한 설치 확인: 새 HA 2026.11.3 설정 폴더에 릴리스 zip만 풀어 통합 추가 → `loaded`, `frame.html`·`static/shell.js`·`static/card.js` 200, 다시 시작해도 `loaded`, 두 번째 추가는 `single_instance_allowed`. HA 2026.11의 YAML `http:` 블록은 "확인 대기" 설정이라 UI에서 5분 안에 확인하지 않으면 되돌리고 재시작한다(시험용 포트는 UI 설정이나 기본 포트로)
- 계정 메뉴 높이(릴리스 뒤 다듬기): 300px 고정이던 페이지 계정 메뉴 프레임이 내용 높이에 맞는다(최대 300px, 페이지 창 안). 콘텐츠 스크립트는 받은 계정 수로 높이를 미리 계산해 그 높이로 연다(`shared/menu-frame.ts`의 `MENU_LAYOUT`은 메뉴 CSS가 쓰는 수치라 계정 목록·한 줄 안내는 정확하다). 메뉴 페이지가 그린 뒤 다르게 재면(`ResizeObserver`) `menu.resize` → 서비스워커(받는 곳은 `sender`와 메뉴 세션으로 정한 그 문서) → `menu_resize`로 바꾸고, 위로 열린 메뉴는 다시 놓는다. 미리 계산이 맞는 대부분의 메뉴는 크기를 바꾸지 않고, 바꾸는 메뉴는 새 높이를 묻는 순간부터 프레임이 그 높이가 되고(`resize` 이벤트가 알릴 때까지) 0.6초가 지날 때까지 누름을 받지 않는다(경고 없이). 메뉴 문서는 프레임보다 커지지 않는다(넘치면 목록 스크롤 — 크면 "완전히 보임"이 오지 않는다). 프레임 높이로 페이지가 알 수 있는 것은 목록의 계정 수(5개까지)와 화면 종류뿐이다(제목·아이디는 한 줄, 접근 확인 질문은 늘 300px). 콘텐츠 스크립트가 받는 것은 그대로 계정 수뿐이고 `content.js`에는 설정 기본값 등이 딸려 오지 않게 `menu-frame.ts`가 런타임 import를 하지 않는다. PROTOCOL §6

### M8 — 패스키 저장소

- 페이지의 `navigator.credentials.create/get` 가로채기(MAIN 월드), 동의 화면, 기본 동작으로 넘기기
- ES256·EdDSA·RS256 키 생성과 서명, CBOR, `KPEX_PASSKEY_*` 저장, `.passkey` 가져오기·내보내기, 패스키 리포트

**수락**: 공개 WebAuthn 데모 사이트에서 등록·로그인, KeePassXC가 만든 패스키 항목으로 로그인.

**구현 메모** (2026-12-05, 사용자 위임으로 결정)
- 흐름: 페이지 MAIN 월드 스크립트(`passkeys-page.js`)가 `navigator.credentials.create/get`을 감싸고, 같은 문서의 격리 월드 중계 스크립트(`passkeys-relay.js`)가 요청을 서비스워커로 보낸다. 둘 다 `document_start`, 모든 프레임이고, 2단계 권한과 "패스키" 설정이 함께 켜져 있을 때만 등록한다. 서비스워커는 출처를 `sender`로 계산하고(I4) RP ID·보안 컨텍스트·사이트 규칙을 검사한 뒤 확인 창을 연다. 요청마다 확장 포트 하나(`haskp-passkey`)를 연다: 페이지가 요청을 취소하거나 떠나면 포트가 끊겨 서비스워커가 확인 창을 닫고(`AbortError`), 확장이 업데이트돼 연결할 수 없으면 기본 동작으로 넘긴다. 키 생성과 서명은 금고가 열린 offscreen 엔진이 한다. 개인 키는 엔진 밖으로 나가지 않고, 페이지에는 결과 자격 증명(사이트가 원래 받는 공개 데이터)만 간다(I3)
- 확인 창: 페이지가 덮거나 대신 누를 수 없는 별도 확장 창(`passkey.html`, HTTP 인증·빠른 잠금 해제와 같은 방식). 출처는 서비스워커가 계산한 값을 보이고, RP 이름·사용자 이름은 페이지가 준 값이라 글자로만 그린다(I9). 금고가 잠겨 있으면 창에서 바로 연다(마스터 비밀번호·키 파일·세션 PIN). 창을 닫으면 취소
- 형식은 KeePassXC `BrowserPasskeys`·`PasskeyUtils`·`BrowserCbor`를 옮겼다(GPL 표기, `packages/core/src/passkeys/`): clientDataJSON 직렬화 순서, authData(rpIdHash, 플래그 UP·UV·BE·BS·AT, 서명 횟수 0), `none` 증명, COSE 키(ES256 EC2·RS256 RSA·EdDSA OKP), 서명 대상 `authData ‖ SHA-256(clientDataJSON)`, ES256 서명은 DER. CBOR 인코더·디코더는 직접 만든다(부록 C). 키는 WebCrypto로 만들고 서명한다(I7). 새 키는 PKCS#8 PEM으로 저장하는데 Botan `PEM_encode`와 같이 64자마다 줄을 바꾼다. 읽을 때는 줄바꿈 없는 PEM도 받고, 알고리즘은 PKCS#8 안의 OID로 고른다. 알고리즘은 페이지 목록에서 지원하는 첫 번째, 목록이 비면 ES256. EdDSA는 WebCrypto Ed25519가 있는 크롬에서만 쓰고, 없으면 지원 목록에서 뺀다
- AAGUID는 0 16바이트("none" 증명의 익명 값)다. KeePassXC의 AAGUID를 쓰면 사이트가 "KeePassXC"로 표시하고, 이 확장만의 AAGUID는 사용자를 가려내는 표지가 된다
- 저장은 KeePassXC와 같다: `KPEX_PASSKEY_USERNAME`, `_CREDENTIAL_ID`·`_PRIVATE_KEY_PEM`·`_USER_HANDLE`(보호), `_RELYING_PARTY`, `_FLAG_BE`=`1`, `_FLAG_BS`=`1`, 태그 `Passkey`, 새 항목 제목 `<RP 이름> (Passkey)`, 사용자 이름, URL = 출처. 그룹은 "패스키 기본 그룹" 설정(KeePassXC-Browser `defaultPasskeyGroup`, 로그인 기본 그룹처럼 그룹 id)이고, 비어 있으면 로그인을 저장하는 그룹이다. 확인 창에서 그룹을 바꿀 수 있다. 읽을 때는 StrongBox 호환 `KPEX_PASSKEY_GENERATED_USER_ID`·`KPXC_PASSKEY_USERNAME`을 먼저 보고, BE·BS 속성이 없으면 켠 것으로 본다(KeePassXC와 같음). 같은 RP에 같은 사용자 핸들이 있으면 새 항목과 덮어쓰기 중에 고른다. 휴지통 항목은 쓰지 않는다
- KeePassXC와 일부러 다르게 한 것:
  - 등록 응답의 `getAuthenticatorData()`는 증명 객체 안의 전체 authData를 준다(KeePassXC는 짧은 판을 준다)
  - 확장은 `credProps`(`{rk:true}`)만 지원한다. `uvm`·`prf`는 지원하지 않아 authData에 확장 출력이 없고 ED 플래그는 꺼져 있다
  - `excludeCredentials`에 걸리면 사용자가 확인한 뒤 `InvalidStateError`(명세)를 낸다
  - 다른 출처 iframe은 처리하지 않고 기본 동작으로 넘긴다. 같은 출처인 하위 프레임은 처리한다
  - 관련 출처 요청(WebAuthn L3, KeePassXC-Browser `getPasskeysRelatedOrigins`)은 RP ID가 출처의 등록 가능한 접미사가 아닐 때만 `https://<RP ID>/.well-known/webauthn`을 받아(쿠키·리퍼러·리디렉션 없음, 5초) 명세대로 확인한다(레이블 5개)
- 기본 동작으로 넘기기(`passkeysFallback`, 기본 켬, KeePassXC-Browser와 같음)는 다음 경우 원래 `navigator.credentials`를 부른다. 끄면 `NotAllowedError`를 낸다
  - 이 사이트의 패스키가 없을 때(허용 목록과 맞는 것이 없을 때 포함)
  - 사용자가 확인 창에서 "다른 기기 사용"을 고를 때
  - 확장이 처리할 수 없을 때(로그아웃, 다른 출처 프레임, 지원하지 않는 알고리즘)

  조건부 UI(`mediation: 'conditional'`)는 늘 원래 함수로 넘긴다. 확장이 처리하는 페이지에서 `isConditionalMediationAvailable`은 false, `isUserVerifyingPlatformAuthenticatorAvailable`은 true로 둔다(KeePassXC-Browser와 같음). `getClientCapabilities()`(WebAuthn L3)도 같은 뜻으로 `conditionalCreate`·`conditionalGet`을 false, `passkeyPlatformAuthenticator`·`userVerifyingPlatformAuthenticator`를 true로 덧씌운다(처리 여부는 2초 동안 기억). UV 플래그는 늘 켠다: 마스터 키로 연 금고에서 사용자가 확인 창의 버튼을 눌러야만 서명한다

  확인 창 뒤에 기본 동작으로 넘길 때는 서비스워커가 그 탭에 포커스를 돌려주고, 페이지 스크립트는 문서가 포커스를 받을 때까지(최대 3초) 기다린 뒤 원래 함수를 부른다. 크롬 자체의 패스키 창은 포커스된 문서에서만 열린다
- 설정은 확장에만 있고 설정 파일로 옮길 수 있다:
  - `passkeys`(기본 꺼짐, KeePassXC-Browser와 같음, I10)
  - `passkeysFallback`(기본 켬)
  - `defaultPasskeyGroup`
  - `passkeysAllowLocalhost`(기본 꺼짐, KeePassXC `Browser_AllowLocalhostWithPasskeys`)
  - 사이트 규칙 수준 "패스키 무시"(KeePassXC-Browser `ignorePasskeys`)
- 패널(`.passkey`는 KeePassXC JSON: 키 정렬, 네 칸 들여쓰기, 끝 줄바꿈):
  - 항목 편집기의 패스키 탭: RP·사용자·자격 증명 id·키 종류(PKCS#8에서 읽음)·아이디 없이 로그인 여부·BE·BS. `.passkey`로 가져오기, 바꾸기(묻고), 지우기(묻고), 내보내기(개인 키가 암호화되지 않는다고 경고한 뒤)
  - 이 탭은 저장 전 편집 내용(고급 탭과 같은 속성 목록과 태그)을 고친다. 저장하면 그 목록이 항목의 속성 전체가 되므로 두 탭이 어긋나지 않고, 취소하면 그대로다. 내보내기도 편집 중인 제목·URL을 쓴다. 지우기는 태그 `Passkey`와, M3 Bitwarden 가져오기가 그때 언어로 붙인 패스키 태그도 뗀다
  - 더 보기 › 패스키 가져오기(KeePassXC `PasskeyImportDialog`): KeePassXC는 한 번에 한 파일이지만, 여기서는 여러 개를 zip 하나로 내보내므로 여러 `.passkey` 파일과 그 zip을 한 번에 받는다(zip 안의 `.passkey`만, 파일당 64 KiB, 1000개까지). 파일마다 고른 그룹에 새 항목이 생기고, 그룹을 고르지 않거나 휴지통 안이면 KeePassXC의 `Imported Passkeys` 그룹이다. 읽을 수 있는 파일이 하나면 고른 그룹의 기존 항목에 넣을 수 있다(이전 상태는 히스토리). 읽을 수 없는 파일은 이유와 함께 목록에 남고 건너뛴다. 가져오기 마법사에 `.passkey` 파일을 넣으면 이 창으로 안내한다
  - 리포트 › 패스키(KeePassXC `ReportsWidgetPasskeys`): 개인 키가 있는 휴지통 밖 항목. 만료된 항목은 "만료된 것도 보기"일 때만. 고른 항목 편집, 내보내기(경고 뒤, 하나는 `.passkey`, 여러 개는 zip 하나), 삭제, 여기서 가져오기
  - 카드(읽기 전용)는 가져오지도 내보내지도 않는다. 내보내기는 프레임 안의 내려받기이고 셸 메시지에는 개인 키가 없다(I2)
- 시험:
  - KeePassXC `TestPasskeys` 벡터: 같은 입력이면 같은 증명 객체 바이트, RSA 서명이 같고, EC 서명은 검증된다
  - e2e 신뢰 당사자(`e2e/site-m8.mjs`, 검증은 core와 따로 `node:crypto`로): ES256·EdDSA·RS256 등록과 로그인, 제외 목록, 같은 사용자 덮어쓰기, 취소·창 닫기·페이지 취소, 사이트 규칙, 기본 동작으로 넘기기(CDP 가상 인증기), 잠긴 금고
  - KeePassXC가 쓴 항목: KeePassXC-Browser와 같은 속성으로 항목을 만들어 XML로 넘기고 `keepassxc-cli import`로 KeePassXC가 KDBX를 직접 쓰게 한 뒤(`TestPasskeys`의 EC 키와 자격 증명 id), 그 금고를 확장에서 열어 신뢰 당사자에 로그인한다(BE·BS 플래그까지). keepassxc-cli가 있는 CI에서 돈다(`HASKP_REQUIRE_KEEPASSXC=1`이면 건너뛰지 않는다)
  - 패널 e2e: 편집기 탭(가져오기·내보내기·바꾸기·지우기, 저장된 금고를 열어 KeePassXC 속성과 보호 여부 확인), 가져오기 창(여러 파일, zip, 기존 항목), 리포트 › 패스키(목록, 경고 뒤 zip 내보내기, 삭제), 가져오기 마법사 안내, 새 화면의 접근성 검사
  - 실제 크롬으로 webauthn.io에서 등록하고 로그인한다
- 실제 크롬 확인(2026-12-05, 브랜드 크롬 158 + 개발용 HA 2026.11.3, 공개 데모 `webauthn.io`, 무작위 시험용 아이디, [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 39–41): 패스키 기본 꺼짐·넘기기 기본 켬·localhost 기본 꺼짐, 켜면 두 스크립트 등록. 등록(잠긴 금고를 확인 창에서 열고 이어 감, 사이트 검증 `verified: true`, 운영체제 창 없음), 아이디로 로그인, 아이디 없이 로그인, 제외 목록(사이트가 "previously registered"로 거부) 통과. HA에 올라간 금고를 열어 KeePassXC 모양(보호 속성, BE·BS, 태그, 제목·URL)과 Ed25519 키를 확인했다(webauthn.io는 `[-8, -7, -257]`을 주고 알고리즘 선택이 없어 EdDSA만 실제 사이트로 봤다)
  - 발견: 확인 창의 "새 항목으로" 라디오가 창 너비로 늘어났다. 공용 입력 스타일(`shared/ui.ts`의 `width: 100%`·`min-height`)이 라디오에도 걸렸다. 체크박스·슬라이더처럼 빼고 e2e에 크기 검사를 넣었다. e2e의 접근성 검사는 이름·역할·대비만 보므로 모양 문제는 잡지 못했다
  - 환경: "다른 기기 사용"은 창을 닫고 탭에 포커스를 돌려주지만, 자동화한 크롬에서는 크롬 자체 패스키 창이 뜨지 않고 약 1초 뒤 `NotAllowedError`가 났다. 확장의 패스키를 끄고 같은 요청을 보내도 같아서(Windows 보안 창 없음) 사람 확인(40번)으로 남겼다. 확장은 확인 창을 440×600으로 요청하지만, 이 크롬에서는 드라이버가 준 `--window-size=1280,900` 크기로 열렸다. 그래서 CDP로 440×600에 맞춰 화면을 봤다
  - `chrome.runtime.reload()`는 CDP로 로드한 압축 해제 확장을 꺼진 상태로 남긴다. 고친 빌드는 제거한 뒤 다시 로드했다(시험 방법의 문제, 확장 코드와 무관)
- M8 뒤 고침(2026-12-05): 문서만 바꾼 `c0b220f`의 CI에서 확장 e2e "접근 확인"이 한 번 실패했다("항상 허용"을 눌렀는데 입력되지 않음). 같은 흐름을 반복하니 로컬에서 30번 중 1번 재현됐다.
  - 원인: 메뉴가 접근 확인 질문 높이(300px)를 묻고 서비스워커의 답을 받기 전에 프레임이 이미 그 높이가 되고(`innerHeight`), `resize` 이벤트는 약 30ms 뒤에 왔다. 그 사이 가드가 지난 기준으로 잠깐 "누를 수 있음"이 됐고, 곧 온 이벤트가 0.6초 보류를 시작해 그 틈에 누른 클릭을 경고 없이 거부했다
  - 고침: 프레임 크기가 마지막 `resize` 이벤트 때와 다르면 가드는 누름을 받지 않는다(보류 중, 경고 없음). 이벤트가 오면 0.6초 보류가 시작된다. 단위 시험을 더했다(옛 코드에서 실패). 같은 흐름 60번과 CPU 6배 느리게 30번에서 실패 0번, 이벤트 전 "누를 수 있음" 0번(옛 코드는 60번 중 1번)
  - 바로잡음: M7 메모와 `45b822c`에 적은 "크롬은 보임을 추적하는 프레임의 클릭을 크기가 바뀐 뒤 500ms 동안 버린다"는 확인되지 않았다. Playwright의 Chromium 159(headless)에서 재 보니 프레임 높이만 바뀐 직후(필드 아래 메뉴)에도, 위로 열린 메뉴가 커지며 움직인 직후에도 클릭이 바로 전달됐다. 0.6초 보류는 크롬 때문이 아니라 이 확장의 규칙으로 둔다(크기가 막 바뀐 프레임은 포인터 아래가 방금 바뀌었다. 페이지도 우리 프레임의 크기를 바꿀 수 있다)

### M9 — 여러 금고와 가족 공유

- 사용자당 여러 금고, `AutoOpen` 연결 금고 자동 열기
- 공유 금고: 구성원별 공개키(X25519)로 금고 키를 감싸 서버에 보관, 구성원 관리
- 그룹을 별도 KDBX로 내보내기·가져오기(KeeShare 컨테이너 호환)

**수락**: HA 사용자 A가 만든 공유 금고를 B가 자기 비밀번호만으로 연다. 구성원 제거 후 접근 불가.

**구현 메모** (2026-12-05, 사용자 위임으로 결정)
- 여러 금고: 패널 프레임과 확장은 금고를 여러 개 함께 연다. 잠금은 KeePassXC의 "모든 데이터베이스 잠그기"처럼 늘 함께다
  - 패널: 열린 금고는 탭으로 보인다. 잠금 해제 화면의 "다른 금고 열기"로 하나씩 더 열 수 있고, 만들기 마법사에서 금고 이름을 정한다. 보이지 않는 금고도 서버의 새 리비전과 바뀐 내용을 받는다(다시 보일 때 가져옴). 업로드는 보이는 금고부터, 그다음 바뀐 다른 금고 순서다
  - 확장: 사용자 자신의 금고 하나를 마스터 비밀번호·패스키·세션 PIN으로 열면, 그 금고가 이름 붙인 금고와 (열린 금고 중 하나가 보관 금고면) 공유 금고가 뒤에서 함께 열린다. 새 로그인은 처음 연 금고에 저장한다. 항목 참조는 `<vault id>:<uuid>`다. 공유 금고는 비밀번호·PIN·패스키로 직접 열지 않는다(보관 금고로만 연다). 팝업은 "열린 금고: A · B · 가족 (공유)"를 보이고, 다른 금고의 로그인에는 " · <금고 이름>"을 붙인다
  - "열린 모든 금고에서 찾기"(KeePassXC `Browser_SearchInAllDatabases`)는 KeePassXC와 달리 기본 켬이다. 여기서는 다른 금고가 사용자 자신의 금고를 통해서만 열린다(AutoOpen 항목이나 공유 키). 그래서 사용자가 고른 묶음이다. 옵션에서 끌 수 있다
- 연결 금고(KeePassXC AutoOpen): 루트 아래 `AutoOpen` 그룹의 항목 가운데 URL이 `haskp://vault/<vault_id>`인 것. 비밀번호가 그 금고의 마스터 비밀번호다
  - KeePassXC 규칙을 따른다(`processAutoOpen`). URL·비밀번호·사용자 이름의 자리표시자를 푼다. 비밀번호와 사용자 이름이 모두 없으면 건너뛴다. 사용자 이름은 키 파일 경로라 여기서는 열 수 없다(알림만). `IfDevice`는 컴퓨터 이름이라 브라우저에는 해당하지 않아 손대지 않고 무시한다. KeePassXC의 `kdbx://` 파일 URL은 건너뛴다(반대로 KeePassXC는 `haskp://` 항목에 "파일 없음"을 알린다)
  - 연 금고가 이름 붙인 금고도 차례로 연다(중복 없이). 대상이 공유 금고면 공유 키로 연다. 카드는 하나만 보이고 아무것도 더 열지 않는다
  - 항목 URL의 `haskp://vault/<id>`를 누르면 그 금고로 간다(열려 있으면 보이고, 아니면 잠금 해제 화면에서 고른 상태로)
  - 금고 설정 › 일반에 "이 금고의 주소"(`haskp://vault/<id>`)를 읽기 전용 칸으로 보인다. KeePassXC는 파일을 고르면 되지만 여기서는 금고 id를 볼 곳이 없어 AutoOpen 항목을 만들 수 없었다
- 공유 금고(가족 공유): 평범한 KDBX 4.1 금고다. 마스터 비밀번호는 무작위 32바이트 금고 키의 base64url이다. 금고 키는 사람마다 봉투에 봉해 서버에 둔다. 서버는 봉투를 열지 못하고 비밀번호·파생 키를 받지 않는다(I1)
  - 공유 키: 사용자마다 X25519 키 쌍 하나. 개인 키는 사용자 자신의 공유하지 않은 금고(보관 금고)의 meta 사용자 데이터 `HASKP_IDENTITY`에 있고, 공개 키는 `sharing/identity/set`으로 서버에 둔다. 키 id는 SHA-256("haskp-key-id-v1" ‖ 공개 키)의 앞 8바이트(hex)다. 보관 금고는 공유할 수 없다(서버도 409). 구성원이 금고와 함께 개인 키를 받는 일이 없게 하기 위해서다
  - 봉투: HPKE(RFC 9180) DHKEM(X25519, HKDF-SHA256)·HKDF-SHA256·AES-128-GCM, 인증 모드(보내는 사람 = 소유자 키). info가 금고 id·키 세대(epoch)·받는 사람 id·키 id를 묶는다. 칸은 `key_id`·`sender_key_id`·`sender_public_key`·`epoch`·`enc`·`ct`뿐이다. WebCrypto의 X25519·HMAC-SHA-256·AES-GCM으로 RFC의 구성을 그대로 썼고(새 프리미티브·형식 없음, I7), RFC 9180 부록 A.1 시험 벡터로 단계마다 검사한다
  - 지문: SHA-256("haskp-fingerprint-v1" ‖ 사용자 id ‖ 0 ‖ 공개 키)의 앞 10바이트를 EFF 큰 단어 목록(7776개)의 다섯 단어로 읽는다. 추가하기 전에 서로 단어를 비교하라고 안내한다
  - 서버를 키의 출처로 믿지 않는다: 소유자는 사람을 추가할 때 그 키를 공유 금고 안 `HASKP_SHARE`에 고정하고, 키를 바꿀 때 서버의 새 키가 아니라 고정한 키로 봉한다(서버도 같은 키 id만 받음). 구성원은 처음 연 소유자 키를 자기 보관 금고의 `HASKP_TRUST`에 고정한다(처음 사용 시 신뢰). 소유자 키가 바뀌면 패널이 경고하고, 단어를 비교한 뒤 그 키만 받아들인다. 확장은 바뀐 소유자 키를 받아들이지 않는다(패널에서)
  - 사람 목록의 단어도 서버가 보인 키가 아니라 그 금고가 실제로 쓰는 키에서 만든다. 소유자 자리는 소유자 자신에게는 자기 키, 구성원에게는 받아들인 소유자 키(없으면 봉투의 보낸 사람 키)이고, 구성원 자리는 `HASKP_SHARE`에 고정한 키다. 새 공유 키를 등록한 구성원만 그 새 키의 단어를 보인다(다시 봉하기 전에 비교할 키)
  - 만들기·공유하기: 새 공유 금고는 소유자 브라우저가 id를 정하고(`X-HASKP-Vault-Id`, 봉투가 금고 id를 묶으므로) 소유자 봉투(`X-HASKP-Envelopes`, base64url JSON)와 함께 올린다. 기존 금고를 공유하면 새 금고 키로 다시 암호화된다(마스터 비밀번호·간편 잠금 해제가 더 이상 열지 못한다고 묻고). 보관 금고는 공유할 수 없다
  - 사람 추가(`vaults/members/add`): 소유자가 지금의 금고 키를 그 사람 키로 봉한 봉투 하나를 보낸다. 서버는 그 사람이 등록한 키, 소유자의 지금 키, 지금 세대인지 본다. 구성원은 소유자 말고 10명까지다. 추가된 사람은 `vault_added`를 받는다
  - 제거·탈퇴(`vaults/members/remove`): 서버가 그 자리에서 거부하고(403) 그 사람의 봉투와 그 금고의 간편 잠금 해제 묶음을 지운다. 그 사람은 `vault_deleted`, 나머지는 `vault_updated{meta_only}`를 받는다. `rotation_needed`가 켜지고, 소유자의 패널이 (그 금고가 열려 있으면 곧바로, 아니면 다음에 열 때) 새 금고 키(세대 +1)로 다시 암호화해 `X-HASKP-Credentials-Changed: 1`과 남은 사람의 봉투로 올린다. 서버는 소유자와 지금 구성원에게 정확히 하나씩, 같은 세대, 소유자 키에서 온 봉투만 받는다. 실패하면 다음에 소유자가 열 때 다시 한다. 확장은 키를 바꾸지 않는다(사람 관리처럼 패널의 일. 그동안 확장의 업로드는 옛 키로 올라가지만 빠진 사람은 이미 서버에서 거부된다). 남은 사람의 패널·확장은 최신본이 지금 키로 열리지 않으면 새 봉투로 한 번 다시 연다. 제거된 사람의 클라이언트는 열린 금고를 닫고 캐시를 지운다
  - 구성원도 내용을 바꾼다(모두 읽고 쓴다). 구성원은 금고 키를 바꾸지 못한다(403). 금고 키가 바뀐 뒤의 옛 백업은 되돌릴 수 없다(그 키의 봉투가 없음, `epoch_revision`부터만, 409)
  - 디렉터리(`sharing/directory`): 공유 키를 등록한 활성 사용자의 이름과 공개 키. 등록이 곧 이 목록에 이름을 올리는 것이라고 화면에 적었다. 공유 금고는 간편 잠금 해제를 갖지 않는다. 보관 금고의 패스키가 보관 금고를 열고, 공유 금고는 그 공유 키로 열린다
  - 잠금 해제 화면: 보관 금고가 열려 있으면 비밀번호 없이 연다. 아니면 보관 금고의 비밀번호를 묻고 둘을 함께 연다("공유 키는 “○○”에 있다")
  - `GET /vaults`는 사용자 id와 그 사용자의 공유 키 기록도 준다(확장이 봉투를 열 때 필요). 금고 기록의 `share`는 보는 사람 자신의 봉투만 담는다. 진단은 공유 금고·구성원·공유 키의 수만 센다
  - 열린 동안 접근을 잃은 금고(제거·삭제)에 올리지 못한 변경이 있으면 버리되 알린다(`sync.unsaved_lost`). 조용히 버리지 않는다
- 그룹 컨테이너(KeeShare): 그룹 편집 › 컨테이너에서 그룹을 비밀번호가 있는 별도 KDBX 4로 내보내고, 그 파일을 같은 그룹에 병합한다. KeePassXC `ShareExport`·`ShareImport`·`Merger`(동기화 방식)를 옮겼다(GPL 표기)
  - 내보내기: 그 그룹이 새 금고의 루트가 된다(UUID·히스토리·사용자 아이콘·삭제 기록 유지, 금고 이름 = 그룹 이름). 그룹 밖을 가리키는 참조는 값으로 바꾼다. 휴지통은 내보내지 않는다
  - 가져오기: `.kdbx`와 `.kdbx.share` zip(안의 `container.share.kdbx`, 서명 파일은 KeePassXC처럼 무시). UUID로 금고 어디서든 짝을 찾고, 삭제는 그 뒤에 바뀌지 않은 것에만 적용한다
  - 서명 인증서는 지원하지 않는다(서명 없는 `.kdbx`만 씀). 파일 경로를 지켜보는 자동 동기화도 없다(파일 시스템이 없음). HA 사용자끼리의 공유는 공유 금고로 한다
- 키 제한(`BrowserRestrictKey`, M4에서 미룸): KeePassXC는 KeePassXC-Browser 연결 키 이름을 저장한다. 여기서는 HA가 그 브라우저에 준 id(`devices/list`)를 저장한다. 그룹 편집 › 브라우저 탭에서 연결된 브라우저를 고르고, 하위 그룹은 가장 가까운 그룹의 값을 물려받는다. 확장은 자기 브라우저 id로 페이지 로그인·검색·입력을 거른다. KeePassXC의 명시적 "끔"(빈 값)은 kdbxweb이 빈 사용자 데이터를 저장할 때 버려 지킬 수 없다(물려받기로 읽힌다)
- 시험(합성 데이터만):
  - core: RFC 9180 벡터, 봉투·지문·고정·신뢰 규칙, AutoOpen 규칙, KeeShare 왕복·병합, 키 제한
  - 서버: 소유자·구성원·다른 사용자의 접근(404·403), 봉투 검사, 회전 조건, 이벤트 대상, 재시작 뒤 유지, 로그에 봉투·키가 없음
  - 패널 e2e(`e2e/panel-m9.spec.ts`): 두 사용자가 나란히 연 패널로 수락 시험(만들기·추가·B가 자기 비밀번호만으로 열기·B의 변경이 A에게·제거 → B는 닫히고 403, 새 키는 A에게만, 서버로 간 것에 비밀번호 없음), AutoOpen, KeeShare 내보내기·가져오기, 키 제한
  - 확장 e2e(`e2e/extension-m9.spec.ts`): 세 금고(개인·AutoOpen으로 연결된 업무·다른 사용자의 공유 금고)를 한 번에 열기, 다른 브라우저 전용 그룹 제외, 소유자 키 고정, 소유자 변경 전달, "모든 금고에서 찾기" 끄기, 제거되면 닫히고 403
  - 가짜 HA(`e2e/fake-ha.mjs`)와 패널 하니스는 두 사용자를 흉내 낸다(사용자별 목록·기록·이벤트, 봉투 검사, 다음 브라우저 id 지정)
- 발견:
  - 프레임 안의 모달 대화 상자는 프레임에 고정이라 바깥 페이지를 스크롤하지 않는다. 두 패널을 위아래로 두면 아래 패널의 대화 상자 버튼은 화면 밖이라 누를 수 없었다(e2e는 두 패널을 나란히, 2560×900)
  - 팝업은 금고 목록과 사이트 로그인을 로드 이벤트 뒤에 엔진에 물어 그린다. 바로 읽은 e2e가 전체 실행에서 한 번 빈 금고 목록을 봤고, 연 직후 센 로그인 수는 로컬에서도 25번 중 15번이 0(아직 그리기 전)이었다. CI 실행기에서는 소유자 변경 시험이 20초 동안 한 번도 보지 못해 실패했다(시도마다 목록을 기다리게 고침)
  - CI 실행기에서 M2 확장 해지 시험이 두 번 멈췄다(`5c64fd2`, `62db4a9`): 패널을 새로고침하고 "잠금 해제"를 누른 뒤 금고 화면이 2분 동안 오지 않았다. 처음에는 브라우저 맥락이 먼저 닫혀 Playwright 오류 기록에 화면이 없었고 로컬에서도 재현되지 않아(Windows 10번, CI와 같은 Node 24의 Linux 5번, 그중 8번은 코어 2개) 짐작으로 고치지 않고, 실패한 확장 e2e가 afterAll 전에 페이지마다 응답 여부·화면·모든 프레임의 접근성 스냅샷, 콘솔, 가짜 HA의 최근 요청·WebSocket 메시지(방법·경로·상태·클라이언트·메시지 종류만, 토큰·본문 없음)를 `diagnostics.md`로 남기게 했다(`e2e/diagnostics.ts`, CI는 실패하면 `e2e/test-results`를 올림). 다음 실패의 기록: 프레임은 비밀번호가 채워지고 금고가 고른 잠금 해제 화면, 바쁨·오류 없음, 가짜 HA에는 프레임 시작 요청 뒤 금고 요청이 없음 — 클릭이 샌드박스 프레임(크롬이 별도 프로세스로 돌림)에 닿지 않았다. Playwright는 대상 프레임에 이벤트가 하나도 없으면 클릭을 성공으로 친다(다른 프레임이 덮은 경우를 위해). 키 입력은 포커스된 칸으로 가므로(비밀번호가 들어간 길) 새로 뜬 패널은 Enter로 잠금을 풀고 금고 화면을 그 자리에서 기다린다(`e2e/panel-frame.ts`의 `unlockPanel`). 사람은 프레임이 뜬 순간에 누르지 않고 놓쳐도 다시 누르면 되므로 제품은 바꾸지 않았다
  - Node의 타입 제거만으로는 core 공유 코드를 불러올 수 없다(매개변수 속성). 실제 HA 확장 스크립트는 `--experimental-transform-types`로 스스로 다시 실행하고, 확장자 없는 상대 import를 `.ts`로 푸는 훅을 건다
  - 사람 목록이 처음에는 서버가 보인 공개 키의 단어를 보였다. 그러면 서버가 목록에는 진짜 키를 보이고 봉투는 자기 키로 봉해 줄 때 단어 비교가 통과해 버린다(점검 중 발견. 위처럼 고쳤고, 서버 목록을 바꿔도 단어가 그대로인 시험을 더함)

### M10 — 선택 모듈

HA 로그인 패스키 내장(`webauthn_mfa`가 있으면 비활성 + 수리 항목) · 항목 유형(카드, 신원, 보안 메모, 와이파이)과 해당 자동 입력 · Firefox·Edge 포팅 · 파이썬 CLI

(2026-12-06 사용자 결정 "모두 추천안으로", 네 가지: HA 로그인 패스키는 내장하지 않는다(부록 A-4 그대로, README·INSTALL·FAQ에 ha-webauthn-mfa를 함께 쓰는 법), 파이썬 CLI는 표준 라이브러리만 쓰고 복호화·편집·병합은 `keepassxc-cli`(공유 금고는 다루지 않는다), 파이어폭스는 파이어폭스판만 Manifest V2 + 지속 배경 페이지(페이지 안 계정 메뉴 없이 팝업·오른쪽 클릭·단축키로 입력), 파이어폭스판 시험은 새 패키지 없이 Node 내장 WebSocket + WebDriver BiDi(부록 C 그대로). 아래 메모)

**구현 메모 — 항목 유형** (2026-12-06, 사용자 승인 "M10 시작해". 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md) §12)
- 저장: 종류는 항목 사용자 데이터 `HASKP_TYPE`(§4.4)이고 값은 평범한 속성이다(`card_*`·`identity_*`·`wifi_*`, 카드 번호·보안 코드·PIN·신분증 번호는 보호 값). 로그인은 표시가 없고 모르는 값은 로그인으로 읽는다(이후 버전과 섞여도 잃지 않음). 와이파이는 네트워크 이름·비밀번호·공유기 주소를 표준 칸(`UserName`·`Password`·`URL`)에 둬 KeePassXC에서도 뜻이 통한다. 보안 메모는 `Notes`만이다. 이전 가져오기가 만든 `identity_name`·`identity_address`(합친 값)는 그대로 남는 평범한 속성이다(옮기지 않음)
- 패널: 새 항목에서 종류 고르기, 종류별 편집기(가린 칸·월·연도·브랜드·보안 방식), 사이드바 "종류" 필터, 목록·미리보기의 목록 줄(카드 브랜드와 끝 4자리, 이름, 네트워크 이름). 와이파이 QR은 미리보기 비밀번호 보기가 허용될 때만, 누른 뒤 경고와 함께 보인다(비밀번호가 들어 있다)
- 가져오기: Bitwarden(카드·신원·보안 메모), 1PUX(신용카드 002·보안 메모 003·신원 004·무선 공유기 109), Proton Pass(카드·와이파이·신원·메모)를 종류로 가져온다. 신원의 이름·주소는 나눠 둔다. KeePassXC는 이것들을 일반 속성으로 가져온다(다른 점으로 PARITY에 적음. README 기능 목록은 M8–M10을 릴리스할 때 함께 고친다)
- 확장 입력: 팝업이 페이지(모든 프레임)에 그 종류의 칸이 있을 때만 카드·신원을 "이 페이지 양식에 넣기"로 보이고, 누를 때만 넣는다(I10). 서비스워커가 값 없이 프레임을 먼저 찾고, 그 칸들이 필요로 하는 값만 엔진에 물어, 프레임마다 그 프레임 칸의 값만 넣는다(I3). 출처는 `chrome.tabs`(I4)
  - 다른 출처 프레임: 카드 칸은 결제 대행사 iframe에 있는 일이 많다. 로그인은 다른 출처 프레임에 넣지 않지만, 카드·신원은 출처에 묶인 항목이 아니므로 팝업이 그 사이트 이름을 보이고 사용자가 허용한 뒤에만 그 프레임 칸의 값을 넣는다(I3 해석: 고른 한 항목의 값이, 입력 시점에, 대상 프레임마다 그 칸의 값만 간다). 묻기 전에는 페이지 자신의 칸도 채우지 않는다 출처가 불투명한 프레임(샌드박스·`data:`)은 물을 사이트가 없어 빼고 넣지 않는다
  - 카드는 보안 출처(https, 이 컴퓨터의 http)의 페이지와 보안 컨텍스트 프레임에만 넣는다(새 안전 기본값). 신원은 브라우저 자체 주소 자동 완성처럼 http 페이지에도 넣는다
  - 칸 분류는 `autocomplete`가 먼저, 없으면 이름·라벨의 영어·한국어 낱말이다. 숨김·비활성·읽기 전용 칸은 넣지 않는다(국내 쇼핑몰의 우편번호 찾기 칸은 읽기 전용이라 그대로 남는다)
  - 팝업 상세는 가린 칸을 하나씩 요청해 보인다(상세 응답에는 가린 칸 값이 없음). 카드·신원·메모·와이파이의 추가·수정은 패널에서 한다(팝업 편집기는 로그인만. 팝업을 작게 유지)
- 시험: core `item-types.test.ts`(검색 필터 포함), 확장 `invariants.test.ts`(I3·I4: 값 없는 탐색, 다른 출처 확인, 프레임별 값, http 카드 거부, 탐색 중 이동, 요청 모양), `engine.test.ts`, `fuzz.test.ts`, e2e `panel-m10.spec.ts`, `extension-m10.spec.ts`(결제 페이지·다른 출처 결제 프레임·http 페이지), `fields-m10.spec.ts`(칸 분류기를 실제 크롬에서: 영어·한국어 칸 50여 개와 결합 칸), 실제 HA 2026.11.3 패널 37/37(추가 메뉴의 카드가 디스크 KDBX에 종류·보호 값으로, 목록은 브랜드와 끝 4자리만)·확장 36/36(금고의 카드가 localhost 결제 페이지에 입력, 숨은 칸·주소 칸은 비어 있음)
- 발견:
  - id `ship-address`가 "IP 주소" 제외 규칙(`ip.?address`)에 걸려 배송 주소 칸을 건너뛰었다. 낱말 경계로 고쳤고 같은 꼴의 "postal address"(우편번호 아님), "destination"(나라 아님)도 고쳤다
  - "생년월일"이 "월"·"년"을 품어 생일 칸이 생일 월로 분류됐다
  - `<label>` 하나는 첫 입력만 이름 짓는다. 네 칸으로 나눈 카드 번호는 칸마다 이름(`aria-label`)이 있어야 한다(실제 사이트도 그렇다. 시험 페이지를 고침)
  - id에 "month"가 든 `type=month` 칸이 "월"로 분류돼 그 칸이 받지 않는 `09`를 넣고 넣은 것으로 셌다. 월 입력은 늘 유효기간 전체로 보고, 칸이 받아들인 값만 센다
  - 팝업이 종류 필터를 바꾼 뒤 검색 답이 올 때까지(약 150 ms) 이전 종류의 줄을 보였다. 바꾸는 순간 새 종류의 줄만 남긴다(e2e가 이 틈에 이전 줄을 눌러 찾음)
  - 샌드박스·`data:` 프레임은 `location.origin`이 `null`이라 신원을 넣을 때 팝업이 "null" 사이트를 허용할지 물을 뻔했다(푸시 뒤 점검에서 발견, 그런 프레임은 탐색에서 뺀다)

**구현 메모 — 엣지** (2026-12-06)
- 마이크로소프트 엣지는 크롬과 같은 확장 파일을 쓴다(빌드·manifest 그대로). 엣지 158에 확장을 띄워 확장 e2e 59개가 모두 통과했다(로그인 OAuth `chrome.identity.launchWebAuthFlow`, offscreen 엔진, 패스키 창, HTTP 인증, M10 카드·신원 입력 포함. KeePassXC가 쓴 패스키 항목 시험 1개는 `keepassxc-cli`가 없는 곳에서 건너뜀)
- 시험 브라우저는 `e2e/browser-channel.ts`의 `HASKP_E2E_CHANNEL`(기본 Playwright Chromium, `msedge`면 설치된 엣지)로 고른다. CI 작업 `extension-edge`는 러너 이미지에 깔린 엣지에서 같은 확장 e2e를 돌린다(새 도구 없음, Playwright의 `msedge` 채널)
- 설치 안내·FAQ에 엣지(`edge://extensions` › 개발자 모드 › 압축 해제된 확장 로드)를 적었다. 엣지 애드온 등록은 부록 A-5(사용자 승인)
- 발견: 브랜드 크롬은 `--load-extension`을 받지 않아(실제 크롬 확인을 CDP로 한 이유) e2e는 Playwright Chromium을 쓰지만, 엣지 158은 이 플래그를 받는다

**결정 — HA 로그인 패스키** (2026-12-06, 사용자 결정 "모두 추천안으로")
- 내장하지 않는다. 부록 A-4 기본값대로 ha-webauthn-mfa를 함께 설치해 쓴다. 범위 줄의 "`webauthn_mfa`가 있으면 비활성 + 수리 항목"은 만들지 않는다
- 이유: 참고 사본 ha-webauthn-mfa 1.7.2는 HA 비공개 내부에 기댄다(`hass.auth._providers`에 인증 제공자를 끼우고, aiohttp 라우터의 `_resources`에서 `LoginFlowIndexView`를 바꾼다). 내장하려면 같은 비공개 API와 서버 쪽 WebAuthn 검증(직접 쓴 CBOR·COSE 검증이나 `webauthn==2.8.0`과 그 의존성 — D8·부록 C 변경)이 필요하다. 잘못되면 로그인 우회가 되는 코드가 HA 업데이트마다 깨질 수 있고(D11이 피한 것), 관리되는 통합과 겹치며, 금고 기능과 관계없다
- 문서: INSTALL·FAQ(함께 쓰는 법. 확장 로그인 창에서 패스키 로그인이 안 되면 비밀번호나 장기 액세스 토큰), PARITY M 줄 "A-4에 따라 내장하지 않음", 사람 확인 [MANUAL_CHECKS](docs/MANUAL_CHECKS.md) 61

**구현 메모 — 파이어폭스** (2026-12-06, 사용자 결정. 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md) §13)
- 파이어폭스판만 Manifest V2 + 지속 배경 페이지(D4의 파이어폭스 적용). 파이어폭스에는 offscreen 문서가 없고 MV3 배경은 늘 비지속이라(쉬면 내려가며 잠금이 풀린 상태가 사라진다) 배경 페이지가 서비스워커와 같은 코드와 엔진 프레임(`offscreen.html`)을 함께 띄운다. 비밀을 새 저장소에 두지 않는다. KeePassXC-Browser 1.10.4.1도 크롬 MV3·파이어폭스 MV2로 나눠 낸다
- 같은 소스에서 `build/build-firefox.mjs`가 `dist-firefox`를 만든다(`npm run build`에 포함). manifest는 크롬 manifest에서 바꿔 만들고(`build/firefox.mjs`), shim이 프라미스 `chrome.*`를 `browser.*`에 잇는다. 갈리는 곳은 빌드 상수 `__HASKP_FIREFOX__`뿐이다. gecko id는 고정 GUID(로그인 창의 돌아올 주소가 여기서 나옴), 최소 파이어폭스 153
- 빼는 것: 페이지 연동 전체(파이어폭스에 IntersectionObserver v2가 없어 클릭재킹 가드가 성립하지 않는다. 가드 없는 인라인 메뉴는 만들지 않는다), 패스키 저장소, HTTP 기본 인증, 패스키 간편 잠금 해제(세션 PIN만), 화면 잠금 시 잠금(파이어폭스 `idle`에는 `locked`가 없다. 자동 잠금 시간은 그대로), "칸 다시 찾기"·"칸 직접 고르기". 입력은 팝업·오른쪽 클릭 메뉴·단축키이고 출처 계산·값 전달은 크롬판과 같다(I3·I4). 옵션 페이지는 빠진 기능을 숨기고 그 이유를 안내한다
- 서명(AMO)은 부록 A-5(사용자 승인). 그 전에는 임시 부가 기능으로만 로드된다(다시 시작하면 다시 로드)
- 시험: `packages/extension/test/firefox.test.ts`(manifest 변환·shim·배경 페이지), e2e `e2e/extension.firefox.ts` 8개(시작, 옵션, 로그인 창, 입력, 카드, 클립보드 지우기, 현재 페이지에서 가져오기, 해지 → 잠금). Playwright는 파이어폭스에 확장을 올리지 못하므로 Playwright의 파이어폭스를 직접 띄우고 Node 24 내장 WebSocket으로 WebDriver BiDi `webExtension.install`을 쓴다(`e2e/firefox/bidi.ts`, 새 패키지 없음). CI 작업 `extension-firefox`
- 발견:
  - 파이어폭스 일치 패턴은 포트를 받지 않는다(호스트 권한을 `http://host/*`로)
  - 엔진 프레임의 `execCommand('copy')`는 성공이라고 답하고 아무것도 복사하지 않는다. 파이어폭스판은 Clipboard API로 쓰고 지운다
  - BiDi는 특권 문맥(확장 페이지)에 입력 동작을 보내지 않아 시험은 합성 `click()`을 쓴다. `permissions.request`는 실제 사용자 입력이 있어야 해서 시험은 주소를 설정으로 넣는다(권한 창은 사람 확인 54)
  - 시스템 접근 허용은 `--remote-allow-system-access` 플래그를 받지 않고 환경 변수 `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`로 된다

**구현 메모 — 명령줄 도구** (2026-12-06, 사용자 결정. 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md) §14)
- `cli/haskp.py` 한 파일, 파이썬 3.10 이상 표준 라이브러리만(부록 C 그대로, PyPI 배포 없이 저장소에서 실행). 메시지는 `cli/locales/`의 10개 언어
- 복호화하지 않는다(I7. 파이썬 표준 라이브러리에는 AES·ChaCha20·Argon2가 없다). 금고 암호문을 HA HTTP API로 받아 나만 여는 임시 폴더에 두고 `keepassxc-cli`를 그대로 실행한다. 마스터 비밀번호·키 파일은 keepassxc-cli가 직접 받는다(이 도구도 서버도 보지 않는다)
- 바뀐 파일은 `If-Match`로 올린다. 412면 최신 리비전을 받아 `keepassxc-cli merge`로 합친 뒤 다시(세 번까지), 마스터 키를 바꾼 `db-edit`은 최신 리비전에 다시 한다. 끝내 올리지 못한 사본은 설정 폴더 `kept/`에 남기고 합치는 명령을 알린다(변경을 조용히 버리지 않는다). 서버만 하는 일(목록·내려받기·백업·되돌리기·연결된 브라우저·모두 잠그기)은 마스터 비밀번호 없이. 공유 금고는 거부(봉투를 여는 일은 패널·확장만)
- 인증은 HA 장기 액세스 토큰(`HASKP_TOKEN` 또는 `haskp login`이 저장한 0600 파일). 일반 HTTP는 이 컴퓨터가 아니면 `--allow-http`가 있어야 하고, 리디렉션은 따르지 않는다. WebSocket 명령은 표준 라이브러리로 만든 최소 RFC 6455 클라이언트
- 서버: 알려진 클라이언트에 `cli`. `vaults/restore_backup`에 선택 필드 `client`(새 리비전의 `updated_by`, 기본 `panel`) — 옛 서버는 모르는 필드를 거부하므로 CLI는 `info.features.restore_client`가 있을 때만 보낸다. WS 필드 허용 목록(불변식 시험)에 `client`를 더했다
- 시험: `tests/test_cli.py`(HA 시험 서버에 실제 통합을 띄우고 CLI를 실행. keepassxc-cli 대역 `tests/fake_keepassxc.py`로 412 병합·키 변경·`kept/`·사설 인증 기관 HTTPS·리디렉션·토큰 거부·10개 언어, 응답하지 않는 주소를 건너뛰는 연결, 실제 keepassxc-cli 병합은 CI의 pytest 작업이 `HASKP_REQUIRE_KEEPASSXC=1`로), CI 작업 "CLI on Python 3.10", 실제 HA `scripts/verify-dev-ha-cli.mjs`
- 발견:
  - ruff format이 파이썬 3.14 대상으로 `except (A, B):`를 3.14 전용 문법 `except A, B:`로 바꿨다. `cli/**`만 대상 버전을 py310으로 둔다(`pyproject.toml`)
  - urllib은 리디렉션을 따라가며 다른 호스트에도 `Authorization`을 보낸다. 리디렉션을 거부한다
  - 백업 되돌리기가 누가 해도 `panel`로 기록됐다(위 `client` 필드)
  - Windows의 `getpass`는 표준 입력이 아니라 콘솔을 직접 읽어 `haskp login`은 대화형으로만 쓴다(자동화는 `HASKP_SERVER`·`HASKP_TOKEN`)
  - Windows의 파이썬은 UTF-8 모드가 아니어서 파이프로 받은 출력이 시스템 코드 페이지로 나온다(실제 HA 스크립트는 `-X utf8`)
  - 시험에서 거부한 TLS 핸드셰이크는 시험 서버 쪽 오류로 이벤트 루프에 보고되고, HA 시험 하네스는 그런 오류가 있으면 시험을 실패시킨다(그 실행만 감싼다)
  - 실제 HA 확인에서 명령마다 21초씩 걸렸다(처음 실행은 2분 제한에 걸려 끝나지 않음). 이 PC(Windows + WSL)에서 `localhost`는 `::1`과 `127.0.0.1`로 풀리는데 `::1:8123`은 응답 없이 연결 제한 시간(Windows 21초)까지 간다. 파이썬 `socket.create_connection`은 주소를 하나씩 끝까지 기다리고, 브라우저와 Node는 Happy Eyeballs(RFC 8305)로 다음 주소를 곧 함께 시도해 몰랐다. CLI의 HTTP·WebSocket 연결은 이제 주소 계열을 번갈아 두고 앞 주소가 실패하거나 250ms 안에 연결되지 않으면 다음 주소를 함께 시도해 먼저 된 연결을 쓴다(`connect_tcp`, 늦게 된 연결은 닫음. `info` 21.3초 → 0.5초). `homeassistant.local`에 링크 로컬 IPv6가 붙은 집에서도 같은 일이 생길 수 있다
  - 그 실행에서 실제 HA 스크립트는 `spawnSync`로 도구를 기다리는 동안 이벤트 루프가 멈춰 HA의 WebSocket 하트비트(55초마다 ping, 답은 그 절반 안에)에 답하지 못했고, HA가 연결을 닫자(1006) 답을 기다리던 호출이 끝나지 않아 Node가 정리 없이 끝났다(남은 시험 금고·토큰을 지움). 스크립트는 도구를 비동기로 기다리고, 닫힌 연결의 호출은 바로 실패하며, 정리는 필요하면 새 연결로 한다
  - 첫 CI에서 CLI 시험 6개가 실패했다. HA 코어는 WebSocket 인증 메시지(액세스 토큰 포함)를 디버그로 남기고(M5와 같은 HA 동작), CI의 `pytest -v`가 디버그를 켜며, 시험 서버와 도구가 한 프로세스의 출력을 함께 써서 "도구 출력에 토큰이 없다"(I6) 검사가 HA의 기록을 잡았다. 로컬에서 `-q`로 돌려 놓쳤다(DEVELOPMENT 안내대로 `-v`). CLI 시험은 HA의 WebSocket 기록 로거만 INFO로 두고, 다른 디버그 로그는 그대로 검사한다

**M10 수락** (2026-12-06): pytest 315(+1 CI 전용: 실제 keepassxc-cli 병합), vitest 997(+12 건너뜀), e2e 크롬 111(로컬 108 + CI 전용 3)·엣지 확장 59·파이어폭스판 8, 실제 HA 2026.11.3 패널 37/37·확장 36/36·명령줄 도구 21/21(같은 개발용 HA에서), npm audit 0, 발행 전 점검(§7) 0건. 남은 사람 확인은 [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 49–61. 릴리스(M8–M10, 버전은 아직 1.0.0)·파이어폭스 AMO 서명·엣지 애드온은 사용자 승인 뒤(부록 A-5)

**v1.1.0 릴리스 준비** (2026-12-12): M8–M10은 기능을 더했으므로 부 버전 1.1.0이다. `MIN_CLIENT_VERSION`은 0.1.0 그대로다(명령·필드·`info.features`를 더하기만 했고, 1.0.0 확장은 공유 금고를 열지 못할 뿐 나머지는 전처럼 쓴다). `make-release.mjs`는 `cli/haskp.py`의 `VERSION`도 다른 버전과 같은지 보고, 시험(`tests/test_init.py`, `e2e/extension.spec.ts`)은 manifest에서 버전을 읽는다. 릴리스 파일에 파이어폭스판 zip(`ha-secure-keypass-firefox-<버전>.zip`)을 더해 5개다. 서명 전이라 임시 부가 기능으로 로드하고, AMO에 올릴 때도 같은 파일을 쓴다(부록 A-5). README 기능 목록에 M8–M10을 넣었다. PRIVACY.md는 1.1.0 판이다(패스키를 켰을 때의 `/.well-known/webauthn` 요청, 공유 키·봉투, 파이어폭스판, 명령줄 도구). 태그와 GitHub 릴리스 발행은 사용자 승인 뒤.

**v1.1.0 발행과 스토어 준비** (2026-12-12): 사용자 승인으로 `v1.1.0`(= `b9ce526`)을 발행했다(릴리스 워크플로가 붙인 파일 5개가 로컬 빌드와 바이트 단위로 같다). 스토어 등록(사용자 요청, 부록 A-5)을 준비하다 파이어폭스판의 데이터 신고를 바로잡았다. AMO 정책은 부가 기능이나 브라우저 밖에서 다루는 데이터를 모두 전송으로 보므로, 사용자 자신의 Home Assistant로 가는 암호화된 금고도 신고 대상이다. `data_collection_permissions`를 `none`에서 `authenticationInfo`·`personallyIdentifyingInfo`·`financialAndPaymentInfo`로 바꿨다(2025-11-03부터 새 부가 기능은 필수, 파이어폭스가 설치 창에 보인다). 낸 파일은 고치지 않으므로 1.1.1로 낸다. 크롬·엣지의 데이터 사용 신고도 같은 내용에 웹사이트 콘텐츠를 더한다. 등록 자료는 `docs/STORE_LISTING.md`(설명, 기능이 적은 파이어폭스판 설명, 권한별 사유, Docker로 띄운 HA로 시험하는 검토자 안내, AMO 소스·빌드 방법), 이미지는 `scripts/make-store-images.mjs`. 계정 만들기·약관 동의·등록비는 사용자 본인이 한다.


### M11 — 디자인·테마·사용자 맞춤·HA 강점 (목표 v1.2.0)

사용자 요청(2026-12-14, 원문): "누가봐도 우리가 개발한것을 사용하고 싶어지도록 업그레이드 하고 싶어. 홈어시스턴트의 강력한 장점과 차별성이 있어야만해. 그래야 사람들이 이걸 사용하고 싶어질거란 말이야. 무엇보다 간단하고 편리하게 쓸수 있어야 하고 디자인이 간지가 나야해. 사용자가 커스텀으로 바꿔서 쓸수 있는 기능을 만들어줘. 그리고 테마를 여러가지 종류로 만들어서 선택할수 있게 해야해. 업그레이드 계획을 세워서 진행해줘." 구현·커밋·푸시는 이 요청으로 승인, 태그·릴리스(v1.2.0)와 스토어 재제출은 끝난 뒤 따로 묻는다.

지킬 것: I1–I10 그대로. 의존성은 부록 C 안(색 선택은 `<input type="color">`, 아이콘은 `@mdi/js`, 글꼴은 시스템 글꼴만 — 글꼴 파일은 승인 필요). CDN·원격 코드 없음. 다른 제품의 디자인·아이콘·테마 이름을 베끼지 않는다(일러스트는 직접 그린 인라인 SVG). 모양 설정은 비밀이 아니지만 서버는 허용 목록의 키와 형식(색 `#rrggbb`, 숫자 범위, 길이)만 저장하고 다시 검사한다. 새 문자열은 10개 언어.

**1단계 — 테마 엔진과 테마 10종**
- core `theme/`: 토큰 15개(bg, surface, surface2, text, muted, outline, accent, onAccent, accent2, danger, warning, success, heroFrom, heroTo, onHero)와 테마 10종. "HA 기본"(`ha`, 기본값)은 지금처럼 HA 테마 색을 받아 대비를 보정하고(패널·카드), 고정 테마 9종 — midnight, aurora, neon, graphite, forest, paper, glacier, sakura, contrast — 은 토큰 값 그대로(값은 다른 세션이 WCAG AA로 고른 것). 토큰 → 프레임의 `--haskp-*`와 확장의 팔레트 변수로 바꾸는 함수도 core에 둬 패널 프레임·카드·확장(팝업·옵션·페이지 메뉴·저장 막대·패스키 창)이 같은 값을 쓴다. 확장의 "기본"은 HA 테마를 볼 수 없으니 지금의 밝음·어두움 팔레트다
- 대비 시험(vitest): text·muted·accent·danger·warning·success는 bg·surface·surface2에 4.5:1, outline은 3:1, onAccent는 accent에 4.5:1, onHero는 heroFrom·heroTo에 4.5:1. 테마를 더하면 시험이 지킨다
- "자동": 밝을 때·어두울 때 테마를 따로 고른다(`theme_light`·`theme_dark`). 패널·카드는 HA의 어두운 모드(`hass.themes.darkMode` — HA가 OS를 따르게 설정되면 OS), 확장은 `prefers-color-scheme`
- 앱 설정 대화 상자를 탭으로 나누고(일반·모양·편집·브라우저) "모양" 탭에 미리보기 카드 갤러리: 누르면 바로 적용, "되돌리기" 한 번으로 이전 모양. 맞춤: 강조 색(아무 색, 대비가 모자라면 자동 보정하고 "보정됨" 표시), 모서리(각짐·기본·둥근), 밀도(컴팩트·기본·여유 — 기존 `compact`는 남겨 옛 값과 맞춤), 글자 크기(90·100·110·125%), 목록 모양(줄·카드)
- `prefers-reduced-motion`을 지키고, 설정으로 애니메이션을 끌 수 있다(4단계와 함께)
- 서버 prefs 허용 목록에 새 키(`theme`, `theme_light`, `theme_dark`, `accent`, `radius`, `density`, `font_scale`, `list_style`)를 더한다. 확장 1.1.1은 서버 prefs를 읽지 않으므로 키를 더해도 깨지지 않는다(확인함)
- 수락: 대비 시험, 서버 검사(형식 밖 값 거부), e2e 테마 전환·맞춤 저장·다시 열어도 유지, e2e 접근성 검사를 밝은 테마 하나·어두운 테마 하나·고대비에서

**2단계 — 디자인 새로 고침과 간편함**
- 디자인 토큰(간격·모서리·그림자·글자 단계)으로 컴포넌트 정리. 금고 머리띠(이름·보안 점수·빠른 동작), 사이트 글자 아바타(색은 주소로 정함, 네트워크 요청 없음), 빈 화면 일러스트(인라인 SVG), 부드러운 전환·토스트·스켈레톤 로딩
- 휴대폰(컴패니언 앱) 배치: 목록 → 상세 전환, 큰 터치 영역
- 처음 실행 안내(패널): 금고 만들기 → 비상 키트 → 브라우저 연결(스토어 링크, HA 주소 복사, 기기가 등록되면 실시간 "연결됨 ✓") → 가져오기(크롬 CSV 끌어 놓기)
- 빠른 찾기(Ctrl/⌘+K): 항목 검색과 동작(새 항목, 생성기, 잠금, 테마 바꾸기, 설정)
- 즐겨찾기: 항목 사용자 데이터 `HASKP_FAVORITE` = `1`(KeePassXC에서도 남는다. 바꾸면 평소처럼 업로드)
- 최근 사용: KeePassXC처럼 복사·입력·보기 때 항목의 `lastAccessTime`·`usageCount`를 메모리에서만 바꾸고 dirty로 표시하지 않는다 → 다음에 다른 이유로 올릴 때 함께 저장된다. 서버에 새 평문을 두지 않고 업로드도 늘지 않는다(셸 로컬 저장소는 쓰지 않는다 — 기기마다 달라지고 셸에 항목 id가 남는다). 올리기 전에 잠그면 그 사용 기록은 사라질 수 있다(괜찮은 손실)
- 목록 줄에서 아이디·비밀번호·OTP 바로 복사, 클립보드 지우기까지 남은 시간 표시. 빠른 추가: 주소만 붙여 넣으면 이름·아바타가 채워지고 비밀번호 자동 생성
- 확장 팝업도 같은 디자인 언어
- 수락: e2e 빠른 찾기, 처음 안내(브라우저 연결됨 표시 포함), 즐겨찾기가 KeePassXC 2.7.10에서 남음(CI), 최근 사용이 업로드 횟수를 늘리지 않음

**3단계 — HA라서 가능한 것**
- 블루프린트 `blueprints/automation/ha_secure_keypass/`: 집에 아무도 없으면 잠그기(zone.home), 잘 시간에 잠그기, 경보를 켜면 잠그기, Assist 음성("금고 잠가"/"lock my vaults", conversation 트리거), 비밀번호 만료 N일 전 알림(`next_expiry` 센서), 새 브라우저 연결 → 휴대폰 알림의 [아는 브라우저]·[연결 끊기] 버튼, (선택) NFC 태그로 잠그기. README에 가져오기 배지. pytest가 HA의 블루프린트 스키마로 검사
- 서비스 2개(관리자 전용, 브라우저 id만): `acknowledge_browser`(새 브라우저 수리 항목 확인), `revoke_browser`
- 버튼 엔티티 "모든 금고 잠그기": 대시보드를 쓰는 사람이면 누구나 누를 수 있게 둔다. 근거: 잠그기는 되돌릴 수 있고(마스터 비밀번호로 다시 연다) 다른 사람의 비밀을 보이지 않으며, 잠글 때 올리지 못한 변경은 버리지 않는다(원격 잠금은 먼저 올리고, 못 올린 것은 암호화된 사본으로 이 기기에 남긴다 — `lock('remote')`의 `#keepAsPending`, 시험으로 확인). 가족이 "외출할 때 모두 잠그기"를 누를 수 있는 것이 이 기능의 뜻이다. 남이 내 금고를 잠그는 것은 불편일 뿐 노출이 아니다. 관리자 서비스 `lock_all`은 그대로 둔다
- 보안 점수 센서(0–100): 기존 2단계 동의(관리자 `stats_sensors` + 소유자 `publish_stats`)를 그대로 쓰고, 프레임이 KeePassXC 상태 점검 점수의 평균(리포트에서 제외한 항목 빼고)을 숫자 하나로 보낸다(`stats/report`의 `score`, 서버가 범위 검사)
- 대시보드 보안 상태 카드 `custom:ha-secure-keypass-status-card`: 센서만 읽는다(점수 링, 약한·재사용·만료 수, 다음 만료, 잠그기 버튼). 금고 내용 없음, 테마를 따름, 카드 선택 창에 등록, 공개가 꺼져 있으면 켜는 법 안내
- README "Home Assistant라서 되는 것" 절(한·영)
- 수락: pytest(서비스 권한·버튼·점수 범위·블루프린트 스키마), e2e 상태 카드, 실제 HA에서 버튼 → 열린 패널 잠김, 블루프린트 가져오기

**4단계 — 고급 맞춤**
- "내 테마": 이름 붙여 여러 개(최대 10) 저장, 파일 내보내기·가져오기, 짧은 공유 코드(토큰 값만 base64url, 비밀 없음, 받는 쪽과 서버가 다시 검사)
- 모양이 HA 계정을 따라다닌다(사용자별 prefs라 다른 PC·휴대폰·카드가 같은 모양). 확장은 로그인한 계정의 모양을 따르고 "이 브라우저만 따로"를 둔다(확장 새 버전 — 스토어 다시 제출)
- 카드 편집기에서 카드마다 테마·밀도 덮어쓰기. 사이드바 항목 켜고 끄기와 순서. 머리띠 스타일(그라데이션·단색·없음), 유리 효과(대비 유지), 애니메이션 켬·끔
- 수락: e2e 내 테마 왕복(만들기 → 공유 코드 → 다른 사용자가 가져오기), 확장이 계정 모양을 따름

**5단계 — 문서·검증**
- 합성 데이터로 테마 갤러리 스크린샷을 만들어 README(한·영)에. vitest, pytest, e2e(테마 전환, 맞춤 저장, 내 테마 왕복, 빠른 찾기, 처음 안내, 상태 카드, 블루프린트), 실제 HA 2026.12.2와 2026.10.0 확인 스크립트, CI 전부 통과

단계마다 커밋·푸시하고 CI를 통과시킨다.

**구현 메모 — 1단계** (2026-12-14)
- core `theme/`: 토큰 15개·고정 테마 9개·`checkTokens`(위 대비 기준. 시험이 모든 고정 테마에 돌린다)·모양 설정 검사(`APPEARANCE_CHECKS`, prefs·설정 파일·확장이 함께 씀)·`resolveTheme`(자동)·`themeAsHaVars`·`extensionPalette`
- 계획에서 바꾼 것: 고정 테마를 프레임에 따로 칠하지 않고 HA 테마 변수 모양으로 바꿔 M7의 가독성 단계(`derivePalette`)에 그대로 넣는다. 그래서 강조 색을 아무거나 골라도(HA 테마 위에서도) 같은 규칙으로 보정되고, 색을 섞은 배경(`color-mix`)까지 같은 시험이 지킨다. 고정 테마의 값은 이미 기준을 넘으므로 그대로 나온다(시험). 보정했는지는 결과 색이 고른 색과 다른지로 알린다
- 새 프레임 변수: `--haskp-surface2`·`--haskp-accent2`·`--haskp-hero-from`·`--haskp-hero-to`·`--haskp-on-hero`(HA 테마에서는 채움 색과 그보다 어두운 색, 글자 대비 4.5:1), `--haskp-radius`·`--haskp-radius-sm`, `--haskp-font-scale`(문서 글자 크기, 컴포넌트의 rem이 따른다), `--haskp-motion`(시간에 곱하는 수. 시스템 "동작 줄이기"와 설정이 0으로)
- 테마가 바뀌면 이전 테마가 넣은 `--ha-*` 변수를 지운다(남으면 HA 테마로 돌아와도 고정 테마 색이 섞였다)
- 앱 설정 대화 상자를 탭 넷(일반, 모양, 표시·편집, 브라우저·데이터)으로 나눴다. 모든 탭이 한 양식 안에 있어 숨은 탭의 값도 "저장"에 들어간다. 모양 탭은 누르는 즉시 적용·저장(실패하면 되돌림), 색 고르기는 끄는 동안 보기만 바꾸고 놓을 때 저장, "되돌리기"는 대화 상자를 연 때의 모양, "기본 모양으로"는 HA 테마
- 간격: 기존 `compact`는 남긴다. 간격을 고르면 `compact`도 함께 저장하고, `density`가 기본인데 `compact`가 켜져 있으면 컴팩트로 본다(M7 설정 그대로 이어짐)
- 목록 모양 "카드": 같은 표(키보드·선택·동작 그대로)를 CSS로 카드 격자로 놓는다. 머리글은 정렬 단추 줄로 남는다
- 확장: 테마 선택에 고정 테마 9개를 더했다(같은 토큰, `extensionPalette`, 알림 배경까지 시험). "HA 기본"은 확장에서 볼 수 없으므로 지금처럼 시스템·밝음·어두움이다. 계정 모양을 따르는 것은 4단계. 확장 코드가 바뀌었으므로 다음 릴리스에서 스토어에 다시 낸다
- 시험: core `theme.test.ts`(9개 테마 AA, 잘못된 값 거부, 자동, 확장 팔레트), 프레임 `theme.test.ts`(9개 테마가 프레임 단계를 지나도 그대로·읽힘, 강조 색 5가지 × 테마 4 × 밝음·어두움 보정, 이전 변수 지움, 올린 면), pytest `test_m11_appearance_prefs`(허용 값만, 실패한 값은 저장 안 됨), e2e `panel-m11.spec.ts` 7개(갤러리·잠금 화면에도 테마·되돌리기·기본 모양, 자동이 HA 어두운 모드를 따름, 강조 색 보정 표시, 간격·모서리·글자 크기·애니메이션·카드 목록, 접근성 검사를 페이퍼·미드나이트·고대비에서), `a11y.spec.ts`는 설정의 모든 탭

**구현 메모 — 2단계 앞부분** (2026-12-14, 1단계 커밋에 함께 들어감)
- 머리 띠(`#vault-hero`): 금고 이름·항목 수, 보안 점수 고리(누르면 리포트), 생성기·잠금. 띠 위에는 색을 섞은 채움을 쓰지 않는다(글자가 테마가 검사한 `onHero` 대 `heroFrom`·`heroTo` 위에만 놓이게. 마우스를 올리면 테두리만 두꺼워짐)
- 보안 점수(core `reports/score.ts`): 비밀번호가 있고 리포트에서 빼지 않은 항목의 상태 점검 점수(KeePassXC 규칙: 엔트로피·재사용·만료)를 100으로 자른 평균. 비밀번호가 하나도 없으면 점수 없음(100점이 아님). `{REF:}`는 재사용으로 세지 않는다. 프레임이 변경이 가라앉은 뒤(0.4초) 계산하고 엔트로피는 항목·수정 시각별로 캐시. 아직 프레임 밖으로 나가지 않는다(센서는 3단계, 기존 두 단계 동의 뒤)
- 사이트 글자 아바타(core `theme/avatar.ts`): 등록 도메인(`tldts`)의 해시로 색, 제목(없으면 사이트)의 첫 글자. 네트워크 요청 없음, 글자 대비 4.5:1(시험 400개). 기본 아이콘인 로그인에만(직접 고른 아이콘·종류 아이콘은 그대로)
- 즐겨찾기: 항목 사용자 데이터 `HASKP_FAVORITE` = `1`(KeePassXC가 모르는 사용자 데이터를 그대로 두므로 왕복해도 남음). 바꾸면 보통 변경처럼 올린다
- 최근 사용: KeePass의 `Times.LastAccessTime`·`UsageCount`. 복사·보기·OTP 복사 때 메모리에서만 고치고 변경으로 표시하지 않는다(KeePassXC처럼 수정이 아님). 다음 실제 변경과 함께 올라가므로 업로드가 늘지 않고 서버에 새 평문도 없다. 사이드바 "바로 가기"(즐겨찾기·최근 사용 20개)
- 클립보드 카운트다운: 비밀을 복사하면 오른쪽 아래에 남은 초와 "지금 지우기"(시간은 기존 설정 그대로)
- 줄 빠른 복사: 기존 아이디·비밀번호 복사에 OTP 복사를 더함(OTP가 있는 항목만)
- 알림(토스트)이 고정 색 `#323232` 대신 테마 색(글자 색 바탕, 카드 색 글자)이고 `--haskp-motion`을 따라 올라온다(투명도는 바꾸지 않는다: 흐려지는 동안 대비 검사에 걸렸다 — CI에서 4.35:1로 발견)
- "지금 지우기"는 클립보드가 실제로 비워진 뒤에 카운트다운을 내린다(먼저 내리면 아직 비밀이 남은 순간이 있었다 — CI에서 발견)

**구현 메모 — 2단계 둘째 부분** (2026-12-14)
- 빠른 찾기(Ctrl/⌘+K, 도구 막대의 번개 단추): 항목과 동작(새 항목·생성기·잠금·테마 바꾸기·설정·리포트)을 한 칸에서. WAI-ARIA 콤보 상자 + 목록 상자, ↑↓·Enter·Esc. 항목은 제목·아이디·주소·태그로 찾고 제목이 앞에서 맞는 것·즐겨찾기·최근 사용이 위. 고르면 전체 목록에서 그 항목을 선택하고 초점. 비밀은 보이지 않는다
- 첫 사용 안내(빈 금고, 읽기 전용 카드는 제외): 직접 그린 SVG, 1 비상 키트(같은 대화 상자를 다시), 2 브라우저 연결(크롬 웹 스토어 링크, 이 HA 주소 복사, 연결되면 "연결됨"), 3 가져오기(파일을 끌어 놓으면 가져오기 대화 상자가 그 파일로 열림), 첫 항목 추가
  - 셸이 init에 `ha_url`(패널의 `location.origin`, 출처 형식만 통과)을 더한다. 카드에는 보내지 않는다
  - 서버: 브라우저가 새로 등록되면 그 사용자의 구독에 `device_added{device_id}`(id만 I6, 다시 등록은 보내지 않음). 프레임은 받으면 브라우저 목록을 다시 읽는다. 확장은 모르는 이벤트를 버린다
- 빠른 추가: 이름이 빈 로그인에 주소를 붙여 넣거나 입력을 마치면 사이트 이름(`shop.example.com` → "Example")이 이름이 된다. 직접 쓴 이름은 그대로. 비밀번호는 기존 설정(새 항목에 생성, 기본 켬)대로
- 휴대폰 배치(폭 600px 이하): 목록이 늘 카드(한 열), 항목을 누르면 아래 상세로 스크롤, 도구 막대의 잠금·열·사이트별 묶음은 숨김(잠금은 머리 띠에), 저장 상태는 아이콘만(글자는 화면 읽기 프로그램용으로 남김). 터치 화면(`pointer: coarse`)에서는 단추 44px
- 확장 팝업: 머리를 패널과 같은 띠(테마의 `heroFrom`→`heroTo`, 글자 `onHero`. 확장 기본 밝음·어두움 팔레트에도 띠 색을 더하고 대비 시험)로, 로그인 줄에 같은 사이트 글자 아바타(같은 사이트면 패널과 같은 색)

**구현 메모 — 3단계** (2026-12-14)
- 버튼 "모든 금고 잠그기"(`button.py`, HA Secure KeyPass 기기): 누르면 서비스 `lock_all`과 같은 일(셈을 올리고 열린 모든 패널·확장에 `lock_requested`). 관리자 검사는 없다(위 근거). 버튼 상태 외 속성 없음. I6 점검(`test_entities_and_diagnostics_reviewed_for_i6`)에 button 플랫폼을 검토한 것으로 더함
- 서비스 `acknowledge_browser`·`revoke_browser`(관리자, `device_id`는 32자리 소문자 16진수만): 확인은 수리 항목만 닫고, 끊기는 패널의 해지와 같은 경로(`DeviceRegistry.revoke`: 이벤트 먼저, 1초 뒤 토큰 삭제). 이미 없는 브라우저는 오류가 아니라 `known`/`revoked: false`로 답한다(자동화가 두 번 돌아도 됨)
- 보안 점수: `stats/report`에 선택 필드 `score`(0–100 정수 또는 null, 서버·프레임 프로토콜 둘 다 검사), 옛 패널은 보내지 않아 센서는 unknown. 센서 `score`는 다른 통계 센서와 같은 기기·같은 두 단계 동의 뒤. 프레임은 머리 띠와 같은 `securityScore`를 보낸다
- 블루프린트 7개(`blueprints/automation/ha_secure_keypass/`): 집이 비면·잘 시간·경보를 켜면·말로(conversation)·NFC 태그로 잠그기, 만료 전 알림(하루 한 번 정한 시각에 `next_expiry` 센서를 보고 N일 안이면 사용자가 고른 동작), 새 브라우저를 휴대폰으로 묻기(작업 단추 id에 실행마다 다른 `context.id`를 넣어 다른 휴대폰이 대신 답할 수 없게, 문구는 입력으로 바꿈). pytest가 HA의 블루프린트 스키마와 자동화 검사(`async_validate_config_item`)에 사용자 입력을 넣어 돌린다(음성은 `hassil`이 없으면 스키마만). 일부러 틀린 키를 넣으면 실패하는 것을 확인
- 상태 카드 `custom:ha-secure-keypass-status-card`(card.js에 함께, 일반 DOM, HA 테마 변수): `hass.entities`에서 이 통합(platform)·번역 키·기기로 센서를 찾는다(엔티티 id를 바꿔도 됨). 점수 고리(밴드 색은 패널과 같은 `scoreBand`, 시험으로 같음 확인), 약함·재사용·만료(0보다 크면 숫자 밑에 빨간 막대 — HA의 오류 색은 밝은 카드에서 4.1:1이라 글자 색으로 쓰지 않음, 접근성 검사가 찾음), 다음 만료(상대 날짜), 잠그기 단추(버튼 엔티티 `button.press`). 센서가 없으면 켜는 법. 카드 선택 창에 미리보기와 함께 등록, 편집기(제목·점수 센서)

**구현 메모 — 4단계** (2026-12-14)
- 다듬기(3단계 검토): 휴대폰(폭 600px 이하) 도구 막대는 한 줄(검색·추가·⋮, 빠른 찾기·사이트별 묶음·설정·추가 종류는 ⋮ 안), 열 머리글 대신 "정렬" 고르기와 방향 단추(카드 목록에서도). 클립보드는 알림이 "복사됨"만, 지울 시각은 카운트다운만 말한다. 첫 사용 안내의 "첫 항목 추가"가 "금고가 준비됐습니다" 옆의 주 단추. 아이콘 단추는 이름(`aria-label`)이 늘 있고, 넓은 화면(1600px 이상)에서는 빠른 찾기·설정에 글자도 보인다(모든 단추에 글자를 붙이면 1750px 아래에서 도구 막대가 두 줄이 된다 — 시험이 한 줄인지 본다)(글자는 `aria-hidden`이라 이름이 두 번 읽히지 않음)
- 내 테마(core `theme/custom.ts`, 프레임 `my-themes.ts`): 최대 10개, id는 소문자·숫자 8자, 이름 1–40자(제어·양방향 문자 금지). 저장 전에 대비 검사(고정 테마와 같은 `checkTokens`)를 통과해야 하고 못 미치는 쌍을 이름으로 보인다. 공유 코드 `HKP1-` + base64url(플래그 1바이트, 색 45바이트, 이름 UTF-8) — 비밀 없음. 파일 `*.haskp-theme.json`(형식·버전, 8KB). 받는 쪽은 같은 검사, 이름이 겹치면 "이름 2". 서버(`appearance.py`)도 같은 대비 계산을 다시 한다(파이썬과 TS가 같은 답을 내는지 고정 데이터 `theme-contrast.json`로 양쪽 시험). 쓰던 테마를 지우면 그 선택은 "Home Assistant"로
- 머리띠 스타일(그라데이션·단색·없음 — 없음이면 테두리와 글자 색), 유리 효과(반투명 면 + 흐림, 페이지에 테마 색 은은한 빛). 유리는 글자·흐린 글자·강조 색이 반투명 면 위에서 4.5:1을 넘을 때만 켜지고, 못 넘으면 켜지지 않았다고 알린다(`glassPalette`)
- 사이드바 항목(바로 가기·그룹·종류·태그·저장된 검색·휴지통) 켜고 끄기와 위·아래 순서. 그룹은 끌 수 없다
- 카드마다 테마·간격: 카드 설정 `theme`·`density`(편집기에 고르기, 비우면 사용자 모양). 셸이 init의 `look`으로 프레임에 넘기고 프레임은 사용자 설정 위에 덮는다. 바꾸면 프레임을 새로 띄운다(다시 잠금 해제)
- 상태 카드: 사용자의 KeyPass 테마를 따른다(처음 `hass`를 받을 때 `prefs/get` 한 번, 폴링 없음). 고정·내 테마는 HA 변수로 바꿔 카드에만 칠한다. 카드 설정 `theme`으로 따로(또는 "Home Assistant")
- 확장: 금고 목록(`GET /vaults`)에 `look`(테마·밝음/어두움 선택·간격·쓰는 내 테마만)이 함께 온다 — 새 요청 없음. 서비스워커가 `chrome.storage.local`에 두고(로그아웃하면 지움) 모든 확장 화면이 적용. "Home Assistant" 테마는 확장에서 브라우저 모드, "자동"은 브라우저 모드로 밝음/어두움 선택. 옵션의 "내 Home Assistant 계정의 모양 따르기"(기본 켬)를 끄면 이 브라우저만 따로. M7·1단계에서 이미 테마나 컴팩트를 고른 사람은 끈 상태로 시작한다(고른 것이 바뀌지 않게). 확장 코드가 바뀌었으므로 스토어 다시 제출은 릴리스 승인 때
- 수락: vitest(core 내 테마 23, 프레임 유리·머리띠 13, 확장 계정 모양 4), pytest(내 테마·사이드바 서버 검사, 대비 고정 데이터, 금고 목록의 `look`), e2e(휴대폰 한 줄·정렬, 넓은 화면 이름, 내 테마 왕복: 만들기 → 공유 코드·파일 → 다른 사용자가 가져오기, 머리띠·유리·사이드바, 카드별 테마·상태 카드 테마, 확장이 계정 모양을 따르고 끄면 자기 테마)
- 목록 표(요청 세션 검토 — M11이 만든 회귀): 아바타·별·OTP 단추가 들어오며 표가 좁아져 사이트 이름·주소·아이디가 단어 중간에서 두 줄이 되고 비밀번호 점까지 접혔다(`overflow-wrap: anywhere`). 이제 한 줄: 사이트·주소·아이디·메모는 말줄임(전체 값은 상세와 `title`, 비밀번호는 `title`에 넣지 않음), 이 열들은 `max-width: 0`과 너비 비율(사이트 24%·주소 22%·아이디 26%)로 남는 폭을 나누고 비밀번호·동작 열은 내용만큼. 프레임 폭 1100px 아래(HA 사이드바를 펼친 패널)는 "저장일"을 숨기고 수정·삭제를 ⋮ 안으로. 1000px 이상에서는 표가 들어맞으므로 ⋮ 메뉴가 표 밖으로 나온다(스크롤 상자에 갇혀 아래 항목이 잘렸다). 수락: e2e — 1280×800·1024×768에서 표의 어느 글자도 두 줄이 아님(옛 코드는 6개), 표에 가로 스크롤 없음, 1024에서 메뉴의 수정·삭제와 삭제가 잘리지 않음(옛 스크롤 상자에서 실패). README 화면은 사이트 이름을 Bank·Forum·Mail·Shop으로(아바타가 서로 다르게)
- 도구 막대(요청 세션 검토): 1280px 노트북에서 HA 사이드바를 펼치면 패널이 약 1024px라 가장 흔한 폭인데 ⚙·잠금이 둘째 줄로 내려갔다. 1100px 아래에서는 검색·추가(▾)·⋮·잠금만 남기고 Aa(검색 옵션)·⚡ 빠른 찾기·사이트별 묶음·열과 보기·⚙ 설정은 ⋮ 맨 위에 이름과 함께(빠른 찾기 옆에 Ctrl/⌘+K, 단축키는 그대로). 검색 옵션·열과 보기는 ⋮ 항목을 누르면 같은 자리에 그 패널이 열린다(첫 칸에 초점, Esc는 ⋮로). 좁을 때 검색 칸 안내는 "검색"만, 긴 설명은 접근성 이름. "저장일"이 빠지는 1100px 아래에서는 사이트 열이 폭을 더 받는다(32%). 수락: e2e — 1280·1024에서 도구 막대 한 줄(옛 코드는 1024에서 두 줄), ⋮에 접힌 항목 다섯이 이름으로 보임, 열 패널·검색 옵션이 ⋮에서 열림, Ctrl+K
- v1.2.0 준비(2026-12-14, 발행은 사용자 승인 뒤): M11은 기능을 더했으므로 부 버전 1.2.0. `MIN_CLIENT_VERSION`은 0.1.0 그대로다 — M11은 `GET /vaults`의 `look`, `stats/report`의 선택 필드 `score`, 구독 이벤트 `device_added`, 서비스(`acknowledge_browser`·`revoke_browser`)·버튼 엔티티·prefs 키를 더하기만 했고 지운 것·뜻이 바뀐 것이 없다. 1.1 확장은 1.2 통합에서 계정 모양을 따르지 않을 뿐, 1.2 확장은 `look`이 없는 1.1 통합에서 자기 모양을 쓴다. PRIVACY.md 1.2.0 판(통계의 보안 점수, 모양 설정·내 테마, 확장의 계정 모양 사본, 통계 센서가 HA 기록에 남음, 블루프린트 알림의 일반 문구), STORE_LISTING(1.2 기능을 앞에, 파이어폭스에 없는 것, 데이터 사용 신고는 그대로 — 근거는 그 문서), 스토어 이미지 다섯 장 새로(테마 갤러리·Home Assistant라서 되는 것)

---

## 7. 무료·보안 가드

**저장소에 넣지 않는 것** (`../MASTER_PLAN.md` 1순위 규칙)
- 실제 HA 주소·사설 IP·도메인, 토큰, 비밀번호, 가족 실명, 이메일
- 실제 금고 파일. 테스트 금고는 합성 데이터만(`example.com`, `user@example.com`, 테스트 전용 비밀번호)
- 확장프로그램 서명 개인키(`.pem`), `.env`

**발행 전 점검** — 0건이어야 한다. 검사 패턴(사설 IP, 개인 도메인, 실명, `Bearer `, `-----BEGIN` 개인키 등)은 저장소에 적지 않고 `../MASTER_PLAN.md`의 금지 목록에서 가져와 로컬에서 실행한다.

**무료 원칙**
- 유료 API·SaaS 금지. HIBP 비밀번호 범위 조회는 무료·무인증
- GitHub Actions에서 유료 AI API 호출 금지
- 크롬 웹 스토어 등록비는 사용자 결정 사항(부록 A-5). 기본은 GitHub 릴리스 zip 배포

**공급망**
- 의존성은 부록 C 허용 목록 안에서, 정확한 버전 고정, lockfile 커밋, CI는 `npm ci`
- 설치 스크립트가 있는 패키지는 피한다. `npm audit`을 CI에 넣는다
- 프런트·확장 코드는 번들에 모두 포함한다. 실행 중 외부에서 코드를 받지 않는다

**라이선스**
- KeePassXC 코드를 번역·포팅하면 GPL 조건을 따른다. 이 프로젝트를 GPL-3.0-or-later로 두는 이유다
- KeePassXC 아이콘·번역 파일은 가져오지 않는다(개별 라이선스). 아이콘은 Material Design Icons를 쓴다
- EFF 단어 목록(CC BY 3.0 US), `ha-webauthn-mfa`(MIT) 코드를 쓸 때 출처를 `NOTICE`에 적는다

**후원 메타** — README에 후원 섹션을 둔다. 기기 정보에는 넣지 않는다(HACS 검토: 제조사 = 프로젝트 이름, 모델 = `Service`·`Vault`, 버전 = 통합 버전. 2026-12-19 사용자 결정).

**작업 방식**
- 변경 전 현재 상태를 확인하고, §4.2 결정과 부록 A 항목은 사용자 승인 없이 바꾸지 않는다
- 가독성 우선. 주석·식별자는 영어, 사용자에게 보이는 문자열은 번역 파일로
- 커밋은 관례적 커밋(`feat:`, `fix(security):`, `docs:` …). 푸시·저장소 생성·릴리스는 사용자 승인 후

---

## 8. 참고 자산 — 어디를 보고 무엇을 가져오나

### `ha-webauthn-mfa/` (MIT)

| 파일 | 참고할 것 |
|---|---|
| `custom_components/webauthn_mfa/__init__.py` | 설정 엔트리 구성, 정적 경로 등록, `add_extra_js_url` |
| `panel.py` | 사이드바 패널 등록, 캐시 무효화 |
| `store.py` | `helpers.storage.Store` 사용법 |
| `http_views.py` | `HomeAssistantView` 패턴, WebAuthn 등록·인증 절차(§4.10) |
| `origins.py` | 출처 정규화(기본 포트 생략, 여러 출처) |
| `frontend_translations.py` | 자체 프런트 번역 로더, 영어 위에 덮어쓰는 대체 방식 |
| `config_flow.py` | 설정·옵션 흐름, 검증 오류 키 |
| `tests/` | pytest 구성, `test_translations.py`의 키 일치 검사 |
| `.github/workflows/`, `Makefile`, `scripts/release.py` | CI, 릴리스 자동화 |
| `compose.yaml`, `Caddyfile` | `https://ha.test` HTTPS 개발 환경 |
| `CONTRIBUTING.md` | 번역 폴더 두 개의 구분, hassfest의 URL 금지 규칙 |

### `keepassxc/` (GPL)

| 위치 | 참고할 것 |
|---|---|
| `docs/topics/*.adoc` | 기능 명세(사용자 관점) — 브라우저 연동, DB 작업, 생성기, 가져오기·내보내기, 패스키, 참조 |
| `src/browser/BrowserService.cpp` | URL 매칭(`handleURL`, `sortPriority`), 접근 확인, 항목 준비 |
| `src/browser/BrowserAction.cpp` | 브라우저 프로토콜 동작 목록 |
| `src/browser/BrowserPasskeys.cpp`, `PasskeyUtils.cpp`, `BrowserCbor.cpp` | 패스키 구현 |
| `src/core/PasswordGenerator.cpp`, `PassphraseGenerator.cpp` | 문자 종류, 생성 규칙 |
| `src/core/PasswordHealth.cpp`, `DatabaseStats.cpp` | 상태 점검 채점, 통계 항목 |
| `src/core/Totp.cpp`, `EntrySearcher.cpp`, `Entry.cpp`, `EntryAttributes.cpp` | TOTP, 검색 문법, 자리표시자, 속성 이름 |
| `src/core/Config.cpp` | 설정 항목과 기본값 전체 |
| `src/format/*` | CSV·HTML 내보내기, Bitwarden·1PUX·Proton 가져오기 |
| `src/networking/HibpDownloader.cpp` | HIBP k-익명 조회 |
| `tests/TestBrowser.cpp`, `TestUrlTools.cpp`, `TestPasswordGenerator.cpp`, `TestTotp.cpp`, `TestEntrySearcher.cpp`, `TestPasswordHealth.cpp`, `TestMerge.cpp`, `TestPasskeys.cpp` | 테스트 사례의 기준 |
| `share/demo.kdbx`, `share/demo_readme.md` | 상호 운용 테스트용 금고 |
| `share/wordlists/eff_large.wordlist` | 패스프레이즈 단어 목록 |

KeePassXC-Browser 확장프로그램 소스(`keepassxreboot/keepassxc-browser`)는 M0에서 `keepassxc-browser/`에 받았다(1.10.4.1, 커밋 `f1e156b`, `.gitignore` 등록). 확장 UX 대응은 [docs/PARITY.md](docs/PARITY.md) G-2 표에 원본 위치와 함께 정리했다.

### 본인 자산

| 위치 | 참고할 것 |
|---|---|
| `../MASTER_PLAN.md` | 공통 규칙, PLAN 템플릿 |
| `../ha_secure_space/` | 패널 등록(`panel_custom`), WebSocket 명령 구성, 10개 언어 번역, README 한·영 구성, 브랜드 폴더, 워크플로 |
| `../kr_*_kit/` | 후원 메타가 들어간 기기 엔트리 |
| `../HA_커뮤니티_등재_가이드.md` | 커뮤니티 등재 절차 |

---

## 9. 수락 기준 (DoD)

**v0.1** (M0–M2)
- [ ] HACS 사용자 지정 저장소로 설치되고 설정 흐름으로 추가된다
- [ ] 패널에서 금고를 만들고 항목을 추가하면 목록에 저장일·사이트명·주소·아이디·마스킹된 비밀번호가 보인다. 보기 버튼으로만 비밀번호가 드러난다
- [ ] 확장프로그램에서 HA에 로그인하고 금고를 열어, 사이트에서 버튼 → 계정 선택 → 입력이 된다
- [ ] 확장프로그램에서 저장한 계정이 HA에 암호문으로 저장되고 패널에 보인다
- [ ] 서버의 금고 파일을 KeePassXC로 열 수 있다
- [ ] 서버 저장소·로그·네트워크 캡처 어디에도 평문 비밀이 없다(자동 테스트)
- [ ] 한국어·영어 전환이 패널과 확장에서 즉시 적용된다

**v1.0** (M3–M7)
- [ ] [docs/PARITY.md](docs/PARITY.md)의 M7 이하 항목이 모두 ✅ 또는 사유가 적힌 ❌
- [ ] 불변식 I1–I10 자동 테스트 통과
- [ ] 10개 언어, 번역 검사 통과
- [ ] hassfest·HACS 액션·pytest·JS 테스트·e2e 통과
- [ ] `SECURITY.md`에 위협 모델과 한계가 적혀 있다
- [ ] §7 발행 전 점검 0건

---

## 10. 다음 세션 시작 프롬프트

```
ha-secure-keypass 프로젝트를 이어서 개발한다.

1. CLAUDE.md, PLAN.md, docs/PARITY.md, ../MASTER_PLAN.md 를 읽는다.
2. CLAUDE.md 의 "현재 상태"에서 진행 중인 마일스톤을 확인한다. 기록이 없으면 M0 부터다.
3. PLAN.md §6 의 해당 마일스톤 작업을 순서대로 진행한다.
   - M0 은 스파이크 S1→S6 순서. 각 결과를 docs/spikes/S<n>.md 에 남긴다.
   - 스파이크가 실패하면 표의 "실패 시" 대체안을 적용하기 전에 나에게 알린다.
4. PLAN.md §4.2 의 설계 결정과 §4.3 의 불변식 I1–I10 은 내 승인 없이 바꾸지 않는다.
5. 의존성은 부록 C 허용 목록 안에서만 추가한다.
6. 마일스톤의 수락 테스트를 통과하면 CLAUDE.md "현재 상태"를 갱신하고 결과를 보고한다.
7. 커밋은 내가 요청할 때만, 푸시·저장소 생성·릴리스는 내 승인 후에 한다.
```

---

## 부록 A. 결정 사항 (기본값으로 진행, 바꾸려면 알려주세요)

| # | 결정 | 기본값 | 다른 선택 |
|---|---|---|---|
| A-1 | 암호화 모델 | 클라이언트 측 종단간 암호화 + KDBX4 | 서버가 복호화(자동화 연동은 쉬워지나 서버 유출 시 전부 노출) |
| A-2 | 라이선스 | GPL-3.0-or-later | MIT(이 경우 KeePassXC 코드를 보고 옮기지 못하고 문서·동작만 참고) |
| A-3 | HTTP 접속에서 패널 | 차단하고 HTTPS 안내 | 경고 후 허용(순수 JS 암호 대체 구현이 추가로 필요) |
| A-4 | HA 로그인용 패스키 | `ha-webauthn-mfa`를 함께 설치해 사용(2026-12-06 확정, 사용자 결정: M10에서도 내장하지 않음) | 이 통합에 내장 |
| A-5 | 확장프로그램 배포 | GitHub 릴리스 zip(개발자 모드 로드) | 크롬 웹 스토어 등록(등록비 발생), Edge 애드온, 파이어폭스 부가 기능(AMO 서명. 서명 전 파이어폭스판은 임시 부가 기능으로만 로드, M10) |
| A-6 | 이름 | 도메인 `ha_secure_keypass`, 표시 "HA Secure KeyPass" | — |
| A-7 | 지원 언어 | 10개(`ha_secure_space`와 동일) | 추가·축소 |
| A-8 | 최소 HA 버전 | **2026.10.0**(2026-12-01 확정, 사용자 위임). 확장이 항상 PKCE를 보내고(S4), 테스트 하네스가 2026.10.4를 고정한다. 개발·검증은 2026.11.x | — |
| A-9 | S6 충돌 처리 | **항목 단위 last-writer-wins + 히스토리 보존 + "Sync conflicts" 그룹 + 알림**(2026-12-01 확정, 사용자 위임). M0 표의 대체안 "항목 단위 충돌 해결 UI"는 만들지 않는다. 잃는 값이 없고(진 쪽은 히스토리, 원격 삭제와 겹친 편집은 충돌 그룹), KeePassXC 병합과 같은 결과다 | 충돌마다 사용자에게 고르게 하는 UI |

## 부록 B. 위험과 대응

| 위험 | 가능성 | 대응 |
|---|---|---|
| `kdbxweb` 유지보수 중단·결함 | 중 | 버전 고정, `vault/` 뒤로 격리, KeePassXC 상호 운용 테스트를 CI에 |
| HA 인증 흐름이 확장프로그램 리디렉션을 거부 | 중 | S4에서 조기 확인, 장기 토큰·페어링 대체 |
| 샌드박스 프레임 제약(클립보드, 다운로드, CSP) | 중 | S2에서 조기 확인 |
| MV3 정책 변화(offscreen, 로컬 네트워크 접근) | 중 | 엔진을 `VaultHost` 인터페이스 뒤에 두어 실행 위치 교체 가능 |
| 큰 금고(첨부파일)로 업로드·SD 카드 부담 | 중 | 크기 제한·경고, 쓰기 빈도 제한, 백업 보존 정책 |
| 사용자가 마스터 비밀번호 분실 | 높음 | 비상 키트, 생성 시 재확인, README 경고 |
| 인라인 UI 클릭재킹 | 중 | 기본은 팝업 입력, 인라인은 선택 + 가림 감지 |
| 범위 과다로 완성 지연 | 높음 | v0.1을 M2로 고정하고 먼저 실사용 |
| 번역 품질 | 중 | 한·영 우선, 나머지는 검수 환영 표시 |

## 부록 C. 의존성 허용 목록

버전은 M0에서 그 시점 최신 안정판으로 고정한다.

| 패키지 | 용도 | 라이선스 |
|---|---|---|
| `kdbxweb` 2.1.1 | KDBX 3/4 읽기·쓰기·병합 | MIT |
| `hash-wasm` | Argon2(d/id), SHA, HMAC | MIT |
| `@zxcvbn-ts/core` + 언어 팩 | 비밀번호 강도 | MIT |
| `tldts` | 공개 접미사·기준 도메인 | MIT |
| `lit` | UI | BSD-3-Clause |
| `@mdi/js` | 아이콘 경로 | Apache-2.0 |
| `fflate` | zip(1PUX 가져오기) | MIT |
| `qrcode-generator` | TOTP QR | MIT |
| 개발용: `typescript`, `vite`, `vite-plugin-singlefile`, `vitest`, `@playwright/test`, `eslint`, `prettier` | 빌드·테스트 | MIT/Apache-2.0 |
| 파이썬 개발용: `pytest-homeassistant-custom-component`, `ruff` | 테스트·린트 | MIT 등 |

직접 구현(소형, 테스트 포함): TOTP, CBOR 인코더, CSV 파서, i18n 런타임, 검색 파서.
서버 런타임 의존성: 없음.

**목록 변경 기록** (2026-12-01, 사용자 위임으로 결정)
- 추가 승인: `@types/chrome`, `@types/node` — 타입 정의만 있고 번들에 들어가는 코드가 없다(개발용). `@types/chrome`은 확장을 다시 쓰는 M2에서 넣는다.
- 채택 안 함: `typescript-eslint`(와 `eslint`). 최신 8.74가 TypeScript `<6.1`만 지원해 이 저장소의 TypeScript 7과 맞지 않고, 개발 의존성이 100개 넘게 늘어난다. 대신 `tsc --strict` 추가 옵션과 소스 검사 테스트(`innerHTML`·`eval`·`unsafeHTML` 등 금지, I5·I9)로 같은 위험을 막는다. typescript-eslint가 TS 7을 정식 지원하면 다시 검토한다.
- 간접 의존성: `@zxcvbn-ts/core` → `fastest-levenshtein`, 언어 팩 → `@zxcvbn-ts/dictionary-compression`(둘 다 MIT, 같은 메인테이너 계열). `lit` → `lit-html`·`lit-element`·`@lit/reactive-element`·`@types/trusted-types`.

**목록 변경 기록** (2026-12-01, M2)
- 추가: `tldts` 7.5.4(2026-11-15 배포, 2주 이상) — 공개 접미사 목록(목록에 있던 패키지). `tldts`가 `tldts-core ^7.5.4`를 요구해 npm이 하루 된 7.6.4를 고르므로 `tldts-core` 7.5.4를 `@haskp/core`의 정확한 직접 의존성과 `overrides`로 고정했다(같은 메인테이너, MIT, 의존성 없음).
- 추가: `@types/chrome` 0.3.7(2026-10-27, 확장 개발용 타입) → 간접 `@types/har-format` 1.2.16(MIT, 타입만). 손으로 쓴 `chrome` 선언(`any`)은 지웠다.
- 확장이 패널과 같은 `lit` 3.3.3·`@mdi/js` 7.4.47을 쓴다(새 패키지 아님).

**목록 변경 기록** (2026-12-02, M3)
- 추가: `fflate` 0.8.3(2026-05-16 배포, 1PUX·Proton Pass zip 읽기), `qrcode-generator` 2.0.4(2025-08-07, TOTP QR). 둘 다 목록에 있던 패키지이고 의존성이 없다. `kdbxweb`이 쓰는 `fflate` 0.7.5는 그대로 간접 의존성이다.
- 데이터: EFF 큰 단어 목록(CC BY 3.0 US)을 KeePassXC 사본(7772단어) 그대로 옮겨 `packages/core/src/generator/eff-large-wordlist.ts`에 넣었다(NOTICE에 출처). 패키지가 아니다.

**목록 변경 기록** (2026-12-03, M5)
- 새 패키지 없음. 이 부록을 `packages/core/test/supply-chain.test.ts`가 코드로 검사한다: 직접 의존성 허용 목록, 정확한 버전(`overrides` 포함), 번들에 들어가는 패키지 집합과 라이선스, npm 레지스트리 주소와 `sha512` 무결성, 설치 스크립트, CI의 `npm ci`·`npm audit`. 패키지를 더하거나 올리면 이 테스트와 부록을 함께 고쳐야 통과한다.
- 기록 보완: M0부터 쓰던 간접 의존성 `@xmldom/xmldom` 0.8.15(`kdbxweb`, MIT, `overrides`로 고정)와 `@lit-labs/ssr-dom-shim` 1.6.0(`lit`, BSD-3-Clause)을 적는다. 번들에는 `fflate`가 두 판 들어간다(직접 0.8.3, `kdbxweb`의 0.7.5).
- 위 표의 개발용 `eslint`는 쓰지 않는다(2026-12-01 기록).

**목록 변경 기록** (2026-12-06, M10, 사용자 결정 "모두 추천안으로")
- 새 패키지 없음. 파이어폭스판 e2e는 `web-ext`·`geckodriver`·`selenium-webdriver` 없이 Playwright가 받는 파이어폭스를 직접 띄우고 Node 24 내장 `WebSocket`으로 WebDriver BiDi `webExtension.install`을 쓴다(`e2e/firefox/bidi.ts`). 엣지 e2e는 Playwright의 `msedge` 채널로 CI 러너에 깔린 엣지를 쓴다
- 명령줄 도구 `cli/haskp.py`는 파이썬 3.10 이상 표준 라이브러리만 쓴다(PyPI 배포 없음). 복호화·편집·병합은 사용자가 설치한 KeePassXC의 `keepassxc-cli`가 하며 저장소 의존성이 아니다. CI는 상호 운용 시험처럼 KeePassXC를 운영체제 패키지(`apt-get install keepassxc`)로 설치해 실제 병합을 시험한다
- HA 로그인 패스키를 내장하지 않으므로(부록 A-4) 서버 쪽 WebAuthn 패키지(`webauthn` 등)를 들이지 않는다. 서버 런타임 의존성은 그대로 0이다
