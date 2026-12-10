/* ANKA-SIM — TANITIM GÜNÜ OYUNU
   İki mod: ÖDÜL GÖREVİ (halka parkuru → piste iniş) ve SINIRSIZ (yakıt bitene kadar halka topla, süzülüp in).
   Otopilot yok; uçağı oyuncu uçurur ama yardımlı uçuş hep açık (tuşu bırakınca uçak düzelir).
   Sıralamalar tarayıcıda (localStorage) tutulur; CSV olarak dışa aktarılabilir. Doğrudan açmak için: index.html?oyun */
(function () {
  "use strict";
  const A = window.ANKA_APP; if (!A) return;
  const { scaleDef } = window.ANKA_SIM;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmtT = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  const cl = (x, a, b) => Math.max(a, Math.min(b, x));
  const wrap = (a) => ((a + 540) % 360) - 180;

  // ================= UÇAKLAR: üçü de tekerlekli, pistten kalkar =================
  const tpl = (id) => window.ANKA_MODELS.find((m) => m.id === id);
  const b64f = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Float32Array(u.buffer); };
  const f64b = (f) => { const u = new Uint8Array(f.buffer); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  // V1'in iniş takımını (ana takım, tekerler, burun dikmesi) E1 ölçeğine küçültüp E1 gövdesinin altına tak
  function withGear(t) {
    const v = tpl("V1"), k = t.span / v.span;
    const skid = (m) => Math.min(...m.contacts.filter((c) => c.gear && !c.wheel).map((c) => c.p[2]));
    const dz = skid(t) - skid(v) * k, P = (p) => [p[0] * k, p[1] * k, p[2] * k + dz];
    const d = JSON.parse(JSON.stringify(t));
    for (const n of ["GearMain", "WheelRight", "WheelLeft", "GearNose", "NoseStrut"]) {
      const vp = v.parts.find((p) => p.name === n); if (!vp) continue;
      const f = b64f(vp.pos).slice(); for (let i = 0; i < f.length; i += 3) { const q = P([f[i], f[i + 1], f[i + 2]]); f[i] = q[0]; f[i + 1] = q[1]; f[i + 2] = q[2]; }
      d.parts.push(Object.assign({}, vp, { pos: f64b(f), hinge: vp.hinge ? vp.hinge.map(P) : vp.hinge }));
    }
    v.contacts.filter((c) => c.wheel).forEach((c) => d.contacts.push(Object.assign({}, c, { p: P(c.p), wheel: Object.assign({}, c.wheel, { r: c.wheel.r * k }) })));
    d.wheels = true; d.gearCdA = (v.gearCdA || 0) * k * k;
    return d;
  }
  function gamePlane(o) {
    let t = tpl(o.base); if (!t.wheels) t = withGear(t);
    const span = o.span || t.span, mass = o.mass || t.mass;
    const d = scaleDef(t, span, mass, o.twr);
    d.id = o.id; d.title = o.title; d.info = o.info; d.thumb = t.thumb; d.wheels = true;
    d.meshScale = span / t.span; d.crashV = o.crashV || t.crashV || 6;
    if (o.chord) d.surfaces.forEach((s) => (s.chord *= o.chord));   // daha ince (uzun) kanat
    // oyun için daha çevik: kumanda yüzeyleri daha etkili, atalet daha düşük
    d.surfaces.forEach((s) => { if (s.ctrl && s.ctrl.length) s.maxDeg *= 1.35; });
    d.inertia = d.inertia.map((x) => x * 0.6);
    // tekerlekler 1,7 kat büyük: dikme bağlantısı (teker merkezi) aynı kalır, alt nokta iner → uçak biraz yükselir
    d.contacts.forEach((c) => { if (!c.wheel) return; const r0 = c.wheel.r, r1 = r0 * 1.7; c.wheel = Object.assign({}, c.wheel, { r: r1 }); c.p = [c.p[0], c.p[1], c.p[2] + r0 - r1]; });
    if (o.build) d.customBuild = () => o.build(d);
    return d;
  }

  // ---- kendi şekilleri olan uçaklar (gövde ekseni: x ileri, y sol, z yukarı; metre) ----
  const MAT = (c, o) => new THREE.MeshPhysicalMaterial(Object.assign({ color: c, roughness: 0.38, metalness: 0.05, clearcoat: 0.7, clearcoatRoughness: 0.18, side: THREE.DoubleSide, envMapIntensity: 1.0 }, o));   // cilalı boya
  function kit() {
    const root = new THREE.Group(), anims = [];
    const add = (m, par) => { m.castShadow = true; m.receiveShadow = true; (par || root).add(m); return m; };
    const fus = (xn, L, w, h, col, prof) => {   // döndürülmüş profil: burun xn, boy L, en w, yükseklik h
      const pts = prof.map(([f, r]) => new THREE.Vector2(Math.max(0.0005, r), xn - f * L)).reverse();
      const m = add(new THREE.Mesh(new THREE.LatheGeometry(pts, 40), MAT(col)));
      m.rotation.z = -Math.PI / 2; m.scale.set(w / 2, 1, h / 2); return m;
    };
    const plan = (cr, ct, b, sweep, t, col, sign, x0) => {   // yarım kanat (y yönünde sign)
      const s = new THREE.Shape(); s.moveTo(x0, 0); s.lineTo(x0 - sweep, sign * b); s.lineTo(x0 - sweep - ct, sign * b); s.lineTo(x0 - cr, 0); s.lineTo(x0, 0);
      const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false }); g.translate(0, 0, -t / 2); return new THREE.Mesh(g, MAT(col));
    };
    const wing = (o) => {   // {x, z, cr, ct, b (yarım), sweep, t, dih, col, tipCol, tipF}
      for (const sg of [1, -1]) {
        const grp = new THREE.Group(); grp.position.set(0, 0, o.z); grp.rotation.x = sg * (o.dih || 0) * Math.PI / 180; root.add(grp);
        const f = o.tipCol ? 1 - o.tipF : 1, cm = o.cr + (o.ct - o.cr) * f, sm = o.sweep * f;
        add(plan(o.cr, cm, o.b * f, sm, o.t, o.col, sg, o.x), grp);
        if (o.tipCol) { const tp = add(plan(cm, o.ct, o.b * (1 - f), o.sweep - sm, o.t, o.tipCol, sg, o.x - sm), grp); tp.position.y = sg * o.b * f; }
      }
    };
    const fin = (o) => {   // dikey kuyruk {x, z, cr, ct, h, sweep, t, col}
      const s = new THREE.Shape(); s.moveTo(o.x, 0); s.lineTo(o.x - o.sweep, o.h); s.lineTo(o.x - o.sweep - o.ct, o.h); s.lineTo(o.x - o.cr, 0); s.lineTo(o.x, 0);
      const g = new THREE.ExtrudeGeometry(s, { depth: o.t, bevelEnabled: false }); g.translate(0, 0, -o.t / 2);
      const m = add(new THREE.Mesh(g, MAT(o.col))); m.rotation.x = Math.PI / 2; m.position.z = o.z; return m;
    };
    const rod = (a, b, r, col) => {
      const A3 = new THREE.Vector3(...a), B3 = new THREE.Vector3(...b), L = A3.distanceTo(B3);
      const m = add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, L, 6), MAT(col)));
      m.position.copy(A3).add(B3).multiplyScalar(0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B3.clone().sub(A3).normalize()); return m;
    };
    const prop = (x, z, D, col, y = 0) => {
      const pv = new THREE.Group(); pv.position.set(x, y, z); root.add(pv);
      add(new THREE.Mesh(new THREE.BoxGeometry(0.012, D, D * 0.09), MAT(col)), pv);
      const sp = add(new THREE.Mesh(new THREE.ConeGeometry(D * 0.11, D * 0.22, 12), MAT("#d9dde2", { metalness: 0.4 })), pv); sp.rotation.z = -Math.PI / 2; sp.position.x = D * 0.1;
      anims.push({ pivot: pv, axis: new THREE.Vector3(1, 0, 0), prop: true, ang: 0, name: "Propeller" });
    };
    const gear = (def, top, col) => {   // fizikteki teker noktalarına teker + dikme
      def.contacts.filter((c) => c.wheel).forEach((c) => {
        const r = c.wheel.r, cen = [c.p[0], c.p[1], c.p[2] + r], nose = Math.abs(c.p[1]) < 1e-3;
        rod([cen[0], cen[1] * (nose ? 1 : 0.35), top(cen[0])], [cen[0], cen[1], cen[2]], Math.max(0.006, r * 0.18), col);
        const pv = new THREE.Group(); pv.position.set(...cen); root.add(pv);
        const w = add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, r * 0.6, 20), MAT("#1b1c1f", { roughness: 0.85, clearcoat: 0 })), pv);   // silindir ekseni y = aks (sol-sağ)
        const hub = add(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.5, r * 0.5, r * 0.66, 14), MAT("#c9ced4", { metalness: 0.5 })), pv);
        anims.push({ pivot: pv, axis: new THREE.Vector3(0, 1, 0), ang: 0, name: nose ? "WheelNose" : c.p[1] > 0 ? "WheelLeft" : "WheelRight" });
      });
    };
    const canopy = (x, z, l, w, h) => { const m = add(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), MAT("#16202b", { roughness: 0.08, metalness: 0.3, clearcoat: 1 }))); m.scale.set(l / 2, w / 2, h / 2); m.position.set(x, 0, z); };
    return { root, anims, add, fus, wing, fin, rod, prop, gear, canopy, parts: {} };
  }
  const profTrainer = [[0, 0.35], [0.05, 0.8], [0.18, 1], [0.45, 0.95], [0.8, 0.45], [1, 0.25]];
  function atmaca(def) {   // yüksek kanatlı eğitim uçağı, dikmeli kanat, klasik kuyruk
    const b = def.span / 2, K = kit(), L = def.span * 0.74, xn = L * 0.33, w = 0.14, h = 0.17;
    K.fus(xn, L, w, h, "#f3f3f1", profTrainer);
    K.wing({ x: 0.16, z: h * 0.5, cr: 0.27, ct: 0.22, b, sweep: 0.02, t: 0.022, dih: 2, col: "#1f5fbf", tipCol: "#c8102e", tipF: 0.18 });
    for (const s of [1, -1]) K.rod([0.04, s * b * 0.45, h * 0.48], [0.02, s * w * 0.45, -h * 0.35], 0.006, "#c9ced4");
    const xt = xn - L;
    K.wing({ x: xt + 0.2, z: 0.01, cr: 0.16, ct: 0.12, b: b * 0.34, sweep: 0.03, t: 0.012, col: "#1f5fbf" });
    K.fin({ x: xt + 0.2, z: 0.02, cr: 0.19, ct: 0.1, h: 0.22, sweep: 0.09, t: 0.012, col: "#c8102e" });
    K.canopy(xn - 0.3, h * 0.38, 0.28, w * 0.85, 0.12);
    K.prop(xn + 0.01, 0, 0.3, "#2a2d33");
    K.gear(def, () => -h * 0.42, "#b5bcc4");
    return K;
  }
  function simsek(def) {   // alçak kanatlı yarışçı, sivri burun, okvari kanat
    const b = def.span / 2, K = kit(), L = def.span * 0.82, xn = L * 0.38, w = 0.11, h = 0.12;
    K.fus(xn, L, w, h, "#ffc21a", [[0, 0.25], [0.12, 0.85], [0.3, 1], [0.5, 0.85], [0.85, 0.35], [1, 0.2]]);
    K.wing({ x: 0.2, z: -h * 0.32, cr: 0.3, ct: 0.11, b, sweep: 0.14, t: 0.022, dih: 6, col: "#ffc21a", tipCol: "#15171b", tipF: 0.22 });
    const xt = xn - L;
    K.wing({ x: xt + 0.17, z: 0, cr: 0.15, ct: 0.07, b: b * 0.4, sweep: 0.07, t: 0.012, col: "#15171b" });
    K.fin({ x: xt + 0.2, z: 0.02, cr: 0.2, ct: 0.07, h: 0.17, sweep: 0.13, t: 0.012, col: "#15171b" });
    K.canopy(xn - 0.32, h * 0.42, 0.3, w * 0.8, 0.1);
    const st = K.add(new THREE.Mesh(new THREE.BoxGeometry(L * 0.7, 0.004, 0.02), MAT("#15171b"))); st.position.set(xn - L * 0.45, 0, h * 0.5);
    K.prop(xn + 0.01, 0, 0.24, "#15171b");
    K.gear(def, () => -h * 0.3, "#15171b");
    return K;
  }
  function kartal(def) {   // çift motorlu, omuz kanatlı, klasik kuyruk
    const b = def.span / 2, K = kit(), L = def.span * 0.7, xn = L * 0.34, w = 0.17, h = 0.19, ny = b * 0.36;
    K.fus(xn, L, w, h, "#3f4d5c", [[0, 0.45], [0.06, 0.85], [0.2, 1], [0.5, 0.92], [0.82, 0.4], [1, 0.22]]);
    K.wing({ x: 0.2, z: h * 0.32, cr: 0.33, ct: 0.19, b, sweep: 0.05, t: 0.026, dih: 3, col: "#3f4d5c", tipCol: "#f2b705", tipF: 0.12 });
    for (const sg of [1, -1]) {   // motor nacelleri
      const n = K.fus(0.36, 0.46, 0.1, 0.1, "#2c3540", [[0, 0.55], [0.12, 1], [0.6, 0.95], [1, 0.3]]); n.position.y = sg * ny; n.position.z = h * 0.22;
      K.prop(0.37, h * 0.22, 0.26, "#15171b", sg * ny);
    }
    const xt = xn - L;
    K.wing({ x: xt + 0.26, z: 0.03, cr: 0.2, ct: 0.13, b: b * 0.38, sweep: 0.05, t: 0.014, dih: 6, col: "#3f4d5c", tipCol: "#f2b705", tipF: 0.2 });
    K.fin({ x: xt + 0.3, z: 0.05, cr: 0.26, ct: 0.12, h: 0.27, sweep: 0.14, t: 0.014, col: "#f2b705" });
    K.canopy(xn - 0.24, h * 0.42, 0.34, w * 0.8, 0.13);
    const st = K.add(new THREE.Mesh(new THREE.BoxGeometry(L * 0.8, 0.004, 0.025), MAT("#f2b705"))); st.position.set(xn - L * 0.5, w * 0.5, 0); st.rotation.x = Math.PI / 2;
    const st2 = st.clone(); st2.position.y = -w * 0.5; K.root.add(st2);
    K.gear(def, () => -h * 0.4, "#9aa3ad");
    return K;
  }
  function albatros(def) {   // planör: çok uzun ince kanat, ince kuyruk borusu, T-kuyruk
    const b = def.span / 2, K = kit(), L = def.span * 0.5, xn = L * 0.34, w = 0.1, h = 0.13;
    K.fus(xn, L, w, h, "#f6f6f6", [[0, 0.3], [0.08, 0.85], [0.2, 1], [0.38, 0.7], [0.55, 0.3], [1, 0.18]]);
    K.wing({ x: 0.08, z: h * 0.35, cr: 0.19, ct: 0.08, b, sweep: 0.07, t: 0.016, dih: 4, col: "#f6f6f6", tipCol: "#ff7a00", tipF: 0.14 });
    const xt = xn - L;
    const vt = K.fin({ x: xt + 0.17, z: 0, cr: 0.17, ct: 0.11, h: 0.24, sweep: 0.08, t: 0.01, col: "#ff7a00" });
    K.wing({ x: xt + 0.11, z: 0.24, cr: 0.11, ct: 0.07, b: b * 0.2, sweep: 0.03, t: 0.01, col: "#f6f6f6" });
    K.canopy(xn - 0.22, h * 0.4, 0.34, w * 0.8, 0.1);
    K.prop(xn + 0.01, 0, 0.26, "#2a2d33");
    K.gear(def, () => -h * 0.4, "#9aa3ad");
    return K;
  }
  const PLANES = [
    { id: "G-A", base: "E1", title: "Atmaca", span: 1.8, mass: 1.5, twr: 0.75, crashV: 7.5, build: atmaca,
      info: "Yüksek kanatlı eğitim uçağı. Tuşu bırakınca kendini toplar, yavaş ve sakin uçar.",
      stats: { "Hız": 2, "Çeviklik": 2, "Süzülme": 4, "Dayanıklılık": 5 }, spec: "Kanat 1,8 m · 1,5 kg · burunda pervane" },
    { id: "G-S", base: "E1", title: "Şimşek", span: 1.25, mass: 1.35, twr: 1.2, crashV: 5, build: simsek,
      info: "Alçak kanatlı yarış uçağı. Çok hızlı ve çabuk döner, ama hızlı iner ve kolay kırılır.",
      stats: { "Hız": 5, "Çeviklik": 5, "Süzülme": 1, "Dayanıklılık": 2 }, spec: "Kanat 1,25 m · 1,35 kg · güçlü motor" },
    { id: "G-L", base: "E1", title: "Albatros", span: 2.6, mass: 1.9, twr: 0.55, crashV: 6, chord: 0.75, build: albatros,
      info: "Motorlu planör. Motoru zayıf, geç döner, ama gazı kesince çok uzağa süzülür.",
      stats: { "Hız": 1, "Çeviklik": 1, "Süzülme": 5, "Dayanıklılık": 3 }, spec: "Kanat 2,6 m · 1,9 kg · T-kuyruk" },
    { id: "G-V", base: "V1", title: "Kartal", twr: 0.7, build: kartal,   // uçuş ayarları eski 4. uçakla aynı
      info: "Çift motorlu ağır uçak. Geç hızlanır ama havada çok kararlıdır.",
      stats: { "Hız": 4, "Çeviklik": 3, "Süzülme": 3, "Dayanıklılık": 4 }, spec: "Kanat 2,2 m · 5,3 kg · çift motor" },
  ];
  PLANES.forEach((p) => { p.def = gamePlane(p); A.MODELS.push(p.def); });
  // kendi şekli olan uçaklar için kart resmi (bir kez, ekran dışında çizilir)
  (function thumbs() {
    try {
      const W = 480, H = 260, r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      r.setSize(W, H); r.outputEncoding = THREE.sRGBEncoding; r.toneMapping = THREE.ACESFilmicToneMapping; r.setClearColor(0x1a2029);
      const sc = new THREE.Scene(); sc.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.0));
      const dl = new THREE.DirectionalLight(0xffffff, 1.3); dl.position.set(3, 5, 4); sc.add(dl);
      const qM = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1));
      for (const p of PLANES) {
        if (!p.build) continue;
        const m = p.def.customBuild(), holder = new THREE.Group(); holder.add(m.root); m.root.quaternion.copy(qM); sc.add(holder);
        const s = p.def.span, cam = new THREE.PerspectiveCamera(30, W / H, 0.01, 50);
        cam.position.set(-s * 1.05, s * 0.55, -s * 1.25); cam.lookAt(0, -s * 0.04, 0);
        r.render(sc, cam); p.def.thumb = r.domElement.toDataURL("image/png"); sc.remove(holder);
      }
      r.dispose(); r.forceContextLoss && r.forceContextLoss();
    } catch (e) { console.warn("kart resmi çizilemedi", e); }
  })();

  // ================= PARKUR =================
  // dünya: x kuzey, y batı (doğu = −y), z yukarı. Pist: x −60…120, y ≈ −8, kuzeye bakar.
  const R_RING = 6.5;
  const COURSE = [
    { x: 230, y: -8, alt: 22, name: "Kalkış kapısı" },
    { x: 360, y: -140, alt: 32 },
    { x: 250, y: -290, alt: 44 },
    { x: 40, y: -310, alt: 12, name: "Alçak geçiş" },
    { x: -170, y: -230, alt: 38 },
    { x: -300, y: -110, alt: 26 },
    { x: -260, y: -10, alt: 18, name: "Son yaklaşma" },
    { x: -150, y: -8, alt: 10, name: "Pist hizası" },
  ];
  // engeller: kule = dikey silindir (x, y, r, h), balon = küre (x, y, alt, r), pankart = iki direk arası bez (alçak geçişin üstü)
  const OBST_GOREV = [
    { k: "kule", x: 296, y: -72, r: 1.6, h: 55 },            // 1→2 hattının tam ortasında
    { k: "balon", x: 305, y: -212, alt: 38, r: 6 },          // 2→3
    { k: "balon", x: 150, y: -310, alt: 26, r: 6 },          // 3→4 alçalırken
    { k: "pankart", x: 40, y: -310, alt: 12, w: 24, top: 25 },  // alçak geçişin üstünde
    { k: "kule", x: -62, y: -272, r: 1.6, h: 60 },           // 4→5
    { k: "kule", x: -75, y: -248, r: 1.6, h: 60 },
    { k: "balon", x: -236, y: -172, alt: 32, r: 6 },         // 5→6
    { k: "kule", x: 120, y: 90, r: 1.6, h: 45 }, { k: "kule", x: -120, y: 140, r: 1.6, h: 45 },
  ];
  const RUNWAY = { x0: -62, x1: 122, y: -8, hw: 8 };
  const onRunway = (p) => p[0] > RUNWAY.x0 && p[0] < RUNWAY.x1 && Math.abs(p[1] - RUNWAY.y) < RUNWAY.hw;
  const GOREV_SURE = 240;              // sn, sıra beklemesin diye üst sınır
  const YAKIT0 = 300, YAKIT_HALKA = 0, YAKIT_MAX = 300, HALKA_OMUR = 30;
  const RUZGAR = { windSpeed: 1.5, windDir: 0, turb: 0.08 };   // pist yönünden, yandan itmesin

  // ================= ARAYÜZ (enjekte) =================
  const css = document.createElement("style");
  css.textContent = `
  #oyun .wrap { max-width:1240px; }
  .glay { display:grid; grid-template-columns:minmax(0,1.45fr) minmax(0,1fr); gap:34px; align-items:start; }
  .glab { font-size:12px; letter-spacing:3px; color:var(--mut); font-weight:700; margin:26px 0 10px; display:flex; align-items:center; gap:12px; }
  .glab::after { content:""; flex:1; height:1px; background:var(--line); }
  .glab:first-child { margin-top:0; }
  #gName { font-size:20px; padding:11px 14px; width:100%; max-width:440px; border-radius:6px; background:#0d1014; }
  #gName:focus { outline:none; border-color:var(--red); }
  #gName.err { border-color:var(--red); }
  .gerr { color:#ff8a8a; font-size:13px; margin-top:6px; min-height:16px; }
  .gplanes { display:grid; grid-template-columns:repeat(2,1fr); gap:12px; }
  .gpl { background:#141820; border:1px solid var(--line); border-radius:8px; padding:0; cursor:pointer; text-align:left; color:var(--txt); font:inherit; overflow:hidden; display:grid; grid-template-columns:170px 1fr; }
  .gpl:hover { border-color:rgba(255,255,255,.3); }
  .gpl.sel { border-color:var(--red); box-shadow:inset 3px 0 0 var(--red); }
  .gpl img { display:block; width:170px; height:100%; min-height:150px; object-fit:cover; background:#1a2029; }
  .gpl .tx { padding:10px 14px 12px; }
  .gpl h3 { margin:0; font-size:18px; }
  .gpl .spec { color:var(--mut); font-size:12px; margin-top:2px; }
  .gpl p { margin:6px 0 8px; color:#cfd5dc; font-size:13px; line-height:1.4; }
  .stt { display:grid; grid-template-columns:84px 1fr; gap:3px 8px; align-items:center; font-size:12px; color:var(--mut); }
  .bars { display:flex; gap:3px; }
  .bars i { flex:1; max-width:22px; height:6px; background:#2a313b; }
  .bars i.on { background:#e8edf2; }
  .gpl.sel .bars i.on { background:var(--red); }
  .gmodes { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
  .gmode { background:#141820; border:1px solid var(--line); border-radius:8px; padding:16px 18px 18px; cursor:pointer; text-align:left; color:var(--txt); font:inherit; display:flex; flex-direction:column; }
  .gmode:hover { border-color:var(--red); }
  .gmode h3 { margin:0; font-size:22px; font-weight:800; letter-spacing:.5px; }
  .gmode .sub { color:var(--mut); font-size:13px; margin:3px 0 12px; }
  .gmode ol { margin:0 0 16px; padding-left:18px; color:#cfd5dc; font-size:14px; line-height:1.6; flex:1; }
  .gmode .go { align-self:flex-start; background:var(--red); color:#fff; font-weight:700; font-size:14px; letter-spacing:1px; padding:9px 20px; border-radius:6px; }
  .keys { margin-top:22px; color:var(--mut); font-size:13px; line-height:1.9; }
  .board { background:#11151b; border:1px solid var(--line); border-radius:8px; position:sticky; top:20px; }
  .board .tabs { display:flex; border-bottom:1px solid var(--line); }
  .board .tabs button { flex:1; background:none; border:0; color:var(--mut); font:700 13px "Segoe UI"; letter-spacing:2px; padding:14px 0 12px; cursor:pointer; border-bottom:2px solid transparent; margin-bottom:-1px; }
  .board .tabs button.on { color:#fff; border-bottom-color:var(--red); }
  .board .bd { padding:6px 16px 10px; min-height:420px; }
  .board table { width:100%; border-collapse:collapse; font-size:15px; font-variant-numeric:tabular-nums; }
  .board td { padding:9px 4px; border-bottom:1px solid rgba(255,255,255,.05); }
  .board td.r { width:30px; color:var(--mut); font-weight:700; }
  .board td.n { font-weight:600; }
  .board td.m { color:var(--mut); font-size:12px; white-space:nowrap; }
  .board td.s { text-align:right; font-weight:800; color:#fff; width:70px; }
  .board tr.first td.r, .board tr.first td.s { color:var(--red); }
  .board tr.me td { background:rgba(200,16,46,.14); }
  .board .od { font-size:10px; letter-spacing:1px; color:var(--red); border:1px solid var(--red); border-radius:3px; padding:0 4px; margin-left:6px; vertical-align:2px; font-weight:700; }
  .board .empty { color:var(--mut); font-size:14px; padding:22px 4px; }
  .board .ft { display:flex; justify-content:space-between; padding:10px 16px; border-top:1px solid var(--line); }
  .board .ft button { background:none; border:0; color:var(--mut); font:12px "Segoe UI"; cursor:pointer; padding:2px 0; }
  .board .ft button:hover { color:#fff; text-decoration:underline; }
  #hud.game #dmgbox, #hud.game #sticks { display:none !important; }
  #gHud { left:50%; top:60px; transform:translateX(-50%); display:none; align-items:flex-end; gap:26px; padding:8px 20px 10px; border-radius:8px; font-variant-numeric:tabular-nums; }
  #gHud .k { font-size:10px; letter-spacing:2px; color:var(--mut); display:block; margin-bottom:1px; }
  #gHud b { font:800 24px "Segoe UI"; color:#fff; }
  #gHud .combo { color:var(--red); }
  #gFuel { width:140px; height:8px; background:rgba(255,255,255,.1); margin-top:8px; }
  #gFuel i { display:block; height:100%; background:#e8edf2; transition:width .2s; }
  #gNav { left:50%; top:130px; transform:translateX(-50%); display:none; align-items:center; gap:10px; padding:6px 14px; border-radius:8px; font-size:14px; color:#dfe4ea; }
  #gArrow { width:30px; height:30px; }
  #gPop { position:fixed; left:50%; top:30%; transform:translate(-50%,-50%); font:800 38px "Segoe UI"; color:#fff; text-shadow:0 2px 10px rgba(0,0,0,.55); pointer-events:none; opacity:0; z-index:6; white-space:nowrap; font-variant-numeric:tabular-nums; }
  #oyunSon { background:rgba(8,10,13,.88); z-index:30; }
  #oyunSon .box { max-width:560px; margin:9vh auto; background:#12161c; border:1px solid var(--line); border-top:3px solid var(--red); border-radius:6px; padding:26px 30px 24px; }
  #oyunSon .lbl { font-size:12px; letter-spacing:3px; color:var(--mut); font-weight:700; }
  #oyunSon h1 { margin:4px 0 0; font-size:28px; font-weight:800; }
  #oyunSon .sc { font:800 64px "Segoe UI"; color:#fff; margin:14px 0 0; line-height:1; font-variant-numeric:tabular-nums; }
  #oyunSon .rank { color:var(--mut); font-size:15px; margin:8px 0 16px; }
  #oyunSon .rank b { color:#fff; }
  #oyunSon .prize { border:1px solid var(--red); background:rgba(200,16,46,.12); border-radius:6px; padding:12px 14px; margin:0 0 16px; font-size:15px; line-height:1.5; }
  #oyunSon .prize b { display:block; font-size:18px; color:#fff; letter-spacing:.5px; }
  #oyunSon .fail { border-left:3px solid #8a939e; padding:4px 12px; margin:0 0 16px; color:#cfd5dc; font-size:15px; }
  #oyunSon table { width:100%; border-collapse:collapse; margin:0 0 20px; font-size:14px; font-variant-numeric:tabular-nums; }
  #oyunSon td { padding:7px 0; border-bottom:1px solid rgba(255,255,255,.06); color:#cfd5dc; }
  #oyunSon td:last-child { text-align:right; font-weight:700; color:#fff; }
  #oyunSon .acts { display:flex; gap:10px; }
  #oyunSon .btn, #oyun .btn { border-radius:6px; }
  @media (max-width:980px) { .glay, .gplanes, .gmodes { grid-template-columns:1fr; } .board { position:static; } }
  /* --- sade arayüz: Bahnschrift, düz renkler, köşesiz --- */
  #oyun, #oyunSon, #hud.game, .brand, #splash { --f:Bahnschrift,"DIN Alternate","Segoe UI",sans-serif; --fc:"Bahnschrift SemiBold Condensed",Bahnschrift,"Arial Narrow",sans-serif; }
  #oyun { background:#111315; font-family:var(--f); }
  #oyun .wrap { padding-top:0; }
  #oyun .top { margin:0 0 30px; padding:22px 0 16px; border-bottom:4px solid var(--red); }
  #oyun .sig .sep { display:none; }
  #oyun .sig img { height:46px; }
  #oyun .top h1 { font-family:var(--fc); font-size:44px; font-weight:700; letter-spacing:0; line-height:1; }
  .glay { grid-template-columns:minmax(0,1fr) 340px; gap:40px; }
  .glab { font:600 22px var(--fc); letter-spacing:0; color:#fff; margin:34px 0 12px; gap:10px; }
  .glab::after { display:none; }
  .glab em { font-style:normal; color:var(--red); font-size:30px; line-height:1; }
  #gName { font:400 26px var(--f); background:transparent; border:0; border-bottom:2px solid #3a3f46; border-radius:0; padding:6px 2px; max-width:480px; }
  #gName:focus, #gName.err { border-bottom-color:var(--red); }
  .gplanes { grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; }
  @media (max-width:1250px) { .gplanes { grid-template-columns:repeat(2,minmax(0,1fr)); } }
  .gpl { display:block; background:#1b1e22; border:0; border-radius:0; outline:2px solid transparent; outline-offset:-2px; }
  .gpl:hover { outline-color:#4a5058; }
  .gpl.sel { outline-color:#fff; box-shadow:none; }
  .gpl img { width:100%; height:118px; min-height:0; background:#23272c; }
  .gpl .tx { padding:10px 12px 12px; }
  .gpl h3 { font:600 24px var(--fc); display:flex; justify-content:space-between; align-items:center; }
  .gpl.sel h3::after { content:"Seçili"; font:600 12px var(--f); background:var(--red); color:#fff; padding:2px 6px; }
  .gpl .spec { min-height:30px; }
  .gpl p { font-size:13px; color:#b9bec5; min-height:54px; }
  .stt { grid-template-columns:1fr auto; gap:2px 10px; font-size:13px; color:#8d939b; border-top:1px solid #2c3036; padding-top:8px; }
  .bars { gap:2px; }
  .bars i { width:10px; height:10px; max-width:none; flex:none; background:#30353b; border-radius:0; }
  .bars i.on, .gpl.sel .bars i.on { background:#d9d4c7; }
  .gmodes { gap:10px; }
  .gmode { border:0; border-radius:0; padding:18px 20px 18px; }
  .gmode[data-mode=gorev] { background:var(--red); }
  .gmode[data-mode=sinirsiz] { background:#e6e1d4; color:#16181b; }
  .gmode:hover { filter:brightness(1.08); border:0; }
  .gmode h3 { font:700 34px var(--fc); letter-spacing:0; }
  .gmode .sub { color:inherit; opacity:.8; font-size:15px; }
  .gmode ol { color:inherit; opacity:.92; }
  .gmode .go { background:none; padding:0; border-radius:0; color:inherit; font:600 20px var(--fc); letter-spacing:0; border-bottom:2px solid currentColor; }
  .keys { color:#8d939b; }
  #oyun kbd { border-radius:2px; background:#1b1e22; font-family:var(--f); }
  #gPad { margin-top:12px; padding:8px 16px; font:600 15px var(--f); border-radius:0; }
  #gPadT { margin-left:10px; color:#d9d4c7; }
  #settings { --f:Bahnschrift,"Segoe UI",sans-serif; background:#111315; font-family:var(--f); }
  #settings .top { border-bottom:4px solid var(--red); padding-bottom:14px; }
  #settings .top h1 { font-family:"Bahnschrift SemiBold Condensed",Bahnschrift,sans-serif; font-weight:700; letter-spacing:0; }
  #settings .btn, #settings .hbox, #settings .stk, #settings select, #settings kbd { border-radius:0; }
  #settings .btn { font-family:var(--f); }
  .board { background:transparent; border:0; border-radius:0; border-top:4px solid #fff; top:24px; }
  .board .tabs { align-items:baseline; gap:16px; border-bottom:1px solid #2c3036; padding:12px 0 0; }
  .board .tabs h4 { margin:0 auto 0 0; font:700 28px var(--fc); color:#fff; }
  .board .tabs button { flex:none; font:600 16px var(--f); letter-spacing:0; padding:0 0 10px; }
  .board .bd { padding:4px 0 10px; }
  .board td { padding:10px 4px; border-bottom:1px solid #22262b; }
  .board td.r { font:700 20px var(--fc); width:34px; }
  .board td.s { font:700 20px var(--fc); }
  .board .ft { padding:10px 0; border-top:0; }
  #oyunSon .box { border:0; border-radius:0; border-top:6px solid var(--red); background:#15171a; font-family:var(--f); }
  #oyunSon .lbl { letter-spacing:0; font-size:15px; }
  #oyunSon h1 { font:700 34px var(--fc); }
  #oyunSon .sc { font:700 80px var(--fc); }
  #oyunSon .prize, #oyunSon .btn, #oyun .btn { border-radius:0; }
  #oyunSon .btn { font-family:var(--f); }
  #hud.game .hbox { border-radius:3px; background:rgba(12,13,15,.8); border:0; font-family:var(--f); }
  #hud.game #tele b, #gHud b { font-family:var(--fc); font-weight:700; }
  #gHud .k { letter-spacing:0; font-size:12px; }
  .brand { background:none; padding:0; font-family:var(--f); font-size:13px; }
  #splash .anka { filter:none; }
  #splash.bgmenu, #splash { background:#111315; }
  #splash .logo { font-family:var(--fc); letter-spacing:0; }
  #splash .sub { letter-spacing:1px; text-transform:none; font-family:var(--f); }
  #splash .bar { border-radius:0; height:3px; }
  @media (max-width:980px) { .glay { grid-template-columns:1fr; } }`;
  document.head.appendChild(css);

  const scr = document.createElement("div"); scr.id = "oyun"; scr.className = "screen bgmenu";
  scr.innerHTML = `<div class="wrap">
    <div class="top"><div class="sig"><img src="assets/anka_beyaz.png" alt="ANKA-HUT"><div class="sep"></div><h1>ANKA<span>-SIM</span></h1></div>
      <button class="btn ghost back" id="gBack">Simülatöre dön</button></div>
    <div class="glay"><div>
      <div class="glab"><em>1</em>Pilot adı</div>
      <input type="text" id="gName" maxlength="18" placeholder="Adın ve soyadın" autocomplete="off"><div class="gerr" id="gErr"></div>
      <div class="glab"><em>2</em>Uçağını seç</div>
      <div class="gplanes" id="gPlanes"></div>
      <div class="glab"><em>3</em>Modu seç ve uç</div>
      <div class="gmodes">
        <button class="gmode" data-mode="gorev"><h3>Görev</h3><div class="sub">Tamamlayan ödül alır</div>
          <ol><li>Pistten kalk, 8 halkadan sırayla geç</li><li>Kule, balon ve pankartlara çarpma</li><li>Piste in ve dur, 4 dakikan var</li><li>Uçağı parçalamadan bitirirsen ödül senin</li></ol><span class="go">Başla →</span></button>
        <button class="gmode" data-mode="sinirsiz"><h3>Sınırsız</h3><div class="sub">Günün en yüksek skoru ödül alır</div>
          <ol><li>5 dakikan var: kaç halka geçersen o kadar puan. Art arda geçtikçe çarpan artar (en fazla ×5)</li><li>5. halkadan sonra işler zorlaşır: kapılar, dönen pervaneler, delikli duvarlar, oynayan balonlar</li><li>Süre bitince motor durur, süzülüp in: pistte ×2, başka yerde ×1,5</li><li>Düşersen puanın kalır, çarpan almazsın</li></ol><span class="go">Başla →</span></button>
      </div>
      <div class="keys"><kbd>W</kbd> <kbd>S</kbd> gaz &nbsp; <kbd>←</kbd> <kbd>→</kbd> dönüş &nbsp; <kbd>↑</kbd> <kbd>↓</kbd> burun &nbsp; <kbd>A</kbd> <kbd>D</kbd> yerde yön &nbsp; <kbd>C</kbd> kamera &nbsp; <kbd>Boşluk</kbd> baştan &nbsp; <kbd>Esc</kbd> duraklat<br><b>Oyun kolu (PS / Xbox):</b> sol çubuk yön, R2 gaz ver, L2 gaz azalt, Options duraklat. Takınca çalışır.<br>Tuşu bırakınca kanatlar yavaşça düzelir; takla ve spin serbest.<br><button class="btn ghost" id="gPad">Kumanda ayarları</button> <span id="gPadT"></span></div>
    </div>
    <div class="board"><div class="tabs"><h4>Sıralama</h4><button data-lb="gorev" class="on">Görev</button><button data-lb="sinirsiz">Sınırsız</button></div>
      <div class="bd" id="lbBody"></div>
      <div class="ft"><button id="gCsv">Listeyi indir (CSV)</button><button id="gReset">Listeyi sıfırla</button></div></div>
    </div>
  </div>`;
  document.body.appendChild(scr);

  const end = document.createElement("div"); end.id = "oyunSon"; end.className = "screen";
  end.innerHTML = `<div class="box"><div class="lbl" id="eL"></div><h1 id="eT"></h1><div class="sc" id="eS"></div><div class="rank" id="eR"></div><div id="eP"></div>
    <table id="eB"></table><div class="acts"><button class="btn" id="eAgain">Tekrar oyna</button><button class="btn ghost" id="eNew">Sıradaki oyuncu</button></div></div>`;
  document.body.appendChild(end);

  const hud = $("hud");
  hud.insertAdjacentHTML("beforeend", `<div class="hbox" id="gHud"></div>
    <div class="hbox" id="gNav"><svg id="gArrow" viewBox="0 0 40 40"><path d="M20 4 L32 32 L20 25 L8 32 Z" fill="#ffd23f"/></svg><span id="gNavT"></span></div>`);
  const pop = document.createElement("div"); pop.id = "gPop"; document.body.appendChild(pop);

  // ana menüye kart
  const card = document.createElement("button"); card.className = "card";
  card.innerHTML = `<img src="${(tpl("V1") || {}).thumb || ""}"><div><h3>Tanıtım günü oyunu</h3><p>Görev ve sınırsız mod, üç uçak, sıralama listesi.</p></div>`;
  card.onclick = () => open();
  const mainGrid = $("scenarios"); mainGrid.parentNode.insertBefore(card, mainGrid); card.style.marginBottom = "18px"; card.style.width = "100%";

  // ================= SIRALAMA =================
  const LB = { gorev: "lb.gorev", sinirsiz: "lb.sinirsiz" };
  const lbGet = (m) => A.store.get(LB[m], []);
  const lbSort = (a, b) => b.score - a.score || a.t - b.t;
  let lbTab = "gorev", lbMe = null;
  function lbDraw(me, tab) {
    if (me !== undefined) lbMe = me; if (tab) lbTab = tab;
    scr.querySelectorAll("[data-lb]").forEach((b) => b.classList.toggle("on", b.dataset.lb === lbTab));
    const l = lbGet(lbTab), el = $("lbBody");
    if (!l.length) { el.innerHTML = `<div class="empty">Henüz kimse uçmadı.</div>`; return; }
    el.innerHTML = `<table>${l.slice(0, 12).map((e, i) => `<tr class="${i === 0 ? "first" : ""} ${lbMe && e.id === lbMe ? "me" : ""}"><td class="r">${i + 1}</td>
      <td class="n">${esc(e.name)}${e.odul ? '<span class="od">ÖDÜL</span>' : ""}</td><td class="m">${esc(e.plane)} · ${fmtT(e.t)}</td><td class="s">${e.score}</td></tr>`).join("")}</table>`;
  }
  scr.querySelectorAll("[data-lb]").forEach((b) => (b.onclick = () => lbDraw(undefined, b.dataset.lb)));
  $("gCsv").onclick = () => {
    const rows = [["Mod", "Sıra", "Ad", "Uçak", "Skor", "Süre (sn)", "Ödül", "Tarih"]];
    for (const m of ["gorev", "sinirsiz"]) lbGet(m).forEach((e, i) => rows.push([m === "gorev" ? "Ödül görevi" : "Sınırsız", i + 1, e.name, e.plane, e.score, Math.round(e.t), e.odul ? "EVET" : "", new Date(e.date).toLocaleString("tr-TR")]));
    const csv = "﻿" + rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "anka_sim_siralama.csv"; a.click();
  };
  $("gReset").onclick = () => { if (confirm("İki sıralama tablosu da silinsin mi? (Önce CSV indirmen önerilir)")) { A.store.set(LB.gorev, []); A.store.set(LB.sinirsiz, []); lbDraw(); } };

  // ================= MENÜ =================
  let planeSel = PLANES[0].id;
  function drawPlanes() {
    $("gPlanes").innerHTML = PLANES.map((p) => `<button class="gpl ${p.id === planeSel ? "sel" : ""}" data-p="${p.id}"><img src="${p.def.thumb}">
      <div class="tx"><h3>${p.title}</h3><div class="spec">${p.spec}</div><p>${p.info}</p>
      <div class="stt">${Object.entries(p.stats).map(([k, v]) => `<span>${k}</span><span class="bars">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= v ? "on" : ""}"></i>`).join("")}</span>`).join("")}</div></div></button>`).join("");
    $("gPlanes").querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => { planeSel = b.dataset.p; drawPlanes(); }));
  }
  function open(me) {
    G.on = false; $("oyunSon").classList.remove("on");
    drawPlanes(); lbDraw(me); A.show("oyun"); $("brand").style.display = "block";
    setTimeout(() => $("gName").focus(), 50);
  }
  $("gBack").onclick = () => { A.fillMain(); A.show("main"); };
  if (window.ANKA_ONLY_GAME) { $("gBack").style.display = "none"; $("pMenu").textContent = "Oyun menüsü"; }   // tanıtım günü sürümü: simülatöre dönüş yok
  // kumanda: simülatörün kalibrasyon ekranı, dönüşte oyun menüsü
  let padFromGame = false;
  $("gPad").onclick = () => { padFromGame = true; document.querySelector('#main [data-go="settings"]').click(); };
  { const ob = document.querySelector("#settings .back"), nb = ob.cloneNode(true); ob.replaceWith(nb);
    nb.onclick = () => { if (padFromGame || window.ANKA_ONLY_GAME) { padFromGame = false; open(); } else { A.fillMain(); A.show("main"); } };
    if (window.ANKA_ONLY_GAME) {
      nb.textContent = "← Oyun menüsü";
      document.querySelector("#settings h1").innerHTML = "Kumanda <span>ayarları</span>";
      const hs = [...document.querySelectorAll("#settings h2")];   // simülatöre özel bölümleri gizle
      for (const h of hs) if (/Uçuş modu|Klavye/.test(h.textContent)) { h.style.display = "none"; h.nextElementSibling.style.display = "none"; }
    } }
  function padInfo() { const p = [...(navigator.getGamepads ? navigator.getGamepads() : [])].find((x) => x); $("gPadT").textContent = p ? "Bağlı: " + p.id.replace(/\s*\(.*$/, "") + (p.mapping === "standard" ? " · hazır" : "") : ""; }
  window.addEventListener("gamepadconnected", padInfo); window.addEventListener("gamepaddisconnected", padInfo); setInterval(padInfo, 1500);
  scr.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => {
    const n = $("gName").value.trim();
    if (n.length < 2) { $("gName").classList.add("err"); $("gName").focus(); $("gErr").textContent = "Başlamadan önce adını yaz."; return; }
    $("gName").classList.remove("err"); $("gErr").textContent = ""; start(b.dataset.mode, n, planeSel);
  }));
  $("gName").addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") scr.querySelector('[data-mode="gorev"]').click(); });

  // ================= OYUN DURUMU =================
  const G = { on: false };
  const hideIds = ["pAuto", "pReport", "pRelaunch", "pSettings"];
  let helpOrig = null;

  function start(mode, name, planeId) {
    Object.assign(G, { mode, name, planeId, plane: PLANES.find((p) => p.id === planeId) });
    A.S.assist = true;                                    // yardımlı uçuş hep açık (kaydedilmez)
    A.startFlight(Object.assign({ plane: planeId, scenery: "flat", game: true }, RUZGAR));
    G.on = true;
    hideIds.forEach((id) => { const el = $(id); if (el) el.dataset.gHide = el.style.display, (el.style.display = "none"); });
    if (helpOrig == null) helpOrig = $("help").innerHTML;
    $("help").innerHTML = `<kbd>W</kbd>/<kbd>S</kbd> gaz · <kbd>←→</kbd> dön · <kbd>↑↓</kbd> burun · <kbd>C</kbd> kamera · <kbd>Boşluk</kbd> baştan · <kbd>Esc</kbd> duraklat`;
    $("gHud").style.display = "flex"; $("gNav").style.display = "flex"; $("hMode").textContent = "Hafif"; $("hud").classList.add("game");
    reset();
  }
  function reset() {
    const ac = A.ac;
    if (G.started) A.resetPlane();
    G.started = true; clearDebris(); G.broke = false; G.wasGround = A.ac.onGround; G.vzPrev = 0;
    A.setCam(1);
    Object.assign(G, { t: 0, score: 0, rings: 0, combo: 1, bonus: 0, done: false, ending: false, airborne: !ac.onGround, stopT: 0,
      fuel: YAKIT0, landPhase: false, prev: ac.pos.slice(), touchV: 0, missed: 0, best: 0 });
    clearRings();
    if (G.mode === "gorev") {
      buildObstacles(OBST_GOREV);
      G.list = COURSE.map((c, k) => makeRing(c, k === 0 ? { x: RUNWAY.x0, y: RUNWAY.y } : COURSE[k - 1], k + 1));
      G.idx = 0;
      intro("GÖREV", "W ile gazı aç, hızlanınca ↓ ile kaldır. Halkalardan sırayla geç, engellere çarpma, sonra piste inip dur.");
    } else {
      G.list = []; G.gen = { x: ac.pos[0], y: ac.pos[1], dir: 0 }; G.n = 0;
      buildObstacles(randomObstacles()); spawn(); spawn();
      intro("SINIRSIZ", "W ile gazı aç, hızlanınca ↓ ile kaldır. 5 dakikada kaç halka geçebilirsin? 5. halkadan sonra engeller gelmeye başlar.");
    }
    paintRings(); drawHud();
  }
  function intro(t, p) { A.setMsg(t, p); clearTimeout(G.introT); G.introT = setTimeout(() => { if (G.on && !G.ending) A.setMsg(null); }, 4500); }

  // ---- halkalar ----
  let ringGroup = null;
  function clearRings() { if (ringGroup && ringGroup.parent) ringGroup.parent.remove(ringGroup); ringGroup = new THREE.Group(); A.scene.add(ringGroup); }
  function numberSprite(n) {
    const c = document.createElement("canvas"); c.width = c.height = 128; const g = c.getContext("2d");
    g.fillStyle = "rgba(20,23,28,.85)"; g.beginPath(); g.arc(64, 64, 56, 0, 7); g.fill();
    g.fillStyle = "#fff"; g.font = "900 72px Segoe UI"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(n, 64, 68);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false })); s.scale.set(4, 4, 1); return s;
  }
  function makeRing(c, prev, num, Rr) {
    const RR = Rr || R_RING;
    const T = A.ac.terrain, gz = T.h(c.x, c.y), C = [c.x, c.y, gz + c.alt];
    const dx = c.x - prev.x, dy = c.y - prev.y, L = Math.hypot(dx, dy) || 1, n = [dx / L, dy / L, 0];
    const grp = new THREE.Group(); grp.position.copy(A.T3(C));
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
    const torus = new THREE.Mesh(new THREE.TorusGeometry(RR, 0.6, 10, 56), mat);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(RR - 0.4, 40), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    const face = new THREE.Group(); face.add(torus, disc); grp.add(face);
    face.rotation.y = Math.atan2(-n[1], -n[0]);   // halka yüzü uçuş yönüne (three: X = −y, Z = −x)
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, Math.max(0.5, c.alt - RR), 6), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25 }));
    pole.position.y = -(RR + (c.alt - RR) / 2); grp.add(pole);
    if (num) { const sp = numberSprite(num); sp.position.y = RR + 3; grp.add(sp); }
    ringGroup.add(grp);
    return { C, n, grp, mat, disc, born: G.t || 0, name: c.name, R: RR };
  }
  // ---- engeller ----
  function stripeTex(c1, c2, n, vertical) {
    const c = document.createElement("canvas"); c.width = vertical ? 256 : 16; c.height = vertical ? 16 : 256; const g = c.getContext("2d");
    for (let i = 0; i < n; i++) { g.fillStyle = i % 2 ? c2 : c1; vertical ? g.fillRect((i * c.width) / n, 0, c.width / n + 1, c.height) : g.fillRect(0, (i * c.height) / n, c.width, c.height / n + 1); }
    const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; return t;
  }
  function bannerTex() {
    const c = document.createElement("canvas"); c.width = 512; c.height = 96; const g = c.getContext("2d");
    g.fillStyle = "#c8102e"; g.fillRect(0, 0, 512, 96); g.fillStyle = "#fff"; g.font = "900 58px Segoe UI"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("ANKA-HUT", 256, 52);
    const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; return t;
  }
  function buildObstacles(list) {
    const T = A.ac.terrain, std = (o) => new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.7 }, o));
    G.obst = list.map((o) => buildOne(o, T, std));
  }
  function addObst(list) { const T = A.ac.terrain, std = (o) => new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.7 }, o)); const out = list.map((o) => buildOne(o, T, std)); G.obst.push(...out); return out; }
  function dropObst(list) { for (const o of list || []) { const i = G.obst.indexOf(o); if (i >= 0) G.obst.splice(i, 1); if (o.grp && o.grp.parent) o.grp.parent.remove(o.grp); } }
  function buildOne(o, T, std) {
    {
      const gz = T.h(o.x, o.y), grp = new THREE.Group(); o = Object.assign({ gz }, o); o.grp = grp;
      if (o.k === "kule") {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(o.r, o.r * 1.35, o.h, 14), std({ map: stripeTex("#d8262f", "#f2f2f2", 10) }));
        m.position.y = o.h / 2; m.castShadow = true; grp.add(m);
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.7, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff2a2a })); lamp.position.y = o.h + 0.5; grp.add(lamp);
        grp.position.copy(A.T3([o.x, o.y, gz]));
      } else if (o.k === "balon") {
        const m = new THREE.Mesh(new THREE.SphereGeometry(o.r, 28, 18), std({ map: stripeTex("#c8102e", "#f4f4f4", 12, true), roughness: 0.55 }));
        m.scale.y = 1.12; m.castShadow = true; grp.add(m);
        const bas = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.1, 1.4), std({ color: 0x6b4a2b })); bas.position.y = -o.r * 1.12 - 2.2; grp.add(bas);
        for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
          const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.6, 4), std({ color: 0x333333 }));
          rope.position.set(sx * 0.9, -o.r * 1.12 - 0.9, sz * 0.9); grp.add(rope);
        }
        grp.position.copy(A.T3([o.x, o.y, gz + o.alt]));
      } else if (o.k === "pankart") {
        const i = COURSE.findIndex((c) => c.x === o.x && c.y === o.y), pv = COURSE[i - 1], c = COURSE[i];
        const L = Math.hypot(c.x - pv.x, c.y - pv.y); o.n = [(c.x - pv.x) / L, (c.y - pv.y) / L]; o.s = [-o.n[1], o.n[0]];
        o.z0 = o.alt + R_RING + 1.5;
        const face = new THREE.Group();
        for (const sd of [-1, 1]) { const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, o.top, 8), std({ color: 0xdddddd })); pole.position.set(sd * o.w / 2, o.top / 2, 0); pole.castShadow = true; face.add(pole); }
        const ban = new THREE.Mesh(new THREE.PlaneGeometry(o.w, o.top - o.z0), std({ map: bannerTex(), side: THREE.DoubleSide, roughness: 0.9 }));
        ban.position.y = (o.top + o.z0) / 2; ban.castShadow = true; face.add(ban);
        grp.add(face); grp.position.copy(A.T3([o.x, o.y, gz]));
        face.rotation.y = Math.atan2(-o.n[1], -o.n[0]);
      } else if (o.k === "pervane") {   // halkanın önünde dönen dört kollu pervane: zamanlamayla geç
        const n = o.n, gzH = T.h(o.x, o.y);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, o.alt, 10), std({ color: 0x5a6068 })); pole.position.y = -o.alt / 2; grp.add(pole);
        const yaw = new THREE.Group(); yaw.rotation.y = Math.atan2(n[0], -n[1]); grp.add(yaw);
        const spin = new THREE.Group(); yaw.add(spin); o.spin = spin;
        const armMat = std({ map: stripeTex("#ffd23f", "#16181b", 8), roughness: 0.5 });
        for (let k = 0; k < 2; k++) { const a = new THREE.Mesh(new THREE.BoxGeometry(0.5, o.L * 2, 0.7), armMat); a.rotation.x = k * Math.PI / 2; a.castShadow = true; spin.add(a); }
        const hub = new THREE.Mesh(new THREE.SphereGeometry(0.9, 14, 10), std({ color: 0xc8102e })); spin.add(hub);
        grp.position.copy(A.T3([o.x, o.y, gzH + o.alt]));
        o.upd = (t) => { o.th = t * o.w + o.ph; spin.rotation.x = o.th; };
        o.upd(0);
      } else if (o.k === "duvar") {   // ortasında halka deliği olan duvar: delikten geçmezsen çarparsın
        const n = o.n, H = o.alt + o.top, W = o.W, yaw = new THREE.Group();
        const sh = new THREE.Shape(); sh.moveTo(-W, 0); sh.lineTo(W, 0); sh.lineTo(W, H); sh.lineTo(-W, H); sh.lineTo(-W, 0);
        const hole = new THREE.Path(); hole.absarc(0, o.alt, o.R + 0.4, 0, Math.PI * 2, true); sh.holes.push(hole);
        const wt = stripeTex("#c8102e", "#f2f2f2", 2, true); wt.wrapS = wt.wrapT = THREE.RepeatWrapping; wt.repeat.set(1 / 5, 1 / 5);   // 2,5 m'lik dikey şeritler (UV = metre)
        const wall = new THREE.Mesh(new THREE.ShapeGeometry(sh, 40), std({ map: wt, side: THREE.DoubleSide, roughness: 0.8 }));
        const rim = new THREE.Mesh(new THREE.TorusGeometry(o.R + 0.4, 0.35, 8, 48), std({ color: 0x16181b })); rim.position.y = o.alt; yaw.add(rim);
        wall.castShadow = true; yaw.rotation.y = Math.atan2(n[0], -n[1]) + Math.PI / 2; yaw.add(wall); grp.add(yaw);
        grp.position.copy(A.T3([o.x, o.y, gz]));
      }
      if (o.k === "balon" && o.bob) { const base = o.alt; o.upd = (t) => { o.alt = base + o.bob * Math.sin(t * o.w + o.ph); grp.position.copy(A.T3([o.x, o.y, o.gz + o.alt])); }; }
      ringGroup.add(grp); return o;
    }
  }
  function randomObstacles() {   // sınırsız: pist koridoru boş, alana dağılmış kule ve balonlar
    const out = [];
    for (let tries = 0; out.length < 14 && tries < 400; tries++) {
      const a = Math.random() * Math.PI * 2, r = 90 + Math.random() * 240, x = r * Math.cos(a), y = r * Math.sin(a);
      if (Math.abs(y - RUNWAY.y) < 30 && x > -280 && x < 260) continue;
      if (out.some((o) => Math.hypot(o.x - x, o.y - y) < 60)) continue;
      out.push(out.length % 2 ? { k: "balon", x, y, alt: 18 + Math.random() * 30, r: 6 } : { k: "kule", x, y, r: 1.6, h: 40 + Math.random() * 25 });
    }
    return out;
  }
  function obstacleNear(x, y, z, pad) {
    return (G.obst || []).some((o) => o.k === "kule" ? Math.hypot(o.x - x, o.y - y) < o.r + pad : o.k === "balon" ? Math.hypot(o.x - x, o.y - y, o.gz + o.alt - z) < o.r + pad : false);
  }
  function hitObstacle(p, m) {
    for (const o of G.obst || []) {
      const z = p[2] - o.gz;
      if (o.k === "kule" && z < o.h + 0.5 && Math.hypot(p[0] - o.x, p[1] - o.y) < o.r + m) return "Kuleye çarptın";
      if (o.k === "balon" && Math.hypot(p[0] - o.x, p[1] - o.y, z - o.alt) < o.r + m) return "Balona çarptın";
      if (o.k === "pervane") {
        const dx = p[0] - o.x, dy = p[1] - o.y, dz = z - o.alt, al = dx * o.n[0] + dy * o.n[1];
        if (Math.abs(al) < 0.7 + m * 0.3) {
          const u = -dx * o.n[1] + dy * o.n[0], rho = Math.hypot(u, dz);
          if (rho < 1.2 + m * 0.5) return "Pervaneye çarptın";
          if (rho < o.L + m * 0.5) { const ph = Math.atan2(dz, u) - o.th; for (let k = 0; k < 4; k++) if (rho * Math.abs(Math.sin(ph - k * Math.PI / 2)) < 0.5 + m * 0.45 && Math.cos(ph - k * Math.PI / 2) > 0) return "Pervaneye çarptın"; }
        }
        if (Math.hypot(dx, dy) < 0.6 + m * 0.4 && z < o.alt) return "Pervane direğine çarptın";
      }
      if (o.k === "duvar") {
        const dx = p[0] - o.x, dy = p[1] - o.y, al = dx * o.n[0] + dy * o.n[1], lt = -dx * o.n[1] + dy * o.n[0], vz = z - o.alt;
        if (Math.abs(al) < 0.6 + m * 0.3 && Math.abs(lt) < o.W + m * 0.5 && z < o.alt + o.top && Math.hypot(lt, vz) > o.R + 0.3) return "Duvara çarptın";
      }
      if (o.k === "pankart") {
        const dx = p[0] - o.x, dy = p[1] - o.y, al = dx * o.n[0] + dy * o.n[1], lt = dx * o.s[0] + dy * o.s[1];
        if (Math.abs(al) < 0.6 + m * 0.3 && Math.abs(lt) < o.w / 2 + m && z > o.z0 - m * 0.3 && z < o.top + 0.5) return "Pankarta takıldın";
      }
    }
    return null;
  }

  function paintRings() {
    const act = G.mode === "gorev" ? G.idx : 0;
    G.list.forEach((r, k) => {
      if (r.hit) return;
      const a = k === act;
      r.mat.color.set(a ? 0xffd23f : 0xffffff); r.mat.opacity = a ? 0.95 : G.mode === "gorev" ? 0.4 : 0.6;
      r.disc.material.opacity = a ? 0.1 : 0;
    });
  }
  // sınırsız zorluk: 5. halkadan sonra her halkaya giderek zorlaşan engeller eklenir
  const ZOR_BASLA = 5;
  function ringR(n) { return n <= 10 ? R_RING : Math.max(4.6, R_RING - (n - 10) * 0.16); }   // 10'dan sonra halka küçülür
  function challenge(r, n) {
    const L = n - ZOR_BASLA; if (L < 1) return [];
    const C = r.C, nx = r.n[0], ny = r.n[1], sx = -ny, sy = nx, R = r.R, gz = A.ac.terrain.h(C[0], C[1]), alt = C[2] - gz;
    const k = Math.min(1, L / 14);   // 0 → 1: zorluk
    const types = ["kapi", "balon"]; if (L >= 4) types.push("pervane"); if (L >= 7) types.push("duvar");
    const pick = () => types[Math.floor(Math.random() * types.length)];
    const sel = new Set([pick()]); if (L >= 9 && Math.random() < 0.35 + 0.5 * k) sel.add(pick()); if (L >= 14 && Math.random() < 0.5) sel.add(pick());
    const out = [];
    for (const ty of sel) {
      if (ty === "kapi") {   // halkanın iki yanında kule: aradan geç
        const off = R + 1.6 + (5 - 3.8 * k);
        for (const sg of [1, -1]) out.push({ k: "kule", x: C[0] + sx * off * sg, y: C[1] + sy * off * sg, r: 1.6, h: alt + 10 + Math.random() * 8 });
        if (L >= 6) { const d = 22 + Math.random() * 10, off2 = R + 3 + (6 - 4 * k); for (const sg of [1, -1]) out.push({ k: "kule", x: C[0] - nx * d + sx * off2 * sg, y: C[1] - ny * d + sy * off2 * sg, r: 1.6, h: alt + 8 }); }   // önünde ikinci kapı
      } else if (ty === "balon") {   // halkanın çevresinde aşağı yukarı oynayan balonlar
        const cnt = 3 + Math.round(2 * k), rad = R + 5 - 1.5 * k;
        for (let i = 0; i < cnt; i++) { const a = (i / cnt) * Math.PI * 2 + Math.random(); out.push({ k: "balon", x: C[0] + sx * Math.cos(a) * rad - nx * (6 + i * 3), y: C[1] + sy * Math.cos(a) * rad - ny * (6 + i * 3), alt: alt + Math.sin(a) * rad, r: 2.6 + Math.random() * 0.8, bob: 2 + 3 * k, w: 0.8 + Math.random() * 0.8, ph: Math.random() * 6 }); }
      } else if (ty === "pervane") {   // halkanın önünde dönen pervane
        const d = 14 + Math.random() * 6, Lb = R + 4, sd = Math.random() < 0.5 ? 1 : -1, lo = Lb * 0.55;   // göbek yanda: kollar halkanın önünü süpürür
        out.push({ k: "pervane", x: C[0] - nx * d + sx * lo * sd, y: C[1] - ny * d + sy * lo * sd, alt, n: r.n, L: Lb, w: (0.6 + 0.9 * k) * (Math.random() < 0.5 ? 1 : -1), ph: Math.random() * 6 });
      } else if (ty === "duvar") {   // halka delikli duvar
        out.push({ k: "duvar", x: C[0] + nx * 0.6, y: C[1] + ny * 0.6, alt, n: r.n, R, W: R + 10 + 6 * k, top: R + 8 });
      }
    }
    return addObst(out);
  }
  function extraObst() {   // her 3 halkada alana yeni bir kule ya da balon
    const g = G.gen; for (let i = 0; i < 20; i++) {
      const a = Math.random() * Math.PI * 2, d = 60 + Math.random() * 120, x = g.x + d * Math.cos(a), y = g.y + d * Math.sin(a);
      if (Math.hypot(x, y) > 330 || (Math.abs(y - RUNWAY.y) < 30 && x > -280 && x < 260) || obstacleNear(x, y, 30, 30) || G.list.some((r) => Math.hypot(r.C[0] - x, r.C[1] - y) < 30)) continue;
      addObst([Math.random() < 0.5 ? { k: "kule", x, y, r: 1.6, h: 40 + Math.random() * 25 } : { k: "balon", x, y, alt: 18 + Math.random() * 30, r: 6, bob: 4, w: 0.4, ph: Math.random() * 6 }]); return;
    }
  }
  function spawn() {   // sınırsız: önceki halkadan ileri, merkezden fazla uzaklaşmadan
    const g = G.gen; let dir = g.dir + (Math.random() - 0.5) * 100, d = 130 + Math.random() * 70;
    let x = g.x + d * Math.cos(dir * Math.PI / 180), y = g.y - d * Math.sin(dir * Math.PI / 180);
    if (Math.hypot(x, y) > 320) {   // merkeze doğru kır
      const back = Math.atan2(-(0 - g.y), 0 - g.x) * 180 / Math.PI; dir = back + (Math.random() - 0.5) * 60;
      x = g.x + d * Math.cos(dir * Math.PI / 180); y = g.y - d * Math.sin(dir * Math.PI / 180);
    }
    const alt = 12 + Math.random() * 46;
    if (obstacleNear(x, y, alt, 24) && (G.spawnTry = (G.spawnTry || 0) + 1) < 12) { G.gen.dir += 35; return spawn(); }
    G.spawnTry = 0;
    const n = ++G.n, r = makeRing({ x, y, alt: Math.max(alt, n > ZOR_BASLA ? 16 : 0) }, g, n, ringR(n));
    G.list.push(r); G.gen = { x, y, dir };
    r.obs = challenge(r, n);
    if (n > ZOR_BASLA && n % 3 === 0) extraObst();
  }
  function fade(r) { r.hit = true; r.mat.color.set(0x3ccf6e); r.mat.opacity = 0.35; r.disc.material.opacity = 0; setTimeout(() => ringGroup && ringGroup.remove(r.grp), 1200); }

  function cross(r, p0, p1) {   // önceki → şimdiki konum halka düzlemini (+ yönde) kesti mi? kesişmede merkeze uzaklık
    const d0 = (p0[0] - r.C[0]) * r.n[0] + (p0[1] - r.C[1]) * r.n[1], d1 = (p1[0] - r.C[0]) * r.n[0] + (p1[1] - r.C[1]) * r.n[1];
    if (!(d0 < 0 && d1 >= 0)) return null;
    const f = d0 / (d0 - d1), q = [0, 1, 2].map((i) => p0[i] + (p1[i] - p0[i]) * f);
    return Math.hypot(q[0] - r.C[0], q[1] - r.C[1], q[2] - r.C[2]);
  }
  function popup(t, c) { pop.textContent = t; pop.style.color = c || "#ffd23f"; pop.style.transition = "none"; pop.style.top = "32%"; pop.style.opacity = 1;
    requestAnimationFrame(() => { pop.style.transition = "opacity .5s .5s, top 1s"; pop.style.top = "24%"; pop.style.opacity = 0; }); }

  // ---- parçalanma: çarpınca uçak parçalara ayrılıp savrulur, toz kalkar ----
  const SERT_DARBE = 4.0;   // m/s: bundan hızlı yere değmek = kaza
  function clearDebris() { if (G.debGroup && G.debGroup.parent) G.debGroup.parent.remove(G.debGroup); G.debGroup = null; G.debris = null; }
  function breakup() {
    G.broke = true; const m = A.mesh; if (!m) return;
    clearDebris(); G.debGroup = new THREE.Group(); A.scene.add(G.debGroup); G.debris = [];
    m.root.updateMatrixWorld(true);
    const v = A.ac.vel, base = new THREE.Vector3(-v[1], v[2], -v[0]).multiplyScalar(0.35), at = A.T3(A.ac.pos);
    m.root.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      const c = new THREE.Mesh(o.geometry, o.material); o.matrixWorld.decompose(c.position, c.quaternion, c.scale); c.castShadow = true;
      G.debGroup.add(c);
      const out = c.position.clone().sub(at); out.y = 0; out.normalize().multiplyScalar(2 + Math.random() * 5);
      G.debris.push({ o: c, v: base.clone().add(out).add(new THREE.Vector3((Math.random() - 0.5) * 4, 2 + Math.random() * 5, (Math.random() - 0.5) * 4)),
        w: new THREE.Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14) });
    });
    m.root.scale.setScalar(1e-4);   // asıl uçak gizlenir (yeniden başlatınca yeniden kurulur)
    G.dust = [];
    const c = document.createElement("canvas"); c.width = c.height = 64; const g = c.getContext("2d"), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(150,135,110,.9)"); gr.addColorStop(0.5, "rgba(140,128,105,.45)"); gr.addColorStop(1, "rgba(140,128,105,0)"); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    for (let i = 0; i < 10; i++) {
      const d = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0.5, depthWrite: false }));
      d.position.copy(at).add(new THREE.Vector3((Math.random() - 0.5) * 1.5, 0.2 + Math.random() * 0.5, (Math.random() - 0.5) * 1.5)); d.scale.setScalar(0.6); G.debGroup.add(d);
      G.dust.push({ o: d, v: new THREE.Vector3((Math.random() - 0.5) * 2.5, 0.4 + Math.random() * 1.2, (Math.random() - 0.5) * 2.5), t: 0 });
    }
  }
  function updDebris(dt) {
    if (!G.debris) return;
    const T = A.ac && A.ac.terrain;
    for (const d of G.debris) {
      d.v.y -= 9.81 * dt; d.o.position.addScaledVector(d.v, dt);
      const gy = (T ? T.h(-d.o.position.z, -d.o.position.x) : 0) + 0.04;
      if (d.o.position.y < gy) { d.o.position.y = gy; d.v.y = Math.abs(d.v.y) * 0.25; d.v.x *= 0.55; d.v.z *= 0.55; d.w.multiplyScalar(0.5); }
      const wl = d.w.length(); if (wl > 0.01) d.o.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(d.w.clone().divideScalar(wl), wl * dt));
    }
    for (const s of G.dust) { s.t += dt; s.o.position.addScaledVector(s.v, dt); s.v.multiplyScalar(0.96); s.o.scale.setScalar(0.6 + s.t * 2.2); s.o.material.opacity = Math.max(0, 0.5 - s.t * 0.17); }
  }

  // ================= HER KARE =================
  G.tick = function (dt, paused) {
    if (!G.on || G.ending) return;
    const ac = A.ac; if (!paused) updDebris(dt);
    if (!ac || paused) return;
    if (ac.crashed) { if (!G.broke) breakup(); G.prev = ac.pos.slice(); return; }
    G.t += dt;
    const t = ac.telemetry(), p = ac.pos;
    if (!G.airborne && !ac.onGround && t.alt > 2) G.airborne = true;
    const hit = hitObstacle(p, ac.def.span * 0.42);
    if (hit) { ac.crash(hit); return; }
    // sert yere vuruş: tekerler yumuşatsa bile uçak dağılır
    if (ac.onGround && !G.wasGround && G.airborne) {
      const imp = Math.max(-(G.vzPrev || 0), 0);
      if (imp > SERT_DARBE) { ac.crash(`Yere çok sert çarptın (${imp.toFixed(1)} m/s)`); return; }
      if (t.pitch < -15 && t.airspeed > 8) { ac.crash("Burun üstü yere çakıldın"); return; }
    }
    G.wasGround = ac.onGround; G.vzPrev = t.vz;
    for (const o of G.obst || []) if (o.upd) o.upd(G.t);   // dönen pervane, oynayan balon
      ac.brake = ac.onGround && ac.throttle < 0.15;   // yerde gaz kesilince fren: iniş sonrası çabuk dursun

    if (G.mode === "gorev") {
      ac.battery = 1;                                     // görevde batarya derdi yok
      const r = G.list[G.idx];
      if (r) {
        const lat = cross(r, G.prev, p);
        if (lat != null && lat < R_RING + 0.8) {
          const center = Math.round(50 * cl(1 - lat / R_RING, 0, 1)); G.score += 100 + center; G.rings++;
          popup(`+${100 + center}`); fade(r); G.idx++; paintRings();
          if (G.idx === G.list.length) { G.landPhase = true; ac.stats.lastImpact = 0; A.setMsg("PİSTE İN", "Gazı azalt (S), yavaşça alçal ve pistte dur"); setTimeout(() => G.on && !G.ending && A.setMsg(null), 3500); }
        }
      }
      if (G.landPhase && ac.onGround) {
        G.stopT = t.groundspeed < 0.8 ? G.stopT + dt : 0;
        if (G.stopT > 1) finish();
      }
      if (G.t > GOREV_SURE && !G.ending) fail("SÜRE DOLDU", `${fmtT(GOREV_SURE)} içinde tamamlanamadı`);
    } else {
      // yakıt: kalkıştan sonra akar; bitince motor durur (batarya 0)
      if (G.airborne && G.fuel > 0) { G.fuel = Math.max(0, G.fuel - dt); if (G.fuel === 0) { A.setMsg("SÜRE BİTTİ", "Motor durdu. Süzülerek in: pistte durursan ×2, başka yerde ×1,5"); setTimeout(() => G.on && !G.ending && A.setMsg(null), 3500); } }
      ac.battery = G.fuel > 0 ? 1 : 0;
      // sıradaki halka (liste başı): süresi sıra ona geldiğinde başlar; ıskalama sadece onda sayılır
      if (G.list[0] && G.list[0].head == null) G.list[0].head = G.t;
      for (let k = 0; k < G.list.length; k++) {
        const r = G.list[k], lat = cross(r, G.prev, p);
        const hit = lat != null && lat < r.R + 0.8;
        const miss = !hit && k === 0 && lat != null && lat < 30;          // halkanın hemen yanından geçti
        const old = !hit && k === 0 && G.t - r.head > HALKA_OMUR;       // süresi doldu
        if (!(hit || miss || old)) continue;
        if (hit) {
          const center = Math.round(50 * cl(1 - lat / r.R, 0, 1)), pts = (100 + center) * G.combo;
          G.score += pts; G.rings++; popup(`+${pts}` + (G.combo > 1 ? `  ×${G.combo}` : ""));
          G.combo = Math.min(5, G.combo + 1); G.best = Math.max(G.best, G.combo);
        } else { G.combo = 1; G.missed++; popup(old ? "Halkanın süresi doldu, çarpan sıfırlandı" : "Iskaladın, çarpan sıfırlandı", "#ff8a8a"); }
        fade(r); G.list.splice(k, 1); k--;
        if (r.obs) { const ob = r.obs; setTimeout(() => dropObst(ob), 2500); }   // geçilen halkanın engelleri kalkar
        if (old) G.gen = { x: p[0], y: p[1], dir: t.heading };   // süresi dolan halka: yenisini uçağın önüne koy
        spawn(); if (G.list[0] && G.list[0].head == null) G.list[0].head = G.t; paintRings();
      }
      if (G.airborne && ac.onGround) { G.stopT = t.groundspeed < 0.8 ? G.stopT + dt : 0; if (G.stopT > 1.2) finish(); }
    }
    // dönen aktif halka parlasın
    const act = G.mode === "gorev" ? G.list[G.idx] : G.list[0];
    if (act) act.disc.material.opacity = 0.08 + 0.07 * Math.sin(G.t * 6);
    G.prev = p.slice();
    drawHud(t);
  };

  function drawHud(t) {
    const ac = A.ac; t = t || ac.telemetry();
    let h = `<div><span class="k">SKOR</span><b>${G.score}</b></div>`;
    if (G.mode === "gorev") {
      h += `<div><span class="k">HALKA</span><b>${G.rings}/${COURSE.length}</b></div><div><span class="k">SÜRE</span><b>${fmtT(Math.max(0, GOREV_SURE - G.t))}</b></div>`;
    } else {
      h += `<div><span class="k">KOMBO</span><b class="combo">×${G.combo}</b></div><div><span class="k">HALKA</span><b>${G.rings}</b></div>
        <div><span class="k">SÜRE ${fmtT(Math.ceil(G.fuel))}</span><div id="gFuel"><i style="width:${(G.fuel / YAKIT_MAX) * 100}%;background:${G.fuel < 12 ? "#ff6b6b" : G.fuel < 25 ? "#ffd23f" : "#3ccf6e"}"></i></div></div>`;
    }
    $("gHud").innerHTML = h;
    // yön oku
    let tx, ty, tz, label;
    const r = G.mode === "gorev" ? G.list[G.idx] : G.list[0];
    if (r) { [tx, ty, tz] = r.C; label = G.mode === "gorev" ? `${G.idx + 1}. halka${r.name ? " · " + r.name : ""}` : "Sıradaki halka"; }
    else if (G.landPhase || (G.mode === "sinirsiz" && G.fuel === 0)) { tx = 30; ty = RUNWAY.y; tz = 0; label = "PİST"; }
    if (tx == null) { $("gNav").style.display = "none"; return; }
    $("gNav").style.display = "flex";
    const p = ac.pos, brg = Math.atan2(-(ty - p[1]), tx - p[0]) * 180 / Math.PI, rel = wrap(brg - t.heading);
    const dist = Math.hypot(tx - p[0], ty - p[1]), dz = tz - p[2];
    $("gArrow").style.transform = `rotate(${rel}deg)`;
    const vert = label === "PİST" ? "" : dz > 4 ? " · ⬆ yüksel" : dz < -4 ? " · ⬇ alçal" : " · ✓ irtifa iyi";
    const kalan = G.mode === "sinirsiz" && r && r.head != null ? Math.ceil(HALKA_OMUR - (G.t - r.head)) : 99;
    $("gNavT").innerHTML = `<b>${label}</b> · ${Math.round(dist)} m${vert}` + (kalan <= 10 ? ` · <b style="color:#ff8a8a">${Math.max(0, kalan)} sn</b>` : "");
  }

  // ================= BİTİŞ =================
  function damage() { const l = A.ac.damageSummary(); return { sum: l.reduce((a, x) => a + x.d, 0), broken: l.some((x) => x.broken), n: l.length }; }
  function finish() {
    const ac = A.ac, dm = damage(), rw = onRunway(ac.pos), rows = [];
    if (G.mode === "gorev") {
      const vi = ac.stats.lastImpact, soft = Math.round(300 * cl(1 - (vi - 0.5) / 2.0, 0, 1));
      const tb = Math.max(0, Math.round((GOREV_SURE - G.t) * 3)), rwb = rw ? 200 : 0, pen = Math.min(500, Math.round(dm.sum * 2));
      rows.push([`Halkalar (${G.rings}/${COURSE.length})`, G.score], ["Süre", `+${tb}`], [`İniş (${vi.toFixed(1)} m/s ile değdin)`, `+${soft}`], [rw ? "Pistte durdun" : "Pist dışında durdun", `+${rwb}`]);
      if (pen) rows.push(["Hasar", `−${pen}`]);
      const score = Math.max(0, G.score + tb + soft + rwb - pen), odul = !dm.broken;
      show("GÖREV", "Görev tamamlandı", score, rows,
        odul ? "<b>Ödül hakkı kazandın</b>Bu ekranı masadaki arkadaşlara göster." : null,
        odul ? null : "Uçakta kırık parça var. Ödül için uçağı parçalamadan indirmen gerekiyor.", { odul });
    } else {
      const ok = !dm.broken, mult = ok ? (rw ? 2 : 1.5) : 1;
      rows.push([`Halkalar (${G.rings}), en yüksek çarpan ×${G.best || 1}`, G.score], [ok ? (rw ? "Pistte durdun" : "Pist dışına güvenli iniş") : "Sert iniş, kırık parça var", `×${mult}`]);
      show("SINIRSIZ", "İniş tamam", Math.round(G.score * mult), rows, null, null, {});
    }
  }
  function fail(title, why) {
    if (G.mode === "sinirsiz") {   // sınırsızda skor kalır, çarpan yok
      show("SINIRSIZ", "Düştün", G.score, [[`Halkalar (${G.rings}), en yüksek çarpan ×${G.best || 1}`, G.score], ["Kaza, iniş çarpanı yok", "×1"]], null, why + ".", {});
      return;
    }
    show("GÖREV", title, null, [["Geçilen halka", `${G.rings}/${COURSE.length}`], ["Toplanan puan", G.score]], null, why + ". Bu tur listeye girmiyor, bir daha dene.", { noSave: true });
  }
  G.crashed = function () { if (!G.on || G.ending) return; fail("Kaza", A.ac.crashWhy || "Uçak yere çakıldı"); };

  function show(lbl, title, score, rows, prize, failTxt, o) {
    G.ending = true; A.setMsg(null);
    let rankTxt = "", id = null;
    if (score != null && !o.noSave) {
      id = Date.now() + "-" + Math.random().toString(36).slice(2, 6);
      const e = { id, name: G.name, plane: G.plane.title, score, t: Math.round(G.t), odul: !!o.odul, date: Date.now() };
      const l = lbGet(G.mode); l.push(e); l.sort(lbSort); A.store.set(LB[G.mode], l);
      const rank = l.findIndex((x) => x.id === id) + 1;
      rankTxt = `Sıralama <b>${rank}</b> / ${l.length}` + (rank === 1 && l.length > 1 ? ", şu an birincisin" : "");
    }
    G.lastId = id;
    setTimeout(() => {
      A.endFlight(); G.on = false; restoreUi();
      $("eL").textContent = lbl; $("eT").textContent = title;
      $("eS").textContent = score != null ? score : ""; $("eS").style.display = score != null ? "" : "none";
      $("eR").innerHTML = esc(G.name) + " · " + esc(G.plane.title) + " · " + fmtT(G.t) + (rankTxt ? "<br>" + rankTxt : "");
      $("eP").innerHTML = prize ? `<div class="prize">${prize}</div>` : failTxt ? `<div class="fail">${esc(failTxt)}</div>` : "";
      $("eB").innerHTML = rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join("");
      A.show("oyunSon");
    }, score != null && !failTxt ? 900 : 300);
  }
  function restoreUi() {
    hideIds.forEach((id) => { const el = $(id); if (el && el.dataset.gHide !== undefined) { el.style.display = el.dataset.gHide; delete el.dataset.gHide; } });
    if (helpOrig != null) $("help").innerHTML = helpOrig;
    $("gHud").style.display = "none"; $("gNav").style.display = "none"; G.started = false; $("hud").classList.remove("game");
  }
  $("eAgain").onclick = () => { $("oyunSon").classList.remove("on"); start(G.mode, G.name, G.planeId); };
  $("eNew").onclick = () => { $("gName").value = ""; $("gName").placeholder = "Ad Soyad"; open(G.lastId); };

  // ---- hafif destek: açı sınırı yok (takla, tonoz, spin serbest); tuşu bırakınca kanatlar yavaşça düzelir ----
  const DEGR = Math.PI / 180;
  G.input = function (ac, inp) {
    const t = ac.telemetry(), rr = ac.w[0] / DEGR, qUp = -ac.w[1] / DEGR, [r, p, y, thr] = inp;
    const upright = Math.abs(t.roll) < 75 && Math.abs(t.pitch) < 60;
    let ail = r - rr / 380;                                          // hafif yatış sönümü
    if (r * t.roll > 0 && Math.abs(t.roll) > 60) ail *= 0.6;           // çok yatınca tuş biraz yumuşar (tonoz yine mümkün)
    if (Math.abs(r) < 0.05 && Math.abs(t.roll) < 135 && Math.abs(t.pitch) < 70 && !ac.onGround) ail += cl(-t.roll / 80, -0.55, 0.55) - rr / 300;   // bırakınca düzel (135°e kadar)   // bırakınca yavaşça düzel
    let elev = p - qUp / 210;
    if (Math.abs(p) < 0.05 && upright && !ac.onGround) elev += cl((2 - t.pitch) / 75, -0.25, 0.25) + Math.min(0.2, 0.25 * (1 / Math.max(0.5, Math.cos(t.roll * DEGR)) - 1));
    const rud = y + (ac.onGround ? 0 : 0.16 * r);
    return [cl(ail, -1, 1), cl(elev, -1, 1), cl(rud, -1, 1), thr];
  };

  G.restart = () => { if (G.on && !G.ending) reset(); };
  G.quit = () => { G.on = false; G.ending = false; restoreUi(); A.setMsg(null); open(); };
  G.active = () => G.on;
  G.open = open;
  G._dbg = G;   // test için
  window.ANKA_GAME = G;
})();
