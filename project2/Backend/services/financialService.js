import { BILL_ITEM_TC, BILL_ITEM_TN, BILL_TC, BILL_TN, fixBatch, fixPage, INSTALLATION_ORDER_TC, INSTALLATION_ORDER_TN, NEGOTIATION_TC, NEGOTIATION_TN, ORDER_MATERIAL_USAGE_TC, ORDER_MATERIAL_USAGE_TN, PAYMENT_TC, PAYMENT_TN, QUOTE_ITEM_TC, QUOTE_ITEM_TN, QUOTE_TC, QUOTE_TN, quoteBillBatchLimit, quoteBillBatchQuantity, sanitizeDateValue, sanitizeDecimal, sanitizeInteger, sanitizeString } from "../../Public/constants.js";
import { ROLES } from "../../Public/sessionMGMT.js";
import { DbService } from "../db.js";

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
        return updateSet;
    })();

    static QUOTE_ITEM_SRV_TN = QUOTE_ITEM_TN;
    static QUOTE_ITEM_SRV_TC = QUOTE_ITEM_TC;
    static ALLOWED_QUOTE_ITEMS_COLUMNS_SET = new Set(Object.values(this.QUOTE_ITEM_SRV_TC));
    static ALLOWED_QUOTE_ITEMS_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_QUOTE_ITEMS_COLUMNS_SET);
        // Composite key (quoteID, lineNumber) and STORED generated columns are not directly updatable
        updateSet.delete(this.QUOTE_ITEM_SRV_TC.quoteID);
        // updateSet.delete(this.QUOTE_ITEM_SRV_TC.lineNumber);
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
        [FinancialService.QUOTE_ITEM_SRV_TC.wastePct, (val) => sanitizeDecimal(val, true)]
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

    // #endregion

    // #region OPERATIONAL FUNCTIONS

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
            ORDER BY qi.${QUOTE_TC.quoteID} ASC, qi.${QUOTE_ITEM_TC.lineNumber ?? "lineNumber"} ASC, qi.${QUOTE_ITEM_TC.quoteItemID ?? "quoteItemID"} ASC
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
            ORDER BY bi.${billCol} ASC, bi.${BILL_ITEM_TC.lineNumber} ASC, bi.${BILL_ITEM_TC.billItemID} ASC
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
        const dedupBillIDs = (includeItems || includePayment || includeNegotiations) ? normalizePositiveIDs(rawBillIDs): [];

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
            const qid = sanitizeInteger(row[quoteCol] ?? row.quoteID, true);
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
}