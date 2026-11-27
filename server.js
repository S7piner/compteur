// Compteur "On est combien ?" — serveur Node sans dépendance.
// Lancer : node server.js   (puis ouvrir http://localhost:3000)
//
// Stockage des participants :
//  - en ligne : base Upstash Redis si UPSTASH_REDIS_REST_URL et UPSTASH_REDIS_REST_TOKEN sont définis
//    (les données survivent aux redémarrages et mises en veille de l'hébergeur) ;
//  - sinon : fichier data.json (pratique en local).
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const ADMIN_KEY = process.env.ADMIN_KEY || ""; // pour /api/reset?key=...
const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const PUB = path.join(__dirname, "public");
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/classement": ["classement.html", "text/html; charset=utf-8"],
  "/common.css": ["common.css", "text/css; charset=utf-8"],
  "/common.js": ["common.js", "text/javascript; charset=utf-8"],
};
const HOUR = 60 * 60 * 1000;

// ---- Compteurs en mémoire (rechargés depuis le stockage au démarrage) ----
let total = 0;
let tally = {};        // clé ville -> nombre de personnes
let cities = {};       // clé ville -> nom affiché (première orthographe reçue)
let recentQ = [];      // [{ t, k }] arrivées de la dernière heure, dans l'ordre
let recentHead = 0;
function resetMemory() { total = 0; tally = {}; cities = {}; recentQ = []; recentHead = 0; }

// =====================================================================
// Stockage 1 : Upstash Redis (API REST, aucune dépendance)
//   who    : hash  id -> clé ville       (qui a déjà compté)
//   tally  : hash  clé ville -> nombre
//   cities : hash  clé ville -> nom affiché
//   total  : nombre total
//   recent : zset  "id|clé" avec l'heure d'arrivée (dernière heure seulement)
// =====================================================================
async function redis(cmd) {
  const r = await fetch(REDIS_URL, { method: "POST", headers: { Authorization: "Bearer " + REDIS_TOKEN }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
async function redisPipe(cmds) {
  const r = await fetch(REDIS_URL + "/pipeline", { method: "POST", headers: { Authorization: "Bearer " + REDIS_TOKEN }, body: JSON.stringify(cmds) });
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error(j.error || "Réponse inattendue de Upstash");
  for (const x of j) if (x.error) throw new Error(x.error);
  return j.map((x) => x.result);
}
const pairs = (flat) => { const o = {}; for (let i = 0; i + 1 < (flat || []).length; i += 2) o[flat[i]] = flat[i + 1]; return o; };

const redisStore = {
  name: "Upstash Redis",
  async load() {
    const since = Date.now() - HOUR;
    const [t, tl, ct, rc] = await redisPipe([
      ["GET", "total"],
      ["HGETALL", "tally"],
      ["HGETALL", "cities"],
      ["ZRANGE", "recent", String(since), "+inf", "BYSCORE", "WITHSCORES"],
    ]);
    resetMemory();
    total = Number(t) || 0;
    for (const [k, v] of Object.entries(pairs(tl))) tally[k] = Number(v) || 0;
    cities = pairs(ct);
    const r = rc || [];
    for (let i = 0; i + 1 < r.length; i += 2) recentQ.push({ t: Number(r[i + 1]), k: String(r[i]).split("|")[1] });
  },
  // Renvoie { id, key } pour le premier id déjà compté, sinon null
  async find(ids) {
    if (!ids.length) return null;
    const res = await redis(["HMGET", "who", ...ids]);
    const i = (res || []).findIndex((v) => v != null);
    return i < 0 ? null : { id: ids[i], key: res[i] };
  },
  // Enregistre la personne. false si elle était déjà comptée (opération atomique côté Redis).
  async add(id, key, display, now) {
    const added = await redis(["HSETNX", "who", id, key]);
    if (!added) return false;
    await redisPipe([
      ["INCR", "total"],
      ["HINCRBY", "tally", key, "1"],
      ["HSETNX", "cities", key, display],
      ["ZADD", "recent", String(now), id + "|" + key],
      ["ZREMRANGEBYSCORE", "recent", "-inf", String(now - HOUR)],
    ]);
    return true;
  },
  async reset() { await redis(["DEL", "who", "tally", "cities", "total", "recent"]); },
  async flush() {},
};

// =====================================================================
// Stockage 2 : fichier data.json (local)
//   { participants: { id: { at, city } }, cities: { clé: nom } }
// =====================================================================
let fileData = { participants: {}, cities: {} };
let saveTimer = null, saving = false;
function writeNow(cb = () => {}) {
  if (saving) return cb();
  saving = true;
  const tmp = DATA_FILE + ".tmp";
  fs.writeFile(tmp, JSON.stringify(fileData), (err) => {
    if (err) { saving = false; console.error("Sauvegarde impossible :", err.message); return cb(); }
    fs.rename(tmp, DATA_FILE, () => { saving = false; cb(); });
  });
}
// Au plus une écriture toutes les 3 s, même si les clics ne s'arrêtent jamais
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; writeNow(); }, 3000);
}

const fileStore = {
  name: "fichier " + DATA_FILE,
  async load() {
    try {
      fileData = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      fileData.participants ||= {};
      fileData.cities ||= {};
    } catch { fileData = { participants: {}, cities: {} }; }
    resetMemory();
    cities = fileData.cities;
    const since = Date.now() - HOUR;
    for (const p of Object.values(fileData.participants)) {
      total++;
      const k = p && p.city;
      if (!k) continue;
      tally[k] = (tally[k] || 0) + 1;
      const t = Date.parse(p.at);
      if (t >= since) recentQ.push({ t, k });
    }
    recentQ.sort((a, b) => a.t - b.t);
  },
  async find(ids) {
    const id = ids.find((x) => fileData.participants[x]);
    return id ? { id, key: fileData.participants[id].city || null } : null;
  },
  async add(id, key, display, now) {
    if (fileData.participants[id]) return false;
    fileData.participants[id] = { at: new Date(now).toISOString(), city: key };
    if (!fileData.cities[key]) fileData.cities[key] = display;
    scheduleSave();
    return true;
  },
  async reset() { fileData = { participants: {}, cities: {} }; scheduleSave(); },
  flush() { clearTimeout(saveTimer); return new Promise((r) => writeNow(r)); },
};

const store = REDIS_URL && REDIS_TOKEN ? redisStore : fileStore;
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => { await store.flush(); process.exit(0); });
}

// ---- Villes ----
// "  saint-LOUIS " et "Saint Louis" -> même clé "saint louis"
function cityKey(s) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[-'’_.|]/g, " ").replace(/\s+/g, " ").trim();
}
function cityDisplay(s) {
  return s.trim().replace(/\s+/g, " ").toLowerCase()
    .replace(/(^|[\s'’-])(\p{L})/gu, (m, sep, l) => sep + l.toUpperCase());
}
function cleanCity(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim().replace(/\s+/g, " ");
  if (s.length < 2 || s.length > 40) return null;
  if (!/^[\p{L}\p{M}\s'’.-]+$/u.test(s)) return null; // lettres, espaces, tirets, apostrophes
  return s;
}

// ---- Classement ----
function ranking() {
  // Retire les arrivées de plus d'une heure, puis compte le reste par ville
  const since = Date.now() - HOUR;
  while (recentHead < recentQ.length && recentQ[recentHead].t < since) recentHead++;
  if (recentHead > 5000) { recentQ = recentQ.slice(recentHead); recentHead = 0; }
  const recent = {};
  for (let i = recentHead; i < recentQ.length; i++) recent[recentQ[i].k] = (recent[recentQ[i].k] || 0) + 1;
  return Object.entries(tally)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => ({ city: cities[k] || k, count: n, recent: recent[k] || 0 }))
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city, "fr"));
}
const snapshot = () => ({ count: total, ranking: ranking() });

// La ville vient-elle de passer strictement devant une autre ? -> { city, passed, position, tiedWith } sinon null
// On compare les nombres (pas les positions) pour ne pas dépendre du tri alphabétique des égalités.
function overtakeOf(before, after, city) {
  const mine = after.find((c) => c.city === city);
  if (!mine || mine.count < 2) return null; // nouvelle ville : rien de dépassé
  const passed = before.find((c) => c.city !== city && c.count === mine.count - 1);
  if (!passed) return null;
  const position = after.filter((c) => c.count > mine.count).length + 1;
  const tie = after.find((c) => c.city !== city && c.count === mine.count);
  return { city, passed: passed.city, position, tiedWith: tie ? tie.city : null };
}

// ---- Diffusion en direct (Server-Sent Events) ----
// Envoi groupé au plus 2 fois par seconde : avec des milliers de clics à la minute,
// on n'envoie pas un message par clic à chaque écran ouvert.
const clients = new Set();
let pendingEvents = [], broadcastTimer = null;
function broadcast(event = null) {
  if (event) pendingEvents.push(event);
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    // Garde les dépassements en priorité, et au plus 4 événements par envoi
    const evs = pendingEvents.filter((e) => e.overtake).concat(pendingEvents.filter((e) => !e.overtake)).slice(0, 4);
    const skipped = pendingEvents.length - evs.length;
    pendingEvents = [];
    const msg = `data: ${JSON.stringify({ ...snapshot(), events: evs, skipped })}\n\n`;
    for (const res of clients) res.write(msg);
  }, 500);
}

// ---- Utilitaires ----
function getCookie(req, name) {
  const m = (req.headers.cookie || "").match(new RegExp("(?:^|; )" + name + "=([^;]+)"));
  return m ? decodeURIComponent(m[1]) : null;
}
const validId = (s) => typeof s === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(s);
function visitorIds(req, extraId) {
  const ids = [getCookie(req, "vid"), extraId].filter(validId);
  return [...new Set(ids)];
}

function json(res, status, obj, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(body || "{}")); } catch { resolve({}); } });
  });
}

const STORE_DOWN = { error: "Le serveur n'arrive pas à enregistrer pour le moment. Réessaie dans quelques secondes." };

// ---- Serveur ----
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");

  const file = req.method === "GET" && STATIC[url.pathname];
  if (file) {
    res.writeHead(200, { "Content-Type": file[1], "Cache-Control": "no-cache" });
    return fs.createReadStream(path.join(PUB, file[0])).pipe(res);
  }

  // État : total, classement, et est-ce que CE visiteur a déjà cliqué ?
  if (req.method === "GET" && url.pathname === "/api/state") {
    let found = null;
    try { found = await store.find(visitorIds(req, url.searchParams.get("id"))); }
    catch (e) { console.error("Lecture impossible :", e.message); }
    const myCity = found && found.key ? cities[found.key] || null : null;
    return json(res, 200, { ...snapshot(), joined: !!found, myCity });
  }

  // Un clic = une personne (+ sa ville)
  if (req.method === "POST" && url.pathname === "/api/join") {
    const body = await readBody(req);
    const localId = validId(body.id) ? body.id : null;
    const ids = visitorIds(req, localId);

    try {
      const existing = await store.find(ids);
      if (existing) {
        return json(res, 200, { ...snapshot(), joined: true, already: true, myCity: existing.key ? cities[existing.key] || null : null });
      }

      const city = cleanCity(body.city);
      if (!city) return json(res, 400, { error: "Indique ta ville (2 à 40 lettres)." });
      const key = cityKey(city);
      const display = cities[key] || cityDisplay(city);

      const id = ids[0] || crypto.randomUUID();
      const now = Date.now();
      const before = ranking();
      const added = await store.add(id, key, display, now);
      if (!added) return json(res, 200, { ...snapshot(), joined: true, already: true, myCity: cities[key] || display });

      if (!cities[key]) cities[key] = display;
      total++;
      tally[key] = (tally[key] || 0) + 1;
      recentQ.push({ t: now, k: key });

      broadcast({ type: "join", city: cities[key], overtake: overtakeOf(before, ranking(), cities[key]) });
      const cookie = `vid=${id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`;
      return json(res, 200, { ...snapshot(), joined: true, already: false, rank: total, myCity: cities[key] }, { "Set-Cookie": cookie });
    } catch (e) {
      console.error("Enregistrement impossible :", e.message);
      return json(res, 503, STORE_DOWN);
    }
  }

  // Flux en direct
  if (req.method === "GET" && url.pathname === "/api/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => { clearInterval(ping); clients.delete(res); });
    return;
  }

  // Remise à zéro (seulement si ADMIN_KEY est défini)
  if (req.method === "POST" && url.pathname === "/api/reset") {
    if (!ADMIN_KEY || url.searchParams.get("key") !== ADMIN_KEY) return json(res, 403, { error: "Clé invalide" });
    try { await store.reset(); } catch (e) { return json(res, 503, STORE_DOWN); }
    resetMemory();
    broadcast({ type: "reset" });
    return json(res, 200, { count: 0 });
  }

  json(res, 404, { error: "Introuvable" });
});

// Charge les données, puis ouvre le serveur
(async () => {
  for (let attempt = 1; ; attempt++) {
    try { await store.load(); break; }
    catch (e) {
      console.error(`Chargement impossible depuis ${store.name} (essai ${attempt}) :`, e.message);
      if (attempt >= 5) { console.error("Abandon : vérifie UPSTASH_REDIS_REST_URL et UPSTASH_REDIS_REST_TOKEN."); process.exit(1); }
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  server.listen(PORT, () => console.log(`Compteur prêt sur http://localhost:${PORT}  (${total} personnes, stockage : ${store.name})`));
})();
