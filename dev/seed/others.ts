import { NOW, dedupeEmails, isoZ, myTime, person, pgTime, rng, type Row } from "./gen";

const D = 86_400_000;

/* PostgreSQL: identity ----------------------------------------------------- */
const ri = rng(7);
const users: Row[] = Array.from({ length: 40 }, (_, i) => {
  const p = person(ri, "assess.test");
  return {
    id: ri.uuid(),
    email: p.email,
    display_name: p.name,
    mfa_enabled: ri.chance(0.7),
    roles: i < 3 ? ["admin", "reviewer"] : ri.chance(0.3) ? ["reviewer"] : ["candidate"],
    created_at: pgTime(NOW - ri.int(10, 500) * D, ri),
  };
});
dedupeEmails(users);
const sessions: Row[] = Array.from({ length: 90 }, () => {
  const u = ri.pick(users);
  const at = NOW - ri.int(1, 14 * 24) * 3600_000;
  const mobile = ri.chance(0.3);
  return {
    id: ri.uuid(),
    user_id: u.id,
    ip: `10.${ri.int(16, 31)}.${ri.int(0, 255)}.${ri.int(2, 254)}`,
    device: {
      platform: mobile ? ri.pick(["iOS 18.1", "Android 15"]) : ri.pick(["macOS 15.1", "Windows 11"]),
      client: mobile ? "assess-mobile/3.2.0" : "web",
      fingerprint: ri.hex(16),
      trusted: ri.chance(0.6),
      geo: { country: "SA", city: ri.pick(["Riyadh", "Jeddah", "Dammam", "Abha"]), asn: ri.pick([25019, 35819, 43766]) },
      amr: ri.chance(0.7) ? ["pwd", "otp"] : ["pwd"],
    },
    created_at: pgTime(at, ri),
    expires_at: pgTime(at + 12 * 3600_000),
    revoked_at: ri.chance(0.2) ? pgTime(at + ri.int(1, 8) * 3600_000, ri) : null,
  };
});

/* MySQL: storefront --------------------------------------------------------- */
const rs = rng(1984);
const customers: Row[] = Array.from({ length: 64 }, (_, i) => {
  const p = person(rs, "shop.test");
  return {
    id: 10_401 + i,
    uuid: rs.uuid(),
    email: p.email,
    name: p.name,
    country: rs.weighted([["SA", 8], ["AE", 2], ["KW", 1], ["BH", 1]]),
    marketing_opt_in: rs.chance(0.4) ? 1 : 0,
    preferences: { currency: "SAR", locale: rs.pick(["ar", "en"]), sizes: { shirt: rs.pick(["S", "M", "L", "XL"]), shoe: rs.int(39, 45) }, saved_addresses: rs.int(0, 3) },
    created_at: myTime(NOW - rs.int(5, 900) * D),
    // Above 2^53: kept as a decimal string so no precision is lost on the way to SQL.
    external_ref: (2n ** 63n + BigInt(i) * 1_234_567_890_123n).toString(),
  };
});
dedupeEmails(customers);

const BRANDS = ["Sadu Works", "Nakheel Outdoor", "Qafilah", "Rimal Studio", "Hijaz Leather"];
const PRODUCTS = ["Merino travel shirt", "Waxed canvas tote", "Trail runner 2", "Linen thobe, summer weight", "Leather card wallet", "Insulated bottle 750ml", "Desert hiking sock", "Packable rain shell", "Camp mug, enamel", "Wool overshirt", "Everyday backpack 22L", "Sun hat, wide brim"];
const COLORS = ["sand", "olive", "charcoal", "indigo", "rust", "bone"];
const products: Row[] = Array.from({ length: 36 }, (_, i) => {
  const title = PRODUCTS[i % PRODUCTS.length] + (i >= PRODUCTS.length ? ` (${["II", "III"][Math.floor(i / PRODUCTS.length) - 1]})` : "");
  const sku = `${title.split(" ")[0].slice(0, 3).toUpperCase()}-${String(2000 + i * 13)}`;
  const sizes = rs.chance(0.6) ? ["S", "M", "L", "XL"] : ["OS"];
  const colors = COLORS.filter(() => rs.chance(0.35)).slice(0, 3);
  const variants = (colors.length ? colors : ["natural"]).flatMap((c) => sizes.map((s) => ({ sku: `${sku}-${c.slice(0, 3).toUpperCase()}-${s}`, color: c, size: s, stock: rs.int(0, 60), price_delta: s === "XL" ? 10 : 0 })));
  return {
    id: 7_001 + i,
    sku,
    title,
    brand: rs.pick(BRANDS),
    price: rs.round(49 + rs.next() * 600, 2),
    stock: variants.reduce((s, v) => s + v.stock, 0),
    status: rs.weighted([["active", 8], ["draft", 1], ["discontinued", 1]]),
    attributes: {
      material: rs.pick(["100% merino wool", "Waxed cotton canvas", "Full-grain leather", "Recycled polyester", "Linen"]),
      dimensions: { w: rs.int(10, 60), h: rs.int(5, 50), d: rs.int(1, 20), unit: "cm" },
      weight_g: rs.int(60, 1400),
      variants,
      tags: ["new", "bestseller", "eid-edit", "outdoor", "gift"].filter(() => rs.chance(0.3)),
      care: rs.chance(0.5) ? "Cold wash, dry flat. Do not tumble." : null,
    },
    updated_at: myTime(NOW - rs.int(1, 80) * D),
    markets: ["SA", "AE", "KW", "BH"].slice(0, 1 + (i % 4)).join(","),
    is_featured: i % 5 === 0 ? 1 : 0,
  };
});

const CITIES: Record<string, [string, string][]> = {
  SA: [["Riyadh", "Al Olaya"], ["Jeddah", "Al Rawdah"], ["Dammam", "Al Faisaliyah"], ["Khobar", "Al Aqrabiyah"]],
  AE: [["Dubai", "Al Barsha"], ["Abu Dhabi", "Al Khalidiyah"]],
  KW: [["Kuwait City", "Salmiya"]],
  BH: [["Manama", "Seef"]],
};
const orders: Row[] = [];
const items: Row[] = [];
let itemId = 900_112;
for (let i = 0; i < 118; i++) {
  const c = rs.pick(customers);
  const placed = NOW - rs.int(1, 90 * 24) * 3600_000;
  const status = rs.weighted([["delivered", 6], ["shipped", 2], ["paid", 1.5], ["pending", 1], ["cancelled", 0.6], ["returned", 0.4]]);
  const n = rs.int(1, 4);
  let subtotal = 0;
  const id = 310_200 + i;
  for (let k = 0; k < n; k++) {
    const p = rs.pick(products);
    const v = rs.pick((p.attributes as { variants: { sku: string; color: string; size: string }[] }).variants);
    const q = rs.int(1, 3);
    subtotal += q * Number(p.price);
    items.push({ id: itemId++, order_id: id, product_id: p.id, quantity: q, unit_price: p.price, options: { variant_sku: v.sku, color: v.color, size: v.size, gift_wrap: rs.chance(0.15) } });
  }
  const [city, district] = rs.pick(CITIES[String(c.country)]);
  const shipped = ["shipped", "delivered", "returned"].includes(status);
  const steps = shipped ? ["Shipment created", "Picked up", "Departed facility", "Arrived at hub", "Out for delivery", "Delivered"].slice(0, status === "shipped" ? rs.int(2, 4) : 6) : [];
  orders.push({
    id,
    customer_id: c.id,
    number: `SF-${id}`,
    status,
    subtotal: rs.round(subtotal, 2),
    tax: rs.round(subtotal * 0.15, 2),
    total: rs.round(subtotal * 1.15, 2),
    currency: "SAR",
    shipping: {
      carrier: rs.pick(["Aramex", "SMSA", "SPL"]),
      service: rs.pick(["express", "standard"]),
      address: { name: c.name, line1: `${rs.int(1, 9999)} ${rs.pick(["King Fahd Rd", "Tahlia St", "Prince Sultan St", "Olaya St"])}`, district, city, postal_code: String(rs.int(11000, 34000)), country: c.country },
      tracking: shipped
        ? { number: `${rs.int(30000000, 39999999)}${rs.int(100, 999)}`, checkpoints: steps.map((s, k) => ({ at: isoZ(placed + (k + 1) * rs.int(3, 20) * 3600_000), status: s, location: k === steps.length - 1 ? city : rs.pick(["Riyadh Hub", "Jeddah Hub", city]) })) }
        : null,
    },
    meta: { channel: rs.pick(["web", "ios", "android"]), coupon: rs.chance(0.2) ? rs.pick(["EID25", "WELCOME10", "FREESHIP"]) : null, utm: rs.chance(0.4) ? { source: rs.pick(["instagram", "google", "newsletter"]), campaign: "autumn-26" } : null, risk: { score: rs.round(rs.next() * 0.4, 2), checks: ["avs", "velocity"] } },
    placed_at: myTime(placed),
  });
}
orders.sort((a, b) => String(b.placed_at).localeCompare(String(a.placed_at)));

export const identity = { users, sessions };
export const storefront = { customers, products, orders, items };
