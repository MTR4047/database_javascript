import { ADDRESS_TC, FLOORING_REQUEST_TC, sanitizeInteger } from "../../Public/constants.js";
import { fetchActiveRole, getDashboardUrl, ROLES, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { setBanner, setupHeaderUI } from "../Stylesheets/generalUIElements.js";

const API_BASE = "http://localhost:5050";

async function initSession() {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);
    const role = await fetchActiveRole(token, user);
    const dashboardLink = `../Dashboard/${getDashboardUrl(role)}`;
    setupHeaderUI(user, "../index.html", dashboardLink);
    return role;
}

function setFormMessage(msg = "", isError = false) {
    const el = document.getElementById("new-request-message");
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle("error-message", Boolean(isError));
}

function showEligibilityBlock(message, existingRequestID = null) {
    const panel = document.getElementById("eligibility-panel");
    const msgEl = document.getElementById("eligibility-message");
    const linkWrap = document.getElementById("existing-project-link-wrap");
    const linkEl = document.getElementById("existing-project-link");
    const submitBtn = document.getElementById("submit-new-request-btn");

    if (panel) panel.hidden = false;
    if (msgEl) msgEl.textContent = message;

    const cleanExistingID = sanitizeInteger(existingRequestID, true);
    if (linkWrap && linkEl) {
        if (cleanExistingID) {
            linkEl.href = `./flooringProjectDetails.html?${encodeURIComponent(FLOORING_REQUEST_TC.requestID)}=${encodeURIComponent(cleanExistingID)}`;
            linkWrap.hidden = false;
        } else {
            linkWrap.hidden = true;
        }
    }

    if (submitBtn) submitBtn.disabled = true;
}

function collectFormPayload() {
    const street = document.getElementById("new-req-addr-street")?.value.trim() ?? "";
    const city = document.getElementById("new-req-addr-city")?.value.trim() ?? "";
    const stateCode = document.getElementById("new-req-addr-state")?.value.trim().toUpperCase() ?? "";
    const postalCode = document.getElementById("new-req-addr-postal-code")?.value.trim() ?? "";

    const preferredStartDate = document.getElementById("new-req-start-date")?.value ?? "";
    const preferredEndDateRaw = document.getElementById("new-req-end-date")?.value ?? "";
    const proposedBudgetRaw = document.getElementById("new-req-budget")?.value ?? "";
    const notesRaw = document.getElementById("new-req-notes")?.value ?? "";

    const payload = {
        address: {
            [ADDRESS_TC.street ?? "street"]: street,
            [ADDRESS_TC.city ?? "city"]: city,
            [ADDRESS_TC.state ?? "state"]: stateCode,
            [ADDRESS_TC.postalCode ?? "postalCode"]: postalCode
        },
        [FLOORING_REQUEST_TC.preferredStartDate ?? "preferredStartDate"]: preferredStartDate,
        [FLOORING_REQUEST_TC.proposedBudget ?? "proposedBudget"]: Number(proposedBudgetRaw)
    };

    if (preferredEndDateRaw) {
        payload[FLOORING_REQUEST_TC.preferredEndDate ?? "preferredEndDate"] = preferredEndDateRaw;
    }

    if (notesRaw.trim() !== "") {
        payload[FLOORING_REQUEST_TC.notes ?? "notes"] = notesRaw;
    }

    return payload;
}

async function checkExistingRequestForAddress(address) {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    try {
        const res = await fetch(`${API_BASE}/search/ClientAddressRequest`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "newFlooringRequest.html"
            },
            body: JSON.stringify({ address })
        });
        if (!res.ok) return null;
        const data = await res.json().catch(() => ({}));
        const existingID = sanitizeInteger(
            data?.data?.[FLOORING_REQUEST_TC.requestID] ?? data?.data?.requestID ?? data?.requestID,
            true
        );
        return existingID || null;
    } catch (_) {
        return null;
    }
}

/** On load: a client with too many open requests or an outstanding bill can't start a new one.
 * Returns true when the form may be used. If the check itself fails, the server still enforces the open-request limit on submit. */
async function checkEligibility() {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    try {
        const res = await fetch(`${API_BASE}/search/NewRequestEligibility`, {
            headers: { [SSID_USER_TOKEN]: token, "html-origin": "newFlooringRequest.html" }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) return true;

        if (data.data && data.data.canCreate === false) {
            const reasons = Array.isArray(data.data.reasons) ? data.data.reasons.join(" ") : "";
            showEligibilityBlock(`${reasons} You can review your current requests from your dashboard.`.trim());
            return false;
        }
        return true;
    } catch (_) {
        return true;
    }
}

async function handleSubmit(event) {
    event.preventDefault();
    setFormMessage("");
    setBanner();

    const submitBtn = document.getElementById("submit-new-request-btn");
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const payload = collectFormPayload();

    if (!payload.address.street || !payload.address.city || !payload.address.state || !payload.address.postalCode) {
        setFormMessage("Please fill out street, city, 2-letter state, and postal code.", true);
        return;
    }

    const existingRequestID = await checkExistingRequestForAddress(payload.address);
    if (existingRequestID) {
        window.location.href = `./flooringProjectDetails.html?${encodeURIComponent(FLOORING_REQUEST_TC.requestID)}=${encodeURIComponent(existingRequestID)}`;
        return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
        const res = await fetch(`${API_BASE}/insert/FlooringRequest`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [SSID_USER_TOKEN]: token,
                "html-origin": "newFlooringRequest.html"
            },
            body: JSON.stringify(payload)
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
            const errMsg = Array.isArray(data.errors) && data.errors.length
                ? data.errors.join(" ")
                : (data.error || data.message || `Request submission failed (${res.status}).`);
            setFormMessage(errMsg, true);
            return;
        }

        const createdRequestID = sanitizeInteger(
            data?.data?.[FLOORING_REQUEST_TC.requestID] ?? data?.data?.requestID,
            true
        );
        if (!createdRequestID) {
            setFormMessage("Request created, but no request ID was returned.", true);
            return;
        }

        window.location.href = `./flooringProjectDetails.html?${encodeURIComponent(FLOORING_REQUEST_TC.requestID)}=${encodeURIComponent(createdRequestID)}`;
    } catch (err) {
        setFormMessage(err?.message || "Network error while submitting flooring request.", true);
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
}

window.addEventListener("DOMContentLoaded", async () => {
    setBanner();
    const role = await initSession();

    if (role !== ROLES.CLIENT) {
        showEligibilityBlock("Only signed-in clients can submit new flooring project requests.");
        return;
    }

    const eligible = await checkEligibility();
    if (!eligible) return;

    document.getElementById("new-flooring-request-form")?.addEventListener("submit", handleSubmit);
});