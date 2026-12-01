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

const norm = s => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
const squash = s => norm(s).replace(/[^a-z0-9]/g, "");
const GENERIC = new Set(GENERIC_RAW.split(" ").map(w => norm(w)));
const words = s => norm(s).split(/[^a-z0-9äöü]+/).filter(Boolean);

function filterOffers(query, offers, opts = {}) {
  const qWords = words(query);
  const qSet = new Set(qWords);
  const must = qWords.filter(w => !GENERIC.has(w) && w.length >= 2);
  const blocked = ACCESSORY.map(norm).filter(w => !qSet.has(w));
  const kept = [], hidden = [];
  const catMin = Math.max(0, ...qWords.map(w => CATEGORY_MIN[w] || 0));
  if (!opts.min && catMin) opts = { ...opts, min: catMin };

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
    const p75 = p[Math.floor(p.length * 0.75)];
    const floor = p75 * 0.2;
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

async function shopping(q) {
  if (!SERPAPI_KEY) return [];
  const d = await serp({ engine: "google_shopping", q, num: "60" });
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
  const key = q.toLowerCase();
  const hit = cache.get(key);
  let raw, status;
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) ({ raw, status } = hit.data);
  else {
    status = {};
    const res = await Promise.allSettled(Object.entries(SOURCES).map(([n, f]) => f(q).then(r => [n, r])));
    raw = [];
    res.forEach((r, i) => {
      const n = Object.keys(SOURCES)[i];
      if (r.status === "fulfilled") { raw.push(...r.value[1]); status[n] = r.value[1].length; }
      else status[n] = "Fehler: " + r.reason.message;
    });
    if (!SERPAPI_KEY) status.shopping = status.kleinanzeigen = "kein SERPAPI_KEY gesetzt";
    cache.set(key, { t: Date.now(), data: { raw, status } });
  }
  const { kept, hidden } = filterOffers(q, raw, opts);
  const byPrice = (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity);
  kept.sort(byPrice);
  hidden.sort(byPrice);
  return { q, status, offers: kept.slice(0, 80), hidden: hidden.slice(0, 80) };
}

// ---------- HTTP ----------
const FILES = {"index.html": {"b64": false, "d": "<!DOCTYPE html>\n<html lang=\"de-CH\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>Preisjäger</title>\n<meta name=\"theme-color\" content=\"#e2361f\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<meta name=\"mobile-web-app-capable\" content=\"yes\">\n<meta name=\"apple-mobile-web-app-title\" content=\"Preisjäger\">\n<link rel=\"manifest\" href=\"manifest.webmanifest\">\n<link rel=\"apple-touch-icon\" href=\"icon-180.png\">\n<link rel=\"icon\" href=\"icon-192.png\">\n<style>\n:root{color-scheme:light dark;--bg:light-dark(#fffaf3,#161210);--card:light-dark(#fff,#231d1a);--ink:light-dark(#161616,#f5efe8);--mute:light-dark(#6b625b,#b3a89f);--line:light-dark(#eadfd3,#3a312c);--red:#e2361f;--yel:#ffd23f}\n*{box-sizing:border-box;min-width:0}\nbody{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,\"Segoe UI\",sans-serif}\nheader{background:var(--red);color:#fff;padding:max(env(safe-area-inset-top),20px) max(5vw,16px) 22px}\n.wrap{max-width:760px;margin:auto}\nh1{margin:0 0 12px;font-size:30px;font-weight:800}\nform{display:flex;gap:8px;background:#fff;border-radius:14px;padding:6px;box-shadow:0 8px 24px rgba(0,0,0,.18)}\nform input{flex:1;border:0;font:inherit;font-size:18px;padding:10px;background:transparent;color:#161616;outline:none}\nbutton{font:inherit;font-weight:700;border:0;border-radius:10px;min-height:44px;padding:0 16px;cursor:pointer;background:#161616;color:#fff}\ndetails{margin-top:10px;font-size:14px}summary{cursor:pointer;min-height:32px;display:flex;align-items:center}\n.lim{display:flex;gap:8px;margin-top:6px}.lim input{width:100%;font:inherit;font-size:16px;border:0;border-radius:9px;min-height:40px;padding:0 10px}\nmain{padding:16px max(5vw,16px) 40px}\n.st{color:var(--mute);font-size:14px;margin:4px 0 12px}\nol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}\nli a{display:grid;grid-template-columns:56px 1fr auto;gap:12px;align-items:center;background:var(--card);border:1.5px solid var(--line);border-radius:12px;padding:10px 12px;color:var(--ink);text-decoration:none}\nli a:hover{border-color:var(--red)}\nli.best a{border:2.5px solid var(--red)}\n.img{width:56px;height:56px;border-radius:8px;background:var(--line) center/cover no-repeat}\n.t{font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}\n.s{font-size:13px;color:var(--mute)}\n.p{font-weight:800;font-size:18px;white-space:nowrap;text-align:right}\n.tag{display:inline-block;background:var(--yel);color:#161616;font-size:12px;font-weight:800;padding:1px 7px;border-radius:5px;margin-bottom:3px}\n.empty{border:2px dashed var(--line);border-radius:14px;padding:22px;text-align:center;color:var(--mute)}\n.more{margin-top:18px;background:transparent;color:var(--ink);border:1.5px solid var(--line);width:100%}\n.hid a{opacity:.6}\n@media(max-width:420px){li a{grid-template-columns:44px 1fr;}.img{width:44px;height:44px}.p{grid-column:2;text-align:left}}\n</style>\n</head>\n<body>\n<header><div class=\"wrap\">\n  <h1>Preisjäger</h1>\n  <form id=\"f\" role=\"search\">\n    <input id=\"q\" type=\"search\" placeholder=\"z. B. Yamaha MT-07 oder Motorrad\" autocomplete=\"off\" enterkeyhint=\"search\" aria-label=\"Produkt\">\n    <button>Suchen</button>\n  </form>\n  <details><summary>Preisgrenzen (optional)</summary>\n    <div class=\"lim\"><input id=\"min\" type=\"number\" inputmode=\"numeric\" placeholder=\"ab CHF\" aria-label=\"Mindestpreis\"><input id=\"max\" type=\"number\" inputmode=\"numeric\" placeholder=\"bis CHF\" aria-label=\"Höchstpreis\"></div>\n  </details>\n</div></header>\n<main><div class=\"wrap\" id=\"out\"><div class=\"empty\">Produkt eingeben – du bekommst die Angebote aus Onlineshops, Ricardo und Tutti, das billigste zuoberst. Zubehör und Ersatzteile werden ausgeblendet.</div></div></main>\n<script>\n{\nconst $=id=>document.getElementById(id);\nconst esc=s=>String(s??'').replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\nconst chf=n=>'CHF '+Number(n).toLocaleString('de-CH',{minimumFractionDigits:0,maximumFractionDigits:2});\nconst row=(o,best)=>`<li class=\"${best?'best':''}\"><a href=\"${esc(o.url)}\" target=\"_blank\" rel=\"noopener\">\n  <span class=\"img\" ${o.img?`style=\"background-image:url('${esc(o.img)}')\"`:''}></span>\n  <span><span class=\"t\">${esc(o.title)}</span><span class=\"s\">${esc(o.source)} · ${esc(o.cond)}${o.why?' · ausgeblendet: '+esc(o.why):''}</span></span>\n  <span class=\"p\">${best&&o.price!=null?'<span class=\"tag\">Billigstes</span><br>':''}${o.price!=null?esc(chf(o.price)):'<span class=\\\"s\\\">Preis ansehen</span>'}</span></a></li>`;\nlet ctl;\nasync function run(){\n  const q=$('q').value.trim();if(!q)return;\n  try{localStorage.setItem('pj_q',q)}catch{}\n  ctl?.abort();ctl=new AbortController();\n  $('out').innerHTML='<p class=\"st\">Suche bei Onlineshops, Ricardo und Tutti …</p>';\n  const p=new URLSearchParams({q,min:$('min').value||'',max:$('max').value||''});\n  try{\n    const r=await fetch('/api/search?'+p,{signal:ctl.signal});const d=await r.json();\n    if(d.error)throw new Error(d.error);\n    const st=Object.entries(d.status).map(([k,v])=>`${{shopping:'Onlineshops',kleinanzeigen:'Ricardo & Tutti'}[k]||k}: ${typeof v==='number'?v+' Treffer':v}`).join(' · ');\n    $('out').innerHTML=(d.offers.length?`<p class=\"st\">${d.offers.length} Angebote für «${esc(q)}», billigstes zuoberst</p><ol>${d.offers.map((o,i)=>row(o,i===0)).join('')}</ol>`\n      :`<div class=\"empty\">Keine passenden Angebote gefunden. Versuch es mit einem genaueren oder kürzeren Begriff.</div>`)+\n      (d.hidden.length?`<button class=\"more\" id=\"more\">${d.hidden.length} ausgeblendete Treffer (Zubehör, Teile …) anzeigen</button><ol id=\"hid\" class=\"hid\" hidden style=\"margin-top:8px\">${d.hidden.map(o=>row(o,false)).join('')}</ol>`:'')+\n      `<p class=\"st\" style=\"margin-top:16px\">${esc(st)}</p>`;\n  }catch(e){if(e.name!=='AbortError')$('out').innerHTML=`<div class=\"empty\">Suche fehlgeschlagen: ${esc(e.message)}</div>`}\n}\n$('f').addEventListener('submit',e=>{e.preventDefault();$('q').blur();run()});\n$('out').addEventListener('click',e=>{if(e.target.id==='more'){$('hid').hidden=false;e.target.remove()}});\ntry{const l=localStorage.getItem('pj_q');if(l)$('q').value=l}catch{}\nif('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});\n}\n</script>\n</body>\n</html>\n"}, "manifest.webmanifest": {"b64": false, "d": "{\n  \"name\": \"Preisjäger\",\n  \"short_name\": \"Preisjäger\",\n  \"description\": \"Produkt suchen, Shops und Occasion-Plattformen vergleichen, Preis-Leistung berechnen.\",\n  \"lang\": \"de-CH\",\n  \"start_url\": \"./index.html\",\n  \"scope\": \"./\",\n  \"display\": \"standalone\",\n  \"background_color\": \"#fffaf3\",\n  \"theme_color\": \"#e2361f\",\n  \"icons\": [\n    { \"src\": \"icon-192.png\", \"sizes\": \"192x192\", \"type\": \"image/png\", \"purpose\": \"any maskable\" },\n    { \"src\": \"icon-512.png\", \"sizes\": \"512x512\", \"type\": \"image/png\", \"purpose\": \"any maskable\" }\n  ]\n}\n"}, "sw.js": {"b64": false, "d": "const C = \"preisjaeger-v2\";\nconst FILES = [\"./\", \"./index.html\", \"./manifest.webmanifest\", \"./icon-192.png\", \"./icon-512.png\", \"./icon-180.png\"];\nself.addEventListener(\"install\", e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).catch(() => {})); self.skipWaiting(); });\nself.addEventListener(\"activate\", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x))))); self.clients.claim(); });\nself.addEventListener(\"fetch\", e => {\n  const u = new URL(e.request.url);\n  if (e.request.method !== \"GET\" || u.origin !== location.origin || u.pathname.startsWith(\"/api/\")) return;\n  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));\n});\n"}};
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
      const c = inTag && !hole ? (bar ? [22, 22, 22] : [255, 210, 63]) : [226, 54, 31];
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
      const data = await search(q, { min: +u.searchParams.get("min") || 0, max: +u.searchParams.get("max") || 0 });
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
