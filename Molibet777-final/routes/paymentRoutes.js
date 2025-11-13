const express = require('express');
const router = express.Router();
const db = require('../database');
const auth = require('../auth');
const adminAuth = require('../adminAuth');

// User creates deposit request
// User creates deposit request - AUTO APPROVED
router.post('/deposit-request', auth, async (req, res) => {
  const userId = req.user.id;
  const { amount } = req.body;
  if (typeof amount !== 'number' || amount <= 0) return res.status(400).json({ error: 'amount inválido' });
  try {
    // apply immediately: update balance and create transaction; also insert payment_requests with status 'approved'
    if (db._pg_pool) {
      const client = await db._pg_pool.connect();
      try {
        await client.query('BEGIN');
        const u = await client.query('SELECT balance FROM users WHERE id=$1 FOR UPDATE', [userId]);
        if (u.rowCount === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Usuário não encontrado' }); }
        const current = parseFloat(u.rows[0].balance || 0);
        const next = current + parseFloat(amount);
        await client.query('UPDATE users SET balance = $1 WHERE id = $2', [next, userId]);
        await client.query("INSERT INTO transactions (user_id, type, amount, win, created_at) VALUES ($1,$2,$3,$4, CURRENT_TIMESTAMP)", [userId, 'credit', amount, 0]);
        await client.query('INSERT INTO payment_requests (user_id, type, amount, status, created_at) VALUES ($1,$2,$3,$4, CURRENT_TIMESTAMP)', [userId, 'deposit', amount, 'approved']);
        await client.query('COMMIT');
        return res.json({ success:true, message: 'Depósito aprovado automaticamente', balance: next });
      } catch(e){ await client.query('ROLLBACK').catch(()=>{}); throw e; } finally { client.release(); }
    } else {
      // sqlite path
      const dbconn = db._sqlite_db;
      await new Promise((resolve, reject) => dbconn.serialize(()=> {
        dbconn.get('SELECT balance FROM users WHERE id = ?', [userId], (err,row)=> {
          if (err) return reject(err);
          if (!row) return reject(new Error('Usuário não encontrado'));
          const current = parseFloat(row.balance||0);
          const next = current + parseFloat(amount);
          dbconn.run('UPDATE users SET balance = ? WHERE id = ?', [next, userId], function(err2){
            if (err2) return reject(err2);
            dbconn.run("INSERT INTO transactions (user_id, type, amount, win, created_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)", [userId, 'credit', amount, 0], function(err3){
              if (err3) return reject(err3);
              dbconn.run('INSERT INTO payment_requests (user_id, type, amount, status, created_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)', [userId,'deposit',amount,'approved'], function(err4){
                if (err4) return reject(err4);
                resolve(true);
              });
            });
          });
        });
      }));
      return res.json({ success:true, message: 'Depósito aprovado automaticamente' });
    }
  } catch (e) { return res.status(500).json({ error: e.message }); }
});

router.post('/withdraw-request', auth, async (req, res) => {
  const userId = req.user.id;
  const { amount } = req.body;
  if (typeof amount !== 'number' || amount <= 0) return res.status(400).json({ error: 'amount inválido' });
  try {
    let user = null;
    if (db.getUserById) user = await db.getUserById(userId);
    else user = await new Promise((res, rej) => db._sqlite_db.get('SELECT * FROM users WHERE id = ?', [userId], (err,row)=> err ? rej(err) : res(row)));
    if (!user) return res.status(404).json({ error: 'Usuário não encontrado' });
    if (parseFloat(user.balance) < amount) return res.status(400).json({ error: 'Saldo insuficiente' });

    if (db._pg_pool) {
      const client = await db._pg_pool.connect();
      try { await client.query('INSERT INTO payment_requests (user_id, type, amount, status) VALUES ($1,$2,$3,$4)', [userId, 'withdraw', amount, 'pending']); } finally { client.release(); }
    } else {
      await new Promise((res, rej) => db._sqlite_db.run('INSERT INTO payment_requests (user_id, type, amount, status) VALUES (?,?,?,?)', [userId,'withdraw',amount,'pending'], function(err){ if(err) rej(err); else res(this.lastID); }));
    }
    return res.json({ success:true, message: 'Saque solicitado, aguardando aprovação' });
  } catch (e) { return res.status(500).json({ error: e.message }); }
});

// Admin list requests
router.get('/payment-requests', adminAuth, async (req, res) => {
  try {
    if (db._pg_pool) {
      const r = await db._pg_pool.query('SELECT pr.*, u.username FROM payment_requests pr LEFT JOIN users u ON u.id=pr.user_id ORDER BY pr.created_at DESC LIMIT 100');
      return res.json({ requests: r.rows });
    } else {
      const rows = await new Promise((res, rej) => db._sqlite_db.all('SELECT pr.*, u.username FROM payment_requests pr LEFT JOIN users u ON u.id=pr.user_id ORDER BY pr.created_at DESC LIMIT 100', [], (err, rows)=> err ? rej(err) : res(rows)));
      return res.json({ requests: rows });
    }
  } catch (e) { return res.status(500).json({ error: e.message }); }
});

// Admin approve
router.post('/payment-requests/:id/approve', adminAuth, async (req, res) => {
  const id = req.params.id;
  try {
    if (db._pg_pool) {
      const client = await db._pg_pool.connect();
      try {
        await client.query('BEGIN');
        const r = await client.query('SELECT * FROM payment_requests WHERE id = $1 FOR UPDATE', [id]);
        if (r.rowCount===0) { await client.query('COMMIT'); return res.status(404).json({ error: 'Request não encontrado' }); }
        const reqRow = r.rows[0];
        if (reqRow.status !== 'pending') { await client.query('COMMIT'); return res.status(400).json({ error: 'Request já processado' }); }
        const delta = reqRow.type === 'deposit' ? parseFloat(reqRow.amount) : -parseFloat(reqRow.amount);
        const userRow = await client.query('SELECT balance FROM users WHERE id = $1 FOR UPDATE', [reqRow.user_id]);
        if (userRow.rowCount===0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Usuário não encontrado' }); }
        const current = parseFloat(userRow.rows[0].balance || 0);
        const next = current + delta;
        await client.query('UPDATE users SET balance = $1 WHERE id = $2', [next, reqRow.user_id]);
        await client.query('UPDATE payment_requests SET status=$1 WHERE id=$2', ['approved', id]);
        await client.query('INSERT INTO transactions (user_id, type, amount, win, created_at) VALUES ($1,$2,$3,$4, CURRENT_TIMESTAMP)', [reqRow.user_id, delta>=0 ? 'credit' : 'debit', Math.abs(delta), 0]);
        await client.query('COMMIT');
        return res.json({ success:true, balance: next });
      } catch(e){ await client.query('ROLLBACK').catch(()=>{}); throw e; } finally { client.release(); }
    } else {
      const dbconn = db._sqlite_db;
      await new Promise((res, rej) => dbconn.serialize(()=> {
        dbconn.get('SELECT * FROM payment_requests WHERE id = ?', [id], (err,row)=> {
          if (err) return rej(err);
          if (!row) return rej(new Error('Request não encontrado'));
          if (row.status !== 'pending') return rej(new Error('Request já processado'));
          const delta = row.type === 'deposit' ? parseFloat(row.amount) : -parseFloat(row.amount);
          dbconn.get('SELECT balance FROM users WHERE id = ?', [row.user_id], (err2, urow)=> {
            if (err2) return rej(err2);
            if (!urow) return rej(new Error('Usuário não encontrado'));
            const current = parseFloat(urow.balance||0);
            const next = current + delta;
            dbconn.run('UPDATE users SET balance = ? WHERE id = ?', [next, row.user_id], function(err3){
              if (err3) return rej(err3);
              dbconn.run('UPDATE payment_requests SET status = ? WHERE id = ?', ['approved', id], function(err4){
                if (err4) return rej(err4);
                dbconn.run('INSERT INTO transactions (user_id, type, amount, win, created_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)', [row.user_id, delta>=0 ? 'credit' : 'debit', Math.abs(delta), 0], function(err5){
                  if (err5) return rej(err5);
                  res(true);
                });
              });
            });
          });
        });
      }));
      return res.json({ success:true });
    }
  } catch (e) { return res.status(500).json({ error: e.message }); }
});

// Admin reject
router.post('/payment-requests/:id/reject', adminAuth, async (req, res) => {
  const id = req.params.id;
  try {
    if (db._pg_pool) {
      await db._pg_pool.query('UPDATE payment_requests SET status=$1 WHERE id=$2', ['rejected', id]);
    } else {
      await new Promise((res, rej) => db._sqlite_db.run('UPDATE payment_requests SET status = ? WHERE id = ?', ['rejected', id], function(err){ if(err) rej(err); else res(true); }));
    }
    return res.json({ success:true });
  } catch (e) { return res.status(500).json({ error: e.message }); }
});

module.exports = router;
