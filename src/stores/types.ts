import type { Failure, ShopError } from "../errors.js";

export const STORES = ["edostavka", "gippo", "green"] as const;
export type StoreName = (typeof STORES)[number];
/** Where data comes from: a store, or the site that knows shelf prices only. */
export type SourceName = StoreName | "infoprice";
export const LABEL: Record<SourceName, string> = { edostavka: "Edostavka", gippo: "Gippo", green: "Green", infoprice: "Infoprice" };

export const SORT_NAMES = ["relevance", "cheap", "expensive", "rating", "popular"] as const;
export type Sort = (typeof SORT_NAMES)[number];
export interface SearchOptions { limit: number; page: number; sort: Sort }

/** One product, in the same units for every store. Money is in BYN. */
export interface Product {
  id: string;
  name: string;
  brand?: string;
  /** Without a loyalty card: per piece, or per kilogram when `byWeight`. */
  price?: number;
  priceWithCard?: number;
  oldPrice?: number;
  byWeight: boolean;
  /** Kilograms the store counts for one pack. Unknown means it cannot be ordered. */
  packKg?: number;
  /** The lightest pack, when the store gives a range. */
  packMinKg?: number;
  packPrice?: number;
  /** As the store wrote it, for example "400г". */
  size?: string;
  /** Gross weight, only a hint when the size is unknown. */
  grossKg?: number;
  /** For example "10.03/kg". */
  unitPrice?: string;
  /** In pieces or packs. */
  minQuantity?: number;
  step?: number;
  maxQuantity?: number;
  rating?: number;
  ratingCount?: number;
  adultsOnly?: true;
  /** A shopping bag: the store counts them itself. */
  bag?: true;
  /** Only where the answer of the store has them; never shown to the model. */
  barcodes?: string[];
  available: boolean;
  url?: string;
}

export interface CartLine {
  id: string;
  name: string;
  /** In pieces or packs. Unknown when the pack size or, for goods set aside, the quantity is not given. */
  quantity?: number;
  /** What all packs of weighed goods weigh together, for example "3-3.6 kg". */
  amount?: string;
  sum?: number;
  /** The store weighs the goods, so the sum may change. */
  approx?: true;
  size?: string;
  unitPrice?: string;
  available?: false;
}
/** What the store charges for bringing an order. What it did not say is missing. */
export interface Delivery {
  price?: number;
  freeFrom?: number;
  /** The minimums of the time slots, the lowest first. Never empty. */
  minOrder?: number[];
  /** A faster delivery with terms of its own. */
  express?: { price?: number; minOrder?: number[] };
}
export interface Cart {
  items: CartLine[];
  /** Goods the store ran out of. They are not in the total. */
  unavailable?: CartLine[];
  bags?: { id: string; name: string; quantity: number; sum?: number }[];
  /** Without bags and delivery. */
  goodsTotal?: number;
  /** What the site itself shows, when it shows one. */
  siteTotal?: number;
  /** Only what the store supplied; null when it supplied nothing, missing when nobody asked. */
  delivery?: Delivery | null;
  cartUrl: string;
  /** Nothing can be put into this cart yet. `note` says what to do. */
  addressRequired?: true;
  note?: string;
}
/** The final amount of one product in the cart, above zero, in pieces or packs. */
export interface Amount { id: string; quantity: number; packKg?: number }
export interface Address { id: string | undefined; address?: string }
export interface DeliveryAddress { type: string; active: Address | null; saved: Address[]; branch?: string; note?: string }
export interface Order {
  date?: string;
  kind?: string;
  /** A cancelled order is not a purchase. */
  status?: string;
  goodsTotal?: number;
  products?: { id: string; name: string; quantity?: number }[];
  /** Why this order has no products here. */
  error?: string;
}

export type QueryResult = { query: string } & (
  | { total?: number; correctedTo?: string; products: Product[] }
  | Failure
);
export interface SearchResult {
  /** Which location the prices come from, when it is not the user's address. */
  note?: string;
  sortApplied?: "relevance";
  results: QueryResult[];
}

export type Outcome<T> = { value: T } | { error: ShopError };

export interface Store {
  isId(id: string): boolean;
  signedIn(signal?: AbortSignal): Promise<boolean>;
  search(queries: string[], options: SearchOptions, signal?: AbortSignal): Promise<SearchResult>;
  /** `details` holds what only the product card has: ingredients, nutrition, reviews. */
  product(id: string, signal?: AbortSignal): Promise<{ product: Product; details: object; note?: string }>;
  /** Prices and stock of many products, one outcome for each id. */
  products(ids: string[], signal?: AbortSignal): Promise<{ products: Outcome<Product>[]; note?: string }>;
  /** Codes of products whose list answers lack them. Only Green needs it. */
  barcodes?(ids: string[], signal?: AbortSignal): Promise<Outcome<string[]>[]>;
  /** For each list of codes, the product that has one of them, if the store sells it. Edostavka knows no codes. */
  byBarcode?(codes: string[][], signal?: AbortSignal): Promise<Outcome<Product | undefined>[]>;
  /**
   * The same store for the reads of one comparison: the account and the address are read once. Only Green has it.
   * Never for a cart or a write, which need the account as it is now.
   */
  forOneComparison?(): Store;
  /**
   * Asking for the delivery terms may cost one more request.
   * `beforeChange` makes sure that this is the user's own cart, and fails when the store does not say.
   */
  cart(signal?: AbortSignal, options?: { delivery?: boolean; beforeChange?: boolean }): Promise<Cart>;
  /**
   * Both write, with one outcome for each product. A success only means that the site did not refuse: read the cart
   * again. The caller holds the lock and has checked the products; `before` is the cart as it is now.
   */
  put(amounts: Amount[], before: Cart, signal?: AbortSignal): Promise<Outcome<unknown>[]>;
  remove(ids: string[], before: Cart, signal?: AbortSignal): Promise<Outcome<unknown>[]>;
  /** What the user must know before opening `cartUrl`. */
  readonly checkout: string;
  /** Delivery terms that do not depend on what is in the cart now; null when the store reports none. */
  delivery(signal?: AbortSignal): Promise<Delivery | null>;
  orders(last: number, signal?: AbortSignal): Promise<Order[]>;
}

/** Gippo and Green. In Edostavka the user sets the address in the login window. */
export interface AddressStore extends Store {
  deliveryAddress(signal?: AbortSignal): Promise<DeliveryAddress>;
  /** Writes. The caller holds the lock and checks the result. */
  chooseAddress(savedId: string, signal?: AbortSignal): Promise<void>;
}
