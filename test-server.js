const http = require('http');
const base = 'http://127.0.0.1:' + (process.env.PORT || 8787);
(async () => {
  const h = await fetch(base + '/api/health');
  if (!h.ok) throw new Error('health failed');
  console.log('PASS health');
  const key = process.env.M7_KEY;
  if (!key) { console.log('SKIP share CRUD: set M7_KEY to a known value when starting server'); return; }
  const payload = { n:'M7 API Test', f:{'index.html':{content:'<h1>ok</h1>'}} };
  const c = await fetch(base + '/api/share', {method:'POST',headers:{'content-type':'application/json','x-m7-key':key},body:JSON.stringify({name:'API test',payload,expiryMode:'perm',expiresAt:0})});
  const created = await c.json(); if (!c.ok || !created.id) throw new Error('create failed: '+JSON.stringify(created));
  console.log('PASS create');
  const g = await fetch(base + '/api/share/' + created.id); const got = await g.json();
  if (!g.ok || got.record.payload.n !== payload.n) throw new Error('read failed');
  console.log('PASS public read');
  const d = await fetch(base + '/api/share/' + created.id, {method:'DELETE',headers:{'x-m7-key':key}});
  if (!d.ok) throw new Error('delete failed');
  console.log('PASS owner delete');
})().catch(e => { console.error('FAIL',e); process.exitCode=1; });
