# 대전 버스 (개인용 웹)

- 화면: https://ktw0729-web.github.io/daejeon-bus/ (GitHub Pages)
- 중계 서버: https://daejeon-bus.ktw0729.workers.dev (Cloudflare Worker, `worker.js`)

## 기능 (공공데이터 TAGO만 사용, 카카오 미사용)
- 내 위치 주변 정류장 (반경 500m)
- 정류장별 실시간 도착정보 (30초 자동 갱신)
- 노선별 버스 실시간 위치 지도 표시 (30초 자동 갱신)

## Worker 환경변수 (Cloudflare > Workers > daejeon-bus > 설정 > 변수 및 비밀)
- `DATA_GO_KR_KEY`: 공공데이터포털 일반 인증키 (비밀)
- `ALLOWED_ORIGIN`: https://ktw0729-web.github.io

상태 확인: https://daejeon-bus.ktw0729.workers.dev/api/health

## 공공데이터포털 활용신청 (TAGO, 개발계정 자동승인)
- 국토교통부_(TAGO)_버스정류소정보 / 버스도착정보 / 버스위치정보

## 무료 한도
- TAGO: 기능별 일 10,000회
- Cloudflare Workers: 일 10만 요청
