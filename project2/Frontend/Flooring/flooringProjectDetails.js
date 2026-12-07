import { QUOTE_ITEM_TC, QUOTE_ITEM_TN, QUOTE_TC, QUOTE_TN, QUOTE_ITEM_TC_ALIAS, QUOTE_TC_ALIAS, ADDRESS_TC, sanitizeInteger, FLOORING_REQUEST_TC } from "../../Public/constants.js";
import { fetchActiveRole, getDashboardUrl, removeSessionStorageContents, ROLES, signOutBackend, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { createCellContent, formatHeaderLabel, setBanner, setupHeaderUI, updatePaginationUI } from "../Stylesheets/generalUIElements.js";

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
            setBanner(requestResData.message || `Failed to load flooring request details (${requestRes.status}).`);
            return null;
        }

        const req = requestResData.data?.flooringRequestData ?? requestResData.data ?? {};
        state[FLOORING_REQUEST_TC.requestID] = sanitizeInteger(
            req[FLOORING_REQUEST_TC.requestID] ?? req.requestID,
            true
        );

        renderFlooringRequestDetails(req);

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
        "req-detail-submitted-at": req[FLOORING_REQUEST_TC.submittedAt] ?? req.submittedAt,
        "req-detail-start-date": req[FLOORING_REQUEST_TC.preferredStartDate] ?? req.preferredStartDate,
        "req-detail-end-date": req[FLOORING_REQUEST_TC.preferredEndDate] ?? req.preferredEndDate,
        "req-detail-status": req[FLOORING_REQUEST_TC.status] ?? req.status
    };

    for (const [id, val] of Object.entries(textFields)) {
        const el = document.getElementById(id);
        if (el) el.textContent = val != null && String(val).trim() !== "" ? String(val) : "—";
    }

    const budgetEl = document.getElementById("req-detail-budget");
    if (budgetEl) {
        const rawBudget = req[FLOORING_REQUEST_TC.proposedBudget] ?? req.proposedBudget;
        const displayBudget = rawBudget != null && String(rawBudget).trim() !== "" ? String(rawBudget) : "—";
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

    for (const [id, val] of Object.entries(fields)) {
        const el = document.getElementById(id);
        if (el) el.value = String(val || "—");
    }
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

    const newProjectSection = document.getElementById("new-project-section");
    const detailsSection = document.getElementById("address-room-photo-section");
    const financialSection = document.getElementById("financial-breakdown-section");

    if (!requestID) {
        if (newProjectSection) newProjectSection.hidden = false;
        if (detailsSection) detailsSection.hidden = true;
        if (financialSection) financialSection.hidden = true;
        return;
    }

    if (newProjectSection) newProjectSection.hidden = true;
    if (detailsSection) detailsSection.hidden = false;
    if (financialSection) financialSection.hidden = false;

    await acquireAndSetProjectRequestDetails(requestID);
});