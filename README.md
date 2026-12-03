# HA Secure KeyPass

> 개발 중(M5 · 보안 점검까지 완료, 첫 릴리스 전). 외부 보안 감사는 받지 않았으니 중요한 금고는 다른 곳에도 사본을 두세요(KeePassXC로 열립니다). 보안 모델과 한계는 [SECURITY.md](SECURITY.md)에 있습니다.

Home Assistant에 비밀번호 금고를 **암호문으로만** 보관하고, 크롬 확장프로그램과 사이드바 패널에서 **브라우저 안에서만** 복호화해 쓰는 자체 호스팅 비밀번호 관리자입니다.

- 금고는 표준 **KDBX 4** 파일입니다. KeePassXC·KeePassDX에서도 그대로 열립니다.
- Home Assistant는 암호문 저장·리비전·백업만 맡고, 마스터 비밀번호나 평문을 받지 않습니다.
- 패널의 평문과 키 입력은 출처가 격리된 샌드박스 프레임 안에서만 다룹니다.

## 지금 되는 것 (M1–M5)

- 사이드바 **KeyPass** 패널에서 금고 만들기(마스터 비밀번호 강도 검사, 이 기기 기준 KDF 조정), 잠금 해제, 자동 잠금
- 항목 표: 저장일 · 사이트명 · 사이트 주소 · 계정 아이디 · 비밀번호(가림, 보기 버튼으로만 표시) · 사이트별 묶음(1번·2번 계정)
- 계정 추가·수정·삭제(휴지통), 복사 후 클립보드 자동 지우기, 한국어·영어 즉시 전환
- 금고는 `<config>/ha_secure_keypass/vaults/<id>/current.kdbx`에 KDBX 4로 저장되고, 덮어쓰기 전마다 백업이 남습니다. 이 파일을 KeePassXC로 바로 열 수 있습니다
- HTTP로 접속하면 잠금 해제 화면 대신 HTTPS 안내가 나옵니다
- **크롬 확장프로그램**(M2): Home Assistant 계정으로 로그인(OAuth + PKCE) → 툴바 버튼 → 지금 사이트의 계정 → 입력. 페이지에 입력한 계정을 "현재 페이지에서 가져오기"로 저장하면 암호화되어 HA에 올라가고 패널에 보입니다. 검색·상세·복사(클립보드 자동 지우기)·생성기·잠금·자동 잠금, 한국어·영어 즉시 전환
- 확장은 금고를 브라우저 안(offscreen 문서)에서만 열고, 최신 암호문을 브라우저에 캐시해 HA가 꺼져 있어도 잠금 해제·조회가 됩니다. 오프라인에서 고친 내용은 다시 연결되면 다른 기기의 변경과 합쳐 올립니다
- 패널 › 설정 › **연결된 브라우저**에서 로그인한 브라우저를 보고 해지할 수 있습니다(해지하면 그 브라우저의 HA 토큰이 지워집니다)
- **데이터 관리**(M3): 그룹·태그·휴지통·히스토리, 항목 전체 편집(첨부·아이콘·만료), KeePassXC 검색 문법, 생성기·패스프레이즈, TOTP, 금고 설정(암호·KDF·마스터 키·키 파일), 가져오기(KDBX·CSV·크롬·Bitwarden·1PUX·Proton Pass)·내보내기, 백업 되돌리기
- **페이지 연동**(M4, 선택 권한): 칸 아이콘·계정 메뉴, 저장·갱신 제안, 일회용 코드, 페이지 생성기, 오른쪽 클릭·단축키, 사이트 규칙, HTTP 기본 인증. 자동 입력·자동 제출은 기본 꺼짐
- **보안 강화**(M5): 간편 잠금 해제(확장은 패스키와 세션 PIN, 패널은 경고와 함께 선택). 마스터 키를 바꾸면 모두 폐기됩니다. 서버가 이전 버전을 내면 경고, 금고를 만들 때 비상 키트 인쇄, HA 수리 항목과 `ha_secure_keypass.lock_all` 서비스(모두 잠금)

릴리스 zip이 나오기 전에는 소스에서 빌드해 설치합니다(`npm ci && npm run build` 뒤 `custom_components/ha_secure_keypass`를 복사). 확장프로그램은 크롬 `chrome://extensions` → 개발자 모드 → "압축해제된 확장 프로그램 로드" → `packages/extension/dist`. 자세한 내용은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), 직접 확인하는 절차는 [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md).

설계와 일정은 [PLAN.md](PLAN.md), 기능 대응표는 [docs/PARITY.md](docs/PARITY.md), API와 메시지 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md), 기술 검증 결과는 [docs/spikes/](docs/spikes/), 개발 환경은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)에 있습니다.

<details>
<summary>English summary</summary>

HA Secure KeyPass is a self-hosted password manager for Home Assistant. Vaults
are standard KDBX 4 files that Home Assistant stores **encrypted only**; they
are decrypted in the Chrome extension and in a sandboxed panel frame, never on
the server. Status: M5 done (pre-release) — integration + sidebar panel,
KeePassXC-level data management (groups, tags, history, TOTP, generator,
import/export, backups), the Chrome extension with page integration, and the
security milestone: quick unlock with passkeys (WebAuthn PRF) and a session
PIN, rollback detection, an emergency kit, Home Assistant repairs and a
`lock_all` service. No external audit yet; keep a copy of important vaults.
See [SECURITY.md](SECURITY.md) for the threat model and known limits.

</details>

## 라이선스

GPL-3.0-or-later. 사용한 외부 작업은 [NOTICE](NOTICE)에 있습니다.
