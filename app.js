"use strict";
// Anti-clickjacking (o GitHub Pages não permite cabeçalho X-Frame-Options): se a página for embutida em outro site, some.
if (window.top !== window.self) { document.documentElement.replaceChildren(); throw new Error("embutida"); }
// Chave PÚBLICA (anon): sozinha não enxerga nada; quem manda é o login + as regras do banco.
const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

const $ = id => document.getElementById(id);
const DIAS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
let unidades = [], excecoes = [], editandoLoja = null, editandoExc = null, timer = null;

/* ---------- utilidades ---------- */
function agoraSP() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return { data: g("year") + "-" + g("month") + "-" + g("day"), dia: g("weekday"), min: Number(g("hour")) * 60 + Number(g("minute")) };
}
const minDe = hhmm => { const m = /^(\d{2}):(\d{2})/.exec(hhmm || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hhmm = v => (v || "").slice(0, 5);
const dataBR = iso => iso ? iso.split("-").reverse().join("/") : "";
function el(tag, attrs, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
  for (const f of filhos.flat()) if (f != null) e.append(f.nodeType ? f : document.createTextNode(String(f)));
  return e;
}
function aviso(texto, tipo) { const m = $("msgGlobal"); m.textContent = texto; m.className = "msg " + (tipo || "ok"); if (tipo !== "err") setTimeout(() => m.classList.add("hidden"), 4000); }
const erroTxt = e => (e && e.message) ? e.message : "Erro inesperado.";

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
  if (dia === "Sat") return { origem: "normal", ab: u.horario_abertura_sabado || u.horario_abertura, fe: u.horario_fechamento_sabado || u.horario_fechamento };
  return { origem: "normal", ab: u.horario_abertura, fe: u.horario_fechamento };
}

function estadoDaRadio(u, h, hoje) {
  if (String(u.ativo).toUpperCase() !== "SIM") return { cls: "b-off", txt: "Desativada" };
  const st = String(u.ultimo_status || "");
  if (/^ERRO/i.test(st)) return { cls: "b-err", txt: "Com erro" };
  const ab = minDe(h.ab), fe = minDe(h.fe);
  const aberta = ab != null && fe != null && hoje.min >= ab && hoje.min < fe;
  const idadeMin = idadeMinutos(u);
  if (!aberta) return { cls: "b-off", txt: "Fora do horário" };
  if (idadeMin == null) return { cls: "b-warn", txt: "Sem sinal" };
  if (idadeMin > 40) return { cls: "b-err", txt: "Sem sinal há " + (idadeMin >= 120 ? Math.round(idadeMin / 60) + " h" : idadeMin + " min") };
  return { cls: "b-ok", txt: "No ar" };
}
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
  if (m == null) return "sem registro";
  if (m < 1) return "agora"; if (m < 60) return "há " + m + " min"; if (m < 1440) return "há " + Math.round(m / 60) + " h";
  return "há " + Math.round(m / 1440) + " d";
}

/* ---------- carregar e desenhar ---------- */
async function carregar() {
  const [a, b] = await Promise.all([
    sb.from("unidades").select("unidade,nome_exibicao,ordem,ativo,horario_abertura,horario_fechamento,horario_abertura_sabado,horario_fechamento_sabado,horario_abertura_domingo,horario_fechamento_domingo,ultimo_status,ultima_atualizacao").order("ordem"),
    sb.from("radio_excecoes").select("*").order("data_inicio", { ascending: false })]);
  if (a.error || b.error) throw (a.error || b.error);
  unidades = a.data; excecoes = b.data;
  desenhar();
}
function desenhar() {
  const hoje = agoraSP();
  const L = $("listaRadios"); L.replaceChildren();
  for (const u of unidades) {
    const h = horarioDeHoje(u, hoje), est = estadoDaRadio(u, h, hoje);
    const fechadoHoje = minDe(h.ab) == null || minDe(h.fe) == null;
    const txtHoje = fechadoHoje ? "Hoje: desligada" : "Hoje: " + hhmm(h.ab) + " às " + hhmm(h.fe);
    L.append(el("div", { class: "card" },
      el("div", { class: "row" }, el("div", {}, el("div", { class: "nome" }, u.nome_exibicao || u.unidade), el("div", { class: "mut" }, "Último sinal " + idadeTxt(u) + (u.ultimo_status ? " · " + u.ultimo_status : ""))), el("span", { class: "badge " + est.cls }, est.txt)),
      el("div", { class: "hoje" }, txtHoje, h.excecao ? el("span", { class: "badge b-warn", style: "margin-left:8px" }, "Exceção: " + h.origem) : null),
      el("div", { class: "acoes" }, el("button", { onclick: () => abrirHorario(u) }, "Horário normal"))));
  }
  $("atualizado").textContent = "Atualizado às " + new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  desenharExc(hoje);
}
const diaTxt = (nome, ab, fe) => !ab ? "" : ab === "FECHADO" ? " · " + nome + " desligada" : " · " + nome + " " + hhmm(ab) + "–" + hhmm(fe);
function lojasTxt(x) { return x.unidades && x.unidades.length ? x.unidades.map(n => (unidades.find(u => u.unidade === n) || {}).nome_exibicao || n).join(", ") : "Todas as lojas"; }
function desenharExc(hoje) {
  const L = $("listaExc"); L.replaceChildren();
  if (!excecoes.length) L.append(el("p", { class: "mut" }, "Nenhuma exceção cadastrada. Vale sempre o horário normal."));
  for (const x of excecoes) {
    const vale = x.ativo && x.data_inicio <= hoje.data && hoje.data <= x.data_fim;
    const fechada = !x.horario_abertura || !x.horario_fechamento;
    const periodo = x.data_inicio === x.data_fim ? dataBR(x.data_inicio) : dataBR(x.data_inicio) + " a " + dataBR(x.data_fim);
    L.append(el("div", { class: "card" },
      el("div", { class: "row" }, el("div", { class: "nome" }, x.nome), el("span", { class: "badge " + (!x.ativo ? "b-off" : vale ? "b-ok" : "b-warn") }, !x.ativo ? "Desativada" : vale ? "Valendo hoje" : "Agendada/encerrada")),
      el("div", { class: "mut" }, periodo + " · " + lojasTxt(x)),
      el("div", { class: "hoje" }, fechada ? "Rádio desligada no período" : "seg–sex " + hhmm(x.horario_abertura) + " às " + hhmm(x.horario_fechamento) + diaTxt("sáb", x.horario_abertura_sabado, x.horario_fechamento_sabado) + diaTxt("dom", x.horario_abertura_domingo, x.horario_fechamento_domingo)),
      el("div", { class: "acoes" },
        el("button", { onclick: () => abrirExc(x) }, "Editar"),
        el("button", { onclick: () => alternarExc(x) }, x.ativo ? "Desativar" : "Ativar"),
        el("button", { class: "danger", onclick: () => apagarExc(x) }, "Apagar"))));
  }
}

/* ---------- horário normal ---------- */
function abrirHorario(u) {
  editandoLoja = u; $("hrTitulo").textContent = u.nome_exibicao || u.unidade; $("hrMsg").classList.add("hidden");
  $("hrAb").value = hhmm(u.horario_abertura); $("hrFe").value = hhmm(u.horario_fechamento);
  $("hrAbS").value = hhmm(u.horario_abertura_sabado); $("hrFeS").value = hhmm(u.horario_fechamento_sabado);
  $("hrAbD").value = hhmm(u.horario_abertura_domingo); $("hrFeD").value = hhmm(u.horario_fechamento_domingo);
  $("hrAtivo").checked = String(u.ativo).toUpperCase() === "SIM";
  $("dlgHorario").showModal();
}
function parOk(a, b) { return (!a && !b) || (a && b && a < b); }
$("formHorario").addEventListener("submit", async ev => {
  ev.preventDefault();
  const v = { horario_abertura: $("hrAb").value, horario_fechamento: $("hrFe").value, horario_abertura_sabado: $("hrAbS").value, horario_fechamento_sabado: $("hrFeS").value, horario_abertura_domingo: $("hrAbD").value, horario_fechamento_domingo: $("hrFeD").value, ativo: $("hrAtivo").checked ? "SIM" : "NAO" };
  const bad = m => { $("hrMsg").textContent = m; $("hrMsg").classList.remove("hidden"); };
  if (!v.horario_abertura || !v.horario_fechamento || v.horario_abertura >= v.horario_fechamento) return bad("Informe abertura e fechamento de segunda a sexta (a abertura deve ser antes do fechamento).");
  if (!parOk(v.horario_abertura_sabado, v.horario_fechamento_sabado) || !parOk(v.horario_abertura_domingo, v.horario_fechamento_domingo)) return bad("Sábado e domingo: preencha abertura e fechamento juntos, com a abertura antes do fechamento.");
  $("hrSalvar").disabled = true;
  const { data, error } = await sb.from("unidades").update(v).eq("unidade", editandoLoja.unidade).select("unidade");
  $("hrSalvar").disabled = false;
  if (error || !data || data.length !== 1) return bad(error ? erroTxt(error) : "Não foi possível salvar (sem permissão?).");
  $("dlgHorario").close(); aviso("Horário salvo. A loja recebe na próxima sincronização (até 30 min)."); carregar().catch(e => aviso(erroTxt(e), "err"));
});
$("hrCancelar").onclick = () => $("dlgHorario").close();

/* ---------- exceções ---------- */
function abrirExc(x) {
  editandoExc = x || null; $("exTitulo").textContent = x ? "Editar exceção" : "Nova exceção"; $("exMsg").classList.add("hidden");
  const box = $("exLojas"); box.replaceChildren();
  for (const u of unidades) { const id = "lj_" + u.unidade; box.append(el("label", { class: "chk", for: id, style: "margin:0" }, el("input", { type: "checkbox", id, value: u.unidade }), u.nome_exibicao || u.unidade)); }
  const sel = x && x.unidades ? x.unidades : [];
  $("exTodas").checked = !sel.length; box.classList.toggle("hidden", !sel.length);
  box.querySelectorAll("input").forEach(i => i.checked = sel.indexOf(i.value) >= 0);
  $("exNome").value = x ? x.nome : ""; $("exIni").value = x ? x.data_inicio : ""; $("exFim").value = x ? x.data_fim : "";
  const fechada = x ? (!x.horario_abertura || !x.horario_fechamento) : false;
  $("exFechada").checked = fechada; $("exHorarios").classList.toggle("hidden", fechada);
  $("exAb").value = x ? hhmm(x.horario_abertura) : ""; $("exFe").value = x ? hhmm(x.horario_fechamento) : "";
  $("exAbS").value = x ? hhmm(x.horario_abertura_sabado) : ""; $("exFeS").value = x ? hhmm(x.horario_fechamento_sabado) : "";
  $("exAbD").value = x ? hhmm(x.horario_abertura_domingo) : ""; $("exFeD").value = x ? hhmm(x.horario_fechamento_domingo) : "";
  $("exAtiva").checked = x ? !!x.ativo : true;
  const sabOff = !!x && x.horario_abertura_sabado === "FECHADO", domOff = !!x && x.horario_abertura_domingo === "FECHADO";
  $("exSabOff").checked = sabOff; $("exDomOff").checked = domOff;
  if (sabOff) { $("exAbS").value = ""; $("exFeS").value = ""; }
  if (domOff) { $("exAbD").value = ""; $("exFeD").value = ""; }
  $("dlgExc").showModal();
}
$("exTodas").onchange = () => $("exLojas").classList.toggle("hidden", $("exTodas").checked);
$("exFechada").onchange = () => $("exHorarios").classList.toggle("hidden", $("exFechada").checked);
$("btnNovaExc").onclick = () => abrirExc(null);
$("exCancelar").onclick = () => $("dlgExc").close();
$("formExc").addEventListener("submit", async ev => {
  ev.preventDefault();
  const bad = m => { $("exMsg").textContent = m; $("exMsg").classList.remove("hidden"); };
  const lojas = $("exTodas").checked ? [] : [...$("exLojas").querySelectorAll("input:checked")].map(i => i.value);
  if (!$("exTodas").checked && !lojas.length) return bad("Marque ao menos uma loja, ou escolha \"Todas as lojas\".");
  if ($("exFim").value < $("exIni").value) return bad("A data final não pode ser antes da inicial.");
  const f = $("exFechada").checked;
  const v = { nome: $("exNome").value.trim(), data_inicio: $("exIni").value, data_fim: $("exFim").value, unidades: lojas, ativo: $("exAtiva").checked,
    horario_abertura: f ? "" : $("exAb").value, horario_fechamento: f ? "" : $("exFe").value,
    horario_abertura_sabado: f ? "" : $("exAbS").value, horario_fechamento_sabado: f ? "" : $("exFeS").value,
    horario_abertura_domingo: f ? "" : $("exAbD").value, horario_fechamento_domingo: f ? "" : $("exFeD").value };
  if (!v.nome) return bad("Dê um nome à exceção.");
  if (!f && (!v.horario_abertura || !v.horario_fechamento || v.horario_abertura >= v.horario_fechamento)) return bad("Informe abertura e fechamento (a abertura deve ser antes do fechamento), ou marque \"Rádio desligada no período\".");
  if (!parOk(v.horario_abertura_sabado, v.horario_fechamento_sabado) || !parOk(v.horario_abertura_domingo, v.horario_fechamento_domingo)) return bad("Sábado e domingo: preencha abertura e fechamento juntos, com a abertura antes do fechamento.");
  if (!f && $("exSabOff").checked) { v.horario_abertura_sabado = "FECHADO"; v.horario_fechamento_sabado = "FECHADO"; }
  if (!f && $("exDomOff").checked) { v.horario_abertura_domingo = "FECHADO"; v.horario_fechamento_domingo = "FECHADO"; }
  $("exSalvar").disabled = true;
  const q = editandoExc ? sb.from("radio_excecoes").update(v).eq("id", editandoExc.id) : sb.from("radio_excecoes").insert(v);
  const { error } = await q.select("id");
  $("exSalvar").disabled = false;
  if (error) return bad(erroTxt(error));
  $("dlgExc").close(); aviso("Exceção salva."); carregar().catch(e => aviso(erroTxt(e), "err"));
});
async function alternarExc(x) { const { error } = await sb.from("radio_excecoes").update({ ativo: !x.ativo }).eq("id", x.id); if (error) return aviso(erroTxt(error), "err"); aviso(x.ativo ? "Exceção desativada." : "Exceção ativada."); carregar().catch(e => aviso(erroTxt(e), "err")); }
async function apagarExc(x) { if (!confirm("Apagar a exceção \"" + x.nome + "\"? Isso não pode ser desfeito.")) return; const { error } = await sb.from("radio_excecoes").delete().eq("id", x.id); if (error) return aviso(erroTxt(error), "err"); aviso("Exceção apagada."); carregar().catch(e => aviso(erroTxt(e), "err")); }

/* ---------- abas, login e sessão ---------- */
function aba(qual) { $("painelRadios").classList.toggle("hidden", qual !== "radios"); $("painelExc").classList.toggle("hidden", qual !== "exc"); $("tabRadios").classList.toggle("on", qual === "radios"); $("tabExc").classList.toggle("on", qual === "exc"); }
$("tabRadios").onclick = () => aba("radios"); $("tabExc").onclick = () => aba("exc");

async function entrar() {
  $("telaLogin").classList.add("hidden"); $("telaApp").classList.remove("hidden");
  try { await carregar(); } catch (e) {
    // logado, mas sem permissão (e-mail fora de radio_admins) ou erro de rede
    let dica = "";
    try { const r = await sb.rpc("radio_meu_ip"); if (r.data && r.data.ip) dica = " Seu IP atual: " + r.data.ip + "."; } catch (_) {}
    await sb.auth.signOut(); mostrarLogin("Sem permissão para este app (ou falha de conexão)." + dica);
    return;
  }
  clearInterval(timer); timer = setInterval(() => carregar().catch(() => {}), 60000);
  mostrarIp();
}
// Mostra o IP que o banco enxerga (para montar a lista de IPs permitidos). Só aparece depois do SQL da trava por IP.
async function mostrarIp() {
  const { data, error } = await sb.rpc("radio_meu_ip");
  $("ipInfo").textContent = error || !data ? "" : "Seu IP visto pelo banco: " + (data.ip || "?") + (data.restrito ? " · trava por IP: LIGADA" : " · trava por IP: desligada");
}
function mostrarLogin(msg) { clearInterval(timer); $("telaApp").classList.add("hidden"); $("telaLogin").classList.remove("hidden"); const m = $("lgMsg"); if (msg) { m.textContent = msg; m.classList.remove("hidden"); } else m.classList.add("hidden"); }
$("formLogin").addEventListener("submit", async ev => {
  ev.preventDefault(); $("lgBtn").disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: $("lgEmail").value.trim(), password: $("lgSenha").value });
  $("lgBtn").disabled = false; $("lgSenha").value = "";
  if (error) return mostrarLogin("E-mail ou senha incorretos.");
  entrar();
});
$("btnSair").onclick = async () => { await sb.auth.signOut(); mostrarLogin(); };
document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("telaApp").classList.contains("hidden")) carregar().catch(() => {}); });
// Antes de mostrar qualquer coisa, pergunta ao banco se o IP de quem abriu é permitido. Se não for, só avisa (sem formulário de login).
async function iniciar() {
  try {
    const r = await Promise.race([sb.rpc("radio_ip_permitido"), new Promise(res => setTimeout(() => res({ data: true }), 4000))]);
    if (!r.error && r.data === false) { $("telaBloqueio").classList.remove("hidden"); return; }
  } catch (_) { /* sem resposta: segue; o banco continua barrando os dados */ }
  let sessaoRespondeu = false;
  sb.auth.getSession().then(({ data }) => { sessaoRespondeu = true; data.session ? entrar() : mostrarLogin(); }).catch(() => { sessaoRespondeu = true; mostrarLogin(); });
  setTimeout(() => { if (!sessaoRespondeu) mostrarLogin(); }, 3000);   // nunca deixa a tela em branco
}
iniciar();
