import { fixPage, FLOORING_PRODUCT_TC, FLOORING_PRODUCT_TN, FLOORING_REQUEST_TC, FLOORING_REQUEST_TN, PHOTO_TC, PHOTO_TN, ROOMAREA_TC, ROOMAREA_TN, sanitizeDateValue, sanitizeDecimal, sanitizeInteger, sanitizeString } from "../../Public/constants.js";
import { DbService } from "../db.js";
import ClientService from "./clientService.js";
import FinancialService from "./financialService.js";

/** */
export default class ProjectRequestService 
{
    #connection;
    constructor(connection) { this.#connection = connection; }
    getInstance(connection) { this.#connection = connection; return this; }
    updateConnection(connection) { this.#connection = connection; }
    runQuery(sql, params = []) { return DbService.runQuery(sql, params, this.#connection); }

    // #region FlooringProjectRequest TABLE
    static FLOORING_REQUEST_SRV_TN = FLOORING_REQUEST_TN;
    static FLOORING_REQUEST_SRV_TC = FLOORING_REQUEST_TC;
    static ALLOWED_FLOORING_REQUEST_COLUMNS_SET = new Set(Object.values(this.FLOORING_REQUEST_SRV_TC));
    static ALLOWED_FLOORING_REQUEST_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_FLOORING_REQUEST_COLUMNS_SET);
        updateSet.delete(this.FLOORING_REQUEST_SRV_TC.requestID);
        return updateSet;
    })();

    // Helper strictly for pagination on SELECT queries
    returnOffsetSTMT_FlooringRequest(page = 1, sortColumn = this.constructor.FLOORING_REQUEST_SRV_TC.requestID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }

    // #region HELPER UPDATE FUNCS
    #transformersFlooringRequestMap = new Map([
        // FKs: validate positive IDs; guard separately if immutable after creation
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.clientID, (val) => sanitizeInteger(val, true)],
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.serviceAddressID, (val) => sanitizeInteger(val, true)],
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.preferredStartDate, (val) => sanitizeDateValue(val)],
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.preferredEndDate, (val) => this.#transformNullableRequestDate(val)],
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.proposedBudget, (val) => this.#transformProposedBudget(val)],
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.notes, (val) => this.#transformNullableRequestText(val)],
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.status, (val) => this.#transformFlooringRequestStatus(val)],
        [ProjectRequestService.FLOORING_REQUEST_SRV_TC.rejectionReason, (val) => this.#transformNullableRequestText(val)]
    ]);
    /**  Special updates to consider
     * MySQL enforces chk_request_dates (preferredEndDate >= preferredStartDate when preferredEndDate is non-null) and chk_request_rejection (status <> 'rejected' or rejectionReason IS NOT NULL). 
     * When updating status and rejectionReason together, validate or handle constraint errors cleanly if they are updated in separate steps.
    */

    #transformNullableRequestDate(val) {
        if (val === null) return null;
        return sanitizeDateValue(val);
    }

    #transformProposedBudget(val) {
        val = sanitizeDecimal(val, true);
        if (typeof val !== 'number' || !Number.isFinite(val)) 
        { return undefined; }

        return val > 0 ? val: undefined;
    }

    #transformNullableRequestText(val) {
        if (val === null) return null;        
        if (typeof val !== 'string') return undefined;

        const trimmed = val.trim();
        return trimmed.length > 0 ? trimmed: null;
    }

    static flooringRequestStatuses = new Set([ 'submitted', 'rejected', 'negotiating', 'accepted', 'cancelled', 'completed' ]);
    #transformFlooringRequestStatus(val) {
        val = sanitizeString(val);
        if (typeof val !== 'string') return undefined;

        const status = val.trim().toLowerCase();
        return ProjectRequestService.flooringRequestStatuses.has(status) ? status: undefined;
    }

    // #endregion

    // Address View or Client Dashboard view
    /** The status shown in request lists, as SQL. Needs the aliases r (FlooringRequest), q (its current quote),
     * o (that quote's order) and b (the order's current bill). Shared by the client portal and Anna's request list. */
    static displayStatusSql()
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC;
        const Q = FinancialService.QUOTE_SRV_TC; const O = FinancialService.INSTALLATION_ORDER_SRV_TC; const B = FinancialService.BILL_SRV_TC;
        return `
            CASE
                WHEN r.${R.status} = 'rejected' THEN 'Rejected'
                WHEN r.${R.status} = 'cancelled' THEN 'Cancelled'
                WHEN o.${O.status} = 'completed' AND b.${B.status} = 'paid' THEN 'Completed'
                WHEN b.${B.billID} IS NOT NULL AND b.${B.status} = 'superseded' THEN 'Billed [Superseded]'
                WHEN b.${B.billID} IS NOT NULL THEN 'Billed'
                WHEN o.${O.orderID} IS NOT NULL THEN CONCAT('In Order [',
                    CASE o.${O.status} WHEN 'scheduled' THEN 'Scheduled' WHEN 'in_progress' THEN 'In Progress'
                                       WHEN 'completed' THEN 'Completed' ELSE 'Canceled' END, ']')
                WHEN q.${Q.status} = 'countered' OR r.${R.status} = 'negotiating' THEN 'Under Negotiation'
                WHEN q.${Q.status} = 'rejected' THEN 'Quote Rejected'
                WHEN q.${Q.quoteID} IS NOT NULL THEN 'Quote Ready'
                ELSE 'Pending Review'
            END`;
    }

    /** The joins every request list needs for its display status: the request's current quote (accepted first,
     * otherwise the newest), that quote's order, and the order's current bill (newest that isn't superseded). */
    static currentQuoteOrderBillJoinsSql()
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC;
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC; const OT = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const B = FinancialService.BILL_SRV_TC; const BT = FinancialService.BILL_SRV_TN;
        return `
            LEFT JOIN ${QT} q ON q.${Q.quoteID} = (
                SELECT q2.${Q.quoteID} FROM ${QT} q2
                WHERE q2.${Q.requestID} = r.${R.requestID}
                ORDER BY (q2.${Q.status} = 'accepted') DESC, q2.${Q.createdAt} DESC, q2.${Q.quoteID} DESC
                LIMIT 1)
            LEFT JOIN ${OT} o ON o.${O.quoteID} = q.${Q.quoteID}
            LEFT JOIN ${BT} b ON b.${B.billID} = (
                SELECT b2.${B.billID} FROM ${BT} b2
                WHERE b2.${B.orderID} = o.${O.orderID}
                ORDER BY (b2.${B.status} <> 'superseded') DESC, b2.${B.generatedAt} DESC, b2.${B.billID} DESC
                LIMIT 1)`;
    }

    /** Anna's list of every flooring request, newest first, with optional filters.
     * @param {Object} filters { page, statuses: display statuses, state: 2 letters, city: part of a city name,
     *   search: a request ID, or part of the client's name or email }
     * One extra row is returned (like the other lists) so the page knows there is a next page. */
    async getAllFlooringRequests({ page = 1, statuses = [], state = '', city = '', search = '' } = {})
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;
        const A = ClientService.ADDRESS_SRV_TC; const AT = ClientService.ADDRESS_SRV_TN;
        const C = ClientService.CLIENT_SRV_TC; const CT = ClientService.CLIENT_SRV_TN;

        const displayStatus = ProjectRequestService.displayStatusSql();
        const where = [];
        const params = [];

        const cleanStatuses = Array.isArray(statuses) ? statuses.map((s) => String(s).trim()).filter(Boolean).slice(0, 20) : [];
        if (cleanStatuses.length)
        {
            where.push(`(${displayStatus}) IN (${cleanStatuses.map(() => '?').join(', ')})`);
            params.push(...cleanStatuses);
        }

        const cleanState = typeof state === 'string' ? state.trim().toUpperCase() : '';
        if (/^[A-Z]{2}$/.test(cleanState)) { where.push(`a.${A.state} = ?`); params.push(cleanState); }

        const cleanCity = typeof city === 'string' ? city.trim().slice(0, 50) : '';
        if (cleanCity) { where.push(`a.${A.city} LIKE ?`); params.push(`%${cleanCity}%`); }

        const cleanSearch = typeof search === 'string' ? search.trim().slice(0, 100) : '';
        if (cleanSearch)
        {
            const asID = /^#?\d+$/.test(cleanSearch) ? Number(cleanSearch.replace('#', '')) : null;
            where.push(`(CONCAT(c.${C.firstName}, ' ', c.${C.lastName}) LIKE ? OR c.${C.email} LIKE ?${asID !== null ? ` OR r.${R.requestID} = ?` : ''})`);
            params.push(`%${cleanSearch}%`, `%${cleanSearch}%`);
            if (asID !== null) params.push(asID);
        }

        const offset = (fixPage(page) - 1) * DbService.getDbOffset();
        params.push(DbService.getDbLimit(), offset);

        const sql = `
            SELECT r.${R.requestID} AS projectID,
                   r.${R.clientID},
                   CONCAT(c.${C.firstName}, ' ', c.${C.lastName}) AS clientName,
                   CONCAT_WS(', ', a.${A.street}, a.${A.city}, CONCAT_WS(' ', a.${A.state}, a.${A.postalCode})) AS serviceAddress,
                   r.${R.submittedAt} AS submittedDate,
                   r.${R.proposedBudget},
                   (${displayStatus}) AS displayStatus
            FROM ${RT} r
            JOIN ${CT} c ON c.${C.clientID} = r.${R.clientID}
            JOIN ${AT} a ON a.${A.addressID} = r.${R.serviceAddressID}
            ${ProjectRequestService.currentQuoteOrderBillJoinsSql()}
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY r.${R.requestID} DESC
            LIMIT ? OFFSET ?`;

        return this.runQuery(sql, params);
    }

    async getAddressFlooringRequests({ addressID = null, clientID = null, page = 1, omitServiceAddress = false, omitPrimaryColumn = false, omitProjectID = false, statuses = [] } = {}) 
    {
        const REQUEST_TC = ProjectRequestService.FLOORING_REQUEST_SRV_TC;   const REQUEST_TN = ProjectRequestService.FLOORING_REQUEST_SRV_TN;
        const ADDRESS_TC = ClientService.ADDRESS_SRV_TC;                    const ADDRESS_TN = ClientService.ADDRESS_SRV_TN;
        const CLIENT_TC = ClientService.CLIENT_SRV_TC;                      const CLIENT_TN = ClientService.CLIENT_SRV_TN;
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC;                     const QUOTE_TN = FinancialService.QUOTE_SRV_TN;
        const ORDER_TC = FinancialService.INSTALLATION_ORDER_SRV_TC;        const ORDER_TN = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const BILL_TC = FinancialService.BILL_SRV_TC;                       const BILL_TN = FinancialService.BILL_SRV_TN;

        const cleanAddressID = addressID != null && String(addressID).trim() !== "" ? sanitizeInteger(addressID, true): null;
        const cleanClientID = clientID != null && String(clientID).trim() !== "" ? sanitizeInteger(clientID, true): null;
        const validPage = fixPage(page);

        if (!cleanAddressID && !cleanClientID) { return []; }

        const whereClauses = [];
        const queryParams = [];

        if (cleanAddressID !== null) 
        {
            whereClauses.push(`r.${REQUEST_TC.serviceAddressID} = ?`);
            queryParams.push(cleanAddressID);
        }

        if (cleanClientID !== null) 
        {
            whereClauses.push(`r.${REQUEST_TC.clientID} = ?`);
            queryParams.push(cleanClientID);
        }

        const displayStatusExpr = ProjectRequestService.displayStatusSql();

        const normalizedStatuses = Array.isArray(statuses) ? statuses.map((s) => String(s).trim()).filter(Boolean): [];

        if (normalizedStatuses.length > 0) 
        {
            const placeholders = normalizedStatuses.map(() => "?").join(", ");
            whereClauses.push(`(${displayStatusExpr}) IN (${placeholders})`);
            queryParams.push(...normalizedStatuses);
        }

        const selectCols = [];

        if (!omitProjectID) 
        { selectCols.push(`r.${REQUEST_TC.requestID} AS projectID`); }        
        if (cleanClientID !== null) 
        { selectCols.push(`r.${REQUEST_TC.clientID}`); }

        selectCols.push(`r.${REQUEST_TC.serviceAddressID}`);

        if (!omitServiceAddress) 
        {
            selectCols.push(`
                CONCAT_WS(', ',
                    a.${ADDRESS_TC.street},
                    a.${ADDRESS_TC.city},
                    CONCAT_WS(' ', a.${ADDRESS_TC.state}, a.${ADDRESS_TC.postalCode})
                ) AS serviceAddress
            `.trim());
        }

        if (!omitPrimaryColumn) 
        {
            selectCols.push(`
                CASE
                    WHEN c.${CLIENT_TC.addressID} = r.${REQUEST_TC.serviceAddressID} THEN 'Yes'
                    ELSE 'No'
                END AS isPrimaryAddress
            `.trim());
        }

        selectCols.push(`r.${REQUEST_TC.submittedAt} AS submittedDate`);
        selectCols.push(`(${displayStatusExpr}) AS displayStatus`);

        const needsClientJoin = !omitPrimaryColumn;
        const clientJoinSql = needsClientJoin ? `JOIN ${CLIENT_TN} c ON c.${CLIENT_TC.clientID} = r.${REQUEST_TC.clientID}`: "";

        // const paginationStmt = DbService.returnOffsetSTMT(validPage, `r.${REQUEST_TC.requestID}`, true);
        const offset = (validPage - 1) * DbService.getDbOffset();
        const limit = DbService.getDbLimit();
        queryParams.push(limit, offset);

        const sql = `
            SELECT ${selectCols.join(",\n               ")}
            FROM ${REQUEST_TN} r
            JOIN ${ADDRESS_TN} a ON a.${ADDRESS_TC.addressID} = r.${REQUEST_TC.serviceAddressID}
            ${clientJoinSql}
            -- Only the request's current quote (accepted first, otherwise the newest) and the order's current bill
            -- (newest that isn't superseded), so each request appears once instead of once per quote or bill revision
            LEFT JOIN ${QUOTE_TN} q ON q.${QUOTE_TC.quoteID} = (
                SELECT q2.${QUOTE_TC.quoteID} FROM ${QUOTE_TN} q2
                WHERE q2.${QUOTE_TC.requestID} = r.${REQUEST_TC.requestID}
                ORDER BY (q2.${QUOTE_TC.status} = 'accepted') DESC, q2.${QUOTE_TC.createdAt} DESC, q2.${QUOTE_TC.quoteID} DESC
                LIMIT 1)
            LEFT JOIN ${ORDER_TN} o ON o.${ORDER_TC.quoteID} = q.${QUOTE_TC.quoteID}
            LEFT JOIN ${BILL_TN} b ON b.${BILL_TC.billID} = (
                SELECT b2.${BILL_TC.billID} FROM ${BILL_TN} b2
                WHERE b2.${BILL_TC.orderID} = o.${ORDER_TC.orderID}
                ORDER BY (b2.${BILL_TC.status} <> 'superseded') DESC, b2.${BILL_TC.generatedAt} DESC, b2.${BILL_TC.billID} DESC
                LIMIT 1)
            WHERE ${whereClauses.join(" AND ")}
            ORDER BY r.${REQUEST_TC.serviceAddressID} ASC, r.${REQUEST_TC.requestID} DESC
            LIMIT ? OFFSET ?;
        `;

        return this.runQuery(sql, queryParams);
    }

    async getFlooringRequest(requestID, clientID)
    {
        const REQUEST_TC = ProjectRequestService.FLOORING_REQUEST_SRV_TC;   const REQUEST_TN = ProjectRequestService.FLOORING_REQUEST_SRV_TN;
        /*
        const ADDRESS_TC = ClientService.ADDRESS_SRV_TC;                    const ADDRESS_TN = ClientService.ADDRESS_SRV_TN;
        const CLIENT_TC = ClientService.CLIENT_SRV_TC;                      const CLIENT_TN = ClientService.CLIENT_SRV_TN;
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC;                     const QUOTE_TN = FinancialService.QUOTE_SRV_TN;
        const ORDER_TC = FinancialService.INSTALLATION_ORDER_SRV_TC;        const ORDER_TN = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const BILL_TC = FinancialService.BILL_SRV_TC;                       const BILL_TN = FinancialService.BILL_SRV_TN;
        */

        const cleanRequestID = requestID != null && String(requestID).trim() !== "" ? sanitizeInteger(requestID, true): null;
        if (!cleanRequestID) { return []; }

        if (clientID != null && String(clientID).trim() !== "") 
        {
            const cleanClientID = sanitizeInteger(clientID, true);
            if (!cleanClientID) return null;

            const hasAccess = await this.canClientAccessRequest(cleanRequestID, cleanClientID);
            if (!hasAccess) return null;
        }

        const queryParams = [cleanRequestID];
        const sql = `SELECT * FROM ${REQUEST_TN} r WHERE ${REQUEST_TC.requestID} = ?`

        return this.runQuery(sql, queryParams)
    }
    async canClientAccessRequest(requestID, clientID) 
    {
        const CLIENT_TC = ClientService.CLIENT_SRV_TC; const CLIENT_TN = ClientService.CLIENT_SRV_TN;
        const REQUEST_TC = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const REQUEST_TN = ProjectRequestService.FLOORING_REQUEST_SRV_TN;

        const cleanRequestID = sanitizeInteger(requestID, true); const cleanClientID = sanitizeInteger(clientID, true);
        if (!cleanRequestID || !cleanClientID) return false;

        // Check any flooring request for this client
        const sql = `SELECT 1
            FROM ${CLIENT_TN} c LEFT JOIN ${REQUEST_TN} r ON r.${REQUEST_TC.clientID} = c.${CLIENT_TC.clientID} 
            WHERE c.${CLIENT_TC.clientID} = ? AND r.${REQUEST_TC.requestID} = ?
        `;

        const rows = await this.runQuery(sql, [cleanClientID, cleanRequestID]);
        return rows.length > 0;
    }

    // #region CREATE A REQUEST (FlooringProjectDetails.html, "Create New Flooring Request")
    // A request counts as "open" until it is accepted, rejected, cancelled or completed
    static OPEN_REQUEST_STATUSES = Object.freeze([ 'submitted', 'negotiating' ]);
    static MAX_OPEN_REQUESTS_PER_CLIENT = 10;
    static MAX_OPEN_REQUESTS_PER_ADDRESS = 5;

    /** Turns a date from an <input type="date"> ("2026-12-20") into the same string for MySQL, or undefined if invalid.
     * Kept as text on purpose: a JavaScript Date would shift a day in US time zones (UTC midnight is the evening before). */
    static #toSqlDate(val)
    {
        if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return undefined;
        const text = val.trim();
        const [y, m, d] = text.split('-').map(Number);
        const check = new Date(Date.UTC(y, m - 1, d));
        return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d ? text : undefined;
    }

    /** Validates one room from the form. Returns { room } with clean values, or { error } with a readable message. */
    #prepareRoom(raw = {}, index = 0)
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC;
        const label = `Room ${index + 1}`;
        const transform = (column, value) => this.#transformersRoomAreaMap.get(column)(value);

        const roomName = sanitizeString(typeof raw[RA.roomName] === 'string' ? raw[RA.roomName].trim() : raw[RA.roomName], ProjectRequestService.ROOMAREA_SRV_STR_LIMITS.roomName);
        if (typeof roomName !== 'string' || !roomName) return { error: `${label}: enter a room name.` };

        const squareFootage = transform(RA.squareFootage, raw[RA.squareFootage]);
        if (squareFootage === undefined) return { error: `${roomName}: square footage must be a number greater than 0.` };

        const removalRequired = raw[RA.removalRequired] === undefined ? false : transform(RA.removalRequired, raw[RA.removalRequired]);
        if (removalRequired === undefined) return { error: `${roomName}: removal required must be yes or no.` };

        const optional = (column) => (raw[column] === undefined || raw[column] === '') ? null : transform(column, raw[column]);
        const currentFlooringType = optional(RA.currentFlooringType);
        const patternName = optional(RA.patternName);
        const desiredProductID = optional(RA.desiredProductID);
        const desiredCategoryName = optional(RA.desiredCategoryName);
        if ([currentFlooringType, patternName, desiredProductID, desiredCategoryName].includes(undefined))
        { return { error: `${roomName}: one of the flooring fields has an invalid value.` }; }

        // The schema requires exactly one of the two: a specific product, or only a category
        if ((desiredProductID === null) === (desiredCategoryName === null))
        { return { error: `${roomName}: choose either a flooring product or a flooring category (one, not both).` }; }

        return { room: { roomName, squareFootage, currentFlooringType, removalRequired, desiredProductID, desiredCategoryName, patternName } };
    }

    
    /** Statuses where a request is still being worked on, so a second request at the same address isn't needed. */
    static ACTIVE_REQUEST_STATUSES = Object.freeze([ 'submitted', 'negotiating', 'accepted' ]);
    /** Bill statuses that still need the client's attention. */
    static OUTSTANDING_BILL_STATUSES = Object.freeze([ 'unpaid', 'disputed' ]);

    /** Can this client start a new request? Counts their open requests and their outstanding (unpaid or disputed) bills.
     * @returns {Promise<{canCreate: boolean, openRequests: number, maxOpenRequests: number, outstandingBills: number, reasons: string[]}>} */
    async getNewRequestEligibility(clientID)
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC; const OT = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const B = FinancialService.BILL_SRV_TC; const BT = FinancialService.BILL_SRV_TN;

        const id = sanitizeInteger(clientID, true);
        if (typeof id !== 'number') return { canCreate: false, openRequests: 0, maxOpenRequests: ProjectRequestService.MAX_OPEN_REQUESTS_PER_CLIENT, outstandingBills: 0, reasons: [ 'You must be signed in as a client.' ] };

        const open = ProjectRequestService.OPEN_REQUEST_STATUSES;
        const owed = ProjectRequestService.OUTSTANDING_BILL_STATUSES;
        const [requestRow] = await this.runQuery(
            `SELECT COUNT(*) AS openRequests FROM ${RT} WHERE ${R.clientID} = ? AND ${R.status} IN (${open.map(() => '?').join(', ')})`,
            [id, ...open]);
        const [billRow] = await this.runQuery(`
            SELECT COUNT(*) AS outstandingBills
            FROM ${BT} b
            JOIN ${OT} o ON o.${O.orderID} = b.${B.orderID}
            JOIN ${QT} q ON q.${Q.quoteID} = o.${O.quoteID}
            JOIN ${RT} r ON r.${R.requestID} = q.${Q.requestID}
            WHERE r.${R.clientID} = ? AND b.${B.status} IN (${owed.map(() => '?').join(', ')})`,
            [id, ...owed]);

        const openRequests = Number(requestRow?.openRequests ?? 0);
        const outstandingBills = Number(billRow?.outstandingBills ?? 0);
        const maxOpenRequests = ProjectRequestService.MAX_OPEN_REQUESTS_PER_CLIENT;

        const reasons = [];
        if (openRequests >= maxOpenRequests)
        { reasons.push(`You already have ${openRequests} open requests (the limit is ${maxOpenRequests}). Review your current requests, or cancel one first.`); }
        if (outstandingBills > 0)
        { reasons.push(`You have ${outstandingBills} outstanding bill${outstandingBills === 1 ? '' : 's'}. Please pay or settle ${outstandingBills === 1 ? 'it' : 'them'} before starting a new request.`); }

        return { canCreate: reasons.length === 0, openRequests, maxOpenRequests, outstandingBills, reasons };
    }

    /** The client's most recent active request (submitted, negotiating or accepted) at a typed-in address, or null.
     * Used so a client who already has a project at an address is sent to it instead of creating a second one. */
    async findClientRequestAtAddress(clientID, address = {})
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;

        const id = sanitizeInteger(clientID, true);
        if (typeof id !== 'number' || !address || typeof address !== 'object') return null;

        const addressID = await DbService.getInstance().getClientSRV().lookupAddressID(address.street, address.city, address.state, address.postalCode);
        if (!addressID) return null;

        const active = ProjectRequestService.ACTIVE_REQUEST_STATUSES;
        const rows = await this.runQuery(
            `SELECT ${R.requestID} FROM ${RT}
             WHERE ${R.clientID} = ? AND ${R.serviceAddressID} = ? AND ${R.status} IN (${active.map(() => '?').join(', ')})
             ORDER BY ${R.requestID} DESC LIMIT 1`,
            [id, addressID, ...active]);
        return rows[0]?.[R.requestID] ?? null;
    }

    /** The owning client changes the request's dates, budget or notes while it is open (no accepted quote).
     * @param {Object} changes any of preferredStartDate, preferredEndDate ('' or null clears it), proposedBudget, notes
     * @returns {Promise<{ok: true, request: Object} | {ok: false, status: number, errors: string[]}>} */
    async updateRequestDetails(requestID, clientID, changes = {})
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;

        const access = await this.#checkOwnerCanChange(requestID, clientID);
        if (!access.ok) return access;

        const has = (column) => changes && Object.prototype.hasOwnProperty.call(changes, column);
        const updates = {};
        const errors = [];

        if (has(R.preferredStartDate))
        {
            const start = ProjectRequestService.#toSqlDate(changes[R.preferredStartDate]);
            if (!start) errors.push('Enter a valid preferred start date.'); else updates[R.preferredStartDate] = start;
        }
        if (has(R.preferredEndDate))
        {
            const raw = changes[R.preferredEndDate];
            const end = raw === null || raw === '' ? null : ProjectRequestService.#toSqlDate(raw);
            if (end === undefined) errors.push('The preferred end date is not a valid date.'); else updates[R.preferredEndDate] = end;
        }
        if (has(R.proposedBudget))
        {
            const budget = this.#transformersFlooringRequestMap.get(R.proposedBudget)(changes[R.proposedBudget]);
            if (budget === undefined) errors.push('Enter a budget greater than $0.'); else updates[R.proposedBudget] = budget;
        }
        if (has(R.notes))
        {
            const notes = this.#transformersFlooringRequestMap.get(R.notes)(changes[R.notes] ?? null);
            if (notes === undefined) errors.push('Notes must be text.'); else updates[R.notes] = notes;
        }

        if (errors.length) return { ok: false, status: 400, errors };
        if (Object.keys(updates).length === 0) return { ok: false, status: 400, errors: [ 'Nothing to update.' ] };

        // Compare the dates the request will end up with (an unchanged one comes from the current row)
        const current = access.request;
        const finalStart = updates[R.preferredStartDate] ?? ProjectRequestService.#dateText(current[R.preferredStartDate]);
        const finalEnd = has(R.preferredEndDate) ? updates[R.preferredEndDate] : ProjectRequestService.#dateText(current[R.preferredEndDate]);
        if (finalStart && finalEnd && finalEnd < finalStart)
        { return { ok: false, status: 400, errors: [ 'The preferred end date cannot be before the start date.' ] }; }

        const columns = Object.keys(updates);
        await this.runQuery(
            `UPDATE ${RT} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE ${R.requestID} = ?`,
            [...columns.map((c) => updates[c]), access.request[R.requestID]]);

        const [request] = await this.getFlooringRequest(access.request[R.requestID]);
        return { ok: true, request };
    }

    /** The owning client cancels their request while it is open (no accepted quote). */
    async cancelRequest(requestID, clientID)
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;

        const access = await this.#checkOwnerCanChange(requestID, clientID);
        if (!access.ok) return access;

        await this.#closeRequestWith(access.request[R.requestID], `UPDATE ${RT} SET ${R.status} = 'cancelled' WHERE ${R.requestID} = ?`, [access.request[R.requestID]]);
        const [request] = await this.getFlooringRequest(access.request[R.requestID]);
        return { ok: true, request };
    }

    /** Anna rejects an open request (no accepted quote) with a reason. The schema's chk_request_rejection requires the reason. */
    async rejectRequest(requestID, reason)
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;

        const info = await this.getRequestAccessInfo(requestID);
        if (!info) return { ok: false, status: 404, errors: [ 'Flooring request not found.' ] };
        if (!info.roomsCanChange)
        { return { ok: false, status: 409, errors: [ `This request is ${info[R.status]}${info.hasAcceptedQuote ? ' with an accepted quote' : ''}, so it can no longer be rejected.` ] }; }

        const cleanReason = this.#transformersFlooringRequestMap.get(R.rejectionReason)(reason ?? null);
        if (!cleanReason) return { ok: false, status: 400, errors: [ 'Enter a reason for the rejection.' ] };

        await this.#closeRequestWith(info[R.requestID], `UPDATE ${RT} SET ${R.status} = 'rejected', ${R.rejectionReason} = ? WHERE ${R.requestID} = ?`, [cleanReason, info[R.requestID]]);
        const [request] = await this.getFlooringRequest(info[R.requestID]);
        return { ok: true, request };
    }

    /** Closes a request (cancel or reject) and, in the same transaction, cancels any quote the client could still answer. */
    async #closeRequestWith(requestID, requestUpdateSql, requestUpdateParams)
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        await this.runQuery('BEGIN;');
        try
        {
            await this.runQuery(`UPDATE ${QT} SET ${Q.status} = 'cancelled' WHERE ${Q.requestID} = ? AND ${Q.status} IN ('pending', 'countered')`, [requestID]);
            await this.runQuery(requestUpdateSql, requestUpdateParams);
            await this.runQuery('COMMIT;');
        }
        catch (err)
        {
            try { await this.runQuery('ROLLBACK;'); } catch (rollbackErr) { console.error('ROLLBACK failed:', rollbackErr); }
            throw err;
        }
    }

    /** Shared check for client changes: the request exists, belongs to this client, and is open with no accepted quote.
     * Returns { ok: true, request: row } or a failed result. A request of another client reads as not found. */
    async #checkOwnerCanChange(requestID, clientID)
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC;
        const cleanClientID = sanitizeInteger(clientID, true);
        const info = await this.getRequestAccessInfo(requestID);
        if (!info || typeof cleanClientID !== 'number' || Number(info[R.clientID]) !== cleanClientID)
        { return { ok: false, status: 404, errors: [ 'Flooring request not found.' ] }; }
        if (!info.roomsCanChange)
        { return { ok: false, status: 409, errors: [ `This request is ${info[R.status]}${info.hasAcceptedQuote ? ' with an accepted quote' : ''}, so it can no longer be changed.` ] }; }

        const [request] = await this.getFlooringRequest(info[R.requestID]);
        return { ok: true, request };
    }

    /** A DATE column from MySQL (a Date at local midnight, or text) as 'YYYY-MM-DD', or null. */
    static #dateText(val)
    {
        if (val === null || val === undefined || val === '') return null;
        if (val instanceof Date)
        {
            const pad = (n) => String(n).padStart(2, '0');
            return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}`;
        }
        return String(val).slice(0, 10);
    }

    /** Creates a flooring request for one client inside a transaction without inserting rooms (rooms and flooring products are managed on the project details view).
     * @param {number} clientID from the session (never from the form)
     * @param {Object} form { addressID } or { address: { street, city, state, postalCode } },
     *   preferredStartDate, preferredEndDate (optional), proposedBudget, notes (optional)
     * @returns {Promise<{ok: true, requestID: number} | {ok: false, status: number, errors: string[]}>}
     */
    async createFlooringRequest(clientID, form = {}) 
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;
        const errors = [];

        const cleanClientID = sanitizeInteger(clientID, true);
        if (typeof cleanClientID !== "number") 
        { return { ok: false, status: 401, errors: ["You must be signed in as a client."] }; }

        // 1. Request fields
        const startDate = ProjectRequestService.#toSqlDate(form[R.preferredStartDate]);
        const endDate = form[R.preferredEndDate] === undefined || form[R.preferredEndDate] === null || form[R.preferredEndDate] === "" ? null: ProjectRequestService.#toSqlDate(form[R.preferredEndDate]);
        const budget = this.#transformersFlooringRequestMap.get(R.proposedBudget)(form[R.proposedBudget]);
        const notes = form[R.notes] === undefined ? null: this.#transformersFlooringRequestMap.get(R.notes)(form[R.notes]);

        if (!startDate) { errors.push(form[R.preferredStartDate] ? "The preferred start date is not a valid date.": "Enter a preferred start date."); }
        if (endDate === undefined) errors.push("The preferred end date is not a valid date.");
        if (startDate && endDate && endDate < startDate) { errors.push("The preferred end date cannot be before the start date."); }
        if (budget === undefined) errors.push("Enter a budget greater than $0.");
        if (notes === undefined) errors.push("Notes must be text.");

        // 2. Address: an existing one the client may use, or a typed-in one (checked now, saved in the transaction)
        const clientSRV = DbService.getInstance().getClientSRV();
        const hasExistingAddress = form.addressID !== undefined && form.addressID !== null && form.addressID !== "";
        let addressID = null;

        if (hasExistingAddress) 
        {
            addressID = sanitizeInteger(form.addressID, true);
            if (typeof addressID !== "number" || !(await clientSRV.canClientAccessAddress(addressID, cleanClientID))) 
            { errors.push("Choose one of your own addresses, or enter a new one."); }
        } 
        else if (!form.address || typeof form.address !== "object") 
        { errors.push("Choose a service address or enter a new one."); }

        if (errors.length) return { ok: false, status: 400, errors };

        // 3. Limits on open requests (an address shared by two clients counts both clients' requests)
        const openStatuses = ProjectRequestService.OPEN_REQUEST_STATUSES;
        const statusList = openStatuses.map(() => "?").join(", ");
        const [clientCount] = await this.runQuery(
            `SELECT COUNT(*) AS openCount FROM ${RT} WHERE ${R.clientID} = ? AND ${R.status} IN (${statusList})`,
            [cleanClientID, ...openStatuses]
        );

        if (clientCount.openCount >= ProjectRequestService.MAX_OPEN_REQUESTS_PER_CLIENT) 
        { return { ok: false, status: 409, errors: [ `You already have ${clientCount.openCount} open requests. Wait for some to finish, or cancel one first.` ] }; }

        // 4. Save request (and new address if needed) inside a transaction
        let inTransaction = false;
        try {
            await this.runQuery("BEGIN;");
            inTransaction = true;

            if (!hasExistingAddress) 
            {
                const a = form.address;
                addressID = await clientSRV.findOrCreateAddress(a.street, a.city, a.state, a.postalCode);
                if (!addressID) 
                {
                    await this.runQuery("ROLLBACK;");
                    inTransaction = false;
                    return { ok: false, status: 400, errors: [ "Check the address: street, city, a 2-letter US state and a postal code are required." ] };
                }
            }

            const [addressCount] = await this.runQuery(
                `SELECT COUNT(*) AS openCount FROM ${RT} WHERE ${R.serviceAddressID} = ? AND ${R.status} IN (${statusList})`,
                [addressID, ...openStatuses]
            );

            if (addressCount.openCount >= ProjectRequestService.MAX_OPEN_REQUESTS_PER_ADDRESS) {
                await this.runQuery("ROLLBACK;");
                inTransaction = false;
                return {
                    ok: false,
                    status: 409,
                    errors: [`This address already has ${addressCount.openCount} open requests.`]
                };
            }

            const requestResult = await this.runQuery(
                `INSERT INTO ${RT} (${R.clientID}, ${R.serviceAddressID}, ${R.preferredStartDate}, ${R.preferredEndDate}, ${R.proposedBudget}, ${R.notes})
                VALUES (?, ?, ?, ?, ?, ?)`,
                [cleanClientID, addressID, startDate, endDate, budget, notes]
            );

            const requestID = requestResult.insertId;

            await this.runQuery("COMMIT;"); inTransaction = false;

            return { ok: true, requestID };
        } 
        catch (err)
        {
            if (inTransaction) 
            {
                try { await this.runQuery("ROLLBACK;"); } 
                catch (rollbackErr) { console.error("ROLLBACK failed:", rollbackErr); }
            }
            throw err;
        }
    }

    // #endregion CREATE A REQUEST

    // #endregion

    // #region ROOM/AREA TABLE
    static ROOMAREA_SRV_TN = ROOMAREA_TN;
    static ROOMAREA_SRV_TC = ROOMAREA_TC;
    static ALLOWED_ROOMAREA_COLUMNS_SET = new Set(Object.values(this.ROOMAREA_SRV_TC));
    static ALLOWED_ROOMAREA_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_ROOMAREA_COLUMNS_SET);
        // Composite primary key (requestID, roomName) should not be updated directly in place
        updateSet.delete(this.ROOMAREA_SRV_TC.requestID);
        // updateSet.delete(this.ROOMAREA_SRV_TC.roomName);
        return updateSet;
    })();

    static ROOMAREA_SRV_STR_LIMITS = Object.freeze({
        [this.ROOMAREA_SRV_TC.roomName]: 50,
        [this.ROOMAREA_SRV_TC.currentFlooringType]: 50,
        [this.ROOMAREA_SRV_TC.desiredCategoryName]: 50,
        [this.ROOMAREA_SRV_TC.patternName]: 50
    });

    // #region HELPER UPDATE FUNCS
    #transformersRoomAreaMap = new Map([
        [ProjectRequestService.ROOMAREA_SRV_TC.squareFootage, (val) => this.#transformPositiveSquareFootage(val)],
        [ProjectRequestService.ROOMAREA_SRV_TC.currentFlooringType, (val) => this.#transformNullableRoomText(val, ProjectRequestService.ROOMAREA_SRV_STR_LIMITS.currentFlooringType)],
        [ProjectRequestService.ROOMAREA_SRV_TC.removalRequired, (val) => this.#transformRemovalRequired(val)],
        [ProjectRequestService.ROOMAREA_SRV_TC.desiredProductID, (val) => this.#transformNullableRoomID(val)],
        [ProjectRequestService.ROOMAREA_SRV_TC.desiredCategoryName, (val) => this.#transformNullableRoomText(val, ProjectRequestService.ROOMAREA_SRV_STR_LIMITS.desiredCategoryName)],
        [ProjectRequestService.ROOMAREA_SRV_TC.patternName, (val) => this.#transformNullableRoomText(val, ProjectRequestService.ROOMAREA_SRV_STR_LIMITS.patternName)]
    ]);
    /** Special update considerations:
     * MySQL enforces (desiredProductID IS NULL) <> (desiredCategoryName IS NULL). 
     * Allowing null on both desiredProductID and desiredCategoryName lets you switch from a product to a category (or vice versa) in an update payload while letting MySQL validate the resulting row state.
     */

    #transformPositiveSquareFootage(val) {
        const sanitized = sanitizeDecimal(val, true);
        if (typeof sanitized !== 'number' || !Number.isFinite(sanitized)) 
        { return undefined; }

        return sanitized > 0 ? sanitized: undefined;
    }

    #transformNullableRoomText(val, limit) {
        if (val === null) return null;
        val = sanitizeString(val, limit);

        if (typeof val !== 'string') return undefined;
        return val.length > 0 ? val: null;
    }

    #transformNullableRoomID(val) {
        if (val === null) return null;
        return sanitizeInteger(val, true);
    }

    #transformRemovalRequired(val) {
        if (typeof val === 'boolean') return val;
        
        if (typeof val === 'number') 
        {
            if (val === 1) return true;
            if (val === 0) return false;
            return undefined;
        }

        if (typeof val === 'string') {
            const cleaned = sanitizeString(val, 10);
            if (typeof cleaned !== 'string') return undefined;

            const normalized = cleaned.trim().toLowerCase();
            if (normalized === 'true' || normalized === '1') return true;
            if (normalized === 'false' || normalized === '0') return false;
        }

        return undefined;
    }

    // #endregion HELPER UPDATE FUNCS

    // #region ROOM FLOORING CHOICE (FlooringProducts.html client mode)
    // A room's flooring can only change while its request is still open and has no accepted quote
    static ROOM_EDITABLE_REQUEST_STATUSES = new Set([ 'submitted', 'negotiating' ]);

    /** The room plus what the server needs to decide whether this client may change it.
     * @returns {Promise<Object|null>} the RoomArea columns plus clientID, requestStatus and hasAcceptedQuote, or null if not found
     */
    async getRoomWithRequest(requestID, roomName)
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;

        const id = sanitizeInteger(requestID, true);
        if (typeof id !== 'number' || typeof roomName !== 'string' || !roomName.trim()) return null;

        const sql = `SELECT ra.*, r.${R.clientID}, r.${R.status} AS requestStatus, 
            EXISTS (SELECT 1 FROM ${QT} q WHERE q.${Q.requestID} = r.${R.requestID} AND q.${Q.status} = 'accepted') AS hasAcceptedQuote
            FROM ${RAT} ra
            JOIN ${RT} r ON r.${R.requestID} = ra.${RA.requestID}
            WHERE ra.${RA.requestID} = ? AND ra.${RA.roomName} = ?
            LIMIT 1`

        const rows = await this.runQuery(sql, [id, roomName.trim()]);

        if (!rows[0]) return null;
        const room = rows[0];
        room.hasAcceptedQuote = Boolean(room.hasAcceptedQuote);
        room.canChangeFlooring = !room.hasAcceptedQuote && ProjectRequestService.ROOM_EDITABLE_REQUEST_STATUSES.has(room.requestStatus);
        return room;
    }

    // #region ROOMS & PHOTOS SECTION (FlooringProjectDetails.html)

    /** Who owns a request and whether its rooms and photos can still change.
     * @returns {Promise<{requestID: number, clientID: number, status: string, hasAcceptedQuote: boolean, roomsCanChange: boolean} | null>}
     * null when the request doesn't exist. The server still checks the viewer's role and ownership. */
    async getRequestAccessInfo(requestID)
    {
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;

        const id = sanitizeInteger(requestID, true);
        if (typeof id !== 'number') return null;

        const rows = await this.runQuery(`
            SELECT r.${R.requestID}, r.${R.clientID}, r.${R.status},
                   EXISTS (SELECT 1 FROM ${QT} q WHERE q.${Q.requestID} = r.${R.requestID} AND q.${Q.status} = 'accepted') AS hasAcceptedQuote
            FROM ${RT} r
            WHERE r.${R.requestID} = ?
            LIMIT 1`, [id]);
        if (!rows[0]) return null;

        const info = rows[0];
        info.hasAcceptedQuote = Boolean(info.hasAcceptedQuote);
        info.roomsCanChange = !info.hasAcceptedQuote && ProjectRequestService.ROOM_EDITABLE_REQUEST_STATUSES.has(info[R.status]);
        return info;
    }

    /** All rooms of a request, ordered by name, with the chosen product's name and category (if a product was chosen).
     * Frontend here will have this array in its state. */
    async getRoomsWithRequest(requestID)
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;
        const P = FLOORING_PRODUCT_TC; const PT = FLOORING_PRODUCT_TN;

        const id = sanitizeInteger(requestID, true);
        if (typeof id !== 'number') return [];

        return this.runQuery(`
            SELECT ra.*, p.${P.productName} AS desiredProductName, p.${P.categoryName} AS desiredProductCategory
            FROM ${RAT} ra
            LEFT JOIN ${PT} p ON p.${P.productID} = ra.${RA.desiredProductID}
            WHERE ra.${RA.requestID} = ?
            ORDER BY ra.${RA.roomName} ASC`, [id]);
    }

    /** All photos of a request, oldest first. */
    async getPhotosForRequest(requestID)
    {
        const PH = ProjectRequestService.PHOTO_SRV_TC; const PHT = ProjectRequestService.PHOTO_SRV_TN;

        const id = sanitizeInteger(requestID, true);
        if (typeof id !== 'number') return [];

        return this.runQuery(`SELECT ${PH.photoID}, ${PH.requestID}, ${PH.filePath} FROM ${PHT} WHERE ${PH.requestID} = ? ORDER BY ${PH.photoID} ASC`, [id]);
    }

    /** One room of a request, or null. */
    async getRoom(requestID, roomName)
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;
        if (typeof roomName !== 'string' || !roomName.trim()) return null;

        const rows = await this.runQuery(`SELECT * FROM ${RAT} WHERE ${RA.requestID} = ? AND ${RA.roomName} = ? LIMIT 1`, [requestID, roomName.trim()]);
        return rows[0] ?? null;
    }

    /** Turns a database error from a room change into a readable message, or null if it isn't one we expect. */
    static #roomDbErrorMessage(err, roomName)
    {
        const message = String(err?.message ?? '');
        if (/duplicate/i.test(message)) return `This request already has a room named "${roomName}". Give each room a different name.`;
        if (/foreign key/i.test(message)) return 'The chosen product, category or pattern does not exist.';
        return null;
    }

    /** Adds one room to a request. The server has already checked that the client owns the request and that it is open.
     * @returns {Promise<{ok: true, room: Object} | {ok: false, status: number, errors: string[]}>} */
    async addRoom(requestID, rawRoom = {})
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;

        const { room, error } = this.#prepareRoom(rawRoom, 0);
        if (error) return { ok: false, status: 400, errors: [error.replace(/^Room 1: /, '')] };

        try
        {
            const columns = [RA.requestID, RA.roomName, RA.squareFootage, RA.currentFlooringType, RA.removalRequired, RA.desiredProductID, RA.desiredCategoryName, RA.patternName];
            await this.runQuery(`INSERT INTO ${RAT} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
                [requestID, room.roomName, room.squareFootage, room.currentFlooringType, room.removalRequired, room.desiredProductID, room.desiredCategoryName, room.patternName]);
            return { ok: true, room: await this.getRoom(requestID, room.roomName) };
        }
        catch (err)
        {
            const message = ProjectRequestService.#roomDbErrorMessage(err, room.roomName);
            if (message) return { ok: false, status: 400, errors: [message] };
            throw err;
        }
    }

    /** Changes a room. Only the fields sent change; send roomName to rename it.
     * Choosing a product clears the category and choosing a category clears the product (the schema allows only one).
     * @returns {Promise<{ok: true, room: Object} | {ok: false, status: number, errors: string[]}>} */
    async updateRoom(requestID, currentRoomName, changes = {})
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;

        const existing = await this.getRoom(requestID, currentRoomName);
        if (!existing) return { ok: false, status: 404, errors: ['Room not found.'] };

        // Start from the saved room, then apply only the fields that were sent
        const merged = { ...existing, [RA.removalRequired]: Boolean(existing[RA.removalRequired]) };
        const editable = [RA.roomName, RA.squareFootage, RA.currentFlooringType, RA.removalRequired, RA.patternName];
        for (const column of editable) { if (changes[column] !== undefined) merged[column] = changes[column]; }

        const sentProduct = changes[RA.desiredProductID] !== undefined && changes[RA.desiredProductID] !== null && changes[RA.desiredProductID] !== '';
        const sentCategory = changes[RA.desiredCategoryName] !== undefined && changes[RA.desiredCategoryName] !== null && changes[RA.desiredCategoryName] !== '';
        if (sentProduct || sentCategory)
        {
            merged[RA.desiredProductID] = sentProduct ? changes[RA.desiredProductID] : null;
            merged[RA.desiredCategoryName] = sentCategory ? changes[RA.desiredCategoryName] : null;
        }

        const { room, error } = this.#prepareRoom(merged, 0);
        if (error) return { ok: false, status: 400, errors: [error.replace(/^Room 1: /, '')] };

        try
        {
            await this.runQuery(`
                UPDATE ${RAT}
                SET ${RA.roomName} = ?, ${RA.squareFootage} = ?, ${RA.currentFlooringType} = ?, ${RA.removalRequired} = ?,
                    ${RA.desiredProductID} = ?, ${RA.desiredCategoryName} = ?, ${RA.patternName} = ?
                WHERE ${RA.requestID} = ? AND ${RA.roomName} = ?`,
                [room.roomName, room.squareFootage, room.currentFlooringType, room.removalRequired,
                 room.desiredProductID, room.desiredCategoryName, room.patternName, requestID, existing[RA.roomName]]);
            return { ok: true, room: await this.getRoom(requestID, room.roomName) };
        }
        catch (err)
        {
            const message = ProjectRequestService.#roomDbErrorMessage(err, room.roomName);
            if (message) return { ok: false, status: 400, errors: [message] };
            throw err;
        }
    }

    /** Deletes a room, unless it is the request's only room (a request needs at least one).
     * @returns {Promise<{ok: true} | {ok: false, status: number, errors: string[]}>} */
    async deleteRoom(requestID, roomName)
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;

        const existing = await this.getRoom(requestID, roomName);
        if (!existing) return { ok: false, status: 404, errors: ['Room not found.'] };

        const [count] = await this.runQuery(`SELECT COUNT(*) AS roomCount FROM ${RAT} WHERE ${RA.requestID} = ?`, [requestID]);
        if (count.roomCount <= 1) return { ok: false, status: 409, errors: ['A request needs at least one room. Add another room before deleting this one.'] };

        await this.runQuery(`DELETE FROM ${RAT} WHERE ${RA.requestID} = ? AND ${RA.roomName} = ?`, [requestID, existing[RA.roomName]]);
        return { ok: true };
    }

    static MAX_PHOTOS_PER_REQUEST = 5; // also enforced by the trg_photo_limit trigger

    /** One photo, or null. */
    async getPhoto(photoID)
    {
        const PH = ProjectRequestService.PHOTO_SRV_TC; const PHT = ProjectRequestService.PHOTO_SRV_TN;
        const id = sanitizeInteger(photoID, true);
        if (typeof id !== 'number') return null;

        const rows = await this.runQuery(`SELECT ${PH.photoID}, ${PH.requestID}, ${PH.filePath} FROM ${PHT} WHERE ${PH.photoID} = ? LIMIT 1`, [id]);
        return rows[0] ?? null;
    }

    /** How many photos a request has. */
    async countPhotos(requestID)
    {
        const PH = ProjectRequestService.PHOTO_SRV_TC; const PHT = ProjectRequestService.PHOTO_SRV_TN;
        const [row] = await this.runQuery(`SELECT COUNT(*) AS photoCount FROM ${PHT} WHERE ${PH.requestID} = ?`, [requestID]);
        return Number(row.photoCount);
    }

    /** Saves the path of an uploaded photo. The file itself is already in the assets folder.
     * @returns {Promise<{ok: true, photo: Object} | {ok: false, status: number, errors: string[]}>} */
    async addPhoto(requestID, filePath)
    {
        const PH = ProjectRequestService.PHOTO_SRV_TC; const PHT = ProjectRequestService.PHOTO_SRV_TN;
        const cleanPath = this.#transformersPhotoMap.get(PH.filePath)(filePath);
        if (!cleanPath) return { ok: false, status: 400, errors: ['The photo has no file path.'] };

        try
        {
            const result = await this.runQuery(`INSERT INTO ${PHT} (${PH.requestID}, ${PH.filePath}) VALUES (?, ?)`, [requestID, cleanPath]);
            return { ok: true, photo: await this.getPhoto(result.insertId) };
        }
        catch (err)
        {
            // The trigger refuses a 6th photo (in case two uploads arrive at the same moment)
            if (/at most 5 photos/i.test(String(err?.message)))
            { return { ok: false, status: 409, errors: [`A request can have at most ${ProjectRequestService.MAX_PHOTOS_PER_REQUEST} photos.`] }; }
            throw err;
        }
    }

    /** Deletes a photo's row. The server deletes the file.
     * @returns {Promise<{ok: true, filePath: string} | {ok: false, status: number, errors: string[]}>} */
    async deletePhoto(photoID)
    {
        const PH = ProjectRequestService.PHOTO_SRV_TC; const PHT = ProjectRequestService.PHOTO_SRV_TN;
        const photo = await this.getPhoto(photoID);
        if (!photo) return { ok: false, status: 404, errors: ['Photo not found.'] };

        await this.runQuery(`DELETE FROM ${PHT} WHERE ${PH.photoID} = ?`, [photo[PH.photoID]]);
        return { ok: true, filePath: photo[PH.filePath] };
    }

    // #endregion ROOMS & PHOTOS SECTION

    /** Sets the room's desired product (clearing the category) or desired category (clearing the product);
     * the schema's CHECK allows exactly one of the two. */
    async setRoomDesiredFlooring(requestID, roomName, { productID = null, categoryName = null } = {})
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;
        const result = await this.runQuery(
            `UPDATE ${RAT} SET ${RA.desiredProductID} = ?, ${RA.desiredCategoryName} = ? WHERE ${RA.requestID} = ? AND ${RA.roomName} = ?`,
            [productID, productID === null ? categoryName : null, requestID, roomName]);
        return result.affectedRows === 1;
    }

    // #endregion

    // #endregion

    // #region PHOTO TABLE
    static PHOTO_SRV_TN = PHOTO_TN;
    static PHOTO_SRV_TC = PHOTO_TC;
    static ALLOWED_PHOTO_COLUMNS_SET = new Set(Object.values(this.PHOTO_SRV_TC));
    static ALLOWED_PHOTO_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_PHOTO_COLUMNS_SET);
        updateSet.delete(this.PHOTO_SRV_TC.photoID);
        return updateSet;
    })();

    // Helper strictly for pagination on SELECT queries
    returnOffsetSTMT_Photo(page = 1, sortColumn = ProjectRequestService.PHOTO_SRV_TC.photoID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }

    // #region HELPER UPDATE FUNCS
    #transformersPhotoMap = new Map([
        // FK: validate positive integer ID; guard separately if immutable after creation
        [this.constructor.PHOTO_SRV_TC.requestID, (val) => sanitizeInteger(val, true)],
        [this.constructor.PHOTO_SRV_TC.filePath, (val) => this.#transformPhotoFilePath(val)]
    ]);
    
    #transformPhotoFilePath(val) {
        if (typeof val !== 'string') return undefined;
        
        const trimmed = val.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }

    // #endregion HELPER UPDATE FUNCS

    // #endregion
}
