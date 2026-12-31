# chemvis 프로젝트 검수 보고서

- **검수 대상**: `https://github.com/gybeom8008/chemvis` (`E:\Project\chemvis-review`)
- **검수 일자**: 2026-12-31
- **검수 방식**: 정적 코드 및 문서 검토

---

## 1. 총평

`chemvis`는 AI가 작성한 짧은 장면 대본을 원자·전자쌍 수준의 물리적/화학적 애니메이션으로 변환하는, 목표와 도메인 설계가 매우 뚜렷한 프로젝트다. 특히 "전자쌍을 하나의 실체로 유지하고, 원인과 결과로 움직인다"는 시각화 원칙(`CLAUDE.md`, `docs/plan/depiction.md`)과 이를 수치로 검증하는 전용 검사 도구(`tools/flicker.cjs`, `tools/cross.cjs`, `tools/pairs.cjs`), 그리고 서버로 대본을 전송하지 않는 `#z=`/`#s=` 프라이버시 친화 공유 구조가 강점이다.

반면 빠른 기능 확장 과정에서 핵심 파일 몇 개가 극단적으로 비대해졌고(`compile.ts` 약 531 KB), URL 해시 압축 해제 크기 제한, 이스케이프 헬퍼 중복·불완전성, 구문 강조 정규식 버그 등 몇 가지 안정성·보안·유지보수성 개선 지점이 확인됐다.

## 2. 검수 범위 및 한계

- **수행한 작업**: 저장소 구조, 설정(`package.json`, `tsconfig.json`, `.github/workflows/deploy.yml`, `index.html`), 주요 소스(`src/main.ts`, `src/share.ts`, `src/dsl/parser.ts`, `src/ui/viewer.ts`, `src/ui/player.ts`, `src/chem/elements.ts`, `src/chem/smiles.ts`, `src/chem/format.ts`, `src/engine/world.ts`, `src/engine/compile.ts`, `src/render/pairs.ts`, `src/render/stage.css`, `src/compare/compare.ts`), 문서(`README.md`, `CLAUDE.md`, `docs/plan/handover.md`, `docs/plan/chem-review-findings.md`) 정적 점검.
- **수행하지 못한 작업**: 현재 실행 환경 정책상 로컬 셸 명령(`client:run_command`)이 차단되어 `npm test`, `npm run build`, Playwright E2E, `flicker`/`cross`/`pairs` 실행 결과와 `git add`/`commit`/`push`는 직접 실행하지 못했다.

---

## 3. 핵심 강점

1. **일관된 도메인 철학과 설계 문서**
   - `CLAUDE.md`와 `docs/plan/handover.md`에 디자인 원칙, 좌표 흔들림 방지 규칙(`stableDomains`, `stableFreeAngle`), 남은 이슈, 되돌리는 방법까지 명확히 정리되어 있다.
2. **시각화 품질을 수치로 검증하는 자동화 체계**
   - 단순 스냅샷에 의존하지 않고 `flicker`, `cross`, `pairs` 스크립트와 GitHub Actions(`deploy.yml`)의 Firefox·Chromium E2E 테스트로 배포 전 품질을 확인한다.
3. **엄격한 타입 설정과 깔끔한 코드 위생**
   - `tsconfig.json`에 `strict: true`, `noUnusedLocals: true`, `noFallthroughCasesInSwitch: true`가 활성화되어 있다.
   - `src/` 전체 검색 결과 `TODO`/`FIXME`/`HACK`/`XXX` 주석이나 `// @ts-ignore`, `as any` 우회가 발견되지 않았다.
4. **프라이버시를 지키는 무서버 공유 구조**
   - 대본을 URL Fragment(`#z=`, `#s=`)로만 전달해 브라우저가 서버로 대본 내용을 보내지 않는다.
5. **화학 표기 조판 분리**
   - 엔진·대본은 평문(`H3O+`, `CO32-`)을 유지하고 `src/chem/format.ts`의 `prettyText`/`prettyFormula`로 표시 시점에만 위·아래첨자로 조판하는 구조가 깔끔하다.

---

## 4. 발견 사항

### [높음] 4.1 핵심 파일 비대화 (유지보수성·리뷰 비용)

| 파일 | 크기 |
|---|---:|
| `src/engine/compile.ts` | 530,699 bytes (~531 KB) |
| `src/render/pairs.ts` | 180,248 bytes (~180 KB) |
| `src/render/view.ts` | 153,500 bytes (~154 KB) |

- **문제**: 대본 컴파일, 명령별 처리, 배치, 검산, 물리 계산 연결이 `compile.ts` 한 파일에 집중되어 있어 변경 시 영향 범위를 파악하기 어렵고 병렬 작업이나 단위 테스트 격리도 불리하다.
- **권고**:
  - `src/engine/compile.ts` → 명령별 핸들러(`src/engine/commands/*.ts`), 세계 상태 검증(`worldErrors`), 화학 검산 로직 등으로 단계적 분리.
  - `src/render/pairs.ts` → 좌표 안정화(`domainsOf`, `stableDomains`, `stableFreeAngle`), 전자쌍 경로/기하 계산, SVG 출력 모듈로 분리.

### [중간] 4.2 URL 해시 압축 해제 크기 제한 부재 (DoS/메모리 위험)

- **위치**: `src/share.ts:22-40` (`pipe`, `decodeHash`)
- **문제**: `#z=` 링크를 열 때 `DecompressionStream('deflate-raw')` 결과를 크기 제한 없이 `new Response(...).arrayBuffer()`로 메모리에 모두 적재한다. 악의적으로 압축률이 극도로 높은 데이터(zip bomb)가 담긴 링크를 열면 브라우저 탭이 멈추거나 비정상 종료될 수 있다.
- **권고**: `ReadableStream` 리더로 청크를 읽으면서 누적 바이트가 상한(예: 256 KB ~ 1 MB)을 넘으면 즉시 `reader.cancel()`하고 오류를 던지도록 수정한다.

### [중간] 4.3 `esc()` 헬퍼 5중 중복 및 따옴표 이스케이프 누락 (잠재적 XSS / Defense-in-Depth)

- **위치**:
  - `src/main.ts:15` (`&`, `<`, `>`만 이스케이프)
  - `src/ui/viewer.ts:47` (`&`, `<`, `>`만 이스케이프)
  - `src/render/view.ts:37` (`&`, `<`, `>`만 이스케이프)
  - `src/ui/legend.ts:230` (`&`, `<`, `>`만 이스케이프)
  - `src/stage/stages.ts:92` (`&`, `<`만 이스케이프 — **`>` 누락**)
- **영향**: `src/ui/viewer.ts:306`처럼 `title="${...}"` 속성 컨텍스트에 `esc()` 결과가 들어간다. 현재는 `src/dsl/parser.ts`가 따옴표(`"`, `“`, `”`)를 토큰화 과정에서 제거해 `step.text`에 `"`가 그대로 들어갈 수 없으므로 즉시 악용 가능한 XSS는 아니지만, 향후 파서가 따옴표 이스케이프(`\"`)를 지원하거나 `esc()`를 다른 속성/데이터에 재사용할 경우 속성 탈출 XSS로 이어질 수 있다.
- **권고**: 공용 유틸(`src/util/html.ts` 등)에 `esc()`를 하나로 통합하고 `&`, `<`, `>`, `"`, `'` 다섯 문자를 모두 이스케이프한다.

### [중간] 4.4 대본 구문 강조 정규식 버그

- **위치**: `src/main.ts:130-138` (`highlight`)
- **문제**:
  ```ts
  const rest = esc(m[3])
    .replace(/"([^"]*)"/g, '<span class="s">"$1"</span>')
    .replace(/(#.*)$/, '<span class="c">$1</span>');
  ```
  - 문자열 리터럴 안에 `#`가 포함되거나, SMILES 삼중 결합(`C#N` 등, `src/dsl/parser.ts:52`에서 의도적으로 주석으로 보지 않고 허용함)이 포함된 줄에서 두 번째 정규식 `/(#.*)$/`가 `<span class="s">...</span>` 내부나 SMILES 문자열 일부를 잘라 주석 `<span class="c">`로 감싸 버린다. 결과적으로 태그 중첩이 깨지고 표시 색상이 틀어진다.
- **권고**: 문자열과 주석을 한 번의 정규식 또는 `tokenize`와 동일한 상태 기반 스캐너로 처리해 공백 뒤(단어 시작)의 `#`만 주석으로 강조한다.

### [중간] 4.5 외부 리소스 무결성(SRI) 및 CSP 미설정

- **위치**: `index.html:9-14`
- **문제**: `cdn.jsdelivr.net`에서 Pretendard CSS를 로드하지만 `integrity`/`crossorigin` SRI 검증이 없고, `<meta http-equiv="Content-Security-Policy">`도 없다.
- **권고**: 정적 폰트 CSS에는 가능한 경우 SRI를 부여하고, 앱 동작(인라인 data SVG 파비콘, Google Fonts, jsDelivr)에 맞춘 최소 권한 CSP 정책 추가를 검토한다.

### [낮음] 4.6 파서·SMILES 경계 케이스

- **위치**: `src/dsl/parser.ts:54-70`
  - 문자열 여는/닫는 따옴표로는 `"`, `“`, `”`를 모두 허용하지만, 일반 단어 분리 루프(`line 70`)는 `"`에서만 멈춘다. 단어 뒤에 공백 없이 `“`/`”`가 붙으면 한 단어로 합쳐질 수 있다.
- **위치**: `src/chem/smiles.ts:189, 207-244`
  - `kekulize()`는 단순화된 백트래킹 매칭을 사용하며, 일부 방향족 헤테로고리/축합고리 조합에서는 `need` 판정 조건(`deg + h <= 3` 등)이 충분하지 않아 사용자가 직접 `=`를 적어야 하는 오류가 날 수 있다. 안내 메시지가 명확하다는 점은 좋다.

### [낮음] 4.7 다크 모드 배경 색 고정 (기존 인지 이슈)

- **위치**: `src/render/stage.css:446`
- **내용**: `svg[data-look='glow']`에서 `--water`, `--water-line`, `--crowd` 등 배경 색을 밝은 값으로 고정해 두어 다크 모드 환경에서도 무대 배경이 밝게 남는다(`docs/plan/handover.md`에도 남은 일로 기록됨).

### [낮음] 4.8 화학 설명 검토 반영 대기 (기존 인지 이슈)

- **위치**: `docs/plan/chem-review-findings.md`, `docs/plan/handover.md`
- **내용**: 기존 화학 검토에서 도출된 46건(틀림 16, 오해 소지 25, 다듬기 5)의 수정본이 `chem-text` 브랜치에만 있고 GitHub `main`에 아직 병합되지 않은 상태로 기록되어 있다. 교육용 도구 특성상 우선 반영을 권고한다.

---

## 5. 개선 권고 로드맵

1. **단기 (바로 수정 가능, 리스크 낮음)**
   - `esc()` 공용화 및 따옴표·`>` 이스케이프 보완 (`main.ts`, `viewer.ts`, `view.ts`, `legend.ts`, `stages.ts`)
   - `src/share.ts` `decodeHash` 압축 해제 바이트 상한 추가
   - `src/main.ts` `highlight()`의 `#` 주석 정규식 수정 (SMILES `C#N` 및 따옴표 내 `#` 보존)
   - `chem-text` 브랜치의 화학 설명 수정분 검토 및 `main` 반영
2. **중기**
   - `index.html` SRI / CSP 적용 검토
   - `src/dsl/parser.ts` 굽은 따옴표(`“`, `”`) 경계 처리 일관화
   - `src/render/stage.css` 다크 모드 배경 변수 분리
3. **장기**
   - `src/engine/compile.ts`, `src/render/pairs.ts`, `src/render/view.ts`의 책임별 모듈 분할 (기존 단위 테스트·`flicker`/`cross`/`pairs`를 안전망으로 활용)

---

## 6. 참고: 로컬에서 검증 및 Git 반영 명령

현재 환경에서 셸 명령 실행이 차단되어 `Review.md`만 파일로 저장했다. 아래 명령을 직접 실행해 기존 테스트 확인 후 저장소에 올리면 된다.

```bash
cd E:\Project\chemvis-review
git add Review.md
git commit -m "docs: add project review report (Review.md)"
git push origin main
```
