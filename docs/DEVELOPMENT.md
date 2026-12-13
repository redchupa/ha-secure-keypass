# 개발 환경

## 필요한 것

- Node.js 22.12 이상(검증: 24.15), npm 11
- Python 3.14(HA 테스트 하네스 요구). Windows에서는 **WSL2**에서 실행한다 — HA와 `pytest-homeassistant-custom-component`는 Windows를 직접 지원하지 않는다.
- (선택) Docker: `https://ha.test` 구성용
- (선택) KeePassXC 2.7 이상의 `keepassxc-cli`: 명령줄 도구(`cli/haskp.py`, 파이썬 3.10 이상·표준 라이브러리만)를 실제로 쓰거나 실제 keepassxc-cli 병합 시험을 돌릴 때. 없어도 테스트는 대역으로 돈다
- 보안: `.npmrc`가 `ignore-scripts=true`라 의존성 설치 스크립트가 실행되지 않는다. 의존성은 `PLAN.md` 부록 C 안에서만, 정확한 버전으로.

## 자주 쓰는 명령

| 하는 일 | 명령 |
|---|---|
| JS 의존성 설치 | `npm ci` |
| JS 린트(Prettier + TypeScript strict) | `npm run lint` |
| JS 테스트(Vitest) | `npm test` |
| 프런트 빌드(프레임·셸·확장) → `custom_components/ha_secure_keypass/frontend/` | `npm run build` |
| 패널·확장 e2e(Chromium, 가짜 HA) | `npm run e2e` (빌드 후. 처음 한 번 `npx playwright install chromium`). 확장 테스트 빌드는 `packages/extension/dist-e2e`에 만들고 끝나면 지운다. `HASKP_E2E_DEBUG=1`이면 페이지 콘솔을 출력. `HASKP_E2E_CHANNEL=msedge`면 확장 e2e를 설치된 마이크로소프트 엣지에서 돌린다(M10, 같은 크롬 빌드) |
| 파이어폭스판 e2e(가짜 HA) | `npm run e2e:firefox` (빌드 후. 처음 한 번 `npx playwright install firefox`). Playwright는 파이어폭스에 확장을 넣지 못하므로 테스트가 Playwright의 파이어폭스를 직접 띄우고 WebDriver BiDi `webExtension.install`로 `packages/extension/dist-firefox`를 임시 부가 기능으로 설치한다(`e2e/firefox/bidi.ts`, Node 내장 WebSocket — 새 패키지 없음). 결과는 `e2e/test-results-firefox` |
| Python 테스트용 KDBX 픽스처 다시 만들기 | `npm run fixtures` |
| Python 린트·테스트 | `ruff check custom_components tests scripts cli` · `pytest tests -v` (CI와 같게 `-v`: HA 테스트 플러그인은 `-v`일 때 처음부터 디버그 로그를 켠다. `-q`로는 디버그에서만 나는 로그 문제를 놓친다). 명령줄 도구 시험(`tests/test_cli.py`)은 통합을 띄운 HA 테스트 서버에 `cli/haskp.py`를 돌리고 keepassxc-cli 자리에 대역(`tests/fake_keepassxc.py`)을 쓴다. PATH에 실제 `keepassxc-cli`가 있으면 실제 병합 시험도 돌고, `HASKP_REQUIRE_KEEPASSXC=1`이면 없을 때 건너뛰지 않고 실패한다(CI) |
| 명령줄 도구 | `python cli/haskp.py help` (설치할 것 없음. `cli/**`는 ruff가 파이썬 3.10 문법으로 검사하고, CI가 파이썬 3.10에서 따로 실행해 본다) |
| 임시 브랜드 아이콘 다시 만들기 | `python scripts/make_brand_icons.py` |

Windows에서 Python 쪽은 WSL에서 실행한다. Ubuntu 24.04에는 Python 3.14가 없으므로 [uv](https://docs.astral.sh/uv/)로 만든다.

```powershell
wsl -d Ubuntu-24.04 -- bash -c "cd /mnt/c/<checkout> && uv venv --python 3.14 ~/.venvs/haskp-test && uv pip install --python ~/.venvs/haskp-test/bin/python -r requirements_test.txt -r requirements_lint.txt"
```

```powershell
wsl -d Ubuntu-24.04 -- bash -c "cd /mnt/c/<checkout> && ~/.venvs/haskp-test/bin/ruff check custom_components tests scripts cli && ~/.venvs/haskp-test/bin/pytest tests -v --tb=short"
```

## 개발용 Home Assistant

### A. Docker 없이 (리눅스·WSL2) — M0 검증에 쓴 방법

Windows에서 받은 `node_modules`에는 Windows용 네이티브 바이너리만 있으므로, 빌드는 Windows에서 하고 HA만 WSL에서 띄운다.

```powershell
npm run build
```

```powershell
wsl -d Ubuntu-24.04 -- bash -lc "cd /mnt/c/<checkout> && bash scripts/dev-ha-wsl.sh"
```

- `bash -lc`(로그인 셸)라야 `~/.local/bin`의 `uv`가 PATH에 들어온다. `~/haskp-dev/`에 HA 2026.11.3 가상환경과 설정 폴더를 만들고, 통합을 이 체크아웃에서 심볼릭 링크로 연결한다(`HASKP_HA_VERSION`으로 버전 변경). 프레임 HTML은 설정 항목을 불러올 때 읽으므로, 다시 빌드한 뒤에는 HA를 재시작한다.
- Windows 브라우저에서 `http://localhost:8123`(WSL2가 localhost를 전달). localhost는 보안 컨텍스트라 패널 프레임이 동작한다.
- 처음 한 번 온보딩(개발용 계정을 무작위 비밀번호로 만들고 `~/haskp-dev/dev-credentials.json`(권한 600)에 저장, 통합 추가까지):

```powershell
wsl -d Ubuntu-24.04 -- bash -c "cd /mnt/c/<checkout> && ~/haskp-dev/venv-2026.11.3/bin/python -I scripts/dev_onboard.py"
```

### B. Docker + Caddy (`https://ha.test`)

1. hosts 파일에 `127.0.0.1 ha.test`
2. `make dev-up` (또는 `npm run build` → `make dev-init` → `docker compose up -d`)
3. Caddy 로컬 CA의 **공개** 루트 인증서만 꺼내 신뢰 저장소에 넣는다(CA 개인키는 컨테이너 볼륨에 남는다).

```powershell
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt certs/root.crt
```

```powershell
Import-Certificate -FilePath certs\root.crt -CertStoreLocation Cert:\CurrentUser\Root
```

4. **HA 2026.11부터 HTTP 설정은 UI에서 한다.** 설정 › 시스템 › 네트워크에서 X-Forwarded-For 사용을 켜고 신뢰 프록시에 Docker 네트워크(`172.16.0.0/12`)를 넣은 뒤 **5분 안에 확인**한다. 확인하지 않으면 HA가 이전 설정으로 되돌리고 재시작한다. `configuration.yaml`의 `http:` 블록은 폐기 예정이라 예시 설정에서 뺐다.
5. `https://ha.test` 접속.

## 실제 HA에서 패널 확인 (M1, M3)

개발용 HA를 띄운 뒤(위 A) Windows에서 실행한다. 패널 로드 → 금고 만들기 또는 잠금 해제 → 계정 추가 → 표(가림·보기 버튼) → 디스크의 KDBX를 마스터 비밀번호로 열어 확인(평문 없음) → 잠금·해제 → (M3) 열 선택이 HA 사용자 설정에 저장 → 같은 비밀번호로 마스터 키 변경(다시 암호화, `credentials_epoch` +1) → 가장 최근 백업 되돌리기(새 리비전, 계정 그대로) → 콘솔에 CSP 위반 없음 → HTTP 주소에서 HTTPS 안내까지 확인하고 결과를 JSON으로 낸다. 다시 돌려도 된다(마스터 비밀번호는 그대로다).

```powershell
$env:HASKP_DEV_CREDS = '\\wsl.localhost\Ubuntu-24.04\home\<user>\haskp-dev\dev-credentials.json'; $env:HASKP_DEV_CONFIG = '\\wsl.localhost\Ubuntu-24.04\home\<user>\haskp-dev\config'; node scripts/verify-dev-ha.mjs
```

- HTTP 확인은 `haskp-insecure.test`를 127.0.0.1로 돌리는 브라우저 옵션을 쓴다(localhost가 아니라 보안 컨텍스트가 아니다).
- 새 브라우저 프로필로 처음 로그인하면 HA가 서비스 워커를 넘겨받으며 페이지를 한 번 새로 고친다(HA 기본 화면도 같다). 스크립트는 이를 기다린 뒤 진행한다.

## 실제 HA에서 확장 확인 (M2)

개발용 HA를 띄운 뒤(위 A) Windows에서 실행한다. 합성 금고를 REST로 만들고, 확장 테스트 빌드가 HA의 실제 로그인 화면으로 로그인(PKCE)·기기 등록 → 팝업 잠금 해제 → 로컬 테스트 페이지 입력 → 다른 곳의 변경을 실시간 이벤트로 받기 → 페이지에서 가져와 저장(암호문 업로드, `updated_by.device_id`) → WebSocket `devices/revoke`로 해지 → 확장 로그아웃까지 13개를 점검하고, 시험 금고는 휴지통으로 보낸다.

```powershell
$env:HASKP_DEV_CREDS = '\\wsl.localhost\Ubuntu-24.04\home\<user>\haskp-dev\dev-credentials.json'; npm run verify:ha-extension
```

`HASKP_HA_URL`로 주소를 바꿀 수 있다(LAN 주소면 S5 경로). 실제 크롬에서 사람이 하는 확인은 [MANUAL_CHECKS.md](MANUAL_CHECKS.md).

## 실제 HA에서 명령줄 도구 확인 (M10)

개발용 HA를 띄운 뒤(위 A) Windows에서 실행한다. 스크립트가 하루짜리 장기 액세스 토큰과 합성 금고를 만들고 `cli/haskp.py`로 `info`(10초 안에 — 응답하지 않는 IPv6 `localhost`에 막히지 않는지)·`vaults`(영어·한국어)·`pull`, 그사이 다른 곳에서 바뀐 금고의 병합(412 → 최신 리비전 받기 → `keepassxc-cli merge` → 업로드, `updated_by.client`가 `cli`), `backups`·`backup-get`·`restore`, `db-edit --set-password`(새 `credentials_epoch`), `db-create`, 브라우저를 등록한 뒤 `devices`·`revoke`(리프레시 토큰 거부, 수리 항목 삭제), `lock-all`, 잘못된 토큰·없는 금고·일반 HTTP 거부, 출력에 비밀 없음까지 21개를 점검한다. 끝나면 금고·기기·토큰을 지우고, 점검 중 HA가 띄운 "로그인 실패" 알림을 닫는다. keepassxc-cli 자리에는 `tests/fake_keepassxc.py`를 쓴다(실제 keepassxc-cli의 병합은 CI의 pytest가 본다).

```powershell
$env:HASKP_DEV_CREDS = '\\wsl.localhost\Ubuntu-24.04\home\<user>\haskp-dev\dev-credentials.json'; npm run verify:ha-cli
```

`HASKP_PYTHON`으로 파이썬을 고른다(기본은 Windows `python`, 그 밖 `python3`). 스크립트는 파이썬을 `-I -X utf8`로 실행한다. Windows의 파이썬은 UTF-8 모드가 아니어서 파이프로 받은 출력이 시스템 코드 페이지로 나와 한국어가 깨진다.

## 실제 HA에서 블루프린트 확인 (M11)

개발용 HA의 `configuration.yaml`에 `automation: !include automations.yaml`, `conversation:`, `notify:`가 있어야 한다(`dev/configuration.example.yaml`). 스크립트가 블루프린트 7개를 설정 폴더의 `blueprints/automation/ha_secure_keypass/`에 넣고 HA가 모두 읽는지, 각각으로 자동화를 만들어(설정 API — HA가 검사) 모두 켜지는지, Assist에 문장을 말하면(`conversation/process`) 답하고 "모두 잠그기" 횟수가 오르는지, 새 브라우저를 등록하면 질문 자동화가 알림(여기서는 `notify.persistent_notification`)을 보내고 기다리는지, 다른 실행의 단추 id는 무시하는지, "알아요"(`mobile_app_notification_action` 이벤트)가 수리 항목을 닫고 로그인을 남기는지, "연결 끊기"가 브라우저를 지우고 그 로그인을 끊는지 본다. 끝나면 만든 자동화·블루프린트 파일·시험 브라우저·알림을 지운다.

```powershell
$env:HASKP_DEV_CREDS = '\\wsl.localhost\Ubuntu-24.04\home\<user>\haskp-dev\dev-credentials.json'; $env:HASKP_DEV_CONFIG = '\\wsl.localhost\Ubuntu-24.04\home\<user>\haskp-dev\config'; npm run verify:ha-m11
```

## 확장프로그램 로드

```powershell
npm run build -w @haskp/extension
```

크롬 `chrome://extensions` → 개발자 모드 → "압축해제된 확장 프로그램 로드" → `packages/extension/dist`. 개발 매니페스트의 고정 공개키 때문에 ID는 항상 `onfkapiodcjnciimcdbocncnjpalhgbb`이다. 브랜드 크롬은 `--load-extension` 플래그를 무시하므로 자동화(Playwright)는 Chrome for Testing을 쓴다.

파이어폭스(M10): 같은 빌드가 `packages/extension/dist-firefox`(Manifest V2, 백그라운드 페이지)도 만든다(`build/build-firefox.mjs`. 그것만 다시 만들려면 `npm run build:firefox -w @haskp/extension`). `about:debugging#/runtime/this-firefox` → **임시 부가 기능 로드** → `dist-firefox/manifest.json`. 파이어폭스를 다시 시작하면 다시 로드한다. 매니페스트의 고정 gecko id 덕분에 로그인 창의 돌아올 주소(`https://<해시>.extensions.allizom.org/`)가 바뀌지 않는다.

## 스파이크 다시 돌리기

| 스파이크 | 명령 |
|---|---|
| S1 | `npm run spike:s1` |
| S2 | M1에서 실제 패널로 대체: `npm run e2e`, `node scripts/verify-dev-ha.mjs`. 원래 하네스는 커밋 `a2034c4` |
| S3 | M2에서 실제 확장으로 대체: `npm run e2e`(`e2e/extension.spec.ts`), 사람 확인은 [MANUAL_CHECKS.md](MANUAL_CHECKS.md) 9번. 원래 스크립트는 커밋 `f6713bf` |
| S4 | `npx vitest run packages/extension/test` (`HASKP_DEV_CREDS`) |
| S4+S5 | `npm run verify:ha-extension` (`HASKP_DEV_CREDS`, LAN은 `HASKP_HA_URL`). 원래 스크립트는 커밋 `f6713bf` |
| S6 | `npm run spike:s6` |

PowerShell에서 WSL 경로는 `$env:HASKP_DEV_CREDS = '\\wsl.localhost\Ubuntu-24.04\home\<user>\haskp-dev\dev-credentials.json'`처럼 넘긴다(Git Bash는 UNC 경로를 바꿔 버린다).

## hassfest 로컬 실행

CI는 `home-assistant/actions/hassfest`를 쓴다. 로컬에서 같은 검사를 하려면(HA 2026.11부터 hassfest는 코어 저장소의 `packages/hassfest`로 분리):

```powershell
wsl -d Ubuntu-24.04 -- bash -c "git clone --depth 1 --filter=blob:none --sparse --branch 2026.11.3 https://github.com/home-assistant/core.git ~/src/ha-core && git -C ~/src/ha-core sparse-checkout set script packages/hassfest"
```

```powershell
wsl -d Ubuntu-24.04 -- bash -c "cd ~/src/ha-core && PYTHONPATH=packages/hassfest ~/haskp-dev/venv-2026.11.3/bin/python -m script.hassfest --action validate --integration-path /mnt/c/<checkout>/custom_components/ha_secure_keypass"
```

가상환경에 `ruff`가 있어야 한다(`uv pip install ruff`).
