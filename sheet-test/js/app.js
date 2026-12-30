/* Montreal By Night (V5) - Interactive Character Sheet Builder App */
(function () {
  "use strict";

  const STORAGE_KEY = "mbn_v5_sheet_state_v2";
  const LEGACY_STORAGE_KEY = "mbn_v5_sheet_state_v1";
  let DATA = null;
  let STATE = null;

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

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(STATE));
      } catch (_e) {}
    }, 220);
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

  function buildTraitOptions(cat, baseArr, exclArr, clanKey) {
    const items = [];
    for (const name of baseArr) {
      items.push({ value: name, label: name, tag: formatDotBadge(cat, name, null) });
    }
    for (const rule of exclArr) {
      if (traitAllowedForClan(rule, clanKey)) {
        let prefix = null;
        if (rule[1] === 1) {
          prefix = rule[2].length === 1 ? rule[2][0] : "Clan";
        }
        items.push({ value: rule[0], label: rule[0], tag: formatDotBadge(cat, rule[0], prefix) });
      }
    }
    items.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
    return items;
  }

  function isDisallowedTraitVal(val, exclArr, clanKey) {
    const s = String(val || "").trim().toLowerCase();
    if (!s) return false;
    for (const rule of exclArr) {
      if (!traitAllowedForClan(rule, clanKey)) {
        const nm = rule[0].toLowerCase();
        if (s === nm || s.startsWith(nm)) return true;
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
    if (mask === "00000") return "All (BS, Ob & 3x TBA)";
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
    let bs = mask.charAt(0) === "1";
    let ob = mask.charAt(1) === "1";
    let ath = mask.charAt(2) === "1";
    let cal = mask.charAt(3) === "1";
    let fix = mask.charAt(4) === "1";
    if (!bs && !ob && !ath && !cal && !fix) {
      bs = true; ob = true; ath = true; cal = true; fix = true;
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
    if (!editable) input.readOnly = true;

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
        if (q && !it.label.toLowerCase().includes(q)) continue;
        if (pendingHeader) {
          menu.appendChild(el("div", { class: "combo-opt is-header", text: pendingHeader.label }));
          pendingHeader = null;
        }
        const row = el("div", { class: "combo-opt", role: "option" }, [
          el("span", { text: it.label }),
          it.tag ? el("span", { class: "combo-tag", text: it.tag }) : null,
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
            ? (items.length ? "No exact match - keep typing to use custom text" : "Pick parent option first, or type custom text")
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
      input.value = val;
      STATE.fields[fieldKey] = val;
      close();
      if (opts.onChange) opts.onChange(val, true);
      scheduleSave();
      updateDotSummary();
    }

    input.addEventListener("focus", () => open(true));
    input.addEventListener("input", () => {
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
        } else {
          close();
        }
      } else if (e.key === "Escape") {
        close();
      }
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      if (isOpen) close();
      else {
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
        if (isOpen) renderMenu(input.value);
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
    const sta = STATE.dots.attr_stamina || 1;
    const res = getResilienceBonus();
    const text = res > 0
      ? count + " (Sta " + sta + " + 3 + Res " + res + ")"
      : count + " (Sta " + sta + " + 3)";
    document.getElementById("pill-health").textContent = text;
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
    const com = STATE.dots.attr_composure || 1;
    const res = STATE.dots.attr_resolve || 1;
    document.getElementById("pill-willpower").textContent = count + " (Com " + com + " + Res " + res + ")";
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
    }
  }

  function onPredatorChanged(rawPred) {
    const pKey = canonPredator(rawPred);
    if (pKey === lastPredKey) return;
    lastPredKey = pKey;
    updateHumanityAuto();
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

  function updateClanBaneUI(clanKey, allowClear) {
    const tc = hasTwiceCursed();
    lastTwiceCursed = tc;
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !tc);

    const setBaneVal = (txt) => {
      const clean = String(txt || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      STATE.fields.clan_bane = clean;
      const ta = document.querySelector('[data-field="clan_bane"]');
      if (ta) ta.value = clean;
    };

    if (!clanKey || clanKey === "Ghoul" || clanKey === "Mortal") {
      if (allowClear || clanKey === "Ghoul" || clanKey === "Mortal") setBaneVal("");
      return;
    }
    const entry = DATA.clan_banes[clanKey];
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
  }

  function onFlawChanged(idx, val) {
    applyTraitDotsUI("f", "flaw_" + idx, "flaw_" + idx + "_dot", 5, val, false);
    const tc = hasTwiceCursed();
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !tc);
    if (tc !== lastTwiceCursed) {
      lastTwiceCursed = tc;
      const clanKey = canonClan(STATE.fields.clan);
      if (clanKey && DATA.clan_banes[clanKey]) {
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

  function applyLoresheetUI(blockIdx, chosenName, allowClear, preserveExisting) {
    const cat = blockIdx === 4 ? "bloodline" : "general";
    const key = String(chosenName || "").trim();
    const rows = key && DATA.loresheets[cat] ? DATA.loresheets[cat][key] : null;

    for (let r = 1; r <= 5; r++) {
      const dom = lsRowDom[blockIdx + "_" + r];
      const fieldKey = "loresheet_" + blockIdx + "_entry_" + r;
      const dotKey = fieldKey + "_dot";

      if (!key) {
        if (allowClear && !preserveExisting) {
          STATE.fields[fieldKey] = "";
          dom.input.value = "";
          dotControls[dotKey].setValue(0);
        }
        dom.input.classList.remove("hidden");
        dom.bannedBox.classList.add("hidden");
        dotControls[dotKey].setDisabled(false);
        continue;
      }

      if (!rows) {
        dom.input.classList.remove("hidden");
        dom.bannedBox.classList.add("hidden");
        dotControls[dotKey].setDisabled(false);
        continue;
      }

      const p = rows[r - 1];
      if (p[1] === 1) {
        const fullTxt = p[0] + " - BANNED POWER";
        STATE.fields[fieldKey] = fullTxt;
        dom.input.value = fullTxt;
        dom.input.classList.add("hidden");
        dom.bannedName.textContent = p[0];
        dom.bannedBox.classList.remove("hidden");
        dotControls[dotKey].setValue(0);
        dotControls[dotKey].setDisabled(true);
      } else {
        if (!preserveExisting) {
          STATE.fields[fieldKey] = p[0];
          dom.input.value = p[0];
        } else if (!STATE.fields[fieldKey]) {
          STATE.fields[fieldKey] = p[0];
          dom.input.value = p[0];
        } else {
          dom.input.value = STATE.fields[fieldKey];
        }
        dom.input.classList.remove("hidden");
        dom.bannedBox.classList.add("hidden");
        dotControls[dotKey].setDisabled(false);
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
    let attr = 0, skills = 0, merits = 0, flaws = 0, bg = 0, disc = 0;
    for (const cat of Object.keys(DATA.config.attributes)) {
      for (const a of DATA.config.attributes[cat]) attr += STATE.dots["attr_" + a.toLowerCase()] || 1;
    }
    for (const cat of Object.keys(DATA.config.skills)) {
      for (const s of DATA.config.skills[cat]) skills += STATE.dots["skill_" + s.toLowerCase().replace(/\s+/g, "_")] || 0;
    }
    for (let i = 1; i <= 7; i++) {
      merits += STATE.dots["merit_" + i + "_dot"] || 0;
      flaws += STATE.dots["flaw_" + i + "_dot"] || 0;
    }
    for (let b = 1; b <= 10; b++) {
      bg += STATE.dots["background_" + b + "_dot"] || 0;
      if (isAllyBg(STATE.fields["background_" + b])) {
        bg += Math.max(0, (STATE.dots["background_" + b + "_rel_dot"] || 1) - 1);
      }
    }
    for (let d = 1; d <= 12; d++) disc += STATE.dots["discipline_" + d + "_dot"] || 0;

    document.getElementById("sum-attr").textContent = attr;
    document.getElementById("sum-skills").textContent = skills;
    document.getElementById("sum-merits").textContent = merits;
    document.getElementById("sum-flaws").textContent = flaws;
    document.getElementById("sum-bg").textContent = bg;
    document.getElementById("sum-disc").textContent = disc;
  }

  /* ---------- UI Mounting ---------- */
  function bindTextInput(inputEl, fieldKey) {
    inputEl.value = STATE.fields[fieldKey] || "";
    inputEl.addEventListener("input", () => {
      STATE.fields[fieldKey] = inputEl.value;
      scheduleSave();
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
    });

    // Predator & Clan combos
    createCombobox(document.getElementById("mount-predator"), {
      id: "f-predator",
      field: "predator",
      placeholder: "Select Predator Type...",
      items: simpleOptions(DATA.dropdowns.predator),
      onChange: (val) => onPredatorChanged(val),
    });

    createCombobox(document.getElementById("mount-clan"), {
      id: "f-clan",
      field: "clan",
      placeholder: "Select Clan...",
      items: simpleOptions(DATA.dropdowns.clan),
      onChange: (val, committed) => onClanChanged(val, committed),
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
    });

    // Description (11 left fields + single multiline desc_notes on right)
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
    const descRight = el("div", { class: "desc-right field" });
    const descTa = el("textarea", {
      rows: "11",
      "data-field": "desc_notes",
      placeholder: "Appearance, demeanor, distinguishing marks, clothing...",
    });
    bindTextInput(descTa, "desc_notes");
    descRight.appendChild(el("label", { text: "Appearance & Details" }));
    descRight.appendChild(descTa);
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
    createBoxes(document.getElementById("mount-willpower"), "willpower", 3, { contiguous: true, onChange: updateWillpowerPill });
    createBoxes(document.getElementById("mount-humanity"), "humanity", 2, {
      contiguous: true,
      onChange: (arr) => {
        const count = arr.filter(Boolean).length;
        document.getElementById("pill-humanity").textContent = count;
        syncHumanityTenetsUI(count);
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
      items: simpleOptions(DATA.dropdowns.resonance),
    });
    createCombobox(document.getElementById("mount-hunting"), {
      field: "hunting",
      placeholder: "Hunting Pool...",
      items: simpleOptions(DATA.dropdowns.hunting_pools),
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
        onChange: (val) => applyTraitDotsUI("m", "merit_" + i, "merit_" + i + "_dot", 5, val, false),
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
        const inp = el("input", { type: "text", "data-field": entryKey, placeholder: "Tier " + r + " power" });
        bindTextInput(inp, entryKey);

        const bannedName = el("span", { class: "ls-banned-name" });
        const bannedBox = el("div", { class: "ls-banned-box hidden" }, [
          bannedName,
          el("span", { class: "ls-banned-tag", text: "BANNED POWER" }),
        ]);

        const dotsHost = el("div");
        blk.appendChild(el("div", { class: "ls-power-row" }, [
          el("span", { class: "ls-tier-num", text: String(r) }),
          el("div", {}, [inp, bannedBox]),
          dotsHost,
        ]));
        createDots(dotsHost, entryKey + "_dot", 5);
        lsRowDom[b + "_" + r] = { input: inp, bannedBox, bannedName };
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

    // 12 Blood Bonds / Vinculi (2 cols x 6 rows)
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

    // Loresheets
    for (let b = 1; b <= 4; b++) {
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
      lastDiscPerBlock[d] = "";
      applyDisciplineUI(d, STATE.fields["discipline_" + d] || "", false, true);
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
    document.getElementById("pill-bp").textContent = "BP " + (STATE.dots.blood_potency || 0);
    document.getElementById("pill-humanity").textContent = (STATE.boxes.humanity || []).filter(Boolean).length;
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
        const safeName = (STATE.fields.name || "Character").trim().replace(/[^a-zA-Z0-9_\-\s]/g, "").replace(/\s+/g, "_") || "Character";
        const a = el("a", {
          href: url,
          download: "MBN_" + safeName + ".pdf",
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

    // Save JSON
    document.getElementById("btn-save-json").addEventListener("click", () => {
      const safeName = (STATE.fields.name || "Character").trim().replace(/[^a-zA-Z0-9_\-\s]/g, "").replace(/\s+/g, "_") || "Character";
      const blob = new Blob([JSON.stringify(STATE, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = el("a", { href: url, download: "MBN_" + safeName + ".json" });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      showToast("Saved sheet JSON file.", "success");
    });

    // Load JSON (supports v1 & v2 files)
    const fileJson = document.getElementById("file-load-json");
    document.getElementById("btn-load-json").addEventListener("click", () => fileJson.click());
    fileJson.addEventListener("change", () => {
      const f = fileJson.files && fileJson.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (!parsed || typeof parsed !== "object" || !parsed.fields) {
            throw new Error("Invalid MBN sheet JSON file.");
          }
          STATE = migrateLoadedState(parsed, DATA);
          syncAllFromState();
          scheduleSave();
          showToast("Loaded character sheet from JSON.", "success");
        } catch (err) {
          showToast("Could not load JSON: " + err.message, "error");
        }
      };
      reader.readAsText(f);
      fileJson.value = "";
    });

    // Import Editable PDF (supports modern & legacy PDFs)
    const filePdf = document.getElementById("file-import-pdf");
    document.getElementById("btn-import-pdf").addEventListener("click", () => filePdf.click());
    filePdf.addEventListener("change", async () => {
      const f = filePdf.files && filePdf.files[0];
      if (!f) return;
      try {
        const buf = await f.arrayBuffer();
        const imported = await window.MBNPdfBridge.importSheetFromPdf(buf, DATA);
        STATE = migrateLoadedState(imported, DATA);
        syncAllFromState();
        scheduleSave();
        showToast("Imported character data from PDF.", "success");
      } catch (err) {
        console.error(err);
        showToast(err.message || "Could not import PDF.", "error");
      }
      filePdf.value = "";
    });

    // Reset
    document.getElementById("btn-reset").addEventListener("click", () => {
      if (!window.confirm("Reset the entire character sheet back to blank defaults?")) return;
      STATE = makeEmptyState(DATA);
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      syncAllFromState();
      showToast("Sheet reset to blank defaults.");
    });
  }

  /* ---------- Bootstrap ---------- */
  async function init() {
    const banner = document.getElementById("loading-banner");
    try {
      const resp = await fetch("./data/sheet_data.json");
      if (!resp.ok) throw new Error("Could not load sheet_data.json (HTTP " + resp.status + ")");
      DATA = await resp.json();

      // Restore autosaved state (auto-migrating from v1 if present)
      try {
        const saved = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
        STATE = saved ? migrateLoadedState(JSON.parse(saved), DATA) : makeEmptyState(DATA);
      } catch (_e) {
        STATE = makeEmptyState(DATA);
      }

      mountPage1();
      mountPage2();
      mountPage3();
      mountPage4();
      wireToolbar();
      syncAllFromState();
      banner.classList.add("hidden");
    } catch (err) {
      console.error(err);
      banner.textContent = "Error loading sheet data: " + (err.message || err);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
