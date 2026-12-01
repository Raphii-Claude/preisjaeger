// Preisjäger – kleiner Server ohne Abhängigkeiten (Node 18+)
// Sucht ein Produkt bei Google Shopping Schweiz (über SerpApi), Ricardo und Tutti,
// sortiert Zubehör/Ersatzteile aus und liefert die Angebote sortiert nach Preis.
const http = require("http");
const path = require("path");
// ---------- Filter ----------
// Filtert Zubehör, Ersatzteile, Bekleidung und Modelle aus den Treffern,
// damit bei «Motorrad» nur ganze Motorräder, bei «iPhone 15» nur Handys erscheinen.

// Allgemeine Kategorie-Wörter: müssen nicht im Titel stehen («Yamaha MT-07» ist ein Motorrad).
const GENERIC_RAW = ("motorrad motorräder töff toeff moto motorbike roller scooter velo fahrrad bike ebike e-bike auto autos wagen " +
  "handy smartphone telefon laptop notebook computer pc tablet fernseher tv kopfhörer headphones kamera uhr smartwatch " +
  "konsole spielkonsole drucker monitor bildschirm sofa tisch stuhl bett kühlschrank waschmaschine staubsauger kaffeemaschine " +
  "neu gebraucht occasion günstig billig kaufen");

// Wörter, die auf Zubehör, Teile, Bekleidung, Spielzeug etc. hindeuten.
// Wird nur angewendet, wenn das Wort NICHT in der Suche selbst vorkommt.
const ACCESSORY = ("ersatzteil ersatzteile ersatz teile teil zubehör zubehoer accessoire accessoires pièce pièces piece pieces part parts spare " +
  "hülle huelle case cover etui housse coque schutzhülle schutzfolie panzerglas displayschutz folie " +
  "ladegerät ladekabel kabel adapter netzteil ladestation halterung halter ständer staender dock " +
  "tasche taschen koffer topcase seitenkoffer gepäckträger tankrucksack rucksack " +
  "helm helme handschuhe jacke jacken hose hosen stiefel lederkombi protektor rückenprotektor brille " +
  "spiegel blinker auspuff endtopf krümmer felge felgen reifen pneu pneus schlauch bremse bremsen bremsbeläge bremsbelag bremsscheibe " +
  "kette ritzel kettensatz kettenrad batterie sitzbank sattel verkleidung lenker kupplung luftfilter ölfilter oelfilter dichtung " +
  "vergaser kolben zylinder schalthebel fussraste kennzeichenhalter scheinwerfer rücklicht ruecklicht tankdeckel windschild scheibe " +
  "aufkleber sticker dekor decal poster buch handbuch werkstatthandbuch reparaturanleitung anleitung " +
  "modell modellauto miniatur spielzeug lego playmobil kinder kids enfants kindermotorrad massstab model scale " +
  "ohrpolster fernbedienung ersatzakku bildschirmreparatur reparatur defekt bastler motorschaden " +
  "abdeckung abdeckplane plane garage cover").split(" ");

// Mindestpreis bei allgemeinen Begriffen: ein ganzes Motorrad kostet nicht 80 Franken
const CATEGORY_MIN = { motorrad: 1000, motorrader: 1000, toff: 1000, moto: 1000, motorbike: 1000, roller: 300, scooter: 300, auto: 1500, autos: 1500,
  ebike: 400, "e-bike": 400, velo: 80, fahrrad: 80, handy: 40, smartphone: 40, laptop: 120, notebook: 120, fernseher: 100, tv: 100 };

// Kategorien aus der App: Suchhinweis für Onlineshops, Mindestpreis, erlaubte Wörter
const CATS = {
  motorrad: { hint: "Motorrad", min: 1000 },
  auto: { hint: "Auto", min: 1500 },
  velo: { hint: "Velo", min: 80, allow: "kinder kids enfants" },
  kleider: { hint: "", min: 0, allow: "jacke jacken hose hosen handschuhe brille tasche taschen rucksack stiefel kombi lederkombi kinder kids enfants" },
  schuhe: { hint: "Schuhe", min: 0, allow: "stiefel kinder kids enfants" },
  handy: { hint: "Smartphone", min: 40 },
  computer: { hint: "", min: 60 },
  tv: { hint: "", min: 30 },
  games: { hint: "", min: 15 },
  moebel: { hint: "", min: 20, allow: "garage" },
  sport: { hint: "", min: 0, allow: "helm helme handschuhe jacke jacken hose hosen brille rucksack tasche taschen protektor rückenprotektor kinder kids enfants" },
};

const norm = s => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
const squash = s => norm(s).replace(/[^a-z0-9]/g, "");
const GENERIC = new Set(GENERIC_RAW.split(" ").map(w => norm(w)));
const words = s => norm(s).split(/[^a-z0-9äöü]+/).filter(Boolean);

function filterOffers(query, offers, opts = {}) {
  const qWords = words(query);
  const qSet = new Set(qWords);
  const must = qWords.filter(w => !GENERIC.has(w) && w.length >= 2);
  const cat = CATS[opts.cat] || {};
  const allow = new Set((cat.allow || "").split(" ").filter(Boolean).map(norm));
  const blocked = ACCESSORY.map(norm).filter(w => !qSet.has(w) && !allow.has(w));
  const kept = [], hidden = [];
  const catMin = Math.max(0, ...qWords.map(w => CATEGORY_MIN[w] || 0));
  if (!opts.min && (cat.min || catMin)) opts = { ...opts, min: Math.max(cat.min || 0, catMin) };

  for (const o of offers) {
    const t = norm(o.title);
    const tw = new Set(words(o.title));
    const ts = squash(o.title);
    let why = null;

    // 1) Spezifische Suchbegriffe (Marke, Modell) müssen vorkommen – «mt07» passt auch zu «MT-07»
    if (must.length && !must.every(w => tw.has(w) || ts.includes(w) || [...tw].some(x => x.startsWith(w) && w.length >= 4))) why = "passt nicht";
    // 2) Zubehör-/Teile-Wörter
    else if (blocked.some(w => tw.has(w) || (w.length >= 6 && t.includes(w)))) why = "Zubehör/Teil";
    // 3) Massstab-Modelle wie 1:12
    else if (/\b1\s?[:/]\s?\d{1,3}\b/.test(t)) why = "Modell";
    // 4) Preisgrenzen des Nutzers
    else if (opts.min && o.price != null && o.price < opts.min) why = "unter Mindestpreis";
    else if (opts.max && o.price != null && o.price > opts.max) why = "über Höchstpreis";
    (why ? hidden : kept).push(why ? { ...o, why } : o);
  }

  // 5) Ausreisser nach unten: Teile ohne verräterisches Wort sind meist viel billiger als das Produkt
  if (kept.filter(o => o.price != null).length >= 5) {
    const p = kept.map(o => o.price).filter(x => x != null).sort((a, b) => a - b);
    const p90 = p[Math.floor(p.length * 0.9)];
    const floor = p90 * 0.2;
    for (let i = kept.length - 1; i >= 0; i--) if (kept[i].price != null && kept[i].price < floor) hidden.push({ ...kept.splice(i, 1)[0], why: "verdächtig billig" });
  }
  return { kept, hidden };
}

const PORT = process.env.PORT || 3000;
const SERPAPI_KEY = process.env.SERPAPI_KEY || "";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const cache = new Map(); // q -> {t, data}

// ---------- Hilfen ----------
async function get(url, json = false) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, "Accept-Language": "de-CH,de;q=0.9", Accept: json ? "application/json" : "text/html,application/xhtml+xml" },
    signal: AbortSignal.timeout(12000),
    redirect: "follow",
  });
  if (!r.ok) throw new Error(`${new URL(url).host} antwortete ${r.status}`);
  return json ? r.json() : r.text();
}

function toPrice(v) {
  if (v == null) return null;
  if (typeof v === "number") return v > 0 ? v : null;
  if (typeof v === "object") return toPrice(v.amount ?? v.value ?? v.price ?? v.formatted ?? null);
  const s = String(v).replace(/['’\s]/g, "").replace(/\.–|\.-$/, "");
  const m = s.match(/(\d+(?:[.,]\d{1,2})?)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(",", "."));
  return n > 0 ? n : null;
}

// JSON-Blöcke aus einer Seite holen (Next.js-Daten, JSON-LD, eingebettete States)
function jsonBlocks(html) {
  const out = [];
  const re = /<script[^>]*type="application\/(?:ld\+)?json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) { try { out.push(JSON.parse(m[1])); } catch {} }
  return out;
}

// Durchläuft beliebiges JSON und sammelt Objekte, die wie ein Inserat aussehen
function walkListings(root, makeUrl) {
  const found = [];
  const seen = new Set();
  const visit = (o, depth) => {
    if (!o || typeof o !== "object" || depth > 40) return;
    if (Array.isArray(o)) { for (const x of o) visit(x, depth + 1); return; }
    const title = o.title ?? o.name ?? o.subject;
    if (typeof title === "string" && title.length >= 3 && title.length <= 250) {
      const price = toPrice(o.buyNowPrice) ?? toPrice(o.price) ?? toPrice(o.currentBidPrice) ?? toPrice(o.currentBid)
        ?? toPrice(o.bidPrice) ?? toPrice(o.startPrice) ?? toPrice(o.formattedPrice) ?? toPrice(o.priceText) ?? toPrice(o.offers?.price);
      const url = makeUrl(o);
      if (price && url && !seen.has(url)) {
        seen.add(url);
        const img = o.image?.url ?? o.imageUrl ?? o.thumbnail ?? o.thumbnailUrl ?? o.images?.[0]?.url ?? o.images?.[0]?.rendered ?? (typeof o.image === "string" ? o.image : null);
        found.push({ title: title.trim(), price, url, img: typeof img === "string" && img.startsWith("https://") ? img : null, bid: o.buyNowPrice == null && (o.currentBidPrice != null || o.bidPrice != null) });
      }
    }
    for (const k in o) visit(o[k], depth + 1);
  };
  visit(root, 0);
  return found;
}

const abs = (u, base) => { try { const x = new URL(u, base); return x.protocol === "https:" ? x.href : null; } catch { return null; } };

// ---------- Quellen (alle über SerpApi, weil Ricardo/Tutti Server direkt sperren) ----------
const serp = params => get(`https://serpapi.com/search.json?${new URLSearchParams({ gl: "ch", hl: "de", google_domain: "google.ch", ...params, api_key: SERPAPI_KEY })}`, true);

// Ricardo- und Tutti-Inserate über die Google-Suche, nur auf diesen zwei Seiten
async function kleinanzeigen(q) {
  if (!SERPAPI_KEY) return [];
  // Getrennte Abfragen, sonst zeigt Google fast nur Ricardo
  const [ric, tut] = await Promise.all([
    serp({ engine: "google", q: `${q} site:ricardo.ch/de/a`, num: "30" }).catch(() => ({})),
    serp({ engine: "google", q: `${q} site:tutti.ch/de/vi`, num: "30" }).catch(() => ({})),
  ]);
  return [...(ric.organic_results || []), ...(tut.organic_results || [])].map(r => {
    const url = abs(r.link, "https://www.google.ch");
    if (!url) return null;
    const isRic = /ricardo\.ch\/[a-z]{2}\/a\//.test(url), isTut = /tutti\.ch\/[a-z]{2}\/vi\//.test(url);
    if (!isRic && !isTut) return null;
    const ext = r.rich_snippet?.top?.detected_extensions || r.rich_snippet?.bottom?.detected_extensions || {};
    const txt = [r.snippet, ...(r.rich_snippet?.top?.extensions || []), ...(r.rich_snippet?.bottom?.extensions || [])].join(" ");
    const m = txt.match(/(?:CHF|Fr\.)\s*([\d'’.,]+)/i) || txt.match(/([\d'’]{1,7}\.\d{2})\s*(?:CHF|Fr\.)?/);
    const tm = String(r.title || "").match(/(?:CHF|Fr\.)\s*([\d'’.,]+)/i);
    const price = (tm ? toPrice(tm[1]) : null) ?? toPrice(ext.price) ?? (m ? toPrice(m[1]) : null);
    const title = String(r.title || "").replace(/\s+für\s+(CHF|Fr\.)\s*[\d'’.,]+/i, "").replace(/\s*[|\-–]\s*(Kaufen auf Ricardo|Acheter sur Ricardo|ricardo\.ch|Ricardo|tutti\.ch|tutti).*$/i, "").trim();
    return title ? { title, price, url, img: typeof r.thumbnail === "string" && r.thumbnail.startsWith("https://") ? r.thumbnail : null, source: isRic ? "Ricardo" : "Tutti", cond: "Occasion" } : null;
  }).filter(Boolean);
}

async function shopping(q, hint) {
  if (!SERPAPI_KEY) return [];
  const sq = hint && !norm(q).includes(norm(hint)) ? `${q} ${hint}` : q;
  const d = await serp({ engine: "google_shopping", q: sq, num: "60" });
  const rows = [...(d.shopping_results || []), ...(d.inline_shopping_results || [])];
  return rows.map(r => ({
    title: r.title,
    price: toPrice(r.extracted_price ?? r.price),
    url: abs(r.link || r.product_link, "https://www.google.ch"),
    img: typeof r.thumbnail === "string" && r.thumbnail.startsWith("https://") ? r.thumbnail : null,
    source: r.source || "Onlineshop",
    cond: r.second_hand_condition ? "Occasion" : "Neu",
  })).filter(r => r.title && r.price && r.url);
}

const SOURCES = { shopping, kleinanzeigen };

async function search(q, opts) {
  const hint = (CATS[opts.cat] || {}).hint || "";
  const key = q.toLowerCase() + "|" + hint;
  const hit = cache.get(key);
  let raw, status;
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) ({ raw, status } = hit.data);
  else {
    status = {};
    const res = await Promise.allSettled(Object.entries(SOURCES).map(([n, f]) => f(q, hint).then(r => [n, r])));
    raw = [];
    res.forEach((r, i) => {
      const n = Object.keys(SOURCES)[i];
      if (r.status === "fulfilled") { raw.push(...r.value[1]); status[n] = r.value[1].length; }
      else status[n] = "Fehler: " + r.reason.message;
    });
    if (!SERPAPI_KEY) status.shopping = status.kleinanzeigen = "kein SERPAPI_KEY gesetzt";
    cache.set(key, { t: Date.now(), data: { raw, status } });
  }
  const seenUrl = new Set();
  const uniq = raw.filter(o => !seenUrl.has(o.url) && seenUrl.add(o.url));
  const { kept, hidden } = filterOffers(q, uniq, opts);
  const byPrice = (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity);
  kept.sort(byPrice);
  hidden.sort(byPrice);
  return { q, status, offers: kept.slice(0, 80), hidden: hidden.slice(0, 80) };
}

// ---------- HTTP ----------
const FILES = {"index.html": {"b64": false, "d": "<!DOCTYPE html>\n<html lang=\"de-CH\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>Preisjäger</title>\n<meta name=\"theme-color\" content=\"#05060f\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<meta name=\"mobile-web-app-capable\" content=\"yes\">\n<meta name=\"apple-mobile-web-app-status-bar-style\" content=\"black-translucent\">\n<meta name=\"apple-mobile-web-app-title\" content=\"Preisjäger\">\n<link rel=\"manifest\" href=\"manifest.webmanifest\">\n<link rel=\"apple-touch-icon\" href=\"icon-180.png\">\n<link rel=\"icon\" href=\"icon-192.png\">\n<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link href=\"https://fonts.googleapis.com/css2?family=Orbitron:wght@600;800&family=Space+Grotesk:wght@400;500;700&display=swap\" rel=\"stylesheet\">\n<style>\n:root{--bg:#05060f;--panel:rgba(18,22,44,.62);--line:rgba(120,140,255,.18);--ink:#eef1ff;--mute:#8d94c0;--cy:#22e6ff;--mg:#ff3df2;--lime:#b6ff3b}\n*{box-sizing:border-box;min-width:0}\nhtml,body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 \"Space Grotesk\",system-ui,sans-serif}\nbody{min-height:100vh;overflow-x:hidden}\n.sky{position:fixed;inset:0;z-index:-1;pointer-events:none;background:\n radial-gradient(60vw 60vw at 85% -10%,rgba(255,61,242,.22),transparent 60%),\n radial-gradient(70vw 70vw at -10% 10%,rgba(34,230,255,.18),transparent 60%),var(--bg)}\n.sky::after{content:\"\";position:absolute;left:-50%;right:-50%;bottom:-10%;height:55%;\n background-image:linear-gradient(rgba(34,230,255,.22) 1px,transparent 1px),linear-gradient(90deg,rgba(34,230,255,.22) 1px,transparent 1px);\n background-size:48px 48px;transform:perspective(420px) rotateX(62deg);transform-origin:bottom;\n mask-image:linear-gradient(to top,#000 10%,transparent 85%);-webkit-mask-image:linear-gradient(to top,#000 10%,transparent 85%);animation:grid 6s linear infinite}\n@keyframes grid{to{background-position:0 48px}}\nheader{padding:max(env(safe-area-inset-top),22px) max(5vw,16px) 8px}\n.wrap{max-width:820px;margin:auto}\n.brand{display:flex;align-items:center;gap:10px;margin-bottom:16px}\n.logo{width:34px;height:34px;border-radius:10px;background:conic-gradient(from 210deg,var(--cy),var(--mg),var(--cy));box-shadow:0 0 18px rgba(34,230,255,.55);display:grid;place-items:center}\n.logo::after{content:\"\";width:12px;height:12px;border-radius:3px;background:var(--bg);transform:rotate(45deg)}\nh1{margin:0;font:800 clamp(24px,6vw,34px)/1 Orbitron,sans-serif;letter-spacing:.04em;background:linear-gradient(90deg,#fff,var(--cy) 60%,var(--mg));-webkit-background-clip:text;background-clip:text;color:transparent}\n.sub{color:var(--mute);font-size:14px;margin:0 0 14px}\nform{position:relative;display:flex;gap:8px;padding:6px;border-radius:16px;background:var(--panel);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid var(--line);box-shadow:0 0 0 1px rgba(34,230,255,.08),0 10px 40px rgba(0,0,0,.5)}\nform:focus-within{border-color:rgba(34,230,255,.6);box-shadow:0 0 0 1px rgba(34,230,255,.35),0 0 30px rgba(34,230,255,.25)}\nform input{flex:1;border:0;background:transparent;color:var(--ink);font:inherit;font-size:18px;padding:10px 12px;outline:none}\nform input::placeholder{color:#6a71a0}\nbutton{font:inherit;font-weight:700;border:0;border-radius:12px;min-height:46px;padding:0 18px;cursor:pointer;color:#05060f;background:linear-gradient(90deg,var(--cy),var(--mg));box-shadow:0 0 20px rgba(255,61,242,.35)}\nbutton:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid var(--cy);outline-offset:2px}\n.cats{display:flex;gap:8px;overflow-x:auto;padding:14px 2px 6px;scrollbar-width:none;scroll-snap-type:x proximity}\n.cats::-webkit-scrollbar{display:none}\n@media(min-width:700px){.cats{flex-wrap:wrap;overflow:visible}}\n.cat{flex:none;scroll-snap-align:start;display:flex;align-items:center;gap:7px;min-height:40px;padding:0 14px;border-radius:99px;background:var(--panel);border:1px solid var(--line);color:var(--ink);font-weight:500;font-size:14px;box-shadow:none}\n.cat svg{width:18px;height:18px;stroke:var(--cy);fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}\n.cat[aria-pressed=true]{background:linear-gradient(90deg,rgba(34,230,255,.22),rgba(255,61,242,.22));border-color:var(--cy);box-shadow:0 0 16px rgba(34,230,255,.35)}\n.cat[aria-pressed=true] svg{stroke:#fff}\ndetails{margin-top:6px;font-size:14px;color:var(--mute)}summary{cursor:pointer;min-height:32px;display:flex;align-items:center}\n.lim{display:flex;gap:8px;margin-top:6px}.lim input{width:100%;font:inherit;font-size:16px;color:var(--ink);background:var(--panel);border:1px solid var(--line);border-radius:10px;min-height:42px;padding:0 12px}\nmain{padding:10px max(5vw,16px) 50px}\n.st{color:var(--mute);font-size:13px;margin:6px 0 12px;letter-spacing:.02em}\n.st b{color:var(--cy);font-weight:700}\nol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}\nli{animation:in .4s both}\n@keyframes in{from{opacity:0;transform:translateY(8px)}}\nli a{display:grid;grid-template-columns:60px 1fr auto;gap:14px;align-items:center;padding:12px 14px;border-radius:16px;background:var(--panel);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid var(--line);color:var(--ink);text-decoration:none;transition:transform .15s,border-color .15s,box-shadow .15s}\nli a:hover{transform:translateY(-2px);border-color:rgba(34,230,255,.55);box-shadow:0 0 22px rgba(34,230,255,.18)}\nli.best a{position:relative;border:1px solid transparent;background:linear-gradient(var(--bg),var(--bg)) padding-box,linear-gradient(120deg,var(--cy),var(--mg),var(--lime)) border-box;box-shadow:0 0 30px rgba(255,61,242,.25)}\n.img{width:60px;height:60px;border-radius:12px;background:linear-gradient(135deg,rgba(34,230,255,.15),rgba(255,61,242,.15)) center/cover no-repeat;border:1px solid var(--line)}\n.t{font-weight:500;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}\n.s{font-size:12.5px;color:var(--mute);display:flex;gap:6px;flex-wrap:wrap;margin-top:3px}\n.src{padding:1px 8px;border-radius:99px;border:1px solid var(--line)}\n.src.ric{color:#ffb86b;border-color:rgba(255,184,107,.4)}.src.tut{color:var(--lime);border-color:rgba(182,255,59,.4)}.src.shop{color:var(--cy);border-color:rgba(34,230,255,.4)}\n.p{font:800 18px/1.1 Orbitron,sans-serif;white-space:nowrap;text-align:right;color:#fff;text-shadow:0 0 12px rgba(34,230,255,.5)}\n.p small{display:block;font:500 12px \"Space Grotesk\",sans-serif;color:var(--mute);text-shadow:none}\n.tag{display:inline-block;font:700 11px Orbitron,sans-serif;letter-spacing:.08em;color:#05060f;background:var(--lime);padding:3px 8px;border-radius:6px;margin-bottom:5px;box-shadow:0 0 14px rgba(182,255,59,.6)}\n.empty{border:1px dashed var(--line);border-radius:16px;padding:26px;text-align:center;color:var(--mute);background:rgba(10,12,28,.4)}\n.scan{position:relative;height:3px;border-radius:3px;overflow:hidden;background:var(--line);margin:18px 0 10px}\n.scan::after{content:\"\";position:absolute;inset:0;width:35%;background:linear-gradient(90deg,transparent,var(--cy),var(--mg),transparent);animation:scan 1.1s ease-in-out infinite}\n@keyframes scan{from{transform:translateX(-100%)}to{transform:translateX(300%)}}\n.more{margin-top:18px;width:100%;background:transparent;color:var(--ink);border:1px solid var(--line);box-shadow:none}\n.hid a{opacity:.55}\n@media(max-width:460px){li a{grid-template-columns:48px 1fr;gap:12px}.img{width:48px;height:48px}.p{grid-column:2;text-align:left}}\n@media(prefers-reduced-motion:reduce){.sky::after,.scan::after,li{animation:none}li a{transition:none}}\n</style>\n</head>\n<body>\n<div class=\"sky\"></div>\n<header><div class=\"wrap\">\n  <div class=\"brand\"><div class=\"logo\"></div><h1>PREISJÄGER</h1></div>\n  <p class=\"sub\">Shops, Ricardo und Tutti in einem Scan – billigstes zuoberst.</p>\n  <form id=\"f\" role=\"search\">\n    <input id=\"q\" type=\"search\" placeholder=\"Wonach suchst du?\" autocomplete=\"off\" enterkeyhint=\"search\" aria-label=\"Produkt\">\n    <button>Scan</button>\n  </form>\n  <div class=\"cats\" id=\"cats\" role=\"group\" aria-label=\"Kategorie\"></div>\n  <details><summary>Preisgrenzen (optional)</summary>\n    <div class=\"lim\"><input id=\"min\" type=\"number\" inputmode=\"numeric\" placeholder=\"ab CHF\" aria-label=\"Mindestpreis\"><input id=\"max\" type=\"number\" inputmode=\"numeric\" placeholder=\"bis CHF\" aria-label=\"Höchstpreis\"></div>\n  </details>\n</div></header>\n<main><div class=\"wrap\" id=\"out\"><div class=\"empty\">Kategorie wählen, Produkt eingeben, scannen.<br>Zubehör und Ersatzteile blende ich automatisch aus.</div></div></main>\n<script>\n{\nconst $=id=>document.getElementById(id);\nconst esc=s=>String(s??'').replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\nconst chf=n=>'CHF '+Number(n).toLocaleString('de-CH',{minimumFractionDigits:0,maximumFractionDigits:2});\nconst I={\n alle:'<circle cx=\"12\" cy=\"12\" r=\"8\"/><path d=\"M12 4v16M4 12h16\"/>',\n motorrad:'<circle cx=\"6\" cy=\"16\" r=\"3.5\"/><circle cx=\"18\" cy=\"16\" r=\"3.5\"/><path d=\"M6 16l4-6h5l3 6M10 10l-1-3h-2M15 10l1-3h2\"/>',\n auto:'<path d=\"M3 15l2-6h14l2 6v3H3z\"/><circle cx=\"7.5\" cy=\"18\" r=\"1.6\"/><circle cx=\"16.5\" cy=\"18\" r=\"1.6\"/>',\n velo:'<circle cx=\"6\" cy=\"16\" r=\"3.5\"/><circle cx=\"18\" cy=\"16\" r=\"3.5\"/><path d=\"M6 16l5-7h5l2 7M11 9l-1-3\"/>',\n kleider:'<path d=\"M8 4l4 2 4-2 4 4-3 3v9H7v-9L4 8z\"/>',\n schuhe:'<path d=\"M3 15c3 0 5-2 6-6l4 3c2 1 5 2 8 2v4H3z\"/>',\n handy:'<rect x=\"7\" y=\"3\" width=\"10\" height=\"18\" rx=\"2\"/><path d=\"M11 18h2\"/>',\n computer:'<rect x=\"4\" y=\"5\" width=\"16\" height=\"10\" rx=\"1.5\"/><path d=\"M2 19h20\"/>',\n tv:'<rect x=\"3\" y=\"5\" width=\"18\" height=\"12\" rx=\"1.5\"/><path d=\"M9 21h6M12 17v4\"/>',\n games:'<path d=\"M6 9h12a3 3 0 013 3v2a3 3 0 01-5 2l-1-1H9l-1 1a3 3 0 01-5-2v-2a3 3 0 013-3z\"/><path d=\"M8 12v3M6.5 13.5h3\"/>',\n moebel:'<path d=\"M4 11h16v6H4zM6 11V7h12v4M6 17v3M18 17v3\"/>',\n sport:'<circle cx=\"12\" cy=\"12\" r=\"8\"/><path d=\"M4.5 9c4 1 11 1 15 0M4.5 15c4-1 11-1 15 0\"/>'};\nconst CATS=[['alle','Alle'],['motorrad','Motorräder'],['auto','Autos'],['velo','Velos & E-Bikes'],['kleider','Kleider'],['schuhe','Schuhe'],['handy','Handys'],['computer','Computer'],['tv','TV & Audio'],['games','Games & Konsolen'],['moebel','Möbel'],['sport','Sport']];\nlet cat='alle';try{cat=localStorage.getItem('pj_cat')||'alle'}catch{}\nif(!CATS.some(c=>c[0]===cat))cat='alle';\nfunction drawCats(){$('cats').innerHTML=CATS.map(([k,l])=>`<button type=\"button\" class=\"cat\" data-c=\"${k}\" aria-pressed=\"${k===cat}\"><svg viewBox=\"0 0 24 24\">${I[k]}</svg>${l}</button>`).join('')}\ndrawCats();\n$('cats').addEventListener('click',e=>{const b=e.target.closest('.cat');if(!b)return;cat=b.dataset.c;try{localStorage.setItem('pj_cat',cat)}catch{};drawCats();if($('q').value.trim())run()});\nconst srcCls=s=>s==='Ricardo'?'ric':s==='Tutti'?'tut':'shop';\nconst row=(o,best,i)=>`<li class=\"${best?'best':''}\" style=\"animation-delay:${Math.min(i,12)*40}ms\"><a href=\"${esc(o.url)}\" target=\"_blank\" rel=\"noopener\">\n  <span class=\"img\" ${o.img?`style=\"background-image:url('${esc(o.img)}')\"`:''}></span>\n  <span><span class=\"t\">${esc(o.title)}</span><span class=\"s\"><span class=\"src ${srcCls(o.source)}\">${esc(o.source)}</span><span>${esc(o.cond)}</span>${o.why?'<span>ausgeblendet: '+esc(o.why)+'</span>':''}</span></span>\n  <span class=\"p\">${best&&o.price!=null?'<span class=\"tag\">BEST DEAL</span><br>':''}${o.price!=null?esc(chf(o.price)):'<small>Preis ansehen</small>'}</span></a></li>`;\nlet ctl;\nasync function run(){\n  const q=$('q').value.trim();if(!q)return;\n  try{localStorage.setItem('pj_q',q)}catch{}\n  ctl?.abort();ctl=new AbortController();\n  $('out').innerHTML='<div class=\"scan\"></div><p class=\"st\">Scanne Onlineshops, Ricardo und Tutti …</p>';\n  const p=new URLSearchParams({q,cat,min:$('min').value||'',max:$('max').value||''});\n  try{\n    const r=await fetch('/api/search?'+p,{signal:ctl.signal});const d=await r.json();\n    if(d.error)throw new Error(d.error);\n    const st=Object.entries(d.status).map(([k,v])=>`${{shopping:'Onlineshops',kleinanzeigen:'Ricardo & Tutti'}[k]||k}: ${typeof v==='number'?v+' Treffer':v}`).join(' · ');\n    const cl=CATS.find(c=>c[0]===cat)[1];\n    $('out').innerHTML=(d.offers.length?`<p class=\"st\"><b>${d.offers.length}</b> Angebote für «${esc(q)}»${cat!=='alle'?' in '+esc(cl):''} · billigstes zuoberst</p><ol>${d.offers.map((o,i)=>row(o,i===0,i)).join('')}</ol>`\n      :`<div class=\"empty\">Keine passenden Angebote gefunden.<br>Versuch einen genaueren Begriff oder eine andere Kategorie.</div>`)+\n      (d.hidden.length?`<button class=\"more\" id=\"more\">${d.hidden.length} ausgeblendete Treffer anzeigen</button><ol id=\"hid\" class=\"hid\" hidden style=\"margin-top:10px\">${d.hidden.map((o,i)=>row(o,false,i)).join('')}</ol>`:'')+\n      `<p class=\"st\" style=\"margin-top:18px\">${esc(st)}</p>`;\n  }catch(e){if(e.name!=='AbortError')$('out').innerHTML=`<div class=\"empty\">Scan fehlgeschlagen: ${esc(e.message)}</div>`}\n}\n$('f').addEventListener('submit',e=>{e.preventDefault();$('q').blur();run()});\n$('out').addEventListener('click',e=>{if(e.target.id==='more'){$('hid').hidden=false;e.target.remove()}});\ntry{const l=localStorage.getItem('pj_q');if(l)$('q').value=l}catch{}\nif('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});\n}\n</script>\n</body>\n</html>\n"}, "manifest.webmanifest": {"b64": false, "d": "{\n  \"name\": \"Preisjäger\",\n  \"short_name\": \"Preisjäger\",\n  \"description\": \"Produkt suchen, Shops und Occasion-Plattformen vergleichen, Preis-Leistung berechnen.\",\n  \"lang\": \"de-CH\",\n  \"start_url\": \"./index.html\",\n  \"scope\": \"./\",\n  \"display\": \"standalone\",\n  \"background_color\": \"#05060f\",\n  \"theme_color\": \"#05060f\",\n  \"icons\": [\n    { \"src\": \"icon-192.png\", \"sizes\": \"192x192\", \"type\": \"image/png\", \"purpose\": \"any maskable\" },\n    { \"src\": \"icon-512.png\", \"sizes\": \"512x512\", \"type\": \"image/png\", \"purpose\": \"any maskable\" }\n  ]\n}\n"}, "sw.js": {"b64": false, "d": "const C = \"preisjaeger-v3\";\nconst FILES = [\"./\", \"./index.html\", \"./manifest.webmanifest\", \"./icon-192.png\", \"./icon-512.png\", \"./icon-180.png\"];\nself.addEventListener(\"install\", e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).catch(() => {})); self.skipWaiting(); });\nself.addEventListener(\"activate\", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x))))); self.clients.claim(); });\nself.addEventListener(\"fetch\", e => {\n  const u = new URL(e.request.url);\n  if (e.request.method !== \"GET\" || u.origin !== location.origin || u.pathname.startsWith(\"/api/\")) return;\n  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));\n});\n"}};
const zlib = require("zlib");
// Icon (rotes Feld, gelbes Preisschild) als PNG erzeugen
function icon(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const m = Math.round(size * 0.18), r = Math.round(size * 0.09);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const inTag = x >= m && x < size - m && y >= m * 1.3 && y < size - m * 1.1;
      const cx = x - size * 0.32, cy = y - size * 0.38, hole = cx * cx + cy * cy < (size * 0.05) ** 2;
      const bar = inTag && y > size * 0.55 && y < size * 0.66 && x > size * 0.3 && x < size * 0.72;
      const c = inTag && !hole ? (bar ? [5, 6, 15] : [34, 230, 255]) : [5, 6, 15];
      raw.set(c, y * (size * 3 + 1) + 1 + x * 3);
    }
  }
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(size, 0); ih.writeUInt32BE(size, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
for (const s of [180, 192, 512]) FILES[`icon-${s}.png`] = { bin: icon(s) };

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".png": "image/png", ".webmanifest": "application/manifest+json", ".css": "text/css" };
http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/api/search") {
    const q = (u.searchParams.get("q") || "").trim().slice(0, 120);
    if (!q) { res.writeHead(400); return res.end("{}"); }
    try {
      const data = await search(q, { min: +u.searchParams.get("min") || 0, max: +u.searchParams.get("max") || 0, cat: String(u.searchParams.get("cat") || "") });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: e.message })); }
    return;
  }
  let p = u.pathname.replace(/^\/+/, "") || "index.html";
  const f = FILES[p];
  if (!f) { res.writeHead(404); return res.end("Nicht gefunden"); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
  res.end(f.bin || f.d);
}).listen(PORT, () => console.log(`Preisjäger läuft auf http://localhost:${PORT}`));
