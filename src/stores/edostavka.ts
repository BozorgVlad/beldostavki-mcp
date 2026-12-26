import { ifSignedIn, LoginRequired, ShopError, SiteChanged } from "../errors.js";
import { parseRange, parseSize, unitPrice } from "../size.js";
import { EDOSTAVKA_SITE, EdostavkaApi } from "./edostavka-api.js";
import {
  CHECKOUT, clean, day, each, eachOrder, eachQuery, found, known, list, MAY_DIFFER, number, orNothing,
  round2, round3, siteAmount, together, UNITS, wholePacks,
} from "./shared.js";
import type { Amount, Cart, CartLine, Delivery, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
import { cartLine } from "./view.js";

// Only the fields we use; the site returns many more.
interface RawProduct {
  productId: number;
  productName: string;
  /** The range of a pack for goods sold by weight; for others a size that the name lacks, or nothing useful. */
  packagingInfo?: string;
  isAdult?: boolean;
  price?: { discountedPrice?: number | null; basePrice?: number; measurePrice?: string | number };
  restInformation?: { isAvailable?: boolean; deliveryCountMax?: number };
  quantityInfo?: { quantityInBasket?: number; quantityInOrder?: number; startOrderFrom?: number; division?: number; measure?: string };
  legalInfo?: { trademarkName?: string; manufacturerName?: string; countryOfManufacture?: string };
  description?: { composition?: string; productDescription?: string; storagePeriod?: string };
  additionalProperties?: { groupProperty?: RawProperty[] }[];
  customPropertyGroup?: RawProperty[];
  productRating?: { productRating?: number; productRatingCount?: number };
}
interface RawProperty { propertyName: string; propertyValue?: string[] | null }
interface RawReviews { ratings?: Record<string, number>; reviews?: { rating?: number; reviewDate?: number; review?: string }[] }
interface RawCard { product?: RawProduct; review?: RawReviews | null }
interface RawBasket { availableItems?: RawProduct[]; unavailableItems?: RawProduct[]; basketPrice?: { paymentAmount?: number }; expressDeliveryPrice?: number }
interface RawSearch { listing?: { products?: RawProduct[]; productsAmount?: number }; correction?: string }
interface RawOrder { id: number; createdAt?: number; totalPrice?: number; products?: RawProduct[] }
interface RawProfile { currentRecipient?: unknown; dateRegistration?: unknown; earliestDelivery?: { deliveryPrice?: number } | null }
interface RawSlot { minOrderAmount?: number }
interface RawSlots { standard?: RawSlot[]; express?: RawSlot[] }

/** What the account still lacks before the cart can be changed. */
export type AccountState = "signed_out" | "no_address" | "ready";

const SORTS: Record<Sort, number> = { expensive: 1, cheap: 2, rating: 3, popular: 4, relevance: 5 };

/** `soldByWeight` is false even for potatoes, so the measure decides. */
const byWeight = (p: RawProduct) => p.quantityInfo?.measure === "кг";
const packKgOf = (p: RawProduct) => (byWeight(p) ? p.quantityInfo?.division || undefined : undefined);
/** Site units (pieces or kilograms) to ours (pieces or packs). Unknown without a pack size. 18.2 / 2.6 is not exact in floating point. */
function toQuantity(p: RawProduct, amount: number | null | undefined): number | undefined {
  if (amount == null) return undefined;
  if (!byWeight(p)) return amount;
  const pack = packKgOf(p);
  return pack ? round3(amount / pack) : undefined;
}

/** "Сыр Классический, 45%, " and "200 г" come apart: the site joins them on its pages. */
function nameOf(p: RawProduct): string {
  const size = !byWeight(p) && /\d/.test(p.packagingInfo ?? "") ? p.packagingInfo : "";
  const joined = `${p.productName ?? ""} ${size}`.slice(0, 1_000);
  const tidy = joined.replace(/\s+/g, " ").replace(/[\s,]+$/, "");
  return clean(tidy, 200) ?? `Product ${p.productId}`;
}

/** Cards and carts say "Цена за 1 кг. 9,20 р."; search gives a bare "9.2", whose unit follows from the size. */
function unitPriceOf(raw: string | number | undefined, price: number | undefined, name: string): string | undefined {
  const words = /за 1\s*(кг|л|шт)\.?\s*(\d+(?:[.,]\d+)?)/i.exec(String(raw ?? ""));
  if (words) {
    const [, unit, value] = words;
    return `${Number(value!.replace(",", "."))}/${UNITS[unit!.toLowerCase()]}`;
  }
  const siteValue = Number(raw);
  const size = parseSize(name);
  const computed = unitPrice(price, size);
  if (!computed) return undefined;
  // The site knows the net weight better, but for some goods it counts per gram.
  const expected = parseFloat(computed);
  const isPlausible = siteValue > expected / 5 && siteValue < expected * 5;
  return isPlausible ? `${siteValue}/${size!.unit === "g" ? "kg" : "l"}` : computed;
}

function toProduct(p: RawProduct): Product {
  const id = String(number("edostavka", p.productId, "productId"));
  const { price: prices, quantityInfo: q } = p;
  // A missing price is not a zero.
  const price = prices?.discountedPrice ?? undefined;
  const weight = byWeight(p);
  const pack = packKgOf(p);
  const range = weight ? parseRange(p.packagingInfo) : undefined;
  const name = nameOf(p);
  const min = toQuantity(p, q?.startOrderFrom);
  const max = toQuantity(p, p.restInformation?.deliveryCountMax);
  return {
    id,
    name,
    brand: clean(p.legalInfo?.trademarkName, 100),
    price,
    oldPrice: prices?.basePrice && price && prices.basePrice > price ? prices.basePrice : undefined,
    byWeight: weight,
    packKg: pack,
    packMinKg: range && pack && range.min < pack ? range.min : undefined,
    packPrice: pack && price !== undefined ? round2(price * pack) : undefined,
    unitPrice: weight ? undefined : unitPriceOf(prices?.measurePrice, price, name),
    minQuantity: min && Math.ceil(min),
    step: weight ? 1 : q?.division,
    maxQuantity: max && Math.floor(max),
    rating: p.productRating?.productRating,
    ratingCount: p.productRating?.productRatingCount || undefined,
    adultsOnly: p.isAdult ? true : undefined,
    available: p.restInformation?.isAvailable ?? false,
    url: `${EDOSTAVKA_SITE}/product/${id}`,
  };
}

/** `amount` is in the units of the site. */
function toLine(raw: RawProduct, amount: number | null | undefined): CartLine {
  const p = toProduct(raw);
  const sum = p.price === undefined || amount == null ? undefined : round2(p.price * amount);
  return cartLine(p, toQuantity(raw, amount), sum);
}

function toOrdered(p: RawProduct) {
  const quantity = toQuantity(p, p.quantityInfo?.quantityInOrder);
  return {
    id: String(number("edostavka", p.productId, "productId")),
    name: nameOf(p),
    quantity: byWeight(p) ? wholePacks(quantity) : quantity,
  };
}

function propertiesOf(p: RawProduct): Record<string, string | undefined> {
  const grouped = (p.additionalProperties ?? []).flatMap((group) => group.groupProperty ?? []);
  const entries: [string, string | undefined][] = [];
  for (const { propertyName, propertyValue } of [...grouped, ...(p.customPropertyGroup ?? [])]) {
    const name = clean(propertyName, 100);
    if (name) entries.push([name, clean((propertyValue ?? []).join(", "), 300)]);
  }
  return Object.fromEntries(entries);
}

function minimumsOf(slots: RawSlot[] | undefined): number[] {
  const amounts = (Array.isArray(slots) ? slots : []).map((slot) => slot?.minOrderAmount).filter((amount) => typeof amount === "number");
  return [...new Set(amounts)].sort((a, b) => a - b);
}

/** What buyers wrote. Their names are never returned. */
function reviewsView(raw: RawReviews | null | undefined) {
  const byStars = [5, 4, 3, 2, 1].map((stars) => [stars, raw?.ratings?.[`rating${stars}Count`] ?? 0] as const).filter(([, count]) => count);
  const latest = (raw?.reviews ?? []).filter((r) => r.review?.trim()).slice(0, 10);
  return {
    ratingsByStars: byStars.length ? Object.fromEntries(byStars) : undefined,
    latestReviews: latest.map((r) => ({ rating: r.rating, date: day(r.reviewDate), text: clean(r.review, 300) })),
  };
}

const GUEST = "Not signed in: prices and stock are those of the default location.";
const NO_ADDRESS = "The Edostavka account has no delivery address, so prices and stock are those of the default location. The user can set one in the window that login opens.";
const UNCHECKED = "The delivery address could not be checked, so prices and stock may be those of the default location.";
const NOTES: Record<AccountState, string | undefined> = { signed_out: GUEST, no_address: NO_ADDRESS, ready: undefined };
const noteFor = (state: AccountState | undefined) => (state ? NOTES[state] : UNCHECKED);

export class Edostavka implements Store {
  readonly checkout = CHECKOUT;

  constructor(private readonly api = new EdostavkaApi()) {}

  isId(id: string) {
    return /^[1-9]\d{0,14}$/.test(id);
  }

  /** Prices and stock may differ after a login or a new address. */
  forgetSearches() {
    this.api.clearCache();
  }

  #profile(signal?: AbortSignal, cache = false) {
    return this.api.call<RawProfile>("GET", "user/short-profile", { signal, cache });
  }

  async accountState(signal?: AbortSignal, cache = false): Promise<AccountState> {
    const profile = await ifSignedIn(this.#profile(signal, cache));
    if (profile === undefined) return "signed_out";
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new SiteChanged("edostavka", "no profile");
    // Guests get a profile too, but without a registration date.
    if (!profile.dateRegistration) return "signed_out";
    return profile.currentRecipient ? "ready" : "no_address";
  }

  /** The login window also asks for an address, so both are needed here. */
  async signedIn(signal?: AbortSignal): Promise<boolean> {
    return (await this.accountState(signal)) === "ready";
  }

  async search(queries: string[], { limit, page, sort }: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    const results = await eachQuery(queries, async (query) => {
      // Always send the sort: the site remembers the last one for the session.
      const body = { query, limit, pageNumber: page, sortId: SORTS[sort] };
      const answer = await this.api.call<RawSearch | null>("POST", "search/full", { body, guestAllowed: true, cache: true, signal });
      const products = list("edostavka", answer?.listing?.products, "listing.products").map(toProduct);
      return { total: answer?.listing?.productsAmount, correctedTo: clean(answer?.correction, 100), products };
    });
    return { note: await this.#note(signal), results };
  }

  /** Whose prices these are, when not those of the user's address. Asks the site once in a few minutes. */
  async #note(signal?: AbortSignal, guest = this.api.asGuest): Promise<string | undefined> {
    const note = guest || this.api.asGuest ? GUEST : noteFor(await this.#knownState(signal, true));
    return note && `${note} ${MAY_DIFFER}`;
  }

  /** Undefined when the site did not say: the answer that needs it is already known. */
  async #knownState(signal: AbortSignal | undefined, cache = false): Promise<AccountState | undefined> {
    try {
      return await this.accountState(signal, cache);
    } catch (e) {
      if (e instanceof ShopError) return undefined;
      throw e;
    }
  }

  async product(id: string, signal?: AbortSignal) {
    const { product: p, review } = await this.#card(id, signal);
    return {
      product: toProduct(p),
      details: {
        ingredients: clean(p.description?.composition),
        description: clean(p.description?.productDescription),
        storage: clean(p.description?.storagePeriod, 600),
        properties: propertiesOf(p),
        manufacturer: clean(p.legalInfo?.manufacturerName, 300),
        country: clean(p.legalInfo?.countryOfManufacture, 100),
        ...reviewsView(review),
      },
      note: await this.#note(signal),
    };
  }

  /**
   * One request for each product, and the site may need seconds for it. Products of a search made in the
   * last minutes need none: the search holds the same fields, and an agent compares what it has just found.
   * The cards are cached too, so a call that ran out of time goes on where it stopped when it is repeated.
   * What was out of stock is asked again: it may be back, and it cannot be put into a cart on an old answer.
   */
  async products(ids: string[], signal?: AbortSignal) {
    // Asked before the cards: one of them may find that a refused login works again, but the cached prices are a guest's.
    const guest = this.api.asGuest;
    const searched = this.api.cached<RawSearch>("search/full").flatMap((answer) => answer?.listing?.products ?? []);
    const lastFound = new Map(searched.map((p) => [String(p?.productId), p]));
    const isAvailable = (p: RawProduct | undefined) => Boolean(p?.restInformation?.isAvailable);
    const products = await each(ids, async (id) => {
      const p = lastFound.get(id);
      if (p && isAvailable(p)) return toProduct(p);
      // The last search beats an older card, too.
      const cache = p ? undefined : (card: RawCard | undefined) => isAvailable(card?.product);
      return toProduct((await this.#card(id, signal, cache)).product);
    });
    return { products, note: await this.#note(signal, guest) };
  }

  async #card(id: string, signal?: AbortSignal, cache?: (card: any) => boolean): Promise<{ product: RawProduct; review: RawCard["review"] }> {
    const card = await found("edostavka", this.api.call<RawCard | null>("GET", `product/${id}`, { guestAllowed: true, cache, signal }));
    if (!card?.product) throw new SiteChanged("edostavka", "no product");
    return { product: card.product, review: card.review };
  }

  async cart(signal?: AbortSignal, { delivery: terms = true, beforeChange = false } = {}): Promise<Cart> {
    const basket = await this.api.call<RawBasket>("GET", "basket", { signal });
    const available = list("edostavka", basket?.availableItems, "availableItems");
    const unavailable = list("edostavka", basket.unavailableItems, "unavailableItems");
    const state = beforeChange ? await this.accountState(signal) : await this.#latestState(signal);
    // The site has carts for visitors too, but nobody would find that one.
    if (state === "signed_out") throw new LoginRequired("edostavka");
    let delivery: Delivery | null | undefined = terms ? null : undefined;
    let termsNote: string | undefined;
    try {
      if (terms) delivery = await this.#terms(basket.expressDeliveryPrice, signal);
    } catch (e) {
      // The cart itself is already known.
      if (!(e instanceof ShopError)) throw e;
      termsNote = `The delivery terms are unknown. ${e.message}`;
    }
    return {
      items: available.map((p) => toLine(p, number("edostavka", p.quantityInfo?.quantityInBasket, "quantityInBasket"))),
      unavailable: orNothing(unavailable.map((p) => ({ ...toLine(p, p.quantityInfo?.quantityInBasket), available: false as const }))),
      goodsTotal: known(basket.basketPrice?.paymentAmount),
      delivery,
      cartUrl: `${EDOSTAVKA_SITE}/cart`,
      addressRequired: state === "no_address" ? true : undefined,
      note: [noteFor(state), termsNote].filter(Boolean).join(" ") || undefined,
    };
  }

  /** From the cache when that says "ready"; anything else is asked again. */
  async #latestState(signal: AbortSignal | undefined): Promise<AccountState | undefined> {
    const cached = await this.#knownState(signal, true);
    if (cached === "ready") return cached;
    // The user may have set the address since, and the prices found before were not for it.
    const now = await this.#knownState(signal);
    if (now === "ready") this.forgetSearches();
    return now;
  }

  async put(amounts: Amount[], _before: Cart, signal?: AbortSignal) {
    return each(amounts, (amount) => {
      const body = { productId: Number(amount.id), quantityInBasket: siteAmount(amount), gtmItemListId: "", gtmItemListName: "" };
      return this.api.call("POST", "basket", { body, signal });
    });
  }

  async remove(ids: string[], _before: Cart, signal?: AbortSignal) {
    return together(ids, () => this.api.call("DELETE", "basket", { body: { productIds: ids.map(Number) }, signal }));
  }

  async delivery(signal?: AbortSignal) {
    const basket = await this.api.call<RawBasket>("GET", "basket", { signal });
    return this.#terms(basket?.expressDeliveryPrice, signal);
  }

  /** The site keeps the minimum order in every slot, about 58 KB for a few numbers. */
  async #terms(expressPrice: number | undefined, signal?: AbortSignal): Promise<Delivery | null> {
    const slots = await this.api.call<RawSlots>("GET", "basket/slots", { signal });
    const standard = minimumsOf(slots?.standard);
    const express = minimumsOf(slots?.express);
    if (!standard.length && !express.length) return null;
    let price: number | undefined;
    try {
      // The slots have no price, the profile has the one of the next slot.
      price = known((await this.#profile(signal, true))?.earliestDelivery?.deliveryPrice);
    } catch (e) {
      if (!(e instanceof ShopError)) throw e;
    }
    return {
      price: standard.length ? price : undefined,
      minOrder: orNothing(standard),
      express: express.length ? { price: known(expressPrice), minOrder: express } : undefined,
    };
  }

  /** Products only: the address and recipient in the raw order are never returned. */
  async orders(last: number, signal?: AbortSignal): Promise<Order[]> {
    const page = await this.api.call<{ orders?: RawOrder[] }>("GET", "orders", { signal });
    // One page holds 8 orders. Their order is not documented, so sort them here.
    const newest = [...list("edostavka", page?.orders, "orders")].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.id - a.id);
    return eachOrder(newest.slice(0, last), (o) => day(o.createdAt), async ({ id }) => {
      const order = await this.api.call<RawOrder>("GET", `orders/${id}`, { signal });
      if (!order) throw new SiteChanged("edostavka", "no order");
      return {
        date: day(order.createdAt),
        goodsTotal: order.totalPrice,
        products: list("edostavka", order.products, "products").map(toOrdered),
      };
    });
  }
}
