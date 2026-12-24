import { LoginRequired, NotAttempted, ShopError, SiteChanged, Unreachable } from "../errors.js";
import { parseRange, parseSize } from "../size.js";
import { EDOSTAVKA_SITE, EdostavkaApi } from "./edostavka-api.js";
import { clean, day, eachQuery, list, round2, round3 } from "./shared.js";
import type { Cart, Order, Product, SearchOptions, SearchResult, Sort, Store } from "./types.js";
import { cartLine } from "./view.js";

// Only the fields we use; the site returns many more.
interface RawProduct {
  productId: number;
  productName: string;
  packagingInfo?: string;
  price?: { discountedPrice?: number; basePrice?: number; measurePrice?: string | number };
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
interface RawBasket { availableItems?: RawProduct[]; unavailableItems?: RawProduct[]; basketPrice?: { paymentAmount?: number }; expressDeliveryPrice?: number }
interface RawSearch { listing?: { products?: RawProduct[]; productsAmount?: number }; correction?: string }
interface RawOrder { id: number; createdAt?: number; totalPrice?: number; products?: RawProduct[] }
interface RawSlots { standard?: { minOrderAmount?: number }[]; express?: { minOrderAmount?: number }[] }

/** What the account still lacks before the cart can be changed. */
export type AccountState = "signed_out" | "no_address" | "ready";

/** Sort ids of the site. */
const SORTS: Record<Sort, number> = { expensive: 1, cheap: 2, rating: 3, popular: 4, relevance: 5 };

/** `soldByWeight` is false even for potatoes, so the measure decides. */
const byWeight = (p: RawProduct) => p.quantityInfo?.measure === "кг";
/** Site units (pieces or kilograms) to ours (pieces or packs). 18.2 / 2.6 is not exact in floating point. */
const toQuantity = (p: RawProduct, amount: number | undefined) =>
  amount === undefined ? undefined : byWeight(p) ? round3(amount / (p.quantityInfo?.division || 1)) : amount;

/** Cards and carts say "Цена за 1 кг. 9,20 р."; search gives a bare "9.2", whose unit follows from the size. */
function unitPriceOf(raw: string | number | undefined, name: string): string | undefined {
  const words = /за 1\s*(кг|л|шт)\.?\s*(\d+(?:[.,]\d+)?)/i.exec(String(raw ?? ""));
  if (words) return `${Number(words[2]!.replace(",", "."))}/${{ кг: "kg", л: "l", шт: "pc" }[words[1]!.toLowerCase()]}`;
  const value = Number(raw);
  const size = parseSize(name);
  return value > 0 && size ? `${value}/${size.unit === "g" ? "kg" : "l"}` : undefined;
}

function toProduct(p: RawProduct): Product {
  const { price, quantityInfo: q } = p;
  const weight = byWeight(p);
  const pack = weight ? q?.division || undefined : undefined;
  const range = weight ? parseRange(p.packagingInfo) : undefined;
  const name = clean(p.productName, 200) ?? `Product ${p.productId}`;
  return {
    id: String(p.productId),
    name,
    brand: clean(p.legalInfo?.trademarkName, 100),
    price: price?.discountedPrice,
    oldPrice: price?.basePrice && price.discountedPrice && price.basePrice > price.discountedPrice ? price.basePrice : undefined,
    byWeight: weight,
    packKg: pack,
    packMinKg: range && pack && range.min < pack ? range.min : undefined,
    packPrice: pack && price?.discountedPrice !== undefined ? round2(price.discountedPrice * pack) : undefined,
    unitPrice: weight ? undefined : unitPriceOf(price?.measurePrice, name),
    minQuantity: toQuantity(p, q?.startOrderFrom),
    step: weight ? 1 : q?.division,
    maxQuantity: p.restInformation?.deliveryCountMax === undefined ? undefined : Math.floor(toQuantity(p, p.restInformation.deliveryCountMax)!),
    rating: p.productRating?.productRating,
    ratingCount: p.productRating?.productRatingCount || undefined,
    available: p.restInformation?.isAvailable ?? false,
    url: `${EDOSTAVKA_SITE}/product/${p.productId}`,
  };
}

/** What buyers wrote. Their names are never returned. */
function reviewsView({ ratings = {}, reviews = [] }: RawReviews = {}) {
  const stars = [5, 4, 3, 2, 1].map((n) => [n, ratings[`rating${n}Count`] ?? 0] as const).filter(([, count]) => count);
  return {
    ratingsByStars: stars.length ? Object.fromEntries(stars) : undefined,
    latestReviews: reviews.filter((r) => r.review?.trim()).map((r) => ({ rating: r.rating, date: day(r.reviewDate), text: clean(r.review, 300) })),
  };
}

export class Edostavka implements Store {
  readonly name = "edostavka";

  constructor(private readonly api = new EdostavkaApi()) {}

  isId(id: string) {
    return /^[1-9]\d{0,14}$/.test(id);
  }

  /** Prices and stock may differ after a login or a new address. */
  forgetSearches() {
    this.api.clearCache();
  }

  async accountState(signal?: AbortSignal): Promise<AccountState> {
    try {
      const profile = await this.api.call<{ currentRecipient?: unknown; dateRegistration?: unknown }>("GET", "user/short-profile", { signal });
      // Guests get a profile too, but without a registration date.
      if (!profile.dateRegistration) return "signed_out";
      return profile.currentRecipient ? "ready" : "no_address";
    } catch (e) {
      if (e instanceof LoginRequired) return "signed_out";
      throw e;
    }
  }

  /** The login window also asks for an address, so both are needed here. */
  async signedIn(): Promise<boolean> {
    return (await this.accountState()) === "ready";
  }

  async search(queries: string[], { limit, page, sort }: SearchOptions, signal?: AbortSignal): Promise<SearchResult> {
    const results = await eachQuery(queries, async (query) => {
      // Always send the sort: the site remembers the last one for the session.
      const body = { query, limit, pageNumber: page, sortId: SORTS[sort] };
      const { listing, correction } = await this.api.call<RawSearch>("POST", "search/full", { body, guest: true, cache: true, signal });
      return { total: listing?.productsAmount, correctedTo: clean(correction, 100), products: list("edostavka", listing?.products, "listing.products").map(toProduct) };
    });
    return { note: this.#note(), results };
  }

  #note() {
    return this.api.asGuest ? "Not signed in: prices and stock are those of the default location." : undefined;
  }

  async product(id: string, signal?: AbortSignal) {
    let answer: { product?: RawProduct; review?: RawReviews };
    try {
      answer = await this.api.call("GET", `product/${id}`, { guest: true, signal });
    } catch (e) {
      if (e instanceof ShopError && e.http === 404) throw new ShopError("Edostavka has no such product. Take the id from search_products.", 404);
      throw e;
    }
    const { product: p, review } = answer;
    if (!p) throw new SiteChanged("edostavka", "no product");
    const properties = [...(p.additionalProperties ?? []).flatMap((g) => g.groupProperty ?? []), ...(p.customPropertyGroup ?? [])];
    return {
      product: toProduct(p),
      details: {
        ingredients: clean(p.description?.composition),
        description: clean(p.description?.productDescription),
        storage: clean(p.description?.storagePeriod, 600),
        properties: Object.fromEntries(properties.map((x) => [x.propertyName, clean((x.propertyValue ?? []).join(", "), 300)])),
        manufacturer: clean(p.legalInfo?.manufacturerName, 300),
        country: clean(p.legalInfo?.countryOfManufacture, 100),
        ...reviewsView(review),
      },
      note: this.#note(),
    };
  }

  async cart(signal?: AbortSignal): Promise<Cart> {
    const b = await this.api.call<RawBasket>("GET", "basket", { signal });
    const available = list("edostavka", b?.availableItems, "availableItems");
    const unavailable = list("edostavka", b.unavailableItems, "unavailableItems");
    const line = (raw: RawProduct) => {
      const p = toProduct(raw);
      const amount = raw.quantityInfo?.quantityInBasket ?? 0;
      return cartLine(p, toQuantity(raw, amount) ?? 0, p.price === undefined ? undefined : round2(p.price * amount));
    };
    const { delivery, note } = await this.#delivery(b.expressDeliveryPrice, signal);
    return {
      items: available.map(line),
      unavailable: unavailable.length ? unavailable.map((p) => ({ ...line(p), available: false })) : undefined,
      goodsTotal: b.basketPrice?.paymentAmount,
      delivery,
      cartUrl: `${EDOSTAVKA_SITE}/cart`,
      note,
    };
  }

  /** The site keeps the minimum order in every slot, about 58 KB for a few numbers. */
  async #delivery(expressPrice: number | undefined, signal?: AbortSignal): Promise<Pick<Cart, "delivery" | "note">> {
    try {
      const slots = await this.api.call<RawSlots>("GET", "basket/slots", { signal });
      const minimums = (s: RawSlots["standard"]) =>
        [...new Set((Array.isArray(s) ? s : []).flatMap((x) => (typeof x?.minOrderAmount === "number" ? [x.minOrderAmount] : [])))].sort((a, b) => a - b);
      const [standard, express] = [minimums(slots?.standard), minimums(slots?.express)];
      if (!standard.length && !express.length) return { delivery: null };
      return {
        delivery: {
          standard: standard.length ? { minOrder: standard } : undefined,
          express: express.length ? { price: expressPrice, minOrder: express } : undefined,
        },
      };
    } catch (e) {
      // The cart itself is already known.
      if (e instanceof ShopError) return { delivery: null, note: `The delivery terms are unknown. ${e.message}` };
      throw e;
    }
  }

  /** Products only: the address and recipient in the raw order are never returned. */
  async orders(last: number, signal?: AbortSignal): Promise<Order[]> {
    const r = await this.api.call<{ orders?: RawOrder[] }>("GET", "orders", { signal });
    // One page holds 8 orders. Their order is not documented, so sort them here.
    const newest = [...list("edostavka", r?.orders, "orders")].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.id - a.id);
    const orders: Order[] = [];
    for (const { id, createdAt } of newest.slice(0, last)) {
      try {
        const o = await this.api.call<RawOrder>("GET", `orders/${id}`, { signal });
        orders.push({
          date: day(o.createdAt),
          goodsTotal: o.totalPrice,
          products: list("edostavka", o.products, "products").map((p) => ({
            id: String(p.productId),
            name: clean(p.productName, 200) ?? `Product ${p.productId}`,
            quantity: byWeight(p) ? Math.max(1, Math.round(toQuantity(p, p.quantityInfo?.quantityInOrder) ?? 1)) : p.quantityInfo?.quantityInOrder,
          })),
        });
      } catch (e) {
        if (!(e instanceof ShopError) || e instanceof LoginRequired || e instanceof Unreachable || e instanceof NotAttempted) throw e;
        // One broken order keeps the others.
        orders.push({ date: day(createdAt), status: "could not be read", products: [] });
      }
    }
    return orders;
  }
}
