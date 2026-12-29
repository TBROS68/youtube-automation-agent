const $ = selector => document.querySelector(selector);
const STEPS = { strategy: 'Chọn hướng nội dung', script: 'Viết kịch bản', seo: 'Viết mô tả và thẻ', video: 'Dựng video' };
const VIDEO_STEPS = {
  queued: 'đang chờ tới lượt', generating: 'AI đang viết cảnh', previewing: 'xem thử', rendering: 'đang xuất video',
  narrating: 'đang ghi lời đọc', done: 'đang lưu', slideshow: 'xưởng chưa dựng được, đang làm bản slideshow'
};
const STATUS = { scheduled: 'Chờ đăng', paused: 'Tạm dừng', published: 'Đã đăng', failed: 'Đăng lỗi', cancelled: 'Đã bỏ' };
const PRIVACY = { private: 'riêng tư', unlisted: 'không công khai', public: 'công khai' };
const YOUTUBE_ANSWERS = {
  connected: 'Đã kết nối YouTube.',
  denied: 'Google chưa cho phép. Bấm Kết nối YouTube để thử lại.',
  expired: 'Lượt đăng nhập đã hết hạn. Bấm Kết nối YouTube để thử lại.',
  failed: 'Không đăng nhập được YouTube. Kiểm lại Client ID và Client secret.'
};
const ERRORS = [
  [/No voice is installed/, 'Chưa có giọng đọc. Chạy lại file cài đặt, hoặc cài Python và chạy "pip install vieneu edge-tts", rồi mở lại ứng dụng.'],
  [/No AI is set up|has no AI set up/, 'Chưa có AI. Mở Xưởng video, chọn Kiểm tra máy rồi dán khoá hoặc đăng nhập Claude Code.'],
  [/Another video is being made/, 'Đang làm một video khác. Chờ xong rồi làm tiếp.'],
  [/Give a topic/, 'Gõ chủ đề, hoặc điền "Kênh nói về gì" trong Cài đặt kênh để AI tự nghĩ.'],
  [/YouTube is not connected/, 'Chưa kết nối YouTube.'],
  [/already in the publishing list/, 'Video này đã có trong lịch đăng.'],
  [/still starting/, 'Xưởng video đang khởi động, thử lại sau vài giây.']
];

let state = null;
let scheduleTarget = null;
let shownTask = null;

const explain = message => (ERRORS.find(([pattern]) => pattern.test(message)) || [null, message])[1];

async function api(route, body) {
  const response = await fetch(`/channel${route}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(explain(data.error || `Lỗi ${response.status}`));
  return data;
}

// Builds an element. Text always goes in as text, never as HTML.
function el(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

function button(label, action, properties = {}) {
  const node = el('button', { type: 'button', textContent: label, ...properties });
  node.addEventListener('click', async () => {
    node.disabled = true;
    try { await action(); } catch (error) { notify(error.message, true); }
    node.disabled = false;
  });
  return node;
}

function notify(message, isProblem = false) {
  const notice = $('#notice');
  notice.textContent = message;
  notice.classList.toggle('problem', isProblem);
  notice.hidden = false;
  notice.scrollIntoView({ block: 'nearest' });
}

const when = value => new Date(value).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
const length = seconds => (seconds ? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}` : null);
const describe = parts => parts.filter(Boolean).join(' · ');

function fill(container, items, emptyText) {
  container.replaceChildren(...(items.length ? items : [el('p', { className: 'hint', textContent: emptyText })]));
}

function item(image, title, details, problem, actions) {
  return el('div', { className: 'item' },
    image ? el('img', { src: image, alt: '', loading: 'lazy' }) : el('div', { className: 'blank' }),
    el('div', { className: 'text' },
      el('b', { textContent: title }),
      el('small', { textContent: details }),
      problem && el('small', { className: 'problem', textContent: problem })),
    el('div', { className: 'actions' }, ...actions));
}

function renderSetup() {
  const { ai, studio, youtube } = state;
  const entry = (name, ok, text, action) => el('div', { className: `setup-item${ok ? ' ok' : ''}` },
    el('div', {}, el('b', { textContent: name }), el('span', { textContent: text })), action);
  $('#setup').replaceChildren(...[
    entry('AI', ai.ready, ai.ready ? ai.label : 'Chưa cài',
      !ai.ready && el('a', { className: 'button', href: '/studio', textContent: 'Cài AI' })),
    entry('Xưởng video', studio.ready, studio.ready ? 'Đang chạy' : studio.error || 'Đang khởi động',
      studio.ready && el('a', { className: 'button', href: '/studio', textContent: 'Mở' })),
    studio.ready && !studio.voice && entry('Giọng đọc', false, 'Chưa cài, video sẽ không có lời đọc',
      button('Cách cài', () => notify(explain('No voice is installed')))),
    entry('YouTube', youtube.connected, youtube.connected ? 'Đã kết nối' : 'Chưa kết nối',
      button(youtube.connected ? 'Kết nối lại' : 'Kết nối YouTube', openYouTubeDialog))
  ].filter(Boolean));
}

function renderTask(task) {
  const box = $('#task');
  box.hidden = !task;
  $('#makeForm button').disabled = task?.status === 'running';
  if (!task) return;

  const name = task.title || 'Video mới';
  if (task.status === 'running') {
    const label = task.kind === 'publish' ? 'Đang tải lên YouTube'
      : task.kind === 'import' ? 'Đang lấy video từ xưởng'
        : describe([STEPS[task.step] || 'Đang bắt đầu', task.step === 'video' && VIDEO_STEPS[task.detail]]);
    box.replaceChildren(el('b', { textContent: name }), el('p', { className: 'hint', textContent: label }), el('progress'));
  } else if (task.status === 'error') {
    box.replaceChildren(el('b', { textContent: name }), el('p', { className: 'problem', textContent: explain(task.error) }));
  } else {
    const done = { publish: 'Đã đăng lên YouTube.', import: 'Đã đưa vào kênh.' }[task.kind]
      || (task.result.scheduled ? 'Xong, đã xếp lịch đăng.' : 'Xong. Xem lại rồi xếp lịch ở danh sách bên dưới.');
    box.replaceChildren(el('b', { textContent: task.result.title || name }), el('p', { className: 'hint', textContent: done }));
  }
}

function renderVideos(videos) {
  const running = state.task?.status === 'running';
  fill($('#videos'), videos.map(video => {
    const file = `/channel/videos/${encodeURIComponent(video.id)}`;
    return item(video.hasThumbnail && `${file}/thumbnail`, video.title,
      describe([when(video.createdAt), length(video.seconds), video.madeWith, video.queue && STATUS[video.queue.status]]),
      video.hasVideo
        ? video.narrationProblem && describe(['Không có lời đọc', explain(video.narrationProblem)])
        : !(running && video.status === 'processing') && describe(['Chưa có video', video.problem && explain(video.problem)]),
      [
        video.hasVideo && el('a', { className: 'button', href: `${file}/video`, target: '_blank', textContent: 'Xem' }),
        video.hasVideo && !video.queue && button('Xếp lịch đăng', () => openScheduleDialog({
          title: video.title, route: `/videos/${encodeURIComponent(video.id)}/schedule`, withPrivacy: true
        }))
      ].filter(Boolean));
  }), 'Chưa có video nào.');
}

function renderQueue(entries) {
  const change = (entry, action, body = {}) => api(`/queue/${encodeURIComponent(entry.id)}/${action}`, body).then(refresh);
  fill($('#queue'), entries.filter(entry => entry.status !== 'cancelled').map(entry => {
    const actions = [];
    if (entry.youtubeUrl) {
      actions.push(el('a', { className: 'button', href: entry.youtubeUrl, target: '_blank', rel: 'noopener', textContent: 'Mở trên YouTube' }));
    } else {
      if (state.youtube.connected) actions.push(button(entry.status === 'failed' ? 'Đăng lại' : 'Đăng ngay', () => change(entry, 'publish')));
      actions.push(button('Đổi giờ', () => openScheduleDialog({
        title: entry.title, route: `/queue/${encodeURIComponent(entry.id)}/resume`, publishTime: entry.publishTime
      })));
      if (entry.status === 'scheduled') actions.push(button('Tạm dừng', () => change(entry, 'pause')));
      if (entry.status === 'paused') actions.push(button('Chạy tiếp', () => change(entry, 'resume')));
      actions.push(button('Bỏ khỏi lịch', () => change(entry, 'cancel')));
    }
    return item(`/channel/videos/${encodeURIComponent(entry.productionId)}/thumbnail`, entry.title,
      describe([STATUS[entry.status], when(entry.publishedAt || entry.publishTime), PRIVACY[entry.privacy || 'private']]),
      entry.error && explain(entry.error), actions);
  }), state.youtube.connected ? 'Chưa có video nào chờ đăng.' : 'Chưa có video nào chờ đăng. Kết nối YouTube để video tự lên đúng giờ.');
}

async function loadStudioVideos() {
  if (!state.studio.ready) return fill($('#studioVideos'), [], 'Xưởng video chưa chạy.');
  const videos = await api('/studio-videos');
  fill($('#studioVideos'), videos.map(video => item(video.poster, video.title,
    describe([{ job: 'Dựng từ mẫu', edit: 'Clip đã edit', file: 'File tải lên' }[video.kind], length(video.durationS), video.aspect, video.inChannel && 'đã có trong kênh']), null,
    [button(video.inChannel ? 'Đưa vào lần nữa' : 'Đưa vào kênh', async () => { await api('/import', { ref: video.ref, title: video.title }); await refresh(); })]
  )), 'Xưởng chưa có video nào xong.');
}

let templatesLoaded = false;
async function loadTemplates() {
  if (templatesLoaded || !state.studio.ready) return;
  templatesLoaded = true;
  const templates = await api('/templates');
  $('#makeForm').templateId.append(...templates.map(template => el('option', {
    value: template.id, textContent: `${template.name}${template.narration ? '' : ' (mẫu không có lời đọc)'}`
  })));
}

function fillSettings() {
  const { settings } = state;
  const form = $('#settingsForm');
  for (const name of ['channelName', 'channelAudience', 'channelNiche']) form[name].value = settings[name];
  form.contentLanguage.value = settings.contentLanguage || 'vi';
  form.videoFormat.value = settings.videoFormat || 'medium';
  form.defaultPrivacy.value = settings.defaultPrivacy || 'private';
  form.autoGenerate.checked = settings.autoGenerate;
  $('#makeForm').format.value = settings.videoFormat || 'medium';
}

function applySettings() {
  const { settings } = state;
  $('#brand').textContent = settings.channelName || 'Kênh YouTube';
  $('#topicHint').textContent = settings.channelNiche
    ? 'Để trống thì AI tự nghĩ chủ đề hợp với kênh.'
    : 'Muốn AI tự nghĩ chủ đề thì điền "Kênh nói về gì" ở phần Cài đặt kênh.';
}

async function refresh() {
  const [newState, videos, queue] = await Promise.all([api('/state'), api('/videos'), api('/queue')]);
  const first = !state;
  const studioCameUp = newState.studio.ready && !state?.studio.ready;
  state = newState;
  renderSetup();
  renderTask(state.task);
  renderVideos(videos);
  renderQueue(queue);
  applySettings();
  if (first) fillSettings();
  const finished = state.task?.status !== 'running' && shownTask !== state.task?.id;
  if (first || studioCameUp || finished) {
    if (state.task && finished) shownTask = state.task.id;
    await Promise.all([loadStudioVideos(), loadTemplates()]);
  }
}

function openYouTubeDialog() {
  $('#youtubeSaved').hidden = !state.youtube.hasApp;
  $('#youtubeProblem').hidden = true;
  $('#youtubeDialog').showModal();
}

function openScheduleDialog(target) {
  scheduleTarget = target;
  const form = $('#scheduleForm');
  // datetime-local wants local time without a zone
  const time = new Date(target.publishTime || Date.now() + 60 * 60 * 1000);
  form.publishTime.value = new Date(time - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  form.privacy.value = state.settings.defaultPrivacy || 'private';
  $('#privacyField').hidden = !target.withPrivacy;
  $('#scheduleTitle').textContent = target.title;
  $('#scheduleProblem').hidden = true;
  $('#scheduleDialog').showModal();
}

function onSubmit(form, problemBox, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      await action();
    } catch (error) {
      if (problemBox) Object.assign(problemBox, { textContent: error.message, hidden: false });
      else notify(error.message, true);
    }
    submit.disabled = state?.task?.status === 'running' && form.id === 'makeForm';
  });
}

onSubmit($('#makeForm'), null, async () => {
  const form = $('#makeForm');
  await api('/generate', {
    topic: form.topic.value, format: form.format.value, templateId: form.templateId.value, schedule: form.schedule.checked
  });
  form.topic.value = '';
  await refresh();
});

onSubmit($('#settingsForm'), null, async () => {
  const form = $('#settingsForm');
  const changes = Object.fromEntries(new FormData(form));
  await api('/settings', { ...changes, autoGenerate: String(form.autoGenerate.checked) });
  notify('Đã lưu cài đặt.');
  await refresh();
});

onSubmit($('#youtubeForm'), $('#youtubeProblem'), async () => {
  const form = $('#youtubeForm');
  const { url } = await api('/youtube/connect', { clientId: form.clientId.value, clientSecret: form.clientSecret.value });
  location.href = url;
});

onSubmit($('#scheduleForm'), $('#scheduleProblem'), async () => {
  const form = $('#scheduleForm');
  await api(scheduleTarget.route, {
    publishTime: new Date(form.publishTime.value).toISOString(),
    ...(scheduleTarget.withPrivacy ? { privacy: form.privacy.value } : {})
  });
  $('#scheduleDialog').close();
  await refresh();
});

for (const close of document.querySelectorAll('[data-close]')) {
  close.addEventListener('click', () => close.closest('dialog').close());
}

const youtubeAnswer = new URLSearchParams(location.search).get('youtube');
if (youtubeAnswer) {
  notify(YOUTUBE_ANSWERS[youtubeAnswer] || YOUTUBE_ANSWERS.failed, youtubeAnswer !== 'connected');
  history.replaceState(null, '', '/');
}

async function keepFresh() {
  try { await refresh(); } catch (error) { notify(`Không nối được với ứng dụng: ${error.message}`, true); }
  const busy = !state || state.task?.status === 'running' || !state.studio.ready;
  setTimeout(keepFresh, busy ? 3000 : 20000);
}
keepFresh();
