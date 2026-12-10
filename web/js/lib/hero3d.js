import { CACHE } from "./store.js";

/**
 * The hero is not decoration: each orbital ring is one certification track and
 * the marker's angle around that ring is that track's readiness score, read
 * live from the summary the progress service computed. Study for an hour,
 * come back, and the markers have moved.
 *
 * Three.js is vendored (web/vendor/three.min.js) rather than pulled from a
 * CDN, so the page has no third-party script origin at all and the CSP can
 * stay at script-src 'self'. If the file is missing or WebGL is unavailable,
 * fallback2D draws the same three numbers as CSS rings.
 */
let live = null;

export function mount(host) {
  unmount();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof THREE === "undefined") return fallback2D(host);

  try {
    const ids = CACHE.tracks?.map(t => t.id) || [];
    const w = host.clientWidth || 600, h = host.clientHeight || 330;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h);
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);
    cam.position.set(0, 1.2, 8.4);
    cam.lookAt(0, 0, 0);

    const group = new THREE.Group();
    scene.add(group);
    group.add(new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.45, 1),
      new THREE.MeshBasicMaterial({ color: 0x6C6579, wireframe: true, transparent: true, opacity: .5 })));
    group.add(new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.42, 1),
      new THREE.MeshBasicMaterial({ color: 0x1E1B26, transparent: true, opacity: .75 })));

    const tilts = [[.42, 0], [-.55, .85], [.18, -.9], [.7, .4]];
    const orbits = ids.map((id, i) => {
      const hex = CACHE.byId[id]?.hex || "#B9A7F5";
      const col = new THREE.Color(hex);
      const o = new THREE.Group();
      o.rotation.x = tilts[i % tilts.length][0];
      o.rotation.z = tilts[i % tilts.length][1];
      const r = 2.5 + i * .62;
      o.add(new THREE.Mesh(new THREE.TorusGeometry(r, .012, 8, 160),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: .4 })));
      const marker = new THREE.Mesh(new THREE.SphereGeometry(.115, 16, 16), new THREE.MeshBasicMaterial({ color: col }));
      const halo = new THREE.Mesh(new THREE.SphereGeometry(.26, 16, 16),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: .14 }));
      o.add(marker); o.add(halo);
      group.add(o);
      return { id, marker, halo, r, ang: 0 };
    });

    const pts = new Float32Array(260 * 3);
    for (let i = 0; i < 260; i++) {
      const rr = 7 + Math.random() * 9, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
      pts[i * 3] = rr * Math.sin(ph) * Math.cos(th);
      pts[i * 3 + 1] = rr * Math.cos(ph) * .55;
      pts[i * 3 + 2] = rr * Math.sin(ph) * Math.sin(th);
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", new THREE.BufferAttribute(pts, 3));
    scene.add(new THREE.Points(pg, new THREE.PointsMaterial({ color: 0x4A4458, size: .045 })));

    let mx = 0, my = 0, tx = 0, ty = 0, raf = 0, t0 = performance.now();
    const onMove = e => {
      const r = host.getBoundingClientRect();
      tx = ((e.clientX - r.left) / r.width - .5) * .4;
      ty = ((e.clientY - r.top) / r.height - .5) * .25;
    };
    host.addEventListener("pointermove", onMove);

    const frame = now => {
      raf = requestAnimationFrame(frame);
      const dt = (now - t0) / 1000; t0 = now;
      mx += (tx - mx) * .05; my += (ty - my) * .05;
      if (!reduced) group.rotation.y += dt * .13;
      group.rotation.x = my;
      group.position.x = mx * .7;
      orbits.forEach((ob, i) => {
        const target = (CACHE.summary?.tracks?.[ob.id]?.score || 0) / 100;
        ob.ang += (target * Math.PI * 2 - ob.ang) * .06;
        const a = ob.ang - Math.PI / 2;
        const x = Math.cos(a) * ob.r, y = Math.sin(a) * ob.r;
        ob.marker.position.set(x, y, 0);
        ob.halo.position.set(x, y, 0);
        ob.halo.scale.setScalar(1 + Math.sin(now / 620 + i) * .18);
      });
      renderer.render(scene, cam);
    };
    frame(t0);

    const onResize = () => {
      const W = host.clientWidth, H = host.clientHeight;
      if (!W || !H) return;
      cam.aspect = W / H; cam.updateProjectionMatrix(); renderer.setSize(W, H);
    };
    addEventListener("resize", onResize);

    live = () => {
      cancelAnimationFrame(raf);
      removeEventListener("resize", onResize);
      host.removeEventListener("pointermove", onMove);
      scene.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
      renderer.dispose();
      renderer.domElement.remove();
    };
  } catch { fallback2D(host); }
}

function fallback2D(host) {
  const ids = CACHE.tracks?.map(t => t.id) || [];
  const f = document.createElement("div");
  f.style.cssText = "position:absolute;inset:0;display:grid;place-items:center;";
  ids.forEach((id, i) => {
    const size = 130 + i * 58;
    const d = document.createElement("div");
    const pct = CACHE.summary?.tracks?.[id]?.score || 0;
    d.style.cssText = `position:absolute;width:${size}px;height:${size}px;border-radius:50%;`
      + `background:conic-gradient(${CACHE.byId[id]?.hex || "#B9A7F5"} ${pct * 3.6}deg, rgba(255,255,255,.05) 0);`
      + "mask:radial-gradient(circle,transparent 66%,#000 68%);-webkit-mask:radial-gradient(circle,transparent 66%,#000 68%);";
    f.appendChild(d);
  });
  host.appendChild(f);
  live = () => f.remove();
}

/** Called on every route change so navigating away cannot leak a WebGL
 *  context or leave a render loop burning a core in the background. */
export function unmount() { if (live) { try { live(); } catch {} live = null; } }
