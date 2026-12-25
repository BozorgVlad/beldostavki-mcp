import { setTimeout as sleep } from "node:timers/promises";
import { problem, sum } from "./compare.js";
import { type Failure, failure, NotAttempted, ShopError, SiteChanged, Unreachable } from "./errors.js";
import { closest, isCandidate, mayBeSame, queryFor } from "./match.js";
import { checkId, clean, each, errorsOf, list, number, orNothing, round2 } from "./stores/shared.js";
import { type Site, SiteApi } from "./stores/site-api.js";
import type { Outcome, Product, Store, StoreName } from "./stores/types.js";

const INFOPRICE: Site = { store: "infoprice", base: "https://api.infoprice.by/", headers: {}, auth: () => ({}), message: () => undefined };
/** Prices there are days old, so an answer is as good a few hours later. */
const KEEP_MS = 6 * 3_600_000;
/** Between the starts of two requests. */
const INTERVAL_MS = 500;

interface Offer { chain: string; name: string; shop: string; price: number; date: string; promo: boolean }
/** Goods on Infoprice. A `Product` too, so that the rules for the same goods in two stores work here. */
interface ShelfGoods extends Product { offers: Offer[] }

/** Infoprice.by: what goods cost on the shelves of one shop of each chain in Minsk. */
export class Infoprice {
  readonly #api: SiteApi;
  readonly #known = new Map<string, { until: number; goods: ShelfGoods[] }>();
  #last: Promise<unknown> = Promise.resolve();
  #nextRequestAt = 0;

  constructor(fetchFn: typeof fetch = fetch, private readonly intervalMs = INTERVAL_MS) {
    this.#api = new SiteApi(INFOPRICE, undefined, fetchFn);
  }

  /** One request at a time. A repeated call goes on from memory where the first one stopped. */
  find(query: string, signal?: AbortSignal): Promise<ShelfGoods[]> {
    const run = this.#last.then(async () => {
      for (const [q, { until }] of this.#known) if (until <= Date.now()) this.#known.delete(q);
      const known = this.#known.get(query);
      if (known) return known.goods;
      if (!signal?.aborted) await sleep(this.#nextRequestAt - performance.now());
      this.#nextRequestAt = performance.now() + this.intervalMs;
      const goods = await this.#search(query, signal);
      this.#known.set(query, { until: Date.now() + KEEP_MS, goods });
      return goods;
    });
    this.#last = run.catch(() => {});
    return run;
  }

  // ponytail: the first page only, about 45 goods. Read the next one if goods of a large brand are often not found.
  async #search(query: string, signal?: AbortSignal): Promise<ShelfGoods[]> {
    // The site refuses a shorter list. The С in "CompareСontractorId" is Cyrillic there, and the key of its page may be empty.
    const Data = { ContractorId: "", GoodsGroupId: "", Page: "", Search: query, OrderBy: 0, OrderByContractor: 0, "CompareСontractorId": 72631, CatalogType: 1, IsAgeLimit: 1, IsPromotionalPrice: 0 };
    const answer = await this.#api.call<any>("POST", "InfoPrice.Goods", { body: { CRC: "", Packet: { FromId: "10003001", ServerKey: "", Data } }, guest: true, signal });
    try {
      return goodsIn(answer);
    } catch (e) {
      throw e instanceof ShopError ? e : new SiteChanged("infoprice", "a broken list");
    }
  }
}

function goodsIn(answer: any): ShelfGoods[] {
  const table = answer?.Table?.[0];
  const amount = table?.GeneralData?.[0]?.AmountGoods;
  if (typeof amount !== "number") throw new SiteChanged("infoprice", "no AmountGoods");
  if (!amount) return [];
  const chains = new Map(list<any>("infoprice", table.TradingCompany, "TradingCompany").map((c) => [String(c.ContractorId), clean(c.ContractorName, 40)]));
  return list<any>("infoprice", table.GoodsOffer, "GoodsOffer").map((g) => {
    const name = clean(g.GoodsName, 200) ?? "";
    const offers = list<any>("infoprice", g.Offers, "Offers").map((o): Offer => {
      const chain = String(o.ContractorId);
      const chainName = chains.get(chain);
      if (!chainName) throw new SiteChanged("infoprice", "an unknown chain");
      return { chain, name: chainName, shop: clean(o.AddressShop, 100) ?? "", price: number("infoprice", o.Price, "price"), date: isoDay(o.MonitoringDate), promo: o.IsPromotionalPrice > 0 };
    });
    // The brand has no field of its own, but most names have it in quotes.
    return { id: String(g.GoodsId), name, brand: /"([^"]+)"/.exec(name)?.[1], byWeight: false, available: true, offers: offers.filter((o) => o.price > 0) };
  });
}

/** "22.12.2026" */
const isoDay = (value: unknown) => /^(\d\d)\.(\d\d)\.(\d{4})$/.exec(String(value))?.slice(1).reverse().join("-") ?? "";

/** Infoprice's ContractorId for the chain of each store. */
const CHAIN: Record<StoreName, string> = { edostavka: "72517", gippo: "72511", green: "72526" };
const MAX_CANDIDATES = 3;

/** What became of one product. */
interface Found {
  product?: Product;
  /** The same goods on the shelf. */
  goods?: ShelfGoods;
  /** The agent has not seen the name of what a barcode found. */
  shelfName?: string;
  candidates?: ShelfGoods[];
  failed?: Failure;
  waiting?: true;
}
/** A product with a shelf price. The sums are for its quantity. */
interface Counted { id: string; name: string; quantity: number; inStore: number; inStoreWithCard?: number; shelfName?: string; offers: Offer[] }
interface ShelfItem { id: string; quantity: number; pick?: string }

/** What products of a store cost there and on the shelf. Only goods with an equal barcode or picked by the agent are counted. */
export async function shelfPrices(store: StoreName, shop: Store, infoprice: Infoprice, items: ShelfItem[], signal: AbortSignal, allChains = false) {
  for (const { id } of items) checkId(shop, store, id);
  if (new Set(items.map((i) => i.id)).size < items.length) throw new ShopError("A product is given twice. Join its quantities.");

  const { products, note } = await shop.products(items.map((i) => i.id), signal);
  const errors = errorsOf(products);
  const lost = errors.find((e) => e instanceof Unreachable || e instanceof NotAttempted);
  if (lost && errors.length === products.length) throw lost;
  const codes = await codesOf(shop, items.flatMap(({ pick }, i) => ("value" in products[i]! && !pick && !products[i].value.byWeight ? [products[i].value] : [])), signal);

  const offersOf = (g: ShelfGoods) => g.offers.filter((o) => allChains || o.chain === CHAIN[store]);
  const failed = (e: ShopError): Found => (e instanceof Unreachable || e instanceof NotAttempted ? { waiting: true } : { failed: failure(e) });
  /** Some codes give an error there: then only the name is left. */
  const byCode = (code: string) =>
    infoprice.find(code, signal).catch((e) => {
      if (e instanceof SiteChanged) return [];
      throw e;
    });
  const found = await each(items.map((item, i) => ({ ...item, answer: products[i]! })), async ({ id, quantity, pick, answer }): Promise<Found> => {
    // Thrown, it would stop the search for the others.
    if ("error" in answer) return failed(answer.error);
    const product = answer.value;
    if (product.byWeight) return { product };
    const reason = problem(product, quantity);
    if (reason) throw new ShopError(reason);
    const code = pick ? undefined : codes.get(id);
    const [same, ...others] = code ? await byCode(code) : [];
    // The answer does not repeat the code, so it has to be one product that does not contradict.
    if (same && !others.length && mayBeSame(product, same) && offersOf(same).length) return { product, goods: same, shelfName: same.name };
    const similar = (await infoprice.find(queryFor(product), signal)).filter((g) => isCandidate(product, g) && offersOf(g).length);
    if (!pick) return { product, candidates: closest(product, similar).slice(0, MAX_CANDIDATES) };
    const goods = similar.find((g) => g.id === pick);
    if (!goods) throw new ShopError(`There is no candidate ${pick} for this product. Take pick from its own candidates, with the same allChains.`);
    return { product, goods };
  });

  const stopped = errorsOf(found).find((e) => e instanceof Unreachable);
  if (stopped && !found.some((o) => "value" in o)) throw stopped;
  const rows = items.map(({ id, quantity }, i) => {
    const o = found[i]!;
    return { id, quantity, ...("value" in o ? o.value : failed(o.error)) };
  });
  const priceAt = (offers: Offer[], times = 1) => Object.fromEntries(offers.map((o) => [o.name, round2(o.price * times)]));
  const counted = rows.flatMap(({ id, quantity, product, goods, shelfName }): Counted[] => {
    if (!product || !goods) return [];
    const { name, price, priceWithCard } = product;
    return [{ id, name, quantity, inStore: round2(price! * quantity), inStoreWithCard: priceWithCard && round2(priceWithCard * quantity), shelfName, offers: offersOf(goods) }];
  });
  const goods = counted.map(({ offers, ...line }) => ({
    ...line,
    ...priceAt(offers, line.quantity),
    promo: offers.filter((o) => o.promo).map((o) => o.name).join(", ") || undefined,
  }));
  const searched = rows.filter((r) => r.candidates);
  const choose = searched.filter((r) => r.candidates!.length).map(({ id, product, candidates }) => ({
    id,
    name: product!.name,
    price: product!.price,
    candidates: candidates!.map((g) => ({ pick: g.id, name: g.name, ...priceAt(offersOf(g)) })),
  }));
  const names = (of: typeof rows) => orNothing(of.map((r) => r.product!.name));

  return {
    store,
    note,
    counted: `${counted.length} of ${items.length}`,
    totals: orNothing(totalsOf(counted)),
    goods: orNothing(goods),
    choose: orNothing(choose),
    notFound: names(searched.filter((r) => !r.candidates!.length)),
    soldByWeight: names(rows.filter((r) => r.product?.byWeight)),
    failed: orNothing(rows.flatMap(({ id, failed }) => (failed ? [{ id, ...failed }] : []))),
    stopped: (stopped ?? errors.find((e) => e instanceof Unreachable))?.message,
    notAttempted: orNothing(rows.flatMap(({ id, waiting }) => (waiting ? [id] : []))),
  };
}

/** The first barcode of each product that has one. Without them the goods are looked for by name. */
async function codesOf(shop: Store, products: Product[], signal: AbortSignal): Promise<Map<string, string>> {
  let extra: Outcome<string[]>[] = [];
  try {
    if (shop.barcodes && products.length) extra = await shop.barcodes(products.map((p) => p.id), signal);
  } catch (e) {
    if (!(e instanceof ShopError)) throw e;
  }
  return new Map(products.flatMap((p, i) => {
    const answer = extra[i];
    const code = (answer && "value" in answer ? answer.value : p.barcodes)?.[0];
    return code ? [[p.id, code]] : [];
  }));
}

/** For each chain, the sums over the goods that it has. */
function totalsOf(counted: Counted[]) {
  const all = counted.flatMap(({ offers, ...line }) => offers.map((offer) => ({ ...line, offer })));
  return [...new Set(all.map((l) => l.offer.chain))].map((chain) => {
    const lines = all.filter((l) => l.offer.chain === chain);
    const { name, shop } = lines[0]!.offer;
    const inStore = sum(lines.map((l) => l.inStore));
    const onShelf = sum(lines.map((l) => round2(l.offer.price * l.quantity)));
    const days = lines.map((l) => l.offer.date).filter(Boolean).sort();
    return {
      chain: name,
      shop,
      goods: lines.length,
      inStore,
      inStoreWithCard: lines.some((l) => l.inStoreWithCard) ? sum(lines.map((l) => l.inStoreWithCard ?? l.inStore)) : undefined,
      onShelf,
      difference: round2(inStore - onShelf),
      checked: days[0] === days.at(-1) ? days[0] : `${days[0]} to ${days.at(-1)}`,
    };
  }).sort((a, b) => b.goods - a.goods);
}
