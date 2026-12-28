const http = require('http');

// Added to the LumReels page as it passes through, so its files stay unmodified
const CHANNEL_LINK = '<a href="/" style="margin-right:14px;padding:6px 12px;border:1px solid currentColor;border-radius:8px;color:inherit;font-weight:600;text-decoration:none;white-space:nowrap">← Kênh YouTube</a>';

const STARTING_PAGE = message => `<!doctype html><html lang="vi"><meta charset="utf-8"><meta http-equiv="refresh" content="3">
<title>Xưởng video</title><body style="font:16px system-ui;margin:15vh auto;max-width:560px;padding:0 20px">
<h1 style="font-size:22px">Xưởng video chưa sẵn sàng</h1><p>${message}</p><p>Trang tự tải lại sau vài giây. <a href="/">Về trang Kênh</a></p></body></html>`;

const escapeHtml = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * LumReels can read files and run programs on this computer, so other websites must not
 * reach it through the browser. The Host check stops DNS rebinding, the Origin check stops
 * cross-site writes. LumReels makes the same checks, but behind the proxy it sees our values.
 */
function localOnly(getPort) {
  return (req, res, next) => {
    const allowed = [`localhost:${getPort()}`, `127.0.0.1:${getPort()}`];
    if (!allowed.includes(String(req.headers.host || '').toLowerCase())) {
      return res.status(421).json({ error: 'Host not allowed' });
    }
    const { origin } = req.headers;
    const originAllowed = origin === undefined || allowed.some(host => origin === `http://${host}`);
    const site = req.headers['sec-fetch-site'];
    const isRead = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    // Google sends the browser back to /oauth2callback, and links from elsewhere open pages
    if (!originAllowed && !(isRead && origin === 'null')) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    if (!isRead && site && !['same-origin', 'none'].includes(site)) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }
    next();
  };
}

// Sends the request on to LumReels. "/studio" is its start page; its own files keep their paths.
function studioProxy(studio) {
  return (req, res) => {
    const isStartPage = /^\/studio\/?(\?|$)/.test(req.originalUrl);

    if (!studio.ready) {
      if (isStartPage) {
        const message = studio.error ? escapeHtml(studio.error) : 'Đang khởi động…';
        return res.status(503).type('html').send(STARTING_PAGE(message));
      }
      return res.status(503).json({ error: studio.error || 'LumReels is still starting' });
    }

    const target = `127.0.0.1:${studio.port}`;
    const headers = { ...req.headers, host: target };
    if (headers.origin && headers.origin !== 'null') headers.origin = `http://${target}`;
    if (isStartPage) delete headers['accept-encoding'];

    const upstream = http.request({
      host: '127.0.0.1',
      port: studio.port,
      method: req.method,
      path: isStartPage ? '/' : req.originalUrl,
      headers
    }, answer => {
      if (!isStartPage || answer.statusCode !== 200) {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
        answer.on('error', () => res.destroy());
        return;
      }
      const chunks = [];
      answer.on('data', chunk => chunks.push(chunk));
      answer.on('error', () => res.destroy());
      answer.on('end', () => {
        const page = Buffer.concat(chunks).toString('utf8')
          .replace(/(<header class="top">)/, `$1${CHANNEL_LINK}`);
        const { 'content-length': _length, ...rest } = answer.headers;
        res.writeHead(200, { ...rest, 'content-length': Buffer.byteLength(page) });
        res.end(req.method === 'HEAD' ? undefined : page);
      });
    });

    upstream.on('error', error => {
      if (res.headersSent) return res.destroy();
      res.status(502).json({ error: `LumReels did not answer: ${error.message}` });
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  };
}

module.exports = { localOnly, studioProxy };
