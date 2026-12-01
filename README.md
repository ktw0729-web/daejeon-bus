# 대전 버스 (개인용 웹)

- 화면: https://ktw0729-web.github.io/daejeon-bus/ (GitHub Pages)
- 중계 서버: https://daejeon-bus.ktw0729.workers.dev (Cloudflare Worker, `worker.js`)

## 기능
- 길찾기: 카카오맵 대중교통 경로 API (버스·지하철, 소요시간·환승·요금)
- 경로의 버스 구간마다 승차 정류장 실시간 도착정보 (국토부 TAGO)
- 내 위치 주변 정류장, 정류장별 도착정보(30초 자동 갱신), 노선 버스 실시간 위치

## Worker 환경변수 (Cloudflare > Workers > daejeon-bus > 설정 > 변수 및 비밀)
- `DATA_GO_KR_KEY`: 공공데이터포털 일반 인증키(Decoding)
- `KAKAO_REST_KEY`: 카카오디벨로퍼스 REST API 키 (카카오맵 사용 설정 ON)
- `ALLOWED_ORIGIN`: https://ktw0729-web.github.io

상태 확인: https://daejeon-bus.ktw0729.workers.dev/api/health

## 공공데이터포털 활용신청 (TAGO)
- 국토교통부_(TAGO)_버스정류소정보
- 국토교통부_(TAGO)_버스도착정보
- 국토교통부_(TAGO)_버스위치정보

## 무료 한도
- 카카오맵 API: 첫 활성화 앱 무료 쿼터
- TAGO: 개발계정 API별 일 1,000~10,000회
- Cloudflare Workers: 일 10만 요청
