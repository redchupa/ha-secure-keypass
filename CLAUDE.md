# Claude 세션 부트스트랩 — ha-secure-keypass

> 새 Claude Code 세션이 이 폴더를 열 때 자동으로 읽는 컨텍스트입니다.

## 프로젝트 한 줄

Home Assistant에 비밀번호 금고(KDBX 4)를 암호문으로 보관하고, 크롬 확장프로그램과 사이드바 패널에서 **클라이언트 측에서만** 복호화해 쓰는 자체 호스팅 비밀번호 관리자. HACS 통합 `ha_secure_keypass` + MV3 확장프로그램.

## 현재 상태

| 날짜 | 상태 |
|---|---|
| 2026-12-01 | 계획 완료(`PLAN.md`, `docs/PARITY.md`). 코드 없음. 깃 저장소 아님. **다음: M0** |
| 2026-12-01 | **M0 완료(로컬 검증)**. 스파이크 S1–S6 모두 통과, 대체안 적용 없음(S6은 kdbxweb 병합 보완 2건을 동기화 엔진에 넣음) — `docs/spikes/`. 모노레포·TS 7·Vite 8·Vitest·ruff·pytest·CI 워크플로·`https://ha.test`/WSL 개발 환경. 빈 통합이 HA 2026.11.3에 로드됨(설정 흐름 → `loaded`), hassfest 0건, pytest 7·vitest 22 통과, `npm audit` 0건. 공개 저장소 `redchupa/ha-secure-keypass` 생성·푸시(`main`), **CI 첫 실행 전부 통과**(hassfest, HACS, ruff·pytest, JS 감사·린트·테스트·빌드, KeePassXC 2.7.10 CLI 양방향 상호 운용). 참고 사본 `keepassxc-browser/`(1.10.4.1) 받고 PARITY G-2 보강. 사용자 확인·결정 대기: 실제 크롬 수동 확인(S2–S5), 최소 HA 버전(A-8), 허용 목록 밖 `@types/chrome`·`@types/node`·`typescript-eslint`, S6 충돌 처리 방식. **다음: M1** |
| 2026-12-01 | **M1 완료(서버와 패널 MVP)**. 사용자 위임 결정: 최소 HA 2026.10.0(A-8), S6 충돌 처리 확정(A-9), 부록 C에 `@types/chrome`·`@types/node` 추가, `typescript-eslint`는 TS 7 미지원이라 채택 안 함(소스 검사 테스트로 대체). 통합: 인덱스·블롭 저장소(원자적 쓰기, 0600/0700), KDBX 바깥 헤더 검사, HTTP API·WS 명령, 백업 링·휴지통, 옵션 흐름, 패널 등록. 프레임(Lit): 금고 만들기(벤치마크·zxcvbn), 잠금 해제, 항목 표(저장일·사이트명·주소·아이디·마스킹·보기 버튼), 추가·수정·삭제, 복사·클립보드 지우기, 사이트별 묶음, 설정, 자동 잠금, 언어 전환(한·영). 셸: 통신, 테마·언어 전달, HTTPS 안내, 오프라인 암호문 보관(IndexedDB). 수락: pytest 77(다른 사용자 403·412·428·413·KDBX 아닌 업로드 거부·백업 생성·정리·I1), vitest 93(I2·I9 포함), e2e 8 + KeePassXC 양방향 2(CI), 실제 HA 2026.11.3 확인 10/10(`scripts/verify-dev-ha.mjs`, HTTP는 HTTPS 안내만), hassfest 0건, **CI 4개 워크플로 통과**(`9ce512d`, e2e 10/10 — KeePassXC 2.7.10 양방향 포함). M0 S2 하네스와 `spikes/`는 실제 패널로 대체해 지움(커밋 `a2034c4`에 남음). **다음: M2** |

마일스톤을 끝낼 때마다 이 표에 한 줄을 추가한다(끝난 마일스톤, 통과한 수락 테스트, 다음 작업).

## 작업 시작 시

1. `PLAN.md` 정독 — 특히 §4.2 설계 결정, §4.3 불변식, §6 마일스톤, 부록 A·C
2. `docs/PARITY.md` — 구현할 기능과 원본 위치
3. `../MASTER_PLAN.md` — 모든 레포 공통 규칙(보안, 후원 메타, 무료, 코드 스타일, 다국어)
4. 위 표에서 진행 중인 마일스톤을 확인하고 `PLAN.md` §6의 작업을 순서대로 진행

## 바꾸면 안 되는 것 (사용자 승인 필요)

- 서버는 평문 비밀·마스터 비밀번호·파생 키를 받지 않는다. 금고 본문은 불투명한 KDBX 바이트뿐이다
- 패널의 평문과 키 입력은 샌드박스 프레임 안에만 있다. 프레임에 `allow-same-origin`을 넣지 않는다
- 콘텐츠 스크립트는 금고 전체를 받지 않는다. 입력 대상 출처는 서비스워커가 `sender`로 계산한다
- 암호 프리미티브·포맷을 직접 만들지 않는다 (`kdbxweb`, WebCrypto, `hash-wasm`만)
- 원격 코드·CDN·`eval` 금지. 의존성은 `PLAN.md` 부록 C 허용 목록 안에서만
- 비밀을 로그·진단·이벤트·엔티티 속성에 넣지 않는다
- 변경 사항을 조용히 버리지 않는다(동기화 충돌은 병합하거나 충돌 파일로 남긴다)

전체 목록은 `PLAN.md` §4.3의 I1–I10. 각 불변식에는 자동 테스트가 있어야 한다.

## 저장소에 넣지 않는 것

- 실제 Home Assistant 주소, 사설 IP, 도메인, 토큰, 비밀번호, 실명, 이메일
- 실제 금고 파일. 테스트 금고는 합성 데이터만 (`example.com`, `user@example.com`)
- 확장프로그램 서명 개인키(`.pem`), `.env`
- 참고 사본 `ha-webauthn-mfa/`, `keepassxc/`, `keepassxc-browser/` (`.gitignore`에 등록됨)

예외로 공개하는 것: 후원 메타(기기 엔트리, README 후원 섹션) — `../MASTER_PLAN.md` 참고.

## 폴더 안내

| 경로 | 내용 |
|---|---|
| `PLAN.md` | 개발 계획서 |
| `docs/PARITY.md` | KeePassXC · KeePassXC-Browser · ha-webauthn-mfa 기능 대응표 |
| `docs/PROTOCOL.md` | HTTP API, WebSocket, 셸 ↔ 프레임 메시지, 동기화 흐름(M1 구현 기준) |
| `docs/spikes/` | M0 기술 검증 결과(S1–S6), 사용자 확인 절차 |
| `locales/` | 패널·확장 UI 문자열 원본(en, ko) |
| `e2e/` | Playwright e2e: 실제 셸·프레임 + 가짜 HA API(`e2e/harness`) |
| `docs/DEVELOPMENT.md` | 개발 환경(WSL/Docker), 스파이크 재실행, hassfest 로컬 실행 |
| `ha-webauthn-mfa/` | 참고 사본 (MIT). 패널·설정 흐름·저장소·번역·CI 패턴 |
| `keepassxc/` | 참고 사본 (GPL). 기능 명세(`docs/topics/`)와 알고리즘(`src/browser/`, `src/core/`) |
| `keepassxc-browser/` | 참고 사본 (GPL, 1.10.4.1). 확장 UX·폼 감지·자동완성·배너·사이트별 설정·단축키(`keepassxc-browser/` 하위) |
| `../ha_secure_space/` | 본인 통합. 패널 등록, WebSocket 명령, 10개 언어, README 구성 |

저장소 구조는 `PLAN.md` §5를 따른다. 남은 스파이크 스크립트(`scripts/spike-*.mjs`, S3·S4·S5)는 배포물에 들어가지 않는다. 실제 HA 확인은 `scripts/verify-dev-ha.mjs`.

## 코드 원칙

- 파이썬: HA 커스텀 통합 표준, `entry.runtime_data`, 파일 입출력은 executor, 런타임 의존성 0
- 타입스크립트: `packages/core`에 로직을 두고 패널(프레임)과 확장프로그램이 함께 쓴다
- 가독성 우선. 주석·식별자는 영어, 사용자에게 보이는 문자열은 번역 파일(`locales/`, `translations/`)
- 금고에서 나온 문자열은 모두 신뢰하지 않는 입력으로 렌더링한다
- KeePassXC 코드를 옮길 때는 라이선스(GPL-3.0-or-later)와 출처 표기를 지킨다. 아이콘·번역 파일은 가져오지 않는다

## 사용자와의 약속

- 변경 전 현재 상태를 확인한다
- 스파이크가 실패하면 대체안을 적용하기 전에 알린다
- 커밋은 요청받았을 때만 한다. 푸시, 원격 저장소 생성, 릴리스, 스토어 등록은 승인 후에 한다
- 유료 API·서비스를 쓰지 않는다

## 다음 단계

`PLAN.md` §10의 "다음 세션 시작 프롬프트"를 첫 메시지로 쓴다.
