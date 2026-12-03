// Cloudflare Worker: 대전 버스 프록시 (키 보관 + CORS + 짧은 캐시)
// 환경변수(Settings > Variables and Secrets, Secret으로 저장):
//   DATA_GO_KR_KEY  공공데이터포털 "일반 인증키(Decoding)"
//   ALLOWED_ORIGIN  예: https://ktw0729-web.github.io  (내 웹페이지 주소, 쉼표로 여러 개 가능)

const TAGO = "https://apis.data.go.kr/1613000";
const CITY = "25"; // 대전

// path -> { TAGO 서비스 경로, 허용 파라미터, 캐시 초 }
const TAGO_ROUTES = {
  "/api/stops": {
    url: `${TAGO}/BusSttnInfoInqireService/getCrdntPrxmtSttnList`,
    params: ["gpsLati", "gpsLong"],
    ttl: 3600,
  },
  "/api/cities": {
    url: `${TAGO}/BusSttnInfoInqireService/getCtyCodeList`,
    params: [],
    rows: "300",
    ttl: 86400,
  },
  "/api/stopsByName": {
    url: `${TAGO}/BusSttnInfoInqireService/getSttnNoList`,
    params: ["nodeNm"],
    city: true,
    rows: "100",
    ttl: 86400,
  },
  "/api/stopsByNo": {
    url: `${TAGO}/BusSttnInfoInqireService/getSttnNoList`,
    params: ["nodeNo"],
    city: true,
    rows: "100",
    ttl: 86400,
  },
  "/api/stoproutes": {
    url: `${TAGO}/BusSttnInfoInqireService/getSttnThrghRouteList`,
    params: ["nodeid"],
    city: true,
    rows: "100",
    ttl: 86400,
  },
  "/api/arrivals": {
    url: `${TAGO}/ArvlInfoInqireService/getSttnAcctoArvlPrearngeInfoList`,
    params: ["nodeId"],
    city: true,
    ttl: 5,
  },
  "/api/routestops": {
    url: `${TAGO}/BusRouteInfoInqireService/getRouteAcctoThrghSttnList`,
    params: ["routeId"],
    city: true,
    rows: "500",
    ttl: 86400,
  },
  "/api/routeinfo": {
    url: `${TAGO}/BusRouteInfoInqireService/getRouteInfoIem`,
    params: ["routeId"],
    city: true,
    ttl: 86400,
  },
  "/api/buslocs": {
    url: `${TAGO}/BusLcInfoInqireService/getRouteAcctoBusLcList`,
    params: ["routeId"],
    city: true,
    ttl: 5,
  },
};


// ===== 서울 (서울시 버스 API, 공공데이터포털 같은 인증키) → 전국(TAGO) 형식으로 변환 =====
const SEOUL = "http://ws.bus.go.kr/api/rest";
const SEOUL_CITY = 11;
const SEOUL_TYPE = { "1": "공항버스", "2": "마을버스", "3": "간선버스", "4": "지선버스", "5": "순환버스", "6": "광역버스", "7": "인천버스", "8": "경기버스", "9": "폐지노선", "0": "공용버스" };
const inSeoul = (lat, lng) => lat > 37.41 && lat < 37.72 && lng > 126.76 && lng < 127.19;
async function seoulItems(env, path, params) {
  const q = new URLSearchParams({ serviceKey: env.DATA_GO_KR_KEY, resultType: "json", ...params });
  const r = await fetch(`${SEOUL}/${path}?${q}`);
  const j = await r.json();
  const cd = j && j.msgHeader && j.msgHeader.headerCd;
  if (cd === "4") return []; // 결과 없음
  if (cd !== "0") throw new Error(`SEOUL ${cd} ${(j && j.msgHeader && j.msgHeader.headerMsg) || r.status}`);
  return (j.msgBody && j.msgBody.itemList) || [];
}
const tagoWrap = items => JSON.stringify({ response: { header: { resultCode: "00", resultMsg: "NORMAL SERVICE." },
  body: { items: items.length ? { item: items } : "", totalCount: items.length } } });
const seoulHHMM = s => (/^\d{12}/.test(String(s || "").trim()) ? String(s).trim().slice(8, 12) : "");
const SEOUL_HANDLERS = {
  "/api/arrivals": { ttl: 5, run: async (env, g) => (await seoulItems(env, "stationinfo/getStationByUid", { arsId: g("nodeId") }))
    .filter(a => +a.traTime1 > 0 || /곧 도착/.test(a.arrmsg1 || ""))
    .map(a => ({ nodeid: a.arsId, nodenm: a.stNm, routeid: a.busRouteId, routeno: a.rtNm, routetp: SEOUL_TYPE[a.routeType] || "",
      arrtime: /곧 도착/.test(a.arrmsg1 || "") ? 30 : +a.traTime1,
      arrprevstationcnt: +(((a.arrmsg1 || "").match(/\[(\d+)번째/) || [])[1] || 0), arrmsg: a.arrmsg1 })) },
  "/api/stoproutes": { ttl: 86400, run: async (env, g) => (await seoulItems(env, "stationinfo/getRouteByStation", { arsId: g("nodeid") }))
    .map(r => ({ routeid: r.busRouteId, routeno: r.busRouteNm, routetp: SEOUL_TYPE[r.busRouteType] || "", startnodenm: r.stBegin, endnodenm: r.stEnd })) },
  "/api/stopsByName": { ttl: 86400, run: async (env, g) => (await seoulItems(env, "stationinfo/getStationByName", { stSrch: g("nodeNm") }))
    .filter(s => s.arsId && s.arsId !== "0")
    .map(s => ({ nodeid: s.arsId, nodenm: s.stNm, nodeno: s.arsId, citycode: SEOUL_CITY, gpslati: +s.tmY, gpslong: +s.tmX })) },
  "/api/stopsByNo": { ttl: 86400, run: async (env, g) => (await seoulItems(env, "stationinfo/getStationByUid", { arsId: g("nodeNo") }))
    .slice(0, 1).map(s => ({ nodeid: s.arsId, nodenm: s.stNm, nodeno: s.arsId, citycode: SEOUL_CITY, gpslati: +s.gpsY, gpslong: +s.gpsX })) },
  "/api/routestops": { ttl: 86400, run: async (env, g) => {
    const it = await seoulItems(env, "busRouteInfo/getStaionByRoute", { busRouteId: g("routeId") });
    const d0 = it.length ? it[0].direction : "";
    return it.map(s => ({ nodeid: s.arsId, nodenm: s.stationNm, nodeno: s.arsId, nodeord: +s.seq, updowncd: s.direction === d0 ? 0 : 1,
      gpslati: +s.gpsY, gpslong: +s.gpsX })); } },
  "/api/routeinfo": { ttl: 86400, run: async (env, g) => (await seoulItems(env, "busRouteInfo/getRouteInfo", { busRouteId: g("routeId") }))
    .map(r => ({ routeid: r.busRouteId, routeno: r.busRouteNm, routetp: SEOUL_TYPE[r.routeType] || "", startnodenm: r.stStationNm, endnodenm: r.edStationNm,
      startvehicletime: seoulHHMM(r.firstBusTm), endvehicletime: seoulHHMM(r.lastBusTm), intervaltime: +r.term || "" })) },
  "/api/buslocs": { ttl: 5, run: async (env, g) => (await seoulItems(env, "buspos/getBusPosByRtid", { busRouteId: g("routeId") }))
    .map(b => ({ vehicleno: b.plainNo, gpslati: +b.gpsY, gpslong: +b.gpsX, nodeord: +b.sectOrd, routenm: "" })) },
  "/api/routepath": { ttl: 86400, run: async (env, g) => (await seoulItems(env, "busRouteInfo/getRoutePath", { busRouteId: g("routeId") }))
    .map(p => ({ gpslati: +p.gpsY, gpslong: +p.gpsX })) },
};
const seoulStops = async (env, lat, lng) => (await seoulItems(env, "stationinfo/getStationByPos", { tmX: String(lng), tmY: String(lat), radius: "500" }))
  .filter(s => s.arsId && s.arsId !== "0")
  .map(s => ({ nodeid: s.arsId, nodenm: s.stationNm, nodeno: s.arsId, citycode: SEOUL_CITY, gpslati: +s.gpsY, gpslong: +s.gpsX }));


// ===== 수도권 지하철 (서울 열린데이터광장) =====
//   SEOUL_SUBWAY_KEY: 실시간 지하철 인증키, SEOUL_OPEN_KEY: 일반 인증키(역 좌표)
const SUBWAY_LINES = ["1호선", "2호선", "3호선", "4호선", "5호선", "6호선", "7호선", "8호선", "9호선", "경의중앙선", "공항철도", "경춘선",
  "수인분당선", "신분당선", "우이신설선", "서해선", "신림선", "GTX-A", "경강선"];
async function subwayStations(env) {
  const j = await (await fetch(`http://openapi.seoul.go.kr:8088/${env.SEOUL_OPEN_KEY}/json/subwayStationMaster/1/1000/`)).json();
  const m = j.subwayStationMaster;
  if (!m || !m.row) throw new Error("역 좌표 조회 실패 " + JSON.stringify(j).slice(0, 120));
  return m.row.map(r => ({ name: r.BLDN_NM, route: r.ROUTE, lat: +r.LAT, lng: +r.LOT }));
}
async function subwayPositions(env, line) {
  const j = await (await fetch(`http://swopenapi.seoul.go.kr/api/subway/${env.SEOUL_SUBWAY_KEY}/json/realtimePosition/0/300/${encodeURIComponent(line)}`)).json();
  const code = (j.errorMessage && j.errorMessage.code) || j.code;
  if (code === "INFO-200") return []; // 해당 데이터 없음(운행 종료 등)
  if (code !== "INFO-000") throw new Error("지하철 " + code + " " + (j.message || (j.errorMessage && j.errorMessage.message) || ""));
  return (j.realtimePositionList || []).map(t => ({ line: t.subwayNm, station: t.statnNm, trainNo: t.trainNo, updn: +t.updnLine,
    dest: t.statnTnm, status: +t.trainSttus, express: +t.directAt, last: +t.lstcarAt, time: t.recptnDt }));
}

// ===== 지하철 시간표 (TAGO 지하철정보, 전국) → 시간표 기반 위치 추정용 =====
async function subTimetable(env, ids, dir, day) {
  const sec = s => { s = String(s || "").padStart(6, "0"); return +s.slice(0, 2) * 3600 + +s.slice(2, 4) * 60 + +s.slice(4, 6); };
  const out = {};
  for (const id of ids) {
    const q = new URLSearchParams({ serviceKey: env.DATA_GO_KR_KEY, _type: "json", numOfRows: "500", pageNo: "1", subwayStationId: id, dailyTypeCode: day, upDownTypeCode: dir });
    let rows = null;
    for (let k = 0; k < 2 && rows === null; k++) {
      try {
        const j = await (await fetch(`https://apis.data.go.kr/1613000/SubwayInfo/GetSubwaySttnAcctoSchdulList?${q}`)).json();
        if (j.response.header.resultCode === "00") { const it = j.response.body.items && j.response.body.items.item; rows = it ? [].concat(it) : []; }
      } catch (e) {}
    }
    if (rows === null) throw new Error("시간표 조회 실패 " + id);
    out[id] = rows.map(r => [sec(+r.depTime ? r.depTime : r.arrTime), r.endSubwayStationId]).sort((a, b) => a[0] - b[0]);
  }
  return out;
}
// ===== 대전 1호선 시간표 (TAGO 지하철정보) → 시간표 기반 위치 추정용 =====
async function djTimetable(env, dir, day) {
  const out = [];
  for (let i = 1; i <= 22; i++) {
    const id = "MTRDJ1" + String(i).padStart(4, "0");
    const q = new URLSearchParams({ serviceKey: env.DATA_GO_KR_KEY, _type: "json", numOfRows: "500", pageNo: "1",
      subwayStationId: id, dailyTypeCode: day, upDownTypeCode: dir });
    let rows = null;
    for (let k = 0; k < 2 && rows === null; k++) {
      try {
        const j = await (await fetch(`https://apis.data.go.kr/1613000/SubwayInfo/GetSubwaySttnAcctoSchdulList?${q}`)).json();
        if (j.response.header.resultCode === "00") { const it = j.response.body.items && j.response.body.items.item; rows = it ? [].concat(it) : []; }
      } catch (e) {}
    }
    if (rows === null) throw new Error("시간표 조회 실패 " + id);
    const sec = s => { s = String(s || "").padStart(6, "0"); return +s.slice(0, 2) * 3600 + +s.slice(2, 4) * 60 + +s.slice(4, 6); };
    out.push(rows.map(r => [sec(+r.depTime ? r.depTime : r.arrTime), +String(r.endSubwayStationId).slice(-2)]).sort((a, b) => a[0] - b[0]));
  }
  return out;
}


// ===== 접속 기록 (Cloudflare D1, 바인딩 이름 DB) =====
let logReady = false;
async function logDb(env) {
  if (!env.DB) return null;
  if (!logReady) {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, vid TEXT, ip TEXT, country TEXT, region TEXT, city TEXT, device TEXT, ua TEXT, ev TEXT, detail TEXT)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS logs_ts ON logs(ts)").run();
    await env.DB.prepare("CREATE INDEX IF NOT EXISTS logs_vid ON logs(vid)").run();
    try { await env.DB.prepare("ALTER TABLE logs ADD COLUMN loc TEXT").run(); } catch (e) {} // 앱이 아는 위치(사용 도시·가까운 정류장)
    logReady = true;
  }
  return env.DB;
}
const kstStr = (ms = Date.now()) => new Date(ms + 9 * 3600e3).toISOString().replace("T", " ").slice(0, 19);
const maskIp = ip => !ip ? "" : ip.includes(".") ? ip.split(".").slice(0, 2).join(".") + ".x.x" : ip.split(":").slice(0, 3).join(":") + ":…";
function deviceOf(ua) {
  const os = /Android/i.test(ua) ? "안드로이드" : /iPhone|iPad|iPod/i.test(ua) ? "iOS" : /Windows/i.test(ua) ? "윈도우" : /Mac OS X/i.test(ua) ? "맥" : /Linux/i.test(ua) ? "리눅스" : "기타";
  const br = /SamsungBrowser/i.test(ua) ? "삼성인터넷" : /NAVER/i.test(ua) ? "네이버앱" : /KAKAOTALK/i.test(ua) ? "카카오톡" : /Edg\//i.test(ua) ? "엣지" : /Whale/i.test(ua) ? "웨일" : /Chrome|CriOS/i.test(ua) ? "크롬" : /Firefox|FxiOS/i.test(ua) ? "파이어폭스" : /Safari/i.test(ua) ? "사파리" : "기타";
  return os + " · " + br + (/Mobi|Android|iPhone/i.test(ua) ? " · 모바일" : "");
}
async function writeLog(env, req, ev, detail, vid, loc) {
  const db = await logDb(env); if (!db) return;
  const cf = req.cf || {}, ua = req.headers.get("User-Agent") || "";
  await db.prepare("INSERT INTO logs (ts,vid,ip,country,region,city,device,ua,ev,detail,loc) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(kstStr(), String(vid || "").slice(0, 40), maskIp(req.headers.get("CF-Connecting-IP")), cf.country || "", cf.region || "", cf.city || "",
      deviceOf(ua), ua.slice(0, 200), String(ev || "").slice(0, 30), String(detail || "").slice(0, 200), String(loc || "").slice(0, 80)).run();
  if (Math.random() < 0.02) await db.prepare("DELETE FROM logs WHERE ts < ?").bind(kstStr(Date.now() - 90 * 864e5)).run(); // 90일 보관
}
const EV_KO = { open: "접속", stop: "정류장 선택", bus: "버스 위치", search: "정류장 검색", subway: "지하철", city: "도시 변경", me: "내 위치" };
const h = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// IP 추정 지역(영문) → 한글
const KR_REGION = {"seoul":"서울","busan":"부산","daegu":"대구","incheon":"인천","gwangju":"광주","daejeon":"대전","ulsan":"울산","sejong":"세종","sejong-si":"세종","gyeonggi-do":"경기","gyeonggi":"경기","gangwon-do":"강원","gangwon":"강원","gangwon state":"강원","chungcheongbuk-do":"충북","north chungcheong":"충북","chungcheongnam-do":"충남","south chungcheong":"충남","jeollabuk-do":"전북","north jeolla":"전북","jeonbuk state":"전북","jeollanam-do":"전남","south jeolla":"전남","gyeongsangbuk-do":"경북","north gyeongsang":"경북","gyeongsangnam-do":"경남","south gyeongsang":"경남","jeju-do":"제주","jeju":"제주","jeju-teukbyeoljachido":"제주"};
const KR_CITY = {"seoul":"서울","busan":"부산","daegu":"대구","incheon":"인천","gwangju":"광주","daejeon":"대전","ulsan":"울산","sejong":"세종","suwon":"수원","seongnam":"성남","yongin":"용인","goyang":"고양","bucheon":"부천","ansan":"안산","anyang":"안양","namyangju":"남양주","hwaseong":"화성","pyeongtaek":"평택","uijeongbu":"의정부","siheung":"시흥","paju":"파주","gimpo":"김포","gwangmyeong":"광명","gunpo":"군포","hanam":"하남","osan":"오산","icheon":"이천","anseong":"안성","uiwang":"의왕","yangju":"양주","pocheon":"포천","yeoju":"여주","guri":"구리","gwacheon":"과천","dongducheon":"동두천","gapyeong":"가평","yangpyeong":"양평","yeoncheon":"연천","chuncheon":"춘천","wonju":"원주","gangneung":"강릉","donghae":"동해","sokcho":"속초","samcheok":"삼척","taebaek":"태백","cheongju":"청주","chungju":"충주","jecheon":"제천","eumseong":"음성","jincheon":"진천","okcheon":"옥천","yeongdong":"영동","boeun":"보은","goesan":"괴산","danyang":"단양","jeungpyeong":"증평","cheonan":"천안","asan":"아산","seosan":"서산","dangjin":"당진","gongju":"공주","nonsan":"논산","boryeong":"보령","gyeryong":"계룡","geumsan":"금산","buyeo":"부여","hongseong":"홍성","yesan":"예산","taean":"태안","seocheon":"서천","cheongyang":"청양","jeonju":"전주","iksan":"익산","gunsan":"군산","jeongeup":"정읍","namwon":"남원","gimje":"김제","wanju":"완주","mokpo":"목포","yeosu":"여수","suncheon":"순천","naju":"나주","gwangyang":"광양","yeonggwang":"영광","muan":"무안","haenam":"해남","damyang":"담양","hwasun":"화순","goheung":"고흥","yeongam":"영암","boseong":"보성","pohang":"포항","gyeongju":"경주","gumi":"구미","gimcheon":"김천","andong":"안동","yeongju":"영주","yeongcheon":"영천","sangju":"상주","mungyeong":"문경","gyeongsan":"경산","chilgok":"칠곡","changwon":"창원","gimhae":"김해","jinju":"진주","yangsan":"양산","geoje":"거제","tongyeong":"통영","sacheon":"사천","miryang":"밀양","jeju city":"제주","jeju":"제주","seogwipo":"서귀포"};
function korArea(city, region, country) {
  const k = s => String(s || "").trim().toLowerCase().replace(/-(si|gun|gu)$/, "");
  const c = KR_CITY[k(city)] || city || "", r = KR_REGION[String(region || "").trim().toLowerCase()] || region || "";
  const parts = [r, c && c !== r ? c : ""].filter(Boolean);
  if (country && country !== "KR") parts.push(country);
  return parts.join(" ");
}
async function adminPage(env, url) {
  const db = await logDb(env);
  if (!db) return new Response("D1(DB) 바인딩이 없습니다", { status: 500 });
  const today = kstStr().slice(0, 10), d7 = kstStr(Date.now() - 6 * 864e5).slice(0, 10), d14 = kstStr(Date.now() - 13 * 864e5).slice(0, 10);
  const vid = url.searchParams.get("vid") || "";
  const one = async (sql, ...b) => (await db.prepare(sql).bind(...b).first()) || {};
  const all = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
  const tot = await one("SELECT COUNT(*) n, COUNT(DISTINCT vid) u FROM logs");
  const td = await one("SELECT COUNT(*) n, COUNT(DISTINCT vid) u FROM logs WHERE ts >= ?", today);
  const wk = await one("SELECT COUNT(DISTINCT vid) u FROM logs WHERE ts >= ?", d7);
  const daily = await all("SELECT substr(ts,1,10) d, COUNT(*) n, COUNT(DISTINCT vid) u FROM logs WHERE ts >= ? GROUP BY d ORDER BY d DESC", d14);
  const evs = await all("SELECT ev, COUNT(*) n FROM logs WHERE ts >= ? GROUP BY ev ORDER BY n DESC", d7);
  const devs = await all("SELECT vid, MIN(ts) f, MAX(ts) l, COUNT(*) n, (SELECT device FROM logs l3 WHERE l3.vid = logs.vid ORDER BY id DESC LIMIT 1) device, (SELECT city FROM logs l3 WHERE l3.vid = logs.vid ORDER BY id DESC LIMIT 1) city, (SELECT region FROM logs l3 WHERE l3.vid = logs.vid ORDER BY id DESC LIMIT 1) region, (SELECT ip FROM logs l3 WHERE l3.vid = logs.vid ORDER BY id DESC LIMIT 1) ip, (SELECT loc FROM logs l2 WHERE l2.vid = logs.vid AND loc != '' ORDER BY id DESC LIMIT 1) loc FROM logs GROUP BY vid ORDER BY l DESC LIMIT 100");
  const recent = vid ? await all("SELECT * FROM logs WHERE vid = ? ORDER BY id DESC LIMIT 300", vid) : await all("SELECT * FROM logs ORDER BY id DESC LIMIT 200");
  const tbl = (cols, rows) => `<table><tr>${cols.map(c => `<th>${c[0]}</th>`).join("")}</tr>${rows.map(r => `<tr>${cols.map(c => `<td>${c[1](r)}</td>`).join("")}</tr>`).join("")}</table>`;
  const vlink = v => `<a href="?vid=${encodeURIComponent(v)}">${h(String(v).slice(0, 8))}</a>`;
  const body = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>접속 기록 · 전국 버스</title>
<style>body{font-family:-apple-system,"Malgun Gothic",sans-serif;margin:0;padding:12px;background:#f4f5f7;color:#1a1a1a;font-size:14px}
h1{font-size:18px;margin:4px 0 12px}h2{font-size:15px;margin:18px 0 6px}.cards{display:flex;gap:8px;flex-wrap:wrap}
.c{background:#fff;border-radius:10px;padding:10px 14px;box-shadow:0 1px 3px rgba(0,0,0,.08);min-width:120px}.c b{display:block;font-size:22px}
table{border-collapse:collapse;width:100%;background:#fff;border-radius:10px;overflow:hidden;font-size:13px}th,td{padding:6px 8px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}
th{background:#f8fafc;color:#475569;white-space:nowrap}.wrap{overflow-x:auto}a{color:#2563eb}.muted{color:#667;font-size:12px}</style></head><body>
<h1>전국 버스 · 접속 기록</h1>
<div class="cards"><div class="c">오늘 접속 기기<b>${td.u || 0}</b></div><div class="c">오늘 기록<b>${td.n || 0}</b></div>
<div class="c">최근 7일 기기<b>${wk.u || 0}</b></div><div class="c">전체 기기 / 기록<b>${tot.u || 0} / ${tot.n || 0}</b></div></div>
<h2>날짜별 (최근 14일)</h2><div class="wrap">${tbl([["날짜", r => h(r.d)], ["기기 수", r => r.u], ["기록 수", r => r.n]], daily)}</div>
<h2>기능별 사용 (최근 7일)</h2><div class="wrap">${tbl([["기능", r => h(EV_KO[r.ev] || r.ev)], ["횟수", r => r.n]], evs)}</div>
<h2>기기별 (최근 접속 순, 100대)</h2><div class="muted">기기 ID는 브라우저마다 무작위로 만든 값이에요. 누르면 그 기기의 기록만 봐요.</div>
<div class="wrap">${tbl([["기기", r => vlink(r.vid)], ["종류", r => h(r.device)], ["위치(앱)", r => h(r.loc || "-")], ["IP 추정 지역", r => `<span class="muted">${h(korArea(r.city, r.region))}</span>`], ["IP(일부)", r => h(r.ip)], ["처음", r => h(r.f)], ["마지막", r => h(r.l)], ["기록", r => r.n]], devs)}</div>
<h2>${vid ? "기기 " + h(vid.slice(0, 8)) + " 기록 <a href='?'>(전체 보기)</a>" : "최근 기록 200건"}</h2>
<div class="wrap">${tbl([["시간(KST)", r => h(r.ts)], ["기능", r => h(EV_KO[r.ev] || r.ev)], ["내용", r => h(r.detail)], ["기기", r => vlink(r.vid)], ["종류", r => h(r.device)], ["위치(앱)", r => h(r.loc || "-")], ["IP 추정 지역", r => `<span class="muted">${h(korArea(r.city, r.region, r.country))}</span>`], ["IP(일부)", r => h(r.ip)]], recent)}</div>
<p class="muted">위치(앱)는 웹에서 쓰던 도시와 '내 위치'를 눌렀을 때 가장 가까운 정류장이에요. IP 추정 지역은 통신사 사정으로 실제와 다를 수 있어요(특히 휴대폰 데이터).<br>기록은 90일 동안 보관돼요. IP는 앞 두 자리만 저장해요. · <a href="?logout">로그아웃</a></p></body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
async function adminToken(env, pw) {
  const p = pw === undefined ? env.ADMIN_PASSWORD : pw;
  if (!p) return "";
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("bus-admin:" + p));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function loginPage(msg) {
  return new Response(`<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>관리자 로그인 · 전국 버스</title>
<style>body{font-family:-apple-system,"Malgun Gothic",sans-serif;background:#f4f5f7;display:flex;justify-content:center;padding-top:80px}form{background:#fff;padding:20px;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.1);width:280px}
input{width:100%;box-sizing:border-box;padding:10px;margin:6px 0;border:1px solid #ccd;border-radius:8px;font-size:16px}button{width:100%;padding:10px;border:0;border-radius:8px;background:#2563eb;color:#fff;font-size:15px}.e{color:#dc2626;font-size:13px}</style></head>
<body><form method="post" action="/admin"><h3 style="margin:0 0 8px">접속 기록 관리자</h3>
<input type="text" name="username" value="admin" autocomplete="username" readonly hidden>
<input type="password" name="password" placeholder="비밀번호" autocomplete="current-password" required autofocus>
<button type="submit">로그인</button><div class="e">${msg}</div></form></body></html>`, { status: msg ? 401 : 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
function adminAuthOk(env, req) {
  const a = req.headers.get("Authorization") || "";
  if (!env.ADMIN_PASSWORD || !a.startsWith("Basic ")) return false;
  let dec = ""; try { dec = atob(a.slice(6)); } catch (e) { return false; }
  const i = dec.indexOf(":"), user = dec.slice(0, i), pw = dec.slice(i + 1);
  if (user !== "admin" || pw.length !== env.ADMIN_PASSWORD.length) return false;
  let diff = 0; for (let k = 0; k < pw.length; k++) diff |= pw.charCodeAt(k) ^ env.ADMIN_PASSWORD.charCodeAt(k);
  return diff === 0;
}

function cors(env, req) {
  const origin = req.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
  const ok =
    !origin || // 브라우저 주소창 직접 호출(테스트용)
    allowed.includes(origin) ||
    origin === "null" || // 파일 더블클릭(file://)으로 열었을 때
    origin.startsWith("http://localhost") ||
    origin.startsWith("http://127.0.0.1");
  return ok ? { "Access-Control-Allow-Origin": origin || "*", "Vary": "Origin" } : null;
}

function json(body, status, headers) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

async function cached(ctx, req, ttl, fetcher) {
  const cache = caches.default;
  const key = new Request(new URL(req.url).toString(), { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await fetcher();
  const body = await res.text();
  // 정상 응답(resultCode 00)만 캐시. 일시 오류(99 등)는 저장하지 않음
  if (res.ok && /"resultCode"\s*:\s*"?00"?/.test(body)) {
    const copy = new Response(body, { status: res.status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${ttl}` } });
    ctx.waitUntil(cache.put(key, copy.clone()));
    return copy;
  }
  return new Response(body, { status: res.status });
}

export default {
  async fetch(req, env, ctx) {
    const u0 = new URL(req.url);
    // --- 관리자 페이지 (Basic 인증) ---
    if (u0.pathname === "/admin") {
      const tok = await adminToken(env);
      if (req.method === "POST") { // 로그인 폼
        const f = await req.formData().catch(() => null);
        const pw = f ? String(f.get("password") || "") : "";
        if (tok && pw && (await adminToken(env, pw)) === tok)
          return new Response(null, { status: 303, headers: { Location: "/admin", "Set-Cookie": `adm=${tok}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=604800` } });
        return loginPage("비밀번호가 맞지 않아요");
      }
      const ck = (req.headers.get("Cookie") || "").match(/(?:^|;\s*)adm=([0-9a-f]+)/);
      if (u0.searchParams.get("logout") !== null) return new Response(null, { status: 303, headers: { Location: "/admin", "Set-Cookie": "adm=; Path=/admin; Max-Age=0" } });
      if (!(tok && ck && ck[1] === tok) && !adminAuthOk(env, req)) return loginPage("");
      try { return await adminPage(env, u0); } catch (e) { return new Response("오류: " + e, { status: 500 }); }
    }
    const c = cors(env, req);
    if (!c) return json({ error: "forbidden origin" }, 403, {});
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { ...c, "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "86400" },
      });
    }
    const url = new URL(req.url);
    const p = url.pathname;
    const need = name => url.searchParams.get(name);

    try {
      // --- 상태 확인 (키 값은 노출하지 않음) ---
      if (p === "/" || p === "/api/health") {
        return json({
          ok: true,
          dataGoKrKey: !!env.DATA_GO_KR_KEY,
          seoulSubwayKey: !!env.SEOUL_SUBWAY_KEY,
          seoulOpenKey: !!env.SEOUL_OPEN_KEY,
          logDb: !!env.DB,
          adminPassword: !!env.ADMIN_PASSWORD,
          allowedOrigin: env.ALLOWED_ORIGIN || null,
        }, 200, c);
      }

      // --- 접속 기록 ---
      if (p === "/api/log") {
        ctx.waitUntil(writeLog(env, req, need("ev"), need("d"), need("vid"), need("loc")).catch(e => console.log("log error", String(e))));
        return json({ ok: true }, 200, c);
      }
      // --- 지하철 시간표 (여러 역 묶음, 최대 22역) ---
      if (p === "/api/subtt") {
        const ids = String(need("ids") || "").split(",").filter(x => /^MTR[A-Z0-9]{3,12}$/.test(x)).slice(0, 22);
        if (!ids.length) return json({ error: "missing ids" }, 400, c);
        const dir = need("dir") === "U" ? "U" : "D", day = ["01", "02", "03"].includes(need("day")) ? need("day") : "01";
        const res = await cached(ctx, req, 86400, async () => new Response(JSON.stringify({ response: { header: { resultCode: "00" }, body: { items: await subTimetable(env, ids, dir, day) } } })));
        return json(await res.text(), res.status, c);
      }
      // --- 대전 1호선 시간표 ---
      if (p === "/api/djsubway") {
        const dir = need("dir") === "U" ? "U" : "D", day = ["01", "02", "03"].includes(need("day")) ? need("day") : "01";
        const res = await cached(ctx, req, 86400, async () => new Response(JSON.stringify({ response: { header: { resultCode: "00" }, body: { items: await djTimetable(env, dir, day) } } })));
        return json(await res.text(), res.status, c);
      }
      // --- 수도권 지하철 ---
      if (p === "/api/subway/stations") {
        const res = await cached(ctx, req, 7 * 86400, async () => new Response(JSON.stringify({ response: { header: { resultCode: "00" }, body: { items: await subwayStations(env) } } })));
        return json(await res.text(), res.status, c);
      }
      if (p === "/api/subway/pos") {
        const line = need("line");
        if (!SUBWAY_LINES.includes(line)) return json({ error: "지원하지 않는 노선" }, 400, c);
        const res = await cached(ctx, req, 15, async () => new Response(JSON.stringify({ response: { header: { resultCode: "00" }, body: { items: await subwayPositions(env, line) } } })));
        return json(await res.text(), res.status, c);
      }

      // --- 서울 (cityCode=11) ---
      if (need("cityCode") === String(SEOUL_CITY) && SEOUL_HANDLERS[p]) {
        const h = SEOUL_HANDLERS[p];
        const res = await cached(ctx, req, h.ttl, async () => new Response(tagoWrap(await h.run(env, need))));
        return json(await res.text(), res.status, c);
      }
      // --- 주변 정류장: 서울 지역이면 서울 정류장도 합침 ---
      if (p === "/api/stops" && inSeoul(+need("gpsLati"), +need("gpsLong"))) {
        const res = await cached(ctx, req, 3600, async () => {
          const q = new URLSearchParams({ serviceKey: env.DATA_GO_KR_KEY, _type: "json", numOfRows: "50", pageNo: "1", gpsLati: need("gpsLati"), gpsLong: need("gpsLong") });
          let tago = [];
          try { const t = await (await fetch(`${TAGO_ROUTES["/api/stops"].url}?${q}`)).json(); const it = t.response.body.items.item; tago = it ? [].concat(it) : []; } catch (e) {}
          const seoul = await seoulStops(env, need("gpsLati"), need("gpsLong"));
          return new Response(tagoWrap([...seoul, ...tago]));
        });
        return json(await res.text(), res.status, c);
      }
      if (p === "/api/cities") {
        const res = await cached(ctx, req, 86400, () => fetch(`${TAGO_ROUTES["/api/cities"].url}?${new URLSearchParams({ serviceKey: env.DATA_GO_KR_KEY, _type: "json", numOfRows: "300", pageNo: "1" })}`));
        const j = JSON.parse(await res.text());
        if (j.response && j.response.body && j.response.body.items) {
          const it = [].concat(j.response.body.items.item || []);
          if (!it.some(x => +x.citycode === SEOUL_CITY)) it.unshift({ citycode: SEOUL_CITY, cityname: "서울특별시" });
          j.response.body.items.item = it;
        }
        return json(JSON.stringify(j), res.status, c);
      }

      // --- TAGO (버스 정류장/도착/위치) ---
      if (TAGO_ROUTES[p]) {
        if (!env.DATA_GO_KR_KEY) return json({ error: "DATA_GO_KR_KEY 미설정" }, 500, c);
        const r = TAGO_ROUTES[p];
        const q = new URLSearchParams({ serviceKey: env.DATA_GO_KR_KEY, _type: "json", numOfRows: r.rows || "50", pageNo: "1" });
        // 대전 경계의 세종(12) 정류장도 섞여 나오므로 cityCode는 숫자면 받아서 씀
        if (r.city) q.set("cityCode", /^\d{1,5}$/.test(need("cityCode") || "") ? need("cityCode") : CITY);
        for (const k of r.params) {
          const v = need(k);
          if (!v) return json({ error: `missing ${k}` }, 400, c);
          q.set(k, v);
        }
        const res = await cached(ctx, req, r.ttl, () => fetch(`${r.url}?${q}`));
        return json(await res.text(), res.status, c);
      }

      return json({ error: "not found" }, 404, c);
    } catch (e) {
      return json({ error: String(e) }, 502, c);
    }
  },
};
