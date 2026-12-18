(function () {
  "use strict";

  const DATA = window.BANFF_DATA;
  const STORAGE_KEY = "banff2027_planner_v2";
  const THEME_KEY = "banff2027_planner_theme";

  const PARTY_LABELS = {
    three: "我們這車 3 人",
    calgary2: "我們 2 人（接機前）",
    all5: "公寓合住 5 人（含情侶檔）"
  };

  function defaultPartyForDay(dayNum) {
    return Number(dayNum) <= 3 ? "calgary2" : "three";
  }

  let state = loadState();
  let undoStack = [];
  let toastTimer = null;

  let activeView = "itinerary"; // itinerary | gallery | overview
  let activeDay = 4; // Start on Day 4? Actually default Day 1, or Day 4? Let's show Day 4? Wait: Day 1 is Day 1! Let's start on Day 1 so users see full 10 days sequentially, and highlight Day 4 in day strip.
  activeDay = 1;

  let drawerContext = null; // { mode: 'swap'|'add', day, index }
  let drawerTab = "recommended";
  let drawerSearch = "";
  let drawerCat = "all";

  let gallerySearch = "";
  let galleryCat = "all";
  let galleryOnlyUnused = true;

  // --- Helpers ---
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function imgUrl(imageId) {
    if (window.BANFF_INLINE_IMAGES && window.BANFF_INLINE_IMAGES[imageId]) {
      return window.BANFF_INLINE_IMAGES[imageId];
    }
    return `planner/images/${encodeURIComponent(imageId)}.webp`;
  }

  function getItem(itemId) {
    return DATA.ITEMS[itemId] || state.customItems[itemId] || null;
  }

  function allItemsList() {
    return [
      ...Object.values(DATA.ITEMS),
      ...Object.values(state.customItems || {})
    ];
  }

  function buildInitialSchedule(presetKey) {
    const schedule = {};
    const override = (DATA.PRESETS[presetKey] && DATA.PRESETS[presetKey].daysOverride) || {};
    for (const d of DATA.DAYS) {
      schedule[d.day] = clone(override[d.day] || d.defaultItems);
    }
    return schedule;
  }

  function defaultState(presetKey = "v26") {
    return {
      preset: presetKey,
      schedule: buildInitialSchedule(presetKey),
      customItems: {},
      checkedBookings: {}
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.schedule && Object.keys(parsed.schedule).length === 10) {
          return {
            preset: parsed.preset || "v26",
            schedule: parsed.schedule,
            customItems: parsed.customItems || {},
            checkedBookings: parsed.checkedBookings || {}
          };
        }
      }
    } catch (e) {
      // ignore corrupt localStorage
    }
    return defaultState("v26");
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // ignore storage quota errors
    }
  }

  function pushUndo(label) {
    undoStack.push({
      label,
      snapshot: clone({ schedule: state.schedule, preset: state.preset, customItems: state.customItems })
    });
    if (undoStack.length > 25) undoStack.shift();
    updateUndoUI();
  }

  function performUndo() {
    if (!undoStack.length) return;
    const prev = undoStack.pop();
    state.schedule = prev.snapshot.schedule;
    state.preset = prev.snapshot.preset;
    state.customItems = prev.snapshot.customItems;
    saveState();
    hideToast();
    renderAll();
  }

  function updateUndoUI() {
    const btn = document.getElementById("btnUndo");
    if (btn) btn.disabled = undoStack.length === 0;
  }

  function showToast(msg) {
    const toast = document.getElementById("toast");
    const msgEl = document.getElementById("toastMsg");
    if (!toast || !msgEl) return;
    msgEl.textContent = msg;
    toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 6000);
  }

  function hideToast() {
    const toast = document.getElementById("toast");
    if (toast) toast.classList.add("hidden");
  }

  // --- Metrics & Calculators ---
  function getScheduledIdsSet() {
    const set = new Set();
    for (const dayNum of Object.keys(state.schedule)) {
      for (const entry of state.schedule[dayNum]) {
        set.add(entry.itemId);
      }
    }
    return set;
  }

  function computeGlobalStats() {
    let maxDrive = 0;
    const parksDays = new Set();
    const kpassCalDates = new Set(); // e.g., "6/19", "6/24", "6/25"
    const officialChairs = new Set();
    const norquayChairs = new Set();
    const bookingItems = [];
    const violations = [];

    for (const d of DATA.DAYS) {
      const list = state.schedule[d.day] || [];
      for (const entry of list) {
        const item = getItem(entry.itemId);
        if (!item) continue;
        const drv = Number(entry.driveMin || 0);
        if (drv > maxDrive) maxDrive = drv;
        if (drv > DATA.META.maxDriveMin) {
          violations.push(`Day ${d.day}「${item.title}」單段車程 ${drv} 分鐘（超過 45 分鐘）`);
        }
        if (item.violatesRules) {
          violations.push(`Day ${d.day}「${item.title}」：${item.violatesRules}`);
        }
        if (item.passType === "parks" && d.day >= 4) {
          parksDays.add(d.day);
        }
        if (item.passType === "kpass") {
          kpassCalDates.add(d.date);
        } else if (item.passType === "kpass_midnight") {
          if (d.day === 8) kpassCalDates.add("6/24");
          else if (d.day === 9) kpassCalDates.add("6/25");
          else kpassCalDates.add(d.date);
        }
        if (item.redChair === "official") officialChairs.add(item.id);
        if (item.redChair === "norquay") norquayChairs.add(item.id);
        if (item.requiresBooking) {
          bookingItems.push({ day: d.day, date: d.date, item, entry });
        }
      }
    }

    const parksDayCount = parksDays.size;
    const parksCostPerCar = parksDayCount >= 7 ? 151.25 : +(parksDayCount * 22).toFixed(2);

    const kpassDayCount = kpassCalDates.size;
    const kpassCostPerCar = kpassDayCount >= 6 ? 90 : kpassDayCount * 15;

    return {
      maxDrive,
      parksDays: Array.from(parksDays).sort((a, b) => a - b),
      parksDayCount,
      parksCostPerCar,
      kpassDates: Array.from(kpassCalDates).sort(),
      kpassDayCount,
      kpassCostPerCar,
      totalPassCost: +(parksCostPerCar + kpassCostPerCar).toFixed(2),
      officialChairs: Array.from(officialChairs),
      norquayChairs: Array.from(norquayChairs),
      bookingItems,
      violations
    };
  }

  function computeDayStats(dayNum) {
    const list = state.schedule[dayNum] || [];
    let maxDrive = 0;
    let chairs = 0;
    let bookings = 0;
    let needsParks = false;
    let needsKpass = false;
    let hasViol = false;

    for (const entry of list) {
      const item = getItem(entry.itemId);
      if (!item) continue;
      const drv = Number(entry.driveMin || 0);
      if (drv > maxDrive) maxDrive = drv;
      if (drv > DATA.META.maxDriveMin || item.violatesRules) hasViol = true;
      if (item.redChair) chairs++;
      if (item.requiresBooking) bookings++;
      if (item.passType === "parks") needsParks = true;
      if (item.passType === "kpass" || item.passType === "kpass_midnight") needsKpass = true;
    }
    return { count: list.length, maxDrive, chairs, bookings, needsParks, needsKpass, hasViol };
  }

  // --- Rendering ---
  function renderAll() {
    renderGlobalStats();
    renderDayStrip();
    const dayStrip = document.getElementById("dayStrip");
    if (dayStrip) {
      dayStrip.classList.toggle("hidden", activeView !== "itinerary");
    }
    if (activeView === "itinerary") renderItineraryView();
    else if (activeView === "gallery") renderGalleryView();
    else renderOverviewView();
    updateUndoUI();
    const ps = document.getElementById("presetSelect");
    if (ps) ps.value = state.preset;
  }

  function renderGlobalStats() {
    const el = document.getElementById("globalStats");
    if (!el) return;
    const stats = computeGlobalStats();
    const chairStr = `${stats.officialChairs.length} 官方 ＋ ${stats.norquayChairs.length} 諾奎山`;
    el.innerHTML = `
      <span class="stat-pill ${stats.violations.length ? "crimson" : "ok"}">
        ${stats.violations.length ? `⚠️ ${stats.violations.length} 項車程/原則警示` : `✓ 最長車程 ${stats.maxDrive}m（45m內）`}
      </span>
      <span class="stat-pill crimson">🪑 紅椅子 ${esc(chairStr)}</span>
      <span class="stat-pill">🎫 本車通行證 約 ${stats.totalPassCost} 加幣</span>
      <span class="stat-pill warn">📌 需預約 ${stats.bookingItems.length} 項</span>
    `;
  }

  function renderDayStrip() {
    const strip = document.getElementById("dayStrip");
    if (!strip) return;
    strip.innerHTML = DATA.DAYS.map((d) => {
      const ds = computeDayStats(d.day);
      const active = d.day === activeDay ? "active" : "";
      return `
        <button class="day-pill ${active}" type="button" data-select-day="${d.day}">
          <div class="dp-top">
            <span>Day ${d.day}</span>
            <span class="dp-date">${esc(d.date)} ${esc(d.weekday)}</span>
          </div>
          <div class="dp-meta">${ds.count} 項${ds.chairs ? ` · 🪑${ds.chairs}` : ""}${ds.hasViol ? " · ⚠️" : ""}</div>
        </button>
      `;
    }).join("");
  }

  function renderItineraryView() {
    const main = document.getElementById("mainContent");
    const dayInfo = DATA.DAYS.find((d) => d.day === activeDay);
    const list = state.schedule[activeDay] || [];
    const ds = computeDayStats(activeDay);

    const passSummary = [
      ds.needsParks ? "國家公園證" : null,
      ds.needsKpass ? "K-Pass 保育證" : null
    ].filter(Boolean).join(" ＋ ") || "本日免通行證";

    const alertsHtml = (dayInfo.alerts && dayInfo.alerts.length)
      ? `<ul class="alert-list">${dayInfo.alerts.map((a) => `<li class="alert-item">${esc(a)}</li>`).join("")}</ul>`
      : "";

    let cardsHtml = "";
    if (!list.length) {
      cardsHtml = `
        <div class="panel-card" style="text-align:center;padding:32px;">
          <p style="margin:0 0 12px;color:var(--muted);">Day ${activeDay} 目前尚未安排任何行程。</p>
          <button class="btn btn-primary" type="button" data-add-day="${activeDay}">＋ 從圖鑑加入行程到 Day ${activeDay}</button>
        </div>
      `;
    } else {
      cardsHtml = list.map((entry, idx) => renderCard(dayInfo.day, entry, idx, list.length)).join("");
    }

    main.innerHTML = `
      <section class="day-hero">
        <div class="day-hero-head">
          <div>
            <h2 class="day-hero-title">Day ${dayInfo.day}（${esc(dayInfo.date)} ${esc(dayInfo.weekday)}）：${esc(dayInfo.title)}</h2>
            <p class="day-theme">${esc(dayInfo.theme)}</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-sm btn-primary" type="button" data-add-day="${dayInfo.day}">＋ 新增／插入行程</button>
          </div>
        </div>
        <div class="day-metrics-row">
          <span class="tag primary">⏰ 作息 ${esc(dayInfo.wakeTime)} 起床 ／ ${esc(dayInfo.departTime)} 出發</span>
          <span class="tag">🏨 ${esc(dayInfo.base)}</span>
          <span class="tag">🚗 ${esc(dayInfo.carStatus)}</span>
          <span class="tag ${ds.maxDrive > 45 ? "crimson" : "ok"}">🛣️ 本日單段最長車程 ${ds.maxDrive} 分鐘</span>
          <span class="tag amber">🎫 ${esc(passSummary)}</span>
          ${ds.chairs ? `<span class="tag crimson">🪑 本日含 ${ds.chairs} 處紅椅子</span>` : ""}
        </div>
        <p class="day-goal">${esc(dayInfo.coreGoal)}</p>
        ${alertsHtml}
      </section>

      <section class="timeline-list" aria-label="當日行程時間軸">
        ${cardsHtml}
      </section>

      <div class="add-slot-bar">
        <span style="color:var(--muted);font-size:13px;">想增加順路停靠點、備選路線或自訂餐廳？</span>
        <button class="btn btn-primary" type="button" data-add-day="${dayInfo.day}">＋ 新增行程到 Day ${dayInfo.day}</button>
        <button class="btn" type="button" data-add-custom="${dayInfo.day}">✏️ 建立自訂行程卡片</button>
      </div>
    `;
  }

  function renderCard(dayNum, entry, idx, total) {
    const item = getItem(entry.itemId);
    if (!item) return "";

    const drv = Number(entry.driveMin || 0);
    const overDrive = drv > DATA.META.maxDriveMin;
    const isCustom = String(item.id).startsWith("custom_");

    const catLabel = (DATA.CATEGORIES[item.category] && DATA.CATEGORIES[item.category].short) || "行程";
    const passTag = item.passType === "parks"
      ? `<span class="tag primary">Parks Pass</span>`
      : (item.passType === "kpass" || item.passType === "kpass_midnight")
        ? `<span class="tag amber">${item.passType === "kpass_midnight" ? "K-Pass（跨午夜共用）" : "K-Pass"}</span>`
        : `<span class="tag ok">免證免費</span>`;

    const redChairBadge = item.redChair === "official"
      ? `<span class="media-badge-chair">🪑 Parks 官方紅椅子</span>`
      : item.redChair === "norquay"
        ? `<span class="media-badge-chair">🪑 Norquay 紅椅子</span>`
        : "";

    const restTag = item.restMin ? `<span class="tag ok">🧘 中繼休息 ${item.restMin}m</span>` : "";
    const bookTag = item.requiresBooking ? `<span class="tag amber">📌 需提前預約</span>` : "";
    const customTag = isCustom ? `<span class="tag primary">✏️ 自訂卡片</span>` : "";

    const driveConnector = drv > 0
      ? `<div class="drive-connector">
           <span class="drive-badge ${overDrive ? "violation" : ""}">
             🚗 車程 ${drv} 分鐘 ${overDrive ? "⚠️ 超過 45 分鐘上限！" : "（符合 45m 內）"}
           </span>
         </div>`
      : "";

    const tipsHtml = item.violatesRules
      ? `<div class="card-tip-box warn">⛔ ${esc(item.violatesRules)}</div>`
      : (item.bookingDetail
        ? `<div class="card-tip-box">📌 <strong>預約／操作：</strong>${esc(item.bookingDetail)}</div>`
        : (item.tips && item.tips[0]
          ? `<div class="card-tip-box">💡 ${esc(item.tips[0])}</div>`
          : ""));

    const moveDayOpts = DATA.DAYS.map((d) =>
      `<option value="${d.day}" ${d.day === dayNum ? "selected" : ""}>Day ${d.day}（${esc(d.date)}）</option>`
    ).join("");

    return `
      ${driveConnector}
      <article class="itinerary-card ${overDrive || item.violatesRules ? "has-violation" : ""}" data-day="${dayNum}" data-index="${idx}">
        <div class="card-media" data-zoom-item="${esc(item.id)}" role="button" tabindex="0" aria-label="檢視 ${esc(item.title)} 大圖與攻略">
          <img src="${imgUrl(item.imageId)}" alt="${esc(item.title)}" loading="lazy" />
          <span class="media-badge-tl">${esc(catLabel)}</span>
          ${redChairBadge}
          <span class="media-zoom-hint">🔍 詳情大圖</span>
        </div>
        <div class="card-body">
          <div>
            <div class="card-top-meta">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <input class="time-input" type="text" value="${esc(entry.timeSlot)}" aria-label="編輯時段"
                  data-edit-time="${dayNum}:${idx}" />
                <span class="tag">約 ${item.durationMin} 分鐘</span>
                ${restTag}
              </div>
              <div class="tag-row">
                ${customTag}
                ${passTag}
                ${bookTag}
              </div>
            </div>
            <h3 class="card-title">${esc(item.title)}</h3>
            <div class="card-en-title">${esc(item.enTitle || "")}</div>
            <p class="card-summary">${esc(item.summary)}</p>
          </div>
          ${tipsHtml}
          <div class="card-footer">
            <div class="card-controls">
              <button class="btn btn-sm btn-primary" type="button" data-open-swap="${dayNum}:${idx}">⇄ 抽換行程</button>
              <button class="btn btn-sm" type="button" data-zoom-item="${esc(item.id)}">📖 攻略與地圖</button>
              <select class="mini-select" aria-label="人數／同行標記" data-edit-party="${dayNum}:${idx}">
                <option value="three" ${entry.party === "three" || !PARTY_LABELS[entry.party] ? "selected" : ""}>🚙 ${PARTY_LABELS.three}</option>
                <option value="calgary2" ${entry.party === "calgary2" ? "selected" : ""}>🚶 ${PARTY_LABELS.calgary2}</option>
                <option value="all5" ${entry.party === "all5" ? "selected" : ""}>🏠 ${PARTY_LABELS.all5}</option>
              </select>
            </div>
            <div class="card-controls">
              <button class="btn btn-sm" type="button" ${idx === 0 ? "disabled" : ""} data-move-order="${dayNum}:${idx}:-1" title="上移">↑</button>
              <button class="btn btn-sm" type="button" ${idx === total - 1 ? "disabled" : ""} data-move-order="${dayNum}:${idx}:1" title="下移">↓</button>
              <select class="mini-select" aria-label="移至其他天" data-move-day="${dayNum}:${idx}">
                ${moveDayOpts}
              </select>
              <button class="btn btn-sm btn-danger" type="button" data-remove-item="${dayNum}:${idx}">✕ 移出</button>
            </div>
          </div>
        </div>
      </article>
    `;
  }

  // --- Gallery View ---
  function renderGalleryView() {
    const main = document.getElementById("mainContent");
    const scheduledSet = getScheduledIdsSet();
    const items = allItemsList().filter((it) => {
      if (galleryOnlyUnused && scheduledSet.has(it.id)) return false;
      if (galleryCat !== "all") {
        if (galleryCat === "red_chair") {
          if (!it.redChair) return false;
        } else if (it.category !== galleryCat) {
          return false;
        }
      }
      if (gallerySearch.trim()) {
        const q = gallerySearch.trim().toLowerCase();
        const hay = `${it.title} ${it.enTitle} ${it.summary} ${(it.tips || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const chips = Object.entries(DATA.CATEGORIES).map(([k, v]) => `
      <button class="chip ${galleryCat === k ? "active" : ""}" type="button" data-gal-cat="${k}">${esc(v.short)}</button>
    `).join("");

    const dayOpts = DATA.DAYS.map((d) => `<option value="${d.day}">D${d.day} (${esc(d.date)})</option>`).join("");

    const gridHtml = items.length
      ? items.map((it) => {
          const inUse = scheduledSet.has(it.id);
          const sDays = (it.suggestedDays || []).map((d) => `D${d}`).join("/");
          return `
            <article class="gallery-card">
              <div class="gallery-img-wrap" data-zoom-item="${esc(it.id)}" role="button" tabindex="0">
                <img src="${imgUrl(it.imageId)}" alt="${esc(it.title)}" loading="lazy" />
                <span class="media-badge-tl">${esc(DATA.CATEGORIES[it.category]?.short || "景點")}${sDays ? ` · 適 ${sDays}` : ""}</span>
                ${it.redChair ? `<span class="media-badge-chair">🪑 紅椅子</span>` : ""}
              </div>
              <div class="gallery-content">
                <div class="tag-row">
                  <span class="tag">⏱️ ${it.durationMin}m</span>
                  <span class="tag">🚗 ${it.driveMin}m</span>
                  ${it.passType === "parks" ? `<span class="tag primary">Parks</span>` : (it.passType === "kpass" || it.passType === "kpass_midnight") ? `<span class="tag amber">K-Pass</span>` : `<span class="tag ok">免費</span>`}
                  ${inUse ? `<span class="tag ok">✓ 已排入行程</span>` : ""}
                  ${it.violatesRules ? `<span class="tag crimson">⛔ 封存模組</span>` : ""}
                </div>
                <h3 class="card-title" style="font-size:15px;">${esc(it.title)}</h3>
                <p class="card-summary" style="font-size:13px;color:var(--muted);">${esc(it.summary)}</p>
                <div class="gallery-actions">
                  <button class="btn btn-sm" type="button" data-zoom-item="${esc(it.id)}">看大圖攻略</button>
                  <div style="display:flex;gap:4px;align-items:center;">
                    <select class="mini-select" id="galDay-${esc(it.id)}" aria-label="選擇加入天數">${dayOpts}</select>
                    <button class="btn btn-sm btn-primary" type="button" data-gal-add="${esc(it.id)}">＋ 加入</button>
                  </div>
                </div>
              </div>
            </article>
          `;
        }).join("")
      : `<div class="panel-card" style="text-align:center;">找不到符合條件的景點（目前篩選：${galleryOnlyUnused ? "僅顯示未排入備選" : "全部圖鑑"}）。</div>`;

    main.innerHTML = `
      <div class="filter-bar">
        <input id="galSearchInput" class="search-input" type="search" placeholder="搜尋景點、瀑布、動物、紅椅子、餐廳、機場…" value="${esc(gallerySearch)}" />
        <label style="display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;cursor:pointer;">
          <input id="galUnusedToggle" type="checkbox" ${galleryOnlyUnused ? "checked" : ""} />
          只顯示尚未排入行程之備選（${allItemsList().length - scheduledSet.size} 項）
        </label>
      </div>
      <div class="chip-strip" style="margin-bottom:16px;">${chips}</div>
      <div class="gallery-grid">${gridHtml}</div>
    `;

    // Pre-select each card's best suggested day
    items.forEach((it) => {
      const sel = document.getElementById(`galDay-${it.id}`);
      if (sel && it.suggestedDays && it.suggestedDays.length) {
        sel.value = String(it.suggestedDays[0]);
      }
    });
  }

  // --- Overview View ---
  function renderOverviewView() {
    const main = document.getElementById("mainContent");
    const stats = computeGlobalStats();

    const dayCards = DATA.DAYS.map((d) => {
      const list = state.schedule[d.day] || [];
      const firstImg = list.length ? getItem(list[0].itemId)?.imageId : "banff_town";
      const ds = computeDayStats(d.day);
      return `
        <article class="gallery-card" style="cursor:pointer;" data-jump-day="${d.day}">
          <div class="gallery-img-wrap">
            <img src="${imgUrl(firstImg)}" alt="Day ${d.day}" loading="lazy" />
            <span class="media-badge-tl">Day ${d.day}｜${esc(d.date)} ${esc(d.weekday)}</span>
            ${ds.chairs ? `<span class="media-badge-chair">🪑 ${ds.chairs} 處</span>` : ""}
          </div>
          <div class="gallery-content">
            <h3 class="card-title" style="font-size:15px;">${esc(d.title)}</h3>
            <p class="card-summary" style="font-size:12px;color:var(--muted);">
              ${ds.count} 項行程 · 最長單段車程 ${ds.maxDrive} 分鐘 · ${esc(d.wakeTime)} 起床
            </p>
          </div>
        </article>
      `;
    }).join("");

    const allOfficialIds = Object.values(DATA.ITEMS).filter((it) => it.redChair === "official");
    const chairListHtml = allOfficialIds.map((it) => {
      const collected = stats.officialChairs.includes(it.id);
      return `
        <li class="check-row ${collected ? "" : ""}">
          <span>${collected ? "✅" : "⬜"}</span>
          <div style="flex:1;">
            <strong>${esc(it.title)}</strong>
            <span class="tag ${collected ? "ok" : ""}" style="margin-left:6px;">${collected ? "已納入主行程" : "未排入（備選）"}</span>
          </div>
        </li>
      `;
    }).join("");

    const bookingsHtml = stats.bookingItems.map((b) => {
      const key = `${b.day}:${b.item.id}`;
      const checked = !!state.checkedBookings[key];
      return `
        <li class="check-row ${checked ? "done" : ""}">
          <input type="checkbox" ${checked ? "checked" : ""} data-toggle-book="${esc(key)}" aria-label="標記完成預約" />
          <div style="flex:1;">
            <strong>Day ${b.day}（${esc(b.date)}）${esc(b.item.title)}</strong>
            <div style="font-size:12px;color:var(--muted);">${esc(b.item.bookingDetail)}</div>
          </div>
        </li>
      `;
    }).join("");

    const avoidHtml = DATA.STARGAZING_AVOID.map((a) => `
      <li class="check-row">
        <span>❌</span>
        <div><strong>${esc(a.name)}</strong>：<span style="color:var(--muted);">${esc(a.reason)}</span></div>
      </li>
    `).join("");

    main.innerHTML = `
      <div class="overview-grid">
        <div class="panel-card">
          <h2>🎫 我們這車（3 人）通行證即時試算（隨抽換動態變動）</h2>
          <p style="font-size:13px;color:var(--muted);margin:0 0 10px;">本行程由「我們這車 3 人」同車行動（情侶檔 2 人全程各自租車獨立行動，僅於 Canmore 公寓合住）：</p>
          <ul class="checklist">
            <li class="check-row">
              <span>🏞️</span>
              <div>
                <strong>Parks Canada 國家公園通行證</strong>（需用 ${stats.parksDayCount} 天：${stats.parksDays.map((x) => `Day ${x}`).join("、") || "無"}）<br/>
                我們這車（Group/Family Daily Pass 約 22 加幣／日）：約 <strong>${stats.parksCostPerCar} 加幣</strong>
                <span style="color:var(--success);font-weight:600;">（比本車年票 151.25 加幣省 ${+(151.25 - stats.parksCostPerCar).toFixed(2)} 加幣）</span>
              </div>
            </li>
            <li class="check-row">
              <span>🌲</span>
              <div>
                <strong>Kananaskis 保育通行證</strong>（需用 ${stats.kpassDayCount} 天：${stats.kpassDates.join("、") || "無"}）<br/>
                我們這車（15 加幣／日）：<strong>${stats.kpassCostPerCar} 加幣</strong>
                <span style="color:var(--muted);">（將 Day 4 Many Springs 換成 Stoney Nakoda 可現省 15 加幣！）</span>
              </div>
            </li>
            <li class="check-row">
              <span>💳</span>
              <div><strong>我們這車通行證總預估：約 ${stats.totalPassCost} 加幣</strong></div>
            </li>
          </ul>
        </div>

        <div class="panel-card">
          <h2>📌 動態預約檢查清單（${stats.bookingItems.length} 項）</h2>
          <ul class="checklist">${bookingsHtml || '<li class="check-row">目前行程無需提前預約項目</li>'}</ul>
        </div>

        <div class="panel-card">
          <h2>🪑 官方紅椅子收集進度（${stats.officialChairs.length}／${allOfficialIds.length}＋Norquay ${stats.norquayChairs.length} 處）</h2>
          <ul class="checklist">${chairListHtml}</ul>
        </div>

        <div class="panel-card">
          <h2>⚠️ 夜間觀星避雷清單 ＆ YYC 機場提醒</h2>
          <ul class="checklist">
            ${avoidHtml}
            <li class="check-row">
              <span>✈️</span>
              <div><strong>YYC SpacePort Museum 已永久關閉</strong>；14:30 還車後善用 <em>shopdutyfree.com</em> 預訂（20% 折扣免排隊）與 D/E 區 Aspire Lounge 候機至 19:00 起飛。</div>
            </li>
          </ul>
        </div>
      </div>

      <h2 style="margin:24px 0 12px;font-size:17px;">📅 10 天行程快速總覽（點擊跳轉編輯）</h2>
      <div class="gallery-grid">${dayCards}</div>
    `;
  }

  // --- Swap / Add Drawer ---
  function openDrawer(mode, day, index = null, initialTab = "recommended") {
    drawerContext = { mode, day, index };
    drawerTab = initialTab;
    drawerSearch = "";
    drawerCat = "all";

    const backdrop = document.getElementById("drawerBackdrop");
    const titleEl = document.getElementById("drawerTitle");
    const subEl = document.getElementById("drawerSubtitle");

    if (mode === "swap") {
      const entry = (state.schedule[day] || [])[index];
      const item = entry ? getItem(entry.itemId) : null;
      titleEl.textContent = `⇄ 抽換 Day ${day} 行程`;
      subEl.textContent = item ? `目前為：${item.title}（${entry.timeSlot}）` : "";
    } else {
      titleEl.textContent = `＋ 新增行程到 Day ${day}`;
      subEl.textContent = "挑選推薦備選、從圖鑑搜尋，或建立自訂卡片";
    }

    backdrop.classList.remove("hidden");
    renderDrawer();
  }

  function closeDrawer() {
    document.getElementById("drawerBackdrop").classList.add("hidden");
    drawerContext = null;
  }

  function renderDrawer() {
    if (!drawerContext) return;
    document.querySelectorAll("[data-drawer-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.drawerTab === drawerTab);
    });

    const body = document.getElementById("drawerBody");
    const { mode, day, index } = drawerContext;
    const currentEntry = mode === "swap" ? (state.schedule[day] || [])[index] : null;
    const currentItem = currentEntry ? getItem(currentEntry.itemId) : null;
    const dayUsedIds = new Set((state.schedule[day] || []).map((e) => e.itemId));

    if (drawerTab === "custom") {
      const photoOptions = Object.values(DATA.ITEMS).slice(0, 36);
      const defaultPic = currentItem ? currentItem.imageId : "canmore_downtown";
      body.innerHTML = `
        <form id="customItemForm" class="form-stack">
          <label class="form-label">行程名稱 *
            <input id="custTitle" class="form-input" type="text" required placeholder="例如：Canmore 採買或咖啡慢活" />
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <label class="form-label">時段
              <input id="custTime" class="form-input" type="text" value="${esc(currentEntry ? currentEntry.timeSlot : "16:00–17:30")}" />
            </label>
            <label class="form-label">單段車程（分鐘）
              <input id="custDrive" class="form-input" type="number" min="0" max="240" value="${esc(currentEntry ? currentEntry.driveMin : 15)}" />
            </label>
          </div>
          <label class="form-label">通行證類型
            <select id="custPass" class="form-input">
              <option value="free">免費／免證</option>
              <option value="parks">Parks Canada 國家公園證</option>
              <option value="kpass">Kananaskis Conservation Pass</option>
            </select>
          </label>
          <label class="form-label">行程說明與備忘
            <textarea id="custSummary" class="form-input" rows="3" placeholder="輸入餐廳名稱、注意事項或備註…"></textarea>
          </label>
          <div class="form-label">挑選代表實景圖片
            <input id="custImgId" type="hidden" value="${esc(defaultPic)}" />
            <div class="photo-picker-grid">
              ${photoOptions.map((p) => `
                <button type="button" class="photo-pick-btn ${p.imageId === defaultPic ? "selected" : ""}" data-pick-photo="${esc(p.imageId)}" title="${esc(p.title)}">
                  <img src="${imgUrl(p.imageId)}" alt="${esc(p.title)}" />
                </button>
              `).join("")}
            </div>
          </div>
          <button class="btn btn-primary" type="submit">${mode === "swap" ? "套用自訂卡片取代原行程" : `加入自訂卡片至 Day ${day}`}</button>
        </form>
      `;
      return;
    }

    let candidateItems = [];
    if (drawerTab === "recommended") {
      const recIds = new Set();
      if (currentItem && currentItem.recommendedSwaps) {
        currentItem.recommendedSwaps.forEach((id) => recIds.add(id));
      }
      // Also suggest items curated for this day that aren't already in today's timeline
      for (const it of allItemsList()) {
        if ((it.suggestedDays || []).includes(day) && (!currentItem || it.id !== currentItem.id)) {
          recIds.add(it.id);
        }
      }
      candidateItems = Array.from(recIds).map((id) => getItem(id)).filter(Boolean);
    } else {
      candidateItems = allItemsList().filter((it) => {
        if (currentItem && it.id === currentItem.id) return false;
        if (drawerCat !== "all") {
          if (drawerCat === "red_chair") {
            if (!it.redChair) return false;
          } else if (it.category !== drawerCat) return false;
        }
        if (drawerSearch.trim()) {
          const q = drawerSearch.trim().toLowerCase();
          const hay = `${it.title} ${it.enTitle} ${it.summary}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    const filterControls = drawerTab === "pool"
      ? `
        <input id="drawerSearchInput" class="form-input" type="search" placeholder="搜尋所有景點、備選、觀星點、餐廳…" value="${esc(drawerSearch)}" />
        <div class="chip-strip">
          ${Object.entries(DATA.CATEGORIES).map(([k, v]) =>
            `<button type="button" class="chip ${drawerCat === k ? "active" : ""}" data-drawer-cat="${k}">${esc(v.short)}</button>`
          ).join("")}
        </div>
      `
      : "";

    const listHtml = candidateItems.length
      ? candidateItems.map((it) => {
          const alreadyInDay = dayUsedIds.has(it.id);
          return `
            <div class="swap-option-card">
              <div class="swap-thumb">
                <img src="${imgUrl(it.imageId)}" alt="${esc(it.title)}" />
              </div>
              <div style="display:flex;flex-direction:column;gap:5px;min-width:0;">
                <div class="tag-row">
                  <span class="tag">${esc(DATA.CATEGORIES[it.category]?.short || "項目")}</span>
                  <span class="tag ${it.driveMin > 45 ? "crimson" : "ok"}">🚗 ${it.driveMin}m</span>
                  <span class="tag">⏱️ ${it.durationMin}m</span>
                  ${it.redChair ? `<span class="tag crimson">🪑 紅椅子</span>` : ""}
                  ${it.passType === "parks" ? `<span class="tag primary">Parks</span>` : (it.passType === "kpass" || it.passType === "kpass_midnight") ? `<span class="tag amber">K-Pass</span>` : `<span class="tag ok">免費</span>`}
                  ${alreadyInDay ? `<span class="tag">今日已有</span>` : ""}
                </div>
                <strong style="font-size:14px;">${esc(it.title)}</strong>
                <div style="font-size:12px;color:var(--muted);">${esc(it.summary)}</div>
                ${it.violatesRules ? `<div style="font-size:12px;color:var(--crimson);font-weight:600;">⛔ ${esc(it.violatesRules)}</div>` : ""}
                <div style="display:flex;gap:8px;margin-top:4px;">
                  <button class="btn btn-sm btn-primary" type="button" data-apply-swap="${esc(it.id)}">
                    ${mode === "swap" ? "✓ 套用抽換此項" : `＋ 加入 Day ${day}`}
                  </button>
                  <button class="btn btn-sm" type="button" data-zoom-item="${esc(it.id)}">看大圖詳情</button>
                </div>
              </div>
            </div>
          `;
        }).join("")
      : `<p style="color:var(--muted);text-align:center;padding:24px;">目前無符合條件項目，請切換「全部景點＆備選圖鑑」或建立自訂卡片。</p>`;

    body.innerHTML = `${filterControls}${listHtml}`;
  }

  function applySwapOrAdd(newItemId) {
    if (!drawerContext) return;
    const { mode, day, index } = drawerContext;
    const newItem = getItem(newItemId);
    if (!newItem) return;

    pushUndo(mode === "swap" ? "抽換行程" : "新增行程");

    if (mode === "swap" && index !== null) {
      const oldEntry = state.schedule[day][index];
      const keepSlot = oldEntry ? oldEntry.timeSlot : newItem.defaultTime;
      state.schedule[day][index] = {
        itemId: newItemId,
        timeSlot: keepSlot || newItem.defaultTime,
        driveMin: newItem.driveMin,
        party: oldEntry ? oldEntry.party : defaultPartyForDay(day)
      };
      showToast(`已將 Day ${day} 該時段抽換為「${newItem.title}」`);
    } else {
      state.schedule[day].push({
        itemId: newItemId,
        timeSlot: newItem.defaultTime || "待排時段",
        driveMin: newItem.driveMin || 0,
        party: defaultPartyForDay(day)
      });
      showToast(`已新增「${newItem.title}」至 Day ${day}`);
    }

    saveState();
    closeDrawer();
    renderAll();
  }

  // --- Lightbox & Export Modals ---
  function openLightbox(itemId) {
    const item = getItem(itemId);
    if (!item) return;
    const titleEl = document.getElementById("modalTitle");
    const bodyEl = document.getElementById("modalBody");
    titleEl.textContent = item.title;

    const highlights = (item.highlights || []).map((h) => `<li>${esc(h)}</li>`).join("");
    const tips = (item.tips || []).map((t) => `<li>${esc(t)}</li>`).join("");
    const credit = (window.BANFF_IMAGE_CREDITS && window.BANFF_IMAGE_CREDITS[item.imageId]) || "";
    const mapHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.mapQuery || item.enTitle || item.title)}`;

    bodyEl.innerHTML = `
      <img class="lightbox-img" src="${imgUrl(item.imageId)}" alt="${esc(item.title)}" />
      <div class="tag-row" style="margin-bottom:10px;">
        <span class="tag primary">${esc(DATA.CATEGORIES[item.category]?.label || "景點")}</span>
        <span class="tag">⏱️ 建議停留 ${item.durationMin} 分鐘</span>
        <span class="tag ${item.driveMin > 45 ? "crimson" : "ok"}">🚗 車程 ${item.driveMin} 分鐘</span>
        ${item.redChair ? `<span class="tag crimson">🪑 含紅椅子拍照點</span>` : ""}
        ${item.requiresBooking ? `<span class="tag amber">📌 需預約</span>` : ""}
      </div>
      ${item.enTitle ? `<p style="margin:0 0 8px;color:var(--muted);font-size:13px;">${esc(item.enTitle)}</p>` : ""}
      <p style="margin:0 0 12px;">${esc(item.summary)}</p>
      ${item.violatesRules ? `<div class="card-tip-box warn" style="margin-bottom:12px;">⛔ ${esc(item.violatesRules)}</div>` : ""}
      ${item.bookingDetail ? `<div class="card-tip-box" style="margin-bottom:12px;">📌 <strong>預約與操作：</strong>${esc(item.bookingDetail)}</div>` : ""}
      ${highlights ? `<h4 style="margin:10px 0 6px;">✨ 行程亮點</h4><ul style="margin:0 0 12px;padding-left:20px;">${highlights}</ul>` : ""}
      ${tips ? `<h4 style="margin:10px 0 6px;">💡 實用備忘</h4><ul style="margin:0 0 12px;padding-left:20px;">${tips}</ul>` : ""}
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding-top:12px;border-top:1px solid var(--border);">
        <span style="font-size:12px;color:var(--muted);">${credit ? `圖片來源：${esc(credit)}` : "實景參考圖片"}</span>
        <a class="btn btn-sm btn-primary" href="${mapHref}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">📍 在 Google Maps 開啟</a>
      </div>
    `;
    document.getElementById("modalBackdrop").classList.remove("hidden");
  }

  function generateMarkdownText() {
    const stats = computeGlobalStats();
    const lines = [
      `# 2027 洛磯山脈自駕規劃（互動客製匯出版）`,
      ``,
      `- **日期**：${DATA.META.dates}`,
      `- **旅遊組成**：我們這車 ${DATA.META.partySize} 位成人（${DATA.META.partySplit}）`,
      `- **租還車與班機**：${DATA.META.rentalWindow}；${DATA.META.flightTime}`,
      `- **通行證預估（我們這車）**：約 **${stats.totalPassCost} 加幣**（Parks Canada 約 ${stats.parksCostPerCar} 加幣 ＋ Kananaskis ${stats.kpassCostPerCar} 加幣）`,
      `- **紅椅子進度**：官方紅椅子 ${stats.officialChairs.length} 處 ＋ Norquay ${stats.norquayChairs.length} 處`,
      stats.violations.length ? `- **⚠️ 警示提醒**：${stats.violations.join("；")}` : `- **車程檢查**：全線單段皆控制在 45 分鐘以內（最長 ${stats.maxDrive} 分鐘）`,
      ``,
      `---`,
      ``
    ];

    for (const d of DATA.DAYS) {
      lines.push(`## Day ${d.day}（${d.date} ${d.weekday}）：${d.title}`);
      lines.push(`- 作息：${d.wakeTime} 起床 ／ ${d.departTime} 出發｜住宿：${d.base}`);
      const list = state.schedule[d.day] || [];
      if (!list.length) {
        lines.push(`- （本日無排定行程）`);
      } else {
        for (const entry of list) {
          const item = getItem(entry.itemId);
          if (!item) continue;
          const pLabel = (entry.party && entry.party !== "three" && PARTY_LABELS[entry.party]) ? `【${PARTY_LABELS[entry.party]}】` : "";
          const drvStr = entry.driveMin > 0 ? `（車程 ${entry.driveMin} 分鐘）` : "";
          const chairStr = item.redChair ? ` 🪑` : "";
          lines.push(`- **${entry.timeSlot}** ${pLabel}${item.title}${chairStr}${drvStr} — ${item.summary}`);
        }
      }
      lines.push(``);
    }

    if (stats.bookingItems.length) {
      lines.push(`## 需提前預訂活動清單`);
      for (const b of stats.bookingItems) {
        lines.push(`- **Day ${b.day}（${b.date}）${b.item.title}**：${b.item.bookingDetail}`);
      }
    }
    return lines.join("\n");
  }

  function openExportModal() {
    const md = generateMarkdownText();
    document.getElementById("modalTitle").textContent = "⬇ 匯出目前自訂行程（Markdown）";
    document.getElementById("modalBody").innerHTML = `
      <p style="margin:0 0 10px;font-size:13px;color:var(--muted);">以下內容已即時反映您抽換、移動、分車與新增的完整 10 天行程：</p>
      <textarea id="exportArea" class="export-pre" readonly>${esc(md)}</textarea>
      <div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap;">
        <button id="btnCopyMd" class="btn btn-primary" type="button">📋 一鍵複製 Markdown</button>
        <button id="btnDownloadMd" class="btn" type="button">💾 下載 .md 檔案</button>
      </div>
    `;
    document.getElementById("modalBackdrop").classList.remove("hidden");

    document.getElementById("btnCopyMd").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(md);
        showToast("已複製最新行程 Markdown 至剪貼簿");
      } catch (e) {
        document.getElementById("exportArea").select();
        document.execCommand("copy");
        showToast("已複製 Markdown");
      }
    });

    document.getElementById("btnDownloadMd").addEventListener("click", () => {
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "2027_Banff_customized.md";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  function closeModal() {
    document.getElementById("modalBackdrop").classList.add("hidden");
  }

  // --- Theme ---
  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
    }
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    if (isDark) {
      document.documentElement.removeAttribute("data-theme");
      localStorage.setItem(THEME_KEY, "light");
    } else {
      document.documentElement.setAttribute("data-theme", "dark");
      localStorage.setItem(THEME_KEY, "dark");
    }
  }

  // --- Event Delegation ---
  function bindEvents() {
    document.getElementById("btnUndo").addEventListener("click", performUndo);
    document.getElementById("toastUndo").addEventListener("click", performUndo);
    document.getElementById("btnTheme").addEventListener("click", toggleTheme);
    document.getElementById("btnExport").addEventListener("click", openExportModal);

    document.getElementById("btnReset").addEventListener("click", () => {
      pushUndo("還原原版");
      state = defaultState("v26");
      saveState();
      showToast("已還原為 v2.6 原版行程");
      renderAll();
    });

    document.getElementById("presetSelect").addEventListener("change", (e) => {
      const key = e.target.value;
      pushUndo(`切換預設 ${key}`);
      state.preset = key;
      state.schedule = buildInitialSchedule(key);
      saveState();
      showToast(`已載入「${DATA.PRESETS[key].name}」`);
      renderAll();
    });

    document.querySelectorAll(".view-tab[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeView = btn.dataset.view;
        document.querySelectorAll(".view-tab[data-view]").forEach((b) => {
          const on = b.dataset.view === activeView;
          b.classList.toggle("active", on);
          b.setAttribute("aria-selected", on ? "true" : "false");
        });
        renderAll();
      });
    });

    document.getElementById("dayStrip").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-select-day]");
      if (!btn) return;
      activeDay = Number(btn.dataset.selectDay);
      renderAll();
    });

    document.getElementById("mainContent").addEventListener("click", (e) => {
      const openSwap = e.target.closest("[data-open-swap]");
      if (openSwap) {
        const [d, i] = openSwap.dataset.openSwap.split(":").map(Number);
        openDrawer("swap", d, i, "recommended");
        return;
      }

      const addDayBtn = e.target.closest("[data-add-day]");
      if (addDayBtn) {
        openDrawer("add", Number(addDayBtn.dataset.addDay), null, "recommended");
        return;
      }

      const addCustomBtn = e.target.closest("[data-add-custom]");
      if (addCustomBtn) {
        openDrawer("add", Number(addCustomBtn.dataset.addCustom), null, "custom");
        return;
      }

      const moveOrder = e.target.closest("[data-move-order]");
      if (moveOrder) {
        const [d, i, delta] = moveOrder.dataset.moveOrder.split(":").map(Number);
        const arr = state.schedule[d];
        const target = i + delta;
        if (target >= 0 && target < arr.length) {
          pushUndo("調整順序");
          const tmp = arr[i];
          arr[i] = arr[target];
          arr[target] = tmp;
          saveState();
          renderAll();
        }
        return;
      }

      const removeBtn = e.target.closest("[data-remove-item]");
      if (removeBtn) {
        const [d, i] = removeBtn.dataset.removeItem.split(":").map(Number);
        const removed = state.schedule[d][i];
        const item = removed ? getItem(removed.itemId) : null;
        pushUndo("移出行程");
        state.schedule[d].splice(i, 1);
        saveState();
        showToast(`已移出「${item ? item.title : "項目"}」（留在備選池）`);
        renderAll();
        return;
      }

      const zoom = e.target.closest("[data-zoom-item]");
      if (zoom) {
        openLightbox(zoom.dataset.zoomItem);
        return;
      }

      const galCat = e.target.closest("[data-gal-cat]");
      if (galCat) {
        galleryCat = galCat.dataset.galCat;
        renderGalleryView();
        return;
      }

      const galAdd = e.target.closest("[data-gal-add]");
      if (galAdd) {
        const id = galAdd.dataset.galAdd;
        const sel = document.getElementById(`galDay-${id}`);
        const targetDay = sel ? Number(sel.value) : activeDay;
        const item = getItem(id);
        if (item) {
          pushUndo("自圖鑑加入");
          state.schedule[targetDay].push({
            itemId: id,
            timeSlot: item.defaultTime || "待排時段",
            driveMin: item.driveMin || 0,
            party: defaultPartyForDay(targetDay)
          });
          saveState();
          showToast(`已將「${item.title}」加入 Day ${targetDay}`);
          renderAll();
        }
        return;
      }

      const jumpDay = e.target.closest("[data-jump-day]");
      if (jumpDay) {
        activeDay = Number(jumpDay.dataset.jumpDay);
        activeView = "itinerary";
        document.querySelectorAll(".view-tab[data-view]").forEach((b) => {
          b.classList.toggle("active", b.dataset.view === "itinerary");
        });
        renderAll();
      }
    });

    document.getElementById("mainContent").addEventListener("change", (e) => {
      const timeEl = e.target.closest("[data-edit-time]");
      if (timeEl) {
        const [d, i] = timeEl.dataset.editTime.split(":").map(Number);
        pushUndo("修改時間");
        state.schedule[d][i].timeSlot = timeEl.value.trim() || "待定";
        saveState();
        return;
      }

      const partyEl = e.target.closest("[data-edit-party]");
      if (partyEl) {
        const [d, i] = partyEl.dataset.editParty.split(":").map(Number);
        pushUndo("調整分車");
        state.schedule[d][i].party = partyEl.value;
        saveState();
        renderAll();
        return;
      }

      const moveDayEl = e.target.closest("[data-move-day]");
      if (moveDayEl) {
        const [fromD, idx] = moveDayEl.dataset.moveDay.split(":").map(Number);
        const toD = Number(moveDayEl.value);
        if (toD !== fromD) {
          pushUndo("跨天移動");
          const [moved] = state.schedule[fromD].splice(idx, 1);
          state.schedule[toD].push(moved);
          saveState();
          showToast(`已移至 Day ${toD}`);
          renderAll();
        }
        return;
      }

      if (e.target.id === "galUnusedToggle") {
        galleryOnlyUnused = e.target.checked;
        renderGalleryView();
        return;
      }

      const bookEl = e.target.closest("[data-toggle-book]");
      if (bookEl) {
        const key = bookEl.dataset.toggleBook;
        state.checkedBookings[key] = bookEl.checked;
        saveState();
        renderOverviewView();
      }
    });

    document.getElementById("mainContent").addEventListener("input", (e) => {
      if (e.target.id === "galSearchInput") {
        gallerySearch = e.target.value;
        const caret = e.target.selectionStart;
        renderGalleryView();
        const inp = document.getElementById("galSearchInput");
        if (inp) {
          inp.focus();
          inp.setSelectionRange(caret, caret);
        }
      }
    });

    // Drawer events
    document.getElementById("btnCloseDrawer").addEventListener("click", closeDrawer);
    document.getElementById("drawerBackdrop").addEventListener("click", (e) => {
      if (e.target.id === "drawerBackdrop") closeDrawer();
    });

    document.querySelectorAll("[data-drawer-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        drawerTab = btn.dataset.drawerTab;
        renderDrawer();
      });
    });

    document.getElementById("drawerBody").addEventListener("click", (e) => {
      const applyBtn = e.target.closest("[data-apply-swap]");
      if (applyBtn) {
        applySwapOrAdd(applyBtn.dataset.applySwap);
        return;
      }
      const zoom = e.target.closest("[data-zoom-item]");
      if (zoom) {
        openLightbox(zoom.dataset.zoomItem);
        return;
      }
      const catBtn = e.target.closest("[data-drawer-cat]");
      if (catBtn) {
        drawerCat = catBtn.dataset.drawerCat;
        renderDrawer();
        return;
      }
      const pickPhoto = e.target.closest("[data-pick-photo]");
      if (pickPhoto) {
        document.getElementById("custImgId").value = pickPhoto.dataset.pickPhoto;
        document.querySelectorAll(".photo-pick-btn").forEach((b) => {
          b.classList.toggle("selected", b === pickPhoto);
        });
      }
    });

    document.getElementById("drawerBody").addEventListener("input", (e) => {
      if (e.target.id === "drawerSearchInput") {
        drawerSearch = e.target.value;
        const caret = e.target.selectionStart;
        renderDrawer();
        const inp = document.getElementById("drawerSearchInput");
        if (inp) {
          inp.focus();
          inp.setSelectionRange(caret, caret);
        }
      }
    });

    document.getElementById("drawerBody").addEventListener("submit", (e) => {
      if (e.target.id !== "customItemForm" || !drawerContext) return;
      e.preventDefault();
      const title = document.getElementById("custTitle").value.trim();
      if (!title) return;
      const timeSlot = document.getElementById("custTime").value.trim() || "16:00–17:00";
      const driveMin = Math.max(0, Number(document.getElementById("custDrive").value || 0));
      const passType = document.getElementById("custPass").value;
      const summary = document.getElementById("custSummary").value.trim() || "團隊自訂行程卡片。";
      const imageId = document.getElementById("custImgId").value || "canmore_downtown";

      const newId = "custom_" + Date.now();
      state.customItems[newId] = {
        id: newId,
        title,
        enTitle: "Custom Trip Stop",
        imageId,
        category: "activity",
        defaultTime: timeSlot,
        durationMin: 60,
        driveMin,
        redChair: null,
        passType,
        requiresBooking: false,
        bookingDetail: "",
        summary,
        highlights: [],
        tips: [],
        mapQuery: title,
        suggestedDays: [drawerContext.day],
        recommendedSwaps: []
      };

      const { mode, day, index } = drawerContext;
      pushUndo("建立自訂行程");
      if (mode === "swap" && index !== null) {
        state.schedule[day][index] = {
          itemId: newId,
          timeSlot,
          driveMin,
          party: state.schedule[day][index].party || defaultPartyForDay(day)
        };
      } else {
        state.schedule[day].push({ itemId: newId, timeSlot, driveMin, party: defaultPartyForDay(day) });
      }
      saveState();
      closeDrawer();
      showToast(`已建立自訂卡片「${title}」`);
      renderAll();
    });

    // Modal close
    document.getElementById("btnCloseModal").addEventListener("click", closeModal);
    document.getElementById("modalBackdrop").addEventListener("click", (e) => {
      if (e.target.id === "modalBackdrop") closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeModal();
        closeDrawer();
      }
    });
  }

  initTheme();
  bindEvents();
  renderAll();
})();
