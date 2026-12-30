// Local pages that mimic the upload forms of TikTok Studio, YouTube Studio and X.
// They only imitate the selectors the upload scripts use; they are not the real sites.
const http = require('node:http');

const pages = {
  '/tiktokstudio/upload': `<!doctype html><body>
    <input type="file" accept="video/*" onchange="document.getElementById('st').textContent = 'Uploaded (' + this.files[0].name + ')'">
    <div id="st"></div>
    <div data-e2e="caption_container"><div class="public-DraftEditor-content" contenteditable="true">old caption</div></div>
    <button data-e2e="post_video_button" onclick="post()">Post</button>
    <script>
      function post() {
        fetch('/record?caption=' + encodeURIComponent(document.querySelector('[contenteditable]').innerText));
        location.href = '/tiktokstudio/content';
      }
    </script></body>`,
  '/tiktokstudio/content': '<!doctype html><body><h1>Content</h1><a href="/@test/video/7300000000000000001">clip</a></body>',
  '/login': '<!doctype html><body><button>Log in</button></body>',

  '/upload': `<!doctype html><body>
    <input type="file" onchange="document.getElementById('dlg').hidden = false">
    <div id="dlg" hidden>
      <ytcp-video-metadata-editor><div id="title-textarea"><div id="textbox" contenteditable="true">clip</div></div></ytcp-video-metadata-editor>
      <tp-yt-paper-radio-button name="VIDEO_MADE_FOR_KIDS_NOT_MFK" onclick="this.setAttribute('checked','')">No, not made for kids</tp-yt-paper-radio-button>
      <button id="next-button" onclick="window.steps = (window.steps || 0) + 1">Next</button>
      <tp-yt-paper-radio-button name="PUBLIC" onclick="this.setAttribute('checked','')">Public</tp-yt-paper-radio-button>
      <button id="done-button" onclick="done()">Save</button>
      <div id="share"></div>
    </div>
    <script>
      function done() {
        const d = document.getElementById('dlg');
        fetch('/record?title=' + encodeURIComponent(document.getElementById('textbox').innerText)
          + '&steps=' + (window.steps || 0)
          + '&kids=' + document.querySelector('[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]').hasAttribute('checked')
          + '&public=' + document.querySelector('[name=PUBLIC]').hasAttribute('checked'));
        document.getElementById('share').innerHTML = '<a class="ytcp-video-info" href="https://youtube.com/shorts/abc123XYZ">link</a>';
      }
    </script></body>`,

  '/compose/post': `<!doctype html><body>
    <div role="dialog">
      <div data-testid="tweetTextarea_0" contenteditable="true"></div>
      <input data-testid="fileInput" type="file" onchange="document.getElementById('att').hidden = false; setTimeout(() => document.querySelector('[data-testid=tweetButton]').disabled = false, 500)">
      <div data-testid="attachments" id="att" hidden><video></video></div>
      <button data-testid="tweetButton" disabled onclick="post()">Post</button>
    </div>
    <script>
      function post() {
        fetch('/record?text=' + encodeURIComponent(document.querySelector('[data-testid=tweetTextarea_0]').innerText));
        document.querySelector('[role=dialog]').remove();
        document.body.insertAdjacentHTML('beforeend', '<div data-testid="toast">Your post was sent. <a href="/test/status/1800000000000000001">View</a></div>');
      }
    </script></body>`,
  '/i/flow/login': '<!doctype html><body><h1>Sign in to X</h1></body>'
  ,
  // Instagram web: home with a Create button, then crop -> edit -> caption -> share.
  '/instagram/': `<!doctype html><body>
    <svg aria-label="New post" width="24" height="24" onclick="document.getElementById('dlg').hidden = false"><rect width="24" height="24"/></svg>
    <div id="dlg" role="dialog" hidden>
      <input type="file" accept="video/*" onchange="document.getElementById('nx').hidden = false">
      <div role="button" id="nx" hidden onclick="next()">Next</div>
      <div id="cap" hidden><div aria-label="Write a caption..." contenteditable="true" role="textbox"></div><div role="button" onclick="share()">Share</div></div>
      <div id="done"></div>
    </div>
    <script>
      window.steps = 0;
      function next() { window.steps++; if (window.steps === 2) { document.getElementById('nx').hidden = true; document.getElementById('cap').hidden = false; } }
      function share() {
        fetch('/record?caption=' + encodeURIComponent(document.querySelector('[role=textbox]').innerText) + '&steps=' + window.steps
          + '&file=' + encodeURIComponent(document.querySelector('input[type=file]').files[0].name));
        document.getElementById('cap').hidden = true;
        document.getElementById('done').innerHTML = 'Your reel has been shared. <a href="/reel/Cfixture123/">View</a>';
      }
    </script></body>`,
  '/instagram-loggedout/': '<!doctype html><body><h1>login</h1><script>location.replace("/accounts/login/")</script></body>',
  '/accounts/login/': '<!doctype html><body><h1>Log in to Instagram</h1></body>',
  // Post pages with FAKE counts, for metrics collection.
  '/metrics/tiktok': '<!doctype html><body><strong data-e2e="video-views">12.5K</strong><strong data-e2e="like-count">830</strong><strong data-e2e="comment-count">41</strong><strong data-e2e="share-count">17</strong></body>',
  '/metrics/youtube': '<!doctype html><body><span class="view-count">1,234 views</span><like-button-view-model><button aria-label="like this video along with 98 other people">98</button></like-button-view-model><div id="comments-button"><button>7</button></div></body>',
  '/metrics/x': '<!doctype html><body><article><a href="/test/status/1/analytics">2,048</a><button data-testid="reply">5</button><button data-testid="retweet">11</button><button data-testid="like">64</button></article></body>',
  '/metrics/instagram': '<!doctype html><body><section>3,210 views</section><section>150 likes</section><section>9 comments</section></body>'
};

async function startFixtureSites() {
  const records = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/record') {
      records.push(Object.fromEntries(u.searchParams));
      res.end('ok');
      return;
    }
    const page = pages[u.pathname];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page || 'not found');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    records,
    close: () => new Promise(r => server.close(r))
  };
}

module.exports = { startFixtureSites };

