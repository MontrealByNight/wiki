/* Montreal By Night (V5) - Client-Side PDF Export & Import Bridge (pdf-lib + fontkit) */
(function (global) {
  "use strict";

  let cachedTemplateBytes = null;
  let cachedCormorantBytes = null;
  let cachedGoudyBytes = null;

  async function loadBinary(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("Failed to load " + url + " (HTTP " + resp.status + ")");
    return new Uint8Array(await resp.arrayBuffer());
  }

  async function ensureAssetsLoaded() {
    const tasks = [];
    if (!cachedTemplateBytes) {
      tasks.push(loadBinary("./assets/Montreal_by_Night_Sheet_Modern.pdf").then((b) => { cachedTemplateBytes = b; }));
    }
    if (!cachedCormorantBytes) {
      tasks.push(loadBinary("./assets/fonts/Cormorant-Bold.ttf").then((b) => { cachedCormorantBytes = b; }));
    }
    if (!cachedGoudyBytes) {
      tasks.push(loadBinary("./assets/fonts/GoudyOldStyle-Bold.ttf").then((b) => { cachedGoudyBytes = b; }));
    }
    if (tasks.length) await Promise.all(tasks);
  }

  function dataUrlToUint8(dataUrl) {
    const parts = dataUrl.split(",");
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : "image/png";
    const bin = atob(parts[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { mime, bytes };
  }

  function isAllyBgName(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return false;
    return (
      s === "allies" || s === "ally" ||
      s.startsWith("allies ") || s.startsWith("allies(") || s.startsWith("allies:") || s.startsWith("allies-") ||
      s.startsWith("ally ") || s.startsWith("ally(") || s.startsWith("ally:") || s.startsWith("ally-")
    );
  }

  function setWidgetFlag(field, flagNum) {
    const { PDFName, PDFNumber } = global.PDFLib;
    const widgets = field.acroField.getWidgets();
    for (const w of widgets) {
      w.dict.set(PDFName.of("F"), PDFNumber.of(flagNum));
    }
  }

  function setWidgetRect(field, rectArr) {
    const widgets = field.acroField.getWidgets();
    if (!widgets.length) return;
    const w = widgets[0];
    w.setRectangle({
      x: rectArr[0],
      y: rectArr[1],
      width: rectArr[2] - rectArr[0],
      height: rectArr[3] - rectArr[1],
    });
  }

  function safeRemoveField(form, name) {
    try {
      const f = form.getField(name);
      if (f) form.removeField(f);
    } catch (_e) {}
  }

  function setCheck(form, name, checked) {
    try {
      const cb = form.getCheckBox(name);
      if (checked) cb.check();
      else cb.uncheck();
    } catch (_e) {}
  }

  function setText(form, name, val, font, forceUpdate) {
    try {
      const { PDFName } = global.PDFLib;
      const tf = form.getTextField(name);
      const origDA = tf.acroField.dict.get(PDFName.of("DA"));
      const s = val == null ? "" : String(val).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      tf.setText(s);
      if (s.trim() || forceUpdate) {
        tf.updateAppearances(font);
        if (origDA) tf.acroField.dict.set(PDFName.of("DA"), origDA);
      }
    } catch (_e) {}
  }

  function setCombo(form, name, val, font, forceUpdate) {
    try {
      const { PDFName } = global.PDFLib;
      const dd = form.getDropdown(name);
      const origDA = dd.acroField.dict.get(PDFName.of("DA"));
      const s = val == null ? "" : String(val);
      const trimmed = s.trim();
      const opts = dd.getOptions();
      if (trimmed) {
        const exact = opts.includes(s) ? s : opts.find((o) => String(o).trim() === trimmed);
        if (exact !== undefined) {
          dd.select(exact);
        } else {
          dd.addOptions(s);
          dd.select(s);
        }
      } else if (opts.includes(" ")) {
        dd.select(" ");
      } else {
        dd.clear();
      }
      if (trimmed || forceUpdate) {
        if (typeof dd.updateAppearances === "function") {
          dd.updateAppearances(font);
        } else if (typeof dd.defaultUpdateAppearances === "function") {
          dd.defaultUpdateAppearances(font);
        }
        if (origDA) dd.acroField.dict.set(PDFName.of("DA"), origDA);
      }
    } catch (_e) {}
  }

  function applyDots(form, prefix, startIdx, endIdx, level) {
    const lvl = Number(level) || 0;
    for (let i = startIdx; i <= endIdx; i++) {
      setCheck(form, prefix + "_" + i, i <= lvl);
    }
  }

  function applyBoxTrack(form, prefix, total, statesOrCount) {
    if (Array.isArray(statesOrCount)) {
      for (let i = 1; i <= total; i++) {
        setCheck(form, prefix + "_" + i, !!statesOrCount[i - 1]);
      }
    } else {
      const count = Number(statesOrCount) || 0;
      for (let i = 1; i <= total; i++) {
        setCheck(form, prefix + "_" + i, i <= count);
      }
    }
  }

  /**
   * Export current web app state to a filled, editable Montreal by Night 4-page PDF.
   * @param {object} state - Sheet state from app.js
   * @param {object} data - Loaded sheet_data.json bundle
   * @param {boolean} flatten - Always false for editable PDFs; kept for optional compatibility
   * @returns {Promise<Uint8Array>}
   */
  async function exportSheetToPdf(state, data, flatten) {
    if (!global.PDFLib || !global.fontkit) {
      throw new Error("PDF libraries failed to load. Please check your internet connection and reload.");
    }
    await ensureAssetsLoaded();

    const { PDFDocument, PDFName, PDFString, rgb } = global.PDFLib;
    const pdfDoc = await PDFDocument.load(cachedTemplateBytes);
    pdfDoc.registerFontkit(global.fontkit);

    const cormFont = await pdfDoc.embedFont(cachedCormorantBytes, { subset: !!flatten });
    const goudyFont = await pdfDoc.embedFont(cachedGoudyBytes, { subset: !!flatten });
    const form = pdfDoc.getForm();
    const pages = pdfDoc.getPages();
    const page2 = pages[1];
    const page4 = pages[3];
    const geom = data.pdf_geometry;

    const f = state.fields || {};
    const dots = state.dots || {};
    const boxes = state.boxes || {};
    const checks = state.checks || {};
    const imgs = state.images || {};

    // --- 1. PAGE 1: Identity Header (CormorantBold) ---
    const isGhoul = String(f.clan || "").trim().toLowerCase() === "ghoul";
    if (isGhoul) {
      try {
        const sireField = form.getTextField("sire");
        setWidgetRect(sireField, [
          geom.sire_x_domitor,
          geom.sire_y_pdf_bottom,
          geom.sire_x_right,
          geom.sire_y_pdf_top,
        ]);
      } catch (_e) {}
      if (flatten) {
        safeRemoveField(form, "sire_label_sire");
        try { setWidgetFlag(form.getField("sire_label_domitor"), 4); } catch (_e) {}
      } else {
        try { setWidgetFlag(form.getField("sire_label_sire"), 6); } catch (_e) {}
        try { setWidgetFlag(form.getField("sire_label_domitor"), 4); } catch (_e) {}
      }
    } else {
      if (flatten) {
        safeRemoveField(form, "sire_label_domitor");
        try { setWidgetFlag(form.getField("sire_label_sire"), 4); } catch (_e) {}
      } else {
        try { setWidgetFlag(form.getField("sire_label_sire"), 4); } catch (_e) {}
        try { setWidgetFlag(form.getField("sire_label_domitor"), 6); } catch (_e) {}
      }
    }

    setText(form, "name", f.name, cormFont);
    setText(form, "concept", f.concept, cormFont);
    setText(form, "ambition", f.ambition, cormFont);
    setCombo(form, "age", f.age, cormFont);
    setCombo(form, "predator", f.predator, cormFont);
    setCombo(form, "clan", f.clan, cormFont);
    setCombo(form, "generation", f.generation, cormFont);
    setText(form, "sire", f.sire, cormFont);

    // Attributes (dot 1 fixed, dots 2-5 checkboxes)
    for (const cat of Object.keys(data.config.attributes)) {
      for (const attr of data.config.attributes[cat]) {
        const key = "attr_" + attr.toLowerCase();
        applyDots(form, key, 2, 5, dots[key] || 1);
      }
    }

    // Skills + Specialties
    for (const cat of Object.keys(data.config.skills)) {
      for (const skill of data.config.skills[cat]) {
        const slug = "skill_" + skill.toLowerCase().replace(/\s+/g, "_");
        setText(form, slug + "_spec", f[slug + "_spec"], goudyFont);
        applyDots(form, slug, 1, 5, dots[slug] || 0);
      }
    }

    // Tenets, Touchstones, Multiline Clan Bane + Alternate Bane
    for (let i = 1; i <= 3; i++) setText(form, "tenet_" + i, f["tenet_" + i], goudyFont, true);
    setCombo(form, "tenet_4_sect", f.tenet_4_sect, goudyFont, true);
    setCombo(form, "tenet_5_humanity8", f.tenet_5_humanity8, goudyFont, true);
    setCombo(form, "tenet_6_humanity9", f.tenet_6_humanity9, goudyFont, true);
    for (let i = 1; i <= 6; i++) {
      setText(form, "touchstone_" + i, f["touchstone_" + i], goudyFont);
    }
    setText(form, "clan_bane", f.clan_bane, goudyFont);
    setCheck(form, "clan_alt_bane", !!checks.clan_alt_bane);

    // Description (11 left fields + Languages + Appearance/Details) & Multiline Notes
    for (let i = 0; i < data.config.description_fields.length; i++) {
      const slug = data.config.description_fields[i][0];
      setText(form, "desc_" + slug, f["desc_" + slug], goudyFont);
    }
    setText(form, "desc_languages", f.desc_languages, goudyFont);
    setText(form, "desc_notes", f.desc_notes, goudyFont);
    setText(form, "notes", f.notes, goudyFont);

    // Trackers & Blood Potency
    applyBoxTrack(form, "health", 15, boxes.health);
    applyBoxTrack(form, "willpower", 15, boxes.willpower);
    applyBoxTrack(form, "humanity", 10, boxes.humanity);
    applyBoxTrack(form, "hunger", 5, boxes.hunger);
    applyDots(form, "blood_potency", 1, 10, dots.blood_potency || 0);
    for (const pair of data.config.blood_potency_stats) {
      setText(form, "bp_" + pair[0][0], f["bp_" + pair[0][0]], goudyFont);
      setText(form, "bp_" + pair[1][0], f["bp_" + pair[1][0]], goudyFont);
    }
    setCombo(form, "resonance", f.resonance, goudyFont);
    setCombo(form, "hunting", f.hunting, goudyFont);

    // --- 2. PAGE 2: Merits, Flaws, Loresheets, 10 Backgrounds + Allies, Dual 3-Dot Havens ---
    for (let i = 1; i <= 7; i++) {
      setCombo(form, "merit_" + i, f["merit_" + i], goudyFont);
      applyDots(form, "merit_" + i + "_dot", 1, 5, dots["merit_" + i + "_dot"] || 0);
      setCombo(form, "flaw_" + i, f["flaw_" + i], goudyFont);
      applyDots(form, "flaw_" + i + "_dot", 1, 5, dots["flaw_" + i + "_dot"] || 0);
    }

    // Loresheets 1-4 (including red strikethrough BANNED POWER rendering)
    const bannedOverlaysToDraw = [];
    for (let b = 1; b <= 4; b++) {
      const cat = b === 4 ? "bloodline" : "general";
      const lsName = (f["loresheet_" + b + "_name"] || "").trim();
      setCombo(form, "loresheet_" + b + "_name", lsName, goudyFont);
      const lsRows = lsName && data.loresheets[cat] ? data.loresheets[cat][lsName] : null;

      for (let r = 1; r <= 5; r++) {
        const entryName = "loresheet_" + b + "_entry_" + r;
        const strikeName = "loresheet_" + b + "_strike_" + r;
        const val = f[entryName] || "";
        const rowMeta = lsRows ? lsRows[r - 1] : null;
        const isBanned = !!(rowMeta && rowMeta[1] === 1 && val.indexOf("BANNED POWER") !== -1);

        applyDots(form, entryName + "_dot", 1, 5, isBanned ? 0 : (dots[entryName + "_dot"] || 0));

        if (isBanned) {
          const fs = rowMeta[2] || 9.0;
          const strikeW = rowMeta[3] || 55.0;
          const yMid = geom.loresheet_strike_y_pdf[String(b)][r - 1];
          const x0 = geom.loresheet_strike_x0;

          if (flatten) {
            setText(form, entryName, "", goudyFont, true);
            safeRemoveField(form, strikeName);
            bannedOverlaysToDraw.push({ text: val, fs, x0, yMid, strikeW });
          } else {
            try {
              const tf = form.getTextField(entryName);
              const bannedDA = PDFString.of("/GoudyBold " + fs.toFixed(2) + " Tf 0.68 0 0 rg");
              tf.setText(val);
              tf.acroField.dict.set(PDFName.of("DA"), bannedDA);
              tf.updateAppearances(goudyFont);
              tf.acroField.dict.set(PDFName.of("DA"), bannedDA);
              const sf = form.getField(strikeName);
              setWidgetRect(sf, [x0, yMid - 1.0, x0 + strikeW, yMid + 1.0]);
              setWidgetFlag(sf, 4);
            } catch (_e) {}
          }
        } else {
          setText(form, entryName, val, goudyFont);
          if (flatten) {
            safeRemoveField(form, strikeName);
          } else {
            try { setWidgetFlag(form.getField(strikeName), 6); } catch (_e) {}
          }
        }
      }
    }

    // Backgrounds 1-10 (multiline notes + dynamic Allies Reliability bar & Dot 5 cap)
    const bgRects = geom.bg_notes_rects || {};
    for (let b = 1; b <= 10; b++) {
      const bgVal = f["background_" + b] || "";
      const isAlly = isAllyBgName(bgVal);
      setCombo(form, "background_" + b, bgVal, goudyFont);
      const effDots = isAlly ? Math.min(4, dots["background_" + b + "_dot"] || 0) : (dots["background_" + b + "_dot"] || 0);
      applyDots(form, "background_" + b + "_dot", 1, 5, effDots);

      const rc = bgRects[String(b)];
      if (isAlly) {
        try { setWidgetFlag(form.getField("background_" + b + "_dot_5"), 6); } catch (_e) {}
        try { setWidgetFlag(form.getField("background_" + b + "_dot5_mask"), 4); } catch (_e) {}
        try { setWidgetFlag(form.getField("background_" + b + "_rel_bar"), 4); } catch (_e) {}
        const relLevel = Math.max(1, Math.min(3, dots["background_" + b + "_rel_dot"] || 1));
        for (const rIdx of [2, 3]) {
          try { setWidgetFlag(form.getField("background_" + b + "_rel_dot_" + rIdx), 4); } catch (_e) {}
          setCheck(form, "background_" + b + "_rel_dot_" + rIdx, rIdx <= relLevel);
        }
        if (rc) {
          try { setWidgetRect(form.getTextField("background_" + b + "_notes"), [rc[0], rc[1], rc[2], rc[4]]); } catch (_e) {}
        }
      } else {
        try { setWidgetFlag(form.getField("background_" + b + "_dot_5"), 4); } catch (_e) {}
        try { setWidgetFlag(form.getField("background_" + b + "_dot5_mask"), 6); } catch (_e) {}
        try { setWidgetFlag(form.getField("background_" + b + "_rel_bar"), 6); } catch (_e) {}
        for (const rIdx of [2, 3]) {
          setCheck(form, "background_" + b + "_rel_dot_" + rIdx, false);
          try { setWidgetFlag(form.getField("background_" + b + "_rel_dot_" + rIdx), 6); } catch (_e) {}
        }
        if (rc) {
          try { setWidgetRect(form.getTextField("background_" + b + "_notes"), [rc[0], rc[1], rc[2], rc[3]]); } catch (_e) {}
        }
      }
      setText(form, "background_" + b + "_notes", f["background_" + b + "_notes"], goudyFont);
    }

    // Dual Havens (haven_1_* & haven_2_*, all ratings/merits/flaws capped at 3 dots)
    for (let h = 1; h <= 2; h++) {
      setCheck(form, "haven_" + h + "_mobile", !!checks["haven_" + h + "_mobile"]);
      applyDots(form, "haven_" + h + "_rating_dot", 1, 3, dots["haven_" + h + "_rating_dot"] || 0);
      setText(form, "haven_" + h + "_name", f["haven_" + h + "_name"], goudyFont);
      for (let i = 1; i <= 4; i++) {
        setCombo(form, "haven_" + h + "_merit_" + i, f["haven_" + h + "_merit_" + i], goudyFont);
        applyDots(form, "haven_" + h + "_merit_" + i + "_dot", 1, 3, dots["haven_" + h + "_merit_" + i + "_dot"] || 0);
      }
      for (let i = 1; i <= 3; i++) {
        setCombo(form, "haven_" + h + "_flaw_" + i, f["haven_" + h + "_flaw_" + i], goudyFont);
        applyDots(form, "haven_" + h + "_flaw_" + i + "_dot", 1, 3, dots["haven_" + h + "_flaw_" + i + "_dot"] || 0);
      }
      setCombo(form, "haven_" + h + "_location", f["haven_" + h + "_location"], goudyFont);
      setText(form, "haven_" + h + "_description", f["haven_" + h + "_description"], goudyFont);
    }

    // --- 3. PAGE 3: Disciplines, Rituals/Ceremonies/Formulae, Blood Bonds ---
    for (let d = 1; d <= 12; d++) {
      setCombo(form, "discipline_" + d, f["discipline_" + d], goudyFont);
      applyDots(form, "discipline_" + d + "_dot", 1, 5, dots["discipline_" + d + "_dot"] || 0);
      for (let p = 1; p <= 5; p++) {
        setCombo(form, "discipline_" + d + "_power_" + p, f["discipline_" + d + "_power_" + p], goudyFont);
      }
    }
    for (let i = 1; i <= 20; i++) {
      setCombo(form, "ritual_" + i, f["ritual_" + i], goudyFont);
      setCombo(form, "ritual_level_" + i, f["ritual_level_" + i], goudyFont);
    }
    for (let i = 1; i <= 12; i++) {
      setText(form, "blood_bond_" + i, f["blood_bond_" + i], goudyFont);
      setText(form, "blood_bond_rating_" + i, f["blood_bond_rating_" + i], goudyFont);
    }

    // --- 4. PAGE 4: Possessions, Multiline History, Visuals ---
    for (let i = 1; i <= 8; i++) {
      setText(form, "gear_" + i, f["gear_" + i], goudyFont);
      setText(form, "equipment_" + i, f["equipment_" + i], goudyFont);
      setText(form, "vehicle_" + i, f["vehicle_" + i], goudyFont);
    }
    for (let i = 1; i <= 7; i++) {
      setText(form, "weapon_" + i, f["weapon_" + i], goudyFont);
      setText(form, "weapon_damage_" + i, f["weapon_damage_" + i], goudyFont);
    }
    setText(form, "history", f.history, goudyFont);

    // Embed uploaded Visuals onto Page 4
    for (const key of ["relationship_map", "character_sketch"]) {
      const dataUrl = imgs[key];
      if (dataUrl) {
        try {
          const { mime, bytes } = dataUrlToUint8(dataUrl);
          const embedded = mime.includes("jpeg") || mime.includes("jpg")
            ? await pdfDoc.embedJpg(bytes)
            : await pdfDoc.embedPng(bytes);
          const box = geom.visuals[key];
          const pad = 4.0;
          const maxW = (box[2] - box[0]) - pad * 2;
          const maxH = (box[3] - box[1]) - pad * 2;
          const dims = embedded.scaleToFit(maxW, maxH);
          const dx = box[0] + pad + (maxW - dims.width) / 2;
          const dy = box[1] + pad + (maxH - dims.height) / 2;
          page4.drawImage(embedded, { x: dx, y: dy, width: dims.width, height: dims.height });
          safeRemoveField(form, key);
        } catch (_e) {}
      } else if (flatten) {
        safeRemoveField(form, key);
      }
    }

    if (flatten) {
      form.flatten({ updateFieldAppearances: false });
      for (const item of bannedOverlaysToDraw) {
        page2.drawText(item.text, {
          x: 39.2,
          y: item.yMid - item.fs * 0.28,
          size: item.fs,
          font: goudyFont,
          color: rgb(0.68, 0.0, 0.0),
        });
        page2.drawLine({
          start: { x: item.x0, y: item.yMid },
          end: { x: item.x0 + item.strikeW, y: item.yMid },
          thickness: 0.85,
          color: rgb(0.68, 0.0, 0.0),
        });
      }
    }

    const charName = (f.name || "").trim();
    if (charName) {
      pdfDoc.setTitle("Montreal By Night - " + charName);
    }
    return await pdfDoc.save();
  }

  /**
   * Import filled AcroForm values from a modern (or legacy v1) editable MBN PDF.
   * @param {ArrayBuffer} arrayBuffer
   * @param {object} data - Loaded sheet_data.json bundle
   * @returns {Promise<object>} Partial state object { fields, dots, boxes, checks }
   */
  async function importSheetFromPdf(arrayBuffer, data) {
    if (!global.PDFLib) throw new Error("PDF library not loaded.");
    const { PDFDocument } = global.PDFLib;
    const pdfDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
    const form = pdfDoc.getForm();
    const allFields = form.getFields();
    if (!allFields.length) {
      throw new Error("This PDF appears to be flattened (no fillable fields found). To edit later, use Save JSON or export an Editable PDF.");
    }

    const fieldSet = new Set(allFields.map((fld) => fld.getName()));

    const readText = (name, keepNewlines) => {
      if (!fieldSet.has(name)) return "";
      try {
        const fld = form.getField(name);
        if (typeof fld.getText === "function") {
          const raw = fld.getText() || "";
          return keepNewlines ? raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\s+$/, "") : raw.trim();
        }
        if (typeof fld.getSelected === "function") {
          const sel = fld.getSelected();
          return sel && sel.length ? String(sel[0]).trim() : "";
        }
      } catch (_e) {}
      return "";
    };
    const joinLegacyLines = (prefix, count) => {
      const lines = [];
      for (let i = 1; i <= count; i++) lines.push(readText(prefix + i));
      while (lines.length && !lines[lines.length - 1]) lines.pop();
      return lines.join("\n");
    };
    const readCheck = (name) => {
      if (!fieldSet.has(name)) return false;
      try { return form.getCheckBox(name).isChecked(); } catch (_e) { return false; }
    };
    const countDots = (prefix, startIdx, endIdx, base) => {
      let highest = base || 0;
      for (let i = startIdx; i <= endIdx; i++) {
        if (readCheck(prefix + "_" + i)) highest = i;
      }
      return highest;
    };
    const readBoxes = (prefix, total) => {
      const arr = [];
      for (let i = 1; i <= total; i++) arr.push(readCheck(prefix + "_" + i));
      return arr;
    };

    const out = { fields: {}, dots: {}, boxes: {}, checks: {} };

    // Page 1 identity
    for (const k of ["name", "concept", "ambition", "age", "predator", "clan", "generation", "sire", "resonance", "hunting"]) {
      out.fields[k] = readText(k);
    }
    for (const cat of Object.keys(data.config.attributes)) {
      for (const attr of data.config.attributes[cat]) {
        const key = "attr_" + attr.toLowerCase();
        out.dots[key] = countDots(key, 2, 5, 1);
      }
    }
    for (const cat of Object.keys(data.config.skills)) {
      for (const skill of data.config.skills[cat]) {
        const slug = "skill_" + skill.toLowerCase().replace(/\s+/g, "_");
        out.fields[slug + "_spec"] = readText(slug + "_spec");
        out.dots[slug] = countDots(slug, 1, 5, 0);
      }
    }
    for (let i = 1; i <= 3; i++) out.fields["tenet_" + i] = readText("tenet_" + i);
    out.fields.tenet_4_sect = readText("tenet_4_sect");
    out.fields.tenet_5_humanity8 = readText("tenet_5_humanity8");
    out.fields.tenet_6_humanity9 = readText("tenet_6_humanity9");
    for (let i = 1; i <= 6; i++) {
      out.fields["touchstone_" + i] = readText("touchstone_" + i);
    }
    out.fields.clan_bane = fieldSet.has("clan_bane")
      ? readText("clan_bane", true)
      : joinLegacyLines("clan_bane_", 6);
    out.checks.clan_alt_bane = readCheck("clan_alt_bane");

    for (let i = 0; i < data.config.description_fields.length; i++) {
      const slug = data.config.description_fields[i][0];
      out.fields["desc_" + slug] = readText("desc_" + slug);
    }
    out.fields.desc_languages = readText("desc_languages", true);
    out.fields.desc_notes = fieldSet.has("desc_notes")
      ? readText("desc_notes", true)
      : joinLegacyLines("desc_line_", data.config.description_fields.length);
    out.fields.notes = fieldSet.has("notes")
      ? readText("notes", true)
      : joinLegacyLines("notes_", 6);

    out.boxes.health = readBoxes("health", 15);
    out.boxes.willpower = readBoxes("willpower", 15);
    out.boxes.humanity = readBoxes("humanity", 10);
    out.boxes.hunger = readBoxes("hunger", 5);
    out.dots.blood_potency = countDots("blood_potency", 1, 10, 0);
    for (const pair of data.config.blood_potency_stats) {
      out.fields["bp_" + pair[0][0]] = readText("bp_" + pair[0][0]);
      out.fields["bp_" + pair[1][0]] = readText("bp_" + pair[1][0]);
    }

    // Page 2: Merits, Flaws, Loresheets
    for (let i = 1; i <= 7; i++) {
      out.fields["merit_" + i] = readText("merit_" + i);
      out.dots["merit_" + i + "_dot"] = countDots("merit_" + i + "_dot", 1, 5, 0);
      out.fields["flaw_" + i] = readText("flaw_" + i);
      out.dots["flaw_" + i + "_dot"] = countDots("flaw_" + i + "_dot", 1, 5, 0);
    }
    for (let b = 1; b <= 4; b++) {
      out.fields["loresheet_" + b + "_name"] = readText("loresheet_" + b + "_name");
      for (let r = 1; r <= 5; r++) {
        const k = "loresheet_" + b + "_entry_" + r;
        out.fields[k] = readText(k);
        out.dots[k + "_dot"] = countDots(k + "_dot", 1, 5, 0);
      }
    }

    // Backgrounds 1-10 (supports both modern multiline + Allies Reliability and legacy 6x8 PDFs)
    for (let b = 1; b <= 10; b++) {
      const bgName = readText("background_" + b);
      out.fields["background_" + b] = bgName;
      out.dots["background_" + b + "_dot"] = countDots("background_" + b + "_dot", 1, 5, 0);
      out.dots["background_" + b + "_rel_dot"] = isAllyBgName(bgName)
        ? countDots("background_" + b + "_rel_dot", 2, 3, 1)
        : 1;
      out.fields["background_" + b + "_notes"] = fieldSet.has("background_" + b + "_notes")
        ? readText("background_" + b + "_notes", true)
        : joinLegacyLines("background_" + b + "_note_", 8);
    }

    // Dual Havens (supports modern haven_1/haven_2 and legacy single haven_*)
    if (fieldSet.has("haven_1_name") || fieldSet.has("haven_1_location")) {
      for (let h = 1; h <= 2; h++) {
        out.checks["haven_" + h + "_mobile"] = readCheck("haven_" + h + "_mobile");
        out.dots["haven_" + h + "_rating_dot"] = countDots("haven_" + h + "_rating_dot", 1, 3, 0);
        out.fields["haven_" + h + "_name"] = readText("haven_" + h + "_name");
        for (let i = 1; i <= 4; i++) {
          out.fields["haven_" + h + "_merit_" + i] = readText("haven_" + h + "_merit_" + i);
          out.dots["haven_" + h + "_merit_" + i + "_dot"] = countDots("haven_" + h + "_merit_" + i + "_dot", 1, 3, 0);
        }
        for (let i = 1; i <= 3; i++) {
          out.fields["haven_" + h + "_flaw_" + i] = readText("haven_" + h + "_flaw_" + i);
          out.dots["haven_" + h + "_flaw_" + i + "_dot"] = countDots("haven_" + h + "_flaw_" + i + "_dot", 1, 3, 0);
        }
        out.fields["haven_" + h + "_location"] = readText("haven_" + h + "_location");
        out.fields["haven_" + h + "_description"] = readText("haven_" + h + "_description", true);
      }
    } else if (fieldSet.has("haven_name")) {
      // Legacy single-haven PDF migration -> Haven 1
      out.dots.haven_1_rating_dot = Math.min(3, countDots("haven_rating_dot", 1, 5, 0));
      out.fields.haven_1_name = readText("haven_name");
      for (let i = 1; i <= 4; i++) {
        out.fields["haven_1_merit_" + i] = readText("haven_merit_" + i);
        out.dots["haven_1_merit_" + i + "_dot"] = Math.min(3, countDots("haven_merit_" + i + "_dot", 1, 5, 0));
      }
      for (let i = 1; i <= 3; i++) {
        out.fields["haven_1_flaw_" + i] = readText("haven_flaw_" + i);
        out.dots["haven_1_flaw_" + i + "_dot"] = Math.min(3, countDots("haven_flaw_" + i + "_dot", 1, 5, 0));
      }
      out.fields.haven_1_location = joinLegacyLines("haven_location_", 3).replace(/\n+/g, ", ");
      out.fields.haven_1_description = joinLegacyLines("haven_description_", 6);
    }

    // Page 3
    for (let d = 1; d <= 12; d++) {
      out.fields["discipline_" + d] = readText("discipline_" + d);
      out.dots["discipline_" + d + "_dot"] = countDots("discipline_" + d + "_dot", 1, 5, 0);
      for (let p = 1; p <= 5; p++) out.fields["discipline_" + d + "_power_" + p] = readText("discipline_" + d + "_power_" + p);
    }
    for (let i = 1; i <= 20; i++) {
      out.fields["ritual_" + i] = readText("ritual_" + i);
      out.fields["ritual_level_" + i] = readText("ritual_level_" + i);
    }
    for (let i = 1; i <= 12; i++) {
      out.fields["blood_bond_" + i] = readText("blood_bond_" + i);
      out.fields["blood_bond_rating_" + i] = readText("blood_bond_rating_" + i);
    }

    // Page 4
    for (let i = 1; i <= 8; i++) {
      out.fields["gear_" + i] = readText("gear_" + i);
      out.fields["equipment_" + i] = readText("equipment_" + i);
      out.fields["vehicle_" + i] = readText("vehicle_" + i);
    }
    for (let i = 1; i <= 7; i++) {
      out.fields["weapon_" + i] = readText("weapon_" + i);
      out.fields["weapon_damage_" + i] = readText("weapon_damage_" + i);
    }
    out.fields.history = fieldSet.has("history")
      ? readText("history", true)
      : joinLegacyLines("history_", 12);

    return out;
  }

  global.MBNPdfBridge = {
    exportSheetToPdf,
    importSheetFromPdf,
  };
})(window);
