import { QUOTE_ITEM_TC, QUOTE_ITEM_TN, QUOTE_TC, QUOTE_TN, QUOTE_ITEM_TC_ALIAS, QUOTE_TC_ALIAS, ADDRESS_TC, sanitizeInteger, FLOORING_REQUEST_TC } from "../../Public/constants.js";
import { fetchActiveRole, getDashboardUrl, removeSessionStorageContents, ROLES, signOutBackend, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { createCellContent, formatHeaderLabel, setBanner, setupHeaderUI, updatePaginationUI, populateStateDropdown } from "../Stylesheets/generalUIElements.js";
import { refreshRoomsAndPhotos } from "./roomsAndPhotos.js";

async function checkExistingSession() {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);

    const role = await fetchActiveRole(token, user);
    const dashboardLink = `../Dashboard/${getDashboardUrl(role)}`;
    setupHeaderUI(user, "../index.html", dashboardLink);
}

const state = {
    [ADDRESS_TC.addressID]: null,
    [FLOORING_REQUEST_TC.requestID]: null,
    request: null,          // the FlooringRequest row as last loaded
    permissions: null,      // { role, canEdit, canCancel, canReject, requestOpen } from POST /search/RequestID

    quotes: {
        currentBatch: 1,
        index: 0,
        items: [],
        total: 0
    },

    bills: {
        currentBatch: 1,
        index: 0,
        items: [],
        total: 0
    }
}

window.addEventListener("DOMContentLoaded", async () => {

});

// #region FLOORING PROJECT DETAILS (URL PROVIDED)

// #region Project Overview Details

const req_detail_id = document.getElementById("req-detail-id");
const req_detail_client_id = document.getElementById("req-detail-client-id");
const req_detail_address_id = document.getElementById("req-detail-address-id");
const req_detail_submitted_at = document.getElementById("req-detail-submitted-at");
const req_detail_start_date = document.getElementById("req-detail-start-date");
const req_detail_end_Date = document.getElementById("req-detail-end-date");
const req_detail_status = document.getElementById("req-detail-status");
const req_detail_notes = document.getElementById("req-detail-notes");

function getRequestIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return params.get(FLOORING_REQUEST_TC.requestID) ?? params.get("flooringProjectID") ?? params.get("requestID");
}

async function acquireAndSetProjectRequestDetails(requestID) {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);

    try {
        const requestRes = await fetch("http://localhost:5050/search/RequestID", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "FlooringProjectDetails.html"
            },
            body: JSON.stringify({
                [FLOORING_REQUEST_TC.requestID]: requestID
            })
        });

        const requestResData = await requestRes.json().catch(() => ({}));
        if (!requestRes.ok || requestResData.success === false) {
            setBanner(requestResData.message || requestResData.error || `Failed to load flooring request details (${requestRes.status}).`);
            applyRolePermissions(null);
            return null;
        }

        const req = requestResData.data?.flooringRequestData ?? requestResData.data ?? {};
        state[FLOORING_REQUEST_TC.requestID] = sanitizeInteger(
            req[FLOORING_REQUEST_TC.requestID] ?? req.requestID,
            true
        );

        state.request = req;
        state.permissions = requestResData.data?.permissions ?? null;
        renderFlooringRequestDetails(req);
        applyRolePermissions(state.permissions);

        const addressID = sanitizeInteger(
            req[FLOORING_REQUEST_TC.serviceAddressID] ?? req.addressID,
            true
        );
        if (addressID) {
            await acquireAndSetAddressDetails(addressID);
        }

        return req;
    } catch (err) {
        setBanner(err.message || "Unexpected error while loading flooring request overview details.");
        return null;
    }
}

function renderFlooringRequestDetails(flooringRequestData) {
    const req = flooringRequestData?.flooringRequestData ?? flooringRequestData ?? {};

    const textFields = {
        "req-detail-id": req[FLOORING_REQUEST_TC.requestID] ?? req.requestID,
        "req-detail-client-id": req[FLOORING_REQUEST_TC.clientID] ?? req.clientID,
        "req-detail-address-id": req[FLOORING_REQUEST_TC.serviceAddressID] ?? req.addressID,
        "req-detail-submitted-at": formatDateTime(req[FLOORING_REQUEST_TC.submittedAt] ?? req.submittedAt),
        "req-detail-status": req[FLOORING_REQUEST_TC.status] ?? req.status
    };

    for (const [id, val] of Object.entries(textFields)) {
        const el = document.getElementById(id);
        if (el) el.textContent = val != null && String(val).trim() !== "" ? String(val) : "—";
    }

    // <input type="date"> needs 'YYYY-MM-DD' in .value
    if (req_detail_start_date) req_detail_start_date.value = toDateInputValue(req[FLOORING_REQUEST_TC.preferredStartDate] ?? req.preferredStartDate);
    if (req_detail_end_Date) req_detail_end_Date.value = toDateInputValue(req[FLOORING_REQUEST_TC.preferredEndDate] ?? req.preferredEndDate);

    const budgetEl = document.getElementById("req-detail-budget");
    if (budgetEl) {
        const rawBudget = req[FLOORING_REQUEST_TC.proposedBudget] ?? req.proposedBudget;
        const hasBudget = rawBudget != null && String(rawBudget).trim() !== "";
        const displayBudget = hasBudget ? String(rawBudget) : (budgetEl.tagName === "INPUT" ? "" : "—");
        if ("value" in budgetEl && budgetEl.tagName !== "SPAN") {
            budgetEl.value = displayBudget;
        } else {
            budgetEl.textContent = displayBudget;
        }
    }

    const notesEl = document.getElementById("req-detail-notes");
    if (notesEl) {
        notesEl.value = req[FLOORING_REQUEST_TC.notes] ?? req.notes ?? "";
    }

    const rejectionReason = req[FLOORING_REQUEST_TC.rejectionReason] ?? req.rejectionReason;
    const rejectionContainer = document.getElementById("rejection-reason-container");
    const rejectionText = document.getElementById("req-detail-rejection-reason");
    if (rejectionContainer && rejectionText) {
        if (rejectionReason && String(rejectionReason).trim() !== "") {
            rejectionText.textContent = String(rejectionReason);
            rejectionContainer.hidden = false;
        } else {
            rejectionText.textContent = "—";
            rejectionContainer.hidden = true;
        }
    }
}

// #endregion

// #region ADDRESS

const addr_street = document.getElementById("addr-street");
const addr_city = document.getElementById("addr-city");
const addr_state = document.getElementById("addr-state");
const addr_postal_code = document.getElementById("addr-postal-code");
const addr_country = document.getElementById("addr-country");

async function acquireAndSetAddressDetails(addressID) 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);

    try {
        const addrRes = await fetch("http://localhost:5050/search/AddressID", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "FlooringProjectDetails.html"
            },
            body: JSON.stringify({
                [ADDRESS_TC.addressID]: addressID
            })
        });

        const addrResData = await addrRes.json().catch(() => ({}));
        if (!addrRes.ok || addrResData.success === false) {
            setBanner(addrResData.message || `Failed to load address (${addrRes.status}).`);
            return;
        }

        const addr = addrResData.data?.address ?? addrResData.data ?? {};
        state[ADDRESS_TC.addressID] = sanitizeInteger(addr[ADDRESS_TC.addressID] ?? addr.addressID ?? addressID, true);

        renderAddressDetails(addr);
    } 
    catch (err) 
    {
        setBanner(err.message || "Unexpected error while loading address view.");
    }
}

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

    populateStateDropdown(addr_state)

    for (const [id, val] of Object.entries(fields)) {
        const el = document.getElementById(id);
        if (el) el.value = String(val || "—");
    }
}

// #endregion

// #region EDITING BY ROLE (client edits/cancels, Anna rejects)

/** A MySQL DATE as it arrives in JSON ("2026-12-20T05:00:00.000Z" or "2026-12-20") -> "2026-12-20" for a date input.
 * The server's Date is local midnight, so the local calendar day is the right one. */
function toDateInputValue(val) {
    if (val == null || String(val).trim() === "") return "";
    const text = String(val);
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const d = new Date(text);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDateTime(val) {
    if (val == null || String(val).trim() === "") return "";
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString();
}

function setStatusText(elementId, text = "", isError = false) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("error-message", Boolean(isError));
}

function makeButton(id, label, className, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = id;
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
}

/** Sends JSON to the server with the session token. Returns { ok, data, message }. */
async function sendJson(method, path, body) {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    try {
        const res = await fetch(`http://localhost:5050${path}`, {
            method,
            headers: { "Content-Type": "application/json", [SSID_USER_TOKEN]: token, "html-origin": "FlooringProjectDetails.html" },
            body: JSON.stringify(body)
        });
        const json = await res.json().catch(() => ({}));
        const ok = res.ok && json.success !== false;
        return { ok, data: json.data, message: json.message || json.error || (ok ? "" : `Request failed (${res.status}).`) };
    } catch (err) {
        return { ok: false, data: null, message: err?.message || "Network error." };
    }
}

const CLIENT_EDITABLE_IDS = [
    "addr-street", "addr-city", "addr-state", "addr-postal-code",
    "req-detail-start-date", "req-detail-end-date", "req-detail-budget", "req-detail-notes"
];

/** Locks or unlocks the address and overview inputs for this viewer and shows the matching buttons.
 * Only the owning client may edit, and only while the request is open with no accepted quote.
 * Anna sees everything read-only, plus the rejection panel while the request is open. */
function applyRolePermissions(permissions) {
    const canEdit = Boolean(permissions?.canEdit);

    for (const id of CLIENT_EDITABLE_IDS) {
        const el = document.getElementById(id);
        if (el) el.disabled = !canEdit;
    }

    // Client buttons
    const addressActions = document.getElementById("address-actions-container");
    const requestActions = document.getElementById("request-actions-container");
    if (addressActions) {
        addressActions.replaceChildren();
        if (canEdit) addressActions.append(makeButton("save-address-btn", "Save Address", "btn-primary", saveAddress));
    }
    if (requestActions) {
        requestActions.replaceChildren();
        if (canEdit) requestActions.append(makeButton("save-request-btn", "Save Request Details", "btn-primary", saveRequestDetails));
        if (permissions?.canCancel) requestActions.append(makeButton("cancel-request-btn", "Cancel Request", "btn-danger", cancelRequest));
    }

    if (permissions?.role === ROLES.CLIENT && !canEdit) {
        const status = state.request?.[FLOORING_REQUEST_TC.status] ?? "closed";
        setStatusText("request-message", `This request is ${status}${status === "negotiating" ? " with an accepted quote" : ""}, so its details can no longer change.`);
    }

    renderRejectionPanel(permissions);
}

/** Anna's "Request Decision / Rejection" panel: a reason box and a Reject button while the request is open. */
function renderRejectionPanel(permissions) {
    const card = document.getElementById("admin-rejection-card");
    const controls = document.getElementById("admin-rejection-controls");
    if (!card || !controls) return;

    const isContractor = permissions?.role === ROLES.CONTRACTOR;
    card.hidden = !isContractor;
    controls.replaceChildren();
    if (!isContractor) return;

    if (!permissions.canReject) {
        const status = state.request?.[FLOORING_REQUEST_TC.status] ?? "closed";
        setStatusText("rejection-message", `This request is ${status}${status === "negotiating" ? " with an accepted quote" : ""}, so it can no longer be rejected.`);
        return;
    }

    const label = document.createElement("label");
    label.htmlFor = "rejection-reason-input";
    label.className = "detail-label";
    label.textContent = "Reason for rejecting (the client will see this):";

    const reason = document.createElement("textarea");
    reason.id = "rejection-reason-input";
    reason.rows = 3;
    reason.placeholder = "e.g. We do not service this area.";

    controls.append(label, reason, makeButton("reject-request-btn", "Reject Request", "btn-danger", rejectRequest));
    setStatusText("rejection-message", "");
}

/** After a change: show the new row, re-apply the locks, and reload rooms and photos (they lock with the request). */
async function afterRequestChanged(updatedRequest) {
    if (updatedRequest) state.request = updatedRequest;
    await acquireAndSetProjectRequestDetails(state[FLOORING_REQUEST_TC.requestID]);
    await refreshRoomsAndPhotos();
    // The quotes section (quotesSection.js) reloads too: cancelling or rejecting closes the open quotes
    window.dispatchEvent(new CustomEvent("flooring-request-changed", { detail: { source: "details" } }));
}

// A quote was sent or accepted (quotesSection.js): the status changed, and accepting locks the details, rooms and photos
window.addEventListener("flooring-request-changed", async (event) => {
    if (event.detail?.source !== "quotes" || !state[FLOORING_REQUEST_TC.requestID]) return;
    await acquireAndSetProjectRequestDetails(state[FLOORING_REQUEST_TC.requestID]);
    await refreshRoomsAndPhotos();
});

async function saveRequestDetails() {
    setStatusText("request-message", "");
    const start = req_detail_start_date?.value ?? "";
    const end = req_detail_end_Date?.value ?? "";
    const budget = document.getElementById("req-detail-budget")?.value ?? "";

    if (!start) return setStatusText("request-message", "Enter a preferred start date.", true);
    if (end && end < start) return setStatusText("request-message", "The preferred end date cannot be before the start date.", true);
    if (!(Number(budget) > 0)) return setStatusText("request-message", "Enter a budget greater than $0.", true);

    const changes = {
        [FLOORING_REQUEST_TC.preferredStartDate]: start,
        [FLOORING_REQUEST_TC.preferredEndDate]: end,
        [FLOORING_REQUEST_TC.proposedBudget]: Number(budget),
        [FLOORING_REQUEST_TC.notes]: req_detail_notes?.value ?? ""
    };

    const btn = document.getElementById("save-request-btn");
    if (btn) btn.disabled = true;
    const result = await sendJson("PATCH", "/update/FlooringRequest", { [FLOORING_REQUEST_TC.requestID]: state[FLOORING_REQUEST_TC.requestID], changes });
    if (btn) btn.disabled = false;

    if (!result.ok) return setStatusText("request-message", result.message, true);
    await afterRequestChanged(result.data?.flooringRequestData);
    setStatusText("request-message", "Request details saved.");
}

async function cancelRequest() {
    setStatusText("request-message", "");
    if (!window.confirm("Cancel this flooring request? This cannot be undone.")) return;

    const result = await sendJson("PATCH", "/update/FlooringRequest/cancel", { [FLOORING_REQUEST_TC.requestID]: state[FLOORING_REQUEST_TC.requestID] });
    if (!result.ok) return setStatusText("request-message", result.message, true);
    await afterRequestChanged(result.data?.flooringRequestData);
    setStatusText("request-message", "This request has been cancelled.");
    setStatusText("address-message", "");
}

async function saveAddress() {
    setStatusText("address-message", "");
    const body = {
        [FLOORING_REQUEST_TC.requestID]: state[FLOORING_REQUEST_TC.requestID],
        [ADDRESS_TC.street]: addr_street?.value.trim() ?? "",
        [ADDRESS_TC.city]: addr_city?.value.trim() ?? "",
        [ADDRESS_TC.state]: addr_state?.value.trim().toUpperCase() ?? "",
        [ADDRESS_TC.postalCode]: addr_postal_code?.value.trim() ?? ""
    };
    if (!body[ADDRESS_TC.street] || !body[ADDRESS_TC.city] || !/^[A-Z]{2}$/.test(body[ADDRESS_TC.state]) || !body[ADDRESS_TC.postalCode])
    { return setStatusText("address-message", "Fill out street, city, a 2-letter state and postal code.", true); }

    const btn = document.getElementById("save-address-btn");
    if (btn) btn.disabled = true;
    const result = await sendJson("POST", "/flooringRequest/client/editAddress", body);
    if (btn) btn.disabled = false;

    if (!result.ok) return setStatusText("address-message", result.message, true);
    await afterRequestChanged(null);
    setStatusText("address-message", "Address saved.");
}

async function rejectRequest() {
    setStatusText("rejection-message", "");
    const reason = document.getElementById("rejection-reason-input")?.value.trim() ?? "";
    if (!reason) return setStatusText("rejection-message", "Enter a reason for the rejection.", true);
    if (!window.confirm("Reject this request? The client will see your reason.")) return;

    const result = await sendJson("PATCH", "/update/FlooringRequest/reject", { [FLOORING_REQUEST_TC.requestID]: state[FLOORING_REQUEST_TC.requestID], [FLOORING_REQUEST_TC.rejectionReason]: reason });
    if (!result.ok) return setStatusText("rejection-message", result.message, true);
    await afterRequestChanged(result.data?.flooringRequestData);
    setStatusText("rejection-message", "The request has been rejected.");
}

// #endregion

// #region QUOTES, NEGOTIATIONS, ORDERS,  BILLS

const subsectionRefreshButtons = {
    quoteOverview: document.getElementById("quote-overview-refresh-btn"),
    quoteItems: document.getElementById("quote-items-refresh-btn"),
    installationOrder: document.getElementById("installation-order-refresh-btn"),
    quoteNegotiation: document.getElementById("quote-negotiation-refresh-btn"),
    
    billOverview: document.getElementById("bill-overview-refresh-btn"),
    billItems: document.getElementById("bill-items-refresh-btn"),
    billPayment: document.getElementById("bill-payment-refresh-btn"),
    billNegotiation: document.getElementById("bill-negotiation-refresh-btn")
};

/** Wires each subsection refresh button to its corresponding loader function.
 * Pass handlers when ready so individual sections can be refreshed selectively.
 *
 * @param {Record<keyof typeof subsectionRefreshButtons, (() => Promise<void>|void)|null|undefined>} handlers
 */
function bindSubsectionRefreshButtons(handlers = {}) 
{
    for (const [key, btn] of Object.entries(subsectionRefreshButtons)) {
        if (!btn) continue;
        btn.addEventListener("click", async (event) => {
            event.preventDefault();
            event.stopPropagation();

            const handler = handlers[key];
            if (typeof handler !== "function") return;

            btn.disabled = true;
            try {
                await handler();
            } finally {
                btn.disabled = false;
            }
        });
    }
}

// #endregion

// #endregion FLOORING PROJECT DETAILS URL


// #region FLOORING PROJECT DETAILS (URL NOT PROVIDED)


// #endregion FLOORING PROJECT DETAILS NO URL

window.addEventListener("DOMContentLoaded", async () => {
    setBanner();
    await checkExistingSession();

    const rawRequestID = getRequestIdFromUrl();
    const requestID = sanitizeInteger(rawRequestID, true);

    if (!requestID) 
    {
        window.location.replace("./newFlooringRequest.html");
        return;
    }

    const detailsSection = document.getElementById("address-room-photo-section");
    const financialSection = document.getElementById("financial-breakdown-section");

    if (detailsSection) detailsSection.hidden = false;
    if (financialSection) financialSection.hidden = false;

    applyRolePermissions(null);   // read-only until we know who is viewing
    await acquireAndSetProjectRequestDetails(requestID);
});