import { ADDRESS_TC, ADDRESS_TC_ALIAS, BILL_TC_ALIAS, CLIENT_TC, CLIENT_TC_ALIAS, FLOORING_CATEGORY_TC_ALIAS, FLOORING_PRODUCT_TC_ALIAS, FLOORING_REQUEST_TC, FLOORING_REQUEST_TC_ALIAS, INSTALLATION_ORDER_TC_ALIAS, ORDER_MATERIAL_USAGE_TC_ALIAS, PAYMENT_TC_ALIAS, QUOTE_TC_ALIAS, tableLimit } from "../../Public/constants.js";
import { fetchActiveRole, getDashboardUrl, removeSessionStorageContents, ROLES, signOutBackend, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { createCellContent, formatHeaderLabel, setupHeaderUI, updatePaginationUI } from "../Stylesheets/generalUIElements.js";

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
        return false;
    }
    else if (role !== ROLES.CONTRACTOR)
    {
        window.location.href = `./clientDashboard.html`;   
        return false;
    }

    const dashboardLink = role === ROLES.CONTRACTOR ? undefined: `./${getDashboardUrl(role)}`;
    setupHeaderUI(user, '../index.html', dashboardLink);
    return true;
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
    const response = await fetch(`http://localhost:5050/search/Dashboard/${queryNumber}/${page}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            [SSID_USER_TOKEN]: `${token}`
        },
        body: JSON.stringify({ params })
    });

    if (!response.ok) 
    {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Request failed with status ${response.status}`);
    }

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
                state.hasNextPage = rawRows.length > tableLimit;
                const pageRows = state.hasNextPage ? rawRows.slice(0, tableLimit) : rawRows;

                renderDynamicTable(tableContainer, pageRows, state.aliasMap);
                updatePaginationUI(paginationSelector, state.page, state.hasNextPage);
            } 
            catch (err) 
            {
                console.error(`Board ${qNum} query failed:`, err);
                state.hasNextPage = false;
                updatePaginationUI(paginationSelector, state.page, false);
                if (tableContainer)
                {
                    const msg = document.createElement('p');
                    msg.className = 'table-empty-state';
                    msg.textContent = `Failed to load records: ${err.message}`;
                    tableContainer.replaceChildren(msg);
                }
            }
        };

        // Each board loads the first time it is opened (board 1 starts closed; Expand All opens and loads them all)
        let loadedOnce = false;
        boardEl.addEventListener('toggle', () => {
            if (boardEl.open && !loadedOnce) { loadedOnce = true; executeQuery(1); }
        });
        if (boardEl.open) { loadedOnce = true; executeQuery(1); }

        // Refresh button & Pagination buttons
        refreshBtn?.addEventListener('click', () => { executeQuery(state.page); });
        prevBtn?.addEventListener('click', () => { if (state.page > 1) { executeQuery(state.page - 1); } });
        nextBtn?.addEventListener('click', () => { if (state.hasNextPage) { executeQuery(state.page + 1); } });

        // Load on demand: Dropdown / filter changes reset to page 1
        for (const selector of cfg.filterSelectors || []) {
            const control = document.querySelector(selector);
            control?.addEventListener('change', () => { state.page = 1; executeQuery(1); });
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

// #region FLOORING REQUESTS LIST (every client's requests, newest first)

const REQUEST_LIST_ALIASES = {
    projectID: 'Request ID', clientID: 'Client ID', clientName: 'Client', serviceAddress: 'Service Address',
    submittedDate: 'Submitted', proposedBudget: 'Budget', displayStatus: 'Status'
};
const requestsState = { page: 1, hasNextPage: false };

function readRequestFilters()
{
    return {
        statuses: Array.from(document.querySelectorAll('#requests-status-checklist input:checked')).map((cb) => cb.value),
        search: document.querySelector('#requests-search')?.value.trim() ?? '',
        city: document.querySelector('#requests-city')?.value.trim() ?? '',
        state: document.querySelector('#requests-state')?.value.trim().toUpperCase() ?? ''
    };
}

async function loadRequestsList(page = requestsState.page)
{
    const container = document.querySelector('#requests-table');
    requestsState.page = Math.max(1, page);
    if (container) container.innerHTML = '<p class="table-empty-state">Loading...</p>';

    try
    {
        const response = await fetch(`http://localhost:5050/search/FlooringRequests/${requestsState.page}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', [SSID_USER_TOKEN]: `${sessionStorage.getItem(SSID_USER_TOKEN)}` },
            body: JSON.stringify(readRequestFilters())
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || body.success === false) throw new Error(body.message || `Request failed with status ${response.status}`);

        const rows = Array.isArray(body.data) ? body.data : [];
        requestsState.hasNextPage = rows.length > tableLimit;
        const pageRows = (requestsState.hasNextPage ? rows.slice(0, tableLimit) : rows).map((row) => ({
            ...row,
            submittedDate: row.submittedDate ? new Date(row.submittedDate).toLocaleDateString() : row.submittedDate,
            proposedBudget: row.proposedBudget != null ? `$${Number(row.proposedBudget).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : row.proposedBudget
        }));

        renderDynamicTable(container, pageRows, REQUEST_LIST_ALIASES);
        updatePaginationUI('#requests-pagination', requestsState.page, requestsState.hasNextPage);
    }
    catch (err)
    {
        console.error('Flooring requests list failed:', err);
        requestsState.hasNextPage = false;
        updatePaginationUI('#requests-pagination', requestsState.page, false);
        if (container)
        {
            const msg = document.createElement('p');
            msg.className = 'table-empty-state';
            msg.textContent = `Failed to load requests: ${err.message}`;
            container.replaceChildren(msg);
        }
    }
}

function initRequestsList()
{
    const bar = document.querySelector('#requests-pagination');
    bar?.querySelector('.btn-refresh')?.addEventListener('click', () => loadRequestsList(requestsState.page));
    bar?.querySelector('.btn-prev')?.addEventListener('click', () => { if (requestsState.page > 1) loadRequestsList(requestsState.page - 1); });
    bar?.querySelector('.btn-next')?.addEventListener('click', () => { if (requestsState.hasNextPage) loadRequestsList(requestsState.page + 1); });

    // Any filter change goes back to page 1 (text boxes apply on Enter or when you leave the box)
    document.querySelector('#requests-status-checklist')?.addEventListener('change', () => loadRequestsList(1));
    for (const id of ['#requests-search', '#requests-city', '#requests-state'])
    { document.querySelector(id)?.addEventListener('change', () => loadRequestsList(1)); }

    document.querySelector('#requests-clear-btn')?.addEventListener('click', () => {
        document.querySelectorAll('#requests-status-checklist input').forEach((cb) => { cb.checked = false; });
        for (const id of ['#requests-search', '#requests-city', '#requests-state'])
        { const el = document.querySelector(id); if (el) el.value = ''; }
        loadRequestsList(1);
    });

    loadRequestsList(1);
}

// #endregion

window.addEventListener('DOMContentLoaded', async () => {
    const ok = await checkExistingSession();
    if (ok) {
        initRequestsList();
        initBoards();
    }
});

// #endregion