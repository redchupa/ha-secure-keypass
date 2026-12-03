# HA Secure KeyPass

> 개발 중(M6 · 리포트와 HA 연동까지 완료, 첫 릴리스 전). 외부 보안 감사는 받지 않았으니 중요한 금고는 다른 곳에도 사본을 두세요(KeePassXC로 열립니다). 보안 모델과 한계는 [SECURITY.md](SECURITY.md)에 있습니다.

Home Assistant에 비밀번호 금고를 **암호문으로만** 보관하고, 크롬 확장프로그램과 사이드바 패널에서 **브라우저 안에서만** 복호화해 쓰는 자체 호스팅 비밀번호 관리자입니다.

- 금고는 표준 **KDBX 4** 파일입니다. KeePassXC·KeePassDX에서도 그대로 열립니다.
- Home Assistant는 암호문 저장·리비전·백업만 맡고, 마스터 비밀번호나 평문을 받지 않습니다.
- 패널의 평문과 키 입력은 출처가 격리된 샌드박스 프레임 안에서만 다룹니다.

## 지금 되는 것 (M1–M6)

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
- **리포트와 HA 연동**(M6): 상태 점검(KeePassXC 채점 규칙)·유출 확인(Have I Been Pwned, 비밀번호 해시의 앞 5자만 보냄)·통계·브라우저 통계, 대시보드용 **Lovelace 카드**(읽기 전용, 카드마다 잠금 해제), 통계 센서(관리자 옵션과 금고 소유자의 공개를 둘 다 켰을 때, 숫자만), 백업 서비스 `backup_now`·`prune_backups`, 진단, 새 브라우저가 연결되면 관리자에게 수리 알림(확인·연결 끊기)

릴리스 zip이 나오기 전에는 소스에서 빌드해 설치합니다(`npm ci && npm run build` 뒤 `custom_components/ha_secure_keypass`를 복사). 확장프로그램은 크롬 `chrome://extensions` → 개발자 모드 → "압축해제된 확장 프로그램 로드" → `packages/extension/dist`. 자세한 내용은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), 직접 확인하는 절차는 [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md).

설계와 일정은 [PLAN.md](PLAN.md), 기능 대응표는 [docs/PARITY.md](docs/PARITY.md), API와 메시지 명세는 [docs/PROTOCOL.md](docs/PROTOCOL.md), 기술 검증 결과는 [docs/spikes/](docs/spikes/), 개발 환경은 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)에 있습니다.

## 자동화 예시

통계 센서를 쓰려면 관리자가 설정 › 기기 및 서비스 › HA Secure KeyPass › 구성에서 **통계 센서**를 켜고, 금고 소유자가 패널의 금고 설정 › 잠금 화면 표시에서 **HA에 통계 공개**를 켭니다. 공개한 금고마다 금고 이름의 기기가 생기고 항목 수, 약한·재사용 비밀번호, 만료된 항목, 다음 만료, 마지막 수정 센서가 붙습니다(제목·주소·비밀번호는 없습니다). 숫자는 패널에서 그 금고를 열 때 갱신됩니다.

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

<details>
<summary>English summary</summary>

HA Secure KeyPass is a self-hosted password manager for Home Assistant. Vaults
are standard KDBX 4 files that Home Assistant stores **encrypted only**; they
are decrypted in the Chrome extension and in a sandboxed panel frame, never on
the server. Status: M6 done (pre-release) — integration + sidebar panel,
KeePassXC-level data management (groups, tags, history, TOTP, generator,
import/export, backups), the Chrome extension with page integration, the
security milestone (quick unlock with passkeys and a session PIN, rollback
detection, an emergency kit, repairs, a `lock_all` service), and reports and
Home Assistant integration: health check, Have I Been Pwned check (only five
characters of each password's SHA-1 leave the browser), statistics, a
read-only Lovelace card, opt-in statistics sensors for automations (example
automations above), backup services, diagnostics and a repair notice for
every newly connected browser. No external audit yet; keep a copy of
important vaults.
See [SECURITY.md](SECURITY.md) for the threat model and known limits.

</details>

## 라이선스

GPL-3.0-or-later. 사용한 외부 작업은 [NOTICE](NOTICE)에 있습니다.
