"use strict";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const tierLabel = (t) => ({ pass: "no edge", check: "check news" }[t] || t);
const pct = (p) => `${Math.round(p * 100)}%`;
let CAL = null, DATA = null, REC = null;
// Shared read-only copy (site/, built by nflpicks/share.py): reads saved JSON files instead of the local server.
const STATIC = !!window.NFL_STATIC;

async function api(path, body) {
  if (STATIC) {
    const q = new URLSearchParams(path.split("?")[1] || "");
    const file = path.startsWith("/api/calendar") ? "data/calendar.json"
      : path.startsWith("/api/week") ? `data/week-${q.get("stype")}-${q.get("week")}.json`
      : path.startsWith("/api/review") ? `data/review-${q.get("stype")}-${q.get("week")}.json`
      : path.startsWith("/api/record") ? "data/record.json" : null;
    if (!file || body) throw new Error("Not available in the shared version.");
    const r = await fetch(file, { cache: "no-cache" });
    if (!r.ok) throw new Error(path.startsWith("/api/review") ? "No finished games to review for this week yet." : "This week hasn't been shared yet.");
    return r.json();
  }
  const opt = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {};
  const r = await fetch(path, opt);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

function status(msg, isErr) {
  const el = $("#status");
  if (!msg) { el.classList.add("hidden"); return; }
  el.textContent = msg;
  el.classList.toggle("error", !!isErr);
  el.classList.remove("hidden");
}

function selWeek() {
  const [stype, week] = $("#weekSel").value.split("-").map(Number);
  return { season: CAL.season, stype, week };
}

async function init() {
  document.querySelectorAll("#tabs button").forEach((b) => b.onclick = () => showTab(b.dataset.tab));
  $("#weekSel").onchange = () => loadWeek(false);
  $("#refreshBtn").onclick = () => loadWeek(true);
  if (STATIC) {
    $("#refreshBtn").classList.add("hidden");
    document.querySelector("footer").insertAdjacentHTML("afterbegin",
      "Read-only shared copy, updated Tuesday and Thursday mornings, and on Sundays after inactives are posted for each kickoff window. ");
  }
  try {
    CAL = await api("/api/calendar");
  } catch (e) { status("Could not reach ESPN: " + e.message, true); return; }
  if (STATIC && CAL.exported) {                   // the weekly task re-uploads every 2-3 days
    const ex = new Date(CAL.exported), days = (Date.now() - ex) / 864e5;
    const when = ex.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    $("#seasonLabel").insertAdjacentHTML("afterend", ` <span class="muted small">· site updated ${esc(when)}</span>`);
    if (days > 4) $("#status").insertAdjacentHTML("beforebegin",
      `<div class="status stale">This copy was last updated ${Math.floor(days)} days ago, so lines, injuries and results may be out of date.</div>`);
  }
  $("#seasonLabel").textContent = `${CAL.season} season`;
  $("#weekSel").innerHTML = CAL.weeks.map((w) =>
    `<option value="${w.stype}-${w.week}">${esc(w.label)}${w.record ? ` (${w.record})` : ""}${w.stype === CAL.stype && w.week === CAL.week ? " (current)" : ""}</option>`).join("");
  $("#weekSel").value = `${CAL.stype}-${CAL.week}`;
  const h = parseHash();                         // a shared link can open a given week and tab
  if (h.week && [...$("#weekSel").options].some((o) => o.value === h.week)) $("#weekSel").value = h.week;
  PENDING_GAME = h.game;
  showTab(h.tab || "picks", true);
  loadWeek(false);
}

// ---------- links: #week-14/predictions (regular season) or #playoffs-2/spreads ----------
const TABS = ["picks", "spreads", "predictions", "confidence", "survivor", "review", "record", "ratings"];
// one game: #week-14/picks/401772938 opens the Picks tab and scrolls to that game's card
let PENDING_GAME = null;
if (location.hash.match(/\/\d+$/)) history.scrollRestoration = "manual";   // don't let the browser undo the jump
function parseHash() {
  const m = location.hash.match(/^#(week|playoffs)-(\d+)(?:\/(\w+))?(?:\/(\d+))?/);
  const tab = location.hash.match(/^#(?:[\w-]+\/)?(\w+)$/);
  return { week: m ? `${m[1] === "week" ? 2 : 3}-${m[2]}` : null, game: m && m[4] ? m[4] : null,
           tab: m ? (TABS.includes(m[3]) ? m[3] : null) : (tab && TABS.includes(tab[1]) ? tab[1] : null) };
}
function currentTab() { return document.querySelector("#tabs button.active")?.dataset.tab || "picks"; }
function setHash(replace) {
  const [st, wk] = $("#weekSel").value.split("-");
  const h = `#${st === "3" ? "playoffs" : "week"}-${wk}/${currentTab()}`;
  if (location.hash === h || location.hash.startsWith(h + "/")) return;     // keep a game link as it is
  if (replace) history.replaceState(null, "", h); else location.hash = h;   // new entry: the back button works
}
window.addEventListener("hashchange", () => {
  const h = parseHash();
  const switching = h.week && h.week !== $("#weekSel").value && [...$("#weekSel").options].some((o) => o.value === h.week);
  if (h.game) PENDING_GAME = h.game;
  if (switching) {
    $("#weekSel").value = h.week;
    loadWeek(false, true);
  }
  if (h.tab && h.tab !== currentTab()) showTab(h.tab, true);
  if (!switching && PENDING_GAME && DATA) { scrollToGame(PENDING_GAME); PENDING_GAME = null; }
});

function showTab(name, fromHash) {
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== "tab-" + name));
  if (name === "record" && CAL) loadRecord();
  if (name === "review" && CAL) loadReview();
  if (!fromHash && CAL) setHash(false);
}

async function loadWeek(refresh, fromHash) {
  const w = selWeek();
  if (!fromHash) setHash(!location.hash || refresh);
  $("#refreshBtn").disabled = true;
  status(refresh ? "Downloading latest lines, injuries and weather and re-running the model… (about 10–40 s)"
                 : "Loading… (the first run for a week downloads the season's box scores, about 30 s)");
  try {
    DATA = refresh ? await api("/api/refresh", w)
                   : await api(`/api/week?season=${w.season}&stype=${w.stype}&week=${w.week}`);
    status("");
    renderAll();
    if (currentTab() === "review") loadReview();
    if (PENDING_GAME) {        // opened from a game link: jump once the cards (and their logos) have laid out
      const id = PENDING_GAME; PENDING_GAME = null;
      requestAnimationFrame(() => scrollToGame(id, true));
      setTimeout(() => scrollToGame(id, true), 400);
    }
  } catch (e) { status("Error: " + e.message, true); }
  $("#refreshBtn").disabled = false;
}

function renderAll() {
  const gen = new Date(DATA.generated);
  $("#genLabel").textContent = `Updated ${gen.toLocaleString()}`;
  renderPicks(); renderSpreads(); renderPredictions(); renderConfidence(); renderSurvivor(); renderRatings();
  mobilize();
}

// ---------- phone layout ----------
// Phones (style.css, max-width 640px) show each table row as a card, labeling each value with its column
// header. Long explanation notes fold behind a one-line summary on every screen.
const PHONE = window.matchMedia("(max-width: 640px)");
function mobilize(root = document) {
  root.querySelectorAll("table:not(.compact)").forEach((t) => {   // .compact tables are narrow enough to stay tables
    const heads = [...t.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    t.classList.add("stack");
    t.querySelectorAll("tbody tr").forEach((tr) => [...tr.children].forEach((td, i) => {
      if (heads[i] && !td.hasAttribute("data-label")) td.setAttribute("data-label", heads[i]);
    }));
  });
  // long explanation notes fold behind a one-line summary on every screen: the note's bold lead-in (or
  // "How to read this") plus its data-summary, if it has one
  root.querySelectorAll(".note").forEach((n) => {
    if (n.closest("details") || n.classList.contains("keep") || n.textContent.length < 220) return;
    const lead = n.firstElementChild && n.firstElementChild.tagName === "B" && n.textContent.trim().startsWith(n.firstElementChild.textContent.trim())
      ? n.firstElementChild.textContent.replace(/[.:]\s*$/, "") : "How to read this";
    const d = document.createElement("details");
    d.className = "fold";
    d.innerHTML = `<summary><b>${esc(lead)}</b>${n.dataset.summary ? ` <span class="sum">— ${esc(n.dataset.summary)}</span>` : ""}</summary>`;
    n.replaceWith(d);
    d.appendChild(n);
  });
}

function kickoff(g) {
  const d = new Date(g.date);
  return d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function resultChip(ok) {
  if (ok === null || ok === undefined) return `<span class="chip push">push</span>`;
  return ok ? `<span class="chip win">✓ correct</span>` : `<span class="chip loss">✗ wrong</span>`;
}

function gameResult(g) {
  if (g.state !== "post" || g.home_score == null) return "";
  const p = g.saved ? g.saved.pick : null;
  if (!p) return `<span class="small muted">(no pre-game pick saved)</span>`;
  const m = g.home_score - g.away_score;
  if (m === 0) return resultChip(null);
  return resultChip(p === (m > 0 ? g.home : g.away));
}

// main team colors, for the stripe across the top of each game card (away on the left, home on the right)
const TEAM_COLORS = {
  ARI: "#97233F", ATL: "#A71930", BAL: "#241773", BUF: "#00338D", CAR: "#0085CA", CHI: "#C83803", CIN: "#FB4F14",
  CLE: "#FF3C00", DAL: "#003594", DEN: "#FB4F14", DET: "#0076B6", GB: "#203731", HOU: "#03202F", IND: "#002C5F",
  JAX: "#006778", KC: "#E31837", LV: "#A5ACAF", LAC: "#0080C6", LAR: "#003594", MIA: "#008E97", MIN: "#4F2683",
  NE: "#002244", NO: "#D3BC8D", NYG: "#0B2265", NYJ: "#125740", PHI: "#004C54", PIT: "#FFB612", SF: "#AA0000",
  SEA: "#69BE28", TB: "#D50A0A", TEN: "#4B92DB", WSH: "#5A1414",
};
const teamColor = (t) => TEAM_COLORS[t] || "var(--line)";
const shortTime = (iso) => new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

function scrollToGame(id, instant) {
  const card = document.getElementById("game-" + id);
  if (!card) return;
  window.scrollTo({ top: card.getBoundingClientRect().top + window.scrollY - 8, behavior: instant ? "auto" : "smooth" });
  card.classList.remove("flash"); void card.offsetWidth; card.classList.add("flash");
}

function teamHtml(abbr, logo, rec) {
  return `<span class="team">${logo ? `<img src="${esc(logo)}" alt="">` : ""}${esc(abbr)} <span class="rec">${esc(rec)}</span></span>`;
}

// ---------- filters and sorting (Picks and Spreads tabs) ----------
const isFlag = (g) => g.ats && ["strong", "lean"].includes(g.ats.tier);
const FILTERS = {
  picks: [["all", "All games", () => true], ["flags", "Spread flags", isFlag],
          ["qb", "QB-change gaps", (g) => isFlag(g) && g.ats.driver === "qb"],
          ["st", "Special-teams edge", (g) => g.special && g.special.big],
          ["changed", "Changed", (g) => g.state === "pre" && g.changes && g.changes.length]],
  spreads: [["all", "All games", () => true], ["flags", "Strong + lean", isFlag],
            ["qb", "QB-change gaps", (g) => isFlag(g) && g.ats.driver === "qb"],
            ["key", "Crosses a key number", (g) => isFlag(g) && g.ats.key_numbers.length],
            ["st", "Special teams agree", (g) => g.ats && g.special && g.special.agrees === true]],
};
const SORTS = {
  picks: [["kickoff", "Kickoff"], ["prob", "Win %"], ["edge", "Spread edge"]],
  spreads: [["tier", "Tier"], ["edge", "Edge"], ["kickoff", "Kickoff"]],
};
const VIEW = { picks: { f: "all", s: "kickoff" }, spreads: { f: "all", s: "tier" } };
const TIER_ORDER = { strong: 0, lean: 1, pass: 2, check: 3 };
const probOf = (g) => (g.state !== "pre" && g.saved ? g.saved.pick_prob : g.pick_prob);
function viewGames(tab, games) {
  const v = VIEW[tab], f = FILTERS[tab].find((x) => x[0] === v.f) || FILTERS[tab][0];
  const by = {
    kickoff: (a, b) => new Date(a.date) - new Date(b.date),
    prob: (a, b) => probOf(b) - probOf(a),
    edge: (a, b) => (b.ats ? b.ats.edge : -1) - (a.ats ? a.ats.edge : -1),
    tier: (a, b) => (TIER_ORDER[a.ats.tier] - TIER_ORDER[b.ats.tier]) || (b.ats.edge - a.ats.edge),
  }[v.s];
  return games.filter(f[2]).sort(by);
}
function toolbar(tab, games) {
  const v = VIEW[tab];
  const btns = FILTERS[tab].map(([k, label, fn]) => {
    const n = games.filter(fn).length;
    return `<button class="fbtn${v.f === k ? " active" : ""}" data-view="${tab}" data-f="${k}"${n || k === "all" ? "" : " disabled"}>${label} <span class="n">${n}</span></button>`;
  }).join("");
  const sel = SORTS[tab].map(([k, label]) => `<option value="${k}"${v.s === k ? " selected" : ""}>${label}</option>`).join("");
  return `<div class="toolbar"><div class="fbtns">${btns}</div>
    <label class="sortlab">Sort <select class="sortsel" data-view="${tab}">${sel}</select></label></div>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest(".fbtn");
  if (!b || b.disabled) return;
  VIEW[b.dataset.view].f = b.dataset.f;
  b.dataset.view === "picks" ? renderPicks() : renderSpreads();
  mobilize($("#tab-" + b.dataset.view));
});
document.addEventListener("change", (e) => {
  const s = e.target.closest(".sortsel");
  if (!s) return;
  VIEW[s.dataset.view].s = s.value;
  s.dataset.view === "picks" ? renderPicks() : renderSpreads();
  mobilize($("#tab-" + s.dataset.view));
});

// ---------- tap-to-read explanations (work on phones, where hover tooltips don't) ----------
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-tip]");
  const old = $("#tipbox");
  if (old) { const same = old.dataset.for === t?.dataset.tipId; old.remove(); if (same) return; }
  if (!t) return;
  t.dataset.tipId = t.dataset.tipId || String(Math.random());
  const box = document.createElement("div");
  box.id = "tipbox"; box.className = "tipbox"; box.dataset.for = t.dataset.tipId;
  box.textContent = t.dataset.tip;
  document.body.appendChild(box);
  const r = t.getBoundingClientRect(), w = Math.min(320, window.innerWidth - 16);
  box.style.width = w + "px";
  box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + window.scrollX + "px";
  box.style.top = r.bottom + window.scrollY + 6 + "px";
});

function renderPicks() {
  const notes = DATA.notes || {};
  const shown = viewGames("picks", DATA.games);
  const cards = shown.map((g) => {
    const live = g.state !== "pre";
    const pick = live && g.saved ? g.saved.pick : g.pick;
    const prob = live && g.saved ? g.saved.pick_prob : g.pick_prob;
    // scores only once final: the data is refreshed a few times a week, so a mid-game score would be stale
    const score = g.state === "post" && g.home_score != null
      ? `<div class="score">${g.away} ${g.away_score} – ${g.home_score} ${g.home}</div><div>${esc(g.status_detail)}</div>`
      : g.state === "in" ? `${kickoff(g)}<div>In progress</div>` : "";
    const ats = g.ats;
    // one row of signals: spread side and tier, why the model disagrees, special teams
    const signals = ats
      ? `<span class="sig-line">Spread <b>${esc(ats.line)}</b></span> ${tierChip(g)}${ats.best_bet ? ` <span class="chip best" data-tip="${esc(TIPS.best)}">top edge</span>` : ""} ${driverChip(ats)} ${stChip(g)}`
      : `<span class="muted">No line posted</span> ${stChip(g)}`;
    const inj = g.injuries || {};
    const injList = (t) => (inj[t]?.all || []).map((p) => `<li>${esc(p.pos)} ${esc(p.name)} — ${esc(p.status)}${p.detail ? " (" + esc(p.detail) + ")" : ""}</li>`).join("") || "<li class='muted'>none listed</li>";
    const note = notes[g.id] || notes[`${g.away}@${g.home}`];
    const chg = g.state === "pre" && g.changes && g.changes.length && g.prev
      ? `<details class="changes"><summary><span class="chg">Δ</span> Changed since ${esc(shortTime(g.prev.at))} (${g.changes.length})</summary>
          <ul>${g.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></details>` : "";
    return `<div class="card game" id="game-${g.id}" style="--away:${teamColor(g.away)};--home:${teamColor(g.home)}">
      <div class="game-head">${teamHtml(g.away, g.away_logo, g.away_record)}<span class="at">@</span>${teamHtml(g.home, g.home_logo, g.home_record)}
        <div class="kick">${score || kickoff(g)}${g.neutral ? "<div>Neutral site</div>" : ""}</div></div>
      <div class="pickrow"><span class="pickbadge">${esc(pick)}</span>
        <div class="bar"><div style="width:${Math.round(prob * 100)}%"></div></div><span class="pct">${pct(prob)}</span> ${gameResult(g)}</div>
      <div class="lines"><span>Market: <b>${esc(g.market_line || "—")}</b></span><span>Model: <b>${esc(g.model_line)}</b></span>
        <span>Proj: ${g.away} ${g.proj_away} – ${g.proj_home} ${g.home}</span></div>
      <div class="signals">${signals}</div>
      <div class="verdict">${esc(g.verdict)}</div>
      ${note ? `<div class="claude"><b>Claude's review:</b> ${esc(note)}</div>` : ""}
      ${chg}
      <details class="why"><summary>Why this pick</summary>
        ${g.weather && g.weather.label ? `<div class="wx">Weather: ${esc(g.weather.label)}</div>` : ""}
        <ul class="writeup">${g.writeup.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></details>
      <details><summary>Injury report</summary>
        <div class="two"><div><b>${g.away}</b> (−${inj[g.away]?.pts ?? 0} pts)<ul class="inj">${injList(g.away)}</ul></div>
        <div><b>${g.home}</b> (−${inj[g.home]?.pts ?? 0} pts)<ul class="inj">${injList(g.home)}</ul></div></div>
      </details>
      ${STATIC ? "" : `<button class="newsbtn" data-news="${g.id}">News &amp; player notes ▸</button>`}
    </div>`;
  });
  const retro = DATA.retro ? `<div class="note keep">These picks were made after the fact with the same method, using only games played
    before this week (but knowing who actually started at QB). They weren't saved before kickoff, so they aren't in the
    Record tab's season record.</div>` : "";
  $("#tab-picks").innerHTML = `${retro}${glance()}${toolbar("picks", DATA.games)}
    <div class="grid">${cards.join("") || "<p class='muted'>No games match this filter.</p>"}</div>`;
  document.querySelectorAll("#tab-picks .glance-item").forEach((a) => a.onclick = (e) => {
    e.preventDefault();      // scroll to the card without changing the link in the address bar
    const id = a.dataset.card.slice(5);
    if (!document.getElementById("game-" + id)) { VIEW.picks.f = "all"; renderPicks(); }   // hidden by a filter
    scrollToGame(id);
  });
}
document.addEventListener("click", (e) => {          // buttons inside re-rendered tabs
  if (e.target.closest(".printbtn")) printSheet();
});

// ---------- printable pick sheet: every game on one page, with a blank column for your own picks ----------
function printSheet() {
  const w = selWeek();
  const label = $("#weekSel").selectedOptions[0]?.textContent.replace(/\s*\(.*$/, "") || `Week ${w.week}`;
  const rows = [...DATA.games].sort((a, b) => new Date(a.date) - new Date(b.date) || String(a.id).localeCompare(String(b.id))).map((g) => {
    const started = g.state !== "pre" && g.saved;
    const pick = started ? g.saved.pick : g.pick, prob = started ? g.saved.pick_prob : g.pick_prob;
    const a = g.ats, s = g.saved, sp = s && s.spread_home;      // started games: the line saved before kickoff
    const market = g.market_line || (sp != null ? (Math.abs(sp) < 0.25 ? "PK" : `${sp < 0 ? g.home : g.away} -${Math.abs(sp)}`) : "—");
    const sideLine = (t) => { const v = t === g.home ? sp : -sp; return `${t} ${v > 0 ? "+" : ""}${v}`; };
    const call = a ? `${esc(a.line)} (${esc(tierLabel(a.tier))})` : (s && s.ats_side && sp != null ? esc(sideLine(s.ats_side)) : "—");
    return `<tr><td>${kickoff(g)}</td><td>${g.away} @ ${g.home}</td><td><b>${esc(pick)}</b></td><td class="num">${pct(prob)}</td>
      <td class="num">${g.confidence ?? ""}</td><td>${esc(market)}</td><td>${call}</td><td class="blank"></td></tr>`;
  }).join("");
  let el = $("#printSheet");
  if (!el) { el = document.createElement("div"); el.id = "printSheet"; document.body.appendChild(el); }
  el.innerHTML = `<h1>NFL Picks · ${esc(label)}, ${CAL.season}</h1>
    <div class="sub">Model run ${esc(new Date(DATA.generated).toLocaleString())}. Win % is the chance the pick wins straight up;
      points are confidence points (highest = surest).</div>
    <table><thead><tr><th>Kickoff</th><th>Game</th><th>Pick</th><th class="num">Win %</th><th class="num">Points</th>
      <th>Market</th><th>Spread call</th><th>My pick</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="foot">Estimates, not guarantees. No spread is safe: in the 2019–2026 backtest the spread flags were close to a coin flip.</div>`;
  window.print();
}

// one line per game: pick, chance, and the result once it's final; tap to jump to the game's card
function glance() {
  let w = 0, l = 0;
  const items = DATA.games.map((g) => {
    const live = g.state !== "pre";
    const pick = live && g.saved ? g.saved.pick : g.pick;
    const prob = live && g.saved ? g.saved.pick_prob : g.pick_prob;
    let res = "";
    if (g.state === "post" && g.home_score != null && g.saved && g.home_score !== g.away_score) {
      const ok = g.saved.pick === (g.home_score > g.away_score ? g.home : g.away);
      ok ? w++ : l++;
      res = `<span class="dot ${ok ? "win" : "loss"}" title="${ok ? "correct" : "wrong"}">${ok ? "✓" : "✗"}</span>`;
    } else if (g.state === "in") res = `<span class="dot live" title="in progress">●</span>`;
    const changed = g.state === "pre" && g.changes && g.changes.length
      ? `<span class="chg" title="Changed since the last update: ${esc(g.changes.join("; "))}">Δ</span>` : "";
    return `<a href="#" class="glance-item" data-card="game-${g.id}">
      <span class="g-game">${g.away} @ ${g.home}</span>${changed}<span class="g-pick"><b>${esc(pick)}</b> ${pct(prob)}</span>${res}</a>`;
  });
  const allDone = DATA.games.every((g) => g.state === "post");
  const done = w + l ? ` · ${allDone ? "went" : ""} <b>${w}-${l}</b>${allDone ? "" : " so far"}` : "";
  const anyChg = DATA.games.some((g) => g.state === "pre" && g.changes && g.changes.length);
  return `<div class="glance"><div class="glance-head"><span>This week at a glance${done}</span>
      <button class="printbtn" title="A one-page sheet of every pick, for printing">🖨 Print sheet</button></div>
    <div class="glance-grid">${items.join("")}</div>
    ${anyChg ? `<div class="small muted" style="margin-top:6px"><span class="chg">Δ</span> = line, pick, spread call or injuries changed since the last update (details on the game card)</div>` : ""}</div>`;
}

function renderSpreads() {
  // default order: most trustworthy first (strong, lean, no edge; "check news" last, the gap is too big to trust)
  const lined = DATA.games.filter((g) => g.ats);
  const rows = viewGames("spreads", lined);
  const tr = rows.map((g) => `<tr>
    <td>${g.away} @ ${g.home}</td><td>${esc(g.opener ? g.opener.line : "—")}</td><td>${esc(g.market_line)}</td><td>${esc(g.model_line)}</td>
    <td class="num">${g.ats.edge.toFixed(1)}</td><td><b>${esc(g.ats.line)}</b></td>
    <td>${tierChip(g)}${g.ats.best_bet ? ` <span class="chip best" data-tip="${esc(TIPS.best)}">top edge</span>` : ""}</td>
    <td class="num">${pct(g.ats.cover_prob)}</td><td>${g.ats.key_numbers.length ? "crosses " + g.ats.key_numbers.join(", ") : ""}</td>
    <td>${driverChip(g.ats)}</td><td>${stChip(g)}</td>
    <td>${g.state === "post" ? atsResult(g) : ""}</td></tr>`).join("");
  $("#tab-spreads").innerHTML = `
    <div class="note" data-summary="no spread is safe: strong flags have covered about 53%, and 52.4% breaks even"><b>How to read this.</b> "Edge" is how far the model's line is from the DraftKings line. Bigger gaps are the model's
      strongest disagreements, but <b>no spread is truly safe</b>. In the 2019–2026 backtest (2,112 games), "strong" gaps covered
      276-246 (53%) and "lean" gaps 273-252 (52%), about break-even; you need 52.4% to profit at standard odds. Treat "strong" as "worth a closer look" — and
      check the Record tab, which tracks how these flags do from here on. Gaps of 7+ points are marked "check news": that usually means the market knows something
      the model doesn't (a benched or injured QB, late news). "Top edge" marks the three biggest "strong" gaps.
      Cover % uses the market-weighted projection, so it is deliberately conservative.</div>
    <div class="note" data-summary="Team-ratings gaps with no key number have done worst; no kind is proven"><b>Why the model disagrees matters.</b> "Gap from" says what makes the model's line differ from the market's.
      In the backtest (strong + lean flags against the closing line, 2010–26), gaps from a <b>QB change</b> covered 234-204 (53%),
      gaps from <b>team ratings that cross a key number (3, 7, 10, 14)</b> 578-484 (54%), and gaps from
      <b>team ratings that cross no key number</b> 329-330 (50%). None is clearly better than break-even (52.4%).
      <b>Corrected Dec 30, 2026:</b> QB-change gaps were shown here at 56%, because the backtest counted backups who came in during
      the game as if that had been known at kickoff. A QB gap only counts once the starter is confirmed — if the
      app guessed the wrong starter, the market is right. The Record tab has each period and tracks each kind from here on.</div>
    ${lined.length ? toolbar("spreads", lined) : ""}
    <table><thead><tr><th>Game</th><th><span class="tiphead" data-tip="DraftKings' line when the app first saved this week (normally Tuesday morning).">Early</span></th><th>Market</th><th>Model</th><th class="num">Edge</th><th>Side</th><th>Tier</th><th class="num">Cover %</th><th>Key numbers</th><th>Gap from</th><th>Special teams</th><th>Result</th></tr></thead>
    <tbody>${tr || `<tr><td colspan=12 class=muted>${lined.length ? "No games match this filter." : "No lines posted yet."}</td></tr>`}</tbody></table>
    <div class="note">"Early" is DraftKings' line when the app first saved this week (normally Tuesday morning), the kind of line a
      pool that locks early would use. The model against it is tracked on the Record tab (a 2025 test suggested the line usually
      moves toward the model; not yet proven).</div>`;
}

// Teaser sweet spot: underdogs of +1.5 to +2.5 in a 6-point teaser (+7.5 to +8.5, past both 3 and 7).
// Leg record 1999-2026 against the closing line, a push drops the leg (README "Teaser sweet spot").
const TEASE = { w: 720, l: 229, eras: "72.4% in 1999–2009, 76.3% in 2010–18 and 78.1% in 2019–26", highTotal: 49 };
function teaserSection() {
  const rate = TEASE.w / (TEASE.w + TEASE.l);
  const legs = [];
  for (const g of DATA.games) {
    if (g.spread_home == null) continue;
    for (const [team, line, where] of [[g.home, g.spread_home, `vs ${g.away}`], [g.away, -g.spread_home, `@ ${g.home}`]])
      if (line >= 1.5 && line <= 2.5) legs.push({ g, team, line, where });
  }
  const result = ({ g, team, line }) => {
    if (g.state !== "post" || g.home_score == null) return "";
    const m = (team === g.home ? 1 : -1) * (g.home_score - g.away_score) + line + 6;
    return resultChip(m === 0 ? null : m > 0);
  };
  const graded = legs.some((l) => result(l));
  const rows = legs.map((l) => `<tr><td><b>${esc(l.team)}</b> <span class="muted">${esc(l.where)}</span></td><td class="num">+${l.line}</td>
      <td class="num"><b>+${l.line + 6}</b></td><td class="num">${l.g.total ?? "—"}${l.g.total >= TEASE.highTotal
        ? ` <span class="chip soft weak" data-tip="Betting total of 49 or more: teams in the teaser spots covered only 69.5% in these games, below break-even.">high total</span>` : ""}</td>
      <td>${kickoff(l.g)}</td>${graded ? `<td>${result(l)}</td>` : ""}</tr>`).join("");
  const price = (o) => `${o > 0 ? "+" : "−"}${Math.abs(o)}`;
  const prices = [-110, -120, -130].map((o) => {
    const ret = rate * rate * (1 + 100 / -o) - 1;
    return `${price(o)}: each team must cover ${(100 * Math.sqrt(-o / (100 - o))).toFixed(1)}%, average return ${ret > 0 ? "+" : ""}${Math.round(ret * 100)}%`;
  });
  return `<h2>Teaser sweet spot</h2>
    <div class="small muted">Underdogs of +1.5 to +2.5 in a 6-point teaser, which moves them past both 3 and 7. These covered
      ${(100 * rate).toFixed(1)}% since 1999 (${TEASE.w}-${TEASE.l}). That is a past rate, not this game's chance, and only worth it at −120 or better.</div>
    ${rows ? `<table><thead><tr><th>Team</th><th class="num">Line</th><th class="num">Teased</th><th class="num">Total</th><th>Kickoff</th>${graded ? "<th>Result</th>" : ""}</tr></thead>
      <tbody>${rows}</tbody></table>` : "<div class='muted'>No underdogs between +1.5 and +2.5 this week.</div>"}
    <details class="how"><summary>Prices and limits</summary><div class="note">
      <b>The price decides it.</b> Two-team teaser at the past rate: ${prices.join("; ")}. Two of these still lose together about
      ${Math.round(100 * (1 - rate * rate))}% of the time, and the edge at −120 is small enough that it could be luck: ${TEASE.eras}. Lines move,
      so check that the team is still between +1.5 and +2.5. Favorites of −7.5 to −8.5 also pass 3 and 7 but covered 73.0%, about break-even
      at best. Paying more for 6.5 or 7 points did not help.</div></details>`;
}

function renderPredictions() {
  const P = DATA.predictions;
  if (!P) {
    $("#tab-predictions").innerHTML = `<div class="note">Click <b>Refresh data &amp; re-run</b> to build predictions for this week.</div>`;
    return;
  }
  const odds = (n) => (n > 0 ? "+" : "") + n;
  const legLine = (l) => `${esc(l.bet)}${l.from ? ` (from ${esc(l.from)})` : ""} · ${pct(l.p)}`;
  const betCell = (b) => b.legs
    ? `<b>${esc(b.bet)}</b><div class="small muted">${b.legs.map(legLine).join("<br>")}</div>`
    : `<b>${esc(b.bet)}</b>`;
  const recCard = (b, i) => `<div class="card rec">
      <div class="rec-head"><span class="pickbadge">#${i + 1}</span><b>${esc(b.kind)}</b>
        <span class="muted">${odds(b.price)}</span></div>
      <ul class="legs">${b.legs.map((l) => `<li>${legLine(l)}</li>`).join("")}</ul>
      <div class="rec-foot"><span>Chance <b>${pct(b.p)}</b></span><span>$10 wins <b>$${(b.payout * 10).toFixed(2)}</b></span></div></div>`;
  const recs = P.recommended || [];
  const noEdge = recs.length && recs.every((b) => b.ev < 0);
  const table = (rows) => rows.length ? `<table><thead><tr><th>Bet</th><th>Type</th><th class="num">Chance</th><th class="num">Price</th>
      <th class="num">Wins on $10</th></tr></thead><tbody>
    ${rows.map((b) => `<tr><td>${betCell(b)}</td><td>${esc(b.kind)}</td><td class="num"><b>${pct(b.p)}</b></td><td class="num">${odds(b.price)}</td>
      <td class="num">$${(b.payout * 10).toFixed(2)}</td></tr>`).join("")}
    </tbody></table>` : "<div class='muted'>No games left to bet this week.</div>";
  $("#tab-predictions").innerHTML = `
    <h2>Recommended combos</h2>
    <div class="small muted">The three best risk/reward combos with at least a 40% chance, each using different games.
      Estimates, not sure things.${noEdge ? " <b>None shows an edge over the betting price this week.</b>" : ""}</div>
    ${recs.length ? `<div class="grid rec-grid">${recs.map(recCard).join("")}</div>` : "<div class='muted'>No games left to bet this week.</div>"}
    ${P.longshot ? `<h2>Long shot</h2>
    <div class="small muted">Lower chance (15–40%) but pays at least 2× the stake; the best risk/reward of those. It may share games with the combos above.</div>
    <div class="grid rec-grid">${recCard(P.longshot, -1).replace("#0", "★")}</div>` : ""}
    <details class="how"><summary>How this works</summary><div class="note">
      "Chance" is the app's estimate that the bet wins. It is 90% the betting market, so it rarely disagrees much with the price.
      "Risk/reward" weighs the chance against DraftKings' current price (the average return on a bet divided by how much the result
      swings), so a big payout only helps when it outweighs the extra chance of losing. Teaser prices are typical (2 teams −120, 3 teams +160): check your book's. Teaser legs through both
      3 and 7 use their 1999–2026 win rate (about 73%), which was not reliably above break-even in testing.</div></details>
    ${teaserSection()}
    <h2>Most likely to win</h2>
    ${table(P.likely)}
    <h2>Best risk/reward</h2>
    ${table(P.value)}
    <h2>Best of each type (by risk/reward)</h2>
    ${table(P.by_type)}`;
}

function atsResult(g) {
  const s = g.saved;
  if (!s || s.spread_home == null || !s.ats_side) return "";
  const cov = g.home_score - g.away_score + s.spread_home;
  if (cov === 0) return resultChip(null);
  return resultChip((cov > 0) === (s.ats_side === g.home));
}

function renderConfidence() {
  const rows = [...DATA.games].sort((a, b) => b.confidence - a.confidence);
  $("#tab-confidence").innerHTML = `
    <div class="note">Confidence points: assign the highest number to the pick the model is surest about. Ranked by win probability.
      <button class="printbtn" style="margin-left:8px">🖨 Print sheet</button></div>
    <table><thead><tr><th class="num">Points</th><th>Pick</th><th>Game</th><th class="num">Win %</th><th>Market</th><th>Kickoff</th><th>Result</th></tr></thead><tbody>
    ${rows.map((g) => `<tr><td class="num"><b>${g.confidence}</b></td><td><b>${g.pick}</b></td><td>${g.away} @ ${g.home}</td>
      <td class="num">${pct(g.pick_prob)}</td><td>${esc(g.market_line || "—")}</td><td>${kickoff(g)}</td><td>${gameResult(g)}</td></tr>`).join("")}
    </tbody></table>`;
}

function renderSurvivor() {
  const used = STATIC ? {} : (DATA.used || {});
  const allTeams = DATA.ratings.map((r) => r.team).sort();
  const avail = DATA.survivor.filter((c) => !(c.team in used));
  const top = avail[0];
  let why = "";
  if (top) {
    why = `<b>${top.team}</b> ${top.home ? "vs" : "@"} ${top.opp}: ${pct(top.win_prob)} to win. `;
    why += top.future_elite_weeks.length
      ? `${top.team} also projects 75%+ in week${top.future_elite_weeks.length > 1 ? "s" : ""} ${top.future_elite_weeks.slice(0, 4).join(", ")}.`
      : `${top.team} has few strong spots left on its schedule.`;
  }
  // second entry: the next-best team in a different game (README "Survivor with two entries")
  const second = top && avail.find((c) => c.team !== top.team && c.team !== top.opp);
  const either = second ? 1 - (1 - top.win_prob) * (1 - second.win_prob) : 0;
  const two = second ? `<div class="card"><h3>Two entries? Split them: ${top.team} and ${second.team}</h3>
      <b>${second.team}</b> ${second.home ? "vs" : "@"} ${second.opp}: ${pct(second.win_prob)} to win. At least one entry gets through
      ${either > 0.99 ? "just over 99%" : pct(either)} of the time, against ${pct(top.win_prob)} with both on ${top.team}. Replaying 2006–2025 schedules, splitting
      every week kept an entry alive about 7 weeks on average, against 5 with both on the same team. Each entry keeps its own list of used teams,
      so if yours differ, take the best team each one has left.</div>` : "";
  $("#tab-survivor").innerHTML = `
    <div class="note">${STATIC ? "" : "Tick the teams you have already used this season. "}The list ranks ${STATIC ? "" : "available "}teams by this week's win chance.
      Replaying 2006–2026 survivor seasons, taking the safest team each week survived longer than saving strong teams for later,
      because most entries end within about five weeks. Future strong weeks are shown for information.</div>
    ${top ? `<div class="card"><h3>Recommended: ${top.team}</h3>${why}</div>${two}` : "<div class='card'>No available teams this week.</div>"}
    <h2>Available teams this week</h2>
    <table><thead><tr><th>Team</th><th>Opponent</th><th class="num">Win %</th><th>Future strong weeks (75%+)</th><th>Best future spot</th></tr></thead><tbody>
    ${avail.slice(0, 12).map((c) => `<tr><td><b>${c.team}</b></td><td>${c.home ? "vs" : "@"} ${c.opp}</td><td class="num">${pct(c.win_prob)}</td>
      <td>${c.future_elite_weeks.join(", ") || "—"}</td>
      <td>${c.best_future ? `Wk ${c.best_future.week} ${c.best_future.home ? "vs" : "@"} ${c.best_future.opp} (${pct(c.best_future.prob)})` : "—"}</td></tr>`).join("")}
    </tbody></table>
    ${STATIC ? "" : `<h2>Teams already used</h2>
    <div class="teams-grid">${allTeams.map((t) => `<label class="${t in used ? "used" : ""}"><input type="checkbox" data-team="${t}" ${t in used ? "checked" : ""}> ${t}</label>`).join("")}</div>`}`;
  document.querySelectorAll("#tab-survivor input[type=checkbox]").forEach((cb) => cb.onchange = async () => {
    const w = selWeek();
    const r = await api("/api/survivor", { season: w.season, team: cb.dataset.team, week: w.week, used: cb.checked });
    DATA.used = r.used;
    renderSurvivor();
    mobilize($("#tab-survivor"));
  });
}

function renderRatings() {
  $("#tab-ratings").innerHTML = `
    <div class="note"><b>Power</b> = how many points better than an average NFL team this team would be on a neutral field
      (0 = average). The gap between two teams is the model's spread before home field and game adjustments: a +6 team vs a
      +2 team is about a 4-point favorite. <b>Offense</b> is points per game better than average on offense, <b>Defense</b> the same
      on defense (both from points and yards per play, opponent-adjusted, recent games weighted more). Power is half
      Offense + Defense and half an Elo rating built from wins and margins since 1999, so the columns don't add up exactly. Home-field advantage
      this season: ${DATA.hfa} pts.</div>
    <table class="compact"><thead><tr><th class="num">#</th><th>Team</th><th>Record</th><th class="num">Power</th><th class="num">Offense</th><th class="num">Defense</th></tr></thead><tbody>
    ${DATA.ratings.map((r, i) => `<tr><td class="num">${i + 1}</td><td><b>${r.team}</b></td><td>${esc(r.record)}</td>
      <td class="num">${r.power.toFixed(1)}</td><td class="num">${r.offense.toFixed(1)}</td><td class="num">${r.defense.toFixed(1)}</td></tr>`).join("")}
    </tbody></table>`;
}

const rec = (a) => a ? `${a[0]}-${a[1]}${a.length > 2 && a[2] ? "-" + a[2] : ""}` : "—";
const recPct = (a) => (a && a[0] + a[1]) ? ` (${(100 * a[0] / (a[0] + a[1])).toFixed(1)}%)` : "";
const btRec = (r) => r && r.w + r.l ? `${r.w}-${r.l} (${(100 * r.pct).toFixed(1)}%)` : "—";

const spr = (x) => x == null ? "—" : Math.abs(x) < 0.25 ? "PK" : (x > 0 ? "+" : "") + x.toFixed(1);

function openerSection(L) {
  if (!L) return "";
  const t = L.totals;
  const games = L.games.slice().reverse().map((g) => `<tr><td>${g.stype === 3 ? "P" : "Wk "}${g.week}</td><td>${g.game}</td>
    <td><b>${g.side}</b></td><td>${spr(g.open_line)}</td><td>${spr(g.model_line)}</td><td class="num">${g.edge.toFixed(1)}</td>
    <td>${spr(g.close_line)}</td><td>${g.moved == null ? "—" : g.moved === 0 ? "no move" : (g.moved > 0 ? "toward " : "away ") + Math.abs(g.moved).toFixed(1)}</td>
    <td>${g.final ? resultChip(g.ats_open === 2 ? null : g.ats_open === 0) : ""}</td>
    <td>${g.final ? resultChip(g.teaser_open === 2 ? null : g.teaser_open === 0) : ""}${g.wong ? ' <span class="chip pass">3/7</span>' : ""}</td>
    <td class="small muted">${fmtDate(g.first_seen)}${g.early ? "" : ' <span class="chip pass" data-tip="First saved under ' + L.early_days + ' days before kickoff: not counted">late</span>'}</td></tr>`).join("");
  return `
    <h2>Early-week line tracking</h2>
    <div class="note">For each game the app saves DraftKings' line and the model's line from the <b>first time the week is saved</b>
      (the Tuesday 8:30 AM update). Only games saved ${L.early_days}+ days before kickoff count (a later model line already knows the week's QB and injury news
      that moved the market), and only those where the model was ${L.min_edge}+ points from that line.
      Against 2025's early-week lines the line moved toward the model in 19 of 28 such games (68%), but the model's side went
      only 16-18 against the early line, so there is no proven edge. Break-even: 52.4% against the spread, 73.9% per leg for a 2-team
      6-point teaser at -120. This is an experiment, not a safe bet. (Until December 2026 this compared against ESPN's "opening" line,
      which for 2026 turned out to be a line posted weeks ahead; against those stale lines the model looked far better than it is.)</div>
    <div class="kpis">
      <div class="kpi"><div class="v">${rec(t.moved)}</div><div class="l">Line moved toward the model${recPct(t.moved)}</div></div>
      <div class="kpi"><div class="v">${rec(t.ats_open)}</div><div class="l">Model side vs the early line${recPct(t.ats_open)}</div></div>
      <div class="kpi"><div class="v">${rec(t.teaser_open)}</div><div class="l">6-pt teaser leg from the early line${recPct(t.teaser_open)}</div></div>
      <div class="kpi"><div class="v">${rec(t.wong_teaser)}</div><div class="l">Teaser through 3 and 7, edge 1+${recPct(t.wong_teaser)}</div></div>
    </div>
    <p class="small muted">${t.tracked} games tracked, ${t.early} loaded early enough to count, ${t.final} finished, ${t.edge_games} counted with a ${L.min_edge}+ point gap. Lines are for the model's side.
      "Moved" compares the early line with the line at the last update before kickoff.</p>
    <table><thead><tr><th>Week</th><th>Game</th><th>Model side</th><th>Early line</th><th>Model</th><th class="num">Gap</th><th>Kickoff line</th><th>Move</th>
      <th>vs early line</th><th>Teaser +6</th><th>First saved</th></tr></thead>
    <tbody>${games || "<tr><td colspan=11 class=muted>Nothing tracked yet. Load a week before kickoff to start.</td></tr>"}</tbody></table>`;
}

const units = (u) => (u > 0 ? "+" : "") + u.toFixed(2);
const betChip = (r) => r === "won" ? '<span class="chip win">won</span>' : r === "lost" ? '<span class="chip loss">lost</span>'
  : r === "push" ? '<span class="chip push">push</span>' : '<span class="chip pass">pending</span>';
const legMark = (r) => r === "W" ? "✓" : r === "L" ? "✗" : r === "P" ? "push" : "…";

function predictionsSection(P) {
  if (!P) return "";
  const t = P.totals, wl = (x) => `${x.won}-${x.lost}${x.push ? "-" + x.push : ""}`;
  const row = (w, b, label) => `<tr><td>${w.stype === 3 ? "P" : "Wk "}${w.week}</td><td>${label}</td><td>${esc(b.kind)}</td>
    <td>${b.legs.map((l) => `${esc(l.bet)} <span class="muted">${legMark(l.result)}</span>`).join("<br>")}</td>
    <td class="num">${b.price > 0 ? "+" : ""}${b.price}</td><td class="num">${Math.round(b.p * 100)}%</td>
    <td>${betChip(b.result)}</td><td class="num">${b.result === "pending" ? "" : units(b.units)}</td></tr>`;
  const rows = P.weeks.slice().reverse().map((w) => w.recommended.map((b, i) => row(w, b, "#" + (i + 1))).join("")
    + (w.longshot ? row(w, w.longshot, "Long shot") : "")).join("");
  return `
    <h2>Predictions tab results</h2>
    <div class="note">The recommended combos and long shot as posted before each week's first kickoff (the version people saw when
      making picks), graded at the listed price, 1 unit each. A small sample swings a lot; this is a record, not proof of an edge.</div>
    <div class="kpis">
      <div class="kpi"><div class="v">${wl(t.recommended)}</div><div class="l">Recommended combos · ${units(t.recommended.units)} units</div></div>
      <div class="kpi"><div class="v">${wl(t.longshot)}</div><div class="l">Long shots · ${units(t.longshot.units)} units</div></div>
    </div>
    <table><thead><tr><th>Week</th><th></th><th>Type</th><th>Legs</th><th class="num">Price</th><th class="num">Chance</th><th>Result</th><th class="num">Units</th></tr></thead>
    <tbody>${rows || "<tr><td colspan=8 class=muted>Nothing graded yet.</td></tr>"}</tbody></table>`;
}

function totalsSection(T) {
  if (!T) return "";
  const t = T.totals;
  const rows = T.weeks.slice().reverse().map((w) => `<tr><td>${w.stype === 3 ? "Playoffs " : "Week "}${w.week}</td><td class="num">${w.games}</td>
    <td>${rec(w.ou)}</td><td class="num">${w.miss_total.toFixed(1)}</td><td class="num">${w.miss_proj.toFixed(1)}</td><td>${rec(w.weather)}</td></tr>`).join("");
  return `
    <h2>Totals</h2>
    <div class="note">The betting total at the last update before kickoff and the app's projection (the betting total lowered for wind and rain),
      against the points scored. "Weather games" are those the projection put ${T.weather_gap}+ points under the betting total; the record
      counts the under as a win. Tracked from Week 14.</div>
    <div class="kpis">
      <div class="kpi"><div class="v">${rec(t.ou)}</div><div class="l">Overs - unders</div></div>
      <div class="kpi"><div class="v">${t.games ? t.miss_total.toFixed(2) : "—"}</div><div class="l">Betting total off by (avg pts)</div></div>
      <div class="kpi"><div class="v">${t.games ? t.miss_proj.toFixed(2) : "—"}</div><div class="l">App projection off by (avg pts)</div></div>
      <div class="kpi"><div class="v">${rec(t.weather)}</div><div class="l">Weather games: under - over${recPct(t.weather)}</div></div>
    </div>
    <table><thead><tr><th>Week</th><th class="num">Games</th><th>Over - under</th><th class="num">Total off by</th><th class="num">Projection off by</th><th>Weather games</th></tr></thead>
    <tbody>${rows || "<tr><td colspan=6 class=muted>Nothing graded yet.</td></tr>"}</tbody></table>`;
}

// Record tab: the market's line, the model's own line and the app's pick on the same games
function marketSection(M, bt) {
  if (!M || !M.totals.games) return "";
  const t = M.totals, wk = (w) => `${w.stype === 3 ? "Playoffs " : "Week "}${w.week}`;
  const off = (x) => x == null ? "—" : x.toFixed(1);
  const rows = M.weeks.slice().reverse().map((w) => `<tr><td>${wk(w)}</td><td>${rec(w.market)}${recPct(w.market)}</td>
    <td>${rec(w.model)}${recPct(w.model)}</td><td>${rec(w.app)}${recPct(w.app)}</td><td class="num">${off(w.miss_market)}</td>
    <td class="num">${off(w.miss_model)}</td><td>${w.closer[1]} - ${w.closer[0]}</td></tr>`).join("");
  const splits = M.splits.slice().reverse().map((s) => `<tr><td>${wk(s)}</td><td>${esc(s.game)}</td><td>${esc(s.market_line)}</td>
    <td>${s.model} to win${s.model_line && s.model_line.startsWith(s.model) ? ` <span class="muted">(${esc(s.model_line)})</span>` : ' <span class="muted">(by under half a point)</span>'}</td>
    <td class="small">${esc(s.score)}</td><td>${!s.winner ? "tie" : `<b>${s.winner === s.model ? "Model" : "Market"}</b>`}</td></tr>`).join("");
  const b = Object.entries(bt || {}).sort().reverse().map(([yr, d]) => {
    const s = d.summary;
    return s.mae_market == null ? "" : `${yr} (${s.games} games): market ${btRec(s.market_fav_su)}, off by ${s.mae_market.toFixed(2)}; model ${btRec(s.model_only_su)}, off by ${s.mae_model.toFixed(2)}`;
  }).filter(Boolean).join(". ");
  return `
    <h2>Market vs model</h2>
    <div class="note" data-summary="The betting favorite, the model on its own, and the app's pick on the same games">
      <b>Three ways to pick the same games.</b> "Market" takes the betting favorite. "Model" uses only the model's own line. "App pick" is what
      the app shows: 90% market and 10% model, so it nearly always matches the market. All use the last update before kickoff. "Off by" is how far
      the line was from the final margin, on average (lower is better). Ties have no winner to grade.
      ${t.games} games is a small sample. The backtest covers more: ${b || "not run yet"}.</div>
    <div class="kpis">
      <div class="kpi"><div class="v">${rec(t.market)}</div><div class="l">Market favorite, straight up${recPct(t.market)}</div></div>
      <div class="kpi"><div class="v">${rec(t.model)}</div><div class="l">Model alone, straight up${recPct(t.model)}</div></div>
      <div class="kpi"><div class="v">${t.miss_market.toFixed(2)} / ${t.miss_model.toFixed(2)}</div><div class="l">Market / model off by (avg pts)</div></div>
      <div class="kpi"><div class="v">${t.closer[1]} - ${t.closer[0]}</div><div class="l">Closer to the final margin: market - model</div></div>
    </div>
    <table><thead><tr><th>Week</th><th>Market</th><th>Model</th><th>App pick</th><th class="num">Market off by</th><th class="num">Model off by</th><th>Closer: market - model</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <p class="small muted">Games where the market and the model picked different winners: market right in ${t.split[1]}, model right in ${t.split[0]}.</p>
    ${splits ? `<table><thead><tr><th>Week</th><th>Game</th><th>Market</th><th>Model</th><th>Final</th><th>Who was right</th></tr></thead><tbody>${splits}</tbody></table>` : ""}`;
}

async function loadRecord() {
  const el = $("#tab-record");
  el.innerHTML = "<p class='muted'>Loading…</p>";
  try { REC = await api(`/api/record?season=${CAL.season}`); } catch (e) { el.innerHTML = `<p class='status error'>${esc(e.message)}</p>`; return; }
  const t = REC.record.totals;
  const weeks = REC.record.weeks.map((w) => `<tr><td>${w.stype === 3 ? "Playoffs " : "Week "}${w.week}</td><td>${rec(w.su)}${recPct(w.su)}</td>
    <td>${rec(w.ats)}</td><td>${rec(w.best)}</td><td>${w.conf_pts} / ${w.conf_max}</td></tr>`).join("");
  const bt = REC.backtest || {};
  const btRows = Object.entries(bt).sort().reverse().map(([yr, d]) => {
    const s = d.summary;
    return `<tr><td>${yr}</td><td>${s.games}</td><td>${btRec(s.picks_su)}</td><td>${btRec(s.market_fav_su)}</td><td>${btRec(s.model_only_su)}</td>
      <td class="num">${s.mae_market == null ? "—" : s.mae_market.toFixed(2)}</td><td class="num">${s.mae_model == null ? "—" : s.mae_model.toFixed(2)}</td>
      <td>${btRec(s.ats_all)}</td><td>${btRec(s.tier_strong)}</td><td>${btRec(s.tier_lean)}</td></tr>`;
  }).join("");
  el.innerHTML = `
    <h2>This season's saved picks</h2>
    <div class="kpis">
      <div class="kpi"><div class="v">${rec(t.su)}</div><div class="l">Straight up${recPct(t.su)}</div></div>
      <div class="kpi"><div class="v">${rec(t.ats)}</div><div class="l">Against the spread (all)${recPct(t.ats)}</div></div>
      <div class="kpi"><div class="v">${rec(t.strong)}</div><div class="l">"Strong" spread flags${recPct(t.strong)}</div></div>
      <div class="kpi"><div class="v">${rec(t.best)}</div><div class="l">Best bets${recPct(t.best)}</div></div>
      <div class="kpi"><div class="v">${t.conf_pts} / ${t.conf_max}</div><div class="l">Confidence points</div></div>
    </div>
    <table><thead><tr><th>Week</th><th>Straight up</th><th>ATS</th><th>Best bets</th><th>Confidence pts</th></tr></thead>
    <tbody>${weeks || "<tr><td colspan=5 class=muted>No graded picks yet. Picks are saved when you load or refresh a week before kickoff, and graded after the games end.</td></tr>"}</tbody></table>

    ${marketSection(REC.market, REC.backtest)}

    ${driverSection(t.by_driver)}

    ${predictionsSection(REC.predictions)}

    ${totalsSection(REC.totals)}

    ${openerSection(REC.lines)}

    <h2>Backtest (walk-forward: each week predicted using only earlier games)</h2>
    <div class="note">Shows how the method would have done historically. It uses who actually started at QB and the final injury reports, but no weather data. "Market favorite" is simply
      picking the DraftKings favorite; it is the benchmark to beat. ${STATIC ? "" : '<button id="btBtn">Run / update backtest</button>'}</div>
    <table><thead><tr><th>Season</th><th>Games</th><th>Our picks SU</th><th>Market favorite SU</th><th>Model alone SU</th><th class="num">Market off by</th><th class="num">Model off by</th><th>ATS all</th><th>ATS "strong"</th><th>ATS "lean"</th></tr></thead>
    <tbody>${btRows || "<tr><td colspan=10 class=muted>Not run yet — click the button (takes about a minute the first time).</td></tr>"}</tbody></table>`;
  mobilize(el);
  if (STATIC) return;
  $("#btBtn").onclick = async () => {
    $("#btBtn").disabled = true; $("#btBtn").textContent = "Running…";
    try { await api("/api/backtest", { season: CAL.season }); } catch (e) { alert(e.message); }
    loadRecord();
  };
}

// ---------- news panel ----------
// Record tab: strong + lean spread flags by what drives the gap, this season vs the backtest
const DRIVER_ROWS = [
  ["qb", "Gap from a QB change", "115-100 (53%)", "88-80 (52%)", "31-24 (56%)"],
  ["injuries", "Gap from injuries", "2-2", "3-2", "1-0"],
  ["ratings_key", "Gap from team ratings, crosses a key number", "298-251 (54%)", "218-174 (56%)", "62-59 (51%)"],
  ["ratings_nokey", "Gap from team ratings, no key number", "183-171 (52%)", "119-121 (50%)", "27-38 (42%)"]];
function driverSection(d) {
  d = d || {};
  const tr = DRIVER_ROWS.map(([k, label, ...bt]) => `<tr><td>${label}</td><td>${d[k] ? rec(d[k]) + recPct(d[k]) : "—"}</td>${bt.map(x => `<td>${x}</td>`).join("")}</tr>`).join("");
  return `<h2>Spread flags by why the model disagrees</h2>
    <p class="small muted">Strong and lean spread flags, split by what makes the model's line differ from the market's
      (see the Spreads tab). Break-even is 52.4% at standard odds. The model was tuned on 2019–24; 2010–18 and 2025–26 are
      seasons it was not tuned on.</p>
    <table><thead><tr><th>Kind</th><th>This season</th><th>Backtest 2010–18</th><th>Backtest 2019–24</th><th>Backtest 2025–26</th></tr></thead><tbody>${tr}</tbody></table>`;
}

// what makes the model differ from the market on a spread (analysis.gap_driver); "ratings" splits on key numbers
const DRIVER = { qb: "QB change", injuries: "injuries", ratings: "team ratings" };
// explanations shown when a label is tapped
const TIPS = {
  strong: "Strong: the model's line is 3.5+ points from the market's (half a point extra when the gap crosses 3, 7, 10 or 14). "
    + "In the backtest strong flags covered about 53%; 52.4% breaks even at standard odds. Worth a closer look, never safe.",
  lean: "Lean: the model's line is 2-3.5 points from the market's. In the backtest lean flags covered about 52%, close to a coin flip.",
  pass: "No edge: the model and the market are less than 2 points apart. Not really a pick.",
  check: "Check news: a gap of 7+ points usually means the market knows something the model can't see, such as a benched or injured QB.",
  best: "Top edge: one of the week's three biggest strong gaps.",
  qb: "Gap from a QB change: a starting-QB change accounts for half or more of the model's disagreement with the market. Backtest: "
    + "covered 115-100 (53%) in 2010-18, 88-80 (52%) in 2019-24 and 31-24 (56%) in 2025-26. Only counts once the starter is confirmed.",
  injuries: "Gap from injuries: other injuries account for half or more of the model's disagreement with the market (rare: 6-4 in the backtest).",
  ratings_key: "Gap from team ratings that crosses a key number (3, 7, 10, 14). Backtest: 298-251 (54%) in 2010-18, 218-174 (56%) in 2019-24, "
    + "62-59 (51%) in 2025-26.",
  ratings_nokey: "Gap from team ratings that crosses no key number. Backtest: 183-171 (52%) in 2010-18, 119-121 (50%) in 2019-24, "
    + "27-38 (42%) in 2025-26: the weakest kind, about a coin flip over all 17 seasons.",
};
function driverChip(ats) {
  if (!ats || !ats.driver || !["strong", "lean"].includes(ats.tier)) return "";
  const k = ats.driver !== "ratings" ? ats.driver : ats.key_numbers && ats.key_numbers.length ? "ratings_key" : "ratings_nokey";
  const label = { qb: "QB change", injuries: "injuries", ratings_key: "ratings · key #", ratings_nokey: "ratings · no key #" }[k];
  return `<span class="chip soft${k === "ratings_nokey" ? " weak" : ""}" data-tip="${esc(TIPS[k])}">${label}</span>`;
}

// special teams: a spread tiebreaker, not part of the model (nflpicks/special.py). Hidden when about even.
function stChip(g) {
  const s = g.special;
  if (!s || !s.favors) return "";
  const tip = `Special teams (tiebreaker, not in the model): expected points per game on punts, kickoffs, field goals and extra points, `
    + `own minus opponents': ${g.away} ${s.away >= 0 ? "+" : ""}${s.away.toFixed(1)}, ${g.home} ${s.home >= 0 ? "+" : ""}${s.home.toFixed(1)}. `
    + `${s.big ? "A clear edge (1.9+): the biggest 20% of gaps, which covered 54% against the closing line in 2010-26."
               : "A slight edge (1.0-1.8): these covered only 51-52%, close to a coin flip."}`
    + `${s.agrees === true ? " Agrees with the spread side." : s.agrees === false ? " Against the spread side." : ""}`;
  const mark = s.agrees === true ? " ✓" : s.agrees === false ? " ✗" : "";
  return `<span class="chip soft st${s.big ? "" : " slight"}" data-tip="${esc(tip)}">ST ${esc(s.favors)}${s.big ? "" : " (slight)"}${mark}</span>`;
}

function tierChip(g) {
  const t = g.ats.tier;
  if (t === "check" && STATIC) return `<span class="chip check" data-tip="${esc(TIPS.check)}">check news</span>`;
  if (t === "check") return `<button class="chip check linkchip" data-news="${g.id}" title="Show the news behind this gap">check news ▸</button>`;
  return `<span class="chip ${t}" data-tip="${esc(TIPS[t])}">${tierLabel(t)}</span>`;
}

const fmtDate = (s) => s ? new Date(s).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

// ---------- Review tab: how each kind of suggestion did in the selected week ----------
const wlChip = (r) => r === "W" ? '<span class="chip win">✓</span>' : r === "L" ? '<span class="chip loss">✗</span>'
  : r === "P" ? '<span class="chip push">push</span>' : "";
const wlPct = (a) => a && a[0] + a[1] ? `${Math.round(100 * a[0] / (a[0] + a[1]))}%` : "—";

async function loadReview() {
  const el = $("#tab-review"), w = selWeek();
  el.innerHTML = "<p class='muted'>Loading…</p>";
  let R;
  try { R = await api(`/api/review?season=${w.season}&stype=${w.stype}&week=${w.week}`); }
  catch (e) { el.innerHTML = `<p class='muted'>${esc(e.message)}</p>`; return; }
  if (!R || !R.final) { el.innerHTML = "<p class='muted'>No finished games to review for this week yet.</p>"; return; }
  const name = R.stype === 3 ? `Playoff round ${R.week}` : `Week ${R.week}`;
  const row = (k) => R.rows.find((r) => r.label === k);
  const su = row("All picks"), fav = row("Market favorite (benchmark)");
  const flag = [row("Strong sides"), row("Lean sides")].filter(Boolean).reduce((a, r) => a.map((v, i) => v + r.rec[i]), [0, 0, 0]);
  const conf = row("Confidence points"), combos = row("Recommended combos");

  let group = "";
  const summary = R.rows.map((r) => {
    const head = r.group !== group ? `<tr class="grouprow"><td colspan=5>${esc(r.group)}</td></tr>` : "";
    group = r.group;
    const n = r.rec[0] + r.rec[1] + r.rec[2];
    return head + `<tr><td>${esc(r.label)}</td><td>${r.value ? esc(r.value) : n ? rec(r.rec) : "—"}</td><td class="num">${r.value || r.no_pct ? "" : wlPct(r.rec)}</td>
      <td class="num">${r.units == null ? "" : units(r.units)}</td><td class="small muted">${esc(r.note)}</td></tr>`;
  }).join("");

  const L = R.lines;
  const games = R.games.filter((g) => g.final).map((g) => `<tr>
    <td>${g.away} @ ${g.home}</td><td class="small">${esc(g.score)}</td>
    <td><b>${g.pick}</b> ${pct(g.prob)}${g.conf ? ` <span class="muted small">(${g.conf} pts)</span>` : ""} ${wlChip(g.su)}</td>
    <td>${esc(g.market_line || "—")}</td><td>${esc(g.model_line || "—")}</td>
    <td>${g.ats_side ? `${g.ats_side} ${tierChip({ id: g.id, ats: { tier: g.ats_tier } })}${g.best ? ' <span class="chip best">top edge</span>' : ""} ${wlChip(g.ats)}` : "—"}</td>
    <td>${g.disagree ? (g.disagree === "W" ? "model side" : g.disagree === "L" ? "market side" : "on the line") : ""}</td>
    <td class="small">${g.total ? `${g.total}${g.proj != null && g.proj !== g.total ? ` <span class="muted">(proj ${g.proj})</span>` : ""} · ${g.points} ${g.ou}` : "—"}</td></tr>`).join("");

  const betRow = (b, label) => `<tr><td>${label}</td><td>${esc(b.kind)}</td>
    <td>${b.legs.map((l) => `${esc(l.bet)} <span class="muted">${legMark(l.result)}</span>`).join("<br>")}</td>
    <td class="num">${b.price > 0 ? "+" : ""}${b.price}</td><td class="num">${Math.round(b.p * 100)}%</td>
    <td>${betChip(b.result)}</td><td class="num">${b.result === "pending" ? "" : units(b.units)}</td></tr>`;
  const betTable = (rows) => `<table><thead><tr><th></th><th>Type</th><th>Bet</th><th class="num">Price</th><th class="num">Chance</th><th>Result</th><th class="num">Units</th></tr></thead><tbody>${rows}</tbody></table>`;
  const P = R.predictions;
  const predHtml = P ? `
    <h2>Predictions tab as posted ${esc(fmtDate(P.posted))}</h2>
    <p class="small muted">The last version before the week's first kickoff. 1 unit per bet at the listed price.</p>
    ${betTable(P.recommended.map((b, i) => betRow(b, "Recommended #" + (i + 1))).join("") + (P.longshot ? betRow(P.longshot, "Long shot") : "")
      + P.likely.map((b, i) => betRow(b, "Most likely #" + (i + 1))).join("") + P.value.map((b, i) => betRow(b, "Best value #" + (i + 1))).join(""))}
    ${R.later.length ? `<details class="later"><summary>Later versions (updated after the first kickoff, for the games still to play): ${R.later.length}</summary>
      ${R.later.map((v) => `<h3>${esc(fmtDate(v.posted))}</h3>${betTable(v.recommended.map((b, i) => betRow(b, "Recommended #" + (i + 1))).join("")
        + (v.longshot ? betRow(v.longshot, "Long shot") : ""))}`).join("")}</details>` : ""}`
    : `<p class="small muted">No Predictions tab version was saved before this week's first kickoff (saving started in 2026 Week 14).</p>`;

  el.innerHTML = `
    <h2>${name} review</h2>
    ${R.retro ? `<div class="status stale">This week was built after the fact (no picks were saved before kickoff), so these grades are
      a look back, not a record. They are not counted on the Record tab.</div>` : ""}
    <p class="small muted">${R.final} of ${R.graded} games final. Grades what was shown before kickoff: the picks at the last update
      before each game${R.graded < R.games_total ? ` (${R.games_total - R.graded} game${R.games_total - R.graded > 1 ? "s" : ""} first loaded after kickoff, not graded)` : ""}.
      One week is a small sample; nothing here is a safe bet.</p>
    <div class="kpis">
      <div class="kpi"><div class="v">${rec(su.rec)}</div><div class="l">Straight up · market favorite ${rec(fav.rec)}</div></div>
      ${conf ? `<div class="kpi"><div class="v">${esc(conf.value)}</div><div class="l">Confidence points</div></div>` : ""}
      <div class="kpi"><div class="v">${rec(flag)}</div><div class="l">Flagged spreads (strong + lean)${recPct(flag)}</div></div>
      ${combos ? `<div class="kpi"><div class="v">${rec(combos.rec)}</div><div class="l">Recommended combos · ${units(combos.units)} units</div></div>` : ""}
      ${L ? `<div class="kpi"><div class="v">${L.model.toFixed(1)} / ${L.market.toFixed(1)}</div><div class="l">Avg pts off: model / market</div></div>` : ""}
    </div>
    <h2>How each kind of suggestion did</h2>
    <table class="review"><thead><tr><th>Suggestion</th><th>Record</th><th class="num">Win %</th><th class="num">Units</th><th>Notes</th></tr></thead>
      <tbody>${summary}</tbody></table>
    ${L ? `<p class="small muted">Lines vs the final margins (${L.games} games): the market was off by ${L.market.toFixed(2)} points on average,
      the model alone by ${L.model.toFixed(2)} and the app's final line (90% market) by ${L.app.toFixed(2)}. The model was closer than the market in
      ${L.model_closer} of ${L.games}.</p>` : ""}
    ${predHtml}
    <h2>Game by game</h2>
    <table><thead><tr><th>Game</th><th>Final</th><th>Pick</th><th>Market</th><th>Model</th><th>Spread side</th><th>Model ${R.gap}+ from market</th><th>Total</th></tr></thead>
      <tbody>${games}</tbody></table>`;
  mobilize(el);
}

async function openNews(id) {
  const g = DATA.games.find((x) => x.id === id);
  if (!g) return;
  const body = $("#modalBody");
  $("#modal").classList.remove("hidden");
  const gap = g.ats && g.ats.tier === "check"
    ? `<div class="note"><b>Why "check news"?</b> The market has <b>${esc(g.market_line)}</b> but the model has <b>${esc(g.model_line)}</b> —
       ${g.ats.edge.toFixed(1)} points apart. Gaps this big usually mean news the model can't see. Read the items below: if they
       explain the gap (key starters out, QB news), trust the market and skip the spread.</div>` : "";
  body.innerHTML = `<h2>${g.away} @ ${g.home} — news</h2>${gap}<p class="muted">Loading news…</p>`;
  let n;
  try {
    n = await api(`/api/news?game=${g.id}&home=${g.home}&away=${g.away}&home_name=${encodeURIComponent(g.home_name)}&away_name=${encodeURIComponent(g.away_name)}`);
  } catch (e) { body.innerHTML = `<h2>${g.away} @ ${g.home}</h2><p class="status error">${esc(e.message)}</p>`; return; }
  const items = n.items.map((i) => `<li><span class="tag">${esc(i.kind)}</span> ${i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.headline)}</a>` : esc(i.headline)}
      <span class="muted small">${fmtDate(i.date)}</span>${i.teaser ? `<div class="small">${esc(i.teaser)}</div>` : ""}</li>`).join("")
    || "<li class='muted'>No ESPN stories for this game yet.</li>";
  const players = (t) => (n.players[t] || []).map((p) => `<li><b>${esc(p.pos)} ${esc(p.name)}</b> <span class="chip ${p.status === "Out" || p.status === "Injured Reserve" ? "loss" : p.status === "Active" ? "win" : "pass"}">${esc(p.status)}</span>
      <span class="muted small">${fmtDate(p.date)}</span><div class="small">${esc(p.note)}</div></li>`).join("") || "<li class='muted'>No recent player notes.</li>";
  const note = (DATA.notes || {})[g.id];
  body.innerHTML = `<h2>${g.away} @ ${g.home} — news</h2>${gap}
    ${note ? `<div class="claude"><b>Claude's review:</b> ${esc(note)}</div>` : ""}
    <h3>Stories</h3><ul class="newslist">${items}</ul>
    <div class="two"><div><h3>${g.away} player notes</h3><ul class="newslist">${players(g.away)}</ul></div>
      <div><h3>${g.home} player notes</h3><ul class="newslist">${players(g.home)}</ul></div></div>
    <p><a href="${esc(n.links.gamecast)}" target="_blank" rel="noopener">ESPN game page ↗</a> ·
       <a href="${esc(n.links.search)}" target="_blank" rel="noopener">Search Google News ↗</a></p>`;
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-news]");
  if (b) { e.preventDefault(); openNews(b.dataset.news); return; }
  if (e.target.id === "modal" || e.target.closest(".modal-close")) $("#modal").classList.add("hidden");
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#modal").classList.add("hidden"); });

init();
