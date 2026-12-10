/* ANKA-SIM fizik motoru — PicaSim mantığı: uçak, kanat/kuyruk "yüzey"lerinden oluşur; her yüzey kesitlere bölünür,
   her kesitte yerel hava hızından hücum açısı → CL/CD → kuvvet ve moment hesaplanır. 6 serbestlik dereceli katı cisim.
   Dünya ekseni: x kuzey, y batı, z yukarı (m). Gövde ekseni: x ileri, y sola, z yukarı. Orijin = ağırlık merkezi. */
(function () {
  "use strict";
  const RHO = 1.2, G = 9.81, DEG = Math.PI / 180;
  const SINK = G / 750;   // yerde durağan yay çökmesi (~1,3 cm)

  // ---------- küçük vektör / kuaterniyon yardımcıları ----------
  const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  };
  const Q = {
    mul: (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
      a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]],
    rot: (q, v) => { // gövde → dünya
      const [w, x, y, z] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
      return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
    },
    inv: (q) => [q[0], -q[1], -q[2], -q[3]],
    norm: (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; },
    fromEuler: (roll, pitch, yaw) => { // z-y-x (yaw, pitch, roll); pitch + = burun yukarı
      const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2), cp = Math.cos(-pitch / 2), sp = Math.sin(-pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
      return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
    },
  };

  // ---------- arazi ----------
  function makeTerrain(kind) {
    if (kind === "slope") {
      // kuzeye bakan yamaç: x = 60 m'de tepe sırtı, rüzgâr kuzeyden esince yamaçta yükselen hava
      const h = (x, y) => {
        const ridge = 45 * Math.exp(-Math.pow((x - 70) / 55, 2)) * (1 + 0.15 * Math.sin(y / 90));
        const far = 18 * Math.max(0, Math.sin(x / 260 + 1.3)) * Math.max(0, Math.cos(y / 330));
        return Math.max(ridge, far * (Math.abs(x) > 300 || Math.abs(y) > 300 ? 1 : 0));
      };
      return { kind, h, launch: { x: 52, y: 0, z: 0, heading: Math.PI }, pilot: [58, 6, 0] };
    }
    const h = (x, y) => {
      const r = Math.hypot(x, y);
      if (r < 380) return 0;
      const t = Math.min(1, (r - 380) / 500);
      return t * t * (25 + 18 * Math.sin(x / 140) * Math.cos(y / 170) + 10 * Math.sin((x + y) / 60));
    };
    return { kind: "flat", h, launch: { x: 0, y: -8, z: 0, heading: 0 }, runway: { x: -52, y: -8, heading: 0 }, pilot: [-6, -14, 0] };
  }

  // ---------- hasar bölgeleri (her biri 3B modeldeki bir parça) ----------
  // vs: bu hızın altındaki çarpma iz bırakmaz, vb: tek çarpmada kırılma hızı (m/s, yüzeye dik).
  // scrape: yerde sürtünürken her 1 m/s fazla hız için saniyede % hasar.
  const ZONES = {
    Burun:        { label: "Burun (kamera yuvası)", vs: 2.0, vb: 7,  scrape: 5 },
    Govde:        { label: "Gövde",                 vs: 2.6, vb: 9.5, scrape: 2.5 },
    Kapak:        { label: "Üst kapak",             vs: 2.0, vb: 7,  scrape: 4, detach: true },
    WingRight:    { label: "Sağ kanat",             vs: 2.2, vb: 8,  scrape: 6, detach: true },
    WingLeft:     { label: "Sol kanat",             vs: 2.2, vb: 8,  scrape: 6, detach: true },
    AileronRight: { label: "Sağ kanatçık",          vs: 1.5, vb: 5,  scrape: 8, detach: true, parent: "WingRight" },
    AileronLeft:  { label: "Sol kanatçık",          vs: 1.5, vb: 5,  scrape: 8, detach: true, parent: "WingLeft" },
    BoomRight:    { label: "Sağ kuyruk kirişi",     vs: 4.0, vb: 13, scrape: 1.5, detach: true },
    BoomLeft:     { label: "Sol kuyruk kirişi",     vs: 4.0, vb: 13, scrape: 1.5, detach: true },
    FinRight:     { label: "Sağ dikey kuyruk",      vs: 1.8, vb: 6,  scrape: 6, detach: true, parent: "BoomRight" },
    FinLeft:      { label: "Sol dikey kuyruk",      vs: 1.8, vb: 6,  scrape: 6, detach: true, parent: "BoomLeft" },
    RudderRight:  { label: "Sağ istikamet dümeni",  vs: 1.5, vb: 5,  scrape: 8, detach: true, parent: "FinRight" },
    RudderLeft:   { label: "Sol istikamet dümeni",  vs: 1.5, vb: 5,  scrape: 8, detach: true, parent: "FinLeft" },
    Tail:         { label: "Yatay kuyruk",          vs: 1.8, vb: 6,  scrape: 6, detach: true },
    Elevator:     { label: "İrtifa dümeni",         vs: 1.5, vb: 5,  scrape: 8, detach: true, parent: "Tail" },
    Motor:        { label: "Motor + motor yatağı",  vs: 3.0, vb: 10, scrape: 3 },
    Propeller:    { label: "Pervane",               vs: 1.0, vb: 4,  scrape: 12, detach: true, parent: "Motor" },
    GearMain:     { label: "Ana iniş takımı",       vs: 2.6, vb: 8.5, scrape: 0, detach: true },
    GearNose:     { label: "Burun iniş takımı",     vs: 2.2, vb: 6.5, scrape: 0, detach: true },
  };
  const surfZone = (n) => (/^WR/.test(n) ? "WingRight" : /^WL/.test(n) ? "WingLeft" : n === "HT" ? "Tail" : n === "FR" ? "FinRight" : n === "FL" ? "FinLeft" : "Govde");

  function b64f32(b64) {
    if (typeof atob === "function") { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Float32Array(u.buffer); }
    const B = Buffer.from(b64, "base64"); return new Float32Array(B.buffer.slice(B.byteOffset, B.byteOffset + B.length));
  }
  // parçanın köşe noktalarından çarpma sondaları seç: 26 yönde en uç noktalar + uzun eksen boyunca dilimlerde alt/üst/ön/arka
  function pickProbes(f, k) {
    const n = f.length / 3, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], f[3 * i + a]); mx[a] = Math.max(mx[a], f[3 * i + a]); }
    const pick = new Set();
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      if (!a && !b && !c) continue;
      let best = -1e9, bi = 0;
      for (let i = 0; i < n; i++) { const d = a * f[3 * i] + b * f[3 * i + 1] + c * f[3 * i + 2]; if (d > best) { best = d; bi = i; } }
      pick.add(bi);
    }
    const ext = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]], ax = ext.indexOf(Math.max(...ext)), side = ax === 0 ? 1 : 0, NB = 7;
    const bins = Array.from({ length: NB }, () => [-1, -1, -1, -1]);
    for (let i = 0; i < n; i++) {
      const bI = Math.min(NB - 1, Math.floor(((f[3 * i + ax] - mn[ax]) / (ext[ax] || 1)) * NB)), B = bins[bI];
      const z = f[3 * i + 2], s = f[3 * i + side];
      if (B[0] < 0 || z < f[3 * B[0] + 2]) B[0] = i;
      if (B[1] < 0 || z > f[3 * B[1] + 2]) B[1] = i;
      if (B[2] < 0 || s < f[3 * B[2] + side]) B[2] = i;
      if (B[3] < 0 || s > f[3 * B[3] + side]) B[3] = i;
    }
    bins.forEach((B) => B.forEach((i) => i >= 0 && pick.add(i)));
    const pts = [];
    for (const i of pick) {
      const p = [f[3 * i] * k, f[3 * i + 1] * k, f[3 * i + 2] * k];
      if (!pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 0.008 * k)) pts.push(p);
    }
    return { pts, mn: mn.map((x) => x * k), mx: mx.map((x) => x * k) };
  }
  // sondanın parçadaki yeri (raporda "nereden çarptı")
  function whereLabel(z, p, box) {
    if (!box) return "";
    const fr = (a) => (p[a] - box.mn[a]) / ((box.mx[a] - box.mn[a]) || 1), fx = fr(0), fz = fr(2);
    if (/^Wing|^Aileron/.test(z)) {
      const semi = Math.max(Math.abs(box.mn[1]), Math.abs(box.mx[1])) || 1, s = Math.abs(p[1]) / semi;
      if (s > 0.93) return "kanat ucu";
      const sp = s < 0.35 ? "kök bölgesi" : s < 0.75 ? "orta bölge" : "uç bölgesi";
      const ed = fx > 0.75 ? "hücum kenarı" : fx < 0.25 ? "firar kenarı" : "alt yüzey";
      return `${sp}, ${ed}`;
    }
    if (z === "Govde") return (fx > 0.66 ? "ön" : fx > 0.33 ? "orta" : "arka") + (fz < 0.3 ? " alt kısım" : fz > 0.7 ? " üst kısım" : " yan yüzey");
    if (/^Boom/.test(z)) return fx > 0.6 ? "kanat bağlantısı" : fx < 0.2 ? "kuyruk bloğu" : "orta kısım";
    if (/^Fin|^Rudder/.test(z)) return fz > 0.6 ? "üst ucu" : "alt kısmı";
    if (z === "Tail" || z === "Elevator") return fx > 0.7 ? "hücum kenarı" : fx < 0.3 ? "firar kenarı" : Math.abs(p[1]) > 0.8 * Math.max(Math.abs(box.mn[1]), box.mx[1]) ? "ucu" : "orta";
    if (z === "Burun") return "burun ucu";
    if (z === "Kapak") return fx > 0.5 ? "ön kısmı" : "arka kısmı";
    return "";
  }

  // ---------- uçak ----------
  function Aircraft(def, terrain, opts) {
    this.def = def; this.terrain = terrain; this.opts = opts || {};
    // yüzey kesitleri
    this.sections = [];
    def.surfaces.forEach((s, si) => {
      const span = V.sub(s.tip, s.root), L = V.len(span), sd = V.norm(span), n = V.norm(s.n);
      const N = s.sections || 2;
      const th = Math.acos(Math.min(1, Math.max(-1, 2 * (s.flap || 0) - 1)));
      const tau = s.flap > 0 ? 1 - (th - Math.sin(th)) / Math.PI : 0;
      const cla = 2 * Math.PI * s.ar / (s.ar + 2.2);
      for (let k = 0; k < N; k++) {
        const r = V.add(s.root, V.mul(span, (k + 0.5) / N));
        this.sections.push({ si, s, r, sd, n, area: s.chord * L / N, chord: s.chord, cla, tau, alpha: 0, zone: surfZone(s.name) });
      }
    });
    this.m = def.mass;
    this.I = def.inertia;
    this.defl = [0, 0, 0]; this.wash = 0; this._wingAlpha = 0;
    this.eff = null;
    this.trim();
    this.buildDamage();
    this.reset();
  }

  // ---------- hasar modeli ----------
  Aircraft.prototype.buildDamage = function () {
    const d = this.def, src = d.dmgParts || d.parts || [], k = d.partScale || 1;
    const probes = []; this.partBox = {};
    for (const p of src) {
      if (!ZONES[p.name]) continue;
      const r = pickProbes(b64f32(p.pos), k);
      this.partBox[p.name] = { mn: r.mn, mx: r.mx };
      if (p.name === "Propeller" || /^Gear/.test(p.name)) continue;   // pervane disk olarak, iniş takımı tekerlek teması olarak ayrıca
      for (const q of r.pts) probes.push({ z: p.name, p: q, gear: false, in: false });
    }
    // modelin temel temas noktaları (kızaklar = iniş takımı)
    const boxDist = (b, p) => Math.hypot(...[0, 1, 2].map((a) => Math.max(b.mn[a] - p[a], 0, p[a] - b.mx[a])));
    for (const c of d.contacts) {
      let z = "Govde", bd = 1e9;
      for (const [zz, b] of Object.entries(this.partBox)) { if (zz === "Propeller") continue; const dd = boxDist(b, c.p); if (dd < bd) { bd = dd; z = zz; } }
      if (c.zone && ZONES[c.zone]) z = c.zone;
      if (!src.length) { const ay = Math.abs(c.p[1]); z = ay > 0.3 * (d.span || 1) ? (c.p[1] < 0 ? "WingRight" : "WingLeft") : c.p[0] < -0.3 * (d.span || 1) ? "Tail" : "Govde"; }
      probes.push({ z, p: c.p.slice(), gear: c.gear, wheel: c.wheel || null, in: false });
      if (c.gear) for (const pr of probes) if (Math.hypot(pr.p[0] - c.p[0], pr.p[1] - c.p[1], pr.p[2] - c.p[2]) < 0.03 * k) pr.gear = true;
    }
    // gövde altı = kızak (bu uçaklar gövde üstüne iner)
    const gb = this.partBox.Govde;
    if (gb) for (const pr of probes) if (pr.z === "Govde" && pr.p[2] < gb.mn[2] + 0.015 * k) pr.gear = true;
    for (const pr of probes) pr.where = whereLabel(pr.z, pr.p, this.partBox[pr.z]);
    // pervane diski gövde altından aşağıda mı? (raporda uyarı)
    this.propBelow = gb ? (gb.mn[2] - (d.engine.pos[2] - d.engine.radius)) : 0;
    this.probes = probes;
    this.probeR = Math.max(0.3, ...probes.map((pr) => Math.hypot(...pr.p)));
    const e = d.engine; this.propDisk = [];
    for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; this.propDisk.push([e.pos[0], e.pos[1] + e.radius * Math.cos(a), e.pos[2] + e.radius * Math.sin(a)]); }
    const zs = new Set(["Govde", "Motor", "Propeller", ...Object.keys(this.partBox), ...this.sections.map((s) => s.zone)]);
    this.zoneIds = Object.keys(ZONES).filter((z) => zs.has(z));
    this.strength = (d.crashV || 6) / 6;
    this.gLimit = d.gLimit || (d.mass < 2.5 ? 14 : 10);
  };
  Aircraft.prototype.resetDamage = function () {
    this.dmg = {};
    for (const z of this.zoneIds) this.dmg[z] = { d: 0, gone: false, cause: "", hits: 0, maxV: 0, pend: {} };
    this.events = []; this.newEvents = []; this.rest = 0; this.propIn = false; this.endT = null;
    for (const pr of this.probes) pr.in = false;
    this.updateEff();
  };
  Aircraft.prototype.updateEff = function () {
    this.eff = {}; this.ctrlEff = {};
    for (const z of this.zoneIds) {
      const D = this.dmg[z];
      this.eff[z] = D.gone ? 0 : 1 - 0.55 * D.d / 100;
      this.ctrlEff[z] = D.gone ? 0 : D.d < 50 ? 1 : 1 - 0.85 * (D.d - 50) / 50;
    }
  };
  // info: {kind, v, where, p (gövde), w (dünya)}; quiet: küçük artışları biriktirip tek olay yaz (sürtünme, aşırı yük)
  Aircraft.prototype.damage = function (z, amt, info, quiet) {
    const D = this.dmg[z]; if (!D || D.gone || D.broken || amt <= 0) return;
    D.d = Math.min(100, D.d + amt);
    if (info.v) D.maxV = Math.max(D.maxV, info.v);
    if (quiet) {
      const P = D.pend[info.kind] || (D.pend[info.kind] = { amt: 0, v: 0, where: info.where, p: info.p });
      P.amt += amt; P.v = Math.max(P.v, info.v || 0); P.where = info.where || P.where; P.p = info.p || P.p;
      if (P.amt >= 4 || D.d >= 100) { this.logEvent(z, Object.assign({}, info, { amt: P.amt, v: P.v, where: P.where, p: P.p })); D.pend[info.kind] = null; }
    } else if (amt >= 0.5) this.logEvent(z, Object.assign({}, info, { amt }));
    D.hits++;
    if (D.d >= 100) this.breakZone(z, info.kind);
    this.updateEff();
  };
  Aircraft.prototype.logEvent = function (z, ev) {
    ev.t = this.time; ev.z = z; ev.label = ZONES[z].label;
    this.events.push(ev); this.newEvents.push(ev);
    if (this.events.length > 600) { // en küçük olayı at, büyük çarpmalar raporda kalsın
      let mi = 0; for (let i = 1; i < this.events.length; i++) if ((this.events[i].amt || 0) < (this.events[mi].amt || 0) && this.events[i].kind !== "koptu" && this.events[i].kind !== "kırıldı") mi = i;
      this.events.splice(mi, 1);
    }
  };
  Aircraft.prototype.breakZone = function (z, cause) {
    const D = this.dmg[z]; if (!D || D.gone) return;
    D.d = 100; D.gone = !!ZONES[z].detach; D.broken = true; D.cause = cause;   // gone = uçaktan ayrıldı (sondaları da gider)
    this.logEvent(z, { kind: ZONES[z].detach ? "koptu" : "kırıldı", amt: 0 });
    for (const [c, info] of Object.entries(ZONES)) if (info.parent === z && this.dmg[c] && !this.dmg[c].broken) this.breakZone(c, `${ZONES[z].label} ile birlikte`);
    if (/^Boom/.test(z) && this.dmg.Tail && !this.dmg.Tail.broken) {
      const other = z === "BoomRight" ? "BoomLeft" : "BoomRight";
      if (this.dmg[other] && this.dmg[other].broken) this.breakZone("Tail", "iki kiriş de koptu");
      else { this.dmg.Tail.d = Math.max(this.dmg.Tail.d, 60); this.logEvent("Tail", { kind: "bağlantı zayıfladı", amt: 0, where: `${ZONES[z].label} koptuğu için` }); }
    }
    this.updateEff();
  };
  Aircraft.prototype.damageSummary = function () {
    const list = this.zoneIds.map((z) => ({ z, label: ZONES[z].label, ...this.dmg[z] })).filter((x) => x.d > 0.5);
    list.sort((a, b) => b.d - a.d);
    return list;
  };

  // yüzey kuvvetleri (gövde ekseninde): F, M, kanat ortalama hücum açısı
  Aircraft.prototype.aero = function (vAirB, w) {
    let F = [0, 0, 0], M = [0, 0, 0], wingAlpha = 0, wingN = 0;
    for (const sc of this.sections) {
      const s = sc.s;
      const ef = this.eff ? (this.eff[sc.zone] ?? 1) : 1;   // hasarlı yüzey daha az taşır, kopmuş yüzey hiç taşımaz
      if (ef <= 0) continue;
      const cf = this.ctrlEff && s.vis ? (this.ctrlEff[s.vis] ?? 1) : 1;
      let v = V.add(vAirB, V.cross(w, sc.r));
      if (s.wash > 0) v = V.add(v, [s.wash * this.wash, 0, 0]);
      const vs = V.dot(v, sc.sd);
      const vp2 = V.sub(v, V.mul(sc.sd, vs));
      const Vv = V.len(vp2);
      if (Vv < 0.3) continue;
      let alpha = Math.atan2(-V.dot(vp2, sc.n), vp2[0]) + (s.inc || 0);
      if (s.downwash) alpha -= s.downwash * this._wingAlpha;
      let dlt = 0;
      for (const [ch, gain] of s.ctrl) dlt += this.defl[ch] * gain * s.maxDeg * DEG * cf;
      const ae = alpha + sc.tau * dlt;
      const aStall = 14 * DEG, aFull = 24 * DEG;
      const absA = Math.abs(ae);
      const wst = absA <= aStall ? 0 : absA >= aFull ? 1 : (absA - aStall) / (aFull - aStall);
      const clLin = Math.max(-1.4, Math.min(1.5, s.cl0 + sc.cla * ae));
      const clFp = 1.8 * Math.sin(ae) * Math.cos(ae);
      const CL = ((1 - wst) * clLin + wst * clFp) * ef;
      const CD = s.cd0 + (1 - wst) * clLin * clLin / (Math.PI * 0.8 * s.ar) + wst * 1.25 * Math.sin(ae) ** 2 + 0.02 * Math.abs(dlt) + 0.06 * (1 - ef);
      const q = 0.5 * RHO * Vv * Vv * sc.area;
      const vd = V.mul(vp2, 1 / Vv);
      let Ld = V.norm(V.cross(vd, sc.sd));
      if (V.dot(Ld, sc.n) < 0) Ld = V.mul(Ld, -1);
      const f = V.add(V.mul(Ld, q * CL), V.mul(vd, -q * CD));
      F = V.add(F, f);
      M = V.add(M, V.cross(sc.r, f));
      if (s.cm0) M = V.add(M, [0, -s.cm0 * q * sc.chord, 0]);
      sc.alpha = alpha;
      if (s.name[0] === "W") { wingAlpha += alpha; wingN++; }
    }
    return { F, M, wingAlpha: wingN ? wingAlpha / wingN : 0 };
  };

  // otomatik trim: seyir hızında düz uçuşta yunuslama momenti sıfır olacak yatay kuyruk açısını bul
  Aircraft.prototype.trim = function () {
    const ht = this.def.surfaces.find((s) => s.name === "HT");
    if (!ht) return;
    const Vt = this.def.launchSpeed * 1.35, W = this.m * G;
    let a = 3 * DEG, inc = -2 * DEG;
    const f = (a_, i_) => {
      ht.inc = i_;
      const v = [Vt * Math.cos(a_), 0, -Vt * Math.sin(a_)];
      this._wingAlpha = a_;
      for (let k = 0; k < 3; k++) { const r = this.aero(v, [0, 0, 0]); this._wingAlpha = r.wingAlpha; }
      const r = this.aero(v, [0, 0, 0]);
      const lift = r.F[2] * Math.cos(a_) + r.F[0] * Math.sin(a_);
      return [lift - W, r.M[1]];
    };
    for (let it = 0; it < 40; it++) {
      const f0 = f(a, inc), h = 1e-4;
      const fa = f(a + h, inc), fi = f(a, inc + h);
      const J = [[(fa[0] - f0[0]) / h, (fi[0] - f0[0]) / h], [(fa[1] - f0[1]) / h, (fi[1] - f0[1]) / h]];
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (!isFinite(det) || Math.abs(det) < 1e-12) break;
      const da = (f0[0] * J[1][1] - f0[1] * J[0][1]) / det, di = (J[0][0] * f0[1] - J[1][0] * f0[0]) / det;
      a -= Math.max(-0.05, Math.min(0.05, da)); inc -= Math.max(-0.05, Math.min(0.05, di));
      if (Math.abs(da) + Math.abs(di) < 1e-7) break;
    }
    ht.inc = isFinite(inc) ? Math.max(-8 * DEG, Math.min(4 * DEG, inc)) : -2 * DEG;
    this.trimAlpha = a; this._wingAlpha = 0;
  };
  Aircraft.prototype.reset = function (launch) {
    if (this.def.wheels && this.terrain.runway) return this.resetRunway();
    const T = this.terrain, L = T.launch;
    const hd = L.heading, sp = launch ? this.def.launchSpeed : 0;
    const z0 = T.h(L.x, L.y) + (launch ? 1.8 : 0.35);
    this.q = Q.fromEuler(0, launch ? 6 * DEG : 3 * DEG, hd);
    this.pos = [L.x, L.y, z0];
    this.vel = Q.rot(this.q, [sp, 0, 0]);
    this.w = [0, 0, 0];
    this.throttle = 0; this.rpmFrac = 0; this.battery = 1; this.time = 0;
    this.crashed = false; this.onGround = !launch; this.maxG = 1;
    this.ctrl = [0, 0, 0, 0]; this.defl = [0, 0, 0];
    this.wash = 0; this.thrust = 0;
    this.stats = { maxAlt: 0, maxSpd: 0, maxG: 1, dist: 0, lastImpact: 0 };
    this.resetDamage();
  };

  // tekerlekli uçak: pist başında, tekerlekler yerde, duruyor
  Aircraft.prototype.resetRunway = function () {
    const R = this.terrain.runway, wz = Math.min(...this.def.contacts.filter((c) => c.wheel).map((c) => c.p[2]));
    this.q = Q.fromEuler(0, 0, R.heading);
    this.pos = [R.x, R.y, this.terrain.h(R.x, R.y) - wz + SINK + 0.002];
    this.vel = [0, 0, 0]; this.w = [0, 0, 0];
    this.throttle = 0; this.rpmFrac = 0; this.battery = 1; this.time = 0;
    this.crashed = false; this.onGround = true; this.maxG = 1; this.brake = false;
    this.ctrl = [0, 0, 0, 0]; this.defl = [0, 0, 0]; this.wash = 0; this.thrust = 0;
    this.stats = { maxAlt: 0, maxSpd: 0, maxG: 1, dist: 0, lastImpact: 0 };
    this.resetDamage();
  };

  Aircraft.prototype.wind = function (p, t) {
    const o = this.opts, ws = o.windSpeed || 0, wd = (o.windDir || 0) * DEG; // rüzgârın geldiği yön (0 = kuzeyden)
    let w = [-Math.cos(wd) * ws, Math.sin(wd) * ws, 0];
    if (ws > 0) {
      const gust = (o.turbulence || 0) * ws;
      w = V.add(w, [gust * Math.sin(t * 0.7 + p[1] * 0.05), gust * Math.sin(t * 0.9 + p[0] * 0.04), 0.4 * gust * Math.sin(t * 1.3 + p[0] * 0.03 + p[1] * 0.02)]);
      // yamaç etkisi: rüzgârın arazi eğimine çarpması → dikey bileşen
      const e = 1.5, h = this.terrain.h, gx = (h(p[0] + e, p[1]) - h(p[0] - e, p[1])) / (2 * e), gy = (h(p[0], p[1] + e) - h(p[0], p[1] - e)) / (2 * e);
      const agl = Math.max(0, p[2] - h(p[0], p[1]));
      w[2] += (w[0] * gx + w[1] * gy) * Math.exp(-agl / 60);
    }
    return w;
  };

  Aircraft.prototype.step = function (dt, input) {
    if (this.crashed) return;
    const d = this.def, I = this.I, m = this.m;
    this.time += dt;
    // kumanda (yumuşatılmış servo hızı)
    for (let i = 0; i < 3; i++) this.defl[i] += Math.max(-dt * 6, Math.min(dt * 6, input[i] - this.defl[i]));
    const thrTarget = this.battery > 0 ? Math.max(0, Math.min(1, input[3])) : 0;
    this.throttle += (thrTarget - this.throttle) * Math.min(1, dt * 6);
    const Rinv = Q.inv(this.q);
    const windW = this.wind(this.pos, this.time);
    const vAirB = Q.rot(Rinv, V.sub(this.vel, windW));      // havaya göre hız (gövde)
    let F = [0, 0, 0], M = [0, 0, 0];

    // --- motor / pervane ---
    const e = d.engine, Va = Math.max(0, vAirB[0]);
    const t = this.throttle;
    const vp = e.pitchSpeed * Math.sqrt(Math.max(t, 1e-4));
    let T = e.staticThrust * t * Math.max(0, 1 - Va / (vp + 0.5));
    if (this.battery <= 0) T = 0;
    const dM = this.dmg.Motor, dP = this.dmg.Propeller;   // hasarlı motor/pervane itkiyi düşürür
    T *= (dM && dM.broken) || (dP && dP.gone) ? 0 : (1 - 0.5 * (dM ? dM.d : 0) / 100) * (1 - 0.6 * (dP ? dP.d : 0) / 100);
    this.thrust = T;
    const A = Math.PI * e.radius * e.radius;
    this.wash = Math.sqrt(Va * Va + 2 * T / (RHO * A)) - Va;
    F = V.add(F, [T, 0, 0]);
    M = V.add(M, V.cross(e.pos, [T, 0, 0]));
    this.battery = Math.max(0, this.battery - e.maxPower * Math.pow(t, 1.5) * dt / 3600 / d.battery.Wh);
    this.rpmFrac = t;

    // --- yüzeyler ---
    const ar = this.aero(vAirB, this.w);
    F = V.add(F, ar.F); M = V.add(M, ar.M);
    this._wingAlpha = ar.wingAlpha;
    // gövde sürüklemesi
    const vA = V.len(vAirB);
    const gearOn = d.gearCdA && !(this.dmg.GearMain && this.dmg.GearMain.gone);
    const CdA = 0.0035 * d.mass + (gearOn ? d.gearCdA : 0);
    F = V.add(F, V.mul(vAirB, -0.5 * RHO * vA * CdA));
    // açısal sönüm (çok küçük, sayısal kararlılık)
    M = V.add(M, [-0.02 * this.w[0] * m, -0.02 * this.w[1] * m, -0.02 * this.w[2] * m]);

    // --- yer teması ---
    // Her parçanın 3B modelinden çıkarılan sondalar yere değince: yay-sönüm kuvveti + sürtünme,
    // ilk temas anındaki dik hız → o parçaya çarpma hasarı, yerde kayma → sürtünme hasarı.
    let gF = [0, 0, 0], gM = [0, 0, 0], contact = false;
    const h = this.terrain.h;
    const agl = this.pos[2] - h(this.pos[0], this.pos[1]);
    if (agl < this.probeR + 0.5) {
      const hits = [];
      for (const pr of this.probes) {
        const D = this.dmg[pr.z];
        if (D && D.gone) { pr.in = false; continue; }
        const pw = V.add(this.pos, Q.rot(this.q, pr.p));
        const pen = h(pw[0], pw[1]) + SINK - pw[2];   // SINK: yay çökmesini telafi eder, tekerlek yüzeyde görünür
        if (pen <= 0) { pr.in = false; continue; }
        hits.push({ pr, pw, pen });
      }
      const nH = hits.length, kk = 750 * m / Math.max(3, nH), cc = 66 * m / Math.max(3, nH);
      const impact = {}, scrape = {};
      for (const { pr, pw, pen } of hits) {
        contact = true;
        const vpW = V.add(this.vel, Q.rot(this.q, V.cross(this.w, pr.p)));
        const e2 = 1.0, gx = (h(pw[0] + e2, pw[1]) - h(pw[0] - e2, pw[1])) / (2 * e2), gy = (h(pw[0], pw[1] + e2) - h(pw[0], pw[1] - e2)) / (2 * e2);
        const nG = V.norm([-gx, -gy, 1]);
        const vn = V.dot(vpW, nG);
        if (!pr.in) {                                         // yeni temas = çarpma
          const Z = ZONES[pr.z], s = this.strength, vs = (Z.vs + (pr.gear ? 1.2 : 0)) * s, vb = (Z.vb + (pr.gear ? 2 : 0)) * s, vi = -vn;
          if (vi > this.stats.lastImpact) this.stats.lastImpact = vi;
          if (vi > vs) { const a = 100 * Math.min(1.5, (vi - vs) / (vb - vs)); if (!impact[pr.z] || a > impact[pr.z].a) impact[pr.z] = { a, v: vi, pr, pw }; }
        }
        pr.in = true;
        const Fn = Math.max(0, kk * pen - cc * vn);
        const vt = V.sub(vpW, V.mul(nG, vn)), vtl = V.len(vt);
        let Ff;
        if (pr.wheel) {   // tekerlek: yönünde yuvarlanır (az direnç), yana kaymaz; burun tekerleği istikametle döner
          // burun tekerleği: hız arttıkça yönlendirme azalır — gerçek uçakta da böyle ayarlanır
          const W = pr.wheel, vfw = Math.abs(V.dot(vpW, Q.rot(this.q, [1, 0, 0])));
          const st = -(this.defl[2] || 0) * (W.steer || 0) / (1 + (vfw / 2.5) ** 2) * DEG;   // 0 m/s: 25° · 5 m/s: 5° · 10 m/s: 1,5°
          if (W.steer) this.steerAng = -st / DEG;
          let f = Q.rot(this.q, [Math.cos(st), Math.sin(st), 0]); f = V.norm(V.sub(f, V.mul(nG, V.dot(f, nG))));
          const sd = V.cross(nG, f), vl = V.dot(vt, f), vs_ = V.dot(vt, sd);
          const cl = (x) => Math.max(-1, Math.min(1, x));
          const brake = this.brake ? 0.9 : 0;
          Ff = V.add(V.mul(f, -(W.roll + brake) * Fn * cl(vl / 0.3)), V.mul(sd, -W.side * Fn * cl(vs_ / 0.25)));
        } else {
          const mu = pr.gear ? 0.35 : 0.6;
          Ff = vtl > 0.05 ? V.mul(vt, -mu * Fn / vtl) : V.mul(vt, -mu * Fn / 0.05);
        }
        if (!pr.gear && vtl > 3) { // sürtünme hasarı: kayma hızı ve o noktadaki yük ile artar
          const r = ZONES[pr.z].scrape * ((vtl - 3) / 5) * Math.min(2, Fn / (m * G)) * dt;
          if (!scrape[pr.z] || r > scrape[pr.z].r) scrape[pr.z] = { r, v: vtl, pr, pw };
        }
        const fw = V.add(V.mul(nG, Fn), Ff);
        gF = V.add(gF, fw);
        gM = V.add(gM, V.cross(pr.p, Q.rot(Rinv, fw)));
      }
      let bodyHit = null;
      for (const [z, I0] of Object.entries(impact)) {
        this.damage(z, I0.a, { kind: "çarpma", v: I0.v, where: I0.pr.where, p: I0.pr.p, w: I0.pw });
        if ((z === "Govde" || z === "Burun") && (!bodyHit || I0.v > bodyHit.v)) bodyHit = I0;
      }
      // gövdeye gelen sert darbe kanat köküne ve kuyruk kirişlerine de geçer (ani yavaşlama yükü)
      if (bodyHit && bodyHit.v > 6 * this.strength && this.time - (this._lastTr || -9) > 0.25) {
        this._lastTr = this.time;
        const tr = 22 * (bodyHit.v / (6 * this.strength) - 1) + 6;
        for (const zz of ["WingRight", "WingLeft"]) this.damage(zz, tr * (0.8 + 0.4 * Math.random()), { kind: "darbe gövdeden geçti", v: bodyHit.v, where: "kanat kökü / kiriş yuvası", p: null });
        for (const zz of ["BoomRight", "BoomLeft"]) this.damage(zz, 0.4 * tr * (0.8 + 0.4 * Math.random()), { kind: "darbe gövdeden geçti", v: bodyHit.v, where: "kanat bağlantısı", p: null });
      }
      for (const [z, S0] of Object.entries(scrape)) this.damage(z, S0.r, { kind: "yerde sürtünme", v: S0.v, where: S0.pr.where, p: S0.pr.p, w: S0.pw }, true);
      // dönen pervane yere vurdu mu?
      const dP = this.dmg.Propeller, dMo = this.dmg.Motor;
      let strike = null;
      if (dP && !dP.gone && this.rpmFrac > 0.05 && !(dMo && dMo.broken)) {
        for (const pp of this.propDisk) { const pw = V.add(this.pos, Q.rot(this.q, pp)); if (h(pw[0], pw[1]) - pw[2] > 0) { strike = { pp, pw }; break; } }
      }
      if (strike) {
        if (!this.propIn) {
          this.damage("Propeller", 45 + 55 * this.rpmFrac, { kind: "pervane yere vurdu", v: V.len(this.vel), where: `%${Math.round(this.rpmFrac * 100)} gazda`, p: strike.pp, w: strike.pw });
          this.damage("Motor", 12 * this.rpmFrac, { kind: "pervane darbesi motora geçti", where: "motor mili / yatak", p: this.def.engine.pos, w: strike.pw });
        } else this.damage("Propeller", 80 * this.rpmFrac * dt, { kind: "pervane yere sürtüyor", where: "", p: strike.pp, w: strike.pw }, true);
        this.propIn = true;
      } else this.propIn = false;
    } else for (const pr of this.probes) pr.in = false;
    this.onGround = contact;

    // --- integrasyon ---
    let Fw = V.add(V.add(Q.rot(this.q, F), gF), [0, 0, -m * G]);
    if (this.ext && this.ext.t > 0) { Fw = V.add(Fw, this.ext.F); this.ext.t -= dt; }   // elle atış itmesi (ArduPilot köprüsü)
    const acc = V.mul(Fw, 1 / m);
    this.accW = acc;                                                                     // IMU için (dünya ekseni, yerçekimi dahil)
    this.vel = V.add(this.vel, V.mul(acc, dt));
    this.pos = V.add(this.pos, V.mul(this.vel, dt));
    const Mt = V.add(M, gM);
    const w = this.w, Iw = [I[0] * w[0], I[1] * w[1], I[2] * w[2]];
    const gyro = V.cross(w, Iw);
    const wd = [(Mt[0] - gyro[0]) / I[0], (Mt[1] - gyro[1]) / I[1], (Mt[2] - gyro[2]) / I[2]];
    this.w = V.add(w, V.mul(wd, dt));
    if (V.len(this.w) > 40) this.w = V.mul(V.norm(this.w), 40);
    this.q = Q.norm(V.add4 ? this.q : Q.mul(this.q, [1, this.w[0] * dt / 2, this.w[1] * dt / 2, this.w[2] * dt / 2]));
    // yük: yer temasındaki darbeyi sayma (o çarpma hasarına zaten girdi), havada aşırı G kanat kirişini zorlar
    const aAero = V.mul(V.add(Q.rot(this.q, F), [0, 0, 0]), 1 / m);
    const gl = contact ? V.len(aAero) / G : V.len(V.sub(acc, [0, 0, -G])) / G;
    this.maxG = Math.max(this.maxG * 0.999, gl);
    if (!contact && gl > this.gLimit) {
      const r = 25 * (gl - this.gLimit) * dt;
      for (const z of ["WingRight", "WingLeft"]) this.damage(z, r, { kind: "aşırı yük", v: 0, where: `${gl.toFixed(1)} g (sınır ${this.gLimit} g) — kanat kirişi`, p: null }, true);
    }
    const st = this.stats, tl = this.pos[2] - h(this.pos[0], this.pos[1]), sp = V.len(this.vel);
    st.maxAlt = Math.max(st.maxAlt, tl); st.maxSpd = Math.max(st.maxSpd, sp); if (!contact) st.maxG = Math.max(st.maxG, gl);
    st.dist += Math.hypot(this.vel[0], this.vel[1]) * dt;
    // uçuş sonu: gövde parçalandı ya da hasarlı uçak yerde durdu
    if (contact && sp < 0.6) this.rest += dt; else this.rest = 0;
    const list = this.damageSummary(), worst = list.length ? list[0].d : 0;
    if (this.dmg.Govde && this.dmg.Govde.broken) { // parçalar savrulsun diye kısa süre daha simüle et
      if (this.endT == null) this.endT = this.time + 0.7;
      if (this.time > this.endT) this.crash("Gövde parçalandı");
    }
    else if (this.rest > 1.0 && worst >= 25) {
      const gone = list.filter((x) => x.broken).map((x) => x.label);
      this.crash(gone.length ? `Kaza — kopan/kırılan: ${gone.join(", ")}` : `Hasarlı iniş — ${list.length} parça hasar aldı`);
    }
    if (gl > 60 || !isFinite(this.pos[2])) this.crash("Yapı dağıldı");
    if (Math.abs(this.pos[0]) > 3000 || Math.abs(this.pos[1]) > 3000) this.crash("Uçuş alanının dışına çıktı");
  };
  Aircraft.prototype.crash = function (why) { if (this.crashed) return; this.crashed = true; this.crashWhy = why; };

  // telemetri
  Aircraft.prototype.telemetry = function () {
    const Rinv = Q.inv(this.q);
    const vB = Q.rot(Rinv, V.sub(this.vel, this.wind(this.pos, this.time)));
    const up = Q.rot(this.q, [0, 0, 1]), fwd = Q.rot(this.q, [1, 0, 0]);
    return {
      airspeed: V.len(vB), groundspeed: Math.hypot(this.vel[0], this.vel[1]), vz: this.vel[2],
      alt: this.pos[2] - this.terrain.h(this.pos[0], this.pos[1]),
      throttle: this.throttle, battery: this.battery, time: this.time,
      roll: Math.atan2(Q.rot(this.q, [0, 1, 0])[2], up[2]) / DEG, pitch: Math.asin(Math.max(-1, Math.min(1, fwd[2]))) / DEG,
      heading: ((Math.atan2(-fwd[1], fwd[0]) / DEG) + 360) % 360,
    };
  };

  // kullanıcı modeli: şablon uçağı ölçekle (açıklık, kütle, itki)
  function scaleDef(tpl, span, mass, twr) {
    const k = span / tpl.span, km = mass / tpl.mass;
    const sv = (p) => p.map((x) => x * k);
    const d = JSON.parse(JSON.stringify(tpl));
    d.span = span; d.mass = mass;
    d.inertia = tpl.inertia.map((x) => x * km * k * k);
    d.surfaces.forEach((s) => { s.root = sv(s.root); s.tip = sv(s.tip); s.chord *= k; });
    d.contacts.forEach((c) => (c.p = sv(c.p)));
    d.engine.pos = sv(d.engine.pos); d.engine.radius *= k;
    d.engine.staticThrust = mass * G * (twr || 0.7);
    d.engine.maxPower = tpl.engine.maxPower * km;
    d.battery.Wh = tpl.battery.Wh * km;
    d.launchSpeed = tpl.launchSpeed * Math.sqrt(km / (k * k));
    d.cam = { chase: tpl.cam.chase * k };
    d.dmgParts = tpl.parts; d.partScale = k;     // hasar sondaları şablonun parçalarından, ölçekli
    return d;
  }

  // ---------- yardımlı uçuş (ArduPilot FBWA benzeri) ----------
  // Çubuk/tuş yatış ve yunuslama AÇISI ister (±45°, -15..+20°); bırakınca uçak kendini düzler.
  // inp: [yatış, yunus, istikamet, gaz] (-1..1) → kumanda yüzeyi komutu
  function assist(ac, inp) {
    const t = ac.telemetry(), w = ac.w, cl = (x) => Math.max(-1, Math.min(1, x));
    const lf = 1 / Math.max(0.55, Math.cos(t.roll * DEG)) - 1;      // yatışta gereken fazladan taşıma
    const rollCmd = inp[0] * 45, pitchCmd = (inp[1] >= 0 ? inp[1] * 20 : inp[1] * 15) + (ac.onGround ? 0 : 9 * lf);
    const p = w[0] / DEG, qUp = -w[1] / DEG;                        // yatış hızı (sağa +), burun yukarı hızı (°/s)
    const ail = cl((rollCmd - t.roll) / 35 - p / 260);
    const bankComp = Math.min(0.45, 0.6 * lf);                       // dönüşte irtifa kaybetmesin
    const elev = cl((pitchCmd - t.pitch) / 22 - qUp / 120 + (ac.onGround ? 0 : bankComp));
    const rud = cl(inp[2] + (ac.onGround ? 0 : 0.15 * ail));          // dönüşte koordine istikamet
    return [ail, elev, rud, inp[3]];
  }

  // ---------- yerleşik otopilot (ArduPilot AUTO mantığı: kalkış → görev noktaları → yaklaşma → iniş) ----------
  // Çıkışı assist()'e giden yatış/yunus/istikamet/gaz isteğidir; iç döngüyü yardımlı uçuş yapar.
  function Autopilot(ac) {
    const T = ac.terrain, d = ac.def, wheels = !!(d.wheels && T.runway);
    const base = wheels ? T.runway : T.launch, hdg0 = (base.heading || 0) / DEG;
    const big = d.mass > 2.5;
    this.ac = ac; this.wheels = wheels; this.base = base; this.hdg0 = hdg0;
    this.Vc = d.launchSpeed * 1.35;                       // seyir hızı (V1 ~20, E1 ~15 m/s)
    this.Vland = d.launchSpeed * (big ? 1.08 : 1.1);
    this.rotate = d.launchSpeed * 0.95;
    this.acc = big ? 35 : 25;                             // nokta kabul yarıçapı
    const R = big ? 1 : 0.75, td = big ? 50 : 45;         // görev ölçeği, piste değme noktası (pist başından)
    const P = (n, e, alt, name) => ({ x: base.x + n * Math.cos(hdg0 * DEG) - e * Math.sin(hdg0 * DEG) * 0, y: base.y - e, alt, name });
    this.wps = [P(130 * R + 60, 0, 40, "Kalkış"), P(320 * R, -170 * R, 50, "WP 1"), P(320 * R, 260 * R, 50, "WP 2"), P(-260 * R, 260 * R, 50, "WP 3"),
      P(-380 * R, 0, 32, "Yaklaşma"), P(-170 * R, 0, 14, "Son yaklaşma"), P(td, 0, 0, "İniş")];
    this.td = this.wps[this.wps.length - 1];
    this.i = 0; this.phase = "Kalkış"; this.done = false;
    const t = ac.telemetry();
    if (!ac.onGround && t.alt > 12) { // havadayken açıldıysa en yakın görev noktasından devam
      let best = 1, bd = 1e9;
      for (let k = 1; k < this.wps.length - 2; k++) { const w = this.wps[k], dd = Math.hypot(w.x - ac.pos[0], w.y - ac.pos[1]); if (dd < bd) { bd = dd; best = k; } }
      this.i = best; this.phase = "Görev";
    }
    this.prev = { x: ac.pos[0], y: ac.pos[1] };
  }
  const wrap = (a) => ((a + 540) % 360) - 180;
  const bearing = (x0, y0, x1, y1) => Math.atan2(-(y1 - y0), x1 - x0) / DEG;     // kuzeyden saat yönü (y batı)
  Autopilot.prototype.status = function () {
    const n = this.wps.length;
    return this.done ? "Görev tamam ✓" : this.phase === "Görev" ? `${this.wps[this.i].name} (${this.i}/${n - 3})` : this.phase;
  };
  Autopilot.prototype.update = function () {
    const ac = this.ac, t = ac.telemetry(), cl = (x, a, b) => Math.max(a, Math.min(b, x));
    let roll = 0, pitch = 0, yaw = 0, thr = 0;
    const W = this.wps[this.i], P0 = this.i === 0 ? { x: this.base.x, y: this.base.y } : this.wps[this.i - 1];
    // hat takibi: önceki noktadan hedefe çizgi, yanal hatayı L1 mesafesiyle düzelt
    const legB = bearing(P0.x, P0.y, W.x, W.y), dn = Math.cos(legB * DEG), de = Math.sin(legB * DEG);
    const pn = ac.pos[0] - P0.x, pe = -(ac.pos[1] - P0.y);
    const cross = dn * pe - de * pn, along = dn * pn + de * pe, legLen = Math.hypot(W.x - P0.x, W.y - P0.y);
    const L1 = Math.max(40, t.groundspeed * 3.5);
    const course = wrap(legB - Math.atan2(cross, L1) / DEG);
    const herr = wrap(course - t.heading);
    const dist = Math.hypot(W.x - ac.pos[0], W.y - ac.pos[1]);
    const altHold = (altT, Vt) => {
      pitch = cl(0.7 * (altT - t.alt) - 2.2 * t.vz, -12, 15);
      thr = cl(0.45 + 0.13 * (Vt - t.airspeed) + 0.025 * pitch, 0, 1);
    };
    if (this.done) { ac.brake = this.wheels; return [0, 0, 0, 0]; }
    if (this.phase === "Kalkış") {
      thr = 1;
      if (ac.onGround && this.wheels) {                      // pist koşusu: istikametle eksende kal, hızlanınca burnu kaldır
        yaw = cl(0.06 * herr - 0.15 * cross, -1, 1);
        pitch = t.airspeed > this.rotate ? 12 : 0;
      } else {
        pitch = t.alt < 8 ? 12 : cl(14 - 0.1 * (t.alt - 8), 8, 14);
        roll = t.alt < 10 ? 0 : cl(1.5 * herr, -20, 20);
      }
      if (t.alt > 32) { this.i = 1; this.phase = "Görev"; }
    } else if (this.phase === "Görev") {
      roll = cl(1.8 * herr, -35, 35);
      altHold(W.alt, this.Vc);
      if (dist < this.acc || along > legLen) {
        this.i++;
        if (this.wps[this.i].name === "Yaklaşma") this.phase = "Yaklaşma";
      }
    } else if (this.phase === "Yaklaşma") {
      roll = cl(1.8 * herr, -30, 30);
      altHold(W.alt, this.Vc * 0.9);
      if (dist < this.acc || along > legLen) { this.i++; if (this.wps[this.i].name === "İniş") this.phase = "İniş"; }
    } else if (this.phase === "İniş") {                      // 4,5° süzülme hattı, iniş hızına yavaşla
      const toTD = Math.max(0, along < legLen ? legLen - along : 0);
      const gs = toTD * Math.tan(4.5 * DEG);
      roll = cl(1.6 * herr, -15, 15);
      altHold(gs, this.Vland);
      if (t.alt < 2.2) this.phase = "Burun kaldırma";
    } else if (this.phase === "Burun kaldırma") {             // flare: gazı kes, burnu hafif kaldır
      roll = cl(1.2 * herr, -6, 6); thr = 0; pitch = this.wheels ? 4 : 6;
      if (ac.onGround) this.phase = "Yerde";
    } else if (this.phase === "Yerde") {
      thr = 0; pitch = 0; yaw = this.wheels ? cl(0.06 * herr - 0.15 * cross, -1, 1) : 0;
      ac.brake = this.wheels && t.groundspeed < 12;
      if (t.groundspeed < 0.6) { this.done = true; this.phase = "Görev tamam ✓"; }
    }
    return [roll / 45, pitch >= 0 ? pitch / 20 : pitch / 15, yaw, thr];
  };

  window.ANKA_SIM = { Aircraft, makeTerrain, V, Q, scaleDef, DEG, ZONES, assist, Autopilot };
})();
