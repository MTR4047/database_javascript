import { ADDRESS_TC, CLIENT_TC, FLOORING_PRODUCT_TC, FLOORING_REQUEST_TC, US_States } from "../../Public/constants.js";
import { removeSessionStorageContents, signOutBackend, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";

export function updatePaginationUI(paginationContainerSelector, currentPage, hasNextPage) 
{
    const container = document.querySelector(paginationContainerSelector);
    if (!container) return;

    const prevBtn = container.querySelector('.btn-prev');
    const nextBtn = container.querySelector('.btn-next');
    const pageNumSpan = container.querySelector('.page-indicator');

    if (pageNumSpan) pageNumSpan.textContent = `Page ${currentPage}`;
    if (prevBtn) prevBtn.disabled = currentPage <= 1;
    if (nextBtn) nextBtn.disabled = !hasNextPage;
}

export function setupHeaderUI(clientName = 'Guest', indexLocation = '../index.html', dashboardLink) 
{
    const nameEl = document.querySelector('#header-client-name');
    const signOutBtn = document.querySelector('#sign-out-btn');
    const dashboardBtn = document.querySelector('#dashboard-btn');

    if (nameEl) 
    { nameEl.textContent = clientName; }

    if (signOutBtn) {
        signOutBtn.addEventListener('click', async () => {
            const confirmed = confirm('Are you sure you want to sign out?');
            if (!confirmed) return;

            const token = sessionStorage.getItem(SSID_USER_TOKEN);
            const user = sessionStorage.getItem(SSID_USER_ID);

            removeSessionStorageContents();
            await signOutBackend(token, user);
            window.location.href = typeof indexLocation === 'string' ? indexLocation: '../index.html';
        });
    }

    // The Dashboard button is a <button>, so it navigates on click; hidden when the user is already on their dashboard
    if (dashboardBtn) 
    {
        if (dashboardLink) { dashboardBtn.addEventListener('click', () => { window.location.href = dashboardLink; }); }
        else { dashboardBtn.hidden = true; }
    }
}

export function formatHeaderLabel(columnKey, aliasMap = {}) 
{
    if (aliasMap[columnKey]) return aliasMap[columnKey];

    return String(columnKey)
        .replace(/_/g, ' ')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/\bId\b/gi, 'ID')
        .replace(/\bSq\s*Ft\b/gi, 'Sq Ft')
        .trim()
        .replace(/^./, (ch) => ch.toUpperCase());
}

export function createCellContent(columnKey, value) 
{
    if (value === null || value === undefined) 
    { return document.createTextNode('—'); }

    const linker = idElementAlloc.get(columnKey);
    if (linker) 
    {
        const link = document.createElement('a');
        link.href = linker(value);
        link.textContent = String(value);
        return link;
    }

    return document.createTextNode(String(value));
}

export function populateStateDropdown(selectEl, statesMap = US_States) 
{
    if (!selectEl || !statesMap) return;

    const fragment = document.createDocumentFragment();

    for (const [code, name] of statesMap.entries()) {
        const option = document.createElement('option');
        option.value = code; // e.g. "MI"
        option.textContent = `${code} - ${name}`; // or just `name`
        fragment.appendChild(option);
    }

    selectEl.appendChild(fragment);
}

function createClientDashboardLink(clientID) 
{ return `../Dashboard/clientDashboard.html?${CLIENT_TC.clientID}=${encodeURIComponent(clientID)}`; }

function createAddressDashboardLink(addressID)
{ return `../Dashboard/addressView.html?${ADDRESS_TC.addressID}=${encodeURIComponent(addressID)}`; }

function createFlooringProjectRequestLink(requestID) 
{ return `../Flooring/flooringProjectDetails.html?flooringProjectID=${encodeURIComponent(requestID)}`; }

function createFlooringProductLink(flooringProductID)
{ return `../Flooring/flooringProducts.html?flooringProductID=${encodeURIComponent(flooringProductID)}`; }

export const idElementAlloc = new Map([
    [CLIENT_TC.clientID, createClientDashboardLink],
    [ADDRESS_TC.addressID, createAddressDashboardLink],
    [FLOORING_REQUEST_TC.requestID, createFlooringProjectRequestLink],
    ['flooringProjectID', createFlooringProjectRequestLink],
    ['projectID', createFlooringProjectRequestLink],
    [FLOORING_PRODUCT_TC.productID, createFlooringProductLink],
    ['flooringProductID', createFlooringProductLink]
]);

// #region BANNER & FLOORING REQ

export function setBanner(message = "") {
    const banner = document.getElementById("status-banner");
    if (!banner) return;
    banner.textContent = message;
    banner.hidden = !message;
}

export const DEFAULT_REFRESH_HIGHLIGHT_CLASS = "btn-highlight";

export function getCheckedStatuses(checklistSelector = '#status-checklist input[type="checkbox"]:checked') {
    return Array.from(document.querySelectorAll(checklistSelector)).map((cb) => cb.value);
}

export function setRefreshHighlighted(highlighted, buttonId = "refresh-requests-btn", highlightClass = DEFAULT_REFRESH_HIGHLIGHT_CLASS)
{
    document.getElementById(buttonId)?.classList.toggle(highlightClass, Boolean(highlighted));
}

export function syncFilterDirtyState(appliedStatuses = [],
    {
        checklistSelector = '#status-checklist input[type="checkbox"]:checked',
        buttonId = "refresh-requests-btn",
        highlightClass = DEFAULT_REFRESH_HIGHLIGHT_CLASS
    } = {}
) 
{
    const currentChecked = getCheckedStatuses(checklistSelector);
    const baseline = Array.isArray(appliedStatuses) ? appliedStatuses : [];
    const isDirty = currentChecked.length !== baseline.length || currentChecked.some((val, idx) => val !== baseline[idx]);

    setRefreshHighlighted(isDirty, buttonId, highlightClass);
    return { isDirty, currentChecked };
}

// #endregion