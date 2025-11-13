const express = require('express');
const cors = require('cors');
const app = express();
const userRoutes = require('./routes/userRoutes');
const adminRoutes = require('./routes/adminRoutes');

app.use(cors());
app.use(express.json());
app.use('/api', userRoutes);
app.use('/api', require('./routes/paymentRoutes'));

app.use('/admin', adminRoutes);
app.use('/admin', require('./routes/paymentRoutes'));

app.use('/admin', require('./routes/adminDashboard'));



// === Serve admin frontend at /admin ===
const fs = require('fs');
const path = require('path');
const adminDist = path.join(__dirname, 'admin-frontend', 'dist');

if (fs.existsSync(adminDist)) {
  app.use('/admin', express.static(adminDist));
  app.get('/admin/*', (req, res) => {
    res.sendFile(path.join(adminDist, 'index.html'));
  });
} else {
  app.get('/admin', (req, res) => {
    res.type('text').send(`Admin frontend não está construído. Para habilitar:\n\n1) cd admin-frontend\n2) npm install\n3) npm run build\n\nDepois copie a pasta 'dist' para admin-frontend/dist ou hospede o frontend separadamente.`);
  });
}
// === end admin route ===


app.listen(3000, () => {
  console.log('Servidor rodando em http://localhost:3000');
});
