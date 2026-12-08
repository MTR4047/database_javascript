// Photo & Room Breakdown section of flooringProjectDetails.html (Khush).
// Uses the page's existing markup (rooms-breakdown-card, photos-collapsible, ...) and only these endpoints:
//   GET    /search/RoomArea/:flooringProjectID      rooms, total sq ft, canEdit
//   POST   /insert/RoomArea                         add a room
//   PATCH  /update/RoomArea                         change or rename a room
//   DELETE /delete/RoomArea/:flooringProjectID/:roomName
//   GET    /search/Photo/:flooringProjectID         photos, maxPhotos, canEdit
//   POST   /insert/Photo                            upload a photo (data URL)
//   DELETE /delete/Photo/:photoID
//   GET    /search/FlooringProduct/filters          category list for the category-only choice
//
// It starts by itself when the page URL has ?flooringProjectID= or ?requestID=. flooringProjectDetails.js can also call
// refreshRoomsAndPhotos() after something changes the request (for example when a quote is accepted).

import { ROOMAREA_TC as RA, PHOTO_TC as PH } from "../../Public/constants.js";
import { removeSessionStorageContents, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";

const API_BASE = 'http://localhost:5050';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const NO_PATTERN = 'none'; // the pattern select's "No Preference" option

const state = {
    requestID: null,
    started: false,
    rooms: [],              // every room of the request
    visibleRooms: [],       // rooms matching the search box
    index: 0,               // position in visibleRooms
    totalSquareFootage: 0,
    canEdit: false,
    requestStatus: null,
    adding: false,          // true while the fields hold a new, unsaved room
    categories: [],
    photos: [],
    maxPhotos: 5
};

const $ = (selector) => document.querySelector(selector);

// #region API helper

/** fetch() against the backend with the session token; returns the JSON or throws with the server's message. */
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
    if (!response.ok || data.success === false) throw new Error(data.error || data.message || `Request failed (${response.status}).`);
    return data;
}

function showMessage(selector, text, isError = false)
{
    const el = $(selector);
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? 'var(--error-color, #c0392b)' : '';
}

// #endregion

// #region Extra controls this section adds to the page's markup

/** Adds a category select (for "any product in this category") and the styles for the photo cards. Runs once. */
function addExtraControls()
{
    if (!$('#room-category-select'))
    {
        const field = document.createElement('div');
        field.className = 'detail-field';
        field.innerHTML = `
            <label for="room-category-select" class="detail-label">Or any product in a category: </label>
            <select id="room-category-select"><option value="">Keep the current choice</option></select>`;
        $('#desired-product-configuration')?.appendChild(field);
    }

    if (!$('#rooms-photos-styles'))
    {
        const style = document.createElement('style');
        style.id = 'rooms-photos-styles';
        style.textContent = `
            #room-actions-container, #photo-actions-container { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.75rem; }
            .room-photo-card { display: flex; flex-direction: column; gap: 0.4rem; padding: 0.5rem; background: #fff;
                border: 1px solid var(--border-color, #dcdcdc); border-radius: var(--radius-sm, 4px); }
            .room-photo-card img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: var(--radius-sm, 4px); background: #eef1f4; }
            .room-photo-card button { align-self: flex-start; padding: 0.3rem 0.7rem; font-size: 0.85rem; }
            .room-empty-text { color: var(--text-muted, #666); }`;
        document.head.appendChild(style);
    }
}

function fillCategorySelect()
{
    const select = $('#room-category-select');
    if (!select) return;
    const first = select.options[0];
    select.replaceChildren(first);
    for (const category of state.categories)
    {
        const option = document.createElement('option');
        option.value = category;
        option.textContent = category;
        select.appendChild(option);
    }
}

// #endregion

// #region Rooms

async function loadRooms(selectRoomName = null)
{
    try
    {
        const { data } = await api(`/search/RoomArea/${encodeURIComponent(state.requestID)}`);
        state.rooms = data.rooms ?? [];
        state.totalSquareFootage = Number(data.totalSquareFootage) || 0;
        state.canEdit = Boolean(data.canEdit);
        state.requestStatus = data.requestStatus;
        state.roomsCanChange = data.roomsCanChange !== false;
        state.adding = false;
        applySearch(selectRoomName);
        // Only explain read-only when the request itself is locked (Anna viewing an open request just sees no buttons)
        showMessage('#rooms-message', state.roomsCanChange ? '' : 'These rooms are read-only: the request has an accepted quote or is closed.');
    }
    catch (err)
    {
        state.rooms = [];
        applySearch();
        showMessage('#rooms-message', `Couldn't load the rooms: ${err.message}`, true);
    }
}

/** Filters rooms by the search box and shows the chosen room (or the first match). */
function applySearch(selectRoomName = null)
{
    const term = ($('#room-name-search')?.value ?? '').trim().toLowerCase();
    state.visibleRooms = term ? state.rooms.filter((room) => room[RA.roomName].toLowerCase().includes(term)) : [...state.rooms];

    const wanted = selectRoomName ? state.visibleRooms.findIndex((room) => room[RA.roomName] === selectRoomName) : -1;
    state.index = wanted >= 0 ? wanted : Math.min(state.index, Math.max(0, state.visibleRooms.length - 1));
    renderRoom();
}

const currentRoom = () => state.visibleRooms[state.index] ?? null;

function setField(id, value)
{
    const el = $(id);
    if (el) el.value = value;
}

/** Puts the current room (or empty fields for a new room) into the page's fields and buttons. */
function renderRoom()
{
    const room = state.adding ? null : currentRoom();

    // Summary, e.g. "Room 2 of 3 · 530 sq ft total"
    const summary = $('#rooms-summary');
    if (summary)
    {
        const total = `${state.totalSquareFootage.toLocaleString('en-US')} sq ft total`;
        const count = state.rooms.length;
        const matching = state.visibleRooms.length !== count ? ` (${state.visibleRooms.length} matching)` : '';
        summary.textContent = state.adding ? `New room · ${total}`
            : count === 0 ? 'No rooms'
            : room ? `Room ${state.index + 1} of ${state.visibleRooms.length}${matching} · ${total}`
            : `No rooms match the search · ${total}`;
    }

    setField('#room-name', room ? room[RA.roomName] : '');
    setField('#room-square-ft', room ? String(Number(room[RA.squareFootage])) : '');
    setField('#room-current-flooring-type', room?.[RA.currentFlooringType] ?? '');
    setField('#room-removal-required', room && Boolean(room[RA.removalRequired]) ? 'True' : 'False');
    setField('#room-preferred-pattern', room?.[RA.patternName] ?? NO_PATTERN);
    setField('#room-category-select', '');

    // Product / category display
    if (room && room[RA.desiredProductID] != null)
    {
        setField('#room-desired-product', `${room.desiredProductName ?? 'Product'} (#${room[RA.desiredProductID]})`);
        setField('#room-product-flooring-category', room.desiredProductCategory ?? '');
    }
    else if (room && room[RA.desiredCategoryName])
    {
        setField('#room-desired-product', `Any ${room[RA.desiredCategoryName]} product`);
        setField('#room-product-flooring-category', room[RA.desiredCategoryName]);
    }
    else
    {
        setField('#room-desired-product', state.adding ? 'Choose a category below' : '—');
        setField('#room-product-flooring-category', '');
    }

    // Editable only for the owning client while the request is open
    const editable = state.canEdit && (state.adding || Boolean(room));
    for (const id of ['#room-name', '#room-square-ft', '#room-current-flooring-type', '#room-removal-required', '#room-preferred-pattern', '#room-category-select'])
    {
        const el = $(id);
        if (el) el.disabled = !editable;
    }
    const categoryField = $('#room-category-select')?.closest('.detail-field');
    if (categoryField) categoryField.hidden = !state.canEdit;

    // Arrows
    const prev = $('#room-prev-btn'); const next = $('#room-next-btn');
    if (prev) prev.disabled = state.adding || state.index <= 0;
    if (next) next.disabled = state.adding || state.index >= state.visibleRooms.length - 1;

    renderRoomActions(room);
}

function makeButton(label, className, onClick)
{
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
}

function renderRoomActions(room)
{
    const container = $('#room-actions-container');
    if (!container) return;
    container.replaceChildren();
    if (!state.canEdit) return;

    if (state.adding)
    {
        container.append(
            makeButton('Save New Room', 'btn-primary', saveNewRoom),
            makeButton('Cancel', 'btn-secondary', () => { state.adding = false; showMessage('#rooms-message', ''); renderRoom(); })
        );
        return;
    }

    if (room)
    {
        container.append(
            makeButton('Save Changes', 'btn-primary', saveRoomChanges),
            makeButton('Choose Specific Product', 'btn-secondary', () => {
                const params = new URLSearchParams({ flooringProjectID: state.requestID, roomName: room[RA.roomName] });
                window.location.href = `./flooringProducts.html?${params}`;
            })
        );
    }
    container.append(makeButton('Add Room', 'btn-secondary', startAddingRoom));
    if (room) container.append(makeButton('Delete Room', 'btn-danger', deleteCurrentRoom));
}

/** Reads the room fields. Empty optional fields become null. */
function readRoomFields()
{
    const text = (id) => ($(id)?.value ?? '').trim();
    const pattern = $('#room-preferred-pattern')?.value ?? NO_PATTERN;
    return {
        [RA.roomName]: text('#room-name'),
        [RA.squareFootage]: text('#room-square-ft') === '' ? null : Number(text('#room-square-ft')),
        [RA.currentFlooringType]: text('#room-current-flooring-type') || null,
        [RA.removalRequired]: $('#room-removal-required')?.value === 'True',
        [RA.patternName]: pattern === NO_PATTERN ? null : pattern,
        category: $('#room-category-select')?.value || null
    };
}

/** Quick checks before sending; the server checks the same rules again. */
function checkRoomFields(fields, requireCategory)
{
    if (!fields[RA.roomName]) return 'Enter a room name.';
    if (!(fields[RA.squareFootage] > 0)) return 'Square footage must be a number greater than 0.';
    if (requireCategory && !fields.category) return 'Choose a flooring category. You can pick a specific product after saving.';
    return null;
}

function startAddingRoom()
{
    state.adding = true;
    showMessage('#rooms-message', 'Enter the new room, choose a category, then Save New Room.');
    renderRoom();
    $('#room-name')?.focus();
}

async function saveNewRoom()
{
    const fields = readRoomFields();
    const problem = checkRoomFields(fields, true);
    if (problem) return showMessage('#rooms-message', problem, true);

    const { category, ...room } = fields;
    try
    {
        await api('/insert/RoomArea', { method: 'POST', body: { flooringProjectID: state.requestID, room: { ...room, [RA.desiredCategoryName]: category } } });
        $('#room-name-search').value = '';
        await loadRooms(room[RA.roomName]);
        showMessage('#rooms-message', `Added ${room[RA.roomName]}.`);
    }
    catch (err)
    { showMessage('#rooms-message', err.message, true); }
}

async function saveRoomChanges()
{
    const room = currentRoom();
    if (!room) return;

    const fields = readRoomFields();
    const problem = checkRoomFields(fields, false);
    if (problem) return showMessage('#rooms-message', problem, true);

    // Send only what changed
    const changes = {};
    if (fields[RA.roomName] !== room[RA.roomName]) changes[RA.roomName] = fields[RA.roomName];
    if (fields[RA.squareFootage] !== Number(room[RA.squareFootage])) changes[RA.squareFootage] = fields[RA.squareFootage];
    if (fields[RA.currentFlooringType] !== (room[RA.currentFlooringType] ?? null)) changes[RA.currentFlooringType] = fields[RA.currentFlooringType];
    if (fields[RA.removalRequired] !== Boolean(room[RA.removalRequired])) changes[RA.removalRequired] = fields[RA.removalRequired];
    if (fields[RA.patternName] !== (room[RA.patternName] ?? null)) changes[RA.patternName] = fields[RA.patternName];
    if (fields.category) changes[RA.desiredCategoryName] = fields.category;

    if (Object.keys(changes).length === 0) return showMessage('#rooms-message', 'Nothing to save: no fields changed.');

    try
    {
        await api('/update/RoomArea', { method: 'PATCH', body: { flooringProjectID: state.requestID, roomName: room[RA.roomName], changes } });
        await loadRooms(fields[RA.roomName]);
        showMessage('#rooms-message', `Saved ${fields[RA.roomName]}.`);
    }
    catch (err)
    { showMessage('#rooms-message', err.message, true); }
}

async function deleteCurrentRoom()
{
    const room = currentRoom();
    if (!room) return;
    if (!confirm(`Delete the room "${room[RA.roomName]}"? This can't be undone.`)) return;

    try
    {
        await api(`/delete/RoomArea/${encodeURIComponent(state.requestID)}/${encodeURIComponent(room[RA.roomName])}`, { method: 'DELETE' });
        await loadRooms();
        showMessage('#rooms-message', `Deleted ${room[RA.roomName]}.`);
    }
    catch (err)
    { showMessage('#rooms-message', err.message, true); }
}

function setUpRoomEvents()
{
    $('#room-prev-btn')?.addEventListener('click', () => { if (state.index > 0) { state.index -= 1; showMessage('#rooms-message', ''); renderRoom(); } });
    $('#room-next-btn')?.addEventListener('click', () => { if (state.index < state.visibleRooms.length - 1) { state.index += 1; showMessage('#rooms-message', ''); renderRoom(); } });
    $('#room-refresh-btn')?.addEventListener('click', () => loadRooms(currentRoom()?.[RA.roomName] ?? null));
    $('#room-name-search')?.addEventListener('input', () => { state.index = 0; state.adding = false; applySearch(); });
}

// #endregion

// #region Photos

async function loadPhotos()
{
    try
    {
        const { data } = await api(`/search/Photo/${encodeURIComponent(state.requestID)}`);
        state.photos = data.photos ?? [];
        state.maxPhotos = Number(data.maxPhotos) || 5;
        state.photosCanEdit = Boolean(data.canEdit);
        renderPhotos();
    }
    catch (err)
    {
        state.photos = [];
        renderPhotos();
        showMessage('#photos-message', `Couldn't load the photos: ${err.message}`, true);
    }
}

function renderPhotos()
{
    const label = $('#photos-count-label');
    if (label) label.textContent = `(${state.photos.length} / ${state.maxPhotos})`;

    const grid = $('#photos-grid-container');
    if (grid)
    {
        grid.replaceChildren();
        if (state.photos.length === 0)
        {
            const empty = document.createElement('p');
            empty.className = 'room-empty-text';
            empty.textContent = 'No photos yet.';
            grid.appendChild(empty);
        }

        state.photos.forEach((photo, i) => {
            const card = document.createElement('figure');
            card.className = 'room-photo-card';
            card.style.margin = '0';

            // Stored relative to the Frontend folder; this page is in Frontend/Flooring
            const link = document.createElement('a');
            link.href = `../${photo[PH.filePath]}`;
            link.target = '_blank';
            link.rel = 'noopener';
            const img = document.createElement('img');
            img.src = `../${photo[PH.filePath]}`;
            img.alt = `Project photo ${i + 1}`;
            img.loading = 'lazy';
            link.appendChild(img);
            card.appendChild(link);

            if (state.photosCanEdit) card.appendChild(makeButton('Delete', 'btn-danger', () => deletePhoto(photo)));
            grid.appendChild(card);
        });
    }

    const actions = $('#photo-actions-container');
    if (actions)
    {
        actions.replaceChildren();
        if (state.photosCanEdit)
        {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = 'image/png,image/jpeg,image/webp,image/gif';
            input.hidden = true;
            input.id = 'photo-upload-input';
            input.addEventListener('change', () => uploadPhoto(input));

            const full = state.photos.length >= state.maxPhotos;
            const button = makeButton(full ? `Photo limit reached (${state.maxPhotos})` : 'Upload Photo', 'btn-primary', () => input.click());
            button.disabled = full;
            actions.append(input, button);
        }
    }
}

function readAsDataUrl(file)
{
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => resolve(reader.result));
        reader.addEventListener('error', () => reject(new Error('Could not read the file.')));
        reader.readAsDataURL(file);
    });
}

async function uploadPhoto(input)
{
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) return showMessage('#photos-message', 'The photo must be 5 MB or smaller.', true);

    showMessage('#photos-message', 'Uploading...');
    try
    {
        const image = await readAsDataUrl(file);
        await api('/insert/Photo', { method: 'POST', body: { flooringProjectID: state.requestID, image } });
        await loadPhotos();
        showMessage('#photos-message', 'Photo uploaded.');
    }
    catch (err)
    { showMessage('#photos-message', err.message, true); }
}

async function deletePhoto(photo)
{
    if (!confirm('Delete this photo?')) return;
    try
    {
        await api(`/delete/Photo/${encodeURIComponent(photo[PH.photoID])}`, { method: 'DELETE' });
        await loadPhotos();
        showMessage('#photos-message', 'Photo deleted.');
    }
    catch (err)
    { showMessage('#photos-message', err.message, true); }
}

// #endregion

// #region Start

/** Reloads rooms and photos, e.g. after the request's status changes. */
export async function refreshRoomsAndPhotos()
{
    if (!state.requestID) return;
    await Promise.all([loadRooms(currentRoom()?.[RA.roomName] ?? null), loadPhotos()]);
}

/** Starts the section for one request. Safe to call more than once. */
export async function initRoomsAndPhotos({ requestID } = {})
{
    if (state.started || !requestID || !$('#rooms-breakdown-card')) return;
    state.started = true;
    state.requestID = requestID;

    addExtraControls();
    setUpRoomEvents();

    try
    {
        const { data } = await api('/search/FlooringProduct/filters');
        state.categories = data.categories ?? [];
        fillCategorySelect();
    }
    catch { /* the category choice just stays empty */ }

    await refreshRoomsAndPhotos();
}

// Start by itself when the page was opened for a request (flooringProjectDetails.html?flooringProjectID=6 or ?requestID=6)
const urlProjectID = new URLSearchParams(window.location.search).get('flooringProjectID') ?? new URLSearchParams(window.location.search).get('requestID');
if (urlProjectID)
{
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => initRoomsAndPhotos({ requestID: urlProjectID }));
    else initRoomsAndPhotos({ requestID: urlProjectID });
}

// #endregion
