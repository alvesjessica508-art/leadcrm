const express = require("express");
const cors    = require("cors");
const path    = require("path");
const crypto  = require("crypto");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ─────────────────────────────────────────────
//  Helpers
// ─────────────────────────────────────────────
const hash = (pwd) => crypto.createHash("sha256").update(pwd).digest("hex");
const genToken = () => crypto.randomBytes(32).toString("hex");

// ─────────────────────────────────────────────
//  Banco em memória
// ─────────────────────────────────────────────
const users = [
  { id: 1, name: "Admin",        email: "admin@leadcrm.com",   password: hash("admin123"),  role: "admin" },
  { id: 2, name: "João Vendas",  email: "joao@leadcrm.com",    password: hash("joao123"),   role: "user"  },
  { id: 3, name: "Maria SDR",    email: "maria@leadcrm.com",   password: hash("maria123"),  role: "user"  },
];

// Sessões ativas: token → userId
const sessions = {};

// Leads separados por usuário: userId → [leads]
const leadsDB = {
  1: [
    { id: 1, name: "Ana Ferreira",  email: "ana@techcorp.com.br",  phone: "(11) 91234-5678", company: "TechCorp SA",    position: "CTO",               companySize: "ENTERPRISE", source: "LINKEDIN",  status: "QUALIFICADO", score: 80, temperature: "HOT",  notes: "Interesse em integração com ERP", createdAt: "2026-04-10" },
    { id: 2, name: "Bruno Costa",   email: "bruno@startupx.io",    phone: "(21) 98765-4321", company: "Startup X",     position: "CEO",               companySize: "SMB",        source: "INDICACAO", status: "CONTACTADO",  score: 55, temperature: "WARM", notes: "Aguardando proposta",             createdAt: "2026-04-18" },
  ],
  2: [
    { id: 10, name: "Carla Mendes", email: "carla@grupoalfa.com",  phone: "(31) 97654-3210", company: "Grupo Alfa",    position: "Gerente Comercial", companySize: "MID_MARKET", source: "WEBSITE",   status: "NOVO",        score: 40, temperature: "WARM", notes: "Veio pelo blog",     createdAt: "2026-05-02" },
    { id: 11, name: "Diego Lima",   email: "diego@fabrica.ind.br", phone: "(41) 96543-2109", company: "Fábrica Omega", position: "Analista TI",       companySize: "SMB",        source: "EMAIL",     status: "NOVO",        score: 15, temperature: "COLD", notes: "Baixou e-book",      createdAt: "2026-05-05" },
  ],
  3: [
    { id: 20, name: "Elena Santos", email: "elena@consult.com.br", phone: "(51) 95432-1098", company: "Consult Prime", position: "Diretora",          companySize: "MID_MARKET", source: "INDICACAO", status: "PROPOSTA",    score: 92, temperature: "HOT",  notes: "Reunião marcada",    createdAt: "2026-04-28" },
  ],
};

const contactsDB  = { 1: [], 2: [], 3: [] };
const followUpsDB = {
  1: [{ id: 1, leadId: 1, leadName: "Ana Ferreira", dueDate: "2026-05-19T09:00", message: "Enviar proposta técnica", done: false }],
  2: [],
  3: [{ id: 2, leadId: 20, leadName: "Elena Santos", dueDate: "2026-05-17T17:00", message: "Enviar proposta comercial — URGENTE!", done: false }],
};

let nextId = { lead: 100, contact: 100, followup: 100, user: 10 };

// ─────────────────────────────────────────────
//  Score
// ─────────────────────────────────────────────
function calcScore(lead, eng = 0) {
  let s = 0;
  const pos = (lead.position || "").toLowerCase();
  if (/ceo|cto|cfo|diretor|vp|founder|sócio/.test(pos))           s += 30;
  else if (/gerente|coordenador|head|manager/.test(pos))           s += 20;
  else if (/analista|especialista|engenheiro|consultor/.test(pos)) s += 10;
  else s += 3;
  s += { ENTERPRISE: 25, MID_MARKET: 18, SMB: 10, MICRO: 3 }[lead.companySize] || 5;
  s += { PROPOSTA: 25, QUALIFICADO: 18, CONTACTADO: 10, NOVO: 5, GANHO: 25, PERDIDO: 0 }[lead.status] || 0;
  s += { INDICACAO: 8, LINKEDIN: 6, WEBSITE: 5, EMAIL: 3, OUTRO: 1 }[lead.source] || 1;
  s += Math.min(eng, 10);
  return Math.min(s, 100);
}
const calcTemp = s => s >= 70 ? "HOT" : s >= 40 ? "WARM" : "COLD";

function getEng(userId, leadId) {
  const pts = (contactsDB[userId] || [])
    .filter(c => c.leadId === leadId)
    .reduce((sum, c) => sum + ({ POSITIVO: 3, NEUTRO: 1, SEM_RESPOSTA: 0, NEGATIVO: -1 }[c.outcome] || 0), 0);
  return Math.max(0, pts);
}

function recalc(userId, lead) {
  lead.score = calcScore(lead, getEng(userId, lead.id));
  lead.temperature = calcTemp(lead.score);
  return lead;
}

// ─────────────────────────────────────────────
//  Middleware de autenticação
// ─────────────────────────────────────────────
function auth(req, res, next) {
  const token = req.headers["authorization"]?.replace("Bearer ", "");
  if (!token || !sessions[token]) return res.status(401).json({ error: "Não autenticado" });
  req.userId = sessions[token];
  req.user   = users.find(u => u.id === req.userId);
  next();
}

function ensureUserDB(userId) {
  if (!leadsDB[userId])   leadsDB[userId]   = [];
  if (!contactsDB[userId]) contactsDB[userId] = [];
  if (!followUpsDB[userId]) followUpsDB[userId] = [];
}

// ─────────────────────────────────────────────
//  Auth routes
// ─────────────────────────────────────────────
app.post("/api/auth/login", (req, res) => {
  const { email, password } = req.body;
  const user = users.find(u => u.email === email && u.password === hash(password));
  if (!user) return res.status(401).json({ error: "Email ou senha incorretos" });

  const token = genToken();
  sessions[token] = user.id;
  ensureUserDB(user.id);

  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.post("/api/auth/logout", auth, (req, res) => {
  const token = req.headers["authorization"]?.replace("Bearer ", "");
  delete sessions[token];
  res.json({ ok: true });
});

app.get("/api/auth/me", auth, (req, res) => {
  const u = req.user;
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role });
});

// ─────────────────────────────────────────────
//  Admin: gerenciar usuários
// ─────────────────────────────────────────────
app.get("/api/users", auth, (req, res) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Sem permissão" });
  res.json(users.map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role })));
});

app.post("/api/users", auth, (req, res) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Sem permissão" });
  const { name, email, password, role } = req.body;
  if (users.find(u => u.email === email)) return res.status(400).json({ error: "Email já cadastrado" });
  const user = { id: nextId.user++, name, email, password: hash(password), role: role || "user" };
  users.push(user);
  ensureUserDB(user.id);
  res.status(201).json({ id: user.id, name: user.name, email: user.email, role: user.role });
});

app.delete("/api/users/:id", auth, (req, res) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Sem permissão" });
  const idx = users.findIndex(u => u.id === +req.params.id);
  if (idx < 0) return res.status(404).json({ error: "Usuário não encontrado" });
  if (+req.params.id === req.userId) return res.status(400).json({ error: "Não pode remover a si mesmo" });
  users.splice(idx, 1);
  res.status(204).end();
});

// ─────────────────────────────────────────────
//  Leads
// ─────────────────────────────────────────────
app.get("/api/leads", auth, (req, res) => {
  let list = leadsDB[req.userId] || [];
  const { q } = req.query;
  if (q) {
    const ql = q.toLowerCase();
    list = list.filter(l => [l.name, l.email, l.company].some(s => s?.toLowerCase().includes(ql)));
  }
  res.json(list);
});

app.get("/api/leads/:id", auth, (req, res) => {
  const lead = (leadsDB[req.userId] || []).find(l => l.id === +req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  res.json(lead);
});

app.post("/api/leads", auth, (req, res) => {
  ensureUserDB(req.userId);
  const lead = { id: nextId.lead++, createdAt: new Date().toISOString().split("T")[0], status: "NOVO", score: 0, temperature: "COLD", ...req.body };
  recalc(req.userId, lead);
  leadsDB[req.userId].push(lead);
  res.status(201).json(lead);
});

app.put("/api/leads/:id", auth, (req, res) => {
  const list = leadsDB[req.userId] || [];
  const i = list.findIndex(l => l.id === +req.params.id);
  if (i < 0) return res.status(404).json({ error: "Lead não encontrado" });
  list[i] = { ...list[i], ...req.body, id: list[i].id };
  recalc(req.userId, list[i]);
  res.json(list[i]);
});

app.delete("/api/leads/:id", auth, (req, res) => {
  leadsDB[req.userId] = (leadsDB[req.userId] || []).filter(l => l.id !== +req.params.id);
  res.status(204).end();
});

// ─────────────────────────────────────────────
//  Contacts
// ─────────────────────────────────────────────
app.get("/api/leads/:id/contacts", auth, (req, res) => {
  const list = (contactsDB[req.userId] || []).filter(c => c.leadId === +req.params.id)
    .sort((a, b) => new Date(b.contactedAt) - new Date(a.contactedAt));
  res.json(list);
});

app.post("/api/leads/:id/contacts", auth, (req, res) => {
  ensureUserDB(req.userId);
  const lead = (leadsDB[req.userId] || []).find(l => l.id === +req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });

  const contact = { id: nextId.contact++, leadId: lead.id, contactedAt: new Date().toISOString(), direction: "OUTBOUND", outcome: "NEUTRO", ...req.body };
  contactsDB[req.userId].push(contact);

  if (lead.status === "NOVO") lead.status = "CONTACTADO";
  recalc(req.userId, lead);
  res.status(201).json(contact);
});

// ─────────────────────────────────────────────
//  Follow-ups
// ─────────────────────────────────────────────
app.get("/api/leads/:id/followups", auth, (req, res) => {
  res.json((followUpsDB[req.userId] || []).filter(f => f.leadId === +req.params.id));
});

app.post("/api/leads/:id/followups", auth, (req, res) => {
  ensureUserDB(req.userId);
  const lead = (leadsDB[req.userId] || []).find(l => l.id === +req.params.id);
  if (!lead) return res.status(404).json({ error: "Lead não encontrado" });
  const fu = { id: nextId.followup++, leadId: lead.id, leadName: lead.name, done: false, ...req.body };
  followUpsDB[req.userId].push(fu);
  res.status(201).json(fu);
});

app.patch("/api/followups/:id/done", auth, (req, res) => {
  const fu = (followUpsDB[req.userId] || []).find(f => f.id === +req.params.id);
  if (!fu) return res.status(404).json({ error: "Follow-up não encontrado" });
  fu.done = true;
  res.json(fu);
});

app.get("/api/alerts", auth, (req, res) => {
  const next24h = new Date(Date.now() + 24 * 60 * 60 * 1000);
  res.json((followUpsDB[req.userId] || []).filter(f => !f.done && new Date(f.dueDate) <= next24h));
});

// ─────────────────────────────────────────────
//  Dashboard
// ─────────────────────────────────────────────
app.get("/api/dashboard", auth, (req, res) => {
  const leads   = leadsDB[req.userId] || [];
  const total   = leads.length;
  const ganhos  = leads.filter(l => l.status === "GANHO").length;
  const avgScore = total ? Math.round(leads.reduce((s, l) => s + l.score, 0) / total) : 0;
  const byStatus = {};
  leads.forEach(l => { byStatus[l.status] = (byStatus[l.status] || 0) + 1; });
  const byTemperature = {};
  leads.forEach(l => { byTemperature[l.temperature] = (byTemperature[l.temperature] || 0) + 1; });
  const pending = (followUpsDB[req.userId] || []).filter(f => !f.done);
  res.json({ total, ganhos, conversionRate: total ? Math.round(ganhos / total * 1000) / 10 : 0, avgScore, byStatus, byTemperature, pendingAlerts: pending });
});

// ─────────────────────────────────────────────
//  Start
// ─────────────────────────────────────────────
const PORT = 3002;
app.listen(PORT, () => {
  console.log(`\n✅ LeadCRM rodando em http://localhost:${PORT}`);
  console.log(`\n👤 Usuários de teste:`);
  console.log(`   admin@leadcrm.com  / admin123  (admin)`);
  console.log(`   joao@leadcrm.com   / joao123   (vendedor)`);
  console.log(`   maria@leadcrm.com  / maria123  (SDR)\n`);
});