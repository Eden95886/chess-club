# Third-party notices / 제3자 고지

이 프로젝트의 코드와 문서는 MIT 라이선스(`LICENSE`)입니다. 아래 글꼴과 개발 도구는 각자의 라이선스를 따릅니다.

## 글꼴 (SIL Open Font License 1.1)

`css/fonts.css`와 `assets/fonts/`의 웹 글꼴은 아래 원본을 화면에 나오는 글자만 남기도록 부분집합(subset)한 것입니다. OFL 전문은 `assets/fonts/`에 함께 들어 있습니다.

| 원본 | 저작권 | 이 저장소에서의 이름 | 라이선스 전문 |
| --- | --- | --- | --- |
| Gasoek One | Copyright 2022 The Gasoek Project Authors (https://github.com/JAMO-TYPEFACE/Gasoek) | Gasoek One | `assets/fonts/OFL-GasoekOne.txt` |
| IBM Plex Sans KR | Copyright © 2017 IBM Corp. with Reserved Font Name "Plex" | Chess Club Sans KR | `assets/fonts/OFL-IBMPlexSansKR.txt` |
| IBM Plex Mono | Copyright © 2017 IBM Corp. with Reserved Font Name "Plex" | Chess Club Mono | `assets/fonts/OFL-IBMPlexMono.txt` |

- IBM Plex의 부분집합은 OFL에서 말하는 "Modified Version"이므로, 예약 글꼴 이름 "Plex"를 피해 내부 이름표와 CSS 패밀리 이름을 `Chess Club Sans KR` / `Chess Club Mono`로 바꿨습니다(`tools/build-fonts.py`). 원본 TTF는 저장소에 포함하지 않습니다.
- 글꼴은 코드와 함께 재배포되며, 글꼴 자체를 따로 파는 용도로 쓰지 않습니다(OFL 조건).

## 개발 도구 (저장소에는 포함되지 않음)

| 이름 | 용도 | 라이선스 |
| --- | --- | --- |
| `playwright-core` | UI 테스트용 브라우저 자동화 (devDependency) | Apache-2.0 |
| `fonttools`, `brotli` | 글꼴 부분집합 빌드 (`tools/build-fonts.py`) | MIT / MIT |
| `torch`, `numpy` | NNUE 실험 학습 (`training/train_nnue.py`) | BSD-3-Clause / BSD-3-Clause |
