# 기능 대응표 — KeePassXC · ha-webauthn-mfa → HA Secure KeyPass

두 참고 프로젝트의 기능을 하나씩 대조해 처리 방법과 마일스톤을 정한 표다. 마일스톤 정의는 [PLAN.md §6](../PLAN.md)에 있다.

| 표시 | 뜻 |
|---|---|
| ✅ | 같은 기능으로 구현 |
| 🔁 | Home Assistant·브라우저 환경에 맞게 바꿔 구현 |
| ⏳ | 선택 모듈로 미룸. PLAN §6 M10의 범위(HA 로그인 패스키·항목 유형·파이어폭스·엣지·명령줄 도구)에 들지 않아 M10 뒤에도 남은 것 — 할지는 사용자가 정한다 |
| ❌ | 구현하지 않음 — 사유 기재 |

원본 위치는 `keepassxc/`, `ha-webauthn-mfa/` 또는 `keepassxc-browser/keepassxc-browser/`(G-2) 기준 경로다. 구현이 끝나면 이 표의 해당 줄에 테스트 파일 경로를 덧붙인다.

---

## A. 데이터베이스와 암호화

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| KDBX 4 / 4.1 생성·열기·저장 | `src/format/Kdbx4*` | ✅ | M1 | `kdbxweb` · `packages/core/test/s1-kdbx.test.ts`, `e2e/panel.spec.ts`(KeePassXC 양방향) |
| KDBX 3.1 열기 | `src/format/Kdbx3*` | ✅ | M3 | 열고 저장하면 3.1 그대로. 금고 설정에서 KDBX 4로 올린다(확인 후, Argon2를 고르면 함께) · `packages/core/test/vault-model.test.ts`, `packages/core/test/s1-kdbx.test.ts` |
| KeePass 1 (`.kdb`) 가져오기 | `src/format/KeePass1Reader` | ⏳ | M10 | 드물다. KeePassXC에서 변환하도록 안내 |
| 암호 AES-256, ChaCha20 | `src/crypto/SymmetricCipher` | ✅ | M1 | 새 금고 기본 ChaCha20 · `tests/test_kdbx_header.py` |
| 암호 Twofish | 같음 | ❌ | — | `kdbxweb` 미지원. 변환 안내 |
| KDF Argon2d / Argon2id | `src/crypto/kdf/Argon2Kdf` | ✅ | M1 | `hash-wasm` · `packages/core/test/s1-kdbx.test.ts` |
| KDF AES-KDF | `src/crypto/kdf/AesKdf` | ✅ | M3 | 열기·고르기 지원(반복 횟수는 `R`). 새 금고는 Argon2id · `packages/core/test/vault-model.test.ts` |
| 복호화 시간 조절(벤치마크) | `src/gui/wizard/NewDatabaseWizardPageEncryption` | ✅ | M1 | "이 기기에서 약 1초"(최소 3회) · `packages/core/src/vault/benchmark.ts` |
| 마스터 비밀번호 | `src/keys/PasswordKey` | ✅ | M1 | 최소 강도 강제(zxcvbn 3 이상) · `packages/core/test/generator-strength.test.ts` |
| 키 파일(생성 포함) | `src/keys/FileKey` | ✅ | M3 | 패널: 잠금 해제·금고 만들기·마스터 키 변경에서 고르거나 만든다(v2 `.keyx`). 확장: 팝업·옵션에서 고르고 "이 브라우저에 기억"(키 파일이 아니라 복합 키의 32바이트, 로그아웃하면 잊음) · `packages/core/test/s1-kdbx.test.ts`, `packages/core/test/vault-model.test.ts`, `packages/extension/test/engine.test.ts`, `e2e/extension.spec.ts` |
| YubiKey 챌린지-응답 | `src/keys/ChallengeResponseKey`, `drivers/` | 🔁 | M5 | 브라우저가 해당 USB 접근을 막는다. WebAuthn PRF 간편 잠금 해제로 대신한다(아래 I) · `packages/core/test/quickunlock.test.ts`, `e2e/extension-m5.spec.ts` |
| 새 데이터베이스 마법사 | `src/gui/wizard/NewDatabaseWizard*` | ✅ | M1 | 이름 → 마스터 비밀번호·강도 → 경고 확인 → 벤치마크 후 생성 → 비상 키트 인쇄·내려받기(M5) · `packages/frame/test/controller.test.ts`, `packages/frame/test/controller-m5.test.ts`, `e2e/panel-m5.spec.ts` |
| 이름·설명·기본 사용자명 | `src/gui/dbsettings/DatabaseSettingsWidgetGeneral` | ✅ | M3 | `packages/core/test/vault-model.test.ts`, `packages/frame/test/controller-m3.test.ts` |
| 공개 메타데이터(이름·아이콘·색) | 같음 | 🔁 | M1 | 서버 인덱스의 `label`·`color`·`icon`(WS `vaults/update`). 변경 화면은 M3 · `tests/test_websocket_api.py` |
| 휴지통 사용, 히스토리 최대 개수·크기 | 같음 | ✅ | M3 | `packages/core/test/vault-model.test.ts` |
| 압축 | 같음 | ✅ | M3 | `packages/core/test/vault-model.test.ts` |
| 자동 저장 지연 | 같음 | 🔁 | M2 | 변경 300 ms 뒤 업로드(패널·확장) · `packages/extension/test/engine.test.ts` |
| 마스터 키 변경 | `DatabaseSettingsWidgetDatabaseKey` | ✅ | M3 | 지금 키를 다시 확인한 뒤 바꾼다. 업로드에 `X-HASKP-Credentials-Changed`를 달아 `credentials_epoch` 증가. M5: 그 금고의 간편 잠금 묶음을 서버·확장 모두 폐기하고 확장의 세션 PIN도 지운다 · `packages/frame/test/controller-m3.test.ts`, `e2e/panel-m3.spec.ts`, `tests/test_http_api.py`, `tests/test_m5_server.py`, `e2e/panel-m5.spec.ts`, `e2e/extension-m5.spec.ts` |
| 암호화 설정 변경 | `DatabaseSettingsWidgetEncryption` | ✅ | M3 | 벤치마크로 "약 1초" 다시 맞추기 · `packages/core/test/vault-model.test.ts`, `packages/frame/test/controller-m3.test.ts` |
| 유지보수(쓰지 않는 아이콘 정리) | `DatabaseSettingsWidgetMaintenance` | ✅ | M6 | 금고 설정 › 유지 관리: 사용처 보기·고른 아이콘 지우기·쓰지 않는 아이콘 정리(병합해도 되살아나지 않음) · `packages/core/test/reports.test.ts`, `packages/frame/test/controller-m6.test.ts` |
| 원격 데이터베이스 동기화(명령 실행) | `src/gui/remote/` | 🔁 | M1 | Home Assistant가 동기화 서버 역할 · `docs/PROTOCOL.md` §4 |
| 안전 저장(원자적 쓰기) | `Config::UseAtomicSaves` | 🔁 | M1 | 서버의 임시 파일 + `fsync` + 교체 · `tests/test_blob_store.py` |
| 저장 전 백업 | `Config::BackupBeforeSave` | 🔁 | M1 | 서버 백업 링(최근 20 + 날짜별 30일) · `tests/test_http_api.py` |
| 여러 데이터베이스 동시 열기 | `src/gui/DatabaseTabWidget` | ✅ | M9 | 패널: 금고마다 탭, 잠금 해제 화면의 "다른 금고 열기", 보이지 않는 금고도 서버 변경을 받음. 확장: 처음 연 금고가 연결·공유 금고를 함께 연다. 잠금은 늘 함께 · `packages/frame/test/controller-m9.test.ts`, `packages/extension/test/engine.test.ts`, `e2e/panel-m9.spec.ts`, `e2e/extension-m9.spec.ts` |
| AutoOpen(연결 DB 자동 열기) | `docs/topics/DatabaseOperations.adoc` | 🔁 | M9 | 루트 `AutoOpen` 그룹, URL `haskp://vault/<vault_id>`, 비밀번호 = 그 금고의 마스터 비밀번호(KeePassXC `processAutoOpen` 규칙: 자리표시자, 연쇄, 비밀번호·사용자 이름 없으면 건너뜀). 사용자 이름(키 파일 경로)은 열 수 없어 알림, `IfDevice`는 무시, `kdbx://`는 건너뜀, 공유 금고는 공유 키로. 금고 설정 › 일반이 그 금고의 주소를 보인다 · `packages/core/test/keeshare-autoopen.test.ts`, `packages/frame/test/controller-m9.test.ts`, `e2e/panel-m9.spec.ts`, `e2e/extension-m9.spec.ts` |
| 데이터베이스 병합 | `src/core/Merger` | 🔁 | M2, M3 | 동기화 충돌 병합(M2, 같은 초 변경은 실제로 고친 쪽이 이김) · `packages/core/test/s6-merge.test.ts`, `e2e/extension.spec.ts`. 다른 KDBX는 하위 그룹으로 가져오기(M3) |

## B. 항목과 그룹

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 제목·사용자명·비밀번호·URL·메모 | `src/core/Entry` | ✅ | M1 | `packages/core/test/entries.test.ts` |
| 태그 | `src/gui/tag/` | ✅ | M3 | 사이드바 태그 목록, 이름 바꾸기 · `packages/core/test/vault-model.test.ts`, `packages/core/test/search-placeholders.test.ts` |
| 만료와 프리셋 | `src/gui/entry/EditEntryWidget` | ✅ | M3 | `packages/core/test/vault-model.test.ts`, `packages/frame/test/controller-m3.test.ts` |
| 기본 아이콘·사용자 아이콘 | `src/gui/EditWidgetIcons`, `DatabaseIcons` | 🔁 | M3 | KDBX 아이콘 번호는 보존하고 화면은 Material Design Icons로 대응. 사용자 아이콘은 그림 파일을 PNG로 줄여 넣는다(같은 그림은 하나로) · `packages/core/test/vault-model.test.ts`, `packages/core/test/m3-preservation.test.ts` |
| 파비콘 다운로드 | `src/gui/IconDownloader` | 🔁 | M3, M4 | 확장프로그램은 저장할 때 탭 아이콘을 넣는다(M4, 설정, 기본 꺼짐: 같은 출처나 `data:` 아이콘만, 쿠키 없이, 32×32 PNG). 프레임은 네트워크를 쓰지 않으므로 패널에서는 받아 둔 그림 파일을 사용자 아이콘으로 넣는다(M3) |
| 추가 속성(보호·표시) | `src/core/EntryAttributes` | ✅ | M3 | `packages/core/test/vault-model.test.ts`, `e2e/panel-m3.spec.ts` |
| 첨부파일(추가·저장·미리보기) | `src/core/EntryAttachments`, `src/gui/entry/` | ✅ | M3 | 미리보기는 이미지·텍스트만 · `packages/core/test/vault-model.test.ts`, `e2e/panel-m3.spec.ts` |
| 전경색·배경색 | `EditEntryWidget` | ✅ | M3 | `packages/core/test/vault-model.test.ts` |
| 속성 정보(UUID, 생성·수정·접근 시각) | `src/core/TimeInfo` | ✅ | M3 | 항목 편집 › 속성 탭 · `packages/core/test/vault-model.test.ts` |
| 히스토리(보기·복원·삭제·전체 삭제) | `src/gui/entry/EntryHistoryModel` | ✅ | M3 | `packages/core/test/vault-model.test.ts`, `e2e/panel-m3.spec.ts` |
| 복제(제목 접미사, 참조로 대체, 히스토리 복사) | `src/gui/CloneDialog` | ✅ | M3 | `packages/core/test/vault-model.test.ts`, `packages/frame/test/controller-m3.test.ts` |
| 휴지통·복원·비우기 | `src/core/Database`, `Group` | ✅ | M3 | 이전 그룹 기억은 KDBX 4.1 파일에서만 저장된다(새 금고는 4.0) · `packages/core/test/vault-model.test.ts`, `e2e/panel-m3.spec.ts` |
| 자리표시자(`{TITLE}`, `{URL:HOST}`, `{DT_*}` …) | `src/core/Entry`, `EntryPlaceholders` | ✅ | M3 | `{DB_DIR}`은 해당 없음. 확장의 입력 값에도 적용 · `packages/core/test/search-placeholders.test.ts` |
| 항목 참조 `{REF:…}` | 같음 | ✅ | M3 | `packages/core/test/search-placeholders.test.ts` |
| 텍스트 변환 `{T-CONV}`, `{T-REPLACE-RX}` | 같음 | ✅ | M3 | `packages/core/test/search-placeholders.test.ts` |
| URL 스킴 `cmd://` | `docs/topics/DatabaseOperations.adoc` | ❌ | — | 브라우저에서 명령 실행 불가 |
| URL 스킴 `kdbx://` | 같음 | 🔁 | M9 | `haskp://vault/<vault_id>`: 누르면 그 금고로 간다(열려 있으면 보이고, 아니면 잠금 해제 화면에서 고른 상태로) · `packages/frame/test/controller-m9.test.ts` |
| Auto-Type 설정(항목·그룹) | `src/core/AutoTypeAssociations` | ❌ | — | 데이터는 그대로 보존 |
| 자주 쓰는 사용자명 자동완성 | `Config::AutocompleteSuggestions` | ✅ | M3 | `packages/core/test/vault-model.test.ts` |
| 새 항목에 비밀번호 자동 생성 | `Config::AutoGeneratePasswordForNewEntries` | ✅ | M3 | 기본 켬(KeePassXC는 끔) |
| 그룹 중첩, 이름·메모·아이콘·만료, 검색 포함 상속 | `src/core/Group`, `src/gui/group/` | ✅ | M3 | 그룹을 고르면 하위 그룹 항목까지 보인다 · `packages/core/test/vault-model.test.ts`, `e2e/panel-m3.spec.ts` |
| 그룹 브라우저 옵션(숨김, 자동 제출 건너뛰기, HTTP 인증 전용·제외, `www.` 무시, 키 제한) | `src/browser/BrowserService` | ✅ | M4 | 패널 그룹 편집 › 브라우저 연동(상속·켬·끔, KeePassXC와 같은 키). 키 제한(`BrowserRestrictKey`)은 M9: 값은 HA가 그 브라우저에 준 기기 id(연결된 브라우저 목록에서 고름), 가장 가까운 그룹의 값을 물려받음. KeePassXC의 명시적 "끔"(빈 값)은 kdbxweb이 빈 사용자 데이터를 버려 지킬 수 없다 · `packages/core/test/vault-model.test.ts`, `packages/core/test/logins.test.ts`, `e2e/panel-m3.spec.ts`, `e2e/panel-m9.spec.ts`, `e2e/extension-m9.spec.ts` |
| 리포트에서 제외 | `Entry::setExcludeFromReports` | ✅ | M6 | KDBX 4.1은 `QualityCheck`, 그 전 형식은 `KnownBad`(KeePassXC와 같은 키) · `packages/core/test/reports.test.ts`, `packages/frame/test/controller-m6.test.ts` |

## C. 검색과 보기

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 기본 검색(제목·사용자명·URL·태그·메모) | `src/core/EntrySearcher` | ✅ | M1 | 태그는 M3 · `packages/frame/test/table-model.test.ts` |
| 수식어 `-` `!` `+` `*` | 같음 | ✅ | M3 | `packages/core/test/search-placeholders.test.ts` |
| 필드 지정 `t` `u` `p`/`pw` `url` `n` `attr` `attach` `g` `tag` | 같음 | ✅ | M3 | `packages/core/test/search-placeholders.test.ts` |
| `is:expired`, `is:weak`, `has:totp`, `uuid:` | 같음 | ✅ | M3 | `packages/core/test/search-placeholders.test.ts` |
| 와일드카드 `*` `?`, 논리합 `\|`, 따옴표 | 같음 | ✅ | M3 | `packages/core/test/search-placeholders.test.ts` |
| 대소문자 구분, 현재 그룹 한정 | `src/gui/SearchWidget` | ✅ | M3 | `packages/core/test/search-placeholders.test.ts` |
| 저장된 검색, 태그 패널 | `src/gui/tag/` | ✅ | M3 | 저장된 검색은 KeePassXC와 같은 `KPXC_SavedSearch` · `packages/core/test/vault-model.test.ts`, `e2e/panel-m3.spec.ts` |
| 항목 표의 열(그룹, 제목, 사용자명, 비밀번호, URL, 메모, 만료, 생성, 수정, 접근, 첨부, 크기, TOTP, 강도, 색) | `src/gui/entry/EntryModel` | ✅ | M1, M3 | 요청 열(저장일·사이트명·주소·아이디·비밀번호)은 M1 |
| 열 정렬·표시 선택 | `src/gui/entry/EntryView` | ✅ | M3 | 고른 열은 HA 사용자 설정(`table_columns`) · `e2e/panel-m3.spec.ts` |
| 미리보기 창 | `src/gui/EntryPreviewWidget` | ✅ | M3 | `e2e/panel-m3.spec.ts` |
| 사용자명·비밀번호·메모 숨김 | `Config::GUI_Hide*`, `Security_HideNotes` | ✅ | M3 | 비밀번호 숨김은 M1부터 기본 · `tests/test_websocket_api.py` |
| 잠금 해제 시 만료(임박) 항목 표시 | `Config::GUI_ShowExpiredEntriesOnDatabaseUnlock` | ✅ | M3 | 기본 3일 전 · `packages/frame/test/controller-m3.test.ts` |
| 테마 | `src/gui/styles/` | 🔁 | M1 | Home Assistant 테마 색을 따른다 |
| 컴팩트 모드 | `Config::GUI_CompactMode` | ✅ | M7 | 앱 설정 `compact`(행·버튼을 작게, 서버 `prefs`에 저장), M11부터 앱 설정 › 모양의 간격(컴팩트·기본·여유) · `e2e/panel-m7.spec.ts`, `e2e/panel-m11.spec.ts`, `tests/test_invariants.py` |
| 키보드 단축키 | `docs/topics/KeyboardShortcuts.adoc` | ✅ | M3, M7 | 프레임 안에서 동작. M7: 키보드만으로 전체 흐름(메뉴·탭은 화살표, 창을 닫으면 초점 복귀) · `e2e/a11y.spec.ts` |
| 더블클릭 복사 | `Config::Security_EnableCopyOnDoubleClick` | ✅ | M3 | 기본 꺼짐 |
| 언어 선택 | `Config::GUI_Language` | ✅ | M1 | 자동(HA 언어)·직접 선택, 새로고침 없이 · `e2e/panel.spec.ts` |
| 사이트별 묶음 보기(1번·2번 계정) | — | 추가 | M1 | 사용자 요청 · `packages/frame/test/table-model.test.ts`, `e2e/panel.spec.ts` |

## D. 생성기와 TOTP

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 길이, 대문자·소문자·숫자 | `src/core/PasswordGenerator` | ✅ | M2 | 기본 길이 20 |
| 특수문자 세부 묶음(괄호, 구두점, 따옴표, 대시, 수학, 로고그램), 확장 ASCII | 같음 | ✅ | M3 | `packages/core/test/generator-full.test.ts` |
| 추가 문자, 제외 문자, 비슷한 문자 제외, 모든 묶음에서 한 글자 이상 | 같음 | ✅ | M3 | `packages/core/test/generator-full.test.ts` |
| 엔트로피·품질 표시 | `src/gui/PasswordGeneratorWidget` | ✅ | M3 | zxcvbn에 무작위 구간은 글자 집합 크기로 계산(zxcvbn-c 방식) · `packages/core/test/generator-full.test.ts` |
| 패스프레이즈(단어 수, 구분자, 대소문자 4종, 단어 목록) | `src/core/PassphraseGenerator` | ✅ | M3 | EFF 목록 + 사용자 목록 · `packages/core/test/generator-full.test.ts` |
| 생성기 설정 기억 | `Config::PasswordGenerator_*` | ✅ | M3 | HA 사용자 설정(`generator`) · `packages/frame/test/controller-m3.test.ts`, `e2e/panel-m3.spec.ts` |
| TOTP 설정(RFC 6238, Steam, 사용자 지정) | `src/core/Totp`, `src/gui/TotpSetupDialog` | ✅ | M3 | RFC 6238 SHA-1·256·512 시험 벡터 · `packages/core/test/totp.test.ts` |
| TOTP 표시·복사·남은 시간 | `src/gui/TotpDialog` | ✅ | M3 | `packages/core/test/totp.test.ts`, `packages/frame/test/controller-m3.test.ts` |
| TOTP QR 내보내기 | `src/gui/TotpExportSettingsDialog`, `src/qrcode/` | ✅ | M3 | `packages/core/test/totp.test.ts` |
| 구형 TOTP 형식 읽기(`TOTP Seed`, `TimeOtp-*`) | `src/core/Totp` | ✅ | M3 | `packages/core/test/totp.test.ts` |
| 브라우저에서 TOTP 입력 | `BrowserService::getCurrentTotp` | ✅ | M4 | 코드 칸 아이콘·메뉴, 팝업 상세(보기·복사·입력), 오른쪽 클릭·단축키 · `e2e/extension-m4.spec.ts` |

## E. 리포트

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 상태 점검(엔트로피·재사용·만료 채점) | `src/core/PasswordHealth`, `src/gui/reports/ReportsWidgetHealthcheck` | ✅ | M6 | 채점 규칙 동일 · `packages/core/test/reports.test.ts`(KeePassXC `TestPasswordHealth` 표본), `packages/frame/test/controller-m6.test.ts`, `e2e/panel-m6.spec.ts` |
| 유출 확인(HIBP 온라인) | `src/networking/HibpDownloader`, `ReportsWidgetHibp` | ✅ | M6 | SHA-1 앞 5자만 프레임 밖으로, 셸이 `Add-Padding`으로 대신 묻는다(프레임은 네트워크 없음) · `packages/core/test/reports.test.ts`(`TestHibp`), `packages/frame/test/controller-m6.test.ts`, `packages/shell/test/m6.test.ts`, `e2e/panel-m6.spec.ts`, 실제 HIBP는 `scripts/verify-dev-ha.mjs` |
| 유출 확인(오프라인 파일) | `src/core/HibpOffline` | ⏳ | M10 | |
| 통계 | `src/core/DatabaseStats`, `ReportsWidgetStatistics` | ✅ | M6 | 소유자가 켜면 개수와 다음 만료를 HA 센서로(N) · `packages/core/test/reports.test.ts`, `packages/frame/test/controller-m6.test.ts`, `e2e/panel-m6.spec.ts` |
| 브라우저 통계 | `ReportsWidgetBrowserStatistics` | ✅ | M6 | 기억한 허용·거부 지우기 포함 · `packages/core/test/reports.test.ts`, `packages/frame/test/controller-m6.test.ts` |
| 패스키 목록 | `ReportsWidgetPasskeys` | ✅ | M8 | 리포트 › 패스키: 제목·경로·사용자·RP·주소, 만료된 항목은 "만료된 것도 보기"일 때만. 고른 항목 편집, `.passkey` 내보내기(경고 뒤, 여러 개는 zip 하나), 삭제, 여기서 가져오기 · `packages/core/test/passkeys.test.ts`, `packages/frame/test/controller-m8.test.ts`, `e2e/panel-m8.spec.ts` |
| 리포트에서 편집·제외 | `src/gui/reports/` | ✅ | M6 | 항목 열기, 제외·포함, 지금 만료(`GuiTools::expireEntries`) · `packages/core/test/reports.test.ts`, `packages/frame/test/controller-m6.test.ts` |

## F. 가져오기·내보내기·백업

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| CSV 가져오기(열 매핑, 미리보기, 구분자·인코딩) | `src/format/CsvParser`, `src/gui/csvImport/` | ✅ | M3 | 크롬·엣지·파이어폭스 프리셋 추가 · `packages/core/test/io.test.ts`, `e2e/panel-m3.spec.ts` |
| 1Password 1PUX | `src/format/OPUXReader` | ✅ | M3 | `packages/core/test/io.test.ts` |
| 1Password OPVault | `src/format/OpVaultReader*` | ⏳ | M10 | 구형 형식 |
| Bitwarden JSON(암호화 내보내기 포함) | `src/format/BitwardenReader` | ✅ | M3 | PBKDF2·Argon2id 암호화 내보내기는 KeePassXC 시험 자료로 확인 · `packages/core/test/io.test.ts` |
| Proton Pass JSON | `src/format/ProtonPassReader` | ✅ | M3 | 암호화하지 않은 JSON·zip · `packages/core/test/io.test.ts` |
| KDBX 가져오기 | `src/gui/wizard/ImportWizard` | ✅ | M3 | 금고로 그대로 올리기 또는 하위 그룹으로 합치기(새 UUID, 참조 고침) · `packages/core/test/io.test.ts`, `packages/frame/test/controller-m3.test.ts` |
| 원격 데이터베이스 가져오기 | `src/gui/remote/` | ❌ | — | 명령 실행이 필요 |
| CSV 내보내기 | `src/format/CsvExporter` | ✅ | M3 | 열 구성 동일(휴지통 제외) · `packages/core/test/io.test.ts`, `packages/core/test/m3-preservation.test.ts`(KeePassXC CSV와 값 비교) |
| XML 내보내기 | `src/format/KdbxXmlWriter` | ✅ | M3 | `packages/core/test/io.test.ts`, `packages/core/test/m3-preservation.test.ts`(KeePassXC가 가져옴) |
| HTML 내보내기(인쇄용) | `src/format/HtmlExporter` | ✅ | M3 | 금고 문자열은 모두 이스케이프, 스크립트 금지 CSP · `packages/core/test/io.test.ts` |
| 데이터베이스 백업 저장 | `DatabaseWidget` | ✅ | M3 | KDBX 내려받기, 서버 백업 목록에서 내려받기·되돌리기 · `packages/frame/test/controller-m3.test.ts`, `e2e/panel-m3.spec.ts` |
| 설정 가져오기·내보내기 | `Config::importSettings` | ✅ | M7 | 패널 앱 설정을 JSON 파일로(비밀 없음, 서버가 값을 다시 검사, 설정 파일이 아니면 바꾸지 않음) · `e2e/panel-m7.spec.ts` |

## G. 브라우저 연동

### G-1. 앱 쪽 기능 (KeePassXC 본체)

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 브라우저 연결과 연결 이름 | `BrowserAction` `associate`, `test-associate` | 🔁 | M2 | Home Assistant 로그인(OAuth + PKCE) + 기기 이름 등록, 리프레시 토큰에 묶임 · `tests/test_devices.py`, `e2e/extension.spec.ts` |
| 모든 브라우저 연결 해제 | `DatabaseSettingsWidgetBrowser` | ✅ | M2 | 패널의 "연결된 브라우저"에서 기기마다 해지(리프레시 토큰 삭제) · `tests/test_devices.py`, `e2e/panel.spec.ts` |
| 계정 조회 | `get-logins` | 🔁 | M2 | 확장프로그램이 금고를 직접 열어 찾는다(offscreen 엔진) · `packages/extension/test/engine.test.ts` |
| 계정 저장·갱신 | `set-login` | ✅ | M2 | 팝업 저장, 같은 주소·아이디면 갱신 확인 · `packages/core/test/logins.test.ts`, `e2e/extension.spec.ts` |
| 비밀번호 생성 | `generate-password` | ✅ | M2 | 팝업 생성기(`@haskp/core/generator`) · `packages/core/test/generator-strength.test.ts` |
| 데이터베이스 잠금 | `lock-database` | ✅ | M2 | 팝업 잠금, 자동 잠금, `lock_all`(M5: 관리자용 서비스 `ha_secure_keypass.lock_all`은 모든 사용자, 세션 PIN도 지움. 서버가 횟수를 세어 그때 연결돼 있지 않던 패널·확장도 다시 연결하면 잠금) · `packages/extension/test/engine.test.ts`, `tests/test_m5_server.py` |
| 잠긴 데이터베이스 잠금 해제 요청 | `Config::Browser_UnlockDatabase` | ✅ | M2 | 팝업 잠금 해제 화면 · `e2e/extension.spec.ts` |
| 그룹 조회·생성 | `get-database-groups`, `create-new-group` | ✅ | M2, M4 | M2: 저장 그룹 `HA Secure KeyPass`를 자동으로 만든다. M4: 팝업 추가·저장 제안에서 그룹 고르기, 기본 그룹·매번 묻기 · `packages/extension/test/page-integration.test.ts` |
| TOTP 조회 | `get-totp` | ✅ | M4 | 엔진 `totp`(주소에 맞는 항목만) · `e2e/extension-m4.spec.ts` |
| 항목 삭제 | `delete-entry` | ✅ | M4 | 팝업 상세에서 휴지통으로 · `e2e/extension-m4.spec.ts` |
| 접근 확인(허용·거부, 기억) | `BrowserAccessControlDialog`, `BrowserEntryConfig` | ✅ | M4 | 선택(기본 꺼짐). KeePassXC와 같은 `KeePassXC-Browser Settings` JSON(호스트, 포트 없음)에 기억한다. 꺼져 있어도 Deny 목록은 따른다 · `packages/core/test/logins.test.ts`, `e2e/extension-m4.spec.ts` |
| 기억한 사이트 설정 지우기 | `DatabaseSettingsWidgetBrowser` | ✅ | M4 | 옵션 › 입력 › 기억한 사이트 선택 잊기 · `packages/core/test/logins.test.ts` |
| 최적 일치만 | `Config::Browser_BestMatchOnly` | ✅ | M4 | 옵션(기본 꺼짐) · `packages/core/test/urlmatch.test.ts` |
| URL 스킴 일치 | `Config::Browser_MatchUrlScheme` | ✅ | M2 | 기본 켬, 옵션에서 끔 · `packages/core/test/urlmatch.test.ts` |
| 만료된 계정 허용 | `Config::Browser_AllowExpiredCredentials` | ✅ | M4 | 옵션(기본 꺼짐) · `packages/core/test/urlmatch.test.ts` |
| 항상 접근 허용·항상 갱신 허용 | `Config::Browser_AlwaysAllow*` | 🔁 | M4 | 접근 확인을 끄면 항상 허용(기본값). 갱신은 저장 제안 막대에서 사용자가 누를 때만 하므로 따로 두지 않는다 |
| HTTP 인증 | `Config::Browser_HttpAuthPermission` | ✅ | M4 | `webRequestAuthProvider`(선택 권한), 확장 창에서 고르기 · `e2e/extension-m4.spec.ts` |
| 모든 데이터베이스에서 검색 | `Config::Browser_SearchInAllDatabases` | ✅ | M9 | 옵션 "열린 모든 금고에서 찾기". KeePassXC와 달리 기본 켬(다른 금고는 사용자 자신의 금고를 통해서만 열린다). 다른 금고의 로그인에는 금고 이름을 붙인다 · `packages/extension/test/engine.test.ts`, `e2e/extension-m9.spec.ts` |
| `KPH: ` 추가 필드 | `Config::Browser_SupportKphFields` | ✅ | M4 | 직접 고른 칸의 "다른 칸"에 이름 순서로 넣는다 · `packages/core/test/logins.test.ts` |
| 항목별 설정(추가 URL·와일드카드, 숨김, 자동 제출 건너뛰기, HTTP 인증 전용·제외) | `src/gui/entry/EntryURLModel`, `BrowserService` | ✅ | M4 | 패널 항목 편집 › 브라우저 탭(추가 주소는 `KP2A_URL*` 속성) · `packages/core/test/vault-model.test.ts`, `e2e/panel-m3.spec.ts`, `e2e/extension-m4.spec.ts`(HTTP 인증 전용·제외) |
| URL 매칭·정렬 규칙 | `BrowserService::handleURL`, `sortPriority` | ✅ | M2 | `packages/core/src/urlmatch`(tldts, 사설 접미사 포함) · `packages/core/test/urlmatch.test.ts`(TestBrowser·TestUrlTools 사례 164개) |
| 전역 Auto-Type 요청 | `request-autotype` | ❌ | — | |
| 네이티브 메시징 프록시·설치기 | `src/proxy/`, `NativeMessageInstaller` | ❌ | — | HTTPS API로 대신한다 |
| 메시지 암호화(NaCl box) | `BrowserMessageBuilder` | 🔁 | M1 | TLS + 금고 자체의 종단간 암호화 |
| 브라우저 종류 선택 | `BrowserShared` | 🔁 | M10 | 크롬과 마이크로소프트 엣지는 같은 확장 파일이다(엣지 158에서 확장 e2e 전체 통과, CI 작업 `extension-edge`). 파이어폭스판(153 이상)은 같은 코드로 만든 Manifest V2 빌드다(사용자 결정): 지속 배경 페이지가 금고 엔진을 자기 프레임에 두고, `chrome` 이름을 파이어폭스의 `browser`에 잇는다. 파이어폭스에는 IntersectionObserver v2가 없어 페이지 안 아이콘·계정 메뉴·저장 막대를 그리지 않고 팝업·오른쪽 클릭·단축키로 넣는다. HTTP 인증·패스키·패스키 간편 잠금 해제·화면 잠금 시 잠금도 빠진다(세션 PIN은 있다) · `e2e/browser-channel.ts`, `packages/extension/test/firefox.test.ts`, `e2e/extension.firefox.ts`(WebDriver BiDi, CI 작업 `extension-firefox`), `.github/workflows/js.yml` |

### G-2. 확장프로그램 쪽 기능 (KeePassXC-Browser)

참고 사본: `keepassxc-browser/`(1.10.4.1, 커밋 `f1e156b`, 2026-11-27, GPL-3.0). 아래 원본 위치는 그 안의 `keepassxc-browser/` 폴더 기준이다. 설정 이름은 `background/page.js`의 `defaultSettings`, 관리자 정책 스키마는 `managed_storage.json`에 모두 있다. 코드를 옮길 때는 GPL 출처 표기를 지키고 아이콘·번역은 가져오지 않는다.

**권한 모델이 다르다.** KeePassXC-Browser는 `<all_urls>` 호스트 권한과 모든 프레임 콘텐츠 스크립트를 처음부터 요구하고 `nativeMessaging`·`cookies`·`tabs`·`webRequest`를 쓴다. 이 프로젝트는 1단계 최소 권한(HA 출처만) + 2단계 선택 권한이다(PLAN §4.8). 참고로 KeePassXC-Browser도 MV3 offscreen 문서를 쓴다(이유 `MATCH_MEDIA`, 색 구성 확인).

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 아이콘 상태(미연결·미연동·잠김·준비됨)와 일치 개수 배지 | `background/browserAction.js` | ✅ | M2 | M2: 연결 안 됨·로그인 필요·잠김·준비됨 · `packages/extension/test/settings-badge.test.ts`, `e2e/extension.spec.ts`. M4: 2단계 권한에서 탭마다 계정 수(9+) · `packages/extension/test/page-integration.test.ts`. 모노크롬 아이콘(`useMonochromeToolbarIcon`)은 M7 · `packages/extension/test/m7.test.ts` |
| 팝업에서 계정 선택·입력, 여러 계정 선택 창 | `popups/popup.js`, `popups/popup_login.js` | ✅ | M2 | 같은 출처 문서 하나에만 입력(I3) · `packages/extension/test/invariants.test.ts`, `e2e/extension.spec.ts` |
| 연결 다시 시도, 자동 재연결 | `popups/popup.js`, `autoReconnect` | ✅ | M2 | WebSocket 재연결, 업로드 재시도와 "다시 시도" 버튼 · `packages/extension/test/engine.test.ts` |
| 사용자명 필드 아이콘·드롭다운(자동완성 메뉴) | `content/username-field.js`, `content/credential-autocomplete.js`, `content/icon-handler.js` | ✅ | M4 | 확장 출처 iframe(동적 URL, 닫힌 섀도 루트), 클릭재킹 방지(IntersectionObserver v2), 아이디 칸을 누르면 열림(`autoCompleteUsernames`), 다른 출처 iframe은 확인 후 · `e2e/extension-m4.spec.ts` |
| 자동완성 정렬·그룹 이름 표시 | `credentialSorting`, `afterFillSorting`, `showGroupNameInAutocomplete` | ✅ | M4 | `credentialSorting`(가장 잘 맞는 것·제목·아이디·그룹+제목), 그룹 이름 표시 · `packages/extension/test/page-integration.test.ts` |
| 비밀번호 필드에서 생성기 열기 | `content/pwgen.js`, `usePasswordGeneratorIcons` | ✅ | M4 | 새 비밀번호 칸 아이콘(기본 꺼짐, KeePassXC-Browser와 같음)·오른쪽 클릭·단축키, 새 비밀번호와 확인 칸에 넣음 · `e2e/extension-m4.spec.ts` |
| 저장·갱신 제안 배너(위치 선택) | `content/banner.js`, `showLoginNotifications`, `bannerPosition` | ✅ | M2, M4 | M2: 팝업의 "현재 페이지에서 가져오기"와 갱신 확인. M4: 보낸 양식 → 저장·갱신·이 사이트 안 함·닫기, 위·아래 · `packages/extension/test/page-integration.test.ts`, `e2e/extension-m4.spec.ts` |
| 저장 시 도메인만 저장, 기본 저장 그룹·매번 묻기 | `saveDomainOnly`, `defaultGroup`, `defaultGroupAlwaysAsk` | ✅ | M2, M4 | M2: 출처만 저장(`saveDomainOnly` 기본값), 기본 그룹 `HA Secure KeyPass`. M4: 끌 수 있음, 기본 그룹·매번 묻기 · `packages/extension/test/page-integration.test.ts` |
| 저장 후 파비콘 받기 | `downloadFaviconAfterSave` | 🔁 | M4 | 탭 아이콘(설정, 기본 꺼짐, B 표 파비콘 행) · `packages/extension/src/background/favicon.ts` |
| 사용자 지정 로그인 필드 선택 | `content/custom-fields-banner.js` | ✅ | M4 | 팝업·오른쪽 클릭·단축키로 시작, 페이지(출처+경로)마다 선택자 저장, 옵션에서 지우기 · `packages/extension/test/page-integration.test.ts` |
| 단축키 | `manifest.json` `commands`(12개), `options/shortcuts.*` | ✅ | M4 | 8개: 아이디와 비밀번호·비밀번호만·일회용 코드·생성기(기본 Alt+Shift+U·P·O·G) + 저장·칸 다시 찾기·칸 고르기·잠그기. 강제 다시 가져오기·다시 열기는 해당 없음(계정을 미리 가져오지 않고, 잠금 해제는 팝업). `request_autotype` ❌, `reload_extension` ❌ · 사람 확인([MANUAL_CHECKS](MANUAL_CHECKS.md)) |
| 컨텍스트 메뉴 | `background/init.js`, `background/page.js` | ✅ | M4 | 편집 칸 오른쪽 클릭에 7개(계정이 하나면 바로 입력, 아니면 팝업) · 사람 확인([MANUAL_CHECKS](MANUAL_CHECKS.md)) |
| 페이지 로드 자동 입력, 관련 계정 자동 입력, 자동 제출 | `autoFillSingleEntry`, `autoFillRelevantCredential`, `autoSubmit` | ✅ | M4 | 모두 기본 꺼짐(I10). 계정이 하나일 때만, 같은 출처 프레임만. 항목·그룹·사이트 규칙의 자동 제출 건너뛰기를 따른다 · `packages/extension/test/page-integration.test.ts`, `e2e/extension-m4.spec.ts`(일회용 코드) |
| 계정 자동 가져오기 | `autoRetrieveCredentials` | 🔁 | M4 | 2단계 권한일 때 페이지 스크립트는 계정 **수**만 받는다(목록은 메뉴 프레임에만) |
| 2단계 로그인에서 이동 후에도 계정 유지 | `background/page.js` `redirectAllowance`(3) | ✅ | M4 | 저장 대기 60초·페이지 이동 3번, 1단계 아이디를 같은 출처의 비밀번호 단계와 합친다 · `packages/extension/test/page-integration.test.ts`, `e2e/extension-m4.spec.ts` |
| SPA·동적 폼 감지 | `content/observer-helper.js`, `useObserver` | ✅ | M4 | MutationObserver, 처음 보는 칸을 누르면 바로 다시 찾기 · `e2e/extension-m4.spec.ts` |
| 사전 정의 사이트(필드 감지 예외 목록) | `common/sites.js`, `usePredefinedSites` | ✅ | M4 | 두 목록(2단계 로그인, 개선된 칸 찾기)을 옮김(GPL 표기, NOTICE). 사이트별 예외 코드는 옮기지 않음 · `packages/extension/test/page-integration.test.ts` |
| 사이트별 설정: 무시(없음·일반·전체·자동 제출·패스키), 사용자명만, 개선된 필드 감지, iframe 허용 | `options/options.js` `sitePreferences`, `common/global.js` `IGNORE_*` | ✅ | M4 | 옵션 › 사이트 규칙. "이 사이트 안 함" = 일반 무시. 패스키 무시(M8)와 전체 무시는 그 사이트의 패스키 요청을 브라우저에 넘긴다 · `packages/extension/test/page-integration.test.ts`, `e2e/extension-m4.spec.ts`, `packages/extension/test/passkeys.test.ts`, `e2e/extension-m8.spec.ts` |
| TOTP 필드 입력·아이콘·자동완성 | `content/totp-field.js`, `content/totp-autocomplete.js`, `showOTPIcon`, `autoFillSingleTotp` | ✅ | M4 | `one-time-code`와 KeePassXC-Browser 규칙, 나뉜 코드 칸, 자동 입력은 기본 꺼짐 · `e2e/extension-m4.spec.ts` |
| HTTP 기본 인증(계정 선택 창, 자동 입력·전송) | `background/httpauth.js`, `popups/popup_httpauth.*`, `autoFillAndSend` | ✅ | M4 | 자동 전송 기본 꺼짐 · `e2e/extension-m4.spec.ts` |
| 패스키 사용, 브라우저 기본 동작으로 넘기기, 기본 패스키 그룹 | `content/passkeys*.js`, `passkeys`, `passkeysFallback`, `defaultPasskeyGroup` | ✅ | M8 | 옵션 › 패스키(기본 꺼짐, I10). 넘기기(기본 켬): 이 사이트의 패스키가 없을 때, 확인 창에서 "다른 기기 사용"을 고를 때, 확장이 처리할 수 없을 때(로그아웃, 다른 출처 프레임, 지원하지 않는 알고리즘) 원래 `navigator.credentials`를 부른다. 조건부 UI는 늘 브라우저로. 기본 그룹은 로그인 기본 그룹과 같은 방식(비면 로그인을 저장하는 그룹)이고 확인 창에서 바꿀 수 있다 · `packages/extension/test/passkeys.test.ts`, `e2e/extension-m8.spec.ts` |
| 기본 비밀번호 관리자로 설정(브라우저 저장 끄기) | `defaultPasswordManager`, `common/global_ui.js`(`privacy.services.passwordSavingEnabled`) | ✅ | M4 | 옵션 › 크롬 비밀번호 저장, 선택 권한 `privacy` · 사람 확인([MANUAL_CHECKS](MANUAL_CHECKS.md)) |
| 가져온 계정 메모리 정리 시간 | `clearCredentialsTimeout`(10초) | 🔁 | M2 | 자동 잠금(확장을 안 쓴 지 N분, 화면 잠금)으로 대신한다. 엔진은 값을 입력할 때만 한 항목을 꺼낸다 |
| 알림, 시작 가이드, 문제 해결 가이드 | `showNotifications`, `options/getting_started.*` | ✅ | M2, M7 | M2: 옵션 화면 안내 문구와 오류 문구. M7: 옵션의 시작 가이드(주소·접근 허용·로그인·금고·잠금 해제 5단계, 두 단계 권한 설명, 다 하면 접힘) · `e2e/extension.spec.ts` |
| 테마(시스템·라이트·다크), 컴팩트 모드 | `colorTheme`, `useCompactMode`, `offscreen/` | ✅ | M7 | 팝업·옵션·빠른 잠금 해제 창·페이지 메뉴에 같은 팔레트(WCAG AA) · `packages/extension/test/m7.test.ts`, `packages/extension/test/contrast.test.ts`, `e2e/extension.spec.ts`(밝게·어둡게 검사) |
| 설정 가져오기·내보내기 | `options/options.js` | ✅ | M7 | 공통 설정만(이 브라우저의 이름·금고 선택·로그인은 빼고), 잘못된 값은 건너뜀 · `packages/extension/test/m7.test.ts` |
| 관리자 정책 | `managed_storage.json`(`chrome.storage.managed`) | ⏳ | M10 | J 표와 같음 |
| 디버그 로그 | `debugLogging` | 🔁 | M7 | 확장은 로그를 남기지 않는다. 대신 옵션의 진단 정보(버전·상태·바꾼 스위치만, 주소·이름·토큰·금고 내용 없음, I6) · `packages/extension/test/m7.test.ts` |
| KeePassXC 업데이트 확인 | `checkUpdateKeePassXC` | ❌ | — | HACS·스토어가 담당(J 표) |
| 연결 방식(네이티브 메시징), NaCl 메시지 암호화 | `background/keepass.js`, `connectionMethod`, `nacl*.js` | ❌ | — | HTTPS API + 금고 종단간 암호화(G-1) |

## H. 패스키

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 패스키 등록(확인 화면) | `src/browser/BrowserPasskeys`, `BrowserPasskeysConfirmationDialog` | ✅ | M8 | 페이지 MAIN 월드에서 `navigator.credentials.create`를 감싸고, 페이지가 덮을 수 없는 확장 창에서 확인한다(출처는 서비스워커가 `sender`로 계산, RP·사용자 이름은 글자로만). 잠겨 있으면 그 창에서 연다. 키는 offscreen 엔진이 만들고 개인 키는 엔진 밖으로 나가지 않는다 · `packages/core/test/passkeys.test.ts`, `packages/extension/test/passkeys.test.ts`, `e2e/extension-m8.spec.ts`, 실제 크롬·webauthn.io는 [MANUAL_CHECKS.md](MANUAL_CHECKS.md) |
| 패스키로 로그인 | 같음 | ✅ | M8 | 허용 목록·RP ID로 찾고(휴지통·숨긴 항목 제외), 확인 창에서 고른 하나로 엔진이 서명한다. 잠겨 있으면 창에서 열고 이어서 로그인 · `packages/core/test/passkeys.test.ts`(KeePassXC `testGet`), `packages/extension/test/passkeys.test.ts`, `e2e/extension-m8.spec.ts` |
| 사이트당 여러 패스키, 기존 패스키 갱신 | `docs/topics/Passkeys.adoc` | ✅ | M8 | 같은 RP·사용자 핸들이면 새 항목과 그 항목 덮어쓰기 중에 고른다(이전 상태는 히스토리). `excludeCredentials`에 걸리면 알린 뒤 `InvalidStateError` · `packages/extension/test/passkeys.test.ts`, `e2e/extension-m8.spec.ts` |
| 알고리즘 ES256·EdDSA·RS256 | `BrowserPasskeys` | ✅ | M8 | WebCrypto(I7). EdDSA는 WebCrypto Ed25519가 있는 크롬에서만. KeePassXC `TestPasskeys` 벡터와 같은 증명 객체·RSA 서명 · `packages/core/test/passkeys.test.ts`, `e2e/extension-m8.spec.ts`(신뢰 당사자가 따로 검증) |
| 저장 속성 `KPEX_PASSKEY_*` | `src/core/EntryAttributes` | ✅ | M8 | KeePassXC와 호환(자격 증명 id·개인 키·사용자 핸들 보호, BE·BS `1`, 태그 `Passkey`). StrongBox 이름을 먼저 읽고, BE·BS가 없으면 켠 것으로 본다. KeePassXC CLI가 쓴 항목으로 로그인(CI) · `packages/core/test/passkeys.test.ts`, `e2e/extension-m8.spec.ts`, `e2e/panel-m8.spec.ts` |
| `.passkey` 내보내기·가져오기 | `src/gui/passkeys/` | ✅ | M8 | KeePassXC JSON(키 정렬, 네 칸 들여쓰기). 패널: 항목 편집기 › 패스키(저장 전 편집 내용에서 가져오기·바꾸기·지우기·내보내기), 더 보기 › 패스키 가져오기(여러 파일과 여기서 내보낸 zip, 기본 그룹 `Imported Passkeys` 또는 그 그룹의 기존 항목), 리포트 › 패스키에서 내보내기(여러 개는 zip) · `packages/core/test/passkeys.test.ts`, `packages/frame/test/controller-m8.test.ts`, `e2e/panel-m8.spec.ts` |
| localhost 허용 | `Config::Browser_AllowLocalhostWithPasskeys` | ✅ | M8 | 옵션 › 패스키 › localhost 허용(기본 꺼짐). HTTP는 `localhost`·`*.localhost`만 · `packages/core/test/passkeys.test.ts`(`testAllowLocalhostWithPasskeys`), `packages/extension/test/passkeys.test.ts` |

## I. 잠금과 보안 설정

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 클립보드 자동 지우기(10초) | `Config::Security_ClearClipboard*` | ✅ | M2 | 확장: offscreen 문서가 N초 뒤 지움(팝업이 닫혀도) · `packages/extension/test/engine.test.ts`. 패널은 창에 포커스가 있을 때만 가능 |
| 유휴 시 잠금(900초) | `Config::Security_LockDatabaseIdle*` | ✅ | M1 | 기본 15분 · `packages/frame/test/controller.test.ts` |
| 화면 잠금·사용자 전환 시 잠금 | `Config::Security_LockDatabaseScreenLock` | 🔁 | M2 | `chrome.idle`의 `locked`(기본 켬) · 사람 확인 [MANUAL_CHECKS.md](MANUAL_CHECKS.md) 11번 |
| 최소화 시 잠금 | `Config::Security_LockDatabaseMinimize` | 🔁 | M1 | 패널이 숨겨진 뒤 일정 시간(기본 5분, 바로·안 함 선택) |
| 검색어 자동 지우기 | `Config::Security_ClearSearch*` | ✅ | M3 | `clear_search_minutes` |
| 미리보기에서 비밀번호·TOTP 숨김 | `Config::Security_Hide*PreviewPanel` | ✅ | M3 | `hide_password_preview`(기본 켬)·`hide_totp_preview` |
| 휴지통 이동 확인 | `Config::Security_NoConfirmMoveEntryToRecycleBin` | ✅ | M3 | 기본 켬(KeePassXC는 끔) |
| 빠른 잠금 해제(Windows Hello, Touch ID) | `src/quickunlock/` | 🔁 | M5 | WebAuthn PRF 패스키(PRF 출력 → HKDF → AES-GCM으로 복합 키 구성요소를 봉함, 금고·`credentials_epoch`에 묶임). 확장: 옵션에서 등록, 별도 창에서 해제, 묶음은 확장 IndexedDB. 패널: 경고와 함께 선택, 묶음은 서버(불투명). 세션 PIN은 확장만(Argon2id, `storage.session`, 5회). KeePassXC처럼 마스터 키가 바뀌면 폐기 · `packages/core/test/quickunlock.test.ts`, `packages/frame/test/controller-m5.test.ts`, `packages/extension/test/engine.test.ts`, `tests/test_m5_server.py`, `e2e/panel-m5.spec.ts`, `e2e/extension-m5.spec.ts`. 실제 Windows Hello·보안 키는 사람 확인([MANUAL_CHECKS.md](MANUAL_CHECKS.md) 25–28번) |
| 데이터베이스 비밀번호 최소 품질 | `Config::Security_DatabasePasswordMinimumQuality` | ✅ | M1 | zxcvbn "양호"(3) 이상 |
| 화면 캡처 방지 | `docs/topics/UserInterface.adoc` | ❌ | — | 웹에서 불가. 대신 창이 비활성일 때 가리는 옵션(M7 `hide_when_inactive`, Esc로 걷히지 않음) · `e2e/panel-m7.spec.ts` |
| 아이콘 다운로드 대체 서비스 | `Config::Security_IconDownloadFallback` | ❌ | — | 외부 조회를 하지 않는다 |

## J. 데스크톱 전용 기능

| 기능 | 원본 위치 | 처리 | 비고 |
|---|---|---|---|
| Auto-Type(전역 단축키, 시퀀스, 창 연결) | `src/autotype/` | ❌ | 확장프로그램 자동 입력이 대신한다 |
| SSH Agent | `src/sshagent/` | ❌ | `KeeAgent.settings` 첨부는 보존 |
| Secret Service | `src/fdosecrets/` | ❌ | |
| 트레이, 시작 시 실행, 창 최소화 동작 | `Config::GUI_*` | ❌ | |
| 업데이트 확인 | `src/networking/UpdateChecker` | 🔁 | HACS·스토어가 담당. 확장이 로그인 때 `/info`의 API 버전·`min_client_version`을 확인(M2) · `packages/extension/test/settings-badge.test.ts` |
| 명령줄 옵션·환경 변수 | `docs/topics/UserInterface.adoc` | ❌ | 데스크톱 앱이 없다. 명령줄 도구 `haskp`의 옵션·환경 변수는 L 표 |
| 관리자 정책 | `docs/topics/AdminOptions.adoc` | ⏳ | `chrome.storage.managed` (M10) |

## K. KeeShare

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 그룹 공유(가져오기·내보내기·동기화) | `src/keeshare/` | 🔁 | M9 | Home Assistant 사용자 간 공유 금고: 금고 키를 사람마다 HPKE(RFC 9180)로 봉해 서버에 둔다. 지문 다섯 단어, 키 고정, 제거하면 새 금고 키. 파일 경로를 지켜보는 자동 동기화는 없다(파일 시스템 없음) · `packages/core/test/sharing.test.ts`, `tests/test_m9_server.py`, `packages/frame/test/controller-m9.test.ts`, `e2e/panel-m9.spec.ts`, `e2e/extension-m9.spec.ts` |
| 공유 컨테이너(비밀번호 있는 KDBX) | `ShareExport`, `ShareImport` | ✅ | M9 | 그룹 편집 › 컨테이너: 그룹을 루트로 한 KDBX 4 내보내기(그룹 밖 참조는 값으로, 휴지통 제외), `.kdbx`·`.kdbx.share`(안의 `container.share.kdbx`) 병합(`Merger` 동기화 방식) · `packages/core/test/keeshare-autoopen.test.ts`, `packages/frame/test/controller-m9.test.ts`, `e2e/panel-m9.spec.ts` |
| 서명 인증서 | `KeeShareSettings` | ❌ | — | 원본에서도 폐기 예정. 서명된 컨테이너의 서명은 KeePassXC처럼 무시하고 데이터베이스만 읽는다 |

## L. 명령줄 도구

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| `add` `edit` `rm` `mv` `mkdir` `rmdir` `ls` `show` `search` `clip` `db-create` `db-edit` `db-info` `export` `import` `merge` `attachment-*` `open` `close` | `src/cli/` | 🔁 | M10 | `cli/haskp.py`(파이썬 3.10 이상, 표준 라이브러리만, 사용자 결정): 암호문을 HA에서 받아 나만 읽는 임시 파일로 `keepassxc-cli`에 넘긴다. 마스터 비밀번호는 keepassxc-cli가 직접 묻고 이 도구는 보지 않는다(암호 코드 없음). 바뀐 파일은 `If-Match`로 올리고, 그새 바뀌었으면(412) 최신 리비전을 받아 `keepassxc-cli merge -s`로 합쳐 다시 올린다. 올리지 못한 변경은 `kept/`에 남긴다. 마스터 키 변경(`db-edit` 한 번 실행은 옵션으로 알아보고 `open` 세션은 묻는다)은 `credentials_epoch`로 알린다. 공유 금고는 패널·확장에서만. 금고 목록·내려받기, 백업 목록·내려받기·되돌리기, 연결된 브라우저 목록·해지, 모두 잠그기는 비밀번호 없이 한다. 장기 액세스 토큰, 10개 언어 · `tests/test_cli.py`(실제 keepassxc-cli 병합은 CI), `scripts/verify-dev-ha-cli.mjs` |
| `generate` `diceware` | `src/cli/Generate`, `Diceware` | ✅ | M3 | 생성기 화면 |
| `estimate` | `src/cli/Estimate` | ✅ | M3 | 생성기의 강도 추정 |
| `analyze` | `src/cli/Analyze` | ✅ | M6 | 유출 확인 리포트 |

## M. ha-webauthn-mfa

| 기능 | 원본 위치 | 처리 | M | 비고 |
|---|---|---|---|---|
| 패스키로 Home Assistant 로그인 | `__init__.py`, `provider.py` | ❌ | M10 | 부록 A-4에 따라 내장하지 않는다(사용자 결정): 필요하면 ha-webauthn-mfa를 함께 설치한다([INSTALL](INSTALL.md)·[FAQ](FAQ.md)). 둘은 서로 모르고 따로 동작한다 |
| 패스키 등록·이름·삭제 패널 | `www/webauthn-panel.js`, `http_views.py` | 🔁 | M5 | 금고 간편 잠금 해제용 패스키 관리: 패널 금고 설정 › 간편 잠금 해제, 확장 옵션 › 간편 잠금 해제(이름·삭제, 금고당 10개) · `packages/frame/test/controller-m5.test.ts`, `e2e/panel-m5.spec.ts`, `e2e/extension-m5.spec.ts` |
| WebAuthn 등록·인증 절차 | `http_views.py` | 🔁 | M5 | 브라우저 안에서만: PRF 확장으로 금고 키 묶음을 푼다. 서버는 어설션을 검증하지 않고 불투명 묶음만 보관(`quick_unlock/*`) · `packages/core/src/quickunlock/webauthn.ts`, `tests/test_m5_server.py` |
| 출처 정규화 | `origins.py` | 🔁 | M5 | RP ID를 따로 정하지 않고 브라우저가 지금 출처의 호스트를 쓴다(패널은 HA 주소, 확장은 확장 ID). 서버 검증이 없어 출처 목록이 필요 없다. 다른 HA 주소에서는 그 주소에서 따로 등록한다 |
| 여러 출처(Related Origin Requests), `/.well-known/webauthn` | `origins.py`, `http_views.py` | ❌ | M10 | 로그인 모듈에만 필요한데 그 모듈을 내장하지 않는다(A-4) |
| "로그인 유지" 호환 | `www/webauthn-login.js` | ❌ | M10 | 위와 같음 |
| 사용자별 독립 관리 | `store.py` | ✅ | M1 | 금고·설정·기기가 사용자별 · `tests/test_http_api.py`(다른 사용자 403), `tests/test_devices.py` |
| 설정 흐름·옵션 흐름 | `config_flow.py` | ✅ | M1 | 최대 크기·백업 보존·사이드바 · `tests/test_config_flow.py` |
| YAML 설정 가져오기 | `__init__.py` | ❌ | — | 신규 통합이라 불필요 |
| 다국어 프런트(패널·로그인 화면) | `frontend_translations.py`, `www/translations/` | ✅ | M1, M7 | M7: 10개 언어(한·영·일·중 간체·독·프·스·포·이·네), 패널·카드·확장·설정 흐름·서비스. 키·자리표시자·복수형 검사 · `packages/core/test/i18n.test.ts`, `tests/test_manifest_translations.py` |
| HTTPS 개발 환경 | `compose.yaml`, `Caddyfile` | ✅ | M0 | `compose.yaml`, `Caddyfile`, Docker 없는 `scripts/dev-ha-wsl.sh`, `docs/DEVELOPMENT.md` |
| CI·릴리스 자동화 | `.github/workflows/`, `scripts/release.py` | ✅ | M0, M7 | M0: `.github/workflows/{validate,hacs,python,js}.yml`. M7: `.github/workflows/release.yml`(릴리스를 발행하면 태그된 코드로 빌드·검사 후 파일 첨부), 재현 가능한 zip `scripts/make-release.mjs`, [PUBLISHING](PUBLISHING.md) |

## N. 참고 프로젝트에 없지만 넣는 것

| 기능 | M | 이유 |
|---|---|---|
| 비상 키트(인쇄용) | M5 | 마스터 비밀번호 분실 대비. 비밀은 넣지 않고 손으로 채울 빈칸만 · `packages/frame/test/controller-m5.test.ts`, `e2e/panel-m5.spec.ts` |
| 롤백 감지(이 브라우저가 본 최신 리비전과 비교) | M5 | 서버가 이전 버전을 내면 경고하고, 열린 동안이면 저장을 멈추고 고르게 한다 · `packages/frame/test/controller-m5.test.ts`, `e2e/panel-m5.spec.ts`, `packages/extension/test/engine.test.ts` |
| Home Assistant 수리 항목·`lock_all` 서비스 | M5 | HTTPS 주소 없음, 약한 KDF, 크기 한도 근접, 프런트엔드 파일 없음(개수만) · `tests/test_m5_server.py` |
| 불변식 I1–I10 점검표·메시지 스키마 퍼징·공급망 검사 | M5 | `packages/core/test/invariant-coverage.test.ts`, `frame-protocol-fuzz.test.ts`, `supply-chain.test.ts`, `packages/extension/test/fuzz.test.ts`, [SECURITY.md](../SECURITY.md) |
| Home Assistant 센서·이벤트 | M6 | Home Assistant다운 연동. 통계 센서는 관리자 옵션과 소유자의 공개를 둘 다 켜야 생긴다(개수·날짜만, 상태 속성 없음). 서비스 `backup_now`·`prune_backups`, 진단(버전·개수만), 새 브라우저 수리 알림(확인·해지) · `tests/test_m6_server.py`, `e2e/panel-m6.spec.ts`, `scripts/verify-dev-ha.mjs`, `scripts/verify-dev-ha-extension.mjs` |
| Lovelace 카드 | M6 | 대시보드 요청. 읽기 전용, 카드마다 잠금 해제, 편집기(제목·금고) · `packages/frame/test/controller-m6.test.ts`, `packages/shell/test/m6.test.ts`, `e2e/panel-m6.spec.ts`, `tests/test_m6_server.py`, 실제 대시보드는 `scripts/verify-dev-ha.mjs` |
| 만료 임박 알림 예시 자동화 | M6 | 만료 수 센서와 다음 만료 시각 센서로 · [README](../README.md) |
| 접근성(WCAG 2.2 AA 대비, 키보드만으로 사용, 이름·역할·상태) | M7 | 모든 사람이 쓰도록. HA 테마에서 대비를 맞춘 팔레트를 만들고(밝게·어둡게), 의존성 없는 자체 검사로 모든 화면을 확인 · `e2e/a11y.ts`, `e2e/a11y.spec.ts`, `packages/core/test/contrast.test.ts`, `packages/frame/test/theme.test.ts` |
| 오프라인 캐시(HA가 꺼져도 조회) | M2 | 가정용 서버의 가용성 보완 · `packages/extension/test/engine.test.ts`, `e2e/extension.spec.ts` |
| 서버 백업 링과 복원 화면 | M1, M3 | |
| 항목 유형(카드·신원·보안 메모·와이파이) | M10 | 1Password와 비슷한 사용성. 종류는 항목 사용자 데이터 `HASKP_TYPE`, 값은 `card_*`·`identity_*`·`wifi_*` 속성이라 KeePassXC에서는 평범한 추가 속성으로 보이고 그대로 남는다(로그인은 표시 없음). 패널: 새 항목에서 종류 고르기, 종류별 편집 칸(가린 칸·월·연도·국가 등), 사이드바 종류 필터, 목록 줄(카드 브랜드와 끝 4자리, 이름, 네트워크 이름), 와이파이 QR. 가져오기: Bitwarden·1PUX·Proton Pass의 카드·신원·메모를 종류로 (KeePassXC는 일반 속성으로 가져온다). 확장: 팝업에서 이 페이지 양식에 카드·신원 넣기(누를 때만 I10, 다른 사이트 프레임은 묻고 나서 그 프레임의 칸 값만 I3, 카드는 보안 연결 페이지와 프레임에만), 종류 필터, 상세(가린 칸은 하나씩 보기·복사, 수정은 패널) · `packages/core/test/item-types.test.ts`, `packages/extension/test/invariants.test.ts`, `packages/extension/test/engine.test.ts`, `e2e/panel-m10.spec.ts`, `e2e/extension-m10.spec.ts`, `e2e/fields-m10.spec.ts`(칸 분류기) |
