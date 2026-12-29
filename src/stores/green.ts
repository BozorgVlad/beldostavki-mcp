import { ifSignedIn, LoginRequired, ShopError, SiteChanged } from "../errors.js";
import { parseRange, parseSize, unitPrice } from "../size.js";
import {
  addressText, CHECKOUT, clean, day, each, eachOrder, eachQuery, found, list, MAY_DIFFER, NO_SAVED_ADDRESS, number,
  realBarcodes, orNothing, round2, together,
} from "./shared.js";
import { AT_ONCE, type Site, SiteApi } from "./site-api.js";
import type { AddressStore, Amount, Cart, CartLine, Delivery, DeliveryAddress, Order, Product, SearchOptions, SearchResult, Sort } from "./types.js";
import { cartLine } from "./view.js";

export const GREEN: Site = {
  store: "green",
  base: "https://green-dostavka.by/api/v1/",
  headers: {},
  auth: (session) => ({ Cookie: session }),
  // `{"errors":[{"message":"..."}]}` or `{"errors":"..."}`.
  message: (data) => {
    if (!Array.isArray(data?.errors)) return data?.errors;
    const messages: unknown[] = data.errors.map((error: any) => error?.message);
    return messages.filter((message) => typeof message === "string").join("; ");
  },
};

/** The store the site shows to guests. */
const DEFAULT_STORE_ID = 2;
const SITE = "https://green-dostavka.by";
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
  const offer = p.storeProduct;
  const price = money(offer?.priceWithSale ?? offer?.price);
  const full = money(offer?.price);
  // The site checks the same two marks.
  const hasCardPrice = offer?.bonusCardDiscountSale && p.filters?.some((f) => f.key === "discount");
  const withCard = hasCardPrice ? money(offer.bonusCardDiscountPrice) : undefined;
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
    available: Boolean(offer?.isActive),
    url: `${SITE}/product/${p.id}/`,
  };
}

const barcodesOf = (p: RawProduct) => realBarcodes([p.gtin, ...(p.barcodes ?? []).map((b) => b.code)]);

function lineTotal(p: Product, quantity: number): number | undefined {
  const size = p.byWeight ? p.packKg : 1;
  return p.price === undefined || size === undefined ? undefined : round2(p.price * size * quantity);
}

const totalOf = (items: CartLine[]) => (items.some((i) => i.sum === undefined) ? undefined : round2(items.reduce((total, i) => total + i.sum!, 0)));

/** No entrance or intercom code: no tool needs them. */
const addressView = (a: RawAddress) => ({ id: String(a.id), address: addressText([a.locality, a.street, a.build], a.apartment) });
const isPickup = (user: RawUser | undefined) => user?.deliveryTypeId === "take_away";
const hasAddress = (user: RawUser | undefined) => Boolean(isPickup(user) ? user?.pickUpStoreId : user?.deliveryAddress);

function termsOf(user: RawUser | undefined): Delivery | null {
  const terms = user?.deliveryType;
  if (!terms || isPickup(user) || !hasAddress(user)) return null;
  const { deliveryCost, reducedCost, reducedCostLevel, freeDeliveryLevel } = terms;
  const reducedToZeroFrom = reducedCost === 0 ? reducedCostLevel : undefined;
  const freeLevels = [freeDeliveryLevel, reducedToZeroFrom].filter((level): level is number => Boolean(level));
  // A reduced cost above zero has not been seen. Then the price is unknown rather than wrong.
  const price = reducedCostLevel && reducedCost ? undefined : money(deliveryCost);
  if (price === undefined && !freeLevels.length) return null;
  return { price, freeFrom: freeLevels.length ? money(Math.min(...freeLevels)) : undefined };
}

const checkedLine = (line: RawCartLine): RawCartLine => ({
  productId: number("green", line.productId, "productId"),
  quantity: number("green", line.quantity, "quantity"),
});

function deliveryTypeOf(user: RawUser): string {
  if (isPickup(user)) return "pickup";
  if (!user.deliveryAddress) return "not chosen";
  return user.deliveryTypeId === "express" ? "express" : "delivery";
}

function kindOf(order: RawOrder): string {
  if (order.isOffline) return "in-store purchase";
  return order.deliveryTypeId === "take_away" ? "pickup" : "delivery";
}

/** The active address in the profile has no flat; the saved list has. */
function activeAddress(user: RawUser, saved: RawAddress[]): RawAddress | undefined {
  if (isPickup(user) || !user.deliveryAddress) return undefined;
  const id = user.deliveryAddressId ?? user.deliveryAddress.id;
  return saved.find((a) => a.id === id) ?? { ...user.deliveryAddress, id };
}

interface Context { user?: RawUser; storeId: number }
/** Kept between calls, as neither changes. Prices are never kept. */
class KnownCodes {
  readonly ofId = new Map<string, string[]>();
  readonly idOf = new Map<string, number>();
}

const NO_ADDRESS = "No delivery address is chosen in the Green account. Ask the user to choose one on green-dostavka.by; get_delivery_address lists the saved ones.";
function noteFor({ user }: Context): string | undefined {
  if (!user) return `Not signed in: prices and stock are those of the default store. ${MAY_DIFFER}`;
  return hasAddress(user) ? undefined : `Prices and stock are those of the default store. ${MAY_DIFFER} ${NO_ADDRESS}`;
}

export class Green implements AddressStore {
  #stores: Promise<RawStore[]> | undefined;
  /** Only inside one comparison. */
  #kept: Promise<Context> | undefined;
  /** The site sends its own copy of the cart over the one on the server. We can neither see nor clear that copy. */
  readonly checkout =
    `${CHECKOUT} The cart opens from the header of the page. Tell them before they open the site: if the cart in their browser is not empty, the site replaces this cart with it. ` +
    "Then they should use a private window and sign in there, or empty the cart on the site first, let you fill it again and reload the page.";

  constructor(private readonly api = new SiteApi(GREEN), private readonly codes = new KnownCodes(), private readonly keepsContext = false) {}

  forOneComparison() {
    return new Green(this.api, this.codes, true);
  }

  isId(id: string) {
    return /^[1-9]\d{0,14}$/.test(id);
  }

  async signedIn(signal?: AbortSignal): Promise<boolean> {
    return Boolean(await ifSignedIn(this.api.call("GET", "users/me", { signal }).then(() => true)));
  }

  async search(queries: string[], { limit, page, sort }: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    const ctx = await this.#context(signal);
    const results = await eachQuery(queries, async (query) => {
      const { total, ids } = await this.#find(query, ctx, { limit, page, sort }, signal);
      const sold = await this.#list(ids, ctx.storeId, signal);
      const inOrder = ids.map((id) => sold.find((p) => p.id === id)).filter((p) => p !== undefined);
      return { total, products: inOrder.map(toProduct) };
    }, AT_ONCE);
    return { note: noteFor(ctx), sortApplied: SORTS[sort] ? undefined : "relevance", results };
  }

  /** Only the order comes from the engine: it answers for unknown stores too, so prices and stock are asked from Green. */
  async #find(text: string, { storeId }: Context, { limit, page, sort }: SearchOptions, signal?: AbortSignal) {
    const r = await this.api.call<{ totalHits?: number; products?: { id: string }[] }>("GET", SEARCH_URL, {
      query: {
        st: text, apiKey: SEARCH_KEY, strategy: "advanced_xname,zero_queries", regionId: storeId,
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
    const isKnown = ids.every((id) => this.codes.ofId.has(id));
    const ctx = isKnown ? undefined : await this.#context(signal);
    return each(ids, async (id) => {
      const codes = this.codes.ofId.get(id) ?? barcodesOf(await this.#card(id, ctx!, signal));
      this.codes.ofId.set(id, codes);
      return codes;
    }, AT_ONCE);
  }

  async byBarcode(codes: string[][], signal?: AbortSignal) {
    const ctx = await this.#context(signal);
    const idOf = (same: string[]) => same.map((code) => this.codes.idOf.get(code)).find((id) => id !== undefined);
    const knownIds = [...new Set(codes.map(idOf).filter((id) => id !== undefined))];
    let listed: Promise<RawProduct[]> | undefined;
    return each(codes, async (same) => {
      const id = idOf(same);
      if (id !== undefined) {
        const p = (await (listed ??= this.#list(knownIds, ctx.storeId, signal))).find((one) => one.id === id);
        if (p) return toProduct(p);
      }
      for (const code of same) {
        const { ids } = await this.#find(code, ctx, { limit: 1, page: 1, sort: "relevance" }, signal);
        // The search corrects queries and may return something else, so only an equal code counts.
        const p = ids[0] ? await this.#card(String(ids[0]), ctx, signal) : undefined;
        const equal = p && barcodesOf(p).filter((c) => same.includes(c));
        if (!equal?.length) continue;
        for (const c of equal) this.codes.idOf.set(c, p!.id);
        return toProduct(p!);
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
      kind: kindOf(o),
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
    const sold = lines.length ? await this.#cartProducts(raw.id, ctx.storeId, signal) : [];
    const bags: NonNullable<Cart["bags"]> = [];
    const goods: CartLine[] = [];
    for (const { productId, quantity } of lines.map(checkedLine)) {
      const p = sold.find(({ id }) => id === productId);
      if (!p) {
        goods.push({ id: String(productId), name: "not sold in this store", quantity, available: false });
        continue;
      }
      const product = toProduct(p);
      const sum = lineTotal(product, quantity);
      if (product.bag) bags.push({ id: product.id, name: product.name, quantity, sum });
      else goods.push(cartLine(product, quantity, sum));
    }
    const items = goods.filter((line) => line.available !== false);
    const unavailable = goods.filter((line) => line.available === false);
    const goodsTotal = totalOf(items);
    const addressNote = hasAddress(ctx.user) ? undefined : NO_ADDRESS;
    const totalNote = goodsTotal === undefined ? "Some prices are unknown, so there is no total." : undefined;
    return {
      items,
      unavailable: orNothing(unavailable),
      bags: orNothing(bags),
      goodsTotal,
      delivery: termsOf(ctx.user),
      // The site has no cart page: the cart opens from the header of any page.
      cartUrl: SITE,
      addressRequired: hasAddress(ctx.user) ? undefined : true,
      note: [addressNote, totalNote].filter(Boolean).join(" ") || undefined,
    };
  }

  async #cartProducts(cartId: number, storeId: number, signal?: AbortSignal): Promise<RawProduct[]> {
    return list("green", await this.api.call<RawProduct[]>("GET", `carts/${cartId}/products`, { query: { storeId }, signal }), "products");
  }

  put(amounts: Amount[], before: Cart, signal?: AbortSignal) {
    return this.#replaceCart(amounts, before, signal);
  }

  remove(ids: string[], before: Cart, signal?: AbortSignal) {
    return this.#replaceCart(ids.map((id) => ({ id, quantity: 0 })), before, signal);
  }

  /** The site replaces the whole cart with this list, so it carries every line, bags too. */
  #replaceCart(amounts: Amount[], before: Cart, signal?: AbortSignal) {
    return together(amounts, async () => {
      // Nothing may come between this read and the PUT: it would be overwritten.
      const cart = await this.api.call<RawCart>("GET", "carts/", { signal });
      if (cart?.status === "edit") {
        throw new ShopError("The user is changing an order that is already placed on green-dostavka.by. Ask them to finish or cancel that, then repeat.");
      }
      const lines = list("green", cart?.cartProducts, "cartProducts").map(checkedLine);
      const next = new Map(lines.map(({ productId, quantity }) => [productId, quantity]));
      const expected = new Map([...before.items, ...(before.unavailable ?? []), ...(before.bags ?? [])]
        .map((line) => [line.id, line.quantity]));
      for (const { id, quantity } of amounts) {
        if (next.get(Number(id)) !== expected.get(id)) {
          throw new ShopError("Green cart changed on another device. Read get_cart before making further changes.");
        }
        if (quantity) next.set(Number(id), quantity);
        else next.delete(Number(id));
      }
      const products = [...next].map(([productId, quantity]) => ({ productId, quantity }));
      await this.api.call("PUT", `carts/${number("green", cart.id, "cart id")}/products`, { body: { products }, signal });
    });
  }

  async delivery(signal?: AbortSignal) {
    const { user } = await this.#context(signal);
    if (!user) throw new LoginRequired("green");
    return termsOf(user);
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
    const pickUpStoreId = await this.#storeOf(address, signal);
    await this.api.call("PATCH", "users/me", { body: { deliveryAddressId: address.id, deliveryTypeId, pickUpStoreId }, signal });
  }

  async deliveryAddress(signal?: AbortSignal): Promise<DeliveryAddress> {
    const ctx = await this.#context(signal);
    const { user } = ctx;
    if (!user) throw new LoginRequired("green");
    const saved = await this.#addresses(signal);
    const active = activeAddress(user, saved);
    return {
      type: deliveryTypeOf(user),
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

  #context(signal?: AbortSignal): Promise<Context> {
    if (!this.keepsContext) return this.#readContext(signal);
    return (this.#kept ??= this.#readContext(signal).catch((e: unknown) => {
      this.#kept = undefined;
      throw e;
    }));
  }

  async #readContext(signal?: AbortSignal): Promise<Context> {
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
