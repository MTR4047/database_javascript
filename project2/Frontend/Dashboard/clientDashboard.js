import { ADDRESS_TC, CLIENT_TC, tableLimit } from "../../Public/constants.js";
import { getDashboardUrl, SSID_USER_TOKEN, SSID_USER_ID, fetchActiveRole, ROLES, fetchActiveClientID } from "../../Public/sessionMGMT.js";
import { setBanner, setRefreshHighlighted, setupHeaderUI, updatePaginationUI } from "../Stylesheets/generalUIElements.js";

const MASKED_CARD_RE = /^\*+\d{4}$/;
const MASKED_CVV_RE = /^\*+$/;
const SECONDARY_ADDR_PAGE_SIZE = 10;
const PORTAL_PAGE_SIZE = tableLimit;
const PORTAL_HIDDEN_KEYS = new Set([ADDRESS_TC.addressID, CLIENT_TC.clientID]);

const state = {
    targetClientID: null,
    passwordUnlocked: false,
    verifiedOldPassword: "",
    loadedProfile: null,
    loadedPrimaryAddress: null,
    secondaryPage: 1,
    hasNextSecondaryPage: false,
    portalPage: 1,
    hasNextPortalPage: false,
    appliedPortalStatuses: []
};

// #region BANNER & HEADER SETUP
function setSectionMessage(elementId, message = "", isError = false) 
{
    const el = document.getElementById(elementId);
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("error-message", Boolean(message && isError));
}

function getClientIdFromUrl() 
{
    const params = new URLSearchParams(window.location.search);
    const raw = params.get(CLIENT_TC.clientID) || params.get("clientID");
    return raw && String(raw).trim() !== "" ? String(raw).trim() : null;
}

async function initHeader() {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);
    const role = await fetchActiveRole(token, user);
    
    const dashboardLink = role === ROLES.CLIENT ? undefined:`./${getDashboardUrl(role)}`;
    setupHeaderUI(user, "../index.html", dashboardLink);
}
// #endregion

// #region PROFILE, CARD & PRIMARY ADDRESS RENDERING
function parseExpiration(rawExp) 
{
    if (!rawExp) return { mm: "", yy: "" };
    const str = String(rawExp).trim();
    const match = str.match(/^(\d{1,2})\s*[\/\-]\s*(\d{2,4})$/);
    if (match) {
        return {
            mm: String(Number(match[1])),
            yy: String(match[2].slice(-2))
        };
    }
    return { mm: "", yy: "" };
}

function lockPasswordBox() 
{
    state.passwordUnlocked = false;
    state.verifiedOldPassword = "";

    const fieldset = document.getElementById("password-change-box");
    const newPassInput = document.getElementById("new-password-input");
    const legend = fieldset?.querySelector("legend");

    if (newPassInput) 
    {
        newPassInput.value = "";
        newPassInput.disabled = true;
    }
    if (legend) { legend.textContent = "Password (Locked)"; }
}

function unlockPasswordBox(oldPassword) 
{
    state.passwordUnlocked = true;
    state.verifiedOldPassword = oldPassword;

    const fieldset = document.getElementById("password-change-box");
    const newPassInput = document.getElementById("new-password-input");
    const legend = fieldset?.querySelector("legend");

    if (newPassInput) 
    {
        newPassInput.disabled = false;
        newPassInput.focus();
    }
    if (legend) 
    { legend.textContent = "Password (Unlocked)"; }
}

function setSelectValueWithFallback(selectEl, value) 
{
    if (!selectEl) return;
    const strVal = value != null ? String(value).trim() : "";
    if (!strVal) {
        selectEl.value = "";
        return;
    }
    const hasOption = Array.from(selectEl.options).some((opt) => opt.value === strVal);
    if (!hasOption) {
        const opt = document.createElement("option");
        opt.value = strVal;
        opt.textContent = strVal;
        selectEl.appendChild(opt);
    }
    selectEl.value = strVal;
}

function renderProfileAndCard(profile = {}) {
    state.loadedProfile = profile;

    const firstEl = document.getElementById("prof-first-name");
    const lastEl = document.getElementById("prof-last-name");
    const emailEl = document.getElementById("prof-email");
    const phoneEl = document.getElementById("prof-phone");

    if (firstEl) firstEl.value = profile[CLIENT_TC.firstName];
    if (lastEl) lastEl.value = profile[CLIENT_TC.lastName];
    if (emailEl) emailEl.value = profile[CLIENT_TC.email] ?? profile.email ?? "";
    if (phoneEl) phoneEl.value = profile[CLIENT_TC.phoneNumber] ?? profile.phone ?? "";

    // Card fields: masked number (except last 4), masked CVV, and MM/YY expiration
    const cardNumEl = document.getElementById("card-number-input");
    const cardCvvEl = document.getElementById("card-cvv-input");
    const expMmEl = document.getElementById("card-exp-mm");
    const expYyEl = document.getElementById("card-exp-yy");

    const rawCard = profile[CLIENT_TC.cardNumber] ?? "";
    const rawCvv = profile[CLIENT_TC.cardCVV] ?? "***";
    const { mm, yy } = parseExpiration(profile[CLIENT_TC.cardExpiration]);

    if (cardNumEl) cardNumEl.value = rawCard || "************";
    if (cardCvvEl) cardCvvEl.value = rawCvv || "***";
    if (expMmEl) expMmEl.value = mm;
    if (expYyEl) expYyEl.value = yy;

    lockPasswordBox();
}

function renderPrimaryAddress(addr) 
{
    state.loadedPrimaryAddress = addr || null;

    const streetEl = document.getElementById("primary-street");
    const cityEl = document.getElementById("primary-city");
    const stateEl = document.getElementById("primary-state");
    const postalEl = document.getElementById("primary-postal");
    const countryEl = document.getElementById("primary-country");
    const projectSlot = document.getElementById("primary-latest-project-slot");

    if (streetEl) streetEl.value = addr?.[ADDRESS_TC.street] ?? addr?.street ?? "";
    if (cityEl) cityEl.value = addr?.[ADDRESS_TC.city] ?? addr?.city ?? "";
    if (stateEl) stateEl.value = addr?.[ADDRESS_TC.state] ?? addr?.state ?? "";
    if (postalEl) postalEl.value = addr?.[ADDRESS_TC.postalCode] ?? addr?.postalCode ?? "";
    if (countryEl) countryEl.value = "United States";

    if (projectSlot) 
    {
        projectSlot.innerHTML = "";
        const latestProjID = addr?.latestProjectID ?? null;
        if (latestProjID != null && String(latestProjID).trim() !== "") 
        {
            const link = document.createElement("a");
            link.href = `../Flooring/flooringProjectDetails.html?flooringProjectID=${encodeURIComponent(latestProjID)}`;
            link.textContent = `Latest Project (#${latestProjID})`;
            projectSlot.appendChild(link);
        } 
        else 
        { projectSlot.textContent = "No associated flooring project"; }
    }
}

function renderSecondaryAddresses(rows = []) 
{
    const container = document.getElementById("secondary-addresses-container");
    if (!container) return;

    container.innerHTML = "";
    if (!rows.length) {
        container.textContent = "No secondary addresses found.";
        return;
    }

    const list = document.createElement("ul");
    list.className = "secondary-address-list";

    for (const addr of rows) {
        const addrID = addr?.[ADDRESS_TC.addressID] ?? addr?.addressID;
        const street = addr?.[ADDRESS_TC.street] ?? addr?.street ?? "—";
        const city = addr?.[ADDRESS_TC.city] ?? addr?.city ?? "—";
        const st = addr?.[ADDRESS_TC.state] ?? addr?.state ?? "—";
        const zip = addr?.[ADDRESS_TC.postalCode] ?? addr?.postalCode ?? "—";
        const formattedAddr = `${street}, ${city}, ${st} ${zip}`;

        const li = document.createElement("li");
        li.className = "secondary-address-item";

        const addrLink = document.createElement("a");
        addrLink.href = `./AddressView.html?${encodeURIComponent(ADDRESS_TC.addressID)}=${encodeURIComponent(addrID)}`;
        addrLink.textContent = formattedAddr;

        const sep = document.createTextNode(" — ");
        const projectEl = buildLatestProjectElement(addr?.latestProjectID ?? null);

        li.appendChild(addrLink);
        li.appendChild(sep);
        li.appendChild(projectEl);
        list.appendChild(li);
    }

    container.appendChild(list);
}

// #endregion

// #region FLOORING REQUESTS PORTAL (similar to AddressView.html)
function buildLatestProjectElement(latestProjID) 
{
    if (latestProjID == null || String(latestProjID).trim() === "") {
        return document.createTextNode("No associated flooring project");
    }
    const link = document.createElement("a");
    link.href = `../Flooring/flooringProjectDetails.html?flooringProjectID=${encodeURIComponent(latestProjID)}`;
    link.textContent = `Latest Project (#${latestProjID})`;
    return link;
}

function createPortalActionsCell(row) 
{
    const wrapper = document.createElement("div");
    wrapper.className = "row-actions";

    const projID = row.projectID ?? row.requestID ?? null;
    const addrID = row[ADDRESS_TC.serviceAddressID] ?? row[ADDRESS_TC.addressID] ?? row.serviceAddressID ?? row.addressID ?? null;

    if (projID != null && String(projID).trim() !== "") {
        const projLink = document.createElement("a");
        projLink.href = `../Flooring/FlooringRequestProject.html?flooringProjectID=${encodeURIComponent(projID)}`;
        projLink.textContent = "[View Project Details]";
        projLink.className = "action-link";
        wrapper.appendChild(projLink);
    }

    if (addrID != null && String(addrID).trim() !== "") {
        if (wrapper.childNodes.length > 0) {
            wrapper.appendChild(document.createTextNode(" "));
        }

        const addrLink = document.createElement("a");
        addrLink.href = `./AddressView.html?${encodeURIComponent(ADDRESS_TC.addressID)}=${encodeURIComponent(addrID)}`;
        addrLink.textContent = "[View Address Details]";
        addrLink.className = "action-link";
        wrapper.appendChild(addrLink);
    }

    if (!wrapper.childNodes.length) {
        wrapper.textContent = "—";
    }

    return wrapper;
}

function renderProjectsPortalTable(rows = []) 
{
    const container = document.getElementById("projects-portal-container");
    if (!container) return;

    container.innerHTML = "";
    if (!rows.length) 
    {
        container.textContent = "No flooring projects found matching the selected filters.";
        return;
    }

    const columns = Object.keys(rows[0]).filter((col) => !PORTAL_HIDDEN_KEYS.has(col));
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

    const thActions = document.createElement("th");
    thActions.textContent = "Actions";
    trHead.appendChild(thActions);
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

        const tdActions = document.createElement("td");
        tdActions.appendChild(createPortalActionsCell(row));
        tr.appendChild(tdActions);
        tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    container.appendChild(table);
}

async function loadProjectsPortal(page = 1, statuses = state.appliedPortalStatuses) 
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
                "html-origin": "clientDashboard.html"
            },
            body: JSON.stringify({
                [CLIENT_TC.clientID]: state.targetClientID,
                [ADDRESS_TC.addressID]: null,
                omitServiceAddress: false,
                omitPrimaryColumn: true,
                omitProjectID: false,
                statuses
            })
        });
    } 
    catch (err) 
    { setBanner(`Error loading flooring projects: ${err.message}`); return; }

    const resJSON = await res.json().catch(() => ({}));
    if (!res.ok || resJSON.success === false) {
        setBanner(resJSON.message || `Failed to load flooring projects (${res.status}).`);
        return;
    }

    const items = Array.isArray(resJSON.data) ? resJSON.data : [];
    state.portalPage = targetPage;
    state.appliedPortalStatuses = [...statuses];
    state.hasNextPortalPage = items.length > PORTAL_PAGE_SIZE;
    const pageRows = state.hasNextPortalPage ? items.slice(0, PORTAL_PAGE_SIZE) : items;

    setRefreshHighlighted(false, `refresh-requests-btn`, `btn-secondary`);
    renderProjectsPortalTable(pageRows);
    updatePaginationUI("#projects-portal-pagination", state.portalPage, state.hasNextPortalPage);
}

// #endregion

// #region DATA FETCHING & DIFFERENTIATED UPDATES
async function loadClientProfileSection() 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);
    const payload = state.targetClientID ? { [CLIENT_TC.clientID]: state.targetClientID } : { [CLIENT_TC.clientID]: await fetchActiveClientID(token, user) };

    let res;
    try {
        res = await fetch(`http://localhost:5050/client/getProfile`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "clientDashboard.html"
            },
            body: JSON.stringify(payload)
        });
    } 
    catch (err) 
    { setBanner(`Error loading profile: ${err.message}`); return; }

    const resJSON = await res.json().catch(() => ({}));
    if (!res.ok || resJSON.success === false) 
    { setBanner(resJSON.message || `Failed to load client profile (${res.status}).`); return; }

    renderProfileAndCard(resJSON.data?.profile || {});
    renderPrimaryAddress(resJSON.data?.primaryAddress || null);
}

async function loadSecondaryAddresses(page = 1) 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const targetPage = Math.max(1, Number(page) || 1);
    const payload = state.targetClientID ? { [CLIENT_TC.clientID]: state.targetClientID } : {};

    let res;
    try {
        res = await fetch(`http://localhost:5050"/client/getSecondaryAddresses/${targetPage}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "clientDashboard.html"
            },
            body: JSON.stringify(payload)
        });
    } 
    catch (err) 
    {
        setBanner(`Error loading secondary addresses: ${err.message}`);
        return;
    }

    const resJSON = await res.json().catch(() => ({}));
    if (!res.ok || resJSON.success === false) {
        setBanner(resJSON.message || `Failed to load secondary addresses (${res.status}).`);
        return;
    }

    const items = Array.isArray(resJSON.data) ? resJSON.data : [];
    state.secondaryPage = targetPage;
    state.hasNextSecondaryPage = items.length > SECONDARY_ADDR_PAGE_SIZE;
    const pageRows = state.hasNextSecondaryPage ? items.slice(0, SECONDARY_ADDR_PAGE_SIZE) : items;

    renderSecondaryAddresses(pageRows);
    updatePaginationUI("#secondary-addresses-pagination", state.secondaryPage, state.hasNextSecondaryPage);
}

async function sendUpdateDetails(section, updates, messageElementId) 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);

    let res;
    try {
        res = await fetch(`http://localhost:5050/client/updateDetails`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "clientDashboard.html"
            },
            body: JSON.stringify({
                [CLIENT_TC.clientID]: state.targetClientID,
                section,
                updates
            })
        });
    } 
    catch (err) 
    {
        setSectionMessage(messageElementId, `Network error saving ${section}: ${err.message}`, true);
        return false;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
        setSectionMessage(messageElementId, data.message || `Update failed (${res.status}).`, true);
        return false;
    }

    setSectionMessage(messageElementId, data.message || "Saved successfully.", false);
    return true;
}

function bindProfileAndCardEvents() 
{
    // 1. Unlock password field only after current password is entered & verified
    document.getElementById("unlock-password-btn")?.addEventListener("click", async () => {
        const oldPassEl = document.getElementById("current-password-input");
        const oldPassword = oldPassEl?.value || "";

        if (!oldPassword.trim()) {
            setSectionMessage("profile-message", "Please enter your current password first.", true);
            return;
        }

        // Verify current password via backend before unlocking new password input
        const token = sessionStorage.getItem(SSID_USER_TOKEN);
        try {
            const res = await fetch(`http://localhost:5050/client/verifyPassword`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    [SSID_USER_TOKEN]: token
                },
                body: JSON.stringify({
                    [CLIENT_TC.clientID]: state.targetClientID,
                    currentPassword: oldPassword
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.success === false || data.valid === false) 
            {
                setSectionMessage("profile-message", data.message || "Current password is incorrect.", true);
                return;
            }

            unlockPasswordBox(oldPassword);
            setSectionMessage("profile-message", "Password field unlocked. Enter a new password and save.", false);
        } 
        catch (err)
        { setSectionMessage("profile-message", `Error verifying password: ${err.message}`, true); }
    });

    // Re-lock if user clears current password while editing
    document.getElementById("current-password-input")?.addEventListener("input", (e) => {
        if (!e.target.value && state.passwordUnlocked) {
            lockPasswordBox();
        }
    });

    // 2. Profile form submit (name, email, phone, and optional unlocked password)
    document.getElementById("client-profile-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        setSectionMessage("profile-message", "");

        const firstName = document.getElementById("prof-first-name")?.value.trim() || "";
        const lastName = document.getElementById("prof-last-name")?.value.trim() || "";
        const fullName = `${firstName} ${lastName}`.trim();
        const email = document.getElementById("prof-email")?.value.trim() || "";
        const phoneNumber = document.getElementById("prof-phone")?.value.trim() || "";

        const updates = {
            [CLIENT_TC.name]: fullName,
            [CLIENT_TC.email]: email,
            [CLIENT_TC.phoneNumber]: phoneNumber
        };

        const newPassEl = document.getElementById("new-password-input");
        const newPassword = newPassEl?.value || "";
        if (newPassword) {
            if (!state.passwordUnlocked || !state.verifiedOldPassword) {
                setSectionMessage("profile-message", "Unlock password with your current password before changing it.", true);
                return;
            }
            updates.currentPassword = state.verifiedOldPassword;
            updates.newPassword = newPassword;
        }

        const ok = await sendUpdateDetails("profile", updates, "profile-message");
        if (ok) {
            lockPasswordBox();
            if (document.getElementById("current-password-input")) {
                document.getElementById("current-password-input").value = "";
            }
            await loadClientProfileSection();
        }
    });

    // 3. Payment card submit (only send card number / CVV if user replaced masked values)
    document.getElementById("payment-method-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        setSectionMessage("payment-message", "");

        const rawCard = document.getElementById("card-number-input")?.value.trim() || "";
        const rawCvv = document.getElementById("card-cvv-input")?.value.trim() || "";
        const expMm = String(document.getElementById("card-exp-mm")?.value || "").trim().padStart(2, "0");
        const expYy = String(document.getElementById("card-exp-yy")?.value || "").trim().padStart(2, "0");

        const updates = {
            [CLIENT_TC.cardExpiration]: `${expMm}/${expYy}`
        };

        // Only send card number if not still masked (e.g., ************1234)
        if (rawCard && !MASKED_CARD_RE.test(rawCard)) {
            updates[CLIENT_TC.cardNumber] = rawCard;
        }

        // Only send CVV if not still asterisks (***)
        if (rawCvv && !MASKED_CVV_RE.test(rawCvv)) {
            updates[CLIENT_TC.cardCVV] = rawCvv;
        }

        const ok = await sendUpdateDetails("payment", updates, "payment-message");
        if (ok) {
            await loadClientProfileSection();
        }
    });

    // 4. Primary address submit
    document.getElementById("primary-address-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        setSectionMessage("primary-address-message", "");

        const updates = {
            [ADDRESS_TC.addressID]: state.loadedPrimaryAddress?.[ADDRESS_TC.addressID] ?? state.loadedPrimaryAddress?.addressID ?? null,
            [ADDRESS_TC.street]: document.getElementById("primary-street")?.value.trim() || "",
            [ADDRESS_TC.city]: document.getElementById("primary-city")?.value.trim() || "",
            [ADDRESS_TC.state]: document.getElementById("primary-state")?.value || "",
            [ADDRESS_TC.postalCode]: document.getElementById("primary-postal")?.value.trim() || ""
        };

        const ok = await sendUpdateDetails("primaryAddress", updates, "primary-address-message");
        if (ok) {
            await loadClientProfileSection();
        }
    });

    // 5. Secondary addresses pagination
    document.querySelector("#secondary-addresses-pagination .btn-prev")?.addEventListener("click", async () => {
        if (state.secondaryPage <= 1) return;
        await loadSecondaryAddresses(state.secondaryPage - 1);
    });

    document.querySelector("#secondary-addresses-pagination .btn-next")?.addEventListener("click", async () => {
        if (!state.hasNextSecondaryPage) return;
        await loadSecondaryAddresses(state.secondaryPage + 1);
    });
}

function bindProjectsPortalEvents() {
    document.getElementById("status-checklist")?.addEventListener("change", () => {
        syncFilterDirtyState(state.appliedPortalStatuses);
    });

    document.getElementById("clear-filters-btn")?.addEventListener("click", () => {
        document.querySelectorAll('#status-checklist input[type="checkbox"]').forEach((cb) => {
            cb.checked = false;
        });
        syncFilterDirtyState(state.appliedPortalStatuses);
    });

    document.getElementById("refresh-requests-btn")?.addEventListener("click", async () => {
        setBanner();
        const nextStatuses = getCheckedStatuses();
        const filtersChanged =
            nextStatuses.length !== state.appliedPortalStatuses.length ||
            nextStatuses.some((val, idx) => val !== state.appliedPortalStatuses[idx]);
        await loadProjectsPortal(filtersChanged ? 1 : state.portalPage, nextStatuses);
    });

    document.querySelector("#projects-portal-pagination .btn-prev")?.addEventListener("click", async () => {
        if (state.portalPage <= 1) return;
        setBanner();
        await loadProjectsPortal(state.portalPage - 1, state.appliedPortalStatuses);
    });

    document.querySelector("#projects-portal-pagination .btn-next")?.addEventListener("click", async () => {
        if (!state.hasNextPortalPage) return;
        setBanner();
        await loadProjectsPortal(state.portalPage + 1, state.appliedPortalStatuses);
    });
}
// #endregion

window.addEventListener("DOMContentLoaded", async () => {
    setBanner();
    state.targetClientID = getClientIdFromUrl();

    // Empty link to flooring products, IF a project ID is not provided in the URL, checkExistingSession() would handle if a new flooring project is to be added
    const newReqLink = document.getElementById("new-flooring-request-link");
    if (newReqLink && state.targetClientID) {
        newReqLink.href = `../Flooring/flooringProducts.html`;
    }

    try 
    {
        await initHeader();
        bindProfileAndCardEvents();
        bindProjectsPortalEvents();
        
        await Promise.all([
            loadClientProfileSection(),
            loadSecondaryAddresses(1),
            loadProjectsPortal(1, [])
        ]);
    } 
    catch (err) 
    {
        setBanner(err.message || "Failed to initialize client dashboard.");
    }
});