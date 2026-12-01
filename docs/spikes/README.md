# M0 기술 검증(스파이크) 요약

2026-12-01 기준. 각 문서에 확인한 것, 결과, 재현 방법, 대체안, 사용자 확인 절차가 있다.

| # | 주제 | 결과 | 남은 사용자 확인 |
|---|---|---|---|
| [S1](S1.md) | kdbxweb + hash-wasm Argon2id, KDBX 4, demo.kdbx | 통과(양방향, CI 포함) | 없음(선택: KeePassXC GUI로 열어 보기) |
| [S2](S2.md) | HA 패널 안 샌드박스 단일 파일 프레임 | 통과(29/29). M1에서 실제 패널로 대체 | 실제 크롬에서 다운로드·인쇄, 가능하면 HTTPS |
| [S3](S3.md) | MV3 offscreen 금고 엔진 | 통과. M2에서 실제 확장으로 대체 | 실제 크롬에서 워커 유휴 종료 후 상태 유지([MANUAL_CHECKS.md](../MANUAL_CHECKS.md) 9번) |
| [S4](S4.md) | 확장 → HA OAuth, 갱신, WebSocket | 통과. M2에서 실제 확장으로 대체(실제 HA 2026.11.3 13/13) | 실제 크롬 + 사용자 HA(MFA 포함) 로그인([MANUAL_CHECKS.md](../MANUAL_CHECKS.md) 2–4번) |
| [S5](S5.md) | LAN HTTP/HTTPS, 호스트 권한 | 통과(HTTP) | HTTPS 주소와 LAN 주소([MANUAL_CHECKS.md](../MANUAL_CHECKS.md) 16번) |
| [S6](S6.md) | 동시 편집 병합 | 통과(보완 2건) | — |

실패한 스파이크는 없어서 PLAN §6의 "실패 시" 대체안은 하나도 적용하지 않았다.

CI(GitHub Actions, https://github.com/redchupa/ha-secure-keypass/actions): 첫 푸시에서 hassfest · HACS Action · Python(ruff, pytest) · JavaScript(감사, 린트, 테스트, 빌드, KeePassXC 상호 운용) 모두 통과.

## 결정 (2026-12-01, 사용자가 결정을 위임)

1. **최소 HA 버전(부록 A-8)**: **2026.10.0**. 확장이 항상 PKCE를 보내고(S4), 단위 테스트 하네스가 2026.10.4를 고정한다. `hacs.json`에 반영.
2. **의존성 허용 목록(부록 C)**: `@types/chrome`·`@types/node`는 승인(타입 정의만). `typescript-eslint`는 채택하지 않는다 — 8.74가 TypeScript `<6.1`만 지원해 TS 7과 맞지 않는다. 같은 위험은 `tsc` 엄격 옵션과 소스 검사 테스트(I5·I9)로 막는다.
3. **S6 충돌 처리(부록 A-9)**: 항목 단위 last-writer-wins + 히스토리 보존 + "Sync conflicts" 그룹 + 알림으로 확정. 대체안 UI는 만들지 않는다.

## 함께 발견한 것

- kdbxweb 2.1.1 → `@xmldom/xmldom` 0.7.13(높음 등급 권고). `overrides`로 0.8.15 고정, 브라우저 번들에서는 제외(S1).
- HA 2026.11: `http:` YAML 폐기 예정, UI에서 설정하고 5분 안에 확인하지 않으면 자동 복원·재시작(S2).
- HA 2026.11: hassfest가 `packages/hassfest` 패키지로 분리됨(로컬 실행법은 docs/DEVELOPMENT.md).
- `pytest-homeassistant-custom-component` 최신(0.13.375)은 HA 2026.10.4를 고정한다. 단위 테스트는 2026.10.4, 실제 로드·스파이크는 2026.11.3으로 확인했다.
- WebSocket은 호스트 권한 없이도 연결된다. 보안 경계는 HA 토큰이다(S5).

## M2 이후

M2에서 스파이크용 확장 화면과 스크립트(`scripts/spike-s3.mjs`, `scripts/spike-s4-s5.mjs`)를 실제 확장프로그램으로 대체했다(스파이크 코드는 커밋 `f6713bf`까지 남아 있다). 같은 확인은 이제 다음이 한다.

- 자동: `npm run e2e`의 `e2e/extension.spec.ts`(가짜 HA, OAuth + PKCE, offscreen 엔진, 입력, 동기화, 오프라인 캐시, 해지)
- 실제 HA: `npm run verify:ha-extension`(HA 2026.11.3, 13개 점검: HA 로그인 화면, 기기 등록이 리프레시 토큰에 묶임, 입력, 저장, 실시간 이벤트, 해지 후 로그아웃). `HASKP_HA_URL`에 LAN 주소를 주면 S5의 LAN 경로도 같은 절차로 본다
- 사람: [../MANUAL_CHECKS.md](../MANUAL_CHECKS.md)

M2에서 알게 된 것: offscreen 문서에는 `chrome.runtime`의 메시지 기능만 있다(`getURL`, `getManifest`를 부르면 스크립트가 멈춘다). 막 만든 offscreen 문서는 리스너를 등록하기 전에 메시지를 받을 수 있어, 서비스워커가 응답이 올 때까지 짧게 다시 보낸다.
