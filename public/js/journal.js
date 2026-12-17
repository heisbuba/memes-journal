import "./tag-input.js";
import { byId, setStatus } from "./dom.js";
import { requestApi, lockSession } from "./api.js";
import { TRADE_FIELDS, escapeCsvValue, parsePercent, CURRENCY_SYMBOLS, normalizeCurrency, formatMoney, entryDateOf, computeHoldMinutes, formatDuration, calculateTrade, sum, average, formatPercent, escapeHtml, finalizeTrade, summarizeByCurrency, formatAverage, periodRange, PERIOD_OPTIONS_HTML, signClass, formatDateTime } from "./calc.js";
import { chartSlotsHtml, uploadChart, createChartActions } from "./chart-viewer.js";

let trades = [];

const tradeForm = byId("trade-form");
// Review is a radio group, and `.value` works on the group as it does on a single input
const fieldInput = field => tradeForm.elements[field] ?? tradeForm.querySelector(`[name="${field}"]`);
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

// cumulative PnL curve with a soft fill, for the stats hero
function sparklineSvg(values) {
  if (values.length < 2) return "";
  const low = Math.min(0, ...values);
  const span = Math.max(0, ...values) - low || 1;
  const line = values
    .map((value, i) => `${((i / (values.length - 1)) * 300).toFixed(1)} ${(66 - ((value - low) / span) * 62).toFixed(1)}`)
    .join(" L");
  const tone = values.at(-1) >= 0 ? "var(--g)" : "var(--r)";
  return (
    `<svg class="sparkline" viewBox="0 0 300 70" preserveAspectRatio="none" role="img" aria-label="Cumulative PnL">` +
    `<defs><linearGradient id="sparkline-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${tone}" stop-opacity=".28"/><stop offset="1" stop-color="${tone}" stop-opacity="0"/></linearGradient></defs>` +
    `<path d="M${line} V70 H0Z" fill="url(#sparkline-fill)"/>` +
    `<path d="M${line}" fill="none" stroke="${tone}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`
  );
}

const TIME_ORDER = ["Night", "Morning", "Afternoon", "Evening"];
const LONGER_HOLD_RATIO = 1.2;

const tradesLabel = count => `${count} trade${count == 1 ? "" : "s"}`;

// one PnL bar row per distinct label; `order` lists the labels' first words when they have a fixed order
function breakdownBarsHtml(entries, labelOf, order) {
  const groups = Object.entries(Object.groupBy(entries, entry => labelOf(entry) || "-")).map(([label, members]) => {
    const metricsList = members.map(({ metrics }) => metrics);
    return {
      label,
      count: metricsList.length,
      winRate: metricsList.filter(metrics => metrics.result == "Win").length / metricsList.length,
      totalPnl: sum(metricsList.map(metrics => metrics.pnl))
    };
  });
  if (!groups.length) return `<p class="muted">No closed trades yet.</p>`;
  const positionOf = group => order.indexOf(group.label.split(" ")[0]);
  groups.sort((first, second) => (order ? positionOf(first) - positionOf(second) : second.totalPnl - first.totalPnl));
  const widest = Math.max(...groups.map(group => Math.abs(group.totalPnl))) || 1;
  return groups
    .map(group => {
      const side = group.totalPnl < 0 ? "right" : "left";
      const width = (Math.abs(group.totalPnl) / widest) * 50;
      return (
        `<div class="breakdown-row"><div>${escapeHtml(group.label)}<small>${tradesLabel(group.count)} · ${formatPercent(group.winRate, 0)} win</small></div>` +
        `<div class="track" aria-hidden="true"><i class="${signClass(group.totalPnl)}" style="${side}:50%;width:${width.toFixed(1)}%"></i></div>` +
        `<b class="${signClass(group.totalPnl)}">${formatPercent(group.totalPnl)}</b></div>`
      );
    })
    .join("");
}


const SEARCH_FIELDS = ["Ticker", "Strategy", "Tags", "Notes", "Review"];
let searchTimer, searchQuery = "", sortColumn = "Date", sortDirection = -1, currentPage = 0, pageSize = 20, selectedPeriod = "all";
const expandedTradeIds = new Set();

// sort value of each table column
const SORT_VALUE_GETTERS = {
  Date: entry => entry.trade.Entry,
  Ticker: entry => (entry.trade.Ticker || "").toLowerCase(),
  Strategy: entry => (entry.trade.Strategy || "").toLowerCase(),
  Size: entry => entry.metrics.amount,
  PnL: entry => entry.metrics.pnl,
  Result: entry => entry.metrics.result,
  Review: entry => entry.trade.Review || null,
  Hold: entry => entry.metrics.holdHours
};

// text columns sort A-Z first; numbers and dates start with the biggest or newest
const ASCENDING_FIRST = new Set(["Ticker", "Strategy", "Result", "Review"]);

// the other trade details live in the expanded row
const TABLE_COLUMNS = [
  { name: "Date", cell: ({ trade }) => escapeHtml(entryDateOf(trade)) },
  { name: "Ticker", cell: ({ trade }) => `<b>${escapeHtml(trade.Ticker)}</b>` },
  { name: "Strategy", phoneHidden: true, cell: ({ trade }) => escapeHtml(trade.Strategy || "") },
  { name: "Size", numeric: true, cell: ({ metrics }) => (metrics.amount == null ? "" : formatMoney(metrics.amount, metrics.currency)) },
  { name: "PnL", numeric: true, cell: ({ metrics }) => (metrics.pnl == null ? "—" : `<b class="${signClass(metrics.pnl)}">${formatPercent(metrics.pnl)}</b>`) },
  { name: "Result", cell: ({ metrics }) => `<span class="chip ${(metrics.result || "").toLowerCase()}">${metrics.result || "Open"}</span>` },
  { name: "Review", phoneHidden: true, cell: ({ trade }) => escapeHtml(trade.Review || "") },
  { name: "Hold", phoneHidden: true, cell: ({ metrics }) => formatDuration(metrics.holdMinutes) }
];
const columnClasses = ({ numeric, phoneHidden }) => [numeric && "numeric", phoneHidden && "phone-hidden"].filter(Boolean).join(" ");

function tradeFactsHtml(trade, metrics) {
  return [
    ["Entry MC", trade.MC],
    ["Exit MC", trade["Exit MC"]],
    ["SL", trade.SL],
    ["TP", trade.TP],
    ["RRR", trade.RRR],
    ["PnL amount", metrics.pnlAmount == null ? "" : formatMoney(metrics.pnlAmount, metrics.currency)],
    ["SL excess", metrics.slExcess ? formatPercent(metrics.slExcess) : ""],
    ["Time of day", metrics.timeOfDay],
    ["Held", metrics.holdMinutes == null ? "" : `${formatDateTime(trade.Entry)} → ${formatDateTime(trade.Exit)}`]
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join("");
}

function detailRowHtml({ trade, index, metrics }) {
  const tags = (trade.Tags || "").split(",").map(tag => tag.trim()).filter(Boolean);
  return (
    `<tr class="detail-row" data-trade-id="${trade.id}"><td colspan="${TABLE_COLUMNS.length + 1}"><div class="detail-grid"><div>` +
    `<dl class="facts">${tradeFactsHtml(trade, metrics)}</dl>` +
    `<b>Notes</b><div class="notes-text">${trade.Notes ? escapeHtml(trade.Notes) : "<em>No notes for this trade.</em>"}</div>` +
    tags.map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join("") +
    `<div class="detail-actions">` +
    `<button type="button" class="secondary" data-trade-action="edit" data-index="${index}">Edit</button>` +
    `<button type="button" class="secondary" data-trade-action="delete" data-index="${index}">Delete</button></div>` +
    `</div>${chartSlotsHtml(trade)}</td></tr>`
  );
}

function tradeRowsHtml(entry, isExpanded) {
  const { trade, metrics } = entry;
  const hasCharts = trade.beforeChart || trade.afterChart;
  return (
    `<tr class="trade-row ${(metrics.result || "").toLowerCase()}${isExpanded ? " expanded" : ""}" data-trade-id="${trade.id}" tabindex="0" aria-expanded="${isExpanded}">` +
    TABLE_COLUMNS.map(column => `<td class="${columnClasses(column)}">${column.cell(entry)}</td>`).join("") +
    `<td class="chevron">${hasCharts ? "📷 " : ""}${isExpanded ? "▴" : "▾"}</td></tr>` +
    (isExpanded ? detailRowHtml(entry) : "")
  );
}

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

  const holdMinutesOf = group => group.map(metrics => metrics.holdMinutes).filter(minutes => minutes != null);
  const winnerHoldAverage = average(holdMinutesOf(winners));
  const loserHoldAverage = average(holdMinutesOf(losers));
  const loserHoldRatio = winnerHoldAverage ? loserHoldAverage / winnerHoldAverage : 0;

  // [value, label, optional note]
  const kpis = [
    [closedMetrics.length ? formatPercent(winners.length / closedMetrics.length) : "-", "Win rate", avgRiskReward ? `Break-even ${formatPercent(1 / (1 + avgRiskReward))}` : ""],
    [grossLoss ? (grossWin / grossLoss).toFixed(2) : "-", "Profit factor"],
    [formatAverage(closedMetrics.filter(metrics => metrics.rMultiple != null).map(metrics => metrics.rMultiple), value => value.toFixed(2) + "R"), "Avg R per trade"],
    [closedMetrics.length, "Trades"],
    [formatAverage(holdMinutesOf(winners), formatDuration), "Avg hold, winners"],
    [
      formatAverage(holdMinutesOf(losers), formatDuration),
      "Avg hold, losers",
      loserHoldRatio >= LONGER_HOLD_RATIO ? `<i class="negative">Losers held ${loserHoldRatio.toFixed(1)}× longer</i>` : ""
    ]
  ];

  const moneyByCurrency = summarizeByCurrency(closedMetrics);
  moneyByCurrency.forEach(row => {
    kpis.push(
      [`<i class="positive">${formatMoney(row.gained, row.currency)}</i>`, `Gained (${row.currency})`],
      [`<i class="${row.lost ? "negative" : ""}">${formatMoney(-row.lost, row.currency)}</i>`, `Lost (${row.currency})`]
    );
  });
  byId("stats-summary").innerHTML = kpis
    .map(([value, label, note]) => `<div class="kpi"><b>${value}</b><span>${label}</span>${note ? `<em>${note}</em>` : ""}</div>`)
    .join("");

  let runningPnl = 0;
  const cumulativePnl = [...closedEntries]
    .sort((a, b) => (a.trade.Entry || "").localeCompare(b.trade.Entry || ""))
    .map(({ metrics }) => (runningPnl += metrics.pnl));
  const netByCurrency = moneyByCurrency.map(row => `<b class="${signClass(row.net)}">${formatMoney(row.net, row.currency)}</b>`).join(" · ");
  byId("stats-hero").innerHTML =
    `<div><div class="hero-label">Total PnL · ${tradesLabel(closedMetrics.length)} closed</div>` +
    `<div class="hero-value ${signClass(totalPnl)}">${formatPercent(totalPnl)}</div></div>` +
    sparklineSvg(cumulativePnl) +
    (netByCurrency ? `<div class="hero-net">Net ${netByCurrency}</div>` : "");

  byId("strategy-bars").innerHTML = breakdownBarsHtml(closedEntries, ({ trade }) => trade.Strategy);
  byId("time-of-day-bars").innerHTML = breakdownBarsHtml(closedEntries, ({ metrics }) => metrics.timeOfDay, TIME_ORDER);
  byId("review-bars").innerHTML = breakdownBarsHtml(closedEntries, ({ trade }) => trade.Review);
  fieldInput("Tags").setSuggestions(trades);

  byId("strategy-list").innerHTML = [...new Set(trades.map(trade => trade.Strategy).filter(Boolean))]
    .map(strategy => `<option value="${strategy.replace(/"/g, "&quot;")}">`)
    .join("");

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

  byId("trades-table").innerHTML =
    `<tr>${TABLE_COLUMNS.map(column =>
      `<th class="sortable ${columnClasses(column)}" data-column="${column.name}"${sortColumn == column.name ? ` aria-sort="${sortDirection > 0 ? "ascending" : "descending"}"` : ""}>` +
      `<button type="button" class="sort-button">${column.name}<span class="sort-arrow" aria-hidden="true"></span></button></th>`
    ).join("")}<th></th></tr>` +
    pageEntries.map(entry => tradeRowsHtml(entry, expandedTradeIds.has(entry.trade.id))).join("");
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
  byId("log-card").open = true;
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
  byId("trades-table").querySelector(`tr.trade-row[data-trade-id="${tradeId}"]`).focus({ preventScroll: true });
}

async function deleteTrade(trade) {
  if (!confirm("Delete " + trade.Ticker + "?")) return;
  try {
    await callTradesApi("DELETE", null, "?id=" + trade.id);
    await loadTrades();
  } catch (error) {
    if (error.message != "locked") setStatus("Delete failed: " + error.message);
  }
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
  const chartButton = event.target.closest("[data-chart-action]");
  if (chartButton) {
    event.preventDefault();
    return chartActions.handle(chartButton, +chartButton.closest("tr.detail-row").dataset.tradeId);
  }
  const actionButton = event.target.closest("[data-trade-action]");
  if (actionButton) {
    const trade = trades[+actionButton.dataset.index];
    return actionButton.dataset.tradeAction == "edit" ? startEdit(trade) : deleteTrade(trade);
  }
  toggleNotes(event.target);
};

byId("trades-table").onkeydown = event => {
  if ((event.key == "Enter" || event.key == " ") && event.target.matches("tr.trade-row")) {
    event.preventDefault();
    toggleNotes(event.target);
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
