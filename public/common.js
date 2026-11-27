// Outils communs : identifiant visiteur, direct, notifications, confettis, partage.
(function () {
  const KEY = "on-est-combien-id";

  function localId() {
    try {
      let id = localStorage.getItem(KEY);
      if (!id) { id = crypto.randomUUID(); localStorage.setItem(KEY, id); }
      return id;
    } catch { return null; }
  }

  const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[-'’_.]/g, " ").replace(/\s+/g, " ").trim();
  const fmt = (n) => Number(n).toLocaleString("fr-FR");
  // Écriture courte à partir d'un seuil : 12 345 -> "12,3 k", 1 250 000 -> "1,3 M"
  const compact = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
  const fmtShort = (n, from = 10000) => (n < from ? fmt(n) : compact.format(n));

  // Réduit la taille du texte jusqu'à ce qu'il tienne dans sa case (gros chiffres)
  const fitted = new Set();
  function fit(el, min = 12) {
    if (!el) return;
    fitted.add(el);
    el.style.fontSize = "";
    let size = parseFloat(getComputedStyle(el).fontSize);
    for (let i = 0; i < 40 && el.scrollWidth > el.clientWidth + 1 && size > min; i++) {
      size = Math.max(min, size * 0.93);
      el.style.fontSize = size + "px";
    }
  }
  let fitTimer = null;
  addEventListener("resize", () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => fitted.forEach((el) => el.isConnected ? fit(el) : fitted.delete(el)), 120);
  });
  if (document.fonts) document.fonts.ready.then(() => fitted.forEach((el) => el.isConnected && fit(el)));
  const place = (i) => (i === 1 ? "1re" : i + "e");

  // Flux en direct : onData({count, ranking, event})
  function connectLive(onData) {
    const live = document.getElementById("live");
    const text = document.getElementById("liveText");
    const es = new EventSource("/api/stream");
    es.onopen = () => { live?.classList.add("on"); if (text) text.textContent = "En direct"; };
    es.onmessage = (e) => { try { onData(JSON.parse(e.data)); } catch {} };
    es.onerror = () => { live?.classList.remove("on"); if (text) text.textContent = "Reconnexion…"; };
  }

  // Notifications
  let box = null;
  function toast(msg, big) {
    if (!box) { box = document.createElement("div"); box.className = "toasts"; box.setAttribute("aria-live", "polite"); document.body.append(box); }
    while (box.children.length >= 3) box.firstChild.remove();
    const t = document.createElement("div");
    t.className = "toast" + (big ? " big" : "");
    t.textContent = msg;
    box.append(t);
    setTimeout(() => t.remove(), big ? 5200 : 3200);
  }

  // Affiche les notifications liées à un événement du serveur
  let ignoreUntil = 0, ignoreCity = null;
  function ignoreNextJoin(city) { ignoreUntil = Date.now() + 4000; ignoreCity = norm(city); }
  // Reçoit un envoi du serveur : { events: [...], skipped }
  function announce(s) {
    const evs = (s && s.events) || [];
    evs.forEach(announceOne);
    if (s && s.skipped > 0) toast("+" + fmt(s.skipped) + " autres personnes viennent d'arriver !");
  }
  function announceOne(ev) {
    if (!ev || ev.type !== "join") return;
    const mine = Date.now() < ignoreUntil && norm(ev.city) === ignoreCity;
    if (mine) { ignoreUntil = 0; }
    else toast("+1 pour " + ev.city + " !");
    if (ev.overtake) {
      const o = ev.overtake;
      let msg;
      if (o.position === 1 && !o.tiedWith) msg = "🏆 " + o.city + " passe devant " + o.passed + " et prend la 1re place !";
      else if (o.position === 1) msg = o.city + " dépasse " + o.passed + " et rejoint " + o.tiedWith + " en tête !";
      else msg = o.city + " vient de dépasser " + o.passed + " ! (" + place(o.position) + (o.tiedWith ? " ex aequo" : "") + ")";
      toast(msg, true);
    }
  }

  // Confettis (canvas, sans bibliothèque)
  function confetti() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const c = document.createElement("canvas");
    c.className = "confetti";
    document.body.append(c);
    const ctx = c.getContext("2d");
    const dpr = Math.min(devicePixelRatio || 1, 2);
    c.width = innerWidth * dpr; c.height = innerHeight * dpr;
    ctx.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    const colors = ["--gold", "--gold-2", "--gold-3", "--fg", "--p3"].map((v) => css.getPropertyValue(v).trim());
    const parts = Array.from({ length: 140 }, () => ({
      x: innerWidth / 2, y: innerHeight * 0.45,
      vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4,
      s: 5 + Math.random() * 6, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
      c: colors[(Math.random() * colors.length) | 0]
    }));
    const start = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      for (const p of parts) {
        p.vy += 0.35; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
        ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
        ctx.restore();
      }
      if (t - start < 2600) requestAnimationFrame(frame); else c.remove();
    })(start);
  }

  // Partage
  function shareText(city, position, total) {
    const link = location.origin + "/";
    let msg = "Je viens de compter pour " + city;
    if (position) msg += ", on est " + place(position) + " au classement";
    msg += " ! On est déjà " + fmt(total) + ". Viens faire monter ta ville 👉 " + link;
    return { msg, link };
  }

  // Branche les boutons #shareNative, #shareWa, #shareCopy
  function wireShare(getInfo) {
    const nat = document.getElementById("shareNative");
    const wa = document.getElementById("shareWa");
    const cp = document.getElementById("shareCopy");
    if (nat) {
      nat.hidden = !navigator.share;
      nat.addEventListener("click", async () => {
        const { msg } = shareText(...getInfo());
        try { await navigator.share({ text: msg }); } catch {}
      });
    }
    if (wa) {
      const update = () => { wa.href = "https://wa.me/?text=" + encodeURIComponent(shareText(...getInfo()).msg); };
      update();
      wa.addEventListener("pointerdown", update);
      wa.addEventListener("focus", update);
    }
    if (cp) cp.addEventListener("click", async () => {
      const { msg } = shareText(...getInfo());
      try { await navigator.clipboard.writeText(msg); toast("Message copié, colle-le où tu veux !"); }
      catch { toast("Copie impossible ici. Le lien : " + location.origin + "/"); }
    });
  }

  // Pied de page "Conçu et réalisé par JSV Communication" (dans <footer id="credit">)
  const JSV = {
    phone: "+229 01 52 54 25 85", tel: "+2290152542585",
    email: "jsvcommunication1@gmail.com",
    tiktok: "https://www.tiktok.com/@jsv.communication",
    siege: "Adjarra, à côté de l'Église catholique de Wadon",
  };
  const ICONS = {
    tel: '<path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/>',
    mail: '<path d="M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm9 7.2L4 7.3V17h16V7.3z"/>',
    pin: '<path d="M12 2a7 7 0 0 1 7 7c0 5.2-7 13-7 13S5 14.2 5 9a7 7 0 0 1 7-7zm0 4.5A2.5 2.5 0 1 0 12 11.5 2.5 2.5 0 0 0 12 6.5z"/>',
    social: '<path d="M16.6 5.8A4.3 4.3 0 0 1 15.5 3h-3.1v12.4a2.6 2.6 0 1 1-2.6-2.6c.27 0 .53.04.78.12V9.7a5.7 5.7 0 1 0 4.9 5.7V9.1a7.4 7.4 0 0 0 4.3 1.4V7.4a4.3 4.3 0 0 1-3.2-1.6z"/>',
  };
  const svg = (k) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[k] + "</svg>";
  function renderCredit() {
    const f = document.getElementById("credit");
    if (!f) return;
    f.className = "credit wrap";
    f.innerHTML =
      '<div class="inner">' +
        '<a class="logo" href="' + JSV.tiktok + '" target="_blank" rel="noopener" aria-label="JSV Communication">' +
          '<span class="jsv gold-text">JSV</span><span class="com">COMMUNICATION</span><span class="slogan">Ensemble visons loin</span>' +
        "</a>" +
        "<div>" +
          '<p class="made">Conçu et réalisé par <b>JSV Communication</b>, votre partenaire en communication et solutions numériques.</p>' +
          '<ul class="contacts">' +
            "<li>" + svg("tel") + '<a href="tel:' + JSV.tel + '">' + JSV.phone + "</a></li>" +
            "<li>" + svg("mail") + '<a href="mailto:' + JSV.email + '">' + JSV.email + "</a></li>" +
            "<li>" + svg("social") + '<a href="' + JSV.tiktok + '" target="_blank" rel="noopener">TikTok : Jsv.communication</a></li>' +
            "<li><span>Facebook &amp; YouTube : JSV COM</span></li>" +
            "<li>" + svg("pin") + "<span>" + JSV.siege + "</span></li>" +
          "</ul>" +
        "</div>" +
      "</div>";
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderCredit);
  else renderCredit();

  window.OEC = { localId: localId(), norm, fmt, fmtShort, fit, place, connectLive, toast, announce, ignoreNextJoin, confetti, wireShare };
})();
