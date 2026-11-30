import { ADDRESS_TC, CLIENT_TC, tableLimit } from "../../Public/constants.js";
import { getDashboardUrl, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { setupHeaderUI, updatePaginationUI } from "../Stylesheets/generalUIElements.js";

import { ADDRESS_TC, CLIENT_TC } from "../../Public/constants.js";
import { getDashboardUrl, SSID_USER_TOKEN, SSID_USER_ID } from "../../Public/sessionMGMT.js";
import { fetchActiveRole } from "../../Public/authClient.js";
import {
    setupHeaderUI,
    updatePaginationUI,
    formatHeaderLabel,
    createCellContent
} from "../Stylesheets/generalUIElements.js";

// #region INITIALIZATION
const HIDDEN_KEYS = new Set([ADDRESS_TC.addressID]);
const REFRESH_HIGHLIGHT_CLASS = "btn-highlight";

const state = {
    addressID: getAddressIdFromUrl(),
    currentPage: 1,
    hasNextPage: false,
    renderedRows: [] // { tr, row }
};

function setBanner(message = "") {
    const banner = document.getElementById("status-banner");
    if (!banner) return;
    banner.textContent = message;
    banner.hidden = !message;
}

function getAddressIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return params.get(ADDRESS_TC.addressID);
}

async function checkExistingSession() {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);

    const role = await fetchActiveRole(token, user);
    const dashboardLink = `./${getDashboardUrl(role)}`;
    setupHeaderUI(user, "../index.html", dashboardLink);
}

// # UI & Filtering

function getCheckedStatuses() {
    return Array.from(document.querySelectorAll('#status-checklist input[type="checkbox"]:checked'))
        .map((cb) => cb.value);
}

function setRefreshHighlighted(highlighted) {
    document.getElementById("refresh-requests-btn")
        ?.classList.toggle(REFRESH_HIGHLIGHT_CLASS, Boolean(highlighted));
}

function syncFilterDirtyState() {
    const currentChecked = getCheckedStatuses();
    const isDirty =
        currentChecked.length !== state.appliedStatuses.length ||
        currentChecked.some((val, idx) => val !== state.appliedStatuses[idx]);
    setRefreshHighlighted(isDirty);
}

function bindEvents() 
{
    document.getElementById("status-checklist")?.addEventListener("change", syncFilterDirtyState);

    document.getElementById("clear-filters-btn")?.addEventListener("click", () => {
        document.querySelectorAll('#status-checklist input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
        syncFilterDirtyState();
    });

    document.getElementById("refresh-requests-btn")?.addEventListener("click", async () => {
        setBanner();
        // Reset to page 1 when applying new filter selections, or reload current page if unchanged
        const nextStatuses = getCheckedStatuses();
        const filtersChanged = nextStatuses.length !== state.appliedStatuses.length || nextStatuses.some((val, idx) => val !== state.appliedStatuses[idx]);
        await loadRequests(filtersChanged ? 1 : state.currentPage, nextStatuses);
    });

    document.querySelector("#requests-pagination .btn-prev")?.addEventListener("click", async () => {
        if (state.currentPage <= 1) return;
        setBanner();
        await loadRequests(state.currentPage - 1, state.appliedStatuses);
    });

    document.querySelector("#requests-pagination .btn-next")?.addEventListener("click", async () => {
        if (!state.hasNextPage) return;
        setBanner();
        await loadRequests(state.currentPage + 1, state.appliedStatuses);
    });
}

// #endregion

window.addEventListener("DOMContentLoaded", async () => {
    bindEvents();

    const addressID = getAddressIdFromUrl();
    if (!addressID) {
        setBanner("Missing addressID in URL query parameters.");
        return;
    }

    state.addressID = addressID;
    setBanner();

    const token = sessionStorage.getItem(SSID_USER_TOKEN);

    try {
        await checkExistingSession();

        const addrRes = await fetch("http://localhost:5050/search/AddressID", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "AddressView.html"
            },
            body: JSON.stringify({
                [ADDRESS_TC.addressID]: state.addressID
            })
        });

        const addrResData = await addrRes.json().catch(() => ({}));
        if (!addrRes.ok || addrResData.success === false) {
            setBanner(addrResData.message || `Failed to load address (${addrRes.status}).`);
            return;
        }

        renderAddressDetails(addrResData.data);
        await loadRequests(1);
    } catch (err) {
        setBanner(err.message || "Unexpected error while loading address view.");
    }
});
// #endregion

// #region RENDER FUNCTIONALITY
function renderAddressDetails(addressData) 
{
    const addr = addressData?.address ?? addressData ?? {};

    const fields = {
        "addr-street": addr[ADDRESS_TC.street] ?? addr.street ?? "—",
        "addr-city": addr[ADDRESS_TC.city] ?? addr.city ?? "—",
        "addr-state": addr[ADDRESS_TC.state] ?? addr.state ?? "—",
        "addr-postal-code": addr[ADDRESS_TC.postalCode] ?? addr.postalCode ?? addr.zipCode ?? "—",
        "addr-country": "USA"
    };

    for (const [id, val] of Object.entries(fields)) {
        const el = document.getElementById(id);
        if (el) el.value = String(val || "—");
    }
}

function renderRequestsTable(rows) 
{
    const wrapper = document.getElementById("requests-table-container");
    if (!wrapper) return;

    wrapper.innerHTML = "";
    if (!rows.length) {
        wrapper.textContent = "No flooring requests found for this address.";
        return;
    }

    const columns = Object.keys(rows[0]).filter((col) => !HIDDEN_KEYS.has(col));
    const table = document.createElement("table");
    table.className = "data-table";

    const thead = document.createElement("thead");
    const trHead = document.createElement("tr");
    for (const col of columns) 
    {
        const th = document.createElement("th");
        th.textContent = formatHeaderLabel(col);
        trHead.appendChild(th);
    }
    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const row of rows) 
    {
        const tr = document.createElement("tr");
        for (const col of columns) 
        {
            const td = document.createElement("td");
            td.appendChild(createCellContent(col, row[col]));
            tr.appendChild(td);
        }
        tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    wrapper.appendChild(table);
}
// #endregion

async function loadRequests(page = 1) 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    state.currentPage = Math.max(1, Number(page) || 1);

    let res;
    try {
        res = await fetch(`http://localhost:5050/search/AddressFlooringRequests/${state.currentPage}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "AddressView.html"
            },
            body: JSON.stringify({
                [CLIENT_TC.clientID]: null, // Checked via sessionNumericalID on server for non-contractors
                [ADDRESS_TC.addressID]: state.addressID
            })
        });
    } catch (err) 
    {
        setBanner(`Network error loading flooring requests: ${err.message}`);
        return;
    }

    const resData = await res.json().catch(() => ({}));
    if (!res.ok || resData.success === false) {
        setBanner(resData.message || `Failed to load flooring requests (${res.status}).`);
        return;
    }

    const items = Array.isArray(resData.data) ? resData.data : [];
    state.hasNextPage = items.length > tableLimit;
    const pageRows = state.hasNextPage ? items.slice(0, tableLimit) : items;

    renderRequestsTable(pageRows);
    updatePaginationUI("#requests-pagination", state.currentPage, state.hasNextPage);
}

async function loadRequests(page = 1, statuses = state.appliedStatuses) 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const targetPage = Math.max(1, Number(page) || 1);

    let res;
    try {
        res = await fetch(`http://localhost:5050/search/AddressFlooringRequests/${targetPage}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "AddressView.html"
            },
            body: JSON.stringify({
                [CLIENT_TC.clientID]: null,
                [ADDRESS_TC.addressID]: state.addressID,
                statuses
            })
        });
    } 
    catch (err) 
    { setBanner(`Error loading flooring requests: ${err.message}`); return; }

    const resData = await res.json().catch(() => ({}));
    if (!res.ok || resData.success === false) {
        setBanner(resData.message || `Failed to load flooring requests (${res.status}).`);
        return;
    }

    const items = Array.isArray(resData.data) ? resData.data : [];
    state.currentPage = targetPage;
    state.appliedStatuses = [...statuses];
    state.hasNextPage = items.length > PAGE_SIZE;
    const pageRows = state.hasNextPage ? items.slice(0, PAGE_SIZE) : items;

    setRefreshHighlighted(false);
    renderRequestsTable(pageRows);
    updatePaginationUI("#requests-pagination", state.currentPage, state.hasNextPage);
}