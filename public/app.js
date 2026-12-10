import "./tag-input.js";
import { byId, setStatus } from "./dom.js";
import { requestApi, lockSession } from "./api.js";
import { TRADE_FIELDS, escapeCsvValue, parsePercent, CURRENCY_SYMBOLS, normalizeCurrency, formatMoney, entryDateOf, computeHoldMinutes, formatDuration, calculateTrade, sum, average, formatPercent, escapeHtml, finalizeTrade, summarizeByCurrency, formatAverage, parseMarketCap, periodRange, PERIOD_OPTIONS_HTML, signClass, formatDateTime } from "./calc.js";
import { chartSlotsHtml, uploadChart, createChartActions } from "./charts.js";
import { selectedTradeIds, initAudit, updateAuditButton, toggleAuditSelection } from "./audit.js";

let trades = [];

const tradeForm = byId("trade-form");
const fieldInput = field => tradeForm.querySelector(`[name="${field}"]`);
const showView = view => (document.body.dataset.view = view);

const OFFLINE_MESSAGE = "You're offline. Trades need a connection.";

async function callTradesApi(method, body, query = "") {
  try {
    return await requestApi("/api/trades" + query, { method, body });
  } catch (error) {
    if (error.message == "locked") {
      showView("locked");
      byId("pin-input").focus();
    }
    throw error;
  }
}

async function loadTrades() {
  setStatus("Loading...");
  try {
    trades = await callTradesApi("GET");
    setStatus(trades.length + " trades");
    showView("app");
  } catch (error) {
    if (error.message == "offline") {
      if (document.body.dataset.view == "app") setStatus(OFFLINE_MESSAGE);
      else {
        showView("locked");
        byId("lock-error").textContent = OFFLINE_MESSAGE;
      }
    } else setStatus(error.message == "locked" ? "" : "Load failed: " + error.message);
  }
  renderJournal();
}

const TIME_ORDER = ["Night", "Morning", "Afternoon", "Evening"];

// one summary row per distinct value of groupKey
function buildGroupRows(entries, groupKey) {
  const groups = {};
  entries.forEach(entry => {
    const label = entry.trade[groupKey] || "-";
    (groups[label] = groups[label] || []).push(entry.metrics);
  });
  const totalOf = metricsList => sum(metricsList.map(metrics => metrics.pnl));
  return Object.entries(groups)
    .sort(([firstLabel, first], [secondLabel, second]) =>
      groupKey == "timeOfDay" ? TIME_ORDER.indexOf(firstLabel.split(" ")[0]) - TIME_ORDER.indexOf(secondLabel.split(" ")[0]) : totalOf(second) - totalOf(first))
    .map(([label, groupMetrics]) => {
      const wins = groupMetrics.filter(metrics => metrics.result == "Win").length;
      const totalPnl = sum(groupMetrics.map(metrics => metrics.pnl));
      const rMultiples = groupMetrics.filter(metrics => metrics.rMultiple != null).map(metrics => metrics.rMultiple);
      const netAmounts = summarizeByCurrency(groupMetrics)
        .map(row => `<span class="${signClass(row.net)}">${formatMoney(row.net, row.currency)}</span>`)
        .join("<br>") || "-";
      return (
        `<tr><td>${escapeHtml(label)}</td><td>${groupMetrics.length}</td><td>${formatPercent(wins / groupMetrics.length, 0)}</td>` +
        `<td class="${signClass(totalPnl)}">${formatPercent(totalPnl)}</td>` +
        `<td>${formatAverage(rMultiples, value => value.toFixed(2) + "R")}</td><td>${netAmounts}</td></tr>`
      );
    })
    .join("");
}

const groupHeaderRow = label =>
  `<tr><th>${label}</th><th>Trades</th><th>Win %</th><th>PnL</th><th>Avg R</th><th>Net amount</th></tr>`;

const SEARCH_FIELDS = ["Ticker", "Strategy", "Tags", "Notes", "Review"];
let searchTimer, searchQuery = "", sortColumn = "Date", sortDirection = -1, currentPage = 0, pageSize = 20, selectedPeriod = "all";
const expandedTradeIds = new Set();

// sort value of each table column
const SORT_VALUE_GETTERS = {
  Date: entry => entry.trade.Entry,
  Ticker: entry => (entry.trade.Ticker || "").toLowerCase(),
  Strategy: entry => (entry.trade.Strategy || "").toLowerCase(),
  MC: entry => parseMarketCap(entry.trade.MC),
  Size: entry => entry.metrics.amount,
  "PnL Amt": entry => entry.metrics.pnlAmount,
  SL: entry => (entry.metrics.stopLoss == null ? null : Math.abs(entry.metrics.stopLoss)),
  TP: entry => entry.metrics.takeProfit,
  RRR: entry => entry.metrics.riskReward,
  PnL: entry => entry.metrics.pnl,
  "Exit MC": entry => parseMarketCap(entry.trade["Exit MC"]),
  Result: entry => entry.metrics.result,
  "SL-excess": entry => entry.metrics.slExcess,
  Hold: entry => entry.metrics.holdHours,
  "Time of day": entry => entry.metrics.entryMinutes,
  Review: entry => entry.trade.Review || null,
  Tags: entry => (entry.trade.Tags || "").toLowerCase() || null
};

// text and time columns sort A-Z first; numbers and dates start with the biggest or newest
const ASCENDING_FIRST = new Set(["Ticker", "Strategy", "Result", "Time of day", "Review", "Tags"]);

function renderJournal() {
  const range = periodRange(selectedPeriod);
  const allEntries = trades.map((trade, index) => ({ trade, index, metrics: calculateTrade(trade) }));
  const periodEntries = range
    ? allEntries.filter(entry => {
        const date = entryDateOf(entry.trade);
        return date && date >= range[0] && date <= range[1];
      })
    : allEntries;
  const closedEntries = periodEntries.filter(entry => entry.metrics.pnl != null);
  const closedMetrics = closedEntries.map(entry => entry.metrics);

  const winners = closedMetrics.filter(metrics => metrics.result == "Win");
  const losers = closedMetrics.filter(metrics => metrics.result == "Loss");
  const totalPnl = sum(closedMetrics.map(metrics => metrics.pnl));
  const grossWin = sum(winners.map(metrics => metrics.pnl));
  const grossLoss = Math.abs(sum(losers.map(metrics => metrics.pnl)));
  const avgRiskReward = average(closedMetrics.filter(metrics => metrics.riskReward != null).map(metrics => metrics.riskReward));

  const statCards = [
    ["Trades", closedMetrics.length],
    ["Win rate", closedMetrics.length ? formatPercent(winners.length / closedMetrics.length) : "-"],
    ["Total PnL", `<i class="${signClass(totalPnl)}">${formatPercent(totalPnl)}</i>`],
    ["Profit factor", grossLoss ? (grossWin / grossLoss).toFixed(2) : "-"],
    ["Avg R / trade", formatAverage(closedMetrics.filter(metrics => metrics.rMultiple != null).map(metrics => metrics.rMultiple), value => value.toFixed(2) + "R")],
    ["Break-even win rate", avgRiskReward ? formatPercent(1 / (1 + avgRiskReward)) : "-"],
    ["Avg hold winners", formatAverage(winners.filter(metrics => metrics.holdMinutes != null).map(metrics => metrics.holdMinutes), formatDuration)],
    ["Avg hold losers", formatAverage(losers.filter(metrics => metrics.holdMinutes != null).map(metrics => metrics.holdMinutes), formatDuration)]
  ];

  summarizeByCurrency(closedMetrics).forEach(row => {
    statCards.push(
      [`Net result (${row.currency})`, `<i class="${signClass(row.net)}">${formatMoney(row.net, row.currency)}</i>`],
      [`Gained (${row.currency})`, `<i class="positive">${formatMoney(row.gained, row.currency)}</i>`],
      [`Lost (${row.currency})`, `<i class="${row.lost ? "negative" : ""}">${formatMoney(-row.lost, row.currency)}</i>`],
      [`Invested (${row.currency})`, formatMoney(row.invested, row.currency)]
    );
  });

  byId("stats-summary").innerHTML = statCards
    .map(([label, value]) => `<div class="stat-card"><b class="stat-value">${value}</b><span class="stat-label">${label}</span></div>`)
    .join("");
  byId("strategy-table").innerHTML = groupHeaderRow("Strategy") + buildGroupRows(closedEntries, "Strategy");

  const entriesWithTimeOfDay = closedEntries.map(entry => ({
    trade: { ...entry.trade, timeOfDay: entry.metrics.timeOfDay },
    metrics: entry.metrics
  }));
  byId("time-of-day-table").innerHTML = groupHeaderRow("Time of day") + buildGroupRows(entriesWithTimeOfDay, "timeOfDay");
  byId("review-table").innerHTML = groupHeaderRow("Review") + buildGroupRows(closedEntries, "Review");
  fieldInput("Tags").setSuggestions(trades);

  byId("strategy-list").innerHTML = [...new Set(trades.map(trade => trade.Strategy).filter(Boolean))]
    .map(strategy => `<option value="${strategy.replace(/"/g, "&quot;")}">`)
    .join("");

  const headerColumns = [
    "Date", "Ticker", "Strategy", "MC", "Size", "SL", "TP", "RRR", "PnL", "PnL Amt", "Exit MC",
    "Result", "SL-excess", "Hold", "Time of day", "Review", "Tags"
  ];
  const textCell = value => `<td>${escapeHtml(value || "")}</td>`;
  const cellFor = (column, trade, metrics) => {
    switch (column) {
      case "Size":
        return `<td>${metrics.amount == null ? "" : formatMoney(metrics.amount, metrics.currency)}</td>`;
      case "PnL Amt":
        return `<td class="${signClass(metrics.pnlAmount)}">${metrics.pnlAmount == null ? "" : formatMoney(metrics.pnlAmount, metrics.currency)}</td>`;
      case "Result":
        return `<td class="${metrics.result == "Win" ? "positive" : metrics.result == "Loss" ? "negative" : ""}">${metrics.result || ""}</td>`;
      case "SL-excess":
        return `<td class="${signClass(metrics.slExcess)}">${metrics.slExcess ? formatPercent(metrics.slExcess) : ""}</td>`;
      case "Date":
        return textCell(entryDateOf(trade));
      case "Hold":
        return `<td title="${metrics.holdMinutes == null ? "" : formatDateTime(trade.Entry) + " → " + formatDateTime(trade.Exit)}">${formatDuration(metrics.holdMinutes)}</td>`;
      case "Time of day":
        return `<td>${metrics.timeOfDay}</td>`;
      default:
        return textCell(trade[column]);
    }
  };

  let matchingEntries = periodEntries.slice();
  if (searchQuery) {
    matchingEntries = matchingEntries.filter(({ trade, metrics }) =>
      (SEARCH_FIELDS.map(field => trade[field] || "").join(" ") + " " + (metrics.result || "")).toLowerCase().includes(searchQuery)
    );
  }

  const getSortValue = SORT_VALUE_GETTERS[sortColumn] || SORT_VALUE_GETTERS.Date;
  matchingEntries.sort((a, b) => {
    const x = getSortValue(a), y = getSortValue(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return ((x < y ? -1 : x > y ? 1 : 0) * sortDirection) || ((a.index - b.index) * sortDirection);
  });

  const pageCount = Math.max(1, Math.ceil(matchingEntries.length / pageSize));
  if (currentPage >= pageCount) currentPage = pageCount - 1;
  if (currentPage < 0) currentPage = 0;

  const pageStart = currentPage * pageSize;
  const pageEntries = matchingEntries.slice(pageStart, pageStart + pageSize);
  const visibleIds = new Set(pageEntries.map(({ trade }) => trade.id));
  expandedTradeIds.forEach(id => visibleIds.has(id) || expandedTradeIds.delete(id));

  byId("page-info").textContent =
    (matchingEntries.length ? pageStart + 1 + "–" + (pageStart + pageEntries.length) : "0") +
    " of " + matchingEntries.length +
    (searchQuery && matchingEntries.length != periodEntries.length ? " (filtered from " + periodEntries.length + ")" : "") +
    " · page " + (currentPage + 1) + "/" + pageCount;

  byId("prev-page-button").disabled = currentPage <= 0;
  byId("next-page-button").disabled = currentPage >= pageCount - 1;

  updateAuditButton();
  byId("trades-table").innerHTML =
    `<tr><th></th>${headerColumns.map(column =>
      `<th class="sortable" data-column="${column}"${sortColumn == column ? ` aria-sort="${sortDirection > 0 ? "ascending" : "descending"}"` : ""}>` +
      `<button type="button" class="sort-button">${column}<span class="sort-arrow" aria-hidden="true"></span></button></th>`
    ).join("")}<th></th></tr>` +
    pageEntries
      .map(({ trade, index, metrics }) => {
        const isExpanded = expandedTradeIds.has(trade.id);
        const notesRow = isExpanded
          ? `<tr class="notes-row" name="notes" data-trade-id="${trade.id}"><td colspan="${headerColumns.length + 2}"><div class="notes-text">${
              trade.Notes ? escapeHtml(trade.Notes) : "<em>No notes for this trade.</em>"
            }</div>${chartSlotsHtml(trade)}</td></tr>`
          : "";
        return (
          `<tr class="trade-row${isExpanded ? " expanded" : ""}" data-trade-id="${trade.id}">` +
          `<td class="select-cell"><input type="checkbox" aria-label="Select ${escapeHtml(trade.Ticker)}"${selectedTradeIds.has(trade.id) ? " checked" : ""}></td>` +
          headerColumns.map(column => cellFor(column, trade, metrics)).join("") +
          `<td>${trade.beforeChart || trade.afterChart ? '<span title="Has charts">📷</span> ' : ""}` +
          `<a href="#" data-index="${index}" class="edit-link" title="Edit">✎</a> ` +
          `<a href="#" data-index="${index}" class="delete-link" title="Delete">✕</a></td></tr>` +
          notesRow
        );
      })
      .join("");
}

["SL", "TP"].forEach(field => {
  fieldInput(field).oninput = () => {
    const stopLoss = parsePercent(fieldInput("SL").value);
    const takeProfit = parsePercent(fieldInput("TP").value);
    fieldInput("RRR").value = stopLoss && takeProfit != null ? "1:" + (Math.abs(takeProfit) / Math.abs(stopLoss)).toFixed(1) : "";
  };
});

let editingTradeId = null;

function endEdit() {
  editingTradeId = null;
  const keptValues = ["Strategy", "Review"].map(field => [field, fieldInput(field).value]);
  tradeForm.reset();
  keptValues.forEach(([field, value]) => (fieldInput(field).value = value));
  fieldInput("Entry").value = nowLocalInput();
  byId("save-trade-button").textContent = "Add trade";
  byId("cancel-edit-button").hidden = true;
}

function startEdit(trade) {
  editingTradeId = trade.id;
  TRADE_FIELDS.forEach(field => {
    const input = fieldInput(field);
    if (input) {
      input.value = ["SL", "TP", "PnL"].includes(field)
        ? String(trade[field] || "").replace("%", "")
        : (trade[field] || "");
    }
  });
  if (trade["Entry Size"] !== "") {
    fieldInput("Entry Size").value = CURRENCY_SYMBOLS[normalizeCurrency(trade.Currency)] + trade["Entry Size"];
  }
  fieldInput("SL").dispatchEvent(new Event("input"));
  byId("save-trade-button").textContent = "Save changes";
  byId("cancel-edit-button").hidden = false;
  fieldInput("Entry").scrollIntoView({ behavior: "smooth", block: "center" });
  setStatus("Editing " + trade.Ticker);
}

byId("cancel-edit-button").onclick = () => {
  endEdit();
  setStatus("");
};

// Opening an empty exit picker starts it at the entry date/time instead of today.
// If it is left untouched, the suggestion is cleared again so open trades stay open.
let exitSuggested = false;
fieldInput("Exit").onfocus = () => {
  if (fieldInput("Exit").value || !fieldInput("Entry").value) return;
  fieldInput("Exit").value = fieldInput("Entry").value;
  exitSuggested = true;
};
fieldInput("Exit").onchange = () => (exitSuggested = false);
fieldInput("Exit").onblur = () => {
  if (exitSuggested) fieldInput("Exit").value = "";
  exitSuggested = false;
};

tradeForm.onsubmit = async event => {
  event.preventDefault();
  const trade = {};
  TRADE_FIELDS.forEach(field => {
    const input = fieldInput(field);
    trade[field] = input ? input.value.trim() : "";
  });
  trade.Ticker = trade.Ticker && !trade.Ticker.startsWith("$") ? "$" + trade.Ticker : trade.Ticker;
  if (!trade.Entry || !trade.Ticker) return setStatus("Entry and Ticker are required");
  const holdMinutes = computeHoldMinutes(trade);
  if (holdMinutes != null && holdMinutes < 0) return setStatus("Exit is before entry. Check the Entry and Exit date/time");
  finalizeTrade(trade);
  try {
    const editedId = editingTradeId;
    if (editedId) await callTradesApi("PUT", { trade }, "?id=" + editedId);
    else await callTradesApi("POST", { trades: [trade] });
    endEdit();
    await loadTrades();
    setStatus(editedId ? "Updated ✓" : "Saved ✓");
  } catch (error) {
    setStatus("Save failed: " + error.message);
  }
};

byId("search-input").oninput = event => {
  const text = event.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchQuery = text.toLowerCase().trim();
    currentPage = 0;
    renderJournal();
  }, 150);
};

byId("page-size-select").onchange = event => {
  pageSize = +event.target.value;
  currentPage = 0;
  renderJournal();
};

byId("prev-page-button").onclick = () => {
  currentPage--;
  renderJournal();
};
byId("next-page-button").onclick = () => {
  currentPage++;
  renderJournal();
};

function toggleNotes(target) {
  const row = target.closest("tr.trade-row");
  if (!row || window.getSelection().toString()) return;
  const tradeId = +row.dataset.tradeId;
  const isAlreadyOpen = expandedTradeIds.has(tradeId);
  expandedTradeIds.clear();                    
  if (!isAlreadyOpen) expandedTradeIds.add(tradeId); 
  renderJournal();
}

const chartActions = createChartActions({
  findTrade: id => trades.find(trade => trade.id == id),
  reload: loadTrades,
  setStatus
});

// paste a screenshot into the open trade: fills Before first, then After
document.addEventListener("paste", event => {
  const file = [...event.clipboardData.files].find(item => item.type.startsWith("image/"));
  const trade = trades.find(entry => expandedTradeIds.has(entry.id));
  if (!file || !trade) return;
  const slot = !trade.beforeChart ? "before" : !trade.afterChart ? "after" : null;
  if (!slot) return setStatus("Both charts are set. Use replace.");
  event.preventDefault();
  chartActions.change(() => uploadChart(trade.id, slot, file), "Chart saved ✓");
});

byId("trades-table").onclick = async event => {
  const sortButton = event.target.closest(".sort-button");
  if (sortButton) {
    const { column } = sortButton.closest("th").dataset;
    sortDirection = sortColumn == column ? -sortDirection : ASCENDING_FIRST.has(column) ? 1 : -1;
    sortColumn = column;
    currentPage = 0;
    renderJournal();
    byId("trades-table").querySelector(`th[data-column="${column}"] button`).focus();
    return;
  }
  if (event.target.closest(".select-cell")) {
    if (event.target.matches("input")) toggleAuditSelection(event.target);
    return;
  }
  const chartButton = event.target.closest("[data-chart-action]");
  if (chartButton) {
    event.preventDefault();
    return chartActions.handle(chartButton, +chartButton.closest("tr.notes-row").dataset.tradeId);
  }
  const classes = event.target.classList;
  if (classes.contains("edit-link")) {
    event.preventDefault();
    return startEdit(trades[+event.target.dataset.index]);
  }
  if (!classes.contains("delete-link")) return toggleNotes(event.target);
  event.preventDefault();
  const trade = trades[+event.target.dataset.index];
  if (!confirm("Delete " + trade.Ticker + "?")) return;
  try {
    await callTradesApi("DELETE", null, "?id=" + trade.id);
    await loadTrades();
  } catch (error) {
    if (error.message != "locked") setStatus("Delete failed: " + error.message);
  }
};

function downloadFile(fileName, text, mimeType) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: mimeType }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const todayIsoDate = () => new Date().toISOString().slice(0, 10);
// current local time as a datetime-local value, e.g. "2026-12-01T07:42"
const nowLocalInput = () => {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
};

byId("export-csv-button").onclick = () =>
  downloadFile(
    "trades-" + todayIsoDate() + ".csv",
    [TRADE_FIELDS.join(",")].concat(trades.map(trade => TRADE_FIELDS.map(field => escapeCsvValue(trade[field] || "")).join(","))).join("\n") + "\n",
    "text/csv"
  );

const pinInput = byId("pin-input");
const unlockButton = byId("unlock-button");
const pinToggleButton = byId("pin-toggle-button");

function setUnlocking(isUnlocking) {
  unlockButton.disabled = isUnlocking;
  unlockButton.textContent = isUnlocking ? "Unlocking…" : "Unlock";
}

function setPinVisible(isVisible) {
  pinInput.type = isVisible ? "text" : "password";
  byId("pin-show-icon").hidden = isVisible;
  byId("pin-hide-icon").hidden = !isVisible;
  pinToggleButton.setAttribute("aria-pressed", isVisible);
  pinToggleButton.setAttribute("aria-label", isVisible ? "Hide PIN" : "Show PIN");
}

function shakeLockCard() {
  const lockCard = byId("lock-card");
  lockCard.classList.remove("shake");
  void lockCard.offsetWidth; // restart the animation
  lockCard.classList.add("shake");
}

byId("pin-form").onsubmit = async event => {
  event.preventDefault();
  const lockError = byId("lock-error");
  lockError.textContent = "";
  setUnlocking(true);
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: pinInput.value })
    });
    if (response.ok) {
      pinInput.value = "";
      setPinVisible(false);
      loadTrades();
      return;
    }
    const body = await response.json().catch(() => ({}));
    lockError.textContent = body.error || "Server error " + response.status;
    if (response.status == 401) {
      pinInput.value = "";
      pinInput.focus();
      shakeLockCard();
    }
  } catch (error) {
    lockError.textContent = "Network error";
  } finally {
    setUnlocking(false);
  }
};

pinToggleButton.onmousedown = event => event.preventDefault(); // keep the keyboard open
pinToggleButton.onclick = () => setPinVisible(pinInput.type == "password");

byId("lock-button").onclick = async () => {
  await lockSession();
  trades = [];
  renderJournal();
  setStatus("");
  showView("locked");
  setPinVisible(false);
};

const periodSelect = byId("period-select");
periodSelect.innerHTML = PERIOD_OPTIONS_HTML;
periodSelect.value = selectedPeriod;
periodSelect.title = "All trades";
periodSelect.onchange = event => {
  selectedPeriod = event.target.value;
  const range = periodRange(selectedPeriod);
  periodSelect.title = range ? range[0] + " → " + range[1] : "All trades";
  currentPage = 0;
  renderJournal();
};

initAudit({ getTrades: () => trades, reloadTrades: loadTrades });
byId("reload-button").onclick = loadTrades;
fieldInput("Entry").value = nowLocalInput();
loadTrades();

window.addEventListener("online", () => {
  byId("lock-error").textContent = "";
  loadTrades();
});
window.addEventListener("offline", () => setStatus(OFFLINE_MESSAGE));

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js"));
}
