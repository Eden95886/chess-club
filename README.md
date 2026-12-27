# 체스 클럽 — AI와 두는 한 판

브라우저 안에서만 도는 체스 게임입니다. **당신 대 클럽 엔진** 한 판을 위해 만들었고, 화면은 짙은 소나무빛 테이블 위에 놓인 *동아리 대국 카드* — 기물 도해를 실은 신문 지면과 아래가 뜯기는 기록지 — 를 닮았습니다.

- 외부 서버·CDN·추적 없음. 엔진·기물 그림·글꼴까지 전부 이 저장소 안에 있습니다.
- 엔진은 순수 자바스크립트 알파-베타 탐색 + 선형 평가 함수(`js/ai.js`). Web Worker에서 돌고, `index.html`을 파일로 바로 열면(file://) 메인 스레드로 자동 전환됩니다.
- 대국과 오프닝 기억은 브라우저 `localStorage`에만 남습니다.

**바로 플레이:** <https://eden95886.github.io/chess-club/>

## 바로 시작하기

1. 위 주소로 접속하거나, `index.html`을 두 번 클릭 — 설치 없이 바로 동작합니다.
2. 또는 로컬 서버:

```bash
node server.mjs          # 기본 포트 5173 → http://localhost:5173/
node server.mjs 5873     # 포트 지정
npm start                # 위와 같음
```

테스트와 튜닝 도구는 Node 18 이상이 필요합니다(개발용 의존성: `playwright-core`).

## 노는 법

- **두기**: 기물 클릭/탭 → 목적 칸 클릭/탭, 또는 끌어서 놓기.
- **키보드**: Tab/화살표로 칸 이동, Enter로 선택·이동, Esc로 취소. 승격 선택기는 포커스가 자동으로 들어갑니다.
- **새 판**: 게임 방식(사람 대 AI / AI 대 AI), 색(백/흑), 상대(초급·중급·고급)를 고릅니다. 새 판을 시작하면 지금 두던 판은 저장되지 않습니다.
- **되돌리기**: 당신의 마지막 수까지 되돌립니다(엔진 수 포함). 끝난 판을 되돌리면 승패와 레퍼토리 기억도 함께 되돌아갑니다.
- **기권**: 두 번 눌러 확인(3.6초 안에 누르지 않으면 저절로 풀립니다).
- **소리**: WebAudio로 직접 합성(오디오 파일 없음). 버튼으로 끄면 저장됩니다.

### AI 대 AI 관전

`새 판` 대화상자에서 **AI 대 AI**를 고르면 백 엔진과 흑 엔진의 수준을 각각 정해 두 엔진이 서로 둡니다. 판은 백이 아래, 흑이 위(고정)이고 기물은 잠깁니다.

- 기록지 위 조작줄: **일시정지/계속**, **한 수**(일시정지 중에만, 한 번 누를 때 정확히 한 수), 속도 **바로(0ms)·보통(0.7초)·느리게(1.6초)** — 수 사이의 쉼 간격입니다.
- 상태줄·레일·기록지 머리말이 `백 엔진이 생각 중` / `관전을 멈췄습니다` / `백 엔진 차례`, `관전 · 백 중급 · 흑 초급`처럼 어느 엔진 차례인지 보여 줍니다. 형세 막대·기보·그림 캡션·결과 도장(`백 승리`/`흑 승리`, `체크메이트`)은 그대로 동작합니다.
- 관전은 **저장되지 않고 레퍼토리 기억에도 남지 않으며**, 오프닝 기억 보정도 적용하지 않습니다. 사람이 두던 판은 그대로 보관되어 새로고침하면 그 판으로 돌아옵니다. 되돌리기·기권 버튼은 숨겨집니다.
- 결과 화면의 `다시 두기`는 같은 엔진 수준으로 관전을 다시 시작합니다. 사람 대 AI로 돌아가려면 `새 판`에서 방식을 바꿉니다.
- 수준을 고르는 선택값과 속도는 사람 대 AI 설정과 함께 `chess-club:v1`에 보관됩니다(관전 기보 자체는 저장하지 않음).

### 상대 수준

| 수준 | 탐색 | 성격 |
| --- | --- | --- |
| 초급 `rookie` | 깊이 2, 0.2초 | 가끔 실수합니다 (후보 수 중 하나를 무작위로) |
| 중급 `member` | 최대 깊이 7, 0.45초 | 만만치 않습니다 (루트 노이즈 ±16cp로 두는 수가 조금씩 달라집니다) |
| 고급 `master` | 최대 깊이 24, 1.5초 | 수 읽기가 깊습니다 (보통 9~11수, 노이즈 0으로 결정적) |

평가 함수: 기물 가치(mg/eg) + 기물별 PST + 패스폰·비숍 페어·룩 오픈/세미오픈 파일·더블 폰·고립 폰·템포. 탐색: 반복 심화 PVS, 트랜스포지션 테이블(2¹⁷), 널 무브, LMR, 킬러/히스토리, 정적 탐색(quiescence).

## 오프닝 레퍼토리 기억 (`js/repertoire.js`)

엔진은 게임을 '학습'하지 않습니다 — 탐색과 평가 함수는 고정입니다. 대신 **오프닝에서의 습관**만 기억합니다. 기록지의 **레퍼토리** 칸이 그 장부입니다.

- **쌓이는 것**: 끝까지 둔 판(체크메이트·무승부·기권)이 끝나면
  - 첫 6수(12플라이) 안에서 엔진이 둔 수마다 `이전 수들|엔진 수` 라인 전적(엔진 기준 승/무/패)을,
  - 당신의 첫 수를 오프닝별 전적(그 오프닝에서 엔진이 거둔 승/무/패)으로 셉니다.
  - 수준별로 따로 쌓입니다. 12플라이 밖에서 끝난 판은 아무것도 쓰지 않습니다.
- **쓰이는 곳**: 다음 대국에서 같은 라인이 다시 나오면 엔진의 루트 수 평가에 보정치를 더합니다.
  `보정 = clamp(18×승 + 5×무 − 45×패, −60, +24)` cp. 체크메이트 점수에는 절대 적용되지 않습니다.
- **보이는 것**: 자주 쓴 첫 수 상위 3개(1. e4 / 1... e5), 횟수(×N), 그때 엔진의 전적(1승 2패 — 패배가 있으면 주홍 잉크). 보정이 실제로 수를 고르는 데 쓰이면 아래 한 줄에 `기억 반영 — d4 (+24)`처럼 공개합니다.
- **지우기·되돌리기**: `기억 지우기`를 두 번 누르면 모든 수준의 기억이 지워집니다. 끝난 판을 무르면 그 판이 남긴 기억만 정확히 되돌립니다.
- **저장 위치**: `localStorage['chess-club:repertoire:v1']` (진행 중인 판은 `localStorage['chess-club:v1']`). 서버로 나가는 데이터는 없습니다.
- **한계 솔직히**: 표본이 적으면 보정이 우연에 흔들립니다. 중급 수준은 루트 노이즈(±16cp)가 +24 보정을 덮을 수 있고, 고급 수준은 탐색이 깊어 ±24cp가 수를 바꾸지 못할 때가 많습니다. 그래서 '학습'이 아니라 '기억'이라고 부릅니다.

## 평가 가중치 자기대국 튜닝 (`tools/`)

브라우저 밖에서만 돌리는 **오프라인 개발 도구**입니다. 게임 중에 브라우저가 학습하는 것이 아니라, 고정된 가중치 파일을 만들어 두는 과정입니다.

```bash
npm run tune -- --games 960 --val-games 96 --depth 3 --workers 8
# 또는: node tools/tune.mjs ...
# 실제 적용까지: ... --apply
```

**파이프라인**

1. 시드로 오프닝을 결정론적으로 생성(2~4수, 폰·나이트 위주의 합법 수).
2. 기본 가중치로 양쪽을 두게 한 자기대국을 고정 깊이(마스터 레벨 = 루트 노이즈 0)로 진행. 종료: 체크메이트·스테일메이트·50수·기물 부족·같은 국면 세 번 반복, 최대 120수에서 평가 |x| ≥ 150cp면 승패 판정, 아니면 무승부.
3. 조용한 국면(체크 아님, 직전 수가 잡기·승격 아님)에서 특징 45개(`AI.extractFeatures`)와 최종 결과(백 기준 1/0.5/0)를 수집.
4. **Texel 방식 로지스틱 회귀**: `p(백이 이길 기대) = sigmoid(ln(10)/400 · w·x)`가 게임 결과를 잘 맞추도록 45개 가중치를 학습. Newton(IRLS) 반복 + 기본값 쪽 릿지 정규화(λ=20) + `ai.js`의 허용 범위 clamp, 매 반복 검증 로그손실이 가장 낮은 가중치 채택(`tools/texel.mjs`).
5. 학습에 쓰지 않은 검증 오프닝에서 로그손실·MSE 비교, 이어서 **튜닝 vs 기본** 매치(같은 오프닝을 색을 바꿔 두 판씩, 고정 깊이)로 점수율과 Elo 추정(95% 구간 포함).
6. 결과를 `tools/out/{weights.json, eval-weights.js, report.json}`과 `docs/tuning-report.md`에 기록. `--apply`를 붙이면 `js/eval-weights.js`(기본값일 때는 빈 자리표시자)를 튜닝 값으로 덮어씁니다. `index.html`과 `js/worker.js`는 `js/ai.js`보다 먼저 이 파일을 읽습니다.

**이 저장소에서 실제로 돌려 본 결과** (`docs/tuning-report.md`):

- 자기대국 960판(학습) + 96판(검증), 깊이 3, 8워커, 약 84초. 샘플 58,744 / 5,822개
- 검증 로그손실 0.68004 → 0.67220 (개선), MSE 0.0872 → 0.0851
- 검증 매치: 46승 117무 29패, 점수율 54.4%, 추정 Elo +31 (95% CI −18 … +81)
- → 신뢰구간이 0을 포함하므로 **적용하지 않았습니다.** 엔진은 기본 가중치를 씁니다. 표본을 늘리거나 여러 시드로 반복해 안정적으로 이득이 확인되면 `--apply`로 반영하세요.

**알아둘 점**

- 저깊이 자기대국의 무승부·반복이 많아(위 실행의 약 60%) 가중치가 전반적으로 작아지는 경향이 있습니다. 정규화(λ)와 게임 수를 바꿔 보며 검증 세트로 판단해야 합니다.
- 고정 깊이 탐색은 `js/ai.js`의 `ttFlag.fill(0)`으로 매 탐색 결정론적입니다. `tests/tuning.test.mjs`가 오프닝 생성, 자기대국 결정론, 샘플 정합성, 회귀 학습, 매치 색 교환 대칭을 검사합니다.
- `--seed`, `--games`, `--val-games`, `--depth`, `--match-depth`, `--lambda`, `--max-iter`, `--max-plies`, `--adjudicate`, `--min-sample-ply`, `--sample-every`, `--out`, `--report` 옵션을 지원합니다.

## NNUE 평가 신경망 실험 (`training/`, `js/nnue.js`)

손평가(45개 파라미터)를 **학습된 신경망 평가 함수**로 바꿔 보는 실험입니다. 탐색(알파-베타, TT, LMR, 정지 탐색)은 그대로 두고 잎 노드의 `evaluate()`만 교체합니다. `js/ai.js`는 `AI.setNNUE(nnue)`로 평가기를 붙일 수 있고, 붙이지 않으면 기존 손평가를 씁니다.

**중요: 현재 기본 엔진에는 NNUE를 탑재하지 않았습니다.** `index.html`과 `js/worker.js`는 `js/nnue.js`·가중치 파일을 읽지 않으며, 브라우저에서 노는 체스는 예전과 같은 손평가 엔진입니다. 아래는 오프라인 실험 파이프라인과 결과 기록입니다(`docs/nnue-report.md`).

**구조 (HalfKP + clipped ReLU MLP)**

- 특징: 자기 왕 칸(64) × 기물 종류·색(10, 킹 제외) × 그 기물 칸(64) = **40,960개/관점**, 국면마다 활성 특징 ≤30개. 두 관점(백 왕 기준·흑 왕 기준)의 임베딩 합을 이어 붙이고 **수 둘 차례 관점을 앞에** 둬서 출력이 stm 관점 cp가 됩니다.
- 망: 임베딩 2×H → `2H → h1 → h2 → 1` (각 은닉층 clamp(0,1)). 출력 gain 400. 내보낼 때 임베딩은 int16(단일 스케일), MLP는 float32(마지막 층에 gain을 접어 넣음)로 양자화해 base64 JSON/JS로 저장합니다. `js/nnue.js`가 그대로 추론하며, Python numpy 재구현과 **10개 FEN에서 ≤1cp 일치**를 테스트로 확인합니다.
- **잔차(residual) 모드**: `--residual`이면 망은 손평가를 대신하지 않고 `손평가 + 망 출력`으로 합쳐집니다. 마지막 층을 0으로 초기화해 학습 시작점이 정확히 기존 엔진입니다. 마지막 층 가중치에는 이 합산을 위한 표시(`residual: true`)가 들어갑니다.

**명령**

```bash
# 1) 자기대국 데이터 (128바이트 레코드: stm, 결과, 손평가, 특징 ID 30+30, 깊이 4 탐색 점수)
npm run nnue:gen -- --games 12000 --val-games 640 --depth 4 --workers 15 --seed 20261228 --out training/data-v2
npm run nnue:gen -- --games 4000 --val-games 0 --depth 4 --workers 15 --seed 20261229 --handicap 1 --out training/data-handicap

# 2) 학습 (PyTorch CPU). --target blend = 0.75·탐색점수 + 0.10·손평가 + 0.15·결과
npm run nnue:train -- --train training/data-v2/train.bin,training/data-handicap/train.bin --val training/data-v2/val.bin \
  --target blend --residual --hidden 32 --epochs 16 --lr 1e-3 --out training/out-residual
node training/parity-classic.mjs      # 잔차 패리티용 손평가 값 (training/parity_classic.json)

# 3) 강도 벤치 (같은 깊이 4, 오프닝 120개 × 색 바꿔 2판 = 240판, 마스터 고정 깊이)
npm run nnue:bench -- --openings 120 --depth 4 --workers 14 --model training/out-residual/nnue-model.json \
  --out training/out-residual/bench.json
```

(`--install`을 붙이면 결과 JS를 `js/nnue-weights.js`로 복사하지만, 기본 페이지는 그 파일을 읽지 않습니다. 브라우저에서 시험하려면 `index.html`에 `js/nnue-weights.js`·`js/nnue.js` 스크립트를 `js/ai.js`보다 먼저 넣으면 됩니다.)

**실제로 돌려 본 실험 (자세한 표는 `docs/nnue-report.md`)**

| # | 데이터 / 목표 | 검증 지표 | 실전 벤치 (240판) |
| --- | --- | --- | --- |
| 1 | 자기대국 3,600판, 결과 라벨, 32H | 결과 로그손실 0.638 (손평가 0.579) | 1승 1무 238패 |
| 2 | 12,000판, 깊이 4 탐색 점수, 32H | 교사 로그손실 0.6128 (0.6049), 탐색 RMSE 228cp (214) | 2승 2무 236패 |
| 3 | 위 + 핸디캡 4,000판, 32H | 탐색 RMSE 217cp | 1승 7무 232패 (Elo ≈ −688) |
| 4 | 손평가 증류(clone), 32H / 128H | 손평가 RMSE 157cp / 150cp | 128H: 2승 10무 228패 (Elo ≈ −609) |
| 5 | **잔차 NNUE**, 위 데이터+핸디캡, 32H, blend | 결과 로그손실 **0.5239** (0.5784), 탐색 RMSE **152cp** (214) | **38승 66무 136패, 29.6%, Elo −151 (95% CI −202 … −105)** |

- 정적 지표는 5번(잔차)이 손평가보다 확실히 좋아졌고(결과 예측·탐색 교사 점수 모두), 기물 가산성도 정상입니다(여분 룩 ±560cp, 퀸 +860cp). 그런데도 실제 맞대결은 집니다.
- 추정 원인: (1) 학습 표본이 조용한 국면만 포함해 정지 탐색의 잡기 후 국면에서 망 보정이 크게 틀리고, (2) 탐색 점수를 따라 하면서 깊이 4 탐색을 정적 평가에 이중 반영하는 경향, (3) 잔차 망 평가가 손평가보다 약 4배 느려(1.5초에 깊이 9 → 8) 시간 제한 탐색에서 더 불리합니다.
- 그래서 **가중치를 기본 엔진에 적용하지 않았습니다.** 벤치 신뢰구간 상한이 0 미만(명확히 열세)이므로, "유의하게 이기면 적용" 기준에 따라 기각했습니다. 파이프라인·어댑터·테스트는 재현 가능한 실험 기록으로 남겨 두었습니다.
- 해 볼 만한 다음 단계: 전술 국면(잡기·체크 직후)까지 포함한 대규모 표본, 더 강한 교사(더 깊은 탐색 또는 외부 엔진 평가), 특징 증분 누적 + SIMD/WebGPU 최적화, 또는 손평가 특징을 입력에 남기는 하이브리드.

## 저장소 구조

```
index.html            한 페이지 마크업 (판·기록지·다이얼로그·레퍼토리 장부)
css/style.css         디자인 토큰과 모든 컴포넌트 스타일
css/fonts.css         생성 파일: woff2 부분집합을 data URI로 내장
assets/fonts/         woff2 부분집합(Chess Club Sans KR / Chess Club Mono / Gasoek One)과 OFL 라이선스 3종
js/core.js            0x88 체스 규칙·FEN·SAN·UCI·perft (UMD)
js/ai.js              평가 함수(가중치 45개)·알파-베타 탐색·오프닝 보정 훅·NNUE 훅(setNNUE)
js/eval-weights.js    (선택) 튜닝 가중치. 기본값일 때는 빈 자리표시자
js/nnue.js            HalfKP NNUE 추론 어댑터 (기본 페이지는 로드하지 않음)
js/repertoire.js      오프닝 기억 장부 (기록·되돌리기·보정치·요약)
js/worker.js          엔진 Web Worker
js/pieces.js          기물·아이콘 SVG 스프라이트
js/app.js             UI 상태·입력·렌더링·저장·소리
server.mjs            의존성 없는 로컬 정적 서버
tools/build-fonts.py  글꼴 부분집합 + css/fonts.css 생성
tools/tune.mjs        자기대국 튜닝 CLI (오프라인)
tools/tune-worker.mjs 자기대국·매치 워커 (worker_threads)
tools/texel.mjs       로지스틱 회귀(IRLS) 수학
tools/out/            튜닝 결과물 (weights.json, eval-weights.js, report.json)
training/gen-data.mjs · gen-worker.mjs  NNUE 자기대국 데이터 생성 (128B 레코드, 핸디캡 옵션)
training/train_nnue.py NNUE 학습 (PyTorch CPU, 결과/탐색점수/손평가/blend, 잔차 모드, 패리티 내보내기)
training/bench.mjs · bench-worker.mjs  NNUE vs 손평가 고정 깊이 매치·Elo 추정
training/parity-classic.mjs 패리티 FEN의 손평가 값 덤프 (잔차 내보내기용)
training/data, data-v2, data-handicap  생성된 학습 데이터 (*.bin, 재생성 가능)
training/out-residual/ 잔차 NNUE 모델·가중치·패리티·벤치 (최종 실험, 미적용)
docs/tuning-report.md 생성된 튜닝 리포트
docs/nnue-report.md   NNUE 실험 기록과 판정 (미적용)
DESIGN.md             디자인 결정과 Slop 감사 기록
LICENSE               MIT 라이선스 (코드·문서)
THIRD_PARTY_NOTICES.md  글꼴 라이선스 안내
tests/                perft, ai, repertoire, tuning, nnue, ui 테스트
```

## 테스트

```bash
npm test            # perft + ai + repertoire + tuning + nnue (Node)
npm run test:ui     # 실제 브라우저(Chrome 또는 Edge)로 UI 80개 항목 검사
```

- `tests/perft.test.js` — 시작 국면·kiwipete 등 16개 perft 케이스
- `tests/ai.test.js` — 메이트 탐색, 평가 가중치/특징 일치, 오프닝 보정, 자기대국, 되돌리기(unmake) 무결성 등
- `tests/repertoire.test.js` — 기록·되돌리기·보정치·정규화·요약
- `tests/tuning.test.mjs` — 오프닝 생성 결정론, 자기대국·매치 규칙, Texel 회귀
- `tests/nnue.test.js` — HalfKP 특징 ID, 양자화 가중치 로드, Python↔JS 패리티(≤2cp), 평가 상식(여분 룩·퀸), 잔차 합산·`setNNUE` 위임·메이트 탐색·자동 부착, 5000회 평가 속도 (대상: `training/out-residual/`)
- `tests/ui.test.mjs` — `playwright-core`로 시스템 Chrome/Edge를 띄워 레이아웃(1440×900·375·320), 선택·힌트·드래그·키보드, 승격(터치 이중 처리 포함), 장군/체크메이트, 기권/되돌리기, 새 판, 저장/복원, `file://` 폴백, 레퍼토리(K1–K8), AI 대 AI 관전(L1–L10: 대화상자 전환, 자동 진행, 일시정지·한 수·속도, 모바일/데스크톱 배치, 결과 도장, 미저장·새로고침 복원), 콘솔 오류 없음까지 확인. 브라우저가 없으면 건너뜁니다.

PowerShell에서 한글 로그가 깨져 보이면 출력을 파일로 넘겨 읽으세요: `cmd /c "node tests\ui.test.mjs > out.txt 2>&1"`.

## 글꼴 다시 만들기

화면 문구를 바꿨다면 부분집합을 다시 구워야 새 글자가 들어갑니다.

```bash
python tools/build-fonts.py <GasoekOne·IBMPlexSansKR·IBMPlexMono TTF 폴더>
npm run fonts -- <같은 폴더>
```

원본 글꼴: Gasoek One(제호·상태), IBM Plex Sans KR(본문), IBM Plex Mono(숫자·기보) — 모두 SIL Open Font License 1.1 (`assets/fonts/OFL-*.txt`). IBM Plex는 예약 글꼴 이름 "Plex"가 있어, 부분집합 파일은 이름을 `Chess Club Sans KR` / `Chess Club Mono`로 바꿔 배포합니다(빌드 스크립트가 이름표를 다시 씁니다).

## 디자인

콘셉트와 토큰, 부품별 결정, 접근성, slop 감사, 반복 수정 기록은 [`DESIGN.md`](DESIGN.md)에 있습니다. 요약하면: 소나무·종이·잉크·주홍·버터 다섯 색, Gasoek One + IBM Plex 두 글꼴 가족, 4px 모서리 하나, 번짐 없는 오프셋 그림자, 그리고 실제 상태만 말하는 짧은 한국어 문구.

## 라이선스

이 저장소의 코드·문서는 [MIT 라이선스](LICENSE)입니다. 글꼴(Gasoek One, IBM Plex Sans KR, IBM Plex Mono와 그 부분집합)은 SIL Open Font License 1.1을 따르며, 전문은 `assets/fonts/OFL-*.txt`와 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)에 있습니다. NNUE 실험 산출물(`training/out-residual/`)도 같은 MIT 라이선스로 배포합니다.

저장소에는 학습 데이터(`training/data*/`)와 큰 모델 파일을 올리지 않습니다(`.gitignore`). 필요하면 `npm run nnue:gen`으로 다시 만들 수 있습니다.
