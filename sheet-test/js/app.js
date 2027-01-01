/* Montreal By Night (V5) - Interactive Character Sheet Builder App */
(function () {
  "use strict";

  const WORKSPACE_KEY = "mbn_v5_workspace_v3";
  const STORAGE_KEY = "mbn_v5_sheet_state_v2";
  const LEGACY_STORAGE_KEY = "mbn_v5_sheet_state_v1";
  const CC_GUIDE_KEY = "mbn_v5_cc_guide_on";
  const CC_SKILL_PRESET_KEY = "mbn_v5_cc_skill_preset";
  const IDB_NAME = "mbn_v5_sheet_db";
  const IDB_STORE = "tab_images";
  const IDB_VERSION = 1;

  let DATA = null;
  let STATE = null;
  let WORKSPACE = null; // { version: 3, activeId: string, tabs: [{ id, updatedAt, state }] }
  let sharedMode = false;
  let pendingCloseTabId = null;
  let pendingRestoreBackup = null;
  let idbPromise = null;
  let ccGuideOn = true;
  let ccSkillPreset = "auto";

  // Registry of mounted dynamic components for live syncing
  const combos = {};
  const dotControls = {};
  const boxControls = {};
  const lsRowDom = {};
  const discResBadges = {};
  const bgAllyDom = {};

  let lastResBonus = 0;
  let lastTwiceCursed = false;
  let lastTraitsClan = "";
  let lastBloodlineClan = "";
  let lastAgeMode = "all";
  let lastAgeKey = "";
  let lastPredKey = "";
  let lastMortalClan = false;
  let lastRitMask = "";
  const lastDiscPerBlock = {};
  const lastLoresheetPerBlock = {};
  const lastTraitKey = {};
  const lastRitualKey = {};
  const lastMobileHaven = {};
  const lastBgAlly = {};
  let saveTimer = null;

  /* ---------- Utilities ---------- */
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k === "html") node.innerHTML = v;
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
        else if (v !== null && v !== undefined) node.setAttribute(k, v);
      }
    }
    if (children) {
      for (const c of Array.isArray(children) ? children : [children]) {
        if (c == null) continue;
        node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function showToast(msg, type) {
    const container = document.getElementById("toast-container");
    const t = el("div", { class: "toast" + (type ? " toast-" + type : ""), text: msg });
    container.appendChild(t);
    setTimeout(() => {
      t.style.opacity = "0";
      t.style.transition = "opacity 0.25s";
      setTimeout(() => t.remove(), 260);
    }, 3400);
  }

  /* ---------- IndexedDB Image Store (keeps localStorage lightweight for many tabs) ---------- */
  function openImageDB() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve) => {
      try {
        if (!window.indexedDB) { resolve(null); return; }
        const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_e) {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function idbGetImages(tabId) {
    const db = await openImageDB();
    if (!db || !tabId) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(tabId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_e) {
        resolve(null);
      }
    });
  }

  async function idbSetImages(tabId, images) {
    const db = await openImageDB();
    if (!db || !tabId) return;
    const rel = (images && images.relationship_map) || "";
    const sk = (images && images.character_sketch) || "";
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        const store = tx.objectStore(IDB_STORE);
        if (!rel && !sk) {
          store.delete(tabId);
        } else {
          store.put({ relationship_map: rel, character_sketch: sk }, tabId);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_e) {
        resolve();
      }
    });
  }

  async function idbDeleteImages(tabId) {
    const db = await openImageDB();
    if (!db || !tabId) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(tabId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_e) {
        resolve();
      }
    });
  }

  async function idbClearImages() {
    const db = await openImageDB();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_e) {
        resolve();
      }
    });
  }

  function makeTabId() {
    return "tab_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function cloneState(st) {
    return JSON.parse(JSON.stringify(st));
  }

  function stripImagesForLocal(st) {
    const copy = cloneState(st);
    copy.images = { relationship_map: "", character_sketch: "" };
    return copy;
  }

  function getActiveTab() {
    if (!WORKSPACE || !WORKSPACE.tabs || !WORKSPACE.tabs.length) return null;
    return WORKSPACE.tabs.find((t) => t.id === WORKSPACE.activeId) || WORKSPACE.tabs[0];
  }

  function isStateBlank(st) {
    if (!st || !DATA) return true;
    const empty = makeEmptyState(DATA);
    for (const [k, v] of Object.entries(st.fields || {})) {
      const ev = empty.fields[k] || "";
      if (String(v || "").trim() !== String(ev).trim()) return false;
    }
    for (const [k, v] of Object.entries(st.dots || {})) {
      const ev = empty.dots[k] ?? 0;
      if ((v || 0) !== ev) return false;
    }
    for (const k of ["health", "willpower", "humanity", "hunger"]) {
      const arr = (st.boxes && st.boxes[k]) || [];
      const earr = empty.boxes[k] || [];
      for (let i = 0; i < earr.length; i++) {
        if (!!arr[i] !== !!earr[i]) return false;
      }
    }
    for (const [k, v] of Object.entries(st.checks || {})) {
      if (!!v !== !!empty.checks[k]) return false;
    }
    if (st.images && (st.images.relationship_map || st.images.character_sketch)) return false;
    return true;
  }

  function persistWorkspaceNow() {
    if (sharedMode || !WORKSPACE || !STATE) return;
    const tab = getActiveTab();
    if (tab) {
      tab.state = stripImagesForLocal(STATE);
      tab.updatedAt = Date.now();
      idbSetImages(tab.id, STATE.images);
    }
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(WORKSPACE));
    } catch (_e) {}
  }

  function scheduleSave() {
    if (sharedMode) {
      updateSharedBannerTitle();
      return;
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      persistWorkspaceNow();
    }, 220);
  }

  /* ---------- Share Link Encoding / Decoding (URL Hash #s=...) ---------- */
  function bytesToBase64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function base64UrlToBytes(b64) {
    let norm = String(b64 || "").replace(/-/g, "+").replace(/_/g, "/");
    while (norm.length % 4) norm += "=";
    const bin = atob(norm);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function compressTextForUrl(str) {
    const rawBytes = new TextEncoder().encode(str);
    if (typeof CompressionStream === "function") {
      try {
        const cs = new CompressionStream("deflate-raw");
        const outPromise = new Response(cs.readable).arrayBuffer();
        const writer = cs.writable.getWriter();
        await writer.write(rawBytes);
        await writer.close();
        const buf = await outPromise;
        return "z." + bytesToBase64Url(new Uint8Array(buf));
      } catch (_e) {}
    }
    return "u." + bytesToBase64Url(rawBytes);
  }

  async function decompressTextFromUrl(payload) {
    if (!payload || typeof payload !== "string") throw new Error("Empty share payload.");
    if (payload.startsWith("z.")) {
      if (typeof DecompressionStream !== "function") {
        throw new Error("Your browser does not support opening compressed share links.");
      }
      const compressed = base64UrlToBytes(payload.slice(2));
      const ds = new DecompressionStream("deflate-raw");
      const outPromise = new Response(ds.readable).arrayBuffer();
      const writer = ds.writable.getWriter();
      await writer.write(compressed);
      await writer.close();
      const buf = await outPromise;
      return new TextDecoder().decode(buf);
    }
    if (payload.startsWith("u.")) {
      return new TextDecoder().decode(base64UrlToBytes(payload.slice(2)));
    }
    throw new Error("Unrecognized share link format.");
  }

  function stateToShareDelta(st) {
    const empty = makeEmptyState(DATA);
    const delta = { v: 2, f: {}, d: {}, b: {}, c: {} };
    for (const [k, v] of Object.entries(st.fields || {})) {
      const sv = String(v || "");
      const ev = String(empty.fields[k] || "");
      if (sv !== ev) delta.f[k] = sv;
    }
    for (const [k, v] of Object.entries(st.dots || {})) {
      const nv = Number(v) || 0;
      const ev = Number(empty.dots[k]) || 0;
      if (nv !== ev) delta.d[k] = nv;
    }
    for (const k of ["health", "willpower", "humanity", "hunger"]) {
      const arr = (st.boxes && st.boxes[k]) || [];
      const earr = empty.boxes[k] || [];
      let diff = false;
      let bits = "";
      for (let i = 0; i < earr.length; i++) {
        const bit = arr[i] ? "1" : "0";
        bits += bit;
        if (!!arr[i] !== !!earr[i]) diff = true;
      }
      if (diff) delta.b[k] = bits;
    }
    for (const [k, v] of Object.entries(st.checks || {})) {
      if (!!v !== !!empty.checks[k]) delta.c[k] = v ? 1 : 0;
    }
    if (!Object.keys(delta.f).length) delete delta.f;
    if (!Object.keys(delta.d).length) delete delta.d;
    if (!Object.keys(delta.b).length) delete delta.b;
    if (!Object.keys(delta.c).length) delete delta.c;
    return delta;
  }

  function shareDeltaToState(delta) {
    if (!delta || typeof delta !== "object") throw new Error("Corrupted share link data.");
    const st = makeEmptyState(DATA);
    if (delta.f && typeof delta.f === "object") {
      for (const [k, v] of Object.entries(delta.f)) st.fields[k] = String(v || "");
    }
    if (delta.d && typeof delta.d === "object") {
      for (const [k, v] of Object.entries(delta.d)) st.dots[k] = Number(v) || 0;
    }
    if (delta.b && typeof delta.b === "object") {
      for (const [k, v] of Object.entries(delta.b)) {
        if (!st.boxes[k]) continue;
        if (typeof v === "string") {
          for (let i = 0; i < st.boxes[k].length && i < v.length; i++) {
            st.boxes[k][i] = v.charAt(i) === "1";
          }
        } else if (Array.isArray(v)) {
          for (let i = 0; i < st.boxes[k].length && i < v.length; i++) {
            st.boxes[k][i] = !!v[i];
          }
        }
      }
    }
    if (delta.c && typeof delta.c === "object") {
      for (const [k, v] of Object.entries(delta.c)) st.checks[k] = !!v;
    }
    return migrateLoadedState(st, DATA);
  }

  async function buildShareUrl(st) {
    const json = JSON.stringify(stateToShareDelta(st));
    const encoded = await compressTextForUrl(json);
    const base = window.location.href.split("#")[0];
    return base + "#s=" + encoded;
  }

  function getSharePayloadFromHash() {
    const h = window.location.hash || "";
    const m = h.match(/^#s=([A-Za-z0-9._-]+)$/);
    return m ? m[1] : "";
  }

  function clearShareHash() {
    if (window.location.hash) {
      try {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch (_e) {
        window.location.hash = "";
      }
    }
  }

  function extractSectName(rawSect) {
    const s = String(rawSect || "").trim();
    if (!s) return "";
    if (s.toLowerCase().startsWith("click on the drop")) return "";
    const idx = s.indexOf(":");
    return idx > 0 ? s.slice(0, idx).trim() : s;
  }

  function getCharacterSummary(st) {
    const f = (st && st.fields) || {};
    return {
      name: String(f.name || "").trim() || "Untitled Character",
      player: String(f.concept || "").trim(),
      clan: canonClan(f.clan || ""),
      age: canonAge(f.age || ""),
      sect: extractSectName(f.tenet_4_sect || ""),
    };
  }

  function buildDiscordShareText(url, st) {
    const info = getCharacterSummary(st);
    const lines = [];
    lines.push(info.player ? "**" + info.name + "** (Player: " + info.player + ")" : "**" + info.name + "**");
    const meta = [];
    if (info.clan) meta.push("**Clan:** " + info.clan);
    if (info.age) meta.push("**Age:** " + info.age);
    if (info.sect) meta.push("**Sect:** " + info.sect);
    if (meta.length) lines.push(meta.join(" | "));
    lines.push("[Open Character Sheet](" + url + ")");
    return lines.join("\n");
  }

  /* ---------- Inconnu Bot JSON Exporter (CreationBody / Progeny schema) ---------- */
  const INCONNU_RESERVED_KEYS = new Set([
    "willpower", "hunger", "humanity", "surge", "potency", "bane",
    "current_hunger", "powerbonus", "power_bonus",
  ]);
  const INCONNU_DIGIT_WORDS = {
    "0": "Zero", "1": "One", "2": "Two", "3": "Three", "4": "Four",
    "5": "Five", "6": "Six", "7": "Seven", "8": "Eight", "9": "Nine",
  };
  const INCONNU_NUM_SPECIAL = {
    "10": "Ten", "11": "Eleven", "12": "Twelve", "13": "Thirteen",
    "14": "Fourteen", "15": "Fifteen", "16": "Sixteen", "20": "Twenty",
    "24": "Twenty Four", "1444": "Fourteen Forty Four",
    "1528": "Fifteen Twenty Eight", "1999": "Nineteen Ninety Nine",
  };
  const INCONNU_ORDINAL_WORDS = [
    "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  ];
  const INCONNU_BG_QUALIFY_BASES = new Set([
    "contacts", "contact", "influence", "influences", "allies", "ally",
    "enemies", "enemy", "adversary", "status", "mawla", "retainers", "retainer",
    "fame", "infamy",
  ]);

  function inconnuNameKey(name) {
    return String(name || "").toLowerCase().replace(/\s+/g, "");
  }

  function inconnuReadsAsHunger(word) {
    const w = String(word || "").toLowerCase();
    if (!w) return false;
    return w === "current_hunger" || "hunger".startsWith(w);
  }

  function inconnuStripDiacritics(s) {
    return String(s || "")
      .replace(/[\u2018\u2019\u2032`]/g, "'")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  function sanitizeInconnuCharName(raw) {
    let s = String(raw || "")
      .replace(/[\u2018\u2019\u2032`]/g, "'")
      .replace(/[\u2013\u2014]/g, "-");
    // Inconnu allows Unicode letters, numbers, underscore, space, apostrophe, hyphen (max 30 chars)
    s = s.replace(/[^\p{L}\p{N}_ '\-]+/gu, " ").replace(/\s+/g, " ").trim();
    if (s.length > 30) {
      const parts = s.split(" ");
      const kept = [];
      for (const p of parts) {
        const cand = kept.length ? kept.join(" ") + " " + p : p;
        if (cand.length <= 30) kept.push(p);
        else break;
      }
      s = kept.length ? kept.join(" ") : s.slice(0, 30).trim();
    }
    return s;
  }

  function sanitizeInconnuTrait(raw, maxLen) {
    const limit = maxLen || 40;
    let s = String(raw || "").trim();
    // Strip inline [...] amalgam/clan tags and trailing - * markers
    s = s.replace(/\s*\[[^\]]+\]\s*$/, "").replace(/\s*-\s*\*+$/, "").replace(/\s*\*+$/, "");
    s = inconnuStripDiacritics(s);
    // Replace digits with ASCII words so "1444 Chamber" / "Level 1" stay readable and valid
    s = s.replace(/\d+/g, (tok) => {
      if (INCONNU_NUM_SPECIAL[tok]) return " " + INCONNU_NUM_SPECIAL[tok] + " ";
      return " " + tok.split("").map((c) => INCONNU_DIGIT_WORDS[c] || "").join(" ") + " ";
    });
    // Keep only ASCII letters, underscore, apostrophe, and spaces
    s = s.replace(/[^A-Za-z_' ]+/g, " ");
    const words = s.split(/\s+/).filter((w) => /[A-Za-z_]/.test(w));
    if (!words.length) return "";

    // Join any word after index 0 that Inconnu's roll parser reads as Hunger (e.g. "Cold_Dead_Hunger")
    const out = [words[0]];
    for (let i = 1; i < words.length; i++) {
      const w = words[i];
      if (inconnuReadsAsHunger(w)) {
        out[out.length - 1] = out[out.length - 1] + "_" + w;
      } else {
        out.push(w);
      }
    }

    // Trim cleanly at word boundary to <= maxLen
    let res = out.join(" ");
    if (res.length > limit) {
      const kept = [];
      for (const w of out) {
        const cand = kept.length ? kept.join(" ") + " " + w : w;
        if (cand.length <= limit) kept.push(w);
        else break;
      }
      res = kept.length ? kept.join(" ") : out[0].slice(0, limit);
    }
    res = res.trim();
    // Re-check final word integrity (ensure every word matches '*[A-Za-z_][A-Za-z_']*)
    const finalWords = res.split(/\s+/).filter((w) => /^'*[A-Za-z_][A-Za-z_']*$/.test(w));
    return finalWords.join(" ").slice(0, limit).trim();
  }

  function extractShortBgQualifier(notes) {
    const lines = String(notes || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return "";
    // Take first concise phrase before separator punctuation
    const firstChunk = lines[0].split(/[:;|.\-\(\)\/,]/)[0].trim() || lines[0];
    const clean = sanitizeInconnuTrait(firstChunk, 24);
    if (!clean) return "";
    return clean.split(/\s+/).slice(0, 3).join(" ");
  }

  function makeUniqueInconnuName(candidate, usedKeys, fallbackBase) {
    let base = sanitizeInconnuTrait(candidate, 40) || sanitizeInconnuTrait(fallbackBase || "Trait", 40) || "Trait";
    if (INCONNU_RESERVED_KEYS.has(inconnuNameKey(base))) {
      base = sanitizeInconnuTrait(base + " Trait", 40);
    }
    if (!usedKeys.has(inconnuNameKey(base)) && !INCONNU_RESERVED_KEYS.has(inconnuNameKey(base))) {
      usedKeys.add(inconnuNameKey(base));
      return base;
    }
    for (const ord of INCONNU_ORDINAL_WORDS) {
      const trimmedBase = sanitizeInconnuTrait(base, 40 - ord.length - 1);
      const cand = sanitizeInconnuTrait(trimmedBase + " " + ord, 40);
      const k = inconnuNameKey(cand);
      if (cand && !usedKeys.has(k) && !INCONNU_RESERVED_KEYS.has(k)) {
        usedKeys.add(k);
        return cand;
      }
    }
    return "";
  }

  function deduplicateSubtraits(rawList) {
    const seen = new Set();
    const out = [];
    for (const raw of rawList || []) {
      const clean = sanitizeInconnuTrait(raw, 40);
      if (!clean) continue;
      const k = inconnuNameKey(clean);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(clean);
    }
    return out;
  }

  function buildInconnuExport(st) {
    const f = (st && st.fields) || {};
    const dots = (st && st.dots) || {};
    const boxes = (st && st.boxes) || {};
    const notes = [];
    const errors = [];

    // 1. Name (1-30 chars)
    const rawName = String(f.name || "").trim();
    const charName = sanitizeInconnuCharName(rawName);
    if (!charName) {
      errors.push("Enter a Character Name on Page 1 before exporting to Inconnu.");
    } else if (charName !== rawName) {
      notes.push("Character name adjusted for Inconnu: \"" + charName + "\".");
    }

    // 2. Splat
    const clanKey = canonClan(f.clan);
    const ageKey = canonAge(f.age);
    let splat = "vampire";
    if (clanKey === "Ghoul") splat = "ghoul";
    else if (clanKey === "Mortal" || (ageKey === "Mortal" && clanKey !== "Ghoul")) splat = "mortal";
    else if (clanKey === "Thin-Blooded") splat = "thin-blood";

    // 3. Trackers & Blood Potency
    const rawHealth = (boxes.health || []).filter(Boolean).length;
    const health = Math.max(3, Math.min(25, rawHealth || 4));
    const rawWp = (boxes.willpower || []).filter(Boolean).length;
    const willpower = Math.max(2, Math.min(25, rawWp || 2));
    const rawHum = (boxes.humanity || []).filter(Boolean).length;
    const humanity = Math.max(0, Math.min(10, rawHum));

    let bp = Math.max(0, Math.min(10, Number(dots.blood_potency) || 0));
    if ((splat === "mortal" || splat === "ghoul") && bp !== 0) {
      notes.push("Blood Potency set to 0 (required by Inconnu for " + splat + "s).");
      bp = 0;
    } else if (splat === "thin-blood" && bp > 2) {
      notes.push("Blood Potency clamped to 2 (Inconnu Thin-Blood maximum).");
      bp = 2;
    }

    // 4. Convictions (max 3, <= 200 chars each)
    const rawConv = [];
    for (let i = 1; i <= 6; i++) {
      const c = String(f["touchstone_" + i] || "").replace(/\s+/g, " ").trim();
      if (c) rawConv.push(c);
    }
    if (rawConv.length > 3) {
      notes.push("Inconnu supports up to 3 Convictions; exported the first 3 of " + rawConv.length + ".");
    }
    const convictions = rawConv.slice(0, 3).map((c) => (c.length > 200 ? c.slice(0, 197).trimEnd() + "..." : c));

    // 5. Description (<= 1024 chars) & Biography (<= 1024 chars)
    const descParts = [];
    const metaDesc = [];
    if (clanKey) metaDesc.push("Clan: " + clanKey);
    if (ageKey) metaDesc.push("Age: " + ageKey);
    const sectName = extractSectName(f.tenet_4_sect);
    if (sectName) metaDesc.push("Sect: " + sectName);
    const ptName = canonPredator(f.predator);
    if (ptName) metaDesc.push("Predator: " + ptName);
    if (metaDesc.length) descParts.push(metaDesc.join(" | "));
    const langs = String(f.desc_languages || "").trim();
    if (langs) descParts.push("Languages: " + langs);
    const appText = String(f.desc_notes || "").trim();
    if (appText) descParts.push(appText);
    let description = descParts.join("\n").trim();
    if (description.length > 1024) {
      description = description.slice(0, 1021).trimEnd() + "...";
      notes.push("Description truncated to Inconnu's 1024-character limit.");
    }

    let biography = String(f.history || "").trim();
    if (biography.length > 1024) {
      biography = biography.slice(0, 1021).trimEnd() + "...";
      notes.push("History/Biography truncated to Inconnu's 1024-character limit.");
    }

    // 6. Core Traits (9 Attributes + 27 Skills with Specialties)
    const traits = [];
    const usedKeys = new Set();
    let specCount = 0;

    for (const cat of ["PHYSICAL", "SOCIAL", "MENTAL"]) {
      for (const attr of DATA.config.attributes[cat]) {
        const rating = Math.max(1, Math.min(5, Number(dots["attr_" + attr.toLowerCase()]) || 1));
        traits.push({ name: attr, rating, type: "attribute", subtraits: [] });
        usedKeys.add(inconnuNameKey(attr));
      }
    }

    for (const cat of ["PHYSICAL", "SOCIAL", "MENTAL"]) {
      for (const skill of DATA.config.skills[cat]) {
        const slug = "skill_" + skill.toLowerCase().replace(/\s+/g, "_");
        const rating = Math.max(0, Math.min(5, Number(dots[slug]) || 0));
        const rawSpec = String(f[slug + "_spec"] || "").trim();
        const rawList = rawSpec ? rawSpec.split(/[,;\/]+/).map((s) => s.trim()).filter(Boolean) : [];
        const subtraits = deduplicateSubtraits(rawList);
        specCount += subtraits.length;
        traits.push({ name: skill, rating, type: "skill", subtraits });
        usedKeys.add(inconnuNameKey(skill));
      }
    }

    // 7. Disciplines & Powers (type: "discipline", powers in subtraits)
    let discCount = 0;
    let powerCount = 0;
    for (let d = 1; d <= 12; d++) {
      const rawDisc = String(f["discipline_" + d] || "").trim();
      const rating = Math.max(0, Math.min(5, Number(dots["discipline_" + d + "_dot"]) || 0));
      if (!rawDisc && rating === 0) continue;
      if (!rawDisc) continue;
      const dName = makeUniqueInconnuName(rawDisc, usedKeys, "Discipline");
      if (!dName) continue;
      const pwrs = [];
      for (let p = 1; p <= 5; p++) {
        const pv = String(f["discipline_" + d + "_power_" + p] || "").trim();
        if (pv) pwrs.push(pv);
      }
      const subtraits = deduplicateSubtraits(pwrs);
      traits.push({ name: dName, rating, type: "discipline", subtraits });
      discCount++;
      powerCount += subtraits.length;
    }

    // 8. Custom Traits: Merits, Flaws, Backgrounds, Havens, Loresheets, Rituals
    const customSummary = [];

    // 8a. Merits & Flaws (Beautiful = 1, Stunning = 2 per MBN Inconnu rules)
    for (const [prefix, catCode, maxSlots] of [["merit_", "m", 7], ["flaw_", "f", 7]]) {
      for (let i = 1; i <= maxSlots; i++) {
        const rawVal = String(f[prefix + i] || "").trim();
        const rawDots = Math.max(0, Math.min(5, Number(dots[prefix + i + "_dot"]) || 0));
        if (!rawVal) continue;
        // Strip legacy "Category, " prefix if present
        const stripped = splitTraitCategory(rawVal).bare || rawVal;
        const resolved = resolveTraitKey(catCode, rawVal);
        const checkLo = (resolved || stripped).toLowerCase();
        let rating = rawDots;
        if (catCode === "m" && (checkLo === "looks, beautiful" || checkLo === "beautiful" || stripped.toLowerCase().startsWith("beautiful"))) {
          if (rating !== 1) {
            rating = 1;
            notes.push("Beautiful exported at rating 1 (V5 dice modifier, per MBN Inconnu rules).");
          }
        } else if (catCode === "m" && (checkLo === "looks, stunning" || checkLo === "stunning" || stripped.toLowerCase().startsWith("stunning"))) {
          if (rating !== 2) {
            rating = 2;
            notes.push("Stunning exported at rating 2 (V5 dice modifier, per MBN Inconnu rules).");
          }
        }
        const tName = makeUniqueInconnuName(stripped, usedKeys, catCode === "m" ? "Merit" : "Flaw");
        if (!tName) continue;
        traits.push({ name: tName, rating, type: "custom", subtraits: [] });
        customSummary.push(tName + " (" + rating + ")");
      }
    }

    // 8b. Backgrounds (smart naming for Contacts/Influence/etc. using notes line 1)
    const bgRows = [];
    const baseBgCounts = {};
    for (let b = 1; b <= 10; b++) {
      const rawBg = String(f["background_" + b] || "").trim();
      const rawDots = Math.max(0, Math.min(5, Number(dots["background_" + b + "_dot"]) || 0));
      const bgNotes = String(f["background_" + b + "_notes"] || "").trim();
      if (!rawBg) continue;
      const baseClean = sanitizeInconnuTrait(rawBg, 40);
      const bk = inconnuNameKey(baseClean);
      baseBgCounts[bk] = (baseBgCounts[bk] || 0) + 1;
      bgRows.push({ rawBg, baseClean, bk, rating: rawDots, notes: bgNotes });
    }
    for (const row of bgRows) {
      let desired = row.baseClean;
      const isSingleWordBase = desired.split(/\s+/).length === 1;
      const wantsQual = (isSingleWordBase && INCONNU_BG_QUALIFY_BASES.has(row.bk)) || (baseBgCounts[row.bk] > 1);
      if (wantsQual && row.notes) {
        const qual = extractShortBgQualifier(row.notes);
        if (qual && !desired.toLowerCase().includes(qual.toLowerCase())) {
          desired = desired + " " + qual;
        }
      }
      const tName = makeUniqueInconnuName(desired, usedKeys, "Background");
      if (!tName) continue;
      traits.push({ name: tName, rating: row.rating, type: "custom", subtraits: [] });
      customSummary.push(tName + " (" + row.rating + ")");
    }

    // 8c. Havens (rating + individual Haven Merits & Haven Flaws)
    const activeHavens = [];
    for (let h = 1; h <= 2; h++) {
      const hr = Math.max(0, Math.min(3, Number(dots["haven_" + h + "_rating_dot"]) || 0));
      const hName = String(f["haven_" + h + "_name"] || "").trim();
      if (hr > 0 || hName) activeHavens.push({ h, hr, hName });
    }
    for (const hv of activeHavens) {
      let desired = "Haven";
      if (activeHavens.length > 1 && hv.hName) {
        desired = "Haven " + hv.hName;
      }
      const tName = makeUniqueInconnuName(desired, usedKeys, "Haven");
      if (tName) {
        traits.push({ name: tName, rating: hv.hr, type: "custom", subtraits: [] });
        customSummary.push(tName + " (" + hv.hr + ")");
      }
    }
    for (let h = 1; h <= 2; h++) {
      for (let i = 1; i <= 4; i++) {
        const hm = String(f["haven_" + h + "_merit_" + i] || "").trim();
        const hd = Math.max(0, Math.min(3, Number(dots["haven_" + h + "_merit_" + i + "_dot"]) || 0));
        if (!hm) continue;
        const tName = makeUniqueInconnuName(hm, usedKeys, "Haven Merit");
        if (!tName) continue;
        traits.push({ name: tName, rating: hd, type: "custom", subtraits: [] });
        customSummary.push(tName + " (" + hd + ")");
      }
      for (let j = 1; j <= 3; j++) {
        const hf = String(f["haven_" + h + "_flaw_" + j] || "").trim();
        const hd = Math.max(0, Math.min(3, Number(dots["haven_" + h + "_flaw_" + j + "_dot"]) || 0));
        if (!hf) continue;
        const tName = makeUniqueInconnuName(hf, usedKeys, "Haven Flaw");
        if (!tName) continue;
        traits.push({ name: tName, rating: hd, type: "custom", subtraits: [] });
        customSummary.push(tName + " (" + hd + ")");
      }
    }

    // 8d. Loresheets as custom traits with selected powers as subtraits ("specs")
    for (let b = 1; b <= 4; b++) {
      const lsName = String(f["loresheet_" + b + "_name"] || "").trim();
      if (!lsName) continue;
      let maxTier = 0;
      const selectedPowers = [];
      for (let r = 1; r <= 5; r++) {
        const entryKey = "loresheet_" + b + "_entry_" + r;
        const d = Math.max(0, Math.min(5, Number(dots[entryKey + "_dot"]) || 0));
        const pName = String(f[entryKey] || "").trim();
        if (d > 0) {
          if (d > maxTier) maxTier = d;
          if (pName) selectedPowers.push(pName);
        }
      }
      if (maxTier === 0 && !selectedPowers.length) continue;
      const tName = makeUniqueInconnuName(lsName, usedKeys, "Loresheet");
      if (!tName) continue;
      const subtraits = deduplicateSubtraits(selectedPowers);
      traits.push({ name: tName, rating: maxTier, type: "custom", subtraits });
      customSummary.push(tName + " (" + maxTier + (subtraits.length ? ": " + subtraits.join(", ") : "") + ")");
    }

    // 8e. Rituals / Ceremonies / Formulae (grouped cleanly as custom traits with entries as subtraits)
    const obSet = new Set(((DATA.rc_buckets && DATA.rc_buckets.ob) || []).flat().map((x) => String(x).toLowerCase()));
    const bsRits = [];
    const obCers = [];
    const tbaForms = [];
    for (let s = 1; s <= 20; s++) {
      const rv = String(f["ritual_" + s] || "").trim();
      if (!rv) continue;
      if (/\((Athanor|Calcinatio|Fixatio)\)$/.test(rv)) {
        tbaForms.push(rv);
      } else if (obSet.has(rv.toLowerCase())) {
        obCers.push(rv);
      } else {
        bsRits.push(rv);
      }
    }
    for (const [label, list] of [
      ["Blood Sorcery Rituals", bsRits],
      ["Oblivion Ceremonies", obCers],
      ["Thin Blood Formulae", tbaForms],
    ]) {
      if (!list.length) continue;
      const tName = makeUniqueInconnuName(label, usedKeys, label);
      const subtraits = deduplicateSubtraits(list);
      if (tName && subtraits.length) {
        traits.push({ name: tName, rating: 0, type: "custom", subtraits });
        customSummary.push(tName + " (" + subtraits.length + ")");
      }
    }

    const payload = {
      name: charName || "Character",
      splat,
      health,
      willpower,
      humanity,
      blood_potency: bp,
      convictions,
      biography,
      description,
      traits,
    };

    return {
      payload,
      stats: {
        specCount,
        discCount,
        powerCount,
        customCount: customSummary.length,
        customSummary,
      },
      notes,
      errors,
    };
  }

  function updateSharedBannerTitle() {
    const titleEl = document.getElementById("shared-banner-title");
    const metaEl = document.getElementById("shared-banner-meta");
    if (!STATE) return;
    const info = getCharacterSummary(STATE);
    if (titleEl) {
      titleEl.textContent = info.name;
    }
    if (metaEl) {
      metaEl.innerHTML = "";
      const items = [
        ["Player", info.player],
        ["Clan", info.clan],
        ["Age", info.age],
        ["Sect", info.sect],
      ];
      for (const [lbl, val] of items) {
        if (!val) continue;
        metaEl.appendChild(el("span", { class: "shared-meta-pill" }, [
          el("span", { class: "sm-lbl", text: lbl }),
          el("span", { class: "sm-val", text: val }),
        ]));
      }
      metaEl.classList.toggle("hidden", !metaEl.childNodes.length);
    }
  }

  function renderCharTabs() {
    const host = document.getElementById("char-tabs");
    if (!host || !WORKSPACE) return;
    host.innerHTML = "";
    for (const tab of WORKSPACE.tabs) {
      const srcState = (!sharedMode && tab.id === WORKSPACE.activeId && STATE) ? STATE : tab.state;
      const name = ((srcState && srcState.fields && srcState.fields.name) || "").trim() || "Untitled Sheet";
      const clan = canonClan((srcState && srcState.fields && srcState.fields.clan) || "");
      const isActive = !sharedMode && tab.id === WORKSPACE.activeId;

      const closeBtn = el("button", {
        type: "button",
        class: "char-tab-close",
        title: "Close " + name,
        "aria-label": "Close " + name,
        html: "&times;",
      });
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        requestCloseTab(tab.id);
      });

      const tabBtn = el("div", {
        class: "char-tab" + (isActive ? " active" : "") + (sharedMode ? " is-dimmed" : ""),
        role: "tab",
        tabindex: "0",
        "aria-selected": isActive ? "true" : "false",
        title: name + (clan ? " (" + clan + ")" : ""),
      }, [
        el("span", { class: "char-tab-label", text: name }),
        clan ? el("span", { class: "char-tab-clan", text: clan }) : null,
        closeBtn,
      ]);

      tabBtn.addEventListener("click", () => selectTab(tab.id));
      tabBtn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectTab(tab.id);
        }
      });
      host.appendChild(tabBtn);
    }
  }

  async function selectTab(tabId) {
    if (!WORKSPACE) return;
    if (!sharedMode && WORKSPACE.activeId === tabId) return;
    if (!sharedMode) {
      clearTimeout(saveTimer);
      persistWorkspaceNow();
    } else {
      sharedMode = false;
      clearShareHash();
      const sb = document.getElementById("shared-banner");
      if (sb) sb.classList.add("hidden");
    }
    const target = WORKSPACE.tabs.find((t) => t.id === tabId) || WORKSPACE.tabs[0];
    if (!target) return;
    WORKSPACE.activeId = target.id;
    const loaded = migrateLoadedState(cloneState(target.state), DATA);
    const idbImgs = await idbGetImages(target.id);
    if (idbImgs) {
      loaded.images.relationship_map = idbImgs.relationship_map || loaded.images.relationship_map || "";
      loaded.images.character_sketch = idbImgs.character_sketch || loaded.images.character_sketch || "";
    }
    STATE = loaded;
    try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(WORKSPACE)); } catch (_e) {}
    renderCharTabs();
    syncAllFromState();
  }

  async function createNewTab(initialState, toastMsg) {
    if (!WORKSPACE) return;
    if (!sharedMode) {
      clearTimeout(saveTimer);
      persistWorkspaceNow();
    } else {
      sharedMode = false;
      clearShareHash();
      const sb = document.getElementById("shared-banner");
      if (sb) sb.classList.add("hidden");
    }
    const st = initialState ? migrateLoadedState(cloneState(initialState), DATA) : makeEmptyState(DATA);
    const id = makeTabId();
    await idbSetImages(id, st.images);
    WORKSPACE.tabs.push({
      id,
      updatedAt: Date.now(),
      state: stripImagesForLocal(st),
    });
    WORKSPACE.activeId = id;
    STATE = st;
    try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(WORKSPACE)); } catch (_e) {}
    renderCharTabs();
    syncAllFromState();
    const host = document.getElementById("char-tabs");
    if (host) host.scrollLeft = host.scrollWidth;
    if (toastMsg) showToast(toastMsg, "success");
  }

  function requestCloseTab(tabId) {
    if (!WORKSPACE) return;
    const tab = WORKSPACE.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const liveState = (!sharedMode && tab.id === WORKSPACE.activeId && STATE) ? STATE : tab.state;
    if (isStateBlank(liveState)) {
      closeTabConfirmed(tabId);
      return;
    }
    pendingCloseTabId = tabId;
    const name = ((liveState.fields && liveState.fields.name) || "").trim() || "Untitled Sheet";
    const titleEl = document.getElementById("close-tab-modal-title");
    const bodyEl = document.getElementById("close-tab-modal-body");
    if (titleEl) titleEl.textContent = "Close Tab \"" + name + "\"?";
    if (bodyEl) {
      bodyEl.textContent = "This will permanently remove \"" + name + "\" from your local browser tabs. Export a PDF or Backup All Tabs first if you want to keep a copy.";
    }
    const modal = document.getElementById("close-tab-modal");
    const cancelBtn = document.getElementById("btn-close-tab-cancel");
    if (modal) {
      modal.classList.remove("hidden");
      if (cancelBtn) cancelBtn.focus();
    }
  }

  async function closeTabConfirmed(tabId) {
    if (!WORKSPACE) return;
    const idx = WORKSPACE.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const wasActive = !sharedMode && WORKSPACE.activeId === tabId;
    WORKSPACE.tabs.splice(idx, 1);
    await idbDeleteImages(tabId);

    if (WORKSPACE.tabs.length === 0) {
      const fresh = makeEmptyState(DATA);
      const id = makeTabId();
      WORKSPACE.tabs.push({ id, updatedAt: Date.now(), state: stripImagesForLocal(fresh) });
      WORKSPACE.activeId = id;
      if (!sharedMode) {
        STATE = fresh;
        syncAllFromState();
      }
    } else if (wasActive) {
      const nextTab = WORKSPACE.tabs[Math.min(idx, WORKSPACE.tabs.length - 1)];
      WORKSPACE.activeId = nextTab.id;
      const loaded = migrateLoadedState(cloneState(nextTab.state), DATA);
      const idbImgs = await idbGetImages(nextTab.id);
      if (idbImgs) {
        loaded.images.relationship_map = idbImgs.relationship_map || "";
        loaded.images.character_sketch = idbImgs.character_sketch || "";
      }
      STATE = loaded;
      syncAllFromState();
    }

    try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(WORKSPACE)); } catch (_e) {}
    renderCharTabs();
  }

  async function enterSharedPreview(payload) {
    try {
      const rawJson = await decompressTextFromUrl(payload);
      const parsed = JSON.parse(rawJson);
      const sharedState = shareDeltaToState(parsed);
      if (!sharedMode) {
        clearTimeout(saveTimer);
        persistWorkspaceNow();
      }
      sharedMode = true;
      STATE = sharedState;
      const sb = document.getElementById("shared-banner");
      if (sb) sb.classList.remove("hidden");
      updateSharedBannerTitle();
      renderCharTabs();
      syncAllFromState();
      showToast("Opened shared sheet in safe preview mode.", "success");
    } catch (err) {
      console.error(err);
      showToast("Could not open share link: " + (err.message || "invalid link"), "error");
      clearShareHash();
    }
  }

  async function exitSharedPreview() {
    if (!sharedMode) return;
    sharedMode = false;
    clearShareHash();
    const sb = document.getElementById("shared-banner");
    if (sb) sb.classList.add("hidden");
    const active = getActiveTab();
    if (active) {
      const loaded = migrateLoadedState(cloneState(active.state), DATA);
      const idbImgs = await idbGetImages(active.id);
      if (idbImgs) {
        loaded.images.relationship_map = idbImgs.relationship_map || "";
        loaded.images.character_sketch = idbImgs.character_sketch || "";
      }
      STATE = loaded;
    } else {
      STATE = makeEmptyState(DATA);
    }
    renderCharTabs();
    syncAllFromState();
    showToast("Returned to your saved tabs.");
  }

  async function openWorkspaceBackupModal(parsed) {
    if (!parsed || parsed.type !== "mbn_workspace_backup" || !Array.isArray(parsed.tabs) || !parsed.tabs.length) {
      showToast("Invalid MBN workspace backup file.", "error");
      return;
    }
    pendingRestoreBackup = parsed;
    const names = parsed.tabs
      .map((t) => ((t && t.state && t.state.fields && t.state.fields.name) || "").trim() || "Untitled Sheet")
      .slice(0, 5);
    const suffix = parsed.tabs.length > 5 ? ", +" + (parsed.tabs.length - 5) + " more" : "";
    const bodyEl = document.getElementById("restore-modal-body");
    if (bodyEl) {
      bodyEl.textContent = "Found " + parsed.tabs.length + " character " + (parsed.tabs.length === 1 ? "tab" : "tabs") +
        " (" + names.join(", ") + suffix + "). Add them alongside your current tabs, or replace all current tabs?";
    }
    const modal = document.getElementById("restore-modal");
    const mergeBtn = document.getElementById("btn-restore-merge");
    if (modal) {
      modal.classList.remove("hidden");
      if (mergeBtn) mergeBtn.focus();
    }
  }

  async function applyWorkspaceRestore(replaceAll) {
    const backup = pendingRestoreBackup;
    pendingRestoreBackup = null;
    if (!backup || !Array.isArray(backup.tabs) || !backup.tabs.length) return;

    if (sharedMode) {
      sharedMode = false;
      clearShareHash();
      const sb = document.getElementById("shared-banner");
      if (sb) sb.classList.add("hidden");
    } else {
      clearTimeout(saveTimer);
      persistWorkspaceNow();
    }

    if (replaceAll) {
      await idbClearImages();
      WORKSPACE.tabs = [];
    }

    let targetActiveId = null;
    const firstNewIdList = [];
    for (const entry of backup.tabs) {
      if (!entry || !entry.state) continue;
      const migrated = migrateLoadedState(cloneState(entry.state), DATA);
      const newId = makeTabId();
      await idbSetImages(newId, migrated.images);
      WORKSPACE.tabs.push({
        id: newId,
        updatedAt: entry.updatedAt || Date.now(),
        state: stripImagesForLocal(migrated),
      });
      firstNewIdList.push(newId);
      if (replaceAll && entry.id && entry.id === backup.activeId) {
        targetActiveId = newId;
      }
    }

    if (!WORKSPACE.tabs.length) {
      const fresh = makeEmptyState(DATA);
      const id = makeTabId();
      WORKSPACE.tabs.push({ id, updatedAt: Date.now(), state: stripImagesForLocal(fresh) });
      targetActiveId = id;
    }

    WORKSPACE.activeId = targetActiveId || firstNewIdList[0] || WORKSPACE.tabs[0].id;
    const active = getActiveTab();
    const loaded = migrateLoadedState(cloneState(active.state), DATA);
    const idbImgs = await idbGetImages(active.id);
    if (idbImgs) {
      loaded.images.relationship_map = idbImgs.relationship_map || "";
      loaded.images.character_sketch = idbImgs.character_sketch || "";
    }
    STATE = loaded;
    try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(WORKSPACE)); } catch (_e) {}
    renderCharTabs();
    syncAllFromState();
    showToast(
      (replaceAll ? "Restored " : "Added ") + firstNewIdList.length + " character " + (firstNewIdList.length === 1 ? "tab" : "tabs") + " from backup.",
      "success"
    );
  }

  async function loadInitialWorkspace() {
    let ws = null;
    try {
      const rawWs = localStorage.getItem(WORKSPACE_KEY);
      if (rawWs) {
        const parsed = JSON.parse(rawWs);
        if (parsed && Array.isArray(parsed.tabs) && parsed.tabs.length) {
          ws = parsed;
        }
      }
    } catch (_e) {}

    if (!ws) {
      // Auto-migrate existing single-sheet v2/v1 autosave into Tab 1 (preserving any saved images into IndexedDB!)
      let initial = makeEmptyState(DATA);
      try {
        const legacyRaw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
        if (legacyRaw) {
          initial = migrateLoadedState(JSON.parse(legacyRaw), DATA);
        }
      } catch (_e) {}
      const id = makeTabId();
      await idbSetImages(id, initial.images);
      ws = {
        version: 3,
        activeId: id,
        tabs: [{ id, updatedAt: Date.now(), state: stripImagesForLocal(initial) }],
      };
      try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(ws)); } catch (_e) {}
    }

    WORKSPACE = ws;
    const active = getActiveTab();
    const loaded = migrateLoadedState(cloneState(active.state), DATA);
    const idbImgs = await idbGetImages(active.id);
    if (idbImgs) {
      loaded.images.relationship_map = idbImgs.relationship_map || loaded.images.relationship_map || "";
      loaded.images.character_sketch = idbImgs.character_sketch || loaded.images.character_sketch || "";
    }
    STATE = loaded;
  }

  function makeEmptyState(data) {
    const tenets = data.config.defaults.tenets;
    const state = {
      version: 2,
      fields: {
        name: "",
        concept: "",
        ambition: "",
        age: "",
        predator: "",
        clan: "",
        generation: "",
        sire: "",
        tenet_1: tenets[0] || "",
        tenet_2: tenets[1] || "",
        tenet_3: tenets[2] || "",
        tenet_4_sect: "",
        tenet_5_humanity8: "",
        tenet_6_humanity9: "",
        clan_bane: "",
        bane_clan: "",
        desc_languages: "",
        desc_notes: "",
        notes: "",
        resonance: "",
        hunting: "",
        history: "",
      },
      dots: {
        blood_potency: 0,
        haven_1_rating_dot: 0,
        haven_2_rating_dot: 0,
      },
      boxes: {
        health: Array.from({ length: 15 }, (_, i) => i < 4),
        willpower: Array.from({ length: 15 }, (_, i) => i < 2),
        humanity: Array.from({ length: 10 }, (_, i) => i < 7),
        hunger: Array.from({ length: 5 }, () => false),
      },
      checks: {
        clan_alt_bane: false,
        haven_1_mobile: false,
        haven_2_mobile: false,
      },
      images: {
        relationship_map: "",
        character_sketch: "",
      },
    };

    for (const cat of Object.keys(data.config.attributes)) {
      for (const attr of data.config.attributes[cat]) {
        state.dots["attr_" + attr.toLowerCase()] = 1;
      }
    }
    for (const cat of Object.keys(data.config.skills)) {
      for (const skill of data.config.skills[cat]) {
        const slug = "skill_" + skill.toLowerCase().replace(/\s+/g, "_");
        state.dots[slug] = 0;
        state.fields[slug + "_spec"] = "";
      }
    }
    for (let b = 1; b <= 10; b++) {
      state.dots["background_" + b + "_dot"] = 0;
      state.dots["background_" + b + "_rel_dot"] = 1;
      state.fields["background_" + b + "_notes"] = "";
    }
    for (let h = 1; h <= 2; h++) {
      state.fields["haven_" + h + "_name"] = "";
      state.fields["haven_" + h + "_location"] = "";
      state.fields["haven_" + h + "_description"] = "";
    }
    return state;
  }

  function joinLinesFromObj(obj, prefix, count) {
    const lines = [];
    for (let i = 1; i <= count; i++) {
      lines.push(String(obj[prefix + i] || "").trim());
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join("\n");
  }

  function migrateLoadedState(parsed, data) {
    const fresh = makeEmptyState(data);
    const pf = Object.assign({}, parsed.fields || {});
    const pd = Object.assign({}, parsed.dots || {});
    const pb = Object.assign({}, parsed.boxes || {});
    const pc = Object.assign({}, parsed.checks || {});
    const pi = Object.assign({}, parsed.images || {});

    // Seamless upgrade from v1 split-line & single-haven JSON/localStorage saves
    if (!pf.clan_bane && (pf.clan_bane_1 || pf.clan_bane_2)) {
      pf.clan_bane = joinLinesFromObj(pf, "clan_bane_", 6);
    }
    if (!pf.desc_notes && (pf.desc_line_1 || pf.desc_line_2)) {
      pf.desc_notes = joinLinesFromObj(pf, "desc_line_", data.config.description_fields.length);
    }
    if (!pf.notes && (pf.notes_1 || pf.notes_2)) {
      pf.notes = joinLinesFromObj(pf, "notes_", 6);
    }
    if (!pf.history && (pf.history_1 || pf.history_2)) {
      pf.history = joinLinesFromObj(pf, "history_", 12);
    }
    for (let b = 1; b <= 6; b++) {
      if (!pf["background_" + b + "_notes"] && (pf["background_" + b + "_note_1"] || pf["background_" + b + "_note_2"])) {
        pf["background_" + b + "_notes"] = joinLinesFromObj(pf, "background_" + b + "_note_", 8);
      }
    }
    if (!pf.haven_1_name && (pf.haven_name || pf.haven_location_1 || pd.haven_rating_dot)) {
      pf.haven_1_name = pf.haven_name || "";
      pd.haven_1_rating_dot = Math.min(3, Number(pd.haven_rating_dot) || 0);
      for (let i = 1; i <= 4; i++) {
        if (pf["haven_merit_" + i]) pf["haven_1_merit_" + i] = pf["haven_merit_" + i];
        if (pd["haven_merit_" + i + "_dot"]) pd["haven_1_merit_" + i + "_dot"] = Math.min(3, Number(pd["haven_merit_" + i + "_dot"]) || 0);
      }
      for (let i = 1; i <= 3; i++) {
        if (pf["haven_flaw_" + i]) pf["haven_1_flaw_" + i] = pf["haven_flaw_" + i];
        if (pd["haven_flaw_" + i + "_dot"]) pd["haven_1_flaw_" + i + "_dot"] = Math.min(3, Number(pd["haven_flaw_" + i + "_dot"]) || 0);
      }
      pf.haven_1_location = joinLinesFromObj(pf, "haven_location_", 3).replace(/\n+/g, ", ");
      pf.haven_1_description = joinLinesFromObj(pf, "haven_description_", 6);
    }

    return {
      version: 2,
      fields: Object.assign(fresh.fields, pf),
      dots: Object.assign(fresh.dots, pd),
      boxes: Object.assign(fresh.boxes, pb),
      checks: Object.assign(fresh.checks, pc),
      images: Object.assign(fresh.images, pi),
    };
  }

  /* ---------- Clan, Age, Humanity, Trait, Bloodline & Discipline Helpers ---------- */
  function canonClan(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const lo = s.toLowerCase();
    if (lo === "ghoul") return "Ghoul";
    if (lo === "mortal") return "Mortal";
    if (["thin-blood", "thin blood", "thinblood", "thin-blooded", "thin blooded"].includes(lo)) return "Thin-Blooded";
    if (DATA.clan_banes[s]) return s;
    for (const k of Object.keys(DATA.clan_banes)) {
      if (k.toLowerCase() === lo) return k;
    }
    return s;
  }

  function canonAge(raw) {
    const a = String(raw || "").trim().toLowerCase();
    if (!a) return "";
    if (a === "fledgling") return "Fledgling";
    if (a === "neonate") return "Neonate";
    if (a === "ancillae" || a === "ancilla") return "Ancillae";
    if (a === "mortal") return "Mortal";
    return "";
  }

  function ageMode(rawAge) {
    const a = String(rawAge || "").trim().toLowerCase();
    if (!a) return "all";
    if (a === "mortal") return "mortal";
    return "vamp";
  }

  function canonPredator(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const mods = DATA.config.predator_humanity_mods || {};
    if (Object.prototype.hasOwnProperty.call(mods, s)) return s;
    const lo = s.toLowerCase();
    for (const k of Object.keys(mods)) {
      if (k.toLowerCase() === lo) return k;
    }
    return "";
  }

  function getClanListForMode(mode) {
    const all = (DATA.dropdowns.clan || []).filter((c) => c.trim());
    if (mode === "mortal") return ["Ghoul", "Mortal"];
    if (mode === "vamp") return all.filter((c) => c !== "Ghoul" && c !== "Mortal");
    return all;
  }

  function isAllyBg(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return false;
    return (
      s === "allies" || s === "ally" ||
      s.startsWith("allies ") || s.startsWith("allies(") || s.startsWith("allies:") || s.startsWith("allies-") ||
      s.startsWith("ally ") || s.startsWith("ally(") || s.startsWith("ally:") || s.startsWith("ally-")
    );
  }

  function traitAllowedForClan(rule, clanKey) {
    const mode = rule[1];
    const clans = rule[2];
    const inList = clans.includes(clanKey);
    return mode === 1 ? inList : !inList;
  }

  function formatDotBadge(cat, name, extraPrefix) {
    const map = DATA.trait_dots && DATA.trait_dots[cat];
    const notes = DATA.trait_notes && DATA.trait_notes[cat];
    const d = map && Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null;
    if (d === null || d === undefined) return extraPrefix || null;
    const note = notes && notes[name] ? notes[name] : "";
    let dStr = String(d) + "\u25CF";
    if (note.includes("Variable rating:")) {
      const m = note.match(/Variable rating:\s*([^.(]+)/i);
      if (m) dStr = m[1].trim().replace(/\s*dots?$/i, "") + "\u25CF";
    }
    return extraPrefix ? extraPrefix + " | " + dStr : dStr;
  }

  function splitTraitCategory(rawName) {
    const s = String(rawName || "").trim();
    const comma = s.indexOf(",");
    if (comma > 0) {
      return {
        cat: s.slice(0, comma).trim(),
        name: s.slice(comma + 1).trim(),
      };
    }
    return { cat: "", name: s };
  }

  function buildTraitOptions(cat, baseArr, exclArr, clanKey) {
    const items = [];
    for (const rawName of baseArr) {
      const parts = splitTraitCategory(rawName);
      items.push({
        value: parts.name,
        label: parts.name,
        catTag: parts.cat || null,
        tag: formatDotBadge(cat, rawName, null),
      });
    }
    for (const rule of exclArr) {
      if (traitAllowedForClan(rule, clanKey)) {
        const rawName = rule[0];
        const parts = splitTraitCategory(rawName);
        let catTag = parts.cat || null;
        if (!catTag && rule[1] === 1) {
          catTag = rule[2].length === 1 ? rule[2][0] : "Clan";
        }
        items.push({
          value: parts.name,
          label: parts.name,
          catTag,
          tag: formatDotBadge(cat, rawName, null),
        });
      }
    }
    items.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
    return items;
  }

  function isDisallowedTraitVal(val, exclArr, clanKey) {
    const s = String(val || "").trim().toLowerCase();
    if (!s) return false;
    // First verify if any allowed exclusive rule matches this clean/full name (e.g. Clan Curse for Caitiff vs Thin-Blood)
    for (const rule of exclArr) {
      if (traitAllowedForClan(rule, clanKey)) {
        const fullLo = rule[0].toLowerCase();
        const bareLo = splitTraitCategory(rule[0]).name.toLowerCase();
        if (
          s === fullLo || (s.startsWith(fullLo) && matchBoundary(s, fullLo.length)) ||
          s === bareLo || (s.startsWith(bareLo) && matchBoundary(s, bareLo.length))
        ) {
          return false;
        }
      }
    }
    for (const rule of exclArr) {
      if (!traitAllowedForClan(rule, clanKey)) {
        const fullLo = rule[0].toLowerCase();
        const bareLo = splitTraitCategory(rule[0]).name.toLowerCase();
        if (
          s === fullLo || (s.startsWith(fullLo) && matchBoundary(s, fullLo.length)) ||
          s === bareLo || (s.startsWith(bareLo) && matchBoundary(s, bareLo.length))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  function buildHavenTraitOptions(cat, baseArr, mobArr, isMobile) {
    const list = [];
    for (const name of baseArr) {
      list.push({ value: name, label: name, tag: formatDotBadge(cat, name, null) });
    }
    if (isMobile) {
      for (const name of mobArr) {
        list.push({ value: name, label: name, tag: formatDotBadge(cat, name, "Mobile") });
      }
    }
    list.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
    return list;
  }

  function isMobileOnlyHavenVal(val, mobArr) {
    const s = String(val || "").trim().toLowerCase();
    if (!s) return false;
    for (const nm of mobArr) {
      const nl = nm.toLowerCase();
      if (s === nl || s.startsWith(nl)) return true;
    }
    return false;
  }

  function matchBoundary(str, len) {
    if (str.length === len) return true;
    const ch = str.charAt(len);
    return ch === " " || ch === "(" || ch === "-" || ch === ":" || ch === "," || ch === "/";
  }

  function resolveTraitKey(cat, rawVal) {
    const s = String(rawVal || "").trim();
    if (!s || s.startsWith("-")) return "";
    const map = DATA.trait_dots && DATA.trait_dots[cat];
    if (!map) return "";
    if (Object.prototype.hasOwnProperty.call(map, s)) return s;
    const lo = s.toLowerCase();
    // Disambiguate bare "Clan Curse" between Thin-Blooded (0 dots) and Caitiff (2 dots)
    if (cat === "f" && (lo === "clan curse" || (lo.startsWith("clan curse") && matchBoundary(lo, 10)))) {
      const ck = STATE ? canonClan(STATE.fields.clan) : "";
      if (ck === "Thin-Blooded" && Object.prototype.hasOwnProperty.call(map, "Thin-Blood, Clan Curse")) {
        return "Thin-Blood, Clan Curse";
      }
      if (Object.prototype.hasOwnProperty.call(map, "Caitiff, Clan Curse")) {
        return "Caitiff, Clan Curse";
      }
    }
    let bestKey = "";
    let bestLen = 0;
    for (const k of Object.keys(map)) {
      const kl = k.toLowerCase();
      if (kl === lo) return k;
      if (kl.length > bestLen && lo.startsWith(kl) && matchBoundary(lo, kl.length)) {
        bestKey = k;
        bestLen = kl.length;
      }
    }
    if (bestKey) return bestKey;
    const bare = DATA.trait_bare && DATA.trait_bare[cat];
    if (bare) {
      if (Object.prototype.hasOwnProperty.call(bare, lo)) return bare[lo];
      for (const bk of Object.keys(bare)) {
        if (bk.length > bestLen && lo.startsWith(bk) && matchBoundary(lo, bk.length)) {
          bestKey = bare[bk];
          bestLen = bk.length;
        }
      }
    }
    return bestKey;
  }

  function getTraitCategory(cat, rawVal) {
    const s = String(rawVal || "").trim();
    if (!s) return "";
    const key = resolveTraitKey(cat, s);
    if (key) {
      const c = splitTraitCategory(key).cat;
      if (c) return c;
    }
    return splitTraitCategory(s).cat;
  }

  function isThinBloodTrait(cat, rawVal) {
    const lo = String(rawVal || "").trim().toLowerCase();
    if (!lo) return false;
    return lo.startsWith("thin-blood,") || getTraitCategory(cat, rawVal).toLowerCase() === "thin-blood";
  }

  function bloodlineAllowedForClan(lsName, clanKey) {
    if (!clanKey) return true;
    if (clanKey === "Mortal" || clanKey === "Ghoul") return false;
    const map = DATA.bloodline_clans || {};
    if (!Object.prototype.hasOwnProperty.call(map, lsName)) return true;
    const allowed = map[lsName];
    if (allowed === null) return true;
    return allowed.includes(clanKey);
  }

  function buildBloodlineOptions(clanKey) {
    const names = Object.keys(DATA.loresheets.bloodline || {}).filter((n) => bloodlineAllowedForClan(n, clanKey));
    names.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const map = DATA.bloodline_clans || {};
    return names.map((n) => {
      const allowed = map[n];
      const tag = allowed === null ? "Any Kindred" : (Array.isArray(allowed) ? allowed.join(" / ") : null);
      return { value: n, label: n, tag };
    });
  }

  function findDiscKey(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    if (DATA.discipline_powers[s]) return s;
    const lo = s.toLowerCase();
    if (lo.startsWith("thin-blood alchemy") || lo.startsWith("thin blood alchemy")) {
      return "Thin-Blood Alchemy";
    }
    for (const k of Object.keys(DATA.discipline_powers)) {
      if (k.toLowerCase() === lo) return k;
    }
    return null;
  }

  function buildDiscPowerOptions(discKey, lvl) {
    if (!discKey || !DATA.discipline_powers[discKey]) return [];
    const tiers = DATA.discipline_powers[discKey];
    const opts = [];
    if (lvl === 1) {
      for (const p of tiers[0] || []) opts.push({ value: p, label: p });
      return opts;
    }
    for (let k = lvl; k >= 1; k--) {
      const tk = tiers[k - 1] || [];
      if (!tk.length) continue;
      opts.push({ value: "-Level " + k, label: "Level " + k, isHeader: true });
      for (const p of tk) opts.push({ value: p, label: p });
    }
    return opts;
  }

  function stripTbaMethod(s) {
    return String(s || "").replace(/\s+\((Athanor|Calcinatio|Fixatio)\)$/, "");
  }

  function getRitualMask() {
    let bs = 0, ob = 0, ath = 0, cal = 0, fix = 0;
    for (let d = 1; d <= 12; d++) {
      const lo = String(STATE.fields["discipline_" + d] || "").trim().toLowerCase();
      if (!lo) continue;
      if (lo === "blood sorcery") bs = 1;
      else if (lo === "oblivion") ob = 1;
      else if (lo.startsWith("thin-blood alchemy") || lo.startsWith("thin blood alchemy")) {
        let matched = false;
        if (lo.includes("athanor")) { ath = 1; matched = true; }
        if (lo.includes("calcinatio")) { cal = 1; matched = true; }
        if (lo.includes("fixatio")) { fix = 1; matched = true; }
        if (!matched) { ath = 1; cal = 1; fix = 1; }
      }
    }
    return "" + bs + ob + ath + cal + fix;
  }

  function formatRitualMaskLabel(mask) {
    if (mask === "00000") return "Select BS, Oblivion, or TBA";
    const parts = [];
    if (mask.charAt(0) === "1") parts.push("Blood Sorcery");
    if (mask.charAt(1) === "1") parts.push("Oblivion");
    const tbaM = [];
    if (mask.charAt(2) === "1") tbaM.push("Athanor");
    if (mask.charAt(3) === "1") tbaM.push("Calcinatio");
    if (mask.charAt(4) === "1") tbaM.push("Fixatio");
    if (tbaM.length) parts.push("TBA: " + tbaM.join(", "));
    return "Filtered: " + parts.join(" + ");
  }

  function buildRitualOptions(mask) {
    const bs = mask.charAt(0) === "1";
    const ob = mask.charAt(1) === "1";
    const ath = mask.charAt(2) === "1";
    const cal = mask.charAt(3) === "1";
    const fix = mask.charAt(4) === "1";
    if (!bs && !ob && !ath && !cal && !fix) {
      return [];
    }
    const rc = DATA.rc_buckets;
    const items = [];
    if (bs) {
      for (let lv = 0; lv < 5; lv++) {
        const arr = rc.bs[lv] || [];
        if (!arr.length) continue;
        items.push({ value: "-Blood Sorcery: Level " + (lv + 1), label: "Blood Sorcery: Level " + (lv + 1), isHeader: true });
        for (const r of arr) items.push({ value: r, label: r, tag: "L" + (lv + 1) });
      }
    }
    if (ob) {
      const obSrc = bs ? rc.ob_u : rc.ob;
      for (let lv = 0; lv < 5; lv++) {
        const arr = obSrc[lv] || [];
        if (!arr.length) continue;
        items.push({ value: "-Oblivion Ceremonies: Level " + (lv + 1), label: "Oblivion Ceremonies: Level " + (lv + 1), isHeader: true });
        for (const c of arr) items.push({ value: c, label: c, tag: "L" + (lv + 1) });
      }
    }
    const methods = [
      ["Athanor Corporis", "Athanor", ath],
      ["Calcinatio", "Calcinatio", cal],
      ["Fixatio", "Fixatio", fix],
    ];
    for (const [fullM, shortM, enabled] of methods) {
      if (!enabled) continue;
      for (let lv = 0; lv < 5; lv++) {
        const arr = rc.tba[lv] || [];
        if (!arr.length) continue;
        items.push({ value: "-TBA (" + fullM + "): Level " + (lv + 1), label: "TBA (" + fullM + "): Level " + (lv + 1), isHeader: true });
        for (const f of arr) {
          const fullVal = f + " (" + shortM + ")";
          items.push({ value: fullVal, label: fullVal, tag: "L" + (lv + 1) });
        }
      }
    }
    return items;
  }

  function simpleOptions(arr) {
    const out = [];
    for (const raw of arr || []) {
      const s = String(raw || "");
      const t = s.trim();
      if (!t) continue;
      if (t.startsWith("-")) {
        out.push({ value: t, label: t.replace(/^-+/, "").trim(), isHeader: true });
      } else {
        out.push({ value: s, label: t });
      }
    }
    return out;
  }

  /* ---------- Searchable Editable Combobox Component ---------- */
  let activeMenu = null;
  document.addEventListener("click", (e) => {
    if (activeMenu && !activeMenu.wrap.contains(e.target)) {
      activeMenu.close();
    }
  });

  function createCombobox(mountEl, opts) {
    const fieldKey = opts.field;
    let items = opts.items || [];
    const editable = opts.editable !== false;
    const placeholder = opts.placeholder || "Select or type...";

    const wrap = el("div", { class: "combo-wrap" });
    const input = el("input", {
      type: "text",
      class: "combo-input",
      placeholder,
      autocomplete: "off",
    });
    if (opts.id) input.id = opts.id;
    if (!editable) {
      input.readOnly = true;
      input.classList.add("is-select-only");
    }

    const btn = el("button", {
      type: "button",
      class: "combo-btn",
      tabindex: "-1",
      "aria-label": "Toggle options",
      html: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="6 9 12 15 18 9"/></svg>',
    });
    const menu = el("div", { class: "combo-menu hidden", role: "listbox" });

    wrap.appendChild(input);
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    mountEl.innerHTML = "";
    mountEl.appendChild(wrap);

    let isOpen = false;
    let hlIdx = -1;
    let filteredEntries = [];

    function renderMenu(filterText) {
      menu.innerHTML = "";
      const q = (filterText || "").trim().toLowerCase();
      filteredEntries = [];

      if ((input.value || "").trim()) {
        const clearRow = el("div", { class: "combo-opt is-clear", text: "(Clear selection)" });
        clearRow.addEventListener("mousedown", (e) => {
          e.preventDefault();
          pick("");
        });
        menu.appendChild(clearRow);
      }

      let pendingHeader = null;
      let countSelectable = 0;

      for (const it of items) {
        if (it.isHeader) {
          pendingHeader = it;
          continue;
        }
        if (q && !it.label.toLowerCase().includes(q) && !(it.catTag && it.catTag.toLowerCase().includes(q))) continue;
        if (pendingHeader) {
          menu.appendChild(el("div", { class: "combo-opt is-header", text: pendingHeader.label }));
          pendingHeader = null;
        }
        if (it.isDisabled) {
          const disabledBadges = [];
          if (it.tag) disabledBadges.push(el("span", { class: "combo-tag", text: it.tag }));
          if (it.disabledTag) disabledBadges.push(el("span", { class: "combo-banned-tag", text: it.disabledTag }));
          const row = el("div", { class: "combo-opt is-disabled", role: "option", "aria-disabled": "true" }, [
            el("span", { class: "combo-opt-strike", text: it.label }),
            disabledBadges.length ? el("span", { class: "combo-badges" }, disabledBadges) : null,
          ]);
          row.addEventListener("mousedown", (e) => e.preventDefault());
          menu.appendChild(row);
          countSelectable++;
          continue;
        }
        const badgeNodes = [];
        if (it.catTag) badgeNodes.push(el("span", { class: "combo-cat", text: it.catTag }));
        if (it.tag) badgeNodes.push(el("span", { class: "combo-tag", text: it.tag }));
        const row = el("div", { class: "combo-opt", role: "option" }, [
          el("span", { text: it.label }),
          badgeNodes.length ? el("span", { class: "combo-badges" }, badgeNodes) : null,
        ]);
        const idx = filteredEntries.length;
        filteredEntries.push({ item: it, row });
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          pick(it.value);
        });
        row.addEventListener("mouseenter", () => setHighlight(idx));
        menu.appendChild(row);
        countSelectable++;
      }

      if (countSelectable === 0) {
        menu.appendChild(el("div", {
          class: "combo-empty",
          text: editable
            ? (items.length ? "No exact match - keep typing to use custom text" : (opts.emptyText || "Pick parent option first, or type custom text"))
            : "No matches",
        }));
      }
      hlIdx = -1;
    }

    function setHighlight(idx) {
      if (hlIdx >= 0 && filteredEntries[hlIdx]) {
        filteredEntries[hlIdx].row.classList.remove("highlighted");
      }
      hlIdx = idx;
      if (hlIdx >= 0 && filteredEntries[hlIdx]) {
        filteredEntries[hlIdx].row.classList.add("highlighted");
        filteredEntries[hlIdx].row.scrollIntoView({ block: "nearest" });
      }
    }

    function open(showAll) {
      if (activeMenu && activeMenu !== api) activeMenu.close();
      isOpen = true;
      activeMenu = api;
      renderMenu(showAll ? "" : input.value);
      menu.classList.remove("hidden");
    }

    function close() {
      isOpen = false;
      menu.classList.add("hidden");
      if (activeMenu === api) activeMenu = null;
    }

    function pick(val) {
      const cleanVal = opts.trimValue ? String(val || "").trim() : (val || "");
      input.value = cleanVal;
      STATE.fields[fieldKey] = cleanVal;
      close();
      if (opts.onChange) opts.onChange(cleanVal, true);
      scheduleSave();
      updateDotSummary();
    }

    let openedOnFocus = false;
    input.addEventListener("focus", () => {
      if (!isOpen) {
        openedOnFocus = true;
        open(true);
      }
    });
    input.addEventListener("click", () => {
      if (openedOnFocus) {
        openedOnFocus = false;
        return;
      }
      if (!editable) {
        if (isOpen) close();
        else open(true);
      } else if (!isOpen) {
        open(true);
      }
    });
    input.addEventListener("input", () => {
      if (!editable) return;
      STATE.fields[fieldKey] = input.value;
      if (!isOpen) open(false);
      else renderMenu(input.value);
      if (opts.onChange) opts.onChange(input.value, false);
      scheduleSave();
      updateDotSummary();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (!isOpen) open(true);
        else if (filteredEntries.length) setHighlight((hlIdx + 1) % filteredEntries.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (isOpen && filteredEntries.length) {
          setHighlight((hlIdx - 1 + filteredEntries.length) % filteredEntries.length);
        }
      } else if (e.key === "Enter") {
        if (isOpen && hlIdx >= 0 && filteredEntries[hlIdx]) {
          e.preventDefault();
          pick(filteredEntries[hlIdx].item.value);
        } else if (!editable && !isOpen) {
          e.preventDefault();
          open(true);
        } else {
          close();
        }
      } else if (e.key === "Escape") {
        close();
      } else if (!editable && (e.key === "Backspace" || e.key === "Delete")) {
        e.preventDefault();
        pick("");
      }
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      if (isOpen) close();
      else {
        openedOnFocus = false;
        input.focus();
        open(true);
      }
    });

    const api = {
      wrap,
      input,
      close,
      setItems(newItems) {
        items = newItems || [];
        if (isOpen) renderMenu(editable ? input.value : "");
      },
      setValue(val) {
        input.value = val || "";
        STATE.fields[fieldKey] = val || "";
      },
      getValue() {
        return input.value;
      },
      setTooltip(tip) {
        const t = String(tip || "").trim();
        if (t) {
          input.title = t;
          input.classList.add("has-tip");
        } else {
          input.removeAttribute("title");
          input.classList.remove("has-tip");
        }
      },
    };
    combos[fieldKey] = api;
    return api;
  }

  /* ---------- Clickable Dots & Contiguous Tracker Boxes ---------- */
  function createDots(mountEl, key, count, opts) {
    const fixedFirst = !!(opts && opts.fixedFirst);
    const split5 = !!(opts && opts.split5);
    const container = el("div", { class: split5 ? "dots-bp" : "dots" });
    const btns = [];
    let maxVisible = count;

    const makeDotBtn = (idx) => {
      const b = el("button", {
        type: "button",
        class: "dot" + (fixedFirst && idx === 1 ? " locked filled" : ""),
        "aria-label": key + " " + idx,
        title: fixedFirst && idx === 1 ? "First dot is permanently filled" : "Set to " + idx,
      });
      if (fixedFirst && idx === 1) {
        b.disabled = true;
      } else {
        b.addEventListener("click", () => {
          if (idx > maxVisible) return;
          const cur = STATE.dots[key] || (fixedFirst ? 1 : 0);
          const minVal = fixedFirst ? 1 : 0;
          const next = cur === idx ? Math.max(minVal, idx - 1) : idx;
          api.setValue(next);
          if (opts && opts.onChange) opts.onChange(next);
          scheduleSave();
          updateDotSummary();
        });
      }
      btns.push(b);
      return b;
    };

    if (split5 && count === 10) {
      const g1 = el("div", { class: "dots-bp-group" });
      const g2 = el("div", { class: "dots-bp-group" });
      for (let i = 1; i <= 5; i++) g1.appendChild(makeDotBtn(i));
      for (let i = 6; i <= 10; i++) g2.appendChild(makeDotBtn(i));
      container.appendChild(g1);
      container.appendChild(g2);
    } else {
      for (let i = 1; i <= count; i++) container.appendChild(makeDotBtn(i));
    }

    mountEl.innerHTML = "";
    mountEl.appendChild(container);

    let disabledAll = false;
    const api = {
      setValue(lvl) {
        const minVal = fixedFirst ? 1 : 0;
        const v = Math.max(minVal, Math.min(maxVisible, Number(lvl) || 0));
        STATE.dots[key] = v;
        btns.forEach((b, i) => {
          const idx = i + 1;
          if (fixedFirst && idx === 1) {
            b.classList.add("filled", "locked");
            return;
          }
          b.classList.toggle("filled", idx <= v);
        });
      },
      setMaxVisible(n) {
        maxVisible = Math.max(fixedFirst ? 1 : 0, Math.min(count, Number(n) || count));
        btns.forEach((b, i) => {
          const idx = i + 1;
          b.classList.toggle("dot-hidden", idx > maxVisible);
        });
        if ((STATE.dots[key] || 0) > maxVisible) {
          api.setValue(maxVisible);
        }
      },
      setDisabled(flag) {
        disabledAll = !!flag;
        btns.forEach((b, i) => {
          if (fixedFirst && i === 0) return;
          b.disabled = disabledAll;
        });
      },
    };
    dotControls[key] = api;
    api.setValue(STATE.dots[key] ?? (fixedFirst ? 1 : 0));
    return api;
  }

  function createBoxes(mountEl, key, groups, opts) {
    const total = groups * 5;
    const isHunger = !!(opts && opts.isHunger);
    const contiguous = !opts || opts.contiguous !== false;
    const row = el("div", { class: "boxes-row" });
    const btns = [];

    for (let g = 0; g < groups; g++) {
      const grp = el("div", { class: "box-group" });
      for (let j = 0; j < 5; j++) {
        const idx = g * 5 + j;
        const b = el("button", {
          type: "button",
          class: "tbox" + (isHunger ? " is-hunger" : ""),
          "aria-label": key + " box " + (idx + 1),
          title: "Set to " + (idx + 1),
        });
        b.addEventListener("click", () => {
          const arr = STATE.boxes[key];
          if (contiguous) {
            let higherOn = false;
            for (let h = idx + 1; h < total; h++) {
              if (arr[h]) { higherOn = true; break; }
            }
            const newCount = (arr[idx] && !higherOn) ? idx : (idx + 1);
            api.setCount(newCount);
          } else {
            arr[idx] = !arr[idx];
            b.classList.toggle("filled", arr[idx]);
            if (opts && opts.onChange) opts.onChange(arr);
          }
          scheduleSave();
        });
        btns.push(b);
        grp.appendChild(b);
      }
      row.appendChild(grp);
    }

    mountEl.innerHTML = "";
    mountEl.appendChild(row);

    const api = {
      setCount(n) {
        const c = Math.max(0, Math.min(total, Number(n) || 0));
        const arr = Array.from({ length: total }, (_, i) => i < c);
        STATE.boxes[key] = arr;
        btns.forEach((b, i) => b.classList.toggle("filled", arr[i]));
        if (opts && opts.onChange) opts.onChange(arr);
      },
      setArray(arr) {
        const clean = Array.from({ length: total }, (_, i) => !!(arr && arr[i]));
        STATE.boxes[key] = clean;
        btns.forEach((b, i) => b.classList.toggle("filled", clean[i]));
        if (opts && opts.onChange) opts.onChange(clean);
      },
    };
    boxControls[key] = api;
    api.setArray(STATE.boxes[key]);
    return api;
  }

  /* ---------- Reactive V5 / MBN Mechanics ---------- */
  function getResilienceBonus() {
    let bonus = 0;
    for (let d = 1; d <= 12; d++) {
      const dname = String(STATE.fields["discipline_" + d] || "").toLowerCase();
      let hasRes = false;
      if (dname.includes("fortitude")) {
        for (let p = 1; p <= 5; p++) {
          if (String(STATE.fields["discipline_" + d + "_power_" + p] || "").toLowerCase().includes("resilience")) {
            hasRes = true;
            break;
          }
        }
      }
      const dDots = STATE.dots["discipline_" + d + "_dot"] || 0;
      if (discResBadges[d]) {
        if (hasRes && dDots > 0) {
          discResBadges[d].textContent = "Resilience active: Health +" + dDots;
          discResBadges[d].classList.remove("hidden");
        } else {
          discResBadges[d].classList.add("hidden");
        }
      }
      if (hasRes) bonus += dDots;
    }
    return bonus;
  }

  function updateHealthPill() {
    const count = (STATE.boxes.health || []).filter(Boolean).length;
    document.getElementById("pill-health").textContent = count;
  }

  function updateHealthAuto() {
    const sta = STATE.dots.attr_stamina || 1;
    const res = getResilienceBonus();
    lastResBonus = res;
    boxControls.health.setCount(sta + 3 + res);
    updateHealthPill();
  }

  function checkResilienceChange() {
    const res = getResilienceBonus();
    if (res !== lastResBonus) {
      updateHealthAuto();
    } else {
      updateHealthPill();
    }
  }

  function updateWillpowerPill() {
    const count = (STATE.boxes.willpower || []).filter(Boolean).length;
    document.getElementById("pill-willpower").textContent = count;
  }

  function updateWillpowerAuto() {
    const com = STATE.dots.attr_composure || 1;
    const res = STATE.dots.attr_resolve || 1;
    boxControls.willpower.setCount(com + res);
    updateWillpowerPill();
  }

  function syncHumanityTenetsUI(humOverride) {
    const hum = humOverride !== undefined && humOverride !== null
      ? humOverride
      : (STATE.boxes.humanity || []).filter(Boolean).length;
    const h8 = (DATA.dropdowns.humanity_8_tenet && DATA.dropdowns.humanity_8_tenet[1]) || "";
    const h9 = (DATA.dropdowns.humanity_9_tenet && DATA.dropdowns.humanity_9_tenet[1]) || "";

    const c8 = combos.tenet_5_humanity8;
    if (c8 && h8) {
      const v8 = String(STATE.fields.tenet_5_humanity8 || "").trim();
      if (hum >= 8) {
        if (!v8) c8.setValue(h8);
      } else if (v8 === h8) {
        c8.setValue("");
      }
    }
    const c9 = combos.tenet_6_humanity9;
    if (c9 && h9) {
      const v9 = String(STATE.fields.tenet_6_humanity9 || "").trim();
      if (hum >= 9) {
        if (!v9) c9.setValue(h9);
      } else if (v9 === h9) {
        c9.setValue("");
      }
    }
  }

  function updateHumanityAuto() {
    const aKey = canonAge(STATE.fields.age);
    const pKey = canonPredator(STATE.fields.predator);
    const cKey = canonClan(STATE.fields.clan);
    const isMortal = aKey === "Mortal" || cKey === "Mortal" || cKey === "Ghoul";
    let hum = 7;
    if (isMortal) {
      hum = 8;
    } else {
      if (aKey === "Ancillae") hum = 6;
      const mods = DATA.config.predator_humanity_mods || {};
      if (pKey && Object.prototype.hasOwnProperty.call(mods, pKey)) {
        hum += mods[pKey];
      }
    }
    hum = Math.max(1, Math.min(9, hum));
    boxControls.humanity.setCount(hum);
    syncHumanityTenetsUI(hum);
  }

  function onAgeChanged(rawAge) {
    const mode = ageMode(rawAge);
    const aKey = canonAge(rawAge);
    const ageChanged = aKey !== lastAgeKey;
    if (ageChanged) lastAgeKey = aKey;

    if (mode !== lastAgeMode) {
      lastAgeMode = mode;
      const clanOpts = simpleOptions(getClanListForMode(mode));
      const cc = combos.clan;
      if (cc) {
        cc.setItems(clanOpts);
        const prevClan = canonClan(STATE.fields.clan);
        const valid = prevClan && clanOpts.some((o) => o.value === prevClan);
        if (prevClan && !valid) {
          cc.setValue("");
          onClanChanged("", true);
        }
      }
    }
    if (ageChanged) {
      updateHumanityAuto();
      if (sharedMode) updateSharedBannerTitle();
    }
  }

  function onPredatorChanged(rawPred) {
    const pKey = canonPredator(rawPred);
    if (pKey === lastPredKey) return;
    lastPredKey = pKey;
    updateHumanityAuto();
    refreshHuntingUI();
  }

  function computeHuntingPoolDice(poolText) {
    const s = String(poolText || "").trim();
    if (!s || s.toLowerCase() === "n/a" || !s.includes("+")) return null;
    const attrSet = new Set();
    for (const cat of Object.keys(DATA.config.attributes)) {
      for (const a of DATA.config.attributes[cat]) attrSet.add(a.toLowerCase());
    }
    const skillMap = {};
    for (const cat of Object.keys(DATA.config.skills)) {
      for (const sk of DATA.config.skills[cat]) {
        skillMap[sk.toLowerCase()] = "skill_" + sk.toLowerCase().replace(/\s+/g, "_");
      }
    }
    let total = 0;
    let partsFound = 0;
    for (const rawPart of s.split("+")) {
      const part = rawPart.trim().toLowerCase();
      if (!part) continue;
      if (attrSet.has(part)) {
        total += STATE.dots["attr_" + part] || 1;
        partsFound++;
      } else if (skillMap[part]) {
        total += STATE.dots[skillMap[part]] || 0;
        partsFound++;
      } else if (part === "fame") {
        let bestFame = 0;
        for (let b = 1; b <= 10; b++) {
          const bn = String(STATE.fields["background_" + b] || "").trim().toLowerCase();
          if (bn === "fame" || bn.startsWith("fame ")) {
            const d = STATE.dots["background_" + b + "_dot"] || 0;
            if (d > bestFame) bestFame = d;
          }
        }
        total += bestFame;
        partsFound++;
      }
    }
    return partsFound >= 2 ? total : null;
  }

  function buildHuntingOptions() {
    const activePt = canonPredator(STATE.fields.predator);
    const out = [];
    for (const raw of DATA.dropdowns.hunting_pools || []) {
      const trimmed = String(raw || "").trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("-")) {
        const ptName = trimmed.slice(1).trim();
        const isMine = activePt && ptName.toLowerCase() === activePt.toLowerCase();
        out.push({
          value: trimmed,
          label: isMine ? ptName + " (Your Predator Type)" : ptName,
          isHeader: true,
        });
      } else {
        const dice = computeHuntingPoolDice(trimmed);
        out.push({
          value: trimmed,
          label: trimmed,
          tag: dice !== null ? dice + " dice" : "",
        });
      }
    }
    return out;
  }

  function refreshHuntingUI() {
    if (!DATA || !STATE) return;
    if (combos.hunting) {
      combos.hunting.setItems(buildHuntingOptions());
    }
    const pill = document.getElementById("pill-hunting-dice");
    if (!pill) return;
    const cur = String(STATE.fields.hunting || "").trim();
    const dice = computeHuntingPoolDice(cur);
    if (dice !== null) {
      pill.textContent = dice + " dice";
      pill.classList.remove("hidden");
    } else {
      pill.classList.add("hidden");
    }
  }

  function updateBloodPotencyAuto(bpVal) {
    const bp = Number(bpVal) || 0;
    document.getElementById("pill-bp").textContent = "BP " + bp;
    const row = DATA.config.blood_potency_table[String(bp)];
    if (!row) return;
    for (const [k, v] of Object.entries(row)) {
      const fk = "bp_" + k;
      STATE.fields[fk] = v;
      const inp = document.querySelector('[data-field="' + fk + '"]');
      if (inp) inp.value = v;
    }
  }

  function hasTwiceCursed() {
    for (let i = 1; i <= 7; i++) {
      const s = String(STATE.fields["flaw_" + i] || "").toLowerCase();
      if (s.includes("twice-cursed") || s.includes("twice cursed")) return true;
    }
    return false;
  }

  function updateSireLabelUI(clanKey) {
    const isGhoul = clanKey === "Ghoul";
    const lbl = document.getElementById("lbl-sire");
    const inp = document.getElementById("f-sire");
    lbl.textContent = isGhoul ? "Domitor" : "Sire";
    inp.placeholder = isGhoul ? "Domitor name" : "Sire name";
  }

  function applyTraitDotsUI(cat, fieldName, dotKey, maxDots, rawVal, preserveDots) {
    const s = String(rawVal || "").trim();
    const key = resolveTraitKey(cat, s);
    const notesMap = DATA.trait_notes && DATA.trait_notes[cat];
    const tip = (key && notesMap && notesMap[key]) ? notesMap[key] : "";
    if (combos[fieldName]) combos[fieldName].setTooltip(tip);

    if (!s) {
      if (!preserveDots && lastTraitKey[fieldName]) {
        lastTraitKey[fieldName] = "";
        if (dotControls[dotKey]) dotControls[dotKey].setValue(0);
      }
      return;
    }
    if (!key) {
      lastTraitKey[fieldName] = "";
      return;
    }
    if (!preserveDots && lastTraitKey[fieldName] === key) return;
    lastTraitKey[fieldName] = key;
    if (!preserveDots && dotControls[dotKey]) {
      const d = DATA.trait_dots[cat][key];
      if (d !== undefined && d !== null) {
        dotControls[dotKey].setValue(Math.min(maxDots, d));
      }
    }
  }

  function applyClanTraitsUI(clanKey, preserveAll) {
    lastTraitsClan = clanKey;
    const mOpts = buildTraitOptions("m", DATA.traits.mb, DATA.traits.me, clanKey);
    const fOpts = buildTraitOptions("f", DATA.traits.fb, DATA.traits.fe, clanKey);

    const pillText = clanKey ? clanKey : "Universal";
    document.getElementById("pill-merit-clan").textContent = pillText + " (" + mOpts.length + ")";
    document.getElementById("pill-flaw-clan").textContent = pillText + " (" + fOpts.length + ")";

    for (let i = 1; i <= 7; i++) {
      const mc = combos["merit_" + i];
      if (mc) {
        mc.setItems(mOpts);
        const mVal = STATE.fields["merit_" + i] || "";
        if (!preserveAll && isDisallowedTraitVal(mVal, DATA.traits.me, clanKey)) {
          mc.setValue("");
          mc.setTooltip("");
          lastTraitKey["merit_" + i] = "";
          dotControls["merit_" + i + "_dot"].setValue(0);
        }
      }
      const fc = combos["flaw_" + i];
      if (fc) {
        fc.setItems(fOpts);
        const fVal = STATE.fields["flaw_" + i] || "";
        if (!preserveAll && isDisallowedTraitVal(fVal, DATA.traits.fe, clanKey)) {
          fc.setValue("");
          fc.setTooltip("");
          lastTraitKey["flaw_" + i] = "";
          dotControls["flaw_" + i + "_dot"].setValue(0);
        }
      }
    }
    lastTwiceCursed = hasTwiceCursed();
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !lastTwiceCursed);
  }

  function applyClanBloodlinesUI(clanKey, preserveAll) {
    if (!preserveAll && clanKey === lastBloodlineClan) return;
    lastBloodlineClan = clanKey;
    const blOpts = buildBloodlineOptions(clanKey);
    const pill = document.getElementById("pill-bloodline-clan");
    if (pill) {
      if (clanKey === "Mortal" || clanKey === "Ghoul") {
        pill.textContent = "Unavailable (" + clanKey + ")";
      } else if (clanKey) {
        pill.textContent = clanKey + " (" + blOpts.length + ")";
      } else {
        pill.textContent = "All Kindred (" + blOpts.length + ")";
      }
    }
    const c4 = combos.loresheet_4_name;
    if (!c4) return;
    c4.setItems(blOpts);
    const prev = String(STATE.fields.loresheet_4_name || "").trim();
    const blMap = DATA.bloodline_clans || {};
    const dis = !preserveAll && prev && Object.prototype.hasOwnProperty.call(blMap, prev) && !bloodlineAllowedForClan(prev, clanKey);
    if (dis) {
      c4.setValue("");
      applyLoresheetUI(4, "", true, false);
    }
  }

  function hasBaneFlaw() {
    for (let i = 1; i <= 7; i++) {
      const f = String(STATE.fields["flaw_" + i] || "").toLowerCase();
      const m = String(STATE.fields["merit_" + i] || "").toLowerCase();
      if (f.includes("clan curse") || f.includes("baneful blood") || m.includes("clan curse") || m.includes("baneful blood")) {
        return true;
      }
    }
    return false;
  }

  function needsBaneClanSelector(clanKey) {
    return (clanKey === "Thin-Blooded" || clanKey === "Caitiff" || clanKey === "Ghoul") && hasBaneFlaw();
  }

  function getBaneClanOptions() {
    const excluded = new Set(["Caitiff", "Thin-Blooded", "Mortal", "Ghoul"]);
    const clans = Object.keys(DATA.clan_banes || {})
      .filter((c) => !excluded.has(c))
      .sort((a, b) => a.localeCompare(b));
    return clans.map((c) => ({ value: c, label: c }));
  }

  function syncBaneClanSelectorUI(clanKey, preserveVal) {
    const wrap = document.getElementById("wrap-bane-clan");
    const show = needsBaneClanSelector(clanKey);
    if (wrap) wrap.classList.toggle("hidden", !show);
    if (!show && !preserveVal && STATE.fields.bane_clan) {
      STATE.fields.bane_clan = "";
      if (combos.bane_clan) combos.bane_clan.setValue("");
    }
    return show;
  }

  function updateClanBaneUI(clanKey, allowClear) {
    const tc = hasTwiceCursed();
    lastTwiceCursed = tc;
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !tc);
    syncBaneClanSelectorUI(clanKey, true);

    const setBaneVal = (txt) => {
      const clean = String(txt || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      STATE.fields.clan_bane = clean;
      const ta = document.querySelector('[data-field="clan_bane"]');
      if (ta) ta.value = clean;
    };

    const usesPicker = syncBaneClanSelectorUI(clanKey, false);
    const effectiveClan = usesPicker ? canonClan(STATE.fields.bane_clan) : clanKey;

    if (usesPicker) {
      if (!effectiveClan) {
        if (allowClear) setBaneVal("");
        return;
      }
      const entry = DATA.clan_banes[effectiveClan];
      if (!entry) return;
      const isAlt = !!STATE.checks.clan_alt_bane;
      const raw = tc ? entry.b : (isAlt ? entry.a : entry.s);
      setBaneVal(Array.isArray(raw) ? raw.join("\n") : raw);
      return;
    }

    if (!effectiveClan || effectiveClan === "Ghoul" || effectiveClan === "Mortal") {
      if (allowClear || effectiveClan === "Ghoul" || effectiveClan === "Mortal") setBaneVal("");
      return;
    }
    const entry = DATA.clan_banes[effectiveClan];
    if (!entry) return;
    const isAlt = !!STATE.checks.clan_alt_bane;
    const raw = tc ? entry.b : (isAlt ? entry.a : entry.s);
    setBaneVal(Array.isArray(raw) ? raw.join("\n") : raw);
  }

  function onClanChanged(rawClan, committed) {
    const clanKey = canonClan(rawClan);
    updateSireLabelUI(clanKey);
    if (clanKey !== lastTraitsClan) {
      applyClanTraitsUI(clanKey, false);
    }
    applyClanBloodlinesUI(clanKey, false);
    const isMortalClan = clanKey === "Mortal" || clanKey === "Ghoul";
    if (isMortalClan !== lastMortalClan) {
      lastMortalClan = isMortalClan;
      if (canonAge(STATE.fields.age) !== "Mortal") {
        updateHumanityAuto();
      }
    }
    updateClanBaneUI(clanKey, committed || !rawClan.trim());
    if (sharedMode) updateSharedBannerTitle();
    else renderCharTabs();
  }

  function onMeritChanged(idx, val) {
    applyTraitDotsUI("m", "merit_" + idx, "merit_" + idx + "_dot", 5, val, false);
    const clanKey = canonClan(STATE.fields.clan);
    const hadWrap = document.getElementById("wrap-bane-clan");
    const wasVisible = hadWrap && !hadWrap.classList.contains("hidden");
    const nowNeeds = needsBaneClanSelector(clanKey);
    if (wasVisible !== nowNeeds) {
      updateClanBaneUI(clanKey, true);
      if (nowNeeds) showToast("Bane Clan picker unlocked in Clan Bane on Page 1.", "success");
    }
  }

  function onFlawChanged(idx, val) {
    applyTraitDotsUI("f", "flaw_" + idx, "flaw_" + idx + "_dot", 5, val, false);
    const tc = hasTwiceCursed();
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !tc);
    const clanKey = canonClan(STATE.fields.clan);
    const wrap = document.getElementById("wrap-bane-clan");
    const wasVisible = wrap && !wrap.classList.contains("hidden");
    const nowNeeds = needsBaneClanSelector(clanKey);
    if (wasVisible !== nowNeeds) {
      lastTwiceCursed = tc;
      updateClanBaneUI(clanKey, true);
      if (nowNeeds) showToast("Bane Clan picker unlocked in Clan Bane on Page 1.", "success");
    } else if (tc !== lastTwiceCursed) {
      lastTwiceCursed = tc;
      const eff = nowNeeds ? canonClan(STATE.fields.bane_clan) : clanKey;
      if (eff && DATA.clan_banes[eff]) {
        updateClanBaneUI(clanKey, false);
      }
    }
  }

  function updateBgAllyUI(bIdx, rawVal, preserveDots) {
    const ally = isAllyBg(rawVal);
    if (!preserveDots && lastBgAlly[bIdx] === ally) return;
    lastBgAlly[bIdx] = ally;

    const effCtrl = dotControls["background_" + bIdx + "_dot"];
    const relCtrl = dotControls["background_" + bIdx + "_rel_dot"];
    const bar = bgAllyDom[bIdx];

    if (ally) {
      if (effCtrl) effCtrl.setMaxVisible(4);
      if (bar) bar.classList.remove("hidden");
      if (relCtrl && !preserveDots) {
        if ((STATE.dots["background_" + bIdx + "_rel_dot"] || 0) < 1) {
          relCtrl.setValue(1);
        }
      }
    } else {
      if (effCtrl) effCtrl.setMaxVisible(5);
      if (bar) bar.classList.add("hidden");
      if (relCtrl && !preserveDots) relCtrl.setValue(1);
    }
  }

  function updateMobileHavenUI(hIdx, preserveAll) {
    const isMob = !!STATE.checks["haven_" + hIdx + "_mobile"];
    if (!preserveAll && lastMobileHaven[hIdx] === isMob) return;
    lastMobileHaven[hIdx] = isMob;

    const hmOpts = buildHavenTraitOptions("hm", DATA.haven_traits.mb, DATA.haven_traits.mm, isMob);
    const hfOpts = buildHavenTraitOptions("hf", DATA.haven_traits.fb, DATA.haven_traits.fm, isMob);

    for (let i = 1; i <= 4; i++) {
      const fn = "haven_" + hIdx + "_merit_" + i;
      const c = combos[fn];
      if (!c) continue;
      c.setItems(hmOpts);
      const prev = STATE.fields[fn] || "";
      if (!preserveAll && !isMob && isMobileOnlyHavenVal(prev, DATA.haven_traits.mm)) {
        c.setValue("");
        c.setTooltip("");
        lastTraitKey[fn] = "";
        dotControls[fn + "_dot"].setValue(0);
      }
    }
    for (let j = 1; j <= 3; j++) {
      const fn = "haven_" + hIdx + "_flaw_" + j;
      const c = combos[fn];
      if (!c) continue;
      c.setItems(hfOpts);
      const prev = STATE.fields[fn] || "";
      if (!preserveAll && !isMob && isMobileOnlyHavenVal(prev, DATA.haven_traits.fm)) {
        c.setValue("");
        c.setTooltip("");
        lastTraitKey[fn] = "";
        dotControls[fn + "_dot"].setValue(0);
      }
    }
  }

  function buildLoresheetPowerOptions(blockIdx, chosenName) {
    const cat = blockIdx === 4 ? "bloodline" : "general";
    const key = String(chosenName || "").trim();
    const rows = key && DATA.loresheets[cat] ? DATA.loresheets[cat][key] : null;
    if (!rows) return [];
    const items = [];
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i];
      if (!p) continue;
      const tier = i + 1;
      if (p[1] === 1) {
        items.push({
          value: p[0],
          label: p[0],
          tag: tier + "\u25CF",
          isDisabled: true,
          disabledTag: "BANNED POWER",
        });
      } else {
        items.push({
          value: p[0],
          label: p[0],
          tag: tier + "\u25CF",
        });
      }
    }
    return items;
  }

  function applyLoresheetUI(blockIdx, chosenName, allowClear, preserveExisting) {
    const key = String(chosenName || "").trim();
    const prevKey = lastLoresheetPerBlock[blockIdx] || "";
    const changed = key !== prevKey;
    const opts = buildLoresheetPowerOptions(blockIdx, key);

    for (let r = 1; r <= 5; r++) {
      const entryKey = "loresheet_" + blockIdx + "_entry_" + r;
      const dotKey = entryKey + "_dot";
      const ec = combos[entryKey];
      if (ec) ec.setItems(opts);

      if (!preserveExisting && ((changed && prevKey) || (!key && allowClear))) {
        if (ec) ec.setValue("");
        else STATE.fields[entryKey] = "";
        if (dotControls[dotKey]) dotControls[dotKey].setValue(0);
      }
    }

    if (key || allowClear || preserveExisting) {
      lastLoresheetPerBlock[blockIdx] = key;
    }
  }

  function onLoresheetEntryChanged(blockIdx, rowIdx, rawVal) {
    const entryKey = "loresheet_" + blockIdx + "_entry_" + rowIdx;
    const dotKey = entryKey + "_dot";
    const s = String(rawVal || "").trim();
    if (!s) {
      if (dotControls[dotKey]) dotControls[dotKey].setValue(0);
      return;
    }
    const cat = blockIdx === 4 ? "bloodline" : "general";
    const lsKey = String(STATE.fields["loresheet_" + blockIdx + "_name"] || "").trim();
    const rows = lsKey && DATA.loresheets[cat] ? DATA.loresheets[cat][lsKey] : null;
    if (!rows) return;
    const lo = s.toLowerCase();
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i];
      if (p && p[1] !== 1 && String(p[0] || "").toLowerCase() === lo) {
        if (dotControls[dotKey]) dotControls[dotKey].setValue(i + 1);
        return;
      }
    }
  }

  function updatePowerTooltipUI(discIdx, lvl, val) {
    const fn = "discipline_" + discIdx + "_power_" + lvl;
    const s = String(val || "").trim();
    const notes = DATA.discipline_power_notes || {};
    const tip = s && notes[s] ? notes[s] : "";
    if (combos[fn]) combos[fn].setTooltip(tip);
  }

  function syncRitualChoicesUI(forceUpdate) {
    const mask = getRitualMask();
    const emptyHint = document.getElementById("ritual-empty-hint");
    if (emptyHint) emptyHint.classList.toggle("hidden", mask !== "00000");
    if (!forceUpdate && mask === lastRitMask) return;
    lastRitMask = mask;
    const opts = buildRitualOptions(mask);
    const pill = document.getElementById("pill-ritual-filter");
    if (pill) pill.textContent = formatRitualMaskLabel(mask);
    for (let slot = 1; slot <= 20; slot++) {
      if (combos["ritual_" + slot]) combos["ritual_" + slot].setItems(opts);
    }
  }

  function applyRitualUI(slot, rawVal, preserveLevel) {
    const s = String(rawVal || "").trim();
    const base = stripTbaMethod(s);
    const notes = DATA.ritual_notes || {};
    const lvls = DATA.ritual_levels_map || {};
    const tip = (s && notes[s]) ? notes[s] : ((base && notes[base]) ? notes[base] : "");
    if (combos["ritual_" + slot]) combos["ritual_" + slot].setTooltip(tip);

    if (!s) {
      if (!preserveLevel && lastRitualKey[slot]) {
        lastRitualKey[slot] = "";
        if (combos["ritual_level_" + slot]) combos["ritual_level_" + slot].setValue("");
      }
      return;
    }
    if (!preserveLevel && lastRitualKey[slot] === s) return;
    lastRitualKey[slot] = s;
    if (!preserveLevel && combos["ritual_level_" + slot]) {
      const k = Object.prototype.hasOwnProperty.call(lvls, s)
        ? s
        : (Object.prototype.hasOwnProperty.call(lvls, base) ? base : "");
      if (k && lvls[k]) {
        combos["ritual_level_" + slot].setValue(lvls[k]);
      }
    }
  }

  function applyDisciplineUI(discIdx, rawDisc, allowClear, preservePowers) {
    const key = findDiscKey(rawDisc);
    const prevKey = lastDiscPerBlock[discIdx] || "";
    const changed = key !== prevKey;

    if (!String(rawDisc || "").trim()) {
      if (allowClear && prevKey) {
        lastDiscPerBlock[discIdx] = "";
        for (let lvl = 1; lvl <= 5; lvl++) {
          const pc = combos["discipline_" + discIdx + "_power_" + lvl];
          pc.setItems([]);
          if (!preservePowers) {
            pc.setValue("");
            pc.setTooltip("");
          }
        }
      }
      checkResilienceChange();
      syncRitualChoicesUI(false);
      return;
    }

    if (!key) {
      if (prevKey) {
        lastDiscPerBlock[discIdx] = "";
        for (let lvl = 1; lvl <= 5; lvl++) {
          combos["discipline_" + discIdx + "_power_" + lvl].setItems([]);
        }
      }
      checkResilienceChange();
      syncRitualChoicesUI(false);
      return;
    }

    lastDiscPerBlock[discIdx] = key;
    for (let lvl = 1; lvl <= 5; lvl++) {
      const pc = combos["discipline_" + discIdx + "_power_" + lvl];
      pc.setItems(buildDiscPowerOptions(key, lvl));
      if (changed && !preservePowers) {
        pc.setValue("");
        pc.setTooltip("");
      } else {
        updatePowerTooltipUI(discIdx, lvl, STATE.fields["discipline_" + discIdx + "_power_" + lvl]);
      }
    }
    checkResilienceChange();
    syncRitualChoicesUI(false);
  }

  function updateDotSummary() {
    let attr = 0, skills = 0, adv = 0, disc = 0;
    for (const cat of Object.keys(DATA.config.attributes)) {
      for (const a of DATA.config.attributes[cat]) attr += STATE.dots["attr_" + a.toLowerCase()] || 1;
    }
    for (const cat of Object.keys(DATA.config.skills)) {
      for (const s of DATA.config.skills[cat]) skills += STATE.dots["skill_" + s.toLowerCase().replace(/\s+/g, "_")] || 0;
    }
    for (let i = 1; i <= 7; i++) {
      const mVal = String(STATE.fields["merit_" + i] || "").trim();
      if (!isThinBloodTrait("m", mVal)) {
        adv += STATE.dots["merit_" + i + "_dot"] || 0;
      }
    }
    for (let b = 1; b <= 10; b++) {
      const bName = STATE.fields["background_" + b] || "";
      const bd = STATE.dots["background_" + b + "_dot"] || 0;
      if (!isBgFlawName(bName)) {
        adv += bd;
        if (isAllyBg(bName)) {
          adv += Math.max(0, (STATE.dots["background_" + b + "_rel_dot"] || 1) - 1);
        }
      }
    }
    for (let h = 1; h <= 2; h++) {
      adv += STATE.dots["haven_" + h + "_rating_dot"] || 0;
      for (let i = 1; i <= 4; i++) adv += STATE.dots["haven_" + h + "_merit_" + i + "_dot"] || 0;
    }
    for (let b = 1; b <= 4; b++) {
      for (let r = 1; r <= 5; r++) {
        adv += STATE.dots["loresheet_" + b + "_entry_" + r + "_dot"] || 0;
      }
    }
    for (let d = 1; d <= 12; d++) disc += STATE.dots["discipline_" + d + "_dot"] || 0;

    document.getElementById("sum-attr").textContent = attr;
    document.getElementById("sum-skills").textContent = skills;
    document.getElementById("sum-adv").textContent = adv;
    document.getElementById("sum-disc").textContent = disc;
    refreshHuntingUI();
    updateCCGuide();
  }

  /* ---------- Live Character Creation (CC) Guide & Trackers ---------- */
  const CC_CLAN_DISCIPLINES = {
    "Banu Haqim": ["Blood Sorcery", "Celerity", "Obfuscate"],
    "Brujah": ["Celerity", "Potence", "Presence"],
    "Gangrel": ["Animalism", "Fortitude", "Protean"],
    "Hecata": ["Auspex", "Fortitude", "Oblivion"],
    "Lasombra": ["Dominate", "Oblivion", "Potence"],
    "Malkavian": ["Auspex", "Dominate", "Obfuscate"],
    "Ministry": ["Obfuscate", "Presence", "Protean"],
    "Nosferatu": ["Animalism", "Obfuscate", "Potence"],
    "Ravnos": ["Animalism", "Obfuscate", "Presence"],
    "Salubri": ["Auspex", "Dominate", "Fortitude"],
    "Toreador": ["Auspex", "Celerity", "Presence"],
    "Tremere": ["Auspex", "Blood Sorcery", "Dominate"],
    "Tzimisce": ["Animalism", "Dominate", "Protean"],
    "Ventrue": ["Dominate", "Fortitude", "Presence"],
  };

  const CC_SKILL_PRESETS = {
    joat: {
      id: "joat",
      name: "Jack of All Trades",
      short: "1x3, 8x2, 10x1",
      dots: 29,
      skills: 19,
      arr: [3, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    balanced: {
      id: "balanced",
      name: "Balanced",
      short: "3x3, 5x2, 7x1",
      dots: 26,
      skills: 15,
      arr: [3, 3, 3, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    specialist: {
      id: "specialist",
      name: "Specialist",
      short: "1x4, 3x3, 3x2, 3x1",
      dots: 22,
      skills: 10,
      arr: [4, 3, 3, 3, 2, 2, 2, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
  };

  // All 17 allowed Montreal by Night Predator Types (from Corebook, Players Guide & Hunting in Montreal)
  const CC_PREDATOR_TYPES = {
    "Alleycat": {
      specs: [
        { skill: "intimidation", match: ["stickup", "stickups", "stick-up", "stick-ups", "stick up", "stick ups"] },
        { skill: "brawl", match: ["grappling", "grapple"] },
      ],
      specLabel: "Intimidation (Stickups) or Brawl (Grappling)",
      discs: ["Celerity", "Potence"],
      advDots: 3,
      advLabel: "Contacts 3 (Criminal)",
      flawDots: 0,
      havenFlawDots: 0,
      flawLabel: "None (-1 Humanity)",
      bpBonus: 0,
    },
    "Bagger": {
      specs: [
        { skill: "larceny", match: ["lockpicking", "lock picking", "lock-picking", "lockpick", "locks"] },
        { skill: "streetwise", match: ["black market", "blackmarket", "black-market"] },
      ],
      specLabel: "Larceny (Lockpicking) or Streetwise (Black Market)",
      discs: ["Obfuscate", "Blood Sorcery", "Oblivion"],
      advDots: 3,
      advLabel: "Iron Gullet 3",
      flawDots: 2,
      havenFlawDots: 0,
      flawLabel: "Enemy 2",
      bpBonus: 0,
    },
    "Blood Leech": {
      specs: [
        { skill: "brawl", match: ["kindred", "vampire", "vampires", "cainite", "cainites"] },
        { skill: "stealth", match: ["kindred", "vampire", "vampires", "cainite", "cainites"] },
      ],
      specLabel: "Brawl (Kindred) or Stealth (Against Kindred)",
      discs: ["Celerity", "Protean"],
      advDots: 0,
      advLabel: "+1 Blood Potency",
      flawDots: 4,
      havenFlawDots: 0,
      flawLabel: "Dark Secret 2 (Diablerist) or Shunned 2, plus Prey Exclusion 2 (Mortals)",
      bpBonus: 1,
    },
    "Cleaver": {
      specs: [
        { skill: "persuasion", match: ["gaslighting", "gaslight"] },
        { skill: "subterfuge", match: ["coverup", "coverups", "cover-up", "cover-ups", "cover up", "cover ups"] },
      ],
      specLabel: "Persuasion (Gaslighting) or Subterfuge (Coverups)",
      discs: ["Animalism", "Dominate"],
      advDots: 2,
      advLabel: "Herd 2",
      flawDots: 1,
      havenFlawDots: 0,
      flawLabel: "Dark Secret 1 (Cleaver)",
      bpBonus: 0,
    },
    "Consensualist": {
      specs: [
        { skill: "medicine", match: ["phlebotomy"] },
        { skill: "persuasion", match: ["victim", "victims"] },
      ],
      specLabel: "Medicine (Phlebotomy) or Persuasion (Victims)",
      discs: ["Auspex", "Fortitude"],
      advDots: 0,
      advLabel: "None (+1 Humanity)",
      flawDots: 2,
      havenFlawDots: 0,
      flawLabel: "Dark Secret 1 (Masquerade Breacher) + Prey Exclusion 1 (Non-consenting)",
      bpBonus: 0,
    },
    "Extortionist": {
      specs: [
        { skill: "intimidation", match: ["coercion", "coerce"] },
        { skill: "larceny", match: ["security"] },
      ],
      specLabel: "Intimidation (Coercion) or Larceny (Security)",
      discs: ["Dominate", "Potence"],
      advDots: 3,
      advLabel: "3 dots split between Contacts and Resources",
      flawDots: 2,
      havenFlawDots: 0,
      flawLabel: "Enemy 2",
      bpBonus: 0,
    },
    "Farmer": {
      specs: [
        { skill: "animal_ken", match: null },
        { skill: "survival", match: ["hunting", "hunt"] },
      ],
      specLabel: "Animal Ken (Specific Animal) or Survival (Hunting)",
      discs: ["Animalism", "Protean"],
      advDots: 0,
      advLabel: "None (+1 Humanity)",
      flawDots: 2,
      havenFlawDots: 0,
      flawLabel: "Feeding Flaw: Vegan / Farmer 2",
      bpBonus: 0,
    },
    "Graverobber": {
      specs: [
        { skill: "occult", match: ["grave ritual", "grave rituals", "graves", "grave"] },
        { skill: "medicine", match: ["cadaver", "cadavers", "corpse", "corpses"] },
      ],
      specLabel: "Occult (Grave Rituals) or Medicine (Cadavers)",
      discs: ["Fortitude", "Oblivion"],
      advDots: 4,
      advLabel: "Iron Gullet 3 + Haven 1",
      flawDots: 2,
      havenFlawDots: 0,
      flawLabel: "Obvious Predator 2",
      bpBonus: 0,
    },
    "Grim Reaper": {
      specs: [
        { skill: "awareness", match: ["death"] },
        { skill: "larceny", match: ["forgery", "forging"] },
      ],
      specLabel: "Awareness (Death) or Larceny (Forgery)",
      discs: ["Auspex", "Oblivion"],
      advDots: 1,
      advLabel: "Allies 1 or Influence 1 (Medical)",
      flawDots: 1,
      havenFlawDots: 0,
      flawLabel: "Prey Exclusion 1 (Healthy Mortals)",
      bpBonus: 0,
    },
    "Montero": {
      specs: [
        { skill: "leadership", match: ["hunting pack", "pack"] },
        { skill: "stealth", match: ["stakeout", "stakeouts", "stake-out", "stake out"] },
      ],
      specLabel: "Leadership (Hunting Pack) or Stealth (Stakeout)",
      discs: ["Dominate", "Obfuscate"],
      advDots: 2,
      advLabel: "Retainers 2",
      flawDots: 0,
      havenFlawDots: 0,
      flawLabel: "None (-1 Humanity)",
      bpBonus: 0,
    },
    "Osiris": {
      specs: [
        { skill: "occult", match: null },
        { skill: "performance", match: null },
      ],
      specLabel: "Occult (Specific Tradition) or Performance (Specific Field)",
      discs: ["Presence", "Blood Sorcery"],
      advDots: 3,
      advLabel: "3 dots split between Fame and Herd",
      flawDots: 2,
      havenFlawDots: 0,
      flawLabel: "2 dots split between Enemies and Mythic Flaws",
      bpBonus: 0,
    },
    "Pursuer": {
      specs: [
        { skill: "investigation", match: ["profiling", "profile"] },
        { skill: "stealth", match: ["shadowing", "shadow"] },
      ],
      specLabel: "Investigation (Profiling) or Stealth (Shadowing)",
      discs: ["Animalism", "Auspex"],
      advDots: 2,
      advLabel: "Bloodhound 1 + Contacts 1",
      flawDots: 0,
      havenFlawDots: 0,
      flawLabel: "None (-1 Humanity)",
      bpBonus: 0,
    },
    "Roadside Killer": {
      specs: [
        { skill: "survival", match: ["the road", "road"] },
        { skill: "investigation", match: ["vampire cant", "cant"] },
      ],
      specLabel: "Survival (The Road) or Investigation (Vampire Cant)",
      discs: ["Fortitude", "Protean"],
      advDots: 2,
      advLabel: "Migrating Herd 2",
      flawDots: 1,
      havenFlawDots: 0,
      flawLabel: "Prey Exclusion 1 (Locals)",
      bpBonus: 0,
    },
    "Sandman": {
      specs: [
        { skill: "medicine", match: ["anesthetic", "anesthetics", "anaesthetic", "anaesthetics"] },
        { skill: "stealth", match: ["break-in", "break-ins", "break in", "break ins", "breakin", "breaking in"] },
      ],
      specLabel: "Medicine (Anesthetics) or Stealth (Break-in)",
      discs: ["Auspex", "Obfuscate"],
      advDots: 1,
      advLabel: "Resources 1",
      flawDots: 0,
      havenFlawDots: 0,
      flawLabel: "None",
      bpBonus: 0,
    },
    "Scene Queen": {
      specs: [
        { skill: "etiquette", match: null },
        { skill: "leadership", match: null },
        { skill: "streetwise", match: null },
      ],
      specLabel: "Etiquette, Leadership, or Streetwise (Specific Scene)",
      discs: ["Dominate", "Potence"],
      advDots: 2,
      advLabel: "Fame 1 + Contacts 1",
      flawDots: 1,
      havenFlawDots: 0,
      flawLabel: "Disliked 1 or Prey Exclusion 1",
      bpBonus: 0,
    },
    "Siren": {
      specs: [
        { skill: "persuasion", match: ["seduction", "seduce"] },
        { skill: "subterfuge", match: ["seduction", "seduce"] },
      ],
      specLabel: "Persuasion (Seduction) or Subterfuge (Seduction)",
      discs: ["Fortitude", "Presence"],
      advDots: 2,
      advLabel: "Beautiful 2 (or upgrade to Stunning 4 for +2)",
      flawDots: 1,
      havenFlawDots: 0,
      flawLabel: "Enemy 1",
      bpBonus: 0,
    },
    "Trapdoor": {
      specs: [
        { skill: "persuasion", match: ["marketing"] },
        { skill: "stealth", match: ["ambush", "ambushes", "trap", "traps"] },
      ],
      specLabel: "Persuasion (Marketing), Stealth (Ambushes), or Stealth (Traps)",
      discs: ["Obfuscate", "Protean"],
      advDots: 2,
      advLabel: "Haven 1 + 1 dot in Haven, Retainers, or Herd",
      flawDots: 0,
      havenFlawDots: 1,
      flawLabel: "Haven Flaw: Creepy 1 or Haunted 1",
      bpBonus: 0,
    },
  };

  function getActivePTInfo() {
    const ageKey = canonAge(STATE.fields.age);
    const clanKey = canonClan(STATE.fields.clan);
    if (ageKey === "Mortal" || clanKey === "Mortal" || clanKey === "Ghoul") return null;
    const pKey = canonPredator(STATE.fields.predator);
    if (!pKey || !CC_PREDATOR_TYPES[pKey]) return null;
    return Object.assign({ name: pKey }, CC_PREDATOR_TYPES[pKey]);
  }

  function getEligiblePTDiscs(pt, clanKey) {
    if (!pt) return [];
    const inClan = CC_CLAN_DISCIPLINES[clanKey] || [];
    return pt.discs.filter((d) => {
      if (d === "Blood Sorcery" || d === "Oblivion") {
        if (clanKey === "Caitiff" || clanKey === "Thin-Blooded") return false;
        if (clanKey && inClan.length && !inClan.includes(d)) return false;
      }
      return true;
    });
  }

  function specMatchesRule(token, matchList) {
    const t = String(token || "").trim().toLowerCase();
    if (!t) return false;
    if (matchList === null) return true; // Open-ended "(Specific ...)" rule
    return matchList.some((kw) => t === kw || t.includes(kw));
  }

  function isBgFlawName(raw) {
    const lo = String(raw || "").trim().toLowerCase();
    if (!lo) return false;
    return (
      lo === "enemies" || lo === "enemy" || lo.startsWith("enemies ") || lo.startsWith("enemies(") || lo.startsWith("enemy ") ||
      lo === "adversary" || lo.startsWith("adversary ") || lo.startsWith("adversary(") ||
      lo === "infamy" || lo.startsWith("infamy ") || lo.startsWith("infamy(")
    );
  }

  function ccChip(text, tone) {
    return el("span", { class: "cc-chip" + (tone ? " " + tone : ""), text });
  }

  function ccAlert(text, tone) {
    return el("div", { class: "cc-alert " + (tone || "warn"), text });
  }

  function ccCompareArray(curSorted, tgtSorted, xpMult) {
    let missing = 0;
    let xpOver = 0;
    for (let i = 0; i < tgtSorted.length; i++) {
      const c = curSorted[i] || 0;
      const t = tgtSorted[i] || 0;
      if (c < t) {
        missing += (t - c);
      } else if (c > t) {
        for (let lv = t + 1; lv <= c; lv++) xpOver += lv * xpMult;
      }
    }
    return { missing, xpOver };
  }

  function applyCCGuideVisibility() {
    document.body.classList.toggle("cc-guide-off", !ccGuideOn);
    const btn = document.getElementById("btn-cc-guide");
    const lbl = document.getElementById("lbl-cc-guide");
    if (btn) {
      btn.classList.toggle("active", ccGuideOn);
      btn.setAttribute("aria-pressed", ccGuideOn ? "true" : "false");
    }
    if (lbl) lbl.textContent = ccGuideOn ? "Character Creation Helper: ON" : "Character Creation Helper: OFF";
  }

  function renderCCIdentity() {
    const host = document.getElementById("cc-identity");
    if (!host) return;
    host.innerHTML = "";

    const ageKey = canonAge(STATE.fields.age);
    const clanKey = canonClan(STATE.fields.clan);
    const pt = getActivePTInfo();
    const sectRaw = String(STATE.fields.tenet_4_sect || "").toLowerCase();

    const chips = [];
    const rules = [];
    const alerts = [];

    if (ageKey === "Fledgling") {
      chips.push(ccChip("Fledgling (<15 yrs)", "info"));
      chips.push(ccChip("Gen 12th-13th" + (clanKey === "Thin-Blooded" ? " (TB: 14th-16th)" : ""), ""));
      chips.push(ccChip("0 XP | 7 Adv | 2 Flaws | Base Hum 7", "ok"));
    } else if (ageKey === "Neonate") {
      chips.push(ccChip("Neonate (1940-10 yrs ago)", "info"));
      chips.push(ccChip("Gen 12th-13th" + (clanKey === "Thin-Blooded" ? " (TB: 14th-16th)" : ""), ""));
      chips.push(ccChip("15 XP | 7 Adv | 2 Flaws | Base Hum 7", "ok"));
      rules.push("Spend the 15 Neonate XP on top of your completed base sheet and log every spend in Notes.");
    } else if (ageKey === "Ancillae") {
      chips.push(ccChip("Ancillae (1780-1940, max 300 yrs)", "info"));
      chips.push(ccChip("Gen 10th-13th" + (clanKey === "Thin-Blooded" ? " (TB: 14th-16th)" : ""), ""));
      chips.push(ccChip("35 XP | 9 Adv | 4 Flaws (>=1 Archaic) | Base Hum 6", "ok"));
      rules.push("Requires 8+ active weeks earning XP on the server and an extensively detailed backstory (subject to ST review).");
    } else if (ageKey === "Mortal") {
      chips.push(ccChip(clanKey === "Ghoul" ? "Ghoul PC" : "Mortal / Human PC", "info"));
      chips.push(ccChip("12 Adv (7 + 5 bonus) | 2 Flaws | Base Hum 8", "ok"));
      rules.push("No Predator Type or starting Disciplines. Mortals cannot be Embraced for at least 1 OOC month (the 5 bonus Advantage dots are repaid with XP if later Embraced).");
      if (clanKey === "Ghoul") {
        rules.push("Ghoul PCs require an active player Domitor (the Domitor pays 6 XP for a 2-dot Retainer).");
      }
    } else {
      chips.push(ccChip("Pick Age to see your starting package", "warn"));
      rules.push("Fledgling: 0 XP, 7 Adv, 2 Flaws, BP 1, Hum 7 | Neonate: 15 XP, 7 Adv, 2 Flaws, BP 1, Hum 7 | Ancillae: 35 XP, 9 Adv, 4 Flaws (>=1 Archaic), BP 2, Hum 6 (requires 8+ weeks) | Mortal: 12 Adv (7+5), 2 Flaws, Hum 8.");
    }

    if (pt) {
      const eligDiscs = getEligiblePTDiscs(pt, clanKey);
      const discText = eligDiscs.length ? "+1 " + eligDiscs.join(" or ") : "No eligible Discipline (In-Clan gate)";
      rules.push(
        pt.name + " Predator Type: " + pt.specLabel + " | " + discText +
        " | Advantages: " + pt.advLabel + " | Flaws: " + pt.flawLabel + "."
      );
    }

    // Clan-specific MBN rules & live conflict checks
    if (clanKey === "Banu Haqim" || clanKey === "Lasombra") {
      rules.push(clanKey + " are Camarilla only in Montreal by Night.");
      if (sectRaw && !sectRaw.includes("camarilla")) {
        alerts.push(ccAlert(clanKey + " are Camarilla only at Character Creation (update Sect Tenet to Camarilla).", "err"));
      }
    } else if (clanKey === "Tzimisce" || clanKey === "Ministry") {
      rules.push(clanKey + " are Anarchs only in Montreal by Night (including Koldun Tzimisce [no Fledglings] and Sorcerer Ministry [Ancillae only]).");
      if (sectRaw && !sectRaw.includes("anarch")) {
        alerts.push(ccAlert(clanKey + " are Anarchs only at Character Creation (update Sect Tenet to Anarchs).", "err"));
      }
    } else if (clanKey === "Hecata") {
      rules.push("Hecata may join any sect, but always keep the Hecata Sect Tenet. No Hecata Thin-Bloods.");
      if (sectRaw && !sectRaw.includes("hecata")) {
        alerts.push(ccAlert("Hecata always keep the Hecata Sect Tenet ('The family is above everything').", "warn"));
      }
    } else if (clanKey === "Ventrue") {
      rules.push("Ventrue cannot take the Bagger, Cleaver, or Farmer Predator Types.");
      if (pt && (pt.name === "Bagger" || pt.name === "Cleaver" || pt.name === "Farmer")) {
        alerts.push(ccAlert("Ventrue cannot choose the " + pt.name + " Predator Type.", "err"));
      }
    } else if (clanKey === "Caitiff") {
      rules.push("Caitiff Fledglings and Neonates cannot start with Blood Sorcery or Oblivion at CC (and cannot gain them from Predator Types).");
    } else if (clanKey === "Thin-Blooded") {
      rules.push("Thin-Bloods are 14th-16th Generation (BP 0) and balance 1-3 Thin-Blood Merits 1-for-1 with 1-3 Thin-Blood Flaws (0 Advantage/Flaw budget cost).");
    } else if (clanKey === "Nosferatu") {
      rules.push("Nosferatu receive Repulsive (2) as part of their Clan Bane (it does not count toward your 2 mandatory CC Flaw dots).");
    }

    // Generation vs Age/Clan live check
    const genMatch = String(STATE.fields.generation || "").match(/\d+/);
    const genNum = genMatch ? parseInt(genMatch[0], 10) : null;
    if (genNum) {
      if (clanKey === "Thin-Blooded" && genNum < 14) {
        alerts.push(ccAlert("Thin-Bloods must be 14th-16th Generation (currently " + STATE.fields.generation + ").", "err"));
      } else if (clanKey && clanKey !== "Thin-Blooded" && clanKey !== "Mortal" && clanKey !== "Ghoul" && genNum >= 14) {
        alerts.push(ccAlert(STATE.fields.generation + " Generation is for Thin-Bloods; full Kindred are 10th-13th Generation.", "err"));
      } else if ((ageKey === "Fledgling" || ageKey === "Neonate") && clanKey !== "Thin-Blooded" && (genNum < 12 || genNum > 13)) {
        alerts.push(ccAlert(ageKey + " Kindred start at 12th or 13th Generation (10th-11th is Ancillae only).", "err"));
      } else if (ageKey === "Ancillae" && clanKey !== "Thin-Blooded" && (genNum < 10 || genNum > 13)) {
        alerts.push(ccAlert("Ancillae Kindred start between 10th and 13th Generation.", "err"));
      }
    }

    if (sectRaw.includes("independent") && (ageKey === "Fledgling" || ageKey === "Neonate")) {
      alerts.push(ccAlert("Independent characters are strongly discouraged for Fledglings and Neonates in Montreal by Night.", "warn"));
    }

    host.appendChild(el("div", { class: "cc-head" }, [
      el("span", { class: "cc-title", text: "Character Creation: Identity & Starting Package" }),
      el("div", { class: "cc-chips" }, chips),
    ]));
    if (rules.length) {
      host.appendChild(el("ul", { class: "cc-rules-list" }, rules.map((r) => el("li", { text: r }))));
    }
    if (alerts.length) {
      host.appendChild(el("div", { class: "cc-alerts" }, alerts));
    }
  }

  function renderCCAttributes() {
    const host = document.getElementById("cc-attributes");
    if (!host) return;
    host.innerHTML = "";

    const vals = [];
    for (const cat of Object.keys(DATA.config.attributes)) {
      for (const a of DATA.config.attributes[cat]) {
        vals.push(STATE.dots["attr_" + a.toLowerCase()] || 1);
      }
    }
    const sorted = vals.slice().sort((a, b) => b - a);
    const total = sorted.reduce((s, v) => s + v, 0);
    const cnt = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const v of sorted) cnt[v] = (cnt[v] || 0) + 1;

    const target = [4, 3, 3, 3, 2, 2, 2, 2, 1];
    const cmp = ccCompareArray(sorted, target, 5);

    const chips = [
      ccChip("4-dot: " + cnt[4] + "/1", cnt[4] === 1 ? "ok" : (cnt[4] > 1 ? "info" : "")),
      ccChip("3-dot: " + cnt[3] + "/3", cnt[3] === 3 ? "ok" : ""),
      ccChip("2-dot: " + cnt[2] + "/4", cnt[2] === 4 ? "ok" : ""),
      ccChip("1-dot: " + cnt[1] + "/1", cnt[1] === 1 ? "ok" : ""),
      ccChip("Total: " + total + "/22", total === 22 && cmp.xpOver === 0 ? "ok" : (cmp.xpOver > 0 ? "info" : "warn")),
    ];
    if (cmp.missing === 0 && cmp.xpOver === 0) {
      chips.push(ccChip("Base spread complete", "ok"));
    } else if (cmp.xpOver > 0 && cmp.missing === 0) {
      chips.push(ccChip("Above base: +" + cmp.xpOver + " XP", "info"));
    } else if (cmp.missing > 0 && cmp.xpOver === 0) {
      chips.push(ccChip(cmp.missing + " free dots left", "warn"));
    } else {
      chips.push(ccChip(cmp.missing + " free left | +" + cmp.xpOver + " XP", "warn"));
    }

    host.appendChild(el("div", { class: "cc-head" }, [
      el("span", { class: "cc-title", text: "Character Creation: Attributes" }),
      el("div", { class: "cc-chips" }, chips),
    ]));
    host.appendChild(el("div", {
      class: "cc-note",
      html: "<strong>Rule:</strong> Take <strong>one 4</strong>, <strong>three 3s</strong>, <strong>four 2s</strong>, and <strong>one 1</strong> (22 dots total). Raising an Attribute further with XP costs <strong>New Level x 5 XP</strong> (e.g., 1 to 2 = 10 XP).",
    }));
  }

  function renderCCSkills() {
    const host = document.getElementById("cc-skills");
    if (!host) return;
    host.innerHTML = "";

    const vals = [];
    const skillInfo = [];
    const skillByKey = {};
    for (const cat of Object.keys(DATA.config.skills)) {
      for (const skill of DATA.config.skills[cat]) {
        const key = skill.toLowerCase().replace(/\s+/g, "_");
        const slug = "skill_" + key;
        const rating = STATE.dots[slug] || 0;
        const specRaw = String(STATE.fields[slug + "_spec"] || "").trim();
        const tokens = specRaw ? specRaw.split(/[,;]+/).map((s) => s.trim()).filter(Boolean) : [];
        const info = { name: skill, key, rating, specRaw, tokens };
        vals.push(rating);
        skillInfo.push(info);
        skillByKey[key] = info;
      }
    }
    const sorted = vals.slice().sort((a, b) => b - a);
    const totalDots = sorted.reduce((s, v) => s + v, 0);
    const takenCount = sorted.filter((v) => v > 0).length;
    const cnt = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const v of sorted) if (v > 0) cnt[v] = (cnt[v] || 0) + 1;

    // Resolve active preset (selected or best auto match)
    let activePreset = CC_SKILL_PRESETS[ccSkillPreset] || null;
    if (!activePreset) {
      const order = ["balanced", "joat", "specialist"];
      let best = null;
      let bestScore = Infinity;
      for (const pid of order) {
        const p = CC_SKILL_PRESETS[pid];
        const c = ccCompareArray(sorted, p.arr, 3);
        const score = c.xpOver * 10 + c.missing;
        if (score < bestScore) {
          bestScore = score;
          best = p;
        }
      }
      activePreset = best;
    }

    const cmp = ccCompareArray(sorted, activePreset.arr, 3);

    // Preset selector buttons
    const presetBar = el("div", { class: "cc-presets" });
    const presetChoices = [
      ["auto", "Auto"],
      ["joat", "Jack of All Trades"],
      ["balanced", "Balanced"],
      ["specialist", "Specialist"],
    ];
    for (const [pid, plbl] of presetChoices) {
      const b = el("button", {
        type: "button",
        class: "cc-preset-btn" + (ccSkillPreset === pid ? " active" : ""),
        text: plbl,
      });
      b.addEventListener("click", () => {
        ccSkillPreset = pid;
        try { localStorage.setItem(CC_SKILL_PRESET_KEY, pid); } catch (_e) {}
        renderCCSkills();
      });
      presetBar.appendChild(b);
    }

    // Skill distribution status chips
    const skillChips = [];
    if (totalDots === 0 && ccSkillPreset === "auto") {
      skillChips.push(ccChip("Pick 1 preset: Jack of All Trades (1/8/10) | Balanced (3/5/7) | Specialist (1/3/3/3)", "warn"));
    } else {
      skillChips.push(ccChip("Preset: " + activePreset.name + " (" + activePreset.short + ")", "info"));
      const curStr = [
        cnt[5] ? cnt[5] + "x5" : "",
        cnt[4] ? cnt[4] + "x4" : "",
        cnt[3] ? cnt[3] + "x3" : "",
        cnt[2] ? cnt[2] + "x2" : "",
        cnt[1] ? cnt[1] + "x1" : "",
      ].filter(Boolean).join(", ") || "none";
      skillChips.push(ccChip("Current: " + curStr + " (" + takenCount + " skills, " + totalDots + "/" + activePreset.dots + " dots)", ""));
      if (cmp.missing === 0 && cmp.xpOver === 0) {
        skillChips.push(ccChip("Exact preset match", "ok"));
      } else if (cmp.missing > 0 && cmp.xpOver === 0) {
        skillChips.push(ccChip(cmp.missing + " free dots left", "warn"));
      } else if (cmp.missing === 0 && cmp.xpOver > 0) {
        skillChips.push(ccChip("Above preset: +" + cmp.xpOver + " XP", "info"));
      } else {
        skillChips.push(ccChip(cmp.missing + " free left | +" + cmp.xpOver + " XP", "warn"));
      }
    }

    // Exact V5 Specialty Accounting (no double counting)
    // 1. Check Predator Type exact specialty first (preferring non-automatic skills if multiple match)
    const AUTO_SPEC_SKILLS = ["academics", "craft", "performance", "science"];
    const reservedCount = {};
    const pt = getActivePTInfo();
    let ptSpecMet = false;

    if (pt) {
      // Pass 1: try matching rules on skills NOT in AUTO_SPEC_SKILLS (or where skill has 2+ tokens)
      const tryMatchPT = (allowAutoSingle) => {
        for (const rule of pt.specs) {
          const sk = skillByKey[rule.skill];
          if (!sk || sk.rating < 1 || !sk.tokens.length) continue;
          const isAuto = AUTO_SPEC_SKILLS.includes(sk.key);
          if (!allowAutoSingle && isAuto && sk.tokens.length < 2) continue;
          for (const tok of sk.tokens) {
            if (specMatchesRule(tok, rule.match)) {
              reservedCount[sk.key] = (reservedCount[sk.key] || 0) + 1;
              return true;
            }
          }
        }
        return false;
      };
      ptSpecMet = tryMatchPT(false) || tryMatchPT(true);
    }

    // 2. Check automatic free specialties on Academics, Craft, Performance, Science (when 1+ dot)
    const missingAutoSpecs = [];
    for (const key of AUTO_SPEC_SKILLS) {
      const sk = skillByKey[key];
      if (!sk || sk.rating < 1) continue;
      const avail = sk.tokens.length - (reservedCount[key] || 0);
      if (avail >= 1) {
        reservedCount[key] = (reservedCount[key] || 0) + 1;
      } else {
        missingAutoSpecs.push(sk.name);
      }
    }

    // 3. Remaining specialties on rated skills count against the 1 free specialty of your choice (+ Loresheet free specialties)
    const lsActive = collectActiveLoresheetGrants();
    const lsExtraSpecs = lsActive.extraSpecs || 0;
    const freeSpecBudget = 1 + lsExtraSpecs;
    const zeroDotSpecs = [];
    let choiceSpecsUsed = 0;
    for (const sk of skillInfo) {
      if (sk.rating === 0 && sk.tokens.length > 0) {
        if (lsActive.allowZeroDotSpecs) {
          choiceSpecsUsed += sk.tokens.length;
        } else {
          zeroDotSpecs.push(sk.name);
        }
      } else if (sk.rating >= 1) {
        choiceSpecsUsed += Math.max(0, sk.tokens.length - (reservedCount[sk.key] || 0));
      }
    }

    if (choiceSpecsUsed < freeSpecBudget) {
      skillChips.push(ccChip(
        lsExtraSpecs > 0
          ? "Free specialties: " + choiceSpecsUsed + "/" + freeSpecBudget + " (1 base + " + lsExtraSpecs + " Loresheets)"
          : "Free specialty of choice: 0/1 left",
        "warn"
      ));
    } else if (choiceSpecsUsed === freeSpecBudget) {
      skillChips.push(ccChip(
        lsExtraSpecs > 0
          ? "Free specialties: " + choiceSpecsUsed + "/" + freeSpecBudget + " (1 base + " + lsExtraSpecs + " Loresheets)"
          : "Free specialty of choice: 1/1",
        "ok"
      ));
    } else {
      skillChips.push(ccChip(
        "Extra specialties: +" + (choiceSpecsUsed - freeSpecBudget) + " (" + ((choiceSpecsUsed - freeSpecBudget) * 3) + " XP)",
        "info"
      ));
    }

    if (pt) {
      skillChips.push(ccChip(pt.name + " specialty: " + (ptSpecMet ? "Set" : "Missing"), ptSpecMet ? "ok" : "warn"));
    }

    host.appendChild(el("div", { class: "cc-head" }, [
      el("span", { class: "cc-title", text: "Character Creation: Skills & Specialties" }),
      presetBar,
    ]));
    host.appendChild(el("div", { class: "cc-chips" }, skillChips));
    host.appendChild(el("ul", { class: "cc-rules-list" }, [
      el("li", { html: "<strong>Presets:</strong> <strong>Jack of All Trades</strong> (1x3, 8x2, 10x1 = 29 dots) | <strong>Balanced</strong> (3x3, 5x2, 7x1 = 26 dots) | <strong>Specialist</strong> (1x4, 3x3, 3x2, 3x1 = 22 dots; advised for experienced players)." }),
      el("li", { html: "<strong>Specialties:</strong> Pick <strong>1 free specialty</strong> in any rated Skill, plus a free specialty in <strong>Academics, Craft, Performance, and Science</strong> whenever you have 1+ dot in them, plus your <strong>Predator Type specialty</strong>." }),
    ]));

    const alerts = [];
    if (zeroDotSpecs.length) {
      alerts.push(ccAlert("Specialty typed on a 0-dot Skill (you need at least 1 dot in a Skill to take a specialty): " + zeroDotSpecs.join(", ") + ".", "err"));
    }
    if (pt && !ptSpecMet) {
      alerts.push(ccAlert("Missing " + pt.name + " specialty: add " + pt.specLabel + " (on a Skill with 1+ dot).", "warn"));
    }
    if (missingAutoSpecs.length) {
      alerts.push(ccAlert("Reminder: You have dots in " + missingAutoSpecs.join(", ") + " - you get a free specialty for each.", "warn"));
    }
    for (const sn of lsActive.specNotes) {
      alerts.push(ccAlert(sn, "info"));
    }
    if (alerts.length) {
      host.appendChild(el("div", { class: "cc-alerts" }, alerts));
    }
  }

  function renderCCTenets() {
    const host = document.getElementById("cc-tenets");
    if (!host) return;
    host.innerHTML = "";

    let tsCount = 0;
    for (let i = 1; i <= 6; i++) {
      if (String(STATE.fields["touchstone_" + i] || "").trim()) tsCount++;
    }
    const hasSect = Boolean(String(STATE.fields.tenet_4_sect || "").trim());
    const hum = (STATE.boxes.humanity || []).filter(Boolean).length;
    const hasH8 = Boolean(String(STATE.fields.tenet_5_humanity8 || "").trim());
    const hasH9 = Boolean(String(STATE.fields.tenet_6_humanity9 || "").trim());

    const chips = [
      ccChip("Touchstones: " + tsCount + "/1-3", tsCount >= 1 && tsCount <= 3 ? "ok" : (tsCount === 0 ? "warn" : "err")),
      ccChip(hasSect ? "Sect Tenet: Set" : "Sect Tenet: Pick 1", hasSect ? "ok" : "warn"),
    ];
    if (hum >= 8) chips.push(ccChip(hasH8 ? "Humanity 8 Tenet: Set" : "Humanity 8 Tenet: Missing", hasH8 ? "ok" : "warn"));
    if (hum >= 9) chips.push(ccChip(hasH9 ? "Humanity 9 Tenet: Set" : "Humanity 9 Tenet: Missing", hasH9 ? "ok" : "warn"));

    host.appendChild(el("div", { class: "cc-head" }, [
      el("span", { class: "cc-title", text: "Character Creation: Tenets & Touchstones" }),
      el("div", { class: "cc-chips" }, chips),
    ]));
    host.appendChild(el("div", {
      class: "cc-note",
      html: "<strong>Touchstones &amp; Convictions:</strong> Pick <strong>1 to 3</strong>. At least <strong>1 must be a mortal human</strong>; at most <strong>1 may be an item</strong> (must always be carried; weapons are strongly discouraged). Cultists need at least 1 cult-related Conviction.",
    }));
  }

  function renderCCTrackers() {
    const host = document.getElementById("cc-trackers");
    if (!host) return;
    host.innerHTML = "";

    const ageKey = canonAge(STATE.fields.age);
    const clanKey = canonClan(STATE.fields.clan);
    const pt = getActivePTInfo();
    const bp = STATE.dots.blood_potency || 0;
    const wp = (STATE.boxes.willpower || []).filter(Boolean).length;

    let expBp = null;
    if (clanKey === "Thin-Blooded") expBp = 0;
    else if (ageKey === "Ancillae") expBp = 2 + (pt ? pt.bpBonus : 0);
    else if (ageKey === "Fledgling" || ageKey === "Neonate") expBp = 1 + (pt ? pt.bpBonus : 0);

    const chips = [];
    if (expBp !== null) {
      const bpLbl = pt && pt.bpBonus
        ? "Expected BP " + expBp + " (includes +1 " + pt.name + ")"
        : "Expected BP " + expBp;
      chips.push(ccChip(bp === expBp ? "BP " + bp + " (matches)" : bpLbl, bp === expBp ? "ok" : "warn"));
    }
    if (wp <= 3) {
      chips.push(ccChip("Willpower " + wp + " (fragile)", "warn"));
    }

    host.appendChild(el("div", { class: "cc-head" }, [
      el("span", { class: "cc-title", text: "Character Creation: Stats & Hunting" }),
      chips.length ? el("div", { class: "cc-chips" }, chips) : null,
    ]));
    host.appendChild(el("ul", { class: "cc-rules-list" }, [
      el("li", { html: "<strong>Willpower</strong> is equal to <strong>Composure + Resolve</strong>." }),
      el("li", { html: "<strong>Health</strong> is <strong>Stamina + 3</strong> (+ Fortitude if Resilience is picked)." }),
      el("li", { html: "<strong>Hunting Pool:</strong> Aim for at least <strong>7-8 dice</strong> in your preferred hunting style (roughly double typical Montreal DCs)." }),
    ]));
  }

  function stripPowerStar(s) {
    return String(s || "").trim().replace(/\s*-\s*\*+$/, "").replace(/\s*\*+$/, "").trim().toLowerCase();
  }

  function collectActiveLoresheetGrants() {
    const out = {
      advGrants: [],
      flawGrants: [],
      havenFlawGrants: [],
      extraSpecs: 0,
      allowZeroDotSpecs: false,
      specNotes: [],
      p2Notes: [],
      p3Notes: [],
      p3RitualNotes: [],
    };
    const lsg = DATA && DATA.loresheet_grants;
    if (!lsg) return out;
    const sheetRules = lsg.sheet_rules || {};
    const powerRules = lsg.powers || {};
    const seenSheets = new Set();
    const seenPowers = new Set();

    for (let b = 1; b <= 4; b++) {
      const cat = b === 4 ? "bloodline" : "general";
      const lsName = String(STATE.fields["loresheet_" + b + "_name"] || "").trim();
      if (!lsName) continue;
      const rows = (DATA.loresheets && DATA.loresheets[cat] && DATA.loresheets[cat][lsName]) || null;

      let anyDots = false;
      for (let r = 1; r <= 5; r++) {
        const entryKey = "loresheet_" + b + "_entry_" + r;
        const d = STATE.dots[entryKey + "_dot"] || 0;
        if (d <= 0) continue;
        anyDots = true;

        const rawEntry = String(STATE.fields[entryKey] || "").trim();
        let tier = 0;
        if (rows && rawEntry) {
          const eLo = rawEntry.toLowerCase();
          const eClean = stripPowerStar(rawEntry);
          for (let i = 0; i < rows.length; i++) {
            const p = rows[i];
            if (!p || p[1] === 1) continue;
            const pLo = String(p[0] || "").toLowerCase();
            if (pLo === eLo || stripPowerStar(p[0]) === eClean) {
              tier = i + 1;
              break;
            }
          }
        }
        if (!tier && d >= 1 && d <= 5 && rows && rows[d - 1] && rows[d - 1][1] !== 1 && !rawEntry) {
          continue;
        }
        if (!tier) continue;

        const pKey = cat + "|" + lsName + "|" + tier;
        if (seenPowers.has(pKey)) continue;
        seenPowers.add(pKey);

        const rule = powerRules[pKey];
        if (!rule) continue;
        const src = lsName + " (" + (rule.power || rawEntry) + ")";

        for (const ag of rule.adv_grants || []) {
          out.advGrants.push(Object.assign({ source: src }, ag));
        }
        for (const fg of rule.flaw_grants || []) {
          out.flawGrants.push(Object.assign({ source: src }, fg));
        }
        for (const hfg of rule.haven_flaw_grants || []) {
          out.havenFlawGrants.push(Object.assign({ source: src }, hfg));
        }
        if (rule.extra_specs > 0) {
          out.extraSpecs += rule.extra_specs;
          if (pKey === "bloodline|Descendant of Baron Vollgirre|1" || pKey === "bloodline|Descendant of the Ankou|1") {
            out.allowZeroDotSpecs = true;
          }
          out.specNotes.push(src + ": " + (rule.note || ("+" + rule.extra_specs + " free Skill " + (rule.extra_specs === 1 ? "Specialty" : "Specialties") + ".")));
        }
        if (rule.note) {
          out.p2Notes.push(src + ": " + rule.note);
        }
        if (pKey === "bloodline|Descendant of Al-Ashrad|5") {
          out.p3RitualNotes.push(src + ": grants 1 free Blood Sorcery Ritual at your Blood Sorcery level or below.");
        }
        if (pKey === "bloodline|Descendant of Baron Vollgirre|2") {
          out.p3Notes.push(src + ": Protean counts as an In-Clan Discipline (5x XP).");
        } else if (pKey === "bloodline|Descendant of the Ankou|2") {
          out.p3Notes.push(src + ": Oblivion counts as an In-Clan Discipline (5x XP).");
        } else if (pKey === "general|Machinations of Saulot|5") {
          out.p3Notes.push(src + ": Blood Sorcery and Fortitude both count as In-Clan Disciplines (5x XP).");
        }
      }

      const sKey = cat + "|" + lsName;
      if (anyDots && !seenSheets.has(sKey) && sheetRules[sKey]) {
        seenSheets.add(sKey);
        const sr = sheetRules[sKey];
        for (const ag of sr.adv_grants || []) {
          out.advGrants.push(Object.assign({ source: lsName }, ag));
        }
        for (const fg of sr.flaw_grants || []) {
          out.flawGrants.push(Object.assign({ source: lsName }, fg));
        }
        for (const hfg of sr.haven_flaw_grants || []) {
          out.havenFlawGrants.push(Object.assign({ source: lsName }, hfg));
        }
        if (sr.note) {
          out.p2Notes.push(lsName + ": " + sr.note);
        }
      }
    }
    return out;
  }

  function isBgNameMatch(lo, key) {
    const aliases = {
      allies: ["allies", "ally"],
      contacts: ["contacts", "contact"],
      fame: ["fame"],
      herd: ["herd"],
      influence: ["influence", "influences"],
      mask: ["mask"],
      mawla: ["mawla"],
      resources: ["resources", "resource"],
      retainers: ["retainers", "retainer"],
      status: ["status"],
      enemies: ["enemies", "enemy"],
      adversary: ["adversary"],
      infamy: ["infamy"],
    };
    const list = aliases[key] || [key];
    return list.some((k) => lo === k || lo.startsWith(k + " ") || lo.startsWith(k + ",") || lo.startsWith(k + ":") || lo.startsWith(k + "("));
  }

  function isLooksMeritEntry(m) {
    if (m.cat === "looks" || m.lo.startsWith("looks,")) return true;
    const kw = ["beautiful", "stunning", "famous face", "ingénue", "ingenue", "remarkable feature", "scene kid", "up all night"];
    return kw.some((w) => m.lo.includes(w));
  }

  function buildP2RemainingPool(p2) {
    return {
      merits: p2.merits.map((m) => ({ raw: m.raw, lo: m.lo, cat: getTraitCategory("m", m.raw).toLowerCase(), dots: m.dots, rem: m.dots })),
      flaws: p2.flaws.map((f) => ({ raw: f.raw, lo: f.lo, cat: getTraitCategory("f", f.raw).toLowerCase(), dots: f.dots, rem: f.dots })),
      bgAdvs: p2.bgAdvs.map((b) => ({ lo: b.lo, dots: b.dots, rem: b.dots })),
      bgFlaws: p2.bgFlaws.map((b) => ({ lo: b.lo, dots: b.dots, rem: b.dots })),
      havenRating: { rem: p2.havenRatingTotal },
      havenMerits: (p2.havenMerits || []).map((hm) => ({ lo: hm.lo, dots: hm.dots, rem: hm.dots })),
      havenFlaws: p2.havenFlaws.map((hf) => ({ lo: hf.lo, dots: hf.dots, rem: hf.dots })),
    };
  }

  function consumeFromEntryList(list, pred, needed) {
    let left = needed;
    let taken = 0;
    for (const item of list) {
      if (left <= 0) break;
      if (item.rem <= 0 || !pred(item)) continue;
      const use = Math.min(left, item.rem);
      item.rem -= use;
      left -= use;
      taken += use;
    }
    return taken;
  }

  function consumeAdvFromPool(pool, targets, needed, statsOut) {
    let left = needed;
    let totalTaken = 0;
    for (const tok of targets) {
      if (left <= 0) break;
      let taken = 0;
      if (tok === "haven") {
        taken = Math.min(left, pool.havenRating.rem);
        pool.havenRating.rem -= taken;
      } else if (tok === "haven_merit") {
        taken = consumeFromEntryList(pool.havenMerits, () => true, left);
      } else if (tok.startsWith("haven_merit:")) {
        const sub = tok.slice(12).trim().toLowerCase();
        taken = consumeFromEntryList(pool.havenMerits, (hm) => hm.lo.includes(sub), left);
      } else if (tok === "looks_merit") {
        taken = consumeFromEntryList(pool.merits, isLooksMeritEntry, left);
      } else if (tok.startsWith("merit:")) {
        const sub = tok.slice(6).trim().toLowerCase();
        if (sub === "beautiful") {
          taken = consumeFromEntryList(pool.merits, (m) => m.lo.includes("beautiful") || m.lo.includes("stunning"), left);
        } else {
          taken = consumeFromEntryList(pool.merits, (m) => m.lo.includes(sub), left);
        }
      } else if (tok === "any_bg") {
        taken = consumeFromEntryList(pool.bgAdvs, () => true, left);
      } else {
        taken = consumeFromEntryList(pool.bgAdvs, (b) => isBgNameMatch(b.lo, tok), left);
        if (statsOut) {
          if (tok === "status") statsOut.statusCovered = (statsOut.statusCovered || 0) + taken;
          if (tok === "influence") statsOut.infCovered = (statsOut.infCovered || 0) + taken;
        }
      }
      left -= taken;
      totalTaken += taken;
    }
    return totalTaken;
  }

  function consumeFlawFromPool(pool, targets, needed) {
    let left = needed;
    let totalTaken = 0;
    for (const tok of targets) {
      if (left <= 0) break;
      let taken = 0;
      if (tok === "enemies") {
        taken = consumeFromEntryList(pool.bgFlaws, (b) => isBgNameMatch(b.lo, "enemies"), left);
        if (left - taken > 0) {
          taken += consumeFromEntryList(pool.flaws, (f) => f.lo.includes("enemy") || f.lo.includes("enemies"), left - taken);
        }
      } else if (tok === "adversary") {
        taken = consumeFromEntryList(pool.bgFlaws, (b) => isBgNameMatch(b.lo, "adversary"), left);
        if (left - taken > 0) {
          taken += consumeFromEntryList(pool.flaws, (f) => f.lo.includes("adversary"), left - taken);
        }
      } else if (tok === "infamy") {
        taken = consumeFromEntryList(pool.bgFlaws, (b) => isBgNameMatch(b.lo, "infamy"), left);
        if (left - taken > 0) {
          taken += consumeFromEntryList(pool.flaws, (f) => f.lo.includes("infamy"), left - taken);
        }
      } else if (tok === "dark_secret") {
        taken = consumeFromEntryList(pool.flaws, (f) => f.lo.includes("dark secret") || f.lo.includes("masquerade breacher"), left);
      } else if (tok === "suspect") {
        taken = consumeFromEntryList(pool.flaws, (f) => f.lo.includes("suspect") || f.lo.includes("notorious"), left);
      } else if (tok === "obvious_predator") {
        taken = consumeFromEntryList(pool.flaws, (f) => f.lo.includes("obvious predator"), left);
      } else if (tok === "prey_exclusion") {
        taken = consumeFromEntryList(pool.flaws, (f) => f.lo.includes("prey exclusion"), left);
      } else if (tok === "shunned") {
        taken = consumeFromEntryList(pool.flaws, (f) => f.lo.includes("shunned"), left);
      } else if (tok === "osiris_flaw") {
        taken = consumeFromEntryList(pool.bgFlaws, (b) => isBgNameMatch(b.lo, "enemies") || isBgNameMatch(b.lo, "adversary"), left);
        if (left - taken > 0) {
          taken += consumeFromEntryList(pool.flaws, (f) => f.lo.includes("enemy") || f.lo.includes("enemies") || f.cat === "mythic" || f.lo.startsWith("mythic,") || f.lo.includes("folkloric") || f.lo.includes("stalker"), left - taken);
        }
      } else if (tok.startsWith("flaw:")) {
        const sub = tok.slice(5).trim().toLowerCase();
        taken = consumeFromEntryList(pool.flaws, (f) => f.lo.includes(sub), left);
      }
      left -= taken;
      totalTaken += taken;
    }
    return totalTaken;
  }

  function consumeHavenFlawFromPool(pool, targets, needed) {
    let left = needed;
    let totalTaken = 0;
    for (const tok of targets) {
      if (left <= 0) break;
      let taken = 0;
      if (tok === "haven_flaw") {
        taken = consumeFromEntryList(pool.havenFlaws, () => true, left);
      } else if (tok.startsWith("haven_flaw:")) {
        const sub = tok.slice(11).trim().toLowerCase();
        taken = consumeFromEntryList(pool.havenFlaws, (hf) => hf.lo.includes(sub), left);
      }
      left -= taken;
      totalTaken += taken;
    }
    return totalTaken;
  }

  function evaluatePTRequirements(pt, pool) {
    if (!pt) {
      return {
        advCovered: 0,
        flawCovered: 0,
        havenFlawCovered: 0,
        advAlerts: [],
        flawAlerts: [],
        havenFlawAlerts: [],
      };
    }

    let advCovered = 0;
    let flawCovered = 0;
    let havenFlawCovered = 0;
    const advAlerts = [];
    const flawAlerts = [];
    const havenFlawAlerts = [];

    switch (pt.name) {
      case "Alleycat":
        advCovered = consumeAdvFromPool(pool, ["contacts"], 3);
        break;
      case "Bagger":
        advCovered = consumeAdvFromPool(pool, ["merit:Iron Gullet"], 3);
        flawCovered = consumeFlawFromPool(pool, ["enemies", "adversary"], 2);
        break;
      case "Blood Leech": {
        const dsAvail = pool.flaws.reduce((a, f) => a + ((f.lo.includes("dark secret") || f.lo.includes("masquerade breacher")) ? f.rem : 0), 0);
        const shAvail = pool.flaws.reduce((a, f) => a + (f.lo.includes("shunned") ? f.rem : 0), 0);
        const firstFlaw = shAvail > dsAvail
          ? consumeFlawFromPool(pool, ["shunned"], 2)
          : consumeFlawFromPool(pool, ["dark_secret"], 2);
        flawCovered = firstFlaw + consumeFlawFromPool(pool, ["prey_exclusion"], 2);
        break;
      }
      case "Cleaver":
        advCovered = consumeAdvFromPool(pool, ["herd"], 2);
        flawCovered = consumeFlawFromPool(pool, ["dark_secret"], 1);
        break;
      case "Consensualist":
        flawCovered = consumeFlawFromPool(pool, ["dark_secret"], 1) + consumeFlawFromPool(pool, ["prey_exclusion"], 1);
        break;
      case "Extortionist":
        advCovered = consumeAdvFromPool(pool, ["contacts", "resources"], 3);
        flawCovered = consumeFlawFromPool(pool, ["enemies", "adversary"], 2);
        break;
      case "Farmer":
        flawCovered = consumeFlawFromPool(pool, ["flaw:vegan", "flaw:farmer"], 2);
        break;
      case "Graverobber":
        advCovered = consumeAdvFromPool(pool, ["merit:Iron Gullet"], 3) + consumeAdvFromPool(pool, ["haven"], 1);
        flawCovered = consumeFlawFromPool(pool, ["obvious_predator"], 2);
        break;
      case "Grim Reaper":
        advCovered = consumeAdvFromPool(pool, ["allies", "influence"], 1);
        flawCovered = consumeFlawFromPool(pool, ["prey_exclusion"], 1);
        break;
      case "Montero":
        advCovered = consumeAdvFromPool(pool, ["retainers"], 2);
        break;
      case "Osiris":
        advCovered = consumeAdvFromPool(pool, ["fame", "herd"], 3);
        flawCovered = consumeFlawFromPool(pool, ["osiris_flaw"], 2);
        break;
      case "Pursuer":
        advCovered = consumeAdvFromPool(pool, ["merit:Bloodhound"], 1) + consumeAdvFromPool(pool, ["contacts"], 1);
        break;
      case "Roadside Killer":
        advCovered = consumeAdvFromPool(pool, ["herd"], 2);
        flawCovered = consumeFlawFromPool(pool, ["prey_exclusion"], 1);
        break;
      case "Sandman":
        advCovered = consumeAdvFromPool(pool, ["resources"], 1);
        break;
      case "Scene Queen":
        advCovered = consumeAdvFromPool(pool, ["fame"], 1) + consumeAdvFromPool(pool, ["contacts"], 1);
        flawCovered = consumeFlawFromPool(pool, ["flaw:Disliked", "prey_exclusion"], 1);
        break;
      case "Siren":
        advCovered = consumeAdvFromPool(pool, ["merit:Beautiful"], 2);
        flawCovered = consumeFlawFromPool(pool, ["enemies", "adversary"], 1);
        break;
      case "Trapdoor":
        advCovered = consumeAdvFromPool(pool, ["haven"], 1) + consumeAdvFromPool(pool, ["haven", "haven_merit", "retainers", "herd"], 1);
        havenFlawCovered = consumeHavenFlawFromPool(pool, ["haven_flaw:Creepy", "haven_flaw:Haunted"], 1);
        break;
      default:
        advCovered = pt.advDots || 0;
        flawCovered = pt.flawDots || 0;
        havenFlawCovered = pt.havenFlawDots || 0;
        break;
    }

    if (pt.advDots > 0 && advCovered < pt.advDots) {
      advAlerts.push(
        "Missing " + pt.name + " Advantage: " + pt.advLabel + " (" + advCovered + "/" + pt.advDots +
        " dots found). Predator Type Advantage dots must be spent on its listed traits."
      );
    }
    if (pt.flawDots > 0 && flawCovered < pt.flawDots) {
      flawAlerts.push(
        "Missing " + pt.name + " Flaw: " + pt.flawLabel + " (" + flawCovered + "/" + pt.flawDots + " dots found)."
      );
    }
    if (pt.havenFlawDots > 0 && havenFlawCovered < pt.havenFlawDots) {
      havenFlawAlerts.push(
        pt.name + " requires Haven Flaw: Creepy 1 or Haunted 1 (" + havenFlawCovered + "/" + pt.havenFlawDots + " found)."
      );
    }

    return { advCovered, flawCovered, havenFlawCovered, advAlerts, flawAlerts, havenFlawAlerts };
  }

  function evaluateLoresheetGrants(lsActive, pool) {
    const res = {
      grantAdvTotal: 0,
      grantAdvCovered: 0,
      equivAdvOffset: 0,
      grantFlawTotal: 0,
      grantFlawCovered: 0,
      equivFlawOffset: 0,
      grantHavenFlawTotal: 0,
      grantHavenFlawCovered: 0,
      statusCovered: 0,
      infCovered: 0,
      grantSummaries: [],
      advAlerts: [],
      flawAlerts: [],
      havenFlawAlerts: [],
      infoAlerts: [],
    };
    const specSort = (a, b) => {
      const aAny = (a.targets || []).includes("any_bg") ? 100 : (a.targets || []).length;
      const bAny = (b.targets || []).includes("any_bg") ? 100 : (b.targets || []).length;
      return aAny - bAny;
    };

    // Pass 1: Direct permanent grants (added to budget and validated)
    const directAdvs = lsActive.advGrants.filter((x) => x.mode === "grant").sort(specSort);
    for (const g of directAdvs) {
      res.grantAdvTotal += g.dots;
      const cov = consumeAdvFromPool(pool, g.targets, g.dots, res);
      res.grantAdvCovered += cov;
      res.grantSummaries.push(g.source + " (+" + g.dots + " Adv: " + g.label + ")");
      if (cov < g.dots) {
        res.advAlerts.push(
          "Loresheet grant - " + g.source + ": add " + g.label + " (" + cov + "/" + g.dots + " dots on sheet)."
        );
      }
    }

    const directFlaws = lsActive.flawGrants.filter((x) => x.mode === "grant").sort(specSort);
    for (const g of directFlaws) {
      res.grantFlawTotal += g.dots;
      const cov = consumeFlawFromPool(pool, g.targets, g.dots);
      res.grantFlawCovered += cov;
      res.grantSummaries.push(g.source + " (+" + g.dots + " Flaw: " + g.label + ")");
      if (cov < g.dots) {
        res.flawAlerts.push(
          "Loresheet Flaw - " + g.source + ": add " + g.label + " (" + cov + "/" + g.dots + " dots on sheet)."
        );
      }
    }

    const directHFlaws = lsActive.havenFlawGrants.filter((x) => x.mode === "grant").sort(specSort);
    for (const g of directHFlaws) {
      res.grantHavenFlawTotal += g.dots;
      const cov = consumeHavenFlawFromPool(pool, g.targets, g.dots);
      res.grantHavenFlawCovered += cov;
      res.grantSummaries.push(g.source + " (+" + g.dots + " Haven Flaw: " + g.label + ")");
      if (cov < g.dots) {
        res.havenFlawAlerts.push(
          "Loresheet Haven Flaw - " + g.source + ": add " + g.label + " (" + cov + "/" + g.dots + " on sheet)."
        );
      }
    }

    // Pass 2: Permanent "counts as / equivalent to" traits (offset only if written on Page 2)
    const equivAdvs = lsActive.advGrants.filter((x) => x.mode === "equiv").sort(specSort);
    for (const g of equivAdvs) {
      const cov = consumeAdvFromPool(pool, g.targets, g.dots, res);
      res.equivAdvOffset += cov;
      if (cov > 0) {
        res.infoAlerts.push(
          g.source + ": " + g.label + " (offsetting " + cov + " " + (cov === 1 ? "dot" : "dots") + " listed on Page 2)."
        );
      } else {
        res.infoAlerts.push(
          g.source + ": counts as " + g.label + " (optional to list on Page 2; if added, up to " + g.dots + " matching " + (g.dots === 1 ? "dot" : "dots") + " will be credited)."
        );
      }
    }

    const equivFlaws = lsActive.flawGrants.filter((x) => x.mode === "equiv").sort(specSort);
    for (const g of equivFlaws) {
      const cov = consumeFlawFromPool(pool, g.targets, g.dots);
      res.equivFlawOffset += cov;
      if (cov > 0) {
        res.infoAlerts.push(
          g.source + ": " + g.label + " (tracked as " + cov + " Loresheet Flaw " + (cov === 1 ? "dot" : "dots") + " above base Flaws)."
        );
      } else {
        res.infoAlerts.push(
          g.source + ": counts as " + g.label + " (optional to list on Page 2)."
        );
      }
    }

    for (const note of lsActive.p2Notes) {
      res.infoAlerts.push(note);
    }

    return res;
  }

  function renderCCPage2() {
    const host = document.getElementById("cc-page2");
    if (!host) return;
    host.innerHTML = "";

    const ageKey = canonAge(STATE.fields.age);
    const clanKey = canonClan(STATE.fields.clan);
    const pt = getActivePTInfo();
    const lsActive = collectActiveLoresheetGrants();

    const baseAdv = ageKey === "Mortal" ? 12 : (ageKey === "Ancillae" ? 9 : 7);
    const ptAdv = pt ? pt.advDots : 0;

    const baseFlaw = ageKey === "Ancillae" ? 4 : 2;
    const ptFlaw = pt ? pt.flawDots : 0;
    const ptHavenFlawReq = pt ? pt.havenFlawDots : 0;

    let meritDots = 0;
    let flawDots = 0;
    let tbMeritCount = 0;
    let tbFlawCount = 0;
    let hasArchaicFlaw = false;
    const meritEntries = [];
    const flawEntries = [];

    for (let i = 1; i <= 7; i++) {
      const mVal = String(STATE.fields["merit_" + i] || "").trim();
      const mLo = mVal.toLowerCase();
      const md = STATE.dots["merit_" + i + "_dot"] || 0;
      if (isThinBloodTrait("m", mVal)) {
        tbMeritCount++;
      } else {
        meritDots += md;
        if (mVal || md > 0) meritEntries.push({ raw: mVal, lo: mLo, dots: md });
      }

      const fVal = String(STATE.fields["flaw_" + i] || "").trim();
      const fLo = fVal.toLowerCase();
      const fd = STATE.dots["flaw_" + i + "_dot"] || 0;
      if (isThinBloodTrait("f", fVal)) {
        tbFlawCount++;
      } else {
        flawDots += fd;
        if (fVal || fd > 0) flawEntries.push({ raw: fVal, lo: fLo, dots: fd });
      }
      if (getTraitCategory("f", fVal).toLowerCase() === "archaic" || fLo.startsWith("archaic,") || fLo === "archaic" || fLo === "living in the past") {
        hasArchaicFlaw = true;
      }
    }

    let bgAdvDots = 0;
    let bgFlawDots = 0;
    let totalStatusDots = 0;
    let inf3Count = 0;
    const bgAdvEntries = [];
    const bgFlawEntries = [];
    for (let b = 1; b <= 10; b++) {
      const bName = String(STATE.fields["background_" + b] || "").trim();
      const bLo = bName.toLowerCase();
      const d = STATE.dots["background_" + b + "_dot"] || 0;
      if (isBgFlawName(bName)) {
        bgFlawDots += d;
        if (bName || d > 0) bgFlawEntries.push({ lo: bLo, dots: d });
      } else {
        let eff = d;
        if (isAllyBg(bName)) {
          eff += Math.max(0, (STATE.dots["background_" + b + "_rel_dot"] || 1) - 1);
        }
        bgAdvDots += eff;
        if (bName || eff > 0) bgAdvEntries.push({ lo: bLo, dots: eff });
      }
      if (isBgNameMatch(bLo, "status")) totalStatusDots += d;
      if (isBgNameMatch(bLo, "influence") && d >= 3) inf3Count++;
    }
    const totalFlawDots = flawDots + bgFlawDots;

    let havenRatingTotal = 0;
    let havenPosDots = 0;
    let havenFlawDots = 0;
    const havenMeritEntries = [];
    const havenFlawEntries = [];
    for (let h = 1; h <= 2; h++) {
      const hr = STATE.dots["haven_" + h + "_rating_dot"] || 0;
      havenRatingTotal += hr;
      havenPosDots += hr;
      for (let i = 1; i <= 4; i++) {
        const hmVal = String(STATE.fields["haven_" + h + "_merit_" + i] || "").trim();
        const hmd = STATE.dots["haven_" + h + "_merit_" + i + "_dot"] || 0;
        havenPosDots += hmd;
        if (hmVal || hmd > 0) havenMeritEntries.push({ lo: hmVal.toLowerCase(), dots: hmd });
      }
      for (let j = 1; j <= 3; j++) {
        const hfVal = String(STATE.fields["haven_" + h + "_flaw_" + j] || "").trim();
        const hfd = STATE.dots["haven_" + h + "_flaw_" + j + "_dot"] || 0;
        havenFlawDots += hfd;
        if (hfVal || hfd > 0) havenFlawEntries.push({ lo: hfVal.toLowerCase(), dots: hfd });
      }
    }

    let lsDots = 0;
    let genLsCount = 0;
    let tier3LsCount = 0;
    let highTierLs = false;
    const forbiddenCcLs = [];
    for (let b = 1; b <= 4; b++) {
      const name = String(STATE.fields["loresheet_" + b + "_name"] || "").trim();
      let anyDots = false;
      let hasTier3 = false;
      for (let r = 1; r <= 5; r++) {
        const d = STATE.dots["loresheet_" + b + "_entry_" + r + "_dot"] || 0;
        if (d > 0) {
          anyDots = true;
          lsDots += d;
          if (d === 3) hasTier3 = true;
          if (d >= 4) highTierLs = true;
        }
      }
      if (b <= 3 && (name || anyDots)) genLsCount++;
      if (hasTier3) tier3LsCount++;
      const nLo = name.toLowerCase();
      if (nLo === "occult artifacts" || nLo === "relics of the veil") {
        forbiddenCcLs.push(name);
      }
    }

    // Shared pool: PT consumes first, then Loresheet direct grants, then Loresheet equivalents (no double-counting!)
    const pool = buildP2RemainingPool({
      merits: meritEntries,
      flaws: flawEntries,
      bgAdvs: bgAdvEntries,
      bgFlaws: bgFlawEntries,
      havenRatingTotal,
      havenMerits: havenMeritEntries,
      havenFlaws: havenFlawEntries,
    });
    const ptCheck = evaluatePTRequirements(pt, pool);
    const lsCheck = evaluateLoresheetGrants(lsActive, pool);

    const lsAdvAdd = lsCheck.grantAdvTotal + lsCheck.equivAdvOffset;
    const totalAdvBudget = baseAdv + ptAdv + lsAdvAdd;

    const lsFlawAdd = lsCheck.grantFlawTotal + lsCheck.equivFlawOffset;
    const totalFlawReq = baseFlaw + ptFlaw + lsFlawAdd;
    const totalHavenFlawReq = ptHavenFlawReq + lsCheck.grantHavenFlawTotal;
    const totalHavenFlawCovered = ptCheck.havenFlawCovered + lsCheck.grantHavenFlawCovered;

    const totalAdv = meritDots + bgAdvDots + havenPosDots + lsDots;
    const ptAdvMissing = ptAdv - ptCheck.advCovered;
    const lsAdvMissing = lsCheck.grantAdvTotal - lsCheck.grantAdvCovered;
    const totalAdvMissing = ptAdvMissing + lsAdvMissing;
    const freeAdvSpent = totalAdv - ptCheck.advCovered - lsCheck.grantAdvCovered - lsCheck.equivAdvOffset;

    const ptFlawMissing = ptFlaw - ptCheck.flawCovered;
    const lsFlawMissing = lsCheck.grantFlawTotal - lsCheck.grantFlawCovered;
    const totalFlawMissing = ptFlawMissing + lsFlawMissing;

    let advTone;
    if (totalAdvMissing > 0) {
      advTone = freeAdvSpent > baseAdv ? "err" : "warn";
    } else {
      advTone = totalAdv === totalAdvBudget ? "ok" : (totalAdv < totalAdvBudget ? "warn" : "info");
    }
    const flawTone = (totalFlawDots >= totalFlawReq && totalFlawMissing === 0) ? "ok" : "warn";

    const advBreakParts = [baseAdv + " base"];
    if (ptAdv > 0) advBreakParts.push(ptAdv + " " + pt.name);
    if (lsAdvAdd > 0) advBreakParts.push(lsAdvAdd + " Loresheets");

    let advLabel = advBreakParts.length > 1
      ? "Advantages: " + totalAdv + "/" + totalAdvBudget + " (" + advBreakParts.join(" + ") + ")"
      : "Advantages: " + totalAdv + "/" + totalAdvBudget;
    if (totalAdvMissing > 0) {
      const missParts = [];
      if (ptAdvMissing > 0) missParts.push(ptAdvMissing + " " + pt.name);
      if (lsAdvMissing > 0) missParts.push(lsAdvMissing + " Loresheet");
      advLabel = "Advantages: " + totalAdv + "/" + totalAdvBudget + " (missing " + missParts.join(" + ") + " " + (totalAdvMissing === 1 ? "dot" : "dots") + ")";
    }

    const flawBreakParts = [baseFlaw + " base"];
    if (ptFlaw > 0) flawBreakParts.push(ptFlaw + " " + pt.name);
    if (lsFlawAdd > 0) flawBreakParts.push(lsFlawAdd + " Loresheets");

    let flawLabel = flawBreakParts.length > 1
      ? "Flaws: " + totalFlawDots + "/" + totalFlawReq + " min (" + flawBreakParts.join(" + ") + ")"
      : "Flaws: " + totalFlawDots + "/" + totalFlawReq + " min";
    if (totalFlawMissing > 0) {
      const missF = [];
      if (ptFlawMissing > 0) missF.push(ptFlawMissing + " " + pt.name);
      if (lsFlawMissing > 0) missF.push(lsFlawMissing + " Loresheet");
      flawLabel = "Flaws: " + totalFlawDots + "/" + totalFlawReq + " min (missing " + missF.join(" + ") + " " + (totalFlawMissing === 1 ? "dot" : "dots") + ")";
    }

    const chips = [
      ccChip(advLabel, advTone),
      ccChip("Merits " + meritDots + " | BG " + bgAdvDots + " | Havens " + havenPosDots + " | LS " + lsDots, ""),
      ccChip(flawLabel, flawTone),
      ccChip("General Loresheets: " + genLsCount + "/2 max", genLsCount <= 2 ? "ok" : "err"),
    ];
    if (totalHavenFlawReq > 0) {
      const hfOk = totalHavenFlawCovered >= totalHavenFlawReq;
      const hfName = (ptHavenFlawReq > 0 && lsCheck.grantHavenFlawTotal > 0)
        ? "Required Haven Flaws"
        : (ptHavenFlawReq > 0 ? pt.name + " Haven Flaw" : "Loresheet Haven Flaw");
      chips.push(ccChip(hfName + ": " + totalHavenFlawCovered + "/" + totalHavenFlawReq, hfOk ? "ok" : "warn"));
    }

    if (clanKey === "Thin-Blooded") {
      const tbOk = tbMeritCount >= 1 && tbMeritCount <= 3 && tbMeritCount === tbFlawCount;
      chips.push(ccChip("Thin-Blood 1:1: " + tbMeritCount + " Merits / " + tbFlawCount + " Flaws", tbOk ? "ok" : "warn"));
    }

    const alerts = [];
    const hasBeautifulMerit = meritEntries.some((m) => m.lo.includes("beautiful") && m.dots > 0);
    const hasStunningMerit = meritEntries.some((m) => m.lo.includes("stunning") && m.dots > 0);
    if (hasBeautifulMerit && hasStunningMerit) {
      alerts.push(ccAlert("Stunning replaces Beautiful (do not list both; Sirens only need Stunning at 4 dots to spend +2 on the upgrade).", "err"));
    }
    for (const msg of ptCheck.advAlerts) {
      alerts.push(ccAlert(msg, freeAdvSpent > baseAdv ? "err" : "warn"));
    }
    for (const msg of lsCheck.advAlerts) {
      alerts.push(ccAlert(msg, freeAdvSpent > baseAdv ? "err" : "warn"));
    }
    for (const msg of ptCheck.flawAlerts) {
      alerts.push(ccAlert(msg, "warn"));
    }
    for (const msg of lsCheck.flawAlerts) {
      alerts.push(ccAlert(msg, "warn"));
    }
    for (const msg of ptCheck.havenFlawAlerts) {
      alerts.push(ccAlert(msg, "warn"));
    }
    for (const msg of lsCheck.havenFlawAlerts) {
      alerts.push(ccAlert(msg, "warn"));
    }
    if (ageKey === "Ancillae" && !hasArchaicFlaw) {
      alerts.push(ccAlert("Ancillae characters must include at least 1 Archaic Flaw inside their 4 mandatory Flaw dots.", "warn"));
    }
    if (genLsCount > 2) {
      alerts.push(ccAlert("Hard CC cap: maximum 2 General Loresheets at Character Creation (Bloodline / Descendant Of does not count against this limit).", "err"));
    }
    if (tier3LsCount > 1) {
      alerts.push(ccAlert("At most 1 Loresheet may be taken at Dot 3 at Character Creation.", "err"));
    }
    if (highTierLs) {
      alerts.push(ccAlert("Loresheet Tier 4-5 dots exceed the soft CC cap of 3 and require special ST approval.", "warn"));
    }
    if (forbiddenCcLs.length) {
      alerts.push(ccAlert(forbiddenCcLs.join(", ") + " cannot be taken at Character Creation.", "err"));
    }
    if (totalStatusDots > 1 + lsCheck.statusCovered) {
      alerts.push(ccAlert("Montreal rule: maximum 1 dot of Sect Status at Character Creation.", "err"));
    }
    if (inf3Count === 1 && lsCheck.infCovered < 3) {
      alerts.push(ccAlert("Influence 3 at Character Creation is rare and heavily scrutinized by Staff.", "warn"));
    } else if (inf3Count > 1 && lsCheck.infCovered < 3) {
      alerts.push(ccAlert("Multiple Influences at 3 dots are not allowed at Character Creation.", "err"));
    }
    for (const msg of lsCheck.infoAlerts) {
      alerts.push(ccAlert(msg, "info"));
    }

    const advDescParts = [baseAdv + " base"];
    if (ptAdv > 0) advDescParts.push(ptAdv + " from " + pt.name + ": " + pt.advLabel);
    if (lsAdvAdd > 0) advDescParts.push(lsAdvAdd + " from Loresheets");
    const flawDescParts = [baseFlaw + " base"];
    if (ptFlaw > 0) flawDescParts.push(ptFlaw + " from " + pt.name + ": " + pt.flawLabel);
    if (lsFlawAdd > 0) flawDescParts.push(lsFlawAdd + " from Loresheets");

    const ruleItems = [
      el("li", {
        html: "<strong>Budgets:</strong> <strong>" + totalAdvBudget + " Advantage dots</strong>" +
          (advDescParts.length > 1 ? " (" + advDescParts.join(" + ") + ")" : "") +
          ", and at least <strong>" + totalFlawReq + " Flaw dots</strong>" +
          (flawDescParts.length > 1 ? " (" + flawDescParts.join(" + ") + ")" : "") +
          ".",
      }),
      el("li", { html: "<strong>Allies:</strong> Every Ally starts with 1 free Reliability dot (cost = Effectiveness + Reliability - 1)." }),
    ];
    if (lsCheck.grantSummaries.length) {
      ruleItems.push(el("li", {
        html: "<strong>Active Loresheet Grants:</strong> " + lsCheck.grantSummaries.join("; ") + ".",
      }));
    }

    host.appendChild(el("div", { class: "cc-head" }, [
      el("span", { class: "cc-title", text: "Character Creation: Advantages, Flaws, Loresheets & Havens" }),
      el("div", { class: "cc-chips" }, chips),
    ]));
    host.appendChild(el("ul", { class: "cc-rules-list" }, ruleItems));
    if (alerts.length) {
      host.appendChild(el("div", { class: "cc-alerts" }, alerts));
    }
  }

  function renderCCPage3() {
    const host = document.getElementById("cc-page3");
    if (!host) return;
    host.innerHTML = "";

    const ageKey = canonAge(STATE.fields.age);
    const clanKey = canonClan(STATE.fields.clan);
    const pt = getActivePTInfo();
    const inClan = CC_CLAN_DISCIPLINES[clanKey] || null;
    const eligPTDiscs = getEligiblePTDiscs(pt, clanKey);

    let totalDiscDots = 0;
    let hasBS = false;
    let hasOb = false;
    let hasEligPTDisc = false;
    const missingPowerBlocks = [];
    const extraPowerBlocks = [];

    for (let d = 1; d <= 12; d++) {
      const name = String(STATE.fields["discipline_" + d] || "").trim();
      const canonKey = findDiscKey(name) || name;
      const lo = name.toLowerCase();
      const dots = STATE.dots["discipline_" + d + "_dot"] || 0;
      totalDiscDots += dots;
      if (lo === "blood sorcery") hasBS = true;
      if (lo === "oblivion") hasOb = true;
      if (dots > 0 && eligPTDiscs.includes(canonKey)) hasEligPTDisc = true;

      let filledPowers = 0;
      for (let p = 1; p <= 5; p++) {
        if (String(STATE.fields["discipline_" + d + "_power_" + p] || "").trim()) filledPowers++;
      }
      if (dots > filledPowers) {
        missingPowerBlocks.push((name || "Slot " + d) + " (" + filledPowers + "/" + dots + " powers)");
      } else if (filledPowers > dots) {
        extraPowerBlocks.push((name || "Slot " + d) + " (" + filledPowers + " powers for " + dots + " " + (dots === 1 ? "dot" : "dots") + ")");
      }
    }

    // Determine starting Discipline dot expectation (including Predator Type +1 dot!)
    let hasTBAff = false;
    let hasTBAlch = false;
    for (let i = 1; i <= 7; i++) {
      const mLo = String(STATE.fields["merit_" + i] || "").toLowerCase();
      if (mLo.includes("discipline affinity")) hasTBAff = true;
      if (mLo.includes("thin-blood alchemist")) hasTBAlch = true;
    }

    let discChipText = "Discipline Dots: " + totalDiscDots;
    let discChipTone = "info";
    if (ageKey === "Mortal" || clanKey === "Mortal") {
      discChipText = "Discipline Dots: " + totalDiscDots + "/0";
      discChipTone = totalDiscDots === 0 ? "ok" : "err";
    } else if (clanKey === "Ghoul") {
      discChipText = "Discipline Dots: " + totalDiscDots + "/1";
      discChipTone = totalDiscDots === 1 ? "ok" : (totalDiscDots === 0 ? "warn" : "info");
    } else if (clanKey === "Thin-Blooded") {
      const tbBase = (hasTBAff ? 1 : 0) + (hasTBAlch ? 1 : 0);
      const tbMax = tbBase + (hasTBAff && pt && eligPTDiscs.length ? 1 : 0);
      discChipText = "Discipline Dots: " + totalDiscDots + (tbMax > 0 ? "/" + (tbBase === tbMax ? tbBase : tbBase + "-" + tbMax) : "");
      discChipTone = (totalDiscDots >= tbBase && totalDiscDots <= tbMax) ? "ok" : (totalDiscDots < tbBase ? "warn" : "info");
    } else if (ageKey === "Ancillae") {
      const ptBonus = pt && eligPTDiscs.length ? 1 : 0;
      const minD = 5 + ptBonus;
      const maxD = 6 + ptBonus;
      discChipText = "Discipline Dots: " + totalDiscDots + "/" + minD + "-" + maxD + (ptBonus ? " (incl. +1 " + pt.name + ")" : "");
      discChipTone = (totalDiscDots >= minD && totalDiscDots <= maxD) ? "ok" : (totalDiscDots < minD ? "warn" : "info");
    } else {
      const ptBonus = pt && eligPTDiscs.length ? 1 : 0;
      const targetD = 3 + ptBonus;
      discChipText = "Discipline Dots: " + totalDiscDots + "/" + targetD + (ptBonus ? " (3 base + 1 " + pt.name + ")" : " (3 base)");
      discChipTone = totalDiscDots === targetD ? "ok" : (totalDiscDots < targetD ? "warn" : "info");
    }

    let ritFilled = 0;
    const rc = (DATA && DATA.rc_buckets) || { bs: [[]], ob: [[]] };
    const bsL1 = new Set(rc.bs[0] || []);
    const obL1 = new Set(rc.ob[0] || []);
    let hasBSL1 = false;
    let hasObL1 = false;
    for (let s = 1; s <= 20; s++) {
      const rVal = String(STATE.fields["ritual_" + s] || "").trim();
      if (!rVal) continue;
      ritFilled++;
      const rLvl = String(STATE.fields["ritual_level_" + s] || "").trim();
      const isTbaEntry = /\((Athanor|Calcinatio|Fixatio)\)$/.test(rVal);
      if (bsL1.has(rVal)) hasBSL1 = true;
      if (obL1.has(rVal)) hasObL1 = true;
      if (!isTbaEntry && rLvl === "1" && !bsL1.has(rVal) && !obL1.has(rVal)) {
        if (hasBS && !hasOb) hasBSL1 = true;
        else if (hasOb && !hasBS) hasObL1 = true;
      }
    }

    const chips = [ccChip(discChipText, discChipTone)];
    if (inClan) {
      chips.push(ccChip(clanKey + " In-Clan: " + inClan.join(", "), "ok"));
    } else if (clanKey === "Caitiff") {
      chips.push(ccChip("Caitiff: Any 2 Disciplines (no BS/Oblivion at CC for Fledgling/Neonate)", "info"));
    } else if (clanKey === "Thin-Blooded") {
      chips.push(ccChip("Thin-Blood: No base Disciplines (use Affinity / TBA Merit)", "info"));
    } else if (clanKey === "Mortal" || clanKey === "Ghoul" || ageKey === "Mortal") {
      chips.push(ccChip(clanKey === "Ghoul" ? "Ghoul: 1 Level 1 power from Domitor" : "Mortal: No Disciplines", "info"));
    }
    if (pt && eligPTDiscs.length && clanKey !== "Thin-Blooded") {
      chips.push(ccChip(
        pt.name + " (+1 " + eligPTDiscs.join("/") + "): " + (hasEligPTDisc ? "Included" : "Not added yet"),
        hasEligPTDisc ? "ok" : "warn"
      ));
    }
    if (ritFilled > 0) chips.push(ccChip("Rituals/Ceremonies/Formulae: " + ritFilled, ""));

    const rules = [];
    if (ageKey === "Ancillae" && clanKey !== "Thin-Blooded" && clanKey !== "Mortal" && clanKey !== "Ghoul") {
      rules.push("Ancillae Starting Spread: Focused (3 In-Clan, 1 In-Clan, 1 Any) OR Strategic (2 In-Clan, 2 In-Clan, 1 In-Clan, 1 Any), PLUS 1 dot from Predator Type.");
    } else if (clanKey === "Thin-Blooded") {
      rules.push("Thin-Bloods start with 0 base Disciplines. Discipline Affinity grants 1 dot (+1 from Predator Type only if it matches a non-Blood Sorcery, non-Oblivion Affinity). Thin-Blood Alchemist grants 1 dot of Thin-Blood Alchemy (pick a distillation method and Level 1 formula).");
    } else if (ageKey !== "Mortal" && clanKey !== "Mortal" && clanKey !== "Ghoul") {
      rules.push("Fledgling / Neonate Starting Spread: 2 dots in one In-Clan Discipline + 1 dot in a second In-Clan Discipline + 1 dot from Predator Type (4 starting dots total).");
    }
    rules.push("Predator Types offering Blood Sorcery or Oblivion only grant that dot if the Discipline is already In-Clan.");

    const alerts = [];
    if (clanKey === "Caitiff" && (ageKey === "Fledgling" || ageKey === "Neonate" || !ageKey) && (hasBS || hasOb)) {
      alerts.push(ccAlert("Caitiff Fledglings and Neonates cannot start with Blood Sorcery or Oblivion at Character Creation.", "err"));
    }
    if (extraPowerBlocks.length) {
      alerts.push(ccAlert("Too many powers selected for your dot rating: " + extraPowerBlocks.join("; ") + ".", "err"));
    }
    if (missingPowerBlocks.length) {
      alerts.push(ccAlert("Pick powers for your dots: " + missingPowerBlocks.join("; ") + ".", "warn"));
    }

    const ritualAlerts = [];
    const lsP3 = collectActiveLoresheetGrants();
    for (const msg of lsP3.p3Notes) {
      alerts.push(ccAlert(msg, "info"));
    }
    for (const msg of lsP3.p3RitualNotes) {
      alerts.push(ccAlert(msg, "info"));
      ritualAlerts.push(ccAlert(msg, "info"));
    }
    if (hasBS) {
      const msg = hasBSL1
        ? "Blood Sorcery: Free Level 1 Ritual included."
        : "Blood Sorcery grants 1 free Level 1 Ritual. Add it in the Rituals section below.";
      const tone = hasBSL1 ? "ok" : "warn";
      alerts.push(ccAlert(msg, tone));
      ritualAlerts.push(ccAlert(hasBSL1 ? "Free Level 1 Blood Sorcery Ritual included." : "Reminder: Blood Sorcery grants 1 free Level 1 Ritual.", tone));
    }
    if (hasOb) {
      const msg = hasObL1
        ? "Oblivion: Free Level 1 Ceremony included (verify prerequisite power)."
        : "Oblivion grants 1 free Level 1 Ceremony. Add it in the Rituals section below (verify prerequisite power).";
      const tone = hasObL1 ? "ok" : "warn";
      alerts.push(ccAlert(msg, tone));
      ritualAlerts.push(ccAlert(hasObL1 ? "Free Level 1 Oblivion Ceremony included (verify prerequisite power)." : "Reminder: Oblivion grants 1 free Level 1 Ceremony (verify prerequisite power).", tone));
    }

    host.appendChild(el("div", { class: "cc-head" }, [
      el("span", { class: "cc-title", text: "Character Creation: Disciplines, Powers & Rituals" }),
      el("div", { class: "cc-chips" }, chips),
    ]));
    host.appendChild(el("ul", { class: "cc-rules-list" }, rules.map((r) => el("li", { text: r }))));
    if (alerts.length) {
      host.appendChild(el("div", { class: "cc-alerts" }, alerts));
    }

    const ritHost = document.getElementById("cc-rituals");
    if (ritHost) {
      ritHost.innerHTML = "";
      if (ritualAlerts.length) {
        ritHost.classList.remove("hidden");
        ritHost.appendChild(el("div", { class: "cc-alerts" }, ritualAlerts));
      } else {
        ritHost.classList.add("hidden");
      }
    }
  }

  function updateCCGuide() {
    if (!ccGuideOn || !DATA || !STATE) return;
    renderCCIdentity();
    renderCCAttributes();
    renderCCSkills();
    renderCCTenets();
    renderCCTrackers();
    renderCCPage2();
    renderCCPage3();
  }

  /* ---------- UI Mounting ---------- */
  function bindTextInput(inputEl, fieldKey) {
    inputEl.value = STATE.fields[fieldKey] || "";
    inputEl.addEventListener("input", () => {
      STATE.fields[fieldKey] = inputEl.value;
      scheduleSave();
      if (fieldKey === "name" || fieldKey === "concept") {
        if (sharedMode) updateSharedBannerTitle();
        else if (fieldKey === "name") renderCharTabs();
      }
      if (fieldKey.endsWith("_spec") || fieldKey.startsWith("touchstone_")) {
        updateCCGuide();
      }
    });
  }

  function mountPage1() {
    document.querySelectorAll("#page-1 input[data-field]").forEach((inp) => {
      bindTextInput(inp, inp.dataset.field);
    });

    // Age select (Fledgling, Neonate, Ancillae, Mortal)
    const ageSel = document.getElementById("f-age");
    ageSel.innerHTML = "";
    for (const opt of DATA.dropdowns.age) {
      const o = el("option", { value: opt.trim(), text: opt.trim() || "-- Select Age --" });
      ageSel.appendChild(o);
    }
    ageSel.value = STATE.fields.age || "";
    ageSel.addEventListener("change", () => {
      STATE.fields.age = ageSel.value;
      onAgeChanged(ageSel.value);
      scheduleSave();
      updateCCGuide();
    });

    // Predator & Clan combos
    createCombobox(document.getElementById("mount-predator"), {
      id: "f-predator",
      field: "predator",
      placeholder: "Select Predator Type...",
      editable: false,
      items: simpleOptions(DATA.dropdowns.predator),
      onChange: (val) => onPredatorChanged(val),
    });

    createCombobox(document.getElementById("mount-clan"), {
      id: "f-clan",
      field: "clan",
      placeholder: "Select Clan...",
      editable: false,
      items: simpleOptions(DATA.dropdowns.clan),
      onChange: (val, committed) => onClanChanged(val, committed),
    });

    createCombobox(document.getElementById("mount-generation"), {
      id: "f-generation",
      field: "generation",
      placeholder: "Select Generation...",
      editable: false,
      items: simpleOptions(DATA.dropdowns.generation),
    });

    // Attributes
    const attrMount = document.getElementById("mount-attributes");
    attrMount.innerHTML = "";
    for (const cat of ["PHYSICAL", "SOCIAL", "MENTAL"]) {
      const col = el("div", { class: "cat-col" }, [el("div", { class: "cat-title", text: cat })]);
      for (const attr of DATA.config.attributes[cat]) {
        const key = "attr_" + attr.toLowerCase();
        const dotsHost = el("div");
        const row = el("div", { class: "stat-row" }, [
          el("span", { class: "stat-name", text: attr }),
          dotsHost,
        ]);
        col.appendChild(row);
        createDots(dotsHost, key, 5, {
          fixedFirst: true,
          onChange: () => {
            if (attr === "Stamina") updateHealthAuto();
            if (attr === "Composure" || attr === "Resolve") updateWillpowerAuto();
          },
        });
      }
      attrMount.appendChild(col);
    }

    // Skills
    const skillMount = document.getElementById("mount-skills");
    skillMount.innerHTML = "";
    for (const cat of ["PHYSICAL", "SOCIAL", "MENTAL"]) {
      const col = el("div", { class: "cat-col" }, [el("div", { class: "cat-title", text: cat })]);
      for (const skill of DATA.config.skills[cat]) {
        const slug = "skill_" + skill.toLowerCase().replace(/\s+/g, "_");
        const specInput = el("input", {
          type: "text",
          class: "skill-spec",
          placeholder: "Specialty",
          "data-field": slug + "_spec",
          autocomplete: "off",
        });
        bindTextInput(specInput, slug + "_spec");
        const dotsHost = el("div");
        col.appendChild(el("div", { class: "skill-row" }, [
          el("span", { class: "stat-name", text: skill }),
          specInput,
          dotsHost,
        ]));
        createDots(dotsHost, slug, 5);
      }
      skillMount.appendChild(col);
    }

    // Chronicle Tenets
    const tenMount = document.getElementById("mount-tenets");
    tenMount.innerHTML = "";
    for (let i = 1; i <= 3; i++) {
      const inp = el("input", { type: "text", "data-field": "tenet_" + i, placeholder: "Chronicle Tenet " + i });
      bindTextInput(inp, "tenet_" + i);
      tenMount.appendChild(inp);
    }
    const t4Host = el("div");
    tenMount.appendChild(t4Host);
    createCombobox(t4Host, {
      field: "tenet_4_sect",
      placeholder: "Select Sect Tenet...",
      editable: false,
      items: simpleOptions(DATA.dropdowns.sect_tenet),
      onChange: () => { if (sharedMode) updateSharedBannerTitle(); },
    });
    const t5Host = el("div");
    tenMount.appendChild(t5Host);
    createCombobox(t5Host, {
      field: "tenet_5_humanity8",
      placeholder: "Humanity 8 Tenet (auto-filled at Humanity 8+)...",
      items: simpleOptions(DATA.dropdowns.humanity_8_tenet),
    });
    const t6Host = el("div");
    tenMount.appendChild(t6Host);
    createCombobox(t6Host, {
      field: "tenet_6_humanity9",
      placeholder: "Humanity 9 Tenet (auto-filled at Humanity 9+)...",
      items: simpleOptions(DATA.dropdowns.humanity_9_tenet),
    });

    // Touchstones (6 single lines) & Multiline Clan Bane
    const tsMount = document.getElementById("mount-touchstones");
    const cbMount = document.getElementById("mount-clan-bane");
    tsMount.innerHTML = "";
    cbMount.innerHTML = "";
    for (let i = 1; i <= 6; i++) {
      const tInp = el("input", { type: "text", "data-field": "touchstone_" + i, placeholder: "Touchstone / Conviction " + i });
      bindTextInput(tInp, "touchstone_" + i);
      tsMount.appendChild(tInp);
    }
    const baneClanMount = document.getElementById("mount-bane-clan");
    if (baneClanMount) {
      createCombobox(baneClanMount, {
        id: "f-bane-clan",
        field: "bane_clan",
        placeholder: "Select Clan for Bane...",
        editable: false,
        items: getBaneClanOptions(),
        onChange: () => updateClanBaneUI(canonClan(STATE.fields.clan), true),
      });
    }

    const baneTa = el("textarea", {
      class: "textarea-bane",
      rows: "6",
      "data-field": "clan_bane",
      placeholder: "Auto-fills when Clan is chosen (editable)...",
    });
    bindTextInput(baneTa, "clan_bane");
    cbMount.appendChild(baneTa);

    const altCheck = document.getElementById("f-clan-alt-bane");
    altCheck.checked = !!STATE.checks.clan_alt_bane;
    altCheck.addEventListener("change", () => {
      STATE.checks.clan_alt_bane = altCheck.checked;
      updateClanBaneUI(canonClan(STATE.fields.clan), false);
      scheduleSave();
      updateCCGuide();
    });

    // Description (11 left fields + Languages & Appearance on right)
    const descMount = document.getElementById("mount-description");
    descMount.innerHTML = "";
    const descLeft = el("div", { class: "desc-left" });
    DATA.config.description_fields.forEach(([slug, lbl]) => {
      const leftInp = el("input", { type: "text", "data-field": "desc_" + slug, placeholder: lbl.replace(":", "") });
      bindTextInput(leftInp, "desc_" + slug);
      descLeft.appendChild(el("div", { class: "desc-row" }, [
        el("span", { class: "desc-lbl", text: lbl }),
        leftInp,
      ]));
    });
    const descRight = el("div", { class: "desc-right" });
    const langTa = el("textarea", {
      class: "textarea-languages",
      rows: "2",
      "data-field": "desc_languages",
      placeholder: "e.g. English, French",
    });
    bindTextInput(langTa, "desc_languages");
    const langField = el("div", { class: "field" }, [
      el("label", { text: "Languages" }),
      langTa,
      el("div", { class: "cc-box cc-box-compact cc-lang-hint", text: "Languages spoken are English + 1 of choice. Usually French as the game is set in Quebec, but it could be any language your character knows instead. Additional languages require Linguistics dots." }),
    ]);

    const descTa = el("textarea", {
      class: "textarea-appearance",
      rows: "8",
      "data-field": "desc_notes",
      placeholder: "Appearance, demeanor, distinguishing marks, clothing...",
    });
    bindTextInput(descTa, "desc_notes");
    const appField = el("div", { class: "field desc-app-field" }, [
      el("label", { text: "Appearance" }),
      descTa,
    ]);
    descRight.appendChild(langField);
    descRight.appendChild(appField);
    descMount.appendChild(descLeft);
    descMount.appendChild(descRight);

    // Notes (single multiline field)
    const notesMount = document.getElementById("mount-notes");
    notesMount.innerHTML = "";
    const notesTa = el("textarea", {
      class: "textarea-notes",
      rows: "6",
      "data-field": "notes",
      placeholder: "Character notes, XP log, reminders...",
    });
    bindTextInput(notesTa, "notes");
    notesMount.appendChild(notesTa);

    // Contiguous Trackers & Blood Potency
    createBoxes(document.getElementById("mount-health"), "health", 3, { contiguous: true, onChange: updateHealthPill });
    createBoxes(document.getElementById("mount-willpower"), "willpower", 3, {
      contiguous: true,
      onChange: () => { updateWillpowerPill(); updateCCGuide(); },
    });
    createBoxes(document.getElementById("mount-humanity"), "humanity", 2, {
      contiguous: true,
      onChange: (arr) => {
        const count = arr.filter(Boolean).length;
        document.getElementById("pill-humanity").textContent = count;
        syncHumanityTenetsUI(count);
        updateCCGuide();
      },
    });
    createBoxes(document.getElementById("mount-hunger"), "hunger", 1, {
      isHunger: true,
      contiguous: true,
      onChange: (arr) => { document.getElementById("pill-hunger").textContent = arr.filter(Boolean).length; },
    });

    createDots(document.getElementById("mount-bp-dots"), "blood_potency", 10, {
      split5: true,
      onChange: (bp) => updateBloodPotencyAuto(bp),
    });

    const bpStatsMount = document.getElementById("mount-bp-stats");
    bpStatsMount.innerHTML = "";
    for (const pair of DATA.config.blood_potency_stats) {
      for (const [slug, lbl] of pair) {
        const inp = el("input", { type: "text", "data-field": "bp_" + slug, placeholder: lbl });
        bindTextInput(inp, "bp_" + slug);
        bpStatsMount.appendChild(el("div", { class: "field" }, [
          el("label", { text: lbl }),
          inp,
        ]));
      }
    }

    createCombobox(document.getElementById("mount-resonance"), {
      field: "resonance",
      placeholder: "Resonance...",
      editable: false,
      items: simpleOptions(DATA.dropdowns.resonance),
    });
    createCombobox(document.getElementById("mount-hunting"), {
      field: "hunting",
      placeholder: "Hunting Pool...",
      editable: false,
      trimValue: true,
      items: buildHuntingOptions(),
      onChange: () => refreshHuntingUI(),
    });
  }

  function mountPage2() {
    // Merits & Flaws (with automatic dot rating fill + tooltips)
    const meritsMount = document.getElementById("mount-merits");
    const flawsMount = document.getElementById("mount-flaws");
    meritsMount.innerHTML = "";
    flawsMount.innerHTML = "";

    for (let i = 1; i <= 7; i++) {
      const mHost = el("div");
      const mDots = el("div");
      meritsMount.appendChild(el("div", { class: "trait-row" }, [mHost, mDots]));
      createCombobox(mHost, {
        field: "merit_" + i,
        placeholder: "Merit " + i + " (select or type)...",
        onChange: (val) => onMeritChanged(i, val),
      });
      createDots(mDots, "merit_" + i + "_dot", 5);

      const fHost = el("div");
      const fDots = el("div");
      flawsMount.appendChild(el("div", { class: "trait-row" }, [fHost, fDots]));
      createCombobox(fHost, {
        field: "flaw_" + i,
        placeholder: "Flaw " + i + " (select or type)...",
        onChange: (val) => onFlawChanged(i, val),
      });
      createDots(fDots, "flaw_" + i + "_dot", 5);
    }

    // Loresheets 1-3 (General) + 4 (Bloodline / Descendant Of - Clan-Filtered)
    const lsMount = document.getElementById("mount-loresheets");
    lsMount.innerHTML = "";
    const genItems = Object.keys(DATA.loresheets.general).sort().map((n) => ({ value: n, label: n }));
    const blItems = buildBloodlineOptions("");

    for (let b = 1; b <= 4; b++) {
      const isBl = b === 4;
      const nameHost = el("div");
      const headPill = el("span", {
        class: "pill pill-subtle",
        id: isBl ? "pill-bloodline-clan" : null,
        text: isBl ? "All Kindred (" + blItems.length + ")" : "General (" + genItems.length + ")",
      });
      const blk = el("div", { class: "ls-block" }, [
        el("div", { class: "ls-block-head" }, [
          el("span", { class: "ls-block-title", text: isBl ? "Bloodline / Descendant Of" : "Loresheet " + b }),
          headPill,
        ]),
        nameHost,
      ]);

      createCombobox(nameHost, {
        field: "loresheet_" + b + "_name",
        placeholder: isBl ? "Select Bloodline / Descendant Loresheet..." : "Select General Loresheet...",
        items: isBl ? blItems : genItems,
        onChange: (val, committed) => applyLoresheetUI(b, val, committed || !val.trim(), false),
      });

      for (let r = 1; r <= 5; r++) {
        const entryKey = "loresheet_" + b + "_entry_" + r;
        const pHost = el("div");
        const dotsHost = el("div");
        blk.appendChild(el("div", { class: "ls-power-row" }, [pHost, dotsHost]));
        createCombobox(pHost, {
          field: entryKey,
          placeholder: "Select power " + r + "...",
          items: [],
          emptyText: "Select a Loresheet above first",
          onChange: (val) => onLoresheetEntryChanged(b, r, val),
        });
        createDots(dotsHost, entryKey + "_dot", 5);
      }
      lsMount.appendChild(blk);
    }

    // 10 Backgrounds (4-line multiline textarea + dynamic Allies Reliability bar & Dot 5 cap)
    const bgMount = document.getElementById("mount-backgrounds");
    bgMount.innerHTML = "";
    const bgOpts = simpleOptions(DATA.dropdowns.backgrounds);
    for (let b = 1; b <= 10; b++) {
      const headCombo = el("div");
      const headDots = el("div");
      const relDotsHost = el("div");
      const allyBar = el("div", { class: "bg-ally-bar hidden" }, [
        el("span", { class: "bg-ally-label" }, [
          "Reliability:",
          el("span", { class: "bg-ally-hint", text: "(1 free dot, max 3)" }),
        ]),
        relDotsHost,
      ]);
      bgAllyDom[b] = allyBar;

      const notesTa = el("textarea", {
        class: "textarea-bg",
        rows: "3",
        "data-field": "background_" + b + "_notes",
        placeholder: "Details / notes...",
      });
      bindTextInput(notesTa, "background_" + b + "_notes");

      const blk = el("div", { class: "bg-block" }, [
        el("div", { class: "trait-row" }, [headCombo, headDots]),
        allyBar,
        notesTa,
      ]);
      createCombobox(headCombo, {
        field: "background_" + b,
        placeholder: "Background " + b + "...",
        items: bgOpts,
        onChange: (val) => updateBgAllyUI(b, val, false),
      });
      createDots(headDots, "background_" + b + "_dot", 5);
      createDots(relDotsHost, "background_" + b + "_rel_dot", 3, { fixedFirst: true });
      bgMount.appendChild(blk);
    }

    // Dual Independent 3-Dot Havens (Haven 1 & Haven 2)
    const havensMount = document.getElementById("mount-havens");
    havensMount.innerHTML = "";
    const locOpts = simpleOptions(DATA.dropdowns.haven_locations);

    for (let h = 1; h <= 2; h++) {
      const mobCheck = el("input", { type: "checkbox", id: "f-haven-" + h + "-mobile" });
      mobCheck.checked = !!STATE.checks["haven_" + h + "_mobile"];
      mobCheck.addEventListener("change", () => {
        STATE.checks["haven_" + h + "_mobile"] = mobCheck.checked;
        updateMobileHavenUI(h, false);
        scheduleSave();
        updateCCGuide();
      });

      const ratingHost = el("div");
      const nameInp = el("input", {
        type: "text",
        id: "f-haven-" + h + "-name",
        "data-field": "haven_" + h + "_name",
        placeholder: "Haven " + h + " name...",
        autocomplete: "off",
      });
      bindTextInput(nameInp, "haven_" + h + "_name");

      const meritsWrap = el("div", { class: "stack-xs" });
      const flawsWrap = el("div", { class: "stack-xs" });
      const locHost = el("div");
      const descTa = el("textarea", {
        class: "textarea-haven-desc",
        rows: "4",
        "data-field": "haven_" + h + "_description",
        placeholder: "Haven layout, defenses, security notes...",
      });
      bindTextInput(descTa, "haven_" + h + "_description");

      const panel = el("div", { class: "haven-panel" }, [
        el("div", { class: "haven-panel-head" }, [
          el("span", { class: "haven-panel-title", text: "Haven " + h }),
          el("div", { class: "haven-controls-row" }, [
            el("label", { class: "inline-check" }, [mobCheck, el("span", { text: "Mobile Haven?" })]),
            el("div", { class: "haven-rating-wrap" }, [
              el("span", { class: "sub-label", text: "Rating:" }),
              ratingHost,
            ]),
          ]),
        ]),
        el("div", { class: "field" }, [el("label", { for: "f-haven-" + h + "-name", text: "Name" }), nameInp]),
        el("div", {}, [el("h3", { class: "sub-heading", text: "Haven Merits" }), meritsWrap]),
        el("div", {}, [el("h3", { class: "sub-heading", text: "Haven Flaws" }), flawsWrap]),
        el("div", { class: "field" }, [el("label", { text: "Location" }), locHost]),
        el("div", { class: "field" }, [el("label", { text: "Description" }), descTa]),
      ]);

      createDots(ratingHost, "haven_" + h + "_rating_dot", 3);

      const hmInit = buildHavenTraitOptions("hm", DATA.haven_traits.mb, DATA.haven_traits.mm, false);
      const hfInit = buildHavenTraitOptions("hf", DATA.haven_traits.fb, DATA.haven_traits.fm, false);

      for (let i = 1; i <= 4; i++) {
        const fn = "haven_" + h + "_merit_" + i;
        const mh = el("div"), md = el("div");
        meritsWrap.appendChild(el("div", { class: "trait-row" }, [mh, md]));
        createCombobox(mh, {
          field: fn,
          placeholder: "Haven Merit " + i + "...",
          items: hmInit,
          onChange: (val) => applyTraitDotsUI("hm", fn, fn + "_dot", 3, val, false),
        });
        createDots(md, fn + "_dot", 3);
      }
      for (let j = 1; j <= 3; j++) {
        const fn = "haven_" + h + "_flaw_" + j;
        const fh = el("div"), fd = el("div");
        flawsWrap.appendChild(el("div", { class: "trait-row" }, [fh, fd]));
        createCombobox(fh, {
          field: fn,
          placeholder: "Haven Flaw " + j + "...",
          items: hfInit,
          onChange: (val) => applyTraitDotsUI("hf", fn, fn + "_dot", 3, val, false),
        });
        createDots(fd, fn + "_dot", 3);
      }

      createCombobox(locHost, {
        field: "haven_" + h + "_location",
        placeholder: "Select Montreal district or type...",
        items: locOpts,
      });

      havensMount.appendChild(panel);
    }
  }

  function mountPage3() {
    // 12 Disciplines (includes 3 TBA methods + Amalgam/Clan tooltips)
    const discMount = document.getElementById("mount-disciplines");
    discMount.innerHTML = "";
    const discOpts = simpleOptions(DATA.dropdowns.disciplines);

    for (let d = 1; d <= 12; d++) {
      const dHost = el("div");
      const dDots = el("div");
      const resBadge = el("div", { class: "disc-res-badge hidden" });
      discResBadges[d] = resBadge;

      const blk = el("div", { class: "disc-block" }, [
        el("div", { class: "disc-head" }, [dHost, dDots]),
        resBadge,
      ]);

      createCombobox(dHost, {
        field: "discipline_" + d,
        placeholder: "Discipline " + d + "...",
        editable: false,
        items: discOpts,
        onChange: (val, committed) => applyDisciplineUI(d, val, committed || !val.trim(), false),
      });
      createDots(dDots, "discipline_" + d + "_dot", 5, {
        onChange: () => checkResilienceChange(),
      });

      for (let lvl = 1; lvl <= 5; lvl++) {
        const pHost = el("div");
        blk.appendChild(el("div", { class: "disc-power-row" }, [
          el("span", { class: "disc-lvl", text: String(lvl) }),
          pHost,
        ]));
        createCombobox(pHost, {
          field: "discipline_" + d + "_power_" + lvl,
          placeholder: "Level " + lvl + " power...",
          items: [],
          onChange: (val) => {
            updatePowerTooltipUI(d, lvl, val);
            checkResilienceChange();
          },
        });
      }
      discMount.appendChild(blk);
    }

    // 20 Rituals, Ceremonies & Formulae (2 cols x 10 rows, smart Discipline filtering + auto-level)
    const ritMount = document.getElementById("mount-rituals");
    ritMount.innerHTML = "";
    const initRitOpts = buildRitualOptions("00000");
    const lvlOpts = simpleOptions(DATA.dropdowns.ritual_levels);

    for (let col = 0; col < 2; col++) {
      const colWrap = el("div", { class: "stack-xs" });
      for (let row = 0; row < 10; row++) {
        const slot = row + 1 + col * 10;
        const rHost = el("div");
        const lHost = el("div");
        colWrap.appendChild(el("div", { class: "ritual-row" }, [rHost, lHost]));
        createCombobox(rHost, {
          field: "ritual_" + slot,
          placeholder: "Ritual / Ceremony / Formula " + slot,
          items: initRitOpts,
          emptyText: "Select Blood Sorcery, Oblivion, or Thin-Blood Alchemy to see the available resources",
          onChange: (val) => applyRitualUI(slot, val, false),
        });
        createCombobox(lHost, {
          field: "ritual_level_" + slot,
          placeholder: "Lvl",
          items: lvlOpts,
        });
      }
      ritMount.appendChild(colWrap);
    }

    // 12 Blood Bonds (2 cols x 6 rows)
    const bbMount = document.getElementById("mount-blood-bonds");
    bbMount.innerHTML = "";
    for (let col = 0; col < 2; col++) {
      const colWrap = el("div", { class: "stack-xs" });
      for (let row = 0; row < 6; row++) {
        const slot = row + 1 + col * 6;
        const who = el("input", { type: "text", "data-field": "blood_bond_" + slot, placeholder: "Bound to..." });
        const rat = el("input", { type: "text", class: "center-input", "data-field": "blood_bond_rating_" + slot, placeholder: "Rating" });
        bindTextInput(who, "blood_bond_" + slot);
        bindTextInput(rat, "blood_bond_rating_" + slot);
        colWrap.appendChild(el("div", { class: "bond-row" }, [who, rat]));
      }
      bbMount.appendChild(colWrap);
    }
  }

  function mountPage4() {
    const gearMount = document.getElementById("mount-gear");
    const equipMount = document.getElementById("mount-equipment");
    const weapMount = document.getElementById("mount-weapons");
    const vehMount = document.getElementById("mount-vehicles");
    const histMount = document.getElementById("mount-history");
    gearMount.innerHTML = "";
    equipMount.innerHTML = "";
    weapMount.innerHTML = "";
    vehMount.innerHTML = "";
    histMount.innerHTML = "";

    for (let i = 1; i <= 8; i++) {
      const g = el("input", { type: "text", "data-field": "gear_" + i, placeholder: "Gear item " + i });
      const e = el("input", { type: "text", "data-field": "equipment_" + i, placeholder: "Owned equipment " + i });
      const v = el("input", { type: "text", "data-field": "vehicle_" + i, placeholder: "Vehicle " + i });
      bindTextInput(g, "gear_" + i);
      bindTextInput(e, "equipment_" + i);
      bindTextInput(v, "vehicle_" + i);
      gearMount.appendChild(g);
      equipMount.appendChild(e);
      vehMount.appendChild(v);
    }

    for (let i = 1; i <= 7; i++) {
      const w = el("input", { type: "text", "data-field": "weapon_" + i, placeholder: "Weapon " + i });
      const d = el("input", { type: "text", class: "center-input", "data-field": "weapon_damage_" + i, placeholder: "Dmg" });
      bindTextInput(w, "weapon_" + i);
      bindTextInput(d, "weapon_damage_" + i);
      weapMount.appendChild(el("div", { class: "weapon-row" }, [w, d]));
    }

    const histTa = el("textarea", {
      class: "textarea-history",
      rows: "10",
      "data-field": "history",
      placeholder: "Character background, Embrace story, mortal past, ties to Montreal...",
    });
    bindTextInput(histTa, "history");
    histMount.appendChild(histTa);

    // Visuals Upload / Dropzones (normalize any image format to PNG/JPEG for pdf-lib)
    for (const key of ["relationship_map", "character_sketch"]) {
      const dz = document.getElementById("dz-" + key);
      const fileInp = document.getElementById("input-" + key);
      const handleFile = (file) => {
        if (!file || !file.type.startsWith("image/")) {
          showToast("Please choose an image file (PNG, JPG, WebP).", "error");
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const maxDim = 1400;
            let w = img.naturalWidth, h = img.naturalHeight;
            if (w > maxDim || h > maxDim) {
              const s = Math.min(maxDim / w, maxDim / h);
              w = Math.round(w * s);
              h = Math.round(h * s);
            }
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            const isPng = file.type === "image/png" || file.type === "image/webp";
            if (!isPng) {
              ctx.fillStyle = "#ffffff";
              ctx.fillRect(0, 0, w, h);
            }
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = isPng ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.9);
            STATE.images[key] = dataUrl;
            syncVisualPreview(key);
            scheduleSave();
            showToast("Image loaded for PDF export.", "success");
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      };

      dz.addEventListener("click", () => fileInp.click());
      dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("drag-over"); });
      dz.addEventListener("dragleave", () => dz.classList.remove("drag-over"));
      dz.addEventListener("drop", (e) => {
        e.preventDefault();
        dz.classList.remove("drag-over");
        if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
      });
      fileInp.addEventListener("change", () => {
        if (fileInp.files && fileInp.files[0]) handleFile(fileInp.files[0]);
        fileInp.value = "";
      });
    }

    document.querySelectorAll("[data-pick-img]").forEach((btn) => {
      btn.addEventListener("click", () => document.getElementById("input-" + btn.dataset.pickImg).click());
    });
    document.querySelectorAll("[data-clear-img]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.clearImg;
        STATE.images[k] = "";
        syncVisualPreview(k);
        scheduleSave();
      });
    });
  }

  function syncVisualPreview(key) {
    const dataUrl = STATE.images[key];
    const prev = document.getElementById("preview-" + key);
    const empty = document.getElementById("dz-empty-" + key);
    const clr = document.getElementById("clear-" + key);
    if (dataUrl) {
      prev.src = dataUrl;
      prev.classList.remove("hidden");
      empty.classList.add("hidden");
      clr.classList.remove("hidden");
    } else {
      prev.src = "";
      prev.classList.add("hidden");
      empty.classList.remove("hidden");
      clr.classList.add("hidden");
    }
  }

  /* ---------- Full State -> DOM Sync (used on load, JSON import, PDF import, Reset) ---------- */
  function syncAllFromState() {
    // Plain inputs & textareas
    document.querySelectorAll("input[data-field], textarea[data-field]").forEach((inp) => {
      inp.value = STATE.fields[inp.dataset.field] || "";
    });
    document.getElementById("f-age").value = STATE.fields.age || "";

    // Checkboxes
    document.getElementById("f-clan-alt-bane").checked = !!STATE.checks.clan_alt_bane;
    for (let h = 1; h <= 2; h++) {
      const cb = document.getElementById("f-haven-" + h + "-mobile");
      if (cb) cb.checked = !!STATE.checks["haven_" + h + "_mobile"];
    }

    // Age -> Clan dropdown filtering (preserving saved values)
    lastAgeMode = ageMode(STATE.fields.age);
    lastAgeKey = canonAge(STATE.fields.age);
    lastPredKey = canonPredator(STATE.fields.predator);
    if (combos.clan) {
      combos.clan.setItems(simpleOptions(getClanListForMode(lastAgeMode)));
    }

    // Combos
    for (const [key, api] of Object.entries(combos)) {
      api.setValue(STATE.fields[key] || "");
    }

    // Dots
    for (const [key, api] of Object.entries(dotControls)) {
      const isFixed = key.startsWith("attr_") || key.endsWith("_rel_dot");
      api.setValue(STATE.dots[key] ?? (isFixed ? 1 : 0));
    }

    // Boxes (preserve saved Humanity without clobbering manual edits)
    for (const key of ["health", "willpower", "humanity", "hunger"]) {
      if (boxControls[key]) boxControls[key].setArray(STATE.boxes[key]);
    }

    // Clan-dependent UI (preserving saved values)
    const clanKey = canonClan(STATE.fields.clan);
    lastMortalClan = clanKey === "Mortal" || clanKey === "Ghoul";
    updateSireLabelUI(clanKey);
    applyClanTraitsUI(clanKey, true);
    lastBloodlineClan = "";
    applyClanBloodlinesUI(clanKey, true);

    // Restore trait tracking & tooltips without overwriting saved dots
    for (let i = 1; i <= 7; i++) {
      lastTraitKey["merit_" + i] = "";
      applyTraitDotsUI("m", "merit_" + i, "merit_" + i + "_dot", 5, STATE.fields["merit_" + i] || "", true);
      lastTraitKey["flaw_" + i] = "";
      applyTraitDotsUI("f", "flaw_" + i, "flaw_" + i + "_dot", 5, STATE.fields["flaw_" + i] || "", true);
    }
    const tc = hasTwiceCursed();
    lastTwiceCursed = tc;
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !tc);
    syncBaneClanSelectorUI(clanKey, true);

    // Loresheets
    for (let b = 1; b <= 4; b++) {
      lastLoresheetPerBlock[b] = "";
      applyLoresheetUI(b, STATE.fields["loresheet_" + b + "_name"] || "", false, true);
    }

    // Backgrounds & Allies Reliability
    for (let b = 1; b <= 10; b++) {
      lastBgAlly[b] = undefined;
      updateBgAllyUI(b, STATE.fields["background_" + b] || "", true);
    }

    // Dual Havens & Mobile Haven filtering + trait tooltips
    for (let h = 1; h <= 2; h++) {
      lastMobileHaven[h] = undefined;
      updateMobileHavenUI(h, true);
      for (let i = 1; i <= 4; i++) {
        const fn = "haven_" + h + "_merit_" + i;
        lastTraitKey[fn] = "";
        applyTraitDotsUI("hm", fn, fn + "_dot", 3, STATE.fields[fn] || "", true);
      }
      for (let j = 1; j <= 3; j++) {
        const fn = "haven_" + h + "_flaw_" + j;
        lastTraitKey[fn] = "";
        applyTraitDotsUI("hf", fn, fn + "_dot", 3, STATE.fields[fn] || "", true);
      }
    }

    // Disciplines & Rituals/Ceremonies/Formulae
    for (let d = 1; d <= 12; d++) {
      const dVal = STATE.fields["discipline_" + d] || "";
      lastDiscPerBlock[d] = dVal ? "" : "__reset__";
      applyDisciplineUI(d, dVal, true, true);
      if (!dVal) {
        for (let lvl = 1; lvl <= 5; lvl++) {
          const pc = combos["discipline_" + d + "_power_" + lvl];
          if (pc) pc.setTooltip("");
        }
      }
    }
    syncRitualChoicesUI(true);
    for (let slot = 1; slot <= 20; slot++) {
      lastRitualKey[slot] = "";
      applyRitualUI(slot, STATE.fields["ritual_" + slot] || "", true);
    }

    // Visuals & Pills
    syncVisualPreview("relationship_map");
    syncVisualPreview("character_sketch");
    lastResBonus = getResilienceBonus();
    const humCount = (STATE.boxes.humanity || []).filter(Boolean).length;
    document.getElementById("pill-bp").textContent = "BP " + (STATE.dots.blood_potency || 0);
    document.getElementById("pill-humanity").textContent = humCount;
    syncHumanityTenetsUI(humCount);
    document.getElementById("pill-hunger").textContent = (STATE.boxes.hunger || []).filter(Boolean).length;
    updateHealthPill();
    updateWillpowerPill();
    updateDotSummary();
  }

  /* ---------- Navigation & Toolbar Actions ---------- */
  function switchPage(pageNum) {
    const p = String(pageNum);
    document.querySelectorAll(".page-tab").forEach((t) => {
      const active = t.dataset.page === p;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".sheet-page").forEach((sec) => {
      sec.classList.toggle("active", sec.dataset.page === p);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function wireToolbar() {
    document.querySelectorAll(".page-tab").forEach((t) => {
      t.addEventListener("click", () => switchPage(t.dataset.page));
    });
    document.querySelectorAll("[data-goto-page]").forEach((b) => {
      b.addEventListener("click", () => switchPage(b.dataset.gotoPage));
    });

    // CC Guide Toggle
    const btnCC = document.getElementById("btn-cc-guide");
    if (btnCC) {
      btnCC.addEventListener("click", () => {
        ccGuideOn = !ccGuideOn;
        try { localStorage.setItem(CC_GUIDE_KEY, ccGuideOn ? "1" : "0"); } catch (_e) {}
        applyCCGuideVisibility();
        if (ccGuideOn) updateCCGuide();
      });
    }

    function buildExportFilename(ext) {
      const cleanPart = (raw, fallback) => {
        const s = String(raw || "")
          .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
          .replace(/\s+/g, " ")
          .replace(/^\.+|\.+$/g, "")
          .trim();
        return s || fallback;
      };
      const charName = cleanPart(STATE.fields.name, "Character");
      const playerName = cleanPart(STATE.fields.concept, "Player");
      const now = new Date();
      const dd = String(now.getDate()).padStart(2, "0");
      const mm = String(now.getMonth() + 1).padStart(2, "0");
      const yy = String(now.getFullYear()).slice(-2);
      return charName + " - " + playerName + " - " + dd + "-" + mm + "-" + yy + " - MTRbN." + ext;
    }

    // Export Editable PDF
    const doExportPdf = async () => {
      const btnTop = document.getElementById("btn-export-pdf");
      const btnBot = document.getElementById("btn-export-pdf-bottom");
      const origHtml = btnTop.innerHTML;
      btnTop.disabled = true;
      btnBot.disabled = true;
      btnTop.textContent = "Generating PDF...";
      try {
        const pdfBytes = await window.MBNPdfBridge.exportSheetToPdf(STATE, DATA, false);
        const blob = new Blob([pdfBytes], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const a = el("a", {
          href: url,
          download: buildExportFilename("pdf"),
        });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast("Editable PDF downloaded.", "success");
      } catch (err) {
        console.error(err);
        showToast("PDF export failed: " + (err.message || err), "error");
      } finally {
        btnTop.disabled = false;
        btnBot.disabled = false;
        btnTop.innerHTML = origHtml;
      }
    };
    document.getElementById("btn-export-pdf").addEventListener("click", doExportPdf);
    document.getElementById("btn-export-pdf-bottom").addEventListener("click", doExportPdf);

    // Character Tabs Bar: + New Sheet
    const btnNewTab = document.getElementById("btn-new-tab");
    if (btnNewTab) {
      btnNewTab.addEventListener("click", () => {
        createNewTab(null, "Opened a new blank character tab.");
      });
    }

    // Shared Preview Banner actions
    const btnSharedSave = document.getElementById("btn-shared-save-tab");
    if (btnSharedSave) {
      btnSharedSave.addEventListener("click", () => {
        createNewTab(STATE, "Saved shared sheet as a new tab.");
      });
    }
    const btnSharedReturn = document.getElementById("btn-shared-return");
    if (btnSharedReturn) {
      btnSharedReturn.addEventListener("click", () => {
        exitSharedPreview();
      });
    }

    // Share Character Modal (Discord post preview + direct share link)
    const shareModal = document.getElementById("share-modal");
    const sharePreviewCard = document.getElementById("share-preview-card");
    const shareDiscordBox = document.getElementById("share-discord-preview");
    const shareInput = document.getElementById("share-link-input");
    const shareBody = document.getElementById("share-modal-body");
    const shareClose = document.getElementById("btn-share-close");
    const shareCopyAgain = document.getElementById("btn-share-copy-again");
    const shareCopyDiscord = document.getElementById("btn-share-copy-discord");

    const closeShareModal = () => {
      if (shareModal) shareModal.classList.add("hidden");
    };
    const copyTextToClipboard = async (text) => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch (_e) {}
      try {
        const ta = el("textarea", { style: "position:fixed;opacity:0;pointer-events:none;" });
        ta.value = text;
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return !!ok;
      } catch (_e) {
        return false;
      }
    };

    const renderSharePreviewCard = (st) => {
      if (!sharePreviewCard) return;
      const info = getCharacterSummary(st);
      sharePreviewCard.innerHTML = "";
      sharePreviewCard.appendChild(el("div", { class: "share-preview-name", text: info.name }));
      const grid = el("div", { class: "share-preview-grid" });
      const rows = [
        ["Player", info.player || "-", false],
        ["Clan", info.clan || "-", true],
        ["Age", info.age || "-", false],
        ["Sect", info.sect || "-", true],
      ];
      for (const [lbl, val, isGold] of rows) {
        grid.appendChild(el("div", { class: "share-preview-item" }, [
          el("span", { class: "share-preview-lbl", text: lbl + ":" }),
          el("span", { class: "share-preview-val" + (isGold && val !== "-" ? " is-gold" : ""), text: val }),
        ]));
      }
      sharePreviewCard.appendChild(grid);
    };

    const btnShare = document.getElementById("btn-share-link");
    if (btnShare) {
      btnShare.addEventListener("click", async () => {
        try {
          const url = await buildShareUrl(STATE);
          const discordText = buildDiscordShareText(url, STATE);
          const hasImgs = !!(STATE.images && (STATE.images.relationship_map || STATE.images.character_sketch));
          if (shareModal && shareInput) {
            renderSharePreviewCard(STATE);
            if (shareDiscordBox) shareDiscordBox.value = discordText;
            shareInput.value = url;
            if (shareBody) {
              shareBody.textContent = hasImgs
                ? "Recipients view this sheet in safe preview mode without overwriting their own saved tabs. (Note: Page 4 images are not included in share links.)"
                : "Recipients view this sheet in safe preview mode without overwriting their own saved tabs.";
            }
            shareModal.classList.remove("hidden");
            if (shareCopyDiscord) shareCopyDiscord.focus();
          } else {
            const copied = await copyTextToClipboard(discordText);
            showToast(copied ? "Discord share post copied!" : "Could not copy share link.", copied ? "success" : "error");
          }
        } catch (err) {
          console.error(err);
          showToast("Could not create share link: " + (err.message || err), "error");
        }
      });
    }
    if (shareClose) shareClose.addEventListener("click", closeShareModal);
    if (shareModal) {
      shareModal.addEventListener("click", (e) => {
        if (e.target === shareModal) closeShareModal();
      });
    }
    if (shareCopyDiscord && shareDiscordBox) {
      shareCopyDiscord.addEventListener("click", async () => {
        const ok = await copyTextToClipboard(shareDiscordBox.value);
        if (ok) {
          showToast("Copied Discord post with character summary and sheet link!", "success");
          closeShareModal();
        } else {
          shareDiscordBox.focus();
          shareDiscordBox.select();
        }
      });
    }
    if (shareCopyAgain && shareInput) {
      shareCopyAgain.addEventListener("click", async () => {
        const ok = await copyTextToClipboard(shareInput.value);
        if (ok) {
          showToast("Direct share link copied to clipboard.", "success");
          closeShareModal();
        } else {
          shareInput.focus();
          shareInput.select();
        }
      });
    }

    // Export for Inconnu Discord Bot Modal
    const inconnuModal = document.getElementById("inconnu-modal");
    const inconnuSummaryEl = document.getElementById("inconnu-summary");
    const inconnuNotesEl = document.getElementById("inconnu-notes");
    const inconnuClose = document.getElementById("btn-inconnu-close");
    const inconnuCopy = document.getElementById("btn-inconnu-copy");
    const inconnuDownload = document.getElementById("btn-inconnu-download");
    let lastInconnuExport = null;

    const closeInconnuModal = () => {
      if (inconnuModal) inconnuModal.classList.add("hidden");
    };

    const btnExportInconnu = document.getElementById("btn-export-inconnu");
    if (btnExportInconnu) {
      btnExportInconnu.addEventListener("click", () => {
        const res = buildInconnuExport(STATE);
        lastInconnuExport = res;
        if (inconnuSummaryEl) {
          inconnuSummaryEl.innerHTML = "";
          const p = res.payload;
          inconnuSummaryEl.appendChild(el("div", { class: "inconnu-head" }, [
            el("span", { class: "inconnu-char-name", text: res.errors.length ? "(Character Name Required)" : p.name }),
            el("span", { class: "inconnu-splat-badge", text: p.splat }),
          ]));
          const row = el("div", { class: "inconnu-stats-row" }, [
            el("span", { class: "inconnu-stat-pill", html: "Health <strong>" + p.health + "</strong>" }),
            el("span", { class: "inconnu-stat-pill", html: "Willpower <strong>" + p.willpower + "</strong>" }),
            el("span", { class: "inconnu-stat-pill", html: "Humanity <strong>" + p.humanity + "</strong>" }),
            el("span", { class: "inconnu-stat-pill", html: "BP <strong>" + p.blood_potency + "</strong>" }),
            el("span", { class: "inconnu-stat-pill", html: "Specs <strong>" + res.stats.specCount + "</strong>" }),
            el("span", { class: "inconnu-stat-pill", html: "Disciplines <strong>" + res.stats.discCount + "</strong> (" + res.stats.powerCount + " powers)" }),
            el("span", { class: "inconnu-stat-pill", html: "Custom Traits <strong>" + res.stats.customCount + "</strong>" }),
          ]);
          inconnuSummaryEl.appendChild(row);
          if (res.stats.customSummary.length) {
            inconnuSummaryEl.appendChild(el("div", {
              class: "inconnu-custom-preview",
              html: "<strong>Custom traits included:</strong> " + res.stats.customSummary.join(" | "),
            }));
          }
        }
        if (inconnuNotesEl) {
          inconnuNotesEl.innerHTML = "";
          const allMsgs = res.errors.length ? res.errors.concat(res.notes) : res.notes;
          if (allMsgs.length) {
            inconnuNotesEl.classList.remove("hidden");
            inconnuNotesEl.classList.toggle("is-err", res.errors.length > 0);
            inconnuNotesEl.appendChild(el("strong", { text: res.errors.length ? "Fix before importing into Inconnu:" : "Auto-adjusted for Inconnu:" }));
            inconnuNotesEl.appendChild(el("ul", {}, allMsgs.map((m) => el("li", { text: m }))));
          } else {
            inconnuNotesEl.classList.add("hidden");
            inconnuNotesEl.classList.remove("is-err");
          }
        }
        if (inconnuDownload) inconnuDownload.disabled = res.errors.length > 0;
        if (inconnuCopy) inconnuCopy.disabled = res.errors.length > 0;
        if (inconnuModal) {
          inconnuModal.classList.remove("hidden");
          if (res.errors.length === 0 && inconnuDownload) inconnuDownload.focus();
          else if (inconnuClose) inconnuClose.focus();
        }
      });
    }
    if (inconnuClose) inconnuClose.addEventListener("click", closeInconnuModal);
    if (inconnuModal) {
      inconnuModal.addEventListener("click", (e) => {
        if (e.target === inconnuModal) closeInconnuModal();
      });
    }
    if (inconnuCopy) {
      inconnuCopy.addEventListener("click", async () => {
        if (!lastInconnuExport || lastInconnuExport.errors.length) return;
        const ok = await copyTextToClipboard(JSON.stringify(lastInconnuExport.payload, null, 2));
        showToast(ok ? "Inconnu JSON copied to clipboard." : "Could not copy JSON.", ok ? "success" : "error");
        if (ok) closeInconnuModal();
      });
    }
    if (inconnuDownload) {
      inconnuDownload.addEventListener("click", () => {
        if (!lastInconnuExport || lastInconnuExport.errors.length) return;
        const jsonStr = JSON.stringify(lastInconnuExport.payload, null, 2);
        const safeName = lastInconnuExport.payload.name.replace(/[\\/:*?"<>|]/g, "").trim() || "Character";
        const blob = new Blob([jsonStr], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = el("a", { href: url, download: safeName + " - Inconnu.json" });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast("Downloaded Inconnu JSON! Upload in Discord with /character import (Progeny).", "success");
        closeInconnuModal();
      });
    }

    // Backup All Tabs (single restore JSON containing every tab + IndexedDB portraits/maps)
    const btnBackupWs = document.getElementById("btn-backup-workspace");
    if (btnBackupWs) {
      btnBackupWs.addEventListener("click", async () => {
        try {
          if (!sharedMode) {
            clearTimeout(saveTimer);
            persistWorkspaceNow();
          }
          const fullTabs = [];
          for (const tab of WORKSPACE.tabs) {
            const st = (!sharedMode && tab.id === WORKSPACE.activeId && STATE)
              ? cloneState(STATE)
              : migrateLoadedState(cloneState(tab.state), DATA);
            if (!st.images || (!st.images.relationship_map && !st.images.character_sketch)) {
              const imgs = await idbGetImages(tab.id);
              if (imgs) {
                st.images = {
                  relationship_map: imgs.relationship_map || "",
                  character_sketch: imgs.character_sketch || "",
                };
              }
            }
            fullTabs.push({
              id: tab.id,
              updatedAt: tab.updatedAt || Date.now(),
              state: st,
            });
          }
          const backupObj = {
            type: "mbn_workspace_backup",
            version: 1,
            exportedAt: new Date().toISOString(),
            activeId: WORKSPACE.activeId,
            tabs: fullTabs,
          };
          const now = new Date();
          const dd = String(now.getDate()).padStart(2, "0");
          const mm = String(now.getMonth() + 1).padStart(2, "0");
          const yy = String(now.getFullYear()).slice(-2);
          const blob = new Blob([JSON.stringify(backupObj, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = el("a", {
            href: url,
            download: "Montreal By Night - All Tabs Backup - " + dd + "-" + mm + "-" + yy + ".json",
          });
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
          showToast("Saved backup of all " + fullTabs.length + " character " + (fullTabs.length === 1 ? "tab" : "tabs") + ".", "success");
        } catch (err) {
          console.error(err);
          showToast("Could not create backup: " + (err.message || err), "error");
        }
      });
    }

    // Restore All Tabs Modal & File Input
    const fileRestoreWs = document.getElementById("file-restore-workspace");
    const btnRestoreWs = document.getElementById("btn-restore-workspace");
    const restoreModal = document.getElementById("restore-modal");
    const restoreCancel = document.getElementById("btn-restore-cancel");
    const restoreMerge = document.getElementById("btn-restore-merge");
    const restoreReplace = document.getElementById("btn-restore-replace");

    const closeRestoreModal = () => {
      pendingRestoreBackup = null;
      if (restoreModal) restoreModal.classList.add("hidden");
    };

    if (btnRestoreWs && fileRestoreWs) {
      btnRestoreWs.addEventListener("click", () => fileRestoreWs.click());
      fileRestoreWs.addEventListener("change", () => {
        const f = fileRestoreWs.files && fileRestoreWs.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const parsed = JSON.parse(reader.result);
            if (parsed && parsed.type === "mbn_workspace_backup" && Array.isArray(parsed.tabs)) {
              openWorkspaceBackupModal(parsed);
            } else if (parsed && typeof parsed === "object" && parsed.fields) {
              // Convenient fallback if someone picks a single-character JSON here
              const loaded = migrateLoadedState(parsed, DATA);
              if (sharedMode || !isStateBlank(STATE)) {
                createNewTab(loaded, "Opened character JSON in a new tab.");
              } else {
                STATE = loaded;
                syncAllFromState();
                persistWorkspaceNow();
                renderCharTabs();
                showToast("Loaded character sheet from JSON.", "success");
              }
            } else {
              throw new Error("File is not an MBN backup or character sheet JSON.");
            }
          } catch (err) {
            showToast("Could not restore backup: " + err.message, "error");
          }
        };
        reader.readAsText(f);
        fileRestoreWs.value = "";
      });
    }
    if (restoreCancel) restoreCancel.addEventListener("click", closeRestoreModal);
    if (restoreModal) {
      restoreModal.addEventListener("click", (e) => {
        if (e.target === restoreModal) closeRestoreModal();
      });
    }
    if (restoreMerge) {
      restoreMerge.addEventListener("click", () => {
        if (restoreModal) restoreModal.classList.add("hidden");
        applyWorkspaceRestore(false);
      });
    }
    if (restoreReplace) {
      restoreReplace.addEventListener("click", () => {
        if (restoreModal) restoreModal.classList.add("hidden");
        applyWorkspaceRestore(true);
      });
    }

    // Save JSON (single active sheet)
    document.getElementById("btn-save-json").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(STATE, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = el("a", { href: url, download: buildExportFilename("json") });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      showToast("Saved sheet JSON file.", "success");
    });

    // Load JSON (supports v1 & v2 sheets, opens in new tab if active sheet has data; also detects workspace backups)
    const fileJson = document.getElementById("file-load-json");
    document.getElementById("btn-load-json").addEventListener("click", () => fileJson.click());
    fileJson.addEventListener("change", () => {
      const f = fileJson.files && fileJson.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (parsed && parsed.type === "mbn_workspace_backup" && Array.isArray(parsed.tabs)) {
            openWorkspaceBackupModal(parsed);
            return;
          }
          if (!parsed || typeof parsed !== "object" || !parsed.fields) {
            throw new Error("Invalid MBN sheet JSON file.");
          }
          const loaded = migrateLoadedState(parsed, DATA);
          if (sharedMode || !isStateBlank(STATE)) {
            createNewTab(loaded, "Opened character JSON in a new tab.");
          } else {
            STATE = loaded;
            syncAllFromState();
            persistWorkspaceNow();
            renderCharTabs();
            showToast("Loaded character sheet from JSON.", "success");
          }
        } catch (err) {
          showToast("Could not load JSON: " + err.message, "error");
        }
      };
      reader.readAsText(f);
      fileJson.value = "";
    });

    // Import Editable PDF (opens in new tab if active sheet has data)
    const filePdf = document.getElementById("file-import-pdf");
    document.getElementById("btn-import-pdf").addEventListener("click", () => filePdf.click());
    filePdf.addEventListener("change", async () => {
      const f = filePdf.files && filePdf.files[0];
      if (!f) return;
      try {
        const buf = await f.arrayBuffer();
        const imported = await window.MBNPdfBridge.importSheetFromPdf(buf, DATA);
        const loaded = migrateLoadedState(imported, DATA);
        if (sharedMode || !isStateBlank(STATE)) {
          await createNewTab(loaded, "Imported PDF into a new character tab.");
        } else {
          STATE = loaded;
          syncAllFromState();
          persistWorkspaceNow();
          renderCharTabs();
          showToast("Imported character data from PDF.", "success");
        }
      } catch (err) {
        console.error(err);
        showToast(err.message || "Could not import PDF.", "error");
      }
      filePdf.value = "";
    });

    // Close Tab Modal
    const closeTabModal = document.getElementById("close-tab-modal");
    const closeTabCancel = document.getElementById("btn-close-tab-cancel");
    const closeTabConfirm = document.getElementById("btn-close-tab-confirm");
    const dismissCloseTabModal = () => {
      pendingCloseTabId = null;
      if (closeTabModal) closeTabModal.classList.add("hidden");
    };
    if (closeTabCancel) closeTabCancel.addEventListener("click", dismissCloseTabModal);
    if (closeTabModal) {
      closeTabModal.addEventListener("click", (e) => {
        if (e.target === closeTabModal) dismissCloseTabModal();
      });
    }
    if (closeTabConfirm) {
      closeTabConfirm.addEventListener("click", async () => {
        const id = pendingCloseTabId;
        dismissCloseTabModal();
        if (id) {
          await closeTabConfirmed(id);
          showToast("Character tab closed.");
        }
      });
    }

    // Reset (custom confirmation modal; clears only this active sheet / tab)
    const resetModal = document.getElementById("reset-modal");
    const resetCancel = document.getElementById("btn-reset-cancel");
    const resetConfirm = document.getElementById("btn-reset-confirm");

    const closeResetModal = () => {
      if (resetModal) resetModal.classList.add("hidden");
    };

    document.getElementById("btn-reset").addEventListener("click", () => {
      const resetBody = document.getElementById("reset-modal-body");
      if (resetBody) {
        resetBody.textContent = sharedMode
          ? "This will clear the fields in this temporary shared preview. Your own saved tabs will not be affected."
          : "This will clear all fields, dots, selections, and uploaded images on this tab back to a blank sheet. Your other tabs will not be affected.";
      }
      if (resetModal) {
        resetModal.classList.remove("hidden");
        if (resetCancel) resetCancel.focus();
      } else if (window.confirm("Reset this character sheet back to blank defaults?")) {
        STATE = makeEmptyState(DATA);
        syncAllFromState();
        if (!sharedMode) {
          persistWorkspaceNow();
          renderCharTabs();
        }
        showToast("Sheet reset to blank defaults.");
      }
    });

    if (resetCancel) resetCancel.addEventListener("click", closeResetModal);
    if (resetModal) {
      resetModal.addEventListener("click", (e) => {
        if (e.target === resetModal) closeResetModal();
      });
    }
    if (resetConfirm) {
      resetConfirm.addEventListener("click", () => {
        closeResetModal();
        STATE = makeEmptyState(DATA);
        syncAllFromState();
        if (sharedMode) {
          updateSharedBannerTitle();
        } else {
          persistWorkspaceNow();
          renderCharTabs();
        }
        showToast("Sheet reset to blank defaults.");
      });
    }

    // Global Escape closes any open modal
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (resetModal && !resetModal.classList.contains("hidden")) closeResetModal();
      if (closeTabModal && !closeTabModal.classList.contains("hidden")) dismissCloseTabModal();
      if (restoreModal && !restoreModal.classList.contains("hidden")) closeRestoreModal();
      if (shareModal && !shareModal.classList.contains("hidden")) closeShareModal();
      if (inconnuModal && !inconnuModal.classList.contains("hidden")) closeInconnuModal();
    });

    // Flush any pending save before closing browser tab
    window.addEventListener("beforeunload", () => {
      if (!sharedMode && saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
        persistWorkspaceNow();
      }
    });

    // Support opening a new #s=... share link dynamically via hashchange
    window.addEventListener("hashchange", () => {
      const payload = getSharePayloadFromHash();
      if (payload) {
        enterSharedPreview(payload);
      } else if (sharedMode) {
        exitSharedPreview();
      }
    });
  }

  /* ---------- Bootstrap ---------- */
  async function init() {
    const banner = document.getElementById("loading-banner");
    try {
      const resp = await fetch("./data/sheet_data.json");
      if (!resp.ok) throw new Error("Could not load sheet_data.json (HTTP " + resp.status + ")");
      DATA = await resp.json();

      await loadInitialWorkspace();

      try {
        const savedCC = localStorage.getItem(CC_GUIDE_KEY);
        if (savedCC === "0") ccGuideOn = false;
        const savedPreset = localStorage.getItem(CC_SKILL_PRESET_KEY);
        if (savedPreset && (savedPreset === "auto" || CC_SKILL_PRESETS[savedPreset])) {
          ccSkillPreset = savedPreset;
        }
      } catch (_e) {}

      mountPage1();
      mountPage2();
      mountPage3();
      mountPage4();
      wireToolbar();
      applyCCGuideVisibility();

      const sharePayload = getSharePayloadFromHash();
      if (sharePayload) {
        await enterSharedPreview(sharePayload);
      } else {
        renderCharTabs();
        syncAllFromState();
      }
      banner.classList.add("hidden");
    } catch (err) {
      console.error(err);
      banner.textContent = "Error loading sheet data: " + (err.message || err);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
