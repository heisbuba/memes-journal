import { byId } from "./dom.js";
import { requestApi } from "./api.js";
import { calculateTrade, sum, formatPercent, escapeHtml, formatAverage } from "./calc.js";

// AI audit of the ticked trades
export const selectedTradeIds = new Set();
let getTrades, reloadTrades;
const REPORT_SECTIONS = { worked: "What worked", leaks: "Leaks", patterns: "Patterns", rule: "One rule for next time" };
let auditReportText = "";

const selectedTrades = () => getTrades().filter(trade => selectedTradeIds.has(trade.id));

export function initAudit(options) {
  ({ getTrades, reloadTrades } = options);
}

export function updateAuditButton() {
  const count = selectedTrades().length;
  byId("audit-button").disabled = !count;
  byId("audit-count").textContent = count ? `(${count})` : "";
}

export function toggleAuditSelection(checkbox) {
  const tradeId = +checkbox.closest("tr").dataset.tradeId;
  checkbox.checked ? selectedTradeIds.add(tradeId) : selectedTradeIds.delete(tradeId);
  updateAuditButton();
}

function summarizeSelection(selection) {
  const closed = selection.map(calculateTrade).filter(metrics => metrics.pnl != null);
  const wins = closed.filter(metrics => metrics.result == "Win").length;
  const rMultiples = closed.map(metrics => metrics.rMultiple).filter(value => value != null);
  return {
    "Win rate": closed.length ? formatPercent(wins / closed.length, 0) : "-",
    "Total PnL": closed.length ? formatPercent(sum(closed.map(metrics => metrics.pnl))) : "-",
    "Avg R": formatAverage(rMultiples, value => value.toFixed(2) + "R")
  };
}

async function runAudit() {
  const selection = selectedTrades();
  const summary = summarizeSelection(selection);
  const reportBox = byId("audit-report");
  byId("audit-title").textContent = `AI audit · ${selection.length} trade${selection.length == 1 ? "" : "s"}`;
  byId("audit-summary").innerHTML = Object.entries(summary)
    .map(([label, value]) => `<div class="stat-card"><b class="stat-value">${value}</b><span class="stat-label">${label}</span></div>`)
    .join("");
  reportBox.textContent = "Auditing...";
  auditReportText = "";
  byId("audit-copy-button").disabled = byId("audit-rerun-button").disabled = true;
  if (!byId("audit-dialog").open) byId("audit-dialog").showModal();

  try {
    const report = await requestApi("/api/audit", { method: "POST", body: { ids: selection.map(trade => trade.id), summary } });
    reportBox.innerHTML = Object.entries(REPORT_SECTIONS)
      .map(([key, title]) => `<h3>${title}</h3><p>${escapeHtml(report[key])}</p>`)
      .join("");
    auditReportText = Object.entries(REPORT_SECTIONS).map(([key, title]) => `${title}\n${report[key]}`).join("\n\n");
    byId("audit-copy-button").disabled = false;
  } catch (error) {
    if (error.message == "locked") {
      byId("audit-dialog").close();
      return reloadTrades();
    }
    reportBox.textContent = "Audit failed: " + error.message;
  }
  byId("audit-rerun-button").disabled = false;
}

byId("audit-button").onclick = byId("audit-rerun-button").onclick = runAudit;
byId("audit-copy-button").onclick = () => navigator.clipboard.writeText(auditReportText);
