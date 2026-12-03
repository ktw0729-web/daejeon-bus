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
          allowedOrigin: env.ALLOWED_ORIGIN || null,
        }, 200, c);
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
