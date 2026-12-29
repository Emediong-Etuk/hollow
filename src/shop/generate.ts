/**
 * Sample data for a small shop. Deterministic: the same seed and date always give the same rows, and a later
 * date continues the same history, so backups for different days look like the same shop growing.
 */
export type Row = Record<string, string | number | null>;
export type ShopData = Record<ShopTable, Row[]>;
export const SHOP_TABLES = ["customers", "products", "orders", "order_items", "payments", "refunds", "stock_movements"] as const;
export type ShopTable = (typeof SHOP_TABLES)[number];

/** How often the legitimate oddities happen. */
export interface ShopProfile {
  ordersPerDay: number;
  quietDay: number;
  freeOrder: number;
  cancelled: number;
  instalments: number;
  refund: number;
  failedPayment: number;
  products: number;
  historyDays: number;
}

export const DEFAULT_PROFILE: ShopProfile = {
  ordersPerDay: 9, quietDay: 0.05, freeOrder: 0.02, cancelled: 0.07, instalments: 0.08,
  refund: 0.06, failedPayment: 0.05, products: 48, historyDays: 90,
};

export function rng(seed: number): () => number {
  let a = seed >>> 0; // mulberry32
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const FIRST = ["Ada", "Bola", "Chidi", "Dara", "Efe", "Femi", "Grace", "Hana", "Ife", "Jide", "Kemi", "Lola", "Musa", "Ngozi", "Ola", "Priya", "Rohan", "Sade", "Tunde", "Zainab"];
const LAST = ["Abiola", "Bello", "Chukwu", "Danjuma", "Eze", "Falana", "Gupta", "Hassan", "Iyer", "Johnson", "Kalu", "Lawal", "Mensah", "Nwosu", "Okafor", "Patel"];
const THINGS = ["Mug", "Lamp", "Notebook", "Backpack", "Kettle", "Blanket", "Speaker", "Charger", "Bottle", "Cushion"];
const STYLES = ["Plain", "Woven", "Travel", "Studio", "Classic", "Mini"];
const CATEGORIES = ["home", "kitchen", "office", "travel"];
const COUNTRY_CURRENCY = [["NG", "NGN"], ["GH", "GHS"], ["IN", "INR"], ["GB", "GBP"]] as const;
const NOTES = ["Leave at the gate", "Gift wrap please", "Call on arrival"];
const REASONS = ["Damaged on arrival", "Changed mind", "Wrong size", "Arrived late"];

/** Days run from 06:00 to 22:00 UTC. `asOf` is the backup time: nothing after it exists. */
export function generateShop(seed: number, asOf: Date, profile: ShopProfile = DEFAULT_PROFILE): ShopData {
  const d: ShopData = { customers: [], products: [], orders: [], order_items: [], payments: [], refunds: [], stock_movements: [] };
  // History starts at a fixed month boundary well before asOf, so nearby dates share the same past.
  const monthIndex = asOf.getUTCFullYear() * 12 + asOf.getUTCMonth();
  const startIndex = Math.floor((monthIndex - Math.ceil(profile.historyDays / 30)) / 6) * 6;
  const start = Date.UTC(Math.floor(startIndex / 12), startIndex % 12, 1);
  // Keep the sample small: a half-year grid gives between 3 and 9 months of history.
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const between = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const iso = (t: number) => new Date(t).toISOString();
  const add = (table: ShopTable, row: Row): number => {
    const id = d[table].length + 1;
    d[table].push({ id, ...row });
    return id;
  };

  const addCustomer = (t: number) => {
    const first = pick(FIRST);
    const last = pick(LAST);
    const n = d.customers.length + 1;
    add("customers", {
      full_name: `${first} ${last}`, email: `${first}.${last}.${n}@example.com`.toLowerCase(),
      phone: r() < 0.7 ? `+000${String(1_000_000 + n * 37).slice(0, 7)}` : null,
      country: pick(COUNTRY_CURRENCY)[0], status: r() < 0.03 ? "blocked" : "active", created_at: iso(t),
    });
  };
  const addProduct = (t: number) => {
    const n = d.products.length + 1;
    const id = add("products", {
      sku: `SKU-${String(n).padStart(4, "0")}`, name: `${pick(STYLES)} ${pick(THINGS)}`, category: pick(CATEGORIES),
      price_cents: between(5, 160) * 100 + pick([0, 50, 99]), status: "active", created_at: iso(t), discontinued_at: null,
    });
    add("stock_movements", { product_id: id, order_id: null, kind: "restock", quantity: between(150, 300), created_at: iso(t + 60_000) });
  };

  for (let i = 0; i < 60; i++) addCustomer(start + i * 60_000);
  for (let i = 0; i < profile.products; i++) addProduct(start + 3_600_000 + i * 120_000);

  // Things that happen later (shipping, second instalment, refund) wait here until their day comes.
  const later: { at: number; seq: number; run: () => void }[] = [];
  let seq = 0;
  let now = start; // The simulated clock. Shared, because a job scheduled on one day runs on another.
  const schedule = (at: number, run: () => void) => later.push({ at, seq: seq++, run });

  for (let day = start + DAY; day + 6 * 3_600_000 < asOf.getTime(); day += DAY) {
    const clock = () => day + 6 * 3_600_000 + Math.floor(r() * 16 * 3600) * 1000;
    const quiet = r() < profile.quietDay;
    schedule(clock(), () => addCustomer(now));
    if (r() < 0.4) schedule(clock(), () => addCustomer(now));
    schedule(clock(), () => {
      const p = pick(d.products.filter((x) => x.status === "active"));
      add("stock_movements", { product_id: p.id!, order_id: null, kind: r() < 0.8 ? "restock" : "adjustment", quantity: r() < 0.9 ? between(40, 90) : -between(1, 3), created_at: iso(now) });
    });
    if (r() < 0.06) schedule(clock(), () => addProduct(now));
    if (r() < 0.05) schedule(clock(), () => {
      const live = d.products.filter((x) => x.status === "active");
      if (live.length < 25) return;
      const p = pick(live);
      p.status = "discontinued";
      p.discontinued_at = iso(now);
    });
    const orders = quiet ? 0 : between(Math.ceil(profile.ordersPerDay * 0.5), Math.ceil(profile.ordersPerDay * 1.5));
    for (let i = 0; i < orders; i++) schedule(clock(), () => placeOrder());

    // Run everything due today in time order, including things scheduled by earlier days.
    const end = Math.min(day + DAY, asOf.getTime());
    for (;;) {
      let best = -1;
      for (let i = 0; i < later.length; i++) {
        const x = later[i]!;
        if (x.at < end && (best < 0 || x.at < later[best]!.at || (x.at === later[best]!.at && x.seq < later[best]!.seq))) best = i;
      }
      if (best < 0) break;
      const [job] = later.splice(best, 1);
      now = job!.at;
      job!.run();
    }

    function placeOrder() {
      const customer = pick(d.customers.filter((c) => c.status === "active"));
      const currency = COUNTRY_CURRENCY.find(([c]) => c === customer.country)![1];
      const live = d.products.filter((x) => x.status === "active");
      const chosen = new Set<Row>();
      for (let n = between(1, 4); n > 0; n--) chosen.add(pick(live));
      const items = [...chosen].map((p) => {
        const quantity = r() < 0.75 ? 1 : between(2, 4);
        return { product_id: p.id as number, quantity, unit_price_cents: p.price_cents as number, line_total_cents: quantity * (p.price_cents as number) };
      });
      const subtotal = items.reduce((s, i) => s + i.line_total_cents, 0);
      const free = r() < profile.freeOrder;
      const discount = free ? subtotal : r() < 0.15 ? Math.floor(subtotal / 10) : 0;
      const shipping = free || subtotal >= 20_000 ? 0 : 500;
      const total = subtotal - discount + shipping;
      const order: Row = {
        customer_id: customer.id!, status: "pending", currency, subtotal_cents: subtotal, discount_cents: discount, shipping_cents: shipping,
        total_cents: total, placed_at: iso(now), shipped_at: null, delivered_at: null, cancelled_at: null, note: r() < 0.08 ? pick(NOTES) : null,
      };
      const orderId = add("orders", order);
      const stored = d.orders[orderId - 1]!;
      for (const i of items) add("order_items", { order_id: orderId, ...i });

      const method = pick(["card", "card", "transfer", "wallet"]);
      const pay = (amount: number, status: string) =>
        add("payments", { order_id: orderId, method, status, currency, amount_cents: amount, created_at: iso(now) });
      const takeStock = (sign: number, kind: string) => {
        for (const i of items) add("stock_movements", { product_id: i.product_id, order_id: orderId, kind, quantity: sign * i.quantity, created_at: iso(now) });
      };
      const paid = () => {
        stored.status = "paid";
        schedule(now + between(20, 50) * 3_600_000, () => {
          stored.status = "shipped";
          stored.shipped_at = iso(now);
          takeStock(-1, "sale");
          schedule(now + between(24, 96) * 3_600_000, () => {
            stored.status = "delivered";
            stored.delivered_at = iso(now);
          });
        });
      };
      const maybeRefund = (paymentId: number, amount: number) => {
        if (r() >= profile.refund) return;
        const part = r() < 0.4 ? amount : Math.max(1, Math.floor(amount * pick([0.25, 0.5])));
        const reason = r() < 0.8 ? pick(REASONS) : null;
        schedule(now + between(150, 400) * 3_600_000, () => add("refunds", { payment_id: paymentId, amount_cents: part, reason, created_at: iso(now) }));
      };

      if (r() < profile.cancelled) {
        // Cancelled before payment, or paid and then fully refunded.
        const wasPaid = total > 0 && r() < 0.4;
        const paymentId = wasPaid ? pay(total, "captured") : 0;
        schedule(now + between(1, 15) * 3_600_000, () => {
          stored.status = "cancelled";
          stored.cancelled_at = iso(now);
          if (wasPaid) add("refunds", { payment_id: paymentId, amount_cents: total, reason: "Order cancelled", created_at: iso(now) });
        });
        if (wasPaid) stored.status = "paid";
        return;
      }
      if (total === 0) return paid(); // Free orders have no payment row at all.
      if (r() < profile.failedPayment) pay(total, "failed"); // A failed attempt, then a good one.
      if (r() < profile.instalments) {
        const firstPart = Math.floor(total / 2);
        pay(firstPart, "captured");
        stored.status = "partially_paid";
        schedule(now + between(24, 240) * 3_600_000, () => {
          pay(total - firstPart, "captured");
          paid();
        });
        return;
      }
      maybeRefund(pay(total, "captured"), total);
      paid();
    }
  }
  return d;
}
