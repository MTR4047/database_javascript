// Backend: application services, accessible by URIs

import express from 'express';
import cors from 'cors';
import crypto from 'crypto'; // Session tokensss
import dotenv from 'dotenv';
import dbService from './db.js'; // Monolithic DBService that hosts compartmentalized services
import { SESSION_TIMEOUT_MS, UPDATE_THRESHOLD_MS, CHECK_INTERVAL_MS, BUCKET_MS, SessionExpirationBuckets, ROLES, SSID_USER_TOKEN, SSID_USER_ID } from '../Public/sessionMGMT.js';
import { ADDRESS_TC, CLIENT_TC, fixPage, userID_alias } from '../Public/constants.js';

dotenv.config();
const app = express();
app.use(cors());
app.use(express.json())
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

    response.json({ success: true, message: "Session exists", [userID_alias]: serverSessionUserID, role: role });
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

// #region CLIENTS TABLE

// Here, because we have a special case of "all" where we have to call another function, we both map this and have an endpoint
app.get('/search/Clients/name/:name/:page', authenticateToken, (request, response) => 
{
    const {name} = request.params; console.log(name);
    const page = parseInt(request.params.page, 10) || 1;
    let result;

    const db = dbService.getInstance().getClientSRV();
    if(name.toLowerCase() === "all") result = db.getAllUsersData(page, 100);
    else result =  db.searchByUsersName(page, name); // call a DB function

    result.then(data => response.json({data: data})).catch(err => console.log(err));
});

/* Here, on the app.js, we have to pass something like 
fetch('http://localhost:5050/update/Clients', {
    method: 'PATCH',
    headers: {
        'Content-Type': 'application/json',
        'user-session-token': sessionToken,
        'user-id-name': email // email is editable! So we must pass this as a header
    },
    body: JSON.stringify({
        email: 'johndoe',   // Checked against request.email, only sent if it's to be edited
        firstname: 'Jane',     // Extracted into updateData
        lastname: 'Smith'      // Extracted into updateData
    })
})
.then(res => res.json())
.then(data => console.log(data));
*/
app.patch('/update/Clients', authenticateToken, (request, response) => {
    console.log("app: Clients update is called");

    const serverSessionUserID = request[userID_alias];
    const headerUserID = request.headers[SSID_USER_ID]?.trim().toLowerCase();

    if (typeof serverSessionUserID !== 'string' || serverSessionUserID.trim() === '' || !headerUserID || headerUserID !== serverSessionUserID.trim().toLowerCase()) 
    { return response.status(403).json({ success: false, error: 'User must be authenticated and provide their current user ID in the header.' }); }

    const updateData = { ...(request.body ?? {}) };
    if (Object.keys(updateData).length === 0) 
    { return response.status(400).json({ success: false, error: 'No update fields provided.' }); }

    const db = dbService.getInstance().getClientSRV();
    const result = db.updateDetailsByUserID(updateData, serverSessionUserID);

    result.then((updatedRows) => {
        if (!updatedRows) 
        { return response.status(400).json({ success: false, error: 'Profile could not be updated. Check the values and try again.' }); }

        const normalizedCurrentEmail = serverSessionUserID.trim().toLowerCase();
        const requestedNewEmail = typeof updateData[userID_alias] === 'string' ? updateData[userID_alias].trim().toLowerCase(): '';
        const emailChanged = Boolean(requestedNewEmail && requestedNewEmail !== normalizedCurrentEmail);
        const finalEmail = emailChanged ? requestedNewEmail : serverSessionUserID;

        if (emailChanged) 
        {
            const token = request.headers[SSID_USER_TOKEN];
            if (token && activeUserSessions?.has(token)) 
            {
                const session = activeUserSessions.get(token);
                session[userID_alias] = finalEmail;
            }
        }

        return response.json({ success: true, [userID_alias]: finalEmail, userIDChanged: emailChanged });
    })
    .catch((err) => {
        console.error('PATCH /update/Clients error:', err);
        return response.status(500).json({ success: false, error: 'Server error during profile update.' });
    });
});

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
        addressID: null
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

    const origin = String(request.get('html-origin') || '').toLowerCase();
    const isAddressView = origin.includes('addressview');
    const isClientDashboard = origin.includes('clientdashboard');

    const omitServiceAddress = typeof request.body?.omitServiceAddress === 'boolean' ? request.body.omitServiceAddress: isAddressView;
    const omitProjectID = typeof request.body?.omitProjectID === 'boolean' ? request.body.omitProjectID: isClientDashboard;
    const omitPrimaryColumn = typeof request.body?.omitPrimaryColumn === 'boolean' ? request.body.omitPrimaryColumn: !isAddressView;

    try 
    {
        const db = dbService.getInstance().getProjectRequestSRV();
        const rows = await db.getAddressFlooringRequests({ addressID, clientID, page, omitServiceAddress, omitPrimaryColumn, omitProjectID});
        return response.status(200).json({ success: true, page, data: rows });
    } 
    catch (err) 
    {
        console.error('Error in POST /search/AddressFlooringRequests/:page:', err);
        return response.status(500).json({ success: false, message: 'Failed to load flooring requests.' });
    }
});

/* EXAMPLE USE on the FRONTEND, note how we send in the page number 
fetch('/search/AddressFlooringRequests/1', {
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

// #endregion USERS TABLE

// set up the web server listener
dotenv.config();
app.listen(process.env.PORT, 
    () => {
        console.log("I am listening on the configured port " + process.env.PORT)
    }
);