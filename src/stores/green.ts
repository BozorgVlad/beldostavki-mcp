import { ifSignedIn, LoginRequired, ShopError, SiteChanged } from "../errors.js";
import { parseRange, parseSize, unitPrice } from "../size.js";
import { CHECKOUT, clean, day, each, eachOrder, eachQuery, found, list, NO_SAVED_ADDRESS, number, realBarcodes, round2, together } from "./shared.js";
import { AT_ONCE, type Site, SiteApi } from "./site-api.js";
import type { AddressStore, Amount, Cart, CartLine, Delivery, DeliveryAddress, Order, Product, SearchOptions, SearchResult, Sort } from "./types.js";
import { cartLine } from "./view.js";

export const GREEN: Site = {
  store: "green",
  base: "https://green-dostavka.by/api/v1/",
  headers: {},
  auth: (session) => ({ Cookie: session }),
  // `{"errors":[{"message":"..."}]}` or `{"errors":"..."}`.
  message: (data) => (Array.isArray(data?.errors) ? data.errors.map((e: any) => e?.message).filter((m: unknown) => typeof m === "string").join("; ") : data?.errors),
};

/** The store the site shows to guests. */
const DEFAULT_STORE_ID = 2;
const SITE = "https://green-dostavka.by";
/** Bags and other packaging. */
const PACKAGING_CATEGORY = 905;

// Only the fields we use; the site returns many more.
interface RawProduct {
  id: number;
  title: string;
  categoriesIds?: number[];
  unit?: string;
  volume?: string;
  weightStep?: number | null;
  limitInOrder?: number | null;
  storeProduct?: {
    price?: number;
    priceWithSale?: number;
    isActive?: boolean;
    bonusCardDiscountPrice?: number | null;
    bonusCardDiscountSale?: number | null;
  } | null;
  filters?: { key?: string }[];
  brand?: { title?: string } | null;
  description?: string;
  energyCost?: string;
  storageConditions?: string;
  manufacturer?: string;
  producingCountry?: string;
  /** Codes are only in the card. */
  gtin?: string | null;
  barcodes?: { code?: string }[] | null;
}
interface RawAddress {
  id?: number;
  storeId?: number;
  locality?: string;
  street?: string;
  build?: string;
  apartment?: string | null;
  lat?: number;
  lon?: number;
}
interface RawUser {
  deliveryTypeId?: string;
  deliveryAddressId?: number | null;
  deliveryAddress?: RawAddress | null;
  pickUpStoreId?: number | null;
  /** In kopecks. The reduced cost applies from its level; a level of zero means there is none. */
  deliveryType?: { deliveryCost?: number; reducedCost?: number; reducedCostLevel?: number; freeDeliveryLevel?: number } | null;
}
interface RawCartLine { productId: number; quantity: number }
/** The status is "edit" while the user changes an order that is already placed. */
interface RawCart { id: number; status?: string; cartProducts?: RawCartLine[] }
interface RawStore { id: number; name?: string; additionalAddressInfo?: string }
interface RawOrder {
  id: number;
  isOffline?: boolean;
  status?: string;
  deliveryTypeId?: string;
  resultSum?: number;
  submitDateTime?: string;
  shortProducts?: (RawProduct & { orderDetail?: { quantity?: number } })[];
}

/**
 * The search engine behind the site's search box. The key is public: every
 * visitor's browser sends it. The site's own `products/search/` is a leftover
 * that matches most of the catalog and fails on some phrases.
 */
const SEARCH_URL = "https://sort.diginetica.net/search";
const SEARCH_KEY = "K0Q7133853";
const SORTS: Partial<Record<Sort, string>> = { relevance: "DEFAULT", cheap: "PRICE_ASC", expensive: "PRICE_DESC" };

const money = (kopecks: number | null | undefined) => (typeof kopecks === "number" ? Math.round(kopecks) / 100 : undefined);
const nameOf = (p: RawProduct) => clean(p.title, 200) ?? `Product ${p.id}`;
const isBag = (p: RawProduct) => Boolean(p.categoriesIds?.includes(PACKAGING_CATEGORY)) && /^пакет/i.test(p.title ?? "");

/** In pieces or packs; the site gives the limit of weighed goods in grams. */
function limitOf(p: RawProduct): number | undefined {
  if (p.limitInOrder == null) return undefined;
  if (p.unit !== "weight") return p.limitInOrder;
  return p.weightStep ? Math.floor(p.limitInOrder / p.weightStep) : undefined;
}

function toProduct(p: RawProduct): Product {
  const weight = p.unit === "weight";
  /** One unit of quantity is one pack of about `weightStep` grams. */
  const pack = weight && p.weightStep ? p.weightStep / 1000 : undefined;
  const lightest = weight ? parseRange(p.volume)?.min : undefined;
  const price = money(p.storeProduct?.priceWithSale ?? p.storeProduct?.price);
  const full = money(p.storeProduct?.price);
  // The site checks the same two marks.
  const withCard = p.storeProduct?.bonusCardDiscountSale && p.filters?.some((f) => f.key === "discount") ? money(p.storeProduct.bonusCardDiscountPrice) : undefined;
  return {
    id: String(number("green", p.id, "product id")),
    name: nameOf(p),
    brand: clean(p.brand?.title, 100),
    price,
    priceWithCard: withCard !== price ? withCard : undefined,
    oldPrice: full && price && full > price ? full : undefined,
    byWeight: weight,
    packKg: pack,
    packMinKg: lightest && pack && lightest < pack ? lightest : undefined,
    packPrice: pack && price !== undefined ? round2(price * pack) : undefined,
    size: clean(p.volume, 100),
    unitPrice: weight ? undefined : unitPrice(price, parseSize(p.volume) ?? parseSize(p.title)),
    maxQuantity: limitOf(p),
    bag: isBag(p) ? true : undefined,
    available: Boolean(p.storeProduct?.isActive),
    url: `${SITE}/product/${p.id}/`,
  };
}

const barcodesOf = (p: RawProduct) => realBarcodes([p.gtin, ...(p.barcodes ?? []).map((b) => b.code)]);

/** Unknown rather than wrong. */
function lineTotal(p: Product, quantity: number): number | undefined {
  const size = p.byWeight ? p.packKg : 1;
  return p.price === undefined || size === undefined ? undefined : round2(p.price * size * quantity);
}

const totalOf = (items: CartLine[]) => (items.some((i) => i.sum === undefined) ? undefined : round2(items.reduce((total, i) => total + i.sum!, 0)));

/** No entrance or intercom code: no tool needs them. */
const addressView = (a: RawAddress) => ({ id: String(a.id), address: clean([a.locality, a.street, a.build, a.apartment && `кв. ${a.apartment}`].filter(Boolean).join(", "), 300) });
const isPickup = (user: RawUser | undefined) => user?.deliveryTypeId === "take_away";
const hasAddress = (user: RawUser | undefined) => Boolean(isPickup(user) ? user?.pickUpStoreId : user?.deliveryAddress);

function termsOf(user: RawUser | undefined): Delivery | null {
  const t = user?.deliveryType;
  if (!t || isPickup(user) || !hasAddress(user)) return null;
  const free = [t.freeDeliveryLevel, t.reducedCost === 0 ? t.reducedCostLevel : 0].filter((level): level is number => Boolean(level));
  // A reduced cost above zero has not been seen. Then the price is unknown rather than wrong.
  const price = t.reducedCostLevel && t.reducedCost ? undefined : money(t.deliveryCost);
  return price === undefined && !free.length ? null : { price, freeFrom: free.length ? money(Math.min(...free)) : undefined };
}

/** The active address in the profile has no flat; the saved list has. */
function activeAddress(user: RawUser, saved: RawAddress[]): RawAddress | undefined {
  if (isPickup(user) || !user.deliveryAddress) return undefined;
  const id = user.deliveryAddressId ?? user.deliveryAddress.id;
  return saved.find((a) => a.id === id) ?? { ...user.deliveryAddress, id };
}

interface Context { user?: RawUser | undefined; storeId: number }

const NO_ADDRESS = "No delivery address is chosen in the Green account. Ask the user to choose one on green-dostavka.by; get_delivery_address lists the saved ones.";
const noteFor = ({ user }: Context) =>
  !user ? "Not signed in: prices and stock are those of the default store." : hasAddress(user) ? undefined : `Prices and stock are those of the default store. ${NO_ADDRESS}`;

export class Green implements AddressStore {
  #stores: Promise<RawStore[]> | undefined;
  readonly #codes = new Map<string, string[]>();
  /** The site sends its own copy of the cart over the one on the server. We can neither see nor clear that copy. */
  readonly checkout =
    `${CHECKOUT} The cart opens from the header of the page. Tell them before they open the site: if the cart in their browser is not empty, the site replaces this cart with it. ` +
    "Then they should use a private window and sign in there, or empty the cart on the site first, let you fill it again and reload the page.";

  constructor(private readonly api = new SiteApi(GREEN)) {}

  isId(id: string) {
    return /^[1-9]\d{0,14}$/.test(id);
  }

  async signedIn(signal?: AbortSignal): Promise<boolean> {
    return Boolean(await ifSignedIn(this.api.call("GET", "users/me", { signal }).then(() => true)));
  }

  async search(queries: string[], { limit, page, sort }: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    const ctx = await this.#context(signal);
    const results = await eachQuery(queries, async (st) => {
      const { total, ids } = await this.#find(st, ctx, { limit, page, sort }, signal);
      const found = await this.#list(ids, ctx.storeId, signal);
      return { total, products: ids.flatMap((id) => found.find((p) => p.id === id) ?? []).map(toProduct) };
    }, AT_ONCE);
    return { note: noteFor(ctx), sortApplied: SORTS[sort] ? undefined : "relevance", results };
  }

  /** Only the order comes from the engine: it answers for unknown stores too, so prices and stock are asked from Green. */
  async #find(st: string, { storeId }: Context, { limit, page, sort }: SearchOptions, signal?: AbortSignal) {
    const r = await this.api.call<{ totalHits?: number; products?: { id: string }[] }>("GET", SEARCH_URL, {
      query: {
        st, apiKey: SEARCH_KEY, strategy: "advanced_xname,zero_queries", regionId: storeId,
        size: limit, offset: (page - 1) * limit, sort: SORTS[sort] ?? SORTS.relevance,
        fullData: true, withCorrection: true, withFacets: false, showUnavailable: false, withSku: false,
      },
      guest: true,
      signal,
    });
    return { total: r?.totalHits, ids: list("green", r?.products, "products").map((p) => Number(p.id)) };
  }

  /** Codes do not change, so a card is read for them only once. */
  async barcodes(ids: string[], signal?: AbortSignal) {
    const isKnown = ids.every((id) => this.#codes.has(id));
    const ctx = isKnown ? undefined : await this.#context(signal);
    return each(ids, async (id) => {
      const codes = this.#codes.get(id) ?? barcodesOf(await this.#card(id, ctx!, signal));
      this.#codes.set(id, codes);
      return codes;
    }, AT_ONCE);
  }

  async byBarcode(codes: string[][], signal?: AbortSignal) {
    const ctx = await this.#context(signal);
    return each(codes, async (same) => {
      for (const code of same) {
        const { ids } = await this.#find(code, ctx, { limit: 1, page: 1, sort: "relevance" }, signal);
        // The search corrects queries and may return something else, so only an equal code counts.
        const p = ids[0] ? await this.#card(String(ids[0]), ctx, signal) : undefined;
        if (p && barcodesOf(p).some((c) => same.includes(c))) return toProduct(p);
      }
      return undefined;
    }, AT_ONCE);
  }

  async #card(id: string, { storeId }: Context, signal?: AbortSignal): Promise<RawProduct> {
    const p = await found("green", this.api.call<RawProduct>("GET", `products/${id}`, { query: { storeId }, guest: true, signal }));
    if (typeof p?.title !== "string") throw new SiteChanged("green", "no title");
    return p;
  }

  /** Unknown ids and goods the store does not carry are missing from the answer. */
  async #list(ids: number[], storeId: number, signal?: AbortSignal): Promise<RawProduct[]> {
    if (!ids.length) return [];
    const r = await this.api.call<{ items?: RawProduct[] }>("GET", "products", { query: { ids, storeId, limit: ids.length }, guest: true, signal });
    return list("green", r?.items, "items");
  }

  async products(ids: string[], signal?: AbortSignal) {
    const ctx = await this.#context(signal);
    const sold = new Map((await this.#list(ids.map(Number), ctx.storeId, signal)).map((p) => [String(p.id), p]));
    const products = await each(ids, async (id) => {
      const p = sold.get(id);
      if (!p) throw new ShopError("Green does not sell this product at the chosen address.", 404);
      return toProduct(p);
    });
    return { products, note: noteFor(ctx) };
  }

  async product(id: string, signal?: AbortSignal) {
    const ctx = await this.#context(signal);
    const p = await this.#card(id, ctx, signal);
    return {
      product: toProduct(p),
      details: {
        description: clean(p.description),
        nutrition: clean(p.energyCost, 600),
        storage: clean(p.storageConditions, 600),
        manufacturer: clean(p.manufacturer, 300),
        country: clean(p.producingCountry, 100),
      },
      note: noteFor(ctx),
    };
  }

  /** Products only: the address, phone and receiver in the raw order are never returned. */
  async orders(last: number, signal?: AbortSignal): Promise<Order[]> {
    const r = await this.api.call<{ items?: RawOrder[] }>("GET", "orders", { query: { limit: last, skip: 0 }, signal });
    return eachOrder(list("green", r?.items, "items"), (o) => day(o.submitDateTime), (o) => ({
      date: day(o.submitDateTime),
      kind: o.isOffline ? "in-store purchase" : o.deliveryTypeId === "take_away" ? "pickup" : "delivery",
      status: clean(o.status, 50),
      // Without delivery and bonuses. In-store purchases come without prices.
      goodsTotal: o.isOffline ? undefined : money(o.resultSum),
      products: list("green", o.shortProducts, "shortProducts")
        .filter((p) => !isBag(p))
        .map((p) => ({ id: String(number("green", p.id, "product id")), name: nameOf(p), quantity: p.orderDetail?.quantity ?? undefined })),
    }));
  }

  async cart(signal?: AbortSignal): Promise<Cart> {
    const ctx = await this.#context(signal);
    if (!ctx.user) throw new LoginRequired("green");
    const raw = await this.api.call<RawCart>("GET", "carts/", { signal });
    const lines = list("green", raw?.cartProducts, "cartProducts");
    const products = lines.length
      ? list("green", await this.api.call<RawProduct[]>("GET", `carts/${raw.id}/products`, { query: { storeId: ctx.storeId }, signal }), "products")
      : [];
    const all = lines.map((l) => {
      const productId = number("green", l.productId, "productId");
      return { productId, quantity: number("green", l.quantity, "quantity"), p: products.find((x) => x.id === productId) };
    });
    const bags = all.flatMap(({ p, quantity }) => (p && isBag(p) ? [{ id: String(p.id), name: nameOf(p), quantity, sum: lineTotal(toProduct(p), quantity) }] : []));
    const goods = all
      .filter(({ p }) => !p || !isBag(p))
      .map(({ p, productId, quantity }) =>
        p ? cartLine(toProduct(p), quantity, lineTotal(toProduct(p), quantity)) : { id: String(productId), name: "not sold in this store", quantity, available: false as const },
      );
    const items = goods.filter((i) => i.available !== false);
    const unavailable = goods.filter((i) => i.available === false);
    const goodsTotal = totalOf(items);
    return {
      items,
      unavailable: unavailable.length ? unavailable : undefined,
      bags: bags.length ? bags : undefined,
      goodsTotal,
      delivery: termsOf(ctx.user),
      // The site has no cart page: the cart opens from the header of any page.
      cartUrl: SITE,
      addressRequired: hasAddress(ctx.user) ? undefined : true,
      note: [hasAddress(ctx.user) ? undefined : NO_ADDRESS, goodsTotal === undefined ? "Some prices are unknown, so there is no total." : undefined].filter(Boolean).join(" ") || undefined,
    };
  }

  put(amounts: Amount[], _before: Cart, signal?: AbortSignal) {
    return this.#replaceCart(amounts, signal);
  }

  remove(ids: string[], _before: Cart, signal?: AbortSignal) {
    return this.#replaceCart(ids.map((id) => ({ id, quantity: 0 })), signal);
  }

  /** The site replaces the whole cart with this list, so it carries every line, bags too. */
  #replaceCart(amounts: Amount[], signal?: AbortSignal) {
    return together(amounts, async () => {
      // Nothing may come between this read and the PUT: it would be overwritten.
      const cart = await this.api.call<RawCart>("GET", "carts/", { signal });
      if (cart?.status === "edit") throw new ShopError("The user is changing an order that is already placed on green-dostavka.by. Ask them to finish or cancel that, then repeat.");
      const next = new Map(list("green", cart?.cartProducts, "cartProducts").map((l) => [number("green", l.productId, "productId"), number("green", l.quantity, "quantity")]));
      for (const { id, quantity } of amounts) {
        if (quantity) next.set(Number(id), quantity);
        else next.delete(Number(id));
      }
      await this.api.call("PUT", `carts/${number("green", cart.id, "cart id")}/products`, { body: { products: [...next].map(([productId, quantity]) => ({ productId, quantity })) }, signal });
    });
  }

  async delivery(signal?: AbortSignal) {
    return termsOf(await this.api.call<RawUser>("GET", "users/me", { signal }));
  }

  async #addresses(signal?: AbortSignal) {
    return list("green", await this.api.call<RawAddress[]>("GET", "users/me/delivery-addresses", { signal }), "addresses");
  }

  async chooseAddress(savedId: string, signal?: AbortSignal) {
    const address = (await this.#addresses(signal)).find((a) => String(a.id) === savedId);
    if (!address) throw new ShopError(NO_SAVED_ADDRESS);
    const user = await this.api.call<RawUser>("GET", "users/me", { signal });
    // Pickup becomes delivery, as on the site when an address is picked.
    const deliveryTypeId = user?.deliveryTypeId === "express" ? "express" : "courier";
    await this.api.call("PATCH", "users/me", { body: { deliveryAddressId: address.id, deliveryTypeId, pickUpStoreId: await this.#storeOf(address, signal) }, signal });
  }

  async deliveryAddress(signal?: AbortSignal): Promise<DeliveryAddress> {
    const ctx = await this.#context(signal);
    const { user } = ctx;
    if (!user) throw new LoginRequired("green");
    const saved = await this.#addresses(signal);
    const active = activeAddress(user, saved);
    return {
      type: isPickup(user) ? "pickup" : !user.deliveryAddress ? "not chosen" : user.deliveryTypeId === "express" ? "express" : "delivery",
      active: active ? addressView(active) : null,
      saved: saved.map(addressView),
      branch: await this.#storeName(ctx.storeId),
      note: noteFor(ctx),
    };
  }

  async #storeName(id: number): Promise<string | undefined> {
    try {
      this.#stores ??= this.api.call<RawStore[]>("GET", "stores", { guest: true });
      const store = (await this.#stores).find((s) => s.id === id);
      return clean(store?.additionalAddressInfo ?? store?.name, 200);
    } catch {
      this.#stores = undefined;
      return undefined;
    }
  }

  /** The store whose prices and stock apply. */
  async #context(signal?: AbortSignal): Promise<Context> {
    const user = await ifSignedIn(this.api.call<RawUser>("GET", "users/me", { signal }));
    if (isPickup(user)) return { user, storeId: user?.pickUpStoreId ?? DEFAULT_STORE_ID };
    return { user, storeId: user?.deliveryAddress ? await this.#storeOf(user.deliveryAddress, signal) : DEFAULT_STORE_ID };
  }

  /**
   * For delivery the site takes the store from the zone around the address, not from
   * the store saved with the address: zones change, saved addresses keep the old store.
   */
  async #storeOf(a: RawAddress, signal?: AbortSignal): Promise<number> {
    let zone: { storeId?: number } | undefined;
    if (typeof a.lat === "number" && typeof a.lon === "number") {
      try {
        zone = await this.api.call("GET", `zones/by-geo/${a.lat}/${a.lon}`, { guest: true, signal });
      } catch (e) {
        // No zone: the site keeps the saved store too. Any other failure must not pass for that.
        if (!(e instanceof ShopError && e.http === 404)) throw e;
      }
    }
    return zone?.storeId ?? a.storeId ?? DEFAULT_STORE_ID;
  }
}
