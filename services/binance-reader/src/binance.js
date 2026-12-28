// This directory is the entire deployable artifact. check.mjs verifies the IDs
// against the app catalog without shipping the site or its dependencies.
export const portfolios = new Map([
  ["5075281354358777856", "monitor"],
  ["4751838302089254401", "monitor"],
  ["5108371059752839168", "monitor"],
  ["5221328836951983617", "history"],
  ["5170016259600335617", "replay"],
  ["4532994172262753536", "replay"],
  ["4892870556182209281", "replay"],
  ["4788776444236355328", "replay"],
]);

const root = "https://www.binance.com/bapi/futures/v1/";
const copy = root + "friendly/future/copy-trade/";
const lead = copy + "lead-portfolio/";
const fields = (row, keys) => Object.fromEntries(keys.map(key => [key, row[key]]));
const only = (query, keys) => Object.keys(query).every(key => keys.includes(key));
const orderKeys = ["symbol", "executedQty", "side", "positionSide", "orderUpdateTime", "avgPrice", "totalPnl"];
const historyKeys = ["positionId", "symbol", "side", "opened", "closed", "status", "closedVolume", "updateTime",
  "maxOpenInterest", "avgCost", "avgClosePrice", "closingPnl", "roi", "leverage"];
const positionKeys = ["symbol", "positionAmount", "positionSide", "collateral", "entryPrice", "markPrice",
  "leverage", "unrealizedProfit", "positionInitialMargin", "margin", "openTime", "takeProfitPrice", "stopLossPrice"];

export class SourceError extends Error {
  constructor(endpoint, status, retryAfter, code) {
    super("Binance read failed");
    this.endpoint = endpoint;
    this.status = status;
    if (typeof code === "string" && /^-?\d{1,12}$/.test(code)) this.code = code;
    if (retryAfter && /^\d{1,6}$/.test(retryAfter)) this.retryAfter = Number(retryAfter);
  }
}

async function read(send, endpoint, url, body) {
  let res;
  try {
    res = await send(url, {
      headers: { Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4500),
    });
    if (!res.ok || !res.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      await res.body?.cancel();
      throw new SourceError(endpoint, res.status, res.headers.get("retry-after"));
    }
    const payload = await res.json();
    if ((endpoint === "premiumIndex" || endpoint === "markPriceKlines") && Array.isArray(payload)) return payload;
    if (endpoint === "detail" && payload?.code === "11012030" && payload.success === false) return null;
    if (payload?.code === "000000" && payload.success === true && payload.data != null) return payload.data;
    throw new SourceError(endpoint, res.status, res.headers.get("retry-after"), payload?.code);
  } catch (error) {
    if (error instanceof SourceError) throw error;
  }
  throw new SourceError(endpoint, res?.status ?? 0);
}

function page(data, number, size, keys, endpoint) {
  if (!Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.list) ||
      data.list.length !== Math.min(size, Math.max(0, data.total - (number - 1) * size))) throw new SourceError(endpoint, 200);
  return { total: data.total, list: data.list.map(row => fields(row, keys)) };
}

async function detail(send, id) {
  const row = await read(send, "detail", lead + "detail?portfolioId=" + id);
  if (row !== null && (row.leadPortfolioId !== id || !["PUBLIC","PRIVATE"].includes(row.portfolioType)))
    throw new SourceError("detail", 200);
  return row;
}

export async function lookup(input, send) {
  const { op, id, name, pageNumber = 1 } = input;
  if (op === "detail" && only(input, ["op","id"]) && typeof id === "string" &&
      /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n) {
    const row = await detail(send, id);
    return { op, detail: row?.portfolioType === "PUBLIC" ? fields(row, ["leadPortfolioId","portfolioType","nickname","nickName"]) : null };
  }
  if (op !== "search" || !only(input, ["op","name","pageNumber"]) || typeof name !== "string" ||
      !name.trim() || name.length > 80 || /\p{Cc}/u.test(name) || ![1,2,3].includes(pageNumber)) return;
  const data = await read(send, "query-list", copy + "home-page/query-list", {
    pageNumber, pageSize: 20, timeRange: "30D", dataType: "ROI", favoriteOnly: false, hideFull: false,
    nickname: name.trim().normalize("NFC"), order: "DESC", apiKeyOnly: false,
  });
  return { op, pageNumber, search: page(data, pageNumber, 20, ["nickname","leadPortfolioId","portfolioType"], "query-list") };
}

async function history(send, id, endpoint, pageNumber, pageSize) {
  const orders = endpoint === "order-history";
  const data = await read(send, endpoint, lead + endpoint, {
    portfolioId: id, pageNumber, pageSize, ...(!orders && { sort: "LATEST" }),
  });
  return page(data, pageNumber, pageSize, orders ? orderKeys : historyKeys, endpoint);
}

export async function collect(input, send) {
  const { op, id, pageNumber = 1, size = 200 } = input;
  if (op === "markBars" && only(input, ["op", "symbol", "start", "end"])) {
    const { symbol, start, end } = input;
    if (typeof symbol !== "string" || !/^[A-Z0-9_]{1,32}USD[TC]$/.test(symbol) ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start % 60000 || end % 60000 ||
        start < Date.now() - 3 * 86400000 || end > Date.now() || end <= start || end - start > 499 * 60000) return;
    const limit = (end - start) / 60000;
    const bars = await read(send, "markPriceKlines", "https://www.binance.com/fapi/v1/markPriceKlines" +
      "?interval=1m&symbol=" + symbol + "&startTime=" + start + "&endTime=" + (end - 1) + "&limit=" + limit);
    if (bars.length > limit || !bars.every(b => Array.isArray(b) && b.length >= 7)) throw new SourceError("markPriceKlines", 200);
    return { op, symbol, start, end, bars: bars.map(b => b.slice(0, 7)) };
  }
  if (!portfolios.has(id)) return;
  const single = op === "history" && only(input, ["op","id","pageNumber"]) &&
    Number.isSafeInteger(pageNumber) && pageNumber > 0 && pageNumber <= 999999;
  const mode = portfolios.get(id);
  const { symbols } = input;
  if (symbols !== undefined && !(mode === "replay" && size === 20 && Array.isArray(symbols) &&
    symbols.length <= 20 && symbols.every(s => typeof s === "string" && /^[A-Z0-9_\p{Script=Han}]{1,32}(USDT|USDC)$/u.test(s)))) return;
  if (!single && !(op === "snapshot" && only(input, ["op","id","size","symbols"]) && [20,200].includes(size))) return;
  const row = await detail(send, id);
  if (row?.portfolioType !== "PUBLIC") throw new SourceError("visibility", 200);
  if (single) return { op, id, pageNumber, history: await history(send, id, "position-history", pageNumber, 100) };
  if (typeof row.positionShow !== "boolean") throw new SourceError("detail", 200);
  const result = { op, id, size, detail: fields(row, ["leadPortfolioId","portfolioType","nickname","nickName",
    "positionShow","marginBalance","initInvestAsset"]) };
  const fullHistory = mode !== "monitor" && size === 200;
  const maxPages = mode === "replay" ? 4 : 3;
  const orders = [await history(send, id, "order-history", 1, size)];
  result.orders = orders;
  // Keep pagination bounded and space out successive order reads.
  if (fullHistory) {
    for (let n = 2; n <= maxPages && (n - 1) * size < orders[0].total; n++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      orders.push(await history(send, id, "order-history", n, size));
    }
  }
  result.periods = [await history(send, id, "position-history", 1, 200)];
  if (fullHistory) {
    for (let n = 2; n <= maxPages && (n - 1) * 200 < result.periods[0].total; n++)
      result.periods.push(await history(send, id, "position-history", n, 200));
  }
  const perf = await read(send, "performance", root + "public/future/copy-trade/lead-portfolio/performance?portfolioId=" + id + "&timeRange=30D");
  if (perf.timeRange !== "30D" || !["number","string"].includes(typeof perf.roi) ||
      !String(perf.roi).trim() || !Number.isFinite(Number(perf.roi))) throw new SourceError("performance", 200);
  for (const batch of [orders, result.periods]) {
    if (batch.some(part => part.total !== batch[0].total)) throw new SourceError("pagination", 200);
  }
  result.performance = fields(perf, ["roi","timeRange","winOrders","totalOrder"]);
  if (row.positionShow === true) {
    const current = await read(send, "positions", copy + "lead-data/positions?portfolioId=" + id);
    if (!Array.isArray(current)) throw new SourceError("positions", 200);
    result.positions = current.map(p => fields(p, positionKeys));
  } else if (mode === "replay") {
    const requested = new Set([...orders, ...result.periods].flatMap(p => p.list.map(t => t.symbol)));
    for (const symbol of symbols ?? []) requested.add(symbol);
    const marks = await read(send, "premiumIndex", "https://www.binance.com/fapi/v1/premiumIndex");
    result.marks = marks.filter(m => requested.has(m.symbol)).map(m => fields(m, ["symbol","markPrice","time"]));
  }
  return result;
}
