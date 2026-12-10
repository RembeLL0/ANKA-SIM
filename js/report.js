/* ANKA-SIM hasar raporu — uçağın 3B parçalarına göre hangi parça ne kadar hasar aldı, ne yapılmalı, hangi STL yeniden basılmalı.
   Rapor ekranda gösterilir ve tek dosyalık .html olarak kaydedilebilir. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const ZONES = window.ANKA_SIM.ZONES;
  const PART_ZONE = { WheelRight: "GearMain", WheelLeft: "GearMain", NoseStrut: "GearNose" };
  const zoneOf = (n) => PART_ZONE[n] || n;
  const COL = { ok: "#3ccf6e", light: "#f1c40f", mid: "#ff8c1a", heavy: "#e8384f" };
  const SPEC = { // malzeme: kiriş ve kuyruk borusu çapları (montaj kılavuzlarından)
    E1: { spar: "Ø8 / Ø5 mm karbon kanat kirişi", boom: "Ø14 mm karbon kuyruk borusu", extra: [] },
    V1: { spar: "Ø12 / Ø8 mm karbon kanat kirişi", boom: "Ø20 mm karbon kuyruk borusu", extra: ["Jetson Orin Nano tablası ve titreşim sönümleyicileri", "Batarya yatağı (6S3P Li-ion)"],
          bow: "Ana iniş takımı yayı (3 mm alüminyum)", wheel: "Ø80 mm ana teker", nwheel: "Ø65 mm burun tekeri", wire: "Ø4 mm yay çeliği tel (burun dikmesi)" },
  };

  function sev(d, broken) {
    if (broken) return { k: "broken", t: "Kırık / koptu", c: COL.heavy };
    if (d < 1) return { k: "ok", t: "Sağlam", c: COL.ok };
    if (d < 25) return { k: "light", t: "Hafif (çizik / ezik)", c: COL.light };
    if (d < 60) return { k: "mid", t: "Orta (çatlak)", c: COL.mid };
    return { k: "heavy", t: "Ağır (kırık, uçamaz)", c: COL.heavy };
  }
  const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function evText(e) {
    const v = e.v ? `${f1(e.v)} m/s` : "";
    switch (e.kind) {
      case "çarpma": return `${e.where || "parça"} yere ${v} ile çarptı`;
      case "yerde sürtünme": return `${e.where || "parça"} yerde sürtündü (${v} kayma)`;
      case "pervane yere vurdu": return `dönerken yere vurdu (${e.where})`;
      case "pervane yere sürtüyor": return "dönerken yere sürtmeye devam etti";
      case "pervane darbesi motora geçti": return "pervane darbesi motor miline / yatağına geçti";
      case "darbe gövdeden geçti": return `gövdedeki ${v} darbe ${e.where} bölgesine geçti`;
      case "aşırı yük": return `aşırı yük: ${e.where}`;
      case "bağlantı zayıfladı": return `bağlantı zayıfladı — ${e.where}`;
      case "koptu": case "kırıldı": return e.kind === "koptu" ? "uçaktan koptu" : "kırıldı";
      default: return e.kind;
    }
  }

  // ---------- hangi STL? ----------
  function printList(pid) { return (window.ANKA_PRINT && window.ANKA_PRINT[pid]) || []; }
  function byPrefix(P, re) { return P.filter((p) => re.test(p.name)); }
  // kanat panelleri: K_Sag_1a, K_Sag_1b, K_Sag_2 … numara = kökten uca sıra, dims[0] = panelin açıklık boyu
  function wingPanels(P, side) {
    const re = new RegExp(`^K_${side}_(\\d)`), groups = {};
    for (const p of P) { const m = p.name.match(re); if (m) (groups[m[1]] = groups[m[1]] || []).push(p); }
    const nums = Object.keys(groups).sort((a, b) => a - b);
    const lens = nums.map((n) => groups[n][0].dims[0]), tot = lens.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    return nums.map((n, i) => { const a0 = acc / tot; acc += lens[i]; return { n, files: groups[n], from: a0, to: acc / tot }; });
  }
  function zoneFiles(pid, z, ev, box, D) {
    const P = printList(pid), side = /Right$/.test(z) ? "Sag" : "Sol", out = new Set();
    const pts = ev.filter((e) => e.p).map((e) => e.p);
    if (z === "Govde") {
      const mods = byPrefix(P, /^G\d+_Govde/).sort((a, b) => a.name.localeCompare(b.name));
      if (D.broken || !pts.length || !box) mods.forEach((m) => out.add(m));
      else for (const p of pts) { const fr = (box.mx[0] - p[0]) / ((box.mx[0] - box.mn[0]) || 1); out.add(mods[Math.max(0, Math.min(mods.length - 1, Math.floor(fr * mods.length)))]); }
    } else if (z === "Burun") byPrefix(P, /^G0/).forEach((m) => out.add(m));
    else if (z === "Kapak") byPrefix(P, /^G9_Kapak/).forEach((m) => out.add(m));
    else if (/^Wing/.test(z)) {
      const pans = wingPanels(P, side), semi = box ? Math.max(Math.abs(box.mn[1]), Math.abs(box.mx[1])) : 1;
      if (D.broken) pans.forEach((pn) => pn.files.forEach((f) => out.add(f)));
      else {
        if (ev.some((e) => !e.p)) pans[0] && pans[0].files.forEach((f) => out.add(f));    // kök (darbe gövdeden geçti / aşırı yük)
        for (const p of pts) { const fr = Math.abs(p[1]) / semi, pn = pans.find((q) => fr >= q.from && fr <= q.to + 1e-6) || pans[pans.length - 1]; pn && pn.files.forEach((f) => out.add(f)); }
      }
    } else if (/^Aileron/.test(z)) {
      const pcs = byPrefix(P, new RegExp(`^KA_${side}_`)).sort((a, b) => b.dims[0] - a.dims[0]); // içten dışa
      if (D.broken || !pts.length || !box) pcs.forEach((f) => out.add(f));
      else for (const p of pts) { const fr = (Math.abs(p[1]) - Math.min(Math.abs(box.mn[1]), Math.abs(box.mx[1]))) / ((box.mx[1] - box.mn[1]) || 1); out.add(pcs[Math.max(0, Math.min(pcs.length - 1, Math.floor(fr * pcs.length)))]); }
    } else if (/^Fin/.test(z)) byPrefix(P, new RegExp(`^D_${side}_`)).forEach((f) => out.add(f));
    else if (/^Rudder/.test(z)) byPrefix(P, new RegExp(`^DR_${side}_`)).forEach((f) => out.add(f));
    else if (z === "Tail") byPrefix(P, /^Y_Yatay/).forEach((f) => out.add(f));
    else if (z === "Elevator") byPrefix(P, /^YE_/).forEach((f) => out.add(f));
    else if (/^Boom/.test(z)) { if (D.d >= 40) byPrefix(P, side === "Sag" ? /^B_Kuyruk_Blogu$/ : /^B_Kuyruk_Blogu_AYNA$/).forEach((f) => out.add(f)); }
    else if (z === "Motor") byPrefix(P, /^B_Motor_Yatagi/).forEach((f) => out.add(f));
    else if (z === "GearMain") { if (D.d >= 40) byPrefix(P, /^B_Ana_Takim/).forEach((f) => out.add(f)); }
    else if (z === "GearNose") { if (D.d >= 40) byPrefix(P, /^B_Burun_(Takim|Dumen)/).forEach((f) => out.add(f)); }
    return [...out].filter(Boolean);
  }
  function zoneAction(pid, z, D, def, spec) {
    const s = sev(D.d, D.broken).k, a = [];
    const servo = "Servo dişlisini ve kontrol çubuğunu (pushrod) kontrol et — darbede dişli sıyırabilir.";
    if (s === "light") a.push("Yeniden basmaya gerek yok: çizik/ezik yerleri CA + aktivatörle düzelt, menteşe ve bağlantıları kontrol et.");
    if (/^Wing/.test(z)) {
      if (s === "mid") a.push("Çatlayan kanat modülünü yeniden bas, kiriş borusunu çıkarıp eğilme / çatlak kontrolü yap.");
      if (s === "heavy" || s === "broken") a.push(`Kanat modüllerini yeniden bas; ${spec.spar} kırılmış olabilir — esnetip ses dinle, şüpheliyse değiştir.`);
    } else if (/^Aileron|^Rudder|^Elevator/.test(z)) {
      if (s !== "ok" && s !== "light") a.push("Hareketli yüzeyi yeniden bas, menteşe bandını yenile.");
      if (s !== "ok") a.push(servo);
    } else if (/^Boom/.test(z)) {
      if (s !== "ok") a.push(`${spec.boom}: çatlak / ezilme kontrolü yap${s === "light" ? "" : "; çatlaksa boruyu değiştir"}. Kuyruk bloğu yapışmasını kontrol et.`);
      if (s === "broken") a.push(`Yeni ${spec.boom} kes (kılavuzdaki boyda) ve kuyruk bloğunu yeniden yapıştır.`);
    } else if (/^Fin/.test(z) || z === "Tail") {
      if (s === "mid" || s === "heavy" || s === "broken") a.push("Kuyruk yüzeyini yeniden bas; kuyruk bloğuna oturuşunu ve açısını kontrol et.");
    } else if (z === "Govde") {
      if (s !== "ok" && s !== "light") a.push("Çatlayan gövde modülünü yeniden bas.");
      if (D.d >= 40) a.push("Bataryayı çıkar ve kontrol et — ezik / şişme varsa KULLANMA. ESC, uçuş kartı ve kablo bağlantılarını kontrol et.");
      spec.extra.forEach((x) => D.d >= 40 && a.push(`${x}: yerinden oynamış mı kontrol et.`));
    } else if (z === "Burun") {
      if (s !== "ok" && s !== "light") a.push("Siyah burun parçasını yeniden bas.");
      if (D.d >= 20) a.push("Kamerayı test et: lens çatlağı, yuva açısı (eksene paralel olmalı — şartname!) ve kablo.");
    } else if (z === "Kapak") {
      if (s !== "ok" && s !== "light") a.push("Kapağı yeniden bas, cırt bandı yenile.");
    } else if (z === "Motor") {
      a.push("Motor milini çevir: sürtme / takılma varsa rulman veya mil eğik. Motor yatağı vidalarını sık.");
      if (D.d >= 40) a.push("Motor yatağını yeniden bas, motor milini değiştir / motoru test et.");
    } else if (z === "GearMain") {
      a.push("Alüminyum yayı düz zemine koy: tekerler aynı hizada mı, yay açılmış/bükülmüş mü? Hafif eğikse mengenede düzelt.");
      if (D.d >= 40) a.push("Taban ve iç plaka çatlamış olabilir: 4 × M4 vidayı sök, kontrol et; çatlaksa yeniden bas. Gövde tabanını (G4) da kontrol et.");
      if (s === "heavy" || s === "broken") a.push(`${spec.bow || "İniş takımı yayı"} değiştir; aks cıvatalarını ve tekerleri kontrol et.`);
    } else if (z === "GearNose") {
      a.push("Burun dikmesi teli eğildi mi bak; teker düz ileri bakıyor mu, yönlendirme servosunun dişlisi sağlam mı?");
      if (D.d >= 40) a.push("Burun yatağı / yönlendirme kolu çatlaksa yeniden bas; tel eğikse yeni Ø4 tel bük.");
    } else if (z === "Propeller") {
      const inch = Math.round((def.engine.radius * 2) / 0.0254);
      a.push(D.broken ? `Pervaneyi değiştir (${inch}" — aynı adım).` : `Pervaneyi değiştir (${inch}"): çatlak pervane uçuşta parçalanabilir, yamanmaz.`);
    }
    if (!a.length) a.push("İşlem gerekmiyor.");
    return a;
  }

  // ---------- 2B çizim (üstten / yandan) ----------
  function b64f32(b64) { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Float32Array(u.buffer); }
  function b64u32(b64) { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Uint32Array(u.buffer); }
  let geoCache = new Map();
  function partGeo(def) {
    const src = def.dmgParts || def.parts || [], k = def.partScale || 1, key = src;
    if (geoCache.has(key)) return geoCache.get(key);
    const out = src.map((p) => ({ name: p.name, pos: b64f32(p.pos).map((x) => x * k), idx: b64u32(p.idx) }));
    geoCache.set(key, out); return out;
  }
  function hatch(g, color) {
    const c = document.createElement("canvas"); c.width = c.height = 10; const x = c.getContext("2d");
    x.fillStyle = "#3a0d14"; x.fillRect(0, 0, 10, 10); x.strokeStyle = color; x.lineWidth = 3;
    x.beginPath(); x.moveTo(-2, 12); x.lineTo(12, -2); x.moveTo(-2, 2); x.lineTo(2, -2); x.moveTo(8, 12); x.lineTo(12, 8); x.stroke();
    return g.createPattern(c, "repeat");
  }
  // view: "top" (burun yukarı, sağ kanat sağda) | "side" (sağdan bakış, burun sağda)
  function drawView(cv, ac, view) {
    const g = cv.getContext("2d"), W = cv.width, H = cv.height, def = ac.def;
    g.clearRect(0, 0, W, H);
    const geo = partGeo(def);
    if (!geo.length) { g.fillStyle = "#9aa3ae"; g.font = "16px Segoe UI"; g.fillText("Yüklenen modelde parça ayrımı yok — tablo şablon parçalarına göre.", 20, 40); return; }
    const P = view === "top" ? (x, y, z) => [-y, -x] : (x, y, z) => [x, -z];
    let mn = [1e9, 1e9], mx = [-1e9, -1e9];
    for (const pg of geo) for (let i = 0; i < pg.pos.length; i += 3) { const q = P(pg.pos[i], pg.pos[i + 1], pg.pos[i + 2]); mn = [Math.min(mn[0], q[0]), Math.min(mn[1], q[1])]; mx = [Math.max(mx[0], q[0]), Math.max(mx[1], q[1])]; }
    const pad = 46, sc = Math.min((W - 2 * pad) / (mx[0] - mn[0]), (H - 2 * pad) / (mx[1] - mn[1]));
    const ox = W / 2 - ((mn[0] + mx[0]) / 2) * sc, oy = H / 2 - ((mn[1] + mx[1]) / 2) * sc;
    const S = (q) => [ox + q[0] * sc, oy + q[1] * sc];
    // çizim sırası: üstten bakışta alttaki parçalar önce; yandan bakışta uzak taraf (sol, +y) önce
    const depth = (pg) => { let s = 0; for (let i = 0; i < pg.pos.length; i += 3) s += view === "top" ? pg.pos[i + 2] : -pg.pos[i + 1]; return s / (pg.pos.length / 3); };
    const order = geo.slice().sort((a, b) => depth(a) - depth(b));
    // ızgara
    g.strokeStyle = "rgba(255,255,255,.04)"; g.lineWidth = 1;
    for (let x = 0; x < W; x += 24) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = 0; y < H; y += 24) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    const cent = {};
    for (const pg of order) {
      const D = ac.dmg[zoneOf(pg.name)] || { d: 0 }, sv = sev(D.d, D.broken);
      const base = pg.name === "Propeller" && !D.broken && D.d < 1 ? "#6b7480" : sv.k === "ok" ? "#2a7a4b" : sv.c;
      const fill = sv.k === "broken" ? hatch(g, COL.heavy) : base;
      g.fillStyle = fill; g.strokeStyle = fill; g.lineWidth = 0.8; g.lineJoin = "round";
      g.globalAlpha = 1;
      const { pos, idx } = pg; let cx = 0, cy = 0, n = 0;
      g.beginPath();
      for (let t = 0; t < idx.length; t += 3) {
        const a = S(P(pos[3 * idx[t]], pos[3 * idx[t] + 1], pos[3 * idx[t] + 2])), b = S(P(pos[3 * idx[t + 1]], pos[3 * idx[t + 1] + 1], pos[3 * idx[t + 1] + 2])), c = S(P(pos[3 * idx[t + 2]], pos[3 * idx[t + 2] + 1], pos[3 * idx[t + 2] + 2]));
        g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(c[0], c[1]); g.closePath();
        cx += a[0] + b[0] + c[0]; cy += a[1] + b[1] + c[1]; n += 3;
      }
      g.fill(); g.stroke(); g.globalAlpha = 1;
      if (!PART_ZONE[pg.name]) cent[pg.name] = [cx / n, cy / n];
    }
    // çarpma noktaları
    for (const e of ac.events) {
      if (!e.p || (e.kind !== "çarpma" && e.kind !== "pervane yere vurdu")) continue;
      const q = S(P(e.p[0], e.p[1], e.p[2])), r = 4 + Math.min(10, (e.amt || 0) / 8);
      g.strokeStyle = "#fff"; g.lineWidth = 2; g.beginPath(); g.arc(q[0], q[1], r, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = COL.heavy; g.lineWidth = 1.5; g.beginPath(); g.moveTo(q[0] - r - 3, q[1]); g.lineTo(q[0] + r + 3, q[1]); g.moveTo(q[0], q[1] - r - 3); g.lineTo(q[0], q[1] + r + 3); g.stroke();
    }
    // etiketler (sadece hasarlılar, üst üste binmesin)
    g.font = "bold 13px Segoe UI"; const placed = [];
    const items = Object.entries(cent).map(([z, c]) => ({ z, c, D: ac.dmg[z] })).filter((x) => x.D && x.D.d >= 1).sort((a, b) => b.D.d - a.D.d);
    for (const it of items) {
      const txt = `${ZONES[it.z] ? ZONES[it.z].label : it.z} %${Math.round(it.D.d)}${it.D.broken ? " ✕" : ""}`, w = g.measureText(txt).width + 14;
      let [x, y] = it.c; x = Math.max(6, Math.min(W - w - 6, x - w / 2)); y = Math.max(6, Math.min(H - 26, y - 11));
      for (let k = 0; k < 12 && placed.some((p) => Math.abs(p[0] - x) < (p[2] + w) / 2 && Math.abs(p[1] - y) < 24); k++) y += 24;
      placed.push([x, y, w]);
      g.fillStyle = "rgba(10,12,16,.82)"; g.strokeStyle = sev(it.D.d, it.D.broken).c; g.lineWidth = 1.5;
      g.beginPath(); g.roundRect ? g.roundRect(x, y, w, 22, 6) : g.rect(x, y, w, 22); g.fill(); g.stroke();
      g.fillStyle = "#fff"; g.fillText(txt, x + 7, y + 15.5);
    }
    // ölçek / yön
    g.fillStyle = "#9aa3ae"; g.font = "12px Segoe UI";
    g.fillText(view === "top" ? "▲ burun" : "burun ▶", 12, 20);
    const m = 0.2, px = m * sc; g.strokeStyle = "#9aa3ae"; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(W - 20 - px, H - 18); g.lineTo(W - 20, H - 18); g.moveTo(W - 20 - px, H - 22); g.lineTo(W - 20 - px, H - 14); g.moveTo(W - 20, H - 22); g.lineTo(W - 20, H - 14); g.stroke();
    g.fillText("20 cm", W - 20 - px / 2 - 15, H - 26);
  }

  // ---------- raporu kur ----------
  let last = null;
  function build(ac, cfg) {
    const def = ac.def, pid = def.printId || def.id, spec = SPEC[pid] || SPEC.E1;
    const st = ac.stats, list = ac.damageSummary(), worst = list.length ? list[0].d : 0, anyBroken = list.some((x) => x.broken);
    const now = new Date(), dstr = now.toLocaleDateString("tr-TR") + " " + now.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
    const verdict = !list.length ? { t: "UÇUŞA HAZIR — hasar yok", c: COL.ok } : worst < 25 && !anyBroken ? { t: "KÜÇÜK ONARIM — kontrol edip uçabilir", c: COL.light }
      : worst < 60 && !anyBroken ? { t: "ONARIM GEREKLİ — bu haliyle uçma", c: COL.mid } : { t: "AĞIR HASAR — parça değişimi gerekli", c: COL.heavy };
    const rows = [], printSet = new Map(), buy = new Set();
    for (const z of ac.zoneIds) {
      const D = ac.dmg[z], ev = ac.events.filter((e) => e.z === z && e.kind !== "koptu" && e.kind !== "kırıldı");
      const sv = sev(D.d, D.broken);
      const files = sv.k === "ok" ? [] : zoneFiles(pid, z, ev, ac.partBox[z], D);
      const reprint = sv.k !== "ok" && sv.k !== "light";
      if (reprint) files.forEach((f) => printSet.set(f.file, f));
      const acts = sv.k === "ok" ? [] : zoneAction(pid, z, D, def, spec);
      if (z === "Propeller" && sv.k !== "ok") buy.add(`Pervane ${Math.round((def.engine.radius * 2) / 0.0254)}"`);
      if (/^Boom/.test(z) && (sv.k === "heavy" || sv.k === "broken")) buy.add(spec.boom);
      if (/^Wing/.test(z) && (sv.k === "heavy" || sv.k === "broken")) buy.add(spec.spar + " (yedek)");
      if (z === "GearMain" && (sv.k === "heavy" || sv.k === "broken")) { buy.add(spec.bow); buy.add(spec.wheel + " (gerekirse)"); }
      if (z === "GearNose" && (sv.k === "heavy" || sv.k === "broken")) { buy.add(spec.wire); buy.add(spec.nwheel + " (gerekirse)"); }
      // en önemli olaylar
      const top = ev.filter((e) => (e.amt || 0) >= 1).sort((a, b) => (b.amt || 0) - (a.amt || 0)).slice(0, 3).map((e) => `${evText(e)} <span style="color:#9aa3ae">(+%${Math.round(e.amt || 0)})</span>`);
      if (D.broken) top.unshift(`<b style="color:${COL.heavy}">${D.cause && D.cause !== "çarpma" ? esc(D.cause) + " — " : ""}${ZONES[z].detach ? "koptu" : "kırıldı"}</b>`);
      rows.push({ z, D, sv, files, reprint, acts, top });
    }
    rows.sort((a, b) => (b.D.broken - a.D.broken) || (b.D.d - a.D.d));
    const vol = [...printSet.values()].reduce((s, f) => s + f.vol * f.qty, 0);
    const tips = [];
    if (ac.events.some((e) => e.kind === "pervane yere vurdu") && ac.propBelow > 0) tips.push(`Pervane diski gövdenin altından ${Math.round(ac.propBelow * 100)} cm aşağıda — inişten önce gazı tamamen kes, yoksa pervane her inişte yere vurur.`);
    if (ac.events.some((e) => /^Gear/.test(e.z) && e.kind === "çarpma")) tips.push("İniş takımı sert indi: süzülmeyi daha yavaş yap, yere 1–1,5 m kala burnu hafifçe kaldır; ana tekerler önce değmeli, burun tekeri sonra.");
    if (ac.events.some((e) => e.z === "Burun" && e.kind === "çarpma")) tips.push("Burun üstüne geldi: son 2–3 metrede irtifa dümeniyle burnu hafifçe kaldır (flare), uçak gövde altına otursun.");
    if (ac.events.some((e) => /^Wing/.test(e.z) && e.where === "kanat ucu")) tips.push("Kanat ucu yere değdi: alçakta yatışla dönme; inişte kanatları düz tut, rüzgâra karşı in.");
    if (ac.events.some((e) => e.kind === "aşırı yük")) tips.push(`Sert manevra: ${ac.gLimit} g sınırı aşıldı. Kumandada oranı (rate) düşür ya da expo artır.`);
    last = { ac, cfg, def, list, rows, verdict, dstr, vol, printSet, buy, tips, spec, st };

    $("rMeta").innerHTML = `${esc(def.title)} · ${esc(cfg.title || (cfg.scenery === "slope" ? "Yamaç" : "Düz alan"))} · rüzgâr ${f1(cfg.windSpeed)} m/s · ${dstr}<br>${esc(ac.crashWhy || "Uçuş sürüyor (ara rapor)")}`;
    $("rVerdict").innerHTML = `<span class="verdict" style="background:${verdict.c}22;color:${verdict.c};border:1px solid ${verdict.c}">${verdict.t}</span>`;
    const chips = [["Uçuş süresi", `${Math.floor(ac.time / 60)}:${String(Math.floor(ac.time % 60)).padStart(2, "0")}`], ["Maks irtifa", `${f1(st.maxAlt)} m`], ["Maks hız", `${Math.round(st.maxSpd * 3.6)} km/sa`],
      ["Maks yük", `${f1(st.maxG)} g`], ["Yol", `${Math.round(st.dist)} m`], ["En sert temas", `${f1(st.lastImpact)} m/s`], ["Hasarlı parça", `${list.length} / ${ac.zoneIds.length}`], ["Yeniden baskı", printSet.size ? `${printSet.size} dosya` : "yok"]];
    $("rChips").innerHTML = chips.map(([a, b]) => `<div class="chip"><span>${a}</span><b>${b}</b></div>`).join("");
    $("rTips").innerHTML = tips.map((t) => `<div class="tip">💡 ${esc(t)}</div>`).join("");
    drawView($("rTop"), ac, "top"); drawView($("rSide"), ac, "side");
    $("rTable").innerHTML = rows.map((r) => `<tr>
      <td class="p">${esc(ZONES[r.z].label)}</td>
      <td><span class="pct" style="color:${r.sv.c}">%${Math.round(r.D.d)}</span></td>
      <td><span class="tag" style="background:${r.sv.c}22;color:${r.sv.c}">${r.sv.t}</span></td>
      <td>${r.top.length ? r.top.join("<br>") : '<span style="color:#9aa3ae">—</span>'}</td>
      <td>${r.acts.map(esc).join("<br>")}${r.files.length ? `<div class="files" style="margin-top:4px">${r.reprint ? "Bas: " : "Gerekirse: "}${r.files.map((f) => esc(f.file)).join(", ")}</div>` : ""}</td></tr>`).join("");
    const pr = [...printSet.values()];
    $("rPrint").innerHTML = (pr.length ? `<table class="rt"><thead><tr><th>Dosya</th><th>Adet</th><th>Malzeme</th><th>Boyut (mm)</th></tr></thead><tbody>${pr.map((f) => `<tr><td class="files">${esc(f.file)}</td><td>${f.qty}</td><td>${esc(f.mat)}</td><td>${f.dims.map((x) => Math.round(x)).join("×")}</td></tr>`).join("")}</tbody></table>
      <p class="note">Dosyalar: <b>ANKA TEKNOFEST\\${pid}_Kilic_Baski\\1_BASKI_DOSYALARI_STL</b> · toplam parça hacmi ≈ ${Math.round(vol)} cm³</p>` : `<p class="note">Yeniden basılacak parça yok.</p>`)
      + (buy.size ? `<h3 style="margin:14px 0 6px;font-size:15px">Yedek / satın alma</h3><ul class="note" style="margin:0">${[...buy].map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : "");
    const evs = ac.events.filter((e) => (e.amt || 0) >= 1 || e.kind === "koptu" || e.kind === "kırıldı");
    $("rLog").innerHTML = evs.length ? evs.map((e) => `t=${f1(e.t)}s  <b>${esc(e.label)}</b> — ${esc(evText(e))}${e.amt >= 1 ? `  (+%${Math.round(e.amt)})` : ""}`).join("<br>") : "Kayıtlı olay yok.";
    return last;
  }

  // ---------- tek dosyalık .html olarak kaydet ----------
  function save() {
    if (!last) return;
    const L = last, top = $("rTop").toDataURL("image/png"), side = $("rSide").toDataURL("image/png");
    const css = `body{margin:0;background:#0e1116;color:#eef1f5;font-family:"Segoe UI",Arial,sans-serif;padding:28px}h1{margin:0;font-size:30px}h1 span{color:#c8102e}h2{font-size:19px;margin:26px 0 10px}
      .meta{color:#9aa3ae;font-size:14px;line-height:1.5;margin:6px 0 14px}.chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin:14px 0}
      .chip{background:#161a21;border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:10px 14px}.chip span{display:block;color:#9aa3ae;font-size:12px;text-transform:uppercase;letter-spacing:1px}.chip b{font-size:21px}
      .views{display:grid;grid-template-columns:1.25fr 1fr;gap:14px}.views div{background:#11151b;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:10px}.views img{width:100%}
      table{width:100%;border-collapse:collapse;font-size:14px}th{text-align:left;color:#9aa3ae;font-size:12px;text-transform:uppercase;padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.12)}
      td{padding:9px 10px;border-bottom:1px solid rgba(255,255,255,.06);vertical-align:top;line-height:1.45}.files{font:12.5px Consolas,monospace;color:#ffd479}
      .tag{display:inline-block;padding:2px 9px;border-radius:10px;font-size:12px;font-weight:700}.tip{background:rgba(241,196,15,.08);border:1px solid rgba(241,196,15,.35);color:#f5e3a1;border-radius:12px;padding:10px 14px;margin:8px 0}
      .log{font:13px Consolas,monospace;line-height:1.6;background:#11151b;border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:10px 12px}.foot{color:#9aa3ae;font-size:12px;margin-top:26px}
      @media print{body{background:#fff;color:#111}.chip,.views div,.log{background:#f4f5f7;border-color:#ddd}.files{color:#8a5a00}}`;
    const html = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ANKA-SIM Hasar Raporu — ${esc(L.def.title)}</title><style>${css}</style></head><body>
      <h1>HASAR <span>RAPORU</span></h1><div class="meta">${$("rMeta").innerHTML}</div>${$("rVerdict").innerHTML}
      <div class="chips">${$("rChips").innerHTML}</div>${$("rTips").innerHTML}
      <div class="views"><div><b style="color:#9aa3ae;font-size:12px;letter-spacing:2px">ÜSTTEN</b><img src="${top}"></div><div><b style="color:#9aa3ae;font-size:12px;letter-spacing:2px">YANDAN</b><img src="${side}"></div></div>
      <h2>Parça parça hasar</h2><table><thead><tr><th>Parça</th><th>Hasar</th><th>Durum</th><th>Ne oldu</th><th>Yapılacak · basılacak dosyalar</th></tr></thead><tbody>${$("rTable").innerHTML}</tbody></table>
      <h2>Yeniden basılacaklar</h2>${$("rPrint").innerHTML}<h2>Olay kaydı</h2><div class="log">${$("rLog").innerHTML}</div>
      <div class="foot">ANKA-SIM · ANKA-HUT · Powered by Ege Çetin — hasar değerleri simülasyon tahminidir; gerçek parçayı mutlaka elle kontrol et.</div></body></html>`;
    const d = new Date(), pad = (n) => String(n).padStart(2, "0");
    const name = `ANKA-SIM_Hasar_Raporu_${L.def.printId || L.def.id}_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}.html`;
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([html], { type: "text/html" })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    return name;
  }

  window.ANKA_REPORT = { build, save, sev, COL };
})();
