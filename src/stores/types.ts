export const STORES = ["edostavka", "gippo", "green"] as const;
export type StoreName = (typeof STORES)[number];

export const SORT_NAMES = ["relevance", "cheap", "expensive", "rating", "popular"] as const;
export type Sort = (typeof SORT_NAMES)[number];
export interface SearchOptions { limit: number; page: number; sort: Sort }

/** One product, in the same units for every store. Money is in BYN. */
export interface Product {
  id: string;
  name: string;
  brand?: string | undefined;
  /** Without a loyalty card: per piece, or per kilogram when `byWeight`. */
  price?: number | undefined;
  priceWithCard?: number | undefined;
  oldPrice?: number | undefined;
  byWeight: boolean;
  /** Kilograms the store counts for one pack. Unknown means it cannot be ordered. */
  packKg?: number | undefined;
  /** The lightest pack, when the store gives a range. */
  packMinKg?: number | undefined;
  packPrice?: number | undefined;
  /** As the store wrote it, for example "400г". */
  size?: string | undefined;
  /** Gross weight, only a hint when the size is unknown. */
  grossKg?: number | undefined;
  /** For example "10.03/kg". */
  unitPrice?: string | undefined;
  /** In pieces or packs. */
  minQuantity?: number | undefined;
  step?: number | undefined;
  maxQuantity?: number | undefined;
  rating?: number | undefined;
  ratingCount?: number | undefined;
  adultsOnly?: true | undefined;
  available: boolean;
  url?: string | undefined;
}

export interface CartLine {
  id: string;
  name: string;
  /** In pieces or packs. Unknown when the pack size or, for goods set aside, the quantity is not given. */
  quantity?: number | undefined;
  sum?: number | undefined;
  /** The store weighs the goods, so the sum may change. */
  approx?: true | undefined;
  size?: string | undefined;
  unitPrice?: string | undefined;
  available?: false | undefined;
}
export interface Cart {
  items: CartLine[];
  /** Goods the store ran out of. They are not in the total. */
  unavailable?: CartLine[] | undefined;
  bags?: { name: string; quantity: number; sum?: number | undefined }[] | undefined;
  /** Without bags and delivery. */
  goodsTotal?: number | undefined;
  /** What the site itself shows, when it shows one. */
  siteTotal?: number | undefined;
  /** Only what the store supplied; null when it supplied nothing. */
  delivery: object | null;
  cartUrl: string;
  note?: string | undefined;
}
export interface Order {
  date?: string | undefined;
  kind?: string | undefined;
  /** A cancelled order is not a purchase. */
  status?: string | undefined;
  goodsTotal?: number | undefined;
  products?: { id: string; name: string; quantity?: number | undefined }[] | undefined;
  /** Why this order has no products here. */
  error?: string | undefined;
}

export type QueryResult = { query: string } & (
  | { total?: number | undefined; correctedTo?: string | undefined; products: Product[] }
  | { status: string; reason: string }
);
export interface SearchResult {
  /** Which location the prices come from, when it is not the user's address. */
  note?: string | undefined;
  sortApplied?: "relevance" | undefined;
  results: QueryResult[];
}

export interface Store {
  readonly name: StoreName;
  isId(id: string): boolean;
  signedIn(signal?: AbortSignal): Promise<boolean>;
  search(queries: string[], options: SearchOptions, signal?: AbortSignal): Promise<SearchResult>;
  /** `details` holds what only the product card has: ingredients, nutrition, reviews. */
  product(id: string, signal?: AbortSignal): Promise<{ product: Product; details: object; note?: string | undefined }>;
  cart(signal?: AbortSignal): Promise<Cart>;
  orders(last: number, signal?: AbortSignal): Promise<Order[]>;
  /** Edostavka has none: the user sets the address in the login window. */
  deliveryAddress?(signal?: AbortSignal): Promise<object>;
}
