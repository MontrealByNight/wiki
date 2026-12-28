/* Montreal By Night (V5) - Interactive Character Sheet Builder App */
(function () {
  "use strict";

  const STORAGE_KEY = "mbn_v5_sheet_state_v1";
  let DATA = null;
  let STATE = null;

  // Registry of mounted dynamic components for live syncing
  const combos = {};
  const dotControls = {};
  const boxControls = {};
  const lsRowDom = {};
  const discResBadges = {};

  let lastResBonus = 0;
  let lastTwiceCursed = false;
  let lastTraitsClan = "";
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
      version: 1,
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
        resonance: "",
        hunting: "",
      },
      dots: {
        blood_potency: 0,
        haven_rating_dot: 0,
      },
      boxes: {
        health: Array.from({ length: 15 }, (_, i) => i < 4),
        willpower: Array.from({ length: 15 }, (_, i) => i < 2),
        humanity: Array.from({ length: 10 }, () => false),
        hunger: Array.from({ length: 5 }, () => false),
      },
      checks: {
        clan_alt_bane: false,
        haven_none: false,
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
    return state;
  }

  /* ---------- Clan / Trait / Discipline Rule Helpers ---------- */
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

  function traitAllowedForClan(rule, clanKey) {
    const mode = rule[1];
    const clans = rule[2];
    const inList = clans.includes(clanKey);
    return mode === 1 ? inList : !inList;
  }

  function buildTraitOptions(baseArr, exclArr, clanKey) {
    const items = [];
    for (const name of baseArr) {
      items.push({ value: name, label: name, tag: null });
    }
    for (const rule of exclArr) {
      if (traitAllowedForClan(rule, clanKey)) {
        let tag = null;
        if (rule[1] === 1) {
          tag = rule[2].length === 1 ? rule[2][0] : "Clan";
        }
        items.push({ value: rule[0], label: rule[0], tag });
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

  function findDiscKey(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    if (DATA.discipline_powers[s]) return s;
    const lo = s.toLowerCase();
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

      // Always include quick clear row if field has a value
      if ((input.value || "").trim()) {
        const clearRow = el("div", { class: "combo-opt is-clear", text: "(Clear selection)" });
        clearRow.addEventListener("mousedown", (e) => {
          e.preventDefault();
          pick("");
        });
        menu.appendChild(clearRow);
      }

      // Filter items, keeping section headers only when they have matching children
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
    };
    combos[fieldKey] = api;
    return api;
  }

  /* ---------- Clickable Dots & Tracker Boxes ---------- */
  function createDots(mountEl, key, count, opts) {
    const fixedFirst = !!(opts && opts.fixedFirst);
    const split5 = !!(opts && opts.split5);
    const container = el("div", { class: split5 ? "dots-bp" : "dots" });
    const btns = [];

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
        const v = Math.max(minVal, Math.min(count, Number(lvl) || 0));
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
        });
        b.addEventListener("click", () => {
          const arr = STATE.boxes[key];
          arr[idx] = !arr[idx];
          b.classList.toggle("filled", arr[idx]);
          if (opts && opts.onChange) opts.onChange(arr);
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

  function applyClanTraitsUI(clanKey, preserveAll) {
    lastTraitsClan = clanKey;
    const mOpts = buildTraitOptions(DATA.traits.mb, DATA.traits.me, clanKey);
    const fOpts = buildTraitOptions(DATA.traits.fb, DATA.traits.fe, clanKey);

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
          dotControls["merit_" + i + "_dot"].setValue(0);
        }
      }
      const fc = combos["flaw_" + i];
      if (fc) {
        fc.setItems(fOpts);
        const fVal = STATE.fields["flaw_" + i] || "";
        if (!preserveAll && isDisallowedTraitVal(fVal, DATA.traits.fe, clanKey)) {
          fc.setValue("");
          dotControls["flaw_" + i + "_dot"].setValue(0);
        }
      }
    }
    lastTwiceCursed = hasTwiceCursed();
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !lastTwiceCursed);
  }

  function updateClanBaneUI(clanKey, allowClear) {
    const tc = hasTwiceCursed();
    lastTwiceCursed = tc;
    document.getElementById("badge-twice-cursed").classList.toggle("hidden", !tc);

    const setBaneLines = (arr) => {
      for (let i = 1; i <= 6; i++) {
        const val = arr && i <= arr.length ? arr[i - 1] : "";
        STATE.fields["clan_bane_" + i] = val;
        const inp = document.querySelector('[data-field="clan_bane_' + i + '"]');
        if (inp) inp.value = val;
      }
    };

    if (!clanKey || clanKey === "Ghoul" || clanKey === "Mortal") {
      if (allowClear || clanKey === "Ghoul" || clanKey === "Mortal") setBaneLines([]);
      return;
    }
    const entry = DATA.clan_banes[clanKey];
    if (!entry) return;
    const isAlt = !!STATE.checks.clan_alt_bane;
    const lines = tc ? entry.b : (isAlt ? entry.a : entry.s);
    setBaneLines(lines);
  }

  function onClanChanged(rawClan, committed) {
    const clanKey = canonClan(rawClan);
    updateSireLabelUI(clanKey);
    if (clanKey !== lastTraitsClan) {
      applyClanTraitsUI(clanKey, false);
    }
    updateClanBaneUI(clanKey, committed || !rawClan.trim());
  }

  function onFlawChanged() {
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
        // Custom/typed loresheet name: leave rows freely editable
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

  const lastDiscPerBlock = {};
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
          if (!preservePowers) pc.setValue("");
        }
      }
      checkResilienceChange();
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
      return;
    }

    lastDiscPerBlock[discIdx] = key;
    for (let lvl = 1; lvl <= 5; lvl++) {
      const pc = combos["discipline_" + discIdx + "_power_" + lvl];
      pc.setItems(buildDiscPowerOptions(key, lvl));
      if (changed && !preservePowers) {
        pc.setValue("");
      }
    }
    checkResilienceChange();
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
    for (let b = 1; b <= 6; b++) bg += STATE.dots["background_" + b + "_dot"] || 0;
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
    // Static identity text inputs
    document.querySelectorAll("#page-1 input[data-field]").forEach((inp) => {
      bindTextInput(inp, inp.dataset.field);
    });

    // Age select
    const ageSel = document.getElementById("f-age");
    ageSel.innerHTML = "";
    for (const opt of DATA.dropdowns.age) {
      const o = el("option", { value: opt.trim(), text: opt.trim() || "-- Select Age --" });
      ageSel.appendChild(o);
    }
    ageSel.value = STATE.fields.age || "";
    ageSel.addEventListener("change", () => {
      STATE.fields.age = ageSel.value;
      scheduleSave();
    });

    // Predator & Clan combos
    createCombobox(document.getElementById("mount-predator"), {
      id: "f-predator",
      field: "predator",
      placeholder: "Select Predator Type...",
      items: simpleOptions(DATA.dropdowns.predator),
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
      placeholder: "Humanity 8 Tenet (optional)...",
      items: simpleOptions(DATA.dropdowns.humanity_8_tenet),
    });
    const t6Host = el("div");
    tenMount.appendChild(t6Host);
    createCombobox(t6Host, {
      field: "tenet_6_humanity9",
      placeholder: "Humanity 9 Tenet (optional)...",
      items: simpleOptions(DATA.dropdowns.humanity_9_tenet),
    });

    // Touchstones & Clan Bane
    const tsMount = document.getElementById("mount-touchstones");
    const cbMount = document.getElementById("mount-clan-bane");
    tsMount.innerHTML = "";
    cbMount.innerHTML = "";
    for (let i = 1; i <= 6; i++) {
      const tInp = el("input", { type: "text", "data-field": "touchstone_" + i, placeholder: "Touchstone / Conviction " + i });
      bindTextInput(tInp, "touchstone_" + i);
      tsMount.appendChild(tInp);

      const bInp = el("input", { type: "text", "data-field": "clan_bane_" + i, placeholder: "Clan Bane line " + i });
      bindTextInput(bInp, "clan_bane_" + i);
      cbMount.appendChild(bInp);
    }

    const altCheck = document.getElementById("f-clan-alt-bane");
    altCheck.checked = !!STATE.checks.clan_alt_bane;
    altCheck.addEventListener("change", () => {
      STATE.checks.clan_alt_bane = altCheck.checked;
      updateClanBaneUI(canonClan(STATE.fields.clan), false);
      scheduleSave();
    });

    // Description
    const descMount = document.getElementById("mount-description");
    descMount.innerHTML = "";
    DATA.config.description_fields.forEach(([slug, lbl], idx) => {
      const leftInp = el("input", { type: "text", "data-field": "desc_" + slug, placeholder: lbl.replace(":", "") });
      const rightInp = el("input", { type: "text", "data-field": "desc_line_" + (idx + 1), placeholder: "Appearance / details..." });
      bindTextInput(leftInp, "desc_" + slug);
      bindTextInput(rightInp, "desc_line_" + (idx + 1));
      descMount.appendChild(el("div", { class: "desc-row" }, [
        el("span", { class: "desc-lbl", text: lbl }),
        leftInp,
        rightInp,
      ]));
    });

    // Notes
    const notesMount = document.getElementById("mount-notes");
    notesMount.innerHTML = "";
    for (let i = 1; i <= 6; i++) {
      const inp = el("input", { type: "text", "data-field": "notes_" + i, placeholder: "Note line " + i });
      bindTextInput(inp, "notes_" + i);
      notesMount.appendChild(inp);
    }

    // Trackers & Blood Potency
    createBoxes(document.getElementById("mount-health"), "health", 3, { onChange: updateHealthPill });
    createBoxes(document.getElementById("mount-willpower"), "willpower", 3, { onChange: updateWillpowerPill });
    createBoxes(document.getElementById("mount-humanity"), "humanity", 2, {
      onChange: (arr) => { document.getElementById("pill-humanity").textContent = arr.filter(Boolean).length; },
    });
    createBoxes(document.getElementById("mount-hunger"), "hunger", 1, {
      isHunger: true,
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
    // Merits & Flaws
    const meritsMount = document.getElementById("mount-merits");
    const flawsMount = document.getElementById("mount-flaws");
    meritsMount.innerHTML = "";
    flawsMount.innerHTML = "";

    for (let i = 1; i <= 7; i++) {
      const mHost = el("div");
      const mDots = el("div");
      meritsMount.appendChild(el("div", { class: "trait-row" }, [mHost, mDots]));
      createCombobox(mHost, { field: "merit_" + i, placeholder: "Merit " + i + " (select or type)..." });
      createDots(mDots, "merit_" + i + "_dot", 5);

      const fHost = el("div");
      const fDots = el("div");
      flawsMount.appendChild(el("div", { class: "trait-row" }, [fHost, fDots]));
      createCombobox(fHost, {
        field: "flaw_" + i,
        placeholder: "Flaw " + i + " (select or type)...",
        onChange: () => onFlawChanged(),
      });
      createDots(fDots, "flaw_" + i + "_dot", 5);
    }

    // Loresheets 1-3 (General) + 4 (Bloodline/Descendant)
    const lsMount = document.getElementById("mount-loresheets");
    lsMount.innerHTML = "";
    const genItems = Object.keys(DATA.loresheets.general).sort().map((n) => ({ value: n, label: n }));
    const blItems = Object.keys(DATA.loresheets.bloodline).sort().map((n) => ({ value: n, label: n }));

    for (let b = 1; b <= 4; b++) {
      const isBl = b === 4;
      const nameHost = el("div");
      const blk = el("div", { class: "ls-block" }, [
        el("div", { class: "ls-block-head" }, [
          el("span", { class: "ls-block-title", text: isBl ? "Loresheet / Bloodline" : "Loresheet " + b }),
          el("span", { class: "pill pill-subtle", text: isBl ? "Bloodlines & Descendants" : "General" }),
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

    // Backgrounds (6 blocks, each with 8 note lines - show 3 by default with quick expand for all 8!)
    const bgMount = document.getElementById("mount-backgrounds");
    bgMount.innerHTML = "";
    const bgOpts = simpleOptions(DATA.dropdowns.backgrounds);
    for (let b = 1; b <= 6; b++) {
      const headCombo = el("div");
      const headDots = el("div");
      const notesWrap = el("div", { class: "stack-xs" });
      const extraWrap = el("div", { class: "stack-xs hidden" });

      for (let n = 1; n <= 8; n++) {
        const inp = el("input", {
          type: "text",
          "data-field": "background_" + b + "_note_" + n,
          placeholder: "Detail line " + n,
        });
        bindTextInput(inp, "background_" + b + "_note_" + n);
        if (n <= 3) notesWrap.appendChild(inp);
        else extraWrap.appendChild(inp);
      }

      const expandBtn = el("button", { type: "button", class: "bg-notes-toggle", text: "+ Show lines 4-8" });
      expandBtn.addEventListener("click", () => {
        const opening = extraWrap.classList.contains("hidden");
        extraWrap.classList.toggle("hidden", !opening);
        expandBtn.textContent = opening ? "- Hide extra lines (4-8)" : "+ Show lines 4-8";
      });

      const blk = el("div", { class: "bg-block" }, [
        el("div", { class: "trait-row" }, [headCombo, headDots]),
        notesWrap,
        extraWrap,
        expandBtn,
      ]);
      createCombobox(headCombo, { field: "background_" + b, placeholder: "Background " + b + "...", items: bgOpts });
      createDots(headDots, "background_" + b + "_dot", 5);
      bgMount.appendChild(blk);
    }

    // Haven
    const hnCheck = document.getElementById("f-haven-none");
    hnCheck.checked = !!STATE.checks.haven_none;
    hnCheck.addEventListener("change", () => {
      STATE.checks.haven_none = hnCheck.checked;
      scheduleSave();
    });
    createDots(document.getElementById("mount-haven-rating"), "haven_rating_dot", 5);
    bindTextInput(document.getElementById("f-haven-name"), "haven_name");

    const hmMount = document.getElementById("mount-haven-merits");
    const hfMount = document.getElementById("mount-haven-flaws");
    hmMount.innerHTML = "";
    hfMount.innerHTML = "";
    const hmOpts = simpleOptions(DATA.dropdowns.havenmerits);
    const hfOpts = simpleOptions(DATA.dropdowns.havenflaws);

    for (let i = 1; i <= 6; i++) {
      const mh = el("div"), md = el("div");
      hmMount.appendChild(el("div", { class: "trait-row" }, [mh, md]));
      createCombobox(mh, { field: "haven_merit_" + i, placeholder: "Haven Merit " + i, items: hmOpts });
      createDots(md, "haven_merit_" + i + "_dot", 5);

      const fh = el("div"), fd = el("div");
      hfMount.appendChild(el("div", { class: "trait-row" }, [fh, fd]));
      createCombobox(fh, { field: "haven_flaw_" + i, placeholder: "Haven Flaw " + i, items: hfOpts });
      createDots(fd, "haven_flaw_" + i + "_dot", 5);
    }

    const hLocMount = document.getElementById("mount-haven-location");
    const hDescMount = document.getElementById("mount-haven-description");
    hLocMount.innerHTML = "";
    hDescMount.innerHTML = "";
    for (let i = 1; i <= 3; i++) {
      const inp = el("input", { type: "text", "data-field": "haven_location_" + i, placeholder: "Location line " + i });
      bindTextInput(inp, "haven_location_" + i);
      hLocMount.appendChild(inp);
    }
    for (let i = 1; i <= 6; i++) {
      const inp = el("input", { type: "text", "data-field": "haven_description_" + i, placeholder: "Haven description line " + i });
      bindTextInput(inp, "haven_description_" + i);
      hDescMount.appendChild(inp);
    }
  }

  function mountPage3() {
    // 12 Disciplines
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
          onChange: () => checkResilienceChange(),
        });
      }
      discMount.appendChild(blk);
    }

    // 20 Rituals & Ceremonies (2 cols x 10 rows)
    const ritMount = document.getElementById("mount-rituals");
    ritMount.innerHTML = "";
    const ritOpts = simpleOptions(DATA.dropdowns.rituals_and_ceremonies);
    const lvlOpts = simpleOptions(DATA.dropdowns.ritual_levels);

    for (let col = 0; col < 2; col++) {
      const colWrap = el("div", { class: "stack-xs" });
      for (let row = 0; row < 10; row++) {
        const slot = row + 1 + col * 10;
        const rHost = el("div");
        const lHost = el("div");
        colWrap.appendChild(el("div", { class: "ritual-row" }, [rHost, lHost]));
        createCombobox(rHost, { field: "ritual_" + slot, placeholder: "Ritual / Ceremony " + slot, items: ritOpts });
        createCombobox(lHost, { field: "ritual_level_" + slot, placeholder: "Lvl", items: lvlOpts });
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

    for (let i = 1; i <= 12; i++) {
      const h = el("input", { type: "text", "data-field": "history_" + i, placeholder: "Character history line " + i });
      bindTextInput(h, "history_" + i);
      histMount.appendChild(h);
    }

    // Visuals Upload / Dropzones (normalize any image format to PNG/JPEG for pdf-lib!)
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
            // Normalize via offscreen canvas (caps max side at 1400px & guarantees clean PNG/JPEG for pdf-lib)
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
    // Plain inputs
    document.querySelectorAll("input[data-field]").forEach((inp) => {
      inp.value = STATE.fields[inp.dataset.field] || "";
    });
    document.getElementById("f-age").value = STATE.fields.age || "";

    // Checkboxes
    document.getElementById("f-clan-alt-bane").checked = !!STATE.checks.clan_alt_bane;
    document.getElementById("f-haven-none").checked = !!STATE.checks.haven_none;

    // Combos
    for (const [key, api] of Object.entries(combos)) {
      api.setValue(STATE.fields[key] || "");
    }

    // Dots
    for (const [key, api] of Object.entries(dotControls)) {
      const isAttr = key.startsWith("attr_");
      api.setValue(STATE.dots[key] ?? (isAttr ? 1 : 0));
    }

    // Boxes
    for (const key of ["health", "willpower", "humanity", "hunger"]) {
      if (boxControls[key]) boxControls[key].setArray(STATE.boxes[key]);
    }

    // Clan-dependent UI (preserving saved values)
    const clanKey = canonClan(STATE.fields.clan);
    updateSireLabelUI(clanKey);
    applyClanTraitsUI(clanKey, true);

    // Loresheets (preserving saved values while restoring banned UI)
    for (let b = 1; b <= 4; b++) {
      applyLoresheetUI(b, STATE.fields["loresheet_" + b + "_name"] || "", false, true);
    }

    // Disciplines (preserving saved powers while restoring dropdowns)
    for (let d = 1; d <= 12; d++) {
      lastDiscPerBlock[d] = "";
      applyDisciplineUI(d, STATE.fields["discipline_" + d] || "", false, true);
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

    // Flatten toggle label
    const optFlatten = document.getElementById("opt-flatten");
    const optLbl = document.getElementById("opt-flatten-label");
    optFlatten.addEventListener("change", () => {
      optLbl.textContent = optFlatten.checked ? "Flattened PDF" : "Editable PDF";
    });

    // Export PDF
    const doExportPdf = async () => {
      const btnTop = document.getElementById("btn-export-pdf");
      const btnBot = document.getElementById("btn-export-pdf-bottom");
      const origHtml = btnTop.innerHTML;
      btnTop.disabled = true;
      btnBot.disabled = true;
      btnTop.textContent = "Generating PDF...";
      try {
        const flatten = document.getElementById("opt-flatten").checked;
        const pdfBytes = await window.MBNPdfBridge.exportSheetToPdf(STATE, DATA, flatten);
        const blob = new Blob([pdfBytes], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        const safeName = (STATE.fields.name || "Character").trim().replace(/[^a-zA-Z0-9_\-\s]/g, "").replace(/\s+/g, "_") || "Character";
        const a = el("a", {
          href: url,
          download: "MBN_" + safeName + (flatten ? "" : "_Editable") + ".pdf",
        });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        showToast("PDF downloaded (" + (flatten ? "Flattened" : "Editable") + ").", "success");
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

    // Load JSON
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
          const fresh = makeEmptyState(DATA);
          STATE = {
            version: 1,
            fields: Object.assign(fresh.fields, parsed.fields || {}),
            dots: Object.assign(fresh.dots, parsed.dots || {}),
            boxes: Object.assign(fresh.boxes, parsed.boxes || {}),
            checks: Object.assign(fresh.checks, parsed.checks || {}),
            images: Object.assign(fresh.images, parsed.images || {}),
          };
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

    // Import Editable PDF
    const filePdf = document.getElementById("file-import-pdf");
    document.getElementById("btn-import-pdf").addEventListener("click", () => filePdf.click());
    filePdf.addEventListener("change", async () => {
      const f = filePdf.files && filePdf.files[0];
      if (!f) return;
      try {
        const buf = await f.arrayBuffer();
        const imported = await window.MBNPdfBridge.importSheetFromPdf(buf, DATA);
        const fresh = makeEmptyState(DATA);
        STATE = {
          version: 1,
          fields: Object.assign(fresh.fields, imported.fields),
          dots: Object.assign(fresh.dots, imported.dots),
          boxes: Object.assign(fresh.boxes, imported.boxes),
          checks: Object.assign(fresh.checks, imported.checks),
          images: fresh.images,
        };
        syncAllFromState();
        scheduleSave();
        showToast("Imported character data from PDF!", "success");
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

      // Restore autosaved state if available
      const fresh = makeEmptyState(DATA);
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          STATE = {
            version: 1,
            fields: Object.assign(fresh.fields, parsed.fields || {}),
            dots: Object.assign(fresh.dots, parsed.dots || {}),
            boxes: Object.assign(fresh.boxes, parsed.boxes || {}),
            checks: Object.assign(fresh.checks, parsed.checks || {}),
            images: Object.assign(fresh.images, parsed.images || {}),
          };
        } else {
          STATE = fresh;
        }
      } catch (_e) {
        STATE = fresh;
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
