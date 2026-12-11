/* ANKA-SIM — arayüz, 3B dünya, kameralar, kumanda. Fizik: js/sim.js */
(function () {
  "use strict";
  THREE.ColorManagement.legacyMode = false;  // hex renkler sRGB kabul edilsin (doğru renk)
  const { Aircraft, makeTerrain, Q, scaleDef, DEG, assist, Autopilot } = window.ANKA_SIM;
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem("ankasim." + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("ankasim." + k, JSON.stringify(v)); } catch (e) { /* tarayıcı izin vermiyor */ } },
  };

  // ================= AYARLAR =================
  const S = Object.assign({ invPitch: false, fpsCap: 0, showFps: false, expo: 0.3, rate: 0.85, shadows: true, autozoom: true, quality: 1, assist: true,
    cal: null }, store.get("settings", {}));
  const saveS = () => store.set("settings", S);

  // ================= DÜNYA → THREE dönüşümü =================
  // dünya: x kuzey, y batı, z yukarı  →  three: X doğu, Y yukarı, Z güney
  const T3 = (p) => new THREE.Vector3(-p[1], p[2], -p[0]);
  const Mmat = new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1);
  const qM = new THREE.Quaternion().setFromRotationMatrix(Mmat);
  const qT = (q) => qM.clone().multiply(new THREE.Quaternion(q[1], q[2], q[3], q[0]));

  // ================= RENDER =================
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio * S.quality));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = S.shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  $("view").appendChild(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.05, 9000);
  window.addEventListener("resize", () => {
    renderer.setSize(window.innerWidth, window.innerHeight);
    camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  });

  function canvasTex(w, h, draw, repeat) {
    const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
    const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding;
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); }
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
  }
  // tekrarlanabilir gürültü (dünya her açılışta aynı görünsün)
  const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
  function vnoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  const fbm = (x, y) => 0.55 * vnoise(x, y) + 0.3 * vnoise(x * 2.1, y * 2.1) + 0.15 * vnoise(x * 4.3, y * 4.3);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // çim detay dokusu: açık, nötr; renk tonu köşe renklerinden gelir
  const grassTex = canvasTex(1024, 1024, (g, w, h) => {
    g.fillStyle = "#d3dbbf"; g.fillRect(0, 0, w, h);
    // orta ölçek lekeler: döşeme tekrarı göze batmasın (kenarlardan sarar)
    for (let i = 0; i < 240; i++) {
      const x = Math.random() * w, y = Math.random() * h, r = 24 + Math.random() * 110, dk = Math.random() < 0.55;
      for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
        const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        gr.addColorStop(0, dk ? "rgba(70,98,44,.16)" : "rgba(244,248,222,.14)"); gr.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, 2 * r, 2 * r);
      }
    }
    // ince çim telleri
    for (let i = 0; i < 110000; i++) {
      const x = Math.random() * w, y = Math.random() * h, l = 2 + Math.random() * 4.5, a = -Math.PI / 2 + (Math.random() - 0.5) * 1.1;
      const v = Math.random();
      g.strokeStyle = v < 0.5 ? `rgba(84,110,52,${0.16 + Math.random() * 0.26})` : v < 0.9 ? `rgba(232,238,206,${0.14 + Math.random() * 0.22})` : `rgba(160,150,96,${0.14 + Math.random() * 0.2})`;
      g.lineWidth = 0.8 + Math.random(); g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
    }
  }, 900);

  function mergeGeos(list) { // basit birleştirme (konum + normal + renk)
    const geos = list.map((g) => (g.index ? g.toNonIndexed() : g));
    let n = 0; geos.forEach((g) => (n += g.attributes.position.count));
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3); let o = 0;
    for (const g of geos) {
      if (!g.attributes.normal) g.computeVertexNormals();
      pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
      if (g.attributes.color) col.set(g.attributes.color.array, o * 3); else col.fill(1, o * 3, (o + g.attributes.position.count) * 3);
      o += g.attributes.position.count;
    }
    const m = new THREE.BufferGeometry();
    m.setAttribute("position", new THREE.BufferAttribute(pos, 3)); m.setAttribute("normal", new THREE.BufferAttribute(nor, 3)); m.setAttribute("color", new THREE.BufferAttribute(col, 3));
    return m;
  }
  const tint = (g, c) => { g = g.index ? g.toNonIndexed() : g; const col = new Float32Array(g.attributes.position.count * 3); const C = new THREE.Color(c); for (let i = 0; i < col.length; i += 3) { col[i] = C.r; col[i + 1] = C.g; col[i + 2] = C.b; } g.setAttribute("color", new THREE.BufferAttribute(col, 3)); return g; };

  // gökyüzü: yükseklik gradyanı + güneş parlaması
  function makeSky(sunDir) {
    const mat = new THREE.ShaderMaterial({
      uniforms: { sunDir: { value: sunDir.clone().normalize() }, top: { value: new THREE.Color(0x1f5fb8) }, mid: { value: new THREE.Color(0x6da5e3) }, hor: { value: new THREE.Color(0xd5e4ef) }, gnd: { value: new THREE.Color(0xa9b7b5) } },
      vertexShader: "varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }",
      fragmentShader: `uniform vec3 sunDir, top, mid, hor, gnd; varying vec3 vDir;
        void main(){ vec3 d = normalize(vDir); float h = d.y;
          vec3 c = mix(hor, mid, smoothstep(0.0, 0.22, h)); c = mix(c, top, smoothstep(0.22, 0.95, h));
          c = mix(gnd, c, smoothstep(-0.06, 0.0, h));
          float s = max(dot(d, sunDir), 0.0);
          c += vec3(1.0, 0.93, 0.8) * (pow(s, 900.0) * 6.0 + pow(s, 60.0) * 0.25 + pow(s, 6.0) * 0.12);
          gl_FragColor = vec4(c, 1.0);
          #include <encodings_fragment>
        }`,
      side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    });
    const m = new THREE.Mesh(new THREE.SphereGeometry(4000, 48, 24), mat); m.frustumCulled = false; m.renderOrder = -10;
    return m;
  }

  let scene, world = null;
  function buildWorld(terrain, wind) {
    scene = new THREE.Scene();
    seed = 7; world = {};
    const SUN = new THREE.Vector3(0.45, 0.78, 0.43).normalize();
    const sky = makeSky(SUN); scene.add(sky);
    const HOR = new THREE.Color(0xc9d9e4);
    scene.background = HOR;
    scene.fog = new THREE.FogExp2(HOR, 0.00030);
    // ortam yansıması (uçağın boyası gökyüzünü yansıtsın)
    const pm = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene(); envScene.add(makeSky(SUN));
    const gnd = new THREE.Mesh(new THREE.CircleGeometry(3000, 16), new THREE.MeshBasicMaterial({ color: 0x5b7240 })); gnd.rotation.x = -Math.PI / 2; gnd.position.y = -5; envScene.add(gnd);
    scene.environment = pm.fromScene(envScene, 0.02, 0.1, 10000).texture; pm.dispose();
    scene.add(new THREE.HemisphereLight(0xcfe2ff, 0x55623a, 0.35));
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.4);
    sun.castShadow = S.shadows;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera; sc.left = sc.bottom = -22; sc.right = sc.top = 22; sc.near = 1; sc.far = 400;
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
    scene.add(sun); scene.add(sun.target);

    // ---- zemin: köşe renkleri (çayır lekeleri, kuru alanlar, yamaçta toprak/kaya) × ince çim dokusu ----
    const N = 384, SZ = 4000;
    const geo = new THREE.PlaneGeometry(SZ, SZ, N, N);
    geo.rotateX(-Math.PI / 2);
    const pa = geo.attributes.position;
    for (let i = 0; i < pa.count; i++) { const X = pa.getX(i), Z = pa.getZ(i); pa.setY(i, terrain.h(-Z, -X)); }
    geo.computeVertexNormals();
    const cols = new Float32Array(pa.count * 3), na = geo.attributes.normal;
    const G1 = new THREE.Color(0x55852f), G2 = new THREE.Color(0x74a33f), DRY = new THREE.Color(0xa2a15a), DARK = new THREE.Color(0x40692a), ROCK = new THREE.Color(0x7d7563), tmpC = new THREE.Color();
    for (let i = 0; i < pa.count; i++) {
      const x = -pa.getZ(i), y = -pa.getX(i);
      const n1 = fbm(x / 260, y / 260), n2 = fbm(x / 60 + 10, y / 60 - 4);
      tmpC.copy(G1).lerp(G2, Math.min(1, n1 * 1.3)).lerp(DARK, Math.max(0, n2 - 0.55) * 1.6).lerp(DRY, Math.max(0, fbm(x / 400 - 7, y / 400 + 3) - 0.62) * 2.2);
      const sl = 1 - na.getY(i); if (sl > 0.08) tmpC.lerp(ROCK, Math.min(0.85, (sl - 0.08) * 4));
      cols[3 * i] = tmpC.r; cols[3 * i + 1] = tmpC.g; cols[3 * i + 2] = tmpC.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(cols, 3));
    const gMat = new THREE.MeshStandardMaterial({ map: grassTex, vertexColors: true, roughness: 0.97, metalness: 0, envMapIntensity: 0.35 });
    const GT = window.ANKA_TEX || {};
    let gPh = null;
    if (GT.grassD) {   // gerçek çim fotoğrafı (Poly Haven aerial_grass_rock, CC0): ~6 m'de bir tekrar + normal haritası
      const ld = new THREE.TextureLoader(); gPh = ld.load(GT.grassD); const gN = ld.load(GT.grassN);
      for (const t of [gPh, gN]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); }
      gMat.normalMap = gN; gMat.normalScale.set(0.7, 0.7);
    }
    gMat.onBeforeCompile = (sh) => {   // dokuyu birkaç ölçekte örnekle: uzaktan bakınca döşeme tekrarı görünmesin
      if (gPh) sh.uniforms.tPh = { value: gPh };
      sh.fragmentShader = (gPh ? "#define PHOTO\nuniform sampler2D tPh;\n" : "") + sh.fragmentShader.replace("#include <map_fragment>", `
        #ifdef USE_MAP
          vec4 tA = texture2D( map, vUv ), tB = texture2D( map, vUv * 0.137 + vec2( 0.31, 0.57 ) ), tC = texture2D( map, vUv * 0.031 + vec2( 0.7, 0.2 ) );
          vec4 cv = mix( mix( tA, tB, 0.45 ), tC, 0.25 );
          #ifdef PHOTO
            vec3 pA = texture2D( tPh, vUv * 0.74 ).rgb, pB = texture2D( tPh, vUv * 0.093 + vec2( 0.4, 0.13 ) ).rgb;
            vec3 rt = mix( pA, pB, 0.35 ) / vec3( 0.447, 0.38, 0.145 );
            vec3 det = mix( vec3( dot( rt, vec3( 0.333 ) ) ), rt, 0.4 );
            diffuseColor.rgb *= mix( cv.rgb, vec3( 1.0 ), 0.7 ) * clamp( pow( det, vec3( 1.7 ) ), 0.2, 2.2 ) * vec3( 0.86, 0.9, 0.8 );
          #else
            diffuseColor *= cv;
          #endif
        #endif`).replace("texture2D( normalMap, vUv )", "texture2D( normalMap, vUv * 0.74 )");
    };
    const ground = new THREE.Mesh(geo, gMat);
    ground.receiveShadow = true; scene.add(ground);
    // ufka kadar uzanan dış zemin (boşluk görünmesin)
    const outer = new THREE.Mesh(new THREE.RingGeometry(1950, 9000, 64, 1), new THREE.MeshStandardMaterial({ color: 0x55743a, roughness: 1, envMapIntensity: 0.3 }));
    outer.rotation.x = -Math.PI / 2; outer.position.y = 18; scene.add(outer);
    // uzak dağlar
    {
      const segA = 240, segR = 10, R1 = 2500, R2 = 4200, pos = [], col = [], idx = [];
      const cLow = new THREE.Color(0x3c5a34), cMid = new THREE.Color(0x4f6260), cHi = new THREE.Color(0x76838f);
      for (let r = 0; r <= segR; r++) for (let a = 0; a <= segA; a++) {
        const th = (a / segA) * Math.PI * 2, rr = R1 + (R2 - R1) * (r / segR), t = r / segR;
        const prof = Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 1.4;
        const ht = prof * (40 + 230 * Math.pow(fbm(Math.cos(th) * 3 + 5, Math.sin(th) * 3 + 9), 1.6) + 70 * vnoise(th * 14, t * 3));
        pos.push(Math.cos(th) * rr, ht + 10, Math.sin(th) * rr);
        const c = cLow.clone().lerp(cMid, Math.min(1, ht / 260)).lerp(cHi, Math.max(0, (ht - 280) / 260)); col.push(c.r, c.g, c.b);
      }
      for (let r = 0; r < segR; r++) for (let a = 0; a < segA; a++) { const i = r * (segA + 1) + a; idx.push(i, i + 1, i + segA + 1, i + 1, i + segA + 2, i + segA + 1); }
      const mg = new THREE.BufferGeometry(); mg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); mg.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); mg.setIndex(idx); mg.computeVertexNormals();
      scene.add(new THREE.Mesh(mg, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, envMapIntensity: 0.3 })));
    }

    const avoid = []; // ağaç/çim koyulmayacak alanlar (dünya xy dikdörtgenleri)
    if (terrain.kind === "flat") {
      // biçilmiş saha (şeritli)
      const mow = canvasTex(512, 512, (g, w, h) => {
        for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? "#7aa14a" : "#6a923f"; g.fillRect(0, (i * h) / 16, w, h / 16 + 1); }
        const gr = g.createRadialGradient(w / 2, h / 2, w * 0.3, w / 2, h / 2, w * 0.52); gr.addColorStop(0, "rgba(0,0,0,0)"); gr.addColorStop(1, "rgba(0,0,0,1)");
        g.globalCompositeOperation = "destination-out"; g.fillStyle = gr; g.fillRect(0, 0, w, h);
      });
      const mf = new THREE.Mesh(new THREE.PlaneGeometry(260, 200), new THREE.MeshStandardMaterial({ map: mow, transparent: true, opacity: 0.3, roughness: 1, depthWrite: false, envMapIntensity: 0.3, polygonOffset: true, polygonOffsetFactor: -1 }));
      mf.rotation.x = -Math.PI / 2; mf.position.copy(T3([35, -10, 0.0015])); mf.receiveShadow = true; scene.add(mf);
      // pist: asfalt, kenar çizgileri, eşik işaretleri, numaralar
      const rw = canvasTex(256, 2560, (g, w, h) => {
        g.fillStyle = "#3b3f44"; g.fillRect(0, 0, w, h);
        for (let i = 0; i < 26000; i++) { const v = 40 + Math.random() * 60; g.fillStyle = `rgba(${v},${v + 2},${v + 5},.5)`; g.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5); }
        for (let i = 0; i < 40; i++) { g.fillStyle = "rgba(20,20,22,.18)"; g.fillRect(w * 0.3 + Math.random() * w * 0.4, Math.random() * h, 6 + Math.random() * 10, 60 + Math.random() * 200); }
        g.fillStyle = "#e8e8e2"; g.fillRect(8, 0, 6, h); g.fillRect(w - 14, 0, 6, h);
        for (let y = 260; y < h - 260; y += 110) g.fillRect(w / 2 - 3, y, 6, 55);
        for (const top of [true, false]) {
          for (let k = 0; k < 8; k++) g.fillRect(24 + k * 27, top ? 20 : h - 110, 14, 90);
          g.save(); g.translate(w / 2, top ? 175 : h - 175); if (!top) g.rotate(Math.PI);
          g.font = "bold 92px Arial"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(top ? "36" : "18", 0, 0); g.restore();
        }
      });
      const rwMat = new THREE.MeshStandardMaterial({ map: rw, roughness: 0.88, envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
      const TX = window.ANKA_TEX || {};
      if (TX.asphD) {   // gerçek asfalt fotoğrafı (Poly Haven, CC0): renk detayı + normal haritası, 3,5 m'de bir tekrar
        const ld = new THREE.TextureLoader(), aD = ld.load(TX.asphD), aN = ld.load(TX.asphN);
        for (const t of [aD, aN]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); }
        aD.encoding = THREE.sRGBEncoding; rwMat.normalMap = aN; rwMat.normalScale.set(0.9, 0.9);
        rwMat.onBeforeCompile = (sh) => {
          sh.uniforms.tAsph = { value: aD }; sh.uniforms.uRep = { value: new THREE.Vector2(4, 51) };
          sh.fragmentShader = "uniform sampler2D tAsph; uniform vec2 uRep;\n" + sh.fragmentShader
            .replace("#include <map_fragment>", `#include <map_fragment>
              vec3 aph = texture2D( tAsph, vUv * uRep ).rgb; float lm = dot( diffuseColor.rgb, vec3( 0.333 ) );
              diffuseColor.rgb = mix( aph * 0.85, diffuseColor.rgb, smoothstep( 0.35, 0.6, lm ) ) * mix( vec3( 1.0 ), aph * 2.2, 0.35 * smoothstep( 0.35, 0.6, lm ) );`)
            .replace("texture2D( normalMap, vUv )", "texture2D( normalMap, vUv * uRep )");
        };
      }
      const r = new THREE.Mesh(new THREE.PlaneGeometry(14, 180), rwMat);
      r.rotation.x = -Math.PI / 2; r.position.copy(T3([30, -8, 0.003])); r.receiveShadow = true; scene.add(r);
      avoid.push([-62, -16, 122, 0]);
      // pist kenarında ANKA-HUT bayrakları (iki sıra)
      {
        const drawFlag = (g, w, h, logo) => {   // kırmızı zemin, solda logo, sağda ANKA / HUT
          g.fillStyle = "#c8102e"; g.fillRect(0, 0, w, h);
          let tx = w / 2;
          if (logo) { const lh = h * 0.7, lw = lh * logo.width / logo.height; g.drawImage(logo, w * 0.08, (h - lh) / 2, lw, lh); tx = w * 0.08 + lw + (w * 0.92 - lw - w * 0.08) / 2 + w * 0.02; }
          g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = "#ffffff";
          g.font = "900 " + Math.round(h * (logo ? 0.25 : 0.3)) + "px Segoe UI, Arial"; g.fillText("ANKA", tx, h * 0.4);
          g.font = "700 " + Math.round(h * (logo ? 0.17 : 0.19)) + "px Segoe UI, Arial"; g.fillText("HUT", tx, h * 0.66);
        };
        const ft = canvasTex(1024, 640, (g, w, h) => drawFlag(g, w, h, null));
        const fg = new THREE.PlaneGeometry(2.6, 1.6, 32, 10); fg.translate(1.3, 0, 0);
        world.rflags = [];
        const fm = new THREE.MeshStandardMaterial({ map: ft, side: THREE.FrontSide, roughness: 0.8 });
        const cvB = document.createElement("canvas"); cvB.width = 1024; cvB.height = 640; drawFlag(cvB.getContext("2d"), 1024, 640, null);
        const ftB = new THREE.CanvasTexture(cvB); ftB.encoding = THREE.sRGBEncoding; ftB.wrapS = THREE.RepeatWrapping; ftB.repeat.x = -1;   // arka yüz: yazı ters görünmesin
        const fmB = new THREE.MeshStandardMaterial({ map: ftB, side: THREE.BackSide, roughness: 0.8 });
        if (window.ANKA_LOGO) { const im = new Image(); im.onload = () => { for (const tx of [ft, ftB]) { const cv = tx.image; drawFlag(cv.getContext("2d"), cv.width, cv.height, im); tx.needsUpdate = true; } }; im.src = window.ANKA_LOGO; }
        const pm = new THREE.MeshStandardMaterial({ color: 0xe6e9ed, metalness: 0.6, roughness: 0.35 });
        for (const x of [-48, -12, 24, 60, 96]) for (const yy of [-21, 5]) {
          if (Math.hypot(x - terrain.pilot[0], yy - terrain.pilot[1]) < 16) continue;   // pilotun önünü kapatmasın
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 6.5, 8), pm); pole.position.copy(T3([x, yy, 3.25])); pole.castShadow = true; scene.add(pole);
          const ball = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), pm); ball.position.copy(T3([x, yy, 6.55])); scene.add(ball);
          const g1 = fg.clone(); world.rflags.push({ g: g1, ph: Math.random() * 6.28, sp: 0.85 + Math.random() * 0.3 });
          for (const mt of [fm, fmB]) { const f = new THREE.Mesh(g1, mt); f.position.copy(T3([x, yy, 5.6])); f.rotation.y = yy < -8 ? 0 : Math.PI; f.castShadow = mt === fm; scene.add(f); }
        }
        world.rflagBase = fg.attributes.position.array.slice();
        avoid.push([-52, -24, 100, 8]);
      }
      // hangar: kavisli çatı, ön kapı, kırmızı şerit
      const hx = -22, hy = -46;
      const metal = new THREE.MeshStandardMaterial({ color: 0xb8bec6, roughness: 0.45, metalness: 0.55, side: THREE.DoubleSide });
      const endM = new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.7, side: THREE.DoubleSide });
      const hg = new THREE.Group(); hg.position.copy(T3([hx, hy, terrain.h(hx, hy)])); scene.add(hg);   // yerel: X = genişlik, Y = yukarı, −Z = ön (pist tarafı)
      const arch = new THREE.Shape(); arch.moveTo(7, 0); arch.absarc(0, 0, 7, 0, Math.PI, false); arch.lineTo(7, 0);
      const body = new THREE.ExtrudeGeometry(arch, { depth: 16, bevelEnabled: false, curveSegments: 32 }); body.translate(0, 0, -8);
      const shell = new THREE.Mesh(body, [endM, metal]); shell.castShadow = shell.receiveShadow = true; hg.add(shell);   // kapalı tek gövde: çatı + iki uç duvar
      const door = new THREE.Mesh(new THREE.BoxGeometry(8, 5, 0.3), new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      door.position.set(0, 2.5, -8.12); door.castShadow = true; hg.add(door);   // duvardan 25 cm taşan kutu: uzaktan titremez
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.6, 0.3), new THREE.MeshStandardMaterial({ color: 0xc8102e, roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      stripe.position.set(0, 5.6, -8.12); hg.add(stripe);   // şeridin üst kenarında kavis 7,5 m: dışarı taşmaz
      const apron = new THREE.Mesh(new THREE.PlaneGeometry(22, 24), new THREE.MeshStandardMaterial({ color: 0x8d9094, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
      apron.rotation.x = -Math.PI / 2; apron.position.copy(T3([hx + 18, hy, 0.0025])); apron.receiveShadow = true; scene.add(apron);
      avoid.push([hx - 12, hy - 14, hx + 32, hy + 14]); world.hangarRect = [hx - 9, hy - 13, hx + 30, hy + 13];
    }
    // ---- pilot alanı: takım çadırı, masa, yer istasyonu, bayrak ----
    const pl0 = terrain.pilot, ldx = pl0[0] - terrain.launch.x, ldy = pl0[1] - terrain.launch.y, ll = Math.hypot(ldx, ldy) || 1;
    const back = [ldx / ll, ldy / ll], side = [-ldy / ll, ldx / ll];
    const at = (b, s) => [pl0[0] + back[0] * b + side[0] * s, pl0[1] + back[1] * b + side[1] * s];
    {
      const [tx, ty] = at(7, -6), tz = terrain.h(tx, ty), grp = new THREE.Group();
      const red = new THREE.MeshStandardMaterial({ color: 0xc8102e, roughness: 0.75, side: THREE.DoubleSide }), legM = new THREE.MeshStandardMaterial({ color: 0xd9dde2, metalness: 0.5, roughness: 0.4 });
      const roofT = new THREE.Mesh(new THREE.ConeGeometry(2.3, 0.9, 4, 1, true), red); roofT.rotation.y = Math.PI / 4; roofT.position.y = 2.55; roofT.castShadow = true; grp.add(roofT);
      const val = new THREE.Mesh(new THREE.CylinderGeometry(1.63, 1.63, 0.28, 4, 1, true), red); val.rotation.y = Math.PI / 4; val.position.y = 1.98; grp.add(val);
      for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { const lg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.1, 6), legM); lg.position.set(a * 1.15, 1.05, b * 1.15); lg.castShadow = true; grp.add(lg); }
      const table = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.05, 0.7), new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.6 })); table.position.y = 0.75; table.castShadow = true; grp.add(table);
      for (const [a, b] of [[0.62, 0.3], [0.62, -0.3], [-0.62, 0.3], [-0.62, -0.3]]) { const lg = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.75, 5), legM); lg.position.set(a, 0.375, b); grp.add(lg); }
      const lap = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.02, 0.25), new THREE.MeshStandardMaterial({ color: 0x24272c, metalness: 0.4, roughness: 0.4 })); lap.position.set(-0.2, 0.79, 0); grp.add(lap);
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.23), new THREE.MeshBasicMaterial({ color: 0x3d8fe0 })); scr.position.set(-0.2, 0.91, -0.12); scr.rotation.x = -0.25; grp.add(scr);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.25, 0.3), new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.6 })); box.position.set(0.35, 0.9, 0); grp.add(box);
      grp.position.copy(T3([tx, ty, tz])); grp.rotation.y = Math.atan2(back[1], back[0]); scene.add(grp);
      avoid.push([pl0[0] - 14, pl0[1] - 14, pl0[0] + 14, pl0[1] + 14]);
    }

    // ---- ağaçlar: kümelenmiş orman + çalılar, örnek başına renk farkı ----
    // gerçekçi ağaçlar: dişli dal katmanları (çam), üst üste binen yaprak kümeleri (yapraklı); alttan üste koyulaşan renk = sahte gölge
    const tn3 = (x, y, z) => { const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453; return s - Math.floor(s); };
    const tfbm = (x, y, z) => 0.55 * tn3(Math.round(x * 3), Math.round(y * 3), Math.round(z * 3)) + 0.3 * tn3(Math.round(x * 7), Math.round(y * 7), Math.round(z * 7)) + 0.15 * tn3(Math.round(x * 15), Math.round(y * 15), Math.round(z * 15));
    const shade = (g, c, y0, y1, amp) => {   // yüksekliğe göre koyulaşan + benekli renk
      g = g.index ? g.toNonIndexed() : g; const P = g.attributes.position, col = new Float32Array(P.count * 3), C = new THREE.Color(c);
      for (let i = 0; i < P.count; i++) { const t = Math.min(1, Math.max(0, (P.getY(i) - y0) / (y1 - y0))), k = (0.5 + 0.55 * t) * (1 - amp / 2 + amp * tfbm(P.getX(i), P.getY(i), P.getZ(i)));
        col[i * 3] = C.r * k * (0.95 + 0.1 * t); col[i * 3 + 1] = C.g * k; col[i * 3 + 2] = C.b * k * (0.9 + 0.1 * (1 - t)); }
      g.setAttribute("color", new THREE.BufferAttribute(col, 3)); return g;
    };
    const branchLayer = (r, hgt, y, seed) => {   // tek dal katmanı: kenarı dişli, uçları sarkık
      const g = new THREE.ConeGeometry(r, hgt, 22, 4, true), P = g.attributes.position;
      for (let i = 0; i < P.count; i++) { const x = P.getX(i), yy = P.getY(i), z = P.getZ(i), rad = Math.hypot(x, z); if (rad < 1e-4) continue;
        const ang = Math.atan2(z, x), f = rad / r, jag = 0.72 + 0.5 * tn3(Math.round(ang * 22 / 6.283) + seed, seed, 1) * f;
        P.setXYZ(i, x * jag, yy - f * f * 0.35 * hgt * tn3(Math.round(ang * 11), seed, 2), z * jag); }
      g.computeVertexNormals(); g.translate(0, y, 0); return g;
    };
    const spruceParts = [];
    for (let k = 0; k < 8; k++) { const t = k / 7; spruceParts.push(shade(branchLayer(2.4 * (1 - t * 0.8) + 0.25, 2.2 - t * 0.6, 2.4 + t * 6.6, k * 7), 0x2b5229, 1.5, 10, 0.35)); }
    spruceParts.push(shade(new THREE.CylinderGeometry(0.12, 0.3, 4.2, 8).translate(0, 2.1, 0), 0x4a3524, 0, 4, 0.3));
    const conifer = mergeGeos(spruceParts);
    const clump = (r, cx, cy, cz, seed) => {   // yaprak kümesi: gürültüyle şişkin, yumuşak normalli küre
      const g = new THREE.IcosahedronGeometry(r, 3), P = g.attributes.position, N = new Float32Array(P.count * 3);
      for (let i = 0; i < P.count; i++) { const x = P.getX(i), y = P.getY(i), z = P.getZ(i), k = 0.78 + 0.42 * tfbm(x / r + seed, y / r, z / r);
        P.setXYZ(i, x * k + cx, y * k * 0.9 + cy, z * k + cz); const l = Math.hypot(x, y, z); N[i * 3] = x / l; N[i * 3 + 1] = y / l; N[i * 3 + 2] = z / l; }
      g.setAttribute("normal", new THREE.BufferAttribute(N, 3)); return g;
    };
    const decParts = [[1.9, 0, 4.4, 0], [1.5, 1.3, 4.0, 0.4], [1.5, -1.2, 4.2, -0.6], [1.4, 0.3, 5.6, 0.8], [1.3, -0.4, 5.2, -1.2], [1.2, 0.9, 5.4, -0.9], [1.3, -0.8, 3.6, 1.1]]
      .map(([r, x, y, z], i) => shade(clump(r, x, y, z, i * 3.1), 0x4b7d33, 2.4, 7.2, 0.45));
    decParts.push(shade(new THREE.CylinderGeometry(0.16, 0.34, 3.6, 8).translate(0, 1.8, 0), 0x5a4330, 0, 3.6, 0.3));
    decParts.push(shade(new THREE.CylinderGeometry(0.05, 0.1, 1.8, 5).rotateZ(0.7).translate(0.55, 3.2, 0), 0x5a4330, 2, 4, 0.2));
    decParts.push(shade(new THREE.CylinderGeometry(0.05, 0.1, 1.6, 5).rotateZ(-0.8).translate(-0.5, 3.1, 0.2), 0x5a4330, 2, 4, 0.2));
    const decid = mergeGeos(decParts);
    const bush = mergeGeos([tint((() => { const g = new THREE.IcosahedronGeometry(1, 1); const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const k = 0.85 + 0.25 * hash(Math.round(p.getX(i) * 9), Math.round(p.getY(i) * 9 + p.getZ(i) * 5)); p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k); } g.scale(1.3, 0.75, 1.3); g.translate(0, 0.45, 0); return g; })(), 0x55893d)]);
    const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: false, roughness: 0.92, envMapIntensity: 0.35, side: THREE.DoubleSide });
    const spots = { c: [], d: [], b: [] };
    const ok = (x, y) => { if (avoid.some(([a, b, c, d]) => x > a && x < c && y > b && y < d)) return false; if (terrain.kind === "slope" && Math.abs(x - 60) < 110 && Math.abs(y) < 220) return false; return Math.hypot(x, y) > 120 || terrain.kind === "slope"; };
    for (let cI = 0; cI < 22; cI++) {
      const a = rnd() * Math.PI * 2, rr = 170 + rnd() * 1100, cx = Math.cos(a) * rr, cy = Math.sin(a) * rr, n = 30 + Math.floor(rnd() * 70), spread = 20 + rnd() * 55, mix = rnd();
      for (let i = 0; i < n; i++) {
        const x = cx + (rnd() + rnd() + rnd() - 1.5) * spread * 1.4, y = cy + (rnd() + rnd() + rnd() - 1.5) * spread * 1.4;
        if (!ok(x, y)) continue; (rnd() < mix ? spots.c : spots.d).push([x, y]);
      }
    }
    if (terrain.kind === "flat") { // saha kenarında ağaç sırası ve çalılar
      for (let x = -130; x < 220; x += 7 + rnd() * 6) { const y = 95 + rnd() * 8; if (ok(x, y)) spots.d.push([x, y]); const y2 = -120 - rnd() * 8; if (ok(x, y2)) spots.c.push([x, y2]); }
      for (let i = 0; i < 120; i++) { const x = -110 + rnd() * 320, y = (rnd() < 0.5 ? 1 : -1) * (85 + rnd() * 30); if (ok(x, y)) spots.b.push([x, y]); }
    }
    for (let i = 0; i < 260; i++) { const a = rnd() * Math.PI * 2, rr = 140 + rnd() * 900; const x = Math.cos(a) * rr, y = Math.sin(a) * rr; if (ok(x, y)) (rnd() < 0.5 ? spots.c : spots.d).push([x, y]); }
    const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), cc = new THREE.Color();
    for (const [key, gg, sMin, sVar] of [["c", conifer, 0.8, 0.9], ["d", decid, 0.75, 0.8], ["b", bush, 0.6, 0.9]]) {
      const list = spots[key]; if (!list.length) continue;
      const im = new THREE.InstancedMesh(gg, treeMat, list.length);
      list.forEach(([x, y], i) => {
        const s = sMin + rnd() * sVar, hh = terrain.h(x, y);
        qq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
        m4.compose(T3([x, y, hh - 0.1]), qq, new THREE.Vector3(s, s * (0.9 + rnd() * 0.25), s)); im.setMatrixAt(i, m4);
        const kb = 0.75 + rnd() * 0.4; cc.setRGB(kb * (0.9 + rnd() * 0.2), kb, kb * (0.85 + rnd() * 0.2)); im.setColorAt(i, cc);
      });
      im.castShadow = key !== "b"; im.receiveShadow = true; im.frustumCulled = false; scene.add(im);
    }
    // ---- uzun çim öbekleri (pilot çevresinde ve saha kenarında) ----
    {
      const blades = [];
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + 0.3, ox = Math.cos(a) * 0.06, oz = Math.sin(a) * 0.06, h = 0.22 + (k % 3) * 0.08, lean = 0.08;
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute([ox - 0.018, 0, oz, ox + 0.018, 0, oz, ox + Math.cos(a) * lean, h, oz + Math.sin(a) * lean], 3));
        const cb = new THREE.Color(0x4f7530), ct = new THREE.Color(0xa9c46a);
        g.setAttribute("color", new THREE.Float32BufferAttribute([cb.r, cb.g, cb.b, cb.r, cb.g, cb.b, ct.r, ct.g, ct.b], 3));
        g.computeVertexNormals(); blades.push(g);
      }
      const tuft = mergeGeos(blades);
      const nG = 5000, gm = new THREE.InstancedMesh(tuft, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1, envMapIntensity: 0.3 }), nG);
      let k = 0;
      while (k < nG) {
        const a = rnd() * Math.PI * 2, rr = 3 + Math.pow(rnd(), 0.7) * 70, x = pl0[0] + Math.cos(a) * rr, y = pl0[1] + Math.sin(a) * rr;
        if (terrain.kind === "flat" && x > -62 && x < 122 && y > -16 && y < 0) continue;
        const hr = world.hangarRect; if (hr && x > hr[0] && x < hr[2] && y > hr[1] && y < hr[3]) continue;   // hangar ve beton zemin temiz kalsın
        const s = 0.7 + rnd() * 0.9; qq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.28);
        m4.compose(T3([x, y, terrain.h(x, y)]), qq, new THREE.Vector3(s, s * (0.7 + rnd() * 0.8), s)); gm.setMatrixAt(k, m4);
        const kb = 0.75 + rnd() * 0.45; cc.setRGB(kb * (0.95 + rnd() * 0.15), kb, kb * (0.85 + rnd() * 0.15)); gm.setColorAt(k, cc); k++;
      }
      gm.receiveShadow = true; gm.frustumCulled = false; scene.add(gm);
    }
    // ---- bulutlar: gölgeli kümülüs ----
    const cloudTex = canvasTex(512, 256, (g, w, h) => {
      for (let i = 0; i < 70; i++) {
        const t = i / 70, x = 60 + Math.random() * (w - 120), y = 150 - Math.random() * 70 * Math.sin(Math.PI * (x / w)) - t * 10, r = 26 + Math.random() * 44;
        const gr = g.createRadialGradient(x, y - r * 0.25, 0, x, y, r); gr.addColorStop(0, "rgba(255,255,255,.95)"); gr.addColorStop(0.6, "rgba(246,248,252,.75)"); gr.addColorStop(1, "rgba(235,240,246,0)");
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      }
      g.globalCompositeOperation = "source-atop";
      const sh = g.createLinearGradient(0, 60, 0, 230); sh.addColorStop(0, "rgba(255,255,255,0)"); sh.addColorStop(1, "rgba(150,160,178,.6)");
      g.fillStyle = sh; g.fillRect(0, 0, w, h);
    });
    const clouds = [];
    for (let i = 0; i < 46; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex, depthWrite: false, fog: false, opacity: 0.92, toneMapped: false }));
      const a = rnd() * Math.PI * 2, rr = 300 + rnd() * 2600, s = 280 + rnd() * 520;
      sp.position.copy(T3([Math.cos(a) * rr, Math.sin(a) * rr, 260 + rnd() * 320])); sp.scale.set(s, s * 0.5, 1); scene.add(sp); clouds.push(sp);
    }
    // ---- rüzgâr çorabı (pilotun arkasında-yanında) ----
    const [wx, wy] = at(9, 7), wz = terrain.h(wx, wy);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 4, 8), new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.5, roughness: 0.4 }));
    pole.position.copy(T3([wx, wy, wz + 2])); pole.castShadow = true; scene.add(pole);
    const sockT = canvasTex(64, 16, (g, w, h) => { for (let i = 0; i < 5; i++) { g.fillStyle = i % 2 ? "#ffffff" : "#ff5a00"; g.fillRect((i * w) / 5, 0, w / 5 + 1, h); } });
    const sockG = new THREE.CylinderGeometry(0.32, 0.16, 1.6, 12, 1, true); sockG.rotateZ(Math.PI / 2); sockG.translate(-0.8, 0, 0);
    const sock = new THREE.Mesh(sockG, new THREE.MeshStandardMaterial({ map: sockT, side: THREE.DoubleSide, roughness: 0.8 }));
    sock.position.copy(T3([wx, wy, wz + 3.85])); sock.castShadow = true;
    const wd = (wind.windDir || 0) * DEG; sock.rotation.y = Math.PI / 2 - wd + Math.PI; scene.add(sock);
    world = Object.assign(world, { sunDir: SUN, sun, terrain, sky, clouds, sock, sockYaw: sock.rotation.y, windSpeed: wind.windSpeed || 0, windDir: wd, t: 0 });
  }
  // dünya animasyonları: gökyüzü kamerayı izler, bulutlar rüzgârla kayar, bayrak ve rüzgâr çorabı dalgalanır
  function updateWorldFx(dt) {
    if (!world) return;
    world.t += dt; const t = world.t;
    world.sky.position.copy(camera.position);
    const drift = T3([-Math.cos(world.windDir) * (world.windSpeed + 3), Math.sin(world.windDir) * (world.windSpeed + 3), 0]).multiplyScalar(dt);
    for (const c of world.clouds) { c.position.add(drift); if (Math.hypot(c.position.x, c.position.z) > 3200) { c.position.x *= -0.97; c.position.z *= -0.97; } }
    const ws = world.windSpeed;
    world.sock.rotation.y = world.sockYaw + Math.sin(t * 1.7) * 0.12 * (1 + ws * 0.05);
    world.sock.rotation.z = -Math.max(0, 0.9 - ws * 0.12) + Math.sin(t * 2.3) * 0.05;
    if (world.rflags && world.rflags.length) {
      const b = world.rflagBase, L = 2.6;
      for (const F of world.rflags) {
        const p = F.g.attributes.position, tt = t * F.sp + F.ph, gust = 0.55 + 0.45 * Math.sin(tt * 0.45) * Math.sin(tt * 0.23 + 1.3), w = (3.2 + ws * 0.5) * (0.8 + 0.4 * gust); F.q = (F.q || 0) + dt * w * F.sp; const q = F.q;   // dalga fazı birikerek ilerler (hız değişince sıçramasın)
        for (let i = 0; i < p.count; i++) {
          const x = b[3 * i], y = b[3 * i + 1], u = x / L, a = (0.1 + 0.16 * gust) * Math.pow(u, 1.15);
          const z = a * (Math.sin(u * 6.5 - q) + 0.35 * Math.sin(u * 13 - q * 1.6 + y * 1.8) + 0.12 * Math.sin(u * 23 - q * 2.3 + y * 3));
          p.setXYZ(i, x * (1 - 0.05 * Math.abs(z)), y - u * u * (0.32 - 0.22 * gust) + 0.03 * Math.sin(u * 5 - q + y), z);   // uç kısım hafif sarkar
        }
        p.needsUpdate = true; F.g.computeVertexNormals();
      }
    }
  }

  // ================= UÇAK MODELİ =================
  function b64ToArr(b64, T) { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new T(u.buffer); }
  function buildPlaneMesh(def) {
    const root = new THREE.Group(), anims = [], parts = {};
    if (def.customObject) { const o = def.customObject.clone(); root.add(o); return { root, anims, parts }; }
    if (def.customBuild) return def.customBuild();   // oyun uçakları: kendi 3B şekli
    if (def.meshScale) root.scale.setScalar(def.meshScale);   // ölçekli türev (oyun uçakları)
    const surfByVis = {}; def.surfaces.forEach((s) => { if (s.vis) surfByVis[s.vis] = s; });
    for (let p of def.parts) {
      let g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(b64ToArr(p.pos, Float32Array), 3));
      g.setIndex(new THREE.BufferAttribute(b64ToArr(p.idx, Uint32Array), 1));
      g = g.toNonIndexed(); g.computeVertexNormals();
      if (def.recolor) p = Object.assign({}, p, { color: def.recolor(p.color, p.name) });
      const dark = new THREE.Color(p.color).getHSL({}).l < 0.2;
      const mat = new THREE.MeshStandardMaterial({ color: p.color, roughness: dark ? 0.35 : 0.42, metalness: dark ? 0.2 : 0.04, flatShading: true, side: THREE.DoubleSide, envMapIntensity: 0.9 });
      const mesh = new THREE.Mesh(g, mat); mesh.castShadow = true; mesh.receiveShadow = true;
      parts[p.name] = { obj: mesh, mat, orig: new THREE.Color(p.color), detached: false };
      if (p.name === "Propeller") { // dönerken bulanık disk
        const bb = new THREE.Box3().setFromBufferAttribute(g.attributes.position), r = Math.max(bb.max.y - bb.min.y, bb.max.z - bb.min.z) / 2;
        const disc = new THREE.Mesh(new THREE.CircleGeometry(r, 40), new THREE.MeshBasicMaterial({ color: 0x8a9099, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
        disc.rotation.y = Math.PI / 2; disc.position.set((bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, (bb.min.z + bb.max.z) / 2);
        root.add(disc); parts.Propeller.disc = disc;
      }
      if (p.hinge) {
        const a = new THREE.Vector3(...p.hinge[0]), b = new THREE.Vector3(...p.hinge[1]);
        const axis = b.clone().sub(a).normalize();
        const pivot = new THREE.Group(); pivot.position.copy(a);
        mesh.position.copy(a).multiplyScalar(-1); pivot.add(mesh); root.add(pivot);
        const s = surfByVis[p.name];
        let sign = 1;
        if (s) { // + sapma = arka kenar normalin tersi yönüne gitsin
          const te = new THREE.Vector3(-0.05, 0, 0), dsp = axis.clone().cross(te), n = new THREE.Vector3(...s.n);
          sign = dsp.dot(n) < 0 ? 1 : -1;
        }
        anims.push({ pivot, axis, s, sign, prop: p.name === "Propeller", ang: 0, name: p.name });
        parts[p.name].obj = pivot;
      } else root.add(mesh);
    }
    return { root, anims, parts };
  }

  // ================= HASAR GÖRSELLERİ: kararma, kopan parçalar, toz =================
  const SCORCH = new THREE.Color(0x24262b);
  const PART_ZONE = { WheelRight: "GearMain", WheelLeft: "GearMain", NoseStrut: "GearNose" };   // görsel parça → hasar bölgesi
  let debris = [], dust = [];
  const dustTex = (() => { const c = document.createElement("canvas"); c.width = c.height = 64; const g = c.getContext("2d");
    const gr = g.createRadialGradient(32, 32, 2, 32, 32, 30); gr.addColorStop(0, "rgba(150,128,96,.85)"); gr.addColorStop(1, "rgba(150,128,96,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64); const t = new THREE.CanvasTexture(c); return t; })();
  function spawnDust(p3, strength) {
    const n = Math.min(14, 3 + Math.round(strength / 6));
    for (let i = 0; i < n; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTex, transparent: true, depthWrite: false, opacity: 0.8 }));
      sp.position.copy(p3).add(new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.05 + Math.random() * 0.2, (Math.random() - 0.5) * 0.4));
      const s0 = 0.25 + Math.random() * 0.3; sp.scale.set(s0, s0, 1); scene.add(sp);
      dust.push({ sp, v: new THREE.Vector3((Math.random() - 0.5) * 1.6, 0.4 + Math.random() * 1.2, (Math.random() - 0.5) * 1.6), life: 0, max: 1.2 + Math.random() * 0.9, s0 });
    }
  }
  function detachPart(name) {
    const P = mesh.parts[name]; if (!P || P.detached) return;
    P.detached = true;
    const o = P.obj; o.updateWorldMatrix(true, false);
    const wm = o.matrixWorld.clone(); o.parent.remove(o);
    wm.decompose(o.position, o.quaternion, o.scale); scene.add(o);
    if (P.disc) P.disc.visible = false;
    const v = T3(ac.vel).multiplyScalar(0.6).add(new THREE.Vector3((Math.random() - 0.5) * 3, 1 + Math.random() * 2.5, (Math.random() - 0.5) * 3));
    debris.push({ o, v, w: new THREE.Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14), rest: false });
  }
  function clearDamageVisuals() {
    for (const d of debris) scene.remove(d.o);
    for (const d of dust) scene.remove(d.sp);
    debris = []; dust = [];
  }
  function updateDamageVisuals(dt) {
    if (!ac || !mesh || !mesh.parts) return;
    for (const [z, P] of Object.entries(mesh.parts)) {
      const D = ac.dmg[PART_ZONE[z] || z]; if (!D) continue;
      P.mat.color.copy(P.orig).lerp(SCORCH, Math.min(0.75, D.d / 100 * 0.75));
      if (D.gone && !P.detached) detachPart(z);
    }
    // yeni olaylar: toz + kırmızı kenar parlaması
    for (const e of ac.newEvents) {
      if (e.w && (e.kind === "çarpma" || e.kind === "pervane yere vurdu")) spawnDust(T3(e.w), e.amt || 5);
      if ((e.amt || 0) >= 3 || e.kind === "koptu") flashT = 0.6;
    }
    ac.newEvents.length = 0;
    for (const d of debris) {
      if (d.rest) continue;
      d.v.y -= 9.81 * dt; d.o.position.addScaledVector(d.v, dt);
      const q = new THREE.Quaternion().setFromAxisAngle(d.w.clone().normalize(), d.w.length() * dt); d.o.quaternion.premultiply(q);
      const gh = world.terrain.h(-d.o.position.z, -d.o.position.x) + 0.02;
      if (d.o.position.y < gh) { d.o.position.y = gh; d.v.y = -d.v.y * 0.25; d.v.x *= 0.55; d.v.z *= 0.55; d.w.multiplyScalar(0.5); if (d.v.length() < 0.4) d.rest = true; }
    }
    for (let i = dust.length - 1; i >= 0; i--) {
      const d = dust[i]; d.life += dt; const k = d.life / d.max;
      d.sp.position.addScaledVector(d.v, dt); d.v.multiplyScalar(1 - dt * 1.8);
      const s = d.s0 * (1 + k * 4); d.sp.scale.set(s, s, 1); d.sp.material.opacity = 0.8 * (1 - k);
      if (k >= 1) { scene.remove(d.sp); dust.splice(i, 1); }
    }
    if (flashT > 0) { flashT -= dt; $("flash").style.boxShadow = `inset 0 0 160px rgba(200,16,46,${Math.max(0, flashT) * 0.9})`; }
  }
  let flashT = 0, dmgUiT = 0;
  function hudDamage(dt) {
    dmgUiT -= dt; if (dmgUiT > 0) return; dmgUiT = 0.2;
    const list = ac.damageSummary();
    $("dmgbox").style.display = list.length ? "block" : "none";
    $("dmglist").innerHTML = list.slice(0, 8).map((x) => { const sv = ANKA_REPORT.sev(x.d, x.broken);
      return `<div class="dr"><span>${x.label}</span><div class="bb"><i style="width:${x.d}%;background:${sv.c}"></i></div><em>${x.broken ? "✕" : "%" + Math.round(x.d)}</em></div>`; }).join("")
      + (list.length > 8 ? `<div class="dr"><span style="color:#9aa3ae">+${list.length - 8} parça daha</span></div>` : "");
  }
  // ---- hasar raporu ekranı ----
  let reportMode = null, crashT = 0;
  function openReport(mode) {
    reportMode = mode;
    ANKA_REPORT.build(ac, cfg);
    $("rAgain").textContent = mode === "pause" ? "Uçuşa dön" : "Yeniden fırlat";
    $("report").classList.add("on"); $("report").scrollTop = 0;
    $("pause").classList.remove("on"); $("hud").style.visibility = "hidden";
  }
  function closeReport() { $("report").classList.remove("on"); reportMode = null; $("hud").style.visibility = ""; }
  $("rSave").onclick = () => { const n = ANKA_REPORT.save(); if (n) { $("rSave").textContent = "Kaydedildi ✓ (İndirilenler)"; setTimeout(() => ($("rSave").textContent = "Raporu kaydet (.html)"), 2500); } };
  $("rAgain").onclick = () => { const m = reportMode; closeReport(); if (m === "pause") { paused = false; } else relaunch(); };
  $("rMenu").onclick = () => { stopSitl(); closeReport(); paused = false; $("pause").classList.remove("on"); running = false; $("hud").classList.remove("on"); fillMain(); show("main"); };
  $("pReport").onclick = () => openReport("pause");
  function rebuildPlane() {
    clearDamageVisuals();
    if (mesh) scene.remove(mesh.root);
    mesh = buildPlaneMesh(ac.def); scene.add(mesh.root);
    crashT = 0; flashT = 0; $("flash").style.boxShadow = "none";
  }

  // ================= KUMANDA =================
  const keys = {};
  window.addEventListener("keydown", (e) => { keys[e.code] = true; onKey(e); });
  window.addEventListener("keyup", (e) => { keys[e.code] = false; });
  const kb = { roll: 0, pitch: 0, yaw: 0, thr: 0 };
  let usingPad = false, padHint = false, lastPadMode = null;
  function applyPadMode(m) {   // kumandadaki mod anahtarı
    if (!running || sitl || !ac) return;
    if (m === "otonom") { if (!auto) startAuto(); return; }
    if (auto) stopAuto("KONTROL SENDE", "Mod anahtarı: " + (m === "manuel" ? "Manuel" : "Yardımlı"));
    S.assist = m !== "manuel"; modeLabel();
  }
  function padState() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.axes && p.axes.length >= 2) return p;
    return null;
  }
  // PS / Xbox oyun kolu (standart eşleme): kalibrasyonsuz çalışır
  const GP_DZ = 0.12;
  function gpRead(p) {
    const ax = (i) => { const x = p.axes[i] || 0, a = Math.abs(x); return a < GP_DZ ? 0 : Math.sign(x) * (a - GP_DZ) / (1 - GP_DZ); };
    const bv = (i) => (p.buttons[i] ? p.buttons[i].value || (p.buttons[i].pressed ? 1 : 0) : 0);
    return { r: ax(0), p: ax(1), y: ax(2), up: bv(7), down: bv(6), pause: bv(9) > 0.5 };
  }
  const isGp = (p) => p && p.mapping === "standard";
  let gpPausePrev = false, gpHint = false;
  const expo = (x) => { x = Math.max(-1, Math.min(1, x)); return ((1 - S.expo) * x + S.expo * x * x * x) * S.rate; };
  function readInput(dt) {
    const pad = padState();
    const ramp = (cur, tgt, r) => cur + Math.max(-r * dt, Math.min(r * dt, tgt - cur));
    kb.roll = ramp(kb.roll, (keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0), 4);
    kb.pitch = ramp(kb.pitch, (keys.ArrowDown ? 1 : 0) - (keys.ArrowUp ? 1 : 0), 4);
    kb.yaw = ramp(kb.yaw, (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0), 4);
    if (keys.KeyW || keys.ShiftLeft) kb.thr = Math.min(1, kb.thr + dt * 0.7);
    if (keys.KeyS || keys.ControlLeft) kb.thr = Math.max(0, kb.thr - dt * 0.7);
    let r = kb.roll, p = kb.pitch, y = kb.yaw, t = kb.thr;
    let padMoved = false;
    if (pad && calOk(pad)) {
      const v = calRead(pad), anyKey = Math.abs(kb.roll) + Math.abs(kb.pitch) + Math.abs(kb.yaw) > 0.01;
      usingPad = true;
      if (!anyKey) { r = v.r; p = S.invPitch ? -v.p : v.p; y = v.y; }
      if (!(keys.KeyW || keys.KeyS)) { t = v.t; kb.thr = t; }
      if (auto && auto.padT0 == null) auto.padT0 = v.t;
      padMoved = auto ? Math.abs(v.t - auto.padT0) > 0.2 : false;
      if (v.mode && v.mode !== lastPadMode) { lastPadMode = v.mode; applyPadMode(v.mode); }
    } else if (isGp(pad)) {
      const v = gpRead(pad), anyKey = Math.abs(kb.roll) + Math.abs(kb.pitch) + Math.abs(kb.yaw) > 0.01;
      usingPad = true;
      if (!anyKey) { r = v.r; p = S.invPitch ? -v.p : v.p; y = v.y; }
      kb.thr = Math.max(0, Math.min(1, kb.thr + (v.up - v.down) * dt * 0.8)); t = kb.thr;
      if (v.pause && !gpPausePrev && running) togglePause(); gpPausePrev = v.pause;
      if (!gpHint && running) { gpHint = true; setMsg("OYUN KOLU HAZIR", "Sol çubuk: yatır ve burnu kaldır/indir · R2: gaz ver · L2: gaz azalt · Sağ çubuk: yerde sağa-sola"); setTimeout(() => setMsg(null), 4500); }
    } else if (pad && !padHint && running) { padHint = true; setMsg("KUMANDA ALGILANDI", "RC kumandası için: menüden Kumanda ayarları → Ayarlamaya başla. O zamana kadar klavye çalışır."); setTimeout(() => setMsg(null), 3500); }
    const cl = (x) => Math.max(-1, Math.min(1, x)), tt = Math.max(0, Math.min(1, t));
    if (auto && ac && !sitl) {
      const touched = Math.abs(r) > 0.35 || Math.abs(p) > 0.35 || Math.abs(y) > 0.35 || keys.KeyW || keys.KeyS || padMoved;
      if (touched && auto.armedT > 1) stopAuto("KONTROL SENDE", "Otonom bırakıldı · O ile tekrar aç");
      else return assist(ac, auto.update());
    }
    if (GAME() && ac && !sitl) return GAME().input(ac, [cl(r), cl(p), cl(y), tt]);   // oyun: hafif destek, akrobasi serbest
    if (S.assist && ac && !sitl) return assist(ac, [cl(r), cl(p), cl(y), tt]);   // yardımlı uçuş: tuş = açı isteği, bırakınca düzler
    return [expo(r), expo(p), expo(y), tt];
  }

  // ================= DURUM =================
  const MODELS = window.ANKA_MODELS.slice();
  const SCENERIES = [{ id: "flat", title: "Düz alan", info: "Geniş çimen alan, pist ve hangar. Motorlu eğitim için.", icon: "🛬" },
    { id: "slope", title: "Yamaç", info: "Rüzgâra karşı tepe — yamaçtan yükselen havada süzülme.", icon: "⛰️" }];
  let ac = null, mesh = null, camMode = 0, paused = false, running = false, cfg = null, camPos = null, auto = null, wpGroup = null;
  const CAMS = ["Pilot (yerden)", "Takip", "Burun kamerası"];

  function startFlight(c) {
    cfg = c;
    const def = MODELS.find((m) => m.id === c.plane) || MODELS[0];
    const terrain = makeTerrain(c.scenery);
    buildWorld(terrain, c);
    ac = new Aircraft(def, terrain, { windSpeed: c.windSpeed, windDir: c.windDir, turbulence: c.turb });
    debris = []; dust = []; mesh = null; rebuildPlane();
    kb.thr = 0; camPos = null;
    ac.reset(true); kb.thr = c.scenery === "slope" || def.wheels ? 0 : 0.6;
    show(null); closeReport(); $("hud").classList.add("on"); $("brand").style.display = "none";
    $("hPlane").textContent = def.title; $("hWind").textContent = `${c.windSpeed.toFixed(1)} m/s · ${c.windDir}°`;
    running = true; paused = false; setMsg(null);
    auto = null; wpGroup = null;
    $("helpLaunch").textContent = def.wheels && ac.terrain.runway ? "pist başı" : "fırlat"; modeLabel();
    if (c.auto && !sitl) { setTimeout(startAuto, 400); return; }
    if (def.wheels && ac.terrain.runway && !sitl) { setMsg("PİSTTE HAZIR", S.assist ? "W ile tam gaz · ~65 km/sa'te ↓ basılı tut (burun en fazla 20° kalkar) · A/D ile yerde yönlendir · F: manuel" : "W ile tam gaz · ~70 km/sa civarı ↓ tuşuna KISA dokun · A/D ile yerde yönlendir · F: yardımlı"); setTimeout(() => { if (ac && ac.onGround && !ac.crashed) setMsg(null); }, 5000); }
  }

  function relaunch() { if (!ac) return; if (sitl) { sitlCmd("reset"); setMsg(null); return; } const wasAuto = !!auto; stopAuto(); ac.reset(true); rebuildPlane(); kb.thr = cfg.scenery === "slope" || ac.def.wheels ? 0 : 0.6; camPos = null; setMsg(null); if (wasAuto) startAuto(); }
  // ---- yerleşik otonom görev ----
  function startAuto() {
    if (!ac || sitl) return;
    if (ac.terrain.kind !== "flat") { setMsg("OTONOM GÖREV", "Otonom görev düz alanda uçulur (pist gerekli)"); setTimeout(() => setMsg(null), 2200); return; }
    if (ac.crashed || (ac.onGround && !(ac.def.wheels && ac.terrain.runway))) { ac.reset(true); rebuildPlane(); }   // E1: elden atılır
    auto = new Autopilot(ac); auto.armedT = 0; auto.shown = false;
    buildWaypoints(); modeLabel(); $("hTaskBox").style.display = "";
    setMsg("OTONOM GÖREV", (ac.def.wheels ? "Pistten kalkış" : "Elden atış") + " → 3 görev noktası → piste iniş · yön tuşu / W-S: kontrolü al · O: kapat");
    setTimeout(() => { if (auto && !auto.done) setMsg(null); }, 3500);
  }
  function stopAuto(t, p) {
    if (!auto) return;
    auto = null; if (ac) { ac.brake = false; kb.thr = ac.throttle; }
    if (wpGroup) { scene.remove(wpGroup); wpGroup = null; }
    modeLabel(); $("hTaskBox").style.display = "none";
    if (t) { setMsg(t, p); setTimeout(() => setMsg(null), 2200); }
  }
  function buildWaypoints() {
    if (wpGroup) scene.remove(wpGroup);
    wpGroup = new THREE.Group(); const T = ac.terrain, big = ac.def.mass > 2.5;
    const pts = [T3([auto.base.x, auto.base.y, T.h(auto.base.x, auto.base.y) + 1])];
    auto.wps.forEach((w, k) => {
      const gz = T.h(w.x, w.y), p3 = T3([w.x, w.y, gz + Math.max(1.5, w.alt)]); pts.push(p3);
      const last = k === auto.wps.length - 1;
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
      let m;
      if (last) { m = new THREE.Mesh(new THREE.RingGeometry(3, 4.2, 40), mat); m.rotation.x = -Math.PI / 2; m.position.copy(T3([w.x, w.y, gz + 0.06])); }
      else {
        m = new THREE.Mesh(new THREE.TorusGeometry(big ? 9 : 7, 0.45, 8, 40), mat); m.position.copy(p3);
        const prev = k === 0 ? auto.base : auto.wps[k - 1]; m.rotation.y = Math.atan2(-(w.y - prev.y), w.x - prev.x);   // halka uçuş yönüne dik
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, Math.max(1, w.alt), 6), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25 }));
        pole.position.copy(T3([w.x, w.y, gz + w.alt / 2])); wpGroup.add(pole);
      }
      m.userData.k = k; wpGroup.add(m);
    });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0xffd23f, dashSize: 6, gapSize: 4, transparent: true, opacity: 0.8 }));
    line.computeLineDistances(); wpGroup.add(line); scene.add(wpGroup);
  }
  function updateAuto(dt) {
    if (!auto) return;
    auto.armedT += dt;
    $("hTask").textContent = auto.status();
    if (wpGroup) wpGroup.children.forEach((m) => { if (m.userData.k === undefined) return; const k = m.userData.k;
      m.material.color.set(k < auto.i ? 0x3ccf6e : k === auto.i ? 0xffd23f : 0xffffff); m.material.opacity = k < auto.i ? 0.35 : 0.9; });
    if (auto.done && !auto.shown) {
      auto.shown = true; const d = ac.damageSummary();
      setMsg("OTONOM GÖREV TAMAM ✓", (d.length ? `${d.length} parça hasarlı — H: rapor` : "Hasar yok") + ` · ${Math.floor(ac.time / 60)}:${String(Math.floor(ac.time % 60)).padStart(2, "0")} · Boşluk: tekrar`);
    }
    if (ac.crashed) stopAuto();
  }
  function setMsg(t, p) { if (!t) { $("msg").style.display = "none"; return; } $("msgT").textContent = t; $("msgP").textContent = p || ""; $("msg").style.display = "block"; }
  function onKey(e) {
    if (!running) return;
    if (reportMode) { // rapor açıkken: Boşluk = yeniden fırlat / uçuşa dön, Esc = kapat
      if (e.code === "Space" || e.code === "Escape") { e.preventDefault(); $("rAgain").click(); }
      return;
    }
    if (e.code === "Escape" || e.code === "KeyP") togglePause();
    if (paused) return;
    if (GAME()) {   // oyunda: otonom ve rapor kapalı, Boşluk/R = turu baştan başlat
      if (e.code === "KeyO" || e.code === "KeyH" || e.code === "KeyF") return;
      if (e.code === "Space" || e.code === "KeyR") { e.preventDefault(); GAME().restart(); return; }
    }
    if (e.code === "Space") { e.preventDefault(); if (sitl) sitlCmd(sitl.last && sitl.last.held ? "throw" : "reset"); else relaunch(); }
    if (e.code === "KeyH") { paused = true; openReport("pause"); }
    if (e.code === "KeyR" && sitl) { sitlCmd("reset"); return; }
    if (e.code === "KeyR") { stopAuto(); ac.reset(false); rebuildPlane(); kb.thr = 0; camPos = null; setMsg(null); }
    if (e.code === "KeyO") { if (auto) stopAuto("OTONOM KAPALI", "Kontrol sende"); else startAuto(); }
    if (e.code === "KeyC") camMode = (camMode + 1) % CAMS.length;
    if (e.code === "KeyF") { S.assist = !S.assist; saveS(); modeLabel(); setMsg(S.assist ? "YARDIMLI UÇUŞ" : "MANUEL UÇUŞ", S.assist ? "Tuşu bırakınca uçak kendini düzler · en fazla 45° yatış, 20° burun" : "Yüzeyler doğrudan — bırakınca düzelmez"); setTimeout(() => setMsg(null), 1800); }
  }
  function modeLabel() { $("hMode").textContent = sitl ? "ArduPilot" : auto ? "Otonom" : S.assist ? "Yardımlı" : "Manuel"; }
  function togglePause() { paused = !paused; $("pause").classList.toggle("on", paused); }

  // ================= DÖNGÜ =================
  let last = performance.now();
  const tmp = new THREE.Vector3();
  // kare hızı: sınır ve gösterge
  let nextDraw = 0, fpsN = 0, fpsT = 0;
  const fpsEl = document.createElement("div"); fpsEl.id = "fpsBox";
  fpsEl.style.cssText = "position:fixed;left:8px;top:8px;z-index:50;font:600 13px Bahnschrift,Segoe UI,sans-serif;color:#fff;background:rgba(17,19,21,.75);padding:3px 8px;pointer-events:none;display:none";
  document.body.appendChild(fpsEl);
  // hangi ekran kartı çiziyor: yazılımla çizim (SwiftShader vb.) 10 FPS'te takılır
  const gpuName = (() => { try { const gl = renderer.getContext(), x = gl.getExtension("WEBGL_debug_renderer_info"); return String(x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)); } catch (e) { return "?"; } })();
  const gpuShort = gpuName.replace(/^ANGLE \(/, "").replace(/\)$/, "").replace(/Direct3D.*$/i, "").replace(/\s*\(0x[0-9a-f]+\)/i, "").replace(/^(NVIDIA|AMD|Intel),\s*/i, "").replace(/,\s*$/, "").trim().slice(0, 60);
  const softGpu = /swiftshader|software|llvmpipe|basic render/i.test(gpuName);
  let softWarned = false;
  function perfTick(now) {
    fpsN++; if (!fpsT) fpsT = now;
    if (now - fpsT < 1000) return;
    const f = (fpsN * 1000) / (now - fpsT); fpsN = 0; fpsT = now;
    fpsEl.style.display = S.showFps ? "block" : "none"; if (S.showFps) fpsEl.textContent = Math.round(f) + " FPS · " + gpuShort;
    if (softGpu && running && !softWarned) { softWarned = true; setMsg("EKRAN KARTI KULLANILMIYOR", "Oyun işlemciyle çiziliyor, bu yüzden yavaş. Ekran kartı sürücüsünü güncelle; tarayıcıda Ayarlar → Sistem → Donanım hızlandırmayı aç."); setTimeout(() => setMsg(null), 7000); }
  }
  function loop(now) {
    requestAnimationFrame(loop);
    if (S.fpsCap) {   // kare hızı sınırı: zamanı gelmeyen kareyi atla
      const iv = 1000 / S.fpsCap;
      if (now < nextDraw - 1) return;
      nextDraw = Math.max(nextDraw + iv, now - iv);
    }
    perfTick(now);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!running) { renderMenuBg(dt); return; }
    let inp = readInput(dt);
    if (sitl) inp = [ac.defl[0], ac.defl[1], ac.defl[2], ac.throttle];   // çubuklar: ArduPilot'un verdiği kumanda
    if (!paused && ac) {
      const n = Math.max(1, Math.round(dt / (1 / 400))), h = dt / n;
      if (!sitl) for (let i = 0; i < n; i++) ac.step(h, inp);
      if (ac.crashed) {
        if ($("msg").style.display === "none") setMsg("KAZA!", GAME() ? ac.crashWhy : `${ac.crashWhy} · rapor hazırlanıyor…`);
        crashT += dt;
        if (crashT > (GAME() ? 2.6 : 1.6) && !reportMode) { setMsg(null); if (GAME()) GAME().crashed(); else openReport("end"); }
      }
    }
    // model
    mesh.root.position.copy(T3(ac.pos));
    mesh.root.quaternion.copy(qT(ac.q));
    for (const a of mesh.anims) {
      if (mesh.parts[a.name] && mesh.parts[a.name].detached) continue;
      if (a.prop) {
        a.ang += ac.rpmFrac * 120 * dt; a.pivot.quaternion.setFromAxisAngle(a.axis, a.ang);
        const P = mesh.parts.Propeller; if (P && P.disc) { P.disc.material.opacity = Math.min(0.16, ac.rpmFrac * 0.3); P.mat.opacity = 1; }
        continue;
      }
      if (/^Wheel/.test(a.name)) {   // teker: yere göre hızla döner
        const fw = Q.rot(ac.q, [1, 0, 0]), gs = ac.vel[0] * fw[0] + ac.vel[1] * fw[1];
        a.ang += (ac.onGround ? gs / 0.04 : a.spin || 0) * dt; a.spin = ac.onGround ? gs / 0.04 : (a.spin || 0) * 0.98;
        a.pivot.quaternion.setFromAxisAngle(a.axis, (a.name === "WheelLeft" ? -1 : 1) * a.ang); continue;
      }
      if (a.name === "NoseStrut") { a.pivot.quaternion.setFromAxisAngle(a.axis, -(ac.steerAng || 0) * DEG); continue; }
      if (!a.s) continue;
      let dl = 0; for (const [ch, g] of a.s.ctrl) dl += ac.defl[ch] * g * a.s.maxDeg * DEG;
      a.pivot.quaternion.setFromAxisAngle(a.axis, a.sign * dl);
    }
    // güneş gölgesi uçağı izlesin
    const p3 = T3(ac.pos);
    world.sun.position.copy(p3).addScaledVector(world.sunDir, 160); world.sun.target.position.copy(p3);
    // kamera
    $("hCam").textContent = CAMS[camMode];
    const span = ac.def.span || 1.4;
    if (camMode === 0) {
      const pl = world.terrain.pilot, eye = [pl[0], pl[1], world.terrain.h(pl[0], pl[1]) + 1.7];
      camera.position.copy(T3(eye)); camera.up.set(0, 1, 0); camera.lookAt(p3);
      const dist = Math.max(1, camera.position.distanceTo(p3));
      camera.fov = S.autozoom ? Math.max(10, Math.min(60, 2 * Math.atan(span * 3.2 / dist) / DEG)) : 55;
    } else if (camMode === 1) {
      const ch = (ac.def.cam && ac.def.cam.chase) || 2.5;
      const v = ac.vel, hv = Math.hypot(v[0], v[1]);
      const dir = hv > 2 ? [v[0] / hv, v[1] / hv] : (() => { const f = Q.rot(ac.q, [1, 0, 0]); const l = Math.hypot(f[0], f[1]) || 1; return [f[0] / l, f[1] / l]; })();
      const want = T3([ac.pos[0] - dir[0] * ch * 2.2, ac.pos[1] - dir[1] * ch * 2.2, ac.pos[2] + ch * 0.6]);
      camPos = camPos ? camPos.lerp(want, Math.min(1, dt * 4)) : want.clone();
      const gh = world.terrain.h(-camPos.z, -camPos.x) + 0.5; if (camPos.y < gh) camPos.y = gh;
      camera.position.copy(camPos); camera.up.set(0, 1, 0); camera.lookAt(p3); camera.fov = 60;
    } else {
      const nose = Q.rot(ac.q, [ac.def.span * 0.18, 0, 0.02]), fwd = Q.rot(ac.q, [1, 0, 0]), up = Q.rot(ac.q, [0, 0, 1]);
      camera.position.copy(T3([ac.pos[0] + nose[0], ac.pos[1] + nose[1], ac.pos[2] + nose[2]]));
      camera.up.copy(T3(up)); tmp.copy(T3([ac.pos[0] + fwd[0] * 50, ac.pos[1] + fwd[1] * 50, ac.pos[2] + fwd[2] * 50])); camera.lookAt(tmp); camera.fov = 75;
    }
    camera.updateProjectionMatrix();
    mesh.root.visible = camMode !== 2;
    updateDamageVisuals(dt);
    updateWorldFx(dt);
    renderer.render(scene, camera);
    hud(inp);
    hudDamage(dt);
    updateAuto(dt);
    if (GAME()) GAME().tick(dt, paused);
  }
  function hud(inp) {
    const t = ac.telemetry();
    $("tSpd").textContent = `${(t.airspeed * 3.6).toFixed(0)} km/s`.replace("km/s", "km/sa");
    $("tAlt").textContent = `${t.alt.toFixed(1)} m`;
    $("tVz").textContent = `${t.vz >= 0 ? "+" : ""}${t.vz.toFixed(1)} m/s`;
    $("tThr").textContent = `${Math.round(t.throttle * 100)} %`;
    $("tBat").textContent = `${Math.round(t.battery * 100)} %`;
    $("tBat").style.color = t.battery < 0.2 ? "#ff6b6b" : "#fff";
    const m = Math.floor(t.time / 60), s = Math.floor(t.time % 60);
    $("tTime").textContent = `${m}:${s.toString().padStart(2, "0")}`;
    $("sThr").style.height = `${inp[3] * 100}%`;
    const st = (el, x, y) => { el.style.left = `${50 + x * 42}%`; el.style.top = `${50 - y * 42}%`; };
    st($("sL"), inp[2], inp[3] * 2 - 1); st($("sR"), inp[0], -inp[1]);
  }

  // ================= MENÜ ARKA PLANI (dönen uçak) =================
  let bgScene = null, bgCam = null, bgPlane = null, bgT = 0;
  function renderMenuBg(dt) {
    if (!bgScene) {
      bgScene = new THREE.Scene();
      bgScene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 0.9));
      const dl = new THREE.DirectionalLight(0xffffff, 1.0); dl.position.set(3, 5, 4); bgScene.add(dl);
      bgCam = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.05, 100);
      bgPlane = buildPlaneMesh(MODELS.find((m) => m.id === "V1") || MODELS[0]).root;
      bgPlane.quaternion.copy(qM); bgScene.add(bgPlane);
    }
    bgT += dt;
    renderer.setClearColor(0x000000, 0);
    bgCam.aspect = window.innerWidth / window.innerHeight; bgCam.updateProjectionMatrix();
    bgCam.position.set(Math.sin(bgT * 0.25) * 3.6, 1.4 + Math.sin(bgT * 0.2) * 0.3, Math.cos(bgT * 0.25) * 3.6);
    bgCam.lookAt(0.6, 0, 0);
    renderer.render(bgScene, bgCam);
  }

  // ================= EKRANLAR =================
  function show(id) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("on", s.id === id));
    $("brand").style.display = (id === "splash" || id === "main" || id === "custom" || id === "upload" || id === "settings") ? "block" : "none";
    renderer.domElement.style.opacity = id === "main" ? 0.55 : id ? 0.25 : 1;
  }
  document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => { if (b.dataset.go === "custom") fillCustom(); if (b.dataset.go === "settings") fillSettings(); show(b.dataset.go); }));

  const SCEN = [
    { title: "Eğitim uçuşu", info: "E1 Kılıç · düz alan · hafif rüzgâr. Kalkış, tur atma, iniş çalış.", plane: "E1", scenery: "flat", windSpeed: 2, windDir: 0, turb: 0.15 },
    { title: "Yarışma provası", info: "V1 Kılıç · pistten kalkış (üç tekerlekli) · orta rüzgâr. 5,3 kg yarışma uçağını tanı.", plane: "V1", scenery: "flat", windSpeed: 4, windDir: 20, turb: 0.25 },
    { title: "Yamaç uçuşu", info: "E1 Kılıç · yamaç · 7 m/s rüzgâr. Motorsuz süzülmeyi öğren.", plane: "E1", scenery: "slope", windSpeed: 7, windDir: 0, turb: 0.2 },
    { title: "Otonom görev", info: "V1 kendi kendine uçar: pistten kalkış → 3 görev noktası → piste iniş. Yön tuşuyla kontrolü al, O ile geri ver.", plane: "V1", scenery: "flat", windSpeed: 3, windDir: 10, turb: 0.15, auto: true },
  ];
  function fillMain() {
    const g = $("scenarios"); g.innerHTML = "";
    SCEN.forEach((s) => {
      const m = MODELS.find((x) => x.id === s.plane);
      const b = document.createElement("button"); b.className = "card";
      b.innerHTML = `<img src="${m.thumb}"><div><h3>${s.title}</h3><p>${s.info}</p></div>`;
      b.onclick = () => startFlight(s); g.appendChild(b);
    });
  }
  let sel = { plane: "E1", scenery: "flat" };
  function fillCustom() {
    const gp = $("planes"); gp.innerHTML = "";
    MODELS.forEach((m) => {
      const b = document.createElement("button"); b.className = "card" + (sel.plane === m.id ? " sel" : "");
      b.innerHTML = `${m.thumb ? `<img src="${m.thumb}">` : `<div class="ico">✈</div>`}<div><h3>${m.title}</h3><p>${m.info || ""}<br>${m.span} m · ${m.mass} kg</p></div>`;
      b.onclick = () => { sel.plane = m.id; fillCustom(); }; gp.appendChild(b);
    });
    const gs = $("sceneries"); gs.innerHTML = "";
    SCENERIES.forEach((s) => {
      const b = document.createElement("button"); b.className = "card" + (sel.scenery === s.id ? " sel" : "");
      b.innerHTML = `<div class="ico">${s.icon}</div><div><h3>${s.title}</h3><p>${s.info}</p></div>`;
      b.onclick = () => { sel.scenery = s.id; fillCustom(); }; gs.appendChild(b);
    });
  }
  ["windSpeed", "windDir", "turb"].forEach((id) => {
    const f = () => ($(id + "V").textContent = id === "windSpeed" ? `${$(id).value} m/s` : id === "windDir" ? `${$(id).value}°` : $(id).value);
    $(id).addEventListener("input", f); f();
  });
  $("flyCustom").onclick = () => startFlight({ plane: sel.plane, scenery: sel.scenery, windSpeed: +$("windSpeed").value, windDir: +$("windDir").value, turb: +$("turb").value });

  // ---- ayarlar + KUMANDA KALİBRASYONU ----
  // Sihirbaz: ortala → gaz aşağı/yukarı → kanatçık → irtifa → istikamet → (mod anahtarı). Eksen, yön, orta nokta ve uçlar kaydedilir.
  const CH = [["roll", "Sağa-sola yatış"], ["pitch", "Burun aşağı-yukarı"], ["yaw", "Yerde sağa-sola"], ["thr", "Gaz"]];
  const WZ = [
    { k: "rest", t: "1 / 6 · Başlangıç", d: "Sol çubuğu EN AŞAĞI çek (gaz kapalı). Sağ çubuğa dokunma, ortada kalsın. Anahtarlar normal konumda olsun. Sonra İleri." },
    { k: "thr", t: "2 / 6 · Gaz (sol çubuk ileri-geri)", d: "Sol çubuğu yavaşça EN YUKARI it, sonra tekrar EN AŞAĞI çek. Sonra İleri." },
    { k: "roll", t: "3 / 6 · Yatış (sağ çubuk sağa-sola)", d: "Sağ çubuğu önce sonuna kadar SAĞA, sonra sonuna kadar SOLA it, sonra bırak. Sonra İleri." },
    { k: "pitch", t: "4 / 6 · Burun (sağ çubuk ileri-geri)", d: "Sağ çubuğu önce KENDİNE ÇEK (burun kalkar), sonra sonuna kadar İLERİ it, sonra bırak. Sonra İleri." },
    { k: "yaw", t: "5 / 6 · Yerde yön (sol çubuk sağa-sola)", d: "Sol çubuğu önce sonuna kadar SAĞA, sonra SOLA it, sonra bırak. Sonra İleri." },
    { k: "mode", t: "6 / 6 · Mod anahtarı (isteğe bağlı)", d: "Uçuş modunu değiştirmek istediğin anahtarı tüm konumlarına getir, sonra normal konuma al. Anahtar kullanmayacaksan Atla. (3 konum: Manuel / Yardımlı / Otonom · 2 konum: Yardımlı / Otonom)" },
  ];
  let wz = null;   // sihirbaz durumu
  const padSig = (p) => (p ? p.id : "");
  function calRead(p) {   // kalibre edilmiş kumanda değerleri: r,p,y ∈ [-1,1], t ∈ [0,1], mode
    const C = S.cal, dz = C.dz ?? 0.04;
    const st = (c) => {
      if (!c) return 0;
      const raw = p.axes[c.axis] ?? c.center; let v = raw - c.center;
      v = v >= 0 ? v / Math.max(0.05, c.max - c.center) : v / Math.max(0.05, c.center - c.min);
      v = Math.max(-1, Math.min(1, v)) * (c.sign || 1);
      return Math.abs(v) < dz ? 0 : Math.sign(v) * (Math.abs(v) - dz) / (1 - dz);
    };
    const T = C.thr; let t = 0;
    if (T) { const raw = p.axes[T.axis] ?? T.lo; t = Math.max(0, Math.min(1, (raw - T.lo) / ((T.hi - T.lo) || 1))); if (t < 0.03) t = 0; }
    let mode = null;
    if (C.mode) {
      const M = C.mode, v = M.btn != null ? (p.buttons[M.btn] && p.buttons[M.btn].pressed ? 1 : -1) : (p.axes[M.axis] ?? 0);
      const f = (v - M.lo) / ((M.hi - M.lo) || 1);
      mode = M.pos3 ? (f < 0.33 ? "manuel" : f < 0.67 ? "yardimli" : "otonom") : (f < 0.5 ? "yardimli" : "otonom");
    }
    return { r: st(C.roll), p: st(C.pitch), y: st(C.yaw), t, mode };
  }
  function calOk(p) { return p && S.cal && S.cal.ok && S.cal.device === padSig(p); }
  function wzRender() {
    const s = WZ[wz.i];
    $("wzTitle").textContent = s.t; $("wzText").textContent = s.d;
    $("wzSkip").style.display = s.k === "mode" ? "" : "none";
    $("wzMsg").textContent = "";
  }
  function wzStart() {
    const p = padState();
    if (!p) { $("calInfo").textContent = "Kumanda görünmüyor: USB ile bağla, joystick/HID moduna al ve bir çubuğu oynat (tarayıcı ancak oynatınca görür)."; return; }
    wz = { i: 0, dev: padSig(p), cal: { device: padSig(p), dz: 0.04 } };
    $("wizard").style.display = "block"; $("calInfo").textContent = ""; wzRender();
  }
  function wzTrack(p) {   // adım boyunca her eksenin min/max/ilk sapma yönünü izle
    const s = wz.st || (wz.st = { min: p.axes.slice(), max: p.axes.slice(), first: p.axes.map(() => 0), btn: p.buttons.map((b) => b.pressed) });
    p.axes.forEach((v, i) => {
      s.min[i] = Math.min(s.min[i], v); s.max[i] = Math.max(s.max[i], v);
      const base = wz.rest ? wz.rest[i] : 0;
      if (!s.first[i] && Math.abs(v - base) > 0.4) s.first[i] = Math.sign(v - base);
      const h = (s.hist || (s.hist = {}))[i] || (s.hist[i] = []); if (h.length < 600) h.push(v);
    });
    p.buttons.forEach((b, i) => { if (b.pressed !== s.btn[i]) (s.btnCh || (s.btnCh = {}))[i] = true; });
  }
  function wzNext(skip) {
    const p = padState(); if (!p) return;
    const k = WZ[wz.i].k, s = wz.st, C = wz.cal;
    const used = () => [C.thr && C.thr.axis, C.roll && C.roll.axis, C.pitch && C.pitch.axis, C.yaw && C.yaw.axis].filter((x) => x != null);
    const bestAxis = (excl) => { let b = -1, bd = 0.6; if (!s) return -1; s.max.forEach((mx, i) => { if (excl.includes(i)) return; const d = mx - s.min[i]; if (d > bd) { bd = d; b = i; } }); return b; };
    if (k === "rest") { wz.rest = p.axes.slice(); }
    else if (k === "thr") {
      const a = bestAxis([]);
      if (a < 0) { $("wzMsg").textContent = "Gaz hareketi algılanmadı — çubuğu sonuna kadar oynatıp tekrar dene."; wz.st = null; return; }
      // yön: çubuk ilk önce YUKARI itildi; o uç = tam gaz, öbür uç = gaz kapalı (başlangıçta çubuk nerede olursa olsun)
      const up = s.first[a] || (Math.abs(s.max[a] - wz.rest[a]) >= Math.abs(s.min[a] - wz.rest[a]) ? 1 : -1);
      C.thr = up > 0 ? { axis: a, lo: s.min[a], hi: s.max[a] } : { axis: a, lo: s.max[a], hi: s.min[a] };
    } else if (k === "roll" || k === "pitch" || k === "yaw") {
      const a = bestAxis(used());
      if (a < 0) { $("wzMsg").textContent = "Hareket algılanmadı — çubuğu iki yöne de sonuna kadar oynatıp tekrar dene."; wz.st = null; return; }
      const first = s.first[a] || 1;
      C[k] = { axis: a, center: wz.rest[a], min: s.min[a], max: s.max[a], sign: k === "pitch" ? first : first };   // istenen ilk yön = +1 (sağ / burun yukarı)
    } else if (k === "mode" && !skip) {
      const ex = used();
      let a = -1, bd = 0.6;
      if (s) s.max.forEach((mx, i) => { if (ex.includes(i)) return; const d = mx - s.min[i]; if (d > bd) { bd = d; a = i; } });
      if (a >= 0) {   // 3 konumlu mu? aralığın ortasında duran değer görüldü mü
        const lo = s.min[a], hi = s.max[a], mids = (s.hist[a] || []).filter((v) => { const f = (v - lo) / (hi - lo); return f > 0.3 && f < 0.7; }).length;
        C.mode = { axis: a, lo, hi, pos3: mids >= 3 };
      }
      else if (s && s.btnCh) { const b = +Object.keys(s.btnCh)[0]; C.mode = { btn: b, lo: -1, hi: 1, pos3: false }; }
      else { $("wzMsg").textContent = "Anahtar hareketi algılanmadı — tekrar dene ya da Atla."; wz.st = null; return; }
    }
    wz.st = null; wz.i++;
    if (wz.i >= WZ.length) {
      C.ok = true; S.cal = C; saveS(); $("wizard").style.display = "none";
      $("calInfo").textContent = "Kalibrasyon kaydedildi ✓ Çubukları oynat: aşağıdaki göstergeler doğru yöne gitmeli.";
      wz = null; fillSettings(); return;
    }
    wzRender();
  }
  $("calStart").onclick = wzStart;
  $("wzNext").onclick = () => wzNext(false);
  $("wzSkip").onclick = () => wzNext(true);
  $("wzCancel").onclick = () => { wz = null; $("wizard").style.display = "none"; };
  $("calReset").onclick = () => { S.cal = null; saveS(); fillSettings(); $("calInfo").textContent = "Kalibrasyon silindi — kumanda kullanılmıyor (klavye)."; };
  function fillSettings() {
    const tb = $("maptab"); tb.innerHTML = "";
    const C = S.cal;
    CH.forEach(([k, t]) => {
      const c = C && C[k];
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${t}</td><td>${c ? "Eksen " + c.axis : "—"}</td><td>${c ? `<input type="checkbox" data-inv="${k}" ${(k === "thr" ? c.inv : c.sign < 0) ? "checked" : ""}>` : ""}</td>
        <td><div class="axbar"><i id="bar_${k}"></i></div></td>`;
      tb.appendChild(tr);
      const inv = tr.querySelector("[data-inv]");
      if (inv) inv.onchange = (e) => {
        if (k === "thr") { const T = S.cal.thr; if (!!T.inv !== e.target.checked) { [T.lo, T.hi] = [T.hi, T.lo]; T.inv = e.target.checked; } }   // gaz: iki ucu yer değiştir
        else S.cal[k].sign = e.target.checked ? -1 : 1;
        saveS();
      };
    });
    $("calMode").textContent = C && C.mode ? (C.mode.btn != null ? `Düğme ${C.mode.btn}` : `Eksen ${C.mode.axis}`) + (C.mode.pos3 ? " · 3 konum: Manuel / Yardımlı / Otonom" : " · 2 konum: Yardımlı / Otonom") : "yok (klavyede F / O tuşları)";
    $("dz").value = (C && C.dz) ?? 0.04; $("dzV").textContent = $("dz").value;
    $("dz").oninput = (e) => { if (S.cal) { S.cal.dz = +e.target.value; saveS(); } $("dzV").textContent = e.target.value; };
    $("expo").value = S.expo; $("rate").value = S.rate; $("shadows").checked = S.shadows; $("autozoom").checked = S.autozoom; $("assist").checked = S.assist; if ($("invPitch")) $("invPitch").checked = S.invPitch; $("quality").value = S.quality;
    const upd = () => { $("expoV").textContent = S.expo; $("rateV").textContent = S.rate; };
    $("expo").oninput = (e) => { S.expo = +e.target.value; upd(); saveS(); };
    $("rate").oninput = (e) => { S.rate = +e.target.value; upd(); saveS(); };
    $("shadows").onchange = (e) => { S.shadows = e.target.checked; renderer.shadowMap.enabled = S.shadows; saveS(); };
    $("autozoom").onchange = (e) => { S.autozoom = e.target.checked; saveS(); };
    $("assist").onchange = (e) => { S.assist = e.target.checked; saveS(); };
    if ($("invPitch")) $("invPitch").onchange = (e) => { S.invPitch = e.target.checked; saveS(); };
    $("quality").onchange = (e) => { S.quality = +e.target.value; renderer.setPixelRatio(Math.min(2, window.devicePixelRatio * S.quality)); saveS(); };
    if ($("fpsCap")) { $("fpsCap").value = S.fpsCap; $("fpsCap").onchange = (e) => { S.fpsCap = +e.target.value; nextDraw = 0; saveS(); }; }
    if ($("showFps")) { $("showFps").checked = S.showFps; $("showFps").onchange = (e) => { S.showFps = e.target.checked; fpsEl.style.display = S.showFps ? "block" : "none"; saveS(); }; }
    upd();
  }
  setInterval(() => {
    if (!$("settings").classList.contains("on")) return;
    const p = padState();
    $("gpname").textContent = p ? p.id.replace(/\s*\(.*$/, "") + (calOk(p) ? " · ayarlı ✓" : isGp(p) ? " · oyun kolu, ayar gerekmez ✓" : S.cal && S.cal.ok ? " · başka kumanda için ayarlı, tekrar ayarla" : " · ayarlanmadı, aşağıdan Ayarlamaya başla") : "— kumanda yok: tak ve bir tuşa bas —";
    if (wz && p) wzTrack(p);
    // canlı önizleme
    const v = p && calOk(p) ? calRead(p) : isGp(p) ? (() => { const g = gpRead(p); return { r: g.r, p: g.p, y: g.y, t: kb.thr }; })() : null;
    CH.forEach(([k]) => { const b = $("bar_" + k); if (!b) return; const x = !v ? 0 : k === "thr" ? v.t * 2 - 1 : v[k[0]]; b.style.left = `${50 + x * 49}%`; });
    const dot = (el, x, y) => { el.style.left = `${50 + x * 42}%`; el.style.top = `${50 - y * 42}%`; };
    // noktalar çubuğun kendisini gösterir (kendine çekince nokta aşağı)
    if (v && isGp(p) && !calOk(p)) { dot($("pvL"), v.r, -v.p); dot($("pvR"), v.y, 0); }
    else if (v) { dot($("pvL"), v.y, v.t * 2 - 1); dot($("pvR"), v.r, -v.p); $("pvMode").textContent = v.mode ? "Mod anahtarı: " + v.mode : ""; }
    $("rawAxes").textContent = p ? "Ham eksenler: " + p.axes.map((a, i) => `${i}:${a.toFixed(2)}`).join("  ") : "";
  }, 50);

  // ---- model yükleme ----
  let upObj = null;
  $("utpl").innerHTML = window.ANKA_MODELS.map((m) => `<option value="${m.id}">${m.title} benzeri (çift kiriş, itici)</option>`).join("");
  $("ufile").onchange = (e) => {
    const f = e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => {
      try {
        if (/\.stl$/i.test(f.name)) {
          const g = new THREE.STLLoader().parse(rd.result);
          g.computeVertexNormals();
          upObj = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: $("ucol").value, roughness: 0.5, flatShading: true, side: THREE.DoubleSide }));
          info();
        } else {
          new THREE.GLTFLoader().parse(rd.result, "", (gl) => { upObj = gl.scene; info(); }, (err) => ($("uinfo").textContent = "Okunamadı: " + err));
        }
      } catch (err) { $("uinfo").textContent = "Okunamadı: " + err.message; }
    };
    rd.readAsArrayBuffer(f);
    function info() {
      const bb = new THREE.Box3().setFromObject(upObj), s = bb.getSize(new THREE.Vector3());
      $("uinfo").textContent = `Yüklendi · boyut: ${s.x.toFixed(1)} × ${s.y.toFixed(1)} × ${s.z.toFixed(1)} (dosya birimi)`;
    }
  };
  const AX = { "+X": [1, 0, 0], "-X": [-1, 0, 0], "+Y": [0, 1, 0], "-Y": [0, -1, 0], "+Z": [0, 0, 1], "-Z": [0, 0, -1] };
  $("usave").onclick = () => {
    if (!upObj) { $("uwarn").textContent = "Önce bir model dosyası seç."; return; }
    const f = new THREE.Vector3(...AX[$("ufwd").value]), u = new THREE.Vector3(...AX[$("uup").value]);
    if (Math.abs(f.dot(u)) > 0.5) { $("uwarn").textContent = "Burun ve yukarı yönü aynı eksen olamaz."; return; }
    const l = u.clone().cross(f);                       // sol = yukarı × ileri
    // model eksenlerinden gövde eksenine (x ileri, y sol, z yukarı) dönüşüm
    const R = new THREE.Matrix4().makeBasis(f, l, u).transpose();
    const obj = upObj.clone(); obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    const holder = new THREE.Group(); holder.add(obj);
    obj.applyMatrix4(R);
    const unit = +$("uunit").value; obj.scale.multiplyScalar(unit); obj.updateMatrixWorld(true);
    let bb = new THREE.Box3().setFromObject(holder);
    const span = +$("uspan").value, size = bb.getSize(new THREE.Vector3());
    const k = span / Math.max(1e-6, size.y);
    holder.scale.setScalar(k); holder.updateMatrixWorld(true);
    bb = new THREE.Box3().setFromObject(holder);
    const c = bb.getCenter(new THREE.Vector3());
    holder.position.sub(c);                             // ağırlık merkezi ≈ kutu merkezi
    const tpl = window.ANKA_MODELS.find((m) => m.id === $("utpl").value);
    const d = scaleDef(tpl, span, +$("umass").value, +$("utwr").value);
    d.id = "U" + Date.now(); d.printId = tpl.id; d.title = $("uname").value || "Yüklenen model"; d.info = `Yüklenen model · şablon: ${tpl.id}`;
    d.thumb = null; d.customObject = holder; d.parts = [];
    MODELS.push(d); sel.plane = d.id;
    startFlight({ plane: d.id, scenery: "flat", windSpeed: 2, windDir: 0, turb: 0.15 });
  };

  // ================= ArduPilot (SITL) GÖRÜNTÜ MODU =================
  // Fizik köprüde (sitl/kopru.js) ArduPilot ile kilitli adımda hesaplanır; burada sadece çizilir.
  const SITL_URL = "http://localhost:8766";
  let sitl = null;
  function sitlCmd(c) { fetch(`${SITL_URL}/cmd?c=${c}`).catch(() => {}); }
  function stopSitl() { if (sitl) { sitl.es.close(); sitl = null; } $("sitlbar").style.display = "none"; $("hWindL").textContent = "Rüzgâr"; }
  function startSitlView() {
    stopSitl();
    $("sitlInfo").textContent = "Köprüye bağlanılıyor…";
    const es = new EventSource(`${SITL_URL}/stream`);
    sitl = { es, last: null, started: false, held: true };
    es.onmessage = (m) => {
      const s = JSON.parse(m.data);
      if (!sitl) return;
      if (!sitl.started) {
        sitl.started = true;
        startFlight({ plane: s.plane, scenery: "flat", windSpeed: 0, windDir: 0, turb: 0, title: "ArduPilot SITL" });
        ac.events = []; $("sitlbar").style.display = "flex"; $("sitlInfo").textContent = "";
      }
      applySitl(s); sitl.last = s;
    };
    es.onerror = () => {
      if (sitl && !sitl.started) { stopSitl(); $("sitlInfo").innerHTML = "Köprü çalışmıyor — önce <b>ArduPilot_Baslat.bat</b> dosyasını çalıştır."; }
      else if (sitl) setMsg("BAĞLANTI KOPTU", "ArduPilot köprüsü kapandı");
    };
  }
  function applySitl(s) {
    if (!ac) return;
    if (s.held && !sitl.held) { ac.events = []; ac.crashed = false; crashT = 0; rebuildPlane(); closeReport(); setMsg(null); }   // uçak yeniden pilotun elinde
    sitl.held = s.held;
    ac.pos = s.pos; ac.q = s.q; ac.vel = s.vel; ac.defl = s.defl; ac.rpmFrac = s.rpm; ac.throttle = s.thr; ac.battery = s.bat; ac.time = s.t; ac.stats = s.stats;
    for (const z of ac.zoneIds) {
      const v = s.dm[z], D = ac.dmg[z];
      if (v) { D.d = v[0]; D.gone = !!v[1]; D.broken = !!v[2]; D.cause = v[3]; } else { D.d = 0; D.gone = false; D.broken = false; }
    }
    for (const e of s.ev) { ac.events.push(e); ac.newEvents.push(e); }
    if (s.crashed && !ac.crashed) { ac.crashed = true; ac.crashWhy = s.why; }
    $("hWindL").textContent = "ArduPilot"; $("hWind").textContent = `${s.mode}${s.armed ? " · ARM" : ""}`;
    $("sitlState").innerHTML = s.held ? (s.armed ? "Uçak pilotun elinde — TAKEOFF / AUTO modunda kendiliğinden atılır" : "Uçak pilotun elinde — ARM et, sonra AUTO")
      : `Görev noktası <b>${s.wp}</b> · GPS ${s.gps ? "✓" : "bekleniyor"}`;
  }
  $("sitlCard").onclick = startSitlView;
  $("sMission").onclick = () => sitlCmd("mission");
  $("sArm").onclick = () => sitlCmd("arm");
  $("sAuto").onclick = () => sitlCmd("auto");
  $("sRtl").onclick = () => sitlCmd("rtl");
  $("sThrow").onclick = () => sitlCmd("throw");
  $("sReset").onclick = () => sitlCmd("reset");

  // ---- duraklatma menüsü ----
  $("pResume").onclick = togglePause;
  $("pRelaunch").onclick = () => { togglePause(); relaunch(); };
  $("pAuto").onclick = () => { togglePause(); if (auto) stopAuto("OTONOM KAPALI", "Kontrol sende"); else startAuto(); };
  $("pCam").onclick = () => { camMode = (camMode + 1) % CAMS.length; };
  $("pSettings").onclick = () => { togglePause(); running = false; $("hud").classList.remove("on"); fillSettings(); show("settings"); };
  $("pMenu").onclick = () => { togglePause(); stopAuto(); stopSitl(); running = false; $("hud").classList.remove("on"); if (GAME()) { GAME().quit(); return; } fillMain(); show("main"); };

  // ================= OYUN KATMANI İÇİN KÖPRÜ (js/oyun.js) =================
  function GAME() { const g = window.ANKA_GAME; return g && g.active() ? g : null; }
  window.ANKA_APP = {
    startFlight, setMsg, show, T3, MODELS, S, store, fillMain, buildPlaneMesh, rebuildPlane,
    get ac() { return ac; }, get mesh() { return mesh; }, get scene() { return scene; }, get running() { return running; },
    setCam(i) { camMode = i; camPos = null; }, setThr(v) { kb.thr = v; },
    endFlight() { stopAuto(); running = false; paused = false; $("pause").classList.remove("on"); $("hud").classList.remove("on"); setMsg(null); },
    resetPlane() { stopAuto(); ac.reset(true); rebuildPlane(); kb.thr = ac.def.wheels ? 0 : 0.6; camPos = null; setMsg(null); },
  };

  // ================= AÇILIŞ =================
  fillMain();
  let pr = 0;
  const iv = setInterval(() => { pr += 12 + Math.random() * 14; $("load").style.width = Math.min(100, pr) + "%"; if (pr >= 100) { clearInterval(iv); setTimeout(() => { if (window.ANKA_ONLY_GAME) { window.ANKA_GAME.open(); return; } show("main"); if (/[?&]sitl/.test(location.search)) startSitlView(); else if (/[?&]oyun/.test(location.search) && window.ANKA_GAME) window.ANKA_GAME.open(); }, 350);   /* ANKA_ONLY_GAME: tanıtım günü sürümü, simülatör menüsü yok */ } }, 140);
  show("splash");
  requestAnimationFrame(loop);
})();
