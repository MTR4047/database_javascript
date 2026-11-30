import { FLOORING_CATEGORY_TC, FLOORING_CATEGORY_TN, FLOORING_PRODUCT_TC, FLOORING_PRODUCT_TN, limitString, PATTERN_TC, PATTERN_TN, sanitizeDecimal, sanitizeInteger, sanitizeString, fixPage, ROOMAREA_TN, ROOMAREA_TC, QUOTE_ITEM_TN, QUOTE_ITEM_TC, ORDER_MATERIAL_USAGE_TN, ORDER_MATERIAL_USAGE_TC } from "../../Public/constants.js";
import { DbService } from "../db.js";

/** */
export default class ProductService
{
    #connection;
    constructor(connection) { this.#connection = connection; }
    getInstance(connection) { this.#connection = connection; return this; }
    updateConnection(connection) { this.#connection = connection; }
    runQuery(sql, params = []) { return DbService.runQuery(sql, params, this.#connection); }

    // #region Flooring Products table
    static FLOORING_PRODUCT_SRV_TN = FLOORING_PRODUCT_TN;
    static FLOORING_PRODUCT_SRV_TC = FLOORING_PRODUCT_TC;
    static ALLOWED_FLOORING_PRODUCT_COLUMNS_SET = new Set(Object.values(this.FLOORING_PRODUCT_SRV_TC));
    static ALLOWED_FLOORING_PRODUCT_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_FLOORING_PRODUCT_COLUMNS_SET);
        // Primary key productID should not be updated directly
        updateSet.delete(this.FLOORING_PRODUCT_SRV_TC.productID);
        return updateSet;
    })();
    
    static FLOORING_PRODUCT_SRV_STRING_LIMIT = Object.freeze({
        [this.FLOORING_PRODUCT_SRV_TC.productName]: 100, 
        [this.FLOORING_PRODUCT_SRV_TC.categoryName]: 50,
        [this.FLOORING_PRODUCT_SRV_TC.manufacturer]: 100,
        [this.FLOORING_PRODUCT_SRV_TC.materialStyle]: 100,
        [this.FLOORING_PRODUCT_SRV_TC.color]: 50
    });

    // Helper strictly for pagination on SELECT queries
    returnOffsetSTMT_FlooringProduct(page = 1, sortColumn = this.constructor.FLOORING_PRODUCT_SRV_TC.productID, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }

    // #region HELPER UPDATE FUNCS
    #transformersFlooringProductMap = new Map([
        [ProductService.FLOORING_PRODUCT_SRV_TC.categoryName, 
            (val) => this.#transformRequiredLabel(val, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.categoryName)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.productName, 
            (val) => this.#transformRequiredLabel(val, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.productName)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.manufacturer, 
            (val) => this.#transformRequiredLabel(val, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.manufacturer)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.materialStyle, 
            (val) => this.#transformNullableText(val, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.materialStyle)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.color, 
            (val) => this.#transformNullableText(val, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.color)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.description, (val) => this.#transformNullableText(val)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.imagePath, (val) => this.#transformNullableText(val)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.unitPrice, (val) => sanitizeDecimal(val, true)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.pricingUnit, (val) => this.#transformPricingUnit(val)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.lengthIn, (val) => this.#transformNullablePositiveDecimal(val)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.widthIn, (val) => this.#transformNullablePositiveDecimal(val)],
        [ProductService.FLOORING_PRODUCT_SRV_TC.sqFtPerBox, (val) => this.#transformNullablePositiveDecimal(val)]
    ]);

    #transformRequiredLabel(val, limit) {
        val = sanitizeString(val, limit);
        if (typeof val !== 'string') return undefined;
        
        val = val.trim();
        return val.length > 0 ? val: undefined;
    }
    #transformNullableText(val, limit) {
        if (val === null) return null;        
        if (typeof val !== 'string') return undefined;

        val = limitString(val, limit);
        return val.length > 0 ? val : null;
    }

    #transformNullablePositiveDecimal(val) {
        if (val === null) return null;
        
        val = sanitizeDecimal(val, true);
        if (typeof val !== 'number' || !Number.isFinite(val)) 
        { return val; }
        return val > 0 ? val : undefined;
    }

    static pricingUnits = new Set([ 'sq_ft', 'box', 'piece' ]);
    #transformPricingUnit(val) {
        val = sanitizeString(val);
        if (typeof val !== 'string') return undefined;

        const normalized = val.trim().toLowerCase();
        return ProductService.pricingUnits.has(normalized) ? normalized: undefined;
    }

    // #endregion

    // #region FLOORING PRODUCT QUERIES (FlooringProducts.html)
    static PRODUCT_PAGE_SIZE = 12; // 12 cards per page on FlooringProducts.html

    // Columns the client sends that are required on insert; the rest are optional (nullable)
    static REQUIRED_PRODUCT_COLUMNS = Object.freeze([
        this.FLOORING_PRODUCT_SRV_TC.productName, this.FLOORING_PRODUCT_SRV_TC.manufacturer, this.FLOORING_PRODUCT_SRV_TC.categoryName,
        this.FLOORING_PRODUCT_SRV_TC.unitPrice, this.FLOORING_PRODUCT_SRV_TC.pricingUnit
    ]);
    static NUMERIC_PRODUCT_COLUMNS = new Set([
        this.FLOORING_PRODUCT_SRV_TC.unitPrice, this.FLOORING_PRODUCT_SRV_TC.lengthIn,
        this.FLOORING_PRODUCT_SRV_TC.widthIn, this.FLOORING_PRODUCT_SRV_TC.sqFtPerBox
    ]);

    /** Filter dropdown options: every category, the distinct colors, the price range and the distinct dimensions. */
    async getProductFilters()
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC; const PT = ProductService.FLOORING_PRODUCT_SRV_TN;
        const C = ProductService.FLOORING_CATEGORY_SRV_TC; const CT = ProductService.FLOORING_CATEGORY_SRV_TN;

        const [categories, colors, priceRange, dimensions] = await Promise.all([
            this.runQuery(`SELECT ${C.categoryName} FROM ${CT} ORDER BY ${C.categoryName}`),
            this.runQuery(`SELECT DISTINCT ${P.color} FROM ${PT} WHERE ${P.color} IS NOT NULL ORDER BY ${P.color}`),
            this.runQuery(`SELECT MIN(${P.unitPrice}) AS minPrice, MAX(${P.unitPrice}) AS maxPrice FROM ${PT}`),
            this.runQuery(`SELECT DISTINCT ${P.lengthIn}, ${P.widthIn} FROM ${PT} WHERE ${P.lengthIn} IS NOT NULL ORDER BY ${P.lengthIn}, ${P.widthIn}`)
        ]);

        return {
            categories: categories.map(row => row[C.categoryName]),
            colors: colors.map(row => row[P.color]),
            minPrice: priceRange[0]?.minPrice ?? null,
            maxPrice: priceRange[0]?.maxPrice ?? null,
            dimensions: dimensions.map(row => ({ [P.lengthIn]: row[P.lengthIn], [P.widthIn]: row[P.widthIn] }))
        };
    }

    /** One page of products matching the filters, ordered by name.
     * @param {{page?: number, category?: string, name?: string, minPrice?: number|string, maxPrice?: number|string, color?: string, dimensions?: string}} filters
     * dimensions is 'box' (has coverage per box) or 'LENGTHxWIDTH' such as '24x12'.
     * @returns {Promise<{rows: Object[], hasNextPage: boolean}>}
     */
    async searchProducts({ page = 1, category, name, minPrice, maxPrice, color, dimensions } = {})
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC; const PT = ProductService.FLOORING_PRODUCT_SRV_TN;
        const where = []; const params = [];

        const cleanCategory = sanitizeString(category, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.categoryName);
        if (typeof cleanCategory === 'string' && cleanCategory) { where.push(`${P.categoryName} = ?`); params.push(cleanCategory); }

        const cleanColor = sanitizeString(color, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.color);
        if (typeof cleanColor === 'string' && cleanColor) { where.push(`${P.color} = ?`); params.push(cleanColor); }

        // Name search: LIKE with %, _ and \ escaped so they match literally
        const cleanName = limitString(name, ProductService.FLOORING_PRODUCT_SRV_STRING_LIMIT.productName);
        if (typeof cleanName === 'string' && cleanName)
        {
            where.push(`${P.productName} LIKE ?`);
            params.push(`%${cleanName.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
        }

        const cleanMin = sanitizeDecimal(minPrice, true);
        if (typeof cleanMin === 'number' && Number.isFinite(cleanMin)) { where.push(`${P.unitPrice} >= ?`); params.push(cleanMin); }

        const cleanMax = sanitizeDecimal(maxPrice, true);
        if (typeof cleanMax === 'number' && Number.isFinite(cleanMax)) { where.push(`${P.unitPrice} <= ?`); params.push(cleanMax); }

        if (dimensions === 'box') { where.push(`${P.sqFtPerBox} IS NOT NULL`); }
        else if (typeof dimensions === 'string')
        {
            const match = dimensions.match(/^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/);
            if (match) { where.push(`${P.lengthIn} = ? AND ${P.widthIn} = ?`); params.push(Number(match[1]), Number(match[2])); }
        }

        // Fetch one extra row to know whether there is a next page
        const pageSize = ProductService.PRODUCT_PAGE_SIZE;
        const offset = (fixPage(page) - 1) * pageSize;
        const sql = `SELECT * FROM ${PT}
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY ${P.productName} ASC, ${P.productID} ASC
            LIMIT ${pageSize + 1} OFFSET ${offset}`;

        const rows = await this.runQuery(sql, params);
        return { rows: rows.slice(0, pageSize), hasNextPage: rows.length > pageSize };
    }

    /** @returns {Promise<Object|null>} the product row, or null when it doesn't exist */
    async getProductById(productID)
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC; const PT = ProductService.FLOORING_PRODUCT_SRV_TN;
        const id = sanitizeInteger(productID, true);
        if (typeof id !== 'number') return null;

        const rows = await this.runQuery(`SELECT * FROM ${PT} WHERE ${P.productID} = ? LIMIT 1`, [id]);
        return rows[0] ?? null;
    }

    /** Runs every allowed column in `data` through its transformer.
     * @returns {{values: Object, errors: string[]}} values holds only the columns that were sent and passed
     */
    #transformProductData(data = {})
    {
        const values = {}; const errors = [];

        for (const [column, rawValue] of Object.entries(data ?? {}))
        {
            if (!ProductService.ALLOWED_FLOORING_PRODUCT_UPDATE_SET.has(column)) continue;

            const transform = this.#transformersFlooringProductMap.get(column);
            const value = transform ? transform(rawValue) : undefined;
            const badNumber = ProductService.NUMERIC_PRODUCT_COLUMNS.has(column) && value !== null && (typeof value !== 'number' || !Number.isFinite(value));

            if (value === undefined || badNumber) { errors.push(`Invalid value for ${column}.`); continue; }
            values[column] = value;
        }

        return { values, errors };
    }

    /** The schema's CHECK rules, checked here first so the user gets a readable message. */
    static #checkProductRules(row)
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC;
        const errors = [];

        for (const column of ProductService.REQUIRED_PRODUCT_COLUMNS)
        { if (row[column] === undefined || row[column] === null || row[column] === '') errors.push(`${column} is required.`); }

        if ((row[P.lengthIn] == null) !== (row[P.widthIn] == null))
        { errors.push('Enter both length and width, or leave both empty.'); }

        if (row[P.pricingUnit] === 'box' && row[P.sqFtPerBox] == null)
        { errors.push('Products priced by the box need the square feet covered per box.'); }

        return errors;
    }

    /** Inserts a product. The image path is set separately once the image file is saved.
     * @returns {Promise<{ok: true, productID: number} | {ok: false, errors: string[]}>}
     */
    async insertProduct(data = {})
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC; const PT = ProductService.FLOORING_PRODUCT_SRV_TN;
        const { values, errors } = this.#transformProductData(data);
        delete values[P.imagePath]; // only the server's image handler sets this

        errors.push(...ProductService.#checkProductRules(values));
        if (errors.length) return { ok: false, errors };

        const columns = Object.keys(values);
        const sql = `INSERT INTO ${PT} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
        const result = await this.runQuery(sql, columns.map(column => values[column]));

        return { ok: true, productID: result.insertId };
    }

    /** Updates only the columns sent; the merged row must still pass the CHECK rules.
     * Quote items keep their own unitPrice, so a price change here doesn't alter past quotes.
     * @returns {Promise<{ok: true, product: Object} | {ok: false, errors: string[], notFound?: boolean}>}
     */
    async updateProduct(productID, data = {})
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC; const PT = ProductService.FLOORING_PRODUCT_SRV_TN;
        const existing = await this.getProductById(productID);
        if (!existing) return { ok: false, notFound: true, errors: ['Product not found.'] };

        const { values, errors } = this.#transformProductData(data);
        delete values[P.imagePath]; // only the server's image handler sets this
        errors.push(...ProductService.#checkProductRules({ ...existing, ...values }));
        if (errors.length) return { ok: false, errors };

        const columns = Object.keys(values);
        if (columns.length > 0)
        {
            const sql = `UPDATE ${PT} SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE ${P.productID} = ?`;
            await this.runQuery(sql, [...columns.map(column => values[column]), existing[P.productID]]);
        }

        return { ok: true, product: await this.getProductById(existing[P.productID]) };
    }

    /** Deletes a product only when no room, quote item or installed-material row uses it.
     * @returns {Promise<{ok: true, imagePath: string|null} | {ok: false, error: string, notFound?: boolean}>}
     */
    async deleteProduct(productID)
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC; const PT = ProductService.FLOORING_PRODUCT_SRV_TN;
        const existing = await this.getProductById(productID);
        if (!existing) return { ok: false, notFound: true, error: 'Product not found.' };

        const id = existing[P.productID];
        const [usage] = await this.runQuery(`
            SELECT (SELECT COUNT(*) FROM ${ROOMAREA_TN} WHERE ${ROOMAREA_TC.desiredProductID} = ?)        AS rooms,
                   (SELECT COUNT(*) FROM ${QUOTE_ITEM_TN} WHERE ${QUOTE_ITEM_TC.productID} = ?)           AS quoteItems,
                   (SELECT COUNT(*) FROM ${ORDER_MATERIAL_USAGE_TN} WHERE ${ORDER_MATERIAL_USAGE_TC.productID} = ?) AS installs`,
            [id, id, id]);

        const uses = [];
        if (usage.rooms > 0) uses.push(`${usage.rooms} room(s)`);
        if (usage.quoteItems > 0) uses.push(`${usage.quoteItems} quote item(s)`);
        if (usage.installs > 0) uses.push(`${usage.installs} completed installation(s)`);
        if (uses.length) return { ok: false, error: `This product can't be deleted because it is used by ${uses.join(', ')}.` };

        await this.runQuery(`DELETE FROM ${PT} WHERE ${P.productID} = ?`, [id]);
        return { ok: true, imagePath: existing[P.imagePath] ?? null };
    }

    /** Sets or clears the product's image path (relative to the Frontend folder, e.g. assets/products/product-3.png). */
    async setProductImagePath(productID, imagePath)
    {
        const P = ProductService.FLOORING_PRODUCT_SRV_TC; const PT = ProductService.FLOORING_PRODUCT_SRV_TN;
        await this.runQuery(`UPDATE ${PT} SET ${P.imagePath} = ? WHERE ${P.productID} = ?`, [imagePath, productID]);
    }

    // #endregion

    // #endregion

    // #region PATTERN & FLOORING CATEGORY TABLES
    static FLOORING_CATEGORY_SRV_TN = FLOORING_CATEGORY_TN;
    static FLOORING_CATEGORY_SRV_TC = FLOORING_CATEGORY_TC;
    static ALLOWED_FLOORING_CATEGORY_COLUMNS_SET = new Set(Object.values(this.FLOORING_CATEGORY_SRV_TC));
    static ALLOWED_FLOORING_CATEGORY_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_FLOORING_CATEGORY_COLUMNS_SET);
        // Primary key categoryName is the only column; no standalone non-key columns to update
        // updateSet.delete(this.FLOORING_CATEGORY_SRV_TC.categoryName);
        return updateSet;
    })();

    static FLOORING_CATEGORY_SRV_STRING_LIMIT = Object.freeze({
        [this.FLOORING_CATEGORY_SRV_TC.categoryName]: 50
    });

    static PATTERN_SRV_TN = PATTERN_TN;
    static PATTERN_SRV_TC = PATTERN_TC;
    static ALLOWED_PATTERN_COLUMNS_SET = new Set(Object.values(this.PATTERN_SRV_TC));
    static ALLOWED_PATTERN_UPDATE_SET = (() => {
        const updateSet = new Set(this.ALLOWED_PATTERN_COLUMNS_SET);
        // Primary key patternName is the only column; no standalone non-key columns to update
        // updateSet.delete(this.PATTERN_SRV_TC.patternName);
        return updateSet;
    })();

    static PATTERN_SRV_STRING_LIMIT = Object.freeze({
        [this.PATTERN_SRV_TC.patternName]: 50
    });

    returnOffsetSTMT_FlooringCategory(page = 1, sortColumn = ProductService.FLOORING_CATEGORY_SRV_TC.categoryName, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }
    returnOffsetSTMT_Pattern(page = 1, sortColumn = ProductService.PATTERN_SRV_TC.patternName, isAscending = true) 
    { return DbService.returnOffsetSTMT(page, sortColumn, isAscending); }
        
    // #region HELPER UPDATE FUNCS
    #transformersFlooringCategoryMap = new Map([
        [ProductService.FLOORING_CATEGORY_SRV_TC.categoryName, 
            (val) => this.#transformLookupName(val, ProductService.FLOORING_CATEGORY_SRV_STRING_LIMIT.categoryName)]
    ]);
    #transformersPatternMap = new Map([
        [ProductService.PATTERN_SRV_TC.patternName, 
            (val) => this.#transformLookupName(val, ProductService.PATTERN_SRV_STRING_LIMIT.patternName)]
    ]);

    #transformLookupName(val, limit) {
        val = sanitizeString(val, limit);
        if (typeof val !== 'string') return undefined;
        
        return val.length > 0 ? val: undefined;
    }
    // #endregion

    // #endregion
}