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
          allowedOrigin: env.ALLOWED_ORIGIN || null,
        }, 200, c);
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
