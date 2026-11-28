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