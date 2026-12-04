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

| 2026-12-01 | **M2 완료(크롬 확장프로그램 MVP)**. 통합: 기기 레지스트리(`devices.py`, `POST /devices`는 헤더만·요청의 리프레시 토큰에 묶음, WS `devices/list|rename|revoke`, 해지 = `async_remove_refresh_token`, 이벤트 `device_revoked`). 패널: 설정 › 연결된 브라우저(이름 바꾸기·해지). core: `urlmatch`(KeePassXC 규칙 포팅, `tldts` 7.5.4), 브라우저용 `vault/logins`, `SyncClient` 보완 2건(업로드 중 편집이 dirty에서 빠지던 경쟁 조건, 같은 초 변경은 실제로 고친 쪽이 이김 — 편집 id 기록). 확장 재작성: 옵션(주소 여러 개·주소별 선택 호스트 권한·OAuth PKCE/장기 토큰·기기 이름·금고·보안·언어), offscreen `VaultEngine`(HA REST·WS 직접, IndexedDB 암호문 캐시·pending, 412 병합 재시도, 오프라인 유지), 팝업(Lit: 사이트 계정 → 입력, 검색, 상세·복사, 현재 페이지에서 가져오기·갱신 확인, 생성기, 잠금), 툴바 상태 4가지, 자동 잠금(alarms·idle), 한·영 즉시 전환. 수락: pytest 100(77 + 기기 23), vitest 302(+8 건너뜀; URL 매칭 164, 엔진 15, I3·I4·I5 16 포함), e2e 22(패널 11 + 확장 11: 테스트 로그인 페이지 입력, 확장 저장 → 패널·패널 수정 → 확장, 동시 수정 양쪽 유지, HA 꺼짐 캐시 잠금 해제·조회, 해지 → 로그아웃), 실제 HA 2026.11.3 확인 13/13(`scripts/verify-dev-ha-extension.mjs`) + M1 패널 확인 통과, **CI 4개 워크플로 통과**(`eb9fed9`, e2e 22/22 — 확장 11, KeePassXC 2.7.10 양방향 포함). 발견: offscreen 문서엔 `chrome.runtime` 메시지만 있음(`getURL`·`getManifest` 금지), 막 만든 offscreen은 리스너 등록 전 메시지를 놓침(서비스워커가 재전송). 스파이크 스크립트 `spike-s3`·`spike-s4-s5`는 실제 확장으로 대체해 지움. 남은 사용자 확인: [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md)(실제 크롬, S3–S5 포함). **다음: M3** |
| 2026-12-02 | **실제 크롬 확인**([docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 16개). 사용자 위임으로 Claude가 브랜드 크롬 158 + 개발용 HA로 직접 했다(`--enable-unsafe-extension-debugging` + CDP `Extensions.loadUnpacked`, 권한 창 허용은 주소 권한을 미리 넣은 정식 빌드 사본으로 대신). 15개 통과, 15번(해지)은 부분 통과 — **해지해도 열려 있던 금고가 잠기지 않는다**(서버가 리프레시 토큰을 먼저 지워 WebSocket이 닫힌 뒤 `device_revoked`를 보내고, 확장은 토큰이 거부돼도 엔진을 잠그지 않음. e2e 가짜 HA는 연결을 닫지 않아 못 잡음). S3(워커가 30초 만에 스스로 멈춘 뒤에도 금고 유지)·S4(세 주소에서 로그인·로그아웃 토큰 삭제)·S5(LAN 사설 IP HTTP·HTTPS, 추가 창 없음) 통과. 남은 사람 확인: 권한 창 허용 클릭, 2단계 인증 HA, 공인 인증서 HTTPS. **다음: 해지 시 잠금 수정 → M3** |
| 2026-12-02 | **해지 시 잠금 수정**(실제 크롬 15번). 서버: `device_revoked`를 먼저 보내고 1초 뒤 토큰 삭제(`REVOKE_EVENT_GRACE_SECONDS`. HA는 토큰을 지우는 순간 그 WebSocket을 닫고 못 보낸 메시지를 버린다). 확장: 금고가 로그인보다 오래 열려 있지 않는다 — 로그인이 끝나면(로그아웃·해지·토큰 거부) 어떤 경로든 잠그고 캐시 정리(storage 리스너), 엔진은 `not_logged_in`을 오프라인으로 보지 않음(캐시로 열지 않고, 동기화 중이면 스스로 잠금), WS `auth_invalid` 뒤 토큰 갱신(시도 횟수 계산이 어긋나 죽은 토큰을 30–60초마다 다시 써서 HA에 실패한 로그인이 쌓이던 문제), 로그아웃으로 보는 갱신 거부는 HA의 400 `invalid_grant`·`invalid_request`, 403 `access_denied`만. 수락: pytest 101(해지된 브라우저의 구독이 끊기기 전에 이벤트를 받음 — 옛 순서에서는 실패), vitest 307(+8 건너뜀), e2e 확장 12(해지로 바로 잠김·다시 로그인하면 마스터 비밀번호, 이벤트를 놓쳐도 잠김), 실제 HA 2026.11.3 19/19(해지 0.12초, HA 프로필에서 토큰 삭제 4.5초 만에 잠김, 해지 뒤 실패한 로그인 없음), **CI 4개 워크플로 통과**(`dbc1137`, e2e 23/23 — KeePassXC 2.7.10 양방향 포함). **다음: M3** |
| 2026-12-03 | **M3 완료(데이터 관리 기능, KeePassXC 대응 I)**. core: 그룹(중첩)·태그·휴지통(이전 그룹으로 복원)·히스토리(개수·크기 한도)·복제(접미사·참조·히스토리)·이동, 항목 전체 편집(보호 속성·첨부·기본 아이콘 69개 ↔ MDI·사용자 아이콘·만료·색), 검색 문법 전체(`EntrySearcher` 포팅)·저장된 검색(`KPXC_SavedSearch`), 자리표시자·`{REF:}`·`{T-CONV}`·`{T-REPLACE-RX}`(확장 입력 값에도), 생성기 전체·EFF 패스프레이즈·강도(zxcvbn + 무작위 구간 글자 집합 보정), TOTP(RFC 6238·Steam·구형 형식, QR), 금고 설정(일반·휴지통·히스토리·암호·KDF·압축·KDBX 4로 올리기·마스터 키·키 파일), 가져오기(KDBX 그룹 복사·별도 금고, CSV 매핑 + 크롬·엣지·파이어폭스, Bitwarden 암호화 포함, 1PUX, Proton Pass)·내보내기(KDBX·CSV·XML·HTML). 통합: 패널 설정 `prefs` 확장(열·미리보기·숨김·생성기 등), 마스터 키 변경 업로드 헤더 → `credentials_epoch`. 패널: 사이드바(그룹·태그·저장된 검색), 열 선택·정렬, 미리보기, 항목 편집 6탭, 금고 설정, 백업 목록·내려받기·되돌리기, 가져오기·내보내기, 앱 설정. 확장: 키 파일(팝업·옵션에서 선택, "이 브라우저에 기억" = 복합 키의 32바이트만, 로그아웃하면 삭제). 발견: kdbxweb이 32바이트 키 파일 버퍼를 제자리에서 XOR한다(같은 버퍼로 다시 시도하면 실패 → `makeCredentials`가 사본을 넘김), kdbxweb `pushHistory`가 사용자 데이터·품질 플래그를 빠뜨린다, Lit `styleMap`이 프레임 CSP에 막힌다(CSSOM 지시자), zxcvbn-ts가 무작위 비밀번호를 "약함"으로 본다, KeePassXC XML 내보내기는 KDBX 4 첨부 데이터를 빼고 `_LAST_MODIFIED`는 불러올 때마다 새로 찍는다(보존 검사는 `attachment-export`로 첨부를 읽고 그 키는 비교에서 뺌). 수락: pytest 104, vitest 407(+12 건너뜀; RFC 6238 벡터, 형식별 왕복, 검색·자리표시자·생성기, demo.kdbx 필드 보존), e2e 31(패널 M3 7, 확장 키 파일 1, KeePassXC 2.7.10 양방향 2 포함), KeePassXC 2.7.10 CLI 보존·CSV 비교·XML 가져오기 3(CI), 실제 HA 2026.11.3 패널 14/14(M3 4개 추가)·확장 19/19, **CI 4개 워크플로 통과**(`f08e876`). 남은 사람 확인: 팝업에서 키 파일 창([docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 17번). **다음: M4** |
| 2026-12-03 | **M4 완료(확장프로그램 고급 기능, KeePassXC-Browser 대응)**. 2단계 "모든 사이트" 선택 권한을 켜면 콘텐츠 스크립트를 실행 중에 등록(모든 프레임, 끄면 지움)하고 `chrome.storage`는 신뢰 컨텍스트 전용으로 고정. 페이지 연동: 칸 아이콘·계정 메뉴(확장 출처 iframe, 닫힌 섀도 루트, 동적 URL — 콘텐츠 스크립트는 계정 수만 받고 값은 고른 한 항목만 메뉴를 연 한 문서로), 클릭재킹 방지(IntersectionObserver v2, 0.4초 이상 완전히 보일 때만 누름), 다른 출처 iframe은 그 프레임 주소로 찾고 확인 클릭, 저장·갱신 제안 막대(2단계 아이디 이어 받기, 이 사이트 안 함, 기본 그룹·매번 묻기, 사이트 아이콘 선택), TOTP 아이콘·입력, 페이지 생성기, 오른쪽 클릭 메뉴·단축키 8개, 직접 고른 칸, 사이트 규칙(무시 단계·아이디만·개선된 칸 찾기·iframe 허용, 미리 정의된 목록은 GPL 표기), 최적 일치만·만료 계정, 접근 확인(선택, KeePassXC `KeePassXC-Browser Settings` JSON), HTTP 기본 인증(`webRequestAuthProvider` 선택 권한), 팝업 TOTP·삭제·그룹 선택. 자동 입력·자동 제출·HTTP 자동 전송·TOTP 자동 입력은 기본 꺼짐(I10). core·패널: 항목·그룹 브라우저 옵션(KeePassXC와 같은 키), 추가 주소 `KP2A_URL*`, `KPH:` 칸. 발견: 메뉴·막대가 자기 iframe보다 크면 IO v2가 "완전히 보임"을 주지 않아 영영 누를 수 없다(프레임 크기를 맞춤, 막대는 `box-sizing: border-box`), 2단계 로그인에서 페이지가 칸을 바꾼 직후 남은 아이콘이 다른 칸 위에 그려진다(보이는 칸만 반응, 바뀌면 바로 다시 놓음), 페이지가 스스로 `requestSubmit()`해도 신뢰된 submit 이벤트가 나온다(30초 안에 사용자 입력이 있었던 양식만 저장 제안). 수락: pytest 104, vitest 427(+12 건너뜀; 페이지 연동 13 포함), e2e 50(확장 M4 18: 단일 폼·2단계·SPA·같은/다른 출처 iframe·섀도 DOM·클릭재킹 2종·TOTP·생성기·저장/갱신 막대·HTTP 인증, 패널 브라우저 옵션 1, KeePassXC 2.7.10 양방향 2 포함), 실제 HA 2026.11.3 패널 14/14·확장 19/19(회귀), **CI 4개 워크플로 통과**(`220dee5`). 남은 사람 확인: [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 18–24(권한 창, 오른쪽 클릭, 단축키, 크롬 비밀번호 저장 끄기 등). 미룬 것: 키 제한 `BrowserRestrictKey`(M9), 패스키 무시(M8). **다음: M5** |
| 2026-12-03 | **M5 완료(보안 강화와 간편 잠금 해제)**. core: 간편 잠금 묶음(복합 키 구성요소를 AES-256-GCM으로 봉함, 키는 WebAuthn PRF→HKDF-SHA256 또는 PIN→Argon2id, 종류·금고·`credentials_epoch`를 AAD로 묶어 마스터 키가 바뀌면 모두 무효), WebAuthn PRF 등록·사용. 통합: `quick_unlock/list|put|delete`(불투명, 사용자·금고당 10개, 다른 epoch 409, 마스터 키 변경 업로드가 그 금고 묶음 삭제), 수리 항목 4개(`issues.py`: 안전하지 않은 연결·약한 KDF·저장 한도 80%·패널 파일 없음, 개수만), 관리자 서비스 `lock_all`(모든 사용자). 패널: 패스키 간편 잠금 해제(경고 뒤 선택, 셸이 WebAuthn — I2의 문서화된 예외), 롤백 감지(셸 localStorage의 마지막 리비전, 받아들일 때까지 경고, 열린 동안이면 업로드 멈춤), 비상 키트(만들기 마지막·금고 설정, 비밀 없음, 인쇄·정적 HTML). 확장: 패스키(옵션에서 등록, 별도 창에서 해제, IndexedDB), 세션 PIN(`storage.session`, 5회, `lock_all`·로그아웃·해지·마스터 키 변경 때 삭제), 캐시 리비전 기준 롤백 상태. 보안 점검: 불변식 점검표(I1–I10마다 테스트 2개 이상, PLAN과 대조), 메시지 스키마 퍼징, 공급망 테스트(부록 C·정확한 버전·라이선스·설치 스크립트 없음), 소스 검사 확대(WebCrypto·암호 import), [SECURITY.md](SECURITY.md). 발견: 샌드박스 프레임(불투명 출처)은 WebAuthn을 못 한다(셸이 대신), RP ID는 도메인이어야 한다(`127.0.0.1` 불가), 크롬은 포커스된 탭에서만 WebAuthn에 답한다, 팝업은 OS 확인 창이 뜨면 닫힌다(별도 창), 가상 인증기는 사용자 확인을 한 번 실패시키면 계속 실패한다, 퍼징으로 상속된 속성 이름이 허용 목록을 통과하던 문제를 찾았다(`Object.hasOwn`), `lock_all`은 그 순간 구독 중인 곳에만 간다(막 잠금을 풀어 아직 구독 전이면 못 받음 — 문서화, 실제 HA 스크립트는 3초 기다림), HA 코어는 WebSocket 디버그 로그에 메시지를 모두 남긴다(패스키 이름·암호화된 묶음 포함 — 알려진 한계로 문서화. CI는 `pytest -v`라 연결 전에 디버그가 켜져 로컬 `-q`에서 통과한 로그 검사가 CI에서만 실패했다). 수락: pytest 134, vitest 559(+12 건너뜀), e2e 58(패널 M5 4·확장 M5 4, KeePassXC 2.7.10 양방향 2 포함), hassfest 0, npm audit 0, 실제 HA 2026.11.3 패널 20/20(M5 6: 패스키 저장·해제, 마스터 키 변경 시 삭제, 비상 키트, 수리 항목, `lock_all`)·확장 22/22(M5 3: 세션 PIN, `lock_all` 23 ms, PIN 삭제), **CI 4개 워크플로 통과**(`5e148b5`). 남은 사람 확인: [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 25–30(실제 인증기·사파리·인쇄 창·`lock_all` 서비스). **다음: M6** |
| 2026-12-03 | **놓친 "모두 잠그기"도 잠금**(M5 뒤 수정). `lock_all`이 실시간 이벤트뿐이라 그 순간 구독 중이 아니던 패널·확장(오프라인, 다시 연결 중, 막 잠금을 풀어 구독 전)은 열린 채 남았다. 서버: 요청을 인덱스에 센다(서비스는 `lock_seq_all`, WebSocket `lock_all`은 사용자별 `lock_seq_users`. 늘기만 하고 재시작해도 남음), 모든 `subscribe`의 첫 이벤트 `lock_state{lock_seq}`, `lock_requested{lock_seq}`, `GET /vaults`의 `lock_seq`. 패널: 셸이 첫 `lock_state`를 기준으로 삼고 HA 프런트엔드가 다시 구독할 때 횟수가 다르면 프레임을 잠금(프레임 프로토콜 그대로). 확장: 마지막으로 본 횟수를 IndexedDB에 두고 `lock_state`·금고 목록·동기화에서 다른 값을 보면 잠그고 PIN 삭제. 세션 PIN은 정할 때의 횟수에 묶여 금고가 잠긴 동안 실행된 "모두 잠그기"에도 거부·삭제(`pin_lock_all`). 옛 통합(횟수 없음)은 전과 같다. 발견: 잠긴 동안 엔진이 PIN을 미리 지우면 팝업이 열리며 금고 목록을 새로 받는 순간 PIN이 사라져 "PIN이 없다"는 엉뚱한 안내가 나온다(잠긴 동안은 횟수만 적고, PIN은 쓸 때 이유와 함께 거부). 수락: pytest 137, vitest 574(+12 건너뜀), e2e 61(패널 재연결 1·확장 오프라인 1·PIN 1 추가, KeePassXC 2.7.10 양방향 2 포함), 실제 HA 2026.11.3 패널 21/21(연결을 멈춘 동안 서비스 → 다시 연결 0.8초 만에 잠김)·확장 23/23(잠긴 동안 "모두 잠그기" → PIN 거부, 3초 대기 없앰), hassfest 0, **CI 4개 워크플로 통과**(`4366c38`). 남은 사람 확인: [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 31(실제 네트워크 끊김). **다음: M6** |
| 2026-12-04 | **M6 완료(리포트와 HA 연동)**. core: 리포트(`reports/`, KeePassXC 포팅·GPL 표기) — 상태 점검(KeePassXC 채점: zxcvbn 엔트로피, 재사용 −15×(n−1)·상한 74, 만료 0점, 30일 안 만료 상한 70·하루 −2, "좋음" 미만만), HIBP 범위 조회, 통계, 브라우저 통계, 리포트에서 제외(4.1 `QualityCheck`·그 전 `KnownBad`), 금고 설정 › 유지 관리(쓰지 않는 사용자 아이콘). HIBP: 프레임은 SHA-1 앞 5자리만 내보내고(`hibp_range`) 셸이 `Add-Padding`·쿠키·리퍼러 없이, 리디렉션을 거부하며 묻는다. 통합: 소유자의 "HA에 통계 공개"(`publish_stats`)와 패널의 `stats/report`(개수·다음 만료만, 리비전·범위 검사, API 응답에 넣지 않음), 통계 센서(관리자 옵션 `stats_sensors` 기본 꺼짐 — 두 사람이 켜야 생김, 공개한 금고마다 기기 하나, 상태 속성 없음, 다음 만료 시각 센서), 서비스 `backup_now`·`prune_backups`(관리자, 응답 선택), 진단(버전·옵션·개수만), 새 브라우저 수리 항목(지속 알림 대신, 이름은 저장하지 않고 열 때 읽음, 그 자리에서 확인·해지). Lovelace 카드 `custom:ha-secure-keypass-card`·편집기(같은 샌드박스 프레임의 읽기 전용 카드 모드, 카드마다 잠금 해제, 셸 허용 목록 `card-policy.ts`). README 자동화 예시 4개(만료 7일 전 알림 등). 발견: 옵션을 바꾸면 HA가 설정 항목을 다시 불러오는데 그때 패널 등록이 잠깐 사라져 열린 패널이 기본 대시보드로 튕기고(금고 닫힘), 설정 항목마다 만들던 구독 허브 때문에 다시 불러온 뒤의 실시간 이벤트(`lock_requested` 포함)가 열린 패널·확장에 닿지 않았다(실제 HA에서 발견 — 패널·카드 등록은 실행 단위로 두고 계속 언로드되면 10초 뒤 해제, 허브도 실행에 하나), HIBP는 CORS로 `Add-Padding`을 허용한다(실제 확인)·브라우저가 붙이는 `Origin`은 막을 수 없다(SECURITY.md), pytest-aiohttp와 phcc가 같은 이름의 `aiohttp_client`를 정의해 나중에 불린 플러그인이 이기는데 그 순서는 site-packages 목록 순서라 기계마다 다르다(CI에서는 라우터를 얼리는 쪽이 이겨 늦게 설정한 `repairs`·`diagnostics`가 실패 — conftest가 어느 쪽이든 라우터를 열어 두고, 두 순서 모두 확인), 확장 옵션 페이지는 로그인 정보가 바뀔 때마다(토큰·브라우저 id·사용자 이름) 새로고침을 겹쳐 돌려, 엔진이 뜨기를 기다린 이전 새로고침이 나중에 끝나면 사용자 이름이 없던 로그인을 되돌려 놓았다(CI 로그인 e2e가 3번 중 2번 "Signed in."에 멈춤, 서비스워커 응답을 늦추면 로컬에서 매번 재현 — 새로고침은 한 번에 하나, 도중에 온 요청은 끝난 뒤 한 번 더 — 팝업도 같아서 잠금을 푼 직후 잠긴 동안 시작한 새로고침이 늦게 끝나면 잠금 화면을 되돌렸다, 두 화면이 `oneAtATime`을 함께 씀), 프레임은 업로드를 300 ms 모으므로 리비전을 세는 e2e는 저장마다 업로드를 기다린다. 수락: pytest 170(두 플러그인 순서 모두), vitest 634(+12 건너뜀; 채점 규칙·HIBP 접두사·통계), e2e 67(패널 M6 6: KeePassXC 채점·HIBP 요청 검사·통계 공개·카드 읽기 전용·없는 금고·편집기, KeePassXC 2.7.10 양방향 2 포함), 실제 HA 2026.11.3 패널 28/28(M6 7: 상태 점검과 실제 HIBP, 통계 센서, 공개를 끄면 기기 삭제, 대시보드 카드, 백업 서비스, 진단, 옵션을 바꿔도 패널·실시간 이벤트 유지)·확장 25/25(M6 2: 새 브라우저 수리 항목, 등록 이벤트는 id만), hassfest 0, npm audit 0, **CI 4개 워크플로 통과**(`235185a`). 남은 사람 확인: [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 32–35(실제 대시보드·컴패니언 앱의 카드, 개발자 도구에서 HIBP 요청, 수리 항목 흐름, 센서와 만료 자동화). **다음: M7** |
| 2026-12-05 | **M7 완료(다국어·접근성·문서·배포 준비)**. 언어 10개(한·영 + 일본어·중국어 간체·독일어·프랑스어·스페인어·포르투갈어 `pt`/`pt-BR`·이탈리아어·네덜란드어): 패널·카드·확장(`locales/`)과 설정 흐름·서비스·수리 항목(`translations/`)이 같은 키를 쓰고, 검사는 키·자리표시자·복수형까지 본다. 한·영 밖은 기계 번역에서 시작했다고 README에 적었다. 국제화 도메인은 다른 이름으로 보일 수 없을 때만 유니코드로 보인다(UTS #39, `urlmatch/idn.ts`, 일치·저장은 ASCII). 접근성: 패널은 HA 테마 색을 지키되 WCAG AA에 못 미치는 만큼만 밝기를 옮긴 팔레트(`contrast.ts`·`theme.ts`, 옅은 배경은 섞음 비율마다 반올림 뒤 검사), 확장은 고정 팔레트, WAI-ARIA 탭·메뉴 버튼·펼침 패널, 대화 상자 이름과 초점 복귀, 사이드바는 평범한 중첩 목록, 자체 접근성 검사(`e2e/a11y.ts`, axe-core 없이 이름·역할·id·초점·명암비를 패널 모든 화면·카드·확장 화면에). 앱 설정: 컴팩트 모드, 창이 비활성이면 금고를 덮음(셸이 `window_active`로 알림, Esc로 걷히지 않음), 설정 파일 내보내기·가져오기(비밀 없음, 서버가 다시 검사). 확장: 테마·밀도·모노크롬 툴바 아이콘(offscreen이 `engine.scheme`으로 밝기 모드를 알림), 공통 설정 파일(이 브라우저 이름·금고 선택 제외), 비밀 없는 진단 정보(I6), 옵션의 시작 가이드 5단계. 문서: `README.en.md`, `docs/INSTALL.md`·`docs/FAQ.md`(한·영), `PRIVACY.md`, `docs/STORE_LISTING.md`(스토어 등록 초안), `docs/PUBLISHING.md`(발행 전 점검·릴리스·HACS 기본 저장소·스토어), SECURITY.md 1.0 상태, 합성 데이터 화면(`scripts/make-screenshots.mjs`), PROTOCOL §9. 릴리스: 버전 1.0.0(`MIN_CLIENT_VERSION`은 0.1.0 유지), `scripts/make-release.mjs`(의존성 없이 `node:zlib`, 같은 커밋이면 같은 SHA-256, 압축 해제판은 manifest `key` 유지·스토어판은 뺌), `.github/workflows/release.yml`(릴리스를 발행하면 태그된 코드로 검사·빌드해 파일 4개 첨부), 새 브랜드·툴바 아이콘. 발견: 네이티브 `<dialog>`는 `showModal()` 순간의 초점으로 돌아가는데, 메뉴 항목 클릭 리스너 사이 microtask에서 Lit이 대화 상자를 먼저 열어 곧 사라질 메뉴 항목이 그 자리가 됐다(캡처 단계에서 메뉴를 닫고 메뉴 버튼으로 초점), HA 2026.11의 YAML `http:` 블록은 "확인 대기" 설정이라 UI에서 5분 안에 확인하지 않으면 되돌리고 다시 시작한다(깨끗한 설치 확인은 기본 포트로). 수락: pytest 189, vitest 752(+12 건너뜀), e2e 74(접근성 5·패널 M7 1·확장 M7 1, KeePassXC 2.7.10 양방향 2 포함), 릴리스 zip만으로 깨끗한 HA 2026.11.3에 설치(`loaded`, 패널 파일 200, 다시 시작해도 `loaded`, 두 번째 추가 거부), 실제 HA 2026.11.3 패널 28/28·확장 25/25(회귀), hassfest 0, npm audit 0, 발행 전 점검(§7) 0건, **CI 4개 워크플로 통과**(`4183710`, e2e 74/74). 남은 사람 확인: [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 36–38(화면 읽기 프로그램, 키보드만·언어·테마, 릴리스 뒤 실제 HACS 설치·체크섬). 미룬 것: 페이지 계정 메뉴 프레임 높이 300px 고정(PLAN M7 메모). **다음: v1.0.0 릴리스(사용자 승인 필요) → M8** |
| 2026-12-05 | **v1.0.0 릴리스**(사용자 승인). 태그 `v1.0.0` = `72b79f1`, [GitHub 릴리스](https://github.com/redchupa/ha-secure-keypass/releases/tag/v1.0.0). 릴리스 워크플로(`release.yml`, 첫 실행)가 태그된 코드에서 검사·빌드해 파일 4개를 붙였다. 확인: 받은 파일이 `sha256sum -c` 통과. GitHub Actions(Ubuntu)가 만든 zip, 태그를 깨끗하게 내보내 로컬(Windows)에서 만든 zip, M7에서 깨끗한 HA 설치를 통과한 zip이 바이트 단위로 같다. 통합 zip에는 패널 파일 3개와 버전 1.0.0이 있고, manifest `key`는 압축 해제판 확장에만 있다. 발행 전 점검(§7)을 현재 트리와 전체 이력에 다시 실행해 0건(알려진 무해한 것만 — 문서의 Docker 대역, `<user>` 자리표시자 경로, Bitwarden PEM 틀). 남은 사람 확인: [docs/MANUAL_CHECKS.md](docs/MANUAL_CHECKS.md) 38(HACS 사용자 지정 저장소로 실제 설치). 승인 대기: HACS 기본 저장소 PR(`hacs/default`), 크롬 웹 스토어 등록(A-5). **다음: M8** |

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
| `e2e/` | Playwright e2e: 패널(실제 셸·프레임 + 페이지 안 가짜 API `e2e/harness`), 확장(실제 확장 + 패널 + 가짜 HA 서버 `e2e/fake-ha.mjs`, 테스트 사이트 `e2e/site.mjs`) |
| `docs/MANUAL_CHECKS.md` | 실제 크롬에서 사람이 하는 확인 절차(S3–S5, M2) |
| `docs/DEVELOPMENT.md` | 개발 환경(WSL/Docker), 스파이크 재실행, hassfest 로컬 실행 |
| `ha-webauthn-mfa/` | 참고 사본 (MIT). 패널·설정 흐름·저장소·번역·CI 패턴 |
| `keepassxc/` | 참고 사본 (GPL). 기능 명세(`docs/topics/`)와 알고리즘(`src/browser/`, `src/core/`) |
| `keepassxc-browser/` | 참고 사본 (GPL, 1.10.4.1). 확장 UX·폼 감지·자동완성·배너·사이트별 설정·단축키(`keepassxc-browser/` 하위) |
| `../ha_secure_space/` | 본인 통합. 패널 등록, WebSocket 명령, 10개 언어, README 구성 |

저장소 구조는 `PLAN.md` §5를 따른다. 실제 HA 확인은 `scripts/verify-dev-ha.mjs`(패널), `scripts/verify-dev-ha-extension.mjs`(확장).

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
