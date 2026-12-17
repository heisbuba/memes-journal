export const byId = id => document.getElementById(id);
export const setStatus = message => (byId("status-text").textContent = message);
