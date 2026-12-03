const app = document.getElementById("app");
let ws, S = null, err = "", code = "", pid = "", name = localStorage.getItem("wwt-name") || "";
const q = new URLSearchParams(location.search);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function connect(first) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/api/ws`);
  ws.onopen = () => ws.send(JSON.stringify(first));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "joined") { pid = m.pid; code = m.code; sessionStorage.setItem("wwt-" + code, pid); history.replaceState(null, "", "?room=" + code); }
    else if (m.type === "state") { S = m; err = ""; }
    else if (m.type === "error") { err = m.message; if (m.fatal) { S = null; code = ""; } }
    render();
  };
  ws.onclose = () => { if (code) setTimeout(() => connect({ type: "join", code, pid, name }), 1200); };
}
const go = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
function join(create, solo) {
  name = document.getElementById("name").value.trim(); localStorage.setItem("wwt-name", name);
  const c = create ? "" : document.getElementById("code").value.trim().toUpperCase();
  const saved = c ? sessionStorage.getItem("wwt-" + c) : "";
  code = c;
  connect({ type: "join", create, solo: !!solo, code: c, name, pid: saved || undefined });
}
const nameOf = (id) => (S.players.find((p) => p.id === id) || {}).name || "?";

function render() {
  const e = err ? `<div class="err">${esc(err)}</div>` : "";
  if (!S) {
    app.innerHTML = `<h1>🎁 Who Wished That?</h1><p class="sub">Everyone writes a secret holiday wish. Guess who wrote which.</p>${e}
    <div class="card"><input id="name" maxlength="16" placeholder="Your name" value="${esc(name)}">
    <button id="mk">Start a new room</button><button id="solo" class="alt">Play solo with bots</button></div>
    <div class="card"><input id="code" maxlength="4" placeholder="Room code" value="${esc(q.get("room") || "")}" style="text-transform:uppercase">
    <button id="jn" class="alt">Join room</button></div>`;
    document.getElementById("mk").onclick = () => join(true);
    document.getElementById("solo").onclick = () => join(true, true);
    document.getElementById("jn").onclick = () => join(false);
    return;
  }
  const host = S.host === S.you;
  const pills = S.players.map((p) => `<span class="pill ${p.online ? "" : "off"} ${S.phase === "lobby" && p.wished ? "ok" : ""}">${p.bot ? "🤖 " : ""}${esc(p.name)}${S.phase === "lobby" && p.wished ? " ✓" : ""}</span>`).join("");
  let body = "";
  if (S.phase === "lobby") {
    const n = S.players.filter((p) => p.wished).length;
    body = `<div class="card"><p class="sub">Share this code so friends can join from their own phones, or add bot players to fill the room. Bots are marked 🤖.</p><div class="code">${S.code}</div><div class="players">${pills}</div></div>
    <div class="card"><h2>Your secret wish</h2><input id="w" maxlength="140" placeholder="e.g. A year of free pancakes" value="${esc(S.myWish || "")}"><button id="sw">${S.myWish ? "Update wish" : "Lock it in"}</button></div>
    <div class="card">${n} of ${S.players.length} wishes in. ${host ? `<br><button id="ab" class="alt" ${S.players.length >= 12 ? "disabled" : ""}>+ Add a bot player</button><button id="st" ${n < 3 ? "disabled" : ""}>Start game (needs 3 wishes)</button>` : "Waiting for the host to start."}</div>`;
  } else if (S.phase === "guessing" || S.phase === "reveal") {
    const rev = S.phase === "reveal";
    let opts = "";
    if (!S.isAuthor && !rev && !S.guessed) opts = S.players.filter((p) => p.id !== S.you).map((p) => `<button class="guess" data-id="${p.id}">${esc(p.name)}</button>`).join("");
    if (rev) opts = S.players.map((p) => {
      const r = S.results.find((x) => x.id === p.id);
      const cls = p.id === S.author ? "right" : r && !r.right ? "wrong" : "";
      const note = p.id === S.author ? "wrote it" : r ? "guessed " + esc(nameOf(r.picked)) + (r.right ? " ✓" : " ✗") : "";
      return `<div class="guess ${cls} card" style="margin:6px 0;padding:10px">${esc(p.name)} <small>${note}${S.gained[p.id] ? " +" + S.gained[p.id] : ""}</small></div>`;
    }).join("");
    const status = rev ? `<h2>It was ${esc(nameOf(S.author))}!</h2>` : S.isAuthor ? "<p>This one is yours. Keep a straight face.</p>" : S.guessed ? `<p>Locked in. ${S.guessCount} of ${S.needed} guessed.</p>` : "<p>Who wrote this?</p>";
    body = `<p class="sub">Wish ${S.round} of ${S.total}</p><div class="card wish">“${esc(S.wish)}”</div>${status}${opts}
    ${host && !rev ? `<button id="rv" class="alt">Reveal now</button>` : ""}${host && rev ? `<button id="nx">${S.round >= S.total ? "Final scores" : "Next wish"}</button>` : ""}`;
  } else {
    const sc = [...S.players].sort((a, b) => b.score - a.score);
    body = `<h2 style="text-align:center">🏆 ${esc(sc[0].name)} wins</h2><div class="card"><table>${sc.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.score}</td></tr>`).join("")}</table></div>${host ? `<button id="ag">Play again</button>` : ""}`;
  }
  if (S.phase !== "lobby" && S.phase !== "done") body += `<div class="card"><div class="players">${S.players.map((p) => `<span class="pill">${esc(p.name)}: ${p.score}</span>`).join("")}</div></div>`;
  app.innerHTML = `<h1>🎁 Who Wished That?</h1>${e}${body}`;
  const on = (id, f) => { const x = document.getElementById(id); if (x) x.onclick = f; };
  on("sw", () => go({ type: "wish", text: document.getElementById("w").value }));
  on("st", () => go({ type: "start" })); on("ab", () => go({ type: "addbot" })); on("rv", () => go({ type: "reveal" }));
  on("nx", () => go({ type: "next" })); on("ag", () => go({ type: "again" }));
  document.querySelectorAll(".guess[data-id]").forEach((b) => (b.onclick = () => go({ type: "guess", target: b.dataset.id })));
}
render();
