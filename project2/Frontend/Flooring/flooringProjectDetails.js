import { QUOTE_ITEM_TC, QUOTE_ITEM_TN, QUOTE_TC, QUOTE_TN, QUOTE_ITEM_TC_ALIAS, QUOTE_TC_ALIAS } from "../../Public/constants.js";
import { fetchActiveRole, getDashboardUrl, removeSessionStorageContents, ROLES, signOutBackend, SSID_USER_ID, SSID_USER_TOKEN } from "../../Public/sessionMGMT.js";
import { createCellContent, formatHeaderLabel, setupHeaderUI, updatePaginationUI } from "../Stylesheets/generalUIElements.js";

async function checkExistingSession() {
    const token = sessionStorage.getItem(SSID_USER_TOKEN);
    const user = sessionStorage.getItem(SSID_USER_ID);

    const role = await fetchActiveRole(token, user);
    const dashboardLink = `../Dashboard/${getDashboardUrl(role)}`;
    setupHeaderUI(user, "../index.html", dashboardLink);
}

// #region FLOORING PROJECT DETAILS (URL PROVIDED)


// #endregion FLOORING PROJECT DETAILS (URL PROVIDED)


// #region FLOORING PROJECT DETAILS (URL NOT PROVIDED)


// #endregion FLOORING PROJECT DETAILS (URL NOT PROVIDED)