import { ifSignedIn, LoginRequired, ShopError, SiteChanged } from "../errors.js";
import { parseSize, unitPrice } from "../size.js";
import { CHECKOUT, clean, day, each, eachOrder, eachQuery, found, known, list, NO_SAVED_ADDRESS, number, realBarcodes, round2, round3, siteAmount, wholePacks } from "./shared.js";
import { createShortIds, type Ids } from "./short-ids.js";
import { AT_ONCE, type Site, SiteApi } from "./site-api.js";
import type { AddressStore, Amount, Cart, DeliveryAddress, Order, Product, SearchOptions, SearchResult } from "./types.js";
import { cartLine } from "./view.js";

export const GIPPO: Site = {
  store: "gippo",
  base: "https://app.willesden.by/api/",
  headers: { "X-Platform": "web" },
  auth: (session) => ({ Authorization: `Bearer ${session}` }),
  message: (data) => data?.message,
};

const SITE = "https://gippo-market.by";
const CART_URL = `${SITE}/basket`;

// Only the fields we use; the site returns many more.
interface Proposal {
  price: number;
  /** Price of one pack, for goods sold by weight. */
  scale_step_price?: number | null;
  max_qty?: number | null;
  ignore_max_qty?: number;
  /** The price holds only with the loyalty card; `promo_price_before` is the price without it. */
  is_loyalty_promo?: boolean;
  promo_price_before?: string | number | null;
  price_per_unit?: { value: number; unit: string } | null;
}
interface RawMarket {
  id: number;
  title?: string;
  address?: string | null;
  proposal?: Proposal | null;
}
interface RawProduct {
  id: string;
  barcode?: string | null;
  title: string;
  slug?: string;
  breadcrumbs?: { slug: string }[] | null;
  description?: string | null;
  short_name_uom?: string;
  /** Kilograms in one pack. The site counts in these steps. */
  pass_scales_step?: string | number | null;
  is_package?: boolean;
  age_restrict?: { restrict?: boolean } | null;
  rate?: number | null;
  rate_count?: number | null;
  properties?: Record<string, { value?: unknown }>;
  markets?: RawMarket[];
  /** Only inside a cart or an order. `qty` is in pieces or kilograms. */
  basket?: { qty: number; total_price?: number };
}
interface RawAddress {
  id?: string;
  formatted?: string | null;
  locality?: string | null;
  street?: string | null;
  house?: string | null;
  flat?: string | null;
  market_id?: number | string | null;
}
interface RawBasket {
  market?: RawMarket | null;
  address?: RawAddress | null;
  products?: RawProduct[];
  /** Goods the site took out because the store ran out of them. */
  unavailable_products?: RawProduct[];
  products_total?: number;
  delivery_cost?: number;
  package_cost?: number;
  total?: number;
}
interface RawOrder { id: string; status?: string; created_at?: string; is_delivery?: boolean; basket?: RawBasket }

const byWeight = (p: RawProduct) => p.short_name_uom === "КГ";
/** Kilograms in one pack. Without it a product sold by weight cannot be counted. */
const packKg = (p: RawProduct) => (byWeight(p) ? Number(p.pass_scales_step) || undefined : undefined);
/** Pieces or packs. Unknown without a quantity or, for goods sold by weight, without a pack size. */
function packs(p: RawProduct): number | undefined {
  const size = byWeight(p) ? packKg(p) : 1;
  return p.basket?.qty == null || !size ? undefined : round3(p.basket.qty / size);
}
const nameOf = (p: RawProduct) => clean(p.title, 200) ?? `Product ${p.id}`;
const UNITS: Record<string, string> = { кг: "kg", л: "l", шт: "pc" };

/** Never "undefined" as an id. */
function idOf(p: RawProduct, ids: Ids): string {
  if (typeof p.id !== "string") throw new SiteChanged("gippo", "no product id");
  return ids.short(p.id);
}

/** The site's own unit price. */
function siteUnitPrice(offer: Proposal | undefined): string | undefined {
  const per = offer?.price_per_unit;
  const unit = per && UNITS[per.unit?.toLowerCase()];
  return unit ? `${per.value}/${unit}` : undefined;
}

function toProduct(p: RawProduct, marketId: number | undefined, ids: Ids): Product {
  const offer = p.markets?.find((m) => m.id === marketId)?.proposal ?? undefined;
  const weight = byWeight(p);
  const pack = packKg(p);
  const before = Number(offer?.promo_price_before) || undefined;
  const higher = offer && before && before > offer.price ? before : undefined;
  // Without the price before, only the card price is known.
  const withCard = offer?.is_loyalty_promo && (higher || !before) ? offer.price : undefined;
  const price = withCard === undefined ? offer?.price : higher;
  // The site allows 100 when it has no limit of its own.
  const max = offer ? Math.floor(round3((offer.ignore_max_qty ? 100 : (offer.max_qty ?? 100)) / (pack ?? 1))) : 0;
  return {
    id: idOf(p, ids),
    name: nameOf(p),
    brand: clean(p.properties?.brandText?.value, 100),
    price,
    priceWithCard: withCard,
    oldPrice: withCard === undefined ? higher : undefined,
    byWeight: weight,
    packKg: pack,
    packPrice: pack && price !== undefined ? ((withCard === undefined && offer?.scale_step_price) || round2(price * pack)) : undefined,
    grossKg: weight ? undefined : Number(p.properties?.grossWeight?.value) || undefined,
    // The site's own unit price is for the card price, so it is used only when there is no card price.
    unitPrice: weight ? undefined : (withCard === undefined && siteUnitPrice(offer)) || unitPrice(price, parseSize(p.title)),
    maxQuantity: weight && !pack ? undefined : max,
    rating: p.rate_count ? (p.rate ?? undefined) : undefined,
    ratingCount: p.rate_count || undefined,
    adultsOnly: p.age_restrict?.restrict ? true : undefined,
    bag: p.is_package ? true : undefined,
    barcodes: realBarcodes([p.barcode]),
    available: max > 0,
    url: p.slug && p.breadcrumbs?.length ? `${SITE}/${[...p.breadcrumbs.map((b) => b.slug), p.slug].join("/")}` : `${SITE}/(modal:product/${p.id})`,
  };
}

/** No entrance, intercom code, phone or receiver: no tool needs them. */
const addressView = (a: RawAddress) => ({
  id: a.id,
  address: clean([a.formatted || [a.locality, a.street, a.house].filter(Boolean).join(", "), a.flat && `кв. ${a.flat}`].filter(Boolean).join(", "), 300),
});

interface Basket { data: RawBasket; current_free_delivery_min_total?: number; regular_delivery_cost?: number }
/** `basket` is missing without a login. */
interface Context { basket?: Basket | undefined; market: RawMarket; chosen: boolean }

const NO_ADDRESS =
  "No delivery address is chosen in the Gippo account. Ask the user to choose one on gippo-market.by; get_delivery_address lists the saved ones.";
/** The site gives a new account a pickup store by itself, so this may not be the user's choice. */
const PICKUP = "The account is set to pickup, so prices and stock are those of the pickup store. The site sets pickup by itself until an address is chosen.";

function noteFor({ basket, chosen }: Context): string | undefined {
  if (!basket) return "Not signed in: prices and stock are those of the default store.";
  if (!chosen) return `Prices and stock are those of the default store. ${NO_ADDRESS}`;
  return basket.data.address ? undefined : PICKUP;
}

export class Gippo implements AddressStore {
  readonly checkout = CHECKOUT;
  #defaultMarket: Promise<RawMarket> | undefined;

  constructor(
    private readonly api = new SiteApi(GIPPO),
    private readonly ids = createShortIds(),
  ) {}

  isId(id: string) {
    return this.ids.full(id) !== undefined;
  }

  #full(id: string): string {
    const full = this.ids.full(id);
    if (!full) throw new ShopError("Gippo has no such product. Take the id from search_products.", 404);
    return full;
  }

  async signedIn(signal?: AbortSignal): Promise<boolean> {
    return Boolean(await ifSignedIn(this.api.call("GET", "self", { signal }).then(() => true)));
  }

  async search(queries: string[], { limit, page, sort }: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    const ctx = await this.#context(signal);
    const results = await eachQuery(queries, async (search) => {
      const { total, products } = await this.#find(search, limit, page, ctx, signal);
      return { total, products: products.map((p) => toProduct(p, ctx.market.id, this.ids)) };
    }, AT_ONCE);
    return { note: noteFor(ctx), sortApplied: sort === "relevance" ? undefined : "relevance", results };
  }

  async #find(search: string, per_page: number, page: number, { market }: Context, signal?: AbortSignal) {
    const r = await this.api.call<{ data?: RawProduct[]; meta?: { total?: number } }>("GET", "guest/shop/products", {
      query: { market_id: market.id, search, per_page, page },
      guest: true,
      signal,
    });
    return { total: r?.meta?.total, products: list("gippo", r?.data, "data") };
  }

  async byBarcode(codes: string[][], signal?: AbortSignal) {
    const ctx = await this.#context(signal);
    return each(codes, async (same) => {
      for (const code of same) {
        const { products } = await this.#find(code, 3, 1, ctx, signal);
        // The search is loose, so only an equal code counts.
        const p = products.find((x) => x.barcode && same.includes(String(x.barcode)));
        if (p) return toProduct(p, ctx.market.id, this.ids);
      }
      return undefined;
    }, AT_ONCE);
  }

  async product(id: string, signal?: AbortSignal) {
    const ctx = await this.#context(signal);
    const p = await this.#card(id, ctx, signal);
    const property = (code: string, max = 300) => clean(p.properties?.[code]?.value, max);
    const nutrition = { kcal: property("energy"), proteins: property("proteins"), fats: property("fats"), carbohydrates: property("carbohydrates") };
    return {
      product: toProduct(p, ctx.market.id, this.ids),
      details: {
        description: clean(p.description),
        nutritionPer100g: Object.values(nutrition).some(Boolean) ? nutrition : undefined,
        storage: property("conditionsText", 600),
        shelfLife: property("expiryText"),
        manufacturer: property("nameManufacturer"),
        country: property("nameCountry"),
      },
      note: noteFor(ctx),
    };
  }

  /** The site has no list by ids, so this is one request for each. */
  async products(ids: string[], signal?: AbortSignal) {
    const ctx = await this.#context(signal);
    return { products: await each(ids, async (id) => toProduct(await this.#card(id, ctx, signal), ctx.market.id, this.ids), AT_ONCE), note: noteFor(ctx) };
  }

  async #card(id: string, { market }: Context, signal?: AbortSignal): Promise<RawProduct> {
    const p = await found("gippo", this.api.call<RawProduct>("GET", `guest/shop/products/${this.#full(id)}`, { query: { market_id: market.id }, guest: true, signal }));
    if (typeof p?.title !== "string") throw new SiteChanged("gippo", "no title");
    return p;
  }

  /** Products only: the address, phone and receiver in the raw order are never returned. */
  async orders(last: number, signal?: AbortSignal): Promise<Order[]> {
    const r = await this.api.call<{ data?: RawOrder[] }>("GET", "shop/v2/orders", { query: { page: 1 }, signal });
    return eachOrder(list("gippo", r?.data, "data").slice(0, last), (o) => day(o.created_at), async ({ id, is_delivery }) => {
      // The list has no products.
      const o = await this.api.call<RawOrder>("GET", `shop/orders/${id}`, { signal });
      if (!o) throw new SiteChanged("gippo", "no order");
      return {
        date: day(o.created_at),
        kind: is_delivery ? "delivery" : "pickup",
        status: clean(o.status, 50),
        goodsTotal: o.basket?.products_total,
        products: list("gippo", o.basket?.products, "basket.products")
          .filter((p) => !p.is_package)
          .map((p) => ({ id: idOf(p, this.ids), name: nameOf(p), quantity: byWeight(p) ? wholePacks(packs(p)) : packs(p) })),
      };
    });
  }

  async cart(signal?: AbortSignal): Promise<Cart> {
    const { data, current_free_delivery_min_total } = await this.#basket(signal);
    const products = list("gippo", data.products, "data.products").map((p) => ({ ...p, qty: number("gippo", p.basket?.qty, "basket.qty") }));
    const line = (p: RawProduct) => cartLine(toProduct(p, data.market?.id, this.ids), packs(p), p.basket?.total_price);
    const bags = products.filter((p) => p.is_package).map((p) => ({ id: idOf(p, this.ids), name: nameOf(p), quantity: p.qty, sum: p.basket?.total_price }));
    // The site counts the bags in.
    const total = known(data.products_total);
    const goodsTotal = total === undefined ? undefined : round2(total - (known(data.package_cost) ?? 0));
    // What the site charges for this very cart. A heavy one may cost something at any sum: above the level only a zero says that it is free.
    const [price, level] = [known(data.delivery_cost), known(current_free_delivery_min_total) || undefined];
    const freeFrom = price !== 0 && level && goodsTotal !== undefined && goodsTotal >= level ? undefined : level;
    return {
      items: products.filter((p) => !p.is_package).map(line),
      unavailable: data.unavailable_products?.length ? data.unavailable_products.map((p) => ({ ...line(p), available: false })) : undefined,
      bags: bags.length ? bags : undefined,
      goodsTotal,
      siteTotal: data.total,
      delivery: data.address ? { price, freeFrom } : null,
      cartUrl: CART_URL,
      addressRequired: data.market ? undefined : true,
      note: !data.market ? NO_ADDRESS : data.address ? undefined : PICKUP,
    };
  }

  async put(amounts: Amount[], before: Cart, signal?: AbortSignal) {
    return each(amounts, async (a) => {
      const id = this.#full(a.id);
      // As on the site: a new product is added first, then gets its amount, unless the answer shows that it has it already.
      if (!before.items.some((i) => i.id === a.id)) {
        const r = await this.api.call<{ data?: RawBasket }>("POST", "shop/basket/products", { body: { id }, signal });
        const products = r?.data?.products;
        if (Array.isArray(products) && products.some((p) => p?.id === id && p.basket?.qty === siteAmount(a))) return;
      }
      await this.api.call("POST", `shop/basket/products/${id}`, { body: { qty: siteAmount(a) }, signal });
    });
  }

  async remove(ids: string[], before: Cart, signal?: AbortSignal) {
    return each(ids, async (id) => {
      if (before.items.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/products/${this.#full(id)}`, { signal });
      if (before.unavailable?.some((i) => i.id === id)) await this.api.call("DELETE", `shop/basket/unavailable-products/${this.#full(id)}`, { signal });
    });
  }

  async delivery(signal?: AbortSignal) {
    const { data, current_free_delivery_min_total, regular_delivery_cost } = await this.#basket(signal);
    // `delivery_cost` is for the current cart. Zero may only mean that this cart is large enough.
    // ponytail: orders above 20 kg cost more, but weights are not known for every product.
    const price = known(regular_delivery_cost) ?? (known(data.delivery_cost) || undefined);
    const freeFrom = known(current_free_delivery_min_total) || undefined;
    return data.address && (price || freeFrom) ? { price, freeFrom } : null;
  }

  async #addresses(signal?: AbortSignal) {
    return list("gippo", await this.api.call<RawAddress[]>("GET", "addresses", { signal }), "addresses");
  }

  async chooseAddress(savedId: string, signal?: AbortSignal) {
    const address = (await this.#addresses(signal)).find((a) => a.id === savedId);
    if (!address) throw new ShopError(NO_SAVED_ADDRESS);
    const market_id = Number(address.market_id);
    if (!market_id) throw new ShopError("This address has no store. Ask the user to open the address on gippo-market.by and save it again.");
    // The same request as on the site. It also resets the payment method, which the user picks at checkout.
    await this.api.call("PATCH", "shop/v2/basket", { query: { market_id }, body: { market_id, address_id: savedId, payment_method: "online" }, signal });
  }

  async deliveryAddress(signal?: AbortSignal): Promise<DeliveryAddress> {
    const ctx = await this.#context(signal);
    if (!ctx.basket) throw new LoginRequired("gippo");
    const saved = await this.#addresses(signal);
    const { address } = ctx.basket.data;
    return {
      type: !ctx.chosen ? "not chosen" : address ? "delivery" : "pickup",
      active: address ? addressView(address) : null,
      saved: saved.map(addressView),
      branch: clean(ctx.market.address ?? ctx.market.title, 200),
      note: noteFor(ctx),
    };
  }

  async #basket(signal?: AbortSignal): Promise<Basket> {
    const r = await this.api.call<Partial<Basket>>("GET", "shop/basket", { signal });
    if (!r?.data) throw new SiteChanged("gippo", "no data");
    list("gippo", r.data.products, "data.products");
    return { ...r, data: r.data };
  }

  /** The cart on the server knows the address and the store, so prices and stock follow it. */
  async #context(signal?: AbortSignal): Promise<Context> {
    const basket = await ifSignedIn(this.#basket(signal));
    const chosen = basket?.data.market ?? undefined;
    return { basket, market: chosen ?? (await this.#guestMarket()), chosen: Boolean(chosen) };
  }

  /** The store the site shows to guests. */
  #guestMarket(): Promise<RawMarket> {
    this.#defaultMarket ??= (async () => {
      const { market_id } = await this.api.call<{ market_id: number }>("GET", "guest/initial-data", { guest: true });
      if (!market_id) throw new SiteChanged("gippo", "no market_id");
      return this.api.call<RawMarket>("GET", `guest/markets/${market_id}`, { guest: true });
    })().catch((e) => {
      this.#defaultMarket = undefined;
      throw e;
    });
    return this.#defaultMarket;
  }
}
