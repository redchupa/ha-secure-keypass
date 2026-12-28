# 릴리스와 배포

릴리스, HACS 기본 저장소 등록, 크롬 웹 스토어 등록은 모두 **사용자 승인 뒤에** 한다
(`CLAUDE.md` "사용자와의 약속"). 이 문서는 그 절차와 점검 목록이다.

## 버전

- 유의적 버전(`MAJOR.MINOR.PATCH`). 다음 값이 모두 같아야 한다. `scripts/make-release.mjs`가
  다르면 실패한다.
  - `package.json`(루트)과 `packages/*/package.json`, 작업 공간 의존성 `"@haskp/core"`
  - `packages/extension/manifest.json`
  - `custom_components/ha_secure_keypass/manifest.json`
  - `cli/haskp.py`의 `VERSION`(명령줄 도구, M10)
  - 시험(`tests/test_init.py`, `e2e/extension.spec.ts`)은 manifest에서 버전을 읽으므로 고치지 않는다
- 바꾼 뒤 `npm install --package-lock-only`로 잠금 파일을 맞춘다.
- `MIN_CLIENT_VERSION`(통합이 받아 주는 가장 낮은 확장 버전)은 프로토콜이 호환되지 않게 바뀔
  때만 올린다. 1.1.0도 `0.1.0`이다(M8–M10은 명령·필드·`info.features`를 더하기만 했다. 1.0.0
  확장은 공유 금고를 열지 못해도 그 밖은 전처럼 쓴다). 1.2.0도 `0.1.0`이다(M11은 `GET /vaults`의
  `look`, `stats/report`의 선택 필드 `score`, 이벤트 `device_added`, 서비스·엔티티·prefs 키를
  더하기만 했다. 1.1 확장은 계정 모양을 따르지 않을 뿐이고, 1.2 확장은 `look`이 없는 옛 통합에서
  자기 모양을 쓴다).
- 1.0.x는 보안 수정과 버그 수정, 1.x는 기능 추가.

## 릴리스 전 점검

1. `main`의 CI 4개(Python, JavaScript, HACS Action, Validate with hassfest)가 통과
2. 로컬: `npm run lint`, `npm test`, `npm run build`, `npm run e2e`, WSL에서 `pytest -v`·`ruff`
3. 실제 HA 확인: `scripts/verify-dev-ha.mjs`(패널), `scripts/verify-dev-ha-extension.mjs`(확장)
4. **발행 전 점검(`PLAN.md` §7) 0건.** 검사 패턴(사설 IP, 개인 도메인, 실명, 토큰 머리말, 개인키
   머리말 등)은 저장소에 적지 않는다. `../MASTER_PLAN.md`의 금지 목록에서 패턴을 가져와 로컬에서만
   실행한다. 예:

   ```powershell
   git grep -nIE -f "$env:TEMP\haskp-forbidden.txt" -- . ':!package-lock.json'
   git log -p --all | Select-String -Pattern (Get-Content "$env:TEMP\haskp-forbidden.txt")
   ```

   `haskp-forbidden.txt`는 저장소 밖(임시 폴더)에 두고 끝나면 지운다. 이미지(`docs/images/`)는
   눈으로 확인한다(합성 데이터 `example.com`만).
5. 릴리스 zip을 로컬에서 만들어 본다: `npm run build`, `npm run release -- --tag v<버전>`.
   `dist/release/`에 파일 5개가 생기고, 같은 커밋에서 다시 만들면 SHA-256이 같다.
6. 깨끗한 Home Assistant(새 설정 폴더)에 `ha_secure_keypass.zip`을 풀어 설치·로드되는지 본다.

## 릴리스 만들기

```powershell
git tag -a v1.2.0 -m "v1.2.0"
```

```powershell
git push origin v1.2.0
```

```powershell
gh release create v1.2.0 --title "v1.2.0" --notes-file release-notes.md
```

릴리스를 **발행**하면 `.github/workflows/release.yml`이 태그된 코드에서 `npm ci`·`npm audit`·
`npm test`·`npm run build`를 거쳐 `make-release.mjs --tag`를 실행하고 다음 파일을 첨부한다.
태그가 버전과 다르면 실패한다.

| 파일 | 용도 |
|---|---|
| `ha_secure_keypass.zip` | HACS가 설치하는 통합(`hacs.json`: `zip_release`, `filename`). 빌드된 패널 포함 |
| `ha-secure-keypass-extension-<버전>.zip` | 압축 해제 로드용 확장. manifest `key`가 있어 모든 사본의 확장 ID가 같다 |
| `ha-secure-keypass-extension-<버전>-chrome-web-store.zip` | 스토어 업로드용. `key`만 뺐다 |
| `ha-secure-keypass-firefox-<버전>.zip` | 파이어폭스판(Manifest V2, 1.1.0부터). 서명 전이라 임시 부가 기능으로 로드한다. AMO에 올릴 때도 이 파일(부록 A-5, 사용자 승인) |
| `SHA256SUMS.txt` | 위 네 파일의 SHA-256 |

릴리스 노트에는 바뀐 점, 업그레이드 주의(있다면), 알려진 한계, 확인 방법(`sha256sum -c
SHA256SUMS.txt`)을 적는다.

### 릴리스 뒤 확인

- 릴리스에 파일 5개가 붙었는지, `SHA256SUMS.txt`가 맞는지
- Marketplace(2026.10은 HACS)에 새 버전이 보이고 설치되는지(패널이 열리는지)
- 확장 zip을 풀어 로드하고 로그인·입력이 되는지
- 문제가 있으면 릴리스를 지우지 말고 `1.0.x`로 고쳐 다시 낸다(이미 받은 사람이 있을 수 있다)

## HACS 기본 저장소

사용자 지정 저장소 없이 HACS 검색에 나오도록 `hacs/default` 저장소에 풀 리퀘스트를 보냈고, 2026-12-28
병합됐다. 아래 요건은 목록에 있는 동안 계속 지킨다.

| 요구 사항 | 상태 |
|---|---|
| 공개 GitHub 저장소, 설명, 토픽 | 됨 |
| `hacs.json`(`name`, `zip_release`, `filename`, `homeassistant`) | 됨 |
| `manifest.json`(`domain`, `documentation`, `issue_tracker`, `codeowners`, `version`) | 됨 |
| 브랜드 이미지(통합 폴더의 `brand/`) | 됨, HACS Action의 brands 검사 통과 |
| README | 됨(한국어 본문 + 영어 `README.en.md`) |
| HACS Action·hassfest 통과(무시한 검사 없음) | 됨(CI) |
| GitHub 릴리스 1개 이상 | 됨([v1.0.0](https://github.com/redchupa/ha-secure-keypass/releases/tag/v1.0.0)) |
| `hacs/default`에 PR(`integration` 목록에 `redchupa/ha-secure-keypass`를 알파벳 순서로 추가) | 됨([hacs/default#16249](https://github.com/hacs/default/pull/16249), 2026-12-28 병합) |

경과: 2026-12-12 PR, 2026-12-18 변경 요청(기기 정보에서 후원 정보를 빼라 → v1.2.2에서 제조사를 프로젝트
이름으로), 2026-12-28 승인·병합. 병합 뒤 사용자의 HACS에 보이기까지 최대 8시간이 걸린다(hacs-bot 안내.
HACS 공개 데이터 `data-v2.hacs.xyz/integration/repositories.json`에는 병합 3시간쯤 뒤엔 없었고 6시간 뒤엔
있었다). 목록을 아직 새로 받지 않은 HA를 위해 `docs/INSTALL.md`에 사용자 지정 저장소로 추가하는 방법을
남겨 두었다.

## 스토어

등록은 사용자 결정(`PLAN.md` 부록 A-5)이고 2026-12-12 승인됐다. 붙여 넣을 내용(설명, 단일
목적, 권한별 사유, 데이터 사용 신고, 검토자 안내, AMO 빌드 방법)과 이미지 목록은
[STORE_LISTING.md](STORE_LISTING.md). 이미지는 `scripts/make-store-images.mjs`로 만든다.
계정 만들기, 약관 동의, 등록비 결제, 개인 정보 입력은 사용자 본인이 한다.

| 스토어 | 계정 | 올리는 파일 | 검토 |
|---|---|---|---|
| 크롬 웹 스토어(`chrome.google.com/webstore/devconsole`) | Google 계정, 1회 등록비, 게시자 이름, 연락 이메일 확인 | `…-chrome-web-store.zip` | 며칠 |
| 엣지 애드온(Partner Center, `partner.microsoft.com/dashboard/microsoftedge`) | Microsoft 계정, 개인(Individual) 등록 무료, 게시자 표시 이름(50자) | 같은 zip | 최대 영업일 7일 |
| 파이어폭스 AMO(`addons.mozilla.org/developers`) | Mozilla 계정 무료, 첫 제출 때 배포 계약 동의 | `ha-secure-keypass-firefox-<버전>.zip`과 소스 zip(`git archive`) | 자동 검사 뒤 사람 검토 |

순서:

1. 사용자가 각 스토어에 로그인하고 개발자 계정을 만든다(게시자 이름은 공개된다. 저장소와 같은
   `redchupa`를 권한다)
2. AMO는 파일을 올리면 바로 자동 검사(addons-linter)를 하므로, 태그 전에 그 결과를 본다
3. 새 항목에 릴리스 파일을 올리고 STORE_LISTING.md대로 채운다: 설명(영어·한국어),
   카테고리, 이미지, 개인정보 처리방침 주소, 권한별 사유, 데이터 사용 신고, 검토자 안내
4. 검토 제출. 통과하면 README·INSTALL의 설치 안내에 스토어 링크를 더한다. 스토어판은 확장
   ID가 달라서 압축 해제판에서 옮겨 가는 사용자는 다시 로그인해야 한다

새 버전은 같은 항목에 새 파일을 올린다. 버전은 늘 커져야 하고, 세 스토어 모두 같은 번호를 다시
쓸 수 없다.

스토어마다 다른 점(1.2.0 때 확인):

- 크롬 "Test instructions"는 500자까지다. STORE_LISTING의 크롬용 짧은 판을 쓴다. 크롬 웹 스토어
  개발자 대시보드는 확장(Claude in Chrome)이 다룰 수 없다(크롬이 스토어 페이지에서 확장을 막는다).
  그래서 1.2.3부터 새 버전은 크롬 웹 스토어 API(v2)로 올린다:
  `node scripts/cws-publish.mjs upload dist/release/ha-secure-keypass-extension-<버전>-chrome-web-store.zip`
  (올리고 바로 검토 제출, `status`는 공개 버전과 검토 중 버전). 자격 증명은 저장소 밖
  `~/.haskp-cws/`(`client.json`·`config.json`·`token.json`)에만 둔다. 처음 한 번 한 준비(2026-12-19):
  Google Cloud 프로젝트 `haskp-cws-publish`에 Chrome Web Store API를 켜고, Google 인증 플랫폼(외부,
  앱 홈페이지·개인정보처리방침은 이 저장소 주소, 승인된 도메인 `github.com`)과 OAuth 클라이언트(데스크톱
  앱)를 만들어 프로덕션으로 게시했다(테스트 상태면 리프레시 토큰이 7일 만에 끊긴다). 그다음 `auth`로
  동의했다. 검증받지 않은 앱이라는 경고가 뜨지만 구글 문서대로 API는 쓸 수 있다. 게시자 ID는 대시보드의
  계정 설정이나 크롬 웹 스토어 메일의 `devconsole/<게시자 ID>/…` 링크에 있다. API는 등록정보와 Test
  instructions를 바꾸지 못하므로 그것은 사용자가 대시보드에서 바꾼다.
- 엣지는 검토 중에도 Update로 새 패키지를 올릴 수 있다(초안이 따로 생긴다). Microsoft 문서의
  순서대로 이전 제출은 Extension overview에서 Cancel submission했다(5–10분 걸림. 검토는 처음부터
  다시 시작한다). 새 패키지를 올릴 때마다 패키지가 알리는 언어(11개)가 등록정보에 다시 붙으므로, 설명이 없는 언어는 빼고 영어·한국어만 둔다(1.2.1도 같았다).
  스크린샷을 새로 올리면 언어마다 캡션(Add image caption)을 넣어야 등록정보 단계가 완료되고
  Publish가 눌린다(경고 없이 회색으로만 남는다). 게시할 때 "Notes for certification"(2000자
  이하)을 매번 넣는다.
- AMO는 이전 버전이 검토 대기여도 새 버전을 올릴 수 있다. 그러면 검토를 기다리던 이전 버전은
  "Disabled by Mozilla"로 바뀐다(1.2.0 때 1.1.1. 활동 기록에 검토자 조치가 없었다 — 거절이 아니라
  새 버전이 대신한다). 파일을 올린 뒤 "소스 코드가 필요한가" 단계에서 소스 zip을 붙인다.
  1.2.2·1.2.3 때는 업로드 뒤 그 단계를 건너뛰고 노트 단계(`…/versions/submit/<id>/details`)로 갔다. `…/submit/<id>/source`로
  가서 소스를 붙이면 그 페이지의 Continue가 노트 없이 바로 제출하므로, 버전 노트와 검토자 안내는 버전 관리 페이지
  (`…/versions/<id>`)에서 넣고 Save Changes 했다. 처음부터 소스 단계로 가거나 노트를 먼저 넣고 그 페이지에 소스를 붙인다.
  자동 검사 경고 `action.* is not supported`는 파이어폭스 shim이 `browserAction`으로 바꾸는 것이라 무해하다(검토자 안내에 적는다).
  1.2.2는 제출 1분 안에 자동 검사만으로 공개됐다("tentatively approved" 메일, 사람 검토는 나중에 있을 수 있다. 1.2.0은 3일).
  파이어폭스판에 없는 기능(페이지 안 메뉴)을 보여 주는 확장 화면은 AMO 스크린샷에서 뺀다.
