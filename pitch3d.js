/* ملعب الشلة - 3D five-a-side pitch (three.js r128, loaded from a free CDN).
 * Light by design: one textured plane, a few primitives, no shadows, pixel ratio <= 1.5,
 * rendering stops when the pitch is off screen or the tab is hidden.
 *
 *   const p = Pitch3D.create(canvas, stageEl, slotCount);   // slotCount = max_players
 *   p.setSlots(['أحمد', null, 'كريم', ...]);                 // null = empty spot
 *   p.setFull(true); p.start(); p.stop();
 */
(function () {
  'use strict';
  var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var TEAM_HEX = [0xe9a712, 0x2f8fe8];
  var MAX_3D = 24;

  // Formation for one team: goalkeeper + 1-3 lines. Returns [[x, z], ...] for the LEFT half.
  function teamSpots(k) {
    var spots = [[-17, 0]];
    var r = k - 1;
    if (r <= 0) return spots.slice(0, Math.max(k, 0));
    var lines = r <= 2 ? 1 : r <= 5 ? 2 : 3;
    var xs = lines === 1 ? [-8] : lines === 2 ? [-10, -4.5] : [-11, -7, -3];
    var base = Math.floor(r / lines), extra = r % lines;
    for (var j = 0; j < lines; j++) {
      var c = base + (j < extra ? 1 : 0);
      var gap = Math.min(9, 20 / (c + 0.2));
      for (var i = 0; i < c; i++) spots.push([xs[j], (i - (c - 1) / 2) * gap]);
    }
    return spots;
  }
  // Fill order alternates between the two teams, so the pitch fills evenly.
  function layout(n) {
    var a = teamSpots(Math.ceil(n / 2)).map(function (s) { return { team: 0, x: s[0], z: s[1] }; });
    var b = teamSpots(Math.floor(n / 2)).map(function (s) { return { team: 1, x: -s[0], z: -s[1] }; });
    var out = [];
    for (var i = 0; i < a.length; i++) { out.push(a[i]); if (b[i]) out.push(b[i]); }
    return out;
  }

  function supported() {
    try {
      if (!window.THREE) return false;
      var c = document.createElement('canvas');
      return !!(c.getContext('webgl2') || c.getContext('webgl'));
    } catch (e) { return false; }
  }

  function create(canvas, stage, n) {
    var T = window.THREE;
    var FILL = layout(n);
    var renderer = new T.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    var scene = new T.Scene();
    var camera = new T.PerspectiveCamera(40, 1.5, 0.5, 250);
    scene.add(new T.AmbientLight(0xffffff, 0.8));
    var sun = new T.DirectionalLight(0xffffff, 0.55);
    sun.position.set(12, 30, 14);
    scene.add(sun);

    function roundRect(g, x, y, w, h, r) {
      g.beginPath();
      g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + h, r);
      g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r);
      g.arcTo(x, y, x + w, y, r);
      g.closePath();
    }
    function pitchTexture() {
      var W = 1024, H = 512, s = W / 40, m = 8;
      var c = document.createElement('canvas'); c.width = W; c.height = H;
      var g = c.getContext('2d');
      for (var i = 0; i < 10; i++) { g.fillStyle = i % 2 ? '#2f9a4b' : '#36a955'; g.fillRect(i * W / 10, 0, W / 10 + 1, H); }
      g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 5; g.lineJoin = 'round';
      g.strokeRect(m, m, W - 2 * m, H - 2 * m);
      g.beginPath(); g.moveTo(W / 2, m); g.lineTo(W / 2, H - m); g.stroke();
      g.beginPath(); g.arc(W / 2, H / 2, 3 * s, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(W / 2, H / 2, 6, 0, Math.PI * 2); g.fill();
      var ad = 5 * s, aw = 12 * s;
      g.strokeRect(m, (H - aw) / 2, ad, aw);
      g.strokeRect(W - m - ad, (H - aw) / 2, ad, aw);
      g.beginPath(); g.arc(m + 4 * s, H / 2, 5, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(W - m - 4 * s, H / 2, 5, 0, Math.PI * 2); g.fill();
      var t = new T.CanvasTexture(c);
      t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      return t;
    }
    function haloTexture() {
      var c = document.createElement('canvas'); c.width = c.height = 256;
      var g = c.getContext('2d');
      var r = g.createRadialGradient(128, 128, 20, 128, 128, 128);
      r.addColorStop(0, 'rgba(70,255,150,1)'); r.addColorStop(1, 'rgba(70,255,150,0)');
      g.fillStyle = r; g.fillRect(0, 0, 256, 256);
      return new T.CanvasTexture(c);
    }

    var ground = new T.Mesh(new T.CircleGeometry(60, 40), new T.MeshBasicMaterial({ color: 0x123d27 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.06; scene.add(ground);
    var halo = new T.Mesh(new T.PlaneGeometry(74, 46), new T.MeshBasicMaterial({ map: haloTexture(), transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }));
    halo.rotation.x = -Math.PI / 2; halo.position.y = -0.03; scene.add(halo);
    var pitch = new T.Mesh(new T.PlaneGeometry(40, 20), new T.MeshBasicMaterial({ map: pitchTexture() }));
    pitch.rotation.x = -Math.PI / 2; scene.add(pitch);
    var glowPlane = new T.Mesh(new T.PlaneGeometry(40, 20), new T.MeshBasicMaterial({ color: 0x3dff8c, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }));
    glowPlane.rotation.x = -Math.PI / 2; glowPlane.position.y = 0.03; scene.add(glowPlane);

    var white = new T.MeshBasicMaterial({ color: 0xffffff });
    var netMat = new T.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.3 });
    var postGeo = new T.CylinderGeometry(0.09, 0.09, 2.2, 8);
    var barGeo = new T.CylinderGeometry(0.09, 0.09, 4.2, 8);
    [-1, 1].forEach(function (side) {
      var gx = side * 19.8;
      [-2.1, 2.1].forEach(function (z) { var p = new T.Mesh(postGeo, white); p.position.set(gx, 1.1, z); scene.add(p); });
      var bar = new T.Mesh(barGeo, white); bar.rotation.x = Math.PI / 2; bar.position.set(gx, 2.2, 0); scene.add(bar);
      var net = new T.Mesh(new T.BoxGeometry(1.6, 2.2, 4.2, 2, 2, 4), netMat); net.position.set(gx + side * 0.8, 1.1, 0); scene.add(net);
    });

    var bodyGeo = new T.CylinderGeometry(0.62, 0.78, 1.5, 10);
    var headGeo = new T.SphereGeometry(0.48, 12, 10);
    var shadowGeo = new T.CircleGeometry(1.05, 16);
    var ringGeo = new T.RingGeometry(0.95, 1.12, 28);
    var shadowMat = new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25, depthWrite: false });
    var headMat = new T.MeshLambertMaterial({ color: 0xffe0c6 });
    var teamMats = TEAM_HEX.map(function (h) { return new T.MeshLambertMaterial({ color: h }); });
    var ghostMat = new T.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.22 });
    var ghostRingMat = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, side: T.DoubleSide });

    function makeFigure(bodyMat, hMat) {
      var g = new T.Group();
      var b = new T.Mesh(bodyGeo, bodyMat); b.position.y = 0.85; g.add(b);
      var h = new T.Mesh(headGeo, hMat); h.position.y = 2.1; g.add(h);
      return g;
    }
    var slots = FILL.map(function (spot) {
      var root = new T.Group(); root.position.set(spot.x, 0, spot.z); scene.add(root);
      var shadow = new T.Mesh(shadowGeo, shadowMat); shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.04; root.add(shadow);
      var gRing = new T.Mesh(ringGeo, ghostRingMat); gRing.rotation.x = -Math.PI / 2; gRing.position.y = 0.05; root.add(gRing);
      var ghost = makeFigure(ghostMat, ghostMat); root.add(ghost);
      var solid = makeFigure(teamMats[spot.team], headMat); solid.scale.setScalar(0.0001); root.add(solid);
      var pulseMat = new T.MeshBasicMaterial({ color: TEAM_HEX[spot.team], transparent: true, opacity: 0, side: T.DoubleSide, depthWrite: false });
      var pulse = new T.Mesh(ringGeo, pulseMat); pulse.rotation.x = -Math.PI / 2; pulse.position.y = 0.07; root.add(pulse);
      var lc = document.createElement('canvas'); lc.width = 320; lc.height = 80;
      var tex = new T.CanvasTexture(lc);
      var sprite = new T.Sprite(new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
      sprite.position.y = 3.7; sprite.scale.set(0.0001, 0.0001, 1); sprite.renderOrder = 10; root.add(sprite);
      return { root: root, solid: solid, ghost: ghost, gRing: gRing, pulse: pulse, pulseMat: pulseMat, sprite: sprite, lc: lc, tex: tex, name: null, t: 0, target: 0, pulseT: 1 };
    });

    function drawLabel(slot) {
      var c = slot.lc, g = c.getContext('2d');
      g.clearRect(0, 0, c.width, c.height);
      if (slot.name) {
        g.font = '700 34px Cairo, sans-serif';
        g.direction = 'rtl'; g.textAlign = 'center'; g.textBaseline = 'middle';
        var w = Math.min(c.width - 8, g.measureText(slot.name).width + 40);
        g.fillStyle = 'rgba(6,22,14,0.82)';
        roundRect(g, (c.width - w) / 2, 10, w, c.height - 20, (c.height - 20) / 2); g.fill();
        g.fillStyle = '#ffffff';
        g.fillText(slot.name, c.width / 2, c.height / 2 + 2, c.width - 40);
      }
      slot.tex.needsUpdate = true;
    }

    var first = true, glowTarget = 0, glow = 0, dirty = true;
    function setSlots(names) {
      slots.forEach(function (s, i) {
        var name = names[i] || null;
        if (s.name === name) return;
        var wasFilled = !!s.name;
        s.name = name; s.target = name ? 1 : 0;
        drawLabel(s);
        if (first || reduced) { s.t = s.target; }
        else if (name) { s.pulseT = 0; if (!wasFilled) s.t = 0; }
      });
      first = false; dirty = true;
    }
    function setFull(v) { glowTarget = v ? 1 : 0; if (reduced) glow = glowTarget; dirty = true; }
    function relabelAll() { slots.forEach(drawLabel); dirty = true; }
    function ease(t) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }

    var az = 0.35, el = 0.7, radius = 62, dragging = false, lastX = 0, idleUntil = 0;
    function placeCamera() {
      camera.position.set(Math.sin(az) * Math.cos(el) * radius, Math.sin(el) * radius, Math.cos(az) * Math.cos(el) * radius);
      camera.lookAt(0, 0.6, 0);
    }
    function resize() {
      var w = stage.clientWidth, h = stage.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      var hfov = 2 * Math.atan(Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
      radius = Math.max(40, Math.min(95, 31 / Math.tan(hfov / 2)));
      camera.updateProjectionMatrix(); placeCamera(); dirty = true;
    }
    canvas.addEventListener('pointerdown', function (e) {
      dragging = true; lastX = e.clientX;
      try { canvas.setPointerCapture(e.pointerId); } catch (x) {}
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      az -= (e.clientX - lastX) * 0.007; lastX = e.clientX; dirty = true;
    });
    function endDrag() { dragging = false; idleUntil = performance.now() + 2500; }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { az += 0.15; dirty = true; idleUntil = performance.now() + 2500; }
      if (e.key === 'ArrowRight') { az -= 0.15; dirty = true; idleUntil = performance.now() + 2500; }
    });
    var lost = false, onLost = function () {};
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); lost = true; stop(); onLost(); });

    var raf = 0, last = 0;
    function frame(now) {
      raf = requestAnimationFrame(frame);
      var dt = Math.min(0.05, (now - last) / 1000); last = now;
      var animating = false;
      if (!reduced && !dragging && now > idleUntil) { az += dt * 0.14; animating = true; }
      slots.forEach(function (s) {
        if (s.t !== s.target) {
          s.t += (s.target ? 1 : -1) * dt / 0.55;
          if (s.t > 1) s.t = 1;
          if (s.t < 0) s.t = 0;
          animating = true;
        }
        var k = s.t <= 0 ? 0.0001 : ease(s.t);
        s.solid.scale.setScalar(Math.max(0.0001, k));
        s.solid.position.y = (1 - Math.min(1, s.t)) * 3;
        s.sprite.scale.set(Math.max(0.0001, 6.4 * k), Math.max(0.0001, 1.6 * k), 1);
        var gh = 1 - Math.min(1, s.t);
        s.ghost.visible = gh > 0.02; s.gRing.visible = gh > 0.02;
        if (s.pulseT < 1) {
          s.pulseT = Math.min(1, s.pulseT + dt / 0.8); animating = true;
          s.pulse.scale.setScalar(1 + s.pulseT * 2.2); s.pulseMat.opacity = (1 - s.pulseT) * 0.8;
        } else if (s.pulseMat.opacity !== 0) { s.pulseMat.opacity = 0; }
      });
      if (glow !== glowTarget) { glow += (glowTarget - glow) * Math.min(1, dt * 3); if (Math.abs(glow - glowTarget) < 0.01) glow = glowTarget; animating = true; }
      var beat = reduced ? 1 : 0.75 + 0.25 * Math.sin(now / 450);
      glowPlane.material.opacity = glow * (0.12 + 0.1 * beat);
      halo.material.opacity = glow * (0.5 + 0.3 * beat);
      if (animating || dirty) { placeCamera(); renderer.render(scene, camera); dirty = false; }
    }
    function start() { if (raf || lost) return; last = performance.now(); resize(); raf = requestAnimationFrame(frame); }
    function stop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }
    if (window.ResizeObserver) new ResizeObserver(resize).observe(stage); else window.addEventListener('resize', resize);
    resize();
    return {
      setSlots: setSlots, setFull: setFull, start: start, stop: stop, relabelAll: relabelAll,
      onLost: function (f) { onLost = f; },
      teamOf: function (i) { return FILL[i] ? FILL[i].team : 0; },
      destroy: function () { stop(); try { renderer.dispose(); } catch (e) {} }
    };
  }

  window.Pitch3D = { create: create, supported: supported, layout: layout, MAX_3D: MAX_3D };
})();
