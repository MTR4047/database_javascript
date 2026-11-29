import { ADDRESS_TC, CLIENT_TC, FLOORING_PRODUCT_TC, FLOORING_REQUEST_TC } from "../../Public/constants.js";

export function updatePaginationUI(paginationContainerSelector, currentPage, hasNextPage) 
{
    const container = document.querySelector(paginationContainerSelector);
    if (!container) return;

    const prevBtn = container.querySelector('.btn-prev');
    const nextBtn = container.querySelector('.btn-next');
    const pageNumSpan = container.querySelector('.page-indicator');

    if (pageNumSpan) pageNumSpan.textContent = `Page ${currentPage}`;
    if (prevBtn) prevBtn.disabled = currentPage <= 1;
    if (nextBtn) nextBtn.disabled = !hasNextPage;
}

export function formatHeaderLabel(columnKey, aliasMap = {}) 
{
    if (aliasMap[columnKey]) return aliasMap[columnKey];

    return String(columnKey)
        .replace(/_/g, ' ')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/\bId\b/gi, 'ID')
        .replace(/\bSq\s*Ft\b/gi, 'Sq Ft')
        .trim()
        .replace(/^./, (ch) => ch.toUpperCase());
}

export function createCellContent(columnKey, value) 
{
    if (value === null || value === undefined) 
    { return document.createTextNode('—'); }

    const linker = idElementAlloc.get(columnKey);
    if (linker) 
    {
        const link = document.createElement('a');
        link.href = linker(value);
        link.textContent = String(value);
        return link;
    }

    return document.createTextNode(String(value));
}

function createClientDashboardLink(clientID) 
{ return `./clientDashboard.html?${CLIENT_TC.clientID}=${encodeURIComponent(clientID)}`; }

function createAddressDashboardLink(addressID)
{ return `./addressView.html?${ADDRESS_TC.addressID}=${encodeURIComponent(addressID)}`; }

function createFlooringProjectRequestLink(requestID) 
{ return `../Flooring/flooringProjectDetails.html?flooringProjectID=${encodeURIComponent(requestID)}`; }

function createFlooringProductLink(flooringProductID)
{ return `../Flooring/flooringProducts.html?flooringProductID=${encodeURIComponent(flooringProductID)}`; }

export const idElementAlloc = new Map([
    [CLIENT_TC.clientID, createClientDashboardLink],
    [ADDRESS_TC.addressID, createAddressDashboardLink],
    [FLOORING_REQUEST_TC.requestID, createFlooringProjectRequestLink],
    ['flooringProjectID', createFlooringProjectRequestLink],
    ['projectID', createFlooringProjectRequestLink],
    [FLOORING_PRODUCT_TC.productID, createFlooringProductLink],
    ['flooringProductID', createFlooringProductLink]
]);