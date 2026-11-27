// Compteur "On est combien ?" — serveur Node sans dépendance.
// Lancer : node server.js   (puis ouvrir http://localhost:3000)
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const ADMIN_KEY = process.env.ADMIN_KEY || ""; // pour /api/reset?key=...
const PUB = path.join(__dirname, "public");
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/classement": ["classement.html", "text/html; charset=utf-8"],
  "/common.css": ["common.css", "text/css; charset=utf-8"],
  "/common.js": ["common.js", "text/javascript; charset=utf-8"],
};

// ---- Stockage ----
// participants : id -> { at, city }   (city = clé normalisée)
// cities       : clé normalisée -> nom affiché (première orthographe reçue)
let data = { participants: {}, cities: {} };
try {
  data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  data.participants ||= {};
  data.cities ||= {};
} catch {}

// Sauvegarde au plus toutes les 3 s, même si les clics ne s'arrêtent jamais,
// dans un fichier temporaire renommé ensuite (jamais de fichier à moitié écrit).
let saveTimer = null, saving = false;
function writeNow(cb = () => {}) {
  if (saving) return cb();
  saving = true;
  const tmp = DATA_FILE + ".tmp";
  fs.writeFile(tmp, JSON.stringify(data), (err) => {
    if (err) { saving = false; console.error("Sauvegarde impossible :", err.message); return cb(); }
    fs.rename(tmp, DATA_FILE, () => { saving = false; cb(); });
  });
}
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; writeNow(); }, 3000);
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { clearTimeout(saveTimer); writeNow(() => process.exit(0)); });
}

// ---- Compteurs tenus à jour au fil des clics (pas de recomptage complet) ----
const HOUR = 60 * 60 * 1000;
let total = 0;
let tally = {};        // clé ville -> nombre de personnes
let recentQ = [];      // [{ t, k }] arrivées de la dernière heure, dans l'ordre
let recentHead = 0;
function rebuildCounters() {
  total = 0; tally = {}; recentQ = []; recentHead = 0;
  const since = Date.now() - HOUR;
  for (const p of Object.values(data.participants)) {
    total++;
    const k = p && p.city;
    if (!k) continue;
    tally[k] = (tally[k] || 0) + 1;
    const t = Date.parse(p.at);
    if (t >= since) recentQ.push({ t, k });
  }
  recentQ.sort((a, b) => a.t - b.t);
}
rebuildCounters();
const count = () => total;

// ---- Villes ----
// "  saint-LOUIS " et "Saint Louis" -> même clé "saint louis"
function cityKey(s) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[-'’_.]/g, " ").replace(/\s+/g, " ").trim();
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

function ranking() {
  // Retire les arrivées de plus d'une heure, puis compte le reste par ville
  const since = Date.now() - HOUR;
  while (recentHead < recentQ.length && recentQ[recentHead].t < since) recentHead++;
  if (recentHead > 5000) { recentQ = recentQ.slice(recentHead); recentHead = 0; }
  const recent = {};
  for (let i = recentHead; i < recentQ.length; i++) recent[recentQ[i].k] = (recent[recentQ[i].k] || 0) + 1;
  return Object.entries(tally)
    .map(([k, n]) => ({ city: data.cities[k] || k, count: n, recent: recent[k] || 0 }))
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city, "fr"));
}
const snapshot = () => ({ count: count(), ranking: ranking() });

// La ville vient-elle de passer strictement devant une autre ?
// -> { city, passed, position } sinon null
// On compare les nombres (pas les positions) pour ne pas dépendre du tri alphabétique des égalités.
function overtakeOf(before, after, city) {
  const mine = after.find((c) => c.city === city);
  if (!mine || mine.count < 2) return null; // nouvelle ville : rien de dépassé
  // Villes à égalité avec nous juste avant ce clic, et maintenant derrière d'une personne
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

function findParticipant(req, extraId) {
  return [getCookie(req, "vid"), extraId].find((id) => id && data.participants[id]) || null;
}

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
    const id = findParticipant(req, url.searchParams.get("id"));
    const p = id && data.participants[id];
    const myCity = p && p.city ? data.cities[p.city] : null;
    return json(res, 200, { ...snapshot(), joined: !!id, myCity });
  }

  // Un clic = une personne (+ sa ville)
  if (req.method === "POST" && url.pathname === "/api/join") {
    const body = await readBody(req);
    const localId = validId(body.id) ? body.id : null;

    const existing = findParticipant(req, localId);
    if (existing) {
      const p = data.participants[existing];
      return json(res, 200, { ...snapshot(), joined: true, already: true, myCity: p.city ? data.cities[p.city] : null });
    }

    const city = cleanCity(body.city);
    if (!city) return json(res, 400, { error: "Indique ta ville (2 à 40 lettres)." });

    const key = cityKey(city);
    if (!data.cities[key]) data.cities[key] = cityDisplay(city);

    const cookieId = getCookie(req, "vid");
    const id = localId || (validId(cookieId) ? cookieId : crypto.randomUUID());
    const before = ranking();
    const now = Date.now();
    data.participants[id] = { at: new Date(now).toISOString(), city: key };
    total++;
    tally[key] = (tally[key] || 0) + 1;
    recentQ.push({ t: now, k: key });
    save();
    broadcast({ type: "join", city: data.cities[key], overtake: overtakeOf(before, ranking(), data.cities[key]) });
    const cookie = `vid=${id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`;
    return json(res, 200, { ...snapshot(), joined: true, already: false, rank: count(), myCity: data.cities[key] }, { "Set-Cookie": cookie });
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
    data = { participants: {}, cities: {} };
    rebuildCounters();
    save();
    broadcast({ type: "reset" });
    return json(res, 200, { count: 0 });
  }

  json(res, 404, { error: "Introuvable" });
});

server.listen(PORT, () => console.log(`Compteur prêt sur http://localhost:${PORT}  (${count()} personnes)`));
