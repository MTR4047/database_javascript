import { FLOORING_PRODUCT_TC as P, ROOMAREA_TC } from "../../Public/constants.js";
import { fetchActiveRole, getDashboardUrl, removeSessionStorageContents, ROLES, setupHeaderUI, signOutBackend, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { updatePaginationUI } from "../Stylesheets/generalUIElements.js";

const API_BASE = 'http://localhost:5050';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const PRICING_UNIT_LABELS = Object.freeze({ sq_ft: 'sq ft', box: 'box', piece: 'piece' });

// URL parameters: flooringProductID opens a product; flooringProjectID + roomName put a client in "choose for this room" mode
const urlParams = new URLSearchParams(window.location.search);
const URL_PRODUCT_ID = urlParams.get('flooringProductID');
const URL_PROJECT_ID = urlParams.get('flooringProjectID');
const URL_ROOM_NAME = urlParams.get('roomName');

const state = {
    role: null,
    page: 1,
    hasNextPage: false,
    room: null,            // set in client mode when the room can still change
    products: new Map(),   // productID -> product row for the current page
    detailProduct: null,   // product shown in the detail modal
    editingProduct: null,  // product being edited in the form (null = adding)
    pendingImage: null     // data URL of a newly chosen image
};

const $ = (selector) => document.querySelector(selector);
const isContractor = () => state.role === ROLES.CONTRACTOR;

// #region API helpers

/** fetch() against the backend with the session token; returns the parsed JSON or throws with the server's message. */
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
    { throw new Error(data.error || data.message || `Request failed (${response.status}).`); }

    return data;
}

// #endregion

// #region Formatting helpers

const formatMoney = (value) => Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const formatNumber = (value) => String(Number(value)); // "24.00" -> "24"
const hasValue = (value) => value !== null && value !== undefined && value !== '';

function formatPrice(product)
{ return `${formatMoney(product[P.unitPrice])} / ${PRICING_UNIT_LABELS[product[P.pricingUnit]] ?? product[P.pricingUnit]}`; }

function formatSize(product)
{
    const parts = [];
    if (hasValue(product[P.lengthIn])) parts.push(`${formatNumber(product[P.lengthIn])} × ${formatNumber(product[P.widthIn])} in`);
    if (hasValue(product[P.sqFtPerBox])) parts.push(`${formatNumber(product[P.sqFtPerBox])} sq ft per box`);
    return parts.join(' · ');
}

/** Image element for a product, or a placeholder with its initial when it has no image (or the file is missing). */
function createProductImage(product, className)
{
    const placeholder = document.createElement('div');
    placeholder.className = `${className} product-image-placeholder`;
    placeholder.textContent = (product[P.productName] ?? '?').trim().charAt(0).toUpperCase();
    placeholder.setAttribute('aria-hidden', 'true');

    if (!product[P.imagePath]) return placeholder;

    const img = document.createElement('img');
    img.className = className;
    img.src = `../${product[P.imagePath]}`; // stored relative to the Frontend folder
    img.alt = product[P.productName] ?? 'Product image';
    img.loading = 'lazy';
    img.addEventListener('error', () => img.replaceWith(placeholder), { once: true });
    return img;
}

function showNotice(message, isError = false)
{
    const notice = $('#page-notice');
    notice.textContent = message;
    notice.classList.toggle('notice-error', isError);
    notice.hidden = !message;
}

function fillSelect(select, values, labelFn = (value) => value)
{
    const keepFirst = select.options[0];
    select.replaceChildren(keepFirst);
    for (const value of values)
    {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = labelFn(value);
        select.appendChild(option);
    }
}

// #endregion

// #region Session and page mode

async function checkExistingSession()
{
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);

    const role = await fetchActiveRole(token, user);
    if (!role)
    {
        removeSessionStorageContents();
        await signOutBackend(token, user);
        window.location.href = '../index.html';
        return false;
    }

    state.role = role;
    setupHeaderUI(user, '../index.html', `../Dashboard/${getDashboardUrl(role)}`);
    $('#dashboard-btn')?.addEventListener('click', () => { window.location.href = `../Dashboard/${getDashboardUrl(role)}`; });
    return true;
}

/** Client mode: load the room from the URL and show the banner, or explain why it can't be changed. */
async function setUpClientRoomMode()
{
    if (isContractor() || !URL_PROJECT_ID || !URL_ROOM_NAME) return;

    const projectLink = `./flooringProjectDetails.html?flooringProjectID=${encodeURIComponent(URL_PROJECT_ID)}`;

    try
    {
        const { data: room } = await api(`/search/RoomArea/${encodeURIComponent(URL_PROJECT_ID)}/${encodeURIComponent(URL_ROOM_NAME)}`);
        if (!room.canChangeFlooring)
        {
            showNotice(`Request #${room[ROOMAREA_TC.requestID]} can no longer change its flooring because it has an accepted quote or is closed. You can still browse the products.`);
            return;
        }

        state.room = room;
        $('#banner-request-id').textContent = room[ROOMAREA_TC.requestID];
        $('#banner-room-name').textContent = room[ROOMAREA_TC.roomName];
        $('#banner-cancel-link').href = projectLink;
        $('#room-banner').hidden = false;
        await showCurrentRoomChoice();
    }
    catch (err)
    { showNotice(`Couldn't load the room: ${err.message} You can still browse the products.`, true); }
}

async function showCurrentRoomChoice()
{
    const room = state.room;
    const label = $('#banner-current-choice');
    if (!room) return;

    if (hasValue(room[ROOMAREA_TC.desiredProductID]))
    {
        try
        {
            const { data: product } = await api(`/search/FlooringProduct/id/${room[ROOMAREA_TC.desiredProductID]}`);
            label.textContent = `Current choice: ${product[P.productName]} (${product[P.manufacturer]})`;
        }
        catch { label.textContent = `Current choice: product #${room[ROOMAREA_TC.desiredProductID]}`; }
    }
    else if (hasValue(room[ROOMAREA_TC.desiredCategoryName]))
    { label.textContent = `Current choice: any ${room[ROOMAREA_TC.desiredCategoryName]} product`; }
    else
    { label.textContent = ''; }
}

async function saveRoomChoice(choice)
{
    const room = state.room;
    await api('/update/RoomArea/product', {
        method: 'PATCH',
        body: { flooringProjectID: room[ROOMAREA_TC.requestID], roomName: room[ROOMAREA_TC.roomName], ...choice }
    });
    window.location.href = `./flooringProjectDetails.html?flooringProjectID=${encodeURIComponent(room[ROOMAREA_TC.requestID])}`;
}

// #endregion

// #region Filters and grid

async function loadFilterOptions()
{
    const { data } = await api('/search/FlooringProduct/filters');

    fillSelect($('#filter-category'), data.categories);
    fillSelect($('#filter-color'), data.colors);
    fillSelect($('#form-categoryName'), data.categories);
    fillSelect($('#banner-category-select'), data.categories);

    const dimensionValues = data.dimensions.map((d) => `${formatNumber(d[P.lengthIn])}x${formatNumber(d[P.widthIn])}`);
    const dimensionSelect = $('#filter-dimensions');
    const boxOption = dimensionSelect.options[1];
    fillSelect(dimensionSelect, dimensionValues, (value) => value.replace('x', ' × ') + ' in');
    dimensionSelect.insertBefore(boxOption, dimensionSelect.options[1]);

    // Show the catalog's price range in the label, e.g. "Price ($2.25 – $28.00)"
    if (data.minPrice !== null && data.maxPrice !== null)
    { $('label[for="filter-min-price"]').textContent = `Price (${formatMoney(data.minPrice)} – ${formatMoney(data.maxPrice)})`; }
}

function readFilters()
{
    const filters = {
        name: $('#filter-name').value.trim(),
        category: $('#filter-category').value,
        color: $('#filter-color').value,
        minPrice: $('#filter-min-price').value,
        maxPrice: $('#filter-max-price').value,
        dimensions: $('#filter-dimensions').value
    };
    return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ''));
}

async function loadProducts(page = 1)
{
    const grid = $('#product-grid');
    state.page = Math.max(1, page);
    grid.replaceChildren(gridMessage('Loading products...'));

    try
    {
        const query = new URLSearchParams(readFilters()).toString();
        const result = await api(`/search/FlooringProduct/${state.page}${query ? `?${query}` : ''}`);
        state.hasNextPage = Boolean(result.hasNextPage);
        renderProducts(result.data ?? []);
    }
    catch (err)
    {
        state.hasNextPage = false;
        grid.replaceChildren(gridMessage(`Failed to load products: ${err.message}`));
    }

    updatePaginationUI('#product-pagination', state.page, state.hasNextPage);
}

function gridMessage(text)
{
    const message = document.createElement('p');
    message.className = 'grid-message';
    message.textContent = text;
    return message;
}

function renderProducts(products)
{
    const grid = $('#product-grid');
    state.products = new Map(products.map((product) => [Number(product[P.productID]), product]));

    if (products.length === 0)
    {
        grid.replaceChildren(gridMessage('No products match these filters.'));
        return;
    }

    grid.replaceChildren(...products.map(createProductCard));
}

function createProductCard(product)
{
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'product-card';
    card.addEventListener('click', () => openDetail(product));

    const body = document.createElement('div');
    body.className = 'product-card-body';

    const name = document.createElement('span');
    name.className = 'product-name';
    name.textContent = product[P.productName];

    const maker = document.createElement('span');
    maker.className = 'product-meta';
    maker.textContent = product[P.manufacturer];

    const kind = document.createElement('span');
    kind.className = 'product-meta';
    kind.textContent = [product[P.categoryName], product[P.color]].filter(hasValue).join(' · ');

    const price = document.createElement('span');
    price.className = 'product-price';
    price.textContent = formatPrice(product);

    body.append(name, maker, kind, price);

    const size = formatSize(product);
    if (size)
    {
        const sizeEl = document.createElement('span');
        sizeEl.className = 'product-meta';
        sizeEl.textContent = size;
        body.appendChild(sizeEl);
    }

    card.append(createProductImage(product, 'product-image'), body);
    return card;
}

function setUpFilterEvents()
{
    const form = $('#filter-form');
    let nameTimer = null;

    form.addEventListener('submit', (event) => { event.preventDefault(); loadProducts(1); });
    $('#filter-name').addEventListener('input', () => {
        clearTimeout(nameTimer);
        nameTimer = setTimeout(() => loadProducts(1), 300);
    });
    for (const id of ['#filter-category', '#filter-color', '#filter-min-price', '#filter-max-price', '#filter-dimensions'])
    { $(id).addEventListener('change', () => loadProducts(1)); }

    // The reset button clears the inputs first, then the grid reloads
    form.addEventListener('reset', () => setTimeout(() => loadProducts(1), 0));

    $('#product-pagination .btn-prev').addEventListener('click', () => { if (state.page > 1) loadProducts(state.page - 1); });
    $('#product-pagination .btn-next').addEventListener('click', () => { if (state.hasNextPage) loadProducts(state.page + 1); });
}

// #endregion

// #region Detail modal

function openDetail(product)
{
    state.detailProduct = product;
    $('#detail-title').textContent = product[P.productName];
    $('#detail-error').textContent = '';

    const image = $('#detail-image');
    image.hidden = !product[P.imagePath];
    if (product[P.imagePath])
    {
        image.src = `../${product[P.imagePath]}`;
        image.alt = product[P.productName];
        image.onerror = () => { image.hidden = true; };
    }

    const rows = [
        ['Manufacturer', product[P.manufacturer]],
        ['Category', product[P.categoryName]],
        ['Material / style', product[P.materialStyle]],
        ['Color', product[P.color]],
        ['Price', formatPrice(product)],
        ['Dimensions', hasValue(product[P.lengthIn]) ? `${formatNumber(product[P.lengthIn])} × ${formatNumber(product[P.widthIn])} in` : null],
        ['Coverage', hasValue(product[P.sqFtPerBox]) ? `${formatNumber(product[P.sqFtPerBox])} sq ft per box` : null],
        ['Description', product[P.description]],
        ['Product ID', product[P.productID]]
    ];

    const list = $('#detail-list');
    list.replaceChildren();
    for (const [label, value] of rows)
    {
        if (!hasValue(value)) continue;
        const dt = document.createElement('dt'); dt.textContent = label;
        const dd = document.createElement('dd'); dd.textContent = value;
        list.append(dt, dd);
    }

    const addButton = $('#detail-add-btn');
    addButton.hidden = !state.room;
    if (state.room) addButton.textContent = `Add to ${state.room[ROOMAREA_TC.roomName]}`;
    $('#detail-edit-btn').hidden = !isContractor();
    $('#detail-delete-btn').hidden = !isContractor();

    $('#product-detail-modal').showModal();
}

async function openDetailFromUrl()
{
    if (!URL_PRODUCT_ID) return;
    try
    {
        const { data } = await api(`/search/FlooringProduct/id/${encodeURIComponent(URL_PRODUCT_ID)}`);
        openDetail(data);
    }
    catch (err)
    { showNotice(`Couldn't open product #${URL_PRODUCT_ID}: ${err.message}`, true); }
}

function setUpDetailEvents()
{
    $('#detail-add-btn').addEventListener('click', async () => {
        try { await saveRoomChoice({ productID: state.detailProduct[P.productID] }); }
        catch (err) { $('#detail-error').textContent = err.message; }
    });

    $('#detail-edit-btn').addEventListener('click', () => {
        $('#product-detail-modal').close();
        openForm(state.detailProduct);
    });

    $('#detail-delete-btn').addEventListener('click', async () => {
        const product = state.detailProduct;
        if (!confirm(`Delete "${product[P.productName]}"? This can't be undone.`)) return;

        try
        {
            await api(`/delete/FlooringProduct/${product[P.productID]}`, { method: 'DELETE' });
            $('#product-detail-modal').close();
            await Promise.all([loadFilterOptions(), loadProducts(state.page)]);
        }
        catch (err)
        { $('#detail-error').textContent = err.message; }
    });

    // Category-only choice from the banner
    const categorySelect = $('#banner-category-select');
    const categoryButton = $('#banner-category-btn');
    categorySelect.addEventListener('change', () => { categoryButton.disabled = !categorySelect.value; });
    categoryButton.addEventListener('click', async () => {
        try { await saveRoomChoice({ categoryName: categorySelect.value }); }
        catch (err) { showNotice(err.message, true); }
    });
}

// #endregion

// #region Product form modal (admin)

const FORM_FIELDS = [P.productName, P.manufacturer, P.categoryName, P.materialStyle, P.color, P.unitPrice, P.pricingUnit, P.lengthIn, P.widthIn, P.sqFtPerBox, P.description];
const NUMBER_FIELDS = new Set([P.unitPrice, P.lengthIn, P.widthIn, P.sqFtPerBox]);
const formField = (column) => $(`#form-${column}`);

function openForm(product = null)
{
    state.editingProduct = product;
    state.pendingImage = null;

    const form = $('#product-form');
    form.reset();
    $('#form-title').textContent = product ? `Edit ${product[P.productName]}` : 'Add Product';
    $('#form-error').textContent = '';

    for (const column of FORM_FIELDS)
    {
        const value = product?.[column];
        formField(column).value = hasValue(value) ? (NUMBER_FIELDS.has(column) ? formatNumber(value) : value) : '';
    }
    if (!product) formField(P.pricingUnit).value = 'sq_ft';

    const preview = $('#form-image-preview');
    preview.hidden = !product?.[P.imagePath];
    if (product?.[P.imagePath]) preview.src = `../${product[P.imagePath]}`;
    $('#form-remove-image-label').hidden = !product?.[P.imagePath];

    $('#product-form-modal').showModal();
}

/** Reads the form into a product object; empty optional fields become null. */
function readForm()
{
    const product = {};
    for (const column of FORM_FIELDS)
    {
        const raw = formField(column).value.trim();
        product[column] = raw === '' ? null : (NUMBER_FIELDS.has(column) ? Number(raw) : raw);
    }
    return product;
}

/** The same rules the database enforces, checked here so the message shows right away. */
function validateProduct(product)
{
    const errors = [];
    if (!product[P.productName]) errors.push('Enter a product name.');
    if (!product[P.manufacturer]) errors.push('Enter a manufacturer.');
    if (!product[P.categoryName]) errors.push('Choose a category.');
    if (product[P.unitPrice] === null || !(product[P.unitPrice] >= 0)) errors.push('Enter a unit price of $0 or more.');
    for (const column of [P.lengthIn, P.widthIn, P.sqFtPerBox])
    { if (product[column] !== null && !(product[column] > 0)) errors.push('Dimensions and coverage must be greater than 0.'); }
    if ((product[P.lengthIn] === null) !== (product[P.widthIn] === null)) errors.push('Enter both length and width, or leave both empty.');
    if (product[P.pricingUnit] === 'box' && product[P.sqFtPerBox] === null) errors.push('Box-priced products need the sq ft per box.');
    return [...new Set(errors)];
}

function setUpFormEvents()
{
    $('#add-product-btn').addEventListener('click', () => openForm(null));

    $('#form-image').addEventListener('change', (event) => {
        const file = event.target.files?.[0];
        const preview = $('#form-image-preview');
        state.pendingImage = null;
        $('#form-error').textContent = '';
        if (!file) return;

        if (file.size > MAX_IMAGE_BYTES)
        {
            event.target.value = '';
            $('#form-error').textContent = 'The image must be 5 MB or smaller.';
            return;
        }

        const reader = new FileReader();
        reader.addEventListener('load', () => {
            state.pendingImage = reader.result;
            preview.src = reader.result;
            preview.hidden = false;
            $('#form-remove-image').checked = false;
        });
        reader.readAsDataURL(file);
    });

    $('#product-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const product = readForm();
        const errors = validateProduct(product);
        if (errors.length) { $('#form-error').textContent = errors.join(' '); return; }

        const submitButton = $('#form-submit-btn');
        submitButton.disabled = true;
        $('#form-error').textContent = '';

        try
        {
            const editing = state.editingProduct;
            const result = editing
                ? await api('/update/FlooringProduct', {
                    method: 'PATCH',
                    body: { productID: editing[P.productID], product, image: state.pendingImage, removeImage: $('#form-remove-image').checked }
                })
                : await api('/insert/FlooringProduct', { method: 'POST', body: { product, image: state.pendingImage } });

            $('#product-form-modal').close();
            await Promise.all([loadFilterOptions(), loadProducts(editing ? state.page : 1)]);
            openDetail(result.data);
        }
        catch (err)
        { $('#form-error').textContent = err.message; }
        finally
        { submitButton.disabled = false; }
    });
}

// #endregion

function setUpModalCloseButtons()
{
    for (const button of document.querySelectorAll('dialog [data-close]'))
    { button.addEventListener('click', () => button.closest('dialog').close()); }
}

window.addEventListener('DOMContentLoaded', async () => {
    const ok = await checkExistingSession();
    if (!ok) return;

    $('#add-product-btn').hidden = !isContractor();
    setUpModalCloseButtons();
    setUpFilterEvents();
    setUpDetailEvents();
    setUpFormEvents();

    try { await loadFilterOptions(); }
    catch (err) { showNotice(`Couldn't load the filter options: ${err.message}`, true); }

    await setUpClientRoomMode();
    await loadProducts(1);
    await openDetailFromUrl();
});
