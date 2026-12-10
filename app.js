"use strict";
// Anti-clickjacking (o GitHub Pages não permite cabeçalho X-Frame-Options): se a página for embutida em outro site, some.
if (window.top !== window.self) { document.documentElement.replaceChildren(); throw new Error("embutida"); }

// Chave PÚBLICA (anon): sozinha não enxerga nada; quem manda é o login + as regras do banco.
const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SESSAO_MS = 30 * 60 * 1000;           // sem mexer por 30 min: pede login de novo
const STALE_MIN = 25;                       // o player avisa a cada 15 min
const acessos = {};
let state = [], excecoes = [], dirty = {}, editandoExc = null, timer = null, hist = [], histErro = "", sel = null, filtroTxt = "", filtroSt = "";

/* ---------- utilidades ---------- */
function agoraSP() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return { data: g("year") + "-" + g("month") + "-" + g("day"), dia: g("weekday"), min: Number(g("hour")) * 60 + Number(g("minute")) };
}
const minDe = v => { const m = /^(\d{2}):(\d{2})/.exec(v || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hhmm = v => (v || "").slice(0, 5);
const dataBR = iso => iso ? iso.split("-").reverse().join("/") : "";
const parOk = (a, b) => (!a && !b) || (a && b && a < b);
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2600); }
const erroTxt = e => (e && e.message) ? e.message : "Erro inesperado.";

// ultima_atualizacao é gravada pelo PC da loja em horário de Brasília, sem fuso (ex.: 2026-12-04T09:00:54.456976).
// O navegador lê como horário do próprio aparelho; corrigimos a diferença para Brasília (UTC-3 = 180 min).
function idadeMinutos(u) {
  const s = String(u.ultima_atualizacao || "").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
  const t = Date.parse(s);
  if (isNaN(t)) return null;
  return Math.max(0, Math.round((Date.now() - t - (180 - new Date().getTimezoneOffset()) * 60000) / 60000));
}
function idadeTxt(u) {
  const m = idadeMinutos(u);
  if (m == null) return "";
  if (m < 1) return "agora mesmo"; if (m < 60) return "há " + m + " min"; if (m < 1440) return "há " + Math.round(m / 60) + " h";
  return "há " + Math.round(m / 1440) + " d";
}

/* ---------- regra: exceção vigente > horário normal ---------- */
function horarioDeHoje(u, hoje) {
  const dia = hoje.dia, cand = [];
  for (const x of excecoes) {
    if (!x.ativo || !(x.data_inicio <= hoje.data && hoje.data <= x.data_fim)) continue;
    if (x.unidades && x.unidades.length && x.unidades.indexOf(u.unidade) < 0) continue;
    let ab = x.horario_abertura || "", fe = x.horario_fechamento || "";
    if (dia === "Sat" && x.horario_abertura_sabado && x.horario_fechamento_sabado) { ab = x.horario_abertura_sabado; fe = x.horario_fechamento_sabado; }
    if (dia === "Sun" && x.horario_abertura_domingo && x.horario_fechamento_domingo) { ab = x.horario_abertura_domingo; fe = x.horario_fechamento_domingo; }
    cand.push({ nome: x.nome, dur: (Date.parse(x.data_fim) - Date.parse(x.data_inicio)) / 864e5, id: x.id, ab, fe });
  }
  cand.sort((a, b) => a.dur - b.dur || b.id - a.id);
  if (cand[0]) return { origem: cand[0].nome, ab: cand[0].ab, fe: cand[0].fe, excecao: true };
  if (dia === "Sun") return { origem: "normal", ab: u.horario_abertura_domingo, fe: u.horario_fechamento_domingo };
  if (dia === "Sat") return { origem: "normal", ab: u.horario_abertura_sabado, fe: u.horario_fechamento_sabado };   // sábado só toca se estiver preenchido
  return { origem: "normal", ab: u.horario_abertura, fe: u.horario_fechamento };
}

/* ---------- estados (como no painel antigo) ---------- */
function unitState(u, hoje) {
  if (String(u.ativo).toUpperCase() !== "SIM") return "desativada";
  if (!u.ultimo_status || !u.ultima_atualizacao) return "nunca_instalada";
  if (/^ERRO_/.test(u.ultimo_status)) return "com_problema";
  if (u.ultimo_status === "OFFLINE") return "fora_horario";
  const m = idadeMinutos(u);
  if (m != null && m > STALE_MIN) {
    if (m > 1440) return "sem_resposta";
    const h = horarioDeHoje(u, hoje), ab = minDe(h.ab), fe = minDe(h.fe);
    return (ab != null && fe != null && hoje.min >= ab && hoje.min < fe) ? "sem_resposta" : "fora_horario";
  }
  return "no_ar";
}
const PILL = {
  desativada: ["off", "Desativada"], nunca_instalada: ["off", "Não instalado"], fora_horario: ["off", "Fora do horário"],
  sem_resposta: ["err", "Sem resposta"], com_problema: ["err", "Com problema"], no_ar: ["on", "No ar"],
};
function pill(s) {
  const [cls, txt] = PILL[s];
  return '<span class="pill ' + cls + '">' + (s === "no_ar" ? '<span class="wave"><i></i><i></i><i></i><i></i></span>' : "") + txt + "</span>";
}
function subtitulo(u, s) {
  if (s === "nunca_instalada") return "Ainda sem sinal dessa loja";
  const quando = idadeTxt(u);
  return "Seg–Sex " + (hhmm(u.horario_abertura) || "--:--") + "–" + (hhmm(u.horario_fechamento) || "--:--") + (quando ? " · visto " + quando : "");
}

/* ---------- carregar ---------- */
async function carregar() {
  const [a, b] = await Promise.all([
    sb.from("unidades").select("unidade,nome_exibicao,ordem,ativo,horario_abertura,horario_fechamento,horario_abertura_sabado,horario_fechamento_sabado,horario_abertura_domingo,horario_fechamento_domingo,ultimo_status,ultima_atualizacao").order("ordem"),
    sb.from("radio_excecoes").select("*").order("data_inicio", { ascending: false })]);
  if (a.error || b.error) throw (a.error || b.error);
  state = a.data; excecoes = b.data;
}
const algoPendente = () => Object.values(dirty).some(Boolean) || $("dlg-exc").open;
function desenhar() { const hoje = agoraSP(); resumo(hoje); cards(hoje); listaExc(hoje); }

function resumo(hoje) {
  const c = {}, esperando = [];
  state.forEach(u => { const s = unitState(u, hoje); c[s] = (c[s] || 0) + 1; if (s === "nunca_instalada") esperando.push(u.nome_exibicao || u.unidade); });
  const kpi = (cls, label, n, sub, f) => '<button type="button" class="kpi ' + cls + (f && filtroSt === f ? " ativo" : "") + '" data-filtro="' + f + '" aria-pressed="' + (!!f && filtroSt === f) + '"><span class="k-label">' + label + '</span><span class="k-num">' + String(n).padStart(2, "0") + '</span><span class="k-sub">' + esc(sub) + "</span></button>";
  const prob = (c.com_problema || 0) + (c.sem_resposta || 0);
  $("summary-strip").innerHTML =
    kpi("", "Unidades cadastradas", state.length, "Rede de lojas", "") +
    kpi("on", "Em transmissão", c.no_ar || 0, "Operação ativa", "no_ar") +
    kpi("off", "Com problemas", prob, prob ? "Verifique as lojas em vermelho" : "Nenhum problema", "problema") +
    kpi("wait", "Aguardando instalação", esperando.length, esperando.join(", "), "aguardando");
}

/* ---------- unidades: lista à esquerda, painel de detalhe à direita ---------- */
function linhaHorario(rotulo, nomeAb, nomeFe, valAb, valFe, off) {
  const inp = (n, v) => '<input type="time" class="mono" data-field="' + n + '" value="' + esc(hhmm(v)) + '"' + (off ? " disabled" : "") + " />";
  return '<div class="sched-row"><span>' + rotulo + "</span>" + inp(nomeAb, valAb) + inp(nomeFe, valFe) + "</div>";
}
const txtDia = (ab, fe) => (ab && fe) ? hhmm(ab) + " – " + hhmm(fe) : "—";
const grupoSt = s => s === "no_ar" ? "no_ar" : s === "nunca_instalada" ? "aguardando" : (s === "com_problema" || s === "sem_resposta") ? "problema" : "fora";
function linhaLista(u, hoje) {
  const off = String(u.ativo).toUpperCase() !== "SIM", s = unitState(u, hoje), h = horarioDeHoje(u, hoje);
  const sab = txtDia(u.horario_abertura_sabado, u.horario_fechamento_sabado);
  const visto = s === "nunca_instalada" ? "Sem comunicação" : (idadeTxt(u) ? "Último sinal " + idadeTxt(u) : "");
  const fechadoHoje = minDe(h.ab) == null || minDe(h.fe) == null;
  return '<button type="button" class="row' + (u.unidade === sel ? " sel" : "") + (off ? " off" : "") + '" data-unit="' + esc(u.unidade) + '">' +
    '<div><div class="r-name">' + esc(u.nome_exibicao || u.unidade) + '</div></div>' +
    '<div class="r-sched"><span>Seg–Sex: ' + txtDia(u.horario_abertura, u.horario_fechamento) + "</span><span>Sáb: " + sab + "</span><span>Dom: " + txtDia(u.horario_abertura_domingo, u.horario_fechamento_domingo) + "</span></div>" +
    '<div class="r-hoje"><span class="lbl">Hoje</span><span>' + (fechadoHoje ? "Rádio desligada" : hhmm(h.ab) + " às " + hhmm(h.fe)) + "</span>" + (h.excecao ? '<span class="tag">Exceção: ' + esc(h.origem) + "</span>" : "") + "</div>" +
    '<div class="r-stat">' + pill(s) + '<span class="r-seen">' + esc(visto) + "</span></div>" +
    '<span class="chev" aria-hidden="true">›</span></button>';
}
const mq = window.matchMedia("(max-width: 900px)"), celular = () => mq.matches;
let colapsado = mq.matches;   // no celular começa tudo fechado, para ver a lista inteira
function listaUn(hoje) {
  const q = filtroTxt.trim().toLowerCase();
  const itens = state.filter(u => (!q || String(u.nome_exibicao || u.unidade).toLowerCase().indexOf(q) >= 0) && (!filtroSt || grupoSt(unitState(u, hoje)) === filtroSt));
  // no celular o painel abre logo abaixo da loja tocada (dentro da lista); no computador fica ao lado
  $("lista-un").innerHTML = itens.length ? itens.map(u => linhaLista(u, hoje) + (celular() && !colapsado && u.unidade === sel ? '<div class="panel-inline">' + painel(u, hoje) + "</div>" : "")).join("") : '<div class="lc-vazio">Nenhuma unidade com esse filtro.</div>';
  const pi = $("lista-un").querySelector(".panel"); if (pi) ligarCartao(pi);
}
function itemExc(x, hoje) {
  const vale = x.ativo && x.data_inicio <= hoje.data && hoje.data <= x.data_fim;
  const fechada = !x.horario_abertura || !x.horario_fechamento;
  const periodo = x.data_inicio === x.data_fim ? dataBR(x.data_inicio) : dataBR(x.data_inicio) + " a " + dataBR(x.data_fim);
  const horas = fechada ? "Rádio desligada no período" : "seg–sex " + hhmm(x.horario_abertura) + " às " + hhmm(x.horario_fechamento) + diaTxt("sáb", x.horario_abertura_sabado, x.horario_fechamento_sabado) + diaTxt("dom", x.horario_abertura_domingo, x.horario_fechamento_domingo);
  return '<div class="exc-item' + (vale ? " vale" : "") + '"><b>' + esc(x.nome) + "</b><span>" + esc(periodo) + " · " + esc(lojasTxt(x)) + "</span><span>" + esc(horas) + "</span></div>";
}
function painelMeta(u) {
  return '<div class="panel-meta"><span>Último status: ' + esc(u.ultimo_status || "sem registro") + "</span><span>" + esc(idadeTxt(u) ? "visto " + idadeTxt(u) : "") + "</span></div>";
}
function secaoAcesso(u) {
  const a = acessos[u.unidade], v = a || {}, ph = a ? "" : "Carregando...";
  return '<div class="acesso" data-acesso-box="' + esc(u.unidade) + '">' +
    '<div class="field"><label>Endereço da plataforma</label><input type="text" class="mono" data-acesso="plataforma_url" value="' + esc(v.plataforma_url || "") + '" placeholder="' + (a ? "https://play.musique.app (em branco = padrão)" : ph) + '" autocomplete="off" spellcheck="false"' + (a ? "" : " disabled") + " /></div>" +
    '<div class="field"><label>Usuário</label><input type="text" data-acesso="usuario_musique" value="' + esc(v.usuario_musique || "") + '" placeholder="' + ph + '" autocomplete="off" spellcheck="false"' + (a ? "" : " disabled") + " /></div>" +
    '<div class="field"><label>Senha</label><div class="senha-box"><input type="password" data-acesso="senha_musique" value="' + esc(v.senha_musique || "") + '" placeholder="' + ph + '" autocomplete="new-password" spellcheck="false"' + (a ? "" : " disabled") + ' /><button type="button" class="btn" data-mostrar="1">Mostrar</button></div></div>' +
    '<div class="acesso-acoes"><span class="acesso-msg" data-acesso-msg></span><button type="button" class="btn" data-acao-acesso="1"' + (a ? "" : " disabled") + ">Salvar acesso</button></div></div>";
}
async function carregarAcesso(unidade) {
  const { data, error } = await sb.rpc("radio_acesso_ler", { p_unidade: unidade });
  const caixas = document.querySelectorAll('[data-acesso-box="' + CSS.escape(unidade) + '"]');
  if (error || !data) {
    const msg = /does not exist|schema cache|Could not find/i.test((error && error.message) || "") ? "Ainda não ativado no banco (falta rodar radio_acesso_unidade.sql)." : "Não consegui carregar o acesso" + (error ? ": " + erroTxt(error) : ".");
    caixas.forEach(c => { const m = c.querySelector("[data-acesso-msg]"); if (m) m.textContent = msg; c.querySelectorAll("input").forEach(i => { i.placeholder = "—"; }); });
    return;
  }
  acessos[unidade] = data;
  caixas.forEach(c => {
    if (dirty["acesso:" + unidade]) return;      // não apaga o que está sendo digitado
    c.querySelectorAll("input[data-acesso]").forEach(i => { i.value = data[i.dataset.acesso] || ""; i.disabled = false; });
    c.querySelector("[data-acao-acesso]").disabled = false;
    const mb = c.querySelector("input[data-acesso=plataforma_url]"); if (mb) mb.placeholder = "https://play.musique.app (em branco = padrão)";
  });
}
async function salvarAcesso(box, unidade) {
  const v = {}; box.querySelectorAll("input[data-acesso]").forEach(i => { v[i.dataset.acesso] = i.value; });
  v.plataforma_url = (v.plataforma_url || "").trim(); v.usuario_musique = (v.usuario_musique || "").trim();
  if (v.plataforma_url && !/^https:\/\/\S+$/i.test(v.plataforma_url)) return toast("Endereço da plataforma: precisa começar com https:// (ou deixe em branco para usar o padrão).");
  if (!v.usuario_musique || !v.senha_musique) return toast("Acesso da rádio: usuário e senha não podem ficar vazios.");
  const btn = box.querySelector("[data-acao-acesso]"); btn.disabled = true; btn.textContent = "Salvando...";
  const { data, error } = await sb.rpc("radio_acesso_gravar", { p_unidade: unidade, p_url: v.plataforma_url, p_usuario: v.usuario_musique, p_senha: v.senha_musique });
  btn.disabled = false; btn.textContent = "Salvar acesso";
  if (error || !data) return toast("Erro ao salvar o acesso" + (error ? ": " + erroTxt(error) : "."));
  acessos[unidade] = { plataforma_url: v.plataforma_url, usuario_musique: v.usuario_musique, senha_musique: v.senha_musique };
  dirty["acesso:" + unidade] = false;
  toast("Acesso salvo. A loja reabre a rádio com os dados novos em até 1 minuto.");
}
function painel(u, hoje) {
  const off = String(u.ativo).toUpperCase() !== "SIM", s = unitState(u, hoje), h = horarioDeHoje(u, hoje);
  const fechadoHoje = minDe(h.ab) == null || minDe(h.fe) == null;
  return '<div class="panel' + (off ? " disabled" : "") + '" data-card="' + esc(u.unidade) + '">' +
    '<div class="panel-head"><div><div class="card-title">' + esc(u.nome_exibicao || u.unidade) + '</div><div class="card-sub">' + esc(subtitulo(u, s)) + "</div></div>" + pill(s) + "</div>" +
    '<div class="card-today">' + (fechadoHoje ? "Hoje: rádio desligada" : "Hoje: " + hhmm(h.ab) + " às " + hhmm(h.fe)) + (h.excecao ? ' <span class="tag">Exceção: ' + esc(h.origem) + "</span>" : "") + "</div>" +
    '<div class="toggle-row panel-toggle"><div><div class="t-title">Transmissão habilitada</div><div class="hint">Permitir reprodução automática da rádio</div></div>' +
      '<label class="switch"><input type="checkbox" data-field="ativo"' + (off ? "" : " checked") + ' /><span class="track"></span><span class="knob"></span></label></div>' +
    '<h4 class="sec">Acesso da rádio</h4>' + secaoAcesso(u) +
    '<h4 class="sec">Programação regular</h4>' +
    linhaHorario("Segunda a sexta", "horario_abertura", "horario_fechamento", u.horario_abertura, u.horario_fechamento, off) +
    linhaHorario("Sábado", "horario_abertura_sabado", "horario_fechamento_sabado", u.horario_abertura_sabado, u.horario_fechamento_sabado, off) +
    linhaHorario("Domingo", "horario_abertura_domingo", "horario_fechamento_domingo", u.horario_abertura_domingo, u.horario_fechamento_domingo, off) +
    painelMeta(u) +
    '<div class="info-box">As alterações poderão levar até 10 minutos para serem sincronizadas com a unidade.</div>' +
    '<div class="panel-actions"><button class="btn" type="button" data-act="cancelar">Cancelar</button><button class="save-btn" type="button">Salvar alterações</button></div></div>';
}
function cards(hoje) {
  $("empty-state").classList.toggle("hidden", state.length > 0);
  if (!state.find(u => u.unidade === sel)) sel = state.length ? state[0].unidade : null;
  listaUn(hoje);
  const u = state.find(x => x.unidade === sel);
  $("detalhe-un").innerHTML = u && !celular() ? painel(u, hoje) : "";
  const p = $("detalhe-un").querySelector(".panel"); if (p) ligarCartao(p);
}
$("busca-un").addEventListener("input", ev => { filtroTxt = ev.target.value; listaUn(agoraSP()); });
function aplicarFiltro(v) { filtroSt = v; $("filtro-un").value = v; const h = agoraSP(); resumo(h); listaUn(h); }
$("filtro-un").addEventListener("change", ev => aplicarFiltro(ev.target.value));
$("summary-strip").addEventListener("click", ev => {
  const k = ev.target.closest(".kpi"); if (!k) return;
  const f = k.dataset.filtro; aplicarFiltro(f && f === filtroSt ? "" : f);   // clicar de novo no mesmo indicador tira o filtro
  const l = $("lista-un"); if (celular() && l) l.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("lista-un").addEventListener("click", ev => {
  const r = ev.target.closest(".row"); if (!r) return;
  const mesma = r.dataset.unit === sel;
  if (mesma && !celular()) return;
  if (dirty[sel] && !confirm("Descartar as alterações não salvas desta unidade?")) return;
  dirty[sel] = false;
  if (celular()) colapsado = mesma ? !colapsado : false;   // tocar de novo na mesma loja fecha o painel
  sel = r.dataset.unit; desenhar();
  if (celular()) { const nova = $("lista-un").querySelector('.row[data-unit="' + CSS.escape(sel) + '"]'); if (nova) nova.scrollIntoView({ behavior: "smooth", block: "start" }); }
});
mq.addEventListener("change", () => { if (!algoPendente()) desenhar(); });
function marcar(unidade, sujo) {
  dirty[unidade] = sujo;
  const card = document.querySelector('[data-card="' + CSS.escape(unidade) + '"]');
  if (!card) return;
  const b = card.querySelector(".save-btn");
  b.classList.toggle("show", sujo);
  if (sujo) { b.classList.remove("saved"); b.textContent = "Salvar alterações"; }
}
function ligarCartao(card) {
  const unidade = card.dataset.card, u = state.find(x => x.unidade === unidade);
  card.querySelector('[data-act="cancelar"]').addEventListener("click", () => { dirty[unidade] = false; desenhar(); });
  card.querySelectorAll("input[data-field]").forEach(i => {
    i.addEventListener("input", () => marcar(unidade, true));
    i.addEventListener("change", () => {
      if (i.type === "checkbox") {
        card.classList.toggle("disabled", !i.checked);
        card.querySelectorAll("input[type=time]").forEach(t => t.disabled = !i.checked);
        marcar(unidade, true);
      }
    });
  });
  const box = card.querySelector("[data-acesso-box]");
  if (box) {
    box.querySelectorAll("input[data-acesso]").forEach(i => i.addEventListener("input", () => { dirty["acesso:" + unidade] = true; }));
    const mb = box.querySelector("[data-mostrar]");
    mb.addEventListener("click", () => { const s = box.querySelector("input[data-acesso=senha_musique]"), ver = s.type === "password"; s.type = ver ? "text" : "password"; mb.textContent = ver ? "Esconder" : "Mostrar"; });
    box.querySelector("[data-acao-acesso]").addEventListener("click", () => salvarAcesso(box, unidade));
    if (!acessos[unidade]) carregarAcesso(unidade);
  }
  card.querySelector(".save-btn").addEventListener("click", () => salvarCartao(card, u));
}
async function salvarCartao(card, u) {
  const btn = card.querySelector(".save-btn"), v = {};
  card.querySelectorAll("input[data-field]").forEach(i => { v[i.dataset.field] = i.type === "checkbox" ? (i.checked ? "SIM" : "NAO") : i.value; });
  if (v.ativo === "SIM") {
    if (!v.horario_abertura || !v.horario_fechamento || v.horario_abertura >= v.horario_fechamento) return toast("Seg–sex: informe abertura e fechamento (abertura antes do fechamento).");
    if (!parOk(v.horario_abertura_sabado, v.horario_fechamento_sabado) || !parOk(v.horario_abertura_domingo, v.horario_fechamento_domingo)) return toast("Sábado e domingo: preencha abertura e fechamento juntos, com a abertura antes do fechamento.");
  }
  btn.textContent = "Salvando..."; btn.disabled = true;
  const { data, error } = await sb.from("unidades").update(v).eq("unidade", u.unidade).select("unidade");
  btn.disabled = false;
  if (error || !data || data.length !== 1) { btn.textContent = "Tentar de novo"; btn.classList.add("show"); return toast("Erro ao salvar " + (u.nome_exibicao || u.unidade) + (error ? ": " + erroTxt(error) : "")); }
  Object.assign(u, v); btn.textContent = "Salvo"; btn.classList.add("saved");
  toast((u.nome_exibicao || u.unidade) + ": alterações salvas. A loja recebe em até 10 min.");
  setTimeout(() => { marcar(u.unidade, false); desenhar(); }, 900);
}

/* ---------- exceções por período ---------- */
const diaTxt = (nome, ab, fe) => !ab ? "" : ab === "FECHADO" ? " · " + nome + " desligada" : " · " + nome + " " + hhmm(ab) + "–" + hhmm(fe);
function lojasTxt(x) { return x.unidades && x.unidades.length ? x.unidades.map(n => (state.find(u => u.unidade === n) || {}).nome_exibicao || n).join(", ") : "Todas as unidades"; }
function listaExc(hoje) {
  const L = $("exc-list");
  if (!excecoes.length) { L.innerHTML = '<div class="empty-state" style="grid-column:1/-1">Nenhuma exceção cadastrada. Vale sempre o horário normal.</div>'; return; }
  L.innerHTML = excecoes.map(x => {
    const vale = x.ativo && x.data_inicio <= hoje.data && hoje.data <= x.data_fim;
    const fechada = !x.horario_abertura || !x.horario_fechamento;
    const periodo = x.data_inicio === x.data_fim ? dataBR(x.data_inicio) : dataBR(x.data_inicio) + " a " + dataBR(x.data_fim);
    const st = !x.ativo ? '<span class="pill off">Desativada</span>' : vale ? '<span class="pill on">Valendo hoje</span>' : '<span class="pill warn">Agendada/encerrada</span>';
    const horas = fechada ? "Rádio desligada no período" : "seg–sex " + hhmm(x.horario_abertura) + " às " + hhmm(x.horario_fechamento) + diaTxt("sáb", x.horario_abertura_sabado, x.horario_fechamento_sabado) + diaTxt("dom", x.horario_abertura_domingo, x.horario_fechamento_domingo);
    return '<div class="card' + (vale ? " on-air" : "") + '" data-exc="' + x.id + '"><div class="card-head"><div class="card-title">' + esc(x.nome) + "</div>" + st + "</div>" +
      '<div class="exc-meta">' + esc(periodo) + " · " + esc(lojasTxt(x)) + '</div><div class="exc-hours">' + esc(horas) + "</div>" +
      '<div class="exc-actions"><button class="btn" data-act="editar" type="button">Editar</button><button class="btn" data-act="alternar" type="button">' + (x.ativo ? "Desativar" : "Ativar") + '</button><button class="btn danger" data-act="apagar" type="button">Apagar</button></div></div>';
  }).join("");
}
$("exc-list").addEventListener("click", ev => {
  const b = ev.target.closest("button[data-act]"); if (!b) return;
  const x = excecoes.find(e => String(e.id) === b.closest("[data-exc]").dataset.exc); if (!x) return;
  if (b.dataset.act === "editar") abrirExc(x); else if (b.dataset.act === "alternar") alternarExc(x); else apagarExc(x);
});
function abrirExc(x) {
  editandoExc = x || null; $("ex-titulo").textContent = x ? "Editar exceção" : "Nova exceção"; $("ex-msg").classList.add("hidden");
  const box = $("ex-lojas"); box.innerHTML = state.map(u => '<label class="ms-opt"><input type="checkbox" value="' + esc(u.unidade) + '"><span>' + esc(u.nome_exibicao || u.unidade) + "</span></label>").join("");
  const sel = x && x.unidades ? x.unidades : [];
  $("ex-todas").checked = !sel.length;
  box.querySelectorAll("input").forEach(i => i.checked = sel.indexOf(i.value) >= 0);
  msAbrir(false); msAtualizar();
  $("ex-nome").value = x ? x.nome : ""; $("ex-ini").value = x ? x.data_inicio : ""; $("ex-fim").value = x ? x.data_fim : "";
  const fechada = x ? (!x.horario_abertura || !x.horario_fechamento) : false;
  $("ex-fechada").checked = fechada; $("ex-horarios").classList.toggle("hidden", fechada);
  const val = k => x && x[k] && x[k] !== "FECHADO" ? hhmm(x[k]) : "";
  $("ex-ab").value = val("horario_abertura"); $("ex-fe").value = val("horario_fechamento");
  $("ex-abs").value = val("horario_abertura_sabado"); $("ex-fes").value = val("horario_fechamento_sabado");
  $("ex-abd").value = val("horario_abertura_domingo"); $("ex-fed").value = val("horario_fechamento_domingo");
  $("ex-sab-off").checked = !!x && x.horario_abertura_sabado === "FECHADO"; $("ex-dom-off").checked = !!x && x.horario_abertura_domingo === "FECHADO";
  $("ex-ativa").checked = x ? !!x.ativo : true;
  $("dlg-exc").showModal();
}
/* lista de unidades (dropdown com caixas) */
const msLojas = () => [...$("ex-lojas").querySelectorAll("input")];
function msAbrir(abrir) { $("ms-menu").classList.toggle("hidden", !abrir); $("ms-btn").setAttribute("aria-expanded", abrir ? "true" : "false"); }
function msAtualizar() {
  const todas = $("ex-todas").checked, ls = msLojas();
  ls.forEach(i => { if (todas) i.checked = true; i.disabled = todas; });
  const marc = ls.filter(i => i.checked), nome = i => i.parentElement.textContent.trim();
  $("ms-resumo").textContent = todas ? "Todas as unidades" : !marc.length ? "Selecione as unidades" : marc.length <= 2 ? marc.map(nome).join(", ") : marc.length + " unidades";
}
$("ms-btn").addEventListener("click", () => msAbrir($("ms-menu").classList.contains("hidden")));
$("ex-todas").addEventListener("change", () => { if (!$("ex-todas").checked) msLojas().forEach(i => { i.checked = false; i.disabled = false; }); msAtualizar(); });
$("ex-lojas").addEventListener("change", () => { const ls = msLojas(); if (ls.length && ls.every(i => i.checked)) $("ex-todas").checked = true; msAtualizar(); });
$("ex-fechada").addEventListener("change", () => $("ex-horarios").classList.toggle("hidden", $("ex-fechada").checked));
$("btn-nova-exc").addEventListener("click", () => abrirExc(null));
$("ex-cancelar").addEventListener("click", () => $("dlg-exc").close());
$("form-exc").addEventListener("submit", async ev => {
  ev.preventDefault();
  const bad = m => { $("ex-msg").textContent = m; $("ex-msg").classList.remove("hidden"); };
  const lojas = $("ex-todas").checked ? [] : [...$("ex-lojas").querySelectorAll("input:checked")].map(i => i.value);
  if (!$("ex-todas").checked && !lojas.length) return bad('Marque ao menos uma unidade, ou escolha "Todas as unidades".');
  if ($("ex-fim").value < $("ex-ini").value) return bad("A data final não pode ser antes da inicial.");
  const f = $("ex-fechada").checked;
  const v = { nome: $("ex-nome").value.trim(), data_inicio: $("ex-ini").value, data_fim: $("ex-fim").value, unidades: lojas, ativo: $("ex-ativa").checked,
    horario_abertura: f ? "" : $("ex-ab").value, horario_fechamento: f ? "" : $("ex-fe").value,
    horario_abertura_sabado: f ? "" : $("ex-abs").value, horario_fechamento_sabado: f ? "" : $("ex-fes").value,
    horario_abertura_domingo: f ? "" : $("ex-abd").value, horario_fechamento_domingo: f ? "" : $("ex-fed").value };
  if (!v.nome) return bad("Dê um nome à exceção.");
  if (!f && (!v.horario_abertura || !v.horario_fechamento || v.horario_abertura >= v.horario_fechamento)) return bad('Informe abertura e fechamento (a abertura deve ser antes do fechamento), ou marque "Rádio desligada no período".');
  if (!parOk(v.horario_abertura_sabado, v.horario_fechamento_sabado) || !parOk(v.horario_abertura_domingo, v.horario_fechamento_domingo)) return bad("Sábado e domingo: preencha abertura e fechamento juntos, com a abertura antes do fechamento.");
  if (!f && $("ex-sab-off").checked) { v.horario_abertura_sabado = "FECHADO"; v.horario_fechamento_sabado = "FECHADO"; }
  if (!f && $("ex-dom-off").checked) { v.horario_abertura_domingo = "FECHADO"; v.horario_fechamento_domingo = "FECHADO"; }
  $("ex-salvar").disabled = true;
  const q = editandoExc ? sb.from("radio_excecoes").update(v).eq("id", editandoExc.id) : sb.from("radio_excecoes").insert(v);
  const { error } = await q.select("id");
  $("ex-salvar").disabled = false;
  if (error) return bad(erroTxt(error));
  $("dlg-exc").close(); toast("Exceção salva."); await recarregar();
});
async function alternarExc(x) { const { error } = await sb.from("radio_excecoes").update({ ativo: !x.ativo }).eq("id", x.id); if (error) return toast(erroTxt(error)); toast(x.ativo ? "Exceção desativada." : "Exceção ativada."); recarregar(); }
async function apagarExc(x) { if (!confirm('Apagar a exceção "' + x.nome + '"? Isso não pode ser desfeito.')) return; const { error } = await sb.from("radio_excecoes").delete().eq("id", x.id); if (error) return toast(erroTxt(error)); toast("Exceção apagada."); recarregar(); }
async function recarregar() { try { await carregar(); desenhar(); } catch (e) { toast("Não consegui atualizar: " + erroTxt(e)); } }


/* ---------- histórico ---------- */
const HIS_TIPO = { status: "Status", horario: "Horário", ativacao: "Transmissão", excecao: "Exceção" };
function hisClasse(x) {
  if (x.tipo === "status") return /ERRO/.test(x.resumo) ? "err" : /HEARTBEAT_OK$/.test(x.resumo) ? "on" : "off";
  if (x.tipo === "ativacao") return /habilitada/.test(x.resumo) ? "on" : "off";
  if (x.tipo === "excecao") return "warn";
  return "off";
}
const hisHora = d => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(d);
const hisDia = d => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
function hisTituloDia(iso, hoje) {
  const ontem = hisDia(new Date(Date.now() - 864e5));
  return iso === hoje ? "Hoje" : iso === ontem ? "Ontem" : dataBR(iso);
}
function desenharHist() {
  const box = $("his-lista");
  if (histErro) { box.innerHTML = '<p class="lc-vazio">' + esc(histErro) + "</p>"; return; }
  const un = $("his-un").value, tp = $("his-tipo").value;
  const itens = hist.filter(x => (!un || x.unidade === un) && (!tp || x.tipo === tp));
  if (!itens.length) { box.innerHTML = '<p class="lc-vazio">Nenhum evento registrado' + (un || tp ? " com esse filtro" : " ainda") + ".</p>"; return; }
  const hoje = hisDia(new Date()); let dia = "", out = "";
  for (const x of itens) {
    const d = new Date(x.quando), di = hisDia(d);
    if (di !== dia) { dia = di; out += '<div class="his-dia">' + esc(hisTituloDia(di, hoje)) + "</div>"; }
    const nome = x.unidade ? ((state.find(u => u.unidade === x.unidade) || {}).nome_exibicao || x.unidade) : "Geral";
    out += '<div class="his-item"><span class="his-hora">' + hisHora(d) + '</span><div class="his-txt"><b>' + esc(nome) + "</b><span>" + esc(x.resumo) + (x.por ? " · por " + esc(x.por) : "") + '</span></div><span class="pill ' + hisClasse(x) + '">' + esc(HIS_TIPO[x.tipo] || x.tipo) + "</span></div>";
  }
  box.innerHTML = out;
}
async function carregarHist() {
  const sl = $("his-un");
  if (sl.options.length <= 1) state.forEach(u => sl.add(new Option(u.nome_exibicao || u.unidade, u.unidade)));
  const { data, error } = await sb.from("radio_historico").select("quando,unidade,tipo,resumo,por").order("quando", { ascending: false }).limit(300);
  if (error) { hist = []; histErro = /relation|does not exist|schema cache/i.test(error.message || "") ? "O histórico ainda não foi ativado no banco (falta rodar o arquivo radio_historico.sql no Supabase)." : "Não consegui carregar o histórico: " + erroTxt(error); }
  else { hist = data || []; histErro = ""; }
  desenharHist();
}
$("his-un").addEventListener("change", desenharHist); $("his-tipo").addEventListener("change", desenharHist);

/* ---------- abas ---------- */
function aba(qual) {
  $("view-un").classList.toggle("hidden", qual !== "un"); $("view-exc").classList.toggle("hidden", qual !== "exc"); $("view-his").classList.toggle("hidden", qual !== "his");
  $("tab-un").classList.toggle("on", qual === "un"); $("tab-exc").classList.toggle("on", qual === "exc"); $("tab-his").classList.toggle("on", qual === "his");
  $("summary-strip").classList.toggle("hidden", qual !== "un");
  if (qual === "his") carregarHist();
}
$("tab-un").addEventListener("click", () => aba("un")); $("tab-exc").addEventListener("click", () => aba("exc")); $("tab-his").addEventListener("click", () => aba("his"));

/* ---------- entrada, sessão e bloqueio por IP ---------- */
function mostrarGate(erro) {
  const g = $("gate"); g.classList.remove("hidden", "gate-hide"); g.style.display = "";
  $("gate-login").classList.remove("hidden"); $("gate-blocked").classList.add("hidden");
  $("gate-error").textContent = erro || "";
}
function mostrarBloqueio(msg) {
  const g = $("gate"); g.classList.remove("hidden"); g.classList.remove("gate-hide"); g.style.display = "";
  $("gate-login").classList.add("hidden"); $("gate-blocked").classList.remove("hidden");
  $("gate-blocked").querySelector("p").textContent = msg || "Acesso restrito à rede da empresa.";
}
// Endereço de acesso: com BLOQUEAR_OUTROS_HOSTS ligado, só o domínio oficial (e localhost) mostra o login.
function hostPermitido() {
  const c = window.APP_CONFIG;
  return !c.BLOQUEAR_OUTROS_HOSTS || (c.HOSTS_PERMITIDOS || []).indexOf(location.hostname) >= 0;
}
function esconderGate() { const g = $("gate"); g.classList.add("gate-hide"); setTimeout(() => { g.classList.add("hidden"); g.style.display = "none"; }, 350); }

async function boot() {
  $("logout-btn").classList.remove("hidden"); $("tabs").classList.remove("hidden"); $("summary-strip").classList.remove("hidden");
  $("view-un").classList.remove("hidden");
  try { await carregar(); } catch (e) {
    let dica = "";
    try { const r = await sb.rpc("radio_meu_ip"); if (r.data && r.data.ip) dica = " Seu IP atual: " + r.data.ip + "."; } catch (_) {}
    await sb.auth.signOut(); localStorage.removeItem("radioLoginEm"); localStorage.removeItem("radioAtivoEm");
    $("logout-btn").classList.add("hidden"); $("tabs").classList.add("hidden"); $("summary-strip").classList.add("hidden"); $("view-un").classList.add("hidden");
    mostrarGate("Sem permissão para este painel (ou falha de conexão)." + dica);
    return;
  }
  desenhar(); aba("un"); document.body.classList.add("app-visible");
  clearInterval(timer);
  timer = setInterval(async () => {
    if (sessaoExpirada()) return sair();
    if (algoPendente()) return;     // não apaga o que você está digitando
    try { await carregar(); desenhar(); } catch (_) {}
  }, 60000);
}
function sessaoExpirada() { const t = Number(localStorage.getItem("radioAtivoEm") || localStorage.getItem("radioLoginEm") || 0); return !t || Date.now() - t > SESSAO_MS; }
let _ult = 0;
function marcarAtivo() { const n = Date.now(); if (n - _ult > 15000) { _ult = n; localStorage.setItem("radioAtivoEm", String(n)); } }
["click", "keydown", "touchstart", "scroll", "mousemove"].forEach(ev => document.addEventListener(ev, marcarAtivo, { passive: true }));
async function sair() { await sb.auth.signOut(); localStorage.removeItem("radioLoginEm"); localStorage.removeItem("radioAtivoEm"); location.reload(); }
$("logout-btn").addEventListener("click", sair);
document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("view-un").classList.contains("hidden") && !algoPendente()) recarregar(); });

$("form-login").addEventListener("submit", async ev => {
  ev.preventDefault();
  const btn = $("gate-btn"), err = $("gate-error"); err.textContent = ""; btn.disabled = true; btn.textContent = "Entrando...";
  const { error } = await sb.auth.signInWithPassword({ email: $("gate-email").value.trim(), password: $("gate-password").value });
  btn.disabled = false; btn.textContent = "Entrar"; $("gate-password").value = "";
  if (error) { err.textContent = "E-mail ou senha incorretos."; return; }
  localStorage.setItem("radioLoginEm", String(Date.now())); localStorage.setItem("radioAtivoEm", String(Date.now()));
  esconderGate();
  const eq = $("eq-transition");
  setTimeout(() => eq.classList.add("active"), 200);
  setTimeout(() => { eq.classList.remove("active"); boot(); }, 900);
});
$("btn-nova-exc").setAttribute("type", "button");

// Antes de mostrar qualquer coisa, pergunta ao banco se o IP de quem abriu é permitido. Se não for, só avisa (sem formulário de login).
async function iniciar() {
  if (!hostPermitido()) return mostrarBloqueio("Use o endereço oficial: https://" + (window.APP_CONFIG.HOST_OFICIAL || ""));
  try {
    const r = await Promise.race([sb.rpc("radio_ip_permitido"), new Promise(res => setTimeout(() => res({ data: true }), 4000))]);
    if (!r.error && r.data === false) return mostrarBloqueio();
  } catch (_) { /* sem resposta: segue; o banco continua barrando os dados */ }
  let respondeu = false;
  sb.auth.getSession().then(({ data }) => {
    respondeu = true;
    if (data.session && !sessaoExpirada()) { $("gate").classList.add("hidden"); boot(); }
    else if (data.session) sair(); else mostrarGate();
  }).catch(() => { respondeu = true; mostrarGate(); });
  setTimeout(() => { if (!respondeu) mostrarGate(); }, 3000);   // nunca deixa a tela em branco
}
iniciar();
