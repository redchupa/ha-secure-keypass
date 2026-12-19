# 프로토콜 — HTTP API, WebSocket, 셸 ↔ 프레임

M1–M10 기준 구현 명세. 설계 배경은 [PLAN.md](../PLAN.md) §4.5–§4.10, 불변식은 §4.3, 사용자용 보안 설명은 [SECURITY.md](../SECURITY.md).
서버 코드는 `custom_components/ha_secure_keypass/`, 메시지 스키마는 `packages/core/src/frame-protocol.ts`가 기준이다.

원칙: 서버 API 어디에도 평문·마스터 비밀번호·파생 키를 담는 필드가 없다(I1). 금고 본문은 KDBX 바이트 그대로 오간다.

## 1. HTTP API

모든 경로는 Home Assistant 토큰이 필요하다(`Authorization: Bearer`). 예외는 코드인 프레임 페이지와 셸 모듈뿐이다.

| 메서드 | 경로 | 요청 | 응답 |
|---|---|---|---|
| GET | `/api/ha_secure_keypass/info` | — | `api_version`, `version`, `min_client_version`, `limits{max_vault_bytes, max_vaults_per_user, writes_per_minute}`, `features` |
| GET | `/api/ha_secure_keypass/vaults` | — | `{vaults: [레코드], lock_seq, user_id, identity}` (내가 소유하거나 구성원인 금고. `lock_seq`는 M5 "모두 잠그기" 횟수, §7. `user_id`와 `identity`(내 공유 키 기록 또는 null)는 M9, §11) |
| POST | `/api/ha_secure_keypass/vaults` | 본문 = KDBX, `X-HASKP-Label`(퍼센트 인코딩 UTF-8), 선택 `X-HASKP-SHA256`·`X-HASKP-Client`, 새 공유 금고면 `X-HASKP-Vault-Id`·`X-HASKP-Envelopes`(M9, 둘 다 함께, §11) | 201 + 레코드, `ETag: "1"` |
| GET | `/api/ha_secure_keypass/vaults/{id}/blob` | 선택 `If-None-Match: "N"` | 200 KDBX, `ETag`, `X-HASKP-Revision`, `X-HASKP-SHA256`, `Cache-Control: no-store` · 304 |
| PUT | `/api/ha_secure_keypass/vaults/{id}/blob` | 본문 = KDBX, **`If-Match: "N"` 필수**, 선택 `X-HASKP-SHA256`·`X-HASKP-Client`·`X-HASKP-Credentials-Changed: 1`(M3, 마스터 키를 바꾼 업로드)·`X-HASKP-Envelopes`(M9, 공유 금고의 새 금고 키. `Credentials-Changed`와 함께만, §11) | 200 + 레코드 · 412 `{code, current_revision}` · 428 |
| GET | `/api/ha_secure_keypass/vaults/{id}/backups/{rev}/blob` | — | 200 KDBX |
| POST | `/api/ha_secure_keypass/devices` | 본문 없음. `X-HASKP-Device-Name`(퍼센트 인코딩 UTF-8, 64자 이하), `X-HASKP-Client`, 선택 `X-HASKP-Client-Version` | 201 새 기기 · 200 같은 토큰의 기기 갱신(이름·버전). 기기 레코드(아래) |
| GET | `/ha_secure_keypass/frame.html` | 인증 없음 | 단일 HTML, 응답마다 새 nonce와 CSP(§3), 압축 |
| GET | `/ha_secure_keypass/static/shell.js` | 인증 없음 | 패널 셸 모듈(허용 목록 파일만) |
| GET | `/ha_secure_keypass/static/card.js` | 인증 없음 | Lovelace 카드 모듈(M6, §8). 대시보드가 토큰 없이 불러온다 |

**레코드**: `vault_id`(32자 hex, 서버가 만든다), `owner_user_id`, `label`, `color`, `icon`, `revision`, `sha256`, `size`, `created_at`, `updated_at`, `updated_by{client, device_id}`, `kdbx{version, cipher, kdf, kdf_memory, kdf_iterations, kdf_parallelism}`, `credentials_epoch`, `members`, `publish_stats`(M6, 소유자가 통계를 HA에 공개하는지), `share`(M9, 공유 금고에서 보는 사람의 몫. 공유하지 않은 금고는 null, §11).
서버가 저장한 통계(`stats`, §8)는 센서만 읽고 어떤 API 응답에도 넣지 않는다.
`info.features`: `backups`, `restore_backup`, `devices`, `quick_unlock`, M6의 `stats`(`stats/report`를 받는다)와 `card`(카드 모듈이 빌드돼 있다), M9의 `sharing`, M10의 `restore_client`(`vaults/restore_backup`이 `client`를 받는다).
`X-HASKP-Client`(그리고 `updated_by.client`, 이벤트의 `client`): `panel`, `extension`, `cli`(M10 명령줄 도구, §14). 그 밖의 값은 `unknown`으로 기록한다.
`credentials_epoch`는 마스터 키가 바뀐 횟수다. `X-HASKP-Credentials-Changed: 1`을 단 업로드가 성공할 때 금고별 잠금 안에서 1 올린다(M3). 서버는 키를 모르므로 클라이언트의 말만 기록한다. M5 간편 잠금 묶음은 이 값이 바뀌면 버린다.
`kdbx{}`는 서버가 KDBX **바깥 헤더**에서 읽는다(시그니처, 버전 3/4, 암호, KDF, KDBX 4는 헤더 SHA-256까지 검사). 백업 목록은 인덱스가 아니라 디스크의 `backups/` 폴더가 기준이다.

**기기 레코드**(M2): `device_id`(32자 hex), `name`, `client`, `client_version`, `created_at`, `last_used_at`(HA 리프레시 토큰의 마지막 사용 시각), `current`(이 요청·연결의 토큰으로 등록한 기기인지). 서버는 기기를 **요청의 리프레시 토큰 ID**에 묶어 저장하지만, 토큰 ID와 토큰 값은 어떤 응답에도 넣지 않는다. 클라이언트는 자기 자신만 등록할 수 있다. 같은 토큰으로 다시 등록하면 갱신이다. 리프레시 토큰이 사라진 기기(로그아웃, 만료, HA 프로필에서 삭제, 사용자 삭제)는 목록을 읽을 때·설정 항목을 불러올 때 지운다. 사용자당 50개. 등록된 기기가 금고를 올리면 레코드의 `updated_by.device_id`에 그 기기가 남는다.

**오류 본문** `{"code": "...", ...}`

| 상태 | code | 뜻 |
|---|---|---|
| 400 | `invalid_kdbx`, `checksum_mismatch`, `invalid_request` | KDBX 아님·손상, SHA-256 불일치, 이름 등 형식 오류 |
| 403 | `forbidden`, `quota_exceeded` | 다른 사용자의 금고, 금고 수 한도(기본 10) |
| 404 | `not_found` | 없는 금고·백업, 형식이 틀린 id |
| 412 | `revision_conflict` (+`current_revision`) | 기준 리비전이 최신이 아님 → 받아서 병합 후 재시도 |
| 409 | `stale_epoch`, `shared_vault`, `vault_exists`, `no_identity`, `identity_exists`, `identity_vault`, `identity_mismatch`, `members_changed`, `envelopes_required`, `not_shared` | M5 간편 잠금 해제의 옛 키 세대, 그 밖은 공유 금고(M9, §11) |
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
| `vaults/update` | `vault_id`, 선택 `label`, `color`(`#rrggbb`/null), `icon`(`mdi:…`/null), `publish_stats`(참·거짓, M6. 끄면 저장된 통계를 지운다) | 레코드(소유자만) |
| `vaults/delete` | `vault_id` | 휴지통으로 이동(소유자만) |
| `vaults/backups` | `vault_id` | `{backups: [{revision, size, created_at}]}` |
| `vaults/restore_backup` | `vault_id`, `revision`, `base_revision`, 선택 `client`(`panel`·`extension`·`cli`, 기본 `panel`, M10) | 백업을 새 리비전으로(현재 파일은 먼저 백업). 새 리비전의 `updated_by.client`는 `client`. M10 전 서버는 이 필드를 모르는 필드로 거부하므로 클라이언트는 `info.features.restore_client`를 보고 보낸다 |
| `prefs/get` · `prefs/set` | `prefs{language, auto_lock_minutes, lock_on_hidden_minutes, clipboard_clear_seconds}` + M3 `table_columns`, `show_preview`, `hide_usernames`, `hide_notes`, `hide_password_preview`, `hide_totp_preview`, `copy_on_double_click`, `confirm_recycle`, `clear_search_minutes`, `expiring_days`, `autogenerate_password`, `autocomplete_usernames`, M7 `compact`, `hide_when_inactive`, M11 `theme`(`ha`·`auto`·고정 테마 9개), `theme_light`·`theme_dark`(`ha`·고정 테마), `accent`(`''` 또는 `#rrggbb` 소문자), `radius`(`sharp`·`normal`·`round`), `density`(`compact`·`normal`·`comfortable`), `font_scale`(90·100·110·125), `list_style`(`rows`·`cards`), `animations`(참·거짓), `generator{type, length, 글자 묶음 9개, additional, excluded, exclude_look_alike, every_group, word_count, separator, word_case}` | 사용자별 패널 설정(KeePassXC 응용 프로그램 설정에 해당). `set`은 일부만 보내도 되고 `generator`는 합친다. 비밀이 아니며, 이름에 비밀처럼 보이는 단어가 든 키(`hide_password_preview` 등)는 참·거짓만 받는다(`tests/test_invariants.py`). 모양 설정(M11)은 허용된 값만 받는다(`packages/core/src/theme`, 서버 `PREFS_SCHEMA`). `density`를 고르면 프레임이 `compact`도 함께 보내 M7 패널과 같은 모양이 된다 |
| `lock_all` | — | 내 "모두 잠그기" 횟수를 1 올려 저장하고 내 패널·확장 모두에 `lock_requested{lock_seq}`(§7) |
| `devices/list` | — | `{devices: [기기 레코드]}`(내 기기만) |
| `devices/rename` | `device_id`, `name` | 기기 레코드 |
| `devices/revoke` | `device_id` | `{device_id}`. 기록을 지우고 `device_revoked`를 보낸 뒤 **1초 뒤에 HA 리프레시 토큰을 지운다**(`hass.auth.async_remove_refresh_token`, `REVOKE_EVENT_GRACE_SECONDS`). HA는 토큰을 지우는 순간 그 토큰의 WebSocket을 닫고 아직 못 보낸 메시지를 버리므로, 해지되는 브라우저가 이벤트를 먼저 받게 하려는 순서다. 그 뒤로는 액세스 토큰도 받지 않는다. 답은 토큰을 지운 뒤에 온다. 자기 기기를 해지하면 먼저 답한 뒤 끊긴다 |
| `quick_unlock/list` | 선택 `vault_id` | `{passkeys: [{vault_id, credential_id, label, prf_salt, epoch, bundle, created_at}]}`(M5). 내 기록 중 **지금 `credentials_epoch`와 같은 것만** |
| `quick_unlock/put` | `vault_id`, `credential_id`(base64url, 16–1400자), `label`(64자 이하), `prf_salt`(base64 32바이트), `epoch`, `bundle`(base64, 2048자 이하) | 기록(같은 패스키면 바꾼다). 409 `stale_epoch`(+`credentials_epoch`) · 403 `quota_exceeded`(+`max_passkeys`, 사용자·금고당 10개) |
| `quick_unlock/delete` | `vault_id`, `credential_id` | `{}`(없어도 오류 아님) |
| `stats/report` | `vault_id`, `revision`, `entries`, `weak`, `reused`, `expired`(0–10,000,000 정수), `next_expiry`(시간대가 있는 ISO 8601 / null) | `{accepted}`(M6, §8). 개수와 시각만 받는다(I6). 공개 중이 아니면 403, 서버에 없는 리비전이나 `entries`보다 큰 개수는 400, 저장된 것보다 오래된 리비전은 `accepted: false` |
| `subscribe` | — | 결과 다음 첫 이벤트는 `lock_state{lock_seq}`(M5, 지금의 "모두 잠그기" 횟수, §7). 그 뒤 이벤트 `vault_updated{vault_id, revision, client}`(M9: 구성원·봉투만 바뀌면 `meta_only: true`), `vault_deleted{vault_id}`(M9: 공유 금고에서 빠진 사람에게도), `vault_added{vault_id}`(M9: 공유 금고에 추가됨), `lock_requested{lock_seq}`, `prefs_updated{prefs}`, `device_revoked{device_id}`(M2), `device_added{device_id}`(M11, 이 사용자의 브라우저가 새로 연결됨 — 첫 사용 안내의 "연결됨") — 금고 소유자·구성원에게만 |
| M9 공유 | — | `sharing/identity/get`·`set`·`delete`, `sharing/directory`, `vaults/members/list`·`add`·`remove` — §11 |

허용 필드 이름은 `tests/test_invariants.py`가 고정한다(M2에서 `device_id`, `name`, M5에서 `credential_id`, `prf_salt`, `epoch`, `bundle` 추가. 앞의 둘은 비밀처럼 보이는 이름이지만 공개 WebAuthn 값이라 정해진 base64 모양만 받는다. M6에서 `publish_stats`와 `stats/report`의 개수 필드, M9에서 공유 필드, M10에서 `client` 추가).
HA 버스 이벤트에는 id만 들어간다(I6): `ha_secure_keypass_vault_updated{vault_id, revision, user_id, client}`, `ha_secure_keypass_device_registered{device_id, user_id, client}`, `ha_secure_keypass_device_revoked{device_id, user_id}`. 기기 이름은 넣지 않는다.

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
2. 셸: `event.source === iframe.contentWindow`, `event.origin === 'null'`을 확인하고 한 번만 `haskp:init` + `MessagePort`를 넘긴다. `init`에는 `language`, `theme{dark, vars}`(허용 목록 변수·색 값만), `vaults`(메타), `pending`(아래 보관본), 선택 `mode`(`panel` | `card`, 없으면 `panel`)·`vault_id`(카드가 보일 금고, M6 §8)·`user_id`(HA 사용자 id, M9: 봉투가 받는 사람의 id를 묶는다)가 들어간다.
3. 이후 모든 통신은 포트로만. 양쪽 모두 아래 스키마로 검사해 맞지 않는 메시지(모르는 type, 남는 필드)를 버린다.

**프레임 → 셸** (평문 없음, I2)

| type | 필드 |
|---|---|
| `request_blob` | `req`, `vault_id` |
| `upload` | `req`, `vault_id`, `if_match`, `last_synced_at`, `data`(KDBX `ArrayBuffer`, 전송), 선택 `credentials_changed`(M3: 셸이 `X-HASKP-Credentials-Changed: 1`을 단다), `envelopes`(M9: `credentials_changed`와 함께만. 셸이 `X-HASKP-Envelopes`로 옮긴다) |
| `create_vault` | `req`, `label`, `data`, 새 공유 금고면 `vault_id`·`envelopes`(M9, 둘 다 함께) |
| `ws_call` | `req`, `command` ∈ {`vaults/list`, `vaults/update`, `vaults/backups`, `vaults/restore_backup`, `prefs/get`, `prefs/set`, `lock_all`, `devices/list`, `devices/rename`, `devices/revoke`, `quick_unlock/list`, `quick_unlock/put`, `quick_unlock/delete`, `stats/report`, M9 `sharing/identity/get`, `sharing/identity/set`, `sharing/identity/delete`, `sharing/directory`, `vaults/members/list`, `vaults/members/add`, `vaults/members/remove`}, 명령별로 검사한 `payload` |
| `webauthn_create` | `req`, `name`(금고 이름), `label`(패스키 이름) (M5). 셸이 PRF 패스키를 만든다(§7) |
| `webauthn_get` | `req`, `passkeys: [{credential_id, prf_salt}]`(1–10개) (M5). 셸이 PRF 출력을 받는다(§7) |
| `accept_revision` | `vault_id`, `revision` (M5). 사용자가 서버의 이전 버전을 받아들였다. 셸이 이 브라우저가 본 최신 리비전을 그 값으로 낮춘다 |
| `request_backup` | `req`, `vault_id`, `revision` (M3). 셸이 백업 블롭을 받아 `blob`으로 답한다. 프레임이 백업을 열어 지금 키로 열리는지 확인하고 미리 본다 |
| `hibp_range` | `req`, `prefix`(대문자 hex 정확히 5자리) (M6). 비밀번호 SHA-1의 앞 5자리만, §8 |
| `open_url` | `url`(http/https만, 2048자 이하). **사용자가 주소를 누를 때만** 보내는 유일한 금고 데이터 |
| `stash_clear` | `vault_id` |
| `focus_check` | — (M7). 프레임이 포커스를 잃었다. 셸이 브라우저 창이 아직 활성인지 `window_active`로 답한다 |
| `pong` | — |

**셸 → 프레임** (비밀을 보이거나 내보내게 하는 메시지는 없다. `webauthn_result`는 프레임이 먼저 요청한 의식의 답일 뿐 아무것도 보이거나 내보내지 않는다)

| type | 필드 |
|---|---|
| `blob` | `req`, `ok`, 성공 시 `revision`·`data`·선택 `seen`(M5: 이 브라우저가 전에 더 높은 리비전을 봤다), 실패 시 `status`·`code` |
| `webauthn_result` | `req`, `ok`, 성공 시 `credential_id`·`prf_salt`·`prf_output`(base64 32바이트), 실패 시 `code` (M5, §7) |
| `upload_result` | `req`, `ok`, 성공 시 `vault`(메타), 실패 시 `status`·`code`·선택 `current_revision`·`stashed` |
| `ws_result` | `req`, `ok`, `result` 또는 `code` |
| `hibp_range_result` | `req`, `ok`, 성공 시 `body`(`접미사35자리:개수` 줄만, 2 MiB 이하), 실패 시 `code` (M6) |
| `event` | `data` = 서버 이벤트(셸이 필드를 걸러서 보냄) |
| `theme_changed`, `language_changed` | `theme` / `language` |
| `window_active` | `active` (M7). 창이 활성인지(`document.visibilityState`와 `document.hasFocus()`). 셸은 `focus`·`blur`·`visibilitychange`와 `focus_check`에 보낸다. `hide_when_inactive`가 켜져 있으면 프레임이 금고를 덮는다 |
| `ping` | — |

**보관본(stash)**: HA에 닿지 못해 올리지 못한 업로드는 셸이 그 암호문을 IndexedDB(`ha-secure-keypass`/`pending`)에 보관하고 `stashed: true`로 답한다. 다음에 패널을 열면 `init.pending`으로 프레임에 넘어가고, 잠금을 해제하면 프레임이 같은 비밀번호로 열어 서버 최신본과 병합해 올린다. 열 수 없으면(마스터 키가 바뀜) 사용자에게 내려받기·버리기를 고르게 한다. 변경을 조용히 버리지 않는다.

## 4. 동기화(단일 클라이언트 경로)

`packages/core/src/sync/sync-client.ts` + 프레임 `PortTransport`.

- 편집 → 300 ms 뒤 `push`: `db.save()` → `upload(If-Match: revision_seen)`
- 412 → `pull`(받아서 `db.merge`) → 다시 `push`(최대 3회)
- 오프라인·5xx → 보관본 + 5 s, 15 s, 30 s, 60 s, 5 min 간격 재시도
- `vault_updated` 이벤트의 리비전이 본 것과 다르면 `pull`. 더 작으면 "서버가 이전 버전" 경고 후 사용자가 "내 버전 유지 / 서버 버전 사용"을 고른다. 그동안 업로드는 멈춘다(`sync: 'paused'`). 세션을 넘는 감지는 §7
- 다른 기기에서 마스터 키가 바뀌어 최신본이 열리지 않으면 현재 상태를 보관본으로 남기고 잠근다
- 마스터 키 변경(M3): 프레임이 지금 키를 다시 확인(복합 키 해시 비교)한 뒤 `SyncClient.changeCredentials`. 새 키로 올린 업로드가 성공할 때까지 받는 쪽(pull)은 옛 키로 열고, 업로드에는 `credentials_changed`가 붙는다. 성공하면 새 키로 바꾼다
- 백업 되돌리기(M3): `vaults/backups` 목록 → `request_backup`으로 받아 지금 키로 열리는지 본다 → `vaults/restore_backup{base_revision}`. 서버는 현재 파일을 먼저 백업하고 새 리비전으로 올린다. 다른 키로 만든 백업이면 경고 후 진행한다
- 잠금: 수동 잠금에 저장 못 한 변경이 있으면 묻는다(계속 편집 / 사본 내려받기 / 그래도 잠금). 자동 잠금(유휴·숨김·`lock_requested`)은 암호문을 보관본으로 남기고 잠근다

- 동시 편집 판정(M2): `SyncClient`는 마지막 동기화 뒤 이 기기에서 고친 항목의 **id**를 기억한다(`markDirty([id])`, 보관본에는 id만 저장). KDBX 시각은 초 단위라 같은 초에 양쪽이 바뀌면 kdbxweb이 판단하지 못하는데, 이때 실제로 이 기기에서 고친 항목만 로컬 쪽이 이기고, 다른 기기만 고친 항목은 원격 쪽이 이긴다(진 쪽은 항목 히스토리에 남는다). id를 모르는 예전 보관본은 시각으로 짐작한다.
- 업로드 중에 생긴 편집은 업로드가 끝나도 `dirty`로 남아 다음 업로드에 실린다(M2에서 고친 경쟁 조건).

## 5. 크롬 확장프로그램 (M2)

코드: `packages/extension/src/`. 구성은 PLAN §4.8.

| 부분 | 하는 일 | 비밀 |
|---|---|---|
| 서비스워커 `background/` | 메시지 라우팅, HA 로그인(OAuth + PKCE, 장기 토큰), 토큰 갱신, 기기 등록, 탭 URL 읽기·입력 주입, 툴바 상태, 자동 잠금(`alarms`), 화면 잠금(`idle`) | 없음(액세스 토큰을 엔진에 넘겨 줄 뿐) |
| offscreen 엔진 `offscreen/` | `VaultEngine`: 잠금 해제한 금고, 동기화(`SyncClient`), 암호문 캐시(IndexedDB), 실시간 이벤트(WebSocket), 클립보드 | 잠금 해제한 금고 |
| 팝업 `popup/` | 현재 탭 계정 → 입력, 검색, 상세·복사, 추가·수정("현재 페이지에서 가져오기"), 생성기, 잠금 | 화면에 보이는 값만 |
| 옵션 `options/` | 서버 주소(여러 개, 주소마다 선택 호스트 권한), 로그인, 기기 이름, 금고 선택과 키 파일, 보안·맞추기·언어 | 고른 키 파일을 엔진에 넘길 뿐 |

권한: `storage`, `activeTab`, `scripting`, `alarms`, `idle`, `offscreen`, `identity`, `contextMenus`(M4), `clipboardWrite` + HA 주소마다 선택 호스트 권한. `externally_connectable`이 없어서 웹 페이지는 확장에 메시지를 보낼 수 없다. 콘텐츠 스크립트와 `web_accessible_resources`(계정 메뉴·저장 제안 막대)는 M4의 2단계 권한에서만 쓰인다(§6). CSP `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`(I5), 빌드는 결과물에 `eval`·`new Function`·원격 스크립트 주소가 있으면 실패한다.

**메시지** (`shared/messages.ts`, 모두 모양을 검사하고 남는 필드나 모르는 종류는 버린다)

| 방향 | 보내는 곳 → 받는 곳 | 확인 |
|---|---|---|
| `UiRequest`(`kind`) | 팝업·옵션 → 서비스워커 | `sender.url`이 popup.html/options.html |
| `EngineRequest`(`op`) | 서비스워커 → offscreen | `sender.url`이 background.js, 탭 없음 |
| `EngineEvent`(`engine.token`, `engine.changed`, `engine.unauthorized`, `engine.revoked`) | offscreen → 서비스워커 | `sender.url`이 offscreen.html. 액세스 토큰은 이 경로로만 나간다 |

offscreen 문서에는 `chrome.runtime`의 메시지 기능만 있다(`getURL`·`getManifest` 없음, 버전은 빌드 때 넣는다). 막 만든 문서는 리스너 등록 전일 수 있어 서비스워커가 응답(엔진은 항상 무언가를 돌려준다)이 올 때까지 50 ms 간격으로 다시 보낸다.

**입력 흐름** (I3·I4)

1. 팝업 → `tab.logins`(탭 id 없음 = 활성 탭). 서비스워커가 `chrome.tabs`로 URL을 읽고 엔진에 `logins{url}` → 사이트 계정(아이디까지, 비밀번호 없음)
2. 사용자가 계정을 고르면 팝업 → `tab.fill{tabId, entryId}`. **URL 필드가 없다**(있으면 메시지를 버린다)
3. 서비스워커: 탭 URL을 다시 읽는다 → 모든 프레임에 `probeLoginFields`(인자·비밀 없음) → 페이지와 **같은 출처**이고 로그인 칸이 있는 문서 하나를 고른다(위 프레임 우선, 다른 출처 iframe은 제외)
4. 엔진 `fill_values{entryId, url}`: 그 항목이 이 URL에 맞을 때만 그 항목의 아이디·비밀번호를 준다(아니면 `not_matching`)
5. 탭 URL의 출처가 그대로인지 다시 보고, `chrome.scripting.executeScript({target: {tabId, documentIds: [그 문서]}, func: fillLoginFields, args: [출처, 아이디, 비밀번호]})`. 함수는 실행 직전 `location.origin`을 다시 확인하고 **보이는** 칸에만 넣은 뒤 `input`·`change` 이벤트를 보낸다

"현재 페이지에서 가져오기"는 `readLoginFields`로 사용자가 입력한 값을 읽고, 저장 주소는 `chrome.tabs`의 URL에서 출처만 쓴다(KeePassXC-Browser `saveDomainOnly` 기본값). 같은 주소·아이디의 항목이 있으면 비밀번호를 갱신할지 묻는다. 새 항목은 `HA Secure KeyPass` 그룹에 들어간다.

**URL 맞추기** (`packages/core/src/urlmatch`): KeePassXC `handleURL`·`sortPriority` 규칙. 기준 도메인(`tldts`, 사설 접미사 포함), 하위 도메인 허용, 명시한 포트, 스킴 일치(기본 켬), 추가 URL(`KP2A_URL*`)의 와일드카드·`"정확한 주소"`, 그룹 `BrowserOmitWww`, 숨김 `BrowserHideEntry`, `BrowserOnlyHttpAuth`, 만료 항목 제외. 우선순위 100/90/85/80/70/60/50 순서로 정렬. https로 저장한 항목을 http 페이지에서 보이면(스킴 일치를 끈 경우) 경고 표시.

**동기화·캐시**

- 잠금 해제: 남겨 둔 변경(pending)이 있으면 그것부터 연다 → 없으면 서버에서(캐시 리비전으로 `If-None-Match`, 304면 캐시) → HA에 닿지 않으면 캐시로 연다(`offline`). 변경은 같은 비밀번호로 열려야 쓰고, 금고는 열리는데 남은 변경이 안 열리면(다른 기기에서 마스터 키 변경) 내려받기·버리기를 고르게 한다
- 편집마다 KDBX로 저장해 IndexedDB `pending`에 둔다(암호문 + 리비전·편집 id 스냅숏) → 300 ms 뒤 `If-Match` 업로드(같은 바이트를 다시 쓰므로 KDF는 한 번) → 412면 받아서 병합 후 재시도 → 오프라인·5xx는 5 s, 15 s, 30 s, 60 s, 5 min 간격 재시도. 잠가도 pending은 남고 다음 잠금 해제·재연결 때 합쳐 올린다
- 잠금 해제 중에는 WebSocket `subscribe`: `vault_updated`(리비전이 다르면 pull), `lock_requested`(잠금), `lock_state`(M5, 횟수가 이 세션을 열 때 알던 것과 다르면 잠금, §7), `vault_deleted`(잠금, 캐시 삭제), `device_revoked`(이 기기면 로그아웃). 다시 연결되면 놓친 변경을 받는다. WebSocket이 토큰을 거부하면(`auth_invalid`) 다음 연결 전에 토큰을 갱신한다
- 액세스 토큰은 서비스워커가 만료 1분 전에 갱신한다. HA가 갱신을 거부하면(400 `invalid_grant`·`invalid_request`, 403 `access_denied`: 해지·로그아웃·만료·비활성 사용자) 로그인 정보를 지운다. HA에 닿지 않거나 그 밖의 응답(시작 중인 HA 앞 프록시의 404, 429, 5xx)이면 지우지 않는다
- **금고는 로그인보다 오래 열려 있지 않는다**: 로그인이 어떤 이유로 끝나든(로그아웃, 패널에서 해지, 토큰 거부) 서비스워커가 엔진을 잠그고 로그아웃처럼 캐시를 정리한다. 엔진도 로그인이 없으면 저장된 사본을 열지 않고, 동기화 중 로그인이 사라지면 스스로 잠근다. 아직 올리지 못한 변경은 pending에 남아 다시 로그인한 뒤 합쳐진다
- 로그아웃: OAuth는 `/auth/revoke`, 붙여넣은 장기 토큰은 `devices/revoke`로 자기 기기를 지운다. 캐시 중 아직 올리지 못한 변경이 없는 금고의 암호문은 지운다. 기억한 키 파일도 모두 잊는다
- **키 파일**(M3, PARITY A): 팝업 잠금 해제 화면이나 옵션에서 고른다. 메시지에는 base64로 실린다(`vault.unlock`의 선택 `keyFile`·`rememberKeyFile`, `vault.key_file_set{vaultId, keyFile}`, `vault.key_file_forget{vaultId}`, `vault.key_files` → 금고 id 목록. 10 MiB 이하, 모양 검사). "이 브라우저에 기억"(기본 켬)을 고르면 그 키 파일로 금고가 **열린 뒤에만** 엔진이 키 파일 자체가 아니라 복합 키에 들어가는 32바이트(`keyFileKey`)를 IndexedDB `keyfiles`에 둔다. 옵션에서 고른 것은 다음 잠금 해제 때 확인된다. HA로는 보내지 않으며 마스터 비밀번호 없이는 쓸모가 없다. 서버에서 지운 금고의 키 파일은 함께 지운다. 팝업에서 파일 창을 열면 일부 OS에서 팝업이 닫히므로 옵션 페이지에서도 고를 수 있다

**툴바 상태**: 연결 안 됨(서버 없음, 회색 + 회색 `!`) · 로그인 필요(회색 + 주황 `!`) · 잠김(회색) · 준비됨(파랑). 설명은 툴팁(번역).

**자동 잠금**: 이 컴퓨터에 키보드·마우스 입력이 없은 지 N분(1·5·15·30·60·240·480 중 기본 15. 확장을 쓴 시각은 세지 않는다 — 1.2.3부터, 그 전에는 확장을 쓰지 않은 시간), 컴퓨터 잠금(`idle`의 `locked`, 기본 켬), 브라우저 종료(offscreen 문서가 사라짐), `lock_all`. `idle`은 입력이 60초 없으면 `idle`을 알리고(`setDetectionInterval(60)`), 서비스워커는 남은 시간을 알람 `haskp-autolock`(자리를 비운 동안만 있다)으로 잡고 `active`가 오면 지운다. `idle` 자체의 기준은 4시간까지라 8시간을 다 맡길 수 없다. 잠자기 시간도 자리를 비운 시간이다: 금고가 열린 동안 5분마다 도는 알람 `haskp-awake`가 1분 넘게 늦게 울리면 그 예정 시각부터 잠들어 있던 것으로 센다(놓친 알람은 깨어날 때 울린다). 그래서 입력 직후 덮개를 닫아 `idle`이 오기 전에 잠들었거나 깨어날 때 화면이 잠겨 있어도 잠자기 시간이 들어간다. `active`가 마감 뒤에 오면(마감 알람이 잠든 동안 지나감) 지우지 않고 잠근다. 복사한 비밀번호는 offscreen 문서가 N초(기본 10) 뒤 지운다. `clipboardRead` 권한이 없어 그사이 다른 것을 복사했어도 덮어쓴다.

## 6. 페이지 연동 (M4)

코드: `packages/extension/src/content/`(콘텐츠 스크립트), `background/page-integration.ts`·`commands.ts`·`http-auth.ts`, `menu/`·`banner/`·`httpauth/`(확장 페이지), 메시지 모양은 `shared/page-messages.ts`(계정 메뉴 프레임 크기는 `shared/menu-frame.ts`).

**권한 단계**

| 단계 | 권한 | 되는 것 |
|---|---|---|
| 1(기본) | M2의 8개 + `contextMenus` | 툴바 팝업·오른쪽 클릭 메뉴·단축키로 입력(activeTab), 팝업에서 저장, TOTP 보기·입력 |
| 2(옵션에서 켬) | 선택 호스트 권한 `http://*/*`·`https://*/*` | 콘텐츠 스크립트(아이콘·계정 메뉴·저장 제안), 툴바의 계정 수, 페이지 생성기 |
| 따로 켬 | 선택 권한 `webRequest`·`webRequestAuthProvider` | HTTP 인증 창에 계정 제안 |
| 따로 켬 | 선택 권한 `privacy` | 크롬 비밀번호 저장 끄기 |

2단계를 켜면 서비스워커가 `content.js`를 `chrome.scripting.registerContentScripts`(모든 프레임, `document_idle`)로 등록하고 이미 열린 탭에도 넣는다. 끄면 등록을 지운다. 매니페스트에는 콘텐츠 스크립트가 없다. 콘텐츠 스크립트가 생겼으므로 서비스워커는 시작할 때 `chrome.storage.local`·`session`의 접근 수준을 신뢰 컨텍스트로 고정한다(토큰·설정·저장 대기 값을 콘텐츠 스크립트가 읽지 못하게).

**신뢰 경계**: 콘텐츠 스크립트는 웹 페이지 안에서 돈다. 받는 것은 이 프레임 주소의 계정 **수**와 설정(`cs.hello`)뿐이고, 계정 목록은 확장 출처 iframe(`menu.html`)에만 간다. 페이지 주소·출처·탭·문서는 서비스워커가 `sender`에서 계산한다(I4). 값은 사용자가 메뉴에서 고른 **한 항목**의 것만, 그 메뉴를 연 **한 문서**(`documentId`)로 간다(I3). 문서는 입력 직전에 `location.origin`을 다시 확인한다.

**메시지**

| 방향 | 종류 | 내용 |
|---|---|---|
| 콘텐츠 → 서비스워커 | `cs.hello{refresh?}` | 답: `active`, `state`(locked/ready/signed_out), `logins`·`totp`(수), 사이트 규칙, 아이콘·메뉴·저장 제안 설정, 이 페이지의 직접 고른 칸, 저장 제안 막대 표시 여부, 자동 입력 여부, 문구 |
| | `cs.menu{mode, keyboard?}` | 메뉴 세션을 만들고 무작위 `token`을 준다. 세션은 탭·프레임·문서·주소·출처를 기억한다(`storage.session`, 10분) |
| | `cs.submitted{userName, password}` | 보낸 양식의 값(저장 제안용). 사용자가 30초 안에 직접 입력하거나 누른 뒤 보낸 양식만 |
| | `cs.custom_fields{fields}` | 직접 고른 칸(선택자). 키는 `sender` 주소의 출처+경로 |
| | `cs.autofill{totp?}` | 페이지를 열 때 자동 입력(설정이 켜져 있고 계정이 하나일 때만, 기본 꺼짐 I10) |
| | `cs.unlock` | 잠긴 금고에서 칸 아이콘을 눌렀다: 그 탭의 창에 툴바 팝업을 열고(`action.openPopup`) `{opened}`를 돌려준다. 열지 못하면(크롬 127 전) 콘텐츠 스크립트가 잠긴 메뉴를 연다. 금고가 잠긴 동안 아이디 칸을 누르거나 ↓를 눌러도 메뉴는 열리지 않는다(1.2.3부터 — 메뉴가 직접 입력할 비밀번호 칸을 가렸다) |
| 서비스워커 → 한 문서 | `fill{origin, userName, password, stringFields, mode, submit}` · `fill_totp` · `fill_password` | 값. `chrome.tabs.sendMessage(…, {documentId})` |
| | `menu_close` · `banner_show{position}` · `banner_close` · `refresh` · `redetect` · `choose_fields` · `open_menu{mode}` | 화면 제어 |
| | `menu_resize{token, height}` | 계정 메뉴 프레임 높이(정수 64–300). 지금 열린 메뉴의 `token`일 때만 따른다. 답: 실제로 준 높이(페이지 창이 작으면 더 작다) 또는 `null` |
| 메뉴 페이지 → 서비스워커 | `menu.data{token}` · `menu.fill{token, entryId, mode, confirmed, remember}` · `menu.totp` · `menu.generated{password}` · `menu.deny` · `menu.close` · `menu.unlock{token}` · `menu.resize{token, height}` | 세션의 탭에서 온 메뉴 페이지(`/menu.html`)만. `menu.unlock`은 잠긴 금고에서 그 탭의 창에 툴바 팝업을 열고(`action.openPopup`) 메뉴를 닫으며 `{opened}`를 돌려준다(크롬 127 전에는 정책으로 설치한 확장만 열 수 있어 거부되면 메뉴가 툴바 버튼 안내를 보인다). `menu.resize`는 세션의 문서에 `menu_resize`로 넘기고 그 답 `{height}`를 돌려준다(엔진에 묻지 않는다) |
| 막대 페이지 → 서비스워커 | `banner.data` · `banner.action{action, groupId}` | 자기 탭의 저장 대기 값만 |
| HTTP 인증 창 → 서비스워커 | `auth.data{id}` · `auth.choose{id, entryId}` · `auth.cancel{id}` | |

서비스워커는 보낸 곳을 이렇게 가른다: 팝업·옵션(URL), offscreen(URL), `menu.html`·`banner.html`(확장 출처의 그 경로 + 탭이 있음, 세션마다 바뀌는 동적 URL도 같은 확장 ID), `httpauth.html`, 그 밖에 탭·프레임·문서 ID가 있는 http(s) 프레임은 콘텐츠 스크립트. 각 종류는 자기 메시지만 보낼 수 있다(모양 검사, 남는 필드는 버림).

**계정 메뉴**: 콘텐츠 스크립트가 닫힌 섀도 루트 안에 `menu.html#<token>` iframe을 띄운다(`web_accessible_resources`, `use_dynamic_url`). 계정은 그 프레임 주소로 찾는다(다른 출처 iframe의 양식이면 그 iframe 사이트의 계정). 페이지와 출처가 다른 프레임이면 먼저 "이 양식은 ○○ 안의 △△입니다"를 보이고 한 번 더 누르게 한다(사이트 규칙 "들어 있는 양식에 묻지 않고 입력"이면 생략). 접근 확인을 켜면 그 사이트에서 처음 쓰는 계정은 "항상 허용 / 이번만 / 이 사이트에서는 안 씀"을 묻고, 항상·안 씀은 항목의 `KeePassXC-Browser Settings`(`{"Allow":[호스트],"Deny":[호스트],"Realm":""}`)에 남긴다. 접근 확인이 꺼져 있어도 Deny 목록의 항목은 보이지 않는다(KeePassXC와 같은 금고).

**메뉴가 비켜 줄 때**(1.2.3부터): 아이디 칸을 누르거나 ↓를 누를 때 메뉴는 금고가 열려 있고 그 페이지의 계정이 있을 때만 열린다(`menuOnClick`). 열린 메뉴는 그 칸에 직접 입력하거나(신뢰된 `input`) 초점이 메뉴 밖의 다른 칸으로 옮겨 가면(`focusin`, Tab) 닫힌다. 확장이 넣는 값은 신뢰되지 않은 이벤트라 메뉴를 닫지 않는다. 잠긴 금고의 칸 아이콘은 메뉴 대신 `cs.unlock`으로 툴바 팝업을 연다.

**계정 메뉴 높이**: 프레임은 메뉴 내용만큼 높다(최대 300px, 페이지 창보다 8px 작게). 콘텐츠 스크립트는 `cs.hello`로 받은 계정 수로 높이를 미리 계산해 그 높이로 연다(`menuHeightEstimate`. 수치 `MENU_LAYOUT`은 메뉴 CSS가 쓰는 것이라 계정 목록, 한 줄 안내, 잠긴 메뉴(안내와 **잠금 해제** 버튼, 버튼은 밀도와 상관없이 32px)는 정확하다). 메뉴 페이지는 그릴 때마다 자기 높이를 재고(`ResizeObserver`, 창 `resize`) 다르면 `menu.resize`를 보낸다. 서비스워커는 그 메뉴 세션의 탭에서 온 메뉴 페이지인지 보고(`sender`), 세션이 기억한 문서(`documentId`)에만 `menu_resize`를 보낸다. 콘텐츠 스크립트는 다시 모양·범위를 검사하고 열린 메뉴의 `token`일 때만 높이를 바꾸며, 위로 열린 메뉴는 칸에 붙은 쪽을 지키도록 다시 놓는다. 콘텐츠 스크립트가 받는 것은 그대로 계정 수뿐이다. 프레임 높이로 페이지가 알 수 있는 것은 목록의 계정 수(5개까지)와 어떤 화면인지뿐이다: 제목·아이디는 한 줄로 자르고, 접근 확인 질문은 제목 길이와 상관없이 늘 300px이다.

**클릭재킹 방지**: 메뉴와 저장 제안 막대는 IntersectionObserver v2(`trackVisibility`)로 자기 프레임이 가려지지 않고, 투명하지 않고, 변형되지 않은 채 **0.4초 이상** 완전히 보일 때만 누름을 받는다. 아니면 "페이지가 이 메뉴를 가리거나 투명하게 만들어 입력하지 않습니다"를 보이고 툴바 버튼을 쓰게 한다. 브라우저가 판단하지 못하면 늘 거부한다. 문서는 자기 iframe보다 커지지 않는다(크면 "완전히 보임"이 오지 않는다. 막대는 `box-sizing: border-box`, 메뉴는 `max-height: 100vh`이고 넘치면 목록이 스크롤). 크기가 막 바뀐 프레임은 포인터 아래에 있는 것이 방금 바뀌었다. 그래서 메뉴는 새 높이를 묻는 순간부터 프레임이 그 높이가 될 때까지, 프레임 크기가 마지막 `resize` 이벤트 때와 다른 동안(새 크기는 그 이벤트보다 몇 프레임 먼저 `innerHeight`에 보인다), 그리고 그 이벤트 뒤 0.6초 동안 누름을 받지 않는다(`VisibilityGuard`의 `hold()`·`resizes`). 이때의 누름은 경고 없이 거부한다(경고는 페이지가 메뉴를 가리거나 투명하게 만들 때만).

**저장 제안**: 콘텐츠 스크립트는 사용자가 30초 안에 직접 입력하거나 누른 뒤 보낸 양식만 알린다(페이지가 스스로 `requestSubmit()`으로 보낸 양식은 신뢰된 submit 이벤트여도 알리지 않는다). `cs.submitted` → 서비스워커가 `storage.session`(메모리 전용)에 탭별로 60초, 페이지 이동 3번까지 둔다. 비밀번호 없이 아이디만 보낸 1단계 양식은 아이디만 기억했다가 같은 출처의 비밀번호 단계와 합친다. 잠금이 풀려 있으면 그 주소의 계정 중 같은 아이디가 있는지 보고(비밀번호 비교는 엔진 안에서 `compare`), 없으면 저장, 비밀번호가 다르면 갱신, 같으면 아무것도 묻지 않는다. 잠겨 있으면 "툴바에서 잠금 해제" 안내만 보이고 기다린다. 저장은 기본 그룹(또는 매번 묻기), 주소는 출처만(`saveDomainOnly`), 사이트 아이콘은 설정을 켰을 때 탭 아이콘(같은 출처 또는 `data:`, 쿠키 없이, 32×32 PNG)만. "이 사이트 안 함"은 사이트 규칙(`<출처>/*`, 아이콘·메뉴·제안 막대 없음)을 더한다.

**오른쪽 클릭 메뉴·단축키**: 아이디와 비밀번호·비밀번호만·아이디만·일회용 코드 입력, 생성기, 저장, 칸 직접 고르기(+단축키로 칸 다시 찾기, 금고 잠그기). 그 주소의 계정이 하나면 바로 입력하고(프레임과 주소는 `info.frameId`·`info.frameUrl`, I4), 아니면 툴바 팝업을 연다. 단축키 4개만 기본값이 있다(Alt+Shift+U·P·O·G).

**HTTP 인증**: `webRequest.onAuthRequired`(`asyncBlocking`). 설정을 켰고 잠금이 풀려 있으면 그 요청 주소의 계정("HTTP 인증에만" 포함, "HTTP 인증에는 안 씀" 제외)을 작은 확장 창으로 보이고, 고르면 그 값으로 답한다. 프록시 인증, 잠김, 계정 없음, 창을 닫음, 2분 지남은 브라우저 자체 입력 창으로 넘긴다. 하나뿐일 때 바로 보내기는 기본 꺼짐(I10).

**사이트 규칙과 직접 고른 칸**: 규칙은 KeePassXC-Browser `siteMatch`와 같은 와일드카드 패턴(`https://*.example.com/*`)에 무시 수준(모두 켬 / 아이콘·메뉴·제안 막대 없음 / 자동 보내기 안 함 / 아무것도 안 함), 아이디 칸만 있어도 로그인, 개선된 칸 찾기, 들어 있는 양식에 묻지 않고 입력을 둔다. 내장 목록(2단계 로그인 사이트, 개선된 칸 찾기 사이트)은 KeePassXC-Browser에서 옮겼다. 직접 고른 칸은 아이디·비밀번호·일회용 코드·`KPH:` 속성용 칸의 CSS 선택자다.

## 7. 보안 강화와 간편 잠금 해제 (M5)

코드: `packages/core/src/quickunlock/`(묶음·WebAuthn), 셸 `panel.ts`·`seen-store.ts`, 프레임 `controller.ts`·`emergency-kit.ts`, 확장 `background/pin.ts`·`options/quick.ts`·`quick/`, 서버 `issues.py`·`services.py`.

**묶음**(`SealedBundle`): `{v: 1, kind: 'prf' | 'pin', vault_id, epoch, iv, data, salt?}`, 이진 값은 base64. `data`는 열린 금고의 복합 키 구성요소(마스터 비밀번호의 SHA-256, 키 파일이 주는 32바이트. 없는 것은 플래그로 표시)를 AES-256-GCM(IV 12바이트)으로 봉한 것이다. 키는

- `prf`: WebAuthn PRF 출력 32바이트 → HKDF-SHA256(salt = `vault_id`, info = `haskp-quick-unlock-v1`)
- `pin`: PIN → Argon2id(`hash-wasm`, 19 MiB, 2회, 병렬 1, 무작위 salt 16바이트)

추가 인증 데이터(AAD)는 `haskp-quick-unlock-v1\n<kind>\n<vault_id>\n<epoch>`라서 다른 금고로 옮기거나 종류·epoch를 바꾼 묶음은 열리지 않는다. 묶음의 `epoch`가 금고의 `credentials_epoch`와 다르면 열어 보지 않고 버린다(`stale`). 열리지만 지금 금고가 그 키로 열리지 않으면(같은 epoch인데 파일이 다른 키로 바뀜) 역시 버린다. WebCrypto·kdbxweb·`hash-wasm`만 쓴다(I7).

**WebAuthn 의식**(`quickunlock/webauthn.ts`): 등록은 `navigator.credentials.create`(`rp.name` "HA Secure KeyPass", 무작위 `user.id`, ES256·RS256, `userVerification: 'required'`, `residentKey: 'preferred'`, `attestation: 'none'`, `prf.eval.first` = 새 무작위 salt 32바이트). 만들 때 PRF 결과를 주지 않는 인증기(대부분의 플랫폼 인증기)는 곧바로 `get`을 한 번 더 한다. 잠금 해제는 `navigator.credentials.get`(`allowCredentials` = 등록한 패스키, `prf.evalByCredential`). 제한 시간 120초. 오류 코드: `not_allowed`(취소·시간 초과·포커스 없음), `prf_unsupported`, `unsupported`, `cancelled`, `failed`. RP ID는 지금 출처의 호스트다(패널은 HA 주소, 확장은 확장 ID). 그래서 패널에서 등록한 패스키는 같은 HA 주소에서만 쓴다. 서버는 인증 판단을 하지 않으므로 어설션을 검증하지 않는다. 묶음이 열리는지가 곧 판단이다.

**패널 간편 잠금 해제**(선택, 경고와 함께)

1. 프레임(금고가 열려 있을 때, 금고 설정 › 간편 잠금 해제): 경고(`#quick-warning`)를 보이고 이름을 받아 `webauthn_create{name, label}`
2. 셸: 의식을 치르고 `webauthn_result{credential_id, prf_salt, prf_output}`. 샌드박스 프레임은 출처가 없어(불투명 출처) WebAuthn을 부를 수 없기 때문에 **PRF 출력이 HA 페이지를 지나간다**. 이것이 I2의 문서화된 예외이며 사용자가 고른 경우에만 생긴다
3. 프레임: 묶음을 봉해 `ws_call quick_unlock/put{vault_id, credential_id, label, prf_salt, epoch, bundle}`. 서버에는 봉한 묶음과 공개 값만 간다(I1)
4. 잠금 화면: `quick_unlock/list{vault_id}`에 기록이 있으면 "패스키로 잠금 해제"(`#passkey-unlock`) → `webauthn_get{passkeys}` → 결과로 묶음을 열어 KDBX를 연다. 취소·시간 초과는 기록을 남기고, `stale`이거나 열리지 않는 묶음은 `quick_unlock/delete`로 지운다
5. 마스터 키를 바꾸는 업로드가 성공하면 서버가 그 금고의 기록을 모두 지우고(`credentials_epoch` + 1), `list`는 지금 epoch의 기록만 준다. 새 마스터 키가 아직 서버에 올라가지 않았으면(오프라인 등) 패스키 등록은 "먼저 저장" 안내(`quick.save_first`)로 멈춘다. 새 키를 옛 epoch로 봉하지 않기 위해서다

**확장프로그램 간편 잠금 해제**(권장)

- 등록: 옵션 페이지 › 간편 잠금 해제. 금고가 열려 있을 때 옵션 페이지가 의식을 치르고(확장 출처) `quick.register{vaultId, credentialId, prfSalt, prfOutput, label}` → 서비스워커 → 엔진 `quick_register`가 묶음을 봉해 IndexedDB `quick`에 둔다. PRF 출력은 확장 밖으로 나가지 않는다
- 잠금 해제: 잠긴 팝업에 "패스키로 잠금 해제"가 있으면 누를 때 작은 확장 창 `quick-unlock.html?vault=<id>`(420×440)를 연다. 팝업은 WebAuthn 창이 뜨면 닫히므로 별도 창에서 한다. 창이 의식을 치르고 `quick.unlock{vaultId, credentialId, prfOutput}`, 성공하면 0.9초 뒤 닫힌다
- `quick.list` → 이 브라우저의 패스키 목록(공개 값만), `quick.remove{vaultId, credentialId}`
- 묶음은 금고의 `credentials_epoch`가 바뀌면(다른 기기에서 마스터 키 변경 포함) 버린다. 로그아웃·해지는 캐시 정리와 함께 지운다

**세션 PIN**(확장만)

- `pin.set{pin}`(4–64자, 금고가 열려 있을 때) → 엔진 `pin_seal` → `{bundle, lockSeq}` → 서비스워커가 `chrome.storage.session['pin'] = {bundle, lockSeq, attempts: 0}`에 둔다. `lockSeq`는 PIN을 정할 때의 "모두 잠그기" 횟수다(옛 통합이면 null). 메모리 전용이고 브라우저를 닫으면 사라지며, 접근 수준은 신뢰 컨텍스트로 고정돼 콘텐츠 스크립트가 읽지 못한다. PIN 하나가 금고 하나에 묶인다
- `pin.unlock{vaultId, pin}` → 엔진 `pin_unlock{vaultId, pin, bundle, lockSeq}`. 엔진은 금고 목록을 새로 받고(HA에 닿지 않으면 마지막으로 본 값으로), 아는 횟수가 PIN의 것과 다르면 `pin_lock_all`로 거부하며 서비스워커가 PIN을 지운다. 금고가 잠겨 있는 동안 실행된 "모두 잠그기"도 이렇게 PIN을 무효로 한다. 틀리면 `attempts` + 1, 5번째에 PIN을 지운다(`pin_locked_out`). 팝업은 남은 횟수를 보인다
- 엔진의 `engine.pin_void{vaultId | null}`: `lock_requested`(모두 잠금), 금고가 열린 동안 바뀐 "모두 잠그기" 횟수, 마스터 키 변경, 금고 삭제. 로그아웃·해지·`pin.clear`도 지운다. `pinState`는 금고 목록과 비교해 epoch가 지난 PIN을 미리 버린다

**롤백 감지**

- 패널: 셸이 HA 출처의 localStorage `haskp:seen:<vault_id>`에 이 브라우저가 받거나 올린 가장 높은 리비전을 둔다(숫자만, 내용 없음). 내려받은 리비전이 그보다 낮으면 `blob`에 `seen`을 붙인다 → 프레임이 잠금 해제 뒤 `#older-server-copy` 경고를 보이고, 사용자가 "이 버전으로 계속"을 누를 때까지 잠갔다 다시 열어도 경고한다 → `accept_revision{vault_id, revision}`이 값을 낮춘다. `vault_deleted`는 값을 지운다
- 지난 세션의 보관본(stash)이 서버 최신본보다 새것이면 같은 처리(`rolledBack`, 업로드 멈춤). "내 버전 유지"는 보관본을 그 위에 올리고, "서버 버전 사용"은 서버 것을 연다. 둘 다 그 결과 리비전을 받아들인다
- 확장: 엔진이 캐시의 리비전과 비교한다(`ServerRolledBackError` → 상태 `rolled_back`, 알림 `sync.rolled_back`). 같은 두 선택지
- 패널의 백업 되돌리기는 새 리비전을 만들므로 경고가 생기지 않는다. HA 출처의 다른 코드는 이 숫자를 바꿀 수 있지만 경고를 일으키거나 숨길 뿐 내용은 볼 수 없다

**비상 키트**: 금고 만들기의 마지막 단계(`#kit-dialog`: 나중에 / 내려받기 / 인쇄)와 금고 설정 › 마스터 키(`#kit-section`). 프레임 안에서 만든다. 비밀은 없다: 금고 이름·id, 만든 날짜, 키 파일 필요 여부, 서버 파일 경로 `ha_secure_keypass/vaults/<id>/current.kdbx`, 손으로 채울 빈칸(HA 주소, 마스터 비밀번호, 키 파일이 있으면 그 보관 위치). 인쇄는 프레임의 `window.print()`와 인쇄 CSS(`html.printing-kit`이면 앱을 숨기고 키트만), 내려받기는 모든 값을 이스케이프한 HTML(CSP `default-src 'none'; style-src 'unsafe-inline'`, 스크립트 없음)이다.

**`lock_all` 서비스**: `ha_secure_keypass.lock_all`(관리자 전용, 필드 없음)이 **모든 사용자**의 구독에 `lock_requested{lock_seq}`를 보낸다. 패널은 잠그고, 확장은 잠그고 세션 PIN을 지운다. WebSocket `lock_all`(§2)은 자기 패널·확장만 잠근다.

**놓친 "모두 잠그기"**: 요청은 이벤트로 보내기만 하지 않고 인덱스(`.storage/ha_secure_keypass`)에 센다. 서비스는 `lock_seq_all`을, WebSocket `lock_all`은 그 사용자의 `lock_seq_users[user_id]`를 1 올린다. 사용자의 횟수 `lock_seq`는 둘의 합이고, 늘기만 하며 HA를 다시 시작해도 남는다. 이벤트를 먼저 보내고 디스크에 쓴다. 모든 `subscribe`는 결과 다음 첫 이벤트로 `lock_state{lock_seq}`를 보내고 `GET /vaults`도 `lock_seq`를 준다. 그래서 그 순간 구독 중이 아니던 곳(오프라인, 다시 연결하는 중, 막 잠금을 풀어 아직 구독 전)도 다시 연결하면 횟수가 바뀐 것을 보고 잠근다. 다시 연결하기 전까지는 자체 자동 잠금이 지킨다.

- 패널: 셸이 패널을 연 뒤 첫 `lock_state`를 기준으로 삼는다(`lock-count.ts`). HA 프런트엔드는 다시 연결하면 구독을 스스로 다시 하므로, 그때 온 `lock_state`의 횟수가 다르면 프레임에 `lock_requested`를 보낸다(프레임 프로토콜은 그대로). 실시간 `lock_requested`의 횟수는 새 기준이 되고, 패널 요소가 페이지에서 빠지면 기준을 버린다(새 프레임은 잠긴 채 시작한다)
- 확장: 엔진이 마지막으로 본 횟수를 IndexedDB META `lock_seq`에 두고(offscreen 문서가 다시 떠도, 캐시로 열어도 남는다) 금고를 열 때 그 값을 세션의 기준으로 삼는다. `lock_state`, 금고 목록, 동기화 중 목록 조회에서 다른 횟수를 보면 그 세션을 잠그고 PIN을 지운다. 금고가 잠겨 있을 때는 횟수만 적어 두고, 세션 PIN은 쓰려 할 때 거부된다(위 세션 PIN). 로그아웃하면 횟수도 잊는다
- 횟수를 보내지 않는 옛 통합에서는 전과 같다(횟수 없는 `lock_requested`도 잠근다)

**수리 항목**(`issues.py`, 고칠 흐름 없음, 개수만 넣는다 I6): `insecure_connection`(HA가 HTTPS를 직접 제공하지 않고 HTTPS 주소도 모른다), `weak_kdf`(Argon2 메모리 16 MiB 미만 또는 반복 2 미만, AES-KDF 1,000,000회 미만), `storage_near_limit`(옵션 크기 한도의 80% 초과), `frontend_missing`(프레임 HTML 없음, 오류). 설정 항목을 불러올 때, 금고가 바뀔 때마다, HA URL 설정이 바뀔 때 다시 계산하고, 언로드하면 지운다. 앞의 둘은 [SECURITY.md](../SECURITY.md)로 안내한다. HA는 `repairs.py`를 고칠 흐름이 있는 플랫폼으로 불러오므로 이름을 `issues.py`로 했다. M6에서 고칠 흐름이 있는 "새 브라우저" 알림이 생겨 `repairs.py`는 그 흐름만 둔다(§8).

**메시지 퍼징**: `packages/core/test/frame-protocol-fuzz.test.ts`(셸 ↔ 프레임: 모든 메시지 종류와 WebSocket 명령의 견본, 무작위 메시지, 필드를 더하거나 뺀 변형, 상속된 이름을 종류로 쓴 메시지)와 `packages/extension/test/fuzz.test.ts`(UI·엔진·페이지 메시지)가 검사기가 맞지 않는 메시지를 모두 버리고 예외를 던지지 않음을 확인한다. 그 과정에서 `toString` 같은 상속된 이름이 메시지 종류로 통과하던 문제를 고쳤다(`Object.hasOwn`).

## 8. 리포트와 HA 연동 (M6)

코드: `packages/core/src/reports/`(상태 점검·HIBP·통계·브라우저 통계), 프레임 `ui/reports.ts`·`ui/card-view.ts`, 셸 `hibp-proxy.ts`·`card.ts`·`card-config.ts`·`card-policy.ts`, 서버 `sensor.py`·`diagnostics.py`·`repairs.py`·`issues.py`·`services.py`·`panel.py`.

**리포트**(프레임 안, 도구 › 리포트 `#reports`): KeePassXC의 리포트 네 가지를 옮겼다(GPL 출처 표기). 휴지통 안의 항목과 "리포트에서 제외"(KDBX 4.1 `QualityCheck=False`, 그 전 형식은 사용자 데이터 `KnownBad=true`. KeePassXC와 같은 키)는 세지 않는다.

- 상태 점검(`health.ts`, `PasswordHealth`): 점수는 zxcvbn 엔트로피(비트, 정수). n개 항목이 한 비밀번호를 쓰면 15×(n−1)점을 빼고 74점을 넘지 않는다. 만료된 항목은 0점, 30일 안에 만료되면 70점을 넘지 않고 하루 가까워질 때마다 2점을 뺀다. 0 이하 나쁨, 40 미만 약함, 75 미만 취약, 100 미만 좋음, 그 이상 아주 좋음. 표에는 "좋음" 미만만 이유와 함께 나온다
- HIBP(`hibp.ts`, 아래)
- 통계(`stats.ts`, `DatabaseStats`): 그룹·항목·만료·제외·TOTP·패스키 수, 고유·재사용 비밀번호(같은 비밀번호의 두 번째 사용부터 센다: 두 항목이 같으면 재사용 1), 한 비밀번호를 가장 많이 쓴 수, 짧은(8자 미만)·약한(25자 미만이고 상태 점검이 "취약" 이하) 비밀번호, 평균 길이, 다음 만료
- 브라우저 통계(`browser.ts`, `ReportsWidgetBrowserStatistics`): 항목별 주소(추가 주소 `KP2A_URL*` 포함, 자리표시자 풀이)와 기억한 허용·거부 사이트, 브라우저 설정 유무

**HIBP k-익명 조회**

1. 프레임: 휴지통 밖의 비어 있지 않은 비밀번호마다 SHA-1(WebCrypto)을 구해 앞 5자리로 묶는다. 같은 비밀번호와 같은 접두사는 한 번만 묻는다
2. 프레임 → 셸 `hibp_range{req, prefix}`, 한 번에 4개까지. 검사기가 `^[0-9A-F]{5}$`가 아닌 것을 버린다(양쪽)
3. 셸: `GET https://api.pwnedpasswords.com/range/<prefix>`, `Add-Padding: true`, `mode: 'cors'`, `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `redirect: 'error'`, `cache: 'no-store'`, 20초 제한. 2 MiB를 넘거나 형식이 맞는 줄이 없으면 실패. `접미사:개수` 모양의 줄만 남겨 `hibp_range_result{body}`. 실패 `code`: `rate_limited`(429), `bad_status`, `too_large`, `bad_response`, `timeout`, `network`, `bad_prefix`
4. 프레임: 응답에서 나머지 35자리를 찾는다. `Add-Padding`이 덧붙인 줄(개수 0)은 버린다. 첫 실패에서 멈추고 그때까지 찾은 것은 남긴다

브라우저는 CORS 요청에 `Origin`(HA 주소)을 붙이므로 HIBP(Cloudflare)는 그 주소, IP, 물은 접두사를 본다. 비밀번호와 전체 해시는 보지 않는다. 사용자가 리포트에서 "지금 확인"을 누를 때만 묻고, 카드에서는 셸이 막는다. 2026-12 기준 HIBP는 `Access-Control-Allow-Origin: *`와 `Access-Control-Allow-Headers: Add-Padding`을 준다.

**통계 공개**(소유자의 선택, 기본 꺼짐)

- 금고 설정 › 잠금 화면 표시(`#vs-public`)에서 "HA에 통계 공개"를 켜면 `vaults/update{publish_stats: true}`. 끄면 서버가 저장한 통계를 지우고 센서가 사라진다
- 공개 중인 금고를 **패널**에서 열면 잠금 해제 뒤, 그리고 바뀔 때마다 3초 뒤(`STATS_DEBOUNCE_MS`. 켠 직후에는 바로) `ws_call stats/report{vault_id, revision, entries, weak, reused, expired, next_expiry}`. 올리지 않은 변경이 있으면 올린 다음에 보내고, 같은 값은 다시 보내지 않는다. 카드와 확장은 보내지 않는다
- 개수의 뜻은 통계 리포트와 같다: `entries` 항목, `weak` 약한 비밀번호, `reused` 재사용, `expired` 만료된 항목, `next_expiry` 아직 만료되지 않은 항목 중 가장 이른 만료(UTC)
- 서버(`vault_manager.report_stats`): 위 오류 규칙(§2)을 지나면 `VaultRecord.stats{revision, entries, weak, reused, expired, next_expiry, reported_at}`로 둔다. 값은 소유자의 클라이언트가 계산한 것이라 서버가 확인할 수 없다(I1). 센서의 참고 값일 뿐 다른 판단에 쓰지 않는다

**센서**(`sensor.py`, 관리자 옵션 `stats_sensors`가 켜져 있을 때만, 기본 꺼짐 I10)

- 통합 기기(제조사 = 프로젝트 이름, 모델 `Service`, 버전 = 통합 버전): 금고 수(진단) 하나
- 소유자가 공개한 금고마다 기기 하나(식별자 `vault_<vault_id>`, 이름 = 금고 이름, 모델 `Vault`, `via_device_id` = 통합 기기): 항목 수, 약한·재사용·만료 비밀번호, 다음 만료(타임스탬프), 마지막 수정(타임스탬프), 리비전·크기(진단). 고유 ID는 `<vault_id>_<키>`
- 상태 속성이 없다. 기본 속성(`friendly_name`, `state_class`, `unit_of_measurement`, `device_class`, `icon`)만 있고 어떤 값도 항목을 가리키지 않는다(I6)
- 인덱스가 바뀔 때마다 `SIGNAL_VAULTS_CHANGED`로 다시 맞춘다: 공개를 끄거나 금고를 지우거나 옵션을 끄면 그 기기와 엔티티를 지운다. 금고 이름을 바꾸면 기기 이름도 따른다
- 모든 HA 사용자가 엔티티와 기기 이름을 볼 수 있으므로 관리자와 소유자 둘 다 켜야 한다

**서비스**(관리자 전용, 응답 선택 `SupportsResponse.OPTIONAL`): `lock_all`(§7), `backup_now`(모든 금고의 현재 파일을 백업 링에 복사하고 보존 규칙을 적용, `{vaults: n}`), `prune_backups`(지금 옵션의 보존 규칙을 모든 금고에 적용, `{removed: n}`). 통합이 언로드돼 있으면 `ServiceValidationError`.

**이벤트**(HA 버스, id만 I6): `ha_secure_keypass_vault_updated{vault_id, revision, user_id, client}`, `ha_secure_keypass_device_registered{device_id, user_id, client}`, `ha_secure_keypass_device_revoked{device_id, user_id}`. 자동화 예시는 README.

**진단**(`diagnostics.py`): 버전(통합·HA·API·최소 클라이언트), 프런트엔드 파일 유무(프레임·셸·카드), 옵션(사람이 쓴 사이드바 제목은 뺌), 한도, 개수(금고·소유자·공개 중인 금고·기기·간편 잠금 묶음·설정이 있는 사용자·구독), 금고 크기(합계·가장 큰 것), KDBX 바깥 헤더의 버전·암호·KDF별 개수. 금고 이름·id, 사용자 id, 기기 이름, 내용은 없다(I6). 진단 파일은 공개 버그 보고에 붙는다고 보고 만든다.

**새 브라우저 알림**(수리 항목 `new_device_<device_id>`, 고칠 흐름 있음)

- `POST /devices`가 새 기기를 만들면 `issues.async_create_device_issue`: 경고, 지속(`is_persistent`), 고칠 수 있음. 저장되는 것은 이슈 id 안의 무작위 기기 id뿐이고 이름·사용자는 넣지 않는다. HA는 이슈를 저장소에 두고 통합의 이슈를 모든 진단 내려받기에 넣기 때문이다
- 관리자가 열면(`repairs.py`, `NewDeviceRepairFlow`) 그때 기기 레지스트리에서 HA 사용자 표시명, 브라우저 이름, 연결 시각을 읽어 보인다. 이름은 Markdown 특수문자를 이스케이프한다(브라우저 이름은 로그인한 사람이 정한다). 메뉴: "아는 브라우저"(`confirm`, 알림만 닫는다) / "연결 끊기"(`revoke`, 패널의 해지와 같다: 기록 삭제, `device_revoked`, 1초 뒤 리프레시 토큰 삭제)
- 통합이 언로드돼 있으면 `not_loaded`, 브라우저가 이미 없으면 `device_gone`으로 끝난다. 브라우저가 해지·로그아웃되면 알림이 스스로 사라지고, 다시 불러와도 남으며, 통합을 지우면 모두 지운다
- 처음 계획(§4.5)의 "지속 알림"(`persistent_notification`) 대신 수리 항목을 쓴다. 지속 알림은 모든 사용자에게 보이고 커스텀 통합이 번역할 자리가 없다. 수리 항목은 관리자에게만 보이고 번역되며 그 자리에서 해지할 수 있다

**Lovelace 카드**(`custom:ha-secure-keypass-card`)

- `card.js`는 `frontend.add_extra_js_url`로 모든 페이지에 실린다(`/ha_secure_keypass/static/card.js?v=<SHA-256 앞 12자>`). 빌드에 카드가 없으면 등록하지 않고 `info.features.card`가 거짓이다. `window.customCards`에 올려 카드 선택 창에 나온다
- 설정: `title`(선택), `vault_id`(선택, 없으면 첫 금고). 비밀은 없다. 편집기(`ha-secure-keypass-card-editor`)는 제목 칸과 금고 선택(내 금고 목록, 이름은 글자로만 그린다 I9)만 있다. 금고가 없어졌으면 카드가 그렇게 말한다(`#card-vault-missing`)
- 카드는 같은 샌드박스 프레임을 `init.mode = 'card'`로 연다. 카드마다 따로 잠금을 해제한다(프레임끼리 열린 금고를 나누려면 키가 HA 영역을 지나야 하므로 나누지 않는다). 자동 잠금은 패널과 같은 사용자 설정을 따르고, 카드의 잠금 버튼(`#card-lock`)이 있다
- 읽기 전용 표: 저장일·사이트명·주소·아이디·비밀번호(가림, 보기 버튼)와 검색. 복사는 프레임 안에서 한다. 패널 열기 버튼은 `/secure-keypass`로 간다
- 셸의 카드 정책(`card-policy.ts`): 프레임 메시지는 `request_blob`, `ws_call`, `open_url`, `webauthn_get`, `pong`만, WebSocket 명령은 `vaults/list`, `prefs/get`, `quick_unlock/list`만 통과시킨다. 나머지(업로드, 금고 만들기, 백업, 설정, 보관본, HIBP, 패스키 등록)는 곧바로 `not_allowed`로 답한다. 프레임도 카드 모드에서는 편집·업로드·통계 보고를 하지 않는다(이중 방어)

**다시 불러오기**(옵션 변경): HA는 옵션 흐름이 끝나면 설정 항목을 다시 불러온다. 패널 등록이 잠깐이라도 사라지면 HA 프런트엔드가 `panels_updated`를 받고 패널 목록을 다시 읽어 열린 패널을 기본 대시보드로 보내므로(금고가 닫힌다)

- 패널과 카드 모듈은 언로드 때 바로 지우지 않고 10초(`UNREGISTER_DELAY`) 기다린다. 그 안에 다시 설정되면 그대로 두고, 등록 값(사이드바 제목·아이콘, 모듈 버전)이 바뀌었으면 기다림 없이 바로 바꿔 끼운다(사이에 이벤트 루프로 넘어가지 않아 프런트엔드가 빈 틈을 보지 못한다). 계속 언로드돼 있으면(비활성화) 10초 뒤 지우고, 통합을 지우면 바로 지운다
- 실시간 구독(`subscribe`)의 허브는 설정 항목이 아니라 HA 실행 전체에 하나다. 그래서 다시 불러온 뒤에도 열린 패널과 확장이 `vault_updated`·`lock_requested`를 계속 받는다. 처음에는 설정 항목마다 허브를 만들어 다시 불러온 뒤의 이벤트가 옛 구독에 닿지 않았다(실제 HA 확인에서 발견, `tests/test_websocket_api.py::test_subscription_outlives_a_reload`)

## 9. 다국어·접근성·배포 (M7)

- **패널 설정 파일**: `prefsFile`/`parsePrefsFile`(`packages/core/src/frame-protocol.ts`). `{format: "ha-secure-keypass/panel-settings", version: 1, prefs}` JSON, 64 KiB 이하. 가져오기는 아는 키 중 값이 맞는 것만 골라 `prefs/set`으로 보내고 서버가 다시 검사한다. 비밀이 없다(`prefs`에는 비밀이 들어가지 않는다, I6)
- **확장 설정 파일**: `{format: "ha-secure-keypass/extension-settings", version: 1, settings}` JSON, 512 KiB 이하(`packages/extension/src/shared/settings-file.ts`). HA 주소 목록을 포함한 설정만 담고, 이 브라우저의 이름(`deviceName`)과 금고 선택(`vaultId`)은 뺀다. 로그인·토큰·키 파일·PIN·금고 데이터는 설정이 아니라 들어가지 않는다. 가져오기는 저장된 설정과 같은 검사를 거쳐 그대로 통과한 값만 쓰고, 고쳐야 하는 값은 기본값으로 바꾸지 않고 건너뛴다. 주소별 접근 권한과 페이지 연동 권한은 새 브라우저에서 다시 허용한다
- **확장 진단 정보**: 버전, 상태, 바뀐 스위치·고정 선택지만(주소·이름·id·사이트·항목 수 없음, I6, `shared/diagnostics.ts`). 옵션에서 복사한다
- **`engine.scheme`** (offscreen → 서비스워커): `{dark}`. 서비스워커는 `prefers-color-scheme`을 볼 수 없어 offscreen 문서가 알려 주고, 모노크롬 툴바 아이콘(검정·흰색)을 고른다
- **릴리스 파일**: `scripts/make-release.mjs`가 `ha_secure_keypass.zip`(통합, zip 루트 = 통합 폴더 내용), `ha-secure-keypass-extension-<버전>.zip`(manifest `key` 포함), `…-chrome-web-store.zip`(`key` 제외), `SHA256SUMS.txt`를 만든다. 절차는 [PUBLISHING.md](PUBLISHING.md)

## 10. 패스키 (M8)

코드: `packages/core/src/passkeys/`(CBOR, 키, WebAuthn 응답, RP ID 검사, 저장 속성, `.passkey`), 확장 `passkeys/`(`page.ts` → `passkeys-page.js`, `relay.ts` → `passkeys-relay.js`, 모양은 `wire.ts`·`convert.ts`), `background/passkeys.ts`, 확인 창 `passkey/`(`passkey.html`), 서비스워커의 검사는 `shared/passkey-messages.ts`, 패널 `frame/src/ui/entry-editor.ts`·`passkey-import.ts`·`reports.ts`.

**스크립트 등록**: 2단계 권한과 `passkeys` 설정이 함께 켜져 있을 때만 서비스워커가 두 스크립트를 `chrome.scripting.registerContentScripts`(모든 프레임, `document_start`)로 등록한다. `passkeys-page.js`는 페이지 자신의 세계(MAIN), `passkeys-relay.js`는 확장의 격리 세계에서 돈다. 둘 중 하나라도 꺼지면 등록을 지운다(설치·시작·권한·설정이 바뀔 때 다시 맞춘다).

**페이지 스크립트**: `CredentialsContainer.prototype.create`·`get`을 바꾼다. `publicKey`만 있고 `mediation`이 `optional`·`required`인 요청을 중계로 보내고, 그 밖의 요청(조건부 UI, 비밀번호·연합 자격 증명, 이미 취소된 신호, 옮길 수 없는 옵션)은 원래 함수로 간다. 쓰는 내장 함수(`JSON`, `dispatchEvent`, `CustomEvent`, `DOMException`, 프로토타입 등)는 페이지의 스크립트보다 먼저 잡아 둔다. 이 스크립트는 페이지 권한으로 돌고 비밀이 없다: 요청은 페이지 자신의 것이고 답은 페이지가 어차피 받는 공개 자격 증명이다. 페이지가 이 스크립트를 건드려도 자기 요청만 바뀐다.

**페이지 ↔ 중계**(같은 문서 `document`의 `CustomEvent`, `detail`은 JSON 문자열, 1,000,000자 이하)

| 방향 | 이벤트 | 내용 |
|---|---|---|
| 페이지 → 중계 | `haskp-passkeys-request` | `{id, kind: 'status'}` · `{id, kind: 'create', options}` · `{id, kind: 'get', options}` · `{id, kind: 'abort'}`. `id`는 페이지 스크립트가 만든 무작위 값, 이진 값은 base64url |
| 중계 → 페이지 | `haskp-passkeys-response` | 곧바로 `{id, ack: true}`, 그 뒤 `{id, status: {handled}}` 또는 `{id, reply}` |

1초 안에 `ack`가 없으면(중계가 없음) 원래 함수로 간다. `reply`는 셋 중 하나다: `{result: 'credential', credential}`(등록·로그인 응답 JSON. 페이지 스크립트가 원래 프로토타입으로 `PublicKeyCredential`을 만든다), `{result: 'fallback'}`(문서가 포커스를 받을 때까지 최대 3초 기다린 뒤 원래 함수), `{result: 'error', name}`(`NotAllowedError`·`InvalidStateError`·`SecurityError`·`NotSupportedError`·`AbortError`의 `DOMException`, 또는 `TypeError`). 페이지의 `AbortSignal`이 울리면 `abort`를 보내고 신호의 이유로 거부한다.

**중계 → 서비스워커**: `pk.status`는 메시지(`sendMessage`)이고 답은 `{handled}`다. `pk.create{sameOriginWithAncestors, options}`·`pk.get{…}`은 요청마다 새 포트 `haskp-passkey`의 첫 메시지이고, 서비스워커가 같은 포트로 `reply` 하나를 보낸 뒤 끝난다. `sameOriginWithAncestors`(위의 모든 프레임이 같은 출처인지)는 중계가 직접 계산한다. 포트를 열 수 없거나(확장이 업데이트됨) 답 없이 끊기면 중계가 `fallback`을 돌려준다. `abort`가 오면 중계가 포트를 끊고, 서비스워커는 그 요청을 `AbortError`로 끝내며 확인 창을 닫는다.

**서비스워커의 판단**(출처는 `sender`의 프레임에서, I4)

| 경우 | 결과 |
|---|---|
| 설정 꺼짐, 사이트 규칙 "패스키 무시"·"아무것도 안 함", 패스키를 쓸 수 없는 출처(HTTP. 단 "localhost 허용"이면 `localhost`·`*.localhost`) | `fallback`(설정과 상관없이 브라우저가 답한다) |
| 로그아웃, 다른 출처 프레임(`sameOriginWithAncestors`가 거짓이거나 탭 페이지와 출처가 다름) | 넘기기가 켜져 있으면 `fallback`, 아니면 `NotAllowedError` |
| 같은 탭에 이미 열린 확인 창 | `NotAllowedError` |
| 챌린지(16바이트 이상)·사용자 핸들(1–64바이트)이 맞지 않음 | `TypeError` |
| RP ID가 출처의 등록 가능한 접미사가 아니고 관련 출처 문서(`https://<RP ID>/.well-known/webauthn`)에도 없음 | `SecurityError` |
| 지원하는 알고리즘이 없음(create) | 넘기기가 켜져 있으면 `fallback`, 아니면 `NotSupportedError` |
| 허용 목록에 금고가 답할 수 있는 것이 없음(get: `public-key`가 아니거나, 전송 방식에 `internal`·`usb`·`nfc`가 없음. KeePassXC와 같다) | 넘기기가 켜져 있으면 `fallback`, 아니면 `NotAllowedError` |
| 넘기기가 켜져 있고 금고가 열려 있는데 이 사이트의 패스키가 없음(get) | `fallback` |
| 그 밖 | 확인 창을 연다. 제한 시간은 페이지의 `timeout`을 30–270초로 자른 값(없거나 0이면 270초). 시간이 다 되면 `NotAllowedError` |

`pk.status`의 `handled`는 위 표에서 확인 창까지 갈 수 있는 프레임(설정·사이트 규칙·출처·로그인)인지다. 페이지 스크립트는 이 값을 2초 동안 기억하고, 참이면 `isUserVerifyingPlatformAuthenticatorAvailable()`은 true, `isConditionalMediationAvailable()`은 false, `getClientCapabilities()`는 `conditionalCreate`·`conditionalGet` false, `passkeyPlatformAuthenticator`·`userVerifyingPlatformAuthenticator` true로 답한다.

**확인 창**(`passkey.html#<요청 id>`, 440×600 팝업 창, `passkey.html`에서 온 메시지만 받는다)

| 종류 | 답 |
|---|---|
| `passkey.data{id}` | `PasskeyPrompt`: `kind`, `origin`(서비스워커가 계산), `rpId`, `rpName`·`userName`·`userDisplayName`(페이지가 준 값, 글자로만 그린다 I9), `state`(`signed_out`/`locked`/`ready`), `fallback`, `candidates`(get: 이 사이트의 패스키 `{entryId, title, username, groupName}`), `excluded`·`sameUser`·`groups`·`groupId`(create), `expiresIn`. 잠겨 있으면 창이 그 자리에서 금고를 열고 다시 묻는다 |
| `passkey.ping{id}` | `{expiresIn}` |
| `passkey.sign{id, entryId}` | 엔진이 서명하고 페이지에 `credential`을 보낸 뒤 `{ok}` |
| `passkey.save{id, groupId, entryId}` | 엔진이 키를 만들어 저장하고(`entryId`가 있으면 그 항목을 덮어씀, 아니면 `groupId` 그룹에 새 항목) 페이지에 `credential`을 보낸 뒤 `{ok}` |
| `passkey.fallback{id}` | 넘기기가 켜져 있을 때만. 페이지에 `fallback` |
| `passkey.excluded{id}` | 제외 목록에 걸렸다고 알린 뒤. 페이지에 `InvalidStateError` |
| `passkey.cancel{id}` | 페이지에 `NotAllowedError`. 창을 닫아도 같다(서명·저장 중이면 그것이 먼저 끝난다). 페이지의 탭이 닫히면 요청도 끝난다 |

답을 보낼 때(`fallback` 포함) 서비스워커는 그 탭과 창에 포커스를 돌려준다. 크롬 자체의 패스키 창은 포커스된 문서에서만 열린다.

**엔진 작업**(서비스워커 → offscreen, 서비스워커가 검사하고 출처를 계산한 뒤)

| `op` | 내용 | 답 |
|---|---|---|
| `passkey_candidates` | `rpId`, 선택 `allow`(자격 증명 id 목록) | 휴지통 밖 이 RP의 패스키 `PasskeyChoice[]`(비밀 없음). 허용 목록이 없으면(아이디 없이 로그인) 사용자 핸들이 있는 것만 |
| `passkey_excluded` | `rpId`, `ids` | `{excluded}` |
| `passkey_same_user` | `rpId`, `userHandle` | 같은 사용자 핸들의 `PasskeyChoice[]` |
| `passkey_register` | `origin`, `rpId`, `rpName`, `userName`, `userHandle`, `challenge`, `alg`, `attachment`, `credProps`, `entryId` 또는 `groupId` | 키를 만들고 항목에 `KPEX_PASSKEY_*`로 저장(업로드는 다른 편집과 같다) → 등록 응답 JSON |
| `passkey_assert` | `entryId`, `origin`, `rpId`, `challenge` | 그 항목의 키로 서명 → 로그인 응답 JSON. 휴지통 밖 이 RP의 패스키 항목이 아니면 `not_found` |

개인 키는 엔진 밖으로 나가지 않는다. 서비스워커·중계·페이지가 받는 것은 사이트가 원래 받는 공개 데이터(자격 증명 id, 공개 키가 든 증명 객체, 서명, 사용자 핸들)뿐이다(I3). 형식은 KeePassXC와 같다(clientDataJSON 순서, authData 플래그 UP·UV·BE·BS·AT, 서명 횟수 0, `none` 증명). AAGUID만 다르다: KeePassXC는 자기 AAGUID를 넣고, 이 확장은 0 16바이트(익명)를 넣는다.

**`.passkey` 파일**(패널): KeePassXC JSON `{credentialId, privateKey, relyingParty, url, userHandle, username}`(키 정렬, 네 칸 들여쓰기, 끝 줄바꿈). 가져오기는 64 KiB 이하의 파일, 또는 그 파일들을 담은 zip(안의 `.passkey`만, 1000개까지)을 받는다. 내보내기는 하나면 `<제목>.passkey`, 여러 개면 `<금고 이름> passkeys.zip`이고, 프레임 안에서 내려받는다(셸 메시지에는 개인 키가 없다, I2).

## 11. 여러 금고와 공유 금고 (M9)

코드: 서버 `sharing.py`(공유 키·디렉터리·구성원)·`envelopes.py`(봉투 모양과 검사), core `packages/core/src/sharing/`(`hpke.ts` RFC 9180, `envelope.ts` 모양, `index.ts` 공유 키·지문·고정), `vault/autoopen.ts`(연결 금고), `io/keeshare.ts`(그룹 컨테이너), `vault/browser-options.ts`(키 제한), 패널 `frame/src/controller.ts`·`ui/sharing-panel.ts`, 확장 `offscreen/engine.ts`. 설계 결정은 PLAN M9 구현 메모.

**공유 키**: 사용자마다 X25519 키 쌍 하나. 사용자의 브라우저(프레임, 확장 엔진)가 만들고, 개인 키는 그 사용자의 공유하지 않은 금고(보관 금고) meta 사용자 데이터 `HASKP_IDENTITY` = `{v: 1, key_id, private_key, public_key, created}`(키는 패딩 없는 base64url)에 둔다. 서버에는 공개 키만 간다(I1).

- `key_id` = SHA-256("haskp-key-id-v1" ‖ 공개 키)의 앞 8바이트(hex 16자). 서버도 다시 계산해 맞지 않으면 거부한다
- 지문 = SHA-256("haskp-fingerprint-v1" ‖ 사용자 id ‖ 0x00 ‖ 공개 키)의 앞 10바이트를 7776진수로 읽은 EFF 큰 목록 다섯 단어. 사람을 추가하기 전에 서로 비교한다

**봉투**: `{key_id, sender_key_id, sender_public_key, epoch, enc, ct}`. 금고 키(무작위 32바이트)를 받는 사람의 공유 키로 봉한 것이다.

- HPKE(RFC 9180) 인증 모드(0x02), KEM DHKEM(X25519, HKDF-SHA256), KDF HKDF-SHA256, AEAD AES-128-GCM, 한 번만 봉함(순번 0). 보내는 사람 키 = 소유자의 공유 키
- `info` = `haskp-vault-key/v1`, 금고 id, 세대(10진수), 받는 사람 사용자 id, `key_id`를 NUL로 이은 UTF-8. AAD는 비어 있다. 봉투는 그 금고·세대·사람·키에서만 열린다
- `enc` 32바이트(43자), `ct` 48바이트 = 키 32 + 태그 16(64자). WebCrypto의 X25519·HMAC-SHA-256·AES-GCM으로 RFC의 구성을 그대로 만들었고, 부록 A.1 시험 벡터로 단계마다 검사한다(I7)
- 공유 금고의 마스터 비밀번호 = 금고 키의 base64url(43자). 키 파일은 없다
- 서버가 저장할 때 `created_at`을 더하고, 클라이언트에는 빼고 보낸다

**금고 안의 고정 기록**(서버를 키의 출처로 믿지 않기 위해)

| 이름 | 있는 곳 | 내용 |
|---|---|---|
| `HASKP_SHARE` | 공유 금고 meta 사용자 데이터 | `{v: 1, vault_id, owner: {user_id, key_id, public_key}, members: {사용자 id: {key_id, public_key}}}`. 소유자가 쓴다. 사람을 추가할 때 그 키를 고정하고, 금고 키를 바꿀 때는 서버의 새 키가 아니라 여기 고정한 키로 봉한다(고정이 없는 구성원이 있으면 키를 바꾸지 않는다). KDBX 4.1의 사용자 데이터 시각으로 소유자의 새 기록이 병합에서 이긴다 |
| `HASKP_TRUST` | 구성원의 보관 금고 | `{v: 1, keys: {소유자 id: {key_id, public_key}}}`. 처음 연 공유 금고 소유자의 키(처음 사용 시 신뢰). 다른 키가 오면 패널이 경고하고 단어를 비교한 뒤 그 키만 받는다. 확장은 바뀐 소유자 키를 받지 않는다 |

**HTTP**

- `GET /vaults`: `user_id`, `identity`(`{key_id, public_key, vault_id, created_at}` 또는 null). 레코드의 `share` = `{role: "owner" | "member", envelope(보는 사람 자신의 것, 공개 칸 6개) 또는 null, rotation_needed}`. 다른 사람의 봉투, `rotation_needed`의 근거, `epoch_revision`은 API 응답에 넣지 않는다
- 새 공유 금고: `POST /vaults` + `X-HASKP-Vault-Id`(소유자 브라우저가 고른 32자 hex. 봉투가 금고 id를 묶으므로) + `X-HASKP-Envelopes`(base64url JSON `{사용자 id: 봉투}`, 8190자 이하). 소유자 하나, 세대 0, 소유자의 지금 공유 키여야 한다. 이미 쓰는 id면 409 `vault_exists`
- 금고 키 바꾸기: `PUT …/blob` + `X-HASKP-Credentials-Changed: 1` + `X-HASKP-Envelopes`. 소유자만(구성원은 403). 봉투는 소유자와 지금 구성원에게 정확히 하나씩(아니면 409 `members_changed` + `members`), 모두 세대+1(`stale_epoch`), 모두 소유자의 지금 키에서(`identity_mismatch`), 소유자 봉투는 소유자의 지금 키로, 구성원 봉투는 그 사람의 이전 봉투와 같은 `key_id`로. 성공하면 세대가 오르고, 봉투를 바꾸고, `rotation_needed`를 끄고, 그 금고의 간편 잠금 해제 묶음을 지운다
- 공유하지 않은 금고에 봉투를 붙여 키를 바꾸면 공유가 시작된다(보관 금고는 409 `identity_vault`). 구성원이 없는 소유자가 봉투 없이 키를 바꾸면 공유를 그만둔다. 구성원이 있으면 봉투가 필요하다(409 `envelopes_required`). 봉투만 따로 보낼 수는 없다(400)
- 공유 금고의 백업 되돌리기는 지금 세대의 첫 리비전(`epoch_revision`)부터만 된다(그보다 오래된 백업은 409 `stale_epoch`. 그 키의 봉투가 없어 아무도 열 수 없다)
- `quick_unlock/put`은 공유 금고에 409 `shared_vault`. 공유 금고는 공유 키로 열린다

**WebSocket**

| 명령 | 필드 | 결과 |
|---|---|---|
| `sharing/identity/get` | — | `{identity}`(위와 같음, 없으면 null) |
| `sharing/identity/set` | `key_id`, `public_key`, `vault_id`(개인 키를 둔 내 금고), 선택 `replace` | `{identity}`. 같은 키면 보관 금고만 바꾼다. 다른 키는 `replace`가 있어야 한다(409 `identity_exists` + `key_id`. 그 키로 봉한 봉투는 더 열리지 않고 소유자들이 바뀐 키를 본다). 공유 금고에는 둘 수 없다(409 `identity_vault`). 보관 금고를 지우면 기록도 지운다 |
| `sharing/identity/delete` | — | `{}`. 디렉터리에서 빠진다 |
| `sharing/directory` | — | `{users: [{user_id, name, key_id, public_key}]}`. 공유 키를 등록한 활성 사용자(시스템 사용자와 나 제외), 이름순. 키를 등록하는 것이 이 목록에 이름을 올리는 것이다 |
| `vaults/members/list` | `vault_id` | `{vault_id, owner, members, credentials_epoch, rotation_needed, max_members}`. 사람마다 `{user_id, name, key_id(봉투가 봉해진 키), sealed_at, identity(지금 등록한 키 또는 null)}`. 둘이 다르면 "다시 봉하기"가 필요하다. 소유자·구성원만 |
| `vaults/members/add` | `vault_id`, `user_id`, `envelope` | `members/list`와 같음. 소유자만. 받는 사람이 등록한 키, 소유자의 지금 키(`identity_mismatch`), 지금 세대(`stale_epoch`)여야 한다. 키가 없으면 409 `no_identity`, 없는 사용자 404, 구성원은 10명까지(403 `quota_exceeded` + `max_members`). 이미 구성원이면 그 사람의 봉투만 바꾼다(새 키로 다시 봉하기) |
| `vaults/members/remove` | `vault_id`, `user_id` | `{vault_id, rotation_needed: true}`. 소유자가 구성원을 빼거나 구성원이 스스로 나간다(그 밖은 403). 그 자리에서 봉투와 그 사람의 간편 잠금 해제 묶음을 지우고 이후 요청을 거부한다(403) |

**이벤트**: 추가된 사람은 `vault_added{vault_id}`, 빠진 사람은 `vault_deleted{vault_id}`(그 사람에게 금고는 사라졌다), 나머지는 `vault_updated{vault_id, revision, meta_only: true}`. 공유 금고를 지우면 모두 `vault_deleted`. HA 버스 이벤트는 더하지 않았다.

**키 바꾸기(회전)**: 구성원이 빠지면 `rotation_needed`가 켜진다. 소유자의 패널이 그 금고를 열어 두었으면 곧바로, 아니면 다음에 열 때 새 금고 키(세대 +1)로 다시 암호화해 위의 PUT으로 올린다. 실패하면 알리고 다음에 열 때 다시 한다. 확장은 키를 바꾸지 않는다(패널에서. 확장의 업로드는 그동안 옛 키로 올라가지만 빠진 사람은 이미 서버에서 거부된다). 남은 사람의 패널·확장은 최신본이 지금 키로 열리지 않으면 `GET /vaults`의 새 봉투로 한 번 다시 연다.

**패널**: 금고마다 탭. 공유 금고의 잠금 해제 화면은 보관 금고가 열려 있으면 비밀번호 없이, 아니면 보관 금고의 비밀번호로 둘을 함께 연다. 금고 설정 › 공유에서 공유 키 만들기·지문 보기·사람 추가·제거·나가기·새 금고 키. 사람 목록의 단어는 `members/list`의 키가 아니라 그 금고가 쓰는 키에서 만든다(소유자 자리 = 소유자 자신에게는 자기 키, 구성원에게는 `HASKP_TRUST`의 키 또는 봉투의 `sender_public_key`. 구성원 자리 = `HASKP_SHARE`의 키. 새 키를 등록한 구성원만 그 새 키). 카드는 `sharing/identity/get`만 더 쓸 수 있다(공유 금고를 그 보관 금고로 연다). 사람 관리·업로드는 패널만.

**확장**

- 엔진은 사용자 자신의 금고 하나를 열면(비밀번호·패스키·PIN) 그 금고의 연결 금고를 열고, 열린 금고 중 하나가 보관 금고(공유 키)면 이 사용자의 봉투가 있는 공유 금고를 뒤에서 함께 연다. 보관 금고가 닫혀 있으면 그 이름으로 알린다. 상태의 `openVaultIds`는 처음 연 금고가 맨 앞이다. 공유 금고는 직접 열지 않는다
- 항목 참조는 `<vault id>:<uuid>`(`entryRef`·`parseEntryRef`). 두 금고에 같은 uuid가 있을 수 있다. `vault.rollback`·`vault.export_pending`·`vault.discard_pending`·`notice.dismiss`와 엔진의 해당 작업은 선택 `vaultId`를 받는다
- `configure.searchAll`(설정 `searchAllVaults`, 기본 켬): 페이지 로그인·검색을 열린 모든 금고에서. 끄면 처음 연 금고만
- 진단에 "열린 금고 수"(개수만, I6)

**연결 금고(AutoOpen)**: 루트 아래 `AutoOpen` 그룹의 항목 중 URL이 `haskp://vault/<vault_id>`인 것. 비밀번호 = 그 금고의 마스터 비밀번호, 사용자 이름 = 키 파일 경로(열 수 없어 알림만), `IfDevice`는 무시, KeePassXC의 `kdbx://` 항목은 건너뛴다. 자리표시자를 풀고, 연 금고가 다시 이름 붙인 금고도 중복 없이 연다. 대상이 공유 금고면 공유 키로 연다. 금고 설정 › 일반이 그 금고의 주소를 보인다(`vaultUrl`).

**그룹 컨테이너(KeeShare)**: 서버와 상관없는 파일. 내보내기 = 그 그룹을 루트로 한 새 KDBX 4(비밀번호, 서명 없음, 그룹 밖 참조는 값으로, 휴지통 제외). 가져오기 = `.kdbx` 또는 `.kdbx.share` zip 안의 `container.share.kdbx`(서명 파일은 무시), UUID로 그 그룹에 병합(동기화 방식).

**키 제한(`BrowserRestrictKey`)**: 그룹의 사용자 데이터. 값 = HA가 그 브라우저에 준 기기 id(`devices/list`). 가장 가까운 그룹의 값이 이긴다. 확장은 자기 기기 id와 다르면 그 그룹의 항목을 페이지 로그인·검색·입력에서 뺀다.

## 12. 항목 유형과 카드·신원 입력 (M10)

코드: core `vault/item-types.ts`(종류·칸 목록·입력 토큰. kdbxweb 없이 서비스워커·팝업도 쓴다), `vault/item-values.ts`(종류 읽기·쓰기, 목록 줄), `vault/item-fill.ts`(입력 값·보기 값), 패널 `frame/src/ui/item-types-ui.ts`·`entry-editor.ts`·`vault-view.ts`, 확장 `shared/page-functions.ts`(`itemFields`), `background/tabs.ts`(`fillTabItem`), `offscreen/engine.ts`.

**저장**: 종류는 항목 사용자 데이터 `HASKP_TYPE` = `card`·`identity`·`note`·`wifi`(없으면 로그인, 모르는 값도 로그인으로 읽는다). 값은 평범한 속성이라 KeePassXC와 다른 앱에서는 추가 속성이 있는 항목으로 보이고 그대로 남는다.

| 종류 | 속성 (보호 = KDBX 보호 값) |
|---|---|
| 카드 | `card_cardholderName`, `card_number`(보호), `card_expMonth`, `card_expYear`, `card_code`(보호), `card_brand`, `card_pin`(보호) |
| 신원 | `identity_title`, `identity_firstName`, `identity_middleName`, `identity_lastName`, `identity_company`, `identity_email`, `identity_phone`, `identity_address1`–`3`, `identity_city`, `identity_state`, `identity_postalCode`, `identity_country`, `identity_birthDate`(YYYY-MM-DD), `identity_ssn`·`identity_passportNumber`·`identity_licenseNumber`(보호) |
| 와이파이 | `UserName` = 네트워크 이름(SSID), `Password`(보호), `URL` = 공유기 관리 주소, `wifi_security`(WPA3·WPA2·WPA·WEP·None), `wifi_hidden` |
| 보안 메모 | `Notes`만 |

목록 줄(비밀 없음): 카드는 브랜드와 끝 4자리, 신원은 이름(없으면 이메일), 와이파이는 네트워크 이름. 검색은 이 줄도 본다(카드 번호 전체·보안 코드는 보지 않는다).

**확장 메시지** (모양 검사는 §5와 같다)

| 메시지 | 필드 | 결과 |
|---|---|---|
| `tab.logins` 응답 | + `forms: {card, identity}` | 페이지(모든 프레임)에 그 종류의 칸이 있는지. 값 없이 `itemFields('probe')`로 본다. 닿지 않는 페이지는 둘 다 false |
| `entry.search` | + 선택 `type` | 그 종류만. `type`이 있으면 빈 검색어로 그 종류를 모두 |
| `tab.fill_item` | `tabId`, `entryId`, 선택 `allow`(출처 1–20개) | `{filled}` 또는 `{confirm: [출처]}`. URL·값 필드는 없다(있으면 버린다) |
| `entry.reveal_field` | `entryId`, `field` | `{value}`. 그 항목 종류의 칸 이름만(다른 속성·로그인 항목은 `not_found`) |
| `entry.copy_field` | `entryId`, `field` | `{copied}`. 가린 칸은 비밀번호처럼 설정한 초 뒤 클립보드를 지운다 |
| 엔진 `item_values` | `entryId`, `tokens`(입력 토큰, 빈 배열 가능) | `{type, values}`. 빈 배열이면 종류만, 아니면 요청한 토큰의 값만(월 `09`, 연도 `2031`, 카드 번호는 숫자만). 카드·신원이 아니면 `not_fillable` |
| 엔진 `reveal_field`·`copy_field` | 위와 같음 | |

**입력 흐름** (I3·I4·I10)

1. 팝업은 `forms`에 그 종류가 있을 때만 카드·신원을 "이 페이지 양식에 넣기"에 보인다. 페이지 로드나 칸 포커스로는 아무것도 넣지 않는다(I10)
2. 사용자가 누르면 `tab.fill_item{tabId, entryId}`. 서비스워커가 `chrome.tabs`로 탭의 출처를 읽고(I4) 엔진에 `item_values{tokens: []}` → 종류만
3. 모든 프레임에 `itemFields('probe')`(값 없음): 프레임마다 출처, 보안 컨텍스트 여부, 칸 종류(WHATWG 자동완성 토큰. 결합 칸 `cc-exp`·`name`·`street-address`·`bday-*` 포함). 그 종류의 칸이 있는 프레임만 남긴다. 출처가 불투명한 프레임(샌드박스·`data:`, `location.origin`이 `null`)은 물을 사이트가 없어 뺀다(팝업 제안에서도)
4. 카드는 탭 출처가 보안 출처(https, 또는 이 컴퓨터의 http: `localhost`·`*.localhost`·127.0.0.0/8·`[::1]`)가 아니면 `card_insecure`. 프레임도 보안 컨텍스트이고 출처가 보안 출처여야 한다. 신원은 http 페이지에도 넣는다(브라우저 자체 주소 자동 완성과 같다)
5. 탭과 다른 출처의 프레임이 `allow`에 없으면 값을 묻지 않고 `{confirm: 그 출처들}`로 답한다. 팝업이 사이트 이름을 보이고 사용자가 허용하면 `allow`를 붙여 다시 보낸다. `allow`는 찾은 프레임의 출처와 비교할 뿐이라 페이지에 없는 출처를 허용해도 아무것도 늘지 않는다
6. 그때서야 엔진에 `item_values{tokens: 대상 프레임 칸들의 저장 토큰 합집합}`. 탭 출처가 그대로인지 다시 보고(`page_changed`), 프레임마다 `documentIds`로 그 문서에 **그 프레임 칸의 값만** `itemFields('fill', 그 프레임의 출처, 값)`. 함수는 실행 직전 `location.origin`을 다시 확인한다. 넣은 칸이 하나도 없으면 `no_fields`

다른 출처 프레임(결제 대행사 등)은 그 출처의 호스트 권한이 있을 때만 닿는다(2단계 "모든 사이트" 권한). `activeTab`은 탭의 최상위 출처만 준다.

**칸 분류와 결합 칸** (`itemFields`, 페이지에 주입하는 독립 함수): 보이는 칸만(숨김·비활성·읽기 전용·아주 작은 칸 제외). 종류는 `autocomplete`가 먼저(로그인·일회용 코드 토큰이면 제외), 없으면 이름·id·placeholder·라벨·`aria-label`·`aria-labelledby`의 영어·한국어 낱말(낱말 경계로 본다: `ship-address`는 IP 주소가 아니고 "생년월일"은 월이 아니다). 넣을 때 결합 칸을 만든다: 유효기간 `MM/YY`·`MM / YYYY`·`MMYY`·`type=month`, 여러 칸으로 나눈 카드 번호, 월 이름·두 자리 연도 목록, 한·중·일 이름은 성 먼저 붙여 쓰기, 주소 줄 합치기(textarea는 줄바꿈), 생일 나누기, `<select>`는 값·글자·숫자로 고른다. 칸이 받지 않는 값은 넣은 것으로 세지 않는다. 시험: `e2e/fields-m10.spec.ts`.

**팝업**: 검색 아래 종류 필터(로그인·카드·신원·보안 메모·와이파이, 고른 종류를 다시 누르면 모두). 상세는 그 종류의 칸을 보이고 가린 칸은 하나씩 보기·복사(`entry.reveal_field`·`entry.copy_field`, 상세 자체에는 가린 칸 값이 없다). 카드·신원·메모·와이파이의 추가·수정은 패널에서("패널에서 수정"). 와이파이·메모는 페이지에 넣지 않는다.

**패널**: 새 항목에서 종류 고르기, 편집기는 그 종류의 칸(가린 칸, 월·연도, 브랜드·보안 방식 목록), 사이드바 "종류" 필터, 목록·미리보기의 목록 줄. 와이파이 QR(`WIFI:` 형식, 비밀번호 포함)은 미리보기에서 비밀번호 보기가 허용될 때만, 누른 뒤에 경고와 함께 보인다.

## 13. 파이어폭스판 확장 (M10)

코드: `packages/extension/build/firefox.mjs`(manifest·배경 페이지), `build/firefox-shim.js`, `build/build-firefox.mjs`(`npm run build`가 `dist-firefox/`도 만든다), 빌드 상수 `__HASKP_FIREFOX__`. 크롬판과 같은 소스다.

- **Manifest V2**(사용자 결정 "파이어폭스만 MV2 + 지속 배경 페이지"): MV3 manifest에서 만든다. `background: {page: background.html, persistent: true}`, `browser_action`, 호스트 권한은 `permissions`·`optional_permissions`에 합친다. `offscreen`·`webRequestAuthProvider` 권한과 페이지 스크립트만 쓰는 단축키(`redetect-fields`·`choose-credential-fields`)는 뺀다. CSP는 크롬판의 확장 페이지 CSP와 같다(I5). `browser_specific_settings.gecko`: id는 GUID(바꾸지 않는다. OAuth 주소가 여기서 나온다), `strict_min_version` 153.0(`scripting.executeScript`의 `documentIds`, M10 카드·신원 입력), 데이터 수집 없음
- **배경 페이지**: `firefox-shim.js` → `background.js`(크롬판 서비스워커와 같은 코드) → `<iframe src="offscreen.html">`(금고 엔진). 엔진은 크롬의 offscreen 문서처럼 처음부터 메모리에 있고 같은 런타임 메시지로 이야기한다(§5)
- **shim**: 모든 확장 페이지에서 먼저 돈다. 코드가 쓰는 프라미스 `chrome.*` 이름을 파이어폭스의 `browser.*`에 잇고, `action`은 `browserAction`으로
- **로그인**: `identity.launchWebAuthFlow`, 리디렉트 `https://<부가 기능 id 해시>.extensions.allizom.org/`, `client_id`는 그 출처(같은 호스트라 HA가 받는다). 호스트 권한 패턴은 포트를 받지 않아 `http://host/*`(크롬은 `http://host:8123/*`)
- **빠진 것**: 페이지 연동 전체(§6 — 칸 아이콘·계정 메뉴·저장 막대·TOTP 아이콘·페이지 생성기. 파이어폭스에 IntersectionObserver v2가 없어 메뉴 프레임의 클릭재킹 방지가 성립하지 않는다), HTTP 인증, 패스키(§10), 패스키 간편 잠금 해제(세션 PIN은 있다), 화면 잠금 시 잠금(파이어폭스의 `idle`에는 `locked`가 없다). 입력은 팝업·오른쪽 클릭 메뉴·단축키로 하고, 2단계 권한은 다른 출처 프레임에 카드·신원을 넣을 때만 쓴다
- **클립보드**: 엔진 프레임에서 `execCommand('copy')`가 성공이라고 답하고 아무것도 복사하지 않아, 파이어폭스판은 Clipboard API로 쓰고 지운다
- **시험**: `packages/extension/test/firefox.test.ts`(manifest 변환·shim·배경 페이지), `e2e/extension.firefox.ts` — Playwright가 파이어폭스에 확장을 올리지 못해 Node 내장 WebSocket으로 WebDriver BiDi(`webExtension.install`)를 직접 쓴다(`e2e/firefox/bidi.ts`, 새 패키지 없음). CI 작업 `extension-firefox`는 Playwright가 고정한 파이어폭스를 쓴다

## 14. 명령줄 도구 `haskp` (M10)

코드: `cli/haskp.py`(파이썬 3.10 이상, 표준 라이브러리만), 메시지 `cli/locales/<언어>.json`(10개 언어, 패널과 같은 용어). 저장소에서 바로 실행한다(`python3 cli/haskp.py help`). 사용자 결정: 복호화는 KeePassXC의 `keepassxc-cli`가 하고 이 도구에는 암호 코드가 없다(I7).

**연결**: HA 장기 액세스 토큰. `HASKP_TOKEN` 또는 `haskp login`이 쓰는 토큰 파일(나만 읽는 0600. 다른 사람이 읽을 수 있으면 거부). 주소는 `--server`·`HASKP_SERVER`·`login`이 저장한 값 순서. `http://`는 이 컴퓨터(localhost·루프백) 말고는 `--allow-http`(`HASKP_ALLOW_HTTP=1`)가 있어야 한다(토큰이 암호화 없이 간다). 사설 인증 기관은 `--cafile`. 리디렉션은 따라가지 않는다(urllib은 리디렉션 대상에도 `Authorization`을 보낸다). 올리기·만들기에는 `X-HASKP-Client: cli`와 `X-HASKP-SHA256`을 붙이고, 받은 파일은 `X-HASKP-SHA256`과 맞춰 본다.

| 명령 | 쓰는 것 |
|---|---|
| `info`, `vaults` | `GET /info`, `GET /vaults` |
| `pull 금고` | `GET /vaults/{id}/blob`(암호문 그대로 저장) |
| `backups 금고`, `backup-get 금고 리비전`, `restore 금고 리비전` | WS `vaults/backups`, `GET …/backups/{rev}/blob`, WS `vaults/restore_backup{client: cli}`(`features.restore_client`가 있을 때만 `client`) |
| `devices`, `revoke 브라우저`, `lock-all` | WS `devices/list`, `devices/revoke`, `lock_all` |
| keepassxc-cli 명령(`ls` `show` `add` `edit` `rm` `merge` `db-edit` 등), `open 금고` | 아래 흐름 |
| `db-create 이름`, `import XML 이름` | keepassxc-cli가 만든 새 파일 → `POST /vaults` |

WebSocket은 표준 라이브러리로 만든 최소 RFC 6455 클라이언트다(마스킹한 텍스트 프레임, ping에 pong, 인증 뒤 명령 하나에 답 하나).

HTTP와 WebSocket의 TCP 연결은 브라우저처럼 한다(Happy Eyeballs, RFC 8305): 이름이 풀린 주소들의 계열(IPv6·IPv4)을 번갈아 두고, 앞 주소가 실패하거나 250ms 안에 연결되지 않으면 다음 주소를 함께 시도해 먼저 연결된 것을 쓰고 나머지는 닫는다. 전체 제한 시간은 60초. 파이썬의 `socket.create_connection`은 주소를 하나씩 끝까지 기다려, 응답하지 않는 IPv6 주소(Windows + WSL의 `localhost`, 링크 로컬 주소가 붙은 `homeassistant.local`)가 있으면 요청마다 운영체제의 연결 제한 시간(Windows 21초)이 들었다.

**keepassxc-cli 흐름**
1. 금고를 받아(리비전 N) 나만 여는 임시 폴더에 `<이름>.kdbx`로 쓴다. 공유 금고(M9)는 거부(금고 키가 사람마다 봉해져 있다)
2. `keepassxc-cli <명령> <파일> [인수]`를 이 터미널에서 실행한다. 마스터 비밀번호·키 파일은 keepassxc-cli가 직접 묻는다
3. 파일이 바뀌었으면(SHA-256) `PUT …/blob`, `If-Match: "N"`. 마스터 키를 바꿨으면 `X-HASKP-Credentials-Changed: 1`: 한 번 실행하는 `db-edit`은 옵션(`-p`·`--set-password`·`--set-key-file`·`--unset-password`·`--unset-key-file`)으로 알아보고, `open` 세션은 끝날 때 묻는다
4. 412면 최신 리비전을 `<이름>.r<M>.kdbx`로 받아 `keepassxc-cli merge -s <최신> <내 파일>`(같은 잠금 옵션 `-k`·`--no-password`·`-y`를 붙인다)로 합치고 `If-Match: "M"`으로 다시 올린다. 합친 결과가 최신과 같으면 올리지 않는다. 세 번까지. 키 변경은 다르게: 한 번 실행한 `db-edit`이 키를 바꿨으면 합치지 않고 최신 파일에 같은 `db-edit`을 다시 한다. `open` 세션에서 키도 바꿨으면 `-s` 없이 합쳐(두 파일의 키를 따로 묻는다) 최신 리비전의 키가 남고, 그 사실과 다시 바꾸는 명령을 알린다
5. 올리지 못하면(병합 실패, 네트워크, 한도) 바뀐 파일을 설정 폴더 `kept/`에 암호문 그대로 남기고 `haskp merge 금고 <그 파일>`을 알려 준다(변경을 조용히 버리지 않는다). 임시 폴더는 끝나면 지운다

**설정 폴더**: `HASKP_CONFIG_DIR`, 없으면 `%APPDATA%\haskp`·`$XDG_CONFIG_HOME/haskp`(`~/.config/haskp`). `config.json`(주소·`allow_http`·`cafile`만), `token`(`HASKP_TOKEN_FILE`로 바꿀 수 있다), `kept/`. 언어는 `HASKP_LANG`, 그다음 `LC_ALL`·`LC_MESSAGES`·`LANG`·`LANGUAGE`, 시스템 언어, 영어. 출력에 토큰·비밀번호·금고 내용은 없다(keepassxc-cli 자신의 출력은 그대로 터미널에 간다).

시험: `tests/test_cli.py`(실제 통합과 HTTP·WebSocket, keepassxc-cli 대역 `tests/fake_keepassxc.py`, 실제 keepassxc-cli로 병합은 CI의 pytest 작업, 사설 인증 기관 HTTPS, 리디렉션 거부, 응답하지 않는 주소를 건너뛰는 연결, 10개 언어), CI 작업 "CLI on Python 3.10", 실제 HA는 `scripts/verify-dev-ha-cli.mjs`.
