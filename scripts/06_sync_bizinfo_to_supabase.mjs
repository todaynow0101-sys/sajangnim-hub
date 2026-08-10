// ============================================================
// 기업마당 지원사업 공고를 가져와서 Supabase policy_programs 테이블에 저장(upsert)
// GitHub Actions에서 주기적으로 자동 실행됨
// ============================================================

const BIZINFO_SERVICE_KEY = process.env.BIZINFO_SERVICE_KEY;
const PAYLOG_URL = process.env.PAYLOG_URL;
const PAYLOG_SERVICE_KEY = process.env.PAYLOG_SERVICE_KEY;

const BASE_URL = "https://apis.data.go.kr/1421000/bizinfo/pblancBsnsService";
const PAGE_SIZE = 100;
const MAX_PAGES = 20; // 안전장치: 최대 2000건까지만 (현재 전체 약 1500건 수준)

if (!BIZINFO_SERVICE_KEY || !PAYLOG_URL || !PAYLOG_SERVICE_KEY) {
  console.error("환경변수(BIZINFO_SERVICE_KEY, PAYLOG_URL, PAYLOG_SERVICE_KEY)가 설정되지 않았습니다.");
  process.exit(1);
}

// "2026-08-27 ~ 2026-08-14" 또는 "20260827 ~ 20260814" 같은 형태를 date로 변환 시도
function parseDatePart(s) {
  if (!s) return null;
  const t = s.trim();
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const compact = t.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  return null;
}

function parsePeriod(raw) {
  if (!raw) return { start: null, end: null };
  const parts = raw.split("~");
  if (parts.length !== 2) return { start: null, end: null };
  return { start: parseDatePart(parts[0]), end: parseDatePart(parts[1]) };
}

async function fetchPage(pageNo) {
  const url = `${BASE_URL}?serviceKey=${BIZINFO_SERVICE_KEY}&dataType=json&numOfRows=${PAGE_SIZE}&pageNo=${pageNo}`;
  const res = await fetch(url);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`페이지 ${pageNo} 응답이 JSON이 아닙니다: ${text.slice(0, 200)}`);
  }
  const container = json?.response?.body ?? json?.response ?? json;
  const rawItems = container?.items ?? container?.jsonArray ?? [];
  // items가 배열로 바로 오는 경우 / {item: [...]}로 한 번 더 감싸진 경우 / 결과 1건이라 {item: {...}} 단일 객체로 오는 경우 다 대응
  let items;
  if (Array.isArray(rawItems)) {
    items = rawItems;
  } else if (Array.isArray(rawItems?.item)) {
    items = rawItems.item;
  } else if (rawItems?.item) {
    items = [rawItems.item];
  } else {
    items = [];
  }
  const totalCount = container?.totalCount ?? 0;
  if (pageNo === 1) {
    console.log("── 응답 최상위 키 ──", Object.keys(json || {}));
    console.log("── container 키 ──", Object.keys(container || {}));
    console.log("── 실제 파싱된 항목 수 ──", items.length);
  }
  return { items, totalCount };
}

function mapItem(item) {
  const { start, end } = parsePeriod(item.reqstBeginEndDe);
  return {
    id: item.pblancId,
    title: item.pblancNm,
    org: item.jrsdInsttNm || item.excInsttNm || null,
    region: "all", // 지역은 구조화된 값이 아니라 hashtags 안에 섞여 있어서, 매칭은 프론트에서 hashtags 텍스트로 처리
    apply_start: start,
    apply_end: end,
    amount_text: null, // 지원금액이 구조화된 필드로 안 내려와서 우선 비워둠
    detail_url: item.pblancUrl || null,
    category: item.pldirSportRealmLclasCodeNm || null,
    hashtags: item.hashtags || null,
    target_name: item.trgetNm || null,
    fetched_at: new Date().toISOString(),
  };
}

async function upsertPrograms(rows) {
  if (rows.length === 0) return;
  const res = await fetch(`${PAYLOG_URL}/rest/v1/policy_programs`, {
    method: "POST",
    headers: {
      apikey: PAYLOG_SERVICE_KEY,
      Authorization: `Bearer ${PAYLOG_SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify(rows),
  });
  if (!res.ok) {
    throw new Error(`저장 실패: ${res.status} ${await res.text()}`);
  }
}

async function main() {
  console.log("── 기업마당 공고 수집 시작 ──");
  let pageNo = 1;
  let totalCount = Infinity;
  let totalSaved = 0;

  while (pageNo <= MAX_PAGES && (pageNo - 1) * PAGE_SIZE < totalCount) {
    const { items, totalCount: tc } = await fetchPage(pageNo);
    totalCount = tc;
    if (items.length === 0) break;

    const rows = items.filter((i) => i.pblancId && i.pblancNm).map(mapItem);
    await upsertPrograms(rows);
    totalSaved += rows.length;
    console.log(`페이지 ${pageNo}: ${rows.length}건 저장 (전체 ${totalCount}건 중)`);
    pageNo += 1;
  }

  console.log(`── 완료: 총 ${totalSaved}건 저장/갱신 ──`);
}

main().catch((err) => {
  console.error("동기화 중 오류:", err.message);
  process.exit(1);
});
