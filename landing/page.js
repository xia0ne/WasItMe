const lang = new URLSearchParams(location.search).get('lang');
const chinese = lang ? lang === 'zh' : navigator.language.startsWith('zh');
const language = document.querySelector('#language');
if (chinese) {
  document.documentElement.lang = 'zh-CN';
  document.title = 'WasItMe — 测试挂了，是我改坏的？';
  for (const node of document.querySelectorAll('[data-zh]')) {
    node.textContent = node.dataset.zh;
  }
  for (const link of document.querySelectorAll('[data-zh-href]')) {
    link.href = link.dataset.zhHref;
  }
}

if (location.hostname === 'xia0ne.github.io') {
  const views = document.querySelector('#views');
  views.alt = chinese ? '累计浏览量' : 'Page views';
  views.addEventListener('load', () => { views.hidden = false; });
  views.src = 'https://hits.sh/xia0ne.github.io/WasItMe.svg?style=flat-square&label=views&color=ffca3b&labelColor=1c1c20';
}

function setLanguageLink() {
  language.href = (chinese ? '?lang=en' : '?lang=zh') + location.hash;
}
setLanguageLink();
window.addEventListener('hashchange', setLanguageLink);

const notice = document.querySelector('#notice');
let hideNotice;
function notify(message) {
  clearTimeout(hideNotice);
  notice.textContent = message;
  hideNotice = setTimeout(() => { notice.textContent = ''; }, 2200);
}

for (const button of document.querySelectorAll('.command')) {
  const code = button.querySelector('code');
  const label = (chinese ? '复制命令 ' : 'Copy command ') + code.textContent;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.insertAdjacentHTML('beforeend', '<svg aria-hidden="true"><use href="#copy"/></svg>');
  const icon = button.querySelector('use');
  let restore;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.classList.add('copied');
      icon.setAttribute('href', '#check');
      notify(chinese ? '命令已复制' : 'Command copied');
      clearTimeout(restore);
      restore = setTimeout(() => {
        button.classList.remove('copied');
        icon.setAttribute('href', '#copy');
      }, 2000);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      notify(chinese ? '请手动复制选中的命令' : 'Select Copy to copy the highlighted text');
    }
  });
}

const demo = document.querySelector('#demo');
const tests = demo.querySelectorAll('.case');
const evidence = demo.querySelectorAll('article');
const progress = demo.querySelector('.progress');
const summary = chinese ? '4 个测试失败，1 个仅在当前分支失败' : '4 failed tests · 1 branch-only';
progress.textContent = summary;
function selectTest(index) {
  tests.forEach((test, i) => {
    test.setAttribute('aria-pressed', i === index);
    evidence[i].hidden = i !== index;
  });
}
tests.forEach((test, i) => test.addEventListener('click', () => selectTest(i)));

// Replay the recorded cart example without running code on the visitor's machine.
const stages = chinese
  ? ['正在运行测试…', '正在重试 4 个失败用例…', '正在与 HEAD 对照 3 个用例…']
  : ['Running tests…', 'Retrying 4 failed tests…', 'Comparing 3 tests against HEAD…'];
const statuses = ['running…', 'retrying…', 'checking HEAD'];
const replay = demo.querySelector('#replay');
const verdicts = Array.from(tests, test => test.querySelector('b').textContent);
function play() {
  if (demo.classList.contains('playing')) return;
  selectTest(0);
  replay.setAttribute('aria-disabled', 'true');
  demo.classList.add('playing');
  let stage = 0;
  function advance() {
    const running = stage < stages.length;
    tests.forEach((test, i) => {
      const passed = stage === 2 && verdicts[i] === 'retry-passed';
      test.toggleAttribute('data-pass', passed);
      const status = passed ? 'passed' : statuses[stage];
      test.querySelector('b').textContent = status ?? verdicts[i];
    });
    if (running) {
      progress.textContent = stages[stage++];
      setTimeout(advance, 750);
    } else {
      progress.textContent = summary;
      demo.classList.remove('playing');
      replay.removeAttribute('aria-disabled');
    }
  }
  advance();
}
replay.addEventListener('click', play);
document.querySelector('#try').addEventListener('click', play);
