# HA Secure KeyPass

> 개발 중(M0 · 골격과 기술 검증). 아직 실제 비밀번호를 넣지 마세요.

Home Assistant에 비밀번호 금고를 **암호문으로만** 보관하고, 크롬 확장프로그램과 사이드바 패널에서 **브라우저 안에서만** 복호화해 쓰는 자체 호스팅 비밀번호 관리자입니다.

- 금고는 표준 **KDBX 4** 파일입니다. KeePassXC·KeePassDX에서도 그대로 열립니다.
- Home Assistant는 암호문 저장·리비전·백업만 맡고, 마스터 비밀번호나 평문을 받지 않습니다.
- 패널의 평문과 키 입력은 출처가 격리된 샌드박스 프레임 안에서만 다룹니다.

설계와 일정은 [PLAN.md](PLAN.md), 기능 대응표는 [docs/PARITY.md](docs/PARITY.md), 기술 검증 결과는 [docs/spikes/](docs/spikes/), 개발 환경은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)에 있습니다.

<details>
<summary>English summary</summary>

HA Secure KeyPass is a self-hosted password manager for Home Assistant. Vaults
are standard KDBX 4 files that Home Assistant stores **encrypted only**; they
are decrypted in the Chrome extension and in a sandboxed panel frame, never on
the server. Status: early development (M0). Do not store real secrets yet.

</details>

## 라이선스

GPL-3.0-or-later. 사용한 외부 작업은 [NOTICE](NOTICE)에 있습니다.
