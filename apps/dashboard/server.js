const express = require('express');
const path = require('path');

const app = express();
app.get('/config.js', (_req, res) => {
  const api = process.env.PUBLIC_METRIC_API || 'http://localhost:3001';
  res.type('application/javascript').send(`window.METRIC_API = ${JSON.stringify(api)};`);
});
app.use(express.static(path.join(__dirname, 'public')));

const port = Number(process.env.PORT || 3002);
app.listen(port, '0.0.0.0', () => {
  console.log(`dashboard listening on ${port}`);
});
