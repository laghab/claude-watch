const POLL_INTERVAL_MS = 4000;
const SERIES_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
const OTHER_COLOR = "var(--series-other)";
const CHART_GAP_PX = 2;
const THEMES = ["default", "amber", "blue", "mono"];
const THEME_ICONS = { default: "◐", amber: "☀", blue: "❄", mono: "◻" };

let currentBreakdownBy = "model";
let lastResets = null;
const expandedSessions = new Set();

// ---- state for new interactive features (chart range, sorting, filtering) ----
let chartDays = 30;
let breakdownSort = { key: "tokens", dir: "desc" };
let sessionsSort = { key: "lastSeen", dir: "desc" };
let sessionsFilterText = "";
let lastBreakdownData = null; // cached last-fetched rows, for client-side sort + CSV export
let lastSessionsData = null;
let lastHistoryData = null;

function formatTokens(n) {
  return new Intl.NumberFormat("en-US").format(Math.round(n));
}

function formatCost(usd, unpricedTokens) {
  const base = `$${usd.toFixed(4)}`;
  return unpricedTokens > 0 ? `${base} (+${formatTokens(unpricedTokens)} unpriced)` : base;
}

function setCard(prefix, usage) {
  const tokensEl = document.getElementById(`${prefix}-tokens`);
  const costEl = document.getElementById(`${prefix}-cost`);
  const newText = formatTokens(usage.totalTokens);
  if (tokensEl.textContent !== newText) {
    tokensEl.textContent = newText;
    tokensEl.classList.add("flash");
    setTimeout(() => tokensEl.classList.remove("flash"), 400);
  }
  costEl.textContent = formatCost(usage.costUsd, usage.unpricedTokens);
}

function emptyUsage() {
  return { totalTokens: 0, costUsd: 0, unpricedTokens: 0 };
}

function formatCountdown(resetIso) {
  if (!resetIso) return "not started";
  const diffMs = new Date(resetIso).getTime() - Date.now();
  if (diffMs <= 0) return "resetting...";
  const totalSeconds = Math.floor(diffMs / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `resets in ${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

function tickCountdowns() {
  if (!lastResets) return;
  document.getElementById("session-countdown").textContent = formatCountdown(
    lastResets.session.estimatedResetAt
  );
  document.getElementById("weekly-countdown").textContent = formatCountdown(
    lastResets.weekly.estimatedResetAt
  );
}

async function fetchJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

function setMeter(fillId, pctId, meterId, percent) {
  const fill = document.getElementById(fillId);
  const pctEl = document.getElementById(pctId);
  const meterEl = document.getElementById(meterId);
  if (meterEl) meterEl.hidden = false;
  const clamped = Math.max(0, Math.min(100, percent));
  fill.style.width = `${clamped}%`;
  fill.classList.toggle("over-budget", percent > 100);
  pctEl.textContent = `${percent.toFixed(1)}%${percent > 100 ? " (over)" : ""}`;
}

async function refreshOverview() {
  const data = await fetchJson("/api/overview");
  setCard("today", data.today);
  setCard("session", data.session ?? emptyUsage());
  setCard("weekly", data.weekly ?? emptyUsage());
  setCard("alltime", data.allTime);
  document.getElementById("scope-note").textContent = data.machineScopeNote;
  document.getElementById("footer").textContent = `pricing table last updated ${data.pricingLastUpdated}`;

  const { budgets, cacheEfficiencyPercent, dailyBudget } = data;

  if (budgets.sessionPercent != null) {
    setMeter("session-budget-fill", "session-budget-pct", "session-budget-meter", budgets.sessionPercent);
  }
  if (budgets.weeklyPercent != null) {
    setMeter("weekly-budget-fill", "weekly-budget-pct", "weekly-budget-meter", budgets.weeklyPercent);
  }

  // Daily budget meter + projection
  const dailyMeter = document.getElementById("daily-budget-meter");
  const warningEl = document.getElementById("daily-warning");
  const rateHint = document.getElementById("daily-rate-hint");
  if (dailyBudget) {
    dailyMeter.hidden = false;
    setMeter("daily-budget-fill", "daily-budget-pct", null, dailyBudget.todayPercent);

    if (dailyBudget.ratePerHour != null) {
      rateHint.hidden = false;
      document.getElementById("daily-rate").textContent = `~${formatTokens(dailyBudget.ratePerHour)}/hr`;
      document.getElementById("daily-projected-pct").textContent = `${dailyBudget.projectedPercent.toFixed(1)}%`;
    } else {
      rateHint.hidden = true;
    }

    // Warning
    if (dailyBudget.todayPercent > 100) {
      warningEl.hidden = false;
      warningEl.textContent = `⚠ OVER BUDGET: Used ${dailyBudget.todayPercent.toFixed(1)}% of your daily allowance (${formatTokens(dailyBudget.todayUsage)} / ${formatTokens(dailyBudget.dailyBudget)} tokens). At this rate you risk exhausting your weekly quota early.`;
      warningEl.className = "warning-banner warn-over";
    } else if (dailyBudget.projectedPercent != null && dailyBudget.projectedPercent > 100) {
      warningEl.hidden = false;
      warningEl.textContent = `⚠ ON TRACK TO EXCEED: At ~${formatTokens(dailyBudget.ratePerHour)}/hr you're projected to use ${dailyBudget.projectedPercent.toFixed(0)}% of your daily budget (${formatTokens(dailyBudget.projectedDaily)} tok). Slow down to stay within your weekly quota.`;
      warningEl.className = "warning-banner warn-track";
    } else {
      warningEl.hidden = true;
    }
  } else {
    dailyMeter.hidden = true;
    warningEl.hidden = true;
  }

  const cacheFill = document.getElementById("cache-eff-fill");
  const cachePct = document.getElementById("cache-eff-pct");
  if (cacheEfficiencyPercent == null) {
    cachePct.textContent = "n/a";
    cacheFill.style.width = "0%";
  } else {
    cachePct.textContent = `${cacheEfficiencyPercent.toFixed(1)}%`;
    cacheFill.style.width = `${Math.max(0, Math.min(100, cacheEfficiencyPercent))}%`;
  }
}

async function refreshResets() {
  lastResets = await fetchJson("/api/resets");
  tickCountdowns();
}

// ---- sort helpers ----
function applySort(rows, sortState, accessors) {
  const { key, dir } = sortState;
  const accessor = accessors[key];
  if (!accessor) return rows;
  const sorted = [...rows].sort((a, b) => {
    const va = accessor(a);
    const vb = accessor(b);
    if (typeof va === "string") return va.localeCompare(vb);
    return va - vb;
  });
  if (dir === "desc") sorted.reverse();
  return sorted;
}

function wireSortableHeaders(tableId, sortState, onChange) {
  const table = document.getElementById(tableId);
  table.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (sortState.key === key) {
        sortState.dir = sortState.dir === "asc" ? "desc" : "asc";
      } else {
        sortState.key = key;
        sortState.dir = key === "key" || key === "session" || key === "project" ? "asc" : "desc";
      }
      updateSortHeaderStyles(table, sortState);
      onChange();
    });
  });
  updateSortHeaderStyles(table, sortState);
}

function updateSortHeaderStyles(table, sortState) {
  table.querySelectorAll("th[data-sort]").forEach((th) => {
    const active = th.dataset.sort === sortState.key;
    th.classList.toggle("sort-active", active);
    const existingArrow = th.querySelector(".sort-arrow");
    if (existingArrow) existingArrow.remove();
    if (active) {
      const arrow = document.createElement("span");
      arrow.className = "sort-arrow";
      arrow.textContent = sortState.dir === "asc" ? "▲" : "▼";
      th.appendChild(arrow);
    }
  });
}

async function refreshBreakdown() {
  const data = await fetchJson(`/api/breakdown?by=${currentBreakdownBy}`);
  lastBreakdownData = data;
  renderBreakdown();
}

function renderBreakdown() {
  if (!lastBreakdownData) return;
  const accessors = {
    key: (e) => e.key,
    tokens: (e) => e.usage.totalTokens,
    cost: (e) => e.usage.costUsd,
  };
  const rows = applySort(lastBreakdownData.entries, breakdownSort, accessors);
  const tbody = document.querySelector("#breakdown-table tbody");
  tbody.innerHTML = "";
  for (const entry of rows) {
    const tr = document.createElement("tr");
    const unpricedNote = entry.usage.unpricedTokens > 0 ? ` <span class="unpriced">unpriced: ${formatTokens(entry.usage.unpricedTokens)}</span>` : "";
    tr.innerHTML = `<td>${entry.key}</td><td>${formatTokens(entry.usage.totalTokens)}</td><td>$${entry.usage.costUsd.toFixed(4)}${unpricedNote}</td>`;
    tbody.appendChild(tr);
  }
}

async function refreshHistory() {
  const data = await fetchJson("/api/history");
  lastHistoryData = data;
  const tbody = document.querySelector("#history-table tbody");
  tbody.innerHTML = "";
  for (const entry of data.entries.slice(0, 30)) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${entry.day}</td><td>${formatTokens(entry.usage.totalTokens)}</td><td>$${entry.usage.costUsd.toFixed(4)}</td>`;
    tbody.appendChild(tr);
  }
}

function colorForSeries(model, models) {
  const idx = models.indexOf(model);
  if (model === "other" || idx === -1 || idx >= SERIES_COLORS.length) return OTHER_COLOR;
  return SERIES_COLORS[idx];
}

function niceCeil(value) {
  if (value <= 0) return 1;
  const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
  const normalized = value / magnitude;
  const niceNorm = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return niceNorm * magnitude;
}

function roundedTopRectPath(x, y, width, height, r) {
  const radius = Math.min(r, width / 2, height);
  return `M${x + radius},${y} H${x + width - radius} Q${x + width},${y} ${x + width},${y + radius} V${y + height} H${x} V${y + radius} Q${x},${y} ${x + radius},${y} Z`;
}

async function renderChart() {
  const data = await fetchJson(`/api/timeseries?days=${chartDays}`);
  const svg = document.getElementById("chart-svg");
  const tooltip = document.getElementById("chart-tooltip");
  const legend = document.getElementById("chart-legend");
  svg.innerHTML = "";
  legend.innerHTML = "";

  const W = 900;
  const H = 180;
  const marginTop = 14;
  const marginBottom = 22;
  const plotHeight = H - marginTop - marginBottom;
  const baseline = H - marginBottom;

  // Legend — one swatch per series, in fixed categorical order (never color-alone identity).
  for (const model of data.models) {
    const item = document.createElement("span");
    const color = colorForSeries(model, data.models);
    item.innerHTML = `<span class="swatch" style="background:${color}"></span>${model}`;
    legend.appendChild(item);
  }
  if (data.models.length === 0) {
    legend.textContent = "no usage recorded yet";
  }

  // Y scale from the max single-day total across the window, rounded to a clean number.
  let maxDayTotal = 0;
  for (const day of data.days) {
    const dayEntries = data.entries[day];
    if (!dayEntries) continue;
    const dayTotal = Object.values(dayEntries).reduce((sum, u) => sum + u.costUsd, 0);
    if (dayTotal > maxDayTotal) maxDayTotal = dayTotal;
  }
  const yMax = niceCeil(maxDayTotal || 1);

  const svgns = "http://www.w3.org/2000/svg";
  function el(tag, attrs) {
    const e = document.createElementNS(svgns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  }

  // Gridlines (recessive, hairline) at 0%, 50%, 100% of yMax.
  for (const frac of [0, 0.5, 1]) {
    const y = baseline - plotHeight * frac;
    svg.appendChild(el("line", { class: "gridline", x1: 0, x2: W, y1: y, y2: y }));
    const label = frac === 0 ? "$0" : `$${(yMax * frac).toFixed(frac === 1 && yMax < 1 ? 3 : 2)}`;
    const t = el("text", { x: 4, y: y - 3 });
    t.textContent = label;
    svg.appendChild(t);
  }

  const slotWidth = W / data.days.length;
  const barWidth = Math.min(24, slotWidth - 4);

  data.days.forEach((day, i) => {
    const dayEntries = data.entries[day] ?? {};
    const x = i * slotWidth + (slotWidth - barWidth) / 2;
    let cumulative = 0;
    const seriesForDay = data.models.filter((m) => dayEntries[m]);

    seriesForDay.forEach((model, si) => {
      const usage = dayEntries[model];
      const segHeight = (usage.costUsd / yMax) * plotHeight;
      const isTop = si === seriesForDay.length - 1;
      const segBottomY = baseline - cumulative;
      const rawTopY = segBottomY - segHeight;
      const drawTopY = isTop ? rawTopY : rawTopY + CHART_GAP_PX;
      const drawHeight = Math.max(0, segBottomY - drawTopY);
      cumulative += segHeight;

      if (drawHeight <= 0) return;

      const color = colorForSeries(model, data.models);
      let shape;
      if (isTop) {
        shape = el("path", { d: roundedTopRectPath(x, drawTopY, barWidth, drawHeight, 3), fill: color });
      } else {
        shape = el("rect", { x, y: drawTopY, width: barWidth, height: drawHeight, fill: color });
      }
      shape.classList.add("chart-bar-segment");
      shape.addEventListener("mousemove", (ev) => {
        tooltip.innerHTML = `<strong>${day}</strong><br>${model}<br>$${usage.costUsd.toFixed(4)} · ${formatTokens(usage.totalTokens)} tok`;
        tooltip.style.left = `${ev.offsetX + 12}px`;
        tooltip.style.top = `${ev.offsetY - 10}px`;
        tooltip.classList.add("visible");
      });
      shape.addEventListener("mouseleave", () => tooltip.classList.remove("visible"));
      svg.appendChild(shape);
    });

    // Sparse day labels, stride scaled to the visible range, to avoid overlap/clipping.
    const labelStride = Math.max(1, Math.round(data.days.length / 12));
    if (i % labelStride === 0 || i === data.days.length - 1) {
      const t = el("text", { x: x + barWidth / 2, y: H - 6, "text-anchor": "middle" });
      t.textContent = day.slice(5); // MM-DD
      svg.appendChild(t);
    }
  });
}

function sessionMatchesFilter(s, filterText) {
  if (!filterText) return true;
  const needle = filterText.toLowerCase();
  return s.project.toLowerCase().includes(needle) || s.sessionId.toLowerCase().includes(needle);
}

async function refreshSessions() {
  const data = await fetchJson("/api/sessions");
  lastSessionsData = data;
  renderSessions();
}

function renderSessions() {
  if (!lastSessionsData) return;
  const accessors = {
    session: (s) => s.sessionId,
    project: (s) => s.project,
    lastSeen: (s) => s.lastTimestamp,
    tokens: (s) => s.usage.totalTokens,
    cost: (s) => s.usage.costUsd,
  };
  const filtered = lastSessionsData.entries.filter((s) => sessionMatchesFilter(s, sessionsFilterText));
  const rows = applySort(filtered, sessionsSort, accessors);

  const tbody = document.querySelector("#sessions-table tbody");
  tbody.innerHTML = "";

  if (rows.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.style.color = "var(--dim)";
    td.style.textAlign = "center";
    td.style.padding = "12px 0";
    td.textContent = sessionsFilterText ? "no sessions match that filter" : "no sessions recorded yet";
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const s of rows.slice(0, 50)) {
    const tr = document.createElement("tr");
    tr.className = "session-row";
    tr.dataset.sessionId = s.sessionId;
    const isExpanded = expandedSessions.has(s.sessionId);
    tr.innerHTML = `<td><span class="expand-arrow">${isExpanded ? "▾" : "▸"}</span></td><td>${s.sessionId.slice(0, 12)}</td><td>${s.project}</td><td>${s.lastTimestamp.replace("T", " ").slice(0, 16)}</td><td>${formatTokens(s.usage.totalTokens)}</td><td>$${s.usage.costUsd.toFixed(4)}</td>`;
    tr.addEventListener("click", () => toggleSessionDetail(s.sessionId, tr));
    tbody.appendChild(tr);
    if (isExpanded) {
      renderSessionDetail(s.sessionId, tr);
    }
  }
}

async function toggleSessionDetail(sessionId, rowEl) {
  if (expandedSessions.has(sessionId)) {
    expandedSessions.delete(sessionId);
    const next = rowEl.nextElementSibling;
    if (next && next.classList.contains("session-detail-row")) next.remove();
    rowEl.querySelector(".expand-arrow").textContent = "▸";
  } else {
    expandedSessions.add(sessionId);
    rowEl.querySelector(".expand-arrow").textContent = "▾";
    await renderSessionDetail(sessionId, rowEl);
  }
}

async function renderSessionDetail(sessionId, rowEl) {
  const data = await fetchJson(`/api/session-detail?id=${encodeURIComponent(sessionId)}`);
  const detailRow = document.createElement("tr");
  detailRow.className = "session-detail-row";
  const td = document.createElement("td");
  td.colSpan = 6;
  const rows = data.entries
    .map(
      (r) =>
        `<tr><td>${r.timestamp.replace("T", " ").slice(0, 19)}</td><td>${r.model}</td><td>${formatTokens(r.inputTokens)}</td><td>${formatTokens(r.outputTokens)}</td><td>${formatTokens(r.cacheRead)}</td><td>${r.costUsd == null ? "unpriced" : "$" + r.costUsd.toFixed(5)}</td></tr>`
    )
    .join("");
  td.innerHTML = `<table class="session-detail-table"><thead><tr><th>time</th><th>model</th><th>in</th><th>out</th><th>cache read</th><th>cost</th></tr></thead><tbody>${rows}</tbody></table><div style="padding:6px 10px;"><button class="icon-btn small" data-copy-session="${sessionId}">⧉ copy session id</button></div>`;
  detailRow.appendChild(td);
  rowEl.after(detailRow);
  const copyBtn = td.querySelector("[data-copy-session]");
  if (copyBtn) {
    copyBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      copyToClipboard(sessionId, "session id copied");
    });
  }
}

async function refreshAll() {
  try {
    await Promise.all([
      refreshOverview(),
      refreshResets(),
      refreshBreakdown(),
      refreshHistory(),
      renderChart(),
      refreshSessions(),
    ]);
    markRefreshed();
  } catch (err) {
    console.error("claude-watch: refresh failed", err);
    showToast("refresh failed — check the server");
  }
}

// ---- toast ----
let toastTimer = null;
function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.hidden = false;
  requestAnimationFrame(() => toast.classList.add("visible"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("visible");
    setTimeout(() => {
      toast.hidden = true;
    }, 200);
  }, 1800);
}

function copyToClipboard(text, message) {
  navigator.clipboard
    .writeText(text)
    .then(() => showToast(message))
    .catch(() => showToast("copy failed"));
}

// ---- last-updated indicator ----
function markRefreshed() {
  const el = document.getElementById("last-updated");
  const now = new Date();
  el.textContent = `updated ${now.toLocaleTimeString()}`;
}

// ---- CSV export ----
function downloadCsv(filename, rows) {
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`exported ${filename}`);
}

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---- theme cycling ----
function applyTheme(theme) {
  if (theme === "default") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
  document.getElementById("theme-btn").textContent = THEME_ICONS[theme] ?? "◐";
  try {
    localStorage.setItem("claude-watch-theme", theme);
  } catch (e) {
    // localStorage unavailable — theme just won't persist across reloads
  }
}

function cycleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "default";
  const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
  applyTheme(next);
  showToast(`theme: ${next}`);
}

function loadSavedTheme() {
  let saved = "default";
  try {
    saved = localStorage.getItem("claude-watch-theme") || "default";
  } catch (e) {
    // ignore
  }
  if (THEMES.includes(saved)) applyTheme(saved);
}

// ---- collapsible panels ----
function togglePanelCollapse(panelEl) {
  panelEl.classList.toggle("collapsed");
}

// ================= wiring =================

document.getElementById("toggle-model").addEventListener("click", () => {
  currentBreakdownBy = "model";
  document.getElementById("toggle-model").classList.add("active");
  document.getElementById("toggle-project").classList.remove("active");
  refreshBreakdown();
});

document.getElementById("toggle-project").addEventListener("click", () => {
  currentBreakdownBy = "project";
  document.getElementById("toggle-project").classList.add("active");
  document.getElementById("toggle-model").classList.remove("active");
  refreshBreakdown();
});

// Chart range buttons
document.querySelectorAll("#chart-range button").forEach((btn) => {
  btn.addEventListener("click", () => {
    chartDays = Number(btn.dataset.days);
    document.querySelectorAll("#chart-range button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    renderChart();
  });
});

// Sortable table headers
wireSortableHeaders("breakdown-table", breakdownSort, renderBreakdown);
wireSortableHeaders("sessions-table", sessionsSort, renderSessions);

// Sessions filter box
const sessionsFilterInput = document.getElementById("sessions-filter");
sessionsFilterInput.addEventListener("input", () => {
  sessionsFilterText = sessionsFilterInput.value.trim();
  renderSessions();
});
sessionsFilterInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") {
    sessionsFilterInput.value = "";
    sessionsFilterText = "";
    renderSessions();
    sessionsFilterInput.blur();
  }
});

// Collapsible panels — click the label (not the controls) to toggle
document.querySelectorAll(".panel-collapse-toggle").forEach((toggle) => {
  toggle.addEventListener("click", () => {
    togglePanelCollapse(toggle.closest(".panel"));
  });
});

// Click-to-copy overview cards
document.querySelectorAll(".overview .card").forEach((card) => {
  card.addEventListener("click", () => {
    const key = card.dataset.key;
    const tokensEl = card.querySelector(".card-tokens");
    const costEl = card.querySelector(".card-cost");
    if (!tokensEl) return;
    const text = `${key}: ${tokensEl.textContent} tokens, ${costEl ? costEl.textContent : ""}`.trim();
    copyToClipboard(text, "copied to clipboard");
  });
});

// CSV export buttons
document.getElementById("breakdown-export").addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (!lastBreakdownData) return;
  const header = [currentBreakdownBy, "tokens", "cost_usd", "unpriced_tokens"];
  const rows = [header, ...lastBreakdownData.entries.map((e) => [e.key, e.usage.totalTokens, e.usage.costUsd.toFixed(4), e.usage.unpricedTokens])];
  downloadCsv(`claude-watch-breakdown-${currentBreakdownBy}.csv`, rows);
});

document.getElementById("sessions-export").addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (!lastSessionsData) return;
  const header = ["session_id", "project", "first_seen", "last_seen", "models", "tokens", "cost_usd"];
  const rows = [
    header,
    ...lastSessionsData.entries.map((s) => [
      s.sessionId,
      s.project,
      s.firstTimestamp,
      s.lastTimestamp,
      s.models.join("|"),
      s.usage.totalTokens,
      s.usage.costUsd.toFixed(4),
    ]),
  ];
  downloadCsv("claude-watch-sessions.csv", rows);
});

document.getElementById("history-export").addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (!lastHistoryData) return;
  const header = ["day", "tokens", "cost_usd"];
  const rows = [header, ...lastHistoryData.entries.map((e) => [e.day, e.usage.totalTokens, e.usage.costUsd.toFixed(4)])];
  downloadCsv("claude-watch-history.csv", rows);
});

// Manual refresh button
document.getElementById("refresh-btn").addEventListener("click", () => {
  const btn = document.getElementById("refresh-btn");
  btn.classList.add("spinning");
  setTimeout(() => btn.classList.remove("spinning"), 500);
  refreshAll();
});

// Theme button
document.getElementById("theme-btn").addEventListener("click", cycleTheme);

// Help modal
const helpModal = document.getElementById("help-modal");
function openHelp() {
  helpModal.hidden = false;
}
function closeHelp() {
  helpModal.hidden = true;
}
document.getElementById("help-btn").addEventListener("click", openHelp);
document.getElementById("help-close").addEventListener("click", closeHelp);
helpModal.addEventListener("click", (ev) => {
  if (ev.target === helpModal) closeHelp();
});

// Keyboard shortcuts
document.addEventListener("keydown", (ev) => {
  const tag = document.activeElement ? document.activeElement.tagName : null;
  const typing = tag === "INPUT" || tag === "TEXTAREA";

  if (ev.key === "Escape") {
    if (!helpModal.hidden) {
      closeHelp();
    } else if (typing && document.activeElement === sessionsFilterInput) {
      sessionsFilterInput.blur();
    }
    return;
  }

  if (typing) return; // don't hijack shortcuts while typing in the filter box

  switch (ev.key) {
    case "r":
      document.getElementById("refresh-btn").click();
      break;
    case "t":
      cycleTheme();
      break;
    case "/":
      ev.preventDefault();
      sessionsFilterInput.focus();
      break;
    case "m":
      document.getElementById("toggle-model").click();
      break;
    case "p":
      document.getElementById("toggle-project").click();
      break;
    case "?":
      if (helpModal.hidden) { openHelp(); } else { closeHelp(); }
      break;
    case "1":
      document.querySelector('#chart-range button[data-days="7"]').click();
      break;
    case "2":
      document.querySelector('#chart-range button[data-days="14"]').click();
      break;
    case "3":
      document.querySelector('#chart-range button[data-days="30"]').click();
      break;
    case "4":
      document.querySelector('#chart-range button[data-days="90"]').click();
      break;
    default:
      break;
  }
});

loadSavedTheme();
refreshAll();
setInterval(refreshAll, POLL_INTERVAL_MS);
setInterval(tickCountdowns, 1000);
