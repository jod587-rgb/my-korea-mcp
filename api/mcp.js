// api/mcp.js — my-korea-mcp (Vercel Zero-Config Streamable HTTP MCP)

const AD_HARD_KEYWORDS = [
  "협찬", "제공받아", "제공 받아", "체험단", "소정의 원고료", "원고료를",
  "포스팅 알바", "서포터즈", "기자단", "무상 제공", "무료 제공", "업체로부터",
  "광고를 포함", "유료광고", "파트너스 활동", "쿠팡 파트너스", "수수료를 제공",
  "레뷰", "강남맛집", "디너의여왕", "서울오빠", "미블", "체뷰", "리뷰노트"
];
const AD_SOFT_KEYWORDS = ["할인코드", "공동구매", "공구", "문의는 DM", "링크 클릭"];
const AUTHENTIC_KEYWORDS = ["내돈내산", "직접 구매", "솔직 후기", "솔직후기", "재방문", "또간집", "단골", "아쉬운 점", "단점"];

function stripHtml(str = "") {
  return String(str)
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .trim();
}

function getKstToday() {
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10).replace(/-/g, "");
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON response: ${text.slice(0, 200)}`);
  }
}

async function kakaoSearchPlaces({ query, x, y, radius, category_group_code, sort = "accuracy", size = 10 }) {
  const key = process.env.KAKAO_REST_API_KEY;
  if (!key) throw new Error("KAKAO_REST_API_KEY가 설정되지 않았습니다.");
  const params = new URLSearchParams({ query, sort, size: String(Math.min(size, 15)) });
  if (x && y) {
    params.set("x", String(x));
    params.set("y", String(y));
    if (radius) params.set("radius", String(Math.min(radius, 20000)));
  }
  if (category_group_code) params.set("category_group_code", category_group_code);
  const data = await fetchJson(
    `https://dapi.kakao.com/v2/local/search/keyword.json?${params}`,
    { Authorization: `KakaoAK ${key}` }
  );
  return (data.documents || []).map((d) => ({
    name: d.place_name,
    category: d.category_name,
    road_address: d.road_address_name,
    address: d.address_name,
    phone: d.phone,
    x: d.x,
    y: d.y,
    distance_m: d.distance ? Number(d.distance) : null,
    url: d.place_url
  }));
}

async function resolveCoord(input) {
  if (/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(String(input).trim())) {
    return String(input).replace(/\s+/g, "");
  }
  const places = await kakaoSearchPlaces({ query: String(input), size: 1 });
  if (!places.length) throw new Error(`장소를 찾을 수 없습니다: ${input}`);
  return `${places[0].x},${places[0].y}`;
}

async function kakaoDirections({ origin, destination, departure_time, priority = "RECOMMEND" }) {
  const key = process.env.KAKAO_REST_API_KEY;
  if (!key) throw new Error("KAKAO_REST_API_KEY가 설정되지 않았습니다.");
  const [origCoord, destCoord] = await Promise.all([resolveCoord(origin), resolveCoord(destination)]);
  const params = new URLSearchParams({ origin: origCoord, destination: destCoord, priority });
  const isFuture = Boolean(departure_time);
  if (isFuture) params.set("departure_time", String(departure_time));
  const endpoint = isFuture
    ? "https://apis-navi.kakaomobility.com/v1/future/directions"
    : "https://apis-navi.kakaomobility.com/v1/directions";
  const data = await fetchJson(`${endpoint}?${params}`, { Authorization: `KakaoAK ${key}` });
  const route = data.routes?.[0];
  if (!route || route.result_code !== 0) {
    throw new Error(route?.result_msg || "길찾기 결과를 찾을 수 없습니다.");
  }
  const s = route.summary;
  return {
    origin: { input: origin, coord: origCoord },
    destination: { input: destination, coord: destCoord },
    mode: isFuture ? `미래출발(${departure_time})` : "실시간",
    distance_km: Number((s.distance / 1000).toFixed(1)),
    duration_min: Math.round(s.duration / 60),
    taxi_fare_krw: s.fare?.taxi ?? null,
    toll_fare_krw: s.fare?.toll ?? null
  };
}

async function daumSearch({ query, type = "blog", sort = "accuracy", size = 10 }) {
  const key = process.env.KAKAO_REST_API_KEY;
  if (!key) throw new Error("KAKAO_REST_API_KEY가 설정되지 않았습니다.");
  const safeType = ["blog", "cafe", "web"].includes(type) ? type : "blog";
  const params = new URLSearchParams({ query, sort, size: String(Math.min(size, 20)) });
  const data = await fetchJson(
    `https://dapi.kakao.com/v2/search/${safeType}?${params}`,
    { Authorization: `KakaoAK ${key}` }
  );
  return (data.documents || []).map((d) => ({
    title: stripHtml(d.title),
    contents: stripHtml(d.contents),
    source: d.blogname || d.cafename || "",
    datetime: d.datetime,
    url: d.url
  }));
}

async function naverCleanReviews({ query, source = "blog", sort = "sim", limit = 10 }) {
  const id = process.env.NAVER_CLIENT_ID;
  const secret = process.env.NAVER_CLIENT_SECRET;
  if (!id || !secret) throw new Error("NAVER_CLIENT_ID / NAVER_CLIENT_SECRET가 설정되지 않았습니다.");
  const path = source === "cafe" ? "cafearticle" : "blog";
  const fetchCount = Math.min(Math.max(limit * 3, 25), 50);
  const params = new URLSearchParams({ query, display: String(fetchCount), sort });
  const data = await fetchJson(
    `https://naverapihub.apigw.ntruss.com/search/v1/${path}?${params}`,
    { "X-NCP-APIGW-API-KEY-ID": id, "X-NCP-APIGW-API-KEY": secret }
  );
  let filteredOut = 0;
  const cleaned = [];
  for (const item of data.items || []) {
    const title = stripHtml(item.title);
    const desc = stripHtml(item.description);
    const full = `${title} ${desc}`;
    if (AD_HARD_KEYWORDS.some((kw) => full.includes(kw))) {
      filteredOut++;
      continue;
    }
    const isAuthentic = AUTHENTIC_KEYWORDS.some((kw) => full.includes(kw));
    const isSoftAd = AD_SOFT_KEYWORDS.some((kw) => full.includes(kw));
    const score = (isAuthentic ? 2 : 0) - (isSoftAd ? 1 : 0);
    cleaned.push({
      title,
      description: desc,
      author: item.bloggername || item.cafename || "",
      date: item.postdate || "",
      trust_tag: isAuthentic ? "내돈내산/솔직후기" : isSoftAd ? "홍보주의" : "일반",
      link: item.link,
      _score: score
    });
  }
  cleaned.sort((a, b) => b._score - a._score);
  return {
    source: path,
    total_fetched: (data.items || []).length,
    filtered_ad_count: filteredOut,
    items: cleaned.slice(0, limit).map(({ _score, ...rest }) => rest)
  };
}

async function naverGeneralSearch({ query, type = "local", sort = "sim", display = 10 }) {
  const id = process.env.NAVER_CLIENT_ID;
  const secret = process.env.NAVER_CLIENT_SECRET;
  if (!id || !secret) throw new Error("NAVER_CLIENT_ID / NAVER_CLIENT_SECRET가 설정되지 않았습니다.");
  const safeType = ["local", "news", "kin", "image"].includes(type) ? type : "local";
  const maxDisp = safeType === "local" ? 5 : 20;
  const params = new URLSearchParams({ query, display: String(Math.min(display, maxDisp)) });
  if (safeType !== "local") params.set("sort", sort);
  const data = await fetchJson(
    `https://naverapihub.apigw.ntruss.com/search/v1/${safeType}?${params}`,
    { "X-NCP-APIGW-API-KEY-ID": id, "X-NCP-APIGW-API-KEY": secret }
  );
  return (data.items || []).map((it) => ({
    title: stripHtml(it.title),
    description: stripHtml(it.description || it.category || ""),
    address: it.roadAddress || it.address || undefined,
    pubDate: it.pubDate || undefined,
    link: it.originallink || it.link
  }));
}

async function tourSearch({ mode = "keyword", keyword, x, y, radius = 5000, start_date, end_date, area_code, content_type_id, num_of_rows = 10 }) {
  const key = process.env.DATA_GO_KR_KEY;
  if (!key) throw new Error("DATA_GO_KR_KEY가 설정되지 않았습니다.");
  const params = new URLSearchParams({
    serviceKey: key,
    MobileOS: "ETC",
    MobileApp: "MyKoreaMCP",
    _type: "json",
    numOfRows: String(Math.min(num_of_rows, 20)),
    pageNo: "1"
  });
  let op = "searchKeyword2";
  if (mode === "nearby") {
    op = "locationBasedList2";
    params.set("mapX", String(x));
    params.set("mapY", String(y));
    params.set("radius", String(Math.min(radius, 20000)));
    if (content_type_id) params.set("contentTypeId", String(content_type_id));
  } else if (mode === "festival") {
    op = "searchFestival2";
    params.set("eventStartDate", String(start_date || getKstToday()));
    if (end_date) params.set("eventEndDate", String(end_date));
    if (area_code) params.set("areaCode", String(area_code));
  } else {
    params.set("keyword", String(keyword || ""));
    if (area_code) params.set("areaCode", String(area_code));
    if (content_type_id) params.set("contentTypeId", String(content_type_id));
  }
  const data = await fetchJson(`https://apis.data.go.kr/B551011/KorService2/${op}?${params}`);
  const raw = data?.response?.body?.items?.item;
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return items.map((i) => ({
    content_id: i.contentid,
    content_type_id: i.contenttypeid,
    title: i.title,
    address: [i.addr1, i.addr2].filter(Boolean).join(" "),
    tel: i.tel || "",
    x: i.mapx,
    y: i.mapy,
    event_start: i.eventstartdate || undefined,
    event_end: i.eventenddate || undefined,
    image: i.firstimage || undefined
  }));
}

async function tourDetail({ content_id, content_type_id }) {
  const key = process.env.DATA_GO_KR_KEY;
  if (!key) throw new Error("DATA_GO_KR_KEY가 설정되지 않았습니다.");
  const base = {
    serviceKey: key,
    MobileOS: "ETC",
    MobileApp: "MyKoreaMCP",
    _type: "json",
    contentId: String(content_id)
  };
  const commonParams = new URLSearchParams(base);
  const introParams = new URLSearchParams({ ...base, contentTypeId: String(content_type_id) });
  const [commonRes, introRes] = await Promise.all([
    fetchJson(`https://apis.data.go.kr/B551011/KorService2/detailCommon2?${commonParams}`),
    fetchJson(`https://apis.data.go.kr/B551011/KorService2/detailIntro2?${introParams}`)
  ]);
  const c = (Array.isArray(commonRes?.response?.body?.items?.item)
    ? commonRes.response.body.items.item[0]
    : commonRes?.response?.body?.items?.item) || {};
  const intro = (Array.isArray(introRes?.response?.body?.items?.item)
    ? introRes.response.body.items.item[0]
    : introRes?.response?.body?.items?.item) || {};
  return {
    title: c.title,
    address: [c.addr1, c.addr2].filter(Boolean).join(" "),
    tel: c.tel || "",
    homepage: stripHtml(c.homepage || ""),
    overview: stripHtml(c.overview || ""),
    details: Object.fromEntries(
      Object.entries(intro)
        .filter(([k, v]) => v && !["contentid", "contenttypeid"].includes(k))
        .map(([k, v]) => [k, stripHtml(v)])
    )
  };
}

const TOOLS = [
  {
    name: "kakao_search_places",
    description: "카카오맵 키워드·카테고리 장소 검색 (음식점 FD6, 카페 CE7, 관광명소 AT4, 주차장 PK6 등)",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색 키워드 (예: 동탄 냉면, 성수 카페)" },
        x: { type: "string", description: "중심 경도 (선택)" },
        y: { type: "string", description: "중심 위도 (선택)" },
        radius: { type: "number", description: "반경 미터, 최대 20000 (선택)" },
        category_group_code: { type: "string", description: "FD6(음식점), CE7(카페), AT4(관광), PK6(주차장) 등" },
        sort: { type: "string", enum: ["accuracy", "distance"] },
        size: { type: "number", description: "결과 개수 (최대 15)" }
      },
      required: ["query"]
    }
  },
  {
    name: "kakao_directions",
    description: "카카오모빌리티 자동차 길찾기 (실시간 또는 미래 출발시각 소요시간·거리·통행료·택시비)",
    inputSchema: {
      type: "object",
      properties: {
        origin: { type: "string", description: "출발지 장소명 또는 '경도,위도'" },
        destination: { type: "string", description: "도착지 장소명 또는 '경도,위도'" },
        departure_time: { type: "string", description: "미래 출발시각 YYYYMMDDHHMM (선택)" },
        priority: { type: "string", enum: ["RECOMMEND", "TIME", "DISTANCE"] }
      },
      required: ["origin", "destination"]
    }
  },
  {
    name: "daum_search",
    description: "다음 블로그·카페·웹 교차검색",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", enum: ["blog", "cafe", "web"] },
        sort: { type: "string", enum: ["accuracy", "recency"] },
        size: { type: "number" }
      },
      required: ["query"]
    }
  },
  {
    name: "naver_search_clean_reviews",
    description: "네이버 블로그·카페 검색 (협찬·체험단 3단계 필터링 + 내돈내산 솔직후기 우선 정렬)",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        source: { type: "string", enum: ["blog", "cafe"] },
        sort: { type: "string", enum: ["sim", "date"] },
        limit: { type: "number", description: "반환 개수 (기본 10)" }
      },
      required: ["query"]
    }
  },
  {
    name: "naver_search_general",
    description: "네이버 지역(local)·뉴스(news)·지식iN(kin)·이미지(image) 검색",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", enum: ["local", "news", "kin", "image"] },
        sort: { type: "string", enum: ["sim", "date"] },
        display: { type: "number" }
      },
      required: ["query"]
    }
  },
  {
    name: "tour_search",
    description: "한국관광공사 TourAPI v2 검색 (keyword 키워드 / nearby 반경 / festival 날짜별 축제)",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["keyword", "nearby", "festival"] },
        keyword: { type: "string" },
        x: { type: "string", description: "경도 (nearby 모드)" },
        y: { type: "string", description: "위도 (nearby 모드)" },
        radius: { type: "number", description: "반경 m (기본 5000)" },
        start_date: { type: "string", description: "YYYYMMDD (festival 모드)" },
        end_date: { type: "string", description: "YYYYMMDD (선택)" },
        area_code: { type: "string", description: "1 서울, 31 경기, 32 강원 등" },
        content_type_id: { type: "string", description: "12 관광지, 14 문화시설, 15 축제, 39 음식점" },
        num_of_rows: { type: "number" }
      }
    }
  },
  {
    name: "tour_detail",
    description: "한국관광공사 관광지·축제 상세정보 (개요·운영시간·휴무일·주차·요금 통합 조회)",
    inputSchema: {
      type: "object",
      properties: {
        content_id: { type: "string" },
        content_type_id: { type: "string" }
      },
      required: ["content_id", "content_type_id"]
    }
  }
];

const HANDLERS = {
  kakao_search_places: kakaoSearchPlaces,
  kakao_directions: kakaoDirections,
  daum_search: daumSearch,
  naver_search_clean_reviews: naverCleanReviews,
  naver_search_general: naverGeneralSearch,
  tour_search: tourSearch,
  tour_detail: tourDetail
};

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  if (!method) return null;
  if (method.startsWith("notifications/")) return null;
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "my-korea-mcp", version: "1.0.0" }
      }
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  if (method === "tools/call") {
    const fn = HANDLERS[params?.name];
    if (!fn) {
      return { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: `Unknown tool: ${params?.name}` }] } };
    }
    try {
      const result = await fn(params?.arguments || {});
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } };
    } catch (err) {
      return { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: `Error: ${err.message}` }] } };
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method === "DELETE") return res.status(200).json({ ok: true });

  const expectedToken = process.env.MCP_SECRET_TOKEN;
  if (expectedToken && req.query?.token !== expectedToken) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (req.method === "GET") {
    if ((req.headers.accept || "").includes("text/event-stream")) {
      return res.status(405).json({ error: "SSE not supported; use POST" });
    }
    return res.status(200).json({ status: "ok", server: "my-korea-mcp", tools: TOOLS.length });
  }

  if (req.method !== "POST") return res.status(405).json({ error: "Method Not Allowed" });

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { return res.status(400).json({ error: "Invalid JSON" }); }
  }

  if (Array.isArray(body)) {
    const results = (await Promise.all(body.map(handleRpc))).filter(Boolean);
    return results.length ? res.status(200).json(results) : res.status(202).end();
  }

  const reply = await handleRpc(body);
  return reply ? res.status(200).json(reply) : res.status(202).end();
};
