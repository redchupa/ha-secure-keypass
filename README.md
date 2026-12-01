# HA Secure KeyPass

> 개발 중(M2 · 서버·패널·크롬 확장프로그램 MVP 완료). 보안 점검(M5) 전이므로 아직 실제 비밀번호를 넣지 마세요.

Home Assistant에 비밀번호 금고를 **암호문으로만** 보관하고, 크롬 확장프로그램과 사이드바 패널에서 **브라우저 안에서만** 복호화해 쓰는 자체 호스팅 비밀번호 관리자입니다.

- 금고는 표준 **KDBX 4** 파일입니다. KeePassXC·KeePassDX에서도 그대로 열립니다.
- Home Assistant는 암호문 저장·리비전·백업만 맡고, 마스터 비밀번호나 평문을 받지 않습니다.
- 패널의 평문과 키 입력은 출처가 격리된 샌드박스 프레임 안에서만 다룹니다.

## 지금 되는 것 (M1–M2)

- 사이드바 **KeyPass** 패널에서 금고 만들기(마스터 비밀번호 강도 검사, 이 기기 기준 KDF 조정), 잠금 해제, 자동 잠금
- 항목 표: 저장일 · 사이트명 · 사이트 주소 · 계정 아이디 · 비밀번호(가림, 보기 버튼으로만 표시) · 사이트별 묶음(1번·2번 계정)
- 계정 추가·수정·삭제(휴지통), 복사 후 클립보드 자동 지우기, 한국어·영어 즉시 전환
- 금고는 `<config>/ha_secure_keypass/vaults/<id>/current.kdbx`에 KDBX 4로 저장되고, 덮어쓰기 전마다 백업이 남습니다. 이 파일을 KeePassXC로 바로 열 수 있습니다
- HTTP로 접속하면 잠금 해제 화면 대신 HTTPS 안내가 나옵니다
- **크롬 확장프로그램**(M2): Home Assistant 계정으로 로그인(OAuth + PKCE) → 툴바 버튼 → 지금 사이트의 계정 → 입력. 페이지에 입력한 계정을 "현재 페이지에서 가져오기"로 저장하면 암호화되어 HA에 올라가고 패널에 보입니다. 검색·상세·복사(클립보드 자동 지우기)·생성기·잠금·자동 잠금, 한국어·영어 즉시 전환
- 확장은 금고를 브라우저 안(offscreen 문서)에서만 열고, 최신 암호문을 브라우저에 캐시해 HA가 꺼져 있어도 잠금 해제·조회가 됩니다. 오프라인에서 고친 내용은 다시 연결되면 다른 기기의 변경과 합쳐 올립니다
- 패널 › 설정 › **연결된 브라우저**에서 로그인한 브라우저를 보고 해지할 수 있습니다(해지하면 그 브라우저의 HA 토큰이 지워집니다)

릴리스 zip이 나오기 전에는 소스에서 빌드해 설치합니다(`npm ci && npm run build` 뒤 `custom_components/ha_secure_keypass`를 복사). 확장프로그램은 크롬 `chrome://extensions` → 개발자 모드 → "압축해제된 확장 프로그램 로드" → `packages/extension/dist`. 자세한 내용은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), 직접 확인하는 절차는 [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md).

설계와 일정은 [PLAN.md](PLAN.md), 기능 대응표는 [docs/PARITY.md](docs/PARITY.md), API와 메시지 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md), 기술 검증 결과는 [docs/spikes/](docs/spikes/), 개발 환경은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)에 있습니다.

<details>
<summary>English summary</summary>

HA Secure KeyPass is a self-hosted password manager for Home Assistant. Vaults
are standard KDBX 4 files that Home Assistant stores **encrypted only**; they
are decrypted in the Chrome extension and in a sandboxed panel frame, never on
the server. Status: M2 done — integration + sidebar panel (create/unlock
vaults, login table with masked passwords, add/edit/delete, auto-lock) and the
Chrome extension (sign in with Home Assistant via OAuth + PKCE, fill the
current site's login from the toolbar, save a typed login, search, copy,
generator, offline cache, merge with edits from other devices, connected
browsers that can be revoked from the panel), Korean/English. Do not store
real secrets before the security review (M5).

</details>

## 라이선스

GPL-3.0-or-later. 사용한 외부 작업은 [NOTICE](NOTICE)에 있습니다.
