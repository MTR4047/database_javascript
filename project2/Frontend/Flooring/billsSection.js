// Bills section of flooringProjectDetails.html (Part C). Uses the page's existing markup (bills-subsection,
// bill-items-collapsible, bill-payment-collapsible, bill-negotiation-collapsible, ...) and these endpoints:
//   POST  /search/RequestID                 the request and what this viewer may do (role)
//   POST  /search/Bills/total               how many bills the request has (for the batch dropdown)
//   POST  /search/Bills/:batch              10 bills per batch, newest first, with items, payment and messages
//   POST  /search/Quote/1                   the accepted quote and its order (to start a bill from its lines)
//   GET   /search/OrderMaterialUsage/:id    material used vs. quoted (extra material goes on the bill)
//   POST  /insert/Bill                      Anna sends the bill for a completed order
//   POST  /insert/Bill/revise               Anna replaces an unpaid or disputed bill (the old one becomes superseded)
//   PATCH /update/Bill/dispute              the client disputes an unpaid bill (with a reason)
//   POST  /insert/Payment                   the client pays with the card on file
//   POST  /insert/Negotiation               a message on an unpaid or disputed bill
//
// It starts by itself when the page URL has ?requestID= or ?flooringProjectID=, reloads when the window event
// 'flooring-request-changed' fires (e.g. Anna completed the order), and fires it after a payment.

import { BILL_TC as B, BILL_ITEM_TC as BI, FLOORING_REQUEST_TC as R, INSTALLATION_ORDER_TC as IO, NEGOTIATION_TC as NEG, PAYMENT_TC as PAY, QUOTE_TC as Q, QUOTE_ITEM_TC as QI, quoteBillBatchQuantity } from "../../Public/constants.js";
import { ROLES } from "../../Public/sessionMGMT.js";
import { api, el, formatDateTime, label, money, showMessage, toDateInput } from "./quotesSection.js";

const OPEN_BILL_STATUSES = ['unpaid', 'disputed'];
const BILL_ITEM_TYPES = ['material', 'removal', 'labor', 'underlayment', 'trim', 'stairs', 'delivery', 'additional_material',
    'subfloor_repair', 'additional_labor', 'upgrade', 'charge', 'discount', 'credit'];
const NEGATIVE_TYPES = ['discount', 'credit'];
const OVERDUE_DAYS = 7;          // queries 8 and 9: unpaid more than 7 days after the bill date
const MESSAGES_PER_PAGE = 8;

const state = {
    requestID: null,
    started: false,
    permissions: null,
    total: 0,
    batch: 1,
    bundles: [],                // { bill, items, payment, negotiations }, newest first
    index: 0,
    order: null,                // the accepted quote's installation order
    acceptedBundle: null,       // { quote, items } of the accepted quote
    editor: null,               // { mode: 'new' | 'revise', basedOn: bill|null, rows }
    disputing: false,
    messagePage: null
};

const $ = (selector) => document.querySelector(selector);
const isContractor = () => state.permissions?.role === ROLES.CONTRACTOR;
const isOwnerClient = () => state.permissions?.role === ROLES.CLIENT;
const current = () => state.bundles[state.index] ?? null;
const billIsOpen = (bill) => Boolean(bill) && OPEN_BILL_STATUSES.includes(bill[B.status]);
const currentBill = () => state.bundles.find((b) => b.bill?.[B.status] !== 'superseded')?.bill ?? null;
const lineTotalOf = (row) => Math.round((Number(row.quantity) || 0) * (Number(row.unitPrice) || 0) * 100) / 100;

function daysSince(val)
{
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? 0 : Math.floor((Date.now() - d.getTime()) / 86400000);
}

// #region Loading

async function loadContext()
{
    const { data } = await api('/search/RequestID', { method: 'POST', body: { [R.requestID]: state.requestID } });
    state.permissions = data?.permissions ?? null;
}

/** The accepted quote's order (bills belong to it). Quotes are newest first and nothing is quoted after acceptance. */
async function loadOrder()
{
    state.order = null; state.acceptedBundle = null;
    try
    {
        const res = await api('/search/Quote/1', { method: 'POST', body: { [R.requestID]: state.requestID, overview: true, items: true, installationOrder: true } });
        const accepted = (res.data ?? []).find((bundle) => bundle.installationOrder);
        if (accepted) { state.order = accepted.installationOrder; state.acceptedBundle = accepted; }
    }
    catch (err) { if (err.status !== 404) throw err; }
}

async function loadBills(batch = state.batch, keepBillID = null)
{
    try
    {
        const totalRes = await api('/search/Bills/total', { method: 'POST', body: { [R.requestID]: state.requestID } });
        state.total = Number(totalRes.data) || 0;
        const maxBatch = Math.max(1, Math.ceil(state.total / quoteBillBatchQuantity));
        state.batch = Math.min(Math.max(1, Number(batch) || 1), maxBatch);

        if (state.total === 0) state.bundles = [];
        else
        {
            try
            {
                const res = await api(`/search/Bills/${state.batch}`, { method: 'POST', body: { [R.requestID]: state.requestID, overview: true, items: true, payment: true, negotiations: true } });
                state.bundles = Array.isArray(res.data) ? res.data : [];
            }
            catch (err) { if (err.status === 404) state.bundles = []; else throw err; }
        }
        const keep = keepBillID ? state.bundles.findIndex((b) => Number(b.bill?.[B.billID]) === Number(keepBillID)) : -1;
        state.index = keep >= 0 ? keep : 0;
    }
    catch (err)
    {
        state.bundles = [];
        showMessage('#bills-message', err.message, true);
    }
}

async function reload(keepBillID = current()?.bill?.[B.billID] ?? null)
{
    try { await loadContext(); await loadOrder(); }
    catch (err) { showMessage('#bills-message', err.message, true); }
    await loadBills(keepBillID ? state.batch : 1, keepBillID);
    render();
}

// #endregion

// #region Rendering

function render()
{
    renderTabLabel();
    renderAdminActions();
    renderSelector();
    renderOverview();
    if (state.editor) renderEditor(); else renderItems();
    renderPayment();
    renderActions();
    renderNegotiation();
}

function renderTabLabel()
{
    const tab = $('#select-bills-tab');
    if (tab) tab.textContent = state.total ? `Bills (${state.total})` : 'Bills';
}

function renderAdminActions()
{
    const slot = $('#bill-admin-actions');
    if (!slot) return;
    slot.replaceChildren();
    if (isContractor() && !state.editor && state.order?.[IO.status] === 'completed' && !currentBill())
    { slot.append(el('button', { type: 'button', className: 'btn-primary', id: 'new-bill-btn', text: 'Create Bill', onclick: () => startEditor('new') })); }
}

function renderSelector()
{
    const list = $('#bill-list-selector');
    const batchSelect = $('#bill-batch-select');
    const maxBatch = Math.max(1, Math.ceil(state.total / quoteBillBatchQuantity));
    if (batchSelect) { for (const option of batchSelect.options) option.disabled = Number(option.value) > maxBatch; batchSelect.value = String(state.batch); }

    if (list)
    {
        list.replaceChildren();
        if (!state.bundles.length)
        {
            let text;
            if (state.editor) text = 'Writing the bill…';
            else if (!state.order) text = 'No bills. A bill is sent after a quote is accepted and the job is completed.';
            else if (state.order[IO.status] !== 'completed') text = isContractor() ? 'Complete the installation order (Quotes tab) before sending the bill.' : 'Your bill will appear here once the job is completed.';
            else text = isContractor() ? 'The job is completed. Click "Create Bill" to send the bill.' : 'The job is completed. Anna will send your bill soon.';
            list.append(el('p', { className: 'quote-empty', text }));
        }
        state.bundles.forEach((bundle, i) => {
            const bill = bundle.bill ?? {};
            const total = (bundle.items ?? []).reduce((sum, item) => sum + Number(item[BI.lineTotal] || 0), 0);
            list.append(el('button', {
                type: 'button', className: `quote-chip${i === state.index ? ' selected' : ''}`,
                text: `#${bill[B.billID]} · ${label(bill[B.status])} · ${money(total)}`,
                onclick: () => { if (!state.editor) { state.index = i; state.disputing = false; state.messagePage = null; showMessage('#bills-message'); render(); } }
            }));
        });
    }

    const bill = current()?.bill;
    const indicator = $('#bill-selection-indicator');
    if (indicator) indicator.textContent = bill ? `Bill #${bill[B.billID]} (${(state.batch - 1) * quoteBillBatchQuantity + state.index + 1} of ${state.total})` : 'Bill #—';
    const prev = $('#bill-prev-btn'); const next = $('#bill-next-btn');
    if (prev) prev.disabled = Boolean(state.editor) || state.index <= 0;
    if (next) next.disabled = Boolean(state.editor) || state.index >= state.bundles.length - 1;
}

function renderOverview()
{
    const bill = state.editor?.mode === 'new' ? null : current()?.bill;
    const set = (id, val) => { const node = $(id); if (node) node.textContent = val ?? '—'; };
    set('#b-detail-id', bill?.[B.billID]);
    set('#b-detail-order-id', bill?.[B.orderID] ?? state.order?.[IO.orderID]);

    let generated = bill ? formatDateTime(bill[B.generatedAt]) : '—';
    const days = bill ? daysSince(bill[B.generatedAt]) : 0;
    if (billIsOpen(bill) && days > OVERDUE_DAYS) generated += ` — overdue (${days} days)`;
    set('#b-detail-generated-at', generated);
    const generatedNode = $('#b-detail-generated-at');
    if (generatedNode) generatedNode.style.color = billIsOpen(bill) && days > OVERDUE_DAYS ? 'var(--error-color, #c0392b)' : '';

    // Status changes through actions (dispute, revise, pay), so the dropdown only shows it
    const status = $('#b-detail-status');
    if (status)
    {
        if (status.options.length <= 1)
        { status.replaceChildren(el('option', { value: 'none', text: '—' }), ...['unpaid', 'disputed', 'paid', 'superseded'].map((v) => el('option', { value: v, text: label(v) }))); }
        status.value = bill?.[B.status] ?? 'none';
        status.disabled = true;
    }
}

function totalsFooter(lines, columns)
{
    const charges = lines.filter((l) => !NEGATIVE_TYPES.includes(l.itemType)).reduce((sum, l) => sum + l.lineTotal, 0);
    const credits = lines.filter((l) => NEGATIVE_TYPES.includes(l.itemType)).reduce((sum, l) => sum + l.lineTotal, 0);
    const row = (name, amount) => el('tr', {}, el('td', { colSpan: columns - 1, className: 'num', text: name }), el('td', { className: 'num', text: money(amount) }));
    return el('tfoot', {}, row('Charges', charges), row('Discounts & credits', credits), row('Total due', charges + credits));
}

function renderItems()
{
    const container = $('#bill-items-container');
    if (!container) return;
    const bundle = current();
    if (!bundle) { container.replaceChildren(el('p', { className: 'quote-empty', text: 'No bill selected.' })); return; }

    const items = bundle.items ?? [];
    const head = ['#', 'Type', 'Description', 'Quantity', 'Unit Price', 'Line Total'];
    container.replaceChildren(el('table', { className: 'quote-table' },
        el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { className: i >= 3 ? 'num' : '', text: h })))),
        el('tbody', {}, items.map((item) => el('tr', {},
            el('td', { text: item[BI.lineNumber] }),
            el('td', { text: label(item[BI.itemType]) }),
            el('td', { text: item[BI.description] }),
            el('td', { className: 'num', text: Number(item[BI.quantity]).toLocaleString() }),
            el('td', { className: 'num', text: money(item[BI.unitPrice]) }),
            el('td', { className: 'num', text: money(item[BI.lineTotal]) })))),
        totalsFooter(items.map((item) => ({ itemType: item[BI.itemType], lineTotal: Number(item[BI.lineTotal]) || 0 })), head.length)));
}

function renderPayment()
{
    const container = $('#bill-payment-container');
    const actions = $('#bill-payment-actions');
    if (!container || !actions) return;
    container.replaceChildren(); actions.replaceChildren();

    const bundle = current();
    const bill = bundle?.bill;
    if (!bill || state.editor) return;
    const total = (bundle.items ?? []).reduce((sum, item) => sum + Number(item[BI.lineTotal] || 0), 0);

    if (bundle.payment)
    {
        const hours = (new Date(bundle.payment[PAY.paidAt]) - new Date(bill[B.generatedAt])) / 3600000;
        container.append(el('p', { text: `Paid ${money(total)} on ${formatDateTime(bundle.payment[PAY.paidAt])}${Number.isFinite(hours) ? ` (${hours < 24 ? 'within a day' : `${Math.round(hours / 24)} days`} after the bill).` : '.'}` }));
        return;
    }
    if (bill[B.status] === 'superseded') { container.append(el('p', { className: 'quote-empty', text: 'This bill was replaced by a revised bill, so it is not paid.' })); return; }

    container.append(el('p', { className: 'quote-empty', text: `Not paid yet. Amount due: ${money(total)}.` }));
    if (isOwnerClient() && billIsOpen(bill))
    { actions.append(el('button', { type: 'button', className: 'btn-primary', id: 'pay-bill-btn', text: `Pay ${money(total)}`, onclick: () => payBill(total) })); }
}

function renderActions()
{
    const panel = $('#bill-actions-panel');
    if (!panel) return;
    panel.replaceChildren();
    const bill = current()?.bill;
    if (state.editor || !bill) return;

    if (isOwnerClient() && bill[B.status] === 'unpaid')
    {
        if (state.disputing)
        {
            const box = el('textarea', { id: 'bill-dispute-reason', maxLength: 2000, placeholder: 'What is wrong with this bill? Anna will see this message.' });
            panel.append(el('div', {},
                el('label', { htmlFor: 'bill-dispute-reason', className: 'detail-label', text: 'Reason for the dispute' }), box,
                el('div', { className: 'quote-button-row' },
                    el('button', { type: 'button', className: 'btn-danger', id: 'submit-dispute-btn', text: 'Submit Dispute', onclick: () => disputeBill(box.value) }),
                    el('button', { type: 'button', className: 'btn-secondary', text: 'Cancel', onclick: () => { state.disputing = false; renderActions(); } }))));
        }
        else panel.append(el('div', { className: 'quote-button-row' },
            el('button', { type: 'button', className: 'btn-danger', id: 'dispute-bill-btn', text: 'Dispute Bill', onclick: () => { state.disputing = true; renderActions(); } })));
    }
    if (isContractor() && billIsOpen(bill))
    {
        panel.append(el('div', { className: 'quote-button-row' },
            el('button', { type: 'button', className: 'btn-secondary', id: 'revise-bill-btn', text: 'Revise Bill', onclick: () => startEditor('revise') })));
    }
}

function renderNegotiation()
{
    const thread = $('.bill-negotiation-thread');
    const composer = $('.bill-negotiation-composer');
    const summary = $('#bill-negotiation-collapsible summary strong');
    const bundle = current();
    const messages = state.editor ? [] : (bundle?.negotiations ?? []);
    if (summary) summary.textContent = `Bill Negotiation / Disputes${messages.length ? ` (${messages.length})` : ''}`;
    if (!thread || !composer) return;

    const pages = Math.max(1, Math.ceil(messages.length / MESSAGES_PER_PAGE));
    const page = state.messagePage === null ? pages : Math.min(Math.max(1, state.messagePage), pages);
    thread.replaceChildren();
    thread.className = 'bill-negotiation-thread chat-thread';
    if (!bundle) thread.append(el('p', { className: 'quote-empty', text: 'Messages appear here once a bill is sent.' }));
    else if (!messages.length) thread.append(el('p', { className: 'quote-empty', text: 'No messages about this bill.' }));
    for (const message of messages.slice((page - 1) * MESSAGES_PER_PAGE, page * MESSAGES_PER_PAGE))
    {
        const sender = message[NEG.sender] === 'contractor' ? 'contractor' : 'client';
        thread.append(el('div', { className: `chat-bubble ${sender}` },
            el('span', { className: 'chat-meta', text: `${sender === 'contractor' ? 'Anna (contractor)' : 'Client'} · ${formatDateTime(message[NEG.createdAt])}` }),
            message[NEG.messageText]));
    }

    const nav = $('.bill-negotiation-pagination');
    if (nav)
    {
        nav.querySelector('.page-indicator').textContent = `Page ${page} of ${pages}`;
        nav.querySelector('.btn-prev').disabled = page <= 1;
        nav.querySelector('.btn-next').disabled = page >= pages;
    }

    composer.replaceChildren();
    const bill = bundle?.bill;
    if (bill && !state.editor && billIsOpen(bill) && (isContractor() || isOwnerClient()))
    {
        const box = el('textarea', { id: 'bill-message-input', maxLength: 2000, placeholder: isContractor() ? 'Reply to the client…' : 'Ask Anna about this bill…' });
        composer.append(el('div', { className: 'chat-composer' }, box,
            el('button', { type: 'button', className: 'btn-primary', id: 'send-bill-message-btn', text: 'Send', onclick: () => sendMessage(box) })));
    }
    else if (bill && !state.editor)
    { composer.append(el('p', { className: 'quote-empty', text: `This bill is ${label(bill[B.status]).toLowerCase()}, so its negotiation is closed.` })); }
}

// #endregion

// #region Bill editor (Anna: new bill or revised bill)

const blankRow = (overrides = {}) => ({ itemType: 'charge', description: '', quantity: 1, unitPrice: '', ...overrides });

/** A new bill starts from the accepted quote's lines, plus extra material where more was used than quoted. */
async function rowsFromQuote()
{
    const rows = (state.acceptedBundle?.items ?? []).map((item) => ({
        itemType: item[QI.itemType], description: item[QI.description] ?? '',
        quantity: Number(item[QI.quantity]), unitPrice: Number(item[QI.unitPrice])
    }));
    if (state.order)
    {
        try
        {
            const { data } = await api(`/search/OrderMaterialUsage/${state.order[IO.orderID]}`);
            for (const plan of data?.planned ?? [])
            {
                const used = (data.usage ?? []).find((u) => Number(u.productID) === Number(plan.productID));
                const extra = used ? Math.round((Number(used.actualQuantityUsed) - Number(plan.estimatedQuantity)) * 100) / 100 : 0;
                if (extra > 0)
                {
                    rows.push({ itemType: 'additional_material', quantity: extra, unitPrice: Number(plan.unitPrice),
                        description: `Additional ${plan.productName} (used ${Number(used.actualQuantityUsed)}, quoted ${Number(plan.estimatedQuantity)})` });
                }
            }
        }
        catch (err) { showMessage('#bills-message', `Couldn't add extra material: ${err.message}`, true); }
    }
    return rows.length ? rows : [blankRow()];
}

async function startEditor(mode)
{
    showMessage('#bills-message');
    const basedOn = mode === 'revise' ? current()?.bill ?? null : null;
    const rows = mode === 'revise'
        ? (current()?.items ?? []).map((item) => ({ itemType: item[BI.itemType], description: item[BI.description] ?? '', quantity: Number(item[BI.quantity]), unitPrice: Number(item[BI.unitPrice]) }))
        : await rowsFromQuote();
    state.editor = { mode, basedOn, rows: rows.length ? rows : [blankRow()] };
    state.disputing = false;
    $('#bill-items-collapsible')?.setAttribute('open', '');
    render();
}

function renderEditor()
{
    const container = $('#bill-items-container');
    if (!container) return;
    const editor = state.editor;
    const columns = 6;

    const footer = el('tfoot');
    const refreshTotals = () => footer.replaceChildren(...totalsFooter(editor.rows.map((row) => ({ itemType: row.itemType, lineTotal: lineTotalOf(row) })), columns).childNodes);

    const body = el('tbody');
    editor.rows.forEach((row, index) => {
        const totalCell = el('td', { className: 'num', text: money(lineTotalOf(row)) });
        const update = (key) => (e) => { row[key] = e.target.value; totalCell.textContent = money(lineTotalOf(row)); refreshTotals(); };
        const typeSelect = el('select', { 'aria-label': `Line ${index + 1} type`, onchange: (e) => {
            row.itemType = e.target.value;
            if (NEGATIVE_TYPES.includes(row.itemType) && Number(row.unitPrice) > 0) row.unitPrice = -Number(row.unitPrice);
            if (!NEGATIVE_TYPES.includes(row.itemType) && Number(row.unitPrice) < 0) row.unitPrice = -Number(row.unitPrice);
            render();
        } }, BILL_ITEM_TYPES.map((type) => el('option', { value: type, text: label(type) })));
        typeSelect.value = row.itemType;

        body.append(el('tr', {},
            el('td', {}, typeSelect),
            el('td', {}, el('input', { type: 'text', value: row.description, maxLength: 500, 'aria-label': `Line ${index + 1} description`, oninput: update('description') })),
            el('td', {}, el('input', { type: 'number', className: 'num', min: '0', step: '0.01', value: row.quantity, 'aria-label': `Line ${index + 1} quantity`, oninput: update('quantity') })),
            el('td', {}, el('input', { type: 'number', className: 'num', step: '0.01', value: row.unitPrice, 'aria-label': `Line ${index + 1} unit price`, oninput: update('unitPrice') })),
            totalCell,
            el('td', {}, el('button', { type: 'button', className: 'btn-secondary', title: 'Remove this line', text: '✕', onclick: () => { editor.rows.splice(index, 1); if (!editor.rows.length) editor.rows.push(blankRow()); render(); } }))));
    });
    refreshTotals();

    const head = ['Type', 'Description', 'Quantity', 'Unit Price', 'Line Total', ''];
    const isRevision = editor.mode === 'revise';
    container.replaceChildren(
        el('p', { className: 'quote-empty', text: isRevision
            ? `Revising bill #${editor.basedOn?.[B.billID]}. Sending this creates a new bill and marks #${editor.basedOn?.[B.billID]} as superseded.`
            : 'New bill. The lines come from the accepted quote, plus any material used beyond the quote. Discounts and credits are negative.' }),
        el('table', { className: 'quote-table' },
            el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { className: i >= 2 && i <= 4 ? 'num' : '', text: h })))), body, footer),
        el('div', { className: 'quote-button-row' },
            el('button', { type: 'button', className: 'btn-secondary', id: 'add-bill-line-btn', text: '+ Add Line', onclick: () => { editor.rows.push(blankRow()); render(); } }),
            el('button', { type: 'button', className: 'btn-primary', id: 'send-bill-btn', text: isRevision ? 'Send Revised Bill' : 'Send Bill', onclick: submitEditor }),
            el('button', { type: 'button', className: 'btn-secondary', id: 'cancel-bill-editor-btn', text: 'Cancel', onclick: () => { state.editor = null; showMessage('#bills-message'); render(); } })),
        el('p', { className: 'status-text', id: 'bill-editor-message' }));
}

async function submitEditor()
{
    const editor = state.editor;
    const items = editor.rows.map((row) => ({ [BI.itemType]: row.itemType, [BI.description]: String(row.description ?? '').trim(), [BI.quantity]: row.quantity, [BI.unitPrice]: row.unitPrice }));
    const button = $('#send-bill-btn');
    if (button) button.disabled = true;
    try
    {
        const { data } = editor.mode === 'revise'
            ? await api('/insert/Bill/revise', { method: 'POST', body: { billID: editor.basedOn?.[B.billID], items } })
            : await api('/insert/Bill', { method: 'POST', body: { orderID: state.order?.[IO.orderID], items } });
        state.editor = null; state.messagePage = null;
        await reload(data?.billID ?? null);
        showMessage('#bills-message', `Bill #${data?.billID} sent to the client.`);
        window.dispatchEvent(new CustomEvent('flooring-request-changed', { detail: { source: 'bills' } }));
    }
    catch (err)
    {
        showMessage('#bill-editor-message', err.message, true);
        if (button) button.disabled = false;
    }
}

// #endregion

// #region Client and message actions

async function disputeBill(reason)
{
    const bill = current()?.bill;
    if (!bill) return;
    if (!reason.trim()) return showMessage('#bills-message', 'Explain what is wrong with the bill.', true);
    try
    {
        await api('/update/Bill/dispute', { method: 'PATCH', body: { billID: bill[B.billID], reason } });
        state.disputing = false; state.messagePage = null;
        await reload(bill[B.billID]);
        $('#bill-negotiation-collapsible')?.setAttribute('open', '');
        showMessage('#bills-message', 'Bill disputed. Anna will review it and reply here or send a revised bill.');
    }
    catch (err) { showMessage('#bills-message', err.message, true); }
}

async function payBill(total)
{
    const bill = current()?.bill;
    if (!bill || !window.confirm(`Pay ${money(total)} for bill #${bill[B.billID]} with the card on file?`)) return;
    try
    {
        const { data } = await api('/insert/Payment', { method: 'POST', body: { billID: bill[B.billID] } });
        await reload(bill[B.billID]);
        showMessage('#bill-payment-message', `Paid with the card ending in ${data?.cardLast4 ?? '••••'}. Thank you!`);
        window.dispatchEvent(new CustomEvent('flooring-request-changed', { detail: { source: 'bills' } }));
    }
    catch (err) { showMessage('#bill-payment-message', err.message, true); }
}

async function sendMessage(box)
{
    const bill = current()?.bill;
    const text = box?.value.trim() ?? '';
    if (!bill) return;
    if (!text) return showMessage('.bill-negotiation-message', 'Type a message first.', true);
    try
    {
        await api('/insert/Negotiation', { method: 'POST', body: { billID: bill[B.billID], messageText: text } });
        state.messagePage = null;
        await reload(bill[B.billID]);
        $('#bill-negotiation-collapsible')?.setAttribute('open', '');
        showMessage('.bill-negotiation-message', 'Message sent.');
    }
    catch (err) { showMessage('.bill-negotiation-message', err.message, true); }
}

// #endregion

// #region Start

function setUpEvents()
{
    $('#bill-prev-btn')?.addEventListener('click', () => { if (!state.editor && state.index > 0) { state.index -= 1; state.disputing = false; state.messagePage = null; render(); } });
    $('#bill-next-btn')?.addEventListener('click', () => { if (!state.editor && state.index < state.bundles.length - 1) { state.index += 1; state.disputing = false; state.messagePage = null; render(); } });
    $('#bill-batch-select')?.addEventListener('change', async (e) => { if (!state.editor) { await loadBills(Number(e.target.value)); render(); } });

    for (const id of ['#bill-refresh-btn', '#bill-overview-refresh-btn', '#bill-items-refresh-btn', '#bill-payment-refresh-btn', '#bill-negotiation-refresh-btn'])
    { $(id)?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (!state.editor) reload(); }); }

    const nav = $('.bill-negotiation-pagination');
    const pages = () => Math.max(1, Math.ceil((current()?.negotiations?.length ?? 0) / MESSAGES_PER_PAGE));
    nav?.querySelector('.btn-prev')?.addEventListener('click', () => { state.messagePage = Math.max(1, (state.messagePage ?? pages()) - 1); renderNegotiation(); });
    nav?.querySelector('.btn-next')?.addEventListener('click', () => { state.messagePage = Math.min(pages(), (state.messagePage ?? pages()) + 1); renderNegotiation(); });

    // The order was completed, the request changed, ... elsewhere on the page
    window.addEventListener('flooring-request-changed', (e) => { if (e.detail?.source !== 'bills' && !state.editor) reload(); });
}

export async function initBillsSection({ requestID } = {})
{
    if (state.started || !requestID || !$('#bills-subsection')) return;
    state.started = true;
    state.requestID = requestID;
    setUpEvents();
    await reload(null);
}

const urlParams = new URLSearchParams(window.location.search);
const urlRequestID = urlParams.get('requestID') ?? urlParams.get('flooringProjectID');
if (urlRequestID)
{
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => initBillsSection({ requestID: urlRequestID }));
    else initBillsSection({ requestID: urlRequestID });
}

// #endregion
