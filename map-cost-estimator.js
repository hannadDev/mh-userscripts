// ==UserScript==
// @name         MH - Map Cost Estimator
// @version      1.1.2
// @description  Helps maptains estimate and track map costs based on snipe prices set by the user
// @author       hannadDev
// @namespace    https://greasyfork.org/en/users/1238393-hannaddev
// @match        https://www.mousehuntgame.com/*
// @icon         https://cdn-icons-png.freepik.com/512/2144/2144838.png
// @require      https://cdn.jsdelivr.net/npm/mh-assets@1.2.2/scripts/utils.js
// @require      https://cdn.jsdelivr.net/npm/mousehunt-utils@1.10.5/mousehunt-utils.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js
// @license      MIT
// ==/UserScript==

(function () {
    "use strict";

    // #region Variables

    const isDebug = false;

    const IDB_NAME = "mh-map-cost-estimator";
    const IDB_VERSION = 1;
    const STORE_MOUSE_PRICES = "mouse_prices";
    const STORE_ITEM_PRICES = "item_prices";
    const STORE_MAPS = "maps";

    const cachedMaps = {};

    let buttonShowingForMapID = null;
    let estimatorPopup = null;
    let historyPopup = null;

    const sessionState = {};

    let database = null;

    // #endregion

    // #region Stylesheets

    hd_utils.addStyleElement("https://cdn.jsdelivr.net/npm/mh-assets@1.2.2/stylesheets/main.css");
    hd_utils.addStyleElement("https://cdn.jsdelivr.net/npm/mh-assets@1.2.2/stylesheets/map-cost-estimator.css");

    // #endregion

    // #region IndexedDB helpers

    function initDatabase() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(IDB_NAME, IDB_VERSION);
            req.onerror = () => { console.error("[MCE] IndexedDB open error:", req.error); reject(req.error); };
            req.onsuccess = (e) => { database = e.target.result; resolve(database); };
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(STORE_MOUSE_PRICES))
                    db.createObjectStore(STORE_MOUSE_PRICES, { keyPath: "unique_id" });
                if (!db.objectStoreNames.contains(STORE_ITEM_PRICES))
                    db.createObjectStore(STORE_ITEM_PRICES, { keyPath: "unique_id" });
                if (!db.objectStoreNames.contains(STORE_MAPS))
                    db.createObjectStore(STORE_MAPS, { keyPath: "map_id" });
            };
        });
    }

    function idbGet(storeName, key) {
        return hd_utils.idb.asyncRequestWrapper(
            database.transaction(storeName, "readonly").objectStore(storeName).get(key)
        );
    }
    function idbPut(storeName, value) {
        return hd_utils.idb.asyncRequestWrapper(
            database.transaction(storeName, "readwrite").objectStore(storeName).put(value)
        );
    }
    function idbDelete(storeName, key) {
        return hd_utils.idb.asyncRequestWrapper(
            database.transaction(storeName, "readwrite").objectStore(storeName).delete(key)
        );
    }
    function idbGetAll(storeName) {
        return hd_utils.idb.asyncRequestWrapper(
            database.transaction(storeName, "readonly").objectStore(storeName).getAll()
        );
    }

    // #endregion

    // #region Price DB helpers

    async function getLatestPrice(storeName, uniqueId) {
        try {
            const record = await idbGet(storeName, uniqueId);
            if (!record || !record.entries || record.entries.length === 0) return null;
            const sorted = [...record.entries].sort((a, b) => new Date(b.date) - new Date(a.date));
            return sorted[0].price;
        } catch { return null; }
    }

    async function savePrice(storeName, uniqueId, name, price) {
        let record;
        try { record = await idbGet(storeName, uniqueId); } catch { record = null; }
        if (!record) record = { unique_id: uniqueId, name, entries: [] };

        if (record.entries.length > 0) {
            const sorted = [...record.entries].sort((a, b) => new Date(b.date) - new Date(a.date));
            if (sorted[0].price === price) return; // deduplicate
        }
        record.entries.push({ price, date: new Date().toISOString() });
        await idbPut(storeName, record);
    }

    // #endregion

    // #region Map data helpers

    function buildGoalList(treasureMapInfo) {
        const completed = { mouse: {}, item: {} };
        for (const hunter of (treasureMapInfo.hunters || [])) {
            for (const uid of (hunter.completed_goal_ids.mouse || []))
                completed.mouse[uid] = { name: hunter.name.trim(), user_id: hunter.user_id };
            for (const uid of (hunter.completed_goal_ids.item || []))
                completed.item[uid] = { name: hunter.name.trim(), user_id: hunter.user_id };
        }
        const goals = [];
        for (const g of (treasureMapInfo.goals.mouse || [])) {
            const catcher = completed.mouse[g.unique_id] || null;
            goals.push({ unique_id: g.unique_id, model_type: "mouse", name: g.name, type: g.type, caught: !!catcher, catcher });
        }
        for (const g of (treasureMapInfo.goals.item || [])) {
            const catcher = completed.item[g.unique_id] || null;
            goals.push({ unique_id: g.unique_id, model_type: "item", name: g.name, type: g.type, caught: !!catcher, catcher });
        }
        goals.sort((a, b) => a.name.localeCompare(b.name));
        return goals;
    }

    function priceStoreName(modelType) {
        return modelType === "mouse" ? STORE_MOUSE_PRICES : STORE_ITEM_PRICES;
    }

    /**
     * Returns true if all goals in the live treasureMapInfo are caught,
     * using is_complete as the primary signal and falling back to goal inspection.
     */
    function isMapComplete(treasureMapInfo, goals) {
        if (treasureMapInfo.is_complete === true) return true;
        return goals.length > 0 && goals.every(g => g.caught);
    }

    /**
     * Detect whether live goal data differs from the last saved snapshot.
     * Returns true if any goal's caught status or catcher changed.
     */
    function goalStateChanged(savedMap, liveGoals) {
        if (!savedMap) return false;
        const savedByKey = {};
        for (const g of (savedMap.goals || [])) {
            savedByKey[`${g.model_type}_${g.unique_id}`] = g;
        }
        for (const g of liveGoals) {
            const key = `${g.model_type}_${g.unique_id}`;
            const saved = savedByKey[key];
            if (!saved) return true;
            if (!!saved.caught !== g.caught) return true;
            const savedCatcherId = saved.catcher?.user_id ?? null;
            const liveCatcherId = g.catcher?.user_id ?? null;
            if (savedCatcherId !== liveCatcherId) return true;
        }
        return false;
    }

    // #endregion

    // #region Session state helpers

    async function hasUnsavedChanges(mapId) {
        const s = sessionState[mapId];
        if (!s || !s.loaded) return false;

        let saved;
        try { saved = await idbGet(STORE_MAPS, mapId); } catch { saved = null; }

        if (!saved) {
            if ((s.mapCost || 0) > 0 || (s.dustCost || 0) > 0 || (s.miscCost || 0) > 0) return true;
            for (const v of Object.values(s.prices)) { if ((v || 0) > 0) return true; }
            return false;
        }

        if ((s.mapCost || 0) !== (saved.map_cost || 0)) return true;
        if ((s.dustCost || 0) !== (saved.dust_cost || 0)) return true;
        if ((s.miscCost || 0) !== (saved.misc_cost || 0)) return true;

        for (const goal of (saved.goals || [])) {
            const key = `${goal.model_type}_${goal.unique_id}`;
            if ((s.prices[key] || 0) !== (goal.price || 0)) return true;
        }
        const savedKeys = new Set((saved.goals || []).map(g => `${g.model_type}_${g.unique_id}`));
        for (const [k, v] of Object.entries(s.prices)) {
            if (!savedKeys.has(k) && (v || 0) > 0) return true;
        }

        // Check slot prices
        const savedSlots = saved.slot_prices || [];
        const liveSlots = s.slotPrices || [];
        if (savedSlots.length !== liveSlots.length) return true;
        for (let i = 0; i < liveSlots.length; i++) {
            if ((liveSlots[i] || 0) !== (savedSlots[i] || 0)) return true;
        }

        if ((s.samePriceSlots || false) !== (saved.same_price_slots || false)) return true;
        if ((s.unifiedSlotPrice || 0) !== (saved.unified_slot_price || 0)) return true;

        return false;
    }

    // #endregion

    // #region Save map helper

    async function saveMap(mapId, treasureMapInfo, goals, ss) {
        const goalSnapshot = goals.map(g => ({
            unique_id: g.unique_id,
            model_type: g.model_type,
            name: g.name,
            type: g.type,
            price: ss.prices[`${g.model_type}_${g.unique_id}`] || 0,
            caught: g.caught,
            catcher: g.catcher,
        }));

        const complete = isMapComplete(treasureMapInfo, goals);

        // Preserve existing lock state: only auto-lock if newly completed and not already manually unlocked.
        let isLocked = ss.locked ?? false;
        if (complete && !ss.manuallyUnlocked) isLocked = true;

        const record = {
            map_id: mapId,
            name: treasureMapInfo.name || treasureMapInfo.map_type,
            map_type: treasureMapInfo.map_type,
            is_upgraded: !!treasureMapInfo.is_upgraded,
            is_scavenger_hunt: !!treasureMapInfo.is_scavenger_hunt,
            max_hunters: treasureMapInfo.max_hunters || 5,
            map_cost: ss.mapCost || 0,
            dust_cost: ss.dustCost || 0,
            misc_cost: ss.miscCost || 0,
            slot_prices: ss.slotPrices || [],
            same_price_slots: ss.samePriceSlots || false,
            unified_slot_price: ss.unifiedSlotPrice || 0,
            goals: goalSnapshot,
            is_complete: complete,
            is_locked: isLocked,
            saved_date: new Date().toISOString(),
        };

        await idbPut(STORE_MAPS, record);
        ss.locked = isLocked;
        if (isDebug) console.log("[MCE] Map saved:", record);
        return record;
    }

    // #endregion

    // #region Confirm dialog

    function showConfirm(message) {
        return new Promise((resolve) => {
            document.getElementById("mce-confirm-overlay")?.remove();
            const overlay = document.createElement("div");
            overlay.id = "mce-confirm-overlay";
            const box = document.createElement("div");
            box.id = "mce-confirm-box";
            const p = document.createElement("p");
            p.textContent = message;
            const btnRow = document.createElement("div");
            btnRow.classList.add("mce-btn-row");
            const btnDiscard = document.createElement("button");
            btnDiscard.classList.add("mce-btn", "mce-btn-danger");
            btnDiscard.textContent = "Discard & Close";
            const btnCancel = document.createElement("button");
            btnCancel.classList.add("mce-btn");
            btnCancel.textContent = "Go Back";
            btnDiscard.addEventListener("click", () => { overlay.remove(); resolve(true); });
            btnCancel.addEventListener("click", () => { overlay.remove(); resolve(false); });
            btnRow.append(btnDiscard, btnCancel);
            box.append(p, btnRow);
            overlay.appendChild(box);
            document.body.appendChild(overlay);
        });
    }

    // #endregion

    // #region Maps Log popup

    async function showMapsLog() {
        document.getElementById("mce-log-popup")?.remove();

        let allMaps;
        try { allMaps = await idbGetAll(STORE_MAPS); } catch { allMaps = []; }
        allMaps.sort((a, b) => new Date(b.saved_date) - new Date(a.saved_date));

        const popup = document.createElement("div");
        popup.id = "mce-log-popup";

        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const title = document.createElement("h2");
        title.textContent = "📋 Maps Log";
        titleRow.appendChild(title);
        hd_utils.dragElement(popup, title);

        const refreshLogBtn = document.createElement("button");
        refreshLogBtn.classList.add("mce-btn", "mce-btn-refresh");
        refreshLogBtn.textContent = "↻ Refresh";
        refreshLogBtn.title = "Reload the maps log with the latest data";
        refreshLogBtn.addEventListener("click", () => {
            const rect = popup.getBoundingClientRect();
            const savedTop = rect.top + "px";
            const savedLeft = rect.left + "px";
            popup.remove();
            showMapsLog().then(() => {
                const newPopup = document.getElementById("mce-log-popup");
                if (newPopup) {
                    newPopup.style.top = savedTop;
                    newPopup.style.left = savedLeft;
                    newPopup.style.transform = "none";
                }
            });
        });
        titleRow.appendChild(refreshLogBtn);

        popup.appendChild(titleRow);

        if (!allMaps || allMaps.length === 0) {
            const empty = document.createElement("p");
            empty.style.cssText = "font-size:0.93em;color:#7a5c2e;margin:8px 0 14px;";
            empty.textContent = "No maps have been saved yet.";
            popup.appendChild(empty);
        } else {
            const wrapper = document.createElement("div");
            wrapper.classList.add("mce-log-table-wrapper");

            const table = document.createElement("table");
            table.classList.add("mce-table");

            const thead = document.createElement("thead");
            const headRow = document.createElement("tr");
            for (const h of ["Map Name", "Goals", "Map Cost", "Dust Cost", "Misc Cost", "Slot Income", "Total Cost (SB+)", "Profit / Loss", "Saved On", ""]) {
                const th = document.createElement("th");
                th.textContent = h;
                headRow.appendChild(th);
            }
            thead.appendChild(headRow);
            table.appendChild(thead);

            const tbody = document.createElement("tbody");
            for (const m of allMaps) {
                const tr = document.createElement("tr");
                if (m.is_locked) tr.classList.add("mce-locked-row");

                const goalCost = (m.goals || []).reduce((s, g) => s + (g.price || 0), 0);
                const totalCost = (m.map_cost || 0) + (m.dust_cost || 0) + (m.misc_cost || 0) + goalCost;
                const slotCount_m = Math.max(0, (m.max_hunters || 5) - 1);
                const slotIncome = m.same_price_slots
                    ? (m.unified_slot_price || 0) * slotCount_m
                    : (m.slot_prices || []).reduce((s, p) => s + (p || 0), 0);
                const profitLoss = slotIncome - totalCost;
                const goalCount = (m.goals || []).length;
                const caughtCount = (m.goals || []).filter(g => g.caught).length;
                const savedDate = m.saved_date ? new Date(m.saved_date).toLocaleDateString() : "—";

                // Clickable map name cell
                const tdName = document.createElement("td");
                tdName.classList.add("mce-td-map-name");
                tdName.textContent = m.name + (m.is_locked ? " 🔒" : "");
                tdName.title = "Click to view this map in the Cost Estimator";
                tdName.addEventListener("click", () => {
                    popup.remove();
                    openSavedMapInEstimator(m);
                });
                tr.appendChild(tdName);

                const cells = [
                    `${caughtCount} / ${goalCount}`,
                    m.map_cost || 0,
                    m.is_upgraded ? (m.dust_cost || 0) : "—",
                    m.misc_cost || 0,
                    slotIncome || 0,
                    totalCost,
                    (profitLoss >= 0 ? "+" : "") + profitLoss,
                    savedDate,
                ];
                for (const c of cells) {
                    const td = document.createElement("td");
                    td.textContent = c;
                    tr.appendChild(td);
                }

                // Action cell: lock toggle + delete
                const tdAct = document.createElement("td");
                tdAct.style.whiteSpace = "nowrap";

                const lockBtn = document.createElement("button");
                lockBtn.classList.add("mce-btn", "mce-btn-lock");
                lockBtn.textContent = m.is_locked ? "🔓 Unlock" : "🔒 Lock";
                lockBtn.title = m.is_locked ? "Unlock this map" : "Lock this map";
                lockBtn.addEventListener("click", async () => {
                    m.is_locked = !m.is_locked;
                    await idbPut(STORE_MAPS, m);
                    // Sync session state if loaded
                    if (sessionState[m.map_id]) {
                        sessionState[m.map_id].locked = m.is_locked;
                        if (!m.is_locked) sessionState[m.map_id].manuallyUnlocked = true;
                    }
                    popup.remove();
                    showMapsLog();
                });
                tdAct.appendChild(lockBtn);

                tdAct.appendChild(document.createTextNode(" "));

                const delBtn = document.createElement("button");
                delBtn.classList.add("mce-btn", "mce-btn-danger");
                delBtn.textContent = "🗑";
                delBtn.title = "Delete this map record";
                delBtn.style.cssText = "padding:3px 8px;font-size:0.88em;";
                delBtn.addEventListener("click", async () => {
                    await idbDelete(STORE_MAPS, m.map_id);
                    tr.remove();
                });
                tdAct.appendChild(delBtn);

                tr.appendChild(tdAct);
                tbody.appendChild(tr);
            }

            table.appendChild(tbody);
            wrapper.appendChild(table);
            popup.appendChild(wrapper);
        }

        const btnRow = document.createElement("div");
        btnRow.classList.add("mce-btn-row");

        const exportBtn = document.createElement("button");
        exportBtn.classList.add("mce-btn", "mce-btn-primary");
        exportBtn.textContent = "⬇ Export All Data";
        exportBtn.addEventListener("click", exportAllData);

        const importBtn = document.createElement("button");
        importBtn.classList.add("mce-btn");
        importBtn.textContent = "⬆ Import Data";
        importBtn.addEventListener("click", importData);

        const closeBtn = document.createElement("button");
        closeBtn.classList.add("mce-btn");
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", () => popup.remove());

        btnRow.append(exportBtn, importBtn, closeBtn);
        popup.appendChild(btnRow);
        document.body.appendChild(popup);
    }

    /**
     * Opens the Cost Estimator in "read-only from log" mode for a saved map record.
     * Since we only have the saved snapshot (no live treasureMapInfo), we reconstruct
     * a minimal object and display it in the estimator with the saved data.
     */
    function openSavedMapInEstimator(savedMap) {
        // Reconstruct a minimal treasureMapInfo-like object from the saved record.
        // We won't have live hunter data, so caught info comes from the snapshot.
        const fakeMapInfo = {
            map_id: savedMap.map_id,
            name: savedMap.name,
            map_type: savedMap.map_type,
            is_upgraded: savedMap.is_upgraded,
            is_scavenger_hunt: savedMap.is_scavenger_hunt,
            is_complete: savedMap.is_complete,
            max_hunters: savedMap.max_hunters || 5,
            goals: {
                mouse: (savedMap.goals || [])
                    .filter(g => g.model_type === "mouse")
                    .map(g => ({ unique_id: g.unique_id, model_type: "mouse", type: g.type, name: g.name })),
                item: (savedMap.goals || [])
                    .filter(g => g.model_type === "item")
                    .map(g => ({ unique_id: g.unique_id, model_type: "item", type: g.type, name: g.name })),
            },
            hunters: (savedMap.goals || [])
                .filter(g => g.caught && g.catcher)
                .reduce((acc, g) => {
                    // Build a synthetic hunters array where each catcher has the appropriate goal completed
                    let hunter = acc.find(h => h.user_id === g.catcher.user_id);
                    if (!hunter) {
                        hunter = {
                            name: g.catcher.name,
                            user_id: g.catcher.user_id,
                            completed_goal_ids: { mouse: [], item: [] },
                        };
                        acc.push(hunter);
                    }
                    hunter.completed_goal_ids[g.model_type].push(g.unique_id);
                    return acc;
                }, []),
        };

        // Force session state to load from saved map on next open.
        delete sessionState[savedMap.map_id];

        showCostEstimator(fakeMapInfo);
    }

    // #endregion

    // #region Import / Export

    async function exportAllData() {
        let mousePrices, itemPrices, maps;
        try {
            [mousePrices, itemPrices, maps] = await Promise.all([
                idbGetAll(STORE_MOUSE_PRICES),
                idbGetAll(STORE_ITEM_PRICES),
                idbGetAll(STORE_MAPS),
            ]);
        } catch (e) { alert("[MCE] Export failed: " + e); return; }

        const data = {
            _export_version: 1,
            _exported_at: new Date().toISOString(),
            mouse_prices: mousePrices,
            item_prices: itemPrices,
            maps,
        };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `mce-export-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
    }

    function importData() {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "application/json";
        input.addEventListener("change", async () => {
            const file = input.files[0];
            if (!file) return;
            let data;
            try { data = JSON.parse(await file.text()); }
            catch { alert("[MCE] Invalid JSON file."); return; }

            if (!data._export_version) {
                alert("[MCE] This file doesn't look like a valid MCE export.");
                return;
            }
            let imported = 0;
            try {
                for (const r of (data.mouse_prices || [])) { await idbPut(STORE_MOUSE_PRICES, r); imported++; }
                for (const r of (data.item_prices || [])) { await idbPut(STORE_ITEM_PRICES, r); imported++; }
                for (const r of (data.maps || [])) { await idbPut(STORE_MAPS, r); imported++; }
                alert(`[MCE] Import complete. ${imported} records imported/updated.`);
            } catch (e) { alert("[MCE] Import error: " + e); }
        });
        input.click();
    }

    // #endregion

    // #region Cost Estimator popup

    async function showCostEstimator(treasureMapInfo) {
        document.getElementById("mce-popup")?.remove();

        const mapId = String(treasureMapInfo.map_id);
        const isUpgraded = !!treasureMapInfo.is_upgraded;
        const goals = buildGoalList(treasureMapInfo);
        const complete = isMapComplete(treasureMapInfo, goals);
        const caughtCount = goals.filter(g => g.caught).length;

        // ── Load or initialise session state ────────────────────────────────
        if (!sessionState[mapId]) {
            sessionState[mapId] = {
                loaded: false,
                prices: {},
                mapCost: 0,
                dustCost: 0,
                miscCost: 0,
                slotPrices: [],
                samePriceSlots: false,
                unifiedSlotPrice: 0,
                locked: false,
                manuallyUnlocked: false,
            };
        }
        const ss = sessionState[mapId];

        if (!ss.loaded) {
            let savedMap = null;
            try { savedMap = await idbGet(STORE_MAPS, mapId); } catch { }

            if (savedMap) {
                ss.mapCost = savedMap.map_cost || 0;
                ss.dustCost = savedMap.dust_cost || 0;
                ss.miscCost = savedMap.misc_cost || 0;
                ss.slotPrices = savedMap.slot_prices || [];
                ss.samePriceSlots = savedMap.same_price_slots || false;
                ss.unifiedSlotPrice = savedMap.unified_slot_price || 0;
                ss.locked = savedMap.is_locked || false;
                for (const g of (savedMap.goals || [])) {
                    ss.prices[`${g.model_type}_${g.unique_id}`] = g.price || 0;
                }

                // Auto-save if goal state changed since last save
                if (goalStateChanged(savedMap, goals)) {
                    if (isDebug) console.log("[MCE] Goal state changed, auto-saving.");
                    await saveMap(mapId, treasureMapInfo, goals, ss);
                }
            } else {
                // First open — auto-fetch from prices DB
                for (const g of goals) {
                    const key = `${g.model_type}_${g.unique_id}`;
                    const store = priceStoreName(g.model_type);
                    const p = await getLatestPrice(store, g.unique_id);
                    ss.prices[key] = p || 0;
                }
                // Initialise slot prices array
                const slotCount = Math.max(0, (treasureMapInfo.max_hunters || 5) - 1);
                ss.slotPrices = new Array(slotCount).fill(0);
                ss.samePriceSlots = true;
            }
            ss.loaded = true;
        }

        // Ensure slotPrices array is the right length (map_hunters may have changed)
        const slotCount = Math.max(0, (treasureMapInfo.max_hunters || 5) - 1);
        while (ss.slotPrices.length < slotCount) ss.slotPrices.push(0);
        ss.slotPrices = ss.slotPrices.slice(0, slotCount);

        const isLocked = ss.locked;

        // ── Build popup ──────────────────────────────────────────────────────
        const popup = document.createElement("div");
        popup.id = "mce-popup";
        estimatorPopup = popup;

        // Title + refresh button row
        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const title = document.createElement("h2");
        title.textContent = "Map Cost Estimator";
        titleRow.appendChild(title);
        hd_utils.dragElement(popup, title);

        const refreshBtn = document.createElement("button");
        refreshBtn.classList.add("mce-btn", "mce-btn-refresh");
        refreshBtn.textContent = "↻ Refresh";
        refreshBtn.title = "Reload this popup with the latest data";
        refreshBtn.addEventListener("click", async () => {
            const dirty = await hasUnsavedChanges(mapId);
            if (dirty) {
                const confirmed = await showConfirm(
                    "You have unsaved changes. Are you sure you want to refresh and discard them?"
                );
                if (!confirmed) return;
            }
            // Capture current rendered position (works whether dragged or not)
            const rect = popup.getBoundingClientRect();
            const savedTop = rect.top + "px";
            const savedLeft = rect.left + "px";
            delete sessionState[mapId];
            popup.remove();
            estimatorPopup = null;
            await showCostEstimator(treasureMapInfo);
            const newPopup = document.getElementById("mce-popup");
            if (newPopup) {
                newPopup.style.top = savedTop;
                newPopup.style.left = savedLeft;
                newPopup.style.transform = "none";
            }
        });
        titleRow.appendChild(refreshBtn);

        popup.appendChild(titleRow);

        // Subtitle
        const subtitle = document.createElement("div");
        subtitle.classList.add("mce-subtitle");
        subtitle.textContent = treasureMapInfo.name || treasureMapInfo.map_type;

        const mapTypeLabel = (treasureMapInfo.goals.item.length > 0) ? "Item" : "Mouse";
        const typeBadge = document.createElement("span");
        typeBadge.classList.add("mce-badge", mapTypeLabel === "Mouse" ? "mce-badge-mouse" : "mce-badge-item");
        typeBadge.textContent = mapTypeLabel;
        subtitle.appendChild(typeBadge);

        if (isUpgraded) {
            const upgBadge = document.createElement("span");
            upgBadge.classList.add("mce-badge", "mce-badge-upgraded");
            upgBadge.textContent = "Upgraded";
            subtitle.appendChild(upgBadge);
        }
        if (isLocked) {
            const lockBadge = document.createElement("span");
            lockBadge.classList.add("mce-badge", "mce-badge-locked");
            lockBadge.textContent = "🔒 Locked";
            subtitle.appendChild(lockBadge);
        }
        popup.appendChild(subtitle);

        // ── Overhead costs ───────────────────────────────────────────────────
        const overheadTitle = document.createElement("div");
        overheadTitle.classList.add("mce-section-title");
        overheadTitle.textContent = "Overhead Costs (SB+)";
        popup.appendChild(overheadTitle);

        const overheadRow = document.createElement("div");
        overheadRow.classList.add("mce-overhead-row");

        function makeOverheadInput(labelText, id, value) {
            const lbl = document.createElement("label");
            lbl.textContent = labelText;
            const inp = document.createElement("input");
            inp.type = "number";
            inp.min = "0";
            inp.id = id;
            inp.value = value;
            inp.disabled = isLocked;
            lbl.appendChild(inp);
            return { lbl, inp };
        }

        const { lbl: mapCostLbl, inp: mapCostInput } = makeOverheadInput("Map purchase price:", "mce-input-mapcost", ss.mapCost);
        overheadRow.appendChild(mapCostLbl);

        let dustCostInput = null;
        if (isUpgraded) {
            const { lbl, inp } = makeOverheadInput("Rare Map Dust cost:", "mce-input-dustcost", ss.dustCost);
            dustCostInput = inp;
            overheadRow.appendChild(lbl);
        }

        const { lbl: miscCostLbl, inp: miscCostInput } = makeOverheadInput("Miscellaneous:", "mce-input-misccost", ss.miscCost);
        overheadRow.appendChild(miscCostLbl);

        popup.appendChild(overheadRow);

        // ── Goals table ──────────────────────────────────────────────────────
        const goalsTitle = document.createElement("div");
        goalsTitle.classList.add("mce-section-title");
        goalsTitle.id = "mce-goals-title";
        goalsTitle.textContent = `Goals (${caughtCount} / ${goals.length})`;
        popup.appendChild(goalsTitle);

        const tableWrapper = document.createElement("div");
        tableWrapper.classList.add("mce-table-wrapper");

        const table = document.createElement("table");
        table.classList.add("mce-table");

        const thead = document.createElement("thead");
        const headRow = document.createElement("tr");
        for (const h of ["Goal Name", "Caught By", "Price (SB+)"]) {
            const th = document.createElement("th");
            th.textContent = h;
            headRow.appendChild(th);
        }
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement("tbody");
        for (const goal of goals) {
            const key = `${goal.model_type}_${goal.unique_id}`;
            const tr = document.createElement("tr");
            tr.classList.add(goal.caught ? "mce-row-caught" : "mce-row-pending");

            const tdName = document.createElement("td");
            const nameBtn = document.createElement("button");
            nameBtn.textContent = goal.name;
            nameBtn.style.cssText = "background:none;border:none;padding:0;color:inherit;font-family:inherit;font-size:inherit;cursor:pointer;text-decoration:underline dotted;text-align:left;";
            nameBtn.title = "Click to view price history";
            nameBtn.addEventListener("click", () => showPriceHistory(goal));
            tdName.appendChild(nameBtn);
            tr.appendChild(tdName);

            const tdHunter = document.createElement("td");
            tdHunter.classList.add("mce-td-hunter");
            if (goal.catcher) {
                const a = document.createElement("a");
                a.href = `https://www.mousehuntgame.com/profile.php?id=${goal.catcher.user_id}`;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                a.textContent = goal.catcher.name;
                tdHunter.appendChild(a);
            } else {
                tdHunter.textContent = "—";
            }
            tr.appendChild(tdHunter);

            const tdPrice = document.createElement("td");
            const priceInput = document.createElement("input");
            priceInput.type = "number";
            priceInput.min = "0";
            priceInput.value = ss.prices[key] || 0;
            priceInput.disabled = isLocked;
            priceInput.dataset.key = key;
            priceInput.dataset.uniqueId = goal.unique_id;
            priceInput.dataset.modelType = goal.model_type;
            priceInput.dataset.name = goal.name;
            priceInput.addEventListener("input", () => {
                ss.prices[key] = Number(priceInput.value) || 0;
                updateTotal();
            });
            tdPrice.appendChild(priceInput);
            tr.appendChild(tdPrice);

            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrapper.appendChild(table);
        popup.appendChild(tableWrapper);

        // ── Total bar ────────────────────────────────────────────────────────
        const totalBar = document.createElement("div");
        totalBar.classList.add("mce-total-bar");
        const totalLabel = document.createElement("span");
        totalLabel.classList.add("mce-total-label");
        totalLabel.textContent = "Total Estimated Cost:";
        const totalValue = document.createElement("span");
        totalValue.classList.add("mce-total-value");
        totalValue.id = "mce-total-value";
        totalBar.append(totalLabel, totalValue);
        popup.appendChild(totalBar);

        // ── Slot pricing section ─────────────────────────────────────────────
        const slotSection = document.createElement("div");
        slotSection.classList.add("mce-slot-section");

        // Title row: label on left, checkbox on right
        const slotTitleRow = document.createElement("div");
        slotTitleRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #d4b483;padding-bottom:2px;margin:10px 0 5px 0;";

        const slotTitle = document.createElement("div");
        slotTitle.style.cssText = "font-size:0.95em;font-weight:bold;color:#5a3200;";
        slotTitle.textContent = `Slot Prices (${slotCount} slot${slotCount !== 1 ? "s" : ""})`;
        slotTitleRow.appendChild(slotTitle);

        const checkLabel = document.createElement("label");
        checkLabel.style.cssText = "display:flex;align-items:center;gap:5px;font-size:0.88em;color:#5a3200;cursor:pointer;user-select:none;font-weight:normal;";
        const samePriceCheckbox = document.createElement("input");
        samePriceCheckbox.type = "checkbox";
        samePriceCheckbox.checked = ss.samePriceSlots;
        samePriceCheckbox.disabled = isLocked;
        checkLabel.appendChild(samePriceCheckbox);
        checkLabel.appendChild(document.createTextNode("Same price slots"));
        slotTitleRow.appendChild(checkLabel);

        slotSection.appendChild(slotTitleRow);

        // Individual slots row (shown when checkbox is unchecked)
        const slotRow = document.createElement("div");
        slotRow.classList.add("mce-slot-row");
        slotRow.style.display = ss.samePriceSlots ? "none" : "";

        const slotInputs = [];
        for (let i = 0; i < slotCount; i++) {
            const lbl = document.createElement("label");
            lbl.textContent = `Slot ${i + 1}:`;
            const inp = document.createElement("input");
            inp.type = "number";
            inp.min = "0";
            inp.value = ss.slotPrices[i] || 0;
            inp.disabled = isLocked;
            inp.addEventListener("input", () => {
                ss.slotPrices[i] = Number(inp.value) || 0;
                updateProfitLoss();
            });
            lbl.appendChild(inp);
            slotRow.appendChild(lbl);
            slotInputs.push(inp);
        }
        slotSection.appendChild(slotRow);

        // Unified slot row (shown when checkbox is checked)
        const unifiedRow = document.createElement("div");
        unifiedRow.classList.add("mce-slot-row");
        unifiedRow.style.display = ss.samePriceSlots ? "" : "none";

        const unifiedLbl = document.createElement("label");
        unifiedLbl.textContent = "Slot Price:";
        const unifiedInp = document.createElement("input");
        unifiedInp.type = "number";
        unifiedInp.min = "0";
        unifiedInp.value = ss.unifiedSlotPrice || 0;
        unifiedInp.disabled = isLocked;
        unifiedInp.addEventListener("input", () => {
            ss.unifiedSlotPrice = Number(unifiedInp.value) || 0;
            updateProfitLoss();
        });
        unifiedLbl.appendChild(unifiedInp);
        unifiedRow.appendChild(unifiedLbl);
        slotSection.appendChild(unifiedRow);

        // Toggle between modes on checkbox change
        samePriceCheckbox.addEventListener("change", () => {
            ss.samePriceSlots = samePriceCheckbox.checked;
            slotRow.style.display = samePriceCheckbox.checked ? "none" : "";
            unifiedRow.style.display = samePriceCheckbox.checked ? "" : "none";
            updateProfitLoss();
        });

        // Profit / Loss bar
        const profitBar = document.createElement("div");
        profitBar.classList.add("mce-profit-bar");
        profitBar.style.marginTop = "8px";
        const profitLabel = document.createElement("span");
        profitLabel.classList.add("mce-profit-label");
        profitLabel.textContent = "Profit / Loss:";
        const profitValue = document.createElement("span");
        profitValue.classList.add("mce-profit-value");
        profitValue.id = "mce-profit-value";
        profitBar.append(profitLabel, profitValue);
        slotSection.appendChild(profitBar);

        popup.appendChild(slotSection);

        // ── Overhead input listeners ─────────────────────────────────────────
        mapCostInput.addEventListener("input", () => {
            ss.mapCost = Number(mapCostInput.value) || 0;
            updateTotal();
        });
        if (dustCostInput) {
            dustCostInput.addEventListener("input", () => {
                ss.dustCost = Number(dustCostInput.value) || 0;
                updateTotal();
            });
        }
        miscCostInput.addEventListener("input", () => {
            ss.miscCost = Number(miscCostInput.value) || 0;
            updateTotal();
        });

        function getTotal() {
            const goalSum = Object.values(ss.prices).reduce((a, b) => a + (b || 0), 0);
            return (ss.mapCost || 0) + (ss.dustCost || 0) + (ss.miscCost || 0) + goalSum;
        }

        function getSlotIncome() {
            if (ss.samePriceSlots) {
                return (ss.unifiedSlotPrice || 0) * slotCount;
            }
            return (ss.slotPrices || []).reduce((a, b) => a + (b || 0), 0);
        }

        function updateTotal() {
            totalValue.textContent = `${getTotal().toLocaleString()} SB+`;
            updateProfitLoss();
        }

        function updateProfitLoss() {
            const pl = getSlotIncome() - getTotal();
            profitValue.textContent = (pl >= 0 ? "+" : "") + pl.toLocaleString() + " SB+";
            profitBar.classList.toggle("mce-loss", pl < 0);
        }

        updateTotal();

        // ── Button row ───────────────────────────────────────────────────────
        const btnRow = document.createElement("div");
        btnRow.classList.add("mce-btn-row");

        // Update Prices (hidden when locked)
        const updatePricesBtn = document.createElement("button");
        updatePricesBtn.classList.add("mce-btn");
        updatePricesBtn.textContent = "Update Prices";
        updatePricesBtn.title = "Save current prices to the prices database";
        updatePricesBtn.style.display = isLocked ? "none" : "";
        updatePricesBtn.addEventListener("click", async () => {
            updatePricesBtn.disabled = true;
            updatePricesBtn.textContent = "Saving…";
            const inputs = popup.querySelectorAll("input[data-key]");
            for (const inp of inputs) {
                await savePrice(
                    priceStoreName(inp.dataset.modelType),
                    Number(inp.dataset.uniqueId),
                    inp.dataset.name,
                    Number(inp.value) || 0
                );
            }
            updatePricesBtn.textContent = "✔ Prices Updated";
            setTimeout(() => {
                updatePricesBtn.disabled = false;
                updatePricesBtn.textContent = "Update Prices";
            }, 1800);
        });

        // Save Map (hidden when locked)
        const saveMapBtn = document.createElement("button");
        saveMapBtn.classList.add("mce-btn", "mce-btn-primary");
        saveMapBtn.textContent = "Save Map";
        saveMapBtn.title = "Save this map and its costs to the maps log";
        saveMapBtn.style.display = isLocked ? "none" : "";
        saveMapBtn.addEventListener("click", async () => {
            await saveMap(mapId, treasureMapInfo, goals, ss);
            saveMapBtn.textContent = "✔ Map Saved";
            setTimeout(() => { saveMapBtn.textContent = "Save Map"; }, 1800);
        });

        // Lock / Unlock toggle button
        const lockToggleBtn = document.createElement("button");
        lockToggleBtn.classList.add("mce-btn", "mce-btn-lock");
        lockToggleBtn.textContent = isLocked ? "🔓 Unlock Map" : "🔒 Lock Map";
        lockToggleBtn.title = isLocked
            ? "Unlock this map to edit prices and costs"
            : "Lock this map to prevent accidental edits";
        lockToggleBtn.addEventListener("click", async () => {
            ss.locked = !ss.locked;
            if (!ss.locked) ss.manuallyUnlocked = true;

            // Persist the new lock state immediately
            let savedMap;
            try { savedMap = await idbGet(STORE_MAPS, mapId); } catch { savedMap = null; }
            if (savedMap) {
                savedMap.is_locked = ss.locked;
                await idbPut(STORE_MAPS, savedMap);
            }

            // Capture position before rebuild
            const rect = popup.getBoundingClientRect();
            const savedTop = rect.top + "px";
            const savedLeft = rect.left + "px";

            popup.remove();
            estimatorPopup = null;
            await showCostEstimator(treasureMapInfo);
            const newPopup = document.getElementById("mce-popup");
            if (newPopup) {
                newPopup.style.top = savedTop;
                newPopup.style.left = savedLeft;
                newPopup.style.transform = "none";
            }
        });

        // Maps Log
        const logBtn = document.createElement("button");
        logBtn.classList.add("mce-btn");
        logBtn.textContent = "Maps Log";
        logBtn.addEventListener("click", showMapsLog);

        // Close
        const closeBtn = document.createElement("button");
        closeBtn.classList.add("mce-btn", "mce-btn-danger");
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", async () => {
            const dirty = await hasUnsavedChanges(mapId);
            if (dirty) {
                const confirmed = await showConfirm(
                    "You have unsaved changes on this map. Are you sure you want to close without saving?"
                );
                if (!confirmed) return;
            }
            popup.remove();
            estimatorPopup = null;
        });

        btnRow.append(updatePricesBtn, saveMapBtn, lockToggleBtn, logBtn, closeBtn);
        popup.appendChild(btnRow);
        document.body.appendChild(popup);
    }

    // #endregion

    // #region Price history popup

    async function showPriceHistory(goal) {
        // Single-instance: reuse existing popup position if open
        const existingPopup = document.getElementById("mce-history-popup");
        let savedTop = null;
        let savedLeft = null;
        if (existingPopup) {
            savedTop = existingPopup.style.top || null;
            savedLeft = existingPopup.style.left || null;
            // Destroy any existing Chart.js instance to free canvas
            if (existingPopup._chartInstance) {
                existingPopup._chartInstance.destroy();
                existingPopup._chartInstance = null;
            }
            existingPopup.remove();
        }
        historyPopup = null;

        const storeName = priceStoreName(goal.model_type);
        let record;
        try { record = await idbGet(storeName, goal.unique_id); } catch { record = null; }
        const entries = record?.entries
            ? [...record.entries].sort((a, b) => new Date(b.date) - new Date(a.date))
            : [];

        const popup = document.createElement("div");
        popup.id = "mce-history-popup";
        historyPopup = popup;

        // Restore position from previous open if available
        if (savedTop) { popup.style.top = savedTop; }
        if (savedLeft) { popup.style.left = savedLeft; popup.style.transform = "none"; }

        // ── Title row ────────────────────────────────────────────────────────
        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const titleEl = document.createElement("h3");
        titleEl.textContent = "Price History";
        titleRow.appendChild(titleEl);
        hd_utils.dragElement(popup, titleEl);

        const refreshHistBtn = document.createElement("button");
        refreshHistBtn.classList.add("mce-btn", "mce-btn-refresh");
        refreshHistBtn.textContent = "↻ Refresh";
        refreshHistBtn.title = "Reload price history";
        refreshHistBtn.addEventListener("click", () => {
            const rect = popup.getBoundingClientRect();
            const curTop = rect.top + "px";
            const curLeft = rect.left + "px";
            showPriceHistory(goal).then(() => {
                const newPopup = document.getElementById("mce-history-popup");
                if (newPopup) {
                    newPopup.style.top = curTop;
                    newPopup.style.left = curLeft;
                    newPopup.style.transform = "none";
                }
            });
        });
        titleRow.appendChild(refreshHistBtn);
        popup.appendChild(titleRow);

        // ── Goal meta ────────────────────────────────────────────────────────
        const meta = document.createElement("div");
        meta.classList.add("mce-hist-meta");
        meta.innerHTML =
            `<span><strong>Name:</strong> ${goal.name}</span>` +
            `<span><strong>ID:</strong> ${goal.unique_id}</span>` +
            `<span><strong>Type:</strong> ${goal.model_type.charAt(0).toUpperCase() + goal.model_type.slice(1)}</span>` +
            `<span><strong>Entries:</strong> ${entries.length}</span>`;
        popup.appendChild(meta);

        if (entries.length === 0) {
            const empty = document.createElement("div");
            empty.classList.add("mce-hist-empty");
            empty.textContent = "No price history recorded yet for this goal.";
            popup.appendChild(empty);
        } else {
            // ── Collapsible table (collapsed by default) ─────────────────────
            const toggleRow = document.createElement("div");
            toggleRow.classList.add("mce-hist-toggle");
            const toggleLabel = document.createElement("span");
            toggleLabel.textContent = "▶ Price Entries";
            toggleRow.appendChild(toggleLabel);
            popup.appendChild(toggleRow);

            const tableWrapper = document.createElement("div");
            tableWrapper.classList.add("mce-hist-table-wrapper");
            tableWrapper.style.display = "none"; // collapsed by default

            toggleRow.addEventListener("click", () => {
                const isOpen = tableWrapper.style.display !== "none";
                tableWrapper.style.display = isOpen ? "none" : "";
                toggleLabel.textContent = (isOpen ? "▶" : "▼") + " Price Entries";
            });

            const table = document.createElement("table");
            table.classList.add("mce-table");
            table.innerHTML = `<thead><tr><th>Date &amp; Time</th><th>Price (SB+)</th><th></th></tr></thead>`;
            const tbody = document.createElement("tbody");

            const renderTableRows = (currentEntries) => {
                tbody.innerHTML = "";
                const sorted = [...currentEntries].sort((a, b) => new Date(b.date) - new Date(a.date));
                for (const entry of sorted) {
                    const tr = document.createElement("tr");

                    const tdDate = document.createElement("td");
                    tdDate.textContent = new Date(entry.date).toLocaleString();
                    tr.appendChild(tdDate);

                    const tdPrice = document.createElement("td");
                    tdPrice.textContent = entry.price;
                    tr.appendChild(tdPrice);

                    const tdDel = document.createElement("td");
                    const delBtn = document.createElement("button");
                    delBtn.classList.add("mce-btn", "mce-btn-danger");
                    delBtn.textContent = "🗑";
                    delBtn.title = "Delete this price entry";
                    delBtn.addEventListener("click", async () => {
                        let rec;
                        try { rec = await idbGet(storeName, goal.unique_id); } catch { rec = null; }
                        if (!rec) return;
                        rec.entries = rec.entries.filter(e => e.date !== entry.date || e.price !== entry.price);
                        await idbPut(storeName, rec);
                        // Re-render table and chart with updated entries
                        renderTableRows(rec.entries);
                        renderChart(rec.entries);
                        // Update entry count in meta
                        meta.querySelector("span:last-child").innerHTML =
                            `<strong>Entries:</strong> ${rec.entries.length}`;
                    });
                    tdDel.appendChild(delBtn);
                    tr.appendChild(tdDel);

                    tbody.appendChild(tr);
                }
            };

            renderTableRows(entries);
            table.appendChild(tbody);
            tableWrapper.appendChild(table);
            popup.appendChild(tableWrapper);

            // ── Chart ────────────────────────────────────────────────────────
            const chartWrapper = document.createElement("div");
            chartWrapper.classList.add("mce-hist-chart-wrapper");

            const canvas = document.createElement("canvas");
            chartWrapper.appendChild(canvas);
            popup.appendChild(chartWrapper);

            let chartInstance = null;

            const renderChart = (currentEntries) => {
                // Sort oldest-first for the chart (left = oldest, right = newest)
                const sorted = [...currentEntries].sort((a, b) => new Date(a.date) - new Date(b.date));
                const labels = sorted.map(e => new Date(e.date).toLocaleDateString());
                const data = sorted.map(e => e.price);

                if (chartInstance) chartInstance.destroy();

                chartInstance = new window.Chart(canvas, {
                    type: "line",
                    data: {
                        labels,
                        datasets: [{
                            label: "Price (SB+)",
                            data,
                            borderColor: "#b8860b",
                            backgroundColor: "rgba(184,134,11,0.12)",
                            pointBackgroundColor: "#b8860b",
                            pointRadius: 4,
                            pointHoverRadius: 6,
                            tension: 0.3,
                            fill: true,
                        }],
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: {
                            legend: { display: false },
                            tooltip: {
                                callbacks: {
                                    title: (items) => {
                                        // Show full date + time in tooltip
                                        const idx = items[0].dataIndex;
                                        return new Date(sorted[idx].date).toLocaleString();
                                    },
                                    label: (item) => ` ${item.raw} SB+`,
                                },
                            },
                        },
                        scales: {
                            x: {
                                ticks: { font: { family: "Georgia, serif", size: 10 }, maxRotation: 45 },
                                grid: { color: "rgba(180,140,60,0.15)" },
                            },
                            y: {
                                ticks: { font: { family: "Georgia, serif", size: 10 }, precision: 0 },
                                grid: { color: "rgba(180,140,60,0.15)" },
                                beginAtZero: false,
                            },
                        },
                    },
                });

                popup._chartInstance = chartInstance;
            };

            renderChart(entries);
        }

        // ── Footer button row ────────────────────────────────────────────────
        const btnRow = document.createElement("div");
        btnRow.classList.add("mce-btn-row");

        const closeBtn = document.createElement("button");
        closeBtn.classList.add("mce-btn", "mce-btn-danger");
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", () => {
            if (popup._chartInstance) popup._chartInstance.destroy();
            popup.remove();
            historyPopup = null;
        });
        btnRow.appendChild(closeBtn);
        popup.appendChild(btnRow);

        document.body.appendChild(popup);
    }

    // #endregion

    // #region Game event listeners & button injection

    function showButton(treasureMapInfo) {
        const mapId = String(treasureMapInfo.map_id);
        if (buttonShowingForMapID === mapId) return;
        buttonShowingForMapID = mapId;
        cachedMaps[mapId] = treasureMapInfo;

        document.getElementById("map-cost-estimator-button")?.remove();

        const target = document.querySelector(".treasureMapPopup .suffix");
        if (!target) return;

        const button = document.createElement("button");
        button.id = "map-cost-estimator-button";
        button.innerText = "Cost Estimator";
        button.classList.add("button");
        button.addEventListener("click", () => showCostEstimator(treasureMapInfo));
        target.prepend(button);
    }

    function Initialize() {
        if (isDebug) console.log("[MCE] Initializing.");
        initDatabase().catch(e => console.error("[MCE] DB init failed:", e));

        eventRegistry.addEventListener("ajax_response", (event) => {
            if (event.treasure_map) {
                setTimeout(() => {
                    if (document.getElementsByClassName("treasureMapView").length > 0) {
                        showButton(event.treasure_map);
                    }
                }, 250);
            } else if (event.board_page && event.board_page.board_type === "map") {
                const mid = String(event.board_page.owner_unique_id);
                setTimeout(() => {
                    if (document.getElementsByClassName("treasureMapView").length > 0 && cachedMaps[mid]) {
                        showButton(cachedMaps[mid]);
                    }
                }, 300);
            }
        });

        eventRegistry.addEventListener("js_dialog_show", () => {
            setTimeout(() => {
                if (!buttonShowingForMapID && document.getElementsByClassName("treasureMapView").length > 0) {
                    const mapButton = document.querySelector(".hunterInfoView-treasureMaps-left-currentMap-image");
                    if (!mapButton) return;
                    const onclick = mapButton.getAttribute("onclick") || "";
                    const split = onclick.split("(");
                    if (split.length < 2) return;
                    const mapId = split[1].split(")")[0];
                    if (cachedMaps[mapId]) showButton(cachedMaps[mapId]);
                }
            }, 320);
        });

        eventRegistry.addEventListener("js_dialog_hide", () => {
            if (buttonShowingForMapID && document.getElementsByClassName("treasureMapView").length === 0) {
                buttonShowingForMapID = null;
            }
        });
    }

    Initialize();

    // #endregion

})();