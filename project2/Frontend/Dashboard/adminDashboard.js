import { ADDRESS_TC, BILL_TC_ALIAS, CLIENT_TC, CLIENT_TC_ALIAS, FLOORING_PRODUCT_TC_ALIAS, FLOORING_REQUEST_TC, FLOORING_REQUEST_TC_ALIAS, INSTALLATION_ORDER_TC_ALIAS, QUOTE_TC_ALIAS } from "../../Public/constants.js";
import { fetchActiveRole, getDashboardUrl, removeSessionStorageContents, ROLES, setupHeaderUI, signOutBackend, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { updatePaginationUI } from "../Stylesheets/generalUIElements.js";

// If not a contractor, cannot access this page
async function checkExistingSession() 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);

    const role = await fetchActiveRole(token, user);
    if (!role)
    {
        removeSessionStorageContents();
        await signOutBackend(token, user);
        window.location.href = `../index.html`;
        return;
    }
    else if (role !== ROLES.CONTRACTOR)
    {
        window.location.href = `./clientDashboard.html`;   
    }

    const dashboardLink = `./${getDashboardUrl(role)}`;
    setupHeaderUI(user, '../index.html', dashboardLink);
}

function createClientDashboardLink(clientID) 
{ return `./clientDashboard.html?${CLIENT_TC.clientID}=${encodeURIComponent(clientID)}`; }

function createAddressDashboardLink(addressID)
{ return `./addressView.html?${ADDRESS_TC.addressID}=${encodeURIComponent(addressID)}`; }

function createFlooringProjectRequestLink(requestID) 
{ return `../Flooring/flooringProjectDetails.html?flooringProjectID=${encodeURIComponent(requestID)}`; }

const idElementAlloc = new Map([
    [CLIENT_TC.clientID, createClientDashboardLink],
    [ADDRESS_TC.addressID, createAddressDashboardLink],
    [FLOORING_REQUEST_TC.requestID, createFlooringProjectRequestLink],
    ['flooringProjectID', createFlooringProjectRequestLink],
    ['projectID', createFlooringProjectRequestLink]
]);

function formatHeaderLabel(columnKey, aliasMap = {}) 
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

function createCellContent(columnKey, value) 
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

/** Dynamically renders a table into `container` from an array of row objects.
 * @param {HTMLElement} container
 * @param {Array<Object>} rows
 * @param {Object} [aliasMap] - This here must be a combination of maps
 */
function renderDynamicTable(container, rows, aliasMap = {}) 
{
    if (!container) return;
    container.replaceChildren();

    if (!Array.isArray(rows) || rows.length === 0) 
    {
        const emptyMsg = document.createElement('p');
        emptyMsg.className = 'table-empty-state';
        emptyMsg.textContent = 'No records found.';
        container.appendChild(emptyMsg);
        return;
    }

    const columns = Object.keys(rows[0]);
    const table = document.createElement('table');
    table.className = 'dashboard-table';

    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');
    for (const col of columns) 
    {
        const th = document.createElement('th');
        th.textContent = formatHeaderLabel(col, aliasMap);
        headerRow.appendChild(th);
    }
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const row of rows) 
    {
        const tr = document.createElement('tr');
        for (const col of columns) 
        {
            const td = document.createElement('td');
            td.appendChild(createCellContent(col, row[col]));
            tr.appendChild(td);
        }
        tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    container.appendChild(table);
}

window.addEventListener('DOMContentLoaded', () => { 
    checkExistingSession(); 
});

// #region Dashboard Query
// Per-board configuration for load-on-demand execution
const BOARD_CONFIGS = [
    { queryNumber: 1,   aliasMap: { ...CLIENT_TC_ALIAS, ...INSTALLATION_ORDER_TC_ALIAS, ...BILL_TC_ALIAS } },
    { queryNumber: 2,   aliasMap: { ...CLIENT_TC_ALIAS, ...FLOORING_REQUEST_TC_ALIAS } },
    {
        queryNumber: 3, aliasMap: { ...CLIENT_TC_ALIAS, ...ADDRESS_TC_ALIAS, ...FLOORING_REQUEST_TC_ALIAS, ...QUOTE_TC_ALIAS },
        getParams: () => ({
            month: Number(document.querySelector('#board-3-month')?.value),
            year: Number(document.querySelector('#board-3-year')?.value)
        }),
        filterSelectors: ['#board-3-month', '#board-3-year']
    },
    { queryNumber: 4,   aliasMap: { ...CLIENT_TC_ALIAS } },
    { queryNumber: 5,   aliasMap: { ...CLIENT_TC_ALIAS, ...FLOORING_REQUEST_TC_ALIAS, ...INSTALLATION_ORDER_TC_ALIAS, ...QUOTE_TC_ALIAS, ...BILL_TC_ALIAS } },
    {
        queryNumber: 6, aliasMap: { ...FLOORING_PRODUCT_TC_ALIAS, ...FLOORING_CATEGORY_TC_ALIAS, ...ORDER_MATERIAL_USAGE_TC_ALIAS },
        getParams: () => ({
            groupBy: document.querySelector('#board-6-group-by')?.value || 'product'
        }),
        filterSelectors: ['#board-6-group-by']
    },
    { queryNumber: 7,   aliasMap: { ...CLIENT_TC_ALIAS, ...FLOORING_REQUEST_TC_ALIAS, ...INSTALLATION_ORDER_TC_ALIAS, ...FLOORING_PRODUCT_TC_ALIAS, ...ORDER_MATERIAL_USAGE_TC_ALIAS } },
    { queryNumber: 8,   aliasMap: { ...CLIENT_TC_ALIAS, ...BILL_TC_ALIAS } },
    { queryNumber: 9,   aliasMap: { ...CLIENT_TC_ALIAS, ...BILL_TC_ALIAS, ...PAYMENT_TC_ALIAS } },
    { queryNumber: 10,  aliasMap: { ...CLIENT_TC_ALIAS, ...BILL_TC_ALIAS, ...PAYMENT_TC_ALIAS } }
];

async function fetchBoardData(queryNumber, page, params = {}) 
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const response = await fetch(`/search/Dashboard/${queryNumber}/${page}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            [SSID_USER_TOKEN]: `${token}`
        },
        body: JSON.stringify({ params })
    });

    if (!response.ok) 
    { throw new Error(`Request failed with status ${response.status}`); }

    const result = await response.json();
    return Array.isArray(result?.data) ? result.data : [];
}

function initBoards() 
{
    const now = new Date();
    const yearInput = document.querySelector('#board-3-year');
    const monthSelect = document.querySelector('#board-3-month');
    if (yearInput && !yearInput.value) yearInput.value = String(now.getFullYear());
    if (monthSelect && !monthSelect.value) monthSelect.value = String(now.getMonth() + 1);

    for (const cfg of BOARD_CONFIGS) 
    {
        const qNum = cfg.queryNumber;
        const boardEl = document.querySelector(`.dashboard-board[data-query="${qNum}"]`);
        if (!boardEl) continue;

        const tableContainer = boardEl.querySelector(`#board-${qNum}-table`);
        const paginationSelector = `#board-${qNum}-pagination`;
        const refreshBtn = boardEl.querySelector('.btn-refresh');
        const prevBtn = boardEl.querySelector('.btn-prev');
        const nextBtn = boardEl.querySelector('.btn-next');

        const state = 
        {
            page: 1,
            hasNextPage: false,
            aliasMap: cfg.aliasMap || {}
        };

        updatePaginationUI(paginationSelector, state.page, state.hasNextPage);

        const executeQuery = async (targetPage = state.page) => {
            state.page = Math.max(1, targetPage);
            const params = cfg.getParams ? cfg.getParams() : {};

            if (tableContainer) 
            { tableContainer.innerHTML = '<p class="table-empty-state">Loading...</p>'; }

            try 
            {
                const rawRows = await fetchBoardData(qNum, state.page, params);
                state.hasNextPage = rawRows.length > PAGE_SIZE;
                const pageRows = state.hasNextPage ? rawRows.slice(0, PAGE_SIZE) : rawRows;

                renderDynamicTable(tableContainer, pageRows, state.aliasMap);
                updatePaginationUI(paginationSelector, state.page, state.hasNextPage);
            } 
            catch (err) 
            {
                console.error(`Board ${qNum} query failed:`, err);
                state.hasNextPage = false;
                updatePaginationUI(paginationSelector, state.page, false);
                if (tableContainer) {
                    tableContainer.innerHTML = '<p class="table-empty-state">Failed to load records.</p>';
                }
            }
        };

        // Load on demand: Refresh button & Pagination buttons
        refreshBtn?.addEventListener('click', () => { executeQuery(state.page); });
        prevBtn?.addEventListener('click', () => { if (state.page > 1) { executeQuery(state.page - 1); } });
        nextBtn?.addEventListener('click', () => { if (state.hasNextPage) { executeQuery(state.page + 1); } });

        // Load on demand: Dropdown / filter changes reset to page 1
        for (const selector of cfg.filterSelectors || []) {
            const control = document.querySelector(selector);
            control?.addEventListener('change', () => {
                state.page = 1;
                executeQuery(1);
            });
        }
    }

    // Expand All / Collapse All UI helpers (no query execution)
    const allDetails = Array.from(document.querySelectorAll('.dashboard-board'));
    document.querySelector('#expand-all-btn')?.addEventListener('click', () => { allDetails.forEach((d) => { d.open = true; }); });
    document.querySelector('#collapse-all-btn')?.addEventListener('click', () => { allDetails.forEach((d) => { d.open = false; }); });

    // Quick-jump select expands and scrolls to the chosen board without triggering a query
    const quickJump = document.querySelector('#quick-jump-select');
    quickJump?.addEventListener('change', () => {
        const val = quickJump.value;
        if (!val) return;
        const target = document.querySelector(`.dashboard-board[data-query="${val}"]`);
        if (target) { target.open = true; target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }

        quickJump.value = '';
    });
}


// #endregion

