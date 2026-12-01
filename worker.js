// Cloudflare Worker: 대전 버스 프록시 (키 보관 + CORS + 짧은 캐시)
// 환경변수(Settings > Variables and Secrets, Secret으로 저장):
//   DATA_GO_KR_KEY  공공데이터포털 "일반 인증키(Decoding)"
//   KAKAO_REST_KEY  카카오디벨로퍼스 REST API 키
//   ALLOWED_ORIGIN  예: https://ktw0729-web.github.io  (내 웹페이지 주소, 쉼표로 여러 개 가능)

const TAGO = "https://apis.data.go.kr/1613000";
const CITY = "25"; // 대전
const KAKAO = "https://dapi.kakao.com";

// path -> { TAGO 서비스 경로, 허용 파라미터, 캐시 초 }
const TAGO_ROUTES = {
  "/api/stops": {
    url: `${TAGO}/BusSttnInfoInqireService/getCrdntPrxmtSttnList`,
    params: ["gpsLati", "gpsLong"],
    ttl: 3600,
  },
  "/api/arrivals": {
    url: `${TAGO}/ArvlInfoInqireService/getSttnAcctoArvlPrearngeInfoList`,
    params: ["nodeId"],
    city: true,
    ttl: 15,
  },
  "/api/buslocs": {
    url: `${TAGO}/BusLcInfoInqireService/getRouteAcctoBusLcList`,
    params: ["routeId"],
    city: true,
    ttl: 15,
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
  if (res.ok) {
    const copy = new Response(res.body, res);
    copy.headers.set("Cache-Control", `public, max-age=${ttl}`);
    ctx.waitUntil(cache.put(key, copy.clone()));
    return copy;
  }
  return res;
}

function kakao(env, path, params) {
  return fetch(`${KAKAO}${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `KakaoAK ${env.KAKAO_REST_KEY}` },
  });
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
          kakaoRestKey: !!env.KAKAO_REST_KEY,
          allowedOrigin: env.ALLOWED_ORIGIN || null,
        }, 200, c);
      }

      // --- TAGO (버스 정류장/도착/위치) ---
      if (TAGO_ROUTES[p]) {
        if (!env.DATA_GO_KR_KEY) return json({ error: "DATA_GO_KR_KEY 미설정" }, 500, c);
        const r = TAGO_ROUTES[p];
        const q = new URLSearchParams({ serviceKey: env.DATA_GO_KR_KEY, _type: "json", numOfRows: "50", pageNo: "1" });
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

      if (!env.KAKAO_REST_KEY && p.startsWith("/api/")) return json({ error: "KAKAO_REST_KEY 미설정" }, 500, c);

      // --- 카카오 장소 검색 (이름 -> 좌표, 대전시청 반경 30km 우선) ---
      if (p === "/api/geocode") {
        const query = need("q");
        if (!query) return json({ error: "missing q" }, 400, c);
        const res = await kakao(env, "/v2/local/search/keyword.json", {
          query, x: "127.3845", y: "36.3504", radius: "20000", sort: "accuracy", size: "5",
        });
        return json(await res.text(), res.status, c);
      }

      // --- 카카오 대중교통 경로 (문서: developers.kakao.com/docs/ko/kakaomap/rest-api) ---
      if (p === "/api/route") {
        const q = {};
        for (const k of ["start_x", "start_y", "end_x", "end_y"]) {
          const v = need(k);
          if (!v) return json({ error: `missing ${k}` }, 400, c);
          q[k] = v;
        }
        for (const k of ["s_name", "e_name"]) if (need(k)) q[k] = need(k);
        const res = await kakao(env, "/v2/routing/publictraffic", q);
        return json(await res.text(), res.status, c);
      }

      return json({ error: "not found" }, 404, c);
    } catch (e) {
      return json({ error: String(e) }, 502, c);
    }
  },
};
