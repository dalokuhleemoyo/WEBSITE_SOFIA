// Run with Node 18+. Put your page in public/index.html and photos in public/images/.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const { MERCHANT_ID, MERCHANT_KEY, PASSPHRASE, BASE_URL, LIVE } = process.env;
if (!MERCHANT_ID || !MERCHANT_KEY || !PASSPHRASE || !BASE_URL) {
  console.error('Set MERCHANT_ID, MERCHANT_KEY, PASSPHRASE and BASE_URL'); process.exit(1);
}
const PAYFAST = LIVE === 'true' ? 'https://www.payfast.co.za' : 'https://sandbox.payfast.co.za';
const PRICES = { Sweet: '89.00', Sparkle: '178.00', Princess: '266.00' }; // rand

const enc = v => encodeURIComponent(v).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
const query = pairs => pairs.map(([k, v]) => `${k}=${enc(v)}`).join('&');
const sign = pairs => crypto.createHash('md5').update(`${query(pairs)}&passphrase=${enc(PASSPHRASE)}`).digest('hex');
const save = (file, data) => fs.appendFileSync(path.join(__dirname, file), JSON.stringify(data) + '\n');
const findOrder = id => fs.readFileSync(path.join(__dirname, 'orders.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(JSON.parse).find(o => o.id === id);

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const read = req => new Promise((ok, bad) => {
  let s = '';
  req.on('data', d => { s += d; if (s.length > 1e4) { req.destroy(); bad(new Error('too large')); } });
  req.on('end', () => ok(s));
});

http.createServer(async (req, res) => {
  try {
    const url = req.url.split('?')[0];
    if (req.method === 'POST' && url === '/reserve') {
      const { bundleName, email } = JSON.parse(await read(req));
      if (!Object.hasOwn(PRICES, bundleName) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || ''))
        return send(res, 400, { success: false, message: 'Check your bundle and email.' });
      const id = crypto.randomUUID(), amount = PRICES[bundleName];
      save('orders.jsonl', { id, bundleName, email, amount });
      // Payfast needs the fields in this order for the signature
      const fields = [
        ['merchant_id', MERCHANT_ID], ['merchant_key', MERCHANT_KEY],
        ['return_url', `${BASE_URL}/?paid=1`], ['cancel_url', BASE_URL], ['notify_url', `${BASE_URL}/notify`],
        ['email_address', email], ['m_payment_id', id], ['amount', amount], ['item_name', `${bundleName} bundle`]
      ];
      fields.push(['signature', sign(fields)]);
      return send(res, 200, { success: true, action: `${PAYFAST}/eng/process`, fields });
    }
    if (req.method === 'POST' && url === '/notify') { // Payfast confirms payment here
      const data = [...new URLSearchParams(await read(req))];
      const d = Object.fromEntries(data), pairs = data.filter(([k]) => k !== 'signature');
      const order = findOrder(d.m_payment_id);
      const check = await fetch(`${PAYFAST}/eng/query/validate`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: query(pairs)
      });
      if (sign(pairs) === d.signature && (await check.text()).startsWith('VALID') && order &&
          d.payment_status === 'COMPLETE' && Number(d.amount_gross) === Number(order.amount)) {
        save('paid.jsonl', order);
        console.log('PAID:', order.bundleName, order.email);
      }
      return send(res, 200, 'OK', 'text/plain');
    }
    if (url === '/') return send(res, 200, fs.readFileSync(path.join(__dirname, 'public/index.html')), 'text/html; charset=utf-8');
    if (/^\/images\/[\w-]+\.jpg$/.test(url)) return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', url)), 'image/jpeg');
    send(res, 404, 'Not found', 'text/plain');
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) send(res, 500, { success: false, message: 'Something went wrong. Please try again.' });
  }
}).listen(process.env.PORT || 3000);
