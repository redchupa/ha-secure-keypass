# 프로토콜 — HTTP API, WebSocket, 셸 ↔ 프레임

M1 기준 구현 명세. 설계 배경은 [PLAN.md](../PLAN.md) §4.5–§4.7, 불변식은 §4.3.
서버 코드는 `custom_components/ha_secure_keypass/`, 메시지 스키마는 `packages/core/src/frame-protocol.ts`가 기준이다.

원칙: 서버 API 어디에도 평문·마스터 비밀번호·파생 키를 담는 필드가 없다(I1). 금고 본문은 KDBX 바이트 그대로 오간다.

## 1. HTTP API

모든 경로는 Home Assistant 토큰이 필요하다(`Authorization: Bearer`). 예외는 코드인 프레임 페이지와 셸 모듈뿐이다.

| 메서드 | 경로 | 요청 | 응답 |
|---|---|---|---|
| GET | `/api/ha_secure_keypass/info` | — | `api_version`, `version`, `min_client_version`, `limits{max_vault_bytes, max_vaults_per_user, writes_per_minute}`, `features` |
| GET | `/api/ha_secure_keypass/vaults` | — | `{vaults: [레코드]}` (내가 소유하거나 구성원인 금고) |
| POST | `/api/ha_secure_keypass/vaults` | 본문 = KDBX, `X-HASKP-Label`(퍼센트 인코딩 UTF-8), 선택 `X-HASKP-SHA256`·`X-HASKP-Client` | 201 + 레코드, `ETag: "1"` |
| GET | `/api/ha_secure_keypass/vaults/{id}/blob` | 선택 `If-None-Match: "N"` | 200 KDBX, `ETag`, `X-HASKP-Revision`, `X-HASKP-SHA256`, `Cache-Control: no-store` · 304 |
| PUT | `/api/ha_secure_keypass/vaults/{id}/blob` | 본문 = KDBX, **`If-Match: "N"` 필수**, 선택 `X-HASKP-SHA256`·`X-HASKP-Client` | 200 + 레코드 · 412 `{code, current_revision}` · 428 |
| GET | `/api/ha_secure_keypass/vaults/{id}/backups/{rev}/blob` | — | 200 KDBX |
| GET | `/ha_secure_keypass/frame.html` | 인증 없음 | 단일 HTML, 응답마다 새 nonce와 CSP(§3), 압축 |
| GET | `/ha_secure_keypass/static/shell.js` | 인증 없음 | 패널 셸 모듈(허용 목록 파일만) |

**레코드**: `vault_id`(32자 hex, 서버가 만든다), `owner_user_id`, `label`, `color`, `icon`, `revision`, `sha256`, `size`, `created_at`, `updated_at`, `updated_by{client, device_id}`, `kdbx{version, cipher, kdf, kdf_memory, kdf_iterations, kdf_parallelism}`, `credentials_epoch`, `members`.
`kdbx{}`는 서버가 KDBX **바깥 헤더**에서 읽는다(시그니처, 버전 3/4, 암호, KDF, KDBX 4는 헤더 SHA-256까지 검사). 백업 목록은 인덱스가 아니라 디스크의 `backups/` 폴더가 기준이다.

**오류 본문** `{"code": "...", ...}`

| 상태 | code | 뜻 |
|---|---|---|
| 400 | `invalid_kdbx`, `checksum_mismatch`, `invalid_request` | KDBX 아님·손상, SHA-256 불일치, 이름 등 형식 오류 |
| 403 | `forbidden`, `quota_exceeded` | 다른 사용자의 금고, 금고 수 한도(기본 10) |
| 404 | `not_found` | 없는 금고·백업, 형식이 틀린 id |
| 412 | `revision_conflict` (+`current_revision`) | 기준 리비전이 최신이 아님 → 받아서 병합 후 재시도 |
| 413 | `too_large` (+`max_bytes`) | 옵션의 최대 크기(기본 32 MiB) 초과. 본문은 스트리밍으로 읽으며 넘는 즉시 끊는다 |
| 428 | `precondition_required` | `If-Match` 없음(덮어쓰기 금지) |
| 429 | `rate_limited` | 사용자당 쓰기 분당 60회 초과 |
| 503 | `not_loaded` | 설정 항목이 언로드됨 |

**쓰기 순서**(금고별 잠금 안에서): 리비전 확인 → 현재 파일을 `backups/<rev>.kdbx`로 복사(I8) → 새 파일을 임시 파일·`fsync`·`os.replace`로 교체 → 인덱스 저장 → 백업 정리(최근 N개 + 날짜별 1개씩 M일) → 이벤트.
파일 권한 0600, 폴더 0700. 삭제한 금고는 `trash/`로 옮겨 30일 뒤 지운다.

## 2. WebSocket (`ha_secure_keypass/…`)

| 명령 | 필드 | 결과 |
|---|---|---|
| `info` | — | HTTP `info`와 같음 |
| `vaults/list` | — | `{vaults}` |
| `vaults/update` | `vault_id`, 선택 `label`, `color`(`#rrggbb`/null), `icon`(`mdi:…`/null) | 레코드(소유자만) |
| `vaults/delete` | `vault_id` | 휴지통으로 이동(소유자만) |
| `vaults/backups` | `vault_id` | `{backups: [{revision, size, created_at}]}` |
| `vaults/restore_backup` | `vault_id`, `revision`, `base_revision` | 백업을 새 리비전으로(현재 파일은 먼저 백업) |
| `prefs/get` · `prefs/set` | `prefs{language, auto_lock_minutes, lock_on_hidden_minutes, clipboard_clear_seconds}` | 사용자별 설정 |
| `lock_all` | — | 내 패널·확장 모두에 `lock_requested` |
| `subscribe` | — | 이벤트 `vault_updated{vault_id, revision, client}`, `vault_deleted{vault_id}`, `lock_requested`, `prefs_updated{prefs}` — 금고 소유자·구성원에게만 |

허용 필드 이름은 `tests/test_invariants.py`가 고정한다. 기기(`devices/*`)·간편 잠금 해제(`quick_unlock/*`)·통계(`stats/report`)는 M2 이후.
HA 버스 이벤트 `ha_secure_keypass_vault_updated`에는 `vault_id`, `revision`, `user_id`, `client`만 들어간다(I6).

## 3. 셸 ↔ 프레임

셸(`packages/shell`)은 HA 페이지에서, 프레임(`packages/frame`)은 다음 속성의 iframe 안에서 돈다.

```html
<iframe sandbox="allow-scripts allow-downloads allow-modals" allow="clipboard-write"
        referrerpolicy="no-referrer" src="/ha_secure_keypass/frame.html?v=1">
```

```
Content-Security-Policy: default-src 'none'; script-src 'nonce-N' 'wasm-unsafe-eval';
  style-src 'nonce-N'; img-src data: blob:; font-src data:; worker-src blob:;
  connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'
```

`allow-forms`가 없으므로 프레임은 폼 제출을 쓰지 않는다(브라우저가 submit 이벤트를 아예 보내지 않는다). 버튼 클릭과 Enter 키 처리로 대신한다.
`window.isSecureContext`가 거짓이면 셸은 프레임을 만들지 않고 HTTPS 안내를 그린다. 프레임도 보안 컨텍스트·WebCrypto가 없으면 잠금 해제 화면을 그리지 않는다(D7).

**연결**
1. 프레임 → 부모 창: `{type: 'haskp:ready', v: 1}`
2. 셸: `event.source === iframe.contentWindow`, `event.origin === 'null'`을 확인하고 한 번만 `haskp:init` + `MessagePort`를 넘긴다. `init`에는 `language`, `theme{dark, vars}`(허용 목록 변수·색 값만), `vaults`(메타), `pending`(아래 보관본)이 들어간다.
3. 이후 모든 통신은 포트로만. 양쪽 모두 아래 스키마로 검사해 맞지 않는 메시지(모르는 type, 남는 필드)를 버린다.

**프레임 → 셸** (평문 없음, I2)

| type | 필드 |
|---|---|
| `request_blob` | `req`, `vault_id` |
| `upload` | `req`, `vault_id`, `if_match`, `last_synced_at`, `data`(KDBX `ArrayBuffer`, 전송) |
| `create_vault` | `req`, `label`, `data` |
| `ws_call` | `req`, `command` ∈ {`vaults/list`, `vaults/update`, `prefs/get`, `prefs/set`, `lock_all`}, 명령별로 검사한 `payload` |
| `open_url` | `url`(http/https만, 2048자 이하). **사용자가 주소를 누를 때만** 보내는 유일한 금고 데이터 |
| `stash_clear` | `vault_id` |
| `pong` | — |

**셸 → 프레임** (비밀을 보이거나 내보내게 하는 메시지는 없다)

| type | 필드 |
|---|---|
| `blob` | `req`, `ok`, 성공 시 `revision`·`data`, 실패 시 `status`·`code` |
| `upload_result` | `req`, `ok`, 성공 시 `vault`(메타), 실패 시 `status`·`code`·선택 `current_revision`·`stashed` |
| `ws_result` | `req`, `ok`, `result` 또는 `code` |
| `event` | `data` = 서버 이벤트(셸이 필드를 걸러서 보냄) |
| `theme_changed`, `language_changed` | `theme` / `language` |
| `ping` | — |

**보관본(stash)**: HA에 닿지 못해 올리지 못한 업로드는 셸이 그 암호문을 IndexedDB(`ha-secure-keypass`/`pending`)에 보관하고 `stashed: true`로 답한다. 다음에 패널을 열면 `init.pending`으로 프레임에 넘어가고, 잠금을 해제하면 프레임이 같은 비밀번호로 열어 서버 최신본과 병합해 올린다. 열 수 없으면(마스터 키가 바뀜) 사용자에게 내려받기·버리기를 고르게 한다. 변경을 조용히 버리지 않는다.

## 4. 동기화(단일 클라이언트 경로)

`packages/core/src/sync/sync-client.ts` + 프레임 `PortTransport`.

- 편집 → 300 ms 뒤 `push`: `db.save()` → `upload(If-Match: revision_seen)`
- 412 → `pull`(받아서 `db.merge`) → 다시 `push`(최대 3회)
- 오프라인·5xx → 보관본 + 5 s, 15 s, 30 s, 60 s, 5 min 간격 재시도
- `vault_updated` 이벤트의 리비전이 본 것과 다르면 `pull`. 더 작으면 "서버가 이전 버전" 경고 후 사용자가 "내 버전 유지 / 서버 버전 사용"을 고른다
- 다른 기기에서 마스터 키가 바뀌어 최신본이 열리지 않으면 현재 상태를 보관본으로 남기고 잠근다
- 잠금: 수동 잠금에 저장 못 한 변경이 있으면 묻는다(계속 편집 / 사본 내려받기 / 그래도 잠금). 자동 잠금(유휴·숨김·`lock_requested`)은 암호문을 보관본으로 남기고 잠근다
