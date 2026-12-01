# HA Secure KeyPass

> 개발 중(M1 · 서버와 패널 MVP 완료, 다음은 확장프로그램). 보안 점검(M5) 전이므로 아직 실제 비밀번호를 넣지 마세요.

Home Assistant에 비밀번호 금고를 **암호문으로만** 보관하고, 크롬 확장프로그램과 사이드바 패널에서 **브라우저 안에서만** 복호화해 쓰는 자체 호스팅 비밀번호 관리자입니다.

- 금고는 표준 **KDBX 4** 파일입니다. KeePassXC·KeePassDX에서도 그대로 열립니다.
- Home Assistant는 암호문 저장·리비전·백업만 맡고, 마스터 비밀번호나 평문을 받지 않습니다.
- 패널의 평문과 키 입력은 출처가 격리된 샌드박스 프레임 안에서만 다룹니다.

## 지금 되는 것 (M1)

- 사이드바 **KeyPass** 패널에서 금고 만들기(마스터 비밀번호 강도 검사, 이 기기 기준 KDF 조정), 잠금 해제, 자동 잠금
- 항목 표: 저장일 · 사이트명 · 사이트 주소 · 계정 아이디 · 비밀번호(가림, 보기 버튼으로만 표시) · 사이트별 묶음(1번·2번 계정)
- 계정 추가·수정·삭제(휴지통), 복사 후 클립보드 자동 지우기, 한국어·영어 즉시 전환
- 금고는 `<config>/ha_secure_keypass/vaults/<id>/current.kdbx`에 KDBX 4로 저장되고, 덮어쓰기 전마다 백업이 남습니다. 이 파일을 KeePassXC로 바로 열 수 있습니다
- HTTP로 접속하면 잠금 해제 화면 대신 HTTPS 안내가 나옵니다

릴리스 zip이 나오기 전에는 소스에서 빌드해 설치합니다(`npm ci && npm run build` 뒤 `custom_components/ha_secure_keypass`를 복사). 자세한 내용은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

설계와 일정은 [PLAN.md](PLAN.md), 기능 대응표는 [docs/PARITY.md](docs/PARITY.md), API와 메시지 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md), 기술 검증 결과는 [docs/spikes/](docs/spikes/), 개발 환경은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)에 있습니다.

<details>
<summary>English summary</summary>

HA Secure KeyPass is a self-hosted password manager for Home Assistant. Vaults
are standard KDBX 4 files that Home Assistant stores **encrypted only**; they
are decrypted in the Chrome extension and in a sandboxed panel frame, never on
the server. Status: M1 done (integration + sidebar panel: create/unlock vaults,
login table with masked passwords, add/edit/delete, auto-lock, Korean/English).
The Chrome extension comes next (M2). Do not store real secrets before the
security review (M5).

</details>

## 라이선스

GPL-3.0-or-later. 사용한 외부 작업은 [NOTICE](NOTICE)에 있습니다.
