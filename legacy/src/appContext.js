import { createContext, useContext } from "react";

/**
 * Everything a page needs from the app shell:
 * ctx (tenant, permissions), can(perm), ref (trucks, shops, categories), version (bumps after any change),
 * changed() to bump it, addExpense(prefill), openExpense(id), go(route).
 */
export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);
