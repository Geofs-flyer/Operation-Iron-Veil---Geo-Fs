// ==UserScript==
// @name         GeoFS Combat - OPERATION IRON VEIL
// @namespace    https://www.geo-fs.com/
// @version      4.2.1
// @description  DCS-style combat layer for GeoFS: energy-model F-16 dogfights, Navy F/A-18 wingmen, USAF KC-10 tanker, SA-2..SA-18 SAM belt, AIM-9 / Mk-84 / rockets / M61 with EEGS, flares and chaff, ALR-67 RWR with aural alerts, the Iron Veil campaign and Thrustmaster HOTAS.
// @author       Iron Veil
// @match        https://www.geo-fs.com/*
// @match        https://geo-fs.com/*
// @match        https://*.geo-fs.com/*
// @run-at       document-idle
// @inject-into  page
// @sandbox      raw
// @noframes
// @grant        none
// ==/UserScript==

/* OPERATION IRON VEIL 4.2.1
   One closure. Nothing global touched except window.ironVeil (diagnostics).

   Part A  constants, WGS84 math, GeoFS/Cesium hooks, weapon frames, world
           billboards, smoke/flare sprites, explosions, audio, gunsight.
   Part B  terrain, energy flight model, AI jets, tanker, weapons, SAM belt,
           the Iron Veil campaign.
   Part C  aural warnings, HUD, panel, keys, HOTAS, loop.

   Keep @grant none: the script needs GeoFS's own page objects. */
(function () {
  "use strict";
  if (window.__IRONVEIL) { console.log("[IV] already online"); return; }
  window.__IRONVEIL = true;

  var VERSION = "4.2.1";
  var D2R = Math.PI / 180, R2D = 180 / Math.PI, GRAV = 9.81, R = 6371000;
  var KT = 1.94384, FT = 3.28084, NM = 1852;

  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var rnd = function (a, b) { return a + Math.random() * (b - a); };
  var wrapPi = function (a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
  var pad3 = function (n) { return ("00" + Math.round(n)).slice(-3); };
  var nm = function (m) { return (m / 1852).toFixed(1); };

  /* ----------------------------- WGS84 ---------------------------- */
  var EARTH_A = 6378137, EARTH_E2 = 6.6943799901413165e-3;

  function ecef(lat, lon, alt) {
    var phi = lat * D2R, lam = lon * D2R;
    var s = Math.sin(phi), c = Math.cos(phi);
    var n = EARTH_A / Math.sqrt(1 - EARTH_E2 * s * s);
    return { x: (n + alt) * c * Math.cos(lam), y: (n + alt) * c * Math.sin(lam), z: (n * (1 - EARTH_E2) + alt) * s };
  }

  function toLla(v) {
    var p = Math.sqrt(v.x * v.x + v.y * v.y);
    if (p < 1e-6) return { lat: v.z < 0 ? -90 : 90, lon: 0, alt: Math.abs(v.z) - 6356752.314245179 };
    var phi = Math.atan2(v.z, p * (1 - EARTH_E2));
    for (var i = 0; i < 6; i++) {
      var s = Math.sin(phi);
      var n = EARTH_A / Math.sqrt(1 - EARTH_E2 * s * s);
      phi = Math.atan2(v.z + EARTH_E2 * n * s, p);
    }
    var sin = Math.sin(phi), cos = Math.cos(phi);
    var radius = EARTH_A / Math.sqrt(1 - EARTH_E2 * sin * sin);
    return { lat: phi * R2D, lon: Math.atan2(v.y, v.x) * R2D, alt: p * cos + v.z * sin - radius * (1 - EARTH_E2 * sin * sin) };
  }

  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
  function add(a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
  function mul(a, k) { return { x: a.x * k, y: a.y * k, z: a.z * k }; }
  function len(a) { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z); }
  function unit(a) { var l = len(a) || 1; return mul(a, 1 / l); }
  function dist(a, b) { return len(sub(a, b)); }
  function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function cross(a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }

  /* Shortest distance from a point to the segment a to b: a 1 km/s round moves
     17 m between frames, so a plain radius test lets it tunnel through a jet. */
  function segDist(a, b, p) {
    var ab = sub(b, a), ap = sub(p, a);
    var l2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
    if (l2 < 1e-9) return len(ap);
    var t = (ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / l2;
    t = Math.max(0, Math.min(1, t));
    return dist(add(a, mul(ab, t)), p);
  }

  function bearingRange(lat1, lon1, lat2, lon2) {
    var p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    var hs = Math.sin((p2 - p1) / 2) * Math.sin((p2 - p1) / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return { brg: Math.atan2(y, x), d: 2 * R * Math.asin(Math.min(1, Math.sqrt(hs))) };
  }

  function destination(lat, lon, bearing, meters) {
    var p = lat * D2R, l = lon * D2R, d = meters / R;
    var phi = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(bearing));
    return { lat: phi * R2D, lon: ((l + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(phi))) * R2D + 540) % 360 - 180 };
  }

  /* World heading vector in ECEF (0 = north, 90 = east). */
  function headingVec(lat, lon, deg) {
    var h = deg * D2R, p = lat * D2R, l = lon * D2R;
    return add(mul({ x: -Math.sin(p) * Math.cos(l), y: -Math.sin(p) * Math.sin(l), z: Math.cos(p) }, Math.cos(h)),
      mul({ x: -Math.sin(l), y: Math.cos(l), z: 0 }, Math.sin(h)));
  }

  function headingOf(b, v) {
    return Math.atan2(dot(v, headingVec(b.lla.lat, b.lla.lon, 90)), dot(v, headingVec(b.lla.lat, b.lla.lon, 0)));
  }

  /* --------------------------- engine hooks ----------------------- */
  function C3() {
    if (window.Cesium) return window.Cesium;
    var g = window.geofs;
    if (g && g.api && g.api.Cesium) return g.api.Cesium;
    return null;
  }

  function getViewer() {
    var g = window.geofs;
    return g && g.api && g.api.viewer ? g.api.viewer : null;
  }

  /* GeoFS hands out llaLocation as [lat, lon, altitude-metres]. */
  function readPlayer() {
    var g = window.geofs;
    if (!g || !g.aircraft || !g.aircraft.instance) return null;
    var inst = g.aircraft.instance;
    var cand = [];
    if (inst.llaLocation) cand.push(inst.llaLocation);
    if (inst.location) cand.push(inst.location);
    if (g.animation && g.animation.values && g.animation.values.llaLocation) cand.push(g.animation.values.llaLocation);
    for (var i = 0; i < cand.length; i++) {
      var c = cand[i];
      if (c && typeof c[0] === "number" && typeof c[1] === "number") {
        var alt = typeof c[2] === "number" && isFinite(c[2]) ? c[2] : null;
        if (alt === null) {
          var v = g.animation && g.animation.values;
          alt = v && typeof v.altitude === "number" ? v.altitude * 0.3048 : 0;
        }
        return { lat: c[0], lon: c[1], alt: Math.max(0, alt) };
      }
    }
    return null;
  }

  /* Screen projection. A point behind the camera still returns finite
     coordinates from Cesium, so every point is tested against the camera
     direction before it is trusted. */
  function findProjector() {
    var C = C3(), viewer = getViewer();
    if (!C || !viewer || !viewer.scene) return null;
    var scene = viewer.scene;

    function inFront(cartesian) {
      var cam = scene.camera;
      if (!cam || !cam.positionWC || !cam.directionWC) return true;
      var d = C.Cartesian3.subtract(cartesian, cam.positionWC, new C.Cartesian3());
      return C.Cartesian3.dot(d, cam.directionWC) > 0;
    }

    function make(projectFn, kind) {
      return {
        kind: kind,
        project: function (lat, lon, alt) {
          var cart;
          try { cart = C.Cartesian3.fromDegrees(lon, lat, alt || 0); } catch (e) { return null; }
          if (!inFront(cart)) return null;
          var p;
          try { p = projectFn(cart); } catch (e) { return null; }
          if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
          return { x: p.x, y: p.y };
        },
      };
    }

    if (C.SceneTransforms && typeof C.SceneTransforms.worldToWindowCoordinates === "function") {
      return make(function (cart) { return C.SceneTransforms.worldToWindowCoordinates(scene, cart); }, "worldToWindowCoordinates");
    }
    if (typeof scene.cartesianToCanvasCoordinates === "function") {
      return make(function (cart) { return scene.cartesianToCanvasCoordinates(cart); }, "cartesianToCanvasCoordinates");
    }
    return null;
  }

  function projectLLA(lat, lon, alt) {
    var p = state.projector;
    return p ? p.project(lat, lon, alt || 0) : null;
  }

  /* --------------------------- weapon frames ---------------------- */
  /* GeoFS getWorldFrame() returns right / forward / up columns in local ENU. */
  function weaponEnu(lla) {
    var lat = lla.lat * D2R, lon = lla.lon * D2R;
    return {
      east: { x: -Math.sin(lon), y: Math.cos(lon), z: 0 },
      north: { x: -Math.sin(lat) * Math.cos(lon), y: -Math.sin(lat) * Math.sin(lon), z: Math.cos(lat) },
      up: { x: Math.cos(lat) * Math.cos(lon), y: Math.cos(lat) * Math.sin(lon), z: Math.sin(lat) },
    };
  }
  function weaponWorld(v, enu) {
    return add(add(mul(enu.east, v[0]), mul(enu.north, v[1])), mul(enu.up, v[2]));
  }
  function bankedWeaponFrame(pos, forward, bank) {
    var enu = weaponEnu(toLla(pos));
    var right = unit(cross(forward, enu.up));
    if (len(right) < 0.5) right = enu.east;
    var top = unit(cross(right, forward));
    var c = Math.cos(bank), s = Math.sin(bank);
    return {
      origin: pos, forward: forward,
      right: sub(mul(right, c), mul(top, s)),
      up: add(mul(top, c), mul(right, s)),
    };
  }
  function playerWeaponFrame() {
    var inst = window.geofs && window.geofs.aircraft && window.geofs.aircraft.instance;
    var obj = inst && inst.object3d;
    var enu = weaponEnu(toLla(state.ppos));
    var matrix = obj && obj.getWorldFrame && obj.getWorldFrame();
    var frame;
    if (matrix && matrix.length === 3 && matrix.every(function (v) { return v && v.length === 3 && v.every(Number.isFinite); })) {
      frame = {
        origin: state.ppos,
        right: unit(weaponWorld(matrix[0], enu)),
        forward: unit(weaponWorld(matrix[1], enu)),
        up: unit(weaponWorld(matrix[2], enu)),
      };
    } else {
      /* GeoFS's tilt and roll signs are opposite nose-up / right-bank signs. */
      var htr = (inst && inst.htr) || [state.heading || 0, 0, 0];
      var h = htr[0] * D2R, pitch = -htr[1] * D2R;
      var flat = add(mul(enu.north, Math.cos(h)), mul(enu.east, Math.sin(h)));
      frame = bankedWeaponFrame(state.ppos, unit(add(mul(flat, Math.cos(pitch)), mul(enu.up, Math.sin(pitch)))), -htr[2] * D2R);
    }
    var offset = obj && obj.getWorldPosition && obj.getWorldPosition();
    if (offset) frame.origin = add(state.ppos, weaponWorld(offset, enu));
    var velocity = inst && inst.rigidBody && inst.rigidBody.v_linearVelocity;
    frame.velocity = velocity && velocity.length === 3 && velocity.every(Number.isFinite)
      ? weaponWorld(velocity, enu) : state.pvel || { x: 0, y: 0, z: 0 };
    return frame;
  }
  function weaponMount(frame, right, forward, up) {
    return add(add(add(frame.origin, mul(frame.right, right)), mul(frame.forward, forward)), mul(frame.up, up));
  }
  function playerGunPose(frame) {
    frame = frame || state.weaponFrame || playerWeaponFrame();
    var inst = window.geofs && window.geofs.aircraft && window.geofs.aircraft.instance;
    var record = (inst && inst.aircraftRecord) || {};
    var name = String(record.name || "") + " " + String(record.fullPath || "");
    /* One fixed mount: Viper left shoulder, otherwise the Hornet upper nose. */
    var mount = CONFIG.gunMuzzle || (/f[- _]?16/i.test(name) ? [-0.65, 3.2, 0.45] : [0, 6.8, 0.45]);
    return {
      pos: weaponMount(frame, mount[0], mount[1], mount[2]),
      dir: frame.forward,
      velocity: add(frame.velocity, mul(frame.forward, CONFIG.gunSpeed)),
    };
  }
  /* What one cannon round is worth depends on where it actually went. */
  function gunHitQuality(from, to, target) {
    var md = segDist(from, to, target);
    if (md < 2.4) return { dmg: 1, critical: true };
    return { dmg: Math.max(0.12, (1 - (md - 2.4) / 9) * 0.45), critical: false };
  }
  /* Where the nose points: the velocity vector when moving, heading when parked. */
  function aimDir(pv) {
    var d = unit(pv);
    if (isFinite(d.x) && len(pv) >= 5) return d;
    var h = (state.heading || 0) * D2R;
    var lat = (state.plla ? state.plla.lat : 33.3) * D2R;
    var lon = (state.plla ? state.plla.lon : 44.4) * D2R;
    var north = { x: -Math.sin(lat) * Math.cos(lon), y: -Math.sin(lat) * Math.sin(lon), z: Math.cos(lat) };
    var east = { x: -Math.sin(lon), y: Math.cos(lon), z: 0 };
    return unit(add(mul(north, Math.cos(h)), mul(east, Math.sin(h))));
  }
  function hardpoint(p, dir, side, out, drop) {
    var up = unit(p);
    var right = unit(cross(dir, up));
    return add(add(add(p, mul(right, side * out)), mul(up, -(drop || 1.2))), mul(dir, 1.5));
  }

  /* ------------------------------ state --------------------------- */
  var state = {
    active: true,
    paused: false, userPaused: false, simTime: 0,
    ppos: null, palt: 0, pvel: null, plla: null, heading: 0,
    prevPos: null, prevT: 0, prevPvel: null, pG: 0, weaponFrame: null,
    bullets: [], sead: [], aim9: [], bombs: [], flares: [], chaff: [],
    smoke: [], bursts: [], columns: [], fires: [], fx: [], shake: { amp: 0, until: 0 },
    bandits: [], wrecks: [], wingman: null, escorts: [], tanker: null,
    sites: [], missiles: [], target: null,
    gunHeld: false, gunAt: 0, funnelUntil: 0,
    weapon: "AIM9", aim9Left: Infinity, rocketsLeft: Infinity, bombsLeft: Infinity,
    flaresLeft: Infinity, chaffLeft: Infinity, aim9Side: 1,
    aim9Target: null, aim9LockT: 0,
    flareQueue: 0, flareNext: 0, flareAt: -99, chaffQueue: 0, chaffNext: 0, chaffAt: -99,
    rocketQueue: 0, rocketNext: 0, rocketShot: 0,
    playerHp: 8, down: false, downAt: 0, hitUntil: 0, kills: 0,
    comms: [], flashText: "", flashUntil: 0, weather: "",
    projector: null, canvas: null, hud: null, hudAt: 0, panelOpen: true,
    lastError: "", armed: true,
    phase: "GROUND", phaseT: 0, fuel: 1, missionStarted: false, lifted: false,
    home: null, fieldName: "FIELD",
    tankerCalled: 0, atTanker: false, tankerT: 0, egressTank: false, wave: 0,
  };

  var CONFIG = {
    /* gun */
    gunRpm: 1800, gunSpeed: 1030, gunLife: 1.6, gunTargetSpan: 10, mgRange: 2400,
    /* stores */
    rocketGap: 0.5, rocketDamage: 2, bombDamage: 3,
    playerAim9: Infinity, playerRockets: Infinity, playerBombs: Infinity,
    playerFlares: Infinity, playerChaff: Infinity, flareBurst: 4, chaffBurst: 3,
    flareGap: 0.14, flareCooldown: 1.1, flareLife: 4.5, chaffLife: 6,
    aim9Range: 9000, aim9Lock: 1.2, aim9Speed: 880, aim9TurnG: 28, aim9Life: 12,
    /* air */
    banditCount: 2, maxBandits: 6, banditSpeed: 235, banditMaxSpeed: 350,
    banditFireRange: 3200, banditReload: 4.2, banditAim9: 1, banditAim9Reload: 46,
    banditSpawnDistance: 46000,
    wingmanGun: 1000, wingmanRockets: 16, wingmanSpeed: 215, maxWingmen: 2,
    playerHp: 8,
    /* sam belt */
    lockTime: 1.0, samReload: 30, samSalvoGap: 2.4, samBuffer: 6, maxSimultaneous: 6, samHitRadius: 45,
    minAlt: 1000 * 0.3048, maxAlt: 18000 * 0.3048,
    flareEffect: 0.7, chaffEffect: 0.35, decoyRange: 3500, turnBoost: 6,
    /* smoke / fx */
    smokeGap: 130, rocketSmokeGap: 50, smokeLife: 12, columnHeight: 60,
    /* rwr */
    rwrRange: 37040, rwrRepeat: 10,
    /* campaign */
    targetRange: 160934, fuelRate: 0.00075,
  };

  /* ------------------------------ hud text ------------------------ */
  function flash(text) {
    state.flashText = text;
    state.flashUntil = performance.now() + 1800;
  }
  function callout(text, tone) {
    state.comms.push({ text: text, tone: tone || "info" });
    if (state.comms.length > 6) state.comms.shift();
    /* friendly traffic is voiced over the radio; bandits stay text-only */
    Radio.say(text, tone);
    Ops.event(text);
  }

  /* ------------------------------ sprites ------------------------- */
  var SPRITES = {};
  function softSprite(key, inner, outer) {
    if (SPRITES[key]) return SPRITES[key];
    var size = 64;
    var cv = document.createElement("canvas");
    cv.width = size; cv.height = size;
    var c = cv.getContext("2d");
    var g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, inner); g.addColorStop(1, outer);
    c.fillStyle = g; c.fillRect(0, 0, size, size);
    SPRITES[key] = cv;
    return cv;
  }
  function smokeSprite() { return softSprite("smoke", "rgba(232,207,176,0.9)", "rgba(214,186,155,0)"); }
  function fireSprite() {
    if (SPRITES.fire) return SPRITES.fire;
    var size = 64;
    var cv = document.createElement("canvas");
    cv.width = size; cv.height = size;
    var c = cv.getContext("2d");
    var g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255,250,228,1)");
    g.addColorStop(0.42, "rgba(255,158,48,0.86)");
    g.addColorStop(1, "rgba(188,38,8,0)");
    c.fillStyle = g; c.fillRect(0, 0, size, size);
    SPRITES.fire = cv;
    return cv;
  }
  /* A burning flare pellet: white-hot core, yellow rim, orange fall-off. */
  function flareSprite() {
    if (SPRITES.flare) return SPRITES.flare;
    var size = 64;
    var cv = document.createElement("canvas");
    cv.width = size; cv.height = size;
    var c = cv.getContext("2d");
    var g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.16, "rgba(255,252,234,0.99)");
    g.addColorStop(0.32, "rgba(255,228,158,0.86)");
    g.addColorStop(0.58, "rgba(255,156,58,0.34)");
    g.addColorStop(1, "rgba(255,96,16,0)");
    c.fillStyle = g; c.fillRect(0, 0, size, size);
    SPRITES.flare = cv;
    return cv;
  }
  function haloSprite() { return softSprite("halo", "rgba(255,184,96,0.4)", "rgba(255,110,20,0)"); }
  function chaffSprite() { return softSprite("chaff", "rgba(235,244,255,0.9)", "rgba(190,206,224,0)"); }

  function drawPuff(ctx, img, x, y, r, alpha) {
    if (alpha <= 0.008 || r <= 0.4) return;
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    ctx.globalAlpha = 1;
  }

  function addSmoke(pos, size, ttl, alpha, kind, vel) {
    if (state.smoke.length > 1400) state.smoke.shift();
    var life = ttl || CONFIG.smokeLife;
    var start = size || 4;
    var type = kind || "light";
    state.smoke.push({
      pos: pos, vel: vel || null, lla: toLla(pos), life: life, ttl: life, size: start,
      grow: type === "fire" ? start * 3 : type === "white" ? start * 1.5 : start * 0.25,
      alpha: alpha == null ? 0.2 : alpha, kind: type,
    });
  }

  /* ------------------------ cesium world layer -------------------- */
  /* Smoke and flare pellets are billboards so Cesium depth-tests them against
     the cockpit and they cost one draw call instead of a per-puff canvas blit. */
  var WORLD = { ready: false, tries: 0, pool: [], coll: null, smokeImg: null, fireImg: null, whiteImg: null, colors: {} };

  function initWorldLayer() {
    if (WORLD.ready || WORLD.tries > 4) return WORLD.ready;
    var C = C3(), viewer = getViewer();
    if (!C || !viewer || !viewer.scene || !viewer.scene.primitives) return false;
    if (!C.BillboardCollection || !C.Cartesian3) return false;
    WORLD.tries += 1;
    try {
      WORLD.smokeImg = smokeSprite().toDataURL();
      WORLD.fireImg = fireSprite().toDataURL();
      WORLD.whiteImg = softSprite("white", "rgba(248,248,246,0.92)", "rgba(226,229,231,0)").toDataURL();
      var coll = new C.BillboardCollection({ scene: viewer.scene });
      for (var i = 0; i < 1400; i++) {
        WORLD.pool.push(coll.add({
          position: new C.Cartesian3(0, 0, 0), image: WORLD.smokeImg, scale: 1,
          sizeInMeters: true, show: false, color: C.Color.WHITE,
        }));
      }
      viewer.scene.primitives.add(coll);
      WORLD.coll = coll;
      WORLD.ready = true;
      return true;
    } catch (e) {
      WORLD.ready = false;
      return false;
    }
  }

  function puffColor(C, a, kind) {
    var q = Math.max(0, Math.min(24, Math.round(a * 24)));
    var key = (kind || "light") + q;
    if (!WORLD.colors[key]) {
      var base = kind === "fire" ? C.Color.fromCssColorString("#ffa347")
        : kind === "dark" ? C.Color.fromCssColorString("#2a2a2a")
          : kind === "white" ? C.Color.fromCssColorString("#f4f4f1")
            : C.Color.WHITE;
      WORLD.colors[key] = base.withAlpha(q / 24);
    }
    return WORLD.colors[key];
  }

  function syncSmoke() {
    if (!WORLD.ready) return;
    var C = C3();
    var list = state.smoke;
    var n = Math.min(list.length, WORLD.pool.length);
    for (var i = 0; i < WORLD.pool.length; i++) {
      var b = WORLD.pool[i];
      if (i >= n) { if (b.show) b.show = false; continue; }
      var p = list[i];
      var pk = p.life / p.ttl;
      if (!b.cart) b.cart = new C.Cartesian3();
      C.Cartesian3.fromDegrees(p.lla.lon, p.lla.lat, p.lla.alt, C.Ellipsoid.WGS84, b.cart);
      b.position = b.cart;
      var cap = p.kind === "fire" ? 110 : p.kind === "white" ? 58 : p.kind === "dark" ? 72 : 65;
      b.width = b.height = Math.max(1, Math.min(cap, p.size)) * 2;
      var img = p.kind === "fire" ? WORLD.fireImg : p.kind === "white" ? WORLD.whiteImg : WORLD.smokeImg;
      if (b.image !== img) b.image = img;
      b.color = puffColor(C, p.alpha * Math.min(1, pk / 0.2), p.kind);
      b.show = true;
    }
  }

  /* ------------------------- flare burners ------------------------ */
  var FLARES = { ready: false, pool: [], coll: null, img: null, halo: null, core: null, warm: null };

  function initFlareLayer() {
    if (FLARES.ready) return true;
    var C = C3(), viewer = getViewer();
    if (!C || !viewer || !viewer.scene || !C.BillboardCollection) return false;
    try {
      FLARES.img = flareSprite().toDataURL();
      FLARES.halo = haloSprite().toDataURL();
      FLARES.core = C.Color.fromCssColorString("#fffdf6");
      FLARES.warm = C.Color.fromCssColorString("#ffa457");
      var coll = new C.BillboardCollection({ scene: viewer.scene });
      for (var i = 0; i < 96; i++) {
        FLARES.pool.push(coll.add({
          position: new C.Cartesian3(0, 0, 0), image: i % 2 ? FLARES.halo : FLARES.img,
          sizeInMeters: true, scale: 0.1, show: false, color: C.Color.WHITE,
        }));
      }
      viewer.scene.primitives.add(coll);
      FLARES.coll = coll;
      FLARES.ready = true;
      return true;
    } catch (e) { FLARES.ready = false; return false; }
  }

  function syncFlares() {
    if (!FLARES.ready && !initFlareLayer()) return;
    var C = C3();
    var list = state.flares || [];
    var slots = Math.floor(FLARES.pool.length / 2);
    for (var i = 0; i < slots; i++) {
      var core = FLARES.pool[i * 2], halo = FLARES.pool[i * 2 + 1];
      if (i >= list.length) {
        if (core.show) core.show = false;
        if (halo.show) halo.show = false;
        continue;
      }
      var f = list[i];
      if (!core.cart) core.cart = new C.Cartesian3();
      C.Cartesian3.fromDegrees(f.lla.lon, f.lla.lat, f.lla.alt, C.Ellipsoid.WGS84, core.cart);
      core.position = core.cart;
      halo.position = core.cart;
      var lit = Math.min(1, f.life / 0.1) * Math.min(1, Math.max(0, (f.ttl - f.life) / 0.8));
      var flicker = 0.82 + Math.random() * 0.36;
      core.scale = 0.075 * flicker * (0.65 + 0.35 * lit);
      core.color = FLARES.core.withAlpha(0.55 + 0.45 * lit);
      core.show = true;
      halo.scale = 0.3 * (0.78 + 0.22 * flicker) * (0.5 + 0.5 * lit);
      halo.color = FLARES.warm.withAlpha(0.05 + 0.17 * lit);
      halo.show = true;
    }
  }

  /* ----------------------- missile / rocket bodies ---------------- */
  var ORI = null;

  function bodyGeometry(C, kind) {
    var missile = kind === "missile";
    return {
      length: missile ? 6.5 : 3.4,
      topRadius: missile ? 0.07 : 0.04,
      bottomRadius: missile ? 0.36 : 0.17,
      material: C.Color.fromCssColorString(missile ? "#d8dbd0" : "#efe9d4"),
    };
  }

  function placeBodies(C, viewer, list, kind) {
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (!o.body) {
        try {
          o.body = viewer.entities.add({
            position: C.Cartesian3.fromDegrees(o.lla.lon, o.lla.lat, o.lla.alt),
            cylinder: bodyGeometry(C, kind),
          });
        } catch (e) { o.body = null; }
        if (!o.body) continue;
      }
      C.Cartesian3.fromDegrees(o.lla.lon, o.lla.lat, o.lla.alt, C.Ellipsoid.WGS84, ORI.pos);
      C.Cartesian3.normalize(ORI.pos, ORI.up);
      ORI.dir.x = o.vel.x; ORI.dir.y = o.vel.y; ORI.dir.z = o.vel.z;
      C.Cartesian3.normalize(ORI.dir, ORI.dir);
      C.Cartesian3.cross(ORI.dir, ORI.up, ORI.right);
      if (C.Cartesian3.magnitude(ORI.right) < 1e-6) continue;
      C.Cartesian3.normalize(ORI.right, ORI.right);
      C.Cartesian3.cross(ORI.right, ORI.dir, ORI.tup);
      C.Matrix3.setColumn(ORI.m, 0, ORI.right, ORI.m);
      C.Matrix3.setColumn(ORI.m, 1, ORI.tup, ORI.m);
      C.Matrix3.setColumn(ORI.m, 2, ORI.dir, ORI.m);
      C.Quaternion.fromRotationMatrix(ORI.m, ORI.q);
      o.body.position = C.Cartesian3.clone(ORI.pos);
      o.body.orientation = C.Quaternion.clone(ORI.q);
    }
  }

  function syncBodies() {
    var C = C3(), viewer = getViewer();
    if (!C || !viewer || !viewer.entities) return;
    if (!ORI) {
      ORI = {
        up: new C.Cartesian3(), dir: new C.Cartesian3(), right: new C.Cartesian3(),
        tup: new C.Cartesian3(), pos: new C.Cartesian3(), m: new C.Matrix3(), q: new C.Quaternion(),
      };
    }
    placeBodies(C, viewer, state.missiles, "missile");
    placeBodies(C, viewer, state.sead, "rocket");
    placeBodies(C, viewer, state.aim9, "missile");
    placeBodies(C, viewer, state.bombs, "missile");
  }

  function dropBody(o) {
    var viewer = getViewer();
    if (!o || !o.body) return;
    try { viewer.entities.remove(o.body); } catch (e) { /* already gone */ }
    o.body = null;
  }

  /* ---------------------------- explosions ------------------------ */
  var FXS = {};
  function fxCanvas(size, paint) {
    var cv = document.createElement("canvas");
    cv.width = size; cv.height = size;
    paint(cv.getContext("2d"), size);
    return cv;
  }
  function fxCore() {
    if (FXS.core) return FXS.core;
    FXS.core = fxCanvas(128, function (c, s) {
      var g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, "rgba(255,255,248,1)");
      g.addColorStop(0.24, "rgba(255,236,176,0.98)");
      g.addColorStop(0.54, "rgba(255,140,42,0.9)");
      g.addColorStop(0.79, "rgba(178,50,10,0.52)");
      g.addColorStop(1, "rgba(96,22,6,0)");
      c.fillStyle = g; c.fillRect(0, 0, s, s);
    });
    return FXS.core;
  }
  function fxClump() {
    if (FXS.clump) return FXS.clump;
    FXS.clump = fxCanvas(128, function (c, s) {
      c.globalCompositeOperation = "lighter";
      for (var i = 0; i < 15; i++) {
        var a = (i / 15) * Math.PI * 2 + i * 0.7;
        var r = s * (0.08 + 0.1 * (((i * 7) % 5) / 5));
        var cx = s / 2 + Math.cos(a) * r, cy = s / 2 + Math.sin(a) * r * 0.84;
        var rad = s * (0.15 + 0.07 * (((i * 3) % 4) / 4));
        var g = c.createRadialGradient(cx, cy, 0, cx, cy, rad);
        g.addColorStop(0, "rgba(255,222,158,0.6)");
        g.addColorStop(0.46, "rgba(255,124,32,0.34)");
        g.addColorStop(1, "rgba(148,30,6,0)");
        c.fillStyle = g;
        c.beginPath(); c.arc(cx, cy, rad, 0, Math.PI * 2); c.fill();
      }
    });
    return FXS.clump;
  }
  function fxDust() {
    if (FXS.dust) return FXS.dust;
    FXS.dust = fxCanvas(96, function (c, s) {
      var g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, "rgba(216,198,166,0.5)");
      g.addColorStop(0.5, "rgba(186,168,138,0.26)");
      g.addColorStop(1, "rgba(150,134,110,0)");
      c.fillStyle = g; c.fillRect(0, 0, s, s);
    });
    return FXS.dust;
  }
  function worldPx(proj, lat, lon, alt, metres) {
    var a = proj.project(lat, lon, alt);
    if (!a) return 0;
    var b = proj.project(lat, lon, alt + metres);
    if (!b) return 0;
    return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
  }

  function drawExplosions(ctx, proj) {
    var list = state.fx;
    if (!list.length) return;
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      var k = Math.max(0, Math.min(1, e.age / e.ttl));
      var c = proj.project(e.lla.lat, e.lla.lon, e.lla.alt);
      if (!c) continue;
      var perMetre = worldPx(proj, e.lla.lat, e.lla.lon, e.lla.alt, 12) / 12;
      if (!isFinite(perMetre) || perMetre <= 0.0001) continue;
      var rad = Math.max(2.5, e.scale * 20 * perMetre);
      var fade = 1 - k;
      var seed = e.seed || 1;

      ctx.save();
      if (e.ground) {
        var dr = rad * (1.5 + k * 3.4);
        ctx.globalAlpha = 0.36 * fade;
        ctx.drawImage(fxDust(), c.x - dr, c.y - dr * 0.4, dr * 2, dr * 0.8);
        ctx.globalAlpha = 1;
      }
      for (var s = 0; s < 5; s++) {
        var ph = s / 5;
        var rise = rad * (0.55 + k * 2.7 + ph * 0.55);
        var rr = rad * (0.95 + k * 2.3 + ph * 0.4);
        var ox = Math.sin(seed + s * 2.1) * rad * (0.35 + k * 1.5);
        drawPuff(ctx, smokeSprite(), c.x + ox, c.y - rise, rr, 0.3 * fade * (1 - ph * 0.5));
      }
      ctx.globalCompositeOperation = "lighter";
      var core = rad * (0.6 + 0.9 * Math.pow(k, 0.42));
      var ca = Math.pow(fade, 1.45);
      ctx.globalAlpha = ca;
      ctx.drawImage(fxCore(), c.x - core, c.y - core, core * 2, core * 2);
      var cl = rad * (1.05 + 1.55 * Math.pow(k, 0.5));
      ctx.globalAlpha = ca * 0.92;
      ctx.save();
      ctx.translate(c.x, c.y - rad * 0.28);
      ctx.rotate(seed * 0.7 + k * 1.3);
      ctx.drawImage(fxClump(), -cl, -cl, cl * 2, cl * 2);
      ctx.restore();
      if (k < 0.16) {
        var fl = rad * 3.1;
        ctx.globalAlpha = (1 - k / 0.16) * 0.8;
        ctx.drawImage(fxCore(), c.x - fl, c.y - fl, fl * 2, fl * 2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      for (var j = 0; j < 14; j++) {
        var ang = (j / 14) * Math.PI * 2 + seed;
        var sp = rad * (1.1 + ((j * 13) % 9) / 4) * Math.min(1, k * 3.6);
        var drop = k * k * rad * 1.9;
        var x = c.x + Math.cos(ang) * sp;
        var y = c.y + Math.sin(ang) * sp * 0.72 + drop;
        ctx.globalAlpha = Math.max(0, 1 - k * 1.3);
        ctx.strokeStyle = "#ffd08a";
        ctx.lineWidth = Math.max(0.7, rad * 0.055);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - Math.cos(ang) * rad * 0.34, y - Math.sin(ang) * rad * 0.24 + rad * 0.1);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (k < 0.62) {
        var q = 1 - k / 0.62;
        ctx.strokeStyle = "rgba(255,240,218," + (0.46 * q).toFixed(3) + ")";
        ctx.lineWidth = Math.max(0.8, rad * 0.1 * q);
        ctx.beginPath();
        ctx.arc(c.x, c.y, rad * (0.9 + k * 5.4), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /* ------------------------------ shake --------------------------- */
  var SHAKE = { el: null, on: false };

  function addShake(amp, seconds) {
    var now = performance.now() / 1000;
    if (now >= state.shake.until) state.shake.amp = amp;
    else state.shake.amp = Math.max(state.shake.amp, amp);
    state.shake.until = Math.max(state.shake.until, now + seconds);
  }

  function applyShake(now) {
    var viewer = getViewer();
    var el = viewer && viewer.canvas ? viewer.canvas : null;
    if (!el) return;
    if (SHAKE.el && SHAKE.el !== el) {
      SHAKE.el.style.transform = "";
      SHAKE.el = null; SHAKE.on = false;
    }
    var left = state.shake.until - now;
    var a = left > 0 ? state.shake.amp * Math.min(1, left / 1.6) : 0;
    if (a <= 0.06) {
      if (SHAKE.on) { SHAKE.el.style.transform = ""; SHAKE.on = false; }
      return;
    }
    var x = (Math.sin(now * 61.7) * 0.62 + Math.sin(now * 103.1 + 1.3) * 0.38) * a;
    var y = (Math.sin(now * 71.3 + 0.7) * 0.62 + Math.sin(now * 89.7 + 2.1) * 0.38) * a;
    var r = (Math.sin(now * 43.1 + 0.4) * 0.5 + Math.sin(now * 97.9) * 0.5) * a * 0.1;
    el.style.transform = "translate3d(" + x.toFixed(2) + "px," + y.toFixed(2) + "px,0) rotate(" + r.toFixed(3) + "deg) scale(1.04)";
    SHAKE.el = el; SHAKE.on = true;
  }

  /* ------------------------------ audio --------------------------- */
  function makeRotaryAudio(c, destination) {
    var duration = 2, count = Math.floor(c.sampleRate * duration);
    var buffer = c.createBuffer(1, count, c.sampleRate), data = buffer.getChannelData(0);
    var low = 0;
    for (var i = 0; i < count; i++) {
      var t = i / c.sampleRate, phase = (t * 96) % 1;
      var noise = Math.random() * 2 - 1;
      low = low * 0.92 + noise * 0.08;
      var crack = Math.exp(-phase * 42);
      var body = Math.sin(t * Math.PI * 2 * 96) * 0.32 + Math.sin(t * Math.PI * 2 * 48) * 0.2;
      data[i] = Math.tanh((noise * (0.14 + crack * 1.8) + low * 2.8 + body) * 1.35) * 0.88;
    }
    var source = c.createBufferSource(), high = c.createBiquadFilter();
    var lowpass = c.createBiquadFilter(), gain = c.createGain(), active = false;
    source.buffer = buffer; source.loop = true;
    high.type = "highpass"; high.frequency.value = 48;
    lowpass.type = "lowpass"; lowpass.frequency.value = 6200; lowpass.Q.value = 0.65;
    gain.gain.value = 0;
    source.connect(high); high.connect(lowpass); lowpass.connect(gain); gain.connect(destination);
    source.start();
    return {
      shoot: function () {
        if (active) return;
        active = true;
        var t = c.currentTime;
        source.playbackRate.cancelScheduledValues(t); source.playbackRate.setValueAtTime(0.76, t);
        source.playbackRate.linearRampToValueAtTime(1, t + 0.12);
        gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(gain.gain.value, t);
        gain.gain.linearRampToValueAtTime(0.82, t + 0.035);
      },
      stop: function () {
        if (!active) return;
        active = false;
        var t = c.currentTime;
        gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(gain.gain.value, t);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
        source.playbackRate.cancelScheduledValues(t); source.playbackRate.setValueAtTime(source.playbackRate.value, t);
        source.playbackRate.linearRampToValueAtTime(0.55, t + 0.2);
      },
    };
  }

  var SFX = (function () {
    var ctx = null, buf = null, rotary = null, master = null, warnNext = 0;
    var warbleNode = null, warbleStep = 0;

    function ac() {
      if (ctx) {
        if (ctx.state === "suspended") { try { ctx.resume(); } catch (e) { /* blocked until a gesture */ } }
        return ctx;
      }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); } catch (e) { return null; }
      return ctx;
    }
    function noise(c) {
      if (!buf) {
        var n = Math.floor(c.sampleRate * 0.9);
        buf = c.createBuffer(1, n, c.sampleRate);
        var d = buf.getChannelData(0);
        for (var i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      }
      var s = c.createBufferSource();
      s.buffer = buf; s.loop = true;
      return s;
    }
    /* One compressed master bus: a full gun burst cannot clip the mix. */
    function bus(c) {
      if (master) return master;
      try {
        var out = c.createGain();
        out.gain.value = 1.7;
        var comp = c.createDynamicsCompressor();
        comp.threshold.value = -16; comp.knee.value = 20; comp.ratio.value = 8;
        comp.attack.value = 0.002; comp.release.value = 0.22;
        out.connect(comp); comp.connect(c.destination);
        master = out;
      } catch (e) { master = c.destination; }
      return master;
    }
    function whoosh(dur, f0, f1, gain, type, q, delay) {
      var c = ac();
      if (!c) return;
      var s = noise(c), f = c.createBiquadFilter(), g = c.createGain();
      var t = c.currentTime + (delay || 0);
      f.type = type || "lowpass"; f.Q.value = q || 0.8;
      f.frequency.setValueAtTime(f0, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f); f.connect(g); g.connect(bus(c));
      s.start(t); s.stop(t + dur + 0.05);
    }
    function tone(freq, dur, gain, type, to, delay) {
      var c = ac();
      if (!c) return;
      var o = c.createOscillator(), g = c.createGain();
      var t = c.currentTime + (delay || 0);
      o.type = type || "sine";
      o.frequency.setValueAtTime(freq, t);
      if (to) o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(bus(c));
      o.start(t); o.stop(t + dur + 0.02);
    }
    /* ALR-67 warble: one square tone swinging 455..555 Hz; the swing rate
       sets how urgent it is. */
    function warbleStop() {
      if (!warbleNode) return;
      var c = ac(), n = warbleNode;
      warbleNode = null; warbleStep = 0;
      if (!c) return;
      var t = c.currentTime;
      try {
        n.gain.gain.cancelScheduledValues(t);
        n.gain.gain.setValueAtTime(n.gain.gain.value, t);
        n.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
        n.osc.stop(t + 0.06); n.lfo.stop(t + 0.06);
      } catch (e) { /* already stopped */ }
    }
    function warbleStart(step) {
      var c = ac();
      if (!c) return;
      if (warbleNode && warbleStep === step) return;
      warbleStop();
      var o = c.createOscillator(), lfo = c.createOscillator();
      var depth = c.createGain(), g = c.createGain();
      var t = c.currentTime;
      o.type = "square"; o.frequency.value = 505;
      lfo.type = "square"; lfo.frequency.value = 1 / (2 * step);
      depth.gain.value = 50;
      lfo.connect(depth); depth.connect(o.frequency);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05, t + 0.01);
      o.connect(g); g.connect(bus(c));
      o.start(t); lfo.start(t);
      warbleNode = { osc: o, lfo: lfo, gain: g };
      warbleStep = step;
    }
    return {
      unlock: function () { ac(); },
      launch: function () { whoosh(1.1, 260, 1600, 0.16, "bandpass", 1.4); tone(78, 0.6, 0.12, "sine", 42); },
      explosion: function (k) {
        var g = Math.min(1, 0.5 * (k || 1));
        whoosh(0.22, 4200, 500, g * 0.85, "bandpass", 0.8);
        whoosh(1.8, 900, 45, g * 1.1, "lowpass", 0.7);
        whoosh(2.6, 300, 40, g * 0.6, "lowpass", 0.5, 0.08);
        tone(64, 1.4, g * 0.9, "sine", 26);
      },
      /* flare: the cartridge pops, the pellet ignites with a bright hiss and
         keeps fizzing as it falls behind the jet */
      flare: function () {
        whoosh(0.05, 5200, 2600, 0.16, "highpass", 0.9);
        tone(128, 0.09, 0.12, "triangle", 58);
        whoosh(0.55, 3400, 700, 0.075, "bandpass", 1.6, 0.03);
        whoosh(1.1, 1900, 320, 0.03, "bandpass", 0.8, 0.16);
      },
      /* chaff: foil strips burst out and flutter away in a short dry rattle */
      chaff: function () {
        whoosh(0.06, 6200, 3200, 0.13, "highpass", 1.2);
        for (var k = 0; k < 5; k++) whoosh(0.045, 4600 + k * 420, 1800, 0.05, "bandpass", 3.2, 0.03 + k * 0.045);
      },
      sead: function () {
        whoosh(0.12, 3800, 700, 0.42, "bandpass", 1.0);
        whoosh(1.8, 240, 3000, 0.5, "bandpass", 1.0);
        whoosh(1.5, 800, 90, 0.36, "lowpass", 0.8);
        tone(58, 1.2, 0.3, "sine", 30);
      },
      siteDown: function () { whoosh(1.7, 900, 50, 0.4, "lowpass", 0.6); tone(42, 1.3, 0.26, "sine", 20); },
      gun: function () {
        var c = ac();
        if (!c) return;
        if (!rotary) rotary = makeRotaryAudio(c, bus(c));
        rotary.shoot();
      },
      gunStop: function () { if (rotary) rotary.stop(); },
      deny: function () { tone(180, 0.16, 0.06, "square", 130); },
      alert: {
        /* StatusChange: one 455 Hz tone, 0.335 s. */
        status: function () { tone(455, 0.335, 0.055, "square"); },
        /* Waterfall: 550, 520, 490, 470 Hz, 83 ms each — a new aircraft radar. */
        contact: function () {
          tone(550, 0.083, 0.05, "square");
          tone(520, 0.083, 0.05, "square", 0, 0.083);
          tone(490, 0.083, 0.05, "square", 0, 0.166);
          tone(470, 0.083, 0.05, "square", 0, 0.249);
        },
        /* Surface search radar: three rising triangle tones. */
        surface: function () {
          tone(880, 0.07, 0.07, "triangle");
          tone(1100, 0.07, 0.07, "triangle", 0, 0.11);
          tone(1320, 0.08, 0.07, "triangle", 0, 0.22);
        },
        /* Radar uplink: warble alternating every 0.25 s — you are locked. */
        lockStart: function () { warbleStart(0.25); },
        /* Missile approach: the same warble, alternating every 0.1 s. */
        missileStart: function () { warbleStart(0.1); },
        silence: function () { warbleStop(); },
      },
      warn: function (interval) {
        if (interval <= 0) { warnNext = 0; return; }
        var c = ac();
        if (!c) return;
        var t = performance.now();
        if (t < warnNext) return;
        warnNext = t + interval;
        tone(1240, 0.055, 0.05, "square");
      },
    };
  })();

  /* ---------------------- F-16 EEGS gun funnel --------------------- */
  /* Bullet-path funnel: the rails span 600..3000 ft with width set by a 10 m
     target wingspan. They are projected ballistic history, not artwork glued
     to a bandit's future position. Changing the sight never changes a round's
     launch vector. */
  var GUNSIGHT = (function () {
    var history = [], now = 0;
    var near = 600 * 0.3048, far = 3000 * 0.3048;

    function reset() { history = []; }

    function update(time) {
      now = time;
      var frame = state.weaponFrame;
      if (!frame) return;
      var last = history[history.length - 1];
      if (last && (dist(frame.origin, last.origin) > 250 || time - last.time > 0.25)) reset();
      else if (last && time - last.time < 1 / 60) return;
      var shot = playerGunPose(frame);
      history.push({ time: time, origin: frame.origin, pos: shot.pos, vel: shot.velocity });
      while (history.length > 90 || (history.length > 2 && time - history[1].time > 1.2)) history.shift();
    }

    function bulletAt(age) {
      var time = now - age;
      if (history.length < 2 || time < history[0].time) return null;
      for (var i = history.length - 2; i >= 0; i--) {
        var a = history[i], b = history[i + 1];
        if (a.time > time) continue;
        var t = Math.max(0, Math.min(1, (time - a.time) / Math.max(0.0001, b.time - a.time)));
        var p = add(mul(a.pos, 1 - t), mul(b.pos, t));
        var v = add(mul(a.vel, 1 - t), mul(b.vel, t));
        return add(add(p, mul(v, age)), mul(unit(p), -0.5 * 9.8 * age * age));
      }
      return null;
    }

    function project(pos) {
      var lla = toLla(pos);
      return state.projector.project(lla.lat, lla.lon, lla.alt);
    }

    function rail(ctx, points) {
      if (points.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (var i = 1; i < points.length - 1; i++) {
        var p = points[i], next = points[i + 1];
        ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
      }
      var end = points[points.length - 1];
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
    }

    function targetRange(frame) {
      var range = Infinity;
      for (var i = 0; i < state.bandits.length; i++) {
        var b = state.bandits[i];
        if (!b.alive) continue;
        var offset = sub(b.pos, frame.origin), r = len(offset);
        var forward = offset.x * frame.forward.x + offset.y * frame.forward.y + offset.z * frame.forward.z;
        if (r >= near && r <= far && forward > r * 0.7 && r < range) range = r;
      }
      return range;
    }

    function draw(ctx, alpha, w, h) {
      var frame = state.weaponFrame;
      if (!frame || !state.projector) return;
      var left = [], right = [], halfSpan = CONFIG.gunTargetSpan * 0.5;
      var limit = Math.max(56, Math.min(w || 900, h || 900) * 0.16);
      var arc = 0, lastL = null, lastR = null, steps = 16;
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = "rgba(126,255,170," + alpha.toFixed(2) + ")";
      ctx.lineWidth = 1.3;
      ctx.lineJoin = "round";
      for (var i = 0; i <= steps; i++) {
        var range = near + (far - near) * i / steps;
        var p = bulletAt(range / CONFIG.gunSpeed);
        var l = p && project(add(p, mul(frame.right, -halfSpan)));
        var r = p && project(add(p, mul(frame.right, halfSpan)));
        if (!l || !r) break;
        if (lastL) {
          var dl = Math.sqrt((l.x - lastL.x) * (l.x - lastL.x) + (l.y - lastL.y) * (l.y - lastL.y));
          var dr = Math.sqrt((r.x - lastR.x) * (r.x - lastR.x) + (r.y - lastR.y) * (r.y - lastR.y));
          var seg = Math.max(dl, dr);
          if (arc + seg > limit) {
            var t = seg > 0.001 ? Math.max(0, Math.min(1, (limit - arc) / seg)) : 0;
            left.push({ x: lastL.x + (l.x - lastL.x) * t, y: lastL.y + (l.y - lastL.y) * t });
            right.push({ x: lastR.x + (r.x - lastR.x) * t, y: lastR.y + (r.y - lastR.y) * t });
            break;
          }
          arc += seg;
        }
        left.push(l); right.push(r);
        lastL = l; lastR = r;
      }
      rail(ctx, left); rail(ctx, right);
      var shot = playerGunPose(frame), bore = project(add(shot.pos, mul(shot.dir, 2000)));
      if (bore) {
        ctx.beginPath();
        ctx.moveTo(bore.x - 7, bore.y); ctx.lineTo(bore.x + 7, bore.y);
        ctx.moveTo(bore.x, bore.y - 7); ctx.lineTo(bore.x, bore.y + 7);
        ctx.stroke();
      }
      var target = targetRange(frame);
      var bullet = isFinite(target) && bulletAt(target / CONFIG.gunSpeed);
      var pip = bullet && project(bullet);
      if (pip) {
        ctx.beginPath(); ctx.arc(pip.x, pip.y, 5, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(pip.x, pip.y, 1, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    return { update: update, draw: draw, reset: reset };
  })();


/* ================= PART B1: terrain, flight model, aircraft ================= */

  /* --------------------------- terrain ---------------------------- */
  /* Cesium only knows the height of a tile it has already streamed in: over
     unloaded ground getHeight gives nothing back. That reads as unknown, not
     as sea level, or a fighter in the mountains flies straight into a ridge. */
  var groundCache = [];

  function groundMaybe(lat, lon) {
    var C = C3(), v = getViewer();
    if (!C || !v || !v.scene || !v.scene.globe) return null;
    var h = v.scene.globe.getHeight(C.Cartographic.fromDegrees(lon, lat));
    if (typeof h !== "number" || !isFinite(h)) return null;
    var last = groundCache[groundCache.length - 1];
    if (!last || Math.abs(last.lat - lat) > 0.0005 || Math.abs(last.lon - lon) > 0.0005) {
      groundCache.push({ lat: lat, lon: lon, h: h, t: performance.now() });
      if (groundCache.length > 900) groundCache.shift();
    }
    return h;
  }
  function ground(lat, lon) {
    var h = groundMaybe(lat, lon);
    return h === null ? 0 : h;
  }
  /* The nearest height the jets have actually seen, so a sample over a tile
     that has not streamed in still gets the height of the ridge it sits on. */
  function seenGround(lat, lon) {
    var now = performance.now(), best = null, bestD = 0.08;
    for (var i = groundCache.length - 1; i >= 0; i--) {
      var e = groundCache[i];
      if (now - e.t > 25000) continue;
      var d = Math.max(Math.abs(e.lat - lat), Math.abs(e.lon - lon));
      if (d < bestD) { bestD = d; best = e.h; }
    }
    return best;
  }
  function safeGround(b, lat, lon) {
    var h = groundMaybe(lat, lon);
    if (h !== null) return h;
    var near = seenGround(lat, lon);
    if (near !== null) return near;
    return b && b.gKnown ? b.gAlt : 0;
  }
  function groundOf(b) {
    var now = performance.now();
    if (!b.gAt || now - b.gAt > 300) {
      b.gAt = now;
      var h = groundMaybe(b.lla.lat, b.lla.lon);
      if (h !== null) { b.gAlt = h; b.gKnown = true; }
    }
    return b.gAlt || 0;
  }
  function aglOf(b) { return b.lla.alt - groundOf(b); }

  var TERRAIN_STEPS = [120, 300, 700, 1400, 2400, 3600, 5200];

  /* Ground along the commanded path, with a short cache: each sample carries
     its height and the altitude the jet will have when it gets there. */
  function terrainAhead(b, aim) {
    var now = performance.now();
    var cmd = aim ? unit(sub(aim, b.pos)) : unit(b.vel);
    if (b.tAt && now - b.tAt < 260 && b.tAhead && b.tCmd && dot(cmd, b.tCmd) > 0.94) return b.tAhead;
    b.tAt = now; b.tCmd = cmd;
    var path = len(b.vel) > 60 ? unit(add(mul(cmd, 0.7), mul(unit(b.vel), 0.3))) : cmd;
    var up = unit(b.pos);
    var vUp = dot(path, up);
    var speed = Math.max(90, b.speed || 200);
    var samples = [], top = -1e9, topAt = 0;
    for (var i = 0; i < TERRAIN_STEPS.length; i++) {
      var step = TERRAIN_STEPS[i];
      var p = toLla(add(b.pos, mul(path, step)));
      var h = safeGround(b, p.lat, p.lon);
      samples.push({ at: step, h: h, arrive: b.lla.alt + vUp * (step / speed) });
      if (h > top) { top = h; topAt = step; }
    }
    b.tAhead = { samples: samples, height: top, at: topAt, path: path, vUp: vUp, speed: speed };
    return b.tAhead;
  }
  function ridgeWithin(ahead, d) {
    if (!ahead) return -1e9;
    var top = -1e9;
    for (var i = 0; i < ahead.samples.length; i++) {
      if (ahead.samples[i].at <= d) top = Math.max(top, ahead.samples[i].h);
    }
    return top;
  }
  /* How badly the ground on one heading beats the jet to its own altitude. */
  function ridgeScore(b, dir) {
    var steps = [900, 1900, 3200];
    var up = unit(b.pos);
    var vUp = b.vel ? dot(unit(b.vel), up) : 0;
    var speed = Math.max(90, b.speed || 200);
    var worst = -1e9;
    for (var i = 0; i < steps.length; i++) {
      var p = toLla(add(b.pos, mul(dir, steps[i])));
      var h = safeGround(b, p.lat, p.lon);
      worst = Math.max(worst, h - (b.lla.alt + vUp * (steps[i] / speed)));
    }
    return worst;
  }
  function lowSide(b, path) {
    var right = unit(cross(path, unit(b.pos)));
    if (!isFinite(right.x) || len(right) < 0.2) right = unit(cross(unit(b.vel), unit(b.pos)));
    var left = ridgeScore(b, unit(add(mul(path, 0.65), mul(right, -0.76))));
    var rightScore = ridgeScore(b, unit(add(mul(path, 0.65), mul(right, 0.76))));
    return rightScore <= left ? 1 : -1;
  }
  /* Climb over what the path is about to run into; when the wall is too close
     to out-climb, turn along the ridge to the side with more air. */
  function guardTerrain(b, aim) {
    var agl = aglOf(b);
    var up = unit(b.pos);
    var ahead = terrainAhead(b, aim);
    var need = 0, hitIn = 1e9;

    if (ahead) {
      for (var i = 0; i < ahead.samples.length; i++) {
        var s = ahead.samples[i];
        if (s.h + 70 <= s.arrive) continue;
        hitIn = Math.min(hitIn, s.at / ahead.speed);
        var slope = (s.h + 120 + s.at * 0.045 - b.lla.alt) / s.at;
        if (slope > need) need = slope;
      }
    }
    if (agl < 260 && ahead && ahead.vUp < 4) need = Math.max(need, (260 - agl) / 520);
    /* hard floor: inside a hundred metres nothing but a climb counts */
    if (agl < 110) need = Math.max(need, 1.2);
    if (need <= 0.02) { b.tGrip = 0; return aim; }

    var grip = Math.min(1, need / 0.5);
    if (hitIn < 6) grip = 1;

    var nose = len(b.vel) > 1 ? unit(b.vel) : aimDir(b.vel);
    var climb = unit(add(nose, mul(up, 0.45 + grip * 1.0)));
    if (grip > 0.72 && hitIn < 14) {
      var stamp = performance.now();
      if (!b.escAt || stamp > b.escAt) {
        b.escAt = stamp + 1600;
        b.escSide = lowSide(b, ahead ? ahead.path : nose);
      }
      var right = unit(cross(ahead ? ahead.path : nose, up));
      if (!isFinite(right.x) || len(right) < 0.2) right = unit(cross(nose, up));
      climb = unit(add(climb, mul(right, (b.escSide || 1) * 0.8)));
    }
    b.tGrip = grip;
    return add(mul(aim, 1 - grip), mul(add(b.pos, mul(climb, 2400)), grip));
  }
  function clampDive(b, aim) {
    if (aglOf(b) > 3400) return aim;
    var t = toLla(aim);
    var flat = bearingRange(b.lla.lat, b.lla.lon, t.lat, t.lon).d;
    var slope = aglOf(b) > 2000 ? 0.9 : 0.45;
    var ridge = ridgeWithin(terrainAhead(b, aim), Math.max(300, flat)) + 120;
    var floorAlt = Math.max(ridge, b.lla.alt - Math.max(170, flat * slope));
    return t.alt < floorAlt ? ecef(t.lat, t.lon, floorAlt) : aim;
  }
  /* Line of sight over the ground: an IR seeker cannot see through a ridge. */
  function terrainBlocked(a, b) {
    var span = dist(a, b);
    if (span < 80) return false;
    var n = Math.min(16, Math.max(5, Math.round(span / 320)));
    for (var i = 1; i < n; i++) {
      var p = add(a, mul(sub(b, a), i / n));
      var lla = toLla(p);
      var h = groundMaybe(lla.lat, lla.lon);
      if (h !== null && h > lla.alt - 15) return true;
    }
    return false;
  }
  function terrainHit(b) {
    var h = groundMaybe(b.lla.lat, b.lla.lon);
    return h !== null ? b.lla.alt <= h + 2 : b.lla.alt <= groundOf(b) + 2;
  }

  /* --------------------------- flight model ----------------------- */
  /* A compact energy model for the AI jets: lift-limited load factor, induced
     drag, gravity along the flight path, and a real stall below stall speed
     where the nose falls and the controls go soft until it builds speed back. */
  var FLIGHT = (function () {
    var F = {
      stall: 74,        /* m/s, about 144 kn clean */
      recover: 98,      /* m/s before the wing flies again */
      corner: 200,
      maxG: 9.4,
      thrust: 12.6,     /* m/s^2 at full dry thrust, falls off with speed */
      dragK: 7.4e-5,
      induced: 0.6,
      roll: 3.6,
      vne: 400,
      floor: 50,
    };

    function step(b, aim, throttle, dt) {
      var up = unit(b.pos);
      var cur = unit(b.vel);
      var v = Math.max(F.floor, len(b.vel));
      var to = sub(aim, b.pos);
      var desired = len(to) > 1 ? unit(to) : cur;

      var nLift = (v / F.stall) * (v / F.stall);
      var nMax = Math.min(F.maxG, nLift);
      if (v < F.stall) b.stalled = true;
      else if (b.stalled && v > F.recover) b.stalled = false;

      var authority = b.stalled ? 0.18 : 1;
      var rate = Math.min(1, (nMax * GRAV) / Math.max(60, v)) * authority;

      if (b.stalled) {
        desired = unit(add(mul(cur, 0.5), mul(up, -0.9)));
        rate = 0.3;
      }
      if (dot(cur, desired) < -0.999) {
        desired = unit(add(desired, mul(headingVec(b.lla.lat, b.lla.lon, 90), 0.12)));
      }
      var angle = Math.acos(Math.max(-1, Math.min(1, dot(cur, desired))));
      var t = angle > 1e-5 ? Math.min(1, (rate * dt) / angle) : 1;
      var next = unit(add(mul(cur, 1 - t), mul(desired, t)));

      /* bank into the turn, coordinated turn maths */
      var dh = headingOf(b, next) - headingOf(b, cur);
      var turn = Math.atan2(Math.sin(dh), Math.cos(dh));
      var wantBank = Math.max(-1.45, Math.min(1.45, Math.atan2(v * (turn / Math.max(1e-4, dt)), GRAV)));
      if (b.stalled) wantBank = (b.bank || 0) * 0.995;
      var roll = F.roll * dt;
      b.bank = (b.bank || 0) + Math.max(-roll, Math.min(roll, wantBank - (b.bank || 0)));

      /* energy: thrust, drag, and gravity along the flight path */
      var fpa = Math.asin(Math.max(-1, Math.min(1, dot(next, up))));
      var gLoad = Math.max(0, Math.min(F.maxG, nMax));
      var thrust = F.thrust * throttle * Math.max(0.18, 1 - v / 470);
      var drag = F.dragK * v * v + (gLoad - 1) * F.induced;
      var accel = thrust - drag - GRAV * Math.sin(fpa);
      v = Math.max(F.floor, Math.min(F.vne, v + accel * dt));

      b.speed = v;
      b.gLoad = gLoad;
      b.throttle = throttle;
      b.vel = mul(next, v);
      b.pos = add(b.pos, mul(b.vel, dt));
      b.lla = toLla(b.pos);
      return v;
    }

    return { step: step, limits: F };
  })();

  /* ----------------------------- aircraft -------------------------- */
  var AIR = (function () {
    var D2R_ = D2R, resources = {};

    /* Fallback airframes, built from boxes because the GeoFS models cannot
       always be downloaded. [span, chord, thick, right, fwd, up, colour, yaw, pitch, roll] */
    var PARTS = [
      [0.50, 2.0, 0.52, 0, 6.4, -0.10, "#3f454d"], [0.80, 1.7, 0.80, 0, 5.0, -0.05, "#707782"],
      [1.06, 1.9, 1.02, 0, 3.4, 0.00, "#8d94a0"], [1.46, 3.4, 1.30, 0, 1.1, 0.02, "#8d94a0"],
      [1.62, 3.0, 1.36, 0, -1.9, 0.00, "#8a919d"], [1.54, 3.9, 1.26, 0, -5.2, 0.00, "#848b96"],
      [1.24, 0.9, 1.06, 0, -7.6, 0.00, "#464c54"], [0.94, 2.4, 0.70, 0, 2.5, 0.80, "#1e2c39"],
      [0.78, 2.6, 0.40, 0, -0.7, 0.66, "#8d94a0"], [1.00, 2.2, 0.54, 0, 0.5, -0.78, "#333a42"],
      [4.5, 2.3, 0.20, -2.8, -1.2, -0.10, "#8d94a0", 32], [4.5, 2.3, 0.20, 2.8, -1.2, -0.10, "#8d94a0", -32],
      [1.7, 1.2, 0.16, -4.7, -2.2, -0.08, "#9aa1ab", 32], [1.7, 1.2, 0.16, 4.7, -2.2, -0.08, "#9aa1ab", -32],
      [2.3, 1.5, 0.16, -1.8, -6.3, -0.05, "#8d94a0", 30], [2.3, 1.5, 0.16, 1.8, -6.3, -0.05, "#8d94a0", -30],
      [0.18, 2.3, 2.5, 0, -5.5, 1.40, "#8d94a0", 0, 0, 18],
      [0.13, 1.4, 0.95, -0.68, -5.7, -0.80, "#7d848f", 0, -16, 0], [0.13, 1.4, 0.95, 0.68, -5.7, -0.80, "#7d848f", 0, 16, 0],
      [0.95, 3.0, 0.13, -1.15, 1.5, -0.04, "#9aa1ab", 8], [0.95, 3.0, 0.13, 1.15, 1.5, -0.04, "#9aa1ab", -8],
    ];
    /* KC-10 fallback: a trijet, so the tanker is still visible even if the
       DC-10 model cannot be drawn. [span, chord, thick, right, fwd, up, colour] */
    var TANKER_PARTS = [
      [5.0, 40, 5.0, 0, 0, 0, "#b7bcc1"], [3.6, 8, 3.6, 0, 22, -0.3, "#b7bcc1"],
      [3.0, 10, 3.0, 0, -23, 1.2, "#b7bcc1"], [0.6, 9, 12, 0, -24, 6, "#a9aeb3"],
      [17, 4.5, 0.5, 0, -26, 1.5, "#a9aeb3"], [46, 7.5, 0.7, 0, -1, -1.2, "#b0b5ba"],
      [2.2, 6, 2.2, -10, 1, -3.2, "#8d9297"], [2.2, 6, 2.2, 10, 1, -3.2, "#8d9297"],
      [2.4, 6, 2.4, 0, -21, 2.5, "#8d9297"], [0.5, 12, 0.5, 0, -34, -1.5, "#c9ccd0"],
    ];
    var NAVY_PARTS = [
      [0.55, 2.0, 0.55, 0, 6.6, -0.10, "#3f454d"], [0.85, 1.8, 0.85, 0, 5.2, -0.05, "#707782"],
      [1.15, 2.0, 1.08, 0, 3.5, 0.00, "#818a94"], [1.55, 3.6, 1.34, 0, 1.1, 0.02, "#818a94"],
      [1.70, 3.4, 1.40, 0, -2.1, 0.00, "#7b848f"], [1.60, 3.8, 1.30, 0, -5.4, 0.00, "#767f8a"],
      [0.52, 0.9, 1.02, -0.55, -7.7, 0.00, "#464c54"], [0.52, 0.9, 1.02, 0.55, -7.7, 0.00, "#464c54"],
      [1.02, 2.6, 0.76, 0, 2.6, 0.84, "#1e2c39"], [0.86, 2.8, 0.42, 0, -0.8, 0.70, "#818a94"],
      [1.10, 2.3, 0.58, 0, 0.4, -0.80, "#333a42"],
      [5.4, 2.4, 0.20, -3.2, -1.3, -0.10, "#818a94", 28], [5.4, 2.4, 0.20, 3.2, -1.3, -0.10, "#818a94", -28],
      [2.0, 1.3, 0.16, -5.4, -2.2, -0.08, "#8f98a2", 28], [2.0, 1.3, 0.16, 5.4, -2.2, -0.08, "#8f98a2", -28],
      [2.5, 1.6, 0.16, -2.0, -6.5, -0.05, "#818a94", 26], [2.5, 1.6, 0.16, 2.0, -6.5, -0.05, "#818a94", -26],
      [0.16, 2.2, 2.4, -1.15, -5.6, 1.30, "#818a94", 0, -22, 14], [0.16, 2.2, 2.4, 1.15, -5.6, 1.30, "#818a94", 0, 22, 14],
      [1.05, 3.2, 0.13, -1.25, 1.4, -0.04, "#8f98a2", 8], [1.05, 3.2, 0.13, 1.25, 1.4, -0.04, "#8f98a2", -8],
    ];

    /* Local rotation for a part, in the airframe's own right/forward/up frame. */
    function localQuat(C, yaw, pitch, roll) {
      if (!yaw && !pitch && !roll) return null;
      var cy = Math.cos(yaw), sy = Math.sin(yaw);
      var cp = Math.cos(pitch), sp = Math.sin(pitch);
      var cr = Math.cos(roll), sr = Math.sin(roll);
      function spin(v) {
        var x = v[0], y = v[1], z = v[2];
        var y1 = y * cr - z * sr, z1 = y * sr + z * cr;
        var x2 = x * cp + z1 * sp, z2 = -x * sp + z1 * cp;
        return [x2 * cy - y1 * sy, x2 * sy + y1 * cy, z2];
      }
      var m = new C.Matrix3();
      var a = spin([1, 0, 0]), b = spin([0, 1, 0]), c = spin([0, 0, 1]);
      C.Matrix3.setColumn(m, 0, new C.Cartesian3(a[0], a[1], a[2]), m);
      C.Matrix3.setColumn(m, 1, new C.Cartesian3(b[0], b[1], b[2]), m);
      C.Matrix3.setColumn(m, 2, new C.Cartesian3(c[0], c[1], c[2]), m);
      return C.Quaternion.fromRotationMatrix(m);
    }

    /* GeoFS assets, all on the GeoFS origin. The F/A-18 gets its Navy livery
       swapped in; the DC-10 is loaded exactly as GeoFS ships it; the F-16 uses
       GeoFS's own glTF export, the model that reliably draws in the sim. */
    var MODELS = {
      dc10: { path: "/models/aircraft/premium/dc10/multiplayer.glb" },
      navy: { path: "/models/aircraft/premium/fa18/multiplayer.glb", image: 0, texture: "texture-low_1.jpg", name: "GeoFS Navy livery 1" },
      f16: { path: "/models/aircraft/premium/f16/gltf2/f16.gltf", gltf: true },
    };
    function modelResource(key) {
      if (resources[key]) return resources[key];
      var spec = MODELS[key] || MODELS.f16;
      var origin = window.location.origin;
      var url = new URL(spec.path, origin).href;
      if (spec.gltf) {
        /* the F-16 glTF keeps its buffer and texture beside the file: point
           them at absolute URLs and hand Cesium the JSON */
        resources[key] = fetch(url, { credentials: "same-origin" }).then(function (r) {
          if (!r.ok) throw new Error("GeoFS aircraft download: " + r.status);
          return r.json();
        }).then(function (json) {
          ["buffers", "images"].forEach(function (k) {
            (json[k] || []).forEach(function (item) {
              if (item.uri && !/^data:/.test(item.uri)) item.uri = new URL(item.uri, url).href;
            });
          });
          return URL.createObjectURL(new Blob([JSON.stringify(json)], { type: "model/gltf+json" }));
        });
        return resources[key];
      }
      if (spec.image === undefined) {
        resources[key] = Promise.resolve(url);
        return resources[key];
      }
      resources[key] = fetch(url, { credentials: "same-origin" }).then(function (r) {
        if (!r.ok) throw new Error("GeoFS aircraft download: " + r.status);
        return r.arrayBuffer();
      }).then(function (data) {
        var view = new DataView(data);
        if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Error("Unsupported GeoFS glTF");
        var oldLength = view.getUint32(12, true);
        var json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, oldLength)));
        if (spec.image != null && json.images && json.images[spec.image]) {
          json.images[spec.image] = { uri: new URL(spec.texture, url).href, name: spec.name };
        }
        var text = new TextEncoder().encode(JSON.stringify(json));
        var padded = (text.length + 3) & ~3, rest = data.slice(20 + oldLength);
        var packed = new ArrayBuffer(20 + padded + rest.byteLength), out = new DataView(packed);
        out.setUint32(0, 0x46546c67, true); out.setUint32(4, 2, true); out.setUint32(8, packed.byteLength, true);
        out.setUint32(12, padded, true); out.setUint32(16, 0x4e4f534a, true);
        var bytes = new Uint8Array(packed);
        bytes.fill(32, 20, 20 + padded); bytes.set(text, 20); bytes.set(new Uint8Array(rest), 20 + padded);
        return URL.createObjectURL(new Blob([packed], { type: "model/gltf-binary" }));
      });
      return resources[key];
    }

    /* Weather-driven finish: a PBR custom shader adds a sun specular highlight
       and a fresnel sheen, stronger and cooler when the air is wet or overcast. */
    var WX = { at: -1, key: "" };
    function weatherState() {
      var g = window.geofs || {}, api = g.api || {}, label = "", clouds = 0;
      try {
        var w = g.weather || api.weather || {};
        label = String(w.current || w.condition || w.name || w.type || "");
      } catch (e) { label = ""; }
      try { clouds = (g.clouds && g.clouds.length) || 0; } catch (e) { clouds = 0; }
      var l = label.toLowerCase();
      if (/rain|storm|thunder|snow|fog|mist|overcast|shower|haze|cloud/.test(l)) {
        return { label: label || "overcast", wet: 1, gloss: 0.85, tint: [0.74, 0.79, 0.86] };
      }
      if (clouds > 18) return { label: label || "scattered cloud", wet: 0.62, gloss: 0.72, tint: [0.84, 0.88, 0.92] };
      return { label: label || "clear", wet: 0.26, gloss: 1, tint: [1, 0.98, 0.94] };
    }
    function styleModel(C, model) {
      if (!model || model.customShader || !C.CustomShader || !C.UniformType || !C.LightingModel) return;
      var wx = weatherState();
      try {
        model.customShader = new C.CustomShader({
          lightingModel: C.LightingModel.PBR,
          uniforms: {
            uTint: { type: C.UniformType.VEC3, value: new C.Cartesian3(wx.tint[0], wx.tint[1], wx.tint[2]) },
            uWet: { type: C.UniformType.FLOAT, value: wx.wet },
            uGloss: { type: C.UniformType.FLOAT, value: wx.gloss },
          },
          fragmentShaderText: [
            "void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {",
            "  vec3 n = normalize(fsInput.attributes.normalEC);",
            "  vec3 v = normalize(-fsInput.attributes.positionEC);",
            "  vec3 sun = normalize(czm_sunDirectionEC);",
            "  vec3 h = normalize(sun + v);",
            "  float fresnel = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);",
            "  float spec = pow(max(dot(n, h), 0.0), 64.0);",
            "  material.diffuse = mix(material.diffuse, uTint, 0.16);",
            "  material.specular += spec * uGloss;",
            "  material.emissive += uTint * fresnel * uWet * 0.22;",
            "}",
          ].join("\n"),
        });
      } catch (e) { model.customShader = null; }
    }
    function refreshWeather(now) {
      if (now - WX.at < 2) return;
      WX.at = now;
      var wx = weatherState();
      var key = wx.wet + "|" + wx.gloss + "|" + wx.tint.join(",");
      if (key === WX.key) return;
      WX.key = key;
      state.weather = wx.label;
      var C = C3();
      var fleet = state.bandits.concat(wingmen());
      if (state.tanker) fleet.push(state.tanker);
      for (var i = 0; i < fleet.length; i++) {
        var sh = fleet[i] && fleet[i].model && fleet[i].model.customShader;
        if (!sh || !C) continue;
        try {
          sh.setUniform("uWet", wx.wet);
          sh.setUniform("uGloss", wx.gloss);
          sh.setUniform("uTint", new C.Cartesian3(wx.tint[0], wx.tint[1], wx.tint[2]));
        } catch (e) { /* older Cesium keeps the values it started with */ }
      }
    }

    function makeJet(id, label, pos, vel, friendly) {
      return {
        id: id, label: label, pos: pos, vel: vel, lla: toLla(pos), speed: len(vel), alive: true,
        friendly: friendly, phase: friendly ? "FORMATION" : "MERGE", parts: [], model: null,
        built: false, readyAt: 0, gunAt: 0, bank: 0, stalled: false, gLoad: 1, throttle: 1,
        tactic: "TWO", turnDir: 1, modelState: "loading", modelError: "",
        hp: 6, a9: friendly ? 2 : (CONFIG.banditAim9 || 1), a9At: 0,
        flaresLeft: 20, flareAt: -99,
        gun: friendly ? CONFIG.wingmanGun : Infinity, rockets: friendly ? CONFIG.wingmanRockets : Infinity,
        tanker: false,
      };
    }

    var banditSeq = 0;

    function aliveCount(list) {
      var n = 0;
      for (var i = 0; i < list.length; i++) if (list[i].alive) n += 1;
      return n;
    }

    /* Every bandit appears in a line abreast, dead ahead of the nose, so the
       fight starts with a proper head-on merge. */
    function spawnBandits(want, distance, bearingDeg) {
      if (!state.ppos || !state.plla) return 0;
      var p = state.plla, h = bearingDeg == null ? (state.heading || 0) : bearingDeg, spawned = 0;
      var count = Math.min(want || CONFIG.banditCount, Math.max(0, CONFIG.maxBandits - aliveCount(state.bandits)));
      if (!count) return 0;
      var range = distance || CONFIG.banditSpawnDistance;
      for (var i = 0; i < count; i++) {
        var lateral = (i - (count - 1) / 2) * 420;
        var at = destination(p.lat, p.lon, h * D2R_, range);
        var side = destination(at.lat, at.lon, (h + 90) * D2R_, lateral);
        var gh = safeGround(null, side.lat, side.lon);
        for (var k = 1; k <= 5; k++) {
          var mid = destination(p.lat, p.lon, h * D2R_, range * k / 6);
          gh = Math.max(gh, safeGround(null, mid.lat, mid.lon));
        }
        var alt = Math.max(state.palt + 400, gh + 900);
        var pos = ecef(side.lat, side.lon, alt);
        banditSeq += 1;
        var jet = makeJet("bandit-" + banditSeq, "F-16 " + banditSeq, pos,
          mul(unit(sub(state.ppos, pos)), CONFIG.banditSpeed), false);
        jet.speed = CONFIG.banditSpeed;
        jet.tactic = Math.random() < 0.72 ? "TWO" : "ONE";
        jet.turnDir = Math.random() < 0.5 ? 1 : -1;
        jet.throttle = 1;
        state.bandits.push(jet);
        spawned += 1;
      }
      if (spawned) {
        flash(spawned + " F-16S INBOUND — " + Math.round(range / 1856) + " MI");
        callout("BANDITS: " + spawned + " F-16, " + Math.round(range / 1856) + " MILES, HOT", "alert");
      }
      return spawned;
    }

    function wingmen() {
      var out = [];
      if (state.wingman) out.push(state.wingman);
      var ex = state.escorts || [];
      for (var i = 0; i < ex.length; i++) out.push(ex[i]);
      return out;
    }

    function spawnWingman(altUp) {
      if (!state.ppos || !state.plla) return false;
      var live = wingmen();
      if (live.length >= CONFIG.maxWingmen) return false;
      var p = state.plla, h = state.heading || 0;
      var fwd = headingVec(p.lat, p.lon, h);
      var right = headingVec(p.lat, p.lon, h + 90);
      var slot = live.length;
      var wing = add(add(add(state.ppos, mul(right, 60 + slot * 70)), mul(fwd, -25 - slot * 45)), mul(unit(state.ppos), altUp == null ? 18 : altUp));
      var jet = makeJet("wingman-" + (slot + 1), "NAVY " + (slot + 2) + " · F/A-18", wing,
        mul(fwd, Math.max(140, len(state.pvel || { x: 0, y: 0, z: 0 }))), true);
      jet.slot = slot;
      if (!state.wingman) state.wingman = jet;
      else {
        if (!state.escorts) state.escorts = [];
        state.escorts.push(jet);
      }
      flash(jet.label + " — ON YOUR WING");
      return true;
    }

    function nearestWingman(pos) {
      var list = wingmen(), best = null, bestD = Infinity;
      for (var i = 0; i < list.length; i++) {
        if (!list[i].alive) continue;
        var d = dist(list[i].pos, pos);
        if (d < bestD) { bestD = d; best = list[i]; }
      }
      return best;
    }

    /* The KC-10 flies one straight leg while the player is on the boom, then
       holds a racetrack orbit over its station until the player comes back
       and it straightens out for the rendezvous. */
    function spawnTanker(lat, lon, alt, hdgDeg, speed) {
      var C = C3(), viewer = getViewer();
      if (state.tanker) { try { removeJet(state.tanker, C, viewer); } catch (e) { /* already gone */ } }
      var pos = ecef(lat, lon, alt);
      var fwd = headingVec(lat, lon, hdgDeg);
      var t = makeJet("tanker", "SHELL 71 · KC-10", pos, mul(fwd, speed), true);
      t.tanker = true;
      t.tankHdg = hdgDeg;
      t.tankAlt = alt;
      t.speed = speed;
      t.throttle = 0.5;
      t.gun = 0; t.rockets = 0; t.a9 = 0; t.hp = 6;
      t.bank = 0;
      t.mode = "STRAIGHT";
      t.orbitDir = 1;
      t.orbitRate = 0.02;
      t.pendingHdg = null;
      t.phase = "TANKER";
      t.lla = { lat: lat, lon: lon, alt: alt };
      state.tanker = t;
      return t;
    }

    function tankerOrbit() {
      var t = state.tanker;
      if (!t || !t.alive) return;
      t.mode = "ORBIT";
      t.pendingHdg = null;
    }

    /* Called on egress: the tanker holds its orbit. The flight pulls off
       course and intercepts the tanker, never the other way round. */
    function tankerRendezvous() {
      var t = state.tanker;
      if (!t || !t.alive) return;
      t.mode = "ORBIT";
      t.pendingHdg = null;
    }

    function updateTanker(t, dt) {
      if (!t.alive) return;
      if (t.mode === "ORBIT") {
        if (t.pendingHdg !== null && state.ppos && dist(t.pos, state.ppos) < 42000) {
          t.tankHdg = t.pendingHdg;
          t.pendingHdg = null;
          t.mode = "STRAIGHT";
          callout("SHELL 71: RENDEZVOUS — STRAIGHT AND LEVEL, BOOM DOWN", "friendly");
        } else {
          t.tankHdg = (t.tankHdg + t.orbitDir * t.orbitRate * R2D * dt + 360) % 360;
        }
      }
      var p = destination(t.lla.lat, t.lla.lon, t.tankHdg * D2R_, t.speed * dt);
      t.pos = ecef(p.lat, p.lon, t.tankAlt);
      t.lla = { lat: p.lat, lon: p.lon, alt: t.tankAlt };
      t.vel = mul(headingVec(p.lat, p.lon, t.tankHdg), t.speed);
      var wantBank = t.mode === "ORBIT" ? t.orbitDir * Math.atan(t.speed * t.orbitRate / GRAV) : 0;
      t.bank += Math.max(-0.02, Math.min(0.02, wantBank - t.bank));
      if (!t.built) buildJet(C3(), getViewer(), t);
      placeJet(C3(), t);
    }

    /* The DC-10 carries its refuel boom as an optional node: show it, angled down. */
    function tankerBoom(model) {
      var node = null;
      try { node = model.getNode && model.getNode("option"); } catch (e) { node = null; }
      if (!node) return;
      try {
        node.show = true;
        var C = C3();
        if (!C || !C.Quaternion || !C.Matrix4) return;
        /* boom extended aft, angled slightly down for the contact */
        var q = C.Quaternion.fromAxisAngle(new C.Cartesian3(1, 0, 0), 0.16, new C.Quaternion());
        var m = C.Matrix4.fromRotationTranslation(q, new C.Cartesian3(0.000015, -0.5952, 13.3065));
        if ("matrix" in node) node.matrix = m;
        else if ("transform" in node) node.transform = m;
      } catch (e) { /* the tanker still flies without the boom node */ }
    }

    function buildJet(C, viewer, b) {
      if (!C || !viewer || !viewer.entities) return;
      b.built = true;
      b.shape = b.tanker ? TANKER_PARTS : b.friendly ? NAVY_PARTS : PARTS;
      b.shape.forEach(function (p) {
        var e = viewer.entities.add({
          position: new C.Cartesian3(b.pos.x, b.pos.y, b.pos.z),
          box: { dimensions: new C.Cartesian3(p[0], p[1], p[2]), material: C.Color.fromCssColorString(p[6]) },
        });
        e.localQ = localQuat(C, (p[7] || 0) * D2R_, (p[8] || 0) * D2R_, (p[9] || 0) * D2R_);
        b.parts.push(e);
      });
      if (!b.tanker) {
        try {
          b.flame = viewer.entities.add({
            show: false,
            ellipsoid: { radii: new C.Cartesian3(0.46, 2.4, 0.46), material: C.Color.fromCssColorString("#ffb257").withAlpha(0.45) },
          });
        } catch (e) { b.flame = null; }
      }
      var scene = viewer.scene;
      var key = b.tanker ? "dc10" : b.friendly ? "navy" : "f16";
      modelResource(key).then(function (url) {
        if (b.phase === "CRASHED") return null;
        var opts = {
          /* fighters stay at least ~24 px wide however far away they are, so a
             bandit spawning 20 miles out is a visible dot instead of sub-pixel */
          url: url, minimumPixelSize: b.tanker ? 40 : 24, maximumScale: b.tanker ? 40 : 300,
          incrementallyLoadTextures: false, shadows: 0,
          modelMatrix: C.Transforms.eastNorthUpToFixedFrame(new C.Cartesian3(b.pos.x, b.pos.y, b.pos.z)),
        };
        /* GeoFS multiplayer GLBs are +Z forward and the F-16 glTF is +X
           forward, both +Y up: Cesium's axis correction turns either into
           X right, Y nose, Z up, the basis placeJet builds. */
        if (C.Axis) { opts.upAxis = C.Axis.Y; opts.forwardAxis = key === "f16" ? C.Axis.X : C.Axis.Z; }
        var api = window.geofs.api;
        if (api && api.loadModel) return api.loadModel(opts);
        if (C.Model.fromGltfAsync) return C.Model.fromGltfAsync(opts);
        return C.Model.fromGltf(opts);
      }).then(function (model) {
        if (!model) { if (b.phase !== "CRASHED") throw new Error("GeoFS model could not load"); return; }
        if (b.phase === "CRASHED") { if (!model.isDestroyed()) model.destroy(); return; }
        scene.primitives.add(model);
        b.model = model;
        if (b.friendly && !b.tanker) styleModel(C, model);
        if (model.errorEvent) {
          model.errorEvent.addEventListener(function (error) {
            var message = String(error.message || error);
            if (/shader/i.test(message) && b.model && b.model.customShader) {
              b.model.customShader = null;
              b.modelError = "shader off: " + message.slice(0, 70);
              return;
            }
            b.modelError = message;
            b.modelState = "fallback";
            if (b.model) scene.primitives.remove(b.model);
            b.model = null;
          });
        }
      }).catch(function (error) { b.modelState = "fallback"; b.modelError = String(error.message || error); });
    }

    var SCR = null;

    function placeJet(C, b) {
      if (!C || !b) return;
      var lla = b.lla;
      var path = len(b.vel) > 0.5 ? unit(b.vel) : headingVec(lla.lat, lla.lon, state.heading || 0);
      var up = headingVec(lla.lat - 90, lla.lon, 0);
      var base = unit(cross(path, up));
      if (len(base) < 0.5) return;
      var level = unit(cross(base, path));
      var bank = b.bank || 0;
      /* A loaded wing does not fly where it is going: the nose sits a few
         degrees above the flight path and into the turn. */
      var lift = add(mul(level, Math.cos(bank)), mul(base, Math.sin(bank)));
      var aoa = b.tanker ? 0 : Math.min(0.24, Math.max(0, ((b.gLoad || 1) - 1) * 0.022));
      var fwd = unit(add(path, mul(lift, Math.tan(aoa))));
      var right = unit(cross(fwd, up)), top = unit(cross(right, fwd));
      if (len(right) < 0.5) return;
      var r = sub(mul(right, Math.cos(bank)), mul(top, Math.sin(bank)));
      var u = add(mul(top, Math.cos(bank)), mul(right, Math.sin(bank)));
      var m = new C.Matrix3();
      C.Matrix3.setColumn(m, 0, new C.Cartesian3(r.x, r.y, r.z), m);
      C.Matrix3.setColumn(m, 1, new C.Cartesian3(fwd.x, fwd.y, fwd.z), m);
      C.Matrix3.setColumn(m, 2, new C.Cartesian3(u.x, u.y, u.z), m);
      var q = C.Quaternion.fromRotationMatrix(m), ready = b.model && b.model.ready;
      if (b.model) {
        /* GeoFS airframes are Y-up glTF with the nose down -Z: Cesium loads
           that into a Z-up model frame — X right, nose +Y, up +Z — so the
           basis is right, nose, up. */
        var s = SCR || (SCR = { m3: new C.Matrix3(), m4: new C.Matrix4(), v: new C.Cartesian3(), p: new C.Cartesian3() });
        s.v.x = r.x; s.v.y = r.y; s.v.z = r.z;
        C.Matrix3.setColumn(s.m3, 0, s.v, s.m3);
        s.v.x = fwd.x; s.v.y = fwd.y; s.v.z = fwd.z;
        C.Matrix3.setColumn(s.m3, 1, s.v, s.m3);
        s.v.x = u.x; s.v.y = u.y; s.v.z = u.z;
        C.Matrix3.setColumn(s.m3, 2, s.v, s.m3);
        s.p.x = b.pos.x; s.p.y = b.pos.y; s.p.z = b.pos.z;
        b.model.modelMatrix = C.Matrix4.fromRotationTranslation(s.m3, s.p, s.m4);
        if (ready && b.modelState !== "model") {
          b.modelState = "model";
          if (b.tanker) {
            if (!b.boomed) { b.boomed = true; tankerBoom(b.model); }
          } else if (b.model.getNode) {
            ["gear", "gearLeft", "gearRight", "wheelLeft", "wheelRight"].forEach(function (name) {
              var node = b.model.getNode(name);
              if (node) node.show = false;
            });
          }
        }
      }
      for (var i = 0; i < b.parts.length; i++) {
        var part = b.parts[i];
        var p = b.shape[i];
        var at = add(add(add(b.pos, mul(r, p[3])), mul(fwd, p[4])), mul(u, p[5]));
        part.position = new C.Cartesian3(at.x, at.y, at.z);
        if (part.localQ) {
          if (!part.orient) part.orient = new C.Quaternion();
          C.Quaternion.multiply(q, part.localQ, part.orient);
          part.orientation = part.orient;
        } else part.orientation = q;
        part.show = !ready;
      }
      if (b.flame) {
        var aft = add(b.pos, mul(fwd, -8.4));
        b.flame.position = new C.Cartesian3(aft.x, aft.y, aft.z);
        b.flame.orientation = q;
        b.flame.show = !b.stalled && (b.throttle || 0) > 0.82;
      }
    }

    function kill(b) {
      if (!b || !b.alive) return;
      b.alive = false;
      b.phase = "BURNING";
      b.burnAt = 0;
      b.bank = 0.7;
      b.fallTime = 0;
      state.wrecks.push(b);
      burst(b.pos, 3.0);
      addSmoke(b.pos, 15, 9, 0.7, "dark");
      if (b.tanker) {
        flash("SHELL 71 IS HIT — TANKER GOING DOWN");
        callout("SHELL 71: MAYDAY MAYDAY — WE ARE GOING DOWN", "alert");
      } else if (b.friendly) {
        flash(b.label + " HIT — WINGMAN DOWN");
        callout("NAVY 2 IS DOWN — WINGMAN LOST", "alert");
      } else if (!b.friendly) {
        state.kills += 1;
        flash("SPLASH — " + b.label);
        callout("SPLASH — F-16 DOWN · " + state.kills + " TOTAL", "friendly");
      }
      Campaign.onKill(b);
    }

    /* Gun rounds chew an airframe instead of deleting it: six hits bring a jet
       down, or one round straight through the fuselage core. */
    function hit(b, dmg, critical) {
      if (!b || !b.alive) return false;
      if (critical) { kill(b); return true; }
      b.hp -= dmg;
      if (b.hp > 0) {
        if (b.friendly) flash(b.label + " HIT — " + Math.max(0, b.hp).toFixed(1) + " HP LEFT");
        else if (state.ppos && dist(b.pos, state.ppos) < 5000) flash("HIT — " + b.label + " · " + Math.max(0, b.hp).toFixed(1) + " HP");
        return false;
      }
      kill(b);
      return true;
    }

    /* AIM-9 launch shared by the wingmen and the F-16s; the core flies them. */
    function launchAim9(owner, from, vel, target) {
      if (!state.aim9) state.aim9 = [];
      var dir = len(vel) > 5 ? unit(vel) : headingVec(state.plla.lat, state.plla.lon, state.heading || 0);
      var start = add(from, mul(dir, 12));
      var rail = add(vel, mul(dir, 60));
      state.aim9.push({
        owner: owner, target: target || null, pos: start, vel: rail, speed: len(rail),
        life: 0, ttl: CONFIG.aim9Life, smokeGap: 0, lla: toLla(start),
      });
      if (state.ppos && dist(from, state.ppos) < 6000) SFX.launch();
    }

    function removeJet(b, C, viewer) {
      if (!b) return;
      if (b.model && viewer && viewer.scene) viewer.scene.primitives.remove(b.model);
      b.model = null;
      if (viewer && viewer.entities) {
        b.parts.forEach(function (p) { try { viewer.entities.remove(p); } catch (e) { /* already gone */ } });
        if (b.flame) { try { viewer.entities.remove(b.flame); } catch (e) { /* already gone */ } }
      }
      b.parts = [];
      b.flame = null;
    }

    /* Any live jet that reaches the ground goes up where it hits. */
    function crashJet(b, C, viewer) {
      if (!b || !b.alive) return;
      b.alive = false;
      b.phase = "CRASHED";
      var h = ground(b.lla.lat, b.lla.lon);
      b.pos = ecef(b.lla.lat, b.lla.lon, h + 1.5);
      b.lla = toLla(b.pos);
      burst(b.pos, 3.4);
      addSmoke(b.pos, 16, 9, 0.6, "dark");
      addSmoke(b.pos, 12, 1.2, 0.9, "fire");
      state.columns.push({ ecef: b.pos, next: 0 });
      removeJet(b, C, viewer);
      if (b.friendly && !b.tanker) {
        flash("NAVY 2 DOWN — GROUND IMPACT");
        callout("NAVY 2 HAS CRASHED", "alert");
      } else if (!b.friendly) {
        state.kills += 1;
        flash("BANDIT DOWN — GROUND IMPACT");
        callout("SPLASH — F-16 INTO THE GROUND", "friendly");
      }
    }

    function updateWrecks(dt, C, viewer) {
      for (var i = state.wrecks.length - 1; i >= 0; i--) {
        var b = state.wrecks[i];
        b.fallTime += dt;
        b.bank += dt * 1.2;
        b.vel = add(mul(b.vel, Math.exp(-0.02 * dt)), mul(unit(b.pos), -19.6 * dt));
        b.pos = add(b.pos, mul(b.vel, dt));
        b.lla = toLla(b.pos);
        b.burnAt -= dt;
        if (b.burnAt <= 0) {
          b.burnAt = 0.09;
          addSmoke(b.pos, 12, 0.5, 0.9, "fire");
          addSmoke(add(b.pos, mul(unit(b.pos), 4)), 8, 8, 0.6, "dark");
        }
        if (!b.built) buildJet(C, viewer, b);
        placeJet(C, b);
        if (b.lla.alt <= ground(b.lla.lat, b.lla.lon) + 2) {
          b.phase = "CRASHED";
          b.pos = ecef(b.lla.lat, b.lla.lon, ground(b.lla.lat, b.lla.lon) + 2);
          burst(b.pos, 3.2);
          state.columns.push({ ecef: b.pos, next: 0 });
          removeJet(b, C, viewer);
          state.wrecks.splice(i, 1);
        }
      }
    }

    function rollTo(b, dh, dt) {
      var want = Math.max(-1.3, Math.min(1.3, Math.atan2(b.speed * (dh / Math.max(1e-4, dt)), GRAV)));
      var roll = 2.8 * dt;
      b.bank += Math.max(-roll, Math.min(roll, want - b.bank));
    }

    function noseDir(b) {
      return len(b.vel) > 1 ? unit(b.vel) : headingVec(b.lla.lat, b.lla.lon, state.heading || 0);
    }
    function rightOf(b) {
      var r = cross(noseDir(b), unit(b.pos));
      if (!isFinite(r.x) || len(r) < 0.2) r = headingVec(b.lla.lat, b.lla.lon, (state.heading || 0) + 90);
      return unit(r);
    }

    /* Wingtip vapour: in a hard pull the air over the wing condenses into a
       thin white streamer off each tip. */
    function vapour(b, now) {
      var g = b.gLoad || 1, v = b.speed || 0;
      if (g < 5 || v < 110 || now < (b.vapAt || 0)) return;
      b.vapAt = now + 0.014;
      var frame = bankedWeaponFrame(b.pos, noseDir(b), b.bank || 0);
      var span = b.friendly ? 5.4 : 4.7;
      var pull = Math.min(1, (g - 5) / 4);
      var drift = mul(b.vel, 0.2);
      for (var i = 0; i < 2; i++) {
        var tip = add(add(frame.origin, mul(frame.right, i ? span : -span)), mul(frame.forward, -0.6));
        addSmoke(tip, 0.85 + pull * 0.45, 0.32 + pull * 0.2, 0.17 + 0.27 * pull, "white", drift);
      }
      if (g > 7.5 && Math.random() < 0.35) {
        addSmoke(add(frame.origin, mul(frame.up, 0.8)), 0.9, 0.3, 0.14, "white", drift);
      }
    }

    /* Nose on the target. The lead is capped so the aim point never wanders
       off to the side of the fight. */
    function aimPoint(b, target, targetVel, d) {
      if (d > 4500) return target;
      var tv = targetVel || { x: 0, y: 0, z: 0 };
      if (d < 1300) return target;
      var tof = Math.min(1.1, d / Math.max(150, b.speed + len(tv)));
      var off = mul(tv, tof);
      var olen = len(off);
      if (olen > 480) off = mul(off, 480 / olen);
      var lead = add(target, off);
      /* one-circle jets cut the corner instead of trailing the lead */
      if ((b.tactic || "TWO") === "ONE" && d < 2600) {
        lead = add(lead, mul(rightOf(b), -(b.turnDir || 1) * Math.min(220, d * 0.1)));
      }
      return lead;
    }

    /* Missiles still tracking this jet. One decoyed onto a flare is no longer
       a threat, and a missile that has lost the seeker is already beaten. */
    function missileThreat(b) {
      var best = null, bestD = Infinity;
      for (var i = 0; i < state.aim9.length; i++) {
        var m = state.aim9[i];
        if (m.owner === "bandit" || m.decoy || m.lost) continue;
        if (m.target !== b) continue;
        var d = dist(m.pos, b.pos);
        if (d < 9500 && d < bestD) { bestD = d; best = m; }
      }
      return best ? { m: best, pos: best.pos, d: bestD } : null;
    }
    /* A rocket has no seeker, but a hard break still throws its aim off. */
    function rocketThreat(b) {
      for (var i = 0; i < state.sead.length; i++) {
        var r = state.sead[i];
        if (r.owner === "bandit" || r.owner === "wingman") continue;
        var d = dist(r.pos, b.pos);
        if (d > 2200) continue;
        if (dot(unit(r.vel), unit(sub(b.pos, r.pos))) > 0.93) return { pos: r.pos, d: d };
      }
      return null;
    }
    /* Someone sitting on this jet's tail with the nose pointed at it. */
    function gunThreat(b, now) {
      if (now < (b.gunBreakAt || 0)) return null;
      var best = null, bestD = Infinity;
      if (state.ppos && !state.down) {
        var d = dist(b.pos, state.ppos);
        if (d < CONFIG.mgRange && d > 180) {
          var toB = unit(sub(b.pos, state.ppos));
          var cone = d < 1500 ? 0.94 : 0.97;
          if (dot(aimDir(state.pvel), toB) > cone && d < bestD) { bestD = d; best = state.ppos; }
        }
      }
      var wing = wingmen();
      for (var i = 0; i < wing.length; i++) {
        var w = wing[i];
        if (!w.alive) continue;
        var wd = dist(b.pos, w.pos);
        if (wd < 1500 && wd > 150 && dot(unit(w.vel), unit(sub(b.pos, w.pos))) > 0.95 && wd < bestD) {
          bestD = wd; best = w.pos;
        }
      }
      return best ? { pos: best, d: bestD } : null;
    }
    /* A defensive break: turn across the threat's line of sight, put the nose
       down to keep the range opening, reverse the jink every second or so. */
    function breakAim(b, threatPos, now, hard) {
      var los = unit(sub(b.pos, threatPos));
      var beam = unit(cross(los, unit(b.pos)));
      if (len(beam) < 0.2) beam = rightOf(b);
      var mode = b.evadeMode || "BEAM";
      if (now > (b.breakFlipAt || 0)) {
        b.breakFlipAt = now + (mode === "SCISSORS" ? 0.55 : hard ? 0.9 : 1.3) + Math.random() * 0.6;
        b.breakSide = Math.random() < 0.5 ? -1 : 1;
        b.breakVert = Math.random() < (hard ? 0.4 : 0.22) ? -1 : 0;
      }
      var side = b.breakSide || 1;
      /* split-S: trade altitude for speed and come out below the missile's turn circle */
      if (mode === "VERTICAL") return add(add(b.pos, mul(beam, side * 1400)), mul(unit(b.pos), -3200));
      var reach = hard ? 3000 : 2400;
      var drop = b.breakVert ? (hard ? 1700 : 1100) : (hard ? 450 : 250);
      return add(add(b.pos, mul(beam, side * reach)), mul(unit(b.pos), -drop));
    }

    function fireAt(b, target, targetVel, now, targetJet) {
      /* no shooting through a ridge: if the ground masks the target, hold fire */
      var stamp = performance.now();
      if (!b.fireLosAt || stamp - b.fireLosAt > 220) {
        b.fireLosAt = stamp;
        b.fireLosBlocked = terrainBlocked(b.pos, target);
      }
      if (b.fireLosBlocked) return;
      var d = dist(b.pos, target), owner = b.friendly ? "wingman" : "bandit";
      /* a head-on pass: both noses on each other. No heater goes down the
         other's throat — they trade gun snaps, blow through and go to the merge */
      var rel = d > 1 ? unit(sub(target, b.pos)) : unit(b.vel);
      var tvUnit = unit(targetVel || { x: 0, y: 0, z: 0 });
      var headOn = !b.friendly && !targetJet && dot(unit(b.vel), rel) > 0.5 && dot(tvUnit, rel) < -0.2;
      var gunRange = b.friendly ? 1200 : targetJet ? 3000 : headOn ? 2600 : 2300;
      var cone = b.friendly ? 0.985 : targetJet ? 0.962 : headOn ? 0.93 : 0.945;
      var cycle = b.friendly ? 3.8 : targetJet ? 0.95 : 1.5;
      var burstLen = b.friendly ? 0.4 : targetJet ? 1.05 : 0.85;
      var lead = add(target, mul(targetVel || { x: 0, y: 0, z: 0 }, Math.min(2, d / CONFIG.gunSpeed)));
      var aim = unit(sub(lead, b.pos));
      if (dot(unit(b.vel), aim) < cone) return;

      if (d < gunRange && now >= b.gunAt && b.gun > 0 && now % cycle < burstLen) {
        b.gunAt = now + 0.07;
        b.gun -= 1;
        var start = add(b.pos, mul(unit(b.vel), 15));
        var grain = targetJet ? 0.0042 : 0.007;
        var spread = unit(add(aim, {
          x: (Math.random() - 0.5) * grain, y: (Math.random() - 0.5) * grain, z: (Math.random() - 0.5) * grain,
        }));
        state.bullets.push({
          pos: start, vel: add(b.vel, mul(spread, CONFIG.gunSpeed)), life: CONFIG.gunLife,
          lla: toLla(start), plla: toLla(start), owner: owner,
        });
        if (b.friendly && now > (b.sayGunAt || 0)) { b.sayGunAt = now + 4.5; callout("NAVY 2: GUNS GUNS", "friendly"); }
      }
      /* a head-on pass ends here: guns only, then through to the merge */
      if (headOn) return;
      /* the wingmen hold their heaters until they are properly behind one */
      if (b.friendly && targetJet && targetJet.alive && b.a9 > 0 && now >= (b.a9At || 0) && d > 900 && d < 3600) {
        b.a9 -= 1;
        b.a9At = now + 70;
        launchAim9("wingman", b.pos, b.vel, targetJet);
        callout("NAVY 2: FOX TWO", "friendly");
      }
      /* bandits carry one AIM-9 and call it off the rail once they are behind you */
      if (!b.friendly && !targetJet && b.a9 > 0 && d > 1200 && d < 4200 && now >= (b.a9At || 0)) {
        b.a9 -= 1;
        b.a9At = now + (CONFIG.banditAim9Reload || 46);
        launchAim9("bandit", b.pos, b.vel, null);
        callout(b.label + ": FOX TWO", "alert");
      }
      var rocketRange = b.friendly ? 2400 : targetJet ? CONFIG.banditFireRange : 2800;
      if (d > rocketRange || d < 420 || now < b.readyAt || b.rockets < 2) return;
      b.readyAt = now + CONFIG.banditReload * (b.friendly ? 1.6 : targetJet ? 1 : 1.5);
      b.rockets -= 2;
      var rocketAim = unit(sub(add(target, mul(targetVel || { x: 0, y: 0, z: 0 }, d / (800 + b.speed))), b.pos));
      var right = unit(cross(unit(b.vel), unit(b.pos)));
      for (var i = 0; i < 2; i++) {
        var at = add(add(b.pos, mul(unit(b.vel), 12)), mul(right, i ? 3 : -3));
        state.sead.push({
          pos: at, vel: add(b.vel, mul(rocketAim, 800)), life: 0, ttl: 14, trail: [], smokeGap: 0,
          lla: toLla(at), owner: owner,
        });
      }
      if (state.ppos && dist(b.pos, state.ppos) < 4000) SFX.sead();
      if (b.friendly) callout("NAVY 2: RIFLE — ROCKETS AWAY", "friendly");
    }

    function updateBandit(b, dt, now, C, viewer) {
      var w = nearestWingman(b.pos);
      var target = state.ppos, tv = state.pvel || { x: 0, y: 0, z: 0 }, tJet = null;
      var d = dist(b.pos, target);
      if (w && w.alive && dist(b.pos, w.pos) < d) { target = w.pos; tv = w.vel; tJet = w; d = dist(b.pos, target); }
      var wasStalled = b.stalled;
      var los = d > 1 ? unit(sub(target, b.pos)) : noseDir(b);
      var close = dot(sub(b.vel, tv), los);

      /* Defensive priority: a missile in the air outranks the fight. */
      var missile = missileThreat(b);
      if (!missile) b.evading = false;
      var gun = missile ? null : gunThreat(b, now);
      var rocket = missile || gun ? null : rocketThreat(b);
      var defensive = !!(missile || gun || rocket);

      var aim, throttle = 0.95;
      if (b.stalled) {
        b.phase = "STALL";
        aim = add(b.pos, mul(noseDir(b), 500));
        throttle = 1;
      } else if (missile) {
        /* Break across the seeker's line of sight, unload downhill, ripple flares. */
        b.phase = "EVADE";
        if (!b.evading) {
          b.evading = true;
          var ahead = terrainAhead(b, null);
          var roomy = aglOf(b) > 2400 && (!ahead || ahead.height < b.lla.alt - 250);
          b.evadeMode = roomy && b.speed > 230 ? "VERTICAL" : b.speed > 250 ? "SCISSORS" : "BEAM";
          b.breakFlipAt = 0;
          if ((b.flaresLeft || 0) >= 3) {
            var first = releaseFlares(b, 3);
            if (first && missile.d < 2600 && Math.random() < 0.7) missile.m.decoy = first;
          }
        } else if (missile.d < 2200 && (b.flaresLeft || 0) >= 3 && now - (b.flareAt || -99) > 2.4) {
          var decoy = releaseFlares(b, 3);
          if (decoy && Math.random() < 0.7) missile.m.decoy = decoy;
        }
        aim = breakAim(b, missile.m.pos, now, true);
        throttle = 1;
        if (now > (b.evadeSayAt || 0)) {
          b.evadeSayAt = now + 7;
          callout(b.label + ": MISSILE — BREAK", "alert");
        }
      } else if (gun || rocket) {
        b.phase = gun ? "BREAK" : "JINK";
        aim = breakAim(b, (gun || rocket).pos, now, true);
        throttle = 1;
        if (gun) b.gunBreakAt = now + 3.6;
        if (now > (b.evadeSayAt || 0)) {
          b.evadeSayAt = now + 8;
          callout(b.label + (gun ? ": ON MY SIX — BREAKING" : ": INCOMING — JINK"), "alert");
        }
      } else if (b.speed < 132 && d > 2400) {
        /* nothing left in the tanks: unload, but turn back into the fight */
        b.phase = "EXTEND";
        aim = add(b.pos, mul(unit(add(noseDir(b), mul(los, 0.55))), 2600));
        throttle = 1;
      } else if (d < 320 && b.speed - len(tv) > 60) {
        /* running a slower target down: high yo-yo up and over, not past */
        b.phase = "YO-YO";
        aim = add(target, mul(unit(b.pos), 480));
        throttle = 0.6;
      } else if (d < 420) {
        /* inside the phone booth: lag pursuit, nose on the jet's tail */
        b.phase = "DOGFIGHT";
        aim = add(target, mul(unit(tv), -Math.min(320, d * 0.5)));
        throttle = 1;
      } else {
        b.phase = d > 4500 ? "MERGE" : "DOGFIGHT";
        aim = aimPoint(b, target, tv, d);
        throttle = b.speed < 215 ? 1 : b.speed > 330 ? 0.7 : 0.98;
        /* owning the energy lets them spend it on a vertical lead */
        if (b.speed > 245 && d > 600 && d < 3400 && close > 0) {
          aim = add(aim, mul(unit(b.pos), 140 + Math.min(360, d * 0.12)));
        }
      }
      /* close and off-nose: pull straight at the jet — the tightest turn possible */
      if (!defensive && !b.stalled && d < 2800 && dot(noseDir(b), los) < 0.82) aim = target;
      aim = guardTerrain(b, clampDive(b, aim));
      /* pulling over a ridge costs energy: mil power, not idle */
      if (b.tGrip > 0.5) throttle = 1;
      FLIGHT.step(b, aim, throttle, dt);
      vapour(b, now);
      if (b.stalled && !wasStalled) callout(b.label + ": STALL — NOSE LOW", "friendly");
      else if (!b.stalled && wasStalled) callout(b.label + ": RECOVERED", "info");
      /* nobody shoots through the merge: the first pass is flown clean */
      if (!defensive && b.phase !== "MERGE" && (now * 1000 >= state.hitUntil || tJet)) fireAt(b, target, tv, now, tJet);
      if (terrainHit(b)) { crashJet(b, C, viewer); return; }
      if (!b.built) buildJet(C, viewer, b);
      placeJet(C, b);
    }

    function stationTarget(w) {
      var slot = w && w.slot ? w.slot : 0;
      var f = aimDir(state.pvel);
      var r = headingVec(state.plla.lat, state.plla.lon, (state.heading || 0) + 90);
      return add(add(add(state.ppos, mul(f, -25 - slot * 45)), mul(r, 60 + slot * 45)), mul(unit(state.ppos), 18));
    }

    function setPhase(w, phase, now) {
      if (w.phase === phase) return;
      w.phase = phase;
      if (now - (w.phaseAt || 0) < 2.5) return;
      w.phaseAt = now;
      var lines = {
        ENGAGING: ["NAVY 2: BREAKING OFF — ENGAGING", "friendly"],
        FORMATION: ["NAVY 2: REJOINING FORMATION", "friendly"],
        SWEEP: ["NAVY 2: SWEEPING AHEAD", "info"],
      };
      var line = lines[phase];
      if (line) callout(line[0], line[1]);
    }

    function updateWingman(dt, now, C, viewer, w) {
      if (!w || !w.alive) return;
      var mode = state.wingmanMode || "AUTO";
      /* the wingmen stay on your wing and only pile in when a bandit gets
         close enough to threaten you, so the fight is yours to take */
      var reach = mode === "ENGAGE" ? 90000 : mode === "AUTO" ? 4200 : 0;
      var target = null, targetVel = null, targetJet = null, best = Infinity, i;
      for (i = 0; reach > 0 && i < state.bandits.length; i++) {
        var b = state.bandits[i];
        if (!b.alive) continue;
        var d = dist(w.pos, b.pos);
        if (d < best && d < reach) { best = d; target = b.pos; targetVel = b.vel; targetJet = b; }
      }
      if (mode === "AUTO" && !target && now > (w.patrolAt || 0)) {
        w.patrolAt = now + 34 + Math.random() * 22;
        w.patrolUntil = now + 11 + Math.random() * 7;
        w.patrolSide = Math.random() < 0.5 ? -1 : 1;
      }

      if (target && (w.gun > 0 || w.rockets > 0)) {
        setPhase(w, "ENGAGING", now);
        FLIGHT.step(w, guardTerrain(w, clampDive(w, aimPoint(w, target, targetVel, best))), w.speed < 190 ? 1 : 0.9, dt);
        fireAt(w, target, targetVel, now, targetJet);
      } else if (mode === "ENGAGE" || (mode === "AUTO" && now < (w.patrolUntil || 0))) {
        setPhase(w, "SWEEP", now);
        var fwd = aimDir(state.pvel);
        var sweep = add(add(state.ppos, mul(fwd, mode === "ENGAGE" ? 24000 : 9000)),
          mul(headingVec(state.plla.lat, state.plla.lon, (state.heading || 0) + 90), (w.patrolSide || 1) * 3000));
        FLIGHT.step(w, guardTerrain(w, clampDive(w, sweep)), 0.85, dt);
      } else {
        setPhase(w, "FORMATION", now);
        var before = unit(w.vel), station = stationTarget(w);
        var correction = mul(sub(station, w.pos), 0.65), magnitude = len(correction);
        if (magnitude > 150) correction = mul(correction, 150 / magnitude);
        var velocity = add(state.pvel || { x: 0, y: 0, z: 0 }, correction);
        w.vel = add(w.vel, mul(sub(velocity, w.vel), Math.min(1, dt * 2)));
        /* formation flying still knows where the ground is */
        var floorAgl = aglOf(w);
        if (floorAgl < 320) w.vel = add(w.vel, mul(unit(w.pos), (320 - floorAgl) * 0.7));
        w.speed = len(w.vel);
        w.pos = add(w.pos, mul(w.vel, dt));
        w.lla = toLla(w.pos);
        var dh = headingOf(w, unit(w.vel)) - headingOf(w, before);
        rollTo(w, Math.atan2(Math.sin(dh), Math.cos(dh)), dt);
      }
      vapour(w, now);
      if (terrainHit(w)) { crashJet(w, C, viewer); return; }
      if (!w.built) buildJet(C, viewer, w);
      placeJet(C, w);
    }

    function anyBanditAlive() {
      for (var i = 0; i < state.bandits.length; i++) if (state.bandits[i].alive) return true;
      return false;
    }

    function update(dt, now) {
      var C = C3(), viewer = getViewer();
      if (!C || !viewer || !viewer.scene || !viewer.entities) return;
      refreshWeather(now);
      for (var i = 0; i < state.bandits.length; i++) {
        var b = state.bandits[i];
        if (!b.alive) continue;
        updateBandit(b, dt, now, C, viewer);
      }
      var wing = wingmen();
      for (var wi = 0; wi < wing.length; wi++) updateWingman(dt, now, C, viewer, wing[wi]);
      if (state.tanker && state.tanker.alive) updateTanker(state.tanker, dt);
      updateWrecks(dt, C, viewer);
    }

    function setVisible(b, on) {
      if (!b) return;
      if (b.model) b.model.show = on;
      b.parts.forEach(function (p) { p.show = on; });
      if (b.flame) b.flame.show = false;
    }

    function reset() {
      var viewer = getViewer(), C = C3();
      var all = state.bandits.concat(state.wrecks, wingmen());
      if (state.tanker) all.push(state.tanker);
      for (var i = 0; i < all.length; i++) {
        if (!all[i] || !viewer) continue;
        try { removeJet(all[i], C, viewer); } catch (e) { /* already gone */ }
      }
      state.bandits = [];
      state.wrecks = [];
      state.wingman = null;
      state.escorts = [];
      state.tanker = null;
    }

    return {
      update: update, kill: kill, hit: hit, ground: ground, groundOf: groundOf, reset: reset,
      terrainBlocked: terrainBlocked, safeGround: safeGround, terrainHit: terrainHit,
      spawnBandits: spawnBandits, spawnWingman: spawnWingman, wingmen: wingmen,
      nearestWingman: nearestWingman, launchAim9: launchAim9, headingVec: headingVec,
      rollTo: rollTo, setVisible: setVisible, spawnTanker: spawnTanker, makeJet: makeJet,
      tankerOrbit: tankerOrbit, tankerRendezvous: tankerRendezvous,
      buildJet: buildJet, placeJet: placeJet, removeJet: removeJet, anyBanditAlive: anyBanditAlive,
    };
  })();


/* ================= PART B2: weapons, countermeasures, SAM belt ================= */

  function burst(pos, scale) {
    var k = scale || 1;
    var lla = toLla(pos);
    var gh = 0;
    try { gh = ground(lla.lat, lla.lon); } catch (e) { gh = 0; }
    var onGround = lla.alt - gh < 12 * k;
    var up = unit(pos);
    var i;

    if (state.fx.length > 60) state.fx.shift();
    state.fx.push({ lla: lla, age: 0, ttl: 1.3 + 0.4 * k, scale: k, seed: Math.random() * 1000, ground: onGround });

    for (i = 0; i < 8; i++) {
      addSmoke(add(pos, { x: (Math.random() - 0.5) * 13 * k, y: (Math.random() - 0.5) * 13 * k, z: (Math.random() - 0.5) * 13 * k }), 11 * k, 0.5 + Math.random() * 0.4, 0.95, "fire");
    }
    /* the fireball throws a tall, thick column of black smoke up and over itself */
    for (i = 0; i < 9; i++) {
      addSmoke(add(add(pos, mul(up, 4 + Math.random() * 20 * k)), { x: (Math.random() - 0.5) * 22 * k, y: (Math.random() - 0.5) * 22 * k, z: (Math.random() - 0.5) * 22 * k }), 12 * k, 8 + Math.random() * 5, 0.58, "dark");
    }
    if (onGround) {
      var foot = ecef(lla.lat, lla.lon, gh + 1);
      /* a skirt of dust and grit blown out flat along the ground */
      for (i = 0; i < 9; i++) {
        var da = Math.random() * Math.PI * 2, dr = (6 + Math.random() * 32) * k;
        addSmoke(add(foot, { x: Math.cos(da) * dr, y: Math.sin(da) * dr, z: 1 + Math.random() * 4 }), 12 * k, 3.5 + Math.random() * 3, 0.34);
      }
      /* burning debris scattered around the blast: low fires that keep going
         on the ground for half a minute after the bang */
      var patches = 3 + Math.round(Math.random() * 3);
      for (i = 0; i < patches; i++) {
        var pa = Math.random() * Math.PI * 2, pr = (4 + Math.random() * 36) * k;
        var flat = lla.lat + (Math.cos(pa) * pr) / 111320;
        var flon = lla.lon + (Math.sin(pa) * pr) / (111320 * Math.cos(lla.lat * D2R));
        if (state.fires.length > 24) state.fires.shift();
        state.fires.push({
          ecef: ecef(flat, flon, gh + 0.4), size: (2.6 + Math.random() * 2.6) * k,
          life: 16 + Math.random() * 16, next: 0,
        });
      }
    }
    if (state.ppos) {
      var near = dist(pos, state.ppos);
      if (near < 1100) addShake((1 - near / 1100) * 6 * k, 1.2);
    }
    SFX.explosion(k);
  }

  /* Exactly one airframe-fixed muzzle. No target or HUD input is used. */
  function fireRound() {
    var shot = playerGunPose();
    var lla = toLla(shot.pos);
    state.bullets.push({ pos: shot.pos, vel: shot.velocity, life: CONFIG.gunLife, lla: lla, plla: lla, owner: "player" });
    SFX.gun();
  }

  /* One rocket off the rail at a time: the salvo ripples out instead of the
     whole pod emptying in a single frame. */
  function launchRocket(index) {
    var p = state.ppos;
    if (!p) return;
    var pv = state.pvel || { x: 0, y: 0, z: 0 };
    var dir = aimDir(pv);
    var side = index % 2 === 0 ? -1 : 1;
    var start = hardpoint(p, dir, side, 3.2 + (index % 2) * 2.3, 1.25);
    var aim = unit(add(dir, { x: (Math.random() - 0.5) * 0.02, y: (Math.random() - 0.5) * 0.02, z: (Math.random() - 0.5) * 0.02 }));
    state.sead.push({
      pos: start, vel: add(pv, mul(aim, 55)), burn: 1.15, life: 0, ttl: 14, trail: [], smokeGap: 0,
      lla: toLla(start), owner: "player",
    });
    SFX.sead();
  }

  function updateRockets(dt) {
    if (!(state.rocketQueue > 0)) return;
    if (state.down) { state.rocketQueue = 0; return; }
    state.rocketNext -= dt;
    while (state.rocketQueue > 0 && state.rocketNext <= 0) {
      state.rocketNext += CONFIG.rocketGap;
      state.rocketQueue -= 1;
      state.rocketShot += 1;
      launchRocket(state.rocketShot);
    }
  }

  function fireRockets() {
    SFX.unlock();
    if (!state.ppos) { flash("NO AIRCRAFT YET"); SFX.deny(); return; }
    if (state.rocketQueue > 0) return;
    state.rocketQueue = 4;
    state.rocketNext = 0;
    flash("ROCKETS AWAY");
  }

  /* ------------------------------ AIM-9 --------------------------- */
  /* A ridge between the seeker and the target: the IR head sees nothing. */
  function masked(jet) {
    if (!state.ppos || !jet) return false;
    var now = performance.now();
    if (jet.maskAt && now - jet.maskAt < 180) return !!jet.masked;
    jet.maskAt = now;
    jet.masked = terrainBlocked(state.ppos, jet.pos);
    return !!jet.masked;
  }
  function aim9Locked() {
    var t = state.aim9Target;
    if (!t || !t.alive || !state.ppos) return false;
    if (terrainBlocked(state.ppos, t.pos)) return false;
    return state.aim9LockT >= CONFIG.aim9Lock && dist(t.pos, state.ppos) < CONFIG.aim9Range;
  }
  function updateAim9Lock(dt) {
    var t = state.aim9Target;
    if (t && !t.alive) { state.aim9Target = null; state.aim9LockT = 0; t = null; }
    if (!state.ppos) return;
    /* the seeker loses anything the terrain hides: no lock through a mountain */
    if (t && masked(t)) { state.aim9Target = null; state.aim9LockT = 0; t = null; }
    var nose = aimDir(state.pvel);
    var best = null, bestD = Infinity;
    for (var i = 0; i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (!b.alive) continue;
      var to = sub(b.pos, state.ppos);
      var d = len(to);
      if (d > CONFIG.aim9Range || d < 200) continue;
      var cos = (to.x * nose.x + to.y * nose.y + to.z * nose.z) / d;
      if (cos < 0.9) continue;
      if (masked(b)) continue;
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best !== state.aim9Target) {
      state.aim9Target = best;
      state.aim9LockT = 0;
    }
    if (state.aim9Target) state.aim9LockT += dt;
  }
  function fireAim9() {
    SFX.unlock();
    if (!aim9Locked()) { flash("AIM-9 — NO LOCK"); SFX.deny(); return; }
    /* off the wing rail, already doing the jet's speed */
    var pv = state.pvel || { x: 0, y: 0, z: 0 };
    var dir = aimDir(pv);
    state.aim9Side = -(state.aim9Side || 1);
    var start = hardpoint(state.ppos, dir, state.aim9Side, 4.6, 1.0);
    state.aim9.push({
      owner: "player", target: state.aim9Target, pos: start, vel: add(pv, mul(dir, 45)),
      speed: len(pv) + 45, life: 0, ttl: CONFIG.aim9Life, smokeGap: 0, lla: toLla(start),
    });
    SFX.launch();
    flash("FOX TWO");
  }

  /* ------------------------------ bombs --------------------------- */
  function dropBomb() {
    SFX.unlock();
    var f = state.weaponFrame;
    if (!f || !state.ppos) { flash("NO AIRCRAFT YET"); SFX.deny(); return; }
    var start = weaponMount(f, 0, 0, -2.2);
    state.bombs.push({
      pos: start, vel: add(f.velocity, { x: 0, y: 0, z: 0 }), age: 0, ttl: 120,
      lla: toLla(start), owner: "player",
    });
    SFX.flare();
    flash("MK 84 AWAY");
  }

  /* CCIP: fly the same ballistics the bomb will fly, then draw where it lands. */
  function ccipSolution() {
    var f = state.weaponFrame;
    if (!f || !state.ppos) return null;
    var p = weaponMount(f, 0, 0, -2.2);
    var v = { x: f.velocity.x, y: f.velocity.y, z: f.velocity.z };
    var dt = 0.05;
    for (var i = 0; i < 700; i++) {
      v = add(v, mul(unit(p), -GRAV * dt));
      v = mul(v, 1 - 0.00022 * dt * 60);
      p = add(p, mul(v, dt));
      var lla = toLla(p);
      var h = groundMaybe(lla.lat, lla.lon);
      if (h === null) h = 0;
      if (lla.alt <= h) return { lat: lla.lat, lon: lla.lon, alt: h, tof: i * dt, pos: p };
    }
    return null;
  }

  function updateBombs(dt) {
    for (var i = state.bombs.length - 1; i >= 0; i--) {
      var b = state.bombs[i];
      b.age += dt;
      b.vel = add(b.vel, mul(unit(b.pos), -GRAV * dt));
      b.vel = mul(b.vel, 1 - 0.00022 * dt * 60);
      var from = b.pos;
      b.pos = add(b.pos, mul(b.vel, dt));
      b.lla = toLla(b.pos);
      var hitGround = b.lla.alt <= ground(b.lla.lat, b.lla.lon) + 1;
      var boom = false;

      for (var j = 0; !boom && j < state.bandits.length; j++) {
        var a = state.bandits[j];
        if (a.alive && segDist(from, b.pos, a.pos) < 26) { AIR.hit(a, 95, false); boom = true; }
      }
      if (!boom && state.target && state.target.alive && segDist(from, b.pos, state.target.ecef) < 95) {
        Campaign.strikeTarget(CONFIG.bombDamage);
        boom = true;
      }
      for (var k = 0; !boom && k < state.sites.length; k++) {
        var s = state.sites[k];
        if (s.alive !== false && segDist(from, b.pos, s.ecef) < 70) { SAM.damageSite(s, CONFIG.bombDamage); boom = true; }
      }
      if (boom || hitGround || b.age > b.ttl) {
        burst(b.pos, boom ? 2.6 : 2.2);
        state.columns.push({ ecef: b.pos, next: 0 });
        dropBody(b);
        state.bombs.splice(i, 1);
      }
    }
  }

  /* ------------------------- flares and chaff --------------------- */
  /* AI flares: hot decoys a hard-pressed jet throws out behind itself. */
  function releaseFlares(b, count) {
    if (!state.flares) state.flares = [];
    var frame = bankedWeaponFrame(b.pos, unit(b.vel), b.bank || 0);
    var last = null;
    for (var i = 0; i < count; i++) {
      var side = i - (count - 1) / 2;
      var at = weaponMount(frame, side * 0.8, -4.5, -1.2);
      var kick = add(add(mul(frame.right, side * 6), mul(frame.up, -22)), mul(frame.forward, -8));
      last = { pos: at, vel: add(b.vel, kick), life: 0, ttl: CONFIG.flareLife, glow: 0, lla: toLla(at), kind: "IR" };
      state.flares.push(last);
    }
    b.flareAt = state.simTime;
    b.flaresLeft = Math.max(0, (b.flaresLeft || 0) - count);
    if (state.ppos && dist(b.pos, state.ppos) < 4000) SFX.flare();
    callout(b.label + ": FLARES", "alert");
    return last;
  }

  /* Sample the belly mount again for every pellet in the ripple: rolling
     between releases rotates the outlet and the ejection impulse with it. */
  function ejectFlare() {
    var frame = playerWeaponFrame();
    state.flareSide = -(state.flareSide || 1);
    var side = state.flareSide;
    var at = weaponMount(frame, side * 1.4, -4.5, -1.2);
    var kick = add(add(mul(frame.right, side * 6), mul(frame.up, -22)), mul(frame.forward, -8));
    var f = { pos: at, vel: add(frame.velocity, kick), life: 0, ttl: CONFIG.flareLife, glow: 0, owner: "player", lla: toLla(at), kind: "IR" };
    state.flares.push(f);
    /* a heater already on its way may take the bait */
    for (var m = 0; m < state.aim9.length; m++) {
      var mm = state.aim9[m];
      if (mm.owner !== "bandit" || mm.decoy) continue;
      if (dist(mm.pos, state.ppos) > 3000) continue;
      if (Math.random() < 0.22) { mm.decoy = f; callout("DECOY — MISSILE FOOLED", "friendly"); break; }
    }
    SFX.flare();
    return f;
  }

  /* Player countermeasures: the dispenser ripples the salvo out one at a time. */
  function dispenseFlares() {
    SFX.unlock();
    if (!state.ppos) { flash("NO AIRCRAFT YET"); SFX.deny(); return; }
    if (state.down) { flash("AIRFRAME DOWN — RESET TO FLY"); SFX.deny(); return; }
    if (state.simTime - (state.flareAt || -99) < CONFIG.flareCooldown) return;
    state.flareAt = state.simTime;
    state.flareQueue = CONFIG.flareBurst;
    state.flareNext = 0;
    flash("FLARES");
  }

  function ejectChaff() {
    var frame = playerWeaponFrame();
    state.chaffSide = -(state.chaffSide || 1);
    var side = state.chaffSide;
    var at = weaponMount(frame, side * 1.2, -4.0, -0.6);
    var kick = add(add(mul(frame.right, side * 4), mul(frame.up, -6)), mul(frame.forward, -14));
    var c = { pos: at, vel: add(frame.velocity, kick), life: 0, ttl: CONFIG.chaffLife, seed: Math.random() * 6.283, lla: toLla(at), kind: "RADAR" };
    state.chaff.push(c);
    SFX.chaff();
    return c;
  }

  function dispenseChaff() {
    SFX.unlock();
    if (!state.ppos) { flash("NO AIRCRAFT YET"); SFX.deny(); return; }
    if (state.down) { flash("AIRFRAME DOWN — RESET TO FLY"); SFX.deny(); return; }
    if (state.simTime - (state.chaffAt || -99) < CONFIG.flareCooldown) return;
    state.chaffAt = state.simTime;
    state.chaffQueue = CONFIG.chaffBurst;
    state.chaffNext = 0;
    flash("CHAFF");
  }

  function updateFlares(dt) {
    if (!state.flares) state.flares = [];
    if (!state.chaff) state.chaff = [];
    /* the salvo ripples out: one flare every gap, not the whole lot at once */
    if (state.flareQueue > 0) {
      state.flareNext -= dt;
      while (state.flareQueue > 0 && state.flareNext <= 0) {
        if (!state.ppos) { state.flareQueue = 0; break; }
        state.flareNext += CONFIG.flareGap;
        state.flareQueue -= 1;
        ejectFlare();
      }
    }
    if (state.chaffQueue > 0) {
      state.chaffNext -= dt;
      while (state.chaffQueue > 0 && state.chaffNext <= 0) {
        if (!state.ppos) { state.chaffQueue = 0; break; }
        state.chaffNext += CONFIG.flareGap;
        state.chaffQueue -= 1;
        ejectChaff();
      }
    }
    for (var i = state.flares.length - 1; i >= 0; i--) {
      var f = state.flares[i];
      f.life += dt;
      f.vel = add(mul(f.vel, Math.exp(-1.6 * dt)), mul(unit(f.pos), -9.8 * dt));
      f.pos = add(f.pos, mul(f.vel, dt));
      f.lla = toLla(f.pos);
      f.glow -= dt;
      if (f.glow <= 0) {
        f.glow = 0.1;
        /* a flare burns magnesium: a tight white streamer, not a soft puff */
        addSmoke(f.pos, 1.9, 6.5, 0.5, "white");
        addSmoke(add(f.pos, mul(unit(f.vel), -2.5)), 0.8, 0.4, 0.9, "fire");
        if (Math.random() < 0.45) {
          addSmoke(add(f.pos, { x: (Math.random() - 0.5) * 2.4, y: (Math.random() - 0.5) * 2.4, z: (Math.random() - 0.5) * 2.4 }), 0.5, 0.35, 0.85, "fire");
        }
      }
      if (f.life > f.ttl) state.flares.splice(i, 1);
    }
    for (var j = state.chaff.length - 1; j >= 0; j--) {
      var c = state.chaff[j];
      c.life += dt;
      c.vel = add(mul(c.vel, Math.exp(-2.4 * dt)), mul(unit(c.pos), -3.2 * dt));
      c.pos = add(c.pos, mul(c.vel, dt));
      c.lla = toLla(c.pos);
      c.smokeAt = (c.smokeAt || 0) - dt;
      if (c.smokeAt <= 0) { c.smokeAt = 0.14; addSmoke(c.pos, 2.4, 2.4, 0.12); }
      if (c.life > c.ttl) state.chaff.splice(j, 1);
    }
  }

  function updateAim9(dt) {
    for (var i = state.aim9.length - 1; i >= 0; i--) {
      var m = state.aim9[i];
      m.life += dt;
      if (m.target && !m.target.alive) { burst(m.pos, 0.6); dropBody(m); state.aim9.splice(i, 1); continue; }

      var seekPos = null, seekVel = null;
      if (m.decoy) { seekPos = m.decoy.pos; seekVel = { x: 0, y: 0, z: 0 }; }
      else if (m.target && m.target.alive) { seekPos = m.target.pos; seekVel = m.target.vel; }
      else if (m.owner === "bandit" && state.ppos && !state.down) { seekPos = state.ppos; seekVel = state.pvel || { x: 0, y: 0, z: 0 }; }

      if (seekPos && !m.lost) {
        /* terrain masking: a ridge between the seeker and the target blinds it */
        var stamp = performance.now();
        if (!m.losAt || stamp - m.losAt > 150) {
          m.losAt = stamp;
          m.blind = terrainBlocked(m.pos, seekPos);
        }
        if (!m.blind) {
          var range = dist(seekPos, m.pos);
          var tti = range / Math.max(1, m.speed);
          var aim = add(seekPos, mul(seekVel, tti * 0.8));
          var des = unit(sub(aim, m.pos)), cur = unit(m.vel);
          var cosang = cur.x * des.x + cur.y * des.y + cur.z * des.z;
          var ang = Math.acos(Math.max(-1, Math.min(1, cosang)));
          /* seeker gimbal limit: a target that crosses outside the cone leaves
             the missile flying blind, so a hard break can beat it */
          if (ang > 0.95 && m.life > 0.5) m.lost = true;
          else {
            var turn = Math.min(ang, (CONFIG.aim9TurnG * 9.81 / Math.max(120, m.speed)) * dt);
            var t = ang > 1e-6 ? turn / ang : 1;
            m.vel = mul(unit(add(mul(cur, 1 - t), mul(des, t))), m.speed);
          }
        }
      }
      /* boost phase, then it coasts and loses energy like the real thing */
      if (m.life < 2.6) m.speed = Math.min(CONFIG.aim9Speed, m.speed + 300 * dt);
      else m.speed = Math.max(300, m.speed - 55 * dt);
      var from = m.pos;
      m.pos = add(m.pos, mul(unit(m.vel), m.speed * dt));
      m.vel = mul(unit(m.vel), m.speed);
      m.lla = toLla(m.pos);

      m.smokeGap -= m.speed * dt;
      if (m.smokeGap <= 0) {
        m.smokeGap = CONFIG.rocketSmokeGap;
        addSmoke(m.pos, 7, 5, 0.38);
      }

      if (m.decoy && dist(m.decoy.pos, m.pos) < 30) {
        burst(m.pos, 0.8);
        dropBody(m);
        state.aim9.splice(i, 1);
        continue;
      }
      if (m.target && m.target.alive && segDist(from, m.pos, m.target.pos) < 35) {
        burst(m.pos, 1.5);
        AIR.kill(m.target);
        dropBody(m);
        state.aim9.splice(i, 1);
        continue;
      }
      if (m.owner === "bandit" && state.ppos && !state.down && segDist(from, m.pos, state.ppos) < 40) {
        burst(m.pos, 1.4);
        dropBody(m);
        state.aim9.splice(i, 1);
        hitPlayer(false);
        hitPlayer(false);
        continue;
      }
      if (m.life > m.ttl || m.lla.alt < ground(m.lla.lat, m.lla.lon)) {
        burst(m.pos, 0.7);
        dropBody(m);
        state.aim9.splice(i, 1);
      }
    }
  }

  /* ---------------------------- weapons UI ------------------------ */
  var STATIONS = ["AIM9", "MK84", "ROCKETS", "GUN"];
  function stationName(w) {
    return w === "AIM9" ? "AIM-9" : w === "MK84" ? "MK 84" : w === "ROCKETS" ? "ROCKETS" : "M61 GUN";
  }
  function cycleStation() {
    SFX.unlock();
    state.gunHeld = false;
    var i = STATIONS.indexOf(state.weapon);
    state.weapon = STATIONS[(i + 1) % STATIONS.length];
    flash("STATION — " + stationName(state.weapon));
  }

  function fireWeapon() {
    if (state.active === false) return;
    SFX.unlock();
    if (state.down) { flash("AIRFRAME DOWN — RESET TO FLY"); SFX.deny(); return; }
    if (state.weapon === "AIM9") fireAim9();
    else if (state.weapon === "MK84") dropBomb();
    else if (state.weapon === "ROCKETS") fireRockets();
    /* the gun is held down with the trigger, not tapped */
  }

  /* The racks never run dry: the rearm key only tops everything back up. */
  function reloadWeapon() {
    state.rocketsLeft = CONFIG.playerRockets;
    state.aim9Left = CONFIG.playerAim9;
    state.bombsLeft = CONFIG.playerBombs;
    state.flaresLeft = CONFIG.playerFlares;
    state.chaffLeft = CONFIG.playerChaff;
    SFX.unlock();
    flash("WEAPONS FREE — RACKS FULL");
  }

  /* ------------------------------ player hit ---------------------- */
  function playerHit() {
    if (state.down) return;
    state.down = true;
    state.downAt = state.simTime;
    state.playerHp = 0;
    addShake(16, 2.4);
    SFX.explosion(0.85);
    flash("AIRCRAFT DESTROYED — RESET TO FLY AGAIN");
    callout("MAYDAY — AIRFRAME LOST", "alert");
    Campaign.fail("Aircraft destroyed");
  }

  /* GeoFS puts the airframe back in the air on its own. When the player is
     flying again the mod comes back with it. */
  function recoverAirframe() {
    if (!state.down) return;
    state.down = false;
    state.downAt = 0;
    state.hitUntil = 0;
    state.playerHp = CONFIG.playerHp;
    flash("AIRFRAME RECOVERED — SYSTEMS LIVE");
    if (state.phase === "FAILED") Campaign.recover();
  }

  function hitPlayer(critical, dmg) {
    if (state.down) return;
    if (critical) { playerHit(); return; }
    state.playerHp -= (dmg == null ? 1 : dmg);
    if (state.playerHp <= 0) { playerHit(); return; }
    addShake(3.5, 0.5);
    SFX.explosion(0.22);
    flash("HIT — AIRFRAME " + Math.max(0, state.playerHp).toFixed(1) + "/" + CONFIG.playerHp);
  }

  function mgHit() {
    if (state.down) return;
    state.playerHp -= 0.2;
    if (state.playerHp <= 0) { playerHit(); return; }
    addShake(0.9, 0.2);
    if (state.simTime > (state.mgFlashAt || 0)) {
      state.mgFlashAt = state.simTime + 1.6;
      flash("HIT — MACHINE GUN · " + Math.max(0, state.playerHp).toFixed(1) + "/" + CONFIG.playerHp);
    }
  }

  /* ============================== SAM BELT ========================= */
  var SAM = (function () {
    var PRESETS = {
      "SA-2": { system: "SA-2 Guideline", range: 45000, speed: 1150, maxG: 10, seeker: "RADAR", rounds: 6, salvo: 3, reload: 50, armor: 4 },
      "SA-3": { system: "SA-3 Goa", range: 25000, speed: 900, maxG: 16, seeker: "RADAR", rounds: 6, salvo: 3, reload: 40, armor: 3 },
      "SA-6": { system: "SA-6 Gainful", range: 24000, speed: 800, maxG: 18, seeker: "RADAR", rounds: 6, salvo: 3, reload: 32, armor: 3 },
      "SA-8": { system: "SA-8 Gecko", range: 12000, speed: 650, maxG: 22, seeker: "RADAR", rounds: 6, salvo: 3, reload: 24, armor: 2 },
      "SA-13": { system: "SA-13 Gopher", range: 5000, speed: 550, maxG: 20, seeker: "IR", rounds: 6, salvo: 2, reload: 18, armor: 1 },
      "SA-18": { system: "SA-18 Igla", range: 5000, speed: 600, maxG: 18, seeker: "IR", rounds: 4, salvo: 2, reload: 14, armor: 1 },
    };
    /* Belt layout around the target complex: [type, east offset m, north offset m]. */
    /* An infrared-only belt: SA-13 and SA-18 around the complex. No radar
       missiles, so flares are the countermeasure that matters and nothing
       can lock you from outside five kilometres. */
    var LAYOUT = [
      ["SA-13", -3800, 2600], ["SA-13", 3600, -2800], ["SA-13", 1400, 3800],
      ["SA-13", -900, -3900], ["SA-18", -1500, 900], ["SA-18", 1300, -1700],
      ["SA-18", 2900, 2400], ["SA-18", -2700, -2500],
    ];
    var TINTS = ["#4c5342", "#434a39", "#565d49", "#3f4639"];

    function localQuat(C, enu, headingRad, tiltRad) {
      var rz = C.Matrix3.fromRotationZ(-headingRad);
      var rx = C.Matrix3.fromRotationX(tiltRad);
      var local = C.Matrix3.multiply(rz, rx, new C.Matrix3());
      var enuRot = (C.Matrix4.getMatrix3 || C.Matrix4.getRotation)(enu, new C.Matrix3());
      var world = C.Matrix3.multiply(enuRot, local, new C.Matrix3());
      return C.Quaternion.fromRotationMatrix(world);
    }

    function buildVisual(site) {
      var C = C3(), viewer = getViewer();
      if (!C || !viewer || !viewer.entities) return;
      for (var e = 0; e < (site.entities || []).length; e++) {
        try { viewer.entities.remove(site.entities[e]); } catch (err) { /* already gone */ }
      }
      site.entities = [];
      var lat = site.lat, lon = site.lon, groundAlt = site.alt || 0;
      var heading = (site.hdg || 0) * D2R;
      var anchor = C.Cartesian3.fromDegrees(lon, lat, groundAlt);
      var enu = C.Transforms.eastNorthUpToFixedFrame(anchor);
      var tint = TINTS[site.index % TINTS.length];
      try {
        var body = viewer.entities.add({
          position: C.Cartesian3.fromDegrees(lon, lat, groundAlt + 1.5),
          orientation: localQuat(C, enu, heading, 0),
          box: {
            dimensions: new C.Cartesian3(2.5, 7.2, 2.4),
            material: C.Color.fromCssColorString(tint),
            outline: true,
            outlineColor: C.Color.fromCssColorString("#171a12"),
          },
        });
        var backE = -Math.sin(heading) * 1.7, backN = -Math.cos(heading) * 1.7;
        var tubeLat = lat + backN / 111320;
        var tubeLon = lon + backE / (111320 * Math.cos(lat * D2R));
        var tube = viewer.entities.add({
          position: C.Cartesian3.fromDegrees(tubeLon, tubeLat, groundAlt + 3.0),
          orientation: localQuat(C, enu, heading, -(Math.PI / 2 - 26 * D2R)),
          cylinder: {
            length: 5.4, topRadius: 0.55, bottomRadius: 0.8,
            material: C.Color.fromCssColorString("#6b6f5c"),
            outline: true,
            outlineColor: C.Color.fromCssColorString("#1d2018"),
          },
        });
        site.entities = [body, tube];
      } catch (err) { site.entities = []; }
    }

    function clear() {
      var viewer = getViewer();
      for (var i = 0; i < state.sites.length; i++) {
        var s = state.sites[i];
        for (var k = 0; k < (s.entities || []).length; k++) {
          try { if (viewer && viewer.entities) viewer.entities.remove(s.entities[k]); } catch (e) { /* already gone */ }
        }
      }
      state.sites = [];
      for (var j = state.missiles.length - 1; j >= 0; j--) {
        dropBody(state.missiles[j]);
        state.missiles.splice(j, 1);
      }
    }

    /* Build the belt around the target complex. Heights come from
       sampleTerrainMostDetailed, which streams the tiles for those points. */
    function build(centerLat, centerLon) {
      clear();
      for (var i = 0; i < LAYOUT.length; i++) {
        var d = LAYOUT[i], preset = PRESETS[d[0]];
        var p = destination(centerLat, centerLon, Math.PI / 2, d[1]);
        var q = destination(p.lat, p.lon, 0, d[2]);
        var hdg = (Math.atan2(-d[1], -d[2]) * R2D + 360) % 360;
        state.sites.push({
          id: "site-" + i, index: i, short: d[0], system: preset.system,
          lat: q.lat, lon: q.lon, alt: 0, ecef: ecef(q.lat, q.lon, 0), hdg: hdg,
          range: preset.range, speed: preset.speed, maxG: preset.maxG, seeker: preset.seeker,
          rounds: preset.rounds, roundsMax: preset.rounds, salvo: preset.salvo, salvoLeft: 0, salvoNext: 0,
          reload: preset.reload, armor: preset.armor, hp: preset.armor,
          track: 0, readyAt: 0, status: "IDLE", alive: true, entities: [],
        });
      }
      sampleGrounds();
    }

    function sampleGrounds() {
      var C = C3(), v = getViewer();
      var pts = state.sites.map(function (s) { return { lat: s.lat, lon: s.lon, obj: s }; });
      if (state.target) pts.push({ lat: state.target.lat, lon: state.target.lon, obj: state.target });
      if (!pts.length) return;

      function apply(list) {
        for (var i = 0; i < pts.length; i++) {
          var h = list && list[i] && isFinite(list[i].height) ? list[i].height : groundMaybe(pts[i].lat, pts[i].lon);
          if (h === null || h === undefined || !isFinite(h)) h = 0;
          pts[i].obj.alt = h;
          if (pts[i].obj.ecef) pts[i].obj.ecef = ecef(pts[i].lat, pts[i].lon, h);
        }
        for (var j = 0; j < state.sites.length; j++) buildVisual(state.sites[j]);
        Campaign.buildTarget();
      }

      if (!C || !v || !v.terrainProvider || typeof C.sampleTerrainMostDetailed !== "function") { apply(null); return; }
      var cartos = pts.map(function (p) { return C.Cartographic.fromDegrees(p.lon, p.lat); });
      Promise.resolve().then(function () { return C.sampleTerrainMostDetailed(v.terrainProvider, cartos); })
        .then(apply)
        .catch(function () { apply(null); });
    }

    function launch(site, target, pvel, now, targetJet) {
      var from = site.ecef;
      var tof = dist(from, target) / site.speed;
      var aim = add(target, mul(pvel, tof * 0.5));
      var dir = unit(sub(aim, from));
      var up = unit(from);
      /* boost straight up out of the launcher, then turn onto the target */
      var boostDir = unit(add(mul(dir, 0.35), mul(up, 0.9)));
      var m = {
        site: site.id, name: site.system, short: site.short, seeker: site.seeker,
        targetJet: targetJet || null, pos: from, vel: mul(boostDir, site.speed * 0.3),
        speed: site.speed * 0.3, speedMax: site.speed, maxG: site.maxG, trail: [], life: 0,
        ttl: Math.max(22, (site.range / site.speed) * 2.6), decoy: null, nextRoll: 0, smokeGap: 0,
        lla: { lat: site.lat, lon: site.lon, alt: site.alt || 0 },
      };
      state.missiles.push(m);
      /* ground smoke: the launch kicks up a column at the battery */
      for (var q = 0; q < 10; q++) {
        addSmoke(add(from, { x: (Math.random() - 0.5) * 22, y: (Math.random() - 0.5) * 22, z: 2 + Math.random() * 14 }), 10, CONFIG.smokeLife + 2, 0.45);
      }
      SFX.launch();
      if (now - (state.launchFlashAt || 0) > 3) {
        state.launchFlashAt = now;
        flash("LAUNCH — " + site.short + " · " + m.seeker);
        callout("SAM LAUNCH — " + site.short + " · " + site.system, "alert");
      }
    }

    /* Full lead all the way in; inside 350 m it chases the real position. */
    function steer(m, target, dt, pvel) {
      var aim = target;
      if (pvel) {
        var range = len(sub(target, m.pos));
        var tti = range / Math.max(1, m.speed);
        var lead = Math.max(0, Math.min(1, (range - 350) / 500));
        aim = add(target, mul(pvel, tti * lead));
      }
      var to = sub(aim, m.pos);
      var d = len(to) || 1;
      var des = mul(to, 1 / d);
      var cur = unit(m.vel);
      var dv = Math.max(-1, Math.min(1, cur.x * des.x + cur.y * des.y + cur.z * des.z));
      var ang = Math.acos(dv);
      var turn = Math.min(ang, ((m.maxG * CONFIG.turnBoost * 9.81) / m.speed) * dt);
      var t = ang > 1e-6 ? turn / ang : 1;
      var nd = unit(add(mul(cur, 1 - t), mul(des, t)));
      m.vel = mul(nd, m.speed);
      m.pos = add(m.pos, mul(m.vel, dt));
    }

    /* Flares defeat an IR round, chaff a radar one — only when the decoy is in
       the seeker's forward cone and close enough to matter. */
    function tryDecoy(m, now) {
      if (m.life < 1 || now < m.nextRoll) return;
      m.nextRoll = now + 0.2;
      var isIR = m.seeker === "IR";
      var pool = isIR ? state.flares : state.chaff;
      var effect = isIR ? CONFIG.flareEffect : CONFIG.chaffEffect;
      if (!pool || !pool.length || effect <= 0) return;
      var cur = unit(m.vel);
      var best = null, bestD = Infinity;
      for (var i = 0; i < pool.length; i++) {
        var f = pool[i];
        var d = dist(f.pos, m.pos);
        if (d > CONFIG.decoyRange) continue;
        var dir = unit(sub(f.pos, m.pos));
        if (dir.x * cur.x + dir.y * cur.y + dir.z * cur.z < 0.4) continue;
        if (d < bestD) { bestD = d; best = f; }
      }
      if (!best) return;
      if (Math.random() < effect * (1 - bestD / CONFIG.decoyRange)) {
        m.decoy = best;
        flash("DECOYED — MISSILE DEFEATED");
        callout("DECOY — MISSILE DEFEATED", "friendly");
      }
    }

    function killMissile(index, isHit) {
      var m = state.missiles[index];
      if (!m) return;
      burst(m.pos, isHit ? 1.7 : 0.9);
      dropBody(m);
      state.missiles.splice(index, 1);
      if (isHit) {
        if (m.targetJet) AIR.kill(m.targetJet);
        else playerHit();
        for (var q = 0; q < 8; q++) {
          addSmoke(add(m.pos, { x: (Math.random() - 0.5) * 36, y: (Math.random() - 0.5) * 36, z: (Math.random() - 0.5) * 24 }), 12, CONFIG.smokeLife + 2, 0.5);
        }
      }
    }

    /* A hit that does not kill it: the dug-in sites soak up several. */
    function damageSite(s, amount) {
      if (!s || s.alive === false) return;
      s.hp -= amount;
      if (s.hp > 0) {
        flash("HIT — " + s.short + " · " + s.hp + "/" + s.armor);
        SFX.explosion(0.4);
        return;
      }
      destroySite(s);
    }

    function destroySite(s) {
      if (!s || s.alive === false) return;
      s.alive = false;
      s.status = "DESTROYED";
      s.track = 0;
      s.salvoLeft = 0;
      for (var i = 0; i < (s.entities || []).length; i++) {
        try { s.entities[i].show = false; } catch (e) { /* entity already removed */ }
      }
      /* the wreck keeps smoking: a short column marks it as down */
      state.columns.push({ ecef: s.ecef, next: 0 });
      burst(add(s.ecef, { x: 0, y: 0, z: 6 }), 1.8);
      SFX.siteDown();
      flash("SITE DESTROYED — " + s.short + " · " + s.system);
      callout("SAM SITE DESTROYED — " + s.short, "friendly");
    }

    function update(dt, now) {
      if (!state.ppos) return;
      var ppos = state.ppos, pvel = state.pvel || { x: 0, y: 0, z: 0 };
      var grace = state.down || now * 1000 < state.hitUntil;
      var i;

      for (i = 0; i < state.sites.length; i++) {
        var s = state.sites[i];
        var w = AIR.nearestWingman(ppos);
        var wing = w && w.alive ? w : null;
        var targetJet = wing && (grace || dist(s.ecef, wing.pos) < dist(s.ecef, ppos)) ? wing : null;
        var target = targetJet ? targetJet.pos : ppos;
        var targetVel = targetJet ? targetJet.vel : pvel;
        var targetAlt = targetJet ? targetJet.lla.alt : state.palt;
        var d = dist(s.ecef, target);

        if (s.alive === false) { s.status = "DESTROYED"; continue; }
        if (!state.armed || (grace && !targetJet)) { s.status = "IDLE"; s.track = 0; continue; }
        if (d > s.range) { s.track = Math.max(0, s.track - dt * 2); s.status = "IDLE"; continue; }
        if (targetAlt < CONFIG.minAlt || targetAlt > CONFIG.maxAlt) {
          s.track = Math.max(0, s.track - dt * 2);
          s.status = targetAlt < CONFIG.minAlt ? "TOO LOW" : "TOO HIGH";
          continue;
        }
        if (s.rounds <= 0) {
          if (now >= s.readyAt) s.rounds = s.roundsMax;
          else { s.status = "RELOAD"; continue; }
        }
        /* the radar sees nothing through a ridge */
        var losAt = performance.now();
        if (!s.losAt || losAt - s.losAt > 220) { s.losAt = losAt; s.masked = terrainBlocked(s.ecef, target); }
        if (s.masked) { s.track = Math.max(0, s.track - dt * 2); s.status = "MASKED"; continue; }
        /* a site that has locked fires a ripple: one round every couple of
           seconds until the salvo is out, then a short reload before the next */
        if (s.salvoLeft > 0) {
          s.status = "LAUNCH";
          if (now >= s.salvoNext && state.missiles.length < CONFIG.maxSimultaneous + 4) {
            launch(s, target, targetVel, now, targetJet);
            s.rounds -= 1;
            s.salvoLeft -= 1;
            s.salvoNext = now + CONFIG.samSalvoGap;
            if (s.salvoLeft <= 0) s.readyAt = now + CONFIG.samBuffer;
          }
          continue;
        }
        if (now < s.readyAt) { s.status = "RELOAD"; continue; }
        s.status = s.track > 0.05 ? "TRACK" : "SEARCH";
        s.track += dt;
        if (s.track >= CONFIG.lockTime && state.missiles.length < CONFIG.maxSimultaneous) {
          s.salvoLeft = Math.max(1, s.salvo);
          s.salvoNext = now;
          s.track = 0;
          s.status = "LAUNCH";
        }
      }

      for (i = state.missiles.length - 1; i >= 0; i--) {
        var m = state.missiles[i];
        m.life += dt;
        if (m.targetJet && !m.targetJet.alive && !m.decoy) { killMissile(i, false); continue; }
        m.speed = Math.min(m.speedMax, m.speed + 340 * dt);
        if (!m.decoy) tryDecoy(m, now);
        var mFrom = m.pos;
        if (m.decoy) {
          if (m.decoy.life <= 0) { killMissile(i, false); continue; }
          steer(m, m.decoy.pos, dt);
        } else {
          steer(m, m.targetJet ? m.targetJet.pos : ppos, dt, m.targetJet ? m.targetJet.vel : pvel);
        }
        m.lla = toLla(m.pos);

        m.smokeGap -= len(m.vel) * dt;
        if (m.smokeGap <= 0) {
          m.smokeGap = CONFIG.smokeGap;
          addSmoke(m.pos, 9, CONFIG.smokeLife, 0.5);
        }
        var last = m.trail[m.trail.length - 1];
        if (!last || dist(last, m.pos) > 60) {
          m.trail.push({ lat: m.lla.lat, lon: m.lla.lon, alt: m.lla.alt });
          if (m.trail.length > 90) m.trail.shift();
        }
        if (m.decoy) {
          if (segDist(mFrom, m.pos, m.decoy.pos) <= 80) killMissile(i, false);
          continue;
        }
        /* Navy 2 is as easy to hit as the player: the same lethal radius. */
        if (segDist(mFrom, m.pos, m.targetJet ? m.targetJet.pos : ppos) <= CONFIG.samHitRadius) { killMissile(i, true); continue; }
        if (m.life > m.ttl || m.lla.alt < ground(m.lla.lat, m.lla.lon)) killMissile(i, false);
      }
    }

    return {
      build: build, clear: clear, update: update, launch: launch, damageSite: damageSite,
      destroySite: destroySite, killMissile: killMissile, sampleGrounds: sampleGrounds,
      counts: function () {
        var alive = 0;
        for (var i = 0; i < state.sites.length; i++) if (state.sites[i].alive !== false) alive += 1;
        return { alive: alive, total: state.sites.length };
      },
    };
  })();


/* ================= PART B3: navigation, the Iron Veil campaign ================= */

  var Nav = {
    name: "", lat: null, lon: null, alt: 0, dyn: null, rad: 3000,
    set: function (name, lat, lon, alt) { this.name = name; this.lat = lat; this.lon = lon; this.alt = alt || 0; this.dyn = null; },
    setDyn: function (name, fn) { this.name = name; this.dyn = fn; this.lat = null; },
    clear: function () { this.name = ""; this.lat = null; this.dyn = null; },
    target: function () {
      if (this.dyn) { var q = this.dyn(); return q || null; }
      if (this.lat === null) return null;
      return { lat: this.lat, lon: this.lon, alt: this.alt };
    },
  };

  var AIRPORTS = [
    ["KNTU", "NAS Oceana", 36.82, -76.03], ["KNJK", "NAS El Centro", 32.83, -115.67],
    ["KNKX", "MCAS Miramar", 32.87, -117.14], ["KNLC", "NAS Lemoore", 36.33, -119.95],
    ["KNUW", "NAS Whidbey", 48.35, -122.66], ["KNPA", "NAS Pensacola", 30.35, -87.32],
    ["KNQX", "NAS Key West", 24.57, -81.69], ["KJFK", "New York", 40.64, -73.78],
    ["KATL", "Atlanta", 33.64, -84.43], ["KORD", "Chicago", 41.98, -87.9],
    ["KDEN", "Denver", 39.86, -104.67], ["KLAX", "Los Angeles", 33.94, -118.41],
    ["KSFO", "San Francisco", 37.62, -122.38], ["KSEA", "Seattle", 47.45, -122.31],
    ["PHNL", "Honolulu", 21.32, -157.92], ["PANC", "Anchorage", 61.17, -149.99],
    ["EGLL", "London Heathrow", 51.47, -0.45], ["LFPG", "Paris CDG", 49.01, 2.55],
    ["EDDF", "Frankfurt", 50.03, 8.56], ["LEMD", "Madrid", 40.47, -3.56],
    ["OMDB", "Dubai", 25.25, 55.36], ["VHHH", "Hong Kong", 22.31, 113.91],
    ["RJTT", "Tokyo Haneda", 35.55, 139.78], ["WSSS", "Singapore", 1.36, 103.99],
    ["YSSY", "Sydney", -33.95, 151.18], ["NZAA", "Auckland", -37.01, 174.79],
    ["SBGR", "Sao Paulo", -23.43, -46.47], ["MMMX", "Mexico City", 19.44, -99.07],
  ];

  var Campaign = (function () {
    function fieldName(lat, lon) {
      var best = null, bd = 1e9;
      for (var i = 0; i < AIRPORTS.length; i++) {
        var a = AIRPORTS[i];
        var br = bearingRange(lat, lon, a[2], a[3]);
        if (br.d < bd) { bd = br.d; best = a; }
      }
      if (best && bd < 60000) return best[1] + " (" + best[0] + ")";
      return "HOME FIELD";
    }

    function setPhase(p) {
      state.phase = p;
      state.phaseT = 0;
      Ops.phase(p);
      var m = {
        GROUND: "Land at any airport to arm the mission.",
        TAKEOFF: "Cleared for takeoff. Wingmen join the moment your wheels leave the ground.",
        OUTBOUND: "Proceed to the target. Shell 71 is ahead at one third of the way.",
        TANKER_OUT: "Shell 71 is on station, straight and level. Close to the boom and hold.",
        BANDITS: "Bandits inbound. Weapons free.",
        INGRESS: "Picture clear. Back on course for the target.",
        TARGET: "Target ahead. SAM belt active, weapons free.",
        EGRESS: "Target down. Egress heading passed, bandits on you.",
        TANKER_IN: "Shell 71 ahead for your refuel, then recover at your field.",
        RTB: "Recover at your departure field.",
        COMPLETE: "Mission complete. Good work.",
        FAILED: "Mission failed. Press MISSION to restart.",
      }[p];
      if (m) callout("IRON VEIL: " + m, p === "FAILED" ? "alert" : "info");
    }

    function aliveBandits() {
      var n = 0;
      for (var i = 0; i < state.bandits.length; i++) if (state.bandits[i].alive) n += 1;
      return n;
    }

    function objective() {
      var p = state.phase;
      if (state.active === false) return "Combat systems off. Press ENGAGE to re-arm.";
      if (!state.ppos || !state.plla) return "Waiting for the aircraft…";
      if (p === "GROUND") return "You must be on the ground to start. Spawn at any airport.";
      if (p === "TAKEOFF") return "Wheels up: the wingmen join one thousand feet above you.";
      if (p === "OUTBOUND" || p === "INGRESS" || p === "TARGET") {
        if (!state.target) return "";
        var br = bearingRange(state.plla.lat, state.plla.lon, state.target.lat, state.target.lon);
        return (p === "TARGET" ? "Destroy the radar complex. SAM belt: " + SAM.counts().alive + " active. " : "Proceed to the target. ") +
          "Steer " + pad3((br.brg * R2D + 360) % 360) + ", " + nm(br.d) + " NM.";
      }
      if (p === "TANKER_OUT" || p === "TANKER_IN") {
        var b = Campaign.boomPoint();
        if (!b) return "Shell 71 is on station.";
        var br2 = bearingRange(state.plla.lat, state.plla.lon, b.lat, b.lon);
        return "Tanker " + nm(br2.d) + " NM, steer " + pad3((br2.brg * R2D + 360) % 360) + ". Match " + Math.round((state.tanker ? state.tanker.speed : 175) * KT) + " kt.";
      }
      if (p === "BANDITS") return "Bandits: " + aliveBandits() + " remaining. Weapons free.";
      if (p === "EGRESS") return "Egress. Recover at " + state.fieldName + ".";
      if (p === "RTB") {
        if (!state.home) return "";
        var br3 = bearingRange(state.plla.lat, state.plla.lon, state.home.lat, state.home.lon);
        return "Recover at " + state.fieldName + ". Steer " + pad3((br3.brg * R2D + 360) % 360) + ", " + nm(br3.d) + " NM. Land and stop to complete.";
      }
      if (p === "COMPLETE") return "Kills " + state.kills + " · fuel " + Math.round(state.fuel * 100) + "% · recovered.";
      if (p === "FAILED") return "Press MISSION to restart the campaign.";
      return "";
    }

    function placeTarget() {
      var brg = ((state.heading || 0) + 32) * D2R;
      var at = destination(state.plla.lat, state.plla.lon, brg, CONFIG.targetRange);
      var gh = groundMaybe(at.lat, at.lon);
      var baseAlt = gh !== null && gh > 0 ? gh : 0;
      state.target = {
        lat: at.lat, lon: at.lon, alt: baseAlt, ecef: ecef(at.lat, at.lon, baseAlt),
        alive: true, hp: 3, armor: 3, parts: [], ready: false, groundChecked: gh !== null,
      };
    }

    /* 100 miles out the terrain tiles are not streamed in yet, so the target is
       checked again on the way in: if it landed in water, move it to the
       nearest dry ground and re-site the belt. */
    function verifyTargetGround() {
      var t = state.target;
      if (!t || !t.alive || t.groundChecked) return;
      var h = groundMaybe(t.lat, t.lon);
      if (h === null) return;
      t.groundChecked = true;
      if (h > 4) {
        if (Math.abs(h - (t.alt || 0)) > 1) { t.alt = h; t.ecef = ecef(t.lat, t.lon, h); buildTarget(); }
        return;
      }
      var viewer = getViewer();
      for (var r = 4000; r <= 60000; r += 4000) {
        for (var k = 0; k < 16; k++) {
          var a = destination(t.lat, t.lon, k * (Math.PI / 8), r);
          var hh = groundMaybe(a.lat, a.lon);
          if (hh !== null && hh > 6) {
            for (var i = 0; i < (t.parts || []).length; i++) {
              try { viewer.entities.remove(t.parts[i]); } catch (e) { /* already gone */ }
            }
            t.parts = [];
            t.lat = a.lat; t.lon = a.lon; t.alt = hh; t.ecef = ecef(a.lat, a.lon, hh);
            buildTarget();
            SAM.clear();
            SAM.build(t.lat, t.lon);
            if (state.phase === "INGRESS" || state.phase === "TARGET") Nav.set("TARGET", t.lat, t.lon, t.alt);
            callout("DARKSTAR: TARGET RELOCATED INLAND — CHECK YOUR TASKING", "friendly");
            flash("TARGET MOVED TO LAND");
            return;
          }
        }
      }
    }

    function localQuat(C, enu, headingRad, tiltRad) {
      var rz = C.Matrix3.fromRotationZ(-headingRad);
      var rx = C.Matrix3.fromRotationX(tiltRad || 0);
      var local = C.Matrix3.multiply(rz, rx, new C.Matrix3());
      var enuRot = (C.Matrix4.getMatrix3 || C.Matrix4.getRotation)(enu, new C.Matrix3());
      var world = C.Matrix3.multiply(enuRot, local, new C.Matrix3());
      return C.Quaternion.fromRotationMatrix(world);
    }

    /* The radar complex: a real installation on the ground, stationary. */
    function buildTarget() {
      var t = state.target;
      if (!t) return;
      var C = C3(), viewer = getViewer();
      if (!C || !viewer || !viewer.entities) return;
      for (var i = 0; i < (t.parts || []).length; i++) {
        try { viewer.entities.remove(t.parts[i]); } catch (e) { /* already gone */ }
      }
      t.parts = [];
      var lat = t.lat, lon = t.lon, base = t.alt || 0;
      var hdg = (state.heading || 0) + 180;
      var anchor = C.Cartesian3.fromDegrees(lon, lat, base);
      var enu = C.Transforms.eastNorthUpToFixedFrame(anchor);
      var concrete = "#8d8b80", steel = "#6a6f72", shed = "#7c7a6d", dish = "#b9bcae", dark = "#2b2f2c";
      function part(fwd, right, up, w, l, h, color, tilt) {
        var at = destination(lat, lon, hdg * D2R, fwd);
        var at2 = destination(at.lat, at.lon, (hdg + 90) * D2R, right);
        try {
          var e = viewer.entities.add({
            position: C.Cartesian3.fromDegrees(at2.lon, at2.lat, base + up),
            orientation: localQuat(C, enu, hdg * D2R, tilt || 0),
            box: {
              dimensions: new C.Cartesian3(w, l, h),
              material: C.Color.fromCssColorString(color),
              outline: false,
            },
          });
          t.parts.push(e);
        } catch (err) { /* skip part */ }
      }
      part(0, 0, 0.3, 46, 34, 0.6, concrete);
      part(-8, 6, 2.1, 7, 11, 3.6, shed);
      part(-8, 6, 4.1, 7.6, 11.6, 0.3, "#5f5e55");
      part(-4, -9, 1.6, 4, 6, 2.6, shed);
      part(0, 0, 6.4, 0.7, 0.7, 12, steel);
      part(0, 0, 12.4, 8, 8, 0.5, steel);
      part(0, 0, 13.6, 2.4, 2.4, 2, "#565b5e");
      part(0, 0, 15.8, 1.2, 1.2, 2.6, dish);
      part(14, 0, 9.5, 0.6, 0.6, 18, steel);
      part(14, 0, 18.6, 3.2, 0.25, 0.25, steel);
      part(14, 1.4, 18.6, 0.25, 3.2, 0.25, steel);
      part(-16, -15, 1.1, 3.6, 1.2, 2.2, "#6f6a5c");
      part(3, 4, 1.1, 2.2, 2.2, 1.8, dark);
      t.ready = true;
    }

    function spawnWingmen() {
      if (state.wingman) return;
      for (var i = 0; i < CONFIG.maxWingmen; i++) AIR.spawnWingman(305);
      callout("VIPER 2 AND 3 AIRBORNE — ONE THOUSAND FEET ABOVE YOU", "friendly");
    }

    function boomPoint() {
      var t = state.tanker;
      if (!t || !t.alive) return null;
      var fwd = headingVec(t.lla.lat, t.lla.lon, t.tankHdg);
      var up = unit(t.pos);
      var p = add(add(t.pos, mul(fwd, -34)), mul(up, -6));
      var l = toLla(p);
      return { lat: l.lat, lon: l.lon, alt: l.alt };
    }

    function spawnTankerAt(brgRad, distM, alt, hdgDeg, speed) {
      var at = destination(state.plla.lat, state.plla.lon, brgRad, distM);
      var safeAlt = Math.max(alt, safeGround(null, at.lat, at.lon) + 1500);
      var spd = speed || 175;
      AIR.spawnTanker(at.lat, at.lon, safeAlt, hdgDeg, spd);
      state.atTanker = false;
      state.tankerT = 0;
      state.tankerCalled = state.simTime;
      callout("SHELL 71: STEER " + pad3((brgRad * R2D + 360) % 360) + ", " + nm(distM) + " MILES, " + Math.round(spd * KT) + " KNOTS, " + Math.round((safeAlt * FT) / 500) * 500 + " FEET.", "friendly");
    }

    function refuel(dt) {
      var boom = boomPoint();
      if (!boom || !state.ppos) return false;
      var d = dist(state.ppos, ecef(boom.lat, boom.lon, boom.alt));
      var spd = len(state.pvel || { x: 0, y: 0, z: 0 });
      var want = state.tanker ? state.tanker.speed : 175;
      if (d < 170 && Math.abs(spd - want) < 60) {
        state.fuel = clamp(state.fuel + 0.05 * dt, 0, 1);
        state.atTanker = true;
        state.tankerT += dt;
        if (state.tankerT > 1 && state.simTime - (state.refuelSay || -99) > 4) {
          state.refuelSay = state.simTime;
          flash("REFUELLING — " + Math.round(state.fuel * 100) + "%");
        }
        return state.fuel > 0.99 && state.tankerT > 2;
      }
      /* breaking away clean after a top-up clears the tanker for the push */
      return state.atTanker && d > 1600 && state.fuel > 0.9;
    }

    function callBandits(n, km, offsetDeg) {
      var brg = (((state.heading || 0) + (offsetDeg || 0)) % 360 + 360) % 360;
      AIR.spawnBandits(n, km * 1000, brg);
    }

    function strikeTarget(dmg) {
      var t = state.target;
      if (!t || !t.alive) return;
      t.hp -= dmg;
      if (t.hp > 0) {
        flash("HIT — RADAR COMPLEX · " + t.hp + "/" + t.armor);
        SFX.explosion(0.5);
        return;
      }
      strikeHit();
    }

    function strikeHit() {
      var t = state.target;
      if (!t || !t.alive) return;
      t.alive = false;
      for (var i = 0; i < (t.parts || []).length; i++) {
        try { t.parts[i].show = false; } catch (e) { /* already gone */ }
      }
      burst(add(t.ecef, { x: 0, y: 0, z: 8 }), 3.4);
      state.columns.push({ ecef: t.ecef, next: 0 });
      state.columns.push({ ecef: add(t.ecef, { x: 8, y: 4, z: 2 }), next: 0 });
      SFX.siteDown();
      flash("TARGET DESTROYED — RADAR COMPLEX");
      callout("DARKSTAR: GOOD HIT. EGRESS HEADING PASSED.", "friendly");
      state.wave = 4;
      if (state.home) Nav.set("HOME", state.home.lat, state.home.lon, state.home.alt);
      setPhase("EGRESS");
      callBandits(2, 26, 160);
    }

    function fail(why) {
      if (state.phase !== "FAILED" && state.phase !== "COMPLETE") {
        setPhase("FAILED");
        callout("MISSION FAILED — " + why, "alert");
      }
    }

    function onKill(jet) {
      if (!jet || jet.friendly) return;
    }

    /* GeoFS puts the airframe back in the air on its own: pick the campaign
       back up at the phase the situation calls for instead of leaving it dead. */
    function recover() {
      if (!state.missionStarted) return;
      if (state.target && state.target.alive) {
        setPhase("INGRESS");
        Nav.set("TARGET", state.target.lat, state.target.lon, state.target.alt);
      } else if (state.home) {
        setPhase("RTB");
        Nav.set("HOME", state.home.lat, state.home.lon, state.home.alt);
      }
      callout("AIRFRAME RECOVERED — CAMPAIGN RESUMED", "info");
    }

    function start() {
      if (state.missionStarted) return;
      state.missionStarted = true;
      state.home = { lat: state.plla.lat, lon: state.plla.lon, alt: state.palt };
      state.fieldName = fieldName(state.plla.lat, state.plla.lon);
      state.fuel = 1;
      state.playerHp = CONFIG.playerHp;
      state.down = false;
      state.kills = 0;
      state.lifted = false;
      state.wave = 0;
      state.egressTank = false;
      state.atTanker = false;
      state.tankerT = 0;
      placeTarget();
      SAM.build(state.target.lat, state.target.lon);
      Ops.beginSortie();
      setPhase("TAKEOFF");
      callout("IRON VEIL — DEPARTING " + state.fieldName + ". TARGET COMPLEX " + Math.round(CONFIG.targetRange / 1852) + " MILES OUT.", "info");
    }

    function phases(dt) {
      var p = state.phase, ppos = state.ppos;
      if (!ppos || !state.target || !state.home) return;
      var plla = state.plla;
      var total = bearingRange(state.home.lat, state.home.lon, state.target.lat, state.target.lon).d || CONFIG.targetRange;
      var toTarget = bearingRange(plla.lat, plla.lon, state.target.lat, state.target.lon).d;
      var prog = clamp((total - toTarget) / total, 0, 1);
      var spd = len(state.pvel || { x: 0, y: 0, z: 0 });
      var agl = state.palt - ground(plla.lat, plla.lon);
      var toHome = bearingRange(plla.lat, plla.lon, state.home.lat, state.home.lon).d;

      if (p === "TAKEOFF") {
        if (!state.lifted && agl > 10 && spd > 30) {
          state.lifted = true;
          spawnWingmen();
          setPhase("OUTBOUND");
          Nav.set("TARGET", state.target.lat, state.target.lon, state.target.alt);
        }
      } else if (p === "OUTBOUND") {
        if (prog > 0.33) {
          var brg = bearingRange(plla.lat, plla.lon, state.target.lat, state.target.lon).brg;
          /* the tanker's track is laid off to the side of the target bearing and
             runs across it, so the refuelling leg carries you away from the belt
             instead of into it */
          spawnTankerAt(brg + 0.4, 13000, state.palt + 300, (brg * R2D + 68 + 360) % 360, 175);
          Nav.setDyn("TANKER", boomPoint);
          setPhase("TANKER_OUT");
        }
      } else if (p === "TANKER_OUT") {
        if (refuel(dt) || state.phaseT > 240) {
          /* the tanker stays on station and circles while the fight is on */
          AIR.tankerOrbit();
          state.wave = 1;
          setPhase("BANDITS");
          callBandits(2, 32, 3);
        }
      } else if (p === "BANDITS") {
        if (!AIR.anyBanditAlive()) {
          setPhase("INGRESS");
          Nav.set("TARGET", state.target.lat, state.target.lon, state.target.alt);
          var b2 = bearingRange(plla.lat, plla.lon, state.target.lat, state.target.lon);
          callout("DARKSTAR: PICTURE CLEAR. STEER " + pad3((b2.brg * R2D + 360) % 360) + ", TARGET " + nm(b2.d) + " MILES.", "info");
        }
      } else if (p === "INGRESS") {
        if (toTarget < 40000) verifyTargetGround();
        if (toTarget < 30000) setPhase("TARGET");
      } else if (p === "TARGET") {
        /* the strike itself moves the campaign on */
      } else if (p === "EGRESS") {
        var toHome = bearingRange(plla.lat, plla.lon, state.home.lat, state.home.lon).d;
        if (!state.egressTank && state.phaseT > 15 && toHome > total * 0.5) {
          state.egressTank = true;
          var hb = bearingRange(plla.lat, plla.lon, state.home.lat, state.home.lon).brg;
          if (state.tanker && state.tanker.alive) {
            /* the same tanker leaves its orbit for one straight leg home as
               soon as you are close enough to join up on the boom */
            var back = bearingRange(state.tanker.lla.lat, state.tanker.lla.lon, state.home.lat, state.home.lon).brg;
            AIR.tankerRendezvous((back * R2D + 360) % 360);
          } else {
            spawnTankerAt(hb, 15000, state.palt + 300, (hb * R2D + 360) % 360);
          }
          Nav.setDyn("TANKER", boomPoint);
          setPhase("TANKER_IN");
        }
      } else if (p === "TANKER_IN") {
        if (refuel(dt) || state.phaseT > 150) {
          setPhase("RTB");
          Nav.set("HOME", state.home.lat, state.home.lon, state.home.alt);
        }
      } else if (p === "RTB") {
        var toH = bearingRange(plla.lat, plla.lon, state.home.lat, state.home.lon).d;
        if (toH < 4000 && agl < 45 && spd < 45) {
          setPhase("COMPLETE");
          callout("IRON VEIL: MISSION COMPLETE. GOOD WORK.", "friendly");
        }
      }
    }

    function update(dt) {
      if (state.active === false) return;
      if (!state.missionStarted) {
        if (!state.ppos || !state.plla) return;
        var agl = state.palt - ground(state.plla.lat, state.plla.lon);
        var spd = len(state.pvel || { x: 0, y: 0, z: 0 });
        if (agl < 25 && spd < 35) {
          /* a sortie starts with a briefing, not with the throttle */
          if (!Ops.isBriefed()) Ops.openBrief();
          else start();
        }
        return;
      }
      state.phaseT += dt;
      if (!state.down) {
        var v = len(state.pvel || { x: 0, y: 0, z: 0 });
        state.fuel = clamp(state.fuel - CONFIG.fuelRate * (0.6 + v / 500) * dt, 0, 1);
      }
      Ops.tick(dt);
      phases(dt);
    }

    function reset(silent) {
      state.missionStarted = false;
      Ops.onReset();
      state.phase = "GROUND";
      state.phaseT = 0;
      state.target = null;
      state.home = null;
      state.fuel = 1;
      state.kills = 0;
      state.lifted = false;
      state.wave = 0;
      state.egressTank = false;
      state.atTanker = false;
      state.tankerT = 0;
      state.playerHp = CONFIG.playerHp;
      state.down = false;
      state.downAt = 0;
      state.hitUntil = 0;
      state.comms = [];
      SAM.clear();
      AIR.reset();
      Nav.clear();
      for (var i = state.sead.length - 1; i >= 0; i--) dropBody(state.sead[i]);
      for (var j = state.aim9.length - 1; j >= 0; j--) dropBody(state.aim9[j]);
      for (var k = state.bombs.length - 1; k >= 0; k--) dropBody(state.bombs[k]);
      state.sead = []; state.aim9 = []; state.bombs = []; state.bullets = [];
      state.flares = []; state.chaff = []; state.smoke = []; state.bursts = []; state.columns = []; state.fires = []; state.fx = [];
      state.missiles = [];
      state.flareQueue = 0; state.chaffQueue = 0; state.rocketQueue = 0;
      state.aim9Target = null; state.aim9LockT = 0;
      state.weapon = "AIM9";
      state.aim9Left = CONFIG.playerAim9;
      state.rocketsLeft = CONFIG.playerRockets;
      state.bombsLeft = CONFIG.playerBombs;
      state.flaresLeft = CONFIG.playerFlares;
      state.chaffLeft = CONFIG.playerChaff;
      state.gunHeld = false;
      state.shake.until = 0; state.shake.amp = 0;
      state.prevPos = null; state.prevT = 0; state.prevPvel = null;
      GUNSIGHT.reset();
      SFX.gunStop();
      SFX.warn(0);
      AURAL.reset();
      if (!silent) flash("MISSION RESET — SPAWN ON THE GROUND TO BEGIN");
      setPhase("GROUND");
    }

    return {
      start: start, reset: reset, update: update, fail: fail, onKill: onKill, recover: recover,
      strikeHit: strikeHit, strikeTarget: strikeTarget, buildTarget: buildTarget,
      objective: objective, phase: function () { return state.phase; },
      spawnTankerAt: spawnTankerAt, boomPoint: boomPoint,
    };
  })();


/* ================= PART D: operations board, logbook, radio voice ================= */

  /* Friendly voices go out over the radio; bandit transmissions stay text on
     the comms log only, so the fight reads the way it sounds. */
  var Radio = (function () {
    var synth = window.speechSynthesis || null;
    var voices = [], chosen = {}, lastSay = 0, lastText = "", muted = false;

    function refresh() {
      if (!synth) return;
      try { voices = synth.getVoices() || []; } catch (e) { voices = []; }
    }
    if (synth) {
      refresh();
      try { synth.addEventListener("voiceschanged", refresh); } catch (e) { /* older engines */ }
    }

    function speakerOf(text) {
      var m = /^([A-Z0-9 ]{2,14}?):/.exec(text);
      return m ? m[1].trim() : "IRON VEIL";
    }
    function hash(name) {
      var h = 0;
      for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 997;
      return h;
    }
    function pitchFor(name) {
      if (/DARKSTAR/.test(name)) return 1.22;
      return 0.8 + (hash(name) % 6) * 0.07;
    }
    function clean(text) {
      return text.replace(/^[A-Z0-9 ]{2,14}?:\s*/, "").replace(/[·—]/g, ",").replace(/\s+/g, " ").trim();
    }
    function say(text, tone) {
      if (muted || !synth || !text) return;
      if (/^F-16\s*\d+\s*:/i.test(text)) return;
      var now = performance.now();
      if (text === lastText && now - lastSay < 900) return;
      lastSay = now; lastText = text;
      try {
        if (synth.pending && tone !== "alert") return;
        if (tone === "alert" && synth.speaking) synth.cancel();
        var name = speakerOf(text);
        var u = new SpeechSynthesisUtterance(clean(text));
        u.lang = "en-US";
        u.rate = Ops.settings().rate;
        u.pitch = pitchFor(name);
        u.volume = 0.95;
        var pick = chosen[name];
        if (pick === undefined) {
          var en = voices.filter(function (v) { return /^en/i.test(v.lang || ""); });
          pick = en.length ? en[hash(name) % en.length] : (voices[0] || null);
          chosen[name] = pick;
        }
        if (pick) u.voice = pick;
        synth.speak(u);
      } catch (e) { /* speech engine unavailable */ }
    }
    return {
      say: say, refresh: refresh,
      setMuted: function (v) { muted = v; if (v && synth) { try { synth.cancel(); } catch (e) { /* nothing playing */ } } },
    };
  })();

  /* Persistent squadron state: pilot logbook, airframe records, maintenance,
     story flags. Everything lives in localStorage so the campaign carries on
     between sessions. */
  var Ops = (function () {
    var KEY = "iv-ops-v1";
    var data = null, overlay = null, open = null, briefed = false, pendingFinish = null, closedAt = 0;

    var CHARACTERS = [
      { name: "DARKSTAR", role: "AWACS — Capt. Ines Moreau" },
      { name: "NAVY 2", role: "Lt. Mara Voss — Hornet 168-402" },
      { name: "NAVY 3", role: "Lt. Cmdr. Dean Okafor — Hornet 168-417" },
      { name: "SHELL 71", role: "Maj. Ken Aldridge — KC-10 87-0123" },
      { name: "CREW CHIEF", role: "Sgt. Ray Hollis — line maintenance" },
    ];

    function fresh() {
      return {
        pilot: { callsign: "VIPER 1", hours: 0, sorties: 0, kills: 0, landings: 0 },
        log: [], sortieNo: 1, settings: { voice: true, rate: 1.05 },
        story: { chapter: 1, flags: {} },
        fleet: [
          { tail: "168-401", type: "F/A-18C Hornet", status: "READY", hours: 412.6, notes: [] },
          { tail: "168-402", type: "F/A-18C Hornet", status: "READY", hours: 388.2, notes: [] },
          { tail: "168-417", type: "F/A-18C Hornet", status: "READY", hours: 505.9, notes: [] },
          { tail: "168-404", type: "F/A-18C Hornet", status: "SPARE", hours: 201.4, notes: [] },
          { tail: "87-0123", type: "KC-10A Extender", status: "READY", hours: 9210.0, notes: [] },
        ],
      };
    }

    function load() {
      try {
        var raw = window.localStorage.getItem(KEY);
        data = raw ? JSON.parse(raw) : null;
      } catch (e) { data = null; }
      if (!data || !data.pilot) data = fresh();
      if (!data.fleet) data.fleet = fresh().fleet;
      if (!data.settings) data.settings = { voice: true, rate: 1.05 };
      if (!data.story) data.story = { chapter: 1, flags: {} };
      if (!data.sortieNo) data.sortieNo = (data.log ? data.log.length : 0) + 1;
      Radio.setMuted(!data.settings.voice);
    }
    function save() {
      try { window.localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* storage blocked */ }
    }
    function dateStr() {
      var d = new Date();
      var m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      return m[d.getMonth()] + " " + d.getDate();
    }

    /* The next serviceable Hornet, preferring one that is not in maintenance. */
    function assignJet() {
      var hornets = data.fleet.filter(function (a) { return /F\/A-18/.test(a.type); });
      for (var i = 0; i < hornets.length; i++) if (hornets[i].status === "READY") return hornets[i];
      if (hornets.length) { hornets[0].status = "READY"; return hornets[0]; }
      return { tail: "168-401", type: "F/A-18C Hornet", status: "READY", hours: 0, notes: [] };
    }

    function nextTasking() {
      var f = data.story.flags || {};
      if (f.lastOutcome && /PARTIAL/.test(f.lastOutcome)) return "DARKSTAR: the complex is still radiating. Squadron wants it finished — same tasking, same corridor, and the belt has not been thinned.";
      if (f.lastOutcome && /ABORT/.test(f.lastOutcome)) return "DARKSTAR: you turned back last time. The complex is still up and the window is closing. This one counts.";
      if (f.lastOutcome && /FAILED/.test(f.lastOutcome)) return "DARKSTAR: we lost the last jet on that corridor. A spare airframe is on the line and the tasking is unchanged.";
      return "DARKSTAR: the radar complex sits 100 miles out, IR SAM belt around it and an F-16 CAP in the corridor. Package: two Hornets on your wing, Shell 71 on the line, and me on your frequency.";
    }

    function beginSortie() {
      var jet = assignJet();
      state.tail = jet.tail;
      state.telemetry = {
        startedAt: Date.now(), clock: 0, distance: 0, maxSpeed: 0, maxG: 0, hits: 0,
        events: [], tail: jet.tail, sortie: data.sortieNo, jet: jet,
      };
      pendingFinish = null;
      event("ENGINE START — " + (state.fieldName || "HOME FIELD"));
    }

    function tick(dt) {
      var t = state.telemetry;
      if (!t || !state.ppos) return;
      var spd = len(state.pvel || { x: 0, y: 0, z: 0 });
      if (!state.down && spd > 20) { t.clock += dt; t.distance += spd * dt; }
      if (spd > t.maxSpeed) t.maxSpeed = spd;
      if ((state.pG || 0) > t.maxG) t.maxG = state.pG;
      t.hits = Math.max(0, CONFIG.playerHp - state.playerHp);
    }

    function event(text) {
      var t = state.telemetry;
      if (!t) return;
      t.events.push({ at: Math.round(t.clock), text: text });
      if (t.events.length > 70) t.events.shift();
    }

    function phase(p) {
      if (p === "TAKEOFF" && state.telemetry) state.telemetry.clock = 0;
      if (p !== "GROUND") event("PHASE " + p);
      if (p === "COMPLETE" || p === "FAILED") finish(p);
    }

    function finish(p) {
      if (pendingFinish) return;
      var t = state.telemetry;
      if (!t) return;
      var outcome = p === "COMPLETE" ? "MISSION COMPLETE"
        : (state.target && !state.target.alive) ? "PARTIAL — TARGET DOWN, JET NOT RECOVERED"
          : state.kills > 0 ? "PARTIAL — BANDITS SPLASHED, TASKING INCOMPLETE"
            : "ABORTED — RETURNED TO BASE";
      var minutes = t.clock / 60;
      data.pilot.sorties += 1;
      data.pilot.hours += minutes / 60;
      data.pilot.kills += state.kills;
      if (p === "COMPLETE") data.pilot.landings += 1;

      var jet = t.jet || data.fleet.filter(function (a) { return a.tail === t.tail; })[0];
      if (jet) {
        jet.hours = (jet.hours || 0) + minutes / 60;
        var dmg = t.hits / CONFIG.playerHp;
        if (dmg > 0.5) {
          jet.status = "MAINTENANCE";
          jet.notes.unshift({ date: dateStr(), text: "Battle damage " + Math.round(dmg * 100) + "% — structural inspection, sortie " + t.sortie });
        } else if (dmg > 0) {
          jet.notes.unshift({ date: dateStr(), text: "Minor damage patched, sortie " + t.sortie });
        } else {
          jet.status = "READY";
        }
      }
      data.log.unshift({
        date: dateStr(), sortie: t.sortie, tail: t.tail, outcome: outcome,
        minutes: Math.round(minutes), nm: Math.round(t.distance / 1852), kills: state.kills,
      });
      if (data.log.length > 40) data.log.length = 40;
      data.sortieNo += 1;
      data.story.flags.lastOutcome = outcome;
      data.story.chapter = Math.min(6, 1 + Math.floor(data.pilot.sorties / 3));
      save();
      pendingFinish = { outcome: outcome, t: t };
      show("debrief");
    }

    /* ------------------------------ interface --------------------- */
    function box(title, body, accent) {
      return '<div style="border:1px solid rgba(255,255,255,.1);border-radius:6px;background:rgba(255,255,255,.02);padding:10px 12px;margin-top:10px">' +
        '<div style="font-size:9px;letter-spacing:.2em;color:' + (accent || "#6f7d89") + ';margin-bottom:6px">' + title + '</div>' + body + '</div>';
    }
    function row(k, v) {
      return '<div style="display:flex;justify-content:space-between;gap:16px;padding:2px 0;font-size:11px"><span style="color:#7f8d99">' + k + '</span><span style="color:#dbe6ee">' + v + '</span></div>';
    }
    function btn(label, act, primary) {
      return '<button data-act="' + act + '" style="padding:9px 18px;border-radius:4px;cursor:pointer;font:10px ui-monospace,monospace;letter-spacing:.18em;' +
        (primary ? "border:1px solid #7dffb2;background:#7dffb2;color:#04140b;font-weight:600" : "border:1px solid rgba(255,255,255,.18);background:transparent;color:#b9c6d0") + '">' + label + '</button>';
    }

    function briefHTML() {
      var jet = assignJet();
      return '<div style="max-width:760px;width:100%;background:rgba(10,14,17,.97);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:22px 24px">' +
        '<div style="font-size:9px;letter-spacing:.3em;color:#7dffb2">OPERATION IRON VEIL · SORTIE ' + data.sortieNo + ' BRIEF</div>' +
        '<div style="font-size:22px;letter-spacing:.1em;margin-top:6px">DESTROY THE RADAR COMPLEX</div>' +
        '<div style="font-size:11px;color:#9fb0bd;margin-top:6px;line-height:1.6">' + nextTasking() + '</div>' +
        box("AIRCRAFT", row("Callsign", "VIPER 1") + row("Tail", jet.tail + " · " + jet.type) + row("Airframe hours", (jet.hours || 0).toFixed(1)) + row("Status", jet.status) + row("Weather", state.weather || "clear"), "#7dffb2") +
        box("PACKAGE", row("Wingmen", "NAVY 2 (168-402) · NAVY 3 (168-417)") + row("Tanker", "SHELL 71 · KC-10 87-0123") + row("AWACS", "DARKSTAR") + row("Target", "100 NM · radar complex") + row("Threats", "IR SAM belt · F-16 CAP"), "#7dffb2") +
        box("NOTES", '<div style="font-size:11px;color:#9fb0bd;line-height:1.6">Wingmen join one thousand feet above after takeoff. Shell 71 holds a straight leg for refuelling at one third of the way; refuel before you press on. Bandits are expected on the way in. Weapons free inside the target area.</div>') +
        '<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">' + btn("STAY ON THE GROUND", "close", false) + btn("ACCEPT & LAUNCH", "launch", true) + '</div>' +
        '</div>';
    }

    function debriefHTML() {
      var pf = pendingFinish;
      if (!pf) return "";
      var t = pf.t, tl = "";
      for (var i = 0; i < t.events.length; i++) {
        var e = t.events[i];
        var mm = Math.floor(e.at / 60), ss = e.at % 60;
        tl += '<div style="display:flex;gap:12px;font-size:10px;padding:1px 0"><span style="color:#6f7d89;width:44px">' +
          ("0" + mm).slice(-2) + ":" + ("0" + ss).slice(-2) + '</span><span style="color:#c9d5de">' + e.text + '</span></div>';
      }
      return '<div style="max-width:760px;width:100%;background:rgba(10,14,17,.97);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:22px 24px">' +
        '<div style="font-size:9px;letter-spacing:.3em;color:#7dffb2">SORTIE ' + t.sortie + ' · DEBRIEF</div>' +
        '<div style="font-size:22px;letter-spacing:.1em;margin-top:6px">' + pf.outcome + '</div>' +
        box("TELEMETRY", row("Tail", t.tail) + row("Flight time", Math.round(t.clock / 60) + " min") + row("Distance", Math.round(t.distance / 1852) + " NM") +
          row("Max speed", Math.round(t.maxSpeed * KT) + " kt") + row("Peak load", (t.maxG || 0).toFixed(1) + " G") + row("Splashes", String(state.kills)) +
          row("Damage taken", Math.round((t.hits / CONFIG.playerHp) * 100) + "%") + row("Fuel at recovery", Math.round(state.fuel * 100) + "%"), "#7dffb2") +
        box("EVENT TIMELINE", '<div style="max-height:150px;overflow:auto">' + (tl || "—") + '</div>') +
        box("LOGBOOK", '<div style="font-size:11px;color:#9fb0bd">Entry saved to the pilot logbook. Aircraft and squadron records updated.</div>') +
        '<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">' + btn("CLOSE", "close", true) + '</div></div>';
    }

    function boardHTML() {
      var log = "", fleet = "", chars = "", i;
      for (i = 0; i < data.log.length; i++) {
        var l = data.log[i];
        log += '<div style="display:flex;justify-content:space-between;gap:12px;font-size:10px;padding:2px 0;border-bottom:1px solid rgba(255,255,255,.05)">' +
          '<span style="color:#6f7d89">' + l.date + " · S" + l.sortie + " · " + l.tail + '</span>' +
          '<span style="color:#c9d5de;flex:1;text-align:right">' + l.outcome + " · " + l.minutes + " min · " + l.kills + ' kills</span></div>';
      }
      for (i = 0; i < data.fleet.length; i++) {
        var a = data.fleet[i];
        var col = a.status === "READY" ? "#7dffb2" : a.status === "MAINTENANCE" ? "#ff8a72" : "#c9b27a";
        fleet += '<div style="font-size:10px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.05)">' +
          '<div style="display:flex;justify-content:space-between"><span>' + a.tail + " · " + a.type + '</span><span style="color:' + col + '">' + a.status + '</span></div>' +
          (a.notes && a.notes[0] ? '<div style="color:#6f7d89;margin-top:2px">' + a.notes[0].date + " — " + a.notes[0].text + '</div>' : '') + '</div>';
      }
      for (i = 0; i < CHARACTERS.length; i++) {
        chars += '<div style="display:flex;justify-content:space-between;font-size:10px;padding:2px 0"><span style="color:#c9d5de">' +
          CHARACTERS[i].name + '</span><span style="color:#6f7d89">' + CHARACTERS[i].role + '</span></div>';
      }
      var s = data.settings;
      return '<div style="max-width:820px;width:100%;max-height:88vh;overflow:auto;background:rgba(10,14,17,.97);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:22px 24px">' +
        '<div style="font-size:9px;letter-spacing:.3em;color:#7dffb2">SQUADRON OPERATIONS</div>' +
        '<div style="font-size:20px;letter-spacing:.1em;margin-top:6px">IRON VEIL · ' + data.pilot.callsign + '</div>' +
        box("PILOT", row("Sorties", String(data.pilot.sorties)) + row("Flight hours", data.pilot.hours.toFixed(1)) + row("Splashes", String(data.pilot.kills)) + row("Landings", String(data.pilot.landings)), "#7dffb2") +
        box("SQUADRON", chars + '<div style="margin-top:8px">' + fleet + '</div>', "#7dffb2") +
        box("PILOT LOGBOOK", log || '<div style="font-size:11px;color:#6f7d89">No sorties logged yet.</div>', "#7dffb2") +
        box("RADIO & REALISM", row("Voice comms", s.voice ? "ON — friendly voices, bandits text only" : "OFF") + row("Speech rate", s.rate.toFixed(2)) +
          '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">' + btn(s.voice ? "MUTE VOICE" : "VOICE ON", "voice", false) +
          btn("SLOWER", "slower", false) + btn("FASTER", "faster", false) + btn("RESET PROGRESS", "reset", false) + '</div>', "#7dffb2") +
        '<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">' + btn("CLOSE", "close", true) + '</div></div>';
    }

    function ensure() {
      if (overlay) return overlay;
      overlay = document.createElement("div");
      overlay.id = "iv-ops";
      overlay.style.cssText = "position:fixed;inset:0;z-index:2147483002;display:none;align-items:center;justify-content:center;background:rgba(4,7,9,.82);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#dbe6ee;padding:24px;overflow:auto;user-select:none";
      overlay.addEventListener("click", onClick);
      document.body.appendChild(overlay);
      return overlay;
    }
    function show(mode) {
      var el = ensure();
      open = mode;
      el.innerHTML = mode === "brief" ? briefHTML() : mode === "debrief" ? debriefHTML() : boardHTML();
      el.style.display = "flex";
    }
    function hide() {
      if (overlay) overlay.style.display = "none";
      if (open === "brief") closedAt = Date.now();
      open = null;
    }
    function toggle() {
      SFX.unlock();
      if (open === "board") hide(); else show("board");
    }
    function onClick(e) {
      var b = e.target && e.target.closest ? e.target.closest("[data-act]") : null;
      if (!b) return;
      var act = b.getAttribute("data-act");
      if (act === "launch") { briefed = true; hide(); }
      else if (act === "close") hide();
      else if (act === "voice") { data.settings.voice = !data.settings.voice; Radio.setMuted(!data.settings.voice); save(); show("board"); }
      else if (act === "slower") { data.settings.rate = Math.max(0.75, +(data.settings.rate - 0.05).toFixed(2)); save(); show("board"); }
      else if (act === "faster") { data.settings.rate = Math.min(1.4, +(data.settings.rate + 0.05).toFixed(2)); save(); show("board"); }
      else if (act === "reset") {
        if (window.confirm("Reset all campaign progress, logbook and aircraft records?")) {
          data = fresh(); save(); Radio.setMuted(!data.settings.voice); show("board");
        }
      }
    }

    return {
      load: load, save: save,
      isBriefed: function () { return briefed; },
      openBrief: function () {
        if (open === "brief" || open === "debrief") return;
        /* dismissed briefs stay down for a few seconds instead of popping back */
        if (Date.now() - closedAt < 8000) return;
        show("brief");
      },
      toggle: toggle, close: hide,
      phase: phase, beginSortie: beginSortie, tick: tick, event: event, finish: finish,
      onReset: function () { briefed = false; pendingFinish = null; closedAt = 0; hide(); },
      settings: function () { return data.settings; },
      data: function () { return data; },
    };
  })();


/* ================= PART C: aural warnings, HUD, panel, keys, loop ================= */

  /* --------------------------- aural warnings --------------------- */
  /* The AN/ALR-67 set, as the Hornet flies it:
       - one 455 Hz tone (0.335 s) when a threat moves into the critical band,
       - the four-tone waterfall (550/520/490/470 Hz) for a new aircraft radar,
       - three rising tones for a new surface search radar,
       - a 455/555 Hz warble at 0.25 s per step while a bandit or SAM holds a lock,
       - the same warble at 0.1 s per step once a missile is on its way.
     Air and surface contacts repeat every ten seconds while they are alive. */
  var AURAL = (function () {
    var A = { seen: 0, bogeyAt: -9, tracked: false, surfSeen: 0, surfAt: -99 };

    function update(dt, now) {
      if (!state.ppos || state.down || state.paused) {
        if (A.tracked) { SFX.alert.silence(); A.tracked = false; }
        return;
      }

      /* a new aircraft radar: the waterfall; repeated every ten seconds */
      var alive = 0;
      for (var i = 0; i < state.bandits.length; i++) if (state.bandits[i].alive) alive += 1;
      if (alive > A.seen || (alive > 0 && now - A.bogeyAt > CONFIG.rwrRepeat)) {
        A.bogeyAt = now;
        SFX.alert.contact();
      }
      A.seen = alive;

      /* surface search radars: the rising tones, repeated every ten seconds */
      var surf = 0;
      for (var j = 0; j < state.sites.length; j++) {
        var s = state.sites[j];
        if (s.seeker === "RADAR" && s.alive !== false && dist(s.ecef, state.ppos) < CONFIG.rwrRange) surf += 1;
      }
      if (surf > A.surfSeen || (surf > 0 && now - A.surfAt > CONFIG.rwrRepeat)) {
        A.surfAt = now;
        SFX.alert.surface();
      }
      A.surfSeen = surf;

      /* a heater in the air at you: the fast warble */
      var missile = false;
      for (var m = 0; m < state.aim9.length; m++) {
        var mm = state.aim9[m];
        if (mm.owner !== "bandit" || mm.decoy) continue;
        missile = true;
        break;
      }
      if (!missile) {
        for (var k = 0; k < state.missiles.length; k++) {
          if (state.missiles[k].decoy) continue;
          missile = true;
          break;
        }
      }

      /* a bandit with its nose on you, or a SAM radar holding you: the slow warble */
      var tracked = false;
      if (!missile) {
        for (var b = 0; b < state.bandits.length; b++) {
          var jet = state.bandits[b];
          if (!jet.alive) continue;
          var to = sub(state.ppos, jet.pos);
          var d = len(to);
          if (d > 6500 || d < 220) continue;
          var nose = unit(jet.vel), los = mul(to, 1 / d);
          if (nose.x * los.x + nose.y * los.y + nose.z * los.z > 0.94) { tracked = true; break; }
        }
        if (!tracked) {
          for (var t = 0; t < state.sites.length; t++) {
            var site = state.sites[t];
            if (site.alive === false) continue;
            if (site.status === "TRACK" || site.status === "LAUNCH") { tracked = true; break; }
          }
        }
      }

      if (missile) {
        if (!A.tracked) SFX.alert.status();
        SFX.alert.missileStart();
      } else if (tracked) {
        if (!A.tracked) SFX.alert.status();
        SFX.alert.lockStart();
      } else if (A.tracked) {
        SFX.alert.silence();
      }
      A.tracked = missile || tracked;

      /* RWR launch beep: one tone that tightens as the nearest round closes */
      var closest = Infinity;
      for (var q = 0; q < state.missiles.length; q++) {
        var x = state.missiles[q];
        if (x.decoy) continue;
        var xd = dist(x.pos, state.ppos);
        if (xd < closest) closest = xd;
      }
      for (var r = 0; r < state.aim9.length; r++) {
        var a = state.aim9[r];
        if (a.owner !== "bandit" || a.decoy) continue;
        var ad = dist(a.pos, state.ppos);
        if (ad < closest) closest = ad;
      }
      if (closest > 12000) SFX.warn(0);
      else {
        var kk = Math.max(0, Math.min(1, closest / 12000));
        SFX.warn(70 + 880 * kk * kk);
      }
    }

    function reset() {
      A.seen = 0;
      A.tracked = false;
      A.bogeyAt = -9;
      A.surfSeen = 0;
      A.surfAt = -99;
      SFX.alert.silence();
      SFX.warn(0);
    }

    return { update: update, reset: reset };
  })();

  /* ------------------------------ RWR ----------------------------- */
  /* AN/ALR-67 as a picture: every emitter that can see you sits on the bearing
     it is coming from, relative to your nose. A square is a search radar, a
     ringed dot is a radar that has you locked, a pulsing diamond is a missile. */
  var RWR = (function () {
    var SIZE = 170, SPAN = 60000, GREEN = "126,255,170", AMBER = "255,190,80", RED = "255,84,64";

    function contacts() {
      var out = [];
      if (!state.ppos) return out;
      var i;
      for (i = 0; i < state.bandits.length; i++) {
        var b = state.bandits[i];
        if (!b.alive || !b.lla) continue;
        var to = sub(state.ppos, b.pos), d = len(to);
        if (d > SPAN * 1.5) continue;
        var los = mul(to, 1 / Math.max(1, d)), nose = unit(b.vel);
        out.push({ lat: b.lla.lat, lon: b.lla.lon, range: d, kind: "radar", lock: d < 6500 && (nose.x * los.x + nose.y * los.y + nose.z * los.z) > 0.94 });
      }
      for (i = 0; i < state.sites.length; i++) {
        var s = state.sites[i];
        if (s.alive === false) continue;
        var sd = dist(s.ecef, state.ppos);
        if (sd > SPAN * 1.5) continue;
        out.push({ lat: s.lat, lon: s.lon, range: sd, kind: "sam", lock: s.status === "TRACK" || s.status === "LAUNCH" });
      }
      for (i = 0; i < state.missiles.length; i++) {
        var m = state.missiles[i];
        if (m.decoy || !m.lla) continue;
        out.push({ lat: m.lla.lat, lon: m.lla.lon, range: dist(m.pos, state.ppos), kind: "missile", lock: true });
      }
      var list = state.aim9 || [];
      for (i = 0; i < list.length; i++) {
        var a = list[i];
        if (a.owner !== "bandit" || a.decoy || !a.lla) continue;
        out.push({ lat: a.lla.lat, lon: a.lla.lon, range: dist(a.pos, state.ppos), kind: "missile", lock: true });
      }
      return out;
    }

    function ring(ctx, cx, cy, r, colour, width) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = width || 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    function draw(ctx, w, h, now) {
      if (!state.ppos || state.paused) return;
      var list = contacts();
      var i;
      var launch = false, lock = false;
      for (i = 0; i < list.length; i++) {
        if (list[i].kind === "missile") launch = true;
        else if (list[i].lock) lock = true;
      }
      var colour = launch ? RED : (lock ? AMBER : GREEN);
      var size = SIZE;
      var x0 = w - size - 16;
      var y0 = h - size - 16;
      var cx = x0 + size / 2;
      var cy = y0 + size / 2;
      var rad = size / 2 - 11;
      var head = (state.heading || 0) * D2R;

      ctx.save();
      ctx.fillStyle = "rgba(4,7,10,0.9)";
      ctx.beginPath();
      ctx.arc(cx, cy, rad + 10, 0, Math.PI * 2);
      ctx.fill();
      ring(ctx, cx, cy, rad + 10, "rgba(" + colour + "," + (launch ? 0.85 : 0.5) + ")", 1.2);
      ring(ctx, cx, cy, rad, "rgba(" + colour + ",0.16)", 1);
      ring(ctx, cx, cy, rad * 0.55, "rgba(" + colour + ",0.12)", 1);
      ctx.strokeStyle = "rgba(" + colour + ",0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
      ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
      ctx.stroke();

      /* your nose, always up */
      ctx.fillStyle = "rgba(" + colour + ",0.9)";
      ctx.beginPath();
      ctx.moveTo(cx, cy - 5);
      ctx.lineTo(cx + 4, cy + 4);
      ctx.lineTo(cx, cy + 2);
      ctx.lineTo(cx - 4, cy + 4);
      ctx.closePath();
      ctx.fill();

      var p = state.plla;
      for (i = 0; i < list.length; i++) {
        var c = list[i];
        var br = bearingRange(p.lat, p.lon, c.lat, c.lon);
        var ang = br.brg - head;
        var rr = Math.max(rad * 0.24, Math.min(rad, rad * c.range / SPAN));
        var px = cx + Math.sin(ang) * rr;
        var py = cy - Math.cos(ang) * rr;
        var cCol = c.kind === "missile" ? RED : (c.lock ? AMBER : GREEN);

        /* the spike: the line from your aircraft out to the emitter */
        ctx.strokeStyle = "rgba(" + cCol + "," + (c.lock ? 0.75 : 0.4) + ")";
        ctx.lineWidth = c.lock ? 1.4 : 1;
        ctx.beginPath();
        ctx.moveTo(cx + Math.sin(ang) * rad * 0.1, cy - Math.cos(ang) * rad * 0.1);
        ctx.lineTo(px, py);
        ctx.stroke();

        ctx.fillStyle = "rgba(" + cCol + ",0.95)";
        if (c.kind === "missile") {
          var k = Math.sin(now * 10) > 0 ? 6.4 : 4.6;
          ctx.beginPath();
          ctx.moveTo(px, py - k);
          ctx.lineTo(px + k, py);
          ctx.lineTo(px, py + k);
          ctx.lineTo(px - k, py);
          ctx.closePath();
          ctx.fill();
        } else if (c.lock) {
          ctx.beginPath();
          ctx.arc(px, py, 3.4, 0, Math.PI * 2);
          ctx.fill();
          ring(ctx, px, py, 7.5, "rgba(" + cCol + ",0.8)", 1.1);
        } else {
          ctx.fillRect(px - 2.2, py - 2.2, 4.4, 4.4);
        }
      }

      ctx.font = "9px ui-monospace, monospace";
      ctx.fillStyle = "rgba(" + colour + ",0.6)";
      ctx.fillText("RWR · ALR-67", x0 + 2, y0 - 2);
      ctx.textAlign = "right";
      ctx.fillStyle = "rgba(" + colour + ",0.95)";
      ctx.fillText(launch ? "LAUNCH" : (lock ? "TRACK" : (list.length ? "SEARCH" : "STBY")), x0 + size - 2, y0 - 2);
      ctx.restore();
    }

    return { draw: draw, contacts: contacts };
  })();

  /* ------------------------------ HUD ----------------------------- */
  function camHeading() {
    var v = getViewer();
    try {
      var h = v && v.camera && v.camera.heading;
      if (typeof h === "number" && isFinite(h)) return -h;
    } catch (e) { /* fall through */ }
    return (state.heading || 0) * D2R;
  }

  function boresight(meters) {
    if (!state.ppos || !state.projector) return null;
    var lla = toLla(add(state.ppos, mul(aimDir(state.pvel), meters)));
    return projectLLA(lla.lat, lla.lon, lla.alt);
  }

  function navMarker(ctx, w, h) {
    var t = Nav.target();
    if (!t || !state.plla) return;
    var br = bearingRange(state.plla.lat, state.plla.lon, t.lat, t.lon);
    var label = Nav.name + "  " + nm(br.d) + " NM  " + pad3((br.brg * R2D + 360) % 360);
    var s = projectLLA(t.lat, t.lon, t.alt || 0);
    if (s) {
      ctx.save();
      ctx.strokeStyle = "#6effa8";
      ctx.fillStyle = "#6effa8";
      ctx.lineWidth = 1.6;
      ctx.strokeRect(s.x - 11, s.y - 11, 22, 22);
      ctx.beginPath();
      ctx.moveTo(s.x - 3, s.y); ctx.lineTo(s.x + 3, s.y);
      ctx.moveTo(s.x, s.y - 3); ctx.lineTo(s.x, s.y + 3);
      ctx.stroke();
      ctx.font = "10px ui-monospace, monospace";
      ctx.fillText(label, s.x + 16, s.y + 3);
      ctx.restore();
      return;
    }
    /* off screen: an arrow on a ring at the relative bearing from the nose */
    var ang = wrapPi(br.brg - camHeading());
    var cx = w / 2, cy = h / 2;
    var rx = Math.min(cx, cy) * 0.78, ry = Math.min(cx, cy) * 0.78;
    var x = cx + Math.sin(ang) * rx, y = cy - Math.cos(ang) * ry;
    ctx.save();
    ctx.strokeStyle = "#6effa8";
    ctx.fillStyle = "#6effa8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.sin(ang) * 12, y - Math.cos(ang) * 12);
    ctx.lineTo(x + Math.sin(ang + 2.4) * 10, y - Math.cos(ang + 2.4) * 10);
    ctx.lineTo(x + Math.sin(ang - 2.4) * 10, y - Math.cos(ang - 2.4) * 10);
    ctx.closePath();
    ctx.stroke();
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(pad3((br.brg * R2D + 360) % 360) + "  " + nm(br.d), x - 18, y + 26);
    ctx.restore();
  }

  function drawWorld(ctx, w, h) {
    var proj = state.projector;
    if (!proj) return;
    var i;

    navMarker(ctx, w, h);

    /* aircraft: bandits, wingmen, the tanker */
    var visibleJets = state.bandits.concat(AIR.wingmen());
    if (state.tanker) visibleJets.push(state.tanker);
    for (i = 0; i < visibleJets.length; i++) {
      var bd = visibleJets[i];
      if (!bd.alive) continue;
      var jp = proj.project(bd.lla.lat, bd.lla.lon, bd.lla.alt);
      if (!jp) continue;
      ctx.strokeStyle = bd.friendly ? "#7fe3b0" : "#ff5a3c";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(jp.x, jp.y - 6);
      ctx.lineTo(jp.x + 6, jp.y);
      ctx.lineTo(jp.x, jp.y + 6);
      ctx.lineTo(jp.x - 6, jp.y);
      ctx.closePath();
      ctx.stroke();
      if (state.ppos && dist(bd.pos, state.ppos) < 40000) {
        ctx.font = "10px ui-monospace, monospace";
        var jt = bd.label + (bd.stalled ? " · STALL" : "");
        var jw = ctx.measureText(jt).width;
        ctx.fillStyle = "rgba(10,13,17,0.8)";
        ctx.fillRect(jp.x - jw / 2 - 4, jp.y + 9, jw + 8, 14);
        ctx.fillStyle = bd.stalled ? "#ffb347" : bd.friendly ? "#7fe3b0" : "#ff8a72";
        ctx.textAlign = "center";
        ctx.fillText(jt, jp.x, jp.y + 19);
        ctx.textAlign = "left";
      }
    }

    /* SAM belt */
    for (i = 0; i < state.sites.length; i++) {
      var s = state.sites[i];
      if (s.alive === false) continue;
      var sc = proj.project(s.lat, s.lon, (s.alt || 0) + 4);
      if (!sc) continue;
      var hot = s.status === "TRACK" || s.status === "LAUNCH";
      var sd = state.ppos ? dist(s.ecef, state.ppos) : 0;
      ctx.save();
      ctx.strokeStyle = hot ? "#ff6a3d" : "#e0b24a";
      ctx.fillStyle = hot ? "#ff6a3d" : "#e0b24a";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sc.x, sc.y - 7);
      ctx.lineTo(sc.x + 7, sc.y);
      ctx.lineTo(sc.x, sc.y + 7);
      ctx.lineTo(sc.x - 7, sc.y);
      ctx.closePath();
      ctx.stroke();
      if (sd < 30000) {
        ctx.font = "10px ui-monospace, monospace";
        ctx.fillText(s.short + " " + (sd / 1000).toFixed(1) + "KM", sc.x + 11, sc.y + 3);
      }
      ctx.restore();
    }

    /* the radar complex */
    if (state.target && state.target.alive) {
      var tp = proj.project(state.target.lat, state.target.lon, (state.target.alt || 0) + 18);
      if (tp) {
        ctx.save();
        ctx.strokeStyle = "#ffbe4d";
        ctx.fillStyle = "#ffbe4d";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(tp.x, tp.y - 13);
        ctx.lineTo(tp.x + 13, tp.y);
        ctx.lineTo(tp.x, tp.y + 13);
        ctx.lineTo(tp.x - 13, tp.y);
        ctx.closePath();
        ctx.stroke();
        ctx.font = "10px ui-monospace, monospace";
        ctx.fillText("RADAR " + (state.ppos ? nm(dist(state.ppos, state.target.ecef)) + "NM" : ""), tp.x + 17, tp.y + 3);
        ctx.restore();
      }
    }

    /* canvas smoke is only the fallback; with the billboard layer up the puffs
       are depth-tested by Cesium */
    if (!WORLD.ready) {
      for (i = 0; i < state.smoke.length; i++) {
        var puf = state.smoke[i];
        var sp2 = proj.project(puf.lla.lat, puf.lla.lon, puf.lla.alt);
        if (!sp2) continue;
        var pk = puf.life / puf.ttl;
        var r = Math.max(1, Math.min(40, puf.size));
        drawPuff(ctx, puf.kind === "fire" ? fireSprite() : smokeSprite(), sp2.x, sp2.y, r, puf.alpha * Math.min(1, pk / 0.2));
      }
    }

    /* rounds and missiles */
    for (i = 0; i < state.sead.length; i++) {
      var rk = state.sead[i];
      var sp = proj.project(rk.lla.lat, rk.lla.lon, rk.lla.alt);
      if (!sp) continue;
      ctx.fillStyle = rk.owner === "bandit" ? "#ff8a72" : "#f6f2e6";
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (i = 0; i < state.aim9.length; i++) {
      var mm = state.aim9[i];
      var mp = proj.project(mm.lla.lat, mm.lla.lon, mm.lla.alt);
      if (!mp) continue;
      var hot9 = mm.owner === "bandit";
      ctx.strokeStyle = hot9 ? "#ff5a3c" : "#f6f2e6";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = hot9 ? "#ff8a72" : "#ffffff";
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (i = 0; i < state.missiles.length; i++) {
      var sm = state.missiles[i];
      var smp = proj.project(sm.lla.lat, sm.lla.lon, sm.lla.alt);
      if (!smp) continue;
      var mc = sm.decoy ? "#7fd7ff" : "#ff3b2f";
      ctx.fillStyle = mc;
      ctx.beginPath();
      ctx.arc(smp.x, smp.y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = mc;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(smp.x, smp.y, 7.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (i = 0; i < state.bombs.length; i++) {
      var bm = state.bombs[i];
      var bp0 = proj.project(bm.lla.lat, bm.lla.lon, bm.lla.alt);
      if (!bp0) continue;
      ctx.fillStyle = "#ffd166";
      ctx.fillRect(bp0.x - 2, bp0.y - 2, 4, 4);
    }
    for (i = 0; i < state.bullets.length; i++) {
      var bl = state.bullets[i];
      /* the 2D layer draws over the canopy, so a tracer still leaving the
         muzzle is kept out of the cockpit view instead of through it */
      if (state.ppos && dist(bl.pos, state.ppos) < 24) continue;
      var b1 = proj.project(bl.plla.lat, bl.plla.lon, bl.plla.alt);
      var b2 = proj.project(bl.lla.lat, bl.lla.lon, bl.lla.alt);
      if (!b1 || !b2) continue;
      ctx.strokeStyle = "rgba(255,224,130,0.95)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(b1.x, b1.y);
      ctx.lineTo(b2.x, b2.y);
      ctx.stroke();
    }
    for (i = 0; i < state.flares.length; i++) {
      var f = state.flares[i];
      var fp = proj.project(f.lla.lat, f.lla.lon, f.lla.alt);
      if (!fp) continue;
      var burn = Math.max(0.15, 1 - f.life / f.ttl);
      drawPuff(ctx, flareSprite(), fp.x, fp.y, 4.5 + 2.5 * burn, 0.75 * burn);
      ctx.fillStyle = "rgba(255,252,235," + (0.95 * burn).toFixed(2) + ")";
      ctx.beginPath();
      ctx.arc(fp.x, fp.y, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    for (i = 0; i < state.chaff.length; i++) {
      var cf = state.chaff[i];
      var cp = proj.project(cf.lla.lat, cf.lla.lon, cf.lla.alt);
      if (!cp) continue;
      var fade = Math.max(0, cf.life / cf.ttl);
      var spread = 2 + (1 - fade) * 7;
      drawPuff(ctx, chaffSprite(), cp.x, cp.y, spread, 0.13 * fade);
    }
    for (i = 0; i < state.bursts.length; i++) {
      var bb = state.bursts[i];
      var bpp = proj.project(bb.lla.lat, bb.lla.lon, bb.lla.alt);
      if (!bpp) continue;
      var k = 1 - bb.life / bb.ttl;
      ctx.beginPath();
      ctx.arc(bpp.x, bpp.y, 5 + k * 34, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,178,87," + Math.max(0, 0.6 - k * 0.8).toFixed(2) + ")";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    drawExplosions(ctx, proj);
  }

  function banditInRange() {
    if (!state.ppos) return false;
    for (var i = 0; i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (b.alive && dist(b.pos, state.ppos) < CONFIG.mgRange) return true;
    }
    return false;
  }

  function seekerReticle(ctx, w, h) {
    var locked = aim9Locked();
    var c = null, t = state.aim9Target;
    if (t && t.alive) c = projectLLA(t.lla.lat, t.lla.lon, t.lla.alt);
    if (!c) c = boresight(1500) || { x: w / 2, y: h * 0.46 };
    var r = locked ? 27 : 21;
    var colour = locked ? "rgba(160,255,200,0.95)" : "rgba(126,255,170,0.5)";
    ctx.save();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.3;
    if (!locked) ctx.setLineDash([5, 6]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(c.x - r - 7, c.y); ctx.lineTo(c.x - r - 1, c.y);
    ctx.moveTo(c.x + r + 1, c.y); ctx.lineTo(c.x + r + 7, c.y);
    ctx.moveTo(c.x, c.y - r - 7); ctx.lineTo(c.x, c.y - r - 1);
    ctx.moveTo(c.x, c.y + r + 1); ctx.lineTo(c.x, c.y + r + 7);
    ctx.stroke();
    ctx.fillStyle = colour;
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(locked ? "AIM-9 LOCK" : "AIM-9 SEARCH", c.x + r + 9, c.y + 3);
    ctx.restore();
  }

  function drawCcip(ctx) {
    var sol = ccipSolution();
    if (!sol) return;
    var s = projectLLA(sol.lat, sol.lon, sol.alt);
    if (!s) return;
    var r = 18;
    ctx.save();
    ctx.strokeStyle = "#ffd166";
    ctx.fillStyle = "#ffd166";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(s.x - r * 0.5, s.y); ctx.lineTo(s.x + r * 0.5, s.y);
    ctx.moveTo(s.x, s.y - r * 0.5); ctx.lineTo(s.x, s.y + r * 0.5);
    ctx.stroke();
    ctx.font = "10px ui-monospace, monospace";
    var txt = "CCIP " + sol.tof.toFixed(0) + "s";
    if (state.target && state.target.alive) txt += "  TGT " + Math.round(dist(sol.pos, state.target.ecef)) + "M";
    ctx.fillText(txt, s.x + r + 6, s.y + 3);
    ctx.restore();
  }

  function drawSight(ctx, w, h, now) {
    if (state.paused || !state.ppos) return;
    /* gun funnel: while the trigger is down or a bandit is inside gun range */
    if (state.gunHeld || banditInRange()) state.funnelUntil = now + 0.7;
    var alpha = Math.max(0, Math.min(1, ((state.funnelUntil || 0) - now) / 0.6));
    if (alpha > 0.02) GUNSIGHT.draw(ctx, alpha, w, h);

    if (state.down) return;
    if (state.weapon === "AIM9") seekerReticle(ctx, w, h);
    else if (state.weapon === "MK84") drawCcip(ctx);

    /* a missile in the air heading your way is worth shouting about */
    var inbound = null, kind = "FLARES";
    for (var i = 0; i < state.aim9.length; i++) {
      var m = state.aim9[i];
      if (m.owner !== "bandit" || m.decoy) continue;
      var r = dist(m.pos, state.ppos);
      if (r < 6500) { inbound = r; break; }
    }
    if (inbound === null) {
      for (var j = 0; j < state.missiles.length; j++) {
        var sm = state.missiles[j];
        if (sm.decoy) continue;
        var sd = dist(sm.pos, state.ppos);
        if (sd < 9000) { inbound = sd; kind = sm.seeker === "IR" ? "FLARES" : "CHAFF"; break; }
      }
    }
    if (inbound !== null && Math.sin(now * 9) > -0.25) {
      ctx.fillStyle = "rgba(255,132,96,0.95)";
      ctx.font = "bold 13px ui-monospace, monospace";
      ctx.fillText("MISSILE " + (inbound / 1000).toFixed(1) + " KM — " + kind, w / 2 - 112, h * 0.74);
    }
  }

  function drawFlash(ctx, w, h, now) {
    var text = "";
    if (now * 1000 < state.flashUntil) text = state.flashText;
    var danger = false;
    if (state.down && state.simTime - (state.downAt || 0) < 6) {
      text = "AIRCRAFT LOST — RESET TO FLY AGAIN";
      danger = true;
    } else if (state.simTime * 1000 < state.hitUntil) {
      text = "AIRCRAFT DESTROYED";
      danger = true;
    }
    if (!text) return;
    ctx.save();
    ctx.font = "600 13px ui-monospace, monospace";
    var tw = ctx.measureText(text).width;
    var bx = w / 2 - tw / 2 - 14;
    var by = h * 0.16;
    ctx.fillStyle = danger ? "rgba(40,8,6,0.9)" : "rgba(8,10,14,0.9)";
    ctx.fillRect(bx, by, tw + 28, 28);
    ctx.strokeStyle = danger ? "rgba(255,80,60,0.7)" : "rgba(224,178,74,0.6)";
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, tw + 27, 27);
    ctx.fillStyle = danger ? "#ff8a72" : "#e0b24a";
    ctx.fillText(text, bx + 14, by + 19);
    ctx.restore();
  }

  function buildOverlay() {
    if (!document.body) return null;
    var cv = document.getElementById("iv-overlay");
    if (!cv) {
      cv = document.createElement("canvas");
      cv.id = "iv-overlay";
      cv.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483000;pointer-events:none;display:block";
      document.body.appendChild(cv);
    }
    state.canvas = cv;
    return cv;
  }

  function render(now) {
    var cv = state.canvas;
    if (!cv) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = window.innerWidth;
    var h = window.innerHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    var ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (state.active !== false) {
      if (state.projector) drawWorld(ctx, w, h);
      drawSight(ctx, w, h, now);
      RWR.draw(ctx, w, h, now);
      drawFlash(ctx, w, h, now);
    }
  }

  /* ------------------------------ panel --------------------------- */
  var Panel = {
    root: null, els: {}, last: 0,
    init: function () {
      if (this.root || !document.body) return;
      var wrap = document.createElement("div");
      wrap.id = "iv-panel";
      wrap.style.cssText = "position:fixed;right:16px;top:84px;z-index:2147483001;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#e7edf2;user-select:none;font-size:11px;line-height:1.45;";
      var btn = "flex:1;padding:6px 0;border-radius:5px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:#cfdae2;font:10px ui-monospace,monospace;letter-spacing:.1em;cursor:pointer;";
      wrap.innerHTML =
        '<div style="width:266px;border-radius:8px;background:rgba(10,14,17,.92);border:1px solid rgba(255,255,255,.12);box-shadow:0 14px 40px rgba(0,0,0,.55);overflow:hidden">' +
        '<div id="iv-head" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.08);cursor:pointer">' +
        '<span id="iv-dot" style="width:6px;height:6px;border-radius:50%;background:#7dffb2;box-shadow:0 0 8px rgba(125,255,178,.8)"></span>' +
        '<span style="flex:1;font-size:10px;letter-spacing:.16em;font-weight:600;color:#cfdae2">IRON VEIL</span>' +
        '<span id="iv-phase" style="font-size:9px;letter-spacing:.14em;color:#7dffb2">GROUND</span>' +
        '<span id="iv-fold" style="font-size:13px;color:#7f8d99;padding:0 2px">-</span></div>' +
        '<div id="iv-body">' +
        '<div style="padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.07)"><div id="iv-obj" style="color:#b9c6d0;min-height:30px">Awaiting start.</div></div>' +
        '<div style="display:flex;gap:1px;background:rgba(255,255,255,.07)">' +
        '<div style="flex:1;background:#0b0f12;padding:6px 10px"><div style="font-size:9px;letter-spacing:.14em;color:#6f7d89">NAV</div><div id="iv-nav" style="font-size:15px;font-weight:600">---</div></div>' +
        '<div style="flex:1;background:#0b0f12;padding:6px 10px"><div style="font-size:9px;letter-spacing:.14em;color:#6f7d89">DIST</div><div id="iv-dist" style="font-size:15px;font-weight:600">--</div></div></div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:1px;background:rgba(255,255,255,.07)">' +
        '<div style="background:#0b0f12;padding:5px 10px"><div style="font-size:9px;letter-spacing:.14em;color:#6f7d89">FUEL</div><div id="iv-fuel">100%</div></div>' +
        '<div style="background:#0b0f12;padding:5px 10px"><div style="font-size:9px;letter-spacing:.14em;color:#6f7d89">DMG</div><div id="iv-dmg">0%</div></div>' +
        '<div style="background:#0b0f12;padding:5px 10px"><div style="font-size:9px;letter-spacing:.14em;color:#6f7d89">KILLS</div><div id="iv-kills">0</div></div></div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;padding:6px 10px;border-top:1px solid rgba(255,255,255,.07)">' +
        '<span style="font-size:9px;letter-spacing:.12em;color:#6f7d89">STATION</span><span id="iv-sta" style="font-weight:600;letter-spacing:.06em">AIM-9</span><span id="iv-lock" style="font-size:9px;letter-spacing:.12em;color:#6f7d89">NO LOCK</span></div>' +
        '<div style="padding:6px 10px;border-top:1px solid rgba(255,255,255,.07)"><div style="font-size:9px;letter-spacing:.14em;color:#6f7d89;margin-bottom:3px">COMMS</div><div id="iv-log" style="height:68px;overflow:hidden;color:#9fb0bd"></div></div>' +
        '<div style="display:flex;gap:6px;padding:8px 10px 6px;border-top:1px solid rgba(255,255,255,.07)">' +
        '<button id="iv-pause" style="' + btn + '">PAUSE</button>' +
        '<button id="iv-reset" style="' + btn + '">MISSION</button>' +
        '<button id="iv-hotas" style="' + btn + 'border-color:rgba(125,255,178,.35);background:rgba(125,255,178,.08);color:#7dffb2">HOTAS</button></div>' +
        '<div style="display:flex;gap:6px;padding:0 10px 8px">' +
        '<button id="iv-active" style="' + btn + '">STAND DOWN</button></div>' +
        '<div id="iv-hotasline" style="padding:0 10px 6px;font-size:9px;color:#5d6a75">TRIGGER - FIRE / F2 - STATION / B2 - FLARES</div>' +
        '<div style="padding:0 10px 8px;font-size:9px;color:#5d6a75">T GUN  L RELEASE  U STATION  . FLARES  , CHAFF  P PAUSE  I PANEL  H HOTAS  O OPS</div>' +
        '</div></div>';
      document.body.appendChild(wrap);
      this.root = wrap;
      var q = function (id) { return wrap.querySelector("#" + id); };
      this.els = {
        phase: q("iv-phase"), obj: q("iv-obj"), nav: q("iv-nav"), dist: q("iv-dist"),
        fuel: q("iv-fuel"), dmg: q("iv-dmg"), kills: q("iv-kills"), sta: q("iv-sta"),
        lock: q("iv-lock"), log: q("iv-log"), dot: q("iv-dot"), body: q("iv-body"),
        fold: q("iv-fold"), hotasline: q("iv-hotasline"), pause: q("iv-pause"),
        active: q("iv-active"),
      };
      q("iv-head").addEventListener("click", function () { Panel.toggle(); });
      q("iv-active").addEventListener("click", function (e) { e.stopPropagation(); setActive(state.active === false); });
      q("iv-pause").addEventListener("click", function (e) { e.stopPropagation(); Keys.togglePause(); });
      q("iv-reset").addEventListener("click", function (e) { e.stopPropagation(); SFX.unlock(); Campaign.reset(); });
      q("iv-hotas").addEventListener("click", function (e) { e.stopPropagation(); Hotas.begin(); });
      this.setOpen(true);
    },
    setOpen: function (open) {
      state.panelOpen = open;
      if (!this.els.body) return;
      this.els.body.style.display = open ? "block" : "none";
      this.els.fold.innerHTML = open ? "-" : "+";
    },
    toggle: function () { SFX.unlock(); this.setOpen(!state.panelOpen); },
    lastDiag: "",
    diag: function (text, bad) {
      if (bad && this.lastDiag !== text) { this.lastDiag = text; callout("ERR " + text, "alert"); }
    },
    update: function (now) {
      if (!this.root || !state.panelOpen) return;
      if (now - this.last < 0.12) return;
      this.last = now;
      var e = this.els;
      var off = state.active === false;
      e.phase.textContent = off ? "STANDBY" : state.phase;
      e.active.textContent = off ? "ENGAGE" : "STAND DOWN";
      e.active.style.borderColor = off ? "rgba(125,255,178,.5)" : "rgba(255,255,255,.12)";
      e.active.style.color = off ? "#7dffb2" : "#cfdae2";
      e.obj.textContent = Campaign.objective();
      var t = Nav.target();
      if (t && state.plla) {
        var br = bearingRange(state.plla.lat, state.plla.lon, t.lat, t.lon);
        e.nav.textContent = pad3((br.brg * R2D + 360) % 360) + "°";
        e.dist.textContent = nm(br.d);
      } else {
        e.nav.textContent = "---";
        e.dist.textContent = "--";
      }
      e.fuel.textContent = Math.round(state.fuel * 100) + "%";
      var dmg = Math.round((1 - Math.max(0, state.playerHp) / CONFIG.playerHp) * 100);
      e.dmg.textContent = dmg + "%";
      e.dmg.style.color = dmg > 60 ? "#ff6b78" : dmg > 25 ? "#ffbe4d" : "#e7edf2";
      e.kills.textContent = String(state.kills);
      e.sta.textContent = state.weapon === "AIM9" ? "AIM-9 ∞" : state.weapon === "MK84" ? "MK 84 ∞" : state.weapon === "GUN" ? "M61 GUN" : "ROCKETS ∞";
      e.sta.style.color = "#7dffb2";
      if (state.weapon === "AIM9") {
        e.lock.textContent = aim9Locked() ? "LOCK" : state.aim9Target ? "SEEK" : "NO LOCK";
        e.lock.style.color = aim9Locked() ? "#ff6b78" : state.aim9Target ? "#ffbe4d" : "#6f7d89";
      } else if (state.weapon === "MK84") {
        e.lock.textContent = "CCIP";
        e.lock.style.color = "#ffbe4d";
      } else if (state.weapon === "GUN") {
        e.lock.textContent = "EEGS";
        e.lock.style.color = "#7dffb2";
      } else {
        e.lock.textContent = "SALVO 4";
        e.lock.style.color = "#7dffb2";
      }
      e.dot.style.background = state.paused ? "#ffbe4d" : state.down ? "#ff3b4e" : "#7dffb2";
      e.pause.textContent = state.userPaused ? "RESUME" : "PAUSE";
      e.hotasline.textContent = "TRIGGER " + Hotas.map.trigger + " FIRE / F2 " + Hotas.map.weapon + " STATION / B2 " + Hotas.map.flare + " FLARES";
      var html = "";
      for (var i = state.comms.length - 1; i >= 0; i--) {
        var c = state.comms[i];
        var col = c.tone === "alert" ? "#ff8a72" : c.tone === "friendly" ? "#7fe3b0" : "#c9b27a";
        html += '<div style="color:' + col + ';margin-bottom:1px">' + c.text + "</div>";
      }
      if (e.log.getAttribute("data-sig") !== html) {
        e.log.setAttribute("data-sig", html);
        e.log.innerHTML = html;
      }
    },
  };

  /* Stand-down: hand the aircraft back to plain GeoFS. The campaign, every
     aircraft it added and the whole HUD are cleared until you re-engage. */
  function setActive(on) {
    state.active = !!on;
    Campaign.reset(true);
    state.comms = [];
    SFX.warn(0);
    SFX.gunStop();
    AURAL.reset();
    if (!on) {
      state.panelOpen = false;
      Panel.setOpen(false);
      Ops.close();
    } else {
      Panel.setOpen(true);
      flash("COMBAT SYSTEMS ARMED");
    }
  }

  /* --------------------------- keys and HOTAS --------------------- */
  var Keys = {
    bound: false,
    togglePause: function () {
      state.userPaused = !state.userPaused;
      if (state.userPaused) { state.gunHeld = false; SFX.gunStop(); }
      else SFX.unlock();
      flash(state.userPaused ? "PAUSED" : "RESUMED");
    },
    bind: function () {
      if (this.bound) return;
      this.bound = true;
      window.addEventListener("keydown", function (event) {
        if (event.repeat || event.metaKey || event.ctrlKey) return;
        var key = String(event.key || "").toLowerCase();
        if (event.target && /input|textarea|select/i.test(event.target.tagName || "")) return;
        SFX.unlock();
        /* stood down: only the panel and HOTAS keys stay live */
        if (state.active === false && key !== "p" && key !== "i" && key !== "h" && key !== "o") return;
        if (key === "t") { event.preventDefault(); state.gunHeld = true; }
        else if (key === "l" || key === " ") { event.preventDefault(); fireWeapon(); }
        else if (key === "u") {
          event.preventDefault();
          if (event.shiftKey) reloadWeapon();
          else cycleStation();
        }
        else if (key === "." || key === "q") { event.preventDefault(); dispenseFlares(); }
        else if (key === ",") { event.preventDefault(); dispenseChaff(); }
        else if (key === "p") { event.preventDefault(); Keys.togglePause(); }
        else if (key === "i") { event.preventDefault(); Panel.toggle(); }
        else if (key === "h") { event.preventDefault(); Hotas.begin(); }
        else if (key === "o") { event.preventDefault(); Ops.toggle(); }
        else if (key === "j") {
          event.preventDefault();
          state.armed = !state.armed;
          flash(state.armed ? "SAM NETWORK ARMED" : "SAM NETWORK DISARMED");
        }
      }, true);
      window.addEventListener("keyup", function (event) {
        var up = String(event.key || "").toLowerCase();
        if (up === "t") state.gunHeld = false;
      }, true);
      window.addEventListener("blur", function () { state.gunHeld = false; });
    },
  };

  /* Thrustmaster and anything else that reports as a pad:
       trigger = fires whatever station is selected,
       F2 = change station, B2 (next to F2) = countermeasures.
     Any pad can be re-learned from the panel in three presses. */
  var Hotas = {
    map: { trigger: 0, weapon: 1, flare: 2 },
    learn: null, down: {}, seen: {},
    load: function () {
      try {
        var s = window.localStorage.getItem("iv-hotas2");
        var m = s && JSON.parse(s);
        if (m && m.trigger !== undefined) this.map = m;
      } catch (e) { /* storage blocked */ }
    },
    save: function () { try { window.localStorage.setItem("iv-hotas2", JSON.stringify(this.map)); } catch (e) { /* storage blocked */ } },
    pick: function () {
      var l = navigator.getGamepads ? navigator.getGamepads() : null;
      for (var i = 0; l && i < l.length; i++) if (l[i] && l[i].connected) return l[i];
      return null;
    },
    begin: function () {
      SFX.unlock();
      if (this.learn) { this.learn = null; flash("HOTAS MAPPING CANCELLED"); return; }
      this.learn = "trigger";
      this.down = {};
      flash("HOTAS — PRESS YOUR TRIGGER");
    },
    tick: function () {
      var p = this.pick();
      if (!p) return;
      var i;
      if (this.learn) {
        for (i = 0; i < p.buttons.length; i++) {
          if (p.buttons[i].pressed && !this.down[i]) {
            this.map[this.learn] = i;
            this.down[i] = true;
            this.save();
            if (this.learn === "trigger") { this.learn = "weapon"; flash("HOTAS — TRIGGER " + i + " · NOW PRESS F2, CHANGE STATION"); }
            else if (this.learn === "weapon") { this.learn = "flare"; flash("HOTAS — F2 " + i + " · NOW PRESS B2, COUNTERMEASURES"); }
            else { this.learn = null; flash("HOTAS READY — " + String(p.id).slice(0, 28)); }
            return;
          }
        }
        for (i = 0; i < p.buttons.length; i++) if (!p.buttons[i].pressed) this.down[i] = false;
        return;
      }
      this.edge(this.map.trigger, "trigger", p);
      this.edge(this.map.weapon, "weapon", p);
      this.edge(this.map.flare, "flare", p);
    },
    edge: function (idx, key, p) {
      var b = p.buttons[idx];
      var on = !!(b && (b.pressed || b.value > 0.5));
      if (on === !!this.seen[key]) return;
      this.seen[key] = on;
      if (state.paused || state.active === false) return;
      SFX.unlock();
      if (key === "trigger") {
        /* the trigger shoots whatever station is selected; with the gun up it
           is held down like a real trigger */
        if (state.weapon === "GUN") state.gunHeld = on;
        else if (on) fireWeapon();
      }
      else if (on && key === "weapon") cycleStation();
      else if (on && key === "flare") dispenseFlares();
    },
  };

  /* --------------------------- simulation ------------------------- */
  /* Wingtip vapour on your own airframe: GeoFS does not hand out a g meter, so
     the pull is read from how hard the velocity vector is being bent. */
  function playerVapour(pvel, dt, now) {
    var before = state.prevPvel;
    state.prevPvel = pvel;
    if (!before || dt < 0.001 || state.down) return;
    if (len(pvel) < 90) return;
    var acc = mul(sub(pvel, before), 1 / dt);
    var vhat = unit(pvel);
    var along = acc.x * vhat.x + acc.y * vhat.y + acc.z * vhat.z;
    var pull = len(sub(acc, mul(vhat, along))) / 9.81;
    state.pG = state.pG == null ? pull : state.pG + (pull - state.pG) * 0.2;
    if (state.pG < 4.2 || now < (state.vapAt || 0)) return;
    state.vapAt = now + 0.014;
    var frame = playerWeaponFrame();
    var s = Math.min(1, (state.pG - 4.2) / 4);
    var drift = mul(pvel, 0.2);
    for (var i = 0; i < 2; i++) {
      var tip = add(add(frame.origin, mul(frame.right, i ? 4.8 : -4.8)), mul(frame.forward, -0.6));
      addSmoke(tip, 0.85 + s * 0.45, 0.32 + s * 0.2, 0.17 + 0.27 * s, "white", drift);
    }
    if (state.pG > 7 && Math.random() < 0.35) {
      addSmoke(add(frame.origin, mul(frame.up, 1.2)), 0.9, 0.3, 0.16, "white", drift);
    }
  }

  function update(dt, now) {
    var p = readPlayer();
    if (!p) return;

    var ppos = ecef(p.lat, p.lon, p.alt);
    var pvel = { x: 0, y: 0, z: 0 };
    var positionTime = performance.now() / 1000;
    if (state.prevPos && state.prevT) {
      var span = Math.max(0.001, positionTime - state.prevT);
      pvel = mul(sub(ppos, state.prevPos), 1 / span);
      /* a jump this big is a respawn teleport, not flight */
      if (len(pvel) > 1200) {
        pvel = { x: 0, y: 0, z: 0 };
        if (state.down) recoverAirframe();
      }
    }
    state.prevPos = ppos;
    state.prevT = positionTime;
    state.ppos = ppos;
    state.palt = p.alt;
    state.pvel = pvel;

    /* shot down, but the jet is flying again: recover instead of waiting */
    if (state.down && state.simTime - (state.downAt || 0) > 4) {
      var upv = unit(ppos);
      var climb = pvel.x * upv.x + pvel.y * upv.y + pvel.z * upv.z;
      if (len(pvel) > 45 && climb > -3 && p.alt - ground(p.lat, p.lon) > 40) recoverAirframe();
    }
    state.plla = { lat: p.lat, lon: p.lon };
    /* stood down: hand the aircraft back to plain GeoFS, nothing simulated */
    if (state.active === false) return;

    playerVapour(pvel, dt, now);

    var phi = p.lat * D2R, lam = p.lon * D2R;
    var north = -Math.sin(phi) * Math.cos(lam) * pvel.x - Math.sin(phi) * Math.sin(lam) * pvel.y + Math.cos(phi) * pvel.z;
    var east = -Math.sin(lam) * pvel.x + Math.cos(lam) * pvel.y;
    if (north || east) state.heading = Math.atan2(east, north) * R2D;
    /* parked or rolling: GeoFS's own heading is the only truth, so the target
       is placed off the runway heading rather than a stale zero */
    if (len(pvel) < 5) {
      try {
        var inst = window.geofs.aircraft.instance;
        var htr = inst && inst.htr;
        if (htr && isFinite(htr[0])) state.heading = ((htr[0] % 360) + 360) % 360;
      } catch (e) { /* keep the last heading */ }
    }

    state.weaponFrame = playerWeaponFrame();
    GUNSIGHT.update(now);

    if (state.gunHeld) {
      if (!state.gunAt) state.gunAt = now;
      if (now - state.gunAt > 0.5) state.gunAt = now;
      while (now >= state.gunAt) {
        state.gunAt += 60 / CONFIG.gunRpm;
        fireRound();
      }
    } else {
      state.gunAt = 0;
    }

    var grace = now * 1000 < state.hitUntil || state.down;
    var i;

    Campaign.update(dt);
    updateAim9Lock(dt);
    updateAim9(dt);
    updateFlares(dt);
    updateRockets(dt);
    updateBombs(dt);

    /* rockets */
    for (i = state.sead.length - 1; i >= 0; i--) {
      var rk = state.sead[i];
      var rkFrom = rk.pos;
      rk.life += dt;
      /* motor burn: a rocket leaves the rail slow and accelerates away */
      if (rk.burn > 0 && len(rk.vel) < 950) {
        rk.burn -= dt;
        rk.vel = add(rk.vel, mul(unit(rk.vel), 620 * dt));
      }
      rk.vel = add(rk.vel, mul(unit(rk.pos), -7 * dt));
      rk.pos = add(rk.pos, mul(rk.vel, dt));
      rk.lla = toLla(rk.pos);

      rk.smokeGap -= len(rk.vel) * dt;
      if (rk.smokeGap <= 0) {
        rk.smokeGap = CONFIG.rocketSmokeGap;
        addSmoke(rk.pos, 9, CONFIG.smokeLife, 0.5);
      }
      var sl = rk.trail[rk.trail.length - 1];
      if (!sl || dist(sl, rk.pos) > 60) {
        rk.trail.push({ lat: rk.lla.lat, lon: rk.lla.lon, alt: rk.lla.alt });
        if (rk.trail.length > 50) rk.trail.shift();
      }

      if (rk.owner === "bandit") {
        var rkWing = null;
        var wingListR = AIR.wingmen();
        for (var rw = 0; rw < wingListR.length; rw++) {
          if (wingListR[rw].alive && segDist(rkFrom, rk.pos, wingListR[rw].pos) < 25) { rkWing = wingListR[rw]; break; }
        }
        if (rkWing) { AIR.kill(rkWing); dropBody(rk); state.sead.splice(i, 1); continue; }
        if (!grace && state.ppos && segDist(rkFrom, rk.pos, state.ppos) < 45) {
          burst(rk.pos, 1.5);
          dropBody(rk);
          state.sead.splice(i, 1);
          playerHit();
          continue;
        }
      } else {
        var jetHit = null;
        for (var jb = 0; jb < state.bandits.length; jb++) {
          var bj = state.bandits[jb];
          if (bj.alive && segDist(rkFrom, rk.pos, bj.pos) < 60) { jetHit = bj; break; }
        }
        if (jetHit) { burst(rk.pos, 1.4); AIR.kill(jetHit); dropBody(rk); state.sead.splice(i, 1); continue; }
        var struck = null;
        for (var qi = 0; qi < state.sites.length; qi++) {
          var site = state.sites[qi];
          if (site.alive !== false && segDist(rkFrom, rk.pos, site.ecef) < 90) { struck = site; break; }
        }
        if (struck) { burst(rk.pos, 1.2); SAM.damageSite(struck, CONFIG.rocketDamage); dropBody(rk); state.sead.splice(i, 1); continue; }
        if (state.target && state.target.alive && segDist(rkFrom, rk.pos, state.target.ecef) < 95) {
          burst(rk.pos, 1.2);
          Campaign.strikeTarget(CONFIG.rocketDamage);
          dropBody(rk);
          state.sead.splice(i, 1);
          continue;
        }
      }
      if (rk.life > rk.ttl || rk.lla.alt < ground(rk.lla.lat, rk.lla.lon)) {
        if (rk.lla.alt < ground(rk.lla.lat, rk.lla.lon)) burst(rk.pos, 0.7);
        dropBody(rk);
        state.sead.splice(i, 1);
      }
    }

    /* bullets */
    for (i = state.bullets.length - 1; i >= 0; i--) {
      var bl = state.bullets[i];
      bl.plla = bl.lla;
      var bFrom = bl.pos;
      bl.vel = add(bl.vel, mul(unit(bl.pos), -9.8 * dt));
      bl.pos = add(bl.pos, mul(bl.vel, dt));
      bl.lla = toLla(bl.pos);
      bl.life -= dt;

      if (bl.owner === "bandit" || bl.owner === "ground") {
        if (bl.owner === "bandit") {
          var blWing = null;
          var wingListB = AIR.wingmen();
          for (var bw = 0; bw < wingListB.length; bw++) {
            if (wingListB[bw].alive && segDist(bFrom, bl.pos, wingListB[bw].pos) < 16) { blWing = wingListB[bw]; break; }
          }
          if (blWing) {
            var wq = gunHitQuality(bFrom, bl.pos, blWing.pos);
            AIR.hit(blWing, wq.dmg, wq.critical);
            state.bullets.splice(i, 1);
            continue;
          }
        }
        if (!grace && state.ppos && segDist(bFrom, bl.pos, state.ppos) < 16) {
          if (bl.owner === "ground") mgHit();
          else {
            var pq = gunHitQuality(bFrom, bl.pos, state.ppos);
            hitPlayer(pq.critical, pq.dmg);
          }
          state.bullets.splice(i, 1);
          continue;
        }
        if (bl.life <= 0 || bl.lla.alt < ground(bl.lla.lat, bl.lla.lon)) state.bullets.splice(i, 1);
        continue;
      }

      /* friendly rounds: SAM sites, the radar complex, bandits */
      var bStruck = null;
      for (var bi = 0; bi < state.sites.length; bi++) {
        var bs = state.sites[bi];
        if (bs.alive !== false && segDist(bFrom, bl.pos, bs.ecef) < 70) { bStruck = bs; break; }
      }
      if (bStruck) {
        SAM.damageSite(bStruck, 1);
        state.bullets.splice(i, 1);
        continue;
      }
      if (state.target && state.target.alive && segDist(bFrom, bl.pos, state.target.ecef) < 80) {
        Campaign.strikeTarget(1);
        state.bullets.splice(i, 1);
        continue;
      }
      var bJet = null;
      for (var bj2 = 0; bj2 < state.bandits.length; bj2++) {
        var bj3 = state.bandits[bj2];
        if (bj3.alive && segDist(bFrom, bl.pos, bj3.pos) < 45) { bJet = bj3; break; }
      }
      if (bJet) {
        var jq = gunHitQuality(bFrom, bl.pos, bJet.pos);
        AIR.hit(bJet, jq.dmg, jq.critical);
        state.bullets.splice(i, 1);
        continue;
      }
      if (bl.life <= 0 || bl.lla.alt < ground(bl.lla.lat, bl.lla.lon)) state.bullets.splice(i, 1);
    }

    /* smoke */
    for (i = state.smoke.length - 1; i >= 0; i--) {
      var puf = state.smoke[i];
      puf.life -= dt;
      puf.size += puf.grow * dt;
      /* vapour left in the air stays behind: it sheds speed and hangs while
         the aircraft flies out of it, which is what draws the trail */
      if (puf.vel) {
        puf.vel = mul(puf.vel, Math.exp(-4 * dt));
        puf.pos = add(puf.pos, mul(puf.vel, dt));
        puf.lla = toLla(puf.pos);
      }
      if (puf.life <= 0) state.smoke.splice(i, 1);
    }

    /* burning columns over wrecks and dead batteries: thick black smoke
       climbing high, with flame licking up from the base */
    for (i = 0; i < state.columns.length; i++) {
      var col = state.columns[i];
      col.next -= dt;
      if (col.next > 0) continue;
      col.next = 0.28;
      var ch = Math.random() * CONFIG.columnHeight;
      var cup = unit(col.ecef);
      addSmoke(add(col.ecef, mul(cup, ch)), 12 + ch * 0.42, 11, 0.62, "dark");
      if (ch < 6 && Math.random() < 0.5) addSmoke(add(col.ecef, mul(cup, 1.5 + Math.random() * 2.5)), 6.5, 0.5, 0.9, "fire");
    }

    /* scattered ground fires left by an explosion: a low flame on the ground
       with its own black column climbing off it, dying down over time */
    for (i = state.fires.length - 1; i >= 0; i--) {
      var gf = state.fires[i];
      gf.life -= dt;
      if (gf.life <= 0) { state.fires.splice(i, 1); continue; }
      gf.next -= dt;
      if (gf.next > 0) continue;
      gf.next = 0.19;
      var fk = Math.min(1, gf.life / 4);
      addSmoke(add(gf.ecef, { x: (Math.random() - 0.5) * 5, y: (Math.random() - 0.5) * 5, z: 0.8 + Math.random() * 1.6 }), gf.size * fk, 0.55, 0.9, "fire");
      if (Math.random() < 0.6) addSmoke(add(gf.ecef, mul(unit(gf.ecef), 2 + Math.random() * 6)), gf.size * 2.4, 9 + Math.random() * 4, 0.6 * fk, "dark");
    }

    for (i = state.bursts.length - 1; i >= 0; i--) {
      state.bursts[i].life -= dt;
      if (state.bursts[i].life <= 0) state.bursts.splice(i, 1);
    }
    for (i = state.fx.length - 1; i >= 0; i--) {
      state.fx[i].age += dt;
      if (state.fx[i].age >= state.fx[i].ttl) state.fx.splice(i, 1);
    }

    AIR.update(dt, now);
    SAM.update(dt, now);
    AURAL.update(dt, now);
  }

  /* ------------------------------- boot --------------------------- */
  var lastT = 0;

  /* Read GeoFS's pause flag, not lack of motion: parked aircraft are not paused. */
  function isPaused() {
    var g = window.geofs;
    if (g) {
      if (g.pause === true || g.pause === 1 || g.paused === true) return true;
      if (g.animation && g.animation.paused === true) return true;
      var v = g.animation && g.animation.values;
      if (v && v.paused === true) return true;
    }
    var btn = document.getElementById("geofs-pauseButton");
    if (btn && btn.className && /paused/.test(btn.className)) return true;
    return false;
  }

  function tick(ts) {
    var now = ts / 1000;
    var dt = lastT ? Math.min(0.05, now - lastT) : 0.016;
    lastT = now;
    try {
      state.paused = isPaused() || state.userPaused;
      if (state.paused) {
        state.prevPos = null;
        state.prevT = 0;
        state.prevPvel = null;
      } else {
        state.simTime += dt;
        update(dt, state.simTime);
      }
      if (!state.projector) state.projector = findProjector();
      if (!WORLD.ready) initWorldLayer();
      if (state.paused || !state.gunHeld) SFX.gunStop();
      syncBodies();
      syncSmoke();
      syncFlares();
      Hotas.tick();
      state.lastError = "";
    } catch (e) {
      if (String(e) !== state.lastError) {
        state.lastError = String(e);
        console.warn("[IV]", e);
      }
    }
    render(now);
    applyShake(now);
    Panel.update(now);
    if (state.lastError) Panel.diag("ERR: " + state.lastError.slice(0, 34), true);
    requestAnimationFrame(tick);
  }

  function boot() {
    buildOverlay();
    Panel.init();
    Keys.bind();
    Hotas.load();
    Ops.load();

    setInterval(function () {
      if (!document.getElementById("iv-overlay")) buildOverlay();
      if (!document.getElementById("iv-panel")) Panel.init();
      var found = findProjector();
      if (found && (!state.projector || state.projector.kind !== found.kind)) state.projector = found;
      if (!found && state.projector) state.projector = null;
      if (!WORLD.ready) initWorldLayer();
    }, 1500);

    window.ironVeil = {
      state: state,
      config: CONFIG,
      campaign: Campaign,
      sam: SAM,
      air: AIR,
      ops: Ops,
      setActive: setActive,
      reset: function () { Campaign.reset(); },
      diagnostics: function () {
        return {
          version: VERSION,
          geofsObject: !!window.geofs,
          cesium: !!C3(),
          projector: state.projector ? state.projector.kind : null,
          aircraft: readPlayer(),
          paused: state.paused,
          phase: state.phase,
          fuel: state.fuel,
          weather: state.weather,
          sites: state.sites.map(function (s) { return { short: s.short, status: s.status, alt: Math.round((s.alt || 0) * 10) / 10, alive: s.alive !== false }; }),
          target: state.target ? { alive: state.target.alive, hp: state.target.hp, alt: Math.round((state.target.alt || 0) * 10) / 10, parts: state.target.parts.length } : null,
          bandits: state.bandits.map(function (b) {
            return { label: b.label, phase: b.phase, knots: Math.round(b.speed * 1.944), g: Math.round((b.gLoad || 1) * 10) / 10, stalled: !!b.stalled, visual: b.modelState, error: b.modelError };
          }),
          wingmen: AIR.wingmen().map(function (w) { return { label: w.label, phase: w.phase, visual: w.modelState }; }),
          tanker: state.tanker ? { visual: state.tanker.modelState, alt: state.tanker.tankAlt } : null,
          burningAircraft: state.wrecks.length,
          bodies: state.sead.length + state.aim9.length + state.missiles.length,
          smoke: state.smoke.length,
          overlayMounted: !!document.getElementById("iv-overlay"),
          panelMounted: !!document.getElementById("iv-panel"),
          lastError: state.lastError,
        };
      },
    };

    console.log("[IV] Operation Iron Veil " + VERSION + " online — window.ironVeil.diagnostics() for a status dump");
    requestAnimationFrame(tick);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
