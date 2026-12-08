// Quotes section of flooringProjectDetails.html (Part B). Uses the page's existing markup (quotes-subsection,
// quote-items-collapsible, installation-order-collapsible, quote-negotiation-collapsible, ...) and these endpoints:
//   POST  /search/RequestID                 the request and what this viewer may do (role, requestOpen)
//   POST  /search/Quotes/total              how many quotes the request has (for the batch dropdown)
//   POST  /search/Quote/:batch              10 quotes per batch, newest first, with items, order and messages
//   GET   /search/QuoteProductOptions       products for the quote editor
//   GET   /search/RoomArea/:id              rooms, to fill a new quote's lines
//   POST  /insert/Quote                     Anna sends a quote (or a revised version of an open one)
//   POST  /update/Quotes                    Anna changes an open quote's dates or note
//   PATCH /update/Quote/withdraw            Anna withdraws an open quote
//   PATCH /update/Quote/respond             the client accepts or rejects an open quote
//   POST  /insert/Negotiation               a message on an open quote (client or Anna)
//
// It starts by itself when the page URL has ?requestID= or ?flooringProjectID=. When a quote is sent or accepted it fires
// the window event 'flooring-request-changed' so the overview, rooms and photos reload (they lock once a quote is accepted),
// and it reloads itself when flooringProjectDetails.js fires that event (the request was edited, cancelled or rejected).

import { FLOORING_REQUEST_TC as R, QUOTE_TC as Q, QUOTE_ITEM_TC as QI, INSTALLATION_ORDER_TC as IO, NEGOTIATION_TC as NEG, quoteBillBatchQuantity } from "../../Public/constants.js";
import { removeSessionStorageContents, ROLES, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";

const API_BASE = 'http://localhost:5050';
const OPEN_QUOTE_STATUSES = ['pending', 'countered'];
const ITEM_TYPES = ['material', 'removal', 'labor', 'underlayment', 'trim', 'stairs', 'delivery', 'charge', 'discount'];
const ORDER_STATUSES = [['scheduled', 'Scheduled'], ['in_progress', 'In Progress'], ['completed', 'Completed'], ['canceled', 'Canceled']];
const MESSAGES_PER_PAGE = 8;
const DEFAULT_WASTE_PCT = 10;

const state = {
    requestID: null,
    started: false,
    request: null,          // FlooringRequest row
    permissions: null,      // { role, canEdit, canCancel, canReject, requestOpen }
    products: [],
    productsByID: new Map(),
    total: 0,               // quotes on the request
    batch: 1,
    bundles: [],            // { quote, items, installationOrder, negotiations } for this batch, newest first
    index: 0,
    editor: null,           // { mode: 'new' | 'revise', basedOn: quote|null, rows: [...] } while Anna edits
    messagePage: null       // page of the current quote's messages; null = last page
};

const $ = (selector) => document.querySelector(selector);

// #region Helpers

async function api(path, { method = 'GET', body } = {})
{
    const headers = { [SSID_USER_TOKEN]: sessionStorage.getItem(SSID_USER_TOKEN) ?? '' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(`${API_BASE}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = await response.json().catch(() => ({}));

    if (response.status === 401)
    {
        removeSessionStorageContents();
        window.location.href = '../index.html';
        throw new Error('Your session has expired. Please sign in again.');
    }
    if (!response.ok || data.success === false)
    {
        const error = new Error(data.error || data.message || `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
    }
    return data;
}

function showMessage(selector, text = '', isError = false)
{
    const el = $(selector);
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? 'var(--error-color, #c0392b)' : '';
}

function el(tag, props = {}, ...children)
{
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props))
    {
        if (value === undefined || value === null) continue;
        if (key === 'className') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
        else if (key in node) node[key] = value;
        else node.setAttribute(key, value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child);
    return node;
}

const money = (val) => `${Number(val) < 0 ? '-' : ''}$${Math.abs(Number(val) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const label = (status) => String(status ?? '—').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** A MySQL DATE/DATETIME as JSON ("2026-12-20T05:00:00.000Z") -> "2026-12-20" for a date input (local day). */
function toDateInput(val)
{
    if (val == null || String(val).trim() === '') return '';
    const text = String(val);
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const d = new Date(text);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function formatDateTime(val)
{
    if (val == null || String(val).trim() === '') return '—';
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString();
}

const isContractor = () => state.permissions?.role === ROLES.CONTRACTOR;
const isOwnerClient = () => state.permissions?.role === ROLES.CLIENT;   // /search/RequestID only answers a client for their own request
const requestOpen = () => Boolean(state.permissions?.requestOpen);
const current = () => state.bundles[state.index] ?? null;
const quoteIsOpen = (quote) => Boolean(quote) && OPEN_QUOTE_STATUSES.includes(quote[Q.status]) && requestOpen();

/** Lets the rest of the page know the request may have changed (status, locks). */
function announceRequestChanged()
{ window.dispatchEvent(new CustomEvent('flooring-request-changed', { detail: { source: 'quotes' } })); }

// #endregion

// #region Styles (only for what this section adds)

function addStyles()
{
    if ($('#quotes-section-styles')) return;
    document.head.append(el('style', { id: 'quotes-section-styles', text: `
        .quote-chip { padding: 0.3rem 0.6rem; border-radius: 999px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; font-size: 0.85rem; color: #1f2937; }
        .quote-chip.selected { background: #2c3e50; color: #fff; border-color: #2c3e50; }
        .quote-table { width: 100%; border-collapse: collapse; font-size: 0.9rem; font-variant-numeric: tabular-nums; }
        .quote-table th, .quote-table td { padding: 0.4rem 0.5rem; border-bottom: 1px solid #e5e7eb; text-align: left; vertical-align: top; color: #1f2937; }
        .quote-table th { background: #f3f4f6; font-weight: 600; }
        .quote-table td.num, .quote-table th.num { text-align: right; }
        .quote-table tfoot td { font-weight: 600; border-bottom: none; }
        .quote-table input, .quote-table select { width: 100%; box-sizing: border-box; padding: 0.25rem 0.35rem; font-size: 0.85rem; }
        .quote-table input.num { text-align: right; }
        .quote-editor-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 0.5rem 1rem; margin-bottom: 0.75rem; }
        .quote-editor-fields label { display: flex; flex-direction: column; gap: 0.25rem; font-weight: 600; font-size: 0.85rem; }
        .quote-editor-fields .wide { grid-column: 1 / -1; }
        .quote-button-row { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.6rem; }
        .chat-thread { display: flex; flex-direction: column; gap: 0.5rem; margin: 0.5rem 0; }
        .chat-bubble { max-width: 75%; padding: 0.5rem 0.75rem; border-radius: 10px; font-size: 0.9rem; white-space: pre-wrap; overflow-wrap: anywhere; }
        .chat-bubble.client { align-self: flex-start; background: #f1f5f9; border: 1px solid #e2e8f0; }
        .chat-bubble.contractor { align-self: flex-end; background: #dbeafe; border: 1px solid #bfdbfe; }
        .chat-meta { display: block; font-size: 0.75rem; color: #64748b; margin-bottom: 0.2rem; }
        .chat-composer { display: flex; gap: 0.5rem; align-items: flex-end; margin-top: 0.5rem; }
        .chat-composer textarea { flex: 1; min-height: 3rem; }
        .quote-empty { color: #64748b; font-size: 0.9rem; margin: 0.25rem 0; }
    ` }));
}

// #endregion

// #region Loading

async function loadContext()
{
    const { data } = await api('/search/RequestID', { method: 'POST', body: { [R.requestID]: state.requestID } });
    state.request = data?.flooringRequestData ?? null;
    state.permissions = data?.permissions ?? null;
}

async function loadProducts()
{
    try
    {
        const { data } = await api('/search/QuoteProductOptions');
        state.products = Array.isArray(data) ? data : [];
        state.productsByID = new Map(state.products.map((p) => [Number(p.productID), p]));
    }
    catch { /* names fall back to "Product #id" */ }
}

/** Loads one batch of quotes. keepQuoteID keeps that quote selected if it is in the batch. */
async function loadQuotes(batch = state.batch, keepQuoteID = null)
{
    try
    {
        const totalRes = await api('/search/Quotes/total', { method: 'POST', body: { [R.requestID]: state.requestID } });
        state.total = Number(totalRes.data) || 0;

        const maxBatch = Math.max(1, Math.ceil(state.total / quoteBillBatchQuantity));
        state.batch = Math.min(Math.max(1, Number(batch) || 1), maxBatch);

        if (state.total === 0) state.bundles = [];
        else
        {
            try
            {
                const res = await api(`/search/Quote/${state.batch}`, { method: 'POST', body: { [R.requestID]: state.requestID, overview: true, items: true, installationOrder: true, negotiations: true } });
                state.bundles = Array.isArray(res.data) ? res.data : [];
            }
            catch (err) { if (err.status === 404) state.bundles = []; else throw err; }
        }

        const keepIndex = keepQuoteID ? state.bundles.findIndex((b) => Number(b.quote?.[Q.quoteID]) === Number(keepQuoteID)) : -1;
        state.index = keepIndex >= 0 ? keepIndex : 0;
    }
    catch (err)
    {
        state.bundles = [];
        showMessage('#quotes-message', err.message, true);
    }
    render();
}

/** Reloads everything after a change; keeps the same quote selected unless another is given. */
async function reload(selectQuoteID = current()?.quote?.[Q.quoteID] ?? null)
{
    try { await loadContext(); } catch (err) { showMessage('#quotes-message', err.message, true); }
    await loadQuotes(selectQuoteID ? state.batch : 1, selectQuoteID);
}

// #endregion

// #region Rendering

function render()
{
    renderAdminActions();
    renderSelector();
    renderOverview();
    if (state.editor) renderEditor(); else renderItems();
    renderActions();
    renderOrder();
    renderNegotiation();
}

function renderAdminActions()
{
    const slot = $('#quote-admin-actions');
    if (!slot) return;
    slot.replaceChildren();
    if (isContractor() && requestOpen() && !state.editor)
    { slot.append(el('button', { type: 'button', className: 'btn-primary', id: 'new-quote-btn', text: 'New Quote', onclick: () => startEditor('new') })); }
}

function renderSelector()
{
    const list = $('#quote-list-selector');
    const indicator = $('#quote-selection-indicator');
    const batchSelect = $('#quote-batch-select');
    const maxBatch = Math.max(1, Math.ceil(state.total / quoteBillBatchQuantity));

    if (batchSelect)
    {
        for (const option of batchSelect.options) option.disabled = Number(option.value) > maxBatch;
        batchSelect.value = String(state.batch);
    }

    if (list)
    {
        list.replaceChildren();
        if (!state.bundles.length)
        {
            const text = state.editor ? 'Writing the first quote…'
                : isContractor() ? (requestOpen() ? 'No quotes yet. Click "New Quote" to send one.' : 'No quotes.')
                : 'No quotes yet. Anna will send one after reviewing your request.';
            list.append(el('p', { className: 'quote-empty', text }));
        }
        state.bundles.forEach((bundle, i) => {
            const quote = bundle.quote ?? {};
            const total = (bundle.items ?? []).reduce((sum, item) => sum + Number(item[QI.lineTotal] || 0), 0);
            list.append(el('button', {
                type: 'button', className: `quote-chip${i === state.index ? ' selected' : ''}`,
                text: `#${quote[Q.quoteID]} · ${label(quote[Q.status])} · ${money(total)}`,
                onclick: () => { if (!state.editor) { state.index = i; state.messagePage = null; showMessage('#quotes-message'); render(); } }
            }));
        });
    }

    const quote = current()?.quote;
    if (indicator) indicator.textContent = quote ? `Quote #${quote[Q.quoteID]} (${(state.batch - 1) * quoteBillBatchQuantity + state.index + 1} of ${state.total})` : 'Quote #—';
    const prev = $('#quote-prev-btn'); const next = $('#quote-next-btn');
    if (prev) prev.disabled = Boolean(state.editor) || state.index <= 0;
    if (next) next.disabled = Boolean(state.editor) || state.index >= state.bundles.length - 1;
}

function renderOverview()
{
    const quote = state.editor?.mode === 'new' ? null : current()?.quote;
    const set = (id, val) => { const node = $(id); if (node) node.textContent = val ?? '—'; };
    set('#q-detail-id', quote?.[Q.quoteID]);
    set('#q-detail-request-id', quote?.[Q.requestID] ?? state.requestID);
    set('#q-detail-created-at', quote ? formatDateTime(quote[Q.createdAt]) : '—');
    set('#q-detail-status', quote ? label(quote[Q.status]) + (quote[Q.acceptedAt] ? ` (accepted ${formatDateTime(quote[Q.acceptedAt])})` : '') : '—');

    const start = $('#q-detail-start-date'); const end = $('#q-detail-end-date'); const note = $('#q-detail-note');
    if (start) start.value = toDateInput(quote?.[Q.proposedStartDate]);
    if (end) end.value = toDateInput(quote?.[Q.proposedEndDate]);
    if (note) note.value = quote?.[Q.note] ?? '';

    // Anna edits an open quote's dates and note right here; while the editor is open those fields live in the editor
    const editable = isContractor() && quoteIsOpen(quote) && !state.editor;
    for (const node of [start, end, note]) if (node) node.disabled = !editable;
}

function productName(productID)
{
    if (productID == null) return '—';
    const product = state.productsByID.get(Number(productID));
    return product ? product.productName : `Product #${productID}`;
}

function totalsFor(lines)
{
    const totals = { material: 0, labor: 0, other: 0, total: 0 };
    for (const line of lines)
    {
        const amount = Number(line.lineTotal) || 0;
        if (line.itemType === 'material') totals.material += amount;
        else if (line.itemType === 'labor') totals.labor += amount;
        else totals.other += amount;
        totals.total += amount;
    }
    return totals;
}

function totalsFooter(totals, columns)
{
    const row = (name, amount) => el('tr', {}, el('td', { colSpan: columns - 1, className: 'num', text: name }), el('td', { className: 'num', text: money(amount) }));
    return el('tfoot', {}, row('Materials', totals.material), row('Labor', totals.labor), row('Other charges & discounts', totals.other), row('Total', totals.total));
}

function renderItems()
{
    const container = $('#quote-items-container');
    if (!container) return;
    const bundle = current();
    if (!bundle) { container.replaceChildren(el('p', { className: 'quote-empty', text: 'No quote selected.' })); return; }

    const items = bundle.items ?? [];
    if (!items.length) { container.replaceChildren(el('p', { className: 'quote-empty', text: 'This quote has no line items.' })); return; }

    const head = ['#', 'Type', 'Description', 'Product', 'Quantity', 'Waste %', 'Qty + Waste', 'Unit Price', 'Line Total'];
    const table = el('table', { className: 'quote-table' },
        el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { className: i >= 4 ? 'num' : '', text: h })))),
        el('tbody', {}, items.map((item) => el('tr', {},
            el('td', { text: item[QI.lineNumber] }),
            el('td', { text: label(item[QI.itemType]) }),
            el('td', { text: item[QI.description] }),
            el('td', { text: productName(item[QI.productID]) }),
            el('td', { className: 'num', text: Number(item[QI.baseQuantity]).toLocaleString() }),
            el('td', { className: 'num', text: `${Number(item[QI.wastePct])}%` }),
            el('td', { className: 'num', text: Number(item[QI.quantity]).toLocaleString() }),
            el('td', { className: 'num', text: money(item[QI.unitPrice]) }),
            el('td', { className: 'num', text: money(item[QI.lineTotal]) })
        ))),
        totalsFooter(totalsFor(items.map((item) => ({ itemType: item[QI.itemType], lineTotal: item[QI.lineTotal] }))), head.length)
    );
    container.replaceChildren(table);
}

function renderActions()
{
    const panel = $('#quote-actions-panel');
    if (!panel) return;
    panel.replaceChildren();
    const quote = current()?.quote;
    if (state.editor || !quote) return;

    const row = el('div', { className: 'quote-button-row' });
    if (isContractor() && quoteIsOpen(quote))
    {
        row.append(
            el('button', { type: 'button', className: 'btn-primary', id: 'save-quote-details-btn', text: 'Save Dates & Note', onclick: saveQuoteDetails }),
            el('button', { type: 'button', className: 'btn-secondary', id: 'revise-quote-btn', text: 'Revise Line Items', onclick: () => startEditor('revise') }),
            el('button', { type: 'button', className: 'btn-danger', id: 'withdraw-quote-btn', text: 'Withdraw Quote', onclick: withdrawQuote })
        );
    }
    if (isOwnerClient() && quoteIsOpen(quote))
    {
        row.append(
            el('button', { type: 'button', className: 'btn-primary', id: 'accept-quote-btn', text: 'Accept Quote', onclick: () => respond('accept') }),
            el('button', { type: 'button', className: 'btn-danger', id: 'reject-quote-btn', text: 'Reject Quote', onclick: () => respond('reject') })
        );
    }
    if (row.childElementCount) panel.append(row);
    else if (quote[Q.status] === 'countered' || quote[Q.status] === 'pending')
    { panel.append(el('p', { className: 'quote-empty', text: 'This request is closed, so this quote can no longer be answered.' })); }
}

function renderOrder()
{
    const order = current()?.installationOrder ?? null;
    const set = (id, val) => { const node = $(id); if (node) node.textContent = val ?? '—'; };
    set('#io-order-detail-id', order?.[IO.orderID]);

    const start = $('#io-detail-start-date'); const done = $('#io-detail-completion-date');
    const status = $('#io-detail-status'); const notes = $('#io-detail-completion-note');
    if (status && status.options.length <= 1)
    {
        status.replaceChildren(el('option', { value: 'none', text: 'None' }), ...ORDER_STATUSES.map(([value, text]) => el('option', { value, text })));
    }
    if (start) start.value = toDateInput(order?.[IO.actualInstallationDate]);
    if (done) done.value = toDateInput(order?.[IO.completionDate]);
    if (status) status.value = order?.[IO.status] ?? 'none';
    if (notes) notes.value = order?.[IO.completionNotes] ?? '';
    // Recording the job (dates, status, notes, material used) comes with Part C
    for (const node of [start, done, status, notes]) if (node) node.disabled = true;

    showMessage('#order-message', order ? '' : current()?.quote ? 'No installation order yet. One is created when the client accepts a quote.' : '');
}

function renderNegotiation()
{
    const thread = $('.quote-negotiation-thread');
    const composer = $('.quote-negotiation-composer');
    const summary = $('#quote-negotiation-collapsible summary strong');
    const bundle = current();
    const messages = state.editor ? [] : (bundle?.negotiations ?? []);
    if (summary) summary.textContent = `Quote Negotiation${messages.length ? ` (${messages.length})` : ''}`;
    if (!thread || !composer) return;

    const pages = Math.max(1, Math.ceil(messages.length / MESSAGES_PER_PAGE));
    const page = state.messagePage === null ? pages : Math.min(Math.max(1, state.messagePage), pages);
    const shown = messages.slice((page - 1) * MESSAGES_PER_PAGE, page * MESSAGES_PER_PAGE);

    thread.replaceChildren();
    thread.className = 'quote-negotiation-thread chat-thread';
    if (!bundle) thread.append(el('p', { className: 'quote-empty', text: 'Messages appear here once a quote is sent.' }));
    else if (!messages.length) thread.append(el('p', { className: 'quote-empty', text: 'No messages about this quote yet.' }));
    for (const message of shown)
    {
        const sender = message[NEG.sender] === 'contractor' ? 'contractor' : 'client';
        thread.append(el('div', { className: `chat-bubble ${sender}` },
            el('span', { className: 'chat-meta', text: `${sender === 'contractor' ? 'Anna (contractor)' : 'Client'} · ${formatDateTime(message[NEG.createdAt])}` }),
            message[NEG.messageText]));
    }

    const nav = $('.quote-negotiation-pagination');
    if (nav)
    {
        nav.querySelector('.page-indicator').textContent = `Page ${page} of ${pages}`;
        nav.querySelector('.btn-prev').disabled = page <= 1;
        nav.querySelector('.btn-next').disabled = page >= pages;
    }

    composer.replaceChildren();
    const quote = bundle?.quote;
    if (quote && !state.editor && quoteIsOpen(quote) && (isContractor() || isOwnerClient()))
    {
        const box = el('textarea', { id: 'quote-message-input', maxLength: 2000, placeholder: isContractor() ? 'Reply to the client…' : 'Ask Anna about this quote (e.g. a lower price or other dates)…' });
        composer.append(el('div', { className: 'chat-composer' }, box,
            el('button', { type: 'button', className: 'btn-primary', id: 'send-quote-message-btn', text: 'Send', onclick: () => sendMessage(box) })));
    }
    else if (quote && !state.editor)
    { composer.append(el('p', { className: 'quote-empty', text: `This quote is ${label(quote[Q.status]).toLowerCase()}, so its negotiation is closed.` })); }
}

// #endregion

// #region Quote editor (Anna: new quote or revised line items)

/** A new editor line. Only material lines start with the default waste allowance (extra flooring for cuts). */
function blankRow(overrides = {})
{
    const itemType = overrides.itemType ?? 'material';
    return { itemType, description: '', productID: '', baseQuantity: '', wastePct: itemType === 'material' ? DEFAULT_WASTE_PCT : 0, unitPrice: '', ...overrides };
}

function rowFromItem(item)
{
    return {
        itemType: item[QI.itemType], description: item[QI.description] ?? '', productID: item[QI.productID] ?? '',
        baseQuantity: Number(item[QI.baseQuantity]), wastePct: Number(item[QI.wastePct]), unitPrice: Number(item[QI.unitPrice])
    };
}

/** Lines for a new quote from the request's rooms: removal (if needed), the flooring material and installation labor. */
async function rowsFromRooms()
{
    const { data } = await api(`/search/RoomArea/${encodeURIComponent(state.requestID)}`);
    const rows = [];
    for (const room of data?.rooms ?? [])
    {
        const name = room.roomName;
        const sqft = Number(room.squareFootage) || '';
        if (Number(room.removalRequired))
        { rows.push(blankRow({ itemType: 'removal', description: `Remove old ${room.currentFlooringType || 'flooring'} – ${name}`, baseQuantity: sqft, wastePct: 0 })); }

        const product = room.desiredProductID ? state.productsByID.get(Number(room.desiredProductID)) : null;
        if (product)
        {
            const pattern = room.patternName ? `, ${room.patternName} pattern` : '';
            rows.push(blankRow({ productID: product.productID, description: `${product.productName} – ${name}${pattern}`, baseQuantity: sqft, unitPrice: Number(product.unitPrice) }));
        }
        else
        { rows.push(blankRow({ description: `${room.desiredCategoryName || room.desiredProductCategory || 'Flooring'} – ${name} (choose a product)`, baseQuantity: sqft })); }

        rows.push(blankRow({ itemType: 'labor', description: `Installation labor – ${name}`, baseQuantity: sqft, wastePct: 0 }));
    }
    return rows.length ? rows : [blankRow()];
}

async function startEditor(mode)
{
    showMessage('#quotes-message');
    const basedOn = mode === 'revise' ? current()?.quote ?? null : null;
    let rows;
    if (mode === 'revise') rows = (current()?.items ?? []).map(rowFromItem);
    else
    {
        try { rows = await rowsFromRooms(); }
        catch (err) { rows = [blankRow()]; showMessage('#quotes-message', `Couldn't fill lines from the rooms: ${err.message}`, true); }
    }

    state.editor = {
        mode, basedOn, rows: rows.length ? rows : [blankRow()],
        start: basedOn ? toDateInput(basedOn[Q.proposedStartDate]) : toDateInput(state.request?.[R.preferredStartDate]),
        end: basedOn ? toDateInput(basedOn[Q.proposedEndDate]) : toDateInput(state.request?.[R.preferredEndDate]),
        note: basedOn ? (basedOn[Q.note] ?? '') : ''
    };
    $('#quote-items-collapsible')?.setAttribute('open', '');
    render();
}

function cancelEditor()
{
    state.editor = null;
    showMessage('#quotes-message');
    render();
}

function lineTotal(row)
{
    const qty = Number(row.baseQuantity) || 0; const waste = Number(row.wastePct) || 0; const price = Number(row.unitPrice) || 0;
    return Math.round(Math.round(qty * (1 + waste / 100) * 100) / 100 * price * 100) / 100;
}

function renderEditor()
{
    const container = $('#quote-items-container');
    if (!container) return;
    const editor = state.editor;
    const columns = 8;

    const field = (text, input, wide = false) => el('label', { className: wide ? 'wide' : '' }, text, input);
    const start = el('input', { type: 'date', id: 'quote-editor-start', value: editor.start, oninput: (e) => { editor.start = e.target.value; } });
    const end = el('input', { type: 'date', id: 'quote-editor-end', value: editor.end, oninput: (e) => { editor.end = e.target.value; } });
    const note = el('textarea', { id: 'quote-editor-note', value: editor.note, maxLength: 5000, oninput: (e) => { editor.note = e.target.value; } });

    const totalsCell = el('tfoot');
    const refreshTotals = () => totalsCell.replaceChildren(...totalsFooter(totalsFor(editor.rows.map((row) => ({ itemType: row.itemType, lineTotal: lineTotal(row) }))), columns).childNodes);

    const body = el('tbody');
    editor.rows.forEach((row, index) => {
        const totalCell = el('td', { className: 'num', text: money(lineTotal(row)) });
        const update = (key) => (e) => { row[key] = e.target.value; totalCell.textContent = money(lineTotal(row)); refreshTotals(); };

        const productSelect = el('select', { 'aria-label': `Line ${index + 1} product`, onchange: (e) => {
            row.productID = e.target.value;
            const product = state.productsByID.get(Number(row.productID));
            if (product && row.itemType === 'material')
            {
                // Fill the price, and turn "Carpet – Bedroom (choose a product)" into "<product> – Bedroom"
                if (row.unitPrice === '' || row.unitPrice === null) row.unitPrice = Number(product.unitPrice);
                if (!row.description) row.description = product.productName;
                else if (/\(choose a product\)$/.test(row.description))
                {
                    const room = row.description.replace(/ \(choose a product\)$/, '').split(' – ').slice(1).join(' – ');
                    row.description = room ? `${product.productName} – ${room}` : product.productName;
                }
            }
            render();
        } },
            el('option', { value: '', text: '—' }),
            state.products.map((p) => el('option', { value: p.productID, text: `${p.productName} (${p.categoryName}) · ${money(p.unitPrice)}/${String(p.pricingUnit).replace('_', ' ')}` })));
        productSelect.value = row.productID === null ? '' : String(row.productID);

        const typeSelect = el('select', { 'aria-label': `Line ${index + 1} type`, onchange: (e) => {
            const wasMaterial = row.itemType === 'material';
            row.itemType = e.target.value;
            if (row.itemType === 'discount' && Number(row.unitPrice) > 0) row.unitPrice = -Number(row.unitPrice);
            // Waste only applies to flooring material: switch the default on or off with the type
            if (wasMaterial && row.itemType !== 'material' && Number(row.wastePct) === DEFAULT_WASTE_PCT) row.wastePct = 0;
            if (!wasMaterial && row.itemType === 'material' && !Number(row.wastePct)) row.wastePct = DEFAULT_WASTE_PCT;
            render();
        } }, ITEM_TYPES.map((type) => el('option', { value: type, text: label(type) })));
        typeSelect.value = row.itemType;

        body.append(el('tr', {},
            el('td', {}, typeSelect),
            el('td', {}, el('input', { type: 'text', value: row.description, maxLength: 500, 'aria-label': `Line ${index + 1} description`, oninput: update('description') })),
            el('td', {}, productSelect),
            el('td', {}, el('input', { type: 'number', className: 'num', min: '0', step: '0.01', value: row.baseQuantity, 'aria-label': `Line ${index + 1} quantity`, oninput: update('baseQuantity') })),
            el('td', {}, el('input', { type: 'number', className: 'num', min: '0', max: '100', step: '0.5', value: row.wastePct, 'aria-label': `Line ${index + 1} waste percent`, oninput: update('wastePct') })),
            el('td', {}, el('input', { type: 'number', className: 'num', step: '0.01', value: row.unitPrice, 'aria-label': `Line ${index + 1} unit price`, oninput: update('unitPrice') })),
            totalCell,
            el('td', {}, el('button', { type: 'button', className: 'btn-secondary', title: 'Remove this line', text: '✕', onclick: () => { editor.rows.splice(index, 1); if (!editor.rows.length) editor.rows.push(blankRow()); render(); } }))
        ));
    });

    const head = ['Type', 'Description', 'Product', 'Quantity', 'Waste %', 'Unit Price', 'Line Total', ''];
    const table = el('table', { className: 'quote-table' },
        el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { className: i >= 3 && i <= 6 ? 'num' : '', text: h })))),
        body, totalsCell);
    refreshTotals();

    const isRevision = editor.mode === 'revise';
    container.replaceChildren(
        el('p', { className: 'quote-empty', text: isRevision
            ? `Revising quote #${editor.basedOn?.[Q.quoteID]}. Sending this creates a new quote and marks #${editor.basedOn?.[Q.quoteID]} as superseded.`
            : 'New quote. Lines were filled from the rooms: check each product, quantity and price. A discount is a negative unit price.' }),
        el('div', { className: 'quote-editor-fields' },
            field('Proposed Start Date', start), field('Proposed End Date (optional)', end), field('Note to the client', note, true)),
        table,
        el('div', { className: 'quote-button-row' },
            el('button', { type: 'button', className: 'btn-secondary', id: 'add-quote-line-btn', text: '+ Add Line', onclick: () => { editor.rows.push(blankRow()); render(); } }),
            isRevision ? null : el('button', { type: 'button', className: 'btn-secondary', id: 'fill-from-rooms-btn', text: 'Refill From Rooms', onclick: async () => {
                if (!window.confirm('Replace the lines with ones built from the rooms?')) return;
                try { editor.rows = await rowsFromRooms(); render(); } catch (err) { showMessage('#quotes-message', err.message, true); }
            } }),
            el('button', { type: 'button', className: 'btn-primary', id: 'send-quote-btn', text: isRevision ? 'Send Revised Quote' : 'Send Quote', onclick: submitEditor }),
            el('button', { type: 'button', className: 'btn-secondary', id: 'cancel-quote-editor-btn', text: 'Cancel', onclick: cancelEditor })
        )
    );
}

async function submitEditor()
{
    const editor = state.editor;
    showMessage('#quotes-message');
    if (!editor.start) return showMessage('#quotes-message', 'Enter a proposed start date.', true);
    if (editor.end && editor.end < editor.start) return showMessage('#quotes-message', 'The proposed end date cannot be before the start date.', true);

    const items = editor.rows.map((row) => ({
        [QI.itemType]: row.itemType, [QI.description]: String(row.description ?? '').trim(),
        [QI.productID]: row.productID === '' || row.productID === null ? null : Number(row.productID),
        [QI.baseQuantity]: row.baseQuantity, [QI.wastePct]: row.wastePct, [QI.unitPrice]: row.unitPrice
    }));

    const button = $('#send-quote-btn');
    if (button) button.disabled = true;
    try
    {
        const { data } = await api('/insert/Quote', { method: 'POST', body: {
            [R.requestID]: state.requestID,
            revisesQuoteID: editor.mode === 'revise' ? editor.basedOn?.[Q.quoteID] ?? null : null,
            quote: { [Q.proposedStartDate]: editor.start, [Q.proposedEndDate]: editor.end || '', [Q.note]: editor.note },
            items
        } });
        state.editor = null;
        state.messagePage = null;
        await reload(data?.quoteID ?? null);
        showMessage('#quotes-message', `Quote #${data?.quoteID} sent to the client.`);
        announceRequestChanged();
    }
    catch (err)
    {
        showMessage('#quotes-message', err.message, true);
        if (button) button.disabled = false;
    }
}

// #endregion

// #region Actions

async function saveQuoteDetails()
{
    const quote = current()?.quote;
    if (!quote) return;
    const start = $('#q-detail-start-date')?.value ?? ''; const end = $('#q-detail-end-date')?.value ?? '';
    if (!start) return showMessage('#quotes-message', 'Enter a proposed start date.', true);
    if (end && end < start) return showMessage('#quotes-message', 'The proposed end date cannot be before the start date.', true);

    try
    {
        await api('/update/Quotes', { method: 'POST', body: { quoteID: quote[Q.quoteID], changes: { [Q.proposedStartDate]: start, [Q.proposedEndDate]: end, [Q.note]: $('#q-detail-note')?.value ?? '' } } });
        await reload(quote[Q.quoteID]);
        showMessage('#quotes-message', 'Quote dates and note saved.');
    }
    catch (err) { showMessage('#quotes-message', err.message, true); }
}

async function withdrawQuote()
{
    const quote = current()?.quote;
    if (!quote || !window.confirm(`Withdraw quote #${quote[Q.quoteID]}? The client will no longer be able to accept it.`)) return;
    try
    {
        await api('/update/Quote/withdraw', { method: 'PATCH', body: { quoteID: quote[Q.quoteID] } });
        await reload(quote[Q.quoteID]);
        showMessage('#quotes-message', `Quote #${quote[Q.quoteID]} withdrawn.`);
    }
    catch (err) { showMessage('#quotes-message', err.message, true); }
}

async function respond(decision)
{
    const quote = current()?.quote;
    if (!quote) return;
    const question = decision === 'accept'
        ? `Accept quote #${quote[Q.quoteID]}? This schedules the installation, and the request's details, rooms and photos can no longer change.`
        : `Reject quote #${quote[Q.quoteID]}? Anna can still send you a new quote.`;
    if (!window.confirm(question)) return;

    try
    {
        const { data } = await api('/update/Quote/respond', { method: 'PATCH', body: { quoteID: quote[Q.quoteID], decision } });
        await reload(quote[Q.quoteID]);
        showMessage('#quotes-message', decision === 'accept' ? `Quote accepted. Installation order #${data?.orderID} is scheduled.` : 'Quote rejected.');
        if (decision === 'accept') announceRequestChanged();
    }
    catch (err) { showMessage('#quotes-message', err.message, true); }
}

async function sendMessage(box)
{
    const quote = current()?.quote;
    const text = box?.value.trim() ?? '';
    if (!quote) return;
    if (!text) return showMessage('.quote-negotiation-message', 'Type a message first.', true);

    const button = $('#send-quote-message-btn');
    if (button) button.disabled = true;
    try
    {
        await api('/insert/Negotiation', { method: 'POST', body: { quoteID: quote[Q.quoteID], messageText: text } });
        state.messagePage = null;
        await reload(quote[Q.quoteID]);
        $('#quote-negotiation-collapsible')?.setAttribute('open', '');
        showMessage('.quote-negotiation-message', 'Message sent.');
    }
    catch (err)
    {
        showMessage('.quote-negotiation-message', err.message, true);
        if (button) button.disabled = false;
    }
}

// #endregion

// #region Start

function setUpTabs()
{
    const quotesTab = $('#select-quotes-tab'); const billsTab = $('#select-bills-tab');
    const quotes = $('#quotes-subsection'); const bills = $('#bills-subsection');
    const show = (showQuotes) => {
        if (quotes) quotes.hidden = !showQuotes;
        if (bills) bills.hidden = showQuotes;
        for (const [tab, active] of [[quotesTab, showQuotes], [billsTab, !showQuotes]])
        {
            if (!tab) continue;
            tab.classList.toggle('active', active);
            tab.classList.toggle('btn-primary', active);
            tab.classList.toggle('btn-secondary', !active);
            tab.setAttribute('aria-selected', String(active));
        }
    };
    quotesTab?.addEventListener('click', () => show(true));
    billsTab?.addEventListener('click', () => show(false));
    show(true);
}

function setUpEvents()
{
    $('#quote-prev-btn')?.addEventListener('click', () => { if (state.index > 0) { state.index -= 1; state.messagePage = null; render(); } });
    $('#quote-next-btn')?.addEventListener('click', () => { if (state.index < state.bundles.length - 1) { state.index += 1; state.messagePage = null; render(); } });
    $('#quote-batch-select')?.addEventListener('change', (e) => { if (!state.editor) { state.index = 0; loadQuotes(Number(e.target.value)); } });

    // Every refresh button in the quotes section reloads the quotes (keeping the selected one)
    for (const id of ['#quote-refresh-btn', '#quote-overview-refresh-btn', '#quote-items-refresh-btn', '#installation-order-refresh-btn', '#quote-negotiation-refresh-btn'])
    {
        $(id)?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (!state.editor) reload(); });
    }

    const nav = $('.quote-negotiation-pagination');
    nav?.querySelector('.btn-prev')?.addEventListener('click', () => {
        const pages = Math.max(1, Math.ceil((current()?.negotiations?.length ?? 0) / MESSAGES_PER_PAGE));
        state.messagePage = Math.max(1, (state.messagePage ?? pages) - 1); renderNegotiation();
    });
    nav?.querySelector('.btn-next')?.addEventListener('click', () => {
        const pages = Math.max(1, Math.ceil((current()?.negotiations?.length ?? 0) / MESSAGES_PER_PAGE));
        state.messagePage = Math.min(pages, (state.messagePage ?? pages) + 1); renderNegotiation();
    });

    // The request was edited, cancelled or rejected elsewhere on the page
    window.addEventListener('flooring-request-changed', (e) => { if (e.detail?.source !== 'quotes' && !state.editor) reload(); });
}

/** Starts the section for one request. Safe to call more than once. */
export async function initQuotesSection({ requestID } = {})
{
    if (state.started || !requestID || !$('#quotes-subsection')) return;
    state.started = true;
    state.requestID = requestID;

    addStyles();
    setUpTabs();
    setUpEvents();

    try { await loadContext(); }
    catch (err) { showMessage('#quotes-message', err.message, true); return; }

    await loadProducts();
    await loadQuotes(1);
}

/** Reloads the quotes (e.g. after the request changes). */
export async function refreshQuotesSection() { if (state.started && !state.editor) await reload(); }

const urlParams = new URLSearchParams(window.location.search);
const urlRequestID = urlParams.get('requestID') ?? urlParams.get('flooringProjectID');
if (urlRequestID)
{
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => initQuotesSection({ requestID: urlRequestID }));
    else initQuotesSection({ requestID: urlRequestID });
}

// #endregion
