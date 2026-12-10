// Backend: application services, accessible by URIs

import express from 'express';
import cors from 'cors';
import crypto from 'crypto'; // Session tokensss
import dotenv from 'dotenv';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import dbService from './db.js';  // Monolithic DBService that hosts compartmentalized services
import { SESSION_TIMEOUT_MS, UPDATE_THRESHOLD_MS, CHECK_INTERVAL_MS, BUCKET_MS, SessionExpirationBuckets, ROLES, SSID_USER_TOKEN, SSID_USER_ID } from '../Public/sessionMGMT.js';
import { ADDRESS_TC, CLIENT_TC, fixBatch, fixPage, FLOORING_REQUEST_TC, parseBooleanFlag, userID_alias } from '../Public/constants.js';

dotenv.config();
const app = express();
app.use(cors());
app.use(express.json({ limit: '8mb' })); // 8 MB fits a 5 MB product image sent as base64
app.use(express.urlencoded({extended: false}));

// #region Authentication & Client Management

/**
 * @typedef {Object} UserSession
 * @property {number} userNumericalID
 * @property {string} [email]
 * @property {string} role
 * @property {number} lastActive
 * @property {number} lastUpdated
 * @property {number|string|undefined} bucketKey
 */

/** @type {Map<string, UserSession>} */ const activeUserSessions = new Map();
// const SESSION_TIMEOUT_MS = 10.5 * 60 * 1000; // 10.5 minutes in milliseconds
// const UPDATE_THRESHOLD_MS = 2 * 60 * 1000; // Update when necessary, 2 minute update threshold

// #region CLEANUP

/* // Inefficient, O(N)
setInterval(() => {
    const now = Date.now();
    for (const [token, session] of activeUserSessions.entries()) // Parse through the active sessions to see 
    {
        if (now - session.lastActive > SESSION_TIMEOUT_MS) 
        { activeUserSessions.delete(token); }
    }
}, 120 * 1000); // Run every two minutes, if session has been inactive for longer than 10.5 minutes, PERISH IT
*/

const sessionBuckets = new SessionExpirationBuckets(BUCKET_MS);

setInterval(() => {
    const now = Date.now();
    const candidateTokens = sessionBuckets.collectExpiredTokens(now);

    for (const token of candidateTokens) 
    {
        const session = activeUserSessions.get(token);
        
        if (session && now - session.lastActive > SESSION_TIMEOUT_MS) 
        { activeUserSessions.delete(token); }
    }
    
}, BUCKET_MS); // Perform cleanup operations every minute

// #endregion CLEANUP

// Helper to register a session

function registerSession(token, numericalID, email, sessionDate = Date.now(), role = ROLES.CLIENT) 
{
    const session = { userNumericalID: numericalID, [userID_alias]: email, role: role, lastActive: sessionDate, lastUpdated: sessionDate, bucketKey: undefined };
    session.bucketKey = sessionBuckets.addTokenToBucket(token, sessionDate + SESSION_TIMEOUT_MS);
    activeUserSessions.set(token, session);
}

function deregisterSession(token) 
{
    if (!token || typeof token !== 'string') return false;

    const session = activeUserSessions.get(token);
    if (!session) return false;

    sessionBuckets.removeTokenFromBucket(token, session.bucketKey);
    return activeUserSessions.delete(token);
}

// Helper to validate incoming tokens on protected endpoints
function authenticateToken(request, response, next) 
{
    const token = request.headers[SSID_USER_TOKEN];
    
    if (!token || !activeUserSessions.has(token)) {
        return response.status(401).json({ success: false, error: 'Unauthorized. Please log in.' });
    }

    const session = activeUserSessions.get(token);
    const now = Date.now();

    if (now - session.lastActive > SESSION_TIMEOUT_MS) {
        activeUserSessions.delete(token);
        if (session.bucketKey !== undefined && sessionBuckets.buckets.has(session.bucketKey)) 
        { sessionBuckets.buckets.get(session.bucketKey).delete(token); }

        return response.status(401).json({ success: false, error: 'Session expired due to inactivity. Please sign in again.' });
    }

    // Throttled Sliding Window: Only update the expiration time if it's been longer than the threshold
    // We have to note that lastActive would not be fully accurate as long as there is a update threshold MS
    if (now - session.lastUpdated > UPDATE_THRESHOLD_MS) {
        session.lastActive = now;
        session.lastUpdated = now; // Track when we last bumped the expiration

        sessionBuckets.moveTokenToNewBucket(token, session, now + SESSION_TIMEOUT_MS);
    }

    // Note that, if we have authenticate token as "parameter" on the endpoint, it becomes a middleware function!!
    // Attach using the shared alias ("email") and extract the identifier value from `session`
    request[userID_alias] = session[userID_alias];
    request.role = session.role;
    request.userNumericalID = session.userNumericalID;
    
    next();
}

// Ping endpoint for the frontend heartbeat
app.post('/api/session/ping', authenticateToken, (request, response) => {
    // authenticateToken middleware automatically updates `lastActive` if valid and within update threshold period
    response.json({ success: true, message: 'Session revived.' });
});

// If the request reaches this point, authenticateToken has already passed, meaning the session exists, is active, and hasn't timed out.
app.post('/validateUserSession', authenticateToken, (request, response) => {
    const userID = request.body?.[userID_alias]; // const { username: userID } = request.body; // Username from frontend sessionStorage
    const serverSessionUserID = request[userID_alias];

    // Check if the frontend value matches the token's true owner on the server
    if (userID && userID !== serverSessionUserID) 
    { return response.status(401).json({ success: false, error: 'Session security violation: User identifier mismatch. Please sign in again.' }); }

    const role = request.role;
    const numericalID = request.userNumericalID;

    response.json({ success: true, message: "Session exists", [userID_alias]: serverSessionUserID, role: role, [CLIENT_TC.clientID]: numericalID });
});

app.post('/update/Clients/signIn', (request, response) => {
    const userID = request.body?.[userID_alias]; 
    const { password } = request.body;
    const db = dbService.getInstance().getClientSRV(); // Note that this function primarily deals with the Clients table
    const result = db.signInUser(userID, password);

    result.then(userData => {
        if (userData) 
        {
            let token = crypto.randomUUID();
            while (activeUserSessions.has(token)) { token = crypto.randomUUID(); } // AVOID DUPLICATES
            const now = Date.now();        

            registerSession(token, userData.clientID, userData.email, now, userData.role); // Store session with timestamp            
            response.json({ success: true, data: userData, token: token, activeTime: now }); 
        } 
        else { response.status(401).json({ success: false, error: 'Invalid user ID or password.' }); }
    })
    .catch(err => {
        console.error(err);
        response.status(500).json({ success: false, error: 'Server error during sign in.' });
    });
});

app.post('/update/Clients/signOut', authenticateToken, (request, response) => {
    const token = request.headers[SSID_USER_TOKEN];    
    if (token) { deregisterSession(token); }
    
    response.json({ success: true, message: 'Signed out successfully.' });
});

app.post('/insert/Clients', (request, response) => {
    const userID = request.body?.[userID_alias]; 
    const { password, clientDetails, address, creditCard } = request.body;
    const db = dbService.getInstance().getClientSRV(); 

    db.insertNewUser(userID, password, clientDetails, address, creditCard).then(userData => {
        if (userData) 
        {
            let token = crypto.randomUUID();
            while (activeUserSessions.has(token)) { token = crypto.randomUUID(); } // AVOID DUPLICATES
            const now = Date.now();
            const role = ROLES.CLIENT; // Ana's admin account will always exist prior, so insert does not make sense

            registerSession(token, userData.clientID, userData.email, now, role); // Store session with timestamp
            
            response.json({ success: true, data: userData, token: token, activeTime: now }); 
        } 
        else { response.status(400).json({ success: false, error: 'Registration failed or user already exists.' }); }
    })
    .catch(err => {
        console.error(err);
        response.status(500).json({ success: false, error: 'Server error during registration.' });
    });
});

// #endregion Authentication

// #region CLIENT DASHBOARD

function resolveTargetClientID(request, rawBodyClientID = null) 
{
    const isContractor = request.role === ROLES.CONTRACTOR;
    const sessionClientID = request.userNumericalID ?? null;
    const hasExplicitBodyID = rawBodyClientID !== null && rawBodyClientID !== undefined && String(rawBodyClientID).trim() !== "";

    if (!isContractor) 
    {
        if (!sessionClientID) 
        { return { errorStatus: 401, message: "Authenticated client ID is missing." }; }

        if (hasExplicitBodyID && Number(sessionClientID) !== Number(rawBodyClientID)) 
        { return { errorStatus: 400, message: "The client can only view or edit own details." }; }

        return { [CLIENT_TC.clientID]: sessionClientID };
    }

    const candidate = hasExplicitBodyID ? rawBodyClientID: (request.query?.clientID ?? request.query?.[CLIENT_TC.clientID] ?? null);

    if (candidate !== null && candidate !== undefined && String(candidate).trim() !== "") 
    { return { [CLIENT_TC.clientID]: candidate }; }

    if (sessionClientID) 
    { return { [CLIENT_TC.clientID]: sessionClientID }; }

    return { errorStatus: 400, message: "Client ID is required." };
}

/* EXAMPLE USE on the FRONTEND
fetch('/client/getProfile', {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json',
        'user-session-token': ${token}
    },
    body: JSON.stringify({
        clientID: 1
    })
});
*/
app.post("/client/getProfile", authenticateToken, async (request, response) => {
    const rawClientID = request.body?.[CLIENT_TC.clientID] ?? request.body?.clientID ?? null;
    const resolved = resolveTargetClientID(request, rawClientID);

    if (resolved.errorStatus) 
    { return response.status(resolved.errorStatus).json({ success: false, message: resolved.message }); }

    const targetClientID = resolved[CLIENT_TC.clientID] ?? resolved.clientID;

    try {
        const db = dbService.getInstance().getClientSRV();
        const [profile, primaryAddress] = await Promise.all([
            db.getClientProfileDetails(targetClientID),
            db.getClientPrimaryAddress(targetClientID)
        ]);

        if (!profile) {
            return response.status(404).json({ success: false, message: "Client not found." });
        }

        return response.status(200).json({
            success: true,
            data: { profile, primaryAddress }
        });
    } catch (err) {
        console.error("Error in POST /client/getProfile:", err);
        return response.status(500).json({ success: false, message: "Failed to load client profile." });
    }
});

/* EXAMPLE USE on the FRONTEND
fetch('/client/getSecondaryAddresses/1', {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json',
        'user-session-token': ${token}
    },
    body: JSON.stringify({
        clientID: 1
    })
});
*/
app.post("/client/getSecondaryAddresses/:page", authenticateToken, async (request, response) => {
    const rawClientID = request.body?.[CLIENT_TC.clientID] ?? null;
    const resolved = resolveTargetClientID(request, rawClientID);
    const page = fixPage(request.params.page);

    if (resolved.errorStatus) 
    { return response.status(resolved.errorStatus).json({ success: false, message: resolved.message }); }

    const targetClientID = resolved[CLIENT_TC.clientID];

    try {
        const db = dbService.getInstance().getClientSRV();
        const secondaryAddresses = await db.getClientSecondaryAddresses(targetClientID, page);

        return response.status(200).json({ success: true, page, data: Array.isArray(secondaryAddresses) ? secondaryAddresses : [] });
    } 
    catch (err) 
    {
        console.error("Error in POST /client/getSecondaryAddresses/:page:", err);
        return response.status(500).json({ success: false, message: "Failed to load secondary addresses." });
    }
});

/* EXAMPLE USE on the FRONTEND
fetch('/client/updateDetails', {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json',
        'user-session-token': ${token}
    },
    body: JSON.stringify({
        clientID: 1,
        section: "primaryAddress",
        updates: { addressID: , street: , city: , state: , postalCode: },
        currentPassword: {password}
    })
});
*/
app.post("/client/updateDetails", authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT) 
    {
        return response.status(400).json({ success: false, valid: false, message: "Only the client can edit own contents." });
    }

    const rawClientID = request.body?.[CLIENT_TC.clientID] ?? request.body?.clientID ?? null;
    const resolved = resolveTargetClientID(request, rawClientID);
    if (resolved.errorStatus) {
        return response.status(resolved.errorStatus).json({ success: false, message: resolved.message });
    }

    const targetClientID = resolved[CLIENT_TC.clientID] ?? resolved.clientID;
    const section = String(request.body?.section || "").trim();
    const updates = request.body?.updates;

    if (!section || !updates || typeof updates !== "object") 
    { return response.status(400).json({ success: false, message: "Section and updates object are required." }); }

    try {
        const db = dbService.getInstance().getClientSRV();

        if (section === "profile") 
        {
            const allowedProfile = {};
            if (updates[CLIENT_TC.name] !== undefined) allowedProfile[CLIENT_TC.name] = updates[CLIENT_TC.name];
            if (updates[CLIENT_TC.email] !== undefined) allowedProfile[CLIENT_TC.email] = updates[CLIENT_TC.email];
            if (updates[CLIENT_TC.phoneNumber] !== undefined) allowedProfile[CLIENT_TC.phoneNumber] = updates[CLIENT_TC.phoneNumber];

            // Handle password change separately (verify currentPassword + hash newPassword)
            if (updates.newPassword) {
                if (!updates.currentPassword) 
                { return response.status(400).json({ success: false, message: "Current password is required to update password." }); }

                const isCurrentValid = await db.verifyPassword(targetClientID, updates.currentPassword);
                if (!isCurrentValid) 
                { return response.status(400).json({ success: false, message: "Current password verification failed." }); }

                allowedProfile[CLIENT_TC.passwordHash ?? CLIENT_TC.password] = updates.newPassword;
            }

            if (Object.keys(allowedProfile).length > 0) 
            { await db.updateDetailsByUserID(allowedProfile, targetClientID); }

            return response.status(200).json({ success: true, message: "Profile updated." });
        }

        if (section === "payment") 
        {
            const allowedCard = {};

            if (updates[CLIENT_TC.cardExpiration] !== undefined) {
                allowedCard[CLIENT_TC.cardExpiration] = updates[CLIENT_TC.cardExpiration];
            }
            if (updates[CLIENT_TC.cardNumber] && !/^\*+\d{0,4}$/.test(String(updates[CLIENT_TC.cardNumber]).trim())) {
                allowedCard[CLIENT_TC.cardNumber] = updates[CLIENT_TC.cardNumber];
            }
            if (updates[CLIENT_TC.cardCVV] && !/^\*+$/.test(String(updates[CLIENT_TC.cardCVV]).trim())) {
                allowedCard[CLIENT_TC.cardCVV] = updates[CLIENT_TC.cardCVV];
            }

            if (Object.keys(allowedCard).length > 0) {
                await db.updateDetailsByUserID(allowedCard, targetClientID);
            }

            return response.status(200).json({ success: true, message: "Payment method updated." });
        }

        if (section === "primaryAddress") 
        {
            const allowedAddr = {
                [ADDRESS_TC.street]: updates[ADDRESS_TC.street],
                [ADDRESS_TC.city]: updates[ADDRESS_TC.city],
                [ADDRESS_TC.state]: updates[ADDRESS_TC.state],
                [ADDRESS_TC.postalCode]: updates[ADDRESS_TC.postalCode]
            };

            await db.updateAddress(allowedAddr, updates[ADDRESS_TC.addressID], targetClientID, { requestID: null } );
            return response.status(200).json({ success: true, message: "Primary address updated." });
        }

        return response.status(400).json({ success: false, message: "Unknown update section." });
    } 
    catch (err) 
    {
        console.error("Error in POST /client/updateDetails:", err);
        return response.status(500).json({ success: false, message: "Failed to update client details." });
    }
});

/* EXAMPLE USE on the FRONTEND
fetch('/client/verifyPassword', {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json',
        'user-session-token': ${token}
    },
    body: JSON.stringify({
        clientID: 1,
        currentPassword: {password}
    })
});
*/
app.post("/client/verifyPassword", authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT) 
    { return response.status(400).json({ success: false, valid: false, message: "Only the client can edit or verify own password." }); }

    const rawClientID = request.body?.[CLIENT_TC.clientID] ?? request.body?.clientID ?? null;
    const resolved = resolveTargetClientID(request, rawClientID);
    if (resolved.errorStatus) 
    { return response.status(resolved.errorStatus).json({ success: false, message: resolved.message }); }

    const targetClientID = resolved[CLIENT_TC.clientID] ?? resolved.clientID;
    const passwordInput = request.body?.currentPassword ?? request.body?.password ?? "";

    if (typeof passwordInput !== "string" || passwordInput.length === 0) 
    { return response.status(400).json({ success: false, valid: false, message: "Current password is required." }); }

    try {
        const db = dbService.getInstance().getClientSRV();
        const isValid = await db.verifyPassword(targetClientID, passwordInput);

        if (!isValid) 
        {
            return response.status(401).json({ success: false, valid: false, message: "Current password is incorrect." });
        }

        return response.status(200).json({ success: true, valid: true, message: "Password verified." });
    } 
    catch (err) 
    {
        console.error("Error in POST /client/verifyPassword:", err);
        return response.status(500).json({ success: false, valid: false, message: "Failed to verify password." });
    }
});


// #endregion

// #region AddressView

/* EXAMPLE USE on the FRONTEND, note how we send in the page number 
fetch('/search/AddressFlooringRequests/1', {
    method: 'POST',
    headers: { 
        'Content-Type': 'application/json',
        'user-session-token': ${token},
        'html-origin': 'AddressView.html'
    },
    body: JSON.stringify({
        clientID: 1,
        addressID: null, 
        statuses
    })
});
*/
app.post('/search/AddressFlooringRequests/:page', authenticateToken, async (request, response) => 
{
    const page = fixPage(request.params.page);

    const rawAddressID = request.body?.[ADDRESS_TC.addressID] ?? request.body?.addressID ?? null;
    const rawClientID = request.body?.[CLIENT_TC.clientID] ?? request.body?.clientID ?? null;
    const addressID = rawAddressID != null && String(rawAddressID).trim() !== '' ? rawAddressID: null;

    const isContractor = request.role === ROLES.CONTRACTOR;
    const sessionNumericalID = request.userNumericalID ?? null;

    let clientID = null;

    if (!isContractor) 
    {
        if (!sessionNumericalID) 
        { return response.status(401).json({ success: false, message: 'A client must provide an authenicated session client ID.' }); }

        // Ignore any clientID sent in body for non-contractors; always use session ID
        clientID = sessionNumericalID;
    } 
    else 
    {
        // Contractor can supply a target clientID in the body, or omit it when querying by addressID
        clientID = rawClientID != null && String(rawClientID).trim() !== '' ? rawClientID: null;
    }

    if (addressID === null && clientID === null) 
    { return response.status(400).json({ success: false, message: 'Either addressID or clientID is required.' }); }

    const rawStatuses = request.body?.statuses ?? request.body?.status ?? [];
    const statuses = Array.isArray(rawStatuses) ? rawStatuses.map((s) => String(s).trim()).filter(Boolean): typeof rawStatuses === 'string' && rawStatuses.trim() !== '' ? [rawStatuses.trim()]: [];
    const origin = String(request.get('html-origin') || '').toLowerCase();
    const isAddressView = origin.includes('addressview');
    const isClientDashboard = origin.includes('clientdashboard');

    const omitServiceAddress = typeof request.body?.omitServiceAddress === 'boolean' ? request.body.omitServiceAddress: isAddressView;
    const omitProjectID = typeof request.body?.omitProjectID === 'boolean' ? request.body.omitProjectID: isClientDashboard;
    const omitPrimaryColumn = typeof request.body?.omitPrimaryColumn === 'boolean' ? request.body.omitPrimaryColumn: !isAddressView;

    try 
    {
        const db = dbService.getInstance().getProjectRequestSRV();
        const rows = await db.getAddressFlooringRequests({ addressID, clientID, page, omitServiceAddress, omitPrimaryColumn, omitProjectID, statuses});
        return response.status(200).json({ success: true, page, data: rows });
    } 
    catch (err) 
    {
        console.error('Error in POST /search/AddressFlooringRequests/:page:', err);
        return response.status(500).json({ success: false, message: 'Failed to load flooring requests.' });
    }
});

/* EXAMPLE USE on the FRONTEND
fetch('/search/AddressID', {
    method: 'POST',
    headers: { 
        'Content-Type': 'application/json',
        'user-session-token': ${token}
    },
    body: JSON.stringify({
        addressID: 1
    })
});
*/
app.post('/search/AddressID', authenticateToken, async (request, response) => {
    const sessionClientID = request.userNumericalID;
    const bodyAddressID = request.body?.[ADDRESS_TC.addressID] ?? request.body?.addressID ?? null;
    const isContractor = request.role === ROLES.CONTRACTOR;

    if (bodyAddressID === null || bodyAddressID === undefined || String(bodyAddressID).trim() === '') 
    { return response.status(400).json({ success: false, message: 'Address ID is required.' }); }

    try 
    {
        const db = dbService.getInstance().getClientSRV();

        if (isContractor) 
        {
            const address = await db.getAddressById(bodyAddressID);
            if (!address) { return response.status(404).json({ success: false, message: 'Address not found.' }); }
            return response.status(200).json({ success: true, data: address });
        }

        if (!sessionClientID) 
        { return response.status(401).json({ success: false, message: 'Authenticated client ID is missing.' }); }

        const hasAccess = await db.canClientAccessAddress(bodyAddressID, sessionClientID);
        if (!hasAccess) { return response.status(403).json({ success: false, message: 'Access denied for this address.' }); }

        // We can omit sending in the clientID here, because providing it checks if the client has access again
        const address = await db.getAddressById(bodyAddressID);
        if (!address) { return response.status(404).json({ success: false, message: 'Address not found.' }); }

        return response.status(200).json({ success: true, data: address });
    } 
    catch (err) 
    {
        console.error('Error in POST /search/AddressID:', err);
        return response.status(500).json({ success: false, message: 'Failed to retrieve address details.' });
    }
});

// #endregion

// #region ADMNISTRATOR DASHBOARD SEARCH OPERATIONS

// Map of allowed search operations
const ADMIN_DASHBOARD_ACTIONS = new Map([
    [1, async (db, page) =>                 { return await db.returnBestCustomers(page) } ],
    [2, async (db, page) =>                 { return await db.returnWindowShoppers(page) } ],
    [3, async (db, page, params = {}) =>    { return await db.returnMonthlySales(page, params?.year, params?.month) } ],
    [4, async (db, page) =>                 { return await db.returnInactiveClients(page) } ],
    [5, async (db, page) =>                 { return await db.returnLargestFlooringProjects(page) } ],
    [6, async (db, page, params = {}) =>    { return await db.returnMostPopularMaterials(page, params?.groupBy) } ],
    [7, async (db, page) =>                 { return await db.returnMaterialCostAnalysis(page) } ],
    [8, async (db, page) =>                 { return await db.returnOverdueBills(page) } ],
    [9, async (db, page) =>                 { return await db.returnProblemCustomers(page) } ],
    [10, async (db, page) =>                { return await db.returnExcellentCustomers(page) } ]
]);

Object.freeze(ADMIN_DASHBOARD_ACTIONS);

/* EXAMPLE USE on the FRONTEND, note how we send in the page number 
fetch('/search/Dashboard/1/1', {
    method: 'POST',
    headers: { 
        'Content-Type': 'application/json',
        'user-session-token': ${token},
    },
    body: JSON.stringify({
        params: {}
    })
}).then(res => res.json()).then(result => console.log(result.data));
*/
app.post('/search/Dashboard/:queryNumber/:page', authenticateToken, async (request, response) => {
    const { params = {} } = request.body ?? {};
    const action = Number(request.params.queryNumber);
    const page = fixPage(request.params.page);

    if (request.role !== ROLES.CONTRACTOR) 
    {
        console.log(`Unauthorized search action: '${action}'`);
        return response.status(403).json({ success: false, message: `Unauthorized search action, session ID must be of the ${ROLES.CONTRACTOR} role: '${request.role} REQUESTING ACTION ${action}'` });
    }

    const searchFunc = ADMIN_DASHBOARD_ACTIONS.get(action);
    if (!searchFunc) 
    {
        console.log(`Invalid or unauthorized search action: '${action}'`);
        return response.status(400).json({ success: false, message: `Invalid or unauthorized search action: '${action}'` });
    }

    try 
    {
        const db = dbService.getInstance();
        const data = await searchFunc(db, page, params);
        return response.json({ data });
    } 
    catch (err) 
    {
        console.error('Search action failed:', err);
        return response.status(500).json({
            success: false,
            message: 'Database query execution failed.'
        });
    }
});

// #endregion

// #region FLOORING PRODUCTS (FlooringProducts.html)

// Product images are saved in Frontend/assets/products, so Apache serves them next to the pages.
// The database stores the path relative to the Frontend folder, e.g. 'assets/products/product-3-1732912345678.png'.
const PRODUCT_IMAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../Frontend/assets/products');
const PRODUCT_IMAGE_URL_PREFIX = 'assets/products/';
const PRODUCT_IMAGE_TYPES = new Map([ ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'] ]);
const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

/** Decodes an image sent as a data URL ("data:image/png;base64,...").
 * @returns {{buffer: Buffer, extension: string} | {error: string}} */
function decodeProductImage(dataUrl)
{
    const match = typeof dataUrl === 'string' ? dataUrl.match(/^data:([a-z/+]+);base64,([A-Za-z0-9+/=]+)$/) : null;
    if (!match || !PRODUCT_IMAGE_TYPES.has(match[1])) return { error: 'The image must be a PNG, JPEG, WebP or GIF file.' };

    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0) return { error: 'The image file is empty.' };
    if (buffer.length > PRODUCT_IMAGE_MAX_BYTES) return { error: 'The image must be 5 MB or smaller.' };

    return { buffer, extension: PRODUCT_IMAGE_TYPES.get(match[1]) };
}

/** Writes the decoded image to the assets folder and returns its relative path. */
async function saveProductImage(productID, image)
{
    await fs.mkdir(PRODUCT_IMAGE_DIR, { recursive: true });
    const fileName = `product-${productID}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${image.extension}`; // random part: two uploads in the same millisecond get different names
    await fs.writeFile(path.join(PRODUCT_IMAGE_DIR, fileName), image.buffer);
    return PRODUCT_IMAGE_URL_PREFIX + fileName;
}

/** Deletes an image previously saved by saveProductImage; ignores anything outside the assets folder. */
async function deleteProductImage(imagePath)
{
    if (typeof imagePath !== 'string' || !imagePath.startsWith(PRODUCT_IMAGE_URL_PREFIX)) return;

    const fileName = path.basename(imagePath);
    try { await fs.unlink(path.join(PRODUCT_IMAGE_DIR, fileName)); }
    catch (err) { if (err.code !== 'ENOENT') console.error('Could not delete product image:', err); }
}

/** Middleware: only the contractor (Anna) can add, edit or delete products. */
function requireContractor(request, response, next)
{
    if (request.role === ROLES.CONTRACTOR) return next();
    return response.status(403).json({ success: false, error: 'Only the contractor can perform this action (manage flooring products, quotes, orders, bills).' });
}

/** Turns a database error into a message the page can show. */
function productDbErrorMessage(err)
{
    const message = String(err?.message ?? '');
    if (/foreign key/i.test(message)) return 'That category does not exist.';
    if (/check constraint/i.test(message)) return 'Some values break the product rules (dimensions, price or box coverage).';
    return null;
}

// Filter dropdown options for the toolbar
app.get('/search/FlooringProduct/filters', authenticateToken, async (request, response) => {
    try
    {
        const db = dbService.getInstance().getProductSRV();
        return response.json({ success: true, data: await db.getProductFilters() });
    }
    catch (err)
    {
        console.error('GET /search/FlooringProduct/filters error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load the product filters.' });
    }
});

// One product, used when the URL has flooringProductID
app.get('/search/FlooringProduct/id/:flooringProductID', authenticateToken, async (request, response) => {
    try
    {
        const db = dbService.getInstance().getProductSRV();
        const product = await db.getProductById(request.params.flooringProductID);
        if (!product) return response.status(404).json({ success: false, error: 'Product not found.' });
        return response.json({ success: true, data: product });
    }
    catch (err)
    {
        console.error('GET /search/FlooringProduct/id error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load the product.' });
    }
});

/* EXAMPLE USE on the FRONTEND (all filters are optional)
fetch('http://localhost:5050/search/FlooringProduct/1?category=hardwood&name=oak&minPrice=2&maxPrice=5&color=Natural&dimensions=24x12', {
    headers: { 'user-session-token': token }
});
*/
app.get('/search/FlooringProduct/:page', authenticateToken, async (request, response) => {
    try
    {
        const { category, name, minPrice, maxPrice, color, dimensions } = request.query ?? {};
        const db = dbService.getInstance().getProductSRV();
        const result = await db.searchProducts({ page: fixPage(request.params.page), category, name, minPrice, maxPrice, color, dimensions });
        return response.json({ success: true, page: fixPage(request.params.page), data: result.rows, hasNextPage: result.hasNextPage });
    }
    catch (err)
    {
        console.error('GET /search/FlooringProduct/:page error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load products.' });
    }
});

/* EXAMPLE USE on the FRONTEND: image is an optional data URL from FileReader.readAsDataURL
fetch('http://localhost:5050/insert/FlooringProduct', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ product: { productName: 'Oak Plank', manufacturer: 'Bruce', categoryName: 'hardwood', unitPrice: 4, pricingUnit: 'sq_ft' }, image: 'data:image/png;base64,...' })
});
*/
app.post('/insert/FlooringProduct', authenticateToken, requireContractor, async (request, response) => {
    const { product = {}, image = null } = request.body ?? {};

    // Check the image before inserting, so a bad image doesn't leave a half-saved product
    const decodedImage = image ? decodeProductImage(image) : null;
    if (decodedImage?.error) return response.status(400).json({ success: false, error: decodedImage.error });

    try
    {
        const db = dbService.getInstance().getProductSRV();
        const result = await db.insertProduct(product);
        if (!result.ok) return response.status(400).json({ success: false, error: result.errors.join(' ') });

        if (decodedImage)
        {
            const imagePath = await saveProductImage(result.productID, decodedImage);
            await db.setProductImagePath(result.productID, imagePath);
        }

        return response.status(201).json({ success: true, data: await db.getProductById(result.productID) });
    }
    catch (err)
    {
        console.error('POST /insert/FlooringProduct error:', err);
        const message = productDbErrorMessage(err);
        return response.status(message ? 400 : 500).json({ success: false, error: message ?? 'Failed to add the product.' });
    }
});

/* EXAMPLE USE on the FRONTEND: send only the fields that changed; image replaces the current one, removeImage clears it
fetch('http://localhost:5050/update/FlooringProduct', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ productID: 3, product: { unitPrice: 3.95 }, image: null, removeImage: false })
});
*/
app.patch('/update/FlooringProduct', authenticateToken, requireContractor, async (request, response) => {
    const { productID, product = {}, image = null, removeImage = false } = request.body ?? {};

    const decodedImage = image ? decodeProductImage(image) : null;
    if (decodedImage?.error) return response.status(400).json({ success: false, error: decodedImage.error });

    try
    {
        const db = dbService.getInstance().getProductSRV();
        const result = await db.updateProduct(productID, product);
        if (!result.ok) return response.status(result.notFound ? 404 : 400).json({ success: false, error: result.errors.join(' ') });

        const id = result.product.productID;
        const oldImagePath = result.product.imagePath ?? null;

        if (decodedImage)
        {
            await db.setProductImagePath(id, await saveProductImage(id, decodedImage));
            await deleteProductImage(oldImagePath);
        }
        else if (removeImage === true && oldImagePath)
        {
            await db.setProductImagePath(id, null);
            await deleteProductImage(oldImagePath);
        }

        return response.json({ success: true, data: await db.getProductById(id) });
    }
    catch (err)
    {
        console.error('PATCH /update/FlooringProduct error:', err);
        const message = productDbErrorMessage(err);
        return response.status(message ? 400 : 500).json({ success: false, error: message ?? 'Failed to update the product.' });
    }
});

app.delete('/delete/FlooringProduct/:flooringProductID', authenticateToken, requireContractor, async (request, response) => {
    try
    {
        const db = dbService.getInstance().getProductSRV();
        const result = await db.deleteProduct(request.params.flooringProductID);
        if (!result.ok) return response.status(result.notFound ? 404 : 409).json({ success: false, error: result.error });

        await deleteProductImage(result.imagePath);
        return response.json({ success: true });
    }
    catch (err)
    {
        console.error('DELETE /delete/FlooringProduct error:', err);
        const message = /foreign key/i.test(String(err?.message)) ? 'This product is still used by a room, quote or order.' : 'Failed to delete the product.';
        return response.status(/foreign key/i.test(String(err?.message)) ? 409 : 500).json({ success: false, error: message });
    }
});

/** Loads the room and checks that the signed-in client owns its request. Sends the error response itself and returns null on failure. */
async function loadClientRoom(request, response, flooringProjectID, roomName)
{
    if (request.role !== ROLES.CLIENT || !request.userNumericalID)
    { response.status(403).json({ success: false, error: 'Only the client who owns this request can choose its flooring.' }); return null; }

    const db = dbService.getInstance().getProjectRequestSRV();
    const room = await db.getRoomWithRequest(flooringProjectID, roomName);
    if (!room || Number(room.clientID) !== Number(request.userNumericalID))
    { response.status(404).json({ success: false, error: 'Room not found.' }); return null; }

    return room;
}

// Client mode check: the room, its request status and whether the client may still change its flooring
app.get('/search/RoomArea/:flooringProjectID/:roomName', authenticateToken, async (request, response) => {
    try
    {
        const room = await loadClientRoom(request, response, request.params.flooringProjectID, request.params.roomName);
        if (!room) return;
        return response.json({ success: true, data: room });
    }
    catch (err)
    {
        console.error('GET /search/RoomArea error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load the room.' });
    }
});

/* EXAMPLE USE on the FRONTEND: send productID to choose a product, or categoryName to choose only a category
fetch('http://localhost:5050/update/RoomArea/product', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ flooringProjectID: 6, roomName: 'Kitchen', productID: 6 })
});
*/
app.patch('/update/RoomArea/product', authenticateToken, async (request, response) => {
    const { flooringProjectID, roomName, productID = null, categoryName = null } = request.body ?? {};

    try
    {
        const room = await loadClientRoom(request, response, flooringProjectID, roomName);
        if (!room) return;
        if (!room.canChangeFlooring)
        { return response.status(409).json({ success: false, error: 'This request already has an accepted quote or is closed, so its rooms can no longer change.' }); }

        let chosenProductID = null; let chosenCategory = null;
        if (productID !== null && productID !== undefined)
        {
            const product = await dbService.getInstance().getProductSRV().getProductById(productID);
            if (!product) return response.status(404).json({ success: false, error: 'Product not found.' });
            chosenProductID = product.productID;
        }
        else if (typeof categoryName === 'string' && categoryName.trim())
        {
            const { categories } = await dbService.getInstance().getProductSRV().getProductFilters();
            if (!categories.includes(categoryName.trim())) return response.status(400).json({ success: false, error: 'That category does not exist.' });
            chosenCategory = categoryName.trim();
        }
        else
        { return response.status(400).json({ success: false, error: 'Choose a product or a category.' }); }

        const db = dbService.getInstance().getProjectRequestSRV();
        await db.setRoomDesiredFlooring(room.requestID, room.roomName, { productID: chosenProductID, categoryName: chosenCategory });
        return response.json({ success: true, data: await db.getRoomWithRequest(room.requestID, room.roomName) });
    }
    catch (err)
    {
        console.error('PATCH /update/RoomArea/product error:', err);
        return response.status(500).json({ success: false, error: 'Failed to update the room.' });
    }
});

// #endregion FLOORING PRODUCTS

// #region FLOORING REQUESTS (FlooringProjectDetails.html)

/* Example Use on the FRONTEND
fetch('http://localhost:5050/flooringRequest/client/editAddress', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({
        requestID: ,
        street: ,
        city: ,
        state: ,
        postalCode: 
    })
});
*/
app.post('/flooringRequest/client/editAddress', authenticateToken, async (request, response) => {
    const sessionClientID = request.userNumericalID;
    const body = request.body ?? {};
    const requestID = body[FLOORING_REQUEST_TC.requestID] ?? body.requestID ?? null;

    if (request.role !== ROLES.CLIENT)
    { return response.status(403).json({ success: false, valid: false, message: "Only the client can edit address details." }); }

    if (requestID === null || requestID === undefined || String(requestID).trim() === '') 
    { return response.status(400).json({ success: false, message: 'Request ID is required.' }); }

    try
    {
        const baseDB = dbService.getInstance();
        const reqDB = baseDB.getProjectRequestSRV();
        const clientDB = baseDB.getClientSRV();

        // Owner only, and only while the request is open with no accepted quote (same rule as rooms and photos)
        const info = await loadRequestForViewer(request, response, requestID);
        if (!info) return;
        if (!info.canEdit)
        { return response.status(409).json({ success: false, message: 'This request already has an accepted quote or is closed, so its address can no longer change.' }); }

        const flooringReq = await reqDB.getFlooringRequest(info.requestID);
        if (!flooringReq?.length) { return response.status(404).json({ success: false, message: 'Flooring request not found.' }); }

        const addrID = flooringReq[0][FLOORING_REQUEST_TC.serviceAddressID];

        const allowedAddr = {};
        for (const column of [ADDRESS_TC.street, ADDRESS_TC.city, ADDRESS_TC.state, ADDRESS_TC.postalCode])
        { if (body[column] !== undefined) allowedAddr[column] = body[column]; }

        const addrUpdateRes = await clientDB.updateAddress(allowedAddr, addrID, sessionClientID, { requestID: info.requestID, requestOnly: true });
        if (!addrUpdateRes)
        { return response.status(400).json({ success: false, message: 'Check the address: street, city, a 2-letter US state and a postal code are required.' }); }

        const addr = await clientDB.getAddressById(addrUpdateRes.addressID ?? addrID);
        return response.status(200).json({ success: true, data: addr, message: "Address updated." });
    }
    catch (err)
    {
        console.error("Error in POST /flooringRequest/client/editAddress:", err);
        return response.status(500).json({ success: false, message: "Failed to update client's address details." });
    }
});

/* EXAMPLE USE on the FRONTEND: a client creates a request with its rooms. Send addressID for one of the client's
   addresses, OR address for a new one. Each room needs desiredProductID OR desiredCategoryName (exactly one).
fetch('http://localhost:5050/insert/FlooringRequest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({
        address: { street: '12 Oak St', city: 'Detroit', state: 'MI', postalCode: '48201' },   // or addressID: 4
        preferredStartDate: '2026-12-20', preferredEndDate: '2026-12-31', proposedBudget: 4000, notes: 'I have two dogs.',
        rooms: [ { roomName: 'Kitchen', squareFootage: 150, removalRequired: true, desiredCategoryName: 'porcelain tile' } ]
    })
});
*/
app.post('/insert/FlooringRequest', authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT || !request.userNumericalID)
    { return response.status(403).json({ success: false, error: 'Only clients can submit flooring requests.' }); }

    try
    {
        const db = dbService.getInstance().getProjectRequestSRV();
        const result = await db.createFlooringRequest(request.userNumericalID, request.body ?? {});
        if (!result.ok) return response.status(result.status).json({ success: false, error: result.errors.join(' '), errors: result.errors });

        return response.status(201).json({ success: true, data: { requestID: result.requestID } });
    }
    catch (err)
    {
        console.error('POST /insert/FlooringRequest error:', err);
        return response.status(500).json({ success: false, error: 'Failed to submit the flooring request.' });
    }
});

/* EXAMPLE USE on the FRONTEND
fetch('/search/RequestID', {
    method: 'POST',
    headers: { 
        'Content-Type': 'application/json',
        'user-session-token': ${token}
    },
    body: JSON.stringify({
        requestID: 1
    })
});
*/
app.post('/search/RequestID', authenticateToken, async (request, response) => {
    const requestID = request.body?.[FLOORING_REQUEST_TC.requestID] ?? request.body?.requestID ?? null;

    if (requestID === null || requestID === undefined || String(requestID).trim() === '') 
    { return response.status(400).json({ success: false, message: 'Request ID is required.' }); }

    try 
    {
        // Anna can view any request, a client only their own (404 otherwise, so other clients' IDs aren't revealed)
        const info = await loadRequestForViewer(request, response, requestID);
        if (!info) return;

        const flooringReq = await dbService.getInstance().getProjectRequestSRV().getFlooringRequest(info.requestID);
        if (!flooringReq?.length) { return response.status(404).json({ success: false, message: 'Flooring request not found.' }); }

        // What this viewer may do on the page. The endpoints check these again.
        const isContractor = request.role === ROLES.CONTRACTOR;
        const permissions = {
            role: request.role,
            canEdit: info.canEdit,                              // owning client, open request, no accepted quote
            canCancel: info.canEdit,
            canReject: isContractor && info.roomsCanChange,     // Anna, open request, no accepted quote
            requestOpen: info.roomsCanChange
        };
        return response.status(200).json({ success: true, data: { flooringRequestData: flooringReq[0], permissions } });
    } 
    catch (err) 
    {
        console.error('Error in POST /search/RequestID:', err);
        return response.status(500).json({ success: false, message: 'Failed to retrieve flooring request details.' });
    }
});

/* EXAMPLE USE on the FRONTEND (adminDashboard.html): Anna's list of all flooring requests, newest first.
   Every filter is optional. statuses are the display statuses shown in the list (e.g. 'Under Negotiation').
fetch('http://localhost:5050/search/FlooringRequests/1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ statuses: ['Pending Review'], state: 'MI', city: 'Detroit', search: 'Tom' })
});
-> { success, page, data: [ { projectID, clientID, clientName, serviceAddress, submittedDate, proposedBudget, displayStatus } ] }
   Up to 26 rows: a 26th row means there is a next page.
*/
app.post('/search/FlooringRequests/:page', authenticateToken, requireContractor, async (request, response) => {
    const page = fixPage(request.params.page);
    const { statuses = [], state = '', city = '', search = '' } = request.body ?? {};
    try
    {
        const data = await dbService.getInstance().getProjectRequestSRV().getAllFlooringRequests({ page, statuses, state, city, search });
        return response.json({ success: true, page, data });
    }
    catch (err)
    {
        console.error('POST /search/FlooringRequests/:page error:', err);
        return response.status(500).json({ success: false, message: 'Failed to load the flooring requests.' });
    }
});

/* EXAMPLE USE on the FRONTEND (newFlooringRequest.html, on load): can this client start a new request?
fetch('http://localhost:5050/search/NewRequestEligibility', { headers: { 'user-session-token': token } });
-> { success, data: { canCreate, openRequests, maxOpenRequests, outstandingBills, reasons: [ '...' ] } }
*/
app.get('/search/NewRequestEligibility', authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT)
    { return response.status(403).json({ success: false, message: 'Only clients can create flooring requests.' }); }
    try
    {
        const data = await dbService.getInstance().getProjectRequestSRV().getNewRequestEligibility(request.userNumericalID);
        return response.json({ success: true, data });
    }
    catch (err)
    {
        console.error('GET /search/NewRequestEligibility error:', err);
        return response.status(500).json({ success: false, message: 'Failed to check whether you can create a new request.' });
    }
});

/* EXAMPLE USE on the FRONTEND (newFlooringRequest.html, on submit): does this client already have an active
   request (submitted, negotiating or accepted) at this address? If so the page opens it instead.
fetch('http://localhost:5050/search/ClientAddressRequest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ address: { street: '12 Oak St', city: 'Detroit', state: 'MI', postalCode: '48201' } })
});
-> { success, data: { requestID } }   requestID is null when there is none
*/
app.post('/search/ClientAddressRequest', authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT)
    { return response.status(403).json({ success: false, message: 'Only clients can create flooring requests.' }); }
    try
    {
        const requestID = await dbService.getInstance().getProjectRequestSRV().findClientRequestAtAddress(request.userNumericalID, request.body?.address);
        return response.json({ success: true, data: { [FLOORING_REQUEST_TC.requestID]: requestID } });
    }
    catch (err)
    {
        console.error('POST /search/ClientAddressRequest error:', err);
        return response.status(500).json({ success: false, message: 'Failed to look up requests at this address.' });
    }
});

/* EXAMPLE USE on the FRONTEND: the owning client saves the request's dates, budget and notes (send only what changed).
fetch('http://localhost:5050/update/FlooringRequest', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ requestID: 6, changes: { preferredStartDate: '2027-01-10', preferredEndDate: '', proposedBudget: 4500, notes: 'Gate code 1234' } })
});
-> { success, data: { flooringRequestData } }
*/
app.patch('/update/FlooringRequest', authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT)
    { return response.status(403).json({ success: false, error: 'Only the client who owns this request can change it.' }); }
    try
    {
        const { requestID, changes = {} } = request.body ?? {};
        const result = await dbService.getInstance().getProjectRequestSRV().updateRequestDetails(requestID, request.userNumericalID, changes);
        return sendServiceResult(response, result, 200, result.ok ? { flooringRequestData: result.request } : undefined);
    }
    catch (err)
    {
        console.error('PATCH /update/FlooringRequest error:', err);
        return response.status(500).json({ success: false, error: 'Failed to update the request.' });
    }
});

/* EXAMPLE USE on the FRONTEND: the owning client cancels an open request
fetch('http://localhost:5050/update/FlooringRequest/cancel', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ requestID: 6 })
});
*/
app.patch('/update/FlooringRequest/cancel', authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT)
    { return response.status(403).json({ success: false, error: 'Only the client who owns this request can cancel it.' }); }
    try
    {
        const result = await dbService.getInstance().getProjectRequestSRV().cancelRequest(request.body?.requestID, request.userNumericalID);
        return sendServiceResult(response, result, 200, result.ok ? { flooringRequestData: result.request } : undefined);
    }
    catch (err)
    {
        console.error('PATCH /update/FlooringRequest/cancel error:', err);
        return response.status(500).json({ success: false, error: 'Failed to cancel the request.' });
    }
});

/* EXAMPLE USE on the FRONTEND: Anna rejects an open request with a reason
fetch('http://localhost:5050/update/FlooringRequest/reject', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ requestID: 6, rejectionReason: 'We do not service this area.' })
});
*/
app.patch('/update/FlooringRequest/reject', authenticateToken, requireContractor, async (request, response) => {
    try
    {
        const { requestID, rejectionReason } = request.body ?? {};
        const result = await dbService.getInstance().getProjectRequestSRV().rejectRequest(requestID, rejectionReason);
        return sendServiceResult(response, result, 200, result.ok ? { flooringRequestData: result.request } : undefined);
    }
    catch (err)
    {
        console.error('PATCH /update/FlooringRequest/reject error:', err);
        return response.status(500).json({ success: false, error: 'Failed to reject the request.' });
    }
});


/* EXAMPLE USE on the FRONTEND
await fetch(`http://localhost:5050/search/Quote/${batch}`, {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        [SSID_USER_TOKEN]: token
    },
    body: JSON.stringify({
        requestID,
        overview: true,
        items: true,
        installationOrder: true,
        negotiations: false
    })
});
*/
app.post('/search/Quote/:batch', authenticateToken, async (request, response) => {
    const sessionClientID = request.userNumericalID;
    const requestID = request.body?.[FLOORING_REQUEST_TC.requestID] ?? request.body?.requestID ?? null;
    const isContractor = request.role === ROLES.CONTRACTOR;
    const cleanBatch = fixBatch(request.params.batch);

    if (requestID === null || requestID === undefined || String(requestID).trim() === '') 
    { return response.status(400).json({ success: false, message: 'Request ID is required to search for its quotes.' }); }

    const body = request.body ?? {};
    const sectionFlags = 
    {
        overview: parseBooleanFlag(body.overview ?? body.includeOverview, true),
        items: parseBooleanFlag(body.items ?? body.quoteItems ?? body.includeItems, true),
        installationOrder: parseBooleanFlag(body.installationOrder ?? body.order ?? body.includeInstallationOrder, true),
        negotiations: parseBooleanFlag(body.negotiations ?? body.negotiation ?? body.includeNegotiations, false)
    };

    try 
    {
        const baseDB = dbService.getInstance();
        const financialSRV = baseDB.getFinancialSRV();

        if (!isContractor) 
        {
            if (!sessionClientID) { return response.status(401).json({ success: false, message: 'Authenticated client ID is missing.' }); }

            const hasAccess = await baseDB.getProjectRequestSRV().canClientAccessRequest(requestID, sessionClientID);
            if (!hasAccess) { return response.status(403).json({ success: false, message: "Access denied for this flooring request's quotes." }); }
        }

        const quotes = await financialSRV.getRequestQuoteDetails(requestID, cleanBatch, sectionFlags);
        if (!quotes || quotes.length === 0) { return response.status(404).json({ success: false, message: 'Quotes are not found for this request.' }); }

        return response.status(200).json({ success: true, batch: cleanBatch, data: quotes });
    } 
    catch (err) 
    {
        console.error('Error in POST /search/Quote/:batch:', err);
        return response.status(500).json({ success: false, message: 'Failed to retrieve quote details.' });
    }
});

/* EXAMPLE USE on the FRONTEND
await fetch(`http://localhost:5050/search/Quotes/total`, {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        [SSID_USER_TOKEN]: token
    },
    body: JSON.stringify({
        [FLOORING_REQUEST_TC.requestID]: requestID,
    })
});
*/
app.post('/search/Quotes/total', authenticateToken, async (request, response) => {
    const sessionClientID = request.userNumericalID;
    const requestID = request.body?.[FLOORING_REQUEST_TC.requestID] ?? request.body?.requestID ?? null;
    const isContractor = request.role === ROLES.CONTRACTOR;

    try
    {
        const baseDB = dbService.getInstance();
        const financialSRV = baseDB.getFinancialSRV();        

        if (!isContractor) 
        {
            if (!sessionClientID) { return response.status(401).json({ success: false, message: 'Authenticated client ID is missing.' }); }

            const hasAccess = await baseDB.getProjectRequestSRV().canClientAccessRequest(requestID, sessionClientID);
            if (!hasAccess) { return response.status(403).json({ success: false, message: "Access denied for this flooring request's quote totals." }); }
        }

        const quotesTot = await financialSRV.getTotalRequestQuotes(requestID);
        return response.status(200).json({ success: true, data: quotesTot });
    }
    catch (err) 
    {
        console.error('Error in POST /search/Quotes/total:', err);
        return response.status(500).json({ success: false, message: 'Failed to retrieve quote totals.' });
    }
});

// #region QUOTE WORKFLOW (Part B)

/* EXAMPLE USE on the FRONTEND: Anna changes an open quote's proposed dates or note (send only what changed)
await fetch(`http://localhost:5050/update/Quotes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [SSID_USER_TOKEN]: token },
    body: JSON.stringify({ quoteID: 12, changes: { proposedStartDate: '2027-01-10', proposedEndDate: '', note: 'Price includes trim.' } })
});
*/
app.post('/update/Quotes', authenticateToken, requireContractor, async (request, response) => {
    try
    {
        const { quoteID, changes = {} } = request.body ?? {};
        const result = await dbService.getInstance().getFinancialSRV().updateQuoteDetails(quoteID, changes);
        return sendServiceResult(response, result, 200, result.ok ? { quoteID: result.quoteID } : undefined);
    }
    catch (err)
    {
        console.error('POST /update/Quotes error:', err);
        return response.status(500).json({ success: false, error: 'Failed to update the quote.' });
    }
});

/* EXAMPLE USE on the FRONTEND: Anna sends a quote with its line items. revisesQuoteID is set when she revises an
   open quote: the new quote replaces it (the old one becomes superseded). The request moves to negotiating.
await fetch(`http://localhost:5050/insert/Quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [SSID_USER_TOKEN]: token },
    body: JSON.stringify({
        requestID: 6, revisesQuoteID: null,
        quote: { proposedStartDate: '2027-01-10', proposedEndDate: '2027-01-12', note: 'Includes removal.' },
        items: [ { itemType: 'material', productID: 3, description: 'Oak plank - Kitchen', baseQuantity: 150, wastePct: 10, unitPrice: 6.5 },
                 { itemType: 'labor', description: 'Installation - Kitchen', baseQuantity: 150, unitPrice: 3 } ]
    })
});
-> 201 { success, data: { quoteID } }
*/
app.post('/insert/Quote', authenticateToken, requireContractor, async (request, response) => {
    try
    {
        const { requestID, quote = {}, items = [], revisesQuoteID = null } = request.body ?? {};
        const result = await dbService.getInstance().getFinancialSRV().createQuote(requestID, quote, items, { revisesQuoteID });
        return sendServiceResult(response, result, 201, result.ok ? { quoteID: result.quoteID } : undefined);
    }
    catch (err)
    {
        console.error('POST /insert/Quote error:', err);
        return response.status(500).json({ success: false, error: 'Failed to save the quote.' });
    }
});

/* EXAMPLE USE on the FRONTEND: Anna withdraws an open quote
fetch('http://localhost:5050/update/Quote/withdraw', { method: 'PATCH', headers: {...}, body: JSON.stringify({ quoteID: 12 }) });
*/
app.patch('/update/Quote/withdraw', authenticateToken, requireContractor, async (request, response) => {
    try
    {
        const result = await dbService.getInstance().getFinancialSRV().withdrawQuote(request.body?.quoteID);
        return sendServiceResult(response, result, 200, result.ok ? { quoteID: result.quoteID } : undefined);
    }
    catch (err)
    {
        console.error('PATCH /update/Quote/withdraw error:', err);
        return response.status(500).json({ success: false, error: 'Failed to withdraw the quote.' });
    }
});

/* EXAMPLE USE on the FRONTEND: the client accepts (creates the installation order) or rejects an open quote
fetch('http://localhost:5050/update/Quote/respond', { method: 'PATCH', headers: {...}, body: JSON.stringify({ quoteID: 12, decision: 'accept' }) });
-> { success, data: { quoteID, status, orderID } }   orderID only when accepted
*/
app.patch('/update/Quote/respond', authenticateToken, async (request, response) => {
    if (request.role !== ROLES.CLIENT)
    { return response.status(403).json({ success: false, error: 'Only the client who owns this request can accept or reject its quotes.' }); }
    try
    {
        const { quoteID, decision } = request.body ?? {};
        const result = await dbService.getInstance().getFinancialSRV().respondToQuote(quoteID, request.userNumericalID, decision);
        return sendServiceResult(response, result, 200, result.ok ? { quoteID: result.quoteID, status: result.status, orderID: result.orderID ?? null } : undefined);
    }
    catch (err)
    {
        console.error('PATCH /update/Quote/respond error:', err);
        const message = /accepted quote/i.test(String(err?.message)) ? 'This request already has an accepted quote.' : 'Failed to answer the quote.';
        return response.status(500).json({ success: false, error: message });
    }
});

/* EXAMPLE USE on the FRONTEND: the client or Anna sends a negotiation message on an open quote or an unpaid/disputed bill
fetch('http://localhost:5050/insert/Negotiation', { method: 'POST', headers: {...}, body: JSON.stringify({ quoteID: 12, messageText: 'Can it be under $3,000?' }) });
fetch('http://localhost:5050/insert/Negotiation', { method: 'POST', headers: {...}, body: JSON.stringify({ billID: 7, messageText: 'The trim was not installed.' }) });
*/
app.post('/insert/Negotiation', authenticateToken, async (request, response) => {
    try
    {
        const { quoteID, billID, messageText } = request.body ?? {};
        const hasQuote = quoteID !== undefined && quoteID !== null && quoteID !== '';
        const hasBill = billID !== undefined && billID !== null && billID !== '';
        if (hasQuote === hasBill)
        { return response.status(400).json({ success: false, error: 'Choose the quote or the bill this message is about.' }); }
        const sender = request.role === ROLES.CONTRACTOR ? 'contractor' : 'client';
        const financialSRV = dbService.getInstance().getFinancialSRV();
        const result = hasQuote
            ? await financialSRV.addQuoteMessage(quoteID, sender, request.userNumericalID, messageText)
            : await financialSRV.addBillMessage(billID, sender, request.userNumericalID, messageText);
        return sendServiceResult(response, result, 201, result.ok ? { negotiationID: result.negotiationID } : undefined);
    }
    catch (err)
    {
        console.error('POST /insert/Negotiation error:', err);
        return response.status(500).json({ success: false, error: 'Failed to send the message.' });
    }
});

/* EXAMPLE USE on the FRONTEND: products for the quote editor (name, category, price, pricing unit)
fetch('http://localhost:5050/search/QuoteProductOptions', { headers: { 'user-session-token': token } });
*/
app.get('/search/QuoteProductOptions', authenticateToken, async (request, response) => {
    try
    {
        const products = await dbService.getInstance().getFinancialSRV().getQuoteProductOptions();
        return response.json({ success: true, data: products });
    }
    catch (err)
    {
        console.error('GET /search/QuoteProductOptions error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load the products.' });
    }
});

// #endregion QUOTE WORKFLOW

// #region ORDER & BILLING WORKFLOW (Part C)

/** Runs a service call that returns { ok, status, errors, ... } and sends the result; logs and sends 500 on a crash. */
async function runWorkflow(response, label, work, successStatus, pickData)
{
    try
    {
        const result = await work();
        return sendServiceResult(response, result, successStatus, result.ok ? pickData(result) : undefined);
    }
    catch (err)
    {
        console.error(`${label} error:`, err);
        const message = String(err?.sqlMessage ?? err?.message ?? '');
        if (/unpaid or disputed bill/i.test(message)) return response.status(409).json({ success: false, error: 'Only an unpaid or disputed bill can be paid.' });
        return response.status(500).json({ success: false, error: `${label} failed.` });
    }
}

/** The owning client or Anna may read an order's material usage. */
async function canViewOrder(request, order)
{ return order && (request.role === ROLES.CONTRACTOR || Number(order.requestClientID) === Number(request.userNumericalID)); }

/* EXAMPLE USE on the FRONTEND: the accepted quote's material products (estimated amounts) and the material recorded as used
fetch('http://localhost:5050/search/OrderMaterialUsage/12', { headers: { 'user-session-token': token } });
-> { success, data: { planned: [ { productID, productName, pricingUnit, estimatedBaseQuantity, estimatedQuantity, unitPrice } ],
                      usage:   [ { orderID, productID, productName, pricingUnit, installedSqFt, actualQuantityUsed } ] } }
*/
app.get('/search/OrderMaterialUsage/:orderID', authenticateToken, async (request, response) => {
    try
    {
        const result = await dbService.getInstance().getFinancialSRV().getOrderMaterialUsage(request.params.orderID);
        if (!result || !(await canViewOrder(request, result.order)))
        { return response.status(404).json({ success: false, error: 'Installation order not found.' }); }
        return response.json({ success: true, data: { planned: result.planned, usage: result.usage } });
    }
    catch (err)
    {
        console.error('GET /search/OrderMaterialUsage error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load the material usage.' });
    }
});

/* EXAMPLE USE on the FRONTEND: Anna records the material used (replaces the previous rows; only while the order is open)
fetch('http://localhost:5050/update/OrderMaterialUsage', { method: 'POST', headers: {...},
    body: JSON.stringify({ orderID: 12, usage: [ { productID: 6, installedSqFt: 150, actualQuantityUsed: 172.5 } ] }) });
*/
app.post('/update/OrderMaterialUsage', authenticateToken, requireContractor, (request, response) =>
    runWorkflow(response, 'Saving the material used',
        () => dbService.getInstance().getFinancialSRV().setOrderMaterialUsage(request.body?.orderID, request.body?.usage),
        200, (r) => ({ orderID: r.orderID })));

/* EXAMPLE USE on the FRONTEND: Anna updates the order (send only what changed). Completing it completes the request.
fetch('http://localhost:5050/update/InstallationOrder', { method: 'PATCH', headers: {...},
    body: JSON.stringify({ orderID: 12, changes: { actualInstallationDate: '2026-12-01', completionDate: '2026-12-03',
                                                   completionNotes: 'Done.', status: 'completed' } }) });
*/
app.patch('/update/InstallationOrder', authenticateToken, requireContractor, (request, response) =>
    runWorkflow(response, 'Updating the order',
        () => dbService.getInstance().getFinancialSRV().updateOrder(request.body?.orderID, request.body?.changes ?? {}),
        200, (r) => ({ orderID: r.orderID, status: r.status })));

/* EXAMPLE USE on the FRONTEND: Anna sends the bill for a completed order
fetch('http://localhost:5050/insert/Bill', { method: 'POST', headers: {...},
    body: JSON.stringify({ orderID: 12, items: [ { itemType: 'labor', description: 'Installation', quantity: 150, unitPrice: 3 } ] }) });
-> 201 { success, data: { billID } }
*/
app.post('/insert/Bill', authenticateToken, requireContractor, (request, response) =>
    runWorkflow(response, 'Sending the bill',
        () => dbService.getInstance().getFinancialSRV().createBill(request.body?.orderID, request.body?.items),
        201, (r) => ({ billID: r.billID })));

/* EXAMPLE USE on the FRONTEND: Anna replaces an unpaid or disputed bill with a revised one (the old one becomes superseded)
fetch('http://localhost:5050/insert/Bill/revise', { method: 'POST', headers: {...}, body: JSON.stringify({ billID: 7, items: [...] }) });
*/
app.post('/insert/Bill/revise', authenticateToken, requireContractor, (request, response) =>
    runWorkflow(response, 'Revising the bill',
        () => dbService.getInstance().getFinancialSRV().reviseBill(request.body?.billID, request.body?.items),
        201, (r) => ({ billID: r.billID })));

/* EXAMPLE USE on the FRONTEND: the client disputes an unpaid bill (the reason becomes the first message)
fetch('http://localhost:5050/update/Bill/dispute', { method: 'PATCH', headers: {...}, body: JSON.stringify({ billID: 7, reason: 'Trim was not installed.' }) });
*/
app.patch('/update/Bill/dispute', authenticateToken, (request, response) => {
    if (request.role !== ROLES.CLIENT) return response.status(403).json({ success: false, error: 'Only the client can dispute a bill.' });
    return runWorkflow(response, 'Disputing the bill',
        () => dbService.getInstance().getFinancialSRV().disputeBill(request.body?.billID, request.userNumericalID, request.body?.reason),
        200, (r) => ({ billID: r.billID }));
});

/* EXAMPLE USE on the FRONTEND: the client pays an unpaid or disputed bill with the card on file
fetch('http://localhost:5050/insert/Payment', { method: 'POST', headers: {...}, body: JSON.stringify({ billID: 7 }) });
-> 201 { success, data: { billID, cardLast4 } }
*/
app.post('/insert/Payment', authenticateToken, (request, response) => {
    if (request.role !== ROLES.CLIENT) return response.status(403).json({ success: false, error: 'Only the client can pay a bill.' });
    return runWorkflow(response, 'Paying the bill',
        () => dbService.getInstance().getFinancialSRV().payBill(request.body?.billID, request.userNumericalID),
        201, (r) => ({ billID: r.billID, cardLast4: r.cardLast4 }));
});

// #endregion ORDER & BILLING WORKFLOW

/* EXAMPLE USE on the FRONTEND
await fetch(`http://localhost:5050/search/Bills/${batch}`, {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        [SSID_USER_TOKEN]: token
    },
    body: JSON.stringify({
        requestID,
        overview: true,
        items: true,
        payment: true,
        negotiations: false
    })
});
*/
app.post('/search/Bills/:batch', authenticateToken, async (request, response, next) => {
    if (request.params.batch === 'total') return next();   // handled by POST /search/Bills/total below
    const sessionClientID = request.userNumericalID;
    const requestID = request.body?.[FLOORING_REQUEST_TC.requestID] ?? request.body?.requestID ?? null;
    const isContractor = request.role === ROLES.CONTRACTOR;
    const cleanBatch = fixBatch(request.params.batch);

    if (requestID === null || requestID === undefined || String(requestID).trim() === '') 
    { return response.status(400).json({ success: false, message: 'Request ID is required to search for its bills.' }); }

    const body = request.body ?? {};
    const sectionFlags = {
        overview: parseBooleanFlag(body.overview ?? body.includeOverview, true),
        items: parseBooleanFlag(body.items ?? body.billItems ?? body.includeItems, true),
        payment: parseBooleanFlag(body.payment ?? body.includePayment, true),
        negotiations: parseBooleanFlag(body.negotiations ?? body.negotiation ?? body.includeNegotiations, false)
    };

    try {
        const baseDB = dbService.getInstance();
        const financialSRV = baseDB.getFinancialSRV();

        if (!isContractor) 
        {
            if (!sessionClientID) { return response.status(401).json({ success: false, message: 'Authenticated client ID is missing.' }); }
            const hasAccess = await baseDB.getProjectRequestSRV().canClientAccessRequest(requestID, sessionClientID);
            if (!hasAccess) { return response.status(403).json({ success: false, message: "Access denied for this flooring request's bills." }); }
        }

        const bills = await financialSRV.getRequestBillDetails(requestID, cleanBatch, sectionFlags);
        if (!bills || bills.length === 0) { return response.status(404).json({ success: false, message: 'Bills are not found for this request.' }); }

        return response.status(200).json({ success: true, batch: cleanBatch, data: bills });
    } 
    catch (err) 
    {
        console.error('Error in POST /search/Bills/:batch:', err);
        return response.status(500).json({ success: false, message: 'Failed to retrieve bill details.' });
    }
});

/* EXAMPLE USE on the FRONTEND
await fetch(`http://localhost:5050/search/Bills/total`, {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        [SSID_USER_TOKEN]: token
    },
    body: JSON.stringify({
        [FLOORING_REQUEST_TC.requestID]: requestID,
    })
});
*/
app.post('/search/Bills/total', authenticateToken, async (request, response) => {
    const sessionClientID = request.userNumericalID;
    const requestID = request.body?.[FLOORING_REQUEST_TC.requestID] ?? request.body?.requestID ?? null;
    const isContractor = request.role === ROLES.CONTRACTOR;

    if (requestID === null || requestID === undefined || String(requestID).trim() === '') 
    { return response.status(400).json({ success: false, message: 'Request ID is required to retrieve bill totals.' }); }

    try {
        const baseDB = dbService.getInstance();
        const financialSRV = baseDB.getFinancialSRV();

        if (!isContractor) 
        {
            if (!sessionClientID) { return response.status(401).json({ success: false, message: 'Authenticated client ID is missing.' }); }

            const hasAccess = await baseDB.getProjectRequestSRV().canClientAccessRequest(requestID, sessionClientID);
            if (!hasAccess) { return response.status(403).json({ success: false, message: "Access denied for this flooring request's bill totals." }); }
        }

        const billsTot = await financialSRV.getTotalRequestBills(requestID);
        return response.status(200).json({ success: true, data: billsTot });
    } 
    catch (err) 
    {
        console.error('Error in POST /search/Bills/total:', err);
        return response.status(500).json({ success: false, message: 'Failed to retrieve bill totals.' });
    }
});

// #region ROOMS & PHOTOS (FlooringProjectDetails.html, Photo & Room Breakdown)

/** Loads who owns the request and checks the viewer: Anna can view any request, a client only their own.
 * Sends the error response itself and returns null on failure. Otherwise returns the access info plus
 * canEdit: true only for the owning client while the request is open with no accepted quote. */
async function loadRequestForViewer(request, response, flooringProjectID)
{
    const db = dbService.getInstance().getProjectRequestSRV();
    const info = await db.getRequestAccessInfo(flooringProjectID);

    const isContractor = request.role === ROLES.CONTRACTOR;
    const isOwner = request.role === ROLES.CLIENT && info && Number(info.clientID) === Number(request.userNumericalID);
    if (!info || (!isContractor && !isOwner))
    { response.status(404).json({ success: false, error: 'Flooring request not found.' }); return null; }

    info.canEdit = isOwner && info.roomsCanChange;
    return info;
}

/* EXAMPLE USE on the FRONTEND
fetch('http://localhost:5050/search/RoomArea/6', { headers: { 'user-session-token': token } });
-> { success, data: { rooms: [...], totalSquareFootage, requestStatus, canEdit, roomsCanChange } }
   canEdit: this viewer may change them (owning client, open request). roomsCanChange: the request is still open (anyone).
*/
app.get('/search/RoomArea/:flooringProjectID', authenticateToken, async (request, response) => {
    try
    {
        const info = await loadRequestForViewer(request, response, request.params.flooringProjectID);
        if (!info) return;

        const rooms = await dbService.getInstance().getProjectRequestSRV().getRoomsWithRequest(info.requestID);
        const totalSquareFootage = rooms.reduce((sum, room) => sum + Number(room.squareFootage), 0);
        return response.json({ success: true, data: { rooms, totalSquareFootage, requestStatus: info.status, canEdit: info.canEdit, roomsCanChange: info.roomsCanChange } });
    }
    catch (err)
    {
        console.error('GET /search/RoomArea/:flooringProjectID error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load the rooms.' });
    }
});

/* EXAMPLE USE on the FRONTEND
fetch('http://localhost:5050/search/Photo/6', { headers: { 'user-session-token': token } });
-> { success, data: { photos: [ { photoID, requestID, filePath } ], maxPhotos: 5, canEdit } }
*/
app.get('/search/Photo/:flooringProjectID', authenticateToken, async (request, response) => {
    try
    {
        const info = await loadRequestForViewer(request, response, request.params.flooringProjectID);
        if (!info) return;

        const photos = await dbService.getInstance().getProjectRequestSRV().getPhotosForRequest(info.requestID);
        return response.json({ success: true, data: { photos, maxPhotos: 5, canEdit: info.canEdit } });
    }
    catch (err)
    {
        console.error('GET /search/Photo/:flooringProjectID error:', err);
        return response.status(500).json({ success: false, error: 'Failed to load the photos.' });
    }
});

/** For the room and photo changes: the viewer must be the owning client, and the request must still be open with no
 * accepted quote. Sends the error response itself and returns null on failure. */
async function loadRequestForEditing(request, response, flooringProjectID)
{
    const info = await loadRequestForViewer(request, response, flooringProjectID);
    if (!info) return null;

    if (request.role !== ROLES.CLIENT)
    { response.status(403).json({ success: false, error: 'Only the client who owns this request can change its rooms and photos.' }); return null; }
    if (!info.canEdit)
    { response.status(409).json({ success: false, error: 'This request already has an accepted quote or is closed, so its rooms and photos can no longer change.' }); return null; }

    return info;
}

/** Sends a service result ({ok, status, errors, ...}) as the JSON response. */
function sendServiceResult(response, result, successStatus = 200, data = undefined)
{
    if (!result.ok) return response.status(result.status).json({ success: false, error: result.errors.join(' '), errors: result.errors });
    return response.status(successStatus).json({ success: true, data });
}

/* EXAMPLE USE on the FRONTEND: add a room (desiredProductID OR desiredCategoryName, exactly one)
fetch('http://localhost:5050/insert/RoomArea', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ flooringProjectID: 6, room: { roomName: 'Bedroom', squareFootage: 180, desiredCategoryName: 'carpet' } })
});
*/
app.post('/insert/RoomArea', authenticateToken, async (request, response) => {
    const { flooringProjectID, room = {} } = request.body ?? {};
    try
    {
        const info = await loadRequestForEditing(request, response, flooringProjectID);
        if (!info) return;

        const result = await dbService.getInstance().getProjectRequestSRV().addRoom(info.requestID, room);
        return sendServiceResult(response, result, 201, result.room);
    }
    catch (err)
    {
        console.error('POST /insert/RoomArea error:', err);
        return response.status(500).json({ success: false, error: 'Failed to add the room.' });
    }
});

/* EXAMPLE USE on the FRONTEND: change a room; send only the fields that changed (roomName in changes renames it)
fetch('http://localhost:5050/update/RoomArea', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ flooringProjectID: 6, roomName: 'Kitchen', changes: { squareFootage: 160, removalRequired: false } })
});
*/
app.patch('/update/RoomArea', authenticateToken, async (request, response) => {
    const { flooringProjectID, roomName, changes = {} } = request.body ?? {};
    try
    {
        const info = await loadRequestForEditing(request, response, flooringProjectID);
        if (!info) return;

        const result = await dbService.getInstance().getProjectRequestSRV().updateRoom(info.requestID, roomName, changes);
        return sendServiceResult(response, result, 200, result.room);
    }
    catch (err)
    {
        console.error('PATCH /update/RoomArea error:', err);
        return response.status(500).json({ success: false, error: 'Failed to update the room.' });
    }
});

/* EXAMPLE USE on the FRONTEND (encode the room name, it can contain spaces)
fetch(`http://localhost:5050/delete/RoomArea/6/${encodeURIComponent('Living Room')}`, { method: 'DELETE', headers: { 'user-session-token': token } });
*/
app.delete('/delete/RoomArea/:flooringProjectID/:roomName', authenticateToken, async (request, response) => {
    try
    {
        const info = await loadRequestForEditing(request, response, request.params.flooringProjectID);
        if (!info) return;

        const result = await dbService.getInstance().getProjectRequestSRV().deleteRoom(info.requestID, request.params.roomName);
        return sendServiceResult(response, result);
    }
    catch (err)
    {
        console.error('DELETE /delete/RoomArea error:', err);
        return response.status(500).json({ success: false, error: 'Failed to delete the room.' });
    }
});

// Request photos are saved in Frontend/assets/photos, next to the product images, so Apache serves them to the pages.
// The Photo table stores the path relative to the Frontend folder, e.g. 'assets/photos/request-6-1733421234567.jpg'.
const REQUEST_PHOTO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../Frontend/assets/photos');
const REQUEST_PHOTO_URL_PREFIX = 'assets/photos/';

/** Writes a decoded photo (from decodeProductImage: PNG, JPEG, WebP or GIF, 5 MB max) and returns its relative path. */
async function saveRequestPhoto(requestID, image)
{
    await fs.mkdir(REQUEST_PHOTO_DIR, { recursive: true });
    const fileName = `request-${requestID}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${image.extension}`; // random part: two uploads in the same millisecond get different names
    await fs.writeFile(path.join(REQUEST_PHOTO_DIR, fileName), image.buffer);
    return REQUEST_PHOTO_URL_PREFIX + fileName;
}

/** Deletes a saved photo file; ignores anything outside the photos folder. */
async function deleteRequestPhoto(filePath)
{
    if (typeof filePath !== 'string' || !filePath.startsWith(REQUEST_PHOTO_URL_PREFIX)) return;
    try { await fs.unlink(path.join(REQUEST_PHOTO_DIR, path.basename(filePath))); }
    catch (err) { if (err.code !== 'ENOENT') console.error('Could not delete request photo:', err); }
}

/* EXAMPLE USE on the FRONTEND: image is a data URL from FileReader.readAsDataURL (PNG, JPEG, WebP or GIF, 5 MB max)
fetch('http://localhost:5050/insert/Photo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-session-token': token },
    body: JSON.stringify({ flooringProjectID: 6, image: 'data:image/jpeg;base64,...' })
});
*/
app.post('/insert/Photo', authenticateToken, async (request, response) => {
    const { flooringProjectID, image } = request.body ?? {};
    try
    {
        const info = await loadRequestForEditing(request, response, flooringProjectID);
        if (!info) return;

        const db = dbService.getInstance().getProjectRequestSRV();
        const maxPhotos = db.constructor.MAX_PHOTOS_PER_REQUEST; // 5, from ProjectRequestService
        if (await db.countPhotos(info.requestID) >= maxPhotos)
        { return response.status(409).json({ success: false, error: `A request can have at most ${maxPhotos} photos. Delete one to add another.` }); }

        const decoded = decodeProductImage(image);
        if (decoded.error) return response.status(400).json({ success: false, error: decoded.error });

        // Save the file first; if the row can't be saved, remove the file again so nothing is left behind
        const filePath = await saveRequestPhoto(info.requestID, decoded);
        const result = await db.addPhoto(info.requestID, filePath);
        if (!result.ok) await deleteRequestPhoto(filePath);

        return sendServiceResult(response, result, 201, result.photo);
    }
    catch (err)
    {
        console.error('POST /insert/Photo error:', err);
        return response.status(500).json({ success: false, error: 'Failed to upload the photo.' });
    }
});

/* EXAMPLE USE on the FRONTEND
fetch('http://localhost:5050/delete/Photo/3', { method: 'DELETE', headers: { 'user-session-token': token } });
*/
app.delete('/delete/Photo/:photoID', authenticateToken, async (request, response) => {
    try
    {
        const db = dbService.getInstance().getProjectRequestSRV();
        const photo = await db.getPhoto(request.params.photoID);
        if (!photo) return response.status(404).json({ success: false, error: 'Photo not found.' });

        const info = await loadRequestForEditing(request, response, photo.requestID);
        if (!info) return;

        const result = await db.deletePhoto(photo.photoID);
        if (result.ok) await deleteRequestPhoto(result.filePath);
        return sendServiceResult(response, result);
    }
    catch (err)
    {
        console.error('DELETE /delete/Photo error:', err);
        return response.status(500).json({ success: false, error: 'Failed to delete the photo.' });
    }
});

// #endregion ROOMS & PHOTOS

// #endregion FLOORING REQUESTS

// set up the web server listener
dotenv.config();
app.listen(process.env.PORT, 
    () => {
        console.log("I am listening on the configured port " + process.env.PORT)
    }
);