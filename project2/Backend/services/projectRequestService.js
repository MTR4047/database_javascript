import { fixPage, FLOORING_REQUEST_TC, FLOORING_REQUEST_TN, PHOTO_TC, PHOTO_TN, ROOMAREA_TC, ROOMAREA_TN, sanitizeDateValue, sanitizeInteger, sanitizeString } from "../../Public/constants.js";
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

        const displayStatusExpr = `
            CASE
                WHEN o.${ORDER_TC.status} = 'completed' AND b.${BILL_TC.status} = 'paid' THEN 'Completed'
                WHEN b.${BILL_TC.billID} IS NOT NULL AND b.${BILL_TC.status} = 'superseded' THEN 'Billed [Superseded]'
                WHEN b.${BILL_TC.billID} IS NOT NULL THEN 'Billed'
                WHEN o.${ORDER_TC.orderID} IS NOT NULL THEN CONCAT('In Order [', UPPER(LEFT(o.${ORDER_TC.status}, 1)), SUBSTRING(o.${ORDER_TC.status}, 2), ']')
                WHEN q.${QUOTE_TC.status} = 'negotiating' THEN 'Under Negotiation'
                WHEN q.${QUOTE_TC.quoteID} IS NOT NULL THEN 'Quote Ready'
                ELSE 'Pending Review'
            END
        `;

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
                    CONCAT_WS(' ', a.${ADDRESS_TC.state}, a.${ADDRESS_TC.zipCode})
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
            LEFT JOIN ${QUOTE_TN} q ON q.${QUOTE_TC.requestID} = r.${REQUEST_TC.requestID}
            LEFT JOIN ${ORDER_TN} o ON o.${ORDER_TC.quoteID} = q.${QUOTE_TC.quoteID}
            LEFT JOIN ${BILL_TN} b ON b.${ORDER_TC.orderID} = o.${ORDER_TC.orderID}
            WHERE ${whereClauses.join(" AND ")}
            ORDER BY r.${REQUEST_TC.serviceAddressID} ASC, r.${REQUEST_TC.requestID} DESC
            LIMIT ? OFFSET ?;
        `;

        return this.runQuery(sql, queryParams);
    }

    async getFlooringRequest(requestID)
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

        const queryParams = [cleanRequestID];
        const sql = `SELECT * FROM ${REQUEST_TN} r WHERE ${REQUEST_TC.requestID} = ?`

        return this.runQuery(sql, queryParams)
    }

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

    // Frontend here will have this array in its state
    async getRoomsWithRequest(requestID)
    {
        const RA = ProjectRequestService.ROOMAREA_SRV_TC; const RAT = ProjectRequestService.ROOMAREA_SRV_TN;
        const R = ProjectRequestService.FLOORING_REQUEST_SRV_TC; const RT = ProjectRequestService.FLOORING_REQUEST_SRV_TN;

        const id = sanitizeInteger(requestID, true);
        const sql = `SELECT ra.* FROM ${RAT} RA, ${RT} R WHERE RA.${RA.requestID} = R.${R.requestID} AND R.${R.requestID} = ?;`;
        const rooms = await this.runQuery(sql, [id]);

        return rooms;
    }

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
