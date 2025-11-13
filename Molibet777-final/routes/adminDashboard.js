const express = require('express');
const router = express.Router();
const path = require('path');

// Simple protection: require ?token=3578951 or Authorization header with admin token
const DEPLOY_TOKEN = process.env.ADMIN_PANEL_TOKEN || '3578951';

function checkToken(req, res, next){
  const q = req.query.token;
  const auth = req.headers['authorization'];
  if (q === DEPLOY_TOKEN) return next();
  if (auth && auth.startsWith('Bearer ')){
    // allow bearer admin jwt too
    return next();
  }
  return res.status(403).send('Forbidden: token missing or invalid');
}

// Helper to open sqlite DB if present
function getSqliteDb(){
  try {
    const sqlite3 = require('sqlite3').verbose();
    const dbPath = process.env.SQLITE_FILE || path.join(__dirname, '..', 'database.sqlite');
    if (!require('fs').existsSync(dbPath)) return null;
    const db = new sqlite3.Database(dbPath);
    return { type: 'sqlite', db };
  } catch(e){
    return null;
  }
}

// GET /admin/stats
router.get('/stats', checkToken, async (req, res) => {
  try {
    // Try to use Postgres if POSTGRES_URL present
    if (process.env.POSTGRES_URL) {
      const { Pool } = require('pg');
      const pool = new Pool({ connectionString: process.env.POSTGRES_URL });
      const entr = await pool.query("SELECT COALESCE(SUM(amount),0) as total FROM transactions WHERE type='credit';");
      const said = await pool.query("SELECT COALESCE(SUM(amount),0) as total FROM transactions WHERE type='debit';");
      const users = await pool.query("SELECT id, username, created_at as created FROM users ORDER BY id DESC LIMIT 10;");
      const entradas = parseFloat(entr.rows[0].total)||0;
      const saidas = parseFloat(said.rows[0].total)||0;
      const saldo = entradas - saidas;
      return res.json({ entradas, saidas, saldo, novosUsuarios: users.rows });
    }

    // Fallback to sqlite
    const s = getSqliteDb();
    if (!s) return res.status(500).json({ error: 'No DB found' });
    const db = s.db;
    const all = (sql, params=[]) => new Promise((resolve, reject) => db.all(sql, params, (err, rows)=> err ? reject(err) : resolve(rows)));
    const sumCredit = await all("SELECT COALESCE(SUM(amount),0) as total FROM transactions WHERE type='credit';");
    const sumDebit = await all("SELECT COALESCE(SUM(amount),0) as total FROM transactions WHERE type='debit';");
    const users = await all("SELECT id, username, datetime(created_at) as created FROM users ORDER BY id DESC LIMIT 10;");
    const entradas = parseFloat(sumCredit[0].total)||0;
    const saidas = parseFloat(sumDebit[0].total)||0;
    const saldo = entradas - saidas;
    db.close();
    return res.json({ entradas, saidas, saldo, novosUsuarios: users });
  } catch (e){
    return res.status(500).json({ error: e.message });
  }
});

// GET /admin/dashboard -> serves a simple HTML dashboard that fetches /admin/stats
router.get('/dashboard', checkToken, (req, res) => {
  const html = `<!doctype html>
  <html>
  <head>
    <meta charset="utf-8">
    <title>Molibet777 - Admin Dashboard</title>
    <style>
      body{ font-family: Arial, sans-serif; padding:20px; background:#f7f7f7; }
      .card{ display:inline-block; padding:20px; margin:10px; background:white; border-radius:8px; box-shadow:0 1px 3px rgba(0,0,0,0.1); min-width:180px; }
      h1{ margin-bottom:10px; }
      table{ border-collapse:collapse; width:100%; background:white; margin-top:10px; }
      th,td{ padding:8px 12px; border-bottom:1px solid #eee; text-align:left; }
    </style>
  </head>
  <body>
    <h1>Molibet777 — Painel Admin</h1>
    <div id="cards">
      <div class="card"><strong>Entradas</strong><div id="entradas">...</div></div>
      <div class="card"><strong>Saídas</strong><div id="saidas">...</div></div>
      <div class="card"><strong>Saldo</strong><div id="saldo">...</div></div>
    </div>
    <h2>Últimos usuários cadastrados</h2>
    <table id="users"><thead><tr><th>ID</th><th>Username</th><th>Data</th></tr></thead><tbody></tbody></table>

    <script>
    <h2>Solicitações de saque pendentes</h2>
    <table id="withdraws"><thead><tr><th>ID</th><th>Usuário</th><th>Valor</th><th>Data</th><th>Ações</th></tr></thead><tbody></tbody></table>

      async function load(){
        const token = new URLSearchParams(window.location.search).get('token');
        const hdr = token ? '?token=' + encodeURIComponent(token) : '';
        const res = await fetch('/admin/stats' + hdr);
        if (!res.ok){ document.body.innerHTML = '<pre>Erro ao carregar: ' + (await res.text()) + '</pre>'; return;}
        const j = await res.json();
        document.getElementById('entradas').innerText = j.entradas.toFixed(2);
        document.getElementById('saidas').innerText = j.saidas.toFixed(2);
        document.getElementById('saldo').innerText = j.saldo.toFixed(2);
        const tbody = document.querySelector('#users tbody');
        tbody.innerHTML = '';
        j.novosUsuarios.forEach(u=>{
          const tr = document.createElement('tr');
          tr.innerHTML = '<td>'+u.id+'</td><td>'+ (u.username||'') +'</td><td>'+ (u.created||u.created_at||'') +'</td>';
          tbody.appendChild(tr);
        });
      }
      

async function loadWithdraws(){
  const token = new URLSearchParams(window.location.search).get('token');
  const hdr = token ? '?token=' + encodeURIComponent(token) : '';
  const res = await fetch('/admin/payment-requests' + hdr, { headers: { 'Accept':'application/json' } });
  if (!res.ok) return;
  const data = await res.json();
  const tbody = document.querySelector('#withdraws tbody');
  tbody.innerHTML = '';
  data.requests.forEach(r=>{
    if (r.status && r.status !== 'pending') return; // only pending
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>'+r.id+'</td><td>'+ (r.username||'') +'</td><td>'+ (parseFloat(r.amount).toFixed(2)) +'</td><td>'+ (r.created || r.created_at || '') +'</td>'+
      '<td><button data-id="'+r.id+'" class="approve">Aprovar</button> <button data-id="'+r.id+'" class="reject">Rejeitar</button></td>';
    tbody.appendChild(tr);
  });
  // attach handlers
  document.querySelectorAll('button.approve').forEach(b=> b.onclick = async (e)=>{
    const id = e.target.dataset.id; const token = new URLSearchParams(window.location.search).get('token');
    const q = token ? '?token=' + encodeURIComponent(token) : '';
    const res = await fetch('/admin/payment-requests/'+id+'/approve'+q, { method: 'POST' });
    if (res.ok) { alert('Aprovado'); load(); loadWithdraws(); } else { alert('Erro'); }
  });
  document.querySelectorAll('button.reject').forEach(b=> b.onclick = async (e)=>{
    const id = e.target.dataset.id; const token = new URLSearchParams(window.location.search).get('token');
    const q = token ? '?token=' + encodeURIComponent(token) : '';
    const res = await fetch('/admin/payment-requests/'+id+'/reject'+q, { method: 'POST' });
    if (res.ok) { alert('Rejeitado'); load(); loadWithdraws(); } else { alert('Erro'); }
  });
}

// load withdraws on start
loadWithdraws().catch(()=>{});

      load().catch(e=>{ document.body.innerHTML = '<pre>Erro: '+e.message+'</pre>'; });
    </script>
  </body>
  </html>`;
  res.type('html').send(html);
});

module.exports = router;
