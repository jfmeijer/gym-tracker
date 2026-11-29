// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: dumbbell;

// ============================================================
//  GymTracker voor Scriptable  ·  design "Night lift" (lime)
//  - Routines en oefeningen helemaal zelf in te richten
//  - Focus-modus per oefening met kg/reps, voorstel en kg-grafiek
//  - Werkt offline (Chart.js wordt 1x gedownload en bewaard)
//  - Widget: volgende routine + wat je mag verhogen
//  Data: iCloud Drive/Scriptable/GymTracker/data.json
// ============================================================

const CHART_JS_URL = "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js";
const DEFAULTS = { sets: 3, minReps: 8, maxReps: 12, step: 2.5 };
const LIME = "#D4FF3A";

// ---------- Opslag ----------
let fm;
try { fm = FileManager.iCloud(); fm.documentsDirectory(); } catch (e) { fm = FileManager.local(); }
const DIR = fm.joinPath(fm.documentsDirectory(), "GymTracker");
const DATA_PATH = fm.joinPath(DIR, "data.json");
const CHART_PATH = fm.joinPath(DIR, "chart.umd.js");
if (!fm.fileExists(DIR)) fm.createDirectory(DIR, true);

async function ensureLocal(path) {
  try {
    if (fm.fileExists(path) && fm.isFileStoredIniCloud(path) && !fm.isFileDownloaded(path)) await fm.downloadFileFromiCloud(path);
  } catch (e) {}
}
function uidS() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function seedData() {
  const ex = (name) => ({ id: uidS(), name, ...DEFAULTS });
  const list = [ex("Bench press"), ex("Incline dumbbell press"), ex("Shoulder press"), ex("Triceps pushdown")];
  const exercises = {};
  list.forEach((e) => (exercises[e.id] = e));
  return { version: 2, exercises, routines: [{ id: uidS(), name: "Push A", exerciseIds: list.map((e) => e.id) }], logs: [] };
}
async function loadData() {
  await ensureLocal(DATA_PATH);
  if (!fm.fileExists(DATA_PATH)) { const d = seedData(); saveData(d); return d; }
  return JSON.parse(fm.readString(DATA_PATH));
}
function saveData(d) { fm.writeString(DATA_PATH, JSON.stringify(d)); }

async function getChartJs() {
  await ensureLocal(CHART_PATH);
  if (fm.fileExists(CHART_PATH)) return fm.readString(CHART_PATH);
  try {
    const src = await new Request(CHART_JS_URL).loadString();
    if (src && src.length > 10000) { fm.writeString(CHART_PATH, src); return src; }
  } catch (e) {}
  return null;
}

// ---------- Gedeelde logica (draait in Scriptable én in de app) ----------
function today() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function niceDate(iso) {
  const M = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
  if (!iso) return "nooit";
  if (iso === today()) return "vandaag";
  const p = iso.split("-").map(Number);
  return p[2] + " " + M[p[1] - 1];
}
function fmt(n) { return String(Math.round(n * 100) / 100).replace(".", ","); }
function num(s) { const v = parseFloat(String(s).replace(",", ".")); return isNaN(v) ? null : v; }
function setsOn(data, exId, date) {
  return data.logs.filter((l) => l.exerciseId === exId && l.date === date).sort((a, b) => a.ts - b.ts);
}
function lastSession(data, exId) {
  const t = today();
  const dates = data.logs.filter((l) => l.exerciseId === exId && l.date !== t).map((l) => l.date);
  if (!dates.length) return null;
  const date = dates.sort().pop();
  return { date, sets: setsOn(data, exId, date) };
}
// Welke workout(s) je op een dag deed. Nieuwe sets onthouden vanuit welke workout ze gelogd zijn (rid).
// Oudere sets zonder rid: de workout met de meeste eigen oefeningen (die in geen andere workout staan) die dag.
// Zo telt een oefening die in beide workouts staat niet als "beide gedaan".
function routinesOn(data, date) {
  const logs = data.logs.filter((l) => l.date === date);
  if (!logs.length) return [];
  const tagged = [...new Set(logs.map((l) => l.rid))].filter((id) => data.routines.some((r) => r.id === id));
  if (tagged.length) return tagged;
  const done = new Set(logs.map((l) => l.exerciseId));
  let best = null, bs = 0;
  data.routines.forEach((r) => {
    let own = 0, any = 0;
    r.exerciseIds.forEach((id) => {
      if (!done.has(id)) return;
      any++;
      if (!data.routines.some((o) => o !== r && o.exerciseIds.includes(id))) own++;
    });
    const s = own * 1000 + any;
    if (s > bs) { bs = s; best = r; }
  });
  return best ? [best.id] : [];
}
function routineLastDate(data, r) {
  const dates = [...new Set(data.logs.filter((l) => l.rid === r.id || r.exerciseIds.includes(l.exerciseId)).map((l) => l.date))].sort().reverse();
  return dates.find((d) => routinesOn(data, d).includes(r.id)) || null;
}
function nextRoutine(data) {
  const list = data.routines.filter((r) => r.exerciseIds.length);
  if (!list.length) return null;
  return list.slice().sort((a, b) => (routineLastDate(data, a) || "").localeCompare(routineLastDate(data, b) || ""))[0];
}
// Double progression: alle doelsets op max reps -> gewicht omhoog, anders 1 rep erbij.
// Hoe een set eruitziet: "60×10", of bij lichaamsgewicht alleen "10".
function setTxt(ex, s) { return ex.bw ? String(s.reps) : fmt(s.weight) + "×" + s.reps; }
function suggestion(data, ex) {
  const prev = lastSession(data, ex.id);
  if (!prev) return { type: "new", weight: ex.bw ? 0 : null, reps: [], label: "Nieuw",
    text: ex.bw ? "Nog geen data. Doe zoveel nette reps als je kunt." : "Nog geen data. Kies een startgewicht." };
  // Lichaamsgewicht: geen kg om te verhogen, dus elke keer 1 rep per set erbij.
  if (ex.bw) {
    const done = prev.sets.slice(0, ex.sets).map((s) => s.reps);
    const reps = [];
    for (let i = 0; i < ex.sets; i++) reps.push(done[i] != null ? done[i] + 1 : ex.minReps);
    const summary = done.join("/") + " reps";
    return { type: "rep", weight: 0, reps, summary, label: "+1 rep",
      text: "Vorige keer (" + niceDate(prev.date) + ") " + done.join("/") + ". Probeer " + reps.join("/") + "." };
  }
  const top = Math.max.apply(null, prev.sets.map((s) => s.weight));
  const topSets = prev.sets.filter((s) => s.weight === top);
  const summary = fmt(top) + " kg × " + topSets.map((s) => s.reps).join("/");
  const hit = topSets.length >= ex.sets && topSets.slice(0, ex.sets).every((s) => s.reps >= ex.maxReps);
  if (hit) {
    const w = top + ex.step;
    const reps = [];
    for (let i = 0; i < ex.sets; i++) reps.push(ex.minReps);
    return { type: "up", weight: w, reps, summary, label: "↑ " + fmt(ex.step) + " kg",
      text: "Vorige keer (" + niceDate(prev.date) + ") " + summary + ". Alles gehaald, dus nu " + fmt(w) + " kg × " + ex.minReps + "." };
  }
  const reps = [];
  for (let i = 0; i < ex.sets; i++) {
    // Set al op/boven max: dat aantal houden (nooit minder voorstellen dan je deed). Anders +1, tot max.
    const p = topSets[i] ? topSets[i].reps : null;
    const r = p == null ? ex.minReps : p >= ex.maxReps ? p : Math.min(p + 1, ex.maxReps);
    reps.push(Math.max(r, ex.minReps));
  }
  return { type: "rep", weight: top, reps, summary, label: "+1 rep",
    text: "Vorige keer (" + niceDate(prev.date) + ") " + summary + ". Probeer " + reps.join("/") + " op " + fmt(top) + " kg." };
}
const SHARED = [today, niceDate, fmt, num, setsOn, lastSession, routinesOn, routineLastDate, nextRoutine, setTxt, suggestion];

// ---------- De app (draait in de WebView) ----------
function APP() {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const DEF = { sets: 3, minReps: 8, maxReps: 12, step: 2.5 };

  let stack = [{ s: "home" }];
  // Eenmalig: oefeningen die je met lichaamsgewicht doet daarop zetten.
  if (!DATA.bwDefaults) {
    Object.values(DATA.exercises).forEach((e) => { if (/^(leg raises?|tricep(s)? dips?)$/i.test(e.name.trim())) e.bw = true; });
    DATA.bwDefaults = true;
    if (DATA.routines.length) setTimeout(save, 0);
  }
  if (START_ROUTINE && DATA.routines.some((r) => r.id === START_ROUTINE)) stack.push({ s: "routine", rid: START_ROUTINE });
  let st = null, editMode = false, chart = null;

  const cur = () => stack[stack.length - 1];
  const getR = (id) => DATA.routines.find((r) => r.id === id);

  const IS_WEB_APP = typeof IS_WEB !== "undefined" && IS_WEB;
  const curEx = () => { const c = cur(); return DATA.exercises[getR(c.rid).exerciseIds[c.idx]]; };
  const sessions = (exId) => new Set(DATA.logs.filter((l) => l.exerciseId === exId).map((l) => l.date)).size;
  const lc = (s) => String(s || "").trim().toLowerCase();

  // Accentkleur: zelf in te stellen (hex). Tekst op de accentkleur wordt zwart of wit, wat het best leesbaar is.
  const DEFAULT_ACC = "#D4FF3A";
  let ACC = {};
  function normHex(v) {
    let h = String(v || "").trim().replace(/^#/, "").toUpperCase();
    if (/^[0-9A-F]{3}$/.test(h)) h = h.split("").map((c) => c + c).join("");
    return /^[0-9A-F]{6}$/.test(h) ? "#" + h : null;
  }
  function applyAccent(c) {
    c = normHex(c) || DEFAULT_ACC;
    const n = parseInt(c.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.55;
    ACC = { hex: c, rgb: r + "," + g + "," + b };
    const s = document.documentElement.style;
    s.setProperty("--acc", c); s.setProperty("--ink", light ? "#111" : "#FFF");
  }
  applyAccent(DATA.accent);

  function save() {
    if (window.__persist) window.__persist(DATA);
    window.__dirty = true;
    if (window.__waiter) { const w = window.__waiter; window.__waiter = null; window.__dirty = false; w(JSON.stringify(DATA)); }
  }
  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 1400);
  }
  function go(o) { stack.push(o); st = null; editMode = false; render(true); }
  function back() { if (stack.length > 1) stack.pop(); st = null; editMode = false; render(true); }

  // ---------- Sheet (pop-up van onderen) ----------
  function sheet(o) {
    const el = document.createElement("div");
    el.className = "overlay";
    const fields = o.fields || [];
    const acts = o.actions || [];
    el.innerHTML = '<div class="sheet"><div class="handle"></div>' +
      (o.title ? "<h2>" + esc(o.title) + "</h2>" : "") +
      (o.text ? '<p class="tip">' + esc(o.text) + "</p>" : "") +
      (fields.length ? '<div class="fields">' + fields.map((f, i) => f.toggle
        ? '<button type="button" class="tog' + (f.value ? " on" : "") + '" id="f' + i + '" style="grid-column:span 2"><span><b>' + esc(f.label) + "</b>" +
          (f.hint ? '<span class="tip">' + esc(f.hint) + "</span>" : "") + '</span><i></i></button>'
        : '<label class="field"' + (f.half ? "" : ' style="grid-column:span 2"') + "><span>" + esc(f.label) + '</span><input id="f' + i + '" value="' +
        esc(f.value == null ? "" : f.value) + '" placeholder="' + esc(f.ph || "") + '"' + (f.num ? ' inputmode="decimal"' : ' autocapitalize="sentences" autocomplete="off"') + "></label>" +
        (i === 0 && o.suggest ? '<div class="sugs" id="fsug" style="grid-column:span 2"></div>' : "")).join("") + (o.extra || "") + "</div>" : "") +
      '<div class="err" id="ferr"></div>' +
      acts.map((a, i) => '<button class="' + (a.style || "cta") + '" data-i="' + i + '">' + esc(a.label) + "</button>").join("") +
      '<button class="link mut full" data-i="-1">Annuleer</button></div>';
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add("show"));
    let acted = false;
    const close = () => { if (!acted && o.onCancel) o.onCancel(); el.classList.remove("show"); setTimeout(() => el.remove(), 220); };
    const err = (m) => { el.querySelector("#ferr").textContent = m; };
    const vals = () => fields.map((f, k) => { const x = el.querySelector("#f" + k); return f.toggle ? (x.classList.contains("on") ? "1" : "") : x.value; });
    let sugs = [];
    const showSugs = () => {
      if (!o.suggest) return;
      sugs = o.suggest(vals());
      el.querySelector("#fsug").innerHTML = sugs.length ? '<div class="lab">AL IN JE ANDERE WORKOUTS</div>' + sugs.map((s, i) =>
        '<button class="opt sug" data-s="' + i + '"><span>' + esc(s.label) + '</span><span class="u">' + esc(s.sub || "") + "</span></button>").join("") : "";
    };
    el.addEventListener("input", () => { err(""); showSugs(); if (o.onInput) o.onInput(vals(), el); });
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.target === el) return close();
      const sb = e.target.closest("button[data-s]");
      if (sb) { sugs[+sb.dataset.s].run(); return close(); }
      const sw = e.target.closest("[data-sw]");
      if (sw) { el.querySelector("#f0").value = sw.dataset.sw; err(""); if (o.onInput) o.onInput(vals(), el); return; }
      const tg = e.target.closest(".tog");
      if (tg) { tg.classList.toggle("on"); err(""); return; }
      const b = e.target.closest("button[data-i]");
      if (!b) return;
      const i = +b.dataset.i;
      if (i < 0) return close();
      if (acts[i].run(vals(), err) === false) return;
      acted = true; close();
    });
    // Direct focussen (nog binnen de tik), anders opent iOS het toetsenbord niet.
    const first = el.querySelector("input");
    if (first && !o.noFocus) { first.focus(); first.select(); }
  }
  function confirmSheet(title, text, label, run) {
    sheet({ title, text, actions: [{ label, style: "cta red", run }] });
  }
  function exerciseFields(ex) {
    ex = ex || DEF;
    return [
      { label: "NAAM", value: ex.name || "", ph: "Bijv. Lat pulldown" },
      { label: "SETS", value: ex.sets, num: true, half: true },
      { label: "STAP (KG)", value: fmt(ex.step), num: true, half: true },
      { label: "MIN REPS", value: ex.minReps, num: true, half: true },
      { label: "MAX REPS", value: ex.maxReps, num: true, half: true },
      { label: "Lichaamsgewicht", toggle: true, value: !!ex.bw, hint: "Geen kg, alleen reps bijhouden (bijv. dips, leg raises)" },
    ];
  }
  function readExercise(v, err) {
    const name = v[0].trim(), sets = num(v[1]), step = num(v[2]) || 1, min = num(v[3]), max = num(v[4]), bw = !!v[5];
    if (!name) { err("Geef de oefening een naam."); return null; }
    if (!sets || sets < 1 || sets > 10) { err("Sets moet tussen 1 en 10 liggen."); return null; }
    if (!step || step <= 0) { err("Stap moet groter dan 0 zijn."); return null; }
    if (!min || !max || min < 1 || max < min) { err("Max reps moet gelijk of hoger zijn dan min reps."); return null; }
    return { name, sets: Math.round(sets), step, minReps: Math.round(min), maxReps: Math.round(max), bw };
  }

  // ---------- Schermen ----------
  const S = {};

  // Weekkaart: hoe vaak je deze week trainde (doel 3) en wat klaar is voor meer gewicht.
  const WEEK_GOAL = 3;
  function isoOf(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function weekCard() {
    const now = new Date(), mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const trained = new Set(DATA.logs.map((l) => l.date));
    const days = [];
    for (let i = 0; i < 7; i++) { const d = new Date(mon); d.setDate(mon.getDate() + i); days.push(isoOf(d)); }
    const n = days.filter((d) => trained.has(d)).length;
    const ids = [...new Set(DATA.routines.flatMap((r) => r.exerciseIds))].filter((id) => DATA.exercises[id]);
    const ups = ids.filter((id) => suggestion(DATA, DATA.exercises[id]).type === "up").length;
    const last = [...trained].sort().pop();
    const line = ups ? ups + (ups === 1 ? " oefening klaar" : " oefeningen klaar") + " voor meer gewicht ↑" : last ? "Laatst getraind: " + niceDate(last) : "Nog niet getraind. Succes!";
    return '<div class="hero"><div class="hero-top"><span>DEZE WEEK</span><span>' + (n >= WEEK_GOAL ? "Doel gehaald ✓" : "Doel " + WEEK_GOAL + "×") + "</span></div>" +
      '<div class="hero-num">' + n + "<span>/" + WEEK_GOAL + "</span></div>" +
      '<div class="week">' + days.map((d, i) => '<div class="wd' + (trained.has(d) ? " on" : "") + (d === today() ? " now" : "") + '"><i></i>' + "MDWDVZZ"[i] + "</div>").join("") + "</div>" +
      '<div class="hero-line">' + esc(line) + "</div></div>";
  }

  S.home = () => {
    const dl = new Date().toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "long" }).toUpperCase();
    return '<div class="bar"></div><div class="meta">' + dl + "</div><h1>Workouts</h1>" + weekCard() +
      (DATA.routines.length ? "" : '<p class="empty">Nog geen routines. Maak hieronder je eerste.</p>') +
      DATA.routines.map((r) => {
        const ups = r.exerciseIds.filter((id) => DATA.exercises[id] && suggestion(DATA, DATA.exercises[id]).type === "up").length;
        const doneToday = routinesOn(DATA, today()).includes(r.id) ? r.exerciseIds.filter((id) => setsOn(DATA, id, today()).length).length : 0;
        const right = doneToday ? '<span class="chip outline">✓ ' + doneToday + "/" + r.exerciseIds.length + "</span>" : ups ? '<span class="chip">' + ups + " ↑</span>" : '<span class="chev">›</span>';
        return '<button class="card row" data-act="openRoutine" data-arg="' + r.id + '"><span class="bar-acc"></span><div class="grow"><div class="title">' + esc(r.name) +
          '</div><div class="sub">' + r.exerciseIds.length + " oefeningen · laatst " + niceDate(routineLastDate(DATA, r)) + "</div></div>" + right + "</button>";
      }).join("") +
      '<button class="ghost" data-act="newRoutine">+ Nieuwe routine</button>' +
      '<div class="links">' + (IS_WEB_APP ? '<button class="link mut" data-act="backup">Back-up & importeren</button><span>·</span>' : "") +
      '<button class="link mut" data-act="color">Kleur</button></div>';
  };

  S.routine = (c) => {
    const r = getR(c.rid);
    if (!r) { stack = [{ s: "home" }]; return S.home(); }
    const rows = r.exerciseIds.map((id, i) => {
      const ex = DATA.exercises[id];
      if (!ex) return "";
      const done = setsOn(DATA, id, today());
      const sug = suggestion(DATA, ex);
      const sub = done.length ? "Vandaag: " + done.map((s) => setTxt(ex, s)).join(", ") + (ex.bw ? " reps" : "") : (sug.summary || "Doel " + ex.sets + " × " + ex.minReps + "–" + ex.maxReps);
      let right;
      if (editMode) right = '<span class="mini" data-act="moveUp" data-arg="' + i + '">↑</span><span class="mini" data-act="moveDown" data-arg="' + i + '">↓</span><span class="mini red" data-act="removeEx" data-arg="' + i + '">×</span>';
      else if (done.length >= ex.sets) right = '<span class="chip outline">✓ ' + done.length + "</span>";
      else right = '<span class="chip' + (sug.type === "up" ? "" : " dim") + '">' + sug.label + "</span>";
      return '<div class="card row"' + (editMode ? "" : ' data-act="openFocus" data-arg="' + i + '"') + '><div class="grow"><div class="title sm">' + esc(ex.name) +
        '</div><div class="sub">' + esc(sub) + "</div></div>" + right + "</div>";
    }).join("");
    return '<div class="bar"><button class="link" data-act="back">‹ Workouts</button><button class="link" data-act="toggleEdit">' + (editMode ? "Klaar" : "Bewerk") + "</button></div>" +
      '<div class="meta">LAATST ' + niceDate(routineLastDate(DATA, r)).toUpperCase() + " · " + r.exerciseIds.length + " OEFENINGEN</div><h1>" + esc(r.name) + "</h1>" +
      (r.exerciseIds.length ? rows : '<p class="empty">Nog geen oefeningen. Voeg ze hieronder toe.</p>') +
      '<button class="ghost" data-act="addExercise">+ Oefening toevoegen</button>' +
      (editMode
        ? '<button class="cta dark" data-act="renameRoutine">Naam wijzigen</button><button class="cta red" data-act="deleteRoutine">Routine verwijderen</button>'
        : "");
  };

  function initSt(ex, sug, done) {
    const last = done[done.length - 1];
    st = { exId: ex.id, w: ex.bw ? 0 : last ? last.weight : (sug.weight != null ? sug.weight : 20), r: sug.reps[done.length] || (last ? last.reps : ex.minReps) };
  }

  S.focus = (c) => {
    const r = getR(c.rid);
    const ex = r && DATA.exercises[r.exerciseIds[c.idx]];
    if (!ex) { stack.pop(); return S[cur().s](cur()); }
    const sug = suggestion(DATA, ex);
    const done = setsOn(DATA, ex.id, today());
    if (!st || st.exId !== ex.id) initSt(ex, sug, done);
    const target = sug.reps.length ? sug.reps : Array(ex.sets).fill(ex.minReps);
    const chipTxt = sug.type === "up" ? "↑ Tijd voor " + fmt(sug.weight) + " kg" : sug.type === "rep" ? "+1 rep · doel " + sug.reps.join("/") : ex.bw ? "Nieuw" : "Nieuw · kies je startgewicht";
    let dots = "";
    for (let i = 0; i < Math.max(ex.sets, done.length); i++) {
      const s = done[i];
      dots += s
        ? '<button class="dot done" data-act="delSet" data-arg="' + s.id + '">' + (ex.bw ? "<b>" + s.reps + "</b>&nbsp;reps" : "<b>" + fmt(s.weight) + "</b>&nbsp;× " + s.reps) + "</button>"
        : '<div class="dot">doel ' + (target[i] || ex.minReps) + "</div>";
    }
    const by = {};
    DATA.logs.filter((l) => l.exerciseId === ex.id).forEach((l) => (by[l.date] = by[l.date] || []).push(l));
    const dates = Object.keys(by).sort();
    const hist = dates.slice(-6).reverse().map((d) => '<div><span>' + niceDate(d) + "</span><span>" +
      by[d].sort((a, b) => a.ts - b.ts).map((s) => '<span class="' + (s.reps >= ex.maxReps ? "hit" : "") + '">' + setTxt(ex, s) + "</span>").join(", ") + "</span></div>").join("");
    return '<div class="bar"><button class="link" data-act="back">‹ ' + esc(r.name) + '</button><button class="link mut" data-act="exSettings">Instellingen</button></div>' +
      '<div class="meta">' + (c.idx + 1) + "/" + r.exerciseIds.length + " · " + ex.sets + " × " + ex.minReps + "–" + ex.maxReps + (ex.bw ? " · LICHAAMSGEWICHT" : " · STAP " + fmt(ex.step) + " KG") + "</div>" +
      "<h1>" + esc(ex.name) + "</h1>" +
      '<span class="chip self' + (sug.type === "up" ? "" : " dim") + '">' + chipTxt + '</span><p class="tip">' + esc(sug.text) + "</p>" +
      '<label class="card note"><div class="lab">NOTITIE</div><textarea id="note" rows="1" placeholder="Bijv. stoel stand 4, brede grip">' + esc(ex.note || "") + "</textarea></label>" +
      (ex.bw ? "" : '<div class="card"><div class="lab">GEWICHT</div><div class="big"><button class="rb" data-act="adj" data-arg="w-">−</button>' +
      '<label class="val"><input class="v" id="inW" inputmode="decimal" autocomplete="off" value="' + fmt(st.w) + '"><span class="u">kg</span></label><button class="rb" data-act="adj" data-arg="w+">+</button></div></div>') +
      '<div class="card"><div class="lab">REPS</div><div class="big"><button class="rb" data-act="adj" data-arg="r-">−</button>' +
      '<label class="val"><input class="v" id="inR" inputmode="numeric" pattern="[0-9]*" autocomplete="off" value="' + st.r + '"><span class="u">reps</span></label><button class="rb" data-act="adj" data-arg="r+">+</button></div></div>' +
      '<div class="dots">' + dots + "</div>" +
      '<div class="footer"><button class="cta" data-act="saveSet">Set ' + (done.length + 1) + " opslaan</button></div>" +
      '<div class="card"><div class="lab">' + (ex.bw ? "BESTE SET (REPS)" : "KG") + " · " + dates.length + (dates.length === 1 ? " SESSIE" : " SESSIES") + "</div>" +
      (dates.length ? '<div class="chartbox"><canvas id="ch"></canvas></div>' : '<p class="tip">Na je eerste set verschijnt hier je grafiek.</p>') + "</div>" +
      (hist ? '<div class="card"><div class="lab">GESCHIEDENIS</div><div class="hist">' + hist + "</div></div>" : "");
  };

  function drawChart(c) {
    const cv = $("#ch");
    if (!cv) return;
    if (typeof Chart === "undefined") { cv.parentNode.innerHTML = '<p class="tip">Grafiek niet beschikbaar: open de app één keer met internet om Chart.js te downloaden.</p>'; return; }
    const ex = DATA.exercises[getR(c.rid).exerciseIds[c.idx]];
    const by = {};
    DATA.logs.filter((l) => l.exerciseId === ex.id).forEach((l) => (by[l.date] = Math.max(by[l.date] || 0, ex.bw ? l.reps : l.weight)));
    const dates = Object.keys(by).sort();
    const ctx = cv.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, 0, 130);
    g.addColorStop(0, "rgba(" + ACC.rgb + ",.45)"); g.addColorStop(1, "rgba(" + ACC.rgb + ",0)");
    const vals = dates.map((d) => by[d]);
    chart = new Chart(cv, {
      type: "line",
      data: { labels: dates.map(niceDate), datasets: [{ data: vals, borderColor: ACC.hex, backgroundColor: g, fill: true, cubicInterpolationMode: "monotone", borderWidth: 3,
        pointRadius: (p) => (p.dataIndex === vals.length - 1 ? 5 : 0), pointBackgroundColor: ACC.hex }] },
      options: { maintainAspectRatio: false, animation: false, plugins: { legend: { display: false },
        tooltip: { displayColors: false, callbacks: { label: (t) => fmt(t.parsed.y) + (ex.bw ? " reps" : " kg") } } },
        scales: { x: { display: false }, y: { min: Math.max(0, Math.floor(Math.min.apply(null, vals) - 5)), grid: { color: "#26262B" }, border: { display: false },
          ticks: { color: "#8A8A8F", font: { size: 11 }, maxTicksLimit: 4, callback: (v) => fmt(v) } } } },
    });
  }

  function render(anim) {
    if (chart) { chart.destroy(); chart = null; }
    const root = $("#app");
    root.innerHTML = S[cur().s](cur());
    if (anim) { root.classList.remove("in"); void root.offsetWidth; root.classList.add("in"); window.scrollTo(0, 0); }
    if (cur().s === "focus") { fitInputs(); drawChart(cur()); }
  }
  function fitInputs() {
    document.querySelectorAll("input.v").forEach((i) => { i.style.width = Math.max(1, (i.value || i.placeholder).length) + 0.3 + "ch"; });
    const n = $("#note");
    if (n) { n.style.height = "auto"; n.style.height = n.scrollHeight + "px"; }
  }
  function merge(fromId, toId) {
    const a = DATA.exercises[fromId], b = DATA.exercises[toId];
    DATA.logs.forEach((l) => { if (l.exerciseId === fromId) l.exerciseId = toId; });
    DATA.routines.forEach((r) => { r.exerciseIds = r.exerciseIds.map((id) => (id === fromId ? toId : id)).filter((id, i, arr) => arr.indexOf(id) === i); });
    if (a.note && a.note !== b.note) b.note = b.note ? b.note + "\n" + a.note : a.note;
    delete DATA.exercises[fromId];
  }
  async function exportData() {
    const name = "gymtracker-" + today() + ".json";
    const blob = new Blob([JSON.stringify(DATA)], { type: "application/json" });
    try {
      const file = new File([blob], name, { type: "application/json" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
    } catch (e) { if (e && e.name === "AbortError") return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function importFile(file) {
    const rd = new FileReader();
    rd.onload = () => {
      let d;
      try { d = JSON.parse(rd.result); } catch (e) { d = null; }
      if (!d || typeof d.exercises !== "object" || !Array.isArray(d.routines) || !Array.isArray(d.logs)) { toast("Geen geldig GymTracker-bestand"); return; }
      confirmSheet("Data vervangen?", "Het bestand bevat " + d.routines.length + " workouts, " + Object.keys(d.exercises).length + " oefeningen en " + d.logs.length +
        " sets. Wat nu in de app staat wordt vervangen.", "Importeer", () => {
        DATA = d; stack = [{ s: "home" }]; st = null; applyAccent(DATA.accent); save(); render(true); toast("Geïmporteerd");
      });
    };
    rd.readAsText(file);
  }

  // ---------- Acties ----------
  const A = {
    back,
    openRoutine: (id) => go({ s: "routine", rid: id }),
    toggleEdit: () => { editMode = !editMode; render(); },
    openFocus: (i) => go({ s: "focus", rid: cur().rid, idx: +i }),
    newRoutine: () => sheet({ title: "Nieuwe routine", fields: [{ label: "NAAM", ph: "Bijv. Pull A" }],
      actions: [{ label: "Maak routine", run: (v, err) => {
        if (!v[0].trim()) { err("Geef de routine een naam."); return false; }
        const r = { id: uid(), name: v[0].trim(), exerciseIds: [] };
        DATA.routines.push(r); save(); go({ s: "routine", rid: r.id });
      } }] }),
    renameRoutine: () => {
      const r = getR(cur().rid);
      sheet({ title: "Naam wijzigen", fields: [{ label: "NAAM", value: r.name }], actions: [{ label: "Opslaan", run: (v, err) => {
        if (!v[0].trim()) { err("Naam mag niet leeg zijn."); return false; }
        r.name = v[0].trim(); save(); render();
      } }] });
    },
    deleteRoutine: () => {
      const r = getR(cur().rid);
      confirmSheet('"' + r.name + '" verwijderen?', "Je gelogde sets blijven bewaard.", "Verwijder routine", () => {
        DATA.routines = DATA.routines.filter((x) => x.id !== r.id); save(); back();
      });
    },
    moveUp: (i) => { i = +i; const ids = getR(cur().rid).exerciseIds; if (i > 0) { [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; save(); render(); } },
    moveDown: (i) => { i = +i; const ids = getR(cur().rid).exerciseIds; if (i < ids.length - 1) { [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; save(); render(); } },
    removeEx: (i) => {
      const r = getR(cur().rid), ex = DATA.exercises[r.exerciseIds[+i]];
      confirmSheet('"' + (ex ? ex.name : "?") + '" uit routine halen?', "De oefening en je geschiedenis blijven bewaard.", "Uit routine halen", () => {
        r.exerciseIds.splice(+i, 1); save(); render();
      });
    },
    // Typ een naam: bestaande oefeningen verschijnen pas als suggestie wanneer ze overeenkomen.
    // Dezelfde oefening in meerdere workouts = één geschiedenis en één grafiek.
    addExercise: () => {
      const r = getR(cur().rid);
      const others = Object.values(DATA.exercises).filter((e) => !r.exerciseIds.includes(e.id));
      const link = (e) => { r.exerciseIds.push(e.id); save(); render(); toast(e.name + " toegevoegd"); };
      sheet({ title: "Oefening toevoegen", fields: exerciseFields(),
        suggest: (v) => {
          const q = lc(v[0]);
          if (!q) return [];
          return others.filter((e) => lc(e.name).includes(q)).sort((a, b) => lc(a.name).indexOf(q) - lc(b.name).indexOf(q) || a.name.localeCompare(b.name)).slice(0, 4)
            .map((e) => { const n = sessions(e.id); return { label: e.name, sub: n ? n + (n === 1 ? " sessie" : " sessies") : "nieuw", run: () => link(e) }; });
        },
        actions: [{ label: "Voeg toe", run: (v, err) => {
          const q = lc(v[0]);
          if (r.exerciseIds.some((id) => DATA.exercises[id] && lc(DATA.exercises[id].name) === q)) { err("Deze oefening staat al in deze workout."); return false; }
          const same = others.find((e) => lc(e.name) === q);
          if (same) { link(same); return; } // zelfde naam = zelfde oefening, geen dubbele
          const o = readExercise(v, err); if (!o) return false;
          const ex = Object.assign({ id: uid() }, o);
          DATA.exercises[ex.id] = ex; r.exerciseIds.push(ex.id); save(); render();
        } }] });
    },
    exSettings: () => {
      const ex = curEx();
      const hasOthers = Object.keys(DATA.exercises).length > 1;
      sheet({ title: "Oefening", fields: exerciseFields(ex), actions: [{ label: "Opslaan", run: (v, err) => {
        const o = readExercise(v, err); if (!o) return false;
        Object.assign(ex, o); st = null; save(); render();
      } }].concat(hasOthers ? [{ label: "Samenvoegen met andere oefening", style: "cta dark", run: () => { setTimeout(A.mergeEx, 240); } }] : []) });
    },
    mergeEx: () => {
      const ex = curEx();
      const words = lc(ex.name).split(/\s+/);
      const score = (e) => words.filter((w) => w.length > 2 && lc(e.name).includes(w)).length;
      const others = Object.values(DATA.exercises).filter((e) => e.id !== ex.id).sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
      sheet({ title: "Samenvoegen", text: 'Kies waar "' + ex.name + '" in opgaat. Alle sets komen dan in één geschiedenis en grafiek. De instellingen van de gekozen oefening blijven.',
        actions: others.map((e) => ({ label: e.name, style: "opt", run: () => {
          setTimeout(() => confirmSheet('Samenvoegen met "' + e.name + '"?', sessions(ex.id) + " + " + sessions(e.id) + " sessies worden één oefening. Dit kun je niet ongedaan maken.", "Voeg samen", () => {
            merge(ex.id, e.id);
            const c = cur(), i = getR(c.rid).exerciseIds.indexOf(e.id);
            c.idx = i < 0 ? 0 : i; st = null; save(); render(true); toast("Samengevoegd");
          }), 240);
        } })) });
    },
    backup: () => sheet({ title: "Back-up", text: "Je data staat alleen op deze telefoon. Bewaar af en toe een back-up in Bestanden, of importeer je data uit Scriptable (iCloud Drive › Scriptable › GymTracker › data.json).",
      actions: [{ label: "Exporteer back-up", run: () => { exportData(); } },
        { label: "Importeer bestand", style: "cta dark", run: () => { const f = $("#file"); f.value = ""; f.click(); } }] }),
    color: () => {
      const old = ACC.hex;
      const PRESETS = ["#D4FF3A", "#3DFFB0", "#3AA8FF", "#A78BFA", "#FF4FA3", "#FF7A1A", "#FFD60A", "#F5F5F5"];
      const mark = (el, c) => el.querySelectorAll(".sw").forEach((b) => b.classList.toggle("on", b.dataset.sw === c));
      sheet({ title: "Kleur", text: "Kies een kleur of typ een hexcode, bijvoorbeeld #FF7A1A.", noFocus: true,
        fields: [{ label: "HEXCODE", value: old, ph: DEFAULT_ACC }],
        extra: '<div class="swatches">' + PRESETS.map((c) => '<button type="button" class="sw' + (c === old ? " on" : "") + '" data-sw="' + c + '" style="background:' + c + '"></button>').join("") + "</div>",
        onInput: (v, el) => { const c = normHex(v[0]); if (c) applyAccent(c); mark(el, c); },
        onCancel: () => applyAccent(old),
        actions: [{ label: "Opslaan", run: (v, err) => {
          const c = normHex(v[0]);
          if (!c) { err("Geen geldige hexcode. Gebruik 6 tekens, bijv. #FF7A1A."); return false; }
          if (c === DEFAULT_ACC) delete DATA.accent; else DATA.accent = c;
          applyAccent(c); save(); render(); toast("Kleur opgeslagen");
        } }, { label: "Standaard (lime)", style: "cta dark", run: () => {
          delete DATA.accent; applyAccent(DEFAULT_ACC); save(); render();
        } }] });
    },
    adj: (a) => {
      const ex = curEx();
      if (a === "w-") st.w = Math.max(0, Math.round((st.w - ex.step) * 100) / 100);
      if (a === "w+") st.w = Math.round((st.w + ex.step) * 100) / 100;
      if (a === "r-") st.r = Math.max(1, st.r - 1);
      if (a === "r+") st.r += 1;
      render();
    },
    saveSet: () => {
      const ex = curEx();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      const sug = suggestion(DATA, ex);
      const n = setsOn(DATA, ex.id, today()).length;
      DATA.logs.push({ id: uid(), date: today(), ts: Date.now(), exerciseId: ex.id, weight: ex.bw ? 0 : st.w, reps: st.r, rid: cur().rid });
      if (sug.reps[n + 1]) st.r = sug.reps[n + 1];
      save(); render();
      toast(n + 1 >= ex.sets ? "Laatste set gehaald" : "Set " + (n + 1) + " opgeslagen");
    },
    delSet: (id) => {
      const s = DATA.logs.find((l) => l.id === id);
      confirmSheet("Set verwijderen?", fmt(s.weight) + " kg × " + s.reps, "Verwijder set", () => {
        DATA.logs = DATA.logs.filter((l) => l.id !== id); save(); render();
      });
    },
  };

  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    if (el && A[el.dataset.act]) A[el.dataset.act](el.dataset.arg);
  });
  // Direct typen in de kg/reps-velden en de notitie (geen re-render, dan blijft het toetsenbord open).
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "inW") { const n = num(t.value); if (n != null && n >= 0) st.w = n; fitInputs(); }
    else if (t.id === "inR") { const n = parseInt(t.value, 10); if (n >= 1) st.r = n; fitInputs(); }
    else if (t.id === "note") { const ex = curEx(); ex.note = t.value.trim() ? t.value : ""; if (!ex.note) delete ex.note; fitInputs(); save(); }
  });
  // Bij tikken: veld leeg, oude waarde als grijze placeholder. Niets getypt? Dan blijft de oude waarde.
  document.addEventListener("focusin", (e) => {
    const t = e.target;
    if (t.id === "inW" || t.id === "inR") { t.placeholder = t.value; t.value = ""; fitInputs(); }
  });
  document.addEventListener("focusout", (e) => {
    if (e.target.id === "inW") e.target.value = fmt(st.w);
    if (e.target.id === "inR") e.target.value = st.r;
    if (e.target.id === "inW" || e.target.id === "inR") fitInputs();
  });
  // Vanaf de linkerrand naar rechts vegen = terug (zoals in gewone iPhone-apps).
  let swipe = null;
  const resetSwipe = (root) => { root.style.transition = root.style.transform = root.style.opacity = ""; };
  document.addEventListener("touchstart", (e) => {
    swipe = null;
    if (stack.length < 2 || e.touches.length !== 1 || document.querySelector(".overlay")) return;
    const t = e.touches[0];
    if (t.clientX <= 30) swipe = { x: t.clientX, y: t.clientY, dx: 0, on: false };
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (!swipe) return;
    const t = e.touches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > dx) { swipe = null; return; }
      if (dx < 10) return;
      swipe.on = true;
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }
    e.preventDefault();
    swipe.dx = Math.max(0, dx);
    const root = $("#app");
    root.style.transition = "none";
    root.style.transform = "translateX(" + swipe.dx + "px)";
    root.style.opacity = String(1 - Math.min(0.5, swipe.dx / innerWidth));
  }, { passive: false });
  const endSwipe = () => {
    if (!swipe) return;
    const s = swipe, root = $("#app");
    swipe = null;
    if (!s.on) return;
    root.style.transition = "transform .16s ease-out, opacity .16s";
    if (s.dx > Math.min(90, innerWidth * 0.25)) {
      root.style.transform = "translateX(" + innerWidth + "px)"; root.style.opacity = "0";
      setTimeout(() => { resetSwipe(root); back(); }, 160);
    } else {
      root.style.transform = ""; root.style.opacity = "";
      setTimeout(() => resetSwipe(root), 170);
    }
  };
  document.addEventListener("touchend", endSwipe);
  document.addEventListener("touchcancel", endSwipe);

  const fileIn = $("#file");
  if (fileIn) fileIn.addEventListener("change", () => { if (fileIn.files[0]) importFile(fileIn.files[0]); });
  render(true);
}

const CSS = `
:root{--bg:#0B0B0C;--card:#17171A;--card2:#1E1E22;--btn:#26262B;--fg:#F5F5F5;--mut:#8A8A8F;--acc:#D4FF3A;--ink:#111;--red:#FF5A4E}
*{box-sizing:border-box;margin:0;-webkit-tap-highlight-color:transparent}
html,body{background:var(--bg);color:var(--fg);font-family:-apple-system,system-ui,sans-serif;-webkit-user-select:none;user-select:none}
body{padding:calc(env(safe-area-inset-top) + 14px) 20px calc(env(safe-area-inset-bottom) + 28px);min-height:100vh}
button{font:inherit;color:inherit;background:none;border:0;padding:0;text-align:left;cursor:pointer}
#app{display:flex;flex-direction:column;gap:12px;max-width:520px;margin:0 auto}
#app.in{animation:in .22s ease-out}
@keyframes in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.bar{display:flex;justify-content:space-between;align-items:center;min-height:38px}
.link{color:var(--acc);font-size:16px;font-weight:600;padding:8px 0}
.link.mut{color:var(--mut)}
.hide{visibility:hidden}
.meta{font-size:12px;color:var(--mut);letter-spacing:.06em;font-weight:600}
h1{font-size:36px;font-weight:900;letter-spacing:-.025em;line-height:1.02;margin-bottom:2px;word-break:break-word}
.card{background:var(--card);border-radius:24px;padding:16px;width:100%;display:block;transition:transform .12s}
.row{display:flex;align-items:center;gap:10px}
.grow{flex:1;min-width:0}
.title{font-size:21px;font-weight:800;letter-spacing:-.01em}
.title.sm{font-size:17px;font-weight:700}
.sub{font-size:13px;color:var(--mut);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chip{background:var(--acc);color:var(--ink);font-weight:800;font-size:13px;padding:8px 13px;border-radius:999px;white-space:nowrap}
.chip.self{align-self:flex-start}
.chip.dim{background:var(--btn);color:var(--fg)}
.chip.outline{background:none;box-shadow:inset 0 0 0 1.5px var(--acc);color:var(--acc)}
.chev{color:var(--mut);font-size:24px}
.ghost{border:1.5px dashed #34343A;border-radius:24px;padding:16px;text-align:center;color:var(--mut);font-weight:700;width:100%}
.cta{background:var(--acc);color:var(--ink);border-radius:20px;padding:18px;font-weight:900;font-size:17px;text-align:center;width:100%;transition:transform .12s}
.cta.dark{background:var(--btn);color:var(--fg)}
.cta.red{background:#2A1514;color:var(--red)}
.footer{position:sticky;bottom:0;z-index:2;padding:10px 0 calc(env(safe-area-inset-bottom) + 10px)}
.footer:before{content:"";position:absolute;left:-20px;right:-20px;top:-14px;bottom:0;background:linear-gradient(to bottom,rgba(11,11,12,0),var(--bg) 35%);z-index:-1}
.lab{font-size:11px;color:var(--mut);letter-spacing:.08em;font-weight:600;margin-bottom:6px}
.big{display:flex;align-items:center;justify-content:space-between}
.v{font-size:62px;font-weight:900;letter-spacing:-.04em;line-height:1}
.u{font-size:16px;color:var(--mut);font-weight:600;margin-left:4px}
.rb{width:54px;height:54px;border-radius:50%;background:var(--btn);font-size:26px;display:flex;align-items:center;justify-content:center;flex:none;transition:transform .1s}
.rb:active,.cta:active,.card:active,.chip:active,.ghost:active,.opt:active{transform:scale(.96)}
.dots{display:flex;flex-wrap:wrap;gap:8px}
.dot{flex:1 1 28%;height:46px;border-radius:14px;background:var(--card2);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600;color:#666}
.dot.done{background:var(--btn);color:var(--fg)}
.dot.done b{color:var(--acc)}
.tip{font-size:13px;color:var(--mut);line-height:1.45}
.chartbox{height:140px;position:relative}
.hist div{display:flex;justify-content:space-between;gap:12px;font-size:14px;padding:9px 0;border-bottom:1px solid #222}
.hist div:last-child{border-bottom:0}
.hist div>span:first-child{color:var(--mut);flex:none}
.hist .hit{color:var(--acc)}
.navrow{display:flex;justify-content:space-between;align-items:center}
.mini{width:36px;height:36px;border-radius:50%;background:var(--btn);display:inline-flex;align-items:center;justify-content:center;font-weight:800;flex:none}
.mini.red{color:var(--red)}
.empty{color:var(--mut);font-size:15px;padding:6px 0}
.overlay{position:fixed;inset:0;background:rgba(0,0,0,0);display:flex;align-items:flex-end;transition:background .2s;z-index:10}
.overlay.show{background:rgba(0,0,0,.65)}
.sheet{width:100%;background:#151518;border-radius:28px 28px 0 0;padding:10px 20px calc(env(safe-area-inset-bottom) + 18px);display:flex;flex-direction:column;gap:10px;transform:translateY(100%);transition:transform .22s ease-out;max-height:88vh;overflow-y:auto}
.overlay.show .sheet{transform:none}
.handle{width:40px;height:5px;border-radius:3px;background:#3a3a40;margin:0 auto 6px}
.sheet h2{font-size:24px;font-weight:900;letter-spacing:-.02em}
.fields{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.field{display:flex;flex-direction:column;gap:6px;font-size:11px;color:var(--mut);font-weight:600;letter-spacing:.06em}
.field input{background:var(--card2);border:1.5px solid transparent;border-radius:14px;padding:14px;font:700 18px -apple-system,system-ui,sans-serif;color:var(--fg);outline:none;width:100%;-webkit-user-select:text;user-select:text}
.field input:focus{border-color:var(--acc)}
.opt{background:var(--card2);border-radius:16px;padding:15px;font-weight:700;width:100%;transition:transform .12s}
.err{color:var(--red);font-size:13px}
.err:empty{display:none}
.full{text-align:center;width:100%}
.val{display:flex;align-items:baseline;justify-content:center;flex:1;min-width:0;cursor:text}
input.v{background:none;border:0;outline:none;color:var(--fg);font-family:inherit;padding:0;text-align:right;max-width:100%;caret-color:var(--acc);-webkit-user-select:text;user-select:text;border-radius:10px}
input.v:focus{color:var(--acc)}
input.v::placeholder{color:#4A4A50}
.card.note{padding:12px 16px;cursor:text}
.card.note:active{transform:none}
.note .lab{margin-bottom:2px}
.note textarea{width:100%;background:none;border:0;outline:none;resize:none;color:var(--fg);font:15px/1.4 -apple-system,system-ui,sans-serif;padding:0;overflow:hidden;-webkit-user-select:text;user-select:text}
.note textarea::placeholder{color:#55555B}
.sugs{display:flex;flex-direction:column;gap:8px}
.sugs:empty{display:none}
.sugs .lab{margin:4px 0 0}
.sug{display:flex;justify-content:space-between;align-items:baseline;box-shadow:inset 0 0 0 1.5px var(--acc)}
.sug .u{font-size:13px}
.hero{background:var(--acc);color:var(--ink);border-radius:28px;padding:18px 18px 16px;display:flex;flex-direction:column;gap:6px}
.hero-top{display:flex;justify-content:space-between;font-size:11px;font-weight:800;letter-spacing:.08em;opacity:.75}
.hero-num{font-size:64px;font-weight:900;letter-spacing:-.04em;line-height:.95}
.hero-num span{font-size:28px;opacity:.45;margin-left:2px}
.week{display:flex;justify-content:space-between;margin-top:6px}
.wd{display:flex;flex-direction:column;align-items:center;gap:5px;font-size:11px;font-weight:800;opacity:.6;width:32px}
.wd i{width:28px;height:28px;border-radius:50%;box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--ink) 35%,transparent)}
.wd.on{opacity:1}
.wd.on i{background:var(--ink);box-shadow:none}
.wd.now{opacity:1}
.wd.now:not(.on) i{box-shadow:inset 0 0 0 2.5px var(--ink)}
.hero-line{font-size:14px;font-weight:700;margin-top:6px;padding-top:10px;border-top:1.5px solid color-mix(in srgb,var(--ink) 15%,transparent)}
.bar-acc{width:4px;align-self:stretch;border-radius:4px;background:var(--acc);flex:none;margin:2px 4px 2px -4px}
.tog{display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--card2);border-radius:14px;padding:12px 14px;width:100%}
.tog b{display:block;font-size:16px}
.tog .tip{display:block;margin-top:2px}
.tog i{flex:none;width:50px;height:30px;border-radius:15px;background:#3a3a40;position:relative;transition:background .15s}
.tog i:after{content:"";position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;transition:transform .15s}
.tog.on i{background:var(--acc)}
.tog.on i:after{transform:translateX(20px);background:var(--ink)}
.toast{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 10px);transform:translate(-50%,-30px);opacity:0;background:var(--acc);color:var(--ink);font-weight:800;font-size:14px;padding:10px 18px;border-radius:999px;transition:.25s;z-index:20;pointer-events:none;white-space:nowrap}
.toast.show{opacity:1;transform:translate(-50%,0)}
/* Vaste balk achter klok en batterij: content schuift er niet meer zichtbaar onder door. */
body:before{content:"";position:fixed;top:0;left:0;right:0;height:env(safe-area-inset-top);background:var(--bg);z-index:5;pointer-events:none}
body:after{content:"";position:fixed;top:env(safe-area-inset-top);left:0;right:0;height:14px;background:linear-gradient(var(--bg),rgba(11,11,12,0));z-index:5;pointer-events:none}
.links{display:flex;justify-content:center;align-items:center;gap:10px;color:var(--mut)}
.swatches{display:flex;flex-wrap:wrap;gap:10px;grid-column:span 2}
.sw{width:40px;height:40px;border-radius:50%;box-shadow:inset 0 0 0 2px rgba(255,255,255,.12)}
.sw.on{box-shadow:0 0 0 3px var(--bg),0 0 0 5px var(--fg)}
`;

const BODY = '<div id="app"><p class="empty">Laden…</p></div><div class="toast" id="toast"></div>';
const ONERROR = "window.onerror=function(m,s,l,c){var a=document.getElementById('app');a.innerHTML='<p style=\"color:#FF5A4E;font:14px -apple-system;padding:20px 0\">Fout: '+String(m).replace(/</g,'&lt;')+' (regel '+l+':'+c+')</p>';};";

function buildHtml(data, chartJs, startRoutine) {
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return '<!doctype html><html lang="nl"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">' +
    "<style>" + CSS + "</style></head><body>" + BODY +
    "<script>" + ONERROR + "</script>" +
    (chartJs ? "<script>" + chartJs.replace(/<\/script/gi, "<\\/script") + "</script>" : "") +
    "<script>var DATA=" + json + ";var START_ROUTINE=" + JSON.stringify(startRoutine || null) + ";window.__dirty=false;window.__waiter=null;\n" +
    SHARED.map((f) => f.toString()).join("\n") + "\n(" + APP.toString() + ")();</script></body></html>";
}

// Haalt gewijzigde data op uit de app (geeft '' terug als er niets veranderd is).
const PULL_JS = "(function(){if(!window.__dirty)return '';window.__dirty=false;return JSON.stringify(DATA);})()";
const sleep = (ms) => new Promise((r) => Timer.schedule(ms, false, r));

async function pullAndSave(wv) {
  try {
    const res = await wv.evaluateJavaScript(PULL_JS);
    if (res) saveData(JSON.parse(res));
  } catch (e) { console.log("Opslaan mislukt: " + e); }
}

async function runApp(data, startRoutine) {
  const chartJs = await getChartJs();
  console.log("Chart.js: " + (chartJs ? "ok" : "niet beschikbaar"));
  const wv = new WebView();
  await wv.loadHTML(buildHtml(data, chartJs, startRoutine));
  let open = true;
  const closed = wv.present(true).then(() => { open = false; });
  // Eerst het scherm laten openen, daarna elke 1,5 s wijzigingen opslaan.
  await sleep(1200);
  while (open) {
    await pullAndSave(wv);
    await Promise.race([sleep(1500), closed]);
  }
  await pullAndSave(wv);
}

// ---------- Widget ----------
function buildWidget(data) {
  const w = new ListWidget();
  w.backgroundColor = new Color("#0B0B0C");
  w.setPadding(14, 16, 14, 16);
  const white = new Color("#F5F5F5"), mut = new Color("#8A8A8F"), lime = new Color(/^#[0-9a-f]{6}$/i.test(data.accent || "") ? data.accent : LIME);
  w.url = URLScheme.forRunningScript(); // tik = workout-overzicht
  const r = nextRoutine(data);
  if (!r) { const t = w.addText("Maak een routine in de app"); t.textColor = white; t.font = Font.boldSystemFont(14); return w; }

  const fam = config.widgetFamily || "medium";
  const head = w.addStack();
  head.layoutHorizontally(); head.centerAlignContent();
  const k = head.addText("VOLGENDE");
  k.font = Font.boldSystemFont(10); k.textColor = lime;
  head.addSpacer();
  const ld = head.addText(niceDate(routineLastDate(data, r)));
  ld.font = Font.mediumSystemFont(10); ld.textColor = mut;
  const t = w.addText(r.name);
  t.font = Font.heavySystemFont(fam === "small" ? 18 : 20); t.textColor = white; t.lineLimit = 1; t.minimumScaleFactor = 0.7;
  w.addSpacer(6);

  const max = fam === "small" ? 3 : fam === "large" ? 9 : 4;
  r.exerciseIds.slice(0, max).forEach((id) => {
    const ex = data.exercises[id];
    if (!ex) return;
    const sug = suggestion(data, ex);
    const st = w.addStack();
    st.layoutHorizontally(); st.centerAlignContent();
    const n = st.addText(ex.name);
    n.font = Font.mediumSystemFont(12); n.textColor = white; n.lineLimit = 1;
    st.addSpacer(4);
    const label = sug.type === "new" || (ex.bw && fam === "small") ? "" : ex.bw ? sug.reps.join("/") : fam === "small" ? (sug.type === "up" ? "↑" : "") : fmt(sug.weight) + " kg" + (sug.type === "up" ? " ↑" : "");
    const b = st.addText(label);
    b.font = Font.boldSystemFont(12);
    b.textColor = sug.type === "up" ? lime : mut;
    w.addSpacer(3);
  });
  w.addSpacer();
  return w;
}

// ---------- Start ----------
// (build.mjs maakt hiermee ook de web-app-versie; in Scriptable bestaat __EXPORT__ niet)
if (typeof __EXPORT__ === "function") {
  __EXPORT__({ SHARED, APP, CSS, BODY, ONERROR });
} else {
const data = await loadData();
if (config.runsInWidget) {
  Script.setWidget(buildWidget(data));
} else if (!config.runsInApp) {
  // Gestart vanuit Opdrachten zonder "Voer uit in app": daar mag geen WebView getoond worden.
  // Probeer de app alsnog in Scriptable zelf te openen.
  try { Safari.open(URLScheme.forRunningScript()); } catch (e) {}
  throw new Error('Zet in Opdrachten bij "Voer script uit" de optie "Voer uit in app" aan (tik op het pijltje naast Parameter).');
} else {
  const rid = args.queryParameters && args.queryParameters.routine;
  await runApp(data, rid || null);
}
Script.complete();
}
