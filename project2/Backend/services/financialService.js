import { BILL_ITEM_TC, BILL_ITEM_TN, BILL_TC, BILL_TN, fixBatch, fixPage, INSTALLATION_ORDER_TC, INSTALLATION_ORDER_TN, NEGOTIATION_TC, NEGOTIATION_TN, ORDER_MATERIAL_USAGE_TC, ORDER_MATERIAL_USAGE_TN, PAYMENT_TC, PAYMENT_TN, QUOTE_ITEM_TC, QUOTE_ITEM_TN, QUOTE_TC, QUOTE_TN, quoteBillBatchLimit, quoteBillBatchQuantity, sanitizeDateValue, sanitizeDecimal, sanitizeInteger, sanitizeString } from "../../Public/constants.js";
import { ROLES } from "../../Public/sessionMGMT.js";
import { DbService, getTransformFn } from "../db.js";

/** Handles billing, order, quote, and negotiation services as they are interconnected. */
export default class FinancialService 
{
    #connection;
    constructor(connection) { this.#connection = connection; }
    getInstance(connection) { this.#connection = connection; return this; }
    updateConnection(connection) { this.#connection = connection; }
    runQuery(sql, params = []) { return DbService.runQuery(sql, params, this.#connection); }

    // #region QUOTE & QUOTE ITEM TABLES
    static QUOTE_SRV_TN = QUOTE_TN; 
    static QUOTE_SRV_TC = QUOTE_TC; 
    static ALLOWED_QUOTES_COLUMNS_SET = new Set(Object.values(this.QUOTE_SRV_TC));
    static ALLOWED_QUOTES_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_QUOTES_COLUMNS_SET);
        updateSet.delete(this.QUOTE_SRV_TC.quoteID);
        updateSet.delete(this.QUOTE_SRV_TC.requestID);
        return updateSet;
    })();

    static QUOTE_ITEM_SRV_TN = QUOTE_ITEM_TN;
    static QUOTE_ITEM_SRV_TC = QUOTE_ITEM_TC;
    static ALLOWED_QUOTE_ITEMS_COLUMNS_SET = new Set(Object.values(this.QUOTE_ITEM_SRV_TC));
    static ALLOWED_QUOTE_ITEMS_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_QUOTE_ITEMS_COLUMNS_SET);
        // Composite key (quoteID, lineNumber) and STORED generated columns are not directly updatable
        updateSet.delete(this.QUOTE_ITEM_SRV_TC.quoteID);
        updateSet.delete(this.QUOTE_ITEM_SRV_TC.lineNumber);
        updateSet.delete(this.QUOTE_ITEM_SRV_TC.quantity);
        updateSet.delete(this.QUOTE_ITEM_SRV_TC.lineTotal);
        return updateSet;
    })();

    // Helper strictly for pagination on SELECT queries
    returnOffsetSTMT_Quote(page = 1, sortColumn = FinancialService.QUOTE_SRV_TC.quoteID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }
    returnOffsetSTMT_QuoteItem(page = 1, sortColumn = FinancialService.QUOTE_ITEM_SRV_TC.quoteID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }

    // #region TYPE DEFS
    /**
     * @typedef {Object} QuoteRecord
     * @property {number} quoteID
     * @property {number} requestID
     * @property {string} status
     */

    /**
     * @typedef {Object} QuoteItemRecord
     * @property {number} quoteItemID
     * @property {number} quoteID
     * @property {number} lineNumber
     */

    /**
     * @typedef {Object} InstallationOrderRecord
     * @property {number} orderID
     * @property {number} quoteID
     * @property {string} status
     */

    /**
     * @typedef {Object} NegotiationRecord
     * @property {number} negotiationID
     * @property {number|null} quoteID
     * @property {number|null} billID
     * @property {string} sender
     * @property {string|Date} createdAt
     */

    /**
     * @typedef {Object} QuoteSectionFlags
     * @property {boolean} [overview=true]
     * @property {boolean} [items=true]
     * @property {boolean} [installationOrder=true]
     * @property {boolean} [negotiations=false]
     */

    /**
     * @typedef {Object} QuoteDetailsBundle
     * @property {QuoteRecord|null} quote
     * @property {QuoteItemRecord[]} items
     * @property {InstallationOrderRecord|null} installationOrder
     * @property {NegotiationRecord[]} negotiations
     */

    // #endregion

    // #region HELPER UPDATE FUNCS
    #transformersQuotesMap = new Map([
        // FK: typically validated/passed through or guarded separately if immutable
        [FinancialService.QUOTE_SRV_TC.requestID, (val) => sanitizeInteger(val, true)],
        [FinancialService.QUOTE_SRV_TC.createdAt, (val) => sanitizeDateValue(val)],
        [FinancialService.QUOTE_SRV_TC.acceptedAt, (val) => this.#transformNullableDate(val)],
        [FinancialService.QUOTE_SRV_TC.proposedStartDate, (val) => sanitizeDateValue(val)],
        [FinancialService.QUOTE_SRV_TC.proposedEndDate, (val) => this.#transformNullableDate(val)],
        [FinancialService.QUOTE_SRV_TC.note, (val) => this.#transformNote(val)],
        [FinancialService.QUOTE_SRV_TC.status, (val) => this.#transformQuoteStatus(val)]
    ]);

    #transformNullableDate(val) {
        if (val === null) return null;
        return sanitizeDateValue(val);
    }

    #transformNote(val) 
    {
        if (val === null) return null; // Note is nullable
        if (typeof val !== 'string') return undefined;
        
        const trimmed = val.trim();
        return trimmed.length > 0 ? trimmed: null;
    }

    static quoteStatuses = new Set([ 'pending', 'countered', 'accepted', 'rejected', 'cancelled', 'superseded']);
    #transformQuoteStatus(val) {
        // Normalize and validate against allowed quote statuses 
        val = sanitizeString(val);
        if (typeof val !== 'string') { return undefined; }

        const status = normalized.trim().toLowerCase();
        return FinancialService.quoteStatuses.has(status) ? status: undefined;
    }

    #transformersQuoteItemsMap = new Map([
        // Nullable FK: material items require productID per chk_qitem_product; non-material items may pass null
        [FinancialService.QUOTE_ITEM_SRV_TC.productID, (val) => this.#transformNullableID(val)],
        [FinancialService.QUOTE_ITEM_SRV_TC.lineNumber, (val) => sanitizeInteger(val, true)],
        [FinancialService.QUOTE_ITEM_SRV_TC.itemType, (val) => this.#transformItemType(val)],
        [FinancialService.QUOTE_ITEM_SRV_TC.description, (val) => this.#transformQuoteItemDescription(val)],
        [FinancialService.QUOTE_ITEM_SRV_TC.baseQuantity, (val) => sanitizeDecimal(val, true)],        
        [FinancialService.QUOTE_ITEM_SRV_TC.unitPrice, (val) => sanitizeDecimal(val, false)],
        [FinancialService.QUOTE_ITEM_SRV_TC.wastePct, (val) => this.#transformWastePct(val)]
    ]);

    static quoteItemTypes = new Set(['material', 'removal', 'labor', 'underlayment', 'trim', 'stairs', 'delivery', 'charge', 'discount']);
    #transformItemType(val) 
    {
        val = sanitizeString(val);
        if (typeof val !== 'string') return undefined;

        const itemType = val.trim().toLowerCase();
        return FinancialService.quoteItemTypes.has(itemType) ? itemType : undefined;
    }

    #transformQuoteItemDescription(val)
    {
        if (typeof val !== 'string') return undefined;
        const trimmed = val.trim();
        return trimmed.length > 0 ? trimmed: undefined;
    }

    #transformNullableID(val) 
    {
        if (val === null) return null;
        if (val === undefined) return undefined;
        return sanitizeInteger(val, true);
    }

    #transformWastePct(val)
    {
        val = sanitizeDecimal(val, true);
        if (Number.isFinite(val))
        { val = val <= 100 ? val: 100.00; }
        
        return val
    }

    // #endregion

    // #region OPERATIONAL FUNCTIONS

    // #region UPDATE
    
    // The server.js takes an input of the request ID and then can check if the quote is associated.
    /** Updates a quote if it is last in its request's quote chain (by createdAt, tie-broken by quoteID).
     * If the quote status is not 'pending', only status updates are permitted.
     * @param {Object} [data={}]
     * @param {number|string} quoteID
     * @param {number|string} requestID
     * @returns {Promise<Object|boolean>}
     */
    async updateQuote(data = {}, quoteID, requestID) 
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN; const Q_TC = FinancialService.QUOTE_SRV_TC;

        const cleanQuoteID = sanitizeInteger(quoteID, true);
        const cleanRequestID = sanitizeInteger(requestID, true);
        if (!cleanQuoteID || !cleanRequestID || !data || typeof data !== "object") { return false; }

        const createdAtCol = Q_TC.createdAt;

        // Fetch current quote's status and createdAt scoped to quoteID and requestID
        const currentQuoteSql = `SELECT ${Q_TC.status}, ${createdAtCol} FROM ${Q_TN} WHERE ${Q_TC.quoteID} = ? AND ${Q_TC.requestID} = ? LIMIT 1`;
        const currentRows = await this.runQuery(currentQuoteSql, [cleanQuoteID, cleanRequestID]);
        if (!Array.isArray(currentRows) || currentRows.length === 0) { return false; }

        const currentStatus = String(currentRows[0]?.[Q_TC.status] ?? "").toLowerCase();
        const currentCreatedAt = currentRows[0]?.[createdAtCol];
        const isPending = currentStatus === "pending";

        // Ensure no later quote exists in this request's chain (by createdAt, then quoteID)
        const isQuoteLast = await this.isQuoteLast(cleanQuoteID, cleanRequestID, currentCreatedAt);
        if (isQuoteLast === false) { return false; }

        const setClauses = [];
        const queryParams = [];

        for (const [key, value] of Object.entries(data)) 
        {
            if (!FinancialService.ALLOWED_QUOTES_UPDATE_SET.has(key)) continue;

            // If not pending, allow updating only the status column
            if (!isPending && key !== Q_TC.status) continue;

            const transform = this.#transformersQuotesMap?.get(key);
            const processedValue = typeof transform === "function" ? transform(value) : value;

            if (processedValue !== undefined) { setClauses.push(`${key} = ?`); queryParams.push(processedValue); }
        }

        if (setClauses.length === 0) return false;

        // PENDING: Create a new version of a quote (auto incremented quote ID) with new details, alongside associated quoteLines, preserving the old quote
        // Except on notes edits, this should be mutable without triggering new creations

        queryParams.push(cleanQuoteID, cleanRequestID);
        const sql = `UPDATE ${Q_TN} SET ${setClauses.join(", ")} WHERE ${Q_TC.quoteID} = ? AND ${Q_TC.requestID} = ?`;
        const queryResults = await this.runQuery(sql, queryParams);

        return queryResults;
    }

    /** Updates a quote line item if its parent quote is 'pending' and last in its request chain.
     * @param {Object} [data={}]
     * @param {number|string} quoteID
     * @param {number|string} requestID
     * @param {number|string} lineNumber
     * @returns {Promise<Object|boolean>}
     */
    async updateQuoteItems(data = {}, quoteID, requestID, lineNumber)
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN; const Q_TC = FinancialService.QUOTE_SRV_TC;
        const QI_TN = FinancialService.QUOTE_ITEM_SRV_TN; const QI_TC = FinancialService.QUOTE_ITEM_SRV_TC;

        const cleanQuoteID = sanitizeInteger(quoteID, true);
        const cleanRequestID = sanitizeInteger(requestID, true);
        const cleanLineNumber = sanitizeInteger(lineNumber, true);
        
        // Fetch current quote's status and createdAt scoped to quoteID and requestID
        const createdAtCol = Q_TC.createdAt;
        const currentQuoteSql = `SELECT ${Q_TC.status}, ${createdAtCol} FROM ${Q_TN} WHERE ${Q_TC.quoteID} = ? AND ${Q_TC.requestID} = ? LIMIT 1`;
        const currentRows = await this.runQuery(currentQuoteSql, [cleanQuoteID, cleanRequestID]);
        if (!Array.isArray(currentRows) || currentRows.length === 0) { return false; }

        const currentStatus = String(currentRows[0]?.[Q_TC.status] ?? "").toLowerCase();
        const currentCreatedAt = currentRows[0]?.[createdAtCol];
        const isPending = currentStatus === "pending";
        if (isPending === false) { return false; }

        // Ensure no later quote exists in this request's chain (by createdAt, then quoteID)
        const isQuoteLast = await this.isQuoteLast(cleanQuoteID, cleanRequestID, currentCreatedAt);
        if (isQuoteLast === false) { return false; }

        const itemQuoteCol = QI_TC.quoteID;
        const itemLineCol = QI_TC.lineNumber;

        // Fetch current line item so we can validate effective constraint rules across partial updates
        const existingItemSql = `SELECT * FROM ${QI_TN} WHERE ${itemQuoteCol} = ? AND ${itemLineCol} = ? LIMIT 1`;
        const existingRows = await this.runQuery(existingItemSql, [cleanQuoteID, cleanLineNumber]);
        if (!Array.isArray(existingRows) || existingRows.length === 0) { return false; }

        const existingItem = existingRows[0];
        const nextState = { ...existingItem };

        const setClauses = []; const queryParams = [];

        for (const [key, value] of Object.entries(data)) 
        {
            if (!FinancialService.ALLOWED_QUOTE_ITEMS_UPDATE_SET.has(key)) continue;

            const transform = this.#transformersQuoteItemsMap?.get(key);
            const processedValue = typeof transform === "function" ? transform(value): value;

            if (processedValue !== undefined) 
            {
                setClauses.push(`${key} = ?`);
                queryParams.push(processedValue);
                nextState[key] = processedValue;
            }
        }

        if (setClauses.length === 0) return false;

        // Validate effective QuoteItem constraints before hitting MySQL
        const effItemType = String(nextState.itemType ?? "").toLowerCase();
        const effUnitPrice = Number(nextState.unitPrice);
        const effProductID = nextState.productID;

        if (!Number.isFinite(effUnitPrice)) return false;
        if (effItemType === "material" && (effProductID === null || effProductID === undefined || effProductID === "")) { return false; }
        if (effItemType === "discount" && effUnitPrice > 0) return false;
        if (effItemType !== "discount" && effUnitPrice < 0) return false;

        // PENDING: Create a new version of a quote (auto incremented quote ID) with new details, alongside associated quoteLines, preserving the old quote


        queryParams.push(cleanQuoteID, cleanLineNumber);
        const sql = `UPDATE ${QI_TN} SET ${setClauses.join(", ")} WHERE ${itemQuoteCol} = ? AND ${itemLineCol} = ?`;

        return await this.runQuery(sql, queryParams);
    }
    /** Validates all target line numbers exist for the quote, then updates each quote line item inside a transaction if the parent quote is 'pending' and last in its request chain.
     * @param {Record<string|number, Record<string, unknown>>} lineItemsData Object keyed by lineNumber
     * @param {number|string} quoteID
     * @param {number|string} requestID
     * @returns {Promise<{ success: boolean, updatedCount?: number, results?: Object[] }|boolean>}
     */
    async updateQuoteItems(lineItemsData, quoteID, requestID) 
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN;         const Q_TC = FinancialService.QUOTE_SRV_TC;
        const QI_TN = FinancialService.QUOTE_ITEM_SRV_TN;   const QI_TC = FinancialService.QUOTE_ITEM_SRV_TC;

        const cleanQuoteID = sanitizeInteger(quoteID, true);
        const cleanRequestID = sanitizeInteger(requestID, true);
        if (!cleanQuoteID || !cleanRequestID || !lineItemsData || typeof lineItemsData !== "object" || Array.isArray(lineItemsData)) { return false; }

        // 1. Fetch current quote's status and createdAt scoped to quoteID and requestID
        const createdAtCol = Q_TC.createdAt;
        const quoteIDCol = Q_TC.quoteID;
        const requestIDCol = Q_TC.requestID;
        const statusCol = Q_TC.status;

        const currentQuoteSql = `SELECT ${statusCol}, ${createdAtCol} FROM ${Q_TN} WHERE ${quoteIDCol} = ? AND ${requestIDCol} = ? LIMIT 1`;
        const currentRows = await this.runQuery(currentQuoteSql, [cleanQuoteID, cleanRequestID]);
        if (!Array.isArray(currentRows) || currentRows.length === 0) { return false; }

        const currentStatus = String(currentRows[0]?.[statusCol] ?? "").toLowerCase();
        const currentCreatedAt = currentRows[0]?.[createdAtCol];
        if (currentStatus !== "pending") { return false; }

        // 2. Ensure no later quote exists in this request's chain (by createdAt, then quoteID)
        const isLast = await this.isQuoteLast(cleanQuoteID, cleanRequestID, currentCreatedAt);
        if (!isLast) { return false; }

        const itemLineCol = QI_TC.lineNumber ?? "lineNumber";
        const entries = [];
        for (const [rawLine, itemChanges] of Object.entries(lineItemsData)) 
        {
            const cleanLine = sanitizeInteger(rawLine, true);
            if (!cleanLine || !itemChanges || typeof itemChanges !== "object" || Array.isArray(itemChanges)) { return false; }

            const changes = { ...itemChanges };
            delete changes[itemLineCol];
            delete changes[QI_TC.quoteID];
            entries.push({ [itemLineCol]: cleanLine, changes });
        }

        if (entries.length === 0) return false;

        // 3. Validate that ALL sent lineNumbers exist for this quoteID; abort if even one is missing
        const itemQuoteCol = QI_TC.quoteID ?? "quoteID";
        const uniqueLineNumbers = Array.from(new Set(entries.map((e) => e.lineNumber)));
        const placeholders = uniqueLineNumbers.map(() => "?").join(", ");
        
        const existingItemsSql = `SELECT * FROM ${QI_TN} WHERE ${itemQuoteCol} = ? AND ${itemLineCol} IN (${placeholders})`;
        const existingRows = await this.runQuery(existingItemsSql, [cleanQuoteID, ...uniqueLineNumbers]);
        if (!Array.isArray(existingRows) || existingRows.length !== uniqueLineNumbers.length) { return false; }

        const existingByLine = new Map();
        for (const row of existingRows)
        {
            const ln = row?.[itemLineCol];
            if (ln) existingByLine.set(ln, row);
        }

        for (const ln of uniqueLineNumbers)
        { if (!existingByLine.has(ln)) return false; }

        // 4. Build and validate every line item's update before starting the transaction
        const preparedUpdates = [];
        for (const { lineNumber: ln, changes } of entries) 
        {
            const existingItem = existingByLine.get(ln);
            const nextState = { ...existingItem };
            
            const setClauses = []; const queryParams = [];

            for (const [key, value] of Object.entries(changes))
            {
                if (!FinancialService.ALLOWED_QUOTE_ITEMS_UPDATE_SET.has(key)) continue;

                const transform = this.#transformersQuoteItemsMap?.get(key);
                const processedValue = typeof transform === "function" ? transform(value) : value;

                if (processedValue !== undefined) 
                {
                    setClauses.push(`${key} = ?`);
                    queryParams.push(processedValue);
                    nextState[key] = processedValue;
                }
            }

            if (setClauses.length === 0) return false;

            const effItemType = String(nextState.itemType ?? "").toLowerCase();
            const effBaseQty = Number(nextState.baseQuantity);
            const effWastePct = Number(nextState.wastePct);
            const effUnitPrice = Number(nextState.unitPrice);
            const effProductID = nextState.productID;

            if (!Number.isFinite(effBaseQty) || effBaseQty <= 0) return false;
            if (!Number.isFinite(effWastePct) || effWastePct < 0 || effWastePct > 100) return false;
            if (!Number.isFinite(effUnitPrice)) return false;
            if (effItemType === "material" && (effProductID == null || effProductID === "")) return false; 
            if (effItemType === "discount" && effUnitPrice > 0) return false;
            if (effItemType !== "discount" && effUnitPrice < 0) return false;

            queryParams.push(cleanQuoteID, ln);
            preparedUpdates.push({sql: `UPDATE ${QI_TN} SET ${setClauses.join(", ")} WHERE ${itemQuoteCol} = ? AND ${itemLineCol} = ?`, params: queryParams});
        }

        // 5. Execute all line item updates atomically inside a transaction
        const conn = this.#connection;

        try 
        {
            await conn.beginTransaction();
            const results = [];

            for (const stmt of preparedUpdates) 
            {
                const [res] = await conn.execute(stmt.sql, stmt.params);
                results.push(res);
            }

            await conn.commit();
            return { success: true, updatedCount: results.length, results };
        } 
        catch (err) 
        {
            try { await conn.rollback(); } 
            catch (_) { /* Ignore rollback error so original failure is surfaced */ }
            throw err;
        }
    }

    async isQuoteLast(quoteID, requestID, createdAt)
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN;     const Q_TC = FinancialService.QUOTE_SRV_TC;

        // Ensure this quoteID is last in its chain for the given requestID; we can check also using the createdAt stamp but we auto increment the quoteID anyway
        const laterQuotesSql = `SELECT 1 FROM ${Q_TN} WHERE ${Q_TC.requestID} = ? AND ${Q_TC.quoteID} <> ? AND ( ${Q_TC.createdAt} > ? OR (${Q_TC.createdAt} = ? AND ${Q_TC.quoteID} > ?) ) LIMIT 1`;
        const laterQuotes = await this.runQuery(laterQuotesSql, [requestID, quoteID, createdAt, createdAt, quoteID]);
        
        return !(Array.isArray(laterQuotes) && laterQuotes.length > 0);
    }
    async lastQuote(requestID)
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN;     const Q_TC = FinancialService.QUOTE_SRV_TC;

        const cleanRequestID = sanitizeInteger(requestID, true);
        if (!cleanRequestID) return false;

        const lastQuoteSql = `SELECT ${Q_TC.quoteID} FROM ${Q_TN} WHERE ${Q_TC.requestID} = ? AND ORDER BY ${Q_TC.createdAt} DESC LIMIT 1;`
        const lastQuote = await this.runQuery(lastQuoteSql, [cleanRequestID]);

        return lastQuote;
    }

    // #endregion
    
    /** Inserts a new quote for a flooring request if no prior quote for that request is already 'accepted'. Returns false on invalid input/state, and throws on DB errors.
     * @param {number|string} requestID
     * @param {Record<string, unknown>} [data={}]
     * @returns {Promise<Object|false>}
     */
    async insertNewQuote(requestID, data = {}) 
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN;     const Q_TC = FinancialService.QUOTE_SRV_TC;

        const cleanRequestID = sanitizeInteger(requestID, true);
        if (!cleanRequestID || !data || typeof data !== "object" || Array.isArray(data)) 
        { return false; }

        const requestIDCol = Q_TC.requestID;
        const startDateCol = Q_TC.proposedStartDate;    const endDateCol = Q_TC.proposedEndDate;
        const statusCol = Q_TC.status;                  const acceptedAtCol = Q_TC.acceptedAt;
        const noteCol = Q_TC.note;

        // 1. Previous quote in chain, if it exists, must NOT have status 'accepted'
        const lastQuoteRows = await this.lastQuote(cleanRequestID);
        const lastQuoteRow = Array.isArray(lastQuoteRows) ? lastQuoteRows[0] : null;
        if (lastQuoteRow) 
        {
            const priorStatus = String(lastQuoteRow[statusCol] ?? lastQuoteRow.status ?? "").toLowerCase();
            if (priorStatus === "accepted") return false;
        }

        // 2. Transform fields directly
        const rawStatus = data[statusCol] ?? data.status;
        const statusVal = rawStatus !== undefined && rawStatus !== null && String(rawStatus).trim() !== "" ? (this.#transformersQuotesMap?.get(statusCol)?.(rawStatus) ?? String(rawStatus).trim().toLowerCase()): "pending";
        if (!FinancialService.quoteStatuses.has(String(statusVal))) return false;

        const rawStart = data[startDateCol] ?? data.proposedStartDate;
        const startVal = this.#transformersQuotesMap?.get(startDateCol)?.(rawStart) ?? rawStart;
        if (!startVal || String(startVal).trim() === "") return false;

        const rawEnd = data[endDateCol] ?? data.proposedEndDate;
        const endVal = rawEnd !== undefined && rawEnd !== null && String(rawEnd).trim() !== "" ? (this.#transformersQuotesMap?.get(endDateCol)?.(rawEnd) ?? rawEnd): null;

        if (endVal) 
        {
            const startMs = new Date(startVal).getTime();
            const endMs = new Date(endVal).getTime();

            if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return false;
        }

        const rawNote = data[noteCol] ?? data.note;
        const noteVal = rawNote !== undefined && rawNote !== null ? (this.#transformersQuotesMap?.get(noteCol)?.(rawNote) ?? rawNote): null;

        const rawAcceptedAt = data[acceptedAtCol] ?? data.acceptedAt;
        let acceptedAtVal = rawAcceptedAt !== undefined && rawAcceptedAt !== null && String(rawAcceptedAt).trim() !== "" ? (this.#transformersQuotesMap?.get(acceptedAtCol)?.(rawAcceptedAt) ?? rawAcceptedAt): null;

        // Enforce chk_quote_accepted: (status = 'accepted') = (acceptedAt IS NOT NULL)
        if (statusVal === "accepted") 
        { if (!acceptedAtVal) acceptedAtVal = new Date(); } 
        else 
        { acceptedAtVal = null; }

        // 3. Insert new quote (createdAt uses SQL default CURRENT_TIMESTAMP)
        const columns = [requestIDCol, startDateCol, statusCol];
        const params = [cleanRequestID, startVal, statusVal];

        if (endVal !== null && endVal !== undefined) 
        { columns.push(endDateCol); params.push(endVal); }
        
        if (noteVal !== null && noteVal !== undefined) 
        { columns.push(noteCol); params.push(noteVal); }

        if (acceptedAtVal !== null && acceptedAtVal !== undefined) 
        { columns.push(acceptedAtCol); params.push(acceptedAtVal); }

        try
        {
            const placeholders = columns.map(() => "?").join(", ");
            const sql = `INSERT INTO ${Q_TN} (${columns.join(", ")}) VALUES (${placeholders})`;
            const sqlInsertResult = await this.runQuery(sql, params);

            if (sqlInsertResult?.affectedRows !== 1) 
            { throw new Error('Quote insert did not affect 1 row'); }

            const selectSql = `SELECT * FROM ${Q_TN} WHERE ${Q_TC.quoteID} = ? LIMIT 1`;
            const rows = await this.runQuery(selectSql, [sqlResult.insertId]);
            const inserted = Array.isArray(rows) ? rows[0]: null;

            return {
                [Q_TC.quoteID]: inserted[Q_TC.quoteID],
                [Q_TC.requestID]: inserted[Q_TC.requestID],
                [Q_TC.createdAt]: inserted[Q_TC.createdAt],
                [Q_TC.proposedStartDate]: inserted[Q_TC.proposedStartDate],
                [Q_TC.proposedEndDate]: inserted[Q_TC.proposedEndDate],
                [Q_TC.note]: inserted[Q_TC.note],
                [Q_TC.status]: inserted[Q_TC.status],
                [Q_TC.acceptedAt]: inserted[Q_TC.acceptedAt]
            };
        }
        catch (err)
        {
            console.log(err); return false;
        }
    }

    /** Inserts a new quote line item with the next backend-assigned `lineNumber` for `quoteID`, * provided the parent quote exists for `requestID`, is 'pending', and is last in its chain.
     * Returns the inserted line item row (including computed `quantity` and `lineTotal`), `false` on validation/business-rule rejection, or throws on unexpected/DB errors.
     * @param {number|string} requestID
     * @param {number|string} quoteID
     * @param {Record<string, unknown>} [data={}]
     * @returns {Promise<Record<string, unknown>|false>}
     */
    async insertNewQuoteItem(requestID, quoteID, data = {}) {
        const Q_TN = FinancialService.QUOTE_SRV_TN;         const Q_TC = FinancialService.QUOTE_SRV_TC;
        const QI_TN = FinancialService.QUOTE_ITEM_SRV_TN;   const QI_TC = FinancialService.QUOTE_ITEM_SRV_TC;

        const cleanRequestID = sanitizeInteger(requestID, true);
        const cleanQuoteID = sanitizeInteger(quoteID, true);
        if (!cleanRequestID || !cleanQuoteID || !data || typeof data !== "object" || Array.isArray(data)) 
        { return false; }

        const quoteIDCol = Q_TC.quoteID;
        const requestIDCol = Q_TC.requestID;
        const statusCol = Q_TC.status;
        const createdAtCol = Q_TC.createdAt;

        // 1. Verify parent quote belongs to requestID, is 'pending', and is last in its chain
        const quoteSql = `SELECT ${statusCol}, ${createdAtCol} FROM ${Q_TN} WHERE ${quoteIDCol} = ? AND ${requestIDCol} = ? LIMIT 1`;
        const quoteRows = await this.runQuery(quoteSql, [cleanQuoteID, cleanRequestID]);
        if (!Array.isArray(quoteRows) || quoteRows.length === 0) { return false; }

        const quoteStatus = String(quoteRows[0]?.[statusCol] ?? "").toLowerCase();
        const quoteCreatedAt = quoteRows[0]?.[createdAtCol];
        if (quoteStatus !== "pending") { return false; }

        const isLast = await this.isQuoteLast(cleanQuoteID, cleanRequestID, quoteCreatedAt);
        if (!isLast) { return false; }

        const itemQuoteCol = QI_TC.quoteID ?? "quoteID";
        const itemLineCol = QI_TC.lineNumber ?? "lineNumber";
        const itemTypeCol = QI_TC.itemType ?? "itemType";
        const descCol = QI_TC.description ?? "description";
        const baseQtyCol = QI_TC.baseQuantity ?? "baseQuantity";
        const wastePctCol = QI_TC.wastePct ?? "wastePct";
        const unitPriceCol = QI_TC.unitPrice ?? "unitPrice";
        const quantityCol = QI_TC.quantity ?? "quantity";
        const lineTotalCol = QI_TC.lineTotal ?? "lineTotal";
        const productIDCol = QI_TC.productID ?? "productID";

        const getTransform = (col) => this.#transformersQuoteItemsMap?.get(col);

        // 2. Transform and validate required & optional columns
        const rawItemType = data[itemTypeCol] ?? data.itemType;
        const itemTypeVal = rawItemType !== undefined && rawItemType !== null ? (getTransform(itemTypeCol)?.(rawItemType) ?? String(rawItemType).trim().toLowerCase()): "";

        if (!FinancialService.quoteItemTypes.has(String(itemTypeVal))) return false;

        const rawDesc = data[descCol] ?? data.description;
        const descVal = rawDesc !== undefined && rawDesc !== null ? (getTransform(descCol)?.(rawDesc) ?? String(rawDesc).trim()): "";
        if (!descVal) return false;

        const rawBaseQty = data[baseQtyCol] ?? data.baseQuantity;
        const baseQtyVal = Number(getTransform(baseQtyCol)?.(rawBaseQty) ?? rawBaseQty);
        if (!Number.isFinite(baseQtyVal) || baseQtyVal <= 0) return false;

        const rawWastePct = data[wastePctCol] ?? data.wastePct;
        const wastePctVal = rawWastePct !== undefined && rawWastePct !== null && String(rawWastePct).trim() !== "" ? Number(getTransform(wastePctCol)?.(rawWastePct) ?? rawWastePct): 0;
        if (!Number.isFinite(wastePctVal) || wastePctVal < 0 || wastePctVal > 100) return false;

        const rawUnitPrice = data[unitPriceCol] ?? data.unitPrice;
        const unitPriceVal = Number(getTransform(unitPriceCol)?.(rawUnitPrice) ?? rawUnitPrice);
        if (!Number.isFinite(unitPriceVal)) return false;

        const rawProductID = data[productIDCol] ?? data.productID;
        const productIDVal = rawProductID !== undefined && rawProductID !== null && String(rawProductID).trim() !== "" ? (getTransform(productIDCol)?.(rawProductID) ?? sanitizeInteger(rawProductID, true)): null;

        // Enforce QuoteItem table check constraints
        if (itemTypeVal === "material" && !productIDVal) return false;
        if (itemTypeVal === "discount" && unitPriceVal > 0) return false;
        if (itemTypeVal !== "discount" && unitPriceVal < 0) return false;

        // 3. Compute next lineNumber for this quoteID and insert
        const nextLineRows = await this.runQuery(
            `SELECT COALESCE(MAX(${itemLineCol}), 0) + 1 AS nextLineNumber FROM ${QI_TN} WHERE ${itemQuoteCol} = ?`,
            [cleanQuoteID]
        );
        const nextLineNumber = sanitizeInteger(nextLineRows?.[0]?.nextLineNumber, true) || 1;

        const insertSql = `
            INSERT INTO ${QI_TN} (${itemQuoteCol}, ${itemLineCol}, ${itemTypeCol}, ${descCol}, ${baseQtyCol}, ${wastePctCol}, ${unitPriceCol}, ${productIDCol} )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `;
        const insertParams = [ cleanQuoteID, nextLineNumber, itemTypeVal, descVal, baseQtyVal, wastePctVal, unitPriceVal, productIDVal ];

        const insertResult = await this.runQuery(insertSql, insertParams);
        if (insertResult?.affectedRows !== 1) {
            throw new Error("QuoteItem insert did not affect 1 row");
        }

        // 4. Query back and return the inserted line item row
        const selectSql = `
            SELECT
                ${itemQuoteCol},
                ${itemLineCol},
                ${itemTypeCol},
                ${descCol},
                ${baseQtyCol},
                ${wastePctCol},
                ${unitPriceCol},
                ${quantityCol},
                ${lineTotalCol},
                ${productIDCol}
            FROM ${QI_TN}
            WHERE ${itemQuoteCol} = ?
            AND ${itemLineCol} = ?
            LIMIT 1
        `;
        const insertedRows = await this.runQuery(selectSql, [cleanQuoteID, nextLineNumber]);
        const insertedItem = Array.isArray(insertedRows) ? insertedRows[0] : null;
        if (!insertedItem) {
            throw new Error("Inserted quote item could not be retrieved");
        }

        return {
            [itemQuoteCol]: insertedItem[itemQuoteCol],
            [itemLineCol]: insertedItem[itemLineCol],
            [itemTypeCol]: insertedItem[itemTypeCol],
            [descCol]: insertedItem[descCol],
            [baseQtyCol]: insertedItem[baseQtyCol],
            [wastePctCol]: insertedItem[wastePctCol],
            [unitPriceCol]: insertedItem[unitPriceCol],
            [quantityCol]: insertedItem[quantityCol],
            [lineTotalCol]: insertedItem[lineTotalCol],
            [productIDCol]: insertedItem[productIDCol]
        };
    }

    // #region GET QUOTE ITEMS & DETAILS

    /** Normalizes an array of raw quoteIDs into deduplicated positive integers.
     * @param {Array<number|string>} IDs
     * @returns {number[]}
    */
    static normalizePositiveIDs(IDs) 
    {
        if (!Array.isArray(IDs) || IDs.length === 0) return [];
        const unique = new Set();

        for (const rawID of IDs) 
        {
            const cleanID = sanitizeInteger(rawID, true);
            if (cleanID) unique.add(cleanID);
        }

        return Array.from(unique);
    }

    /** Returns quote line items grouped by quoteID for the given quoteIDs.
     * @param {Array<number|string>} quoteIDs
     * @param {boolean} [requireNorm=false] 
     * @returns {Map<number, QuoteItemRecord[]>}
    */
    async getQuoteItemsByQuoteIDs(quoteIDs, requireNorm = false) 
    {
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC;
        const QUOTE_ITEM_TC = FinancialService.QUOTE_ITEM_SRV_TC; const QUOTE_ITEM_TN = FinancialService.QUOTE_ITEM_SRV_TN;

        let normIds;
        if (requireNorm === true)   { normIds = FinancialService.normalizePositiveIDs(quoteIDs); }
        else                        { normIds = quoteIDs; }

        /** @type {Map<number, QuoteItemRecord[]>} */ const itemsByQuoteID = new Map();
        if (normIds.length === 0) return itemsByQuoteID;

        const placeholders = normIds.map(() => "?").join(", ");
        const sql = `SELECT qi.* FROM ${QUOTE_ITEM_TN} qi
            WHERE qi.${QUOTE_TC.quoteID} IN (${placeholders})
            ORDER BY qi.${QUOTE_TC.quoteID} ASC, qi.${QUOTE_ITEM_TC.lineNumber ?? "lineNumber"} ASC
        `;

        const rows = await this.runQuery(sql, normIds);
        for (const row of rows || []) 
        {
            const qid = sanitizeInteger(row[QUOTE_TC.quoteID] ?? row.quoteID, true);
            if (!qid) continue;
            
            if (!itemsByQuoteID.has(qid)) itemsByQuoteID.set(qid, []);
            itemsByQuoteID.get(qid).push(row);
        }

        return itemsByQuoteID;
    }

    /** Fetches a batch of quotes for a request along with optional sub-sections.
     * @param {number|string} requestID
     * @param {number|string} batch
     * @param {QuoteSectionFlags} [flags]
     * @returns {Promise<QuoteDetailsBundle[]>}
    */
    async getRequestQuoteDetails(requestID, batch = 1, flags = {}) 
    {
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC; const QUOTE_TN = FinancialService.QUOTE_SRV_TN;

        const cleanRequestID = requestID != null && String(requestID).trim() !== "" ? sanitizeInteger(requestID, true): null;
        if (!cleanRequestID) return [];

        const cleanBatch = fixBatch(batch);         const offset = (cleanBatch - 1) * quoteBillBatchQuantity;
        const createdAtCol = QUOTE_TC.createdAt;    const quoteIDCol = QUOTE_TC.quoteID;

        const includeOverview = flags.overview !== false;
        const includeItems = flags.items !== false;
        const includeOrder = flags.installationOrder !== false;
        const includeNegotiations = flags.negotiations === true;

        const selectClause = includeOverview ? "q.*" : `q.${quoteIDCol}, q.${QUOTE_TC.requestID}`;
        const quotesSql = `SELECT ${selectClause} FROM ${QUOTE_TN} q 
            WHERE q.${QUOTE_TC.requestID} = ?
            ORDER BY q.${createdAtCol} DESC, q.${quoteIDCol} DESC LIMIT ? OFFSET ?
        `;

        const quotes = await this.runQuery(quotesSql, [cleanRequestID, quoteBillBatchQuantity, offset]);
        if (!Array.isArray(quotes) || quotes.length === 0) return [];

        const quoteIDs = quotes.map((q) => sanitizeInteger(q[quoteIDCol] ?? q.quoteID, true)).filter(Boolean);
        let dedupQuoteIDs = null;
        if (includeItems || includeOrder || includeNegotiations) { dedupQuoteIDs = FinancialService.normalizePositiveIDs(quoteIDs); }        

        const [itemsMap, ordersMap, negotiationsMap] = await Promise.all([
            includeItems ? this.getQuoteItemsByQuoteIDs(dedupQuoteIDs, false): Promise.resolve(new Map()),
            includeOrder ? this.getInstallationOrdersByQuoteIDs(dedupQuoteIDs, false): Promise.resolve(new Map()),
            includeNegotiations ? this.getNegotiationsByQuoteBillIDs(dedupQuoteIDs, true, false): Promise.resolve(new Map())
        ]);

        /** @type {QuoteDetailsBundle[]} */
        return quotes.map((q) => {
            const qid = sanitizeInteger(q[quoteIDCol] ?? q.quoteID, true);
            return {
                quote: includeOverview ? q: null,
                items: includeItems && qid ? (itemsMap.get(qid) ?? []) : [],
                installationOrder: includeOrder && qid ? (ordersMap.get(qid) ?? null) : null,
                negotiations: includeNegotiations && qid ? (negotiationsMap.get(qid) ?? []) : []
            };
        });
    }
    
    /**Returns the total number of quotes associated with a flooring request.
     * @param {number|string|null|undefined} requestID
     * @returns {Promise<number>}
     */
    async getTotalRequestQuotes(requestID) 
    {
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC; const QUOTE_TN = FinancialService.QUOTE_SRV_TN;

        const cleanRequestID = requestID != null && String(requestID).trim() !== "" ? sanitizeInteger(requestID, true): null;
        if (!cleanRequestID) return 0;

        const sql = `SELECT COUNT(*) AS total FROM ${QUOTE_TN} WHERE ${QUOTE_TC.requestID} = ?`;
        const rows = await this.runQuery(sql, [cleanRequestID]);
        const total = Number(rows?.[0]?.total ?? 0);

        return Number.isFinite(total) ? total: 0;
    }

    // #endregion GET QUOTE ITEMS & DETAILS

    // #endregion OPERATIONAL FUNCTIONS

    // #endregion QUOTE & QUOTE ITEMS TABLE

    // #region INSTALLATION ORDER & ORDER MATERIAL USAGE TABLE
    static INSTALLATION_ORDER_SRV_TN = INSTALLATION_ORDER_TN;
    static INSTALLATION_ORDER_SRV_TC = INSTALLATION_ORDER_TC;
    static ALLOWED_INSTALLATION_ORDER_COLUMNS_SET = new Set(Object.values(this.INSTALLATION_ORDER_SRV_TC));
    static ALLOWED_INSTALLATION_ORDER_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_INSTALLATION_ORDER_COLUMNS_SET);
        updateSet.delete(this.INSTALLATION_ORDER_SRV_TC.orderID);
        return updateSet;
    })();

    static ORDER_MATERIAL_USAGE_SRV_TN = ORDER_MATERIAL_USAGE_TN;
    static ORDER_MATERIAL_USAGE_SRV_TC = ORDER_MATERIAL_USAGE_TC;
    static ALLOWED_ORDER_MATERIAL_USAGE_COLUMNS_SET = new Set(Object.values(this.ORDER_MATERIAL_USAGE_SRV_TC));
    static ALLOWED_ORDER_MATERIAL_USAGE_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_ORDER_MATERIAL_USAGE_COLUMNS_SET);
        // Composite primary key (orderID, productID) should not be directly updated in place
        updateSet.delete(this.ORDER_MATERIAL_USAGE_SRV_TC.orderID);
        updateSet.delete(this.ORDER_MATERIAL_USAGE_SRV_TC.productID);
        return updateSet;
    })();
    
    // Helper strictly for pagination on SELECT queries
    returnOffsetSTMT_InstallationOrder(page = 1, sortColumn = FinancialService.INSTALLATION_ORDER_SRV_TC.orderID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }
    returnOffsetSTMT_OrderMaterialUsage(page = 1, sortColumn = this.constructor.ORDER_MATERIAL_USAGE_SRV_TC.orderID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }
    
    // #region HELPER UPDATE FUNCS
    #transformersInstallationOrderMap = new Map([
        // FK (UNIQUE): pass through or guard separately if immutable after creation
        [FinancialService.INSTALLATION_ORDER_SRV_TC.quoteID, (val) => sanitizeInteger(val, true)],
        [FinancialService.INSTALLATION_ORDER_SRV_TC.actualInstallationDate, (val) => this.#transformNullableDate(val)],
        [FinancialService.INSTALLATION_ORDER_SRV_TC.completionDate, (val) => this.#transformNullableDate(val)],
        [FinancialService.INSTALLATION_ORDER_SRV_TC.completionNotes, (val) => this.#transformCompletionNotes(val)],
        [FinancialService.INSTALLATION_ORDER_SRV_TC.status, (val) => this.#transformInstallationOrderStatus(val)]
    ]);

    #transformCompletionNotes(val) 
    {
        if (val === null) return null;
        if (typeof val !== 'string') return undefined;        

        const trimmed = val.trim();
        return trimmed.length > 0 ? trimmed: null;
    }

    static installationOrderStatuses = new Set([ 'scheduled', 'in_progress', 'completed', 'canceled']);
    #transformInstallationOrderStatus(val) 
    {
        val = sanitizeString(val);
        if (typeof val !== 'string') return undefined;
        const status = val.trim().toLowerCase();
        return FinancialService.installationOrderStatuses.has(status) ? status: undefined;
    }

    #transformersOrderMaterialUsageMap = new Map([
        [FinancialService.ORDER_MATERIAL_USAGE_SRV_TC.installedSqFt, (val) => sanitizeDecimal(val, true)],
        [FinancialService.ORDER_MATERIAL_USAGE_SRV_TC.actualQuantityUsed, (val) => sanitizeDecimal(val, true)]
    ]);

    // #endregion HELPER UPDATE FUNCS

    // #region OPERATIONAL FUNCTIONS

    // #region UPDATE

    /** Updates an installation order if its parent quote is 'accepted', last in its request chain, and the resulting order fields satisfy `chk_order_dates` and `chk_order_completed`.
     * @param {Record<string, unknown>} [data={}]
     * @param {number|string} orderID
     * @param {number|string} quoteID
     * @param {number|string} requestID
     * @returns {Promise<Object|boolean>}
     */
    async updateInstallationOrder(data = {}, orderID, quoteID, requestID) 
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN;                 const Q_TC = FinancialService.QUOTE_SRV_TC;
        const IO_TN = FinancialService.INSTALLATION_ORDER_SRV_TN;   const IO_TC = FinancialService.INSTALLATION_ORDER_SRV_TC;

        const cleanOrderID = sanitizeInteger(orderID, true);
        const cleanQuoteID = sanitizeInteger(quoteID, true);
        const cleanRequestID = sanitizeInteger(requestID, true);
        if (!cleanOrderID || !cleanQuoteID || !cleanRequestID || !data || typeof data !== "object") { return false; }

        const statusCol = Q_TC.status;
        const createdAtCol = Q_TC.createdAt;

        // 1. Fetch current quote's status and createdAt scoped to quoteID and requestID
        const currentQuoteSql = `SELECT ${statusCol}, ${createdAtCol} FROM ${Q_TN} WHERE ${Q_TC.quoteID} = ? AND ${Q_TC.requestID} = ? LIMIT 1`;
        const currentRows = await this.runQuery(currentQuoteSql, [cleanQuoteID, cleanRequestID]);
        if (!Array.isArray(currentRows) || currentRows.length === 0) { return false; }

        const currentStatus = String(currentRows[0]?.[statusCol] ?? "").toLowerCase();
        const currentCreatedAt = currentRows[0]?.[createdAtCol];
        if (currentStatus !== "accepted") { return false; }

        // 2. Ensure no later quote exists in this request's chain (by createdAt, then quoteID); this check may not necessarily be needed but is for best
        const isLast = await this.isQuoteLast(cleanQuoteID, cleanRequestID, currentCreatedAt);
        if (!isLast) { return false; }

        const orderIDCol = IO_TC.orderID ?? "orderID";
        const orderQuoteCol = IO_TC.quoteID ?? "quoteID";

        // 3. Verify the installation order exists and belongs to cleanQuoteID
        const existingOrderSql = `SELECT * FROM ${IO_TN} WHERE ${orderIDCol} = ? AND ${orderQuoteCol} = ? LIMIT 1`;
        const existingOrderRows = await this.runQuery(existingOrderSql, [cleanOrderID, cleanQuoteID]);
        if (!Array.isArray(existingOrderRows) || existingOrderRows.length === 0) { return false; }

        const nextState = { ...existingOrderRows[0] };
        const setClauses = []; const queryParams = [];

        for (const [key, value] of Object.entries(data)) 
        {
            if (!FinancialService.ALLOWED_INSTALLATION_ORDER_UPDATE_SET?.has(key)) continue;

            const transform = this.#transformersInstallationOrderMap?.get(key);
            const processedValue = typeof transform === "function" ? transform(value): value;

            if (processedValue !== undefined) 
            {
                setClauses.push(`${key} = ?`);
                queryParams.push(processedValue);
                nextState[key] = processedValue;
            }
        }

        if (setClauses.length === 0) return false;

        // 4. Validate effective constraints across partial updates
        const effInstallDate = nextState[IO_TC.actualInstallationDate] ?? null;
        const effCompletionDate = nextState[IO_TC.completionDate] ?? null;
        const effOrderStatus = String(nextState[IO_TC.status] ?? "").toLowerCase();

        if (effOrderStatus === "completed" && !effCompletionDate) { return false; }

        if (effInstallDate && effCompletionDate) 
        {
            const startTime = new Date(effInstallDate).getTime();
            const endTime = new Date(effCompletionDate).getTime();
            if (Number.isNaN(startTime) || Number.isNaN(endTime) || endTime < startTime) { return false; }
        }

        // No requirement for version history for orders to be preserved, there can be at most one anyway
        queryParams.push(cleanOrderID, cleanQuoteID);
        const updateSql = `UPDATE ${IO_TN} SET ${setClauses.join(", ")} WHERE ${orderIDCol} = ? AND ${orderQuoteCol} = ?`;
        
        return await this.runQuery(updateSql, queryParams);
    }

    // #endregion

    /** Returns associated installation orders keyed by quoteID for the given quoteIDs.
     * @param {Array<number|string>} quoteIDs
     * @param {boolean} [requireNorm=false] 
     * @returns {Map<number, InstallationOrderRecord>}
    */
    async getInstallationOrdersByQuoteIDs(quoteIDs, requireNorm = false) 
    {
        const ORDER_TC = FinancialService.INSTALLATION_ORDER_SRV_TC; const ORDER_TN = FinancialService.INSTALLATION_ORDER_SRV_TN;
        
        let normIds;
        if (requireNorm === true)   { normIds = FinancialService.normalizePositiveIDs(quoteIDs); }
        else                        { normIds = quoteIDs; }

        /** @type {Map<number, InstallationOrderRecord>} */ const ordersByQuoteID = new Map();
        if (normIds.length === 0) return ordersByQuoteID;

        const orderQuoteCol = ORDER_TC.quoteID;
        const placeholders = normIds.map(() => "?").join(", ");
        const sql = `SELECT io.* FROM ${ORDER_TN} io WHERE io.${orderQuoteCol} IN (${placeholders})`;

        const rows = await this.runQuery(sql, normIds);
        for (const row of rows || []) 
        {
            const qid = sanitizeInteger(row[orderQuoteCol] ?? row.quoteID, true);
            if (qid && !ordersByQuoteID.has(qid)) { ordersByQuoteID.set(qid, row); }
        }

        return ordersByQuoteID;
    }

    // #endregion OPERATIONAL FUNCTIONS


    // #endregion

    // #region BILL & BILL ITEM TABLE
    static BILL_SRV_TN = BILL_TN;
    static BILL_SRV_TC = BILL_TC;
    static ALLOWED_BILLS_COLUMNS_SET = new Set(Object.values(this.BILL_SRV_TC));
    static ALLOWED_BILLS_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_BILLS_COLUMNS_SET);
        updateSet.delete(this.BILL_SRV_TC.billID);
        return updateSet;
    })();

    static BILL_ITEM_SRV_TN = BILL_ITEM_TN;
    static BILL_ITEM_SRV_TC = BILL_ITEM_TC;
    static ALLOWED_BILL_ITEMS_COLUMNS_SET = new Set(Object.values(this.BILL_ITEM_SRV_TC));
    static ALLOWED_BILL_ITEMS_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_BILL_ITEMS_COLUMNS_SET);
        // Composite key (billID, lineNumber) and generated STORED column lineTotal are not directly updatable
        updateSet.delete(this.BILL_ITEM_SRV_TC.billID);
        updateSet.delete(this.BILL_ITEM_SRV_TC.lineNumber);
        updateSet.delete(this.BILL_ITEM_SRV_TC.lineTotal);
        return updateSet;
    })();

    // Helpers strictly for pagination on SELECT queries
    returnOffsetSTMT_Bill(page = 1, sortColumn = FinancialService.BILL_SRV_TC.billID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }
    returnOffsetSTMT_BillItem(page = 1, sortColumn = FinancialService.BILL_ITEM_SRV_TC.lineNumber, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }

    // #region typedefs

    /**
     * @typedef {Object} BillRecord
     * @property {number} billID
     * @property {number} orderID
     * @property {string|Date} generatedAt
     * @property {'unpaid'|'disputed'|'paid'|'superseded'} status
     */

    /**
     * @typedef {Object} BillItemRecord
     * @property {number} billItemID
     * @property {number} billID
     * @property {number} lineNumber
     */

    /**
     * @typedef {Object} PaymentRecord
     * @property {number} billID
     * @property {string|Date} paidAt
     */

    /**
     * @typedef {Object} BillSectionFlags
     * @property {boolean} [overview=true]
     * @property {boolean} [items=true]
     * @property {boolean} [payment=true]
     * @property {boolean} [negotiations=false]
     */

    /**
     * @typedef {Object} BillDetailsBundle
     * @property {BillRecord|null} bill
     * @property {BillItemRecord[]} items
     * @property {PaymentRecord|null} payment
     * @property {NegotiationRecord[]} negotiations
     */

    // #endregion

    // #region HELPER UPDATE FUNCS    
    #transformersBillsMap = new Map([        
        [FinancialService.BILL_SRV_TC.orderID, (val) => sanitizeInteger(val, true)], // FK: guard separately if immutable after creation
        [FinancialService.BILL_SRV_TC.generatedAt, (val) => sanitizeDateValue(val)],
        [FinancialService.BILL_SRV_TC.status, (val) => this.#transformBillStatus(val)]
    ]);
    
    static billStatuses = new Set([ 'unpaid', 'disputed', 'paid', 'superseded' ]);
    #transformBillStatus(val) 
    {
        val = sanitizeString(val);
        if (typeof val !== 'string') return undefined;

        const status = val.trim().toLowerCase();
        return FinancialService.billStatuses.has(status) ? status: undefined;
    }

    #transformersBillItemsMap = new Map([
        [FinancialService.BILL_ITEM_SRV_TC.itemType, (val) => this.#transformBillItemType(val)],
        [FinancialService.BILL_ITEM_SRV_TC.description, (val) => this.#transformBillItemDescription(val)],
        [FinancialService.BILL_ITEM_SRV_TC.quantity, (val) => sanitizeDecimal(val, true)],
        [FinancialService.BILL_ITEM_SRV_TC.unitPrice, (val) => sanitizeDecimal(val, false)]
    ]);

    static billItemTypes = new Set([ 'material', 'removal', 'labor', 'underlayment', 'trim', 'stairs', 'delivery', 'additional_material', 'subfloor_repair', 'additional_labor', 'upgrade', 'charge', 'discount', 'credit' ]);
    #transformBillItemType(val) 
    {
        val = sanitizeString(val);
        if (typeof val !== 'string') return undefined;

        const itemType = val.trim().toLowerCase();
        return FinancialService.billItemTypes.has(itemType) ? itemType: undefined;
    }

    #transformBillItemDescription(val) 
    {
        if (typeof val !== 'string') return undefined;

        const trimmed = val.trim();
        return trimmed.length > 0 ? trimmed: undefined;
    }

    // #endregion HELPER UPDATE FUNCS

    // #region OPERATIONAL FUNCTIONS

    // #region UPDATE

    /** Updates a bill if its installation order exists and is 'completed',  and the bill is last in its chain. If prior bills exist in the chain, only status updates are permitted.
     * @param {Record<string, unknown>} [data={}]
     * @param {number|string} billID
     * @param {number|string} orderID
     * @param {number|string} requestID
     * @returns {Promise<Object|boolean>}
     */
    async updateBill(data = {}, billID, orderID, requestID) 
    {
        const Q_TN = FinancialService.QUOTE_SRV_TN;                 const Q_TC = FinancialService.QUOTE_SRV_TC;
        const IO_TN = FinancialService.INSTALLATION_ORDER_SRV_TN;   const IO_TC = FinancialService.INSTALLATION_ORDER_SRV_TC;
        const B_TN = FinancialService.BILL_SRV_TN;                  const B_TC = FinancialService.BILL_SRV_TC;

        const cleanBillID = sanitizeInteger(billID, true);
        const cleanOrderID = sanitizeInteger(orderID, true);
        const cleanRequestID = sanitizeInteger(requestID, true);
        if (!cleanBillID || !cleanOrderID || !cleanRequestID || !data || typeof data !== "object") { return false; }

        // 1. Verify installation order exists, belongs to cleanRequestID, and is 'completed'
        const orderSql = `SELECT io.${IO_TC.status} AS orderStatus FROM ${IO_TN} io
            INNER JOIN ${Q_TN} q ON io.${IO_TC.quoteID} = q.${Q_TC.quoteID}
            WHERE io.${IO_TC.orderID} = ? AND q.${Q_TC.requestID} = ? 
            LIMIT 1
        `;
        const orderRows = await this.runQuery(orderSql, [cleanOrderID, cleanRequestID]);
        if (!Array.isArray(orderRows) || orderRows.length === 0) { return false; }

        const orderStatus = String(orderRows[0]?.orderStatus ?? "").toLowerCase();
        if (orderStatus !== "completed") { return false; }

        const billIDCol = B_TC.billID;
        const billOrderCol = B_TC.orderID;
        const billStatusCol = B_TC.status;
        const billTimeCol = B_TC.generatedAt;

        // 2. Fetch target bill scoped to billID and orderID
        const billSql = `SELECT ${billIDCol}, ${billOrderCol}, ${billStatusCol}, ${billTimeCol} 
            FROM ${B_TN} WHERE ${billIDCol} = ? AND ${billOrderCol} = ? LIMIT 1
        `;
        
        const billRows = await this.runQuery(billSql, [cleanBillID, cleanOrderID]);
        if (!Array.isArray(billRows) || billRows.length === 0) { return false; }

        const billTimestamp = billRows[0]?.[billTimeCol];

        // 3. Ensure this bill is last in its chain
        const { last, prior } = await this.getBillChainPosition(cleanBillID, cleanOrderID, billTimestamp);
        if (!last) { return false; }
        const allowAllAllowedFields = !prior;

        const setClauses = []; const queryParams = [];

        for (const [key, value] of Object.entries(data)) 
        {
            if (!FinancialService.ALLOWED_BILLS_UPDATE_SET?.has(key)) continue;
            if (!allowAllAllowedFields && key !== billStatusCol) continue;

            const transform = this.#transformersBillsMap?.get(key);
            const processedValue = typeof transform === "function" ? transform(value) : value;

            if (processedValue !== undefined) { setClauses.push(`${key} = ?`); queryParams.push(processedValue); }
        }

        if (setClauses.length === 0) return false;

        // PENDING: Version history perservation

        queryParams.push(cleanBillID, cleanOrderID);
        const updateSql = `UPDATE ${B_TN} SET ${setClauses.join(", ")} WHERE ${billIDCol} = ? AND ${billOrderCol} = ?`;

        return await this.runQuery(updateSql, queryParams);
    }


    /** Determines whether a bill is last in its chain (`last`) and whether any prior bills exist earlier in its chain (`prior`) for the given order (ordered by timestamp, tie-broken by billID).
     * @param {number|string} billID
     * @param {number|string} orderID
     * @param {string|Date} timestampVal
     * @returns {Promise<{ last: boolean, prior: boolean }>}
     */
    async getBillChainPosition(billID, orderID, timestampVal) 
    {
        const B_TN = FinancialService.BILL_SRV_TN; const B_TC = FinancialService.BILL_SRV_TC;

        const cleanBillID = sanitizeInteger(billID, true);
        const cleanOrderID = sanitizeInteger(orderID, true);
        if (!cleanBillID || !cleanOrderID || timestampVal == null) { return { last: false, prior: false }; }

        const billIDCol = B_TC.billID ?? "billID";
        const timeCol = B_TC.generatedAt ?? B_TC.createdAt ?? "generatedAt";

        const sql = `SELECT 
            MAX(CASE WHEN ${timeCol} > ? OR (${timeCol} = ? AND ${billIDCol} > ?) THEN 1 ELSE 0 END) AS hasLater,
            MAX(CASE WHEN ${timeCol} < ? OR (${timeCol} = ? AND ${billIDCol} < ?) THEN 1 ELSE 0 END) AS hasPrior
            FROM ${B_TN} WHERE ${B_TC.orderID} = ? AND ${billIDCol} <> ?
        `;

        const rows = await this.runQuery(sql, [timestampVal, timestampVal, cleanBillID, timestampVal, timestampVal, cleanBillID, cleanOrderID, cleanBillID]);
        const row = rows?.[0] ?? {};
        const hasLater = Number(row.hasLater ?? 0) === 1;
        const hasPrior = Number(row.hasPrior ?? 0) === 1;

        return {
            last: !hasLater,
            prior: hasPrior
        };
    }

    // #endregion

    /** Returns bill line items grouped by billID for the given billIDs.
     * @param {Array<number|string>} billIDs
     * @returns {Promise>}
     */
    async getBillItemsByBillIDs(billIDs, requireNorm = false) 
    {
        const BILL_ITEM_TC = FinancialService.BILL_ITEM_SRV_TC; const BILL_ITEM_TN = FinancialService.BILL_ITEM_SRV_TN;

        let normIds = null;
        if (requireNorm === true)   { normIds = FinancialService.normalizePositiveIDs(billIDs); }
        else                        { normIds = billIDs; }
        
        /** @type {Map<number, BillItemRecord[]>} */ const itemsByBillID = new Map();
        if (normIds.length === 0) return itemsByBillID;

        const billCol = BILL_ITEM_TC.billID;
        const placeholders = normIds.map(() => "?").join(", ");

        const sql = `SELECT bi.* FROM ${BILL_ITEM_TN} bi
            WHERE bi.${billCol} IN (${placeholders})
            ORDER BY bi.${billCol} ASC, bi.${BILL_ITEM_TC.lineNumber} ASC
        `;

        const rows = await this.runQuery(sql, normIds);
        for (const row of rows || []) 
        {
            const bid = sanitizeInteger(row[billCol] ?? row.billID, true);
            if (!bid) continue;

            if (!itemsByBillID.has(bid)) itemsByBillID.set(bid, []);
            itemsByBillID.get(bid).push(row);
        }

        return itemsByBillID;
    }

    /** Returns associated payments (1:1 by billID) keyed by billID.
     * @param {Array<number|string>} billIDs
     * @returns {Promise>}
     */
    async getPaymentsByBillIDs(billIDs, requireNorm = false) 
    {
        const BILL_TC = FinancialService.BILL_SRV_TC;
        const PAYMENT_TC = FinancialService.PAYMENT_SRV_TC; const PAYMENT_TN = FinancialService.PAYMENT_SRV_TN;

        let normIds;
        if (requireNorm === true)   { normIds = FinancialService.normalizePositiveIDs(billIDs); }
        else                        { normIds = billIDs; }

        /** @type {Map<number, PaymentRecord>} */ const paymentsByBillID = new Map();
        if (normIds.length === 0) return paymentsByBillID;

        const billCol = PAYMENT_TC?.billID ?? BILL_TC.billID ?? "billID";
        const placeholders = normIds.map(() => "?").join(", ");

        const sql = `SELECT p.* FROM ${PAYMENT_TN} p WHERE p.${billCol} IN (${placeholders})`;

        const rows = await this.runQuery(sql, normIds);
        for (const row of rows || []) 
        {
            const bid = sanitizeInteger(row[billCol] ?? row.billID, true);
            if (bid && !paymentsByBillID.has(bid)) { paymentsByBillID.set(bid, row); }
        }

        return paymentsByBillID;
    }

    /** Fetches a batch of bills for a flooring request along with optional sub-sections.
     * @param {number|string} requestID
     * @param {number|string} [batch=1]
     * @param {BillSectionFlags} [flags={}]
     * @returns {Promise<BillDetailsBundle[]>}
     */
    async getRequestBillDetails(requestID, batch = 1, flags = {}) 
    {
        const BILL_TC = FinancialService.BILL_SRV_TC;                   const BILL_TN = FinancialService.BILL_SRV_TN;
        const ORDER_TC = FinancialService.INSTALLATION_ORDER_SRV_TC;    const ORDER_TN = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC;                 const QUOTE_TN = FinancialService.QUOTE_SRV_TN;

        const cleanRequestID = requestID != null && String(requestID).trim() !== "" ? sanitizeInteger(requestID, true): null;
        if (!cleanRequestID) return [];

        const cleanBatch = fixBatch(batch); const offset = (cleanBatch - 1) * quoteBillBatchQuantity;

        const billIDCol = BILL_TC.billID ?? "billID";
        const orderIDCol = BILL_TC.orderID ?? ORDER_TC.orderID ?? "orderID";

        const includeOverview = flags.overview !== false;
        const includeItems = flags.items !== false;
        const includePayment = flags.payment !== false;
        const includeNegotiations = flags.negotiations === true;

        // There is no request ID on the bills table, only the order ID
        const selectClause = includeOverview ? "b.*" : `b.${billIDCol}, b.${orderIDCol}`;
        const billsSql = `SELECT ${selectClause} FROM ${BILL_TN} b
            INNER JOIN ${ORDER_TN} io ON b.${orderIDCol} = io.${orderIDCol} INNER JOIN ${QUOTE_TN} q ON io.${ORDER_TC.quoteID} = q.${QUOTE_TC.quoteID} WHERE q.${QUOTE_TC.requestID} = ?
            ORDER BY b.${BILL_TC.generatedAt} DESC, b.${billIDCol} DESC LIMIT ? OFFSET ?
        `;

        const bills = await this.runQuery(billsSql, [cleanRequestID, quoteBillBatchQuantity, offset]);
        if (!Array.isArray(bills) || bills.length === 0) return [];

        const rawBillIDs = bills.map((b) => sanitizeInteger(b[billIDCol] ?? b.billID, true)).filter(Boolean);
        const dedupBillIDs = (includeItems || includePayment || includeNegotiations) ? FinancialService.normalizePositiveIDs(rawBillIDs): [];

        const [itemsMap, paymentsMap, negotiationsMap] = await Promise.all([
            includeItems ? this.getBillItemsByBillIDs(dedupBillIDs): Promise.resolve(new Map()),
            includePayment ? this.getPaymentsByBillIDs(dedupBillIDs): Promise.resolve(new Map()),
            includeNegotiations ? this.getNegotiationsByQuoteBillIDs(dedupBillIDs, false) : Promise.resolve(new Map())
        ]);

        /** @type {BillDetailsBundle[]} */
        return bills.map((b) => {
            const bid = sanitizeInteger(b[billIDCol] ?? b.billID, true);
            return {
                bill: includeOverview ? b : null,
                items: includeItems && bid ? (itemsMap.get(bid) ?? []) : [],
                payment: includePayment && bid ? (paymentsMap.get(bid) ?? null) : null,
                negotiations: includeNegotiations && bid ? (negotiationsMap.get(bid) ?? []) : []
            };
        });
    }

    /** Returns the total number of bills associated with a flooring request.
     * @param {number|string|null|undefined} requestID
     * @returns {Promise<number>}
     */
    async getTotalRequestBills(requestID) 
    {
        const BILL_TC = FinancialService.BILL_SRV_TC;                   const BILL_TN = FinancialService.BILL_SRV_TN;
        const ORDER_TC = FinancialService.INSTALLATION_ORDER_SRV_TC;    const ORDER_TN = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC;                 const QUOTE_TN = FinancialService.QUOTE_SRV_TN;

        const cleanRequestID = requestID != null && String(requestID).trim() !== "" ? sanitizeInteger(requestID, true): null;
        if (!cleanRequestID) return 0;

        const orderIDCol = BILL_TC.orderID ?? ORDER_TC.orderID ?? "orderID";
        const orderQuoteCol = ORDER_TC.quoteID ?? QUOTE_TC.quoteID ?? "quoteID";
        const quoteIDCol = QUOTE_TC.quoteID ?? "quoteID";
        const quoteRequestCol = QUOTE_TC.requestID ?? "requestID";

        const sql = `SELECT COUNT(*) AS total FROM ${BILL_TN} b
            INNER JOIN ${ORDER_TN} io ON b.${orderIDCol} = io.${orderIDCol}
            INNER JOIN ${QUOTE_TN} q ON io.${orderQuoteCol} = q.${quoteIDCol}
            WHERE q.${quoteRequestCol} = ?
        `;

        const rows = await this.runQuery(sql, [cleanRequestID]);
        const total = Number(rows?.[0]?.total ?? 0);

        return Number.isFinite(total) ? total : 0;
    }

    // #endregion OPERATIONAL FUNCTIONS
    
    // #endregion

    // #region NEGOTIATION TABLE
    static NEGOTIATION_SRV_TN = NEGOTIATION_TN;
    static NEGOTIATION_SRV_TC = NEGOTIATION_TC;
    static ALLOWED_NEGOTIATION_COLUMNS_SET = new Set(Object.values(this.NEGOTIATION_SRV_TC));
    static ALLOWED_NEGOTIATION_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_NEGOTIATION_COLUMNS_SET);
        updateSet.delete(this.NEGOTIATION_SRV_TC.negotiationID);
        return updateSet;
    })();    

    // Helper strictly for pagination on SELECT queries
    returnOffsetSTMT_Negotiation( page = 1, sortColumn = FinancialService.NEGOTIATION_SRV_TC.negotiationID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }

    // #region HELPER UPDATE FUNCS
    #transformersNegotiationMap = new Map([
        // Nullable FKs: allow null when clearing one owner, or sanitize IDs when provided
        [FinancialService.NEGOTIATION_SRV_TC.quoteID, (val) => this.#transformNullableID(val)],
        [FinancialService.NEGOTIATION_SRV_TC.billID, (val) => this.#transformNullableID(val)],
        [FinancialService.NEGOTIATION_SRV_TC.sender, (val) => this.#transformNegotiationSender(val)],
        [FinancialService.NEGOTIATION_SRV_TC.createdAt, (val) => sanitizeDateValue(val)],
        [FinancialService.NEGOTIATION_SRV_TC.messageText, (val) => this.#transformNegotiationMessage(val)]
    ]);

    #transformNegotiationSender(val) 
    {
        val = sanitizeString(val);
        if (typeof val !== 'string') return undefined;

        const sender = val.trim().toLowerCase();
        return Object.values(ROLES).includes(sender) ? sender: undefined;
    }

    #transformNegotiationMessage(val) 
    {
        if (typeof val !== 'string') return undefined;
        
        val = val.trim();
        return val.length > 0 ? val: undefined;
    }
    // #endregion HELPER UPDATE FUNCS

    // #region OPERATIONAL FUNCTIONS

    /** Returns negotiation messages grouped by quoteID or billID for the given IDs.
     * @param {Array<number|string>} IDs
     * @param {boolean} [searchQuote=true] 
     * @param {boolean} [requireNorm=false] 
     * @returns {Promise>}
    */
    async getNegotiationsByQuoteBillIDs(IDs, searchQuote = true, requireNorm = false) 
    {
        const QUOTE_TC = FinancialService.QUOTE_SRV_TC;         const BILL_TC = FinancialService.BILL_SRV_TC;
        const NEG_TC = FinancialService.NEGOTIATION_SRV_TC;     const NEG_TN = FinancialService.NEGOTIATION_SRV_TN;

        let normIds;
        if (requireNorm === true)   { normIds = FinancialService.normalizePositiveIDs(IDs); }
        else                        { normIds = IDs; }

        /** @type {Map<number, NegotiationRecord[]>} */ const negotiationsByQuoteBillID = new Map();
        if (normIds.length === 0) return negotiationsByQuoteBillID;

        const quoteCol = NEG_TC.quoteID ?? QUOTE_TC.quoteID; const billCol = NEG_TC.billID ?? BILL_TC.billID;
        const selectCol = searchQuote === false ? billCol: quoteCol;
        const createdCol = NEG_TC.createdAt;
        const idCol = NEG_TC.negotiationID;
        const placeholders = normIds.map(() => "?").join(", ");

        const sql = `SELECT n.* FROM ${NEG_TN} n WHERE n.${selectCol} IN (${placeholders}) ORDER BY n.${createdCol} ASC, n.${selectCol} ASC, n.${idCol} ASC`;

        const rows = await this.runQuery(sql, normIds);
        for (const row of rows || []) 
        {
            const qid = sanitizeInteger(row[selectCol], true);   // the quote ID or bill ID, whichever was searched
            if (!qid) continue;

            if (!negotiationsByQuoteBillID.has(qid)) negotiationsByQuoteBillID.set(qid, []);
            negotiationsByQuoteBillID.get(qid).push(row);
        }

        return negotiationsByQuoteBillID;
    }


    // #endregion OPERATIONAL FUNCTIONS
    
    // #endregion

    // #region PAYMENT TABLE
    static PAYMENT_SRV_TN = PAYMENT_TN;
    static PAYMENT_SRV_TC = PAYMENT_TC;
    static ALLOWED_PAYMENT_COLUMNS_SET = new Set(Object.values(this.PAYMENT_SRV_TC));
    static ALLOWED_PAYMENT_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_PAYMENT_COLUMNS_SET);
        // Primary key / FK billID identifies the payment record and should not be directly updated
        updateSet.delete(this.PAYMENT_SRV_TC.billID);
        return updateSet;
    })();

    // Helper strictly for pagination on SELECT queries
    returnOffsetSTMT_Payment(page = 1, sortColumn = FinancialService.PAYMENT_SRV_TC.billID, isAscending = true ) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }

    // #region HELPER UPDATE FUNCS
    #transformersPaymentMap = new Map([
        [FinancialService.PAYMENT_SRV_TC.paidAt, (val) => sanitizeDateValue(val)]
    ]);

    // #endregion HELPER UPDATE FUNCS

    // #region OPERATIONAL FUNCTIONS



    // #endregion OPERATIONAL FUNCTIONS

    // #endregion

    // #region QUOTE WORKFLOW (Part B: create, edit, revise, withdraw, accept/reject, negotiation messages)
    // A quote is "open" while the client can still answer it. Anna sends a quote (pending); a client's message on it
    // marks it countered; Anna either edits it, sends a revised version (the old one becomes superseded) or withdraws it
    // (cancelled); the client accepts it (which creates the installation order) or rejects it.
    static OPEN_QUOTE_STATUSES = Object.freeze([ 'pending', 'countered' ]);
    static QUOTE_ITEM_TYPES = Object.freeze([ 'material', 'removal', 'labor', 'underlayment', 'trim', 'stairs', 'delivery', 'charge', 'discount' ]);
    static MAX_QUOTE_ITEMS = 50;
    static MAX_MESSAGE_LENGTH = 2000;
    static #MAX_AMOUNT = 99999999.99;

    /** 'YYYY-MM-DD' from a date input, or undefined if it isn't a real date. Kept as text so it can't shift a day. */
    static #dateText(val)
    {
        if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return undefined;
        const text = val.trim();
        const [y, m, d] = text.split('-').map(Number);
        const check = new Date(Date.UTC(y, m - 1, d));
        return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d ? text : undefined;
    }

    /** A DATE column as read from MySQL (Date at local midnight, or text) -> 'YYYY-MM-DD', or null. */
    static #storedDateText(val)
    {
        if (val === null || val === undefined || val === '') return null;
        if (val instanceof Date)
        {
            const pad = (n) => String(n).padStart(2, '0');
            return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}`;
        }
        return String(val).slice(0, 10);
    }

    static #money(val)
    {
        if (val === null || val === undefined || (typeof val === 'string' && val.trim() === '')) return undefined;
        const num = Number(val);
        if (!Number.isFinite(num) || Math.abs(num) > FinancialService.#MAX_AMOUNT) return undefined;
        return Math.round(num * 100) / 100;
    }

    /** Checks the quote's dates and note. With partial = true only the fields present in `raw` are checked and returned.
     * @returns {{ values: Object } | { errors: string[] }} */
    #prepareQuoteDetails(raw = {}, { partial = false, current = null } = {})
    {
        const Q = FinancialService.QUOTE_SRV_TC;
        const has = (col) => raw && Object.prototype.hasOwnProperty.call(raw, col);
        const values = {}; const errors = [];

        if (!partial || has(Q.proposedStartDate))
        {
            const start = FinancialService.#dateText(raw[Q.proposedStartDate]);
            if (!start) errors.push('Enter a valid proposed start date.'); else values[Q.proposedStartDate] = start;
        }
        if (!partial || has(Q.proposedEndDate))
        {
            const rawEnd = raw[Q.proposedEndDate];
            const end = rawEnd === undefined || rawEnd === null || rawEnd === '' ? null : FinancialService.#dateText(rawEnd);
            if (end === undefined) errors.push('The proposed end date is not a valid date.'); else values[Q.proposedEndDate] = end;
        }
        if (!partial || has(Q.note))
        {
            const note = raw[Q.note];
            if (note !== undefined && note !== null && typeof note !== 'string') errors.push('The note must be text.');
            else values[Q.note] = typeof note === 'string' && note.trim() !== '' ? note.trim().slice(0, 5000) : null;
        }

        const start = values[Q.proposedStartDate] ?? FinancialService.#storedDateText(current?.[Q.proposedStartDate]);
        const end = has(Q.proposedEndDate) || !partial ? values[Q.proposedEndDate] : FinancialService.#storedDateText(current?.[Q.proposedEndDate]);
        if (!errors.length && start && end && end < start) errors.push('The proposed end date cannot be before the start date.');

        return errors.length ? { errors } : { values };
    }

    /** Checks the line items sent from the quote editor and numbers them 1, 2, 3...
     * Each: { itemType, description, baseQuantity, wastePct (optional, 0-100), unitPrice, productID (required for material) }
     * @returns {Promise<{ items: Object[] } | { errors: string[] }>} */
    async #prepareQuoteItems(rawItems)
    {
        const I = FinancialService.QUOTE_ITEM_SRV_TC;
        if (!Array.isArray(rawItems) || rawItems.length === 0) return { errors: [ 'Add at least one line item.' ] };
        if (rawItems.length > FinancialService.MAX_QUOTE_ITEMS) return { errors: [ `A quote can have at most ${FinancialService.MAX_QUOTE_ITEMS} line items.` ] };

        const items = []; const errors = [];
        rawItems.forEach((raw, index) => {
            const label = `Line ${index + 1}`;
            raw = raw && typeof raw === 'object' ? raw : {};

            const itemType = typeof raw[I.itemType] === 'string' ? raw[I.itemType].trim().toLowerCase() : '';
            if (!FinancialService.QUOTE_ITEM_TYPES.includes(itemType)) { errors.push(`${label}: choose a valid item type.`); return; }

            const description = typeof raw[I.description] === 'string' ? raw[I.description].trim().slice(0, 500) : '';
            if (!description) errors.push(`${label}: enter a description.`);

            const baseQuantity = FinancialService.#money(raw[I.baseQuantity]);
            if (baseQuantity === undefined || baseQuantity <= 0) errors.push(`${label}: the quantity must be greater than 0.`);

            const wasteRaw = raw[I.wastePct];
            const wastePct = wasteRaw === undefined || wasteRaw === null || wasteRaw === '' ? 0 : FinancialService.#money(wasteRaw);
            if (wastePct === undefined || wastePct < 0 || wastePct > 100) errors.push(`${label}: waste % must be between 0 and 100.`);

            const unitPrice = FinancialService.#money(raw[I.unitPrice]);
            if (unitPrice === undefined) errors.push(`${label}: enter a unit price.`);
            else if (itemType === 'discount' && unitPrice > 0) errors.push(`${label}: a discount's unit price must be 0 or negative (e.g. -150).`);
            else if (itemType !== 'discount' && unitPrice < 0) errors.push(`${label}: the unit price cannot be negative (use a discount line instead).`);

            const productRaw = raw[I.productID];
            const productID = productRaw === undefined || productRaw === null || productRaw === '' ? null : sanitizeInteger(productRaw, true);
            if (productID !== null && typeof productID !== 'number') errors.push(`${label}: choose a valid product.`);
            else if (itemType === 'material' && !productID) errors.push(`${label}: a material line needs a product.`);

            items.push({ [I.lineNumber]: index + 1, [I.itemType]: itemType, [I.description]: description, [I.baseQuantity]: baseQuantity, [I.wastePct]: wastePct, [I.unitPrice]: unitPrice, [I.productID]: typeof productID === 'number' ? productID : null });
        });
        if (errors.length) return { errors };

        // Every product used must exist
        const productIDs = [...new Set(items.map((item) => item[I.productID]).filter(Boolean))];
        if (productIDs.length)
        {
            const rows = await this.runQuery(`SELECT productID FROM FlooringProduct WHERE productID IN (${productIDs.map(() => '?').join(', ')})`, productIDs);
            const found = new Set((rows ?? []).map((row) => Number(row.productID)));
            const missing = productIDs.filter((id) => !found.has(id));
            if (missing.length) return { errors: [ `Product ${missing.join(', ')} no longer exists. Choose another product.` ] };
        }
        return { items };
    }

    /** The quote with its request's owner and status, or null. */
    async getQuoteContext(quoteID)
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const id = sanitizeInteger(quoteID, true);
        if (!id) return null;
        const rows = await this.runQuery(`
            SELECT q.*, r.clientID AS requestClientID, r.status AS requestStatus,
                   EXISTS (SELECT 1 FROM ${QT} q2 WHERE q2.${Q.requestID} = q.${Q.requestID} AND q2.${Q.status} = 'accepted') AS requestHasAcceptedQuote
            FROM ${QT} q JOIN FlooringRequest r ON r.requestID = q.${Q.requestID}
            WHERE q.${Q.quoteID} = ? LIMIT 1`, [id]);
        if (!rows?.[0]) return null;
        rows[0].requestHasAcceptedQuote = Boolean(rows[0].requestHasAcceptedQuote);
        return rows[0];
    }

    /** Runs fn inside BEGIN/COMMIT on the shared connection, rolling back if it throws. */
    async #inTransaction(fn)
    {
        await this.runQuery('BEGIN;');
        try
        {
            const result = await fn();
            await this.runQuery('COMMIT;');
            return result;
        }
        catch (err)
        {
            try { await this.runQuery('ROLLBACK;'); } catch (rollbackErr) { console.error('ROLLBACK failed:', rollbackErr); }
            throw err;
        }
    }

    /** A request Anna can still quote: it exists, is submitted or negotiating, and has no accepted quote. */
    async #checkRequestQuotable(requestID)
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const id = sanitizeInteger(requestID, true);
        if (!id) return { ok: false, status: 400, errors: [ 'Request ID is required.' ] };
        const rows = await this.runQuery(`
            SELECT r.requestID, r.status,
                   EXISTS (SELECT 1 FROM ${QT} q WHERE q.${Q.requestID} = r.requestID AND q.${Q.status} = 'accepted') AS hasAccepted
            FROM FlooringRequest r WHERE r.requestID = ? LIMIT 1`, [id]);
        const row = rows?.[0];
        if (!row) return { ok: false, status: 404, errors: [ 'Flooring request not found.' ] };
        if (!['submitted', 'negotiating'].includes(row.status) || Number(row.hasAccepted))
        { return { ok: false, status: 409, errors: [ `This request is ${row.status}${Number(row.hasAccepted) ? ' with an accepted quote' : ''}, so it can't get a new quote.` ] }; }
        return { ok: true, requestID: id };
    }

    /** Anna sends a quote with its line items. Any open quote on the request is superseded by it, and a submitted
     * request moves to negotiating. revisesQuoteID only checks that the quote being revised is still open.
     * @returns {Promise<{ok: true, quoteID: number} | {ok: false, status: number, errors: string[]}>} */
    async createQuote(requestID, details = {}, rawItems = [], { revisesQuoteID = null } = {})
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const I = FinancialService.QUOTE_ITEM_SRV_TC; const IT = FinancialService.QUOTE_ITEM_SRV_TN;
        const OPEN = FinancialService.OPEN_QUOTE_STATUSES;

        const request = await this.#checkRequestQuotable(requestID);
        if (!request.ok) return request;

        if (revisesQuoteID !== null && revisesQuoteID !== undefined && revisesQuoteID !== '')
        {
            const old = await this.getQuoteContext(revisesQuoteID);
            if (!old || Number(old[Q.requestID]) !== request.requestID) return { ok: false, status: 404, errors: [ 'The quote being revised was not found on this request.' ] };
            if (!OPEN.includes(old[Q.status])) return { ok: false, status: 409, errors: [ `Quote #${old[Q.quoteID]} is ${old[Q.status]}, so it can't be revised.` ] };
        }

        const detailsResult = this.#prepareQuoteDetails(details);
        const itemsResult = await this.#prepareQuoteItems(rawItems);
        const errors = [ ...(detailsResult.errors ?? []), ...(itemsResult.errors ?? []) ];
        if (errors.length) return { ok: false, status: 400, errors };

        const d = detailsResult.values;
        const quoteID = await this.#inTransaction(async () => {
            await this.runQuery(`UPDATE ${QT} SET ${Q.status} = 'superseded' WHERE ${Q.requestID} = ? AND ${Q.status} IN (${OPEN.map(() => '?').join(', ')})`, [request.requestID, ...OPEN]);

            const inserted = await this.runQuery(
                `INSERT INTO ${QT} (${Q.requestID}, ${Q.proposedStartDate}, ${Q.proposedEndDate}, ${Q.note}, ${Q.status}) VALUES (?, ?, ?, ?, 'pending')`,
                [request.requestID, d[Q.proposedStartDate], d[Q.proposedEndDate], d[Q.note]]);
            const newID = inserted.insertId;

            const cols = [I.quoteID, I.lineNumber, I.itemType, I.description, I.baseQuantity, I.wastePct, I.unitPrice, I.productID];
            await this.runQuery(
                `INSERT INTO ${IT} (${cols.join(', ')}) VALUES ${itemsResult.items.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}`,
                itemsResult.items.flatMap((item) => [newID, ...cols.slice(1).map((col) => item[col])]));

            await this.runQuery(`UPDATE FlooringRequest SET status = 'negotiating' WHERE requestID = ? AND status = 'submitted'`, [request.requestID]);
            return newID;
        });

        return { ok: true, quoteID };
    }

    /** Anna changes an open quote's proposed dates or note (send only what changed). Line items change through a revision. */
    async updateQuoteDetails(quoteID, changes = {})
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const quote = await this.getQuoteContext(quoteID);
        if (!quote) return { ok: false, status: 404, errors: [ 'Quote not found.' ] };
        if (!FinancialService.OPEN_QUOTE_STATUSES.includes(quote[Q.status])) return { ok: false, status: 409, errors: [ `This quote is ${quote[Q.status]}, so it can no longer change.` ] };

        const result = this.#prepareQuoteDetails(changes, { partial: true, current: quote });
        if (result.errors) return { ok: false, status: 400, errors: result.errors };
        const columns = Object.keys(result.values);
        if (!columns.length) return { ok: false, status: 400, errors: [ 'Nothing to update.' ] };

        await this.runQuery(`UPDATE ${QT} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE ${Q.quoteID} = ?`, [...columns.map((c) => result.values[c]), quote[Q.quoteID]]);
        return { ok: true, quoteID: quote[Q.quoteID] };
    }

    /** Anna withdraws an open quote (status cancelled). The request stays open for a new quote. */
    async withdrawQuote(quoteID)
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const quote = await this.getQuoteContext(quoteID);
        if (!quote) return { ok: false, status: 404, errors: [ 'Quote not found.' ] };
        if (!FinancialService.OPEN_QUOTE_STATUSES.includes(quote[Q.status])) return { ok: false, status: 409, errors: [ `This quote is ${quote[Q.status]}, so it can't be withdrawn.` ] };

        await this.runQuery(`UPDATE ${QT} SET ${Q.status} = 'cancelled' WHERE ${Q.quoteID} = ?`, [quote[Q.quoteID]]);
        return { ok: true, quoteID: quote[Q.quoteID] };
    }

    /** The owning client accepts or rejects an open quote. Accepting, in one transaction: the quote becomes accepted,
     * any other open quote is superseded, the installation order is created (scheduled), and the request becomes accepted.
     * @param {'accept'|'reject'} decision */
    async respondToQuote(quoteID, clientID, decision)
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC; const OT = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const OPEN = FinancialService.OPEN_QUOTE_STATUSES;

        if (decision !== 'accept' && decision !== 'reject') return { ok: false, status: 400, errors: [ 'Choose accept or reject.' ] };
        const quote = await this.getQuoteContext(quoteID);
        if (!quote || Number(quote.requestClientID) !== sanitizeInteger(clientID, true)) return { ok: false, status: 404, errors: [ 'Quote not found.' ] };
        if (!OPEN.includes(quote[Q.status])) return { ok: false, status: 409, errors: [ `This quote is ${quote[Q.status]}, so it can no longer be ${decision}ed.` ] };
        if (!['submitted', 'negotiating'].includes(quote.requestStatus) || quote.requestHasAcceptedQuote)
        { return { ok: false, status: 409, errors: [ `This request is ${quote.requestStatus}, so its quotes can no longer be answered.` ] }; }

        if (decision === 'reject')
        {
            await this.runQuery(`UPDATE ${QT} SET ${Q.status} = 'rejected' WHERE ${Q.quoteID} = ?`, [quote[Q.quoteID]]);
            return { ok: true, quoteID: quote[Q.quoteID], status: 'rejected' };
        }

        const orderID = await this.#inTransaction(async () => {
            await this.runQuery(`UPDATE ${QT} SET ${Q.status} = 'accepted', ${Q.acceptedAt} = NOW() WHERE ${Q.quoteID} = ?`, [quote[Q.quoteID]]);
            await this.runQuery(`UPDATE ${QT} SET ${Q.status} = 'superseded' WHERE ${Q.requestID} = ? AND ${Q.quoteID} <> ? AND ${Q.status} IN (${OPEN.map(() => '?').join(', ')})`,
                [quote[Q.requestID], quote[Q.quoteID], ...OPEN]);
            const order = await this.runQuery(`INSERT INTO ${OT} (${O.quoteID}, ${O.status}) VALUES (?, 'scheduled')`, [quote[Q.quoteID]]);
            await this.runQuery(`UPDATE FlooringRequest SET status = 'accepted' WHERE requestID = ?`, [quote[Q.requestID]]);
            return order.insertId;
        });
        return { ok: true, quoteID: quote[Q.quoteID], status: 'accepted', orderID };
    }

    /** Adds a negotiation message to an open quote. sender is 'client' or 'contractor' (from the session, never the form).
     * A client's message on a pending quote marks it countered, so Anna sees it needs an answer.
     * Bills get the same messages in Part C. */
    async addQuoteMessage(quoteID, sender, clientID, messageText)
    {
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const N = FinancialService.NEGOTIATION_SRV_TC; const NT = FinancialService.NEGOTIATION_SRV_TN;

        const quote = await this.getQuoteContext(quoteID);
        if (!quote || (sender === 'client' && Number(quote.requestClientID) !== sanitizeInteger(clientID, true)))
        { return { ok: false, status: 404, errors: [ 'Quote not found.' ] }; }
        if (!FinancialService.OPEN_QUOTE_STATUSES.includes(quote[Q.status])) return { ok: false, status: 409, errors: [ `This quote is ${quote[Q.status]}, so its negotiation is closed.` ] };

        const text = typeof messageText === 'string' ? messageText.trim() : '';
        if (!text) return { ok: false, status: 400, errors: [ 'Type a message first.' ] };
        if (text.length > FinancialService.MAX_MESSAGE_LENGTH) return { ok: false, status: 400, errors: [ `Messages can be at most ${FinancialService.MAX_MESSAGE_LENGTH} characters.` ] };

        const inserted = await this.runQuery(`INSERT INTO ${NT} (${N.quoteID}, ${N.sender}, ${N.messageText}) VALUES (?, ?, ?)`, [quote[Q.quoteID], sender, text]);
        if (sender === 'client' && quote[Q.status] === 'pending')
        { await this.runQuery(`UPDATE ${QT} SET ${Q.status} = 'countered' WHERE ${Q.quoteID} = ? AND ${Q.status} = 'pending'`, [quote[Q.quoteID]]); }

        return { ok: true, negotiationID: inserted.insertId };
    }

    /** Products for the quote editor's dropdown: every product with its price and pricing unit. */
    async getQuoteProductOptions()
    { return this.runQuery(`SELECT productID, productName, manufacturer, categoryName, unitPrice, pricingUnit FROM FlooringProduct ORDER BY categoryName, productName`); }

    // #endregion QUOTE WORKFLOW

    // #region ORDER & BILLING WORKFLOW (Part C: record the job, bill it, disputes, payment)
    // The order is created (scheduled) when the client accepts a quote. Anna moves it to in_progress and then completed,
    // recording the material actually used per product first (query 7 compares it with the quote). Completing the order
    // completes the request. Anna then sends the bill; the client can dispute it (with a message) and Anna sends a revised
    // bill (the old one becomes superseded). The client pays an unpaid or disputed bill with the card on file; the
    // trg_payment_mark_paid trigger marks it paid.
    static ORDER_STATUSES = Object.freeze([ 'scheduled', 'in_progress', 'completed', 'canceled' ]);
    static FINAL_ORDER_STATUSES = Object.freeze([ 'completed', 'canceled' ]);
    static OPEN_BILL_STATUSES = Object.freeze([ 'unpaid', 'disputed' ]);
    static BILL_ITEM_TYPES = Object.freeze([ 'material', 'removal', 'labor', 'underlayment', 'trim', 'stairs', 'delivery',
        'additional_material', 'subfloor_repair', 'additional_labor', 'upgrade', 'charge', 'discount', 'credit' ]);
    static MAX_BILL_ITEMS = 60;

    /** Today on the server as 'YYYY-MM-DD' (local time, like MySQL's CURDATE()). */
    static #todayText() { return FinancialService.#storedDateText(new Date()); }

    /** The order with its accepted quote, request and owner, or null. */
    async getOrderContext(orderID)
    {
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC; const OT = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const id = sanitizeInteger(orderID, true);
        if (!id) return null;
        const rows = await this.runQuery(`
            SELECT o.*, q.${Q.requestID} AS requestID, r.clientID AS requestClientID, r.status AS requestStatus
            FROM ${OT} o
            JOIN ${QT} q ON q.${Q.quoteID} = o.${O.quoteID}
            JOIN FlooringRequest r ON r.requestID = q.${Q.requestID}
            WHERE o.${O.orderID} = ? LIMIT 1`, [id]);
        return rows?.[0] ?? null;
    }

    /** The material products of the order's accepted quote, with the estimated amounts (base quantity and quantity with
     * waste), and what Anna recorded as used so far. Query 7 compares actualQuantityUsed with estimatedQuantity. */
    async getOrderMaterialUsage(orderID)
    {
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC;
        const U = FinancialService.ORDER_MATERIAL_USAGE_SRV_TC; const UT = FinancialService.ORDER_MATERIAL_USAGE_SRV_TN;
        const I = FinancialService.QUOTE_ITEM_SRV_TC; const IT = FinancialService.QUOTE_ITEM_SRV_TN;

        const order = await this.getOrderContext(orderID);
        if (!order) return null;

        const planned = await this.runQuery(`
            SELECT qi.${I.productID} AS productID, p.productName, p.pricingUnit,
                   SUM(qi.${I.baseQuantity}) AS estimatedBaseQuantity, SUM(qi.${I.quantity}) AS estimatedQuantity, MAX(qi.${I.unitPrice}) AS unitPrice
            FROM ${IT} qi JOIN FlooringProduct p ON p.productID = qi.${I.productID}
            WHERE qi.${I.quoteID} = ? AND qi.${I.itemType} = 'material'
            GROUP BY qi.${I.productID}, p.productName, p.pricingUnit
            ORDER BY MIN(qi.${I.lineNumber})`, [order[O.quoteID]]);
        const usage = await this.runQuery(`
            SELECT u.*, p.productName, p.pricingUnit FROM ${UT} u JOIN FlooringProduct p ON p.productID = u.${U.productID}
            WHERE u.${U.orderID} = ? ORDER BY p.productName`, [order[O.orderID]]);
        return { order, planned: planned ?? [], usage: usage ?? [] };
    }

    /** Anna records the material used on the order (replaces what was recorded before). Only while the order is open.
     * @param {{productID, installedSqFt, actualQuantityUsed}[]} rows */
    async setOrderMaterialUsage(orderID, rows = [])
    {
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC;
        const U = FinancialService.ORDER_MATERIAL_USAGE_SRV_TC; const UT = FinancialService.ORDER_MATERIAL_USAGE_SRV_TN;

        const order = await this.getOrderContext(orderID);
        if (!order) return { ok: false, status: 404, errors: [ 'Installation order not found.' ] };
        if (FinancialService.FINAL_ORDER_STATUSES.includes(order[O.status])) return { ok: false, status: 409, errors: [ `This order is ${order[O.status]}, so its material usage can no longer change.` ] };
        if (!Array.isArray(rows) || rows.length > 30) return { ok: false, status: 400, errors: [ 'Send at most 30 material rows.' ] };

        const clean = []; const errors = []; const seen = new Set();
        rows.forEach((raw, index) => {
            const label = `Row ${index + 1}`;
            const productID = sanitizeInteger(raw?.[U.productID], true);
            const installed = FinancialService.#money(raw?.[U.installedSqFt]);
            const used = FinancialService.#money(raw?.[U.actualQuantityUsed]);
            if (typeof productID !== 'number') { errors.push(`${label}: choose a product.`); return; }
            if (seen.has(productID)) { errors.push(`${label}: product ${productID} is listed twice.`); return; }
            seen.add(productID);
            if (installed === undefined || installed <= 0) errors.push(`${label}: installed sq ft must be greater than 0.`);
            if (used === undefined || used <= 0) errors.push(`${label}: the quantity used must be greater than 0.`);
            clean.push([productID, installed, used]);
        });
        if (errors.length) return { ok: false, status: 400, errors };

        if (clean.length)
        {
            const ids = clean.map((row) => row[0]);
            const found = await this.runQuery(`SELECT productID FROM FlooringProduct WHERE productID IN (${ids.map(() => '?').join(', ')})`, ids);
            const foundIDs = new Set((found ?? []).map((row) => Number(row.productID)));
            const missing = ids.filter((id) => !foundIDs.has(id));
            if (missing.length) return { ok: false, status: 400, errors: [ `Product ${missing.join(', ')} doesn't exist.` ] };
        }

        await this.#inTransaction(async () => {
            await this.runQuery(`DELETE FROM ${UT} WHERE ${U.orderID} = ?`, [order[O.orderID]]);
            if (clean.length)
            {
                await this.runQuery(`INSERT INTO ${UT} (${U.orderID}, ${U.productID}, ${U.installedSqFt}, ${U.actualQuantityUsed}) VALUES ${clean.map(() => '(?, ?, ?, ?)').join(', ')}`,
                    clean.flatMap((row) => [order[O.orderID], ...row]));
            }
        });
        return { ok: true, orderID: order[O.orderID] };
    }

    /** Anna updates the order: actual installation date, completion date, notes, status (send only what changed).
     * in_progress needs an installation date; completed needs both dates (not in the future) and the material used for
     * every material product of the quote. Completing completes the request; canceling cancels it (one transaction). */
    async updateOrder(orderID, changes = {})
    {
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC; const OT = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const order = await this.getOrderContext(orderID);
        if (!order) return { ok: false, status: 404, errors: [ 'Installation order not found.' ] };
        if (FinancialService.FINAL_ORDER_STATUSES.includes(order[O.status])) return { ok: false, status: 409, errors: [ `This order is ${order[O.status]}, so it can no longer change.` ] };

        const has = (col) => changes && Object.prototype.hasOwnProperty.call(changes, col);
        const updates = {}; const errors = [];
        const dateField = (col, name) => {
            if (!has(col)) return;
            const raw = changes[col];
            const val = raw === null || raw === '' ? null : FinancialService.#dateText(raw);
            if (val === undefined) errors.push(`The ${name} is not a valid date.`); else updates[col] = val;
        };
        dateField(O.actualInstallationDate, 'installation date');
        dateField(O.completionDate, 'completion date');
        if (has(O.completionNotes))
        {
            const notes = changes[O.completionNotes];
            if (notes !== null && notes !== undefined && typeof notes !== 'string') errors.push('Completion notes must be text.');
            else updates[O.completionNotes] = typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 5000) : null;
        }
        if (has(O.status))
        {
            if (!FinancialService.ORDER_STATUSES.includes(changes[O.status])) errors.push('Choose a valid order status.');
            else updates[O.status] = changes[O.status];
        }
        if (errors.length) return { ok: false, status: 400, errors };
        if (!Object.keys(updates).length) return { ok: false, status: 400, errors: [ 'Nothing to update.' ] };

        // Check the order as it will be after the change
        const status = updates[O.status] ?? order[O.status];
        const installed = has(O.actualInstallationDate) ? updates[O.actualInstallationDate] : FinancialService.#storedDateText(order[O.actualInstallationDate]);
        const completed = has(O.completionDate) ? updates[O.completionDate] : FinancialService.#storedDateText(order[O.completionDate]);
        const today = FinancialService.#todayText();

        if (installed && completed && completed < installed) errors.push('The completion date cannot be before the installation date.');
        if (completed && status !== 'completed') errors.push('Set a completion date only when marking the order completed.');
        if ((status === 'in_progress' || status === 'completed') && !installed) errors.push(`Enter the actual installation date before marking the order ${status === 'completed' ? 'completed' : 'in progress'}.`);
        if ((status === 'in_progress' || status === 'completed') && installed && installed > today) errors.push('The installation date cannot be in the future for a job that has started.');
        if (status === 'completed')
        {
            if (!completed) errors.push('Enter the completion date to mark the order completed.');
            else if (completed > today) errors.push('The completion date cannot be in the future.');

            const materials = await this.getOrderMaterialUsage(order[O.orderID]);
            const recorded = new Set(materials.usage.map((row) => Number(row.productID)));
            const missing = materials.planned.filter((row) => !recorded.has(Number(row.productID)));
            if (missing.length) errors.push(`Record the material used for ${missing.map((row) => row.productName).join(', ')} before completing the order.`);
        }
        if (errors.length) return { ok: false, status: 400, errors };

        const columns = Object.keys(updates);
        await this.#inTransaction(async () => {
            await this.runQuery(`UPDATE ${OT} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE ${O.orderID} = ?`, [...columns.map((c) => updates[c]), order[O.orderID]]);
            if (status === 'completed' && order[O.status] !== 'completed')
            { await this.runQuery(`UPDATE FlooringRequest SET status = 'completed' WHERE requestID = ?`, [order.requestID]); }
            if (status === 'canceled' && order[O.status] !== 'canceled')
            { await this.runQuery(`UPDATE FlooringRequest SET status = 'cancelled' WHERE requestID = ?`, [order.requestID]); }
        });
        return { ok: true, orderID: order[O.orderID], status };
    }

    /** The bill with its order, request and owner, or null. */
    async getBillContext(billID)
    {
        const B = FinancialService.BILL_SRV_TC; const BT = FinancialService.BILL_SRV_TN;
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC; const OT = FinancialService.INSTALLATION_ORDER_SRV_TN;
        const Q = FinancialService.QUOTE_SRV_TC; const QT = FinancialService.QUOTE_SRV_TN;
        const id = sanitizeInteger(billID, true);
        if (!id) return null;
        const rows = await this.runQuery(`
            SELECT b.*, o.${O.status} AS orderStatus, q.${Q.requestID} AS requestID, r.clientID AS requestClientID
            FROM ${BT} b
            JOIN ${OT} o ON o.${O.orderID} = b.${B.orderID}
            JOIN ${QT} q ON q.${Q.quoteID} = o.${O.quoteID}
            JOIN FlooringRequest r ON r.requestID = q.${Q.requestID}
            WHERE b.${B.billID} = ? LIMIT 1`, [id]);
        return rows?.[0] ?? null;
    }

    /** Checks bill lines from the bill editor and numbers them 1, 2, 3...
     * Each: { itemType, description, quantity, unitPrice } (discounts and credits are 0 or negative). */
    #prepareBillItems(rawItems)
    {
        const I = FinancialService.BILL_ITEM_SRV_TC;
        if (!Array.isArray(rawItems) || rawItems.length === 0) return { errors: [ 'Add at least one line item.' ] };
        if (rawItems.length > FinancialService.MAX_BILL_ITEMS) return { errors: [ `A bill can have at most ${FinancialService.MAX_BILL_ITEMS} line items.` ] };

        const items = []; const errors = [];
        rawItems.forEach((raw, index) => {
            const label = `Line ${index + 1}`;
            raw = raw && typeof raw === 'object' ? raw : {};
            const itemType = typeof raw[I.itemType] === 'string' ? raw[I.itemType].trim().toLowerCase() : '';
            if (!FinancialService.BILL_ITEM_TYPES.includes(itemType)) { errors.push(`${label}: choose a valid item type.`); return; }
            const description = typeof raw[I.description] === 'string' ? raw[I.description].trim().slice(0, 500) : '';
            if (!description) errors.push(`${label}: enter a description.`);
            const quantity = FinancialService.#money(raw[I.quantity]);
            if (quantity === undefined || quantity <= 0) errors.push(`${label}: the quantity must be greater than 0.`);
            const unitPrice = FinancialService.#money(raw[I.unitPrice]);
            const negativeType = itemType === 'discount' || itemType === 'credit';
            if (unitPrice === undefined) errors.push(`${label}: enter a unit price.`);
            else if (negativeType && unitPrice > 0) errors.push(`${label}: a ${itemType}'s unit price must be 0 or negative (e.g. -150).`);
            else if (!negativeType && unitPrice < 0) errors.push(`${label}: the unit price cannot be negative (use a discount or credit line instead).`);
            items.push({ [I.lineNumber]: index + 1, [I.itemType]: itemType, [I.description]: description, [I.quantity]: quantity, [I.unitPrice]: unitPrice });
        });
        return errors.length ? { errors } : { items };
    }

    async #insertBill(orderID, items)
    {
        const B = FinancialService.BILL_SRV_TC; const BT = FinancialService.BILL_SRV_TN;
        const I = FinancialService.BILL_ITEM_SRV_TC; const IT = FinancialService.BILL_ITEM_SRV_TN;
        const inserted = await this.runQuery(`INSERT INTO ${BT} (${B.orderID}, ${B.status}) VALUES (?, 'unpaid')`, [orderID]);
        const billID = inserted.insertId;
        const cols = [I.billID, I.lineNumber, I.itemType, I.description, I.quantity, I.unitPrice];
        await this.runQuery(`INSERT INTO ${IT} (${cols.join(', ')}) VALUES ${items.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}`,
            items.flatMap((item) => [billID, ...cols.slice(1).map((col) => item[col])]));
        return billID;
    }

    /** Anna sends the bill for a completed order. An order has one current bill; changes go through a revision. */
    async createBill(orderID, rawItems = [])
    {
        const O = FinancialService.INSTALLATION_ORDER_SRV_TC;
        const B = FinancialService.BILL_SRV_TC; const BT = FinancialService.BILL_SRV_TN;
        const order = await this.getOrderContext(orderID);
        if (!order) return { ok: false, status: 404, errors: [ 'Installation order not found.' ] };
        if (order[O.status] !== 'completed') return { ok: false, status: 409, errors: [ `The order is ${String(order[O.status]).replace('_', ' ')}. Mark it completed before sending the bill.` ] };

        const current = await this.runQuery(`SELECT ${B.billID}, ${B.status} FROM ${BT} WHERE ${B.orderID} = ? AND ${B.status} <> 'superseded' LIMIT 1`, [order[O.orderID]]);
        if (current?.[0]) return { ok: false, status: 409, errors: [ `This order already has bill #${current[0][B.billID]} (${current[0][B.status]}). Revise that bill instead.` ] };

        const result = this.#prepareBillItems(rawItems);
        if (result.errors) return { ok: false, status: 400, errors: result.errors };

        const billID = await this.#inTransaction(() => this.#insertBill(order[O.orderID], result.items));
        return { ok: true, billID };
    }

    /** Anna replaces an unpaid or disputed bill with a revised one; the old bill becomes superseded. */
    async reviseBill(billID, rawItems = [])
    {
        const B = FinancialService.BILL_SRV_TC; const BT = FinancialService.BILL_SRV_TN;
        const bill = await this.getBillContext(billID);
        if (!bill) return { ok: false, status: 404, errors: [ 'Bill not found.' ] };
        if (!FinancialService.OPEN_BILL_STATUSES.includes(bill[B.status])) return { ok: false, status: 409, errors: [ `Bill #${bill[B.billID]} is ${bill[B.status]}, so it can't be revised.` ] };

        const result = this.#prepareBillItems(rawItems);
        if (result.errors) return { ok: false, status: 400, errors: result.errors };

        const newID = await this.#inTransaction(async () => {
            await this.runQuery(`UPDATE ${BT} SET ${B.status} = 'superseded' WHERE ${B.billID} = ?`, [bill[B.billID]]);
            return this.#insertBill(bill[B.orderID], result.items);
        });
        return { ok: true, billID: newID };
    }

    /** The owning client disputes an unpaid bill; the reason becomes the first message of the bill's negotiation. */
    async disputeBill(billID, clientID, reason)
    {
        const B = FinancialService.BILL_SRV_TC; const BT = FinancialService.BILL_SRV_TN;
        const N = FinancialService.NEGOTIATION_SRV_TC; const NT = FinancialService.NEGOTIATION_SRV_TN;
        const bill = await this.getBillContext(billID);
        if (!bill || Number(bill.requestClientID) !== sanitizeInteger(clientID, true)) return { ok: false, status: 404, errors: [ 'Bill not found.' ] };
        if (bill[B.status] !== 'unpaid') return { ok: false, status: 409, errors: [ `This bill is ${bill[B.status]}, so it can't be disputed.` ] };

        const text = typeof reason === 'string' ? reason.trim() : '';
        if (!text) return { ok: false, status: 400, errors: [ 'Explain what is wrong with the bill.' ] };
        if (text.length > FinancialService.MAX_MESSAGE_LENGTH) return { ok: false, status: 400, errors: [ `Keep it under ${FinancialService.MAX_MESSAGE_LENGTH} characters.` ] };

        await this.#inTransaction(async () => {
            await this.runQuery(`UPDATE ${BT} SET ${B.status} = 'disputed' WHERE ${B.billID} = ?`, [bill[B.billID]]);
            await this.runQuery(`INSERT INTO ${NT} (${N.billID}, ${N.sender}, ${N.messageText}) VALUES (?, 'client', ?)`, [bill[B.billID], text]);
        });
        return { ok: true, billID: bill[B.billID] };
    }

    /** A negotiation message on an unpaid or disputed bill (client who owns it, or Anna). */
    async addBillMessage(billID, sender, clientID, messageText)
    {
        const B = FinancialService.BILL_SRV_TC;
        const N = FinancialService.NEGOTIATION_SRV_TC; const NT = FinancialService.NEGOTIATION_SRV_TN;
        const bill = await this.getBillContext(billID);
        if (!bill || (sender === 'client' && Number(bill.requestClientID) !== sanitizeInteger(clientID, true))) return { ok: false, status: 404, errors: [ 'Bill not found.' ] };
        if (!FinancialService.OPEN_BILL_STATUSES.includes(bill[B.status])) return { ok: false, status: 409, errors: [ `This bill is ${bill[B.status]}, so its negotiation is closed.` ] };

        const text = typeof messageText === 'string' ? messageText.trim() : '';
        if (!text) return { ok: false, status: 400, errors: [ 'Type a message first.' ] };
        if (text.length > FinancialService.MAX_MESSAGE_LENGTH) return { ok: false, status: 400, errors: [ `Messages can be at most ${FinancialService.MAX_MESSAGE_LENGTH} characters.` ] };

        const inserted = await this.runQuery(`INSERT INTO ${NT} (${N.billID}, ${N.sender}, ${N.messageText}) VALUES (?, ?, ?)`, [bill[B.billID], sender, text]);
        return { ok: true, negotiationID: inserted.insertId };
    }

    /** The owning client pays an unpaid or disputed bill with the card on file (refused if the card has expired).
     * trg_payment_check guards the status again, and trg_payment_mark_paid marks the bill paid. */
    async payBill(billID, clientID)
    {
        const B = FinancialService.BILL_SRV_TC;
        const P = FinancialService.PAYMENT_SRV_TC; const PT = FinancialService.PAYMENT_SRV_TN;
        const owner = sanitizeInteger(clientID, true);
        const bill = await this.getBillContext(billID);
        if (!bill || Number(bill.requestClientID) !== owner) return { ok: false, status: 404, errors: [ 'Bill not found.' ] };
        if (!FinancialService.OPEN_BILL_STATUSES.includes(bill[B.status])) return { ok: false, status: 409, errors: [ `This bill is ${bill[B.status]}, so it can't be paid.` ] };

        const cards = await this.runQuery(`SELECT cardNumber, cardExpiration, cardExpiration < CURDATE() AS expired FROM Client WHERE clientID = ? LIMIT 1`, [owner]);
        const card = cards?.[0];
        if (!card || !String(card.cardNumber ?? '').trim()) return { ok: false, status: 409, errors: [ 'There is no card on file. Add one on your dashboard first.' ] };
        if (Number(card.expired)) return { ok: false, status: 409, errors: [ 'The card on file has expired. Update it on your dashboard, then pay the bill.' ] };

        await this.runQuery(`INSERT INTO ${PT} (${P.billID}) VALUES (?)`, [bill[B.billID]]);
        const digits = String(card.cardNumber).replace(/\D/g, '');
        return { ok: true, billID: bill[B.billID], cardLast4: digits.slice(-4) };
    }

    // #endregion ORDER & BILLING WORKFLOW
}