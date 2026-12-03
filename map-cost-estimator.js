// ==UserScript==
// @name         MH - Map Cost Estimator
// @version      1.6.0
// @description  Helps maptains estimate and track map costs based on snipe prices set by the user
// @author       hannadDev
// @namespace    https://greasyfork.org/en/users/1238393-hannaddev
// @match        https://www.mousehuntgame.com/*
// @icon         https://cdn-icons-png.freepik.com/512/2144/2144838.png
// @require      https://cdn.jsdelivr.net/npm/mh-assets@1.2.9/scripts/utils.js
// @require      https://cdn.jsdelivr.net/npm/mousehunt-utils@1.10.5/mousehunt-utils.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js
// @license      MIT
// ==/UserScript==

(function () {
    "use strict";

    // #region Variables

    const isDebug = false;

    const IDB_NAME = "mh-map-cost-estimator";
    const IDB_VERSION = 3;
    const STORE_MOUSE_PRICES = "mouse_prices";
    const STORE_ITEM_PRICES = "item_prices";
    const STORE_MAPS = "maps";
    const STORE_OTHER_PRICES = "other_prices";      // RMD and future misc items; key: string id
    const STORE_MAP_TYPE_PRICES = "map_type_prices";   // map purchase price history; key: map_type
    const STORE_GOAL_GROUPS = "goal_groups";        // group templates; key: group_id

    const RMD_KEY = "rare_map_dust";

    const cachedMaps = {};

    let buttonShowingForMapID = null;
    let estimatorPopup = null;
    let historyPopup = null;
    let breakdownPopup = null;
    let groupManagementPopup = null;

    const sessionState = {};

    let database = null;

    // #endregion

    // #region Stylesheets

    hd_utils.addStyleElement("https://cdn.jsdelivr.net/npm/mh-assets@1.2.9/stylesheets/main.css");
    hd_utils.addStyleElement("https://cdn.jsdelivr.net/npm/mh-assets@1.2.9/stylesheets/map-cost-estimator.css");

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
                if (!db.objectStoreNames.contains(STORE_OTHER_PRICES))
                    db.createObjectStore(STORE_OTHER_PRICES, { keyPath: "id" });
                if (!db.objectStoreNames.contains(STORE_MAP_TYPE_PRICES))
                    db.createObjectStore(STORE_MAP_TYPE_PRICES, { keyPath: "map_type" });
                if (!db.objectStoreNames.contains(STORE_GOAL_GROUPS))
                    db.createObjectStore(STORE_GOAL_GROUPS, { keyPath: "group_id" });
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

    // #region Other prices helpers (RMD, etc.) and map type price helpers

    /** Get latest price from other_prices store by string id, or null. */
    async function getLatestOtherPrice(id) {
        try {
            const record = await idbGet(STORE_OTHER_PRICES, id);
            if (!record || !record.entries || record.entries.length === 0) return null;
            const sorted = [...record.entries].sort((a, b) => new Date(b.date) - new Date(a.date));
            return sorted[0].price;
        } catch { return null; }
    }

    /** Save a price entry to other_prices, skipping duplicates. */
    async function saveOtherPrice(id, name, price) {
        let record;
        try { record = await idbGet(STORE_OTHER_PRICES, id); } catch { record = null; }
        if (!record) record = { id, name, entries: [] };
        if (record.entries.length > 0) {
            const sorted = [...record.entries].sort((a, b) => new Date(b.date) - new Date(a.date));
            if (sorted[0].price === price) return;
        }
        record.entries.push({ price, date: new Date().toISOString() });
        await idbPut(STORE_OTHER_PRICES, record);
    }

    /** Get latest price from map_type_prices store by map_type, or null. */
    async function getLatestMapTypePrice(mapType) {
        try {
            const record = await idbGet(STORE_MAP_TYPE_PRICES, mapType);
            if (!record || !record.entries || record.entries.length === 0) return null;
            const sorted = [...record.entries].sort((a, b) => new Date(b.date) - new Date(a.date));
            return sorted[0].price;
        } catch { return null; }
    }

    /** Save a price entry to map_type_prices, skipping duplicates. */
    async function saveMapTypePrice(mapType, price) {
        let record;
        try { record = await idbGet(STORE_MAP_TYPE_PRICES, mapType); } catch { record = null; }
        if (!record) record = { map_type: mapType, entries: [] };
        if (record.entries.length > 0) {
            const sorted = [...record.entries].sort((a, b) => new Date(b.date) - new Date(a.date));
            if (sorted[0].price === price) return;
        }
        record.entries.push({ price, date: new Date().toISOString() });
        await idbPut(STORE_MAP_TYPE_PRICES, record);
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
            goals.push({
                unique_id: g.unique_id,
                type: g.type,
                name: g.name,
                model_type: "mouse",
                caught: !!catcher,
                catcher,
                isCompleted: !!catcher,
            });
        }
        for (const g of (treasureMapInfo.goals.item || [])) {
            const catcher = completed.item[g.unique_id] || null;
            goals.push({
                unique_id: g.unique_id,
                type: g.type,
                name: g.name,
                model_type: "item",
                caught: !!catcher,
                catcher,
                isCompleted: !!catcher,
            });
        }
        return goals;
    }

    function isMapComplete(treasureMapInfo, goals) {
        if (treasureMapInfo.is_complete) return true;
        if (treasureMapInfo.is_scavenger_hunt) return false;
        const totalGoals = goals.length;
        const caughtGoals = goals.filter(g => g.caught).length;
        return totalGoals > 0 && caughtGoals === totalGoals;
    }

    function priceStoreName(modelType) {
        return modelType === "mouse" ? STORE_MOUSE_PRICES : STORE_ITEM_PRICES;
    }

    // #endregion

    // #region Group helpers

    /** Generate a unique group ID */
    function generateGroupId() {
        return `group_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    /** Get all group templates from the database */
    async function getAllGroups() {
        try {
            return await idbGetAll(STORE_GOAL_GROUPS);
        } catch {
            return [];
        }
    }

    /** Save a group template */
    async function saveGroup(group) {
        await idbPut(STORE_GOAL_GROUPS, group);
    }

    /** Delete a group template */
    async function deleteGroup(groupId) {
        await idbDelete(STORE_GOAL_GROUPS, groupId);
    }

    /** 
     * Detect which known groups match goals in the current map.
     * Returns array of { group, matchingGoals[] }
     */
    async function detectGroupsInMap(goals) {
        const allGroups = await getAllGroups();
        const detected = [];
        
        for (const group of allGroups) {
            const matchingGoals = goals.filter(g => 
                g.model_type === "mouse" && group.mice.includes(g.name)
            );
            
            if (matchingGoals.length > 0) {
                detected.push({
                    group,
                    matchingGoals,
                    allPresent: matchingGoals.length === group.mice.length
                });
            }
        }
        
        return detected;
    }

    // #endregion

    // #region Map saving & loading

    async function saveMap(mapId, treasureMapInfo, goals, ss) {
        const snapshot = {
            map_id: mapId,
            name: treasureMapInfo.name || treasureMapInfo.map_type,
            map_type: treasureMapInfo.map_type,
            is_upgraded: !!treasureMapInfo.is_upgraded,
            is_scavenger_hunt: !!treasureMapInfo.is_scavenger_hunt,
            is_complete: isMapComplete(treasureMapInfo, goals),
            max_hunters: treasureMapInfo.max_hunters || 5,
            map_cost: ss.mapCost || 0,
            dust_cost: ss.dustCost || 0,
            misc_cost: ss.miscCost || 0,
            slot_prices: [...ss.slotPrices],
            same_price_slots: ss.samePriceSlots,
            unified_slot_price: ss.unifiedSlotPrice || 0,
            saved_date: new Date().toISOString(),
            is_locked: ss.locked || false,
            goal_groups: ss.goalGroups || [],  // Applied groups for this map
            goals: goals.map(g => {
                const key = `${g.model_type}_${g.unique_id}`;
                return {
                    unique_id: g.unique_id,
                    type: g.type,
                    name: g.name,
                    model_type: g.model_type,
                    price: ss.prices[key] || 0,
                    caught: g.caught,
                    catcher: g.catcher || null,
                    invited: ss.goalStatus[key]?.invited || false,
                    paid: ss.goalStatus[key]?.paid || false,
                    reservation: ss.goalReservations[key] || "",
                    group_id: ss.goalGroupIds[key] || null,  // Which group this goal belongs to
                };
            }),
        };
        await idbPut(STORE_MAPS, snapshot);
        if (isDebug) console.log("[MCE] Map saved:", snapshot);
    }

    async function hasUnsavedChanges(mapId) {
        if (!sessionState[mapId]) return false;
        const ss = sessionState[mapId];
        let savedMap = null;
        try { savedMap = await idbGet(STORE_MAPS, mapId); } catch { }
        if (!savedMap) return true;

        if (ss.mapCost !== savedMap.map_cost) return true;
        if (ss.dustCost !== savedMap.dust_cost) return true;
        if (ss.miscCost !== savedMap.misc_cost) return true;
        if (ss.samePriceSlots !== savedMap.same_price_slots) return true;
        if (ss.unifiedSlotPrice !== savedMap.unified_slot_price) return true;
        if (JSON.stringify(ss.slotPrices) !== JSON.stringify(savedMap.slot_prices)) return true;

        const currentGoals = {};
        for (const [k, v] of Object.entries(ss.prices)) currentGoals[k] = { price: v };
        for (const [k, v] of Object.entries(ss.goalStatus)) {
            if (!currentGoals[k]) currentGoals[k] = {};
            currentGoals[k].invited = v.invited;
            currentGoals[k].paid = v.paid;
        }
        for (const [k, v] of Object.entries(ss.goalReservations)) {
            if (!currentGoals[k]) currentGoals[k] = {};
            currentGoals[k].reservation = v;
        }

        for (const sg of savedMap.goals) {
            const key = `${sg.model_type}_${sg.unique_id}`;
            const curr = currentGoals[key];
            if (!curr) continue;
            if ((curr.price || 0) !== (sg.price || 0)) return true;
            if ((curr.invited || false) !== (sg.invited || false)) return true;
            if ((curr.paid || false) !== (sg.paid || false)) return true;
            if ((curr.reservation || "") !== (sg.reservation || "")) return true;
        }

        return false;
    }

    function goalStateChanged(savedMap, liveGoals) {
        const savedCaught = new Set();
        for (const sg of savedMap.goals) {
            if (sg.caught) savedCaught.add(`${sg.model_type}_${sg.unique_id}`);
        }
        for (const lg of liveGoals) {
            const key = `${lg.model_type}_${lg.unique_id}`;
            const wasCaught = savedCaught.has(key);
            if (lg.caught !== wasCaught) return true;
        }
        return false;
    }

    // #endregion

    // #region Confirm dialog helper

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

    // #region Group Detection & Management

    /**
     * Shows a prompt when groups are detected in a new map
     */
    async function showGroupDetectionPrompt(mapId, detectedGroups, goals, treasureMapInfo) {
        document.getElementById("mce-group-detect-overlay")?.remove();
        
        const overlay = document.createElement("div");
        overlay.id = "mce-group-detect-overlay";

        const dialog = document.createElement("div");
        dialog.classList.add("mce-popup");
        dialog.style.cssText = "width:450px;max-width:90%;position:relative;";

        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");
        
        const title = document.createElement("h2");
        title.textContent = "Groups Detected";
        titleRow.appendChild(title);
        dialog.appendChild(titleRow);

        const msg = document.createElement("p");
        msg.style.cssText = "margin:0 0 14px;font-size:0.93em;";
        msg.textContent = `Found ${detectedGroups.length} known group${detectedGroups.length !== 1 ? 's' : ''} in this map. Apply them?`;
        dialog.appendChild(msg);

        const groupList = document.createElement("div");
        groupList.style.cssText = "margin-bottom:16px;max-height:200px;overflow-y:auto;";
        
        for (const { group, matchingGoals, allPresent } of detectedGroups) {
            const groupRow = document.createElement("label");
            groupRow.style.cssText = "display:flex;align-items:center;gap:8px;padding:6px;background:#fffdf5;border-left:3px solid #b8860b;margin-bottom:4px;cursor:pointer;border-radius:3px;";
            
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = true;
            checkbox.dataset.groupId = group.group_id;
            
            const text = document.createElement("span");
            text.style.fontSize = "0.93em";
            text.textContent = `${group.name} (${matchingGoals.length}/${group.mice.length} mice${allPresent ? '' : ', partial'})`;
            
            groupRow.appendChild(checkbox);
            groupRow.appendChild(text);
            groupList.appendChild(groupRow);
        }
        dialog.appendChild(groupList);

        const btnRow = document.createElement("div");
        btnRow.classList.add("mce-btn-row");

        const applyBtn = document.createElement("button");
        applyBtn.classList.add("mce-btn", "mce-btn-primary");
        applyBtn.textContent = "Apply Selected";
        applyBtn.addEventListener("click", () => {
            const selectedCheckboxes = groupList.querySelectorAll("input[type=checkbox]:checked");
            const selectedGroupIds = Array.from(selectedCheckboxes).map(cb => cb.dataset.groupId);
            
            for (const groupId of selectedGroupIds) {
                const detected = detectedGroups.find(d => d.group.group_id === groupId);
                if (detected) {
                    applyGroupToMap(mapId, detected.group, detected.matchingGoals);
                }
            }
            
            overlay.remove();
            
            // Refresh estimator to show groups
            const popup = document.getElementById("mce-popup");
            if (popup) {
                const rect = popup.getBoundingClientRect();
                popup.remove();
                estimatorPopup = null;
                showCostEstimator(treasureMapInfo).then(() => {
                    const newPopup = document.getElementById("mce-popup");
                    if (newPopup) {
                        newPopup.style.top = rect.top + "px";
                        newPopup.style.left = rect.left + "px";
                        newPopup.style.transform = "none";
                    }
                });
            }
        });

        const skipBtn = document.createElement("button");
        skipBtn.classList.add("mce-btn");
        skipBtn.textContent = "Don't Apply";
        skipBtn.addEventListener("click", () => overlay.remove());

        btnRow.append(applyBtn, skipBtn);
        dialog.appendChild(btnRow);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
    }

    /**
     * Apply a group template to the current map
     */
    function applyGroupToMap(mapId, group, matchingGoals) {
        const ss = sessionState[mapId];
        if (!ss) return;

        // Create group entry in session state
        const goalKeys = matchingGoals.map(g => `${g.model_type}_${g.unique_id}`);
        
        ss.goalGroups.push({
            group_id: group.group_id,
            name: group.name,
            price: 0,
            goals: goalKeys
        });

        // Mark each goal as belonging to this group
        for (const key of goalKeys) {
            ss.goalGroupIds[key] = group.group_id;
        }
    }

    /**
     * Show group management popup
     */
    async function showGroupManagement() {
        document.getElementById("mce-group-mgmt-popup")?.remove();

        const popup = document.createElement("div");
        popup.id = "mce-group-mgmt-popup";
        popup.classList.add("mce-popup");
        popup.style.width = "500px";
        groupManagementPopup = popup;

        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const title = document.createElement("h2");
        title.textContent = "Manage Groups";
        titleRow.appendChild(title);
        hd_utils.dragElement(popup, title);

        popup.appendChild(titleRow);

        const subtitle = document.createElement("div");
        subtitle.classList.add("mce-subtitle");
        subtitle.textContent = "Group templates for goal pricing";
        popup.appendChild(subtitle);

        // Groups list
        const groupsWrapper = document.createElement("div");
        groupsWrapper.style.cssText = "max-height:300px;overflow-y:auto;margin-bottom:12px;";
        
        const renderGroups = async () => {
            groupsWrapper.innerHTML = "";
            const groups = await getAllGroups();
            
            if (groups.length === 0) {
                const empty = document.createElement("p");
                empty.style.cssText = "text-align:center;color:#7a5c2e;padding:20px;";
                empty.textContent = "No groups created yet.";
                groupsWrapper.appendChild(empty);
            } else {
                for (const group of groups) {
                    const groupRow = document.createElement("div");
                    groupRow.classList.add("mce-group-row");
                    
                    const info = document.createElement("div");
                    info.classList.add("mce-group-info");
                    
                    const groupName = document.createElement("div");
                    groupName.classList.add("mce-group-name");
                    groupName.textContent = group.name;
                    
                    const miceList = document.createElement("div");
                    miceList.classList.add("mce-group-mice");
                    miceList.textContent = group.mice.join(", ");
                    
                    info.appendChild(groupName);
                    info.appendChild(miceList);
                    
                    const delBtn = document.createElement("button");
                    delBtn.classList.add("mce-group-delete");
                    delBtn.textContent = "Delete";
                    delBtn.addEventListener("click", async () => {
                        await deleteGroup(group.group_id);
                        renderGroups();
                    });
                    
                    groupRow.appendChild(info);
                    groupRow.appendChild(delBtn);
                    groupsWrapper.appendChild(groupRow);
                }
            }
        };
        
        await renderGroups();
        popup.appendChild(groupsWrapper);

        // Create new group section
        const createTitle = document.createElement("div");
        createTitle.classList.add("mce-section-title");
        createTitle.textContent = "Create New Group";
        popup.appendChild(createTitle);

        const nameInput = document.createElement("input");
        nameInput.type = "text";
        nameInput.placeholder = "Group name (e.g., DD Fire 750+)";
        nameInput.style.cssText = "width:100%;margin-bottom:8px;padding:6px;border:1px solid #c8a860;border-radius:3px;";
        popup.appendChild(nameInput);

        const miceInput = document.createElement("textarea");
        miceInput.placeholder = "Mouse names, one per line";
        miceInput.rows = 4;
        miceInput.style.cssText = "width:100%;margin-bottom:10px;padding:6px;border:1px solid #c8a860;border-radius:3px;font-family:'Georgia',serif;resize:vertical;";
        popup.appendChild(miceInput);

        const createBtnRow = document.createElement("div");
        createBtnRow.classList.add("mce-btn-row");
        createBtnRow.style.marginTop = "0";
        createBtnRow.style.marginBottom = "10px";
        
        const createBtn = document.createElement("button");
        createBtn.classList.add("mce-btn", "mce-btn-primary");
        createBtn.textContent = "Create Group";
        createBtn.addEventListener("click", async () => {
            const name = nameInput.value.trim();
            const miceText = miceInput.value.trim();
            
            if (!name || !miceText) {
                alert("Please enter a group name and at least one mouse.");
                return;
            }
            
            const mice = miceText.split("\n").map(m => m.trim()).filter(Boolean);
            if (mice.length === 0) {
                alert("Please enter at least one mouse name.");
                return;
            }
            
            const newGroup = {
                group_id: generateGroupId(),
                name,
                mice,
                created_date: new Date().toISOString(),
                last_used: new Date().toISOString()
            };
            
            await saveGroup(newGroup);
            nameInput.value = "";
            miceInput.value = "";
            renderGroups();
        });
        createBtnRow.appendChild(createBtn);
        popup.appendChild(createBtnRow);

        // Close button
        const btnRow = document.createElement("div");
        btnRow.classList.add("mce-btn-row");
        btnRow.style.marginTop = "8px";

        const closeBtn = document.createElement("button");
        closeBtn.classList.add("mce-btn", "mce-btn-danger");
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", () => {
            popup.remove();
            groupManagementPopup = null;
        });

        btnRow.appendChild(closeBtn);
        popup.appendChild(btnRow);

        document.body.appendChild(popup);
    }

    // #endregion

    // #region Maps log

    async function showMapsLog() {
        document.getElementById("mce-log-popup")?.remove();

        const popup = document.createElement("div");
        popup.id = "mce-log-popup";
        popup.classList.add("mce-popup");

        // Title + refresh button
        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const title = document.createElement("h2");
        title.textContent = "Maps Log";
        titleRow.appendChild(title);
        hd_utils.dragElement(popup, title);

        const allMaps = await idbGetAll(STORE_MAPS);
        allMaps.sort((a, b) => new Date(b.saved_date) - new Date(a.saved_date));

        const refreshLogBtn = document.createElement("button");
        refreshLogBtn.classList.add("mce-btn", "mce-btn-refresh");
        refreshLogBtn.textContent = "↻ Refresh";
        refreshLogBtn.title = "Reload the maps log";
        refreshLogBtn.addEventListener("click", async () => {
            const rect = popup.getBoundingClientRect();
            const savedTop = rect.top + "px";
            const savedLeft = rect.left + "px";
            popup.remove();
            await showMapsLog();
            const newPopup = document.getElementById("mce-log-popup");
            if (newPopup) {
                newPopup.style.top = savedTop;
                newPopup.style.left = savedLeft;
                newPopup.style.transform = "none";
            }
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

        const manageGroupsBtn = document.createElement("button");
        manageGroupsBtn.classList.add("mce-btn");
        manageGroupsBtn.textContent = "Manage Groups";
        manageGroupsBtn.addEventListener("click", showGroupManagement);

        const closeBtn = document.createElement("button");
        closeBtn.classList.add("mce-btn");
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", () => popup.remove());

        btnRow.append(exportBtn, importBtn, manageGroupsBtn, closeBtn);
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
        let mousePrices, itemPrices, maps, otherPrices, mapTypePrices, goalGroups;
        try {
            [mousePrices, itemPrices, maps, otherPrices, mapTypePrices, goalGroups] = await Promise.all([
                idbGetAll(STORE_MOUSE_PRICES),
                idbGetAll(STORE_ITEM_PRICES),
                idbGetAll(STORE_MAPS),
                idbGetAll(STORE_OTHER_PRICES),
                idbGetAll(STORE_MAP_TYPE_PRICES),
                idbGetAll(STORE_GOAL_GROUPS),
            ]);
        } catch (e) {
            console.error("[MCE] Export failed:", e);
            alert("Failed to read data from IndexedDB.");
            return;
        }

        const data = {
            version: 3,
            exported_at: new Date().toISOString(),
            mouse_prices: mousePrices || [],
            item_prices: itemPrices || [],
            maps: maps || [],
            other_prices: otherPrices || [],
            map_type_prices: mapTypePrices || [],
            goal_groups: goalGroups || [],
        };

        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `mh-map-cost-estimator_${new Date().toISOString().split("T")[0]}.json`;
        a.click();
        URL.revokeObjectURL(url);
    }

    function importData() {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "application/json";
        input.addEventListener("change", async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            const text = await file.text();
            let data;
            try { data = JSON.parse(text); } catch { alert("Invalid JSON file."); return; }

            if (!data.version || (data.version !== 2 && data.version !== 3)) {
                alert("Unsupported data format version.");
                return;
            }

            try {
                const promises = [];
                for (const rec of (data.mouse_prices || [])) promises.push(idbPut(STORE_MOUSE_PRICES, rec));
                for (const rec of (data.item_prices || [])) promises.push(idbPut(STORE_ITEM_PRICES, rec));
                for (const rec of (data.maps || [])) promises.push(idbPut(STORE_MAPS, rec));
                for (const rec of (data.other_prices || [])) promises.push(idbPut(STORE_OTHER_PRICES, rec));
                for (const rec of (data.map_type_prices || [])) promises.push(idbPut(STORE_MAP_TYPE_PRICES, rec));
                if (data.version >= 3) {
                    for (const rec of (data.goal_groups || [])) promises.push(idbPut(STORE_GOAL_GROUPS, rec));
                }
                await Promise.all(promises);
                alert("Data imported successfully!");
            } catch (err) {
                console.error("[MCE] Import failed:", err);
                alert("Import failed. Check the console for details.");
            }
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
                goalStatus: {},       // key -> { invited: bool, paid: bool }
                goalReservations: {}, // key -> string (free-form hunter name/id)
                goalGroups: [],       // Applied groups: [{ group_id, name, price, goals: [key, ...] }]
                goalGroupIds: {},     // key -> group_id (which group each goal belongs to)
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
                ss.goalGroups = savedMap.goal_groups || [];
                for (const g of (savedMap.goals || [])) {
                    const gKey = `${g.model_type}_${g.unique_id}`;
                    ss.prices[gKey] = g.price || 0;
                    ss.goalStatus[gKey] = {
                        invited: g.invited || false,
                        paid: g.paid || false,
                    };
                    // Clear reservation if the goal is now caught (live data takes priority)
                    const liveGoal = goals.find(lg => `${lg.model_type}_${lg.unique_id}` === gKey);
                    ss.goalReservations[gKey] = (liveGoal?.caught) ? "" : (g.reservation || "");
                    ss.goalGroupIds[gKey] = g.group_id || null;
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
                // Auto-fetch latest map cost and RMD cost from their respective stores
                const latestMapCost = await getLatestMapTypePrice(treasureMapInfo.map_type);
                const latestRmd = await getLatestOtherPrice(RMD_KEY);
                if (latestMapCost !== null) ss.mapCost = latestMapCost;
                if (latestRmd !== null) ss.dustCost = latestRmd;
                // Initialise slot prices array
                const slotCount = Math.max(0, (treasureMapInfo.max_hunters || 5) - 1);
                ss.slotPrices = new Array(slotCount).fill(0);
                ss.samePriceSlots = true;
                
                // Auto-detect groups for new maps
                const detectedGroups = await detectGroupsInMap(goals);
                if (detectedGroups.length > 0 && !ss.locked) {
                    // Show detection prompt after popup renders
                    setTimeout(() => showGroupDetectionPrompt(mapId, detectedGroups, goals, treasureMapInfo), 300);
                }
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
        popup.classList.add("hd-popup");
        estimatorPopup = popup;

        // Title + refresh button + open map button row
        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const title = document.createElement("h2");
        title.textContent = "Map Cost Estimator";
        titleRow.appendChild(title);
        hd_utils.dragElement(popup, title);

        // Button container for refresh and open map buttons
        const buttonContainer = document.createElement("div");
        buttonContainer.style.cssText = "display:flex;gap:4px;align-items:center;";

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
        buttonContainer.appendChild(refreshBtn);

        // NEW FEATURE 1: Open Map in New Tab button
        const openMapBtn = document.createElement("button");
        openMapBtn.classList.add("mce-btn", "mce-btn-refresh");
        openMapBtn.innerHTML = "↗";
        openMapBtn.title = "Open map in new tab";
        openMapBtn.addEventListener("click", () => {
            window.open(`https://www.mousehuntgame.com/tm.php?map_id=${mapId}`, '_blank');
        });
        buttonContainer.appendChild(openMapBtn);

        titleRow.appendChild(buttonContainer);
        popup.appendChild(titleRow);

        // Subtitle
        const subtitle = document.createElement("div");
        subtitle.classList.add("mce-subtitle");

        const mapNameLink = document.createElement("button");
        mapNameLink.textContent = treasureMapInfo.name || treasureMapInfo.map_type;
        mapNameLink.title = "Click to view map price history";
        mapNameLink.style.cssText = "background:none;border:none;padding:0;color:inherit;font-family:inherit;font-size:inherit;cursor:pointer;text-decoration:underline dotted;";
        mapNameLink.addEventListener("click", () => showPriceHistory({
            name: treasureMapInfo.name || treasureMapInfo.map_type,
            id: treasureMapInfo.map_type,
            type: "Map Cost",
            storeName: STORE_MAP_TYPE_PRICES,
            dbKey: treasureMapInfo.map_type,
        }));
        subtitle.appendChild(mapNameLink);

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

        // Pre-fetch latest DB prices for map cost and RMD so save buttons can
        // compare against them without a DB hit on every keystroke.
        const dbMapCostLatest = await getLatestMapTypePrice(treasureMapInfo.map_type);
        const dbRmdLatest = await getLatestOtherPrice(RMD_KEY);

        function makeOverheadSaveBtn(getLatest, onSave) {
            const btn = document.createElement("button");
            btn.title = "Save this price";
            btn.style.cssText = "display:none;margin-left:4px;padding:1px 6px;border-radius:3px;border:1px solid #8a6200;background:#b8860b;color:#fff;font-size:0.85em;cursor:pointer;font-family:'Georgia',serif;vertical-align:middle;";
            btn.textContent = "↑";
            btn.addEventListener("mouseenter", () => { btn.style.background = "#8a6200"; });
            btn.addEventListener("mouseleave", () => { btn.style.background = "#b8860b"; });
            btn.addEventListener("click", async () => {
                btn.textContent = "…";
                btn.disabled = true;
                await onSave();
                btn.textContent = "✔";
                btn.style.background = "#3a8a3a";
                btn.style.borderColor = "#2a6a2a";
                setTimeout(() => {
                    btn.style.display = "none";
                    btn.textContent = "↑";
                    btn.style.background = "#b8860b";
                    btn.style.borderColor = "#8a6200";
                    btn.disabled = false;
                }, 1200);
            });
            return btn;
        }

        let dbMapCostCurrent = dbMapCostLatest;
        const mapCostSaveBtn = makeOverheadSaveBtn(
            () => dbMapCostCurrent,
            async () => {
                const p = Number(mapCostInput.value) || 0;
                await saveMapTypePrice(treasureMapInfo.map_type, p);
                dbMapCostCurrent = p;
            }
        );

        let dbRmdCurrent = dbRmdLatest;
        const rmdSaveBtn = makeOverheadSaveBtn(
            () => dbRmdCurrent,
            async () => {
                const p = Number(dustCostInput.value) || 0;
                await saveOtherPrice(RMD_KEY, "Rare Map Dust", p);
                dbRmdCurrent = p;
            }
        );

        const mapCostLabel = document.createElement("label");
        mapCostLabel.textContent = "Map Cost:";
        const mapCostInput = document.createElement("input");
        mapCostInput.type = "number";
        mapCostInput.min = "0";
        mapCostInput.value = ss.mapCost;
        mapCostInput.disabled = isLocked;
        mapCostInput.addEventListener("input", () => {
            ss.mapCost = Number(mapCostInput.value) || 0;
            updateTotal();
            refreshSaveMapBtn();
            const differs = (Number(mapCostInput.value) || 0) !== dbMapCostCurrent;
            mapCostSaveBtn.style.display = (!isLocked && differs) ? "inline" : "none";
        });
        overheadRow.appendChild(mapCostLabel);
        overheadRow.appendChild(mapCostInput);
        overheadRow.appendChild(mapCostSaveBtn);

        const dustCostLabel = document.createElement("label");
        dustCostLabel.textContent = "RMD Cost:";
        const dustCostInput = document.createElement("input");
        dustCostInput.type = "number";
        dustCostInput.min = "0";
        dustCostInput.value = ss.dustCost;
        dustCostInput.disabled = isLocked;
        dustCostInput.addEventListener("input", () => {
            ss.dustCost = Number(dustCostInput.value) || 0;
            updateTotal();
            refreshSaveMapBtn();
            const differs = (Number(dustCostInput.value) || 0) !== dbRmdCurrent;
            rmdSaveBtn.style.display = (!isLocked && differs) ? "inline" : "none";
        });
        overheadRow.appendChild(dustCostLabel);
        overheadRow.appendChild(dustCostInput);
        overheadRow.appendChild(rmdSaveBtn);

        const miscCostLabel = document.createElement("label");
        miscCostLabel.textContent = "Misc Cost:";
        const miscCostInput = document.createElement("input");
        miscCostInput.type = "number";
        miscCostInput.min = "0";
        miscCostInput.value = ss.miscCost;
        miscCostInput.disabled = isLocked;
        miscCostInput.addEventListener("input", () => {
            ss.miscCost = Number(miscCostInput.value) || 0;
            updateTotal();
            refreshSaveMapBtn();
        });
        overheadRow.appendChild(miscCostLabel);
        overheadRow.appendChild(miscCostInput);

        popup.appendChild(overheadRow);

        // ── Goals table ──────────────────────────────────────────────────────
        const goalsTitle = document.createElement("div");
        goalsTitle.classList.add("mce-section-title");
        goalsTitle.id = "mce-goals-title";
        
        // NEW FEATURE 2: Hide Completed Goals checkbox
        const goalsTitleText = document.createElement("span");
        goalsTitleText.textContent = `Goals (${caughtCount} / ${goals.length})`;
        goalsTitle.appendChild(goalsTitleText);

        const hideCompletedLabel = document.createElement("label");
        hideCompletedLabel.style.cssText = "float:right;font-size:0.9em;font-weight:normal;cursor:pointer;";
        
        const hideCompletedCheckbox = document.createElement("input");
        hideCompletedCheckbox.type = "checkbox";
        hideCompletedCheckbox.id = "mce-hide-completed";
        hideCompletedCheckbox.style.cssText = "margin-right:4px;cursor:pointer;";
        
        hideCompletedLabel.appendChild(hideCompletedCheckbox);
        hideCompletedLabel.appendChild(document.createTextNode("Hide Completed"));
        goalsTitle.appendChild(hideCompletedLabel);
        
        popup.appendChild(goalsTitle);

        const tableWrapper = document.createElement("div");
        tableWrapper.classList.add("mce-table-wrapper");

        const table = document.createElement("table");
        table.classList.add("mce-table");

        const thead = document.createElement("thead");
        const headRow = document.createElement("tr");
        for (const h of ["Goal Name", "Hunter", "Price (SB+)", "Status"]) {
            const th = document.createElement("th");
            th.textContent = h;
            headRow.appendChild(th);
        }
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement("tbody");

        // Pre-fetch the latest saved price for every goal from the prices DB so we
        // can compare without hitting the DB on every keystroke. Keyed by goal key.
        const dbPrices = {};
        for (const goal of goals) {
            const key = `${goal.model_type}_${goal.unique_id}`;
            dbPrices[key] = await getLatestPrice(priceStoreName(goal.model_type), goal.unique_id) ?? null;
        }

        // Organize goals into groups and ungrouped
        const groupedGoals = {};  // group_id -> { group, goals: [] }
        const ungroupedGoals = [];

        for (const goal of goals) {
            const key = `${goal.model_type}_${goal.unique_id}`;
            const groupId = ss.goalGroupIds[key];
            
            if (groupId) {
                if (!groupedGoals[groupId]) {
                    const groupData = ss.goalGroups.find(g => g.group_id === groupId);
                    groupedGoals[groupId] = {
                        group: groupData,
                        goals: []
                    };
                }
                groupedGoals[groupId].goals.push(goal);
            } else {
                ungroupedGoals.push(goal);
            }
        }

        // Render ungrouped goals first
        for (const goal of ungroupedGoals) {
            const key = `${goal.model_type}_${goal.unique_id}`;
            const tr = document.createElement("tr");
            tr.classList.add(goal.caught ? "mce-row-caught" : "mce-row-pending");
            tr.dataset.completed = goal.isCompleted ? "true" : "false";

            const tdName = document.createElement("td");
            const nameBtn = document.createElement("button");
            nameBtn.textContent = goal.name;
            nameBtn.style.cssText = "background:none;border:none;padding:0;color:inherit;font-family:inherit;font-size:inherit;cursor:pointer;text-decoration:underline dotted;text-align:left;";
            nameBtn.title = "Click to view price history";
            nameBtn.addEventListener("click", () => showPriceHistory({
                name: goal.name,
                id: goal.unique_id,
                type: goal.model_type.charAt(0).toUpperCase() + goal.model_type.slice(1),
                storeName: priceStoreName(goal.model_type),
                dbKey: goal.unique_id,
            }));
            tdName.appendChild(nameBtn);
            tr.appendChild(tdName);

            const tdHunter = document.createElement("td");
            tdHunter.classList.add("mce-td-hunter");
            if (goal.catcher) {
                // Goal is caught — show hunter profile link
                const a = document.createElement("a");
                a.href = `https://www.mousehuntgame.com/profile.php?id=${goal.catcher.user_id}`;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                a.textContent = goal.catcher.name;
                tdHunter.appendChild(a);
            } else {
                // Goal is uncaught — show a reservation dropdown / input
                if (!ss.goalReservations[key]) ss.goalReservations[key] = "";
                const currentRes = ss.goalReservations[key];

                const activeHunters = (treasureMapInfo.hunters || [])
                    .filter(h => h.is_active)
                    .map(h => ({ label: `${h.name.trim()} / ${h.user_id}`, value: `${h.name.trim()} / ${h.user_id}` }));

                // A value is "custom" if it's non-empty and doesn't match any hunter label
                const hunterValues = activeHunters.map(h => h.value);
                const isCustom = currentRes !== "" && !hunterValues.includes(currentRes);
                const sharedStyle = "padding:2px 4px;border:1px solid #c8a860;border-radius:3px;background:#fffdf5;color:#2c1a00;font-size:0.88em;font-family:'Georgia',serif;";

                const resWrapper = document.createElement("span");
                resWrapper.style.cssText = "display:inline-flex;align-items:center;gap:3px;";

                // ── Dropdown (acts as a picker only — selecting always switches to input) ──
                const resSelect = document.createElement("select");
                resSelect.disabled = isLocked;
                resSelect.style.cssText = sharedStyle + "max-width:120px;cursor:pointer;";

                const blankOpt = document.createElement("option");
                blankOpt.value = ""; blankOpt.textContent = "Reserve…";
                resSelect.appendChild(blankOpt);

                for (const hunter of activeHunters) {
                    const opt = document.createElement("option");
                    opt.value = hunter.value;
                    opt.textContent = hunter.label;
                    resSelect.appendChild(opt);
                }

                const otherOpt = document.createElement("option");
                otherOpt.value = "__other__"; otherOpt.textContent = "Other…";
                resSelect.appendChild(otherOpt);

                // ── Text input (shown after any selection or for existing custom values) ──
                const resCustomInput = document.createElement("input");
                resCustomInput.type = "text";
                resCustomInput.placeholder = "Enter name…";
                resCustomInput.disabled = isLocked;
                resCustomInput.style.cssText = sharedStyle + "width:130px;";

                // Back-to-dropdown button
                const resBackBtn = document.createElement("button");
                resBackBtn.textContent = "×";
                resBackBtn.title = "Back to list";
                resBackBtn.style.cssText = "padding:1px 5px;border-radius:3px;border:1px solid #b8a070;background:#e8d5a3;color:#3a2200;font-size:0.85em;cursor:pointer;font-family:'Georgia',serif;line-height:1;";

                const showInput = (value) => {
                    resSelect.style.display = "none";
                    resCustomInput.style.display = "inline";
                    resBackBtn.style.display = "inline";
                    resCustomInput.value = value;
                    ss.goalReservations[key] = value;
                    refreshSaveMapBtn();
                };

                const showDropdown = () => {
                    resCustomInput.style.display = "none";
                    resBackBtn.style.display = "none";
                    resSelect.style.display = "inline";
                    resSelect.value = "";
                    ss.goalReservations[key] = "";
                    refreshSaveMapBtn();
                };

                // Initialise: show input if there's already a value, dropdown if empty
                if (currentRes !== "") {
                    resSelect.style.display = "none";
                    resCustomInput.style.display = "inline";
                    resBackBtn.style.display = "inline";
                    resCustomInput.value = currentRes;
                } else {
                    resCustomInput.style.display = "none";
                    resBackBtn.style.display = "none";
                }

                // Selecting any hunter option or "Other…" switches to input mode
                resSelect.addEventListener("change", () => {
                    if (resSelect.value === "__other__") {
                        showInput("");
                    } else if (resSelect.value !== "") {
                        showInput(resSelect.value);
                    }
                });

                resCustomInput.addEventListener("input", () => {
                    ss.goalReservations[key] = resCustomInput.value;
                    refreshSaveMapBtn();
                });

                resBackBtn.addEventListener("click", () => showDropdown());

                resWrapper.appendChild(resSelect);
                resWrapper.appendChild(resCustomInput);
                resWrapper.appendChild(resBackBtn);
                tdHunter.appendChild(resWrapper);
            }
            tr.appendChild(tdHunter);

            const tdPrice = document.createElement("td");
            tdPrice.style.whiteSpace = "nowrap";
            const priceInput = document.createElement("input");
            priceInput.type = "number";
            priceInput.min = "0";
            priceInput.value = ss.prices[key] || 0;
            priceInput.disabled = isLocked;
            priceInput.dataset.key = key;
            priceInput.dataset.uniqueId = goal.unique_id;
            priceInput.dataset.modelType = goal.model_type;
            priceInput.dataset.name = goal.name;

            // Helper: show button only when current input differs from last DB price.
            // dbPrices[key] === null means no entry exists yet — any non-zero value is unsaved.
            const syncSaveBtnVisibility = () => {
                const current = Number(priceInput.value) || 0;
                const dbLatest = dbPrices[key];
                const differs = dbLatest === null ? true : current !== dbLatest;
                savePriceBtn.style.display = (!isLocked && differs) ? "inline" : "none";
            };

            // Per-goal save button
            const savePriceBtn = document.createElement("button");
            savePriceBtn.textContent = "↑";
            savePriceBtn.title = "Save this price only";
            savePriceBtn.style.cssText = "display:none;margin-left:4px;padding:1px 6px;border-radius:3px;border:1px solid #8a6200;background:#b8860b;color:#fff;font-size:0.85em;cursor:pointer;font-family:'Georgia',serif;";
            savePriceBtn.addEventListener("mouseenter", () => { savePriceBtn.style.background = "#8a6200"; });
            savePriceBtn.addEventListener("mouseleave", () => { savePriceBtn.style.background = "#b8860b"; });
            savePriceBtn.addEventListener("click", async () => {
                savePriceBtn.textContent = "…";
                savePriceBtn.disabled = true;
                const price = Number(priceInput.value) || 0;
                await savePrice(
                    priceStoreName(goal.model_type),
                    goal.unique_id,
                    goal.name,
                    price
                );
                dbPrices[key] = price;
                savePriceBtn.textContent = "✔";
                savePriceBtn.style.background = "#3a8a3a";
                savePriceBtn.style.borderColor = "#2a6a2a";
                setTimeout(() => {
                    savePriceBtn.textContent = "↑";
                    savePriceBtn.style.background = "#b8860b";
                    savePriceBtn.style.borderColor = "#8a6200";
                    savePriceBtn.disabled = false;
                    syncSaveBtnVisibility();
                }, 1200);
            });

            syncSaveBtnVisibility();

            priceInput.addEventListener("input", () => {
                ss.prices[key] = Number(priceInput.value) || 0;
                updateTotal();
                refreshSaveMapBtn();
                syncSaveBtnVisibility();
            });

            tdPrice.appendChild(priceInput);
            tdPrice.appendChild(savePriceBtn);
            tr.appendChild(tdPrice);

            const tdStatus = document.createElement("td");
            tdStatus.style.whiteSpace = "nowrap";

            if (!ss.goalStatus[key]) ss.goalStatus[key] = { invited: false, paid: false };

            const makeToggleBtn = (emoji, activeTitle, inactiveTitle, activeColor, activeBorder) => {
                const btn = document.createElement("button");
                btn.style.cssText = `padding:2px 7px;border-radius:3px;font-size:0.88em;cursor:pointer;font-family:'Georgia',serif;border:1px solid #b8a070;background:#e8d5a3;color:#3a2200;transition:background 0.12s;`;
                btn.dataset.emoji = emoji;
                const refresh = (active) => {
                    btn.title = active ? activeTitle : inactiveTitle;
                    btn.textContent = emoji;
                    btn.style.background = active ? activeColor : "#e8d5a3";
                    btn.style.borderColor = active ? activeBorder : "#b8a070";
                    btn.style.color = active ? "#fff" : "#3a2200";
                    btn.style.opacity = isLocked ? "0.6" : "1";
                    btn.disabled = isLocked;
                };
                return { btn, refresh };
            };

            const { btn: invitedBtn, refresh: refreshInvited } = makeToggleBtn(
                "👤", "Invited (click to undo)", "Not invited (click to invite)", "#3a7abd", "#2a5a9a"
            );
            const { btn: paidBtn, refresh: refreshPaid } = makeToggleBtn(
                "💰", "Paid (click to undo)", "Not paid (click to mark paid)", "#3a8a3a", "#2a6a2a"
            );

            refreshInvited(ss.goalStatus[key].invited);
            refreshPaid(ss.goalStatus[key].paid);

            invitedBtn.addEventListener("click", () => {
                ss.goalStatus[key].invited = !ss.goalStatus[key].invited;
                refreshInvited(ss.goalStatus[key].invited);
                refreshSaveMapBtn();
            });

            paidBtn.addEventListener("click", () => {
                ss.goalStatus[key].paid = !ss.goalStatus[key].paid;
                refreshPaid(ss.goalStatus[key].paid);
                refreshSaveMapBtn();
            });

            tdStatus.appendChild(invitedBtn);
            tdStatus.appendChild(paidBtn);
            tr.appendChild(tdStatus);

            tbody.appendChild(tr);
        }

        // Render grouped goals
        for (const [groupId, { group, goals: groupGoals }] of Object.entries(groupedGoals)) {
            // Create group header row (matches 4-column structure: Name | Hunter | Price | Status)
            const groupHeaderRow = document.createElement("tr");
            groupHeaderRow.classList.add("mce-group-header-row");
            groupHeaderRow.dataset.groupId = groupId;
            groupHeaderRow.dataset.expanded = "false";

            // Column 1: Expand arrow + Group name
            const groupNameCell = document.createElement("td");
            groupNameCell.style.cssText = "padding:8px;";
            const expandIcon = document.createElement("span");
            expandIcon.textContent = "▶ ";
            expandIcon.style.cssText = "font-size:0.8em;margin-right:6px;";
            const groupNameText = document.createElement("strong");
            groupNameText.textContent = group.name;
            const miceCount = document.createElement("span");
            miceCount.style.cssText = "font-size:0.85em;color:#5a4a2e;margin-left:6px;";
            miceCount.textContent = `(${groupGoals.length} mice)`;
            groupNameCell.appendChild(expandIcon);
            groupNameCell.appendChild(groupNameText);
            groupNameCell.appendChild(miceCount);
            groupHeaderRow.appendChild(groupNameCell);

            // Column 2: Empty (Hunter column)
            const emptyHunterCell = document.createElement("td");
            emptyHunterCell.textContent = "—";
            emptyHunterCell.style.cssText = "text-align:center;color:#9a7a50;";
            groupHeaderRow.appendChild(emptyHunterCell);

            // Column 3: Group price input
            const groupPriceCell = document.createElement("td");
            groupPriceCell.style.whiteSpace = "nowrap";
            const groupPriceInput = document.createElement("input");
            groupPriceInput.type = "number";
            groupPriceInput.min = "0";
            groupPriceInput.value = group.price || 0;
            groupPriceInput.disabled = isLocked;
            groupPriceInput.style.width = "90px";
            groupPriceInput.addEventListener("input", (e) => {
                e.stopPropagation();
                const newPrice = Number(groupPriceInput.value) || 0;
                const groupData = ss.goalGroups.find(g => g.group_id === groupId);
                if (groupData) {
                    groupData.price = newPrice;
                    refreshSaveMapBtn();
                    updateTotal();
                }
            });
            groupPriceInput.addEventListener("click", (e) => e.stopPropagation());
            groupPriceCell.appendChild(groupPriceInput);
            groupHeaderRow.appendChild(groupPriceCell);

            // Column 4: Invited/Paid buttons + Ungroup button (Status column)
            const statusCell = document.createElement("td");
            statusCell.style.whiteSpace = "nowrap";
            
            // Initialize group status if not exists
            const groupStatusKey = `group_${groupId}`;
            if (!ss.goalStatus[groupStatusKey]) ss.goalStatus[groupStatusKey] = { invited: false, paid: false };
            
            const makeToggleBtn = (emoji, activeTitle, inactiveTitle, activeColor, activeBorder) => {
                const btn = document.createElement("button");
                btn.style.cssText = `padding:2px 7px;border-radius:3px;font-size:0.88em;cursor:pointer;font-family:'Georgia',serif;border:1px solid #b8a070;background:#e8d5a3;color:#3a2200;transition:background 0.12s;margin-right:4px;`;
                btn.dataset.emoji = emoji;
                const refresh = (active) => {
                    btn.title = active ? activeTitle : inactiveTitle;
                    btn.textContent = emoji;
                    btn.style.background = active ? activeColor : "#e8d5a3";
                    btn.style.borderColor = active ? activeBorder : "#b8a070";
                    btn.style.color = active ? "#fff" : "#3a2200";
                    btn.style.opacity = isLocked ? "0.6" : "1";
                    btn.disabled = isLocked;
                };
                return { btn, refresh };
            };
            
            const { btn: groupInvitedBtn, refresh: refreshGroupInvited } = makeToggleBtn(
                "👤", "Invited (click to undo)", "Not invited (click to invite)", "#3a7abd", "#2a5a9a"
            );
            const { btn: groupPaidBtn, refresh: refreshGroupPaid } = makeToggleBtn(
                "💰", "Paid (click to undo)", "Not paid (click to mark paid)", "#3a8a3a", "#2a6a2a"
            );
            
            refreshGroupInvited(ss.goalStatus[groupStatusKey].invited);
            refreshGroupPaid(ss.goalStatus[groupStatusKey].paid);
            
            groupInvitedBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                ss.goalStatus[groupStatusKey].invited = !ss.goalStatus[groupStatusKey].invited;
                refreshGroupInvited(ss.goalStatus[groupStatusKey].invited);
                refreshSaveMapBtn();
            });
            
            groupPaidBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                ss.goalStatus[groupStatusKey].paid = !ss.goalStatus[groupStatusKey].paid;
                refreshGroupPaid(ss.goalStatus[groupStatusKey].paid);
                refreshSaveMapBtn();
            });
            
            const ungroupBtn = document.createElement("button");
            ungroupBtn.classList.add("mce-btn");
            ungroupBtn.textContent = "Ungroup";
            ungroupBtn.style.cssText = "padding:2px 8px;font-size:0.85em;";
            ungroupBtn.disabled = isLocked;
            ungroupBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                // Ungroup: remove from goalGroups and goalGroupIds
                ss.goalGroups = ss.goalGroups.filter(g => g.group_id !== groupId);
                for (const goal of groupGoals) {
                    const gKey = `${goal.model_type}_${goal.unique_id}`;
                    delete ss.goalGroupIds[gKey];
                }
                // Refresh popup
                const rect = popup.getBoundingClientRect();
                popup.remove();
                estimatorPopup = null;
                showCostEstimator(treasureMapInfo).then(() => {
                    const newPopup = document.getElementById("mce-popup");
                    if (newPopup) {
                        newPopup.style.top = rect.top + "px";
                        newPopup.style.left = rect.left + "px";
                        newPopup.style.transform = "none";
                    }
                });
            });
            
            statusCell.appendChild(groupInvitedBtn);
            statusCell.appendChild(groupPaidBtn);
            statusCell.appendChild(ungroupBtn);
            groupHeaderRow.appendChild(statusCell);

            tbody.appendChild(groupHeaderRow);

            // Toggle expand/collapse
            groupHeaderRow.addEventListener("click", () => {
                const isExpanded = groupHeaderRow.dataset.expanded === "true";
                groupHeaderRow.dataset.expanded = isExpanded ? "false" : "true";
                expandIcon.textContent = isExpanded ? "▶ " : "▼ ";
                
                const detailRows = tbody.querySelectorAll(`tr[data-group-detail="${groupId}"]`);
                detailRows.forEach(row => {
                    row.style.display = isExpanded ? "none" : "";
                });
            });

            // Create detail rows for each goal in the group (initially hidden)
            for (const goal of groupGoals) {
                const key = `${goal.model_type}_${goal.unique_id}`;
                const detailRow = document.createElement("tr");
                detailRow.classList.add(goal.caught ? "mce-row-caught" : "mce-row-pending");
                detailRow.dataset.groupDetail = groupId;
                detailRow.dataset.completed = goal.isCompleted ? "true" : "false";
                detailRow.style.display = "none"; // Hidden by default

                // Column 1: Goal name (indented)
                const tdName = document.createElement("td");
                tdName.style.paddingLeft = "24px";
                tdName.textContent = goal.name;
                tdName.style.fontSize = "0.9em";
                detailRow.appendChild(tdName);

                // Column 2: Hunter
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
                detailRow.appendChild(tdHunter);

                // Column 3: Price (show group indicator)
                const tdPrice = document.createElement("td");
                tdPrice.style.cssText = "text-align:center;color:#9a7a50;font-style:italic;font-size:0.9em;";
                tdPrice.textContent = "(grouped)";
                detailRow.appendChild(tdPrice);

                // Column 4: Status (read-only, no buttons for individual goals in a group)
                const tdStatus = document.createElement("td");
                tdStatus.style.cssText = "text-align:center;color:#9a7a50;font-style:italic;font-size:0.9em;";
                tdStatus.textContent = "—";
                detailRow.appendChild(tdStatus);

                tbody.appendChild(detailRow);
            }
        }

        table.appendChild(tbody);
        tableWrapper.appendChild(table);
        popup.appendChild(tableWrapper);

        // NEW FEATURE 2: Hide Completed Goals functionality
        hideCompletedCheckbox.addEventListener("change", () => {
            const rows = tbody.querySelectorAll("tr");
            rows.forEach(row => {
                if (row.dataset.completed === "true") {
                    row.style.display = hideCompletedCheckbox.checked ? "none" : "";
                }
            });
        });

        // ── Slot prices section ──────────────────────────────────────────────
        const slotSection = document.createElement("div");
        slotSection.classList.add("mce-slot-section");

        const slotTitle = document.createElement("div");
        slotTitle.classList.add("mce-section-title");
        slotTitle.textContent = `Slot Prices (${slotCount} slot${slotCount !== 1 ? "s" : ""})`;
        slotSection.appendChild(slotTitle);

        const slotModeRow = document.createElement("div");
        slotModeRow.style.cssText = "margin:6px 0;display:flex;align-items:center;gap:8px;";

        const slotModeLabel = document.createElement("label");
        slotModeLabel.style.cssText = "font-size:0.9em;display:flex;align-items:center;gap:5px;cursor:pointer;";
        const slotModeCheckbox = document.createElement("input");
        slotModeCheckbox.type = "checkbox";
        slotModeCheckbox.checked = ss.samePriceSlots;
        slotModeCheckbox.disabled = isLocked;
        slotModeCheckbox.addEventListener("change", () => {
            ss.samePriceSlots = slotModeCheckbox.checked;
            individualSlotsRow.style.display = ss.samePriceSlots ? "none" : "flex";
            unifiedSlotRow.style.display = ss.samePriceSlots ? "flex" : "none";
            updateProfitLoss();
            refreshSaveMapBtn();
        });
        slotModeLabel.appendChild(slotModeCheckbox);
        slotModeLabel.appendChild(document.createTextNode("All slots same price"));
        slotModeRow.appendChild(slotModeLabel);
        slotSection.appendChild(slotModeRow);

        const unifiedSlotRow = document.createElement("div");
        unifiedSlotRow.style.cssText = "display:" + (ss.samePriceSlots ? "flex" : "none") + ";align-items:center;gap:8px;margin:6px 0;";
        const unifiedLabel = document.createElement("label");
        unifiedLabel.textContent = "Price per slot:";
        unifiedLabel.style.fontSize = "0.9em";
        const unifiedInput = document.createElement("input");
        unifiedInput.type = "number";
        unifiedInput.min = "0";
        unifiedInput.value = ss.unifiedSlotPrice || 0;
        unifiedInput.disabled = isLocked;
        unifiedInput.style.width = "90px";
        unifiedInput.addEventListener("input", () => {
            ss.unifiedSlotPrice = Number(unifiedInput.value) || 0;
            updateProfitLoss();
            refreshSaveMapBtn();
        });
        unifiedSlotRow.appendChild(unifiedLabel);
        unifiedSlotRow.appendChild(unifiedInput);
        slotSection.appendChild(unifiedSlotRow);

        const individualSlotsRow = document.createElement("div");
        individualSlotsRow.style.cssText = "display:" + (ss.samePriceSlots ? "none" : "flex") + ";flex-wrap:wrap;gap:8px;margin:6px 0;";

        for (let i = 0; i < slotCount; i++) {
            const slotGroup = document.createElement("div");
            slotGroup.style.cssText = "display:flex;align-items:center;gap:4px;";
            const slotLabel = document.createElement("label");
            slotLabel.textContent = `Slot ${i + 1}:`;
            slotLabel.style.fontSize = "0.85em";
            const slotInput = document.createElement("input");
            slotInput.type = "number";
            slotInput.min = "0";
            slotInput.value = ss.slotPrices[i] || 0;
            slotInput.disabled = isLocked;
            slotInput.style.width = "70px";
            slotInput.dataset.slotIndex = i;
            slotInput.addEventListener("input", () => {
                ss.slotPrices[i] = Number(slotInput.value) || 0;
                updateProfitLoss();
                refreshSaveMapBtn();
            });
            slotGroup.appendChild(slotLabel);
            slotGroup.appendChild(slotInput);
            individualSlotsRow.appendChild(slotGroup);
        }
        slotSection.appendChild(individualSlotsRow);

        popup.appendChild(slotSection);

        // ── Total & Profit/Loss ──────────────────────────────────────────────
        const totalBar = document.createElement("div");
        totalBar.classList.add("mce-total-bar");
        totalBar.style.cursor = "pointer";
        totalBar.title = "Click to view cost breakdown";
        const totalLabel = document.createElement("span");
        totalLabel.textContent = "Total Cost:";
        const totalValue = document.createElement("span");
        totalValue.classList.add("mce-total-value");
        totalValue.id = "mce-total-value";
        totalValue.style.cssText = "text-decoration:underline dotted;";
        totalBar.append(totalLabel, totalValue);
        
        // Make total bar clickable to open breakdown
        totalBar.addEventListener("click", () => {
            showCostBreakdown(treasureMapInfo, goals, ss);
        });
        
        popup.appendChild(totalBar);

        const profitBar = document.createElement("div");
        profitBar.classList.add("mce-profit-bar");
        const profitLabel = document.createElement("span");
        profitLabel.textContent = "Profit / Loss:";
        const profitValue = document.createElement("span");
        profitValue.classList.add("mce-profit-value");
        profitValue.id = "mce-profit-value";
        profitBar.append(profitLabel, profitValue);
        slotSection.appendChild(profitBar);

        popup.appendChild(slotSection);

        // (overhead input listeners are wired inline in the overhead section above)

        function getTotal() {
            // Calculate ungrouped goal prices
            let goalSum = 0;
            for (const [key, price] of Object.entries(ss.prices)) {
                // Only count if not in a group
                if (!ss.goalGroupIds[key]) {
                    goalSum += (price || 0);
                }
            }
            
            // Add group prices
            const groupSum = (ss.goalGroups || []).reduce((sum, g) => sum + (g.price || 0), 0);
            
            return (ss.mapCost || 0) + (ss.dustCost || 0) + (ss.miscCost || 0) + goalSum + groupSum;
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

            // Save map cost to map_type_prices
            const mapCostPrice = Number(mapCostInput.value) || 0;
            await saveMapTypePrice(treasureMapInfo.map_type, mapCostPrice);
            dbMapCostCurrent = mapCostPrice;
            mapCostSaveBtn.style.display = "none";

            // Save RMD cost to other_prices
            const rmdPrice = Number(dustCostInput.value) || 0;
            await saveOtherPrice(RMD_KEY, "Rare Map Dust", rmdPrice);
            dbRmdCurrent = rmdPrice;
            rmdSaveBtn.style.display = "none";

            // Save all goal prices
            const inputs = popup.querySelectorAll("input[data-key]");
            for (const inp of inputs) {
                const price = Number(inp.value) || 0;
                await savePrice(
                    priceStoreName(inp.dataset.modelType),
                    Number(inp.dataset.uniqueId),
                    inp.dataset.name,
                    price
                );
                // Keep local cache in sync so the per-goal buttons hide correctly
                dbPrices[inp.dataset.key] = price;
            }
            // Hide all per-goal save buttons since everything is now saved
            popup.querySelectorAll("td button[title='Save this price only']").forEach(btn => {
                btn.style.display = "none";
            });
            updatePricesBtn.textContent = "✔ Prices Updated";
            setTimeout(() => {
                updatePricesBtn.disabled = false;
                updatePricesBtn.textContent = "Update Prices";
            }, 1800);
        });

        // Save Map (hidden when locked)
        const saveMapBtn = document.createElement("button");
        saveMapBtn.classList.add("mce-btn", "mce-btn-primary");
        saveMapBtn.title = "Save this map and its costs to the maps log";
        saveMapBtn.style.display = isLocked ? "none" : "";

        // Updates Save Map button text to show * when there are unsaved changes
        const refreshSaveMapBtn = async () => {
            if (isLocked) return;
            const dirty = await hasUnsavedChanges(mapId);
            saveMapBtn.textContent = dirty ? "Save Map *" : "Save Map";
        };

        saveMapBtn.addEventListener("click", async () => {
            await saveMap(mapId, treasureMapInfo, goals, ss);
            saveMapBtn.textContent = "✔ Map Saved";
            setTimeout(async () => { await refreshSaveMapBtn(); }, 1800);
        });

        // Initial check on popup open
        refreshSaveMapBtn();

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

        // Manage Groups
        const manageGroupsBtn = document.createElement("button");
        manageGroupsBtn.classList.add("mce-btn");
        manageGroupsBtn.textContent = "Manage Groups";
        manageGroupsBtn.addEventListener("click", showGroupManagement);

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
                // Discard confirmed — wipe session state so next open reloads from DB
                delete sessionState[mapId];
            }
            popup.remove();
            estimatorPopup = null;
        });

        btnRow.append(updatePricesBtn, saveMapBtn, lockToggleBtn, manageGroupsBtn, logBtn, closeBtn);
        popup.appendChild(btnRow);
        document.body.appendChild(popup);
    }

    // #endregion

    // #region NEW FEATURE 3: Cost Breakdown popup

    function showCostBreakdown(treasureMapInfo, goals, ss) {
        // Remove any existing breakdown popup
        document.getElementById("mce-breakdown-popup")?.remove();

        const popup = document.createElement("div");
        popup.id = "mce-breakdown-popup";
        popup.classList.add("hd-popup", "mce-popup");
        breakdownPopup = popup;

        // Title row
        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const title = document.createElement("h2");
        title.textContent = "Cost Breakdown";
        titleRow.appendChild(title);
        hd_utils.dragElement(popup, title);

        popup.appendChild(titleRow);

        // Subtitle
        const subtitle = document.createElement("div");
        subtitle.classList.add("mce-subtitle");
        subtitle.textContent = treasureMapInfo.name || treasureMapInfo.map_type;
        popup.appendChild(subtitle);

        // Overhead Costs Section
        const overheadTitle = document.createElement("div");
        overheadTitle.classList.add("mce-section-title");
        overheadTitle.textContent = "Overhead Costs";
        popup.appendChild(overheadTitle);

        const overheadList = document.createElement("div");
        overheadList.classList.add("mce-breakdown-list");

        // Map Purchase Cost
        const mapCostRow = document.createElement("div");
        mapCostRow.classList.add("mce-breakdown-row");
        const mapCostLabel = document.createElement("span");
        mapCostLabel.textContent = "Map Purchase Cost";
        const mapCostValue = document.createElement("span");
        mapCostValue.classList.add("mce-breakdown-value");
        mapCostValue.textContent = `${(ss.mapCost || 0).toLocaleString()} SB+`;
        mapCostRow.appendChild(mapCostLabel);
        mapCostRow.appendChild(mapCostValue);
        overheadList.appendChild(mapCostRow);

        // RMD Cost (if upgraded)
        if (treasureMapInfo.is_upgraded) {
            const rmdCostRow = document.createElement("div");
            rmdCostRow.classList.add("mce-breakdown-row");
            const rmdCostLabel = document.createElement("span");
            rmdCostLabel.textContent = "RMD Cost";
            const rmdCostValue = document.createElement("span");
            rmdCostValue.classList.add("mce-breakdown-value");
            rmdCostValue.textContent = `${(ss.dustCost || 0).toLocaleString()} SB+`;
            rmdCostRow.appendChild(rmdCostLabel);
            rmdCostRow.appendChild(rmdCostValue);
            overheadList.appendChild(rmdCostRow);
        }

        // Misc Cost (if any)
        if (ss.miscCost > 0) {
            const miscCostRow = document.createElement("div");
            miscCostRow.classList.add("mce-breakdown-row");
            const miscCostLabel = document.createElement("span");
            miscCostLabel.textContent = "Misc Cost";
            const miscCostValue = document.createElement("span");
            miscCostValue.classList.add("mce-breakdown-value");
            miscCostValue.textContent = `${(ss.miscCost || 0).toLocaleString()} SB+`;
            miscCostRow.appendChild(miscCostLabel);
            miscCostRow.appendChild(miscCostValue);
            overheadList.appendChild(miscCostRow);
        }

        popup.appendChild(overheadList);

        // Sniper Costs Section
        const sniperTitle = document.createElement("div");
        sniperTitle.classList.add("mce-section-title");
        sniperTitle.textContent = "Sniper Costs";
        popup.appendChild(sniperTitle);

        // Calculate sniper costs from PAID goals only
        const sniperCosts = {};
        let totalSniperCost = 0;

        for (const goal of goals) {
            const key = `${goal.model_type}_${goal.unique_id}`;
            const isPaid = ss.goalStatus[key]?.paid || false;
            
            if (!isPaid) continue; // Only count paid goals

            const price = ss.prices[key] || 0;
            let hunterName = "Unknown";

            if (goal.catcher) {
                hunterName = goal.catcher.name;
            } else if (ss.goalReservations[key]) {
                hunterName = ss.goalReservations[key];
            }

            if (!sniperCosts[hunterName]) {
                sniperCosts[hunterName] = { total: 0, count: 0 };
            }

            sniperCosts[hunterName].total += price;
            sniperCosts[hunterName].count += 1;
            totalSniperCost += price;
        }

        const sniperList = document.createElement("div");
        sniperList.classList.add("mce-breakdown-list");

        const sniperNames = Object.keys(sniperCosts).sort();
        
        if (sniperNames.length === 0) {
            const noSnipersMsg = document.createElement("div");
            noSnipersMsg.classList.add("mce-breakdown-empty");
            noSnipersMsg.textContent = "No paid sniper goals.";
            sniperList.appendChild(noSnipersMsg);
        } else {
            for (const hunterName of sniperNames) {
                const { total, count } = sniperCosts[hunterName];
                const sniperRow = document.createElement("div");
                sniperRow.classList.add("mce-breakdown-row");
                
                const hunterInfo = document.createElement("span");
                hunterInfo.textContent = `${hunterName} (${count} goal${count !== 1 ? 's' : ''})`;
                
                const hunterCost = document.createElement("span");
                hunterCost.classList.add("mce-breakdown-value");
                hunterCost.textContent = `${total.toLocaleString()} SB+`;
                
                sniperRow.appendChild(hunterInfo);
                sniperRow.appendChild(hunterCost);
                sniperList.appendChild(sniperRow);
            }

            // Total sniper cost
            const totalSniperRow = document.createElement("div");
            totalSniperRow.classList.add("mce-breakdown-row", "mce-breakdown-subtotal");
            
            const totalLabel = document.createElement("span");
            totalLabel.textContent = "Total Sniper Cost";
            
            const totalValue = document.createElement("span");
            totalValue.classList.add("mce-breakdown-value");
            totalValue.textContent = `${totalSniperCost.toLocaleString()} SB+`;
            
            totalSniperRow.appendChild(totalLabel);
            totalSniperRow.appendChild(totalValue);
            sniperList.appendChild(totalSniperRow);
        }

        popup.appendChild(sniperList);

        // Grand Total
        const grandTotal = (ss.mapCost || 0) + (ss.dustCost || 0) + (ss.miscCost || 0) + totalSniperCost;
        const grandTotalRow = document.createElement("div");
        grandTotalRow.classList.add("mce-breakdown-total");
        
        const grandTotalLabel = document.createElement("span");
        grandTotalLabel.textContent = "Grand Total";
        
        const grandTotalValue = document.createElement("span");
        grandTotalValue.classList.add("mce-breakdown-value");
        grandTotalValue.textContent = `${grandTotal.toLocaleString()} SB+`;
        
        grandTotalRow.appendChild(grandTotalLabel);
        grandTotalRow.appendChild(grandTotalValue);
        popup.appendChild(grandTotalRow);

        // Close button
        const btnRow = document.createElement("div");
        btnRow.classList.add("mce-btn-row");

        const closeBtn = document.createElement("button");
        closeBtn.classList.add("mce-btn", "mce-btn-danger");
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", () => {
            popup.remove();
            breakdownPopup = null;
        });

        btnRow.appendChild(closeBtn);
        popup.appendChild(btnRow);

        document.body.appendChild(popup);
    }

    // #endregion

    // #region Price history popup

    async function showPriceHistory(descriptor) {
        // descriptor: { name, id, type, storeName, dbKey }
        // For goals:  { name: goal.name, id: goal.unique_id, type: "Mouse"/"Item",
        //               storeName: priceStoreName(goal.model_type), dbKey: goal.unique_id }
        // For map cost: { name, id: map_type, type: "Map Cost",
        //               storeName: STORE_MAP_TYPE_PRICES, dbKey: map_type }
        // For RMD:    { name: "Rare Map Dust", id: RMD_KEY, type: "Other",
        //               storeName: STORE_OTHER_PRICES, dbKey: RMD_KEY }

        // Single-instance: reuse existing popup position if open
        const existingPopup = document.getElementById("mce-history-popup");
        let savedTop = null;
        let savedLeft = null;
        if (existingPopup) {
            savedTop = existingPopup.style.top || null;
            savedLeft = existingPopup.style.left || null;
            if (existingPopup._chartInstance) {
                existingPopup._chartInstance.destroy();
                existingPopup._chartInstance = null;
            }
            existingPopup.remove();
        }
        historyPopup = null;

        let record;
        try { record = await idbGet(descriptor.storeName, descriptor.dbKey); } catch { record = null; }

        const entries = (record?.entries || []).sort((a, b) => new Date(b.date) - new Date(a.date));

        const popup = document.createElement("div");
        popup.id = "mce-history-popup";
        popup.classList.add("mce-popup");
        historyPopup = popup;

        if (savedTop && savedLeft) {
            popup.style.top = savedTop;
            popup.style.left = savedLeft;
            popup.style.transform = "none";
        }

        const titleRow = document.createElement("div");
        titleRow.classList.add("mce-title-row");

        const title = document.createElement("h2");
        title.textContent = "Price History";
        titleRow.appendChild(title);
        hd_utils.dragElement(popup, title);

        popup.appendChild(titleRow);

        // ── Meta info ────────────────────────────────────────────────────────
        const meta = document.createElement("div");
        meta.style.cssText = "margin:0 14px 10px;font-size:0.9em;color:#5a4a2e;line-height:1.6;";
        meta.innerHTML = `<strong>Name:</strong> ${descriptor.name}<br><strong>Type:</strong> ${descriptor.type}<br><strong>Entries:</strong> ${entries.length}`;
        popup.appendChild(meta);

        if (entries.length === 0) {
            const empty = document.createElement("p");
            empty.style.cssText = "text-align:center;color:#7a5c2e;margin:20px 0;font-size:0.93em;";
            empty.textContent = "No price history recorded yet.";
            popup.appendChild(empty);
        } else {
            // ── Table ────────────────────────────────────────────────────────
            const tableWrapper = document.createElement("div");
            tableWrapper.classList.add("mce-hist-table-wrapper");

            const table = document.createElement("table");
            table.classList.add("mce-table");

            const thead = document.createElement("thead");
            const headRow = document.createElement("tr");
            for (const h of ["Price (SB+)", "Date", ""]) {
                const th = document.createElement("th");
                th.textContent = h;
                headRow.appendChild(th);
            }
            thead.appendChild(headRow);
            table.appendChild(thead);

            const tbody = document.createElement("tbody");

            // Helper to re-render table rows (called after deletion)
            const renderTableRows = (currentEntries) => {
                tbody.innerHTML = "";
                for (const entry of currentEntries) {
                    const tr = document.createElement("tr");

                    const tdPrice = document.createElement("td");
                    tdPrice.textContent = entry.price;
                    tr.appendChild(tdPrice);

                    const tdDate = document.createElement("td");
                    tdDate.textContent = new Date(entry.date).toLocaleString();
                    tr.appendChild(tdDate);

                    const tdDel = document.createElement("td");
                    tdDel.style.textAlign = "center";
                    const delBtn = document.createElement("button");
                    delBtn.classList.add("mce-btn", "mce-btn-danger");
                    delBtn.style.cssText = "padding:2px 6px;font-size:0.85em;";
                    delBtn.textContent = "🗑";
                    delBtn.title = "Delete this price entry";
                    delBtn.addEventListener("click", async () => {
                        let rec;
                        try { rec = await idbGet(descriptor.storeName, descriptor.dbKey); } catch { rec = null; }
                        if (!rec) return;
                        rec.entries = rec.entries.filter(e => e.date !== entry.date || e.price !== entry.price);
                        await idbPut(descriptor.storeName, rec);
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